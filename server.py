# -*- coding: utf-8 -*-
"""
六级阅读生词本 — 本地服务端
只用 Python 标准库，无需安装任何依赖。
- 查词：有道词典网页接口（免费），结果本地缓存到 data.sqlite
- 数据：文章、生词、复习记录全部保存在本机
启动：双击 start.bat（或命令行 python server.py），浏览器自动打开 http://127.0.0.1:8931
"""
import json
import math
import os
import re
import socket
import sqlite3
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(ROOT, 'static')
DB_PATH = os.path.join(ROOT, 'data.sqlite')
HOST = os.environ.get('WB_HOST', '127.0.0.1')
PORT = 8931

# 不走系统代理（本机系统代理是浏览器专用的，直连国内站点即可）
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
                  '(KHTML, like Gecko) Chrome/120.0 Safari/537.36',
    'Referer': 'https://dict.youdao.com/',
}


@contextmanager
def db():
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def init_db():
    with db() as c:
        c.executescript('''
        CREATE TABLE IF NOT EXISTS articles(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            text TEXT NOT NULL,
            create_time REAL
        );
        CREATE TABLE IF NOT EXISTS words(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            word TEXT UNIQUE NOT NULL,
            phonetic TEXT DEFAULT '',
            meanings TEXT DEFAULT '[]',
            sentence TEXT DEFAULT '',
            article_id INTEGER,
            create_time REAL,
            last_review REAL DEFAULT 0,
            known_count INTEGER DEFAULT 0,
            wrong_count INTEGER DEFAULT 0,
            level INTEGER DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS lookup_cache(
            word TEXT PRIMARY KEY,
            payload TEXT,
            ts REAL
        );
        CREATE TABLE IF NOT EXISTS review_events(
            request_id TEXT PRIMARY KEY,
            word_id INTEGER NOT NULL,
            result INTEGER NOT NULL,
            reviewed_at REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS learning_events(
            id TEXT PRIMARY KEY,
            word TEXT NOT NULL,
            result INTEGER NOT NULL,
            reviewed_at REAL NOT NULL,
            previous_review REAL NOT NULL,
            mode TEXT NOT NULL
        );
        ''')
    # 旧库平滑升级：间隔重复排期字段
    for stmt in ('ALTER TABLE words ADD COLUMN interval_days INTEGER DEFAULT 0',
                 'ALTER TABLE words ADD COLUMN due REAL DEFAULT 0'):
        try:
            with db() as c:
                c.execute(stmt)
        except sqlite3.OperationalError:
            pass


def http_get(url):
    req = urllib.request.Request(url, headers=HEADERS)
    with OPENER.open(req, timeout=10) as r:
        return r.read().decode('utf-8', 'ignore')


POS_RE = re.compile(r'^([a-z]{1,4}\.\s*)')


def parse_ec(d):
    """解析有道 ec 词典结果 -> {phonetic, senses, tags}，释义按分号拆成单条"""
    wl = (d.get('ec') or {}).get('word') or []
    if not wl:
        return None
    w0 = wl[0]
    senses = []
    for tr in w0.get('trs') or []:
        for t in tr.get('tr') or []:
            i = (t.get('l') or {}).get('i')
            if not i:
                continue
            for s in (i if isinstance(i, list) else [i]):
                s = s.strip()
                if not s:
                    continue
                pos = ''
                m = POS_RE.match(s)
                if m:
                    pos = m.group(1).strip()
                    s = s[m.end():].strip()
                for part in re.split(r'[;；]', s):
                    part = part.strip()
                    if part:
                        senses.append(('%s %s' % (pos, part)).strip())
    phon = w0.get('ukphone') or w0.get('usphone') or ''
    if not phon:
        sw = (d.get('simple') or {}).get('word') or []
        if sw:
            phon = sw[0].get('ukphone') or sw[0].get('usphone') or ''
    forms = []
    for wf in w0.get('wfs') or []:
        f = wf.get('wf') or {}
        if f.get('name') and f.get('value'):
            forms.append('%s %s' % (f['name'], f['value']))
    return {'phonetic': phon, 'senses': senses, 'tags': (d.get('ec') or {}).get('exam_type') or [],
            'forms': forms}


def web_meaning(q):
    """ec 词典查不到时，取有道网页释义（网络释义），常用于词组/新词"""
    d = json.loads(http_get('https://dict.youdao.com/jsonapi?jsonapi=1&client=mobile&q='
                            + urllib.parse.quote(q)))
    vals = []
    for item in ((d.get('web_trans') or {}).get('web-translation') or [])[:2]:
        for t in (item.get('trans') or [])[:1]:
            v = (t.get('value') or '').strip()
            if v and v not in vals:
                vals.append(v)
    return vals


def translate_transmart(text):
    """腾讯 Transmart 免费机翻（无需密钥，国内直连），用于词组兜底和整句翻译"""
    body = json.dumps({
        'header': {'fn': 'auto_translation', 'session': '',
                   'client_key': 'browser-chromium-131.0.0.0'},
        'type': 'auto',
        'seq': 1,
        'source': {'text_list': [text]},
    }).encode('utf-8')
    headers = {**HEADERS, 'Content-Type': 'application/json',
               'Origin': 'https://transmart.qq.com', 'Referer': 'https://transmart.qq.com/'}
    req = urllib.request.Request('https://transmart.qq.com/api/imt', data=body, headers=headers)
    with OPENER.open(req, timeout=6) as response:
        d = json.loads(response.read().decode('utf-8'))
    tr = d.get('auto_translation') or []
    return (tr[0] or '').strip() if tr else ''


def translate_text(text):
    try:
        translated = translate_transmart(text)
        if translated:
            return translated
    except Exception:
        pass
    # Web translation fallback. Keep TLS verification enabled on both routes.
    query = urllib.parse.urlencode({'client': 'gtx', 'sl': 'auto', 'tl': 'zh-CN',
                                    'dt': 't', 'q': text})
    request = urllib.request.Request('https://translate.googleapis.com/translate_a/single?' + query,
                                     headers=HEADERS)
    with OPENER.open(request, timeout=8) as response:
        result = json.loads(response.read().decode('utf-8'))
    translated = ''.join(part[0] for part in result[0] if part and isinstance(part[0], str))
    if not translated.strip():
        raise ValueError('翻译服务未返回译文，请重试')
    return translated.strip()


def lookup(word, mode='auto'):
    word = (word or '').strip()
    if not word:
        return {'found': False, 'senses': [], 'tags': [], 'phonetic': ''}
    if len(word) > 4000:
        return {'err': '一次最多翻译 4000 字符，请分段选择'}
    if mode == 'auto' and (len(word.split()) >= 6 or re.search(r'[?!。！？]', word)):
        mode = 'sentence'
    key = ('s:' if mode == 'sentence' else '') + word.lower()
    with db() as c:
        row = c.execute('SELECT payload FROM lookup_cache WHERE word=?', (key,)).fetchone()
    if row:
        return json.loads(row[0])
    result = {'word': word, 'found': False, 'phonetic': '', 'senses': [], 'tags': [],
              'source': '', 'sentence_mode': mode == 'sentence'}
    if mode != 'sentence':
        dicts = urllib.parse.quote('{"count":99,"dicts":[["ec"]]}')
        try:
            d = json.loads(http_get('https://dict.youdao.com/jsonapi?jsonapi=1&client=mobile&dicts=%s&q=%s'
                                    % (dicts, urllib.parse.quote(word))))
            ec = parse_ec(d)
            if ec and ec['senses']:
                result.update(found=True, source='dict', **ec)
        except Exception:
            pass
        if not result['found']:
            try:
                vals = web_meaning(word)
                if vals:
                    result.update(found=True, source='web',
                                  senses=['网络释义: ' + v for v in vals])
            except Exception:
                pass
    # 词组词典查不到 → 机翻兜底；整句 → 直接机翻
    if not result['found']:
        try:
            mt = translate_text(word)
            if mt:
                result.update(found=True, source='mt', senses=[mt])
        except Exception:
            result['translation_error'] = '翻译服务暂时不可用，请检查网络后重试'
    if result['found']:
        with db() as c:
            c.execute('INSERT OR REPLACE INTO lookup_cache VALUES(?,?,?)',
                      (key, json.dumps(result, ensure_ascii=False), time.time()))
    return result


def add_word(b):
    word = (b.get('word') or '').strip().lower()
    if not word:
        return {'ok': False, 'msg': '缺少单词'}
    meanings = [m.strip() for m in (b.get('meanings') or []) if m and m.strip()]
    with db() as c:
        c.execute('BEGIN IMMEDIATE')
        old = c.execute('SELECT id, sentence FROM words WHERE word=?', (word,)).fetchone()
        if old:
            if not old['sentence'] and (b.get('sentence') or '').strip():
                c.execute('UPDATE words SET sentence=? WHERE id=?', (b['sentence'], old['id']))
            return {'ok': True, 'exists': True, 'id': old['id'], 'msg': '已在生词本中'}
        cur = c.execute(
            'INSERT INTO words(word, phonetic, meanings, sentence, article_id, create_time) '
            'VALUES(?,?,?,?,?,?)',
            (word, b.get('phonetic') or '', json.dumps(meanings, ensure_ascii=False),
             b.get('sentence') or '', b.get('article_id'), time.time()))
        return {'ok': True, 'id': cur.lastrowid, 'msg': '已加入生词本'}


class Handler(BaseHTTPRequestHandler):
    server_version = 'WordBook/1.0'

    def log_message(self, fmt, *args):
        pass

    def _send(self, code, ctype, body, extra=None):
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send(204, 'text/plain', b'')

    def _json(self, obj, code=200):
        self._send(code, 'application/json; charset=utf-8',
                   json.dumps(obj, ensure_ascii=False).encode('utf-8'))

    def _static(self, name):
        path = os.path.normpath(os.path.join(STATIC_DIR, name))
        if not path.startswith(os.path.normpath(STATIC_DIR)) or not os.path.isfile(path):
            return self._json({'err': 'not found'}, 404)
        ext = os.path.splitext(path)[1].lower()
        ctype = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
                 '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
                 '.png': 'image/png', '.ico': 'image/x-icon'}.get(ext, 'application/octet-stream')
        with open(path, 'rb') as f:
            self._send(200, ctype, f.read())

    def do_GET(self):
        p = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(p.query)
        try:
            if p.path == '/':
                return self._static('index.html')
            if p.path == '/static/review-policy.js':
                path = os.path.join(ROOT, 'miniprogram', 'utils', 'review-policy.js')
                with open(path, 'rb') as f:
                    return self._send(200, 'text/javascript; charset=utf-8', f.read())
            if p.path.startswith('/static/'):
                return self._static(p.path[len('/static/'):])
            if p.path == '/api/lookup':
                return self._json(lookup(qs.get('q', [''])[0], qs.get('mode', ['auto'])[0]))
            if p.path == '/api/words':
                with db() as c:
                    rows = c.execute('SELECT w.*, a.title AS article_title FROM words w '
                                     'LEFT JOIN articles a ON a.id=w.article_id '
                                     'ORDER BY w.id DESC').fetchall()
                return self._json({'words': [dict(r) for r in rows]})
            if p.path == '/api/progress':
                with db() as c:
                    rows = c.execute('SELECT word, level, interval_days, due, known_count, '
                                     'wrong_count, last_review FROM words').fetchall()
                    events = c.execute('SELECT * FROM learning_events ORDER BY reviewed_at').fetchall()
                return self._json({'version': 2, 'exported_at': time.time(),
                                   'progress': {r['word']: {k: r[k] for k in r.keys() if k != 'word'}
                                                for r in rows},
                                   'events': [dict(e) for e in events]})
            if p.path == '/api/confusables':
                return self._json(confusables())
            if p.path == '/api/articles':
                with db() as c:
                    rows = c.execute(
                        'SELECT a.*, (SELECT COUNT(*) FROM words w WHERE w.article_id=a.id) '
                        'AS word_count FROM articles a ORDER BY a.id DESC').fetchall()
                return self._json({'articles': [dict(r) for r in rows]})
            if p.path == '/api/export':
                return self._export_csv()
            return self._json({'err': 'not found'}, 404)
        except Exception as e:
            return self._json({'err': str(e)}, 500)

    def do_POST(self):
        p = urllib.parse.urlparse(self.path)
        n = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(n) if n else b''
        if p.path == '/api/extract-pdf':
            if n > 20 * 1024 * 1024:
                return self._json({'err': 'PDF 太大（超过 20MB）'}, 400)
            try:
                text, pages = extract_pdf_text(raw)
            except Exception as e:
                return self._json({'err': '无法解析这个 PDF：' + str(e)}, 400)
            if not text.strip():
                return self._json({'err': '这个 PDF 里没有可提取的文字——它可能是扫描版（图片）PDF，'
                                          '请改用文字版真题，或手动把文章内容打/拍照识别后粘贴'}, 400)
            return self._json({'text': text, 'pages': pages})
        body = json.loads(raw.decode('utf-8')) if raw else {}
        try:
            if p.path == '/api/words':
                return self._json(add_word(body))
            if p.path == '/api/words/delete':
                with db() as c:
                    c.execute('DELETE FROM words WHERE id=?', (body.get('id'),))
                return self._json({'ok': True})
            if p.path == '/api/words/update':
                with db() as c:
                    if 'meanings' in body:
                        c.execute('UPDATE words SET meanings=? WHERE id=?',
                                  (json.dumps([m.strip() for m in body['meanings']
                                               if m and m.strip()], ensure_ascii=False),
                                   body.get('id')))
                    if 'sentence' in body:
                        c.execute('UPDATE words SET sentence=? WHERE id=?',
                                  (body['sentence'], body.get('id')))
                return self._json({'ok': True})
            if p.path == '/api/review':
                return self._json(do_review(body))
            if p.path == '/api/spread':
                return self._json(spread_backlog(body.get('per_day', 25)))
            if p.path == '/api/articles':
                with db() as c:
                    cur = c.execute('INSERT INTO articles(title, text, create_time) VALUES(?,?,?)',
                                    (body.get('title') or '未命名文章',
                                     fix_option_layout((body.get('text') or '').replace('\r\n', '\n')), time.time()))
                return self._json({'id': cur.lastrowid})
            if p.path == '/api/articles/delete':
                with db() as c:
                    c.execute('UPDATE words SET article_id=NULL WHERE article_id=?',
                              (body.get('id'),))
                    c.execute('DELETE FROM articles WHERE id=?', (body.get('id'),))
                return self._json({'ok': True})
            if p.path == '/api/import-progress':
                return self._json(import_progress(body.get('progress', {}), body.get('events', [])))
            return self._json({'err': 'not found'}, 404)
        except Exception as e:
            return self._json({'err': str(e)}, 500)

    def _export_csv(self):
        import csv
        import io
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(['单词', '音标', '中文意思', '文中例句', '来源文章', '添加日期', '熟练度', '认识次数', '出错次数'])
        lv = {0: '生词', 1: '模糊', 2: '已掌握'}
        with db() as c:
            rows = c.execute('SELECT w.*, a.title AS article_title FROM words w '
                             'LEFT JOIN articles a ON a.id=w.article_id ORDER BY w.id').fetchall()
        for r in rows:
            w.writerow([r['word'], r['phonetic'],
                        '\n'.join(json.loads(r['meanings'] or '[]')),
                        r['sentence'], r['article_title'] or '',
                        time.strftime('%Y-%m-%d', time.localtime(r['create_time'] or 0)),
                        lv.get(r['level'], ''), r['known_count'], r['wrong_count']])
        data = b'\xef\xbb\xbf' + buf.getvalue().encode('utf-8')
        self._send(200, 'text/csv; charset=utf-8', data,
                   {'Content-Disposition': 'attachment; filename="wordbook.csv"'})


OPT_MARK = re.compile(r'^([A-D])\)\s*')
OPT_SPLIT = re.compile(r'(?<=[.!?])\s*(?=[A-D]\))|\s+(?=[A-D]\))')


def _option_pass(paras):
    """选项版式通用规则：
    1) 一段/一行里粘着多个选项（双栏真题排版）→ 在句末+选项标记处拆开；
    2) 连续的选项段落若字母各不相同 → 按 A-D 排序（修正双栏提取的 A,C,B,D 顺序）。"""
    split = []
    for p in paras:
        parts = [q.strip() for q in OPT_SPLIT.split(p) if q.strip()]
        split.extend(parts if len(parts) > 1 else [p.strip()])
    out, i = [], 0
    while i < len(split):
        if OPT_MARK.match(split[i]):
            j = i
            while j < len(split) and OPT_MARK.match(split[j]):
                j += 1
            run = split[i:j]
            letters = [OPT_MARK.match(x).group(1) for x in run]
            if len(run) >= 2 and len(set(letters)) == len(letters):
                run = sorted(run, key=lambda x: OPT_MARK.match(x).group(1))
            out.extend(run)
            i = j
        else:
            out.append(split[i])
            i += 1
    return out


def fix_option_layout(text):
    """对外：把整篇文本过一遍选项版式规则（用于修复已导入的文章）"""
    text = re.sub(r'(?<=[.!?])\s+(\d{1,3}\.)(?:\s*\n\s*|\s+)(?=[A-Z])',
                  r'\n\n\1 ', text)
    paragraphs = _option_pass([p.strip() for p in re.split(r'\n\s*\n', text) if p.strip()])
    return '\n\n'.join(re.sub(r'^([A-D])\)\s*', r'\1) ', p) for p in paragraphs)


def extract_pdf_text(data):
    """从 PDF 提取正文：按行坐标重建段落。
    分段信号：题号/选项标记、首行缩进（>x0众数+20pt）、异常大的行距；
    行内拼接修英文断词连字符；过滤页眉页脚页码。"""
    import fitz
    doc = fitz.open(stream=data, filetype='pdf')
    MARKER = re.compile(r'^([A-D][).]|[0-9]{1,3}\.\s|Passage\s|Section\s|Part\s|[一二三四五六七八九十]+、)')
    out_pages = []
    for page in doc:
        d = page.get_text('dict')
        lines = []
        for b in d.get('blocks', []):
            if b.get('type', 0) != 0:
                continue
            for ln in b.get('lines', []):
                # 同一视觉行内多个 span（字体不同被拆开，如数字/中文）智能拼接
                t = ''
                for sp in ln.get('spans', []):
                    spt = sp.get('text', '')
                    if not spt:
                        continue
                    if not t:
                        t = spt
                        continue
                    a, bch = t[-1], spt[:1]
                    if re.search(r'[\u4e00-\u9fff]$', t) or re.match(r'[\u4e00-\u9fff]', bch):
                        t += spt                       # 中文边界不加空格
                    elif (a.isascii() and a.isalnum() and bch.isascii() and bch.isalnum()):
                        t += ' ' + spt                 # "60|years" 这类字体切换点补空格
                    elif a in '.!?,;:' and bch.isascii() and bch.isalnum():
                        t += ' ' + spt
                    else:
                        t += spt
                t = t.strip()
                if not t:
                    continue
                x0, y0, x1, y1 = ln['bbox']
                lines.append((y0, y1, x0, t))
        if not lines:
            continue
        lines.sort(key=lambda r: (round(r[0] / 2), r[2]))
        page_h = page.rect.height
        lines = [l for l in lines
                 if not re.search(r'第\s*\d+\s*页', l[3])
                 and not re.fullmatch(r'\d{1,4}', l[3])
                 and not (l[0] < 0.035 * page_h and len(l[3]) < 30)
                 and not (l[1] > 0.975 * page_h and len(l[3]) < 30)]
        if not lines:
            continue
        from collections import Counter
        margin = Counter(round(l[2] / 5) * 5 for l in lines).most_common(1)[0][0]
        heights = sorted(l[1] - l[0] for l in lines)
        lh = heights[len(heights) // 2] or 14
        groups, cur, prev = [], [], None
        for y0, y1, x0, t in lines:
            new_par = False
            if prev is not None:
                if MARKER.match(t):
                    new_par = True
                elif x0 - margin > 20:
                    new_par = True
                elif y0 - prev[1] > lh * 0.9:
                    new_par = True
            if new_par and cur:
                groups.append(cur)
                cur = []
            cur.append(t)
            prev = (y0, y1, x0, t)
        if cur:
            groups.append(cur)
        paras = []
        for g in groups:
            s = ''
            for i, t in enumerate(g):
                if i == 0:
                    s = t
                elif s.endswith('-') and (t[:1].islower() or t[:1].isdigit()):
                    s += t                       # 行尾断词连字符：hall- + mark、under- + 11s
                elif re.search(r'[\u4e00-\u9fff]$', s) and re.match(r'[\u4e00-\u9fff]', t):
                    s += t                       # 中文行间不留空格
                else:
                    s += ' ' + t
            s = re.sub(r'[ \t]{2,}', ' ', s).strip()
            if s:
                paras.append(s)
        if paras:
            paras = _option_pass(paras)
            out_pages.append('\n\n'.join(paras))
    n = len(doc)
    doc.close()
    return '\n\n'.join(x for x in out_pages if x.strip()), n


def confusables():
    """在生词本内自动找相似词（形近/同词族），聚成组。纯标准库实现。"""
    import difflib
    from collections import Counter
    with db() as c:
        rows = c.execute('SELECT word, meanings FROM words ORDER BY id').fetchall()
    words = [{'word': r['word'], 'meanings': json.loads(r['meanings'] or '[]')} for r in rows]
    n = len(words)
    parent = list(range(n))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb

    def similar(a, b):
        if a == b or min(len(a), len(b)) < 4:
            return False
        cp = 0
        for x, y in zip(a, b):
            if x != y:
                break
            cp += 1
        # 同词族：公共前缀≥4（prescribe/prescription），且尾部差异不大
        if cp >= 4 and max(len(a), len(b)) - cp <= 6:
            return True
        # 词尾包含（变形）：achieve/achievement
        if min(len(a), len(b)) >= 6 and (a.endswith(b) or b.endswith(a)):
            return True
        # 形近：拼写相似度高（adapt/adopt、their/there）
        if abs(len(a) - len(b)) <= 3 and \
                difflib.SequenceMatcher(None, a, b).ratio() >= 0.8:
            return True
        return False

    for i in range(n):
        for j in range(i + 1, n):
            if similar(words[i]['word'], words[j]['word']):
                union(i, j)
    groups = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(i)
    out = []
    for members in groups.values():
        if len(members) >= 2:
            out.append({'words': [words[i] for i in members]})
    out.sort(key=lambda g: -len(g['words']))
    return {'groups': out, 'total': n}


def spread_backlog(per_day):
    """把全部已到期（积压）的词按每天 per_day 个分摊到未来若干天。
    借鉴 FSRS Helper 的 Postpone 思路：最久未复习/最弱的排最前，其余顺延，
    避免一次性面对数百个到期词。不改动 level / interval 等记忆状态。"""
    per_day = max(3, min(int(per_day), 300))
    now = time.time()
    lt = time.localtime(now)
    day0 = time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, 0, 0, -1))
    with db() as c:
        c.execute('BEGIN IMMEDIATE')
        rows = c.execute(
            'SELECT id, due FROM words WHERE due IS NOT NULL AND due <= ? '
            'ORDER BY due ASC, level ASC, id ASC', (now,)).fetchall()
        n = len(rows)
        if n == 0:
            return {'ok': True, 'spread': 0, 'days': 0, 'per_day': per_day}
        days = max(1, math.ceil(n / per_day))
        for i, r in enumerate(rows):
            day_index = min(i // per_day, days - 1)
            # 第 0 天保持现在到期，之后每天中午 12 点一批
            new_due = now if day_index == 0 else day0 + day_index * 86400 + 12 * 3600
            c.execute('UPDATE words SET due=? WHERE id=?', (new_due, r['id']))
    return {'ok': True, 'spread': n, 'days': days, 'per_day': per_day}


def valid_learning_event(event):
    return (isinstance(event, dict) and isinstance(event.get('id'), str) and
            0 < len(event['id']) <= 100 and isinstance(event.get('word'), str) and
            type(event.get('result')) is int and event['result'] in (0, 1, 2) and
            event.get('mode') in ('word', 'context') and
            all(type(event.get(k)) in (int, float) for k in ('reviewed_at', 'previous_review')) and
            0 < event['reviewed_at'] < 1e12 and
            0 <= event['previous_review'] <= event['reviewed_at'])


def import_progress(progress, events=None):
    if not isinstance(progress, dict):
        return {'err': '进度码格式错误'}
    events = [] if events is None else events
    if not isinstance(events, list) or not all(valid_learning_event(e) for e in events):
        return {'err': '复习历史格式错误'}
    merged = 0
    added = 0
    with db() as c:
        c.execute('BEGIN IMMEDIATE')
        for event in events:
            values = tuple(event[k] for k in ('id', 'word', 'result', 'reviewed_at', 'previous_review', 'mode'))
            old = c.execute('SELECT * FROM learning_events WHERE id=?', (event['id'],)).fetchone()
            if old and tuple(old) != values:
                c.rollback()
                return {'err': '复习记录编号冲突'}
            if not old:
                c.execute('INSERT INTO learning_events VALUES (?, ?, ?, ?, ?, ?)', values)
                added += 1
        for word, rec in progress.items():
            row = c.execute('SELECT id, known_count, wrong_count, last_review FROM words WHERE word=?',
                            (word,)).fetchone()
            if not row:
                continue
            if not isinstance(rec, dict):
                c.rollback()
                return {'err': f'{word} 的复习记录格式错误'}
            reviewed = rec.get('last_review', 0)
            due = rec.get('due', 0)
            level = rec.get('level', 0)
            interval = rec.get('interval_days', 0)
            known = rec.get('known_count', 0)
            wrong = rec.get('wrong_count', 0)
            valid_times = all(type(value) in (int, float) and 0 <= value < 1e12
                              for value in (reviewed, due))
            valid_counts = all(type(value) is int and 0 <= value < 2**63
                               for value in (interval, known, wrong))
            if not valid_times or not valid_counts or type(level) is not int or level not in (0, 1, 2):
                c.rollback()
                return {'err': f'{word} 的复习记录数值无效'}
            if reviewed <= (row['last_review'] or 0):
                continue
            c.execute('UPDATE words SET level=?, interval_days=?, due=?, known_count=?, '
                      'wrong_count=?, last_review=? WHERE id=?',
                      (level, interval, due, max(known, row['known_count'] or 0),
                       max(wrong, row['wrong_count'] or 0), reviewed, row['id']))
            merged += 1
    return {'ok': True, 'merged': merged, 'events_added': added}


def do_review(b):
    wid, result = b.get('id'), b.get('result')  # 0=不认识 1=模糊 2=认识
    request_id = b.get('request_id')
    if type(wid) is not int or type(result) is not int or result not in (0, 1, 2):
        return {'err': '无效的词条或复习评分'}
    if request_id is not None and (not isinstance(request_id, str) or not 1 <= len(request_id) <= 80):
        return {'err': '无效的复习请求编号'}
    mode = b.get('mode', 'word')
    if mode not in ('word', 'context'):
        return {'err': '无效的复习模式'}
    fields = 'level, known_count, wrong_count, interval_days, due, last_review'
    with db() as c:
        c.execute('BEGIN IMMEDIATE')
        row = c.execute(f'SELECT {fields} FROM words WHERE id=?', (wid,)).fetchone()
        if not row:
            return {'err': '词条已不存在'}
        if request_id:
            previous = c.execute('SELECT word_id, result FROM review_events WHERE request_id=?',
                                 (request_id,)).fetchone()
            if previous:
                if (previous['word_id'], previous['result']) != (wid, result):
                    return {'err': '复习请求编号已被使用'}
                return {'ok': True, 'review': dict(row)}
        now = time.time()
        # Keep the offline rules in sync with review-policy.js.
        interval = min(60, max(1, (row['interval_days'] or 0) * 2)) if result == 2 else result
        due = now + max(1, interval) * 86400
        c.execute('UPDATE words SET level=?, known_count=?, wrong_count=?, last_review=?, '
                  'interval_days=?, due=? WHERE id=?',
                  (result, (row['known_count'] or 0) + (result == 2),
                   (row['wrong_count'] or 0) + (result == 0), now, interval, due, wid))
        if request_id:
            c.execute('INSERT INTO review_events VALUES (?, ?, ?, ?)', (request_id, wid, result, now))
        word = c.execute('SELECT word FROM words WHERE id=?', (wid,)).fetchone()['word']
        import uuid
        c.execute('INSERT INTO learning_events VALUES (?, ?, ?, ?, ?, ?)',
                  (str(uuid.uuid4()), word, result, now, row['last_review'] or 0, mode))
        return {'ok': True, 'review': dict(c.execute(f'SELECT {fields} FROM words WHERE id=?',
                                                    (wid,)).fetchone())}


def main():
    init_db()
    try:
        srv = ThreadingHTTPServer((HOST, PORT), Handler)
    except OSError:
        print('端口 %d 已被占用，生词本可能已在运行，直接打开浏览器…' % PORT)
        webbrowser.open('http://127.0.0.1:%d' % PORT)
        return
    print('六级生词本已启动: http://127.0.0.1:%d   （关闭本窗口即退出）' % PORT)
    if HOST != '127.0.0.1':
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(('10.255.255.255', 1))
            ip = s.getsockname()[0]
            s.close()
            print('手机（同一 Wi-Fi）访问: http://%s:%d' % (ip, PORT))
        except Exception:
            pass
        print('提示：首次使用如弹出防火墙窗口，请勾选"专用网络"并允许。')
    if os.environ.get('NO_BROWSER') != '1':
        threading.Timer(0.6, lambda: webbrowser.open('http://127.0.0.1:%d' % PORT)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print('\n已退出')


if __name__ == '__main__':
    main()
