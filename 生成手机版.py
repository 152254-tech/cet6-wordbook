# -*- coding: utf-8 -*-
"""
生成手机离线版：把当前词库打包成单个 HTML 文件（六级生词本-手机版.html），
微信发送到手机后用浏览器打开即可复习。数据存手机浏览器 localStorage；
手机上复习过的进度可「导出」成 JSON 发回电脑，在电脑端「📥 手机进度」导入合并。
运行：python 生成手机版.py
"""
import json
import os
import re
import sys
import time

sys.stdout.reconfigure(encoding='utf-8') if hasattr(sys.stdout, 'reconfigure') else None
ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ROOT)
import server as srv  # noqa: E402

CACHE_PATH = os.path.join(ROOT, 'mobile_morph_cache.json')
OUT_PATH = os.path.join(ROOT, '六级生词本-手机版.html')

# ---------- 与 app.js 一致的构词规则（Python 版） ----------
SUFFIXES = [
    ('ically', '副词后缀'), ('ation', '名词后缀·动作/结果'), ('ition', '名词后缀'),
    ('tion', '名词后缀·动作/结果'), ('sion', '名词后缀'), ('ment', '名词后缀·结果/手段'),
    ('ness', '名词后缀·性质'), ('able', '形容词后缀·可…的'), ('ible', '形容词后缀·可…的'),
    ('ally', '副词后缀'), ('ical', '形容词后缀'), ('ous', '形容词后缀·多…的'),
    ('ious', '形容词后缀'), ('ive', '形容词后缀·有…性质'), ('ful', '形容词后缀·充满…的'),
    ('less', '形容词后缀·无…的'), ('ance', '名词后缀·状态'), ('ence', '名词后缀·状态'),
    ('ize', '动词后缀·使…化'), ('ise', '动词后缀·使…化'), ('ify', '动词后缀·使…化'),
    ('ic', '形容词后缀'), ('ary', '形容词后缀'), ('ly', '副词后缀·以…方式'),
    ('al', '形容词后缀'), ('er', '名词后缀·…的人/物'), ('or', '名词后缀·…的人/物'),
    ('ing', '现在分词/动名词'),
]
PREFIXES = [
    ('un', '不/相反'), ('re', '再次'), ('in', '不/向内'), ('im', '不'), ('il', '不'), ('ir', '不'),
    ('dis', '相反/去除'), ('pre', '预先'), ('post', '之后'), ('over', '过度'), ('under', '不足/在下'),
    ('sub', '下/次级'), ('trans', '转变/横穿'), ('inter', '之间/相互'), ('anti', '反对'),
    ('auto', '自动/自己'), ('mis', '错误'), ('non', '非'), ('super', '超过'), ('out', '超过'),
    ('de', '去除/向下'), ('ex', '向外/前任'), ('en', '使…'), ('con', '共同'), ('com', '共同'),
    ('pro', '向前'),
]
PREFIXES.sort(key=lambda x: -len(x[0]))


def morph_candidates(word, book):
    steps = []
    cur = word
    for _ in range(3):
        hit = next(((s, d) for s, d in SUFFIXES if cur.endswith(s) and len(cur) - len(s) >= 4), None)
        if not hit:
            break
        suf, desc = hit
        stem = cur[:-len(suf)]
        cands = [{'stem': stem, 'suf': suf}]
        if suf == 'ally':
            cands += [{'stem': stem + 'ic', 'suf': suf}, {'stem': stem + 'al', 'suf': suf},
                      {'stem': stem + 'y', 'suf': suf}]
        if stem.endswith('i'):
            cands.append({'stem': stem[:-1] + 'y', 'suf': suf})
        if suf in ('tion', 'sion'):
            cands.append({'stem': stem[:-1] + 'e', 'suf': suf})
            if stem.endswith('pt'):
                cands += [{'stem': stem[:-2] + 'be', 'suf': suf},
                          {'stem': stem[:-2] + 've', 'suf': suf}]
            if len(cur) - 3 >= 4:
                cands.append({'stem': cur[:-3], 'suf': 'ion'})
        if suf == 'ation':
            cands += [{'stem': stem + 'ate', 'suf': suf}, {'stem': stem[:-1] + 'e', 'suf': suf}]
        if suf == 'ment':
            cands.append({'stem': stem[:-1] + 'e', 'suf': suf})
        cands.append({'stem': stem + 'e', 'suf': suf})
        inb = next((c for c in cands if c['stem'] in book), None)
        base = inb['stem'] if inb else stem
        steps.append({'stem': base, 'suf': suf, 'desc': desc, 'inBook': bool(inb), 'cands': cands})
        cur = base
        if not inb:
            break
    if not steps:
        if len(word) >= 8:
            ph = next(((p, d) for p, d in PREFIXES if word.startswith(p) and len(word) - len(p) >= 4), None)
            if ph and word[len(ph[0]):] in book:
                return {'steps': [], 'pre': {'pre': ph[0], 'desc': ph[1], 'rest': word[len(ph[0]):]}}
        return None
    last = steps[-1]
    pre = None
    ph = next(((p, d) for p, d in PREFIXES if last['stem'].startswith(p) and len(last['stem']) - len(p) >= 4), None)
    if ph and last['stem'][len(ph[0]):] in book:
        pre = {'pre': ph[0], 'desc': ph[1], 'rest': last['stem'][len(ph[0]):]}
    return {'steps': steps, 'pre': pre}


def load_json(path, default):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default


BAD_MEANING = re.compile(r'人名|姓氏|缩写|abbr', re.I)


def resolve_deepest(steps, cache):
    deepest = steps[-1]['stem']
    if deepest in cache:
        return cache[deepest]
    info = None
    for c in sorted(steps[-1]['cands'], key=lambda c: -len(c['stem'])):
        if len(c['stem']) < 3:
            continue
        try:
            d = srv.lookup(c['stem'])
        except Exception:
            break
        if d.get('found') and d.get('source') == 'dict' and d.get('senses') \
                and not BAD_MEANING.search(d['senses'][0]):
            info = {'text': c['stem'], 'meaning': d['senses'][0], 'suf': c['suf']}
            break
    cache[deepest] = info
    with open(CACHE_PATH, 'w', encoding='utf-8') as f:
        json.dump(cache, f, ensure_ascii=False)
    return info


def book_meaning(word, rows_by_word):
    r = rows_by_word.get(word)
    if not r:
        return None
    ms = json.loads(r['meanings'] or '[]')
    return ms[0] if ms else None


def build_morph_text(word, m, info, rows_by_word):
    book = set(rows_by_word)
    anchored = any(s['inBook'] for s in m['steps']) or info is not None \
        or (m['pre'] and m['pre']['rest'] in book)
    if not anchored:
        return ''
    segs = []
    if m['pre']:
        segs.append('%s-(%s)' % (m['pre']['pre'], m['pre']['desc']))
        if not m['steps']:
            meaning = book_meaning(m['pre']['rest'], rows_by_word) or (info or {}).get('meaning')
            t = m['pre']['rest'] + ('(%s)' % meaning if meaning else '')
            segs.append(t)
    steps = m['steps']
    n = len(steps)
    for i in range(n - 1, -1, -1):
        st = steps[i]
        if i == n - 1:
            shown, meaning = st['stem'], book_meaning(st['stem'], rows_by_word)
            if info:
                shown, meaning = info['text'], meaning or info['meaning']
            segs.append(shown + ('(%s)' % meaning if meaning else ''))
            suf = (info or {}).get('suf', st['suf'])
            segs.append('+ %s(%s)' % (suf, st['desc']))
        else:
            segs.append('+ %s(%s)' % (st['suf'], st['desc']))
    return ' '.join(segs)


def main():
    srv.init_db()
    with srv.db() as c:
        rows = c.execute(
            'SELECT w.*, a.title AS article_title FROM words w '
            'LEFT JOIN articles a ON a.id=w.article_id ORDER BY w.id').fetchall()
    words = []
    rows_by_word = {}
    for r in rows:
        rows_by_word[r['word']] = r
        words.append({
            'word': r['word'], 'phonetic': r['phonetic'] or '',
            'meanings': json.loads(r['meanings'] or '[]'),
            'sentence': r['sentence'] or '',
            'article': r['article_title'] or '',
            'level': r['level'] or 0, 'interval_days': r['interval_days'] or 0,
            'due': r['due'] or 0, 'known_count': r['known_count'] or 0,
            'wrong_count': r['wrong_count'] or 0, 'last_review': r['last_review'] or 0,
            'created': r['create_time'] or 0,
        })
    conf = srv.confusables()
    conf_map = {}
    for g in conf['groups']:
        names = [w['word'] for w in g['words']]
        for nm in names:
            conf_map[nm] = names

    # 构词拆解（有道验证，带缓存）
    cache = load_json(CACHE_PATH, {})
    book = set(rows_by_word)
    morphs = {}
    long_words = [w['word'] for w in words if len(w['word']) >= 7]
    done = 0
    t0 = time.time()
    for w in long_words:
        m = morph_candidates(w, book)
        if not m:
            continue
        info = resolve_deepest(m['steps'], cache) if m['steps'] else None
        txt = build_morph_text(w, m, info, rows_by_word)
        if txt:
            morphs[w] = txt
        done += 1
        if done % 20 == 0:
            print('  构词分析 %d/%d (%.0fs)' % (done, len(long_words), time.time() - t0))
    print('构词拆解: %d/%d 个长词' % (len(morphs), len(long_words)))

    data = {
        'generated_at': time.strftime('%Y-%m-%d %H:%M'),
        'words': words,
        'conf': conf_map,
        'morph': morphs,
    }
    data_json = json.dumps(data, ensure_ascii=False).replace('</', '<\\/')

    template = r'''<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>六级生词本·手机版</title>
<style>
:root{--bg:#f6f4ef;--card:#fff;--ink:#2d2a26;--muted:#8a8578;--accent:#3a7d5f;--accent2:#2f6a4f;--soft:#e5f0ea;--line:#e5e1d8;--danger:#c0564f;--warn:#c99a2e}
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
body{font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;background:var(--bg);color:var(--ink);font-size:15px;padding-bottom:64px}
header{background:var(--card);border-bottom:1px solid var(--line);padding:12px 16px;font-weight:700;position:sticky;top:0;z-index:20}
nav{display:flex;background:var(--card);border-bottom:1px solid var(--line);position:sticky;top:47px;z-index:20}
nav button{flex:1;border:none;background:none;padding:11px 0;font-size:14.5px;color:var(--muted)}
nav button.on{color:var(--accent2);font-weight:700;box-shadow:inset 0 -2px 0 var(--accent)}
main{padding:14px 14px 20px;max-width:640px;margin:0 auto}
.view{display:none}.view.on{display:block}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin-bottom:10px}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.btn{border:none;border-radius:10px;padding:11px 18px;font-size:15px;background:var(--accent);color:#fff;cursor:pointer}
.btn:active{background:var(--accent2)}
.btn.g{background:var(--card);border:1px solid var(--line);color:var(--ink);font-size:13.5px;padding:9px 14px}
select,input,textarea{font-family:inherit;font-size:15px;padding:10px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
select{flex:1}
#rev-card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:30px 20px;text-align:center;min-height:280px;display:flex;flex-direction:column;justify-content:center;gap:12px}
.w{font-family:Georgia,serif;font-size:36px;font-weight:700;word-break:break-word}
.w.small{font-size:20px;font-weight:600}
.ph{color:var(--muted);font-family:Georgia,serif}
.lv{font-size:11px;border-radius:4px;padding:1px 7px}.lv0{background:#fdeaea;color:var(--danger)}.lv1{background:#fdf3dd;color:var(--warn)}.lv2{background:var(--soft);color:var(--accent2)}
.ms{line-height:2;font-size:16px}
.ms .p{color:var(--accent2);font-weight:600}
.sent{color:var(--muted);font-style:italic;font-size:13px;line-height:1.7}
.morph{font-size:13px;line-height:1.9;color:var(--ink)}
.morph b{color:var(--accent2)}
.cf{font-size:13px;color:var(--warn);line-height:1.8}
.grades{display:flex;gap:10px;justify-content:center;margin-top:6px}
.grades button{flex:1;border:none;border-radius:12px;padding:13px 0;font-size:15px;color:#fff}
.g0{background:var(--danger)}.g1{background:var(--warn)}.g2{background:var(--accent)}
.ctx{font-family:Georgia,serif;font-size:15px;background:#faf8f3;border-radius:10px;padding:12px;text-align:left;line-height:1.9;color:#55514a}
.ctx .bk{display:inline-block;min-width:64px;border-bottom:2px solid var(--accent);color:transparent}
.drillq{color:var(--muted);font-size:13px;margin-bottom:8px}
.dm{font-size:18px;line-height:1.9;margin-bottom:14px}
.opts{display:grid;grid-template-columns:1fr 1fr;gap:9px}
.opts button{padding:14px 6px;border:1px solid var(--line);border-radius:10px;background:var(--card);font-family:Georgia,serif;font-size:16.5px;cursor:pointer;word-break:break-all}
.opts button.ok{background:var(--accent);border-color:var(--accent);color:#fff}
.opts button.no{background:var(--danger);border-color:var(--danger);color:#fff}
.res{font-weight:700}.res.ok{color:var(--accent)}.res.no{color:var(--danger)}
.pbar{height:6px;background:var(--line);border-radius:3px;overflow:hidden;margin-bottom:6px}
.pbar div{height:100%;background:var(--accent);transition:width .25s}
#ptext{text-align:center;color:var(--muted);font-size:12.5px;margin-bottom:12px}
.wl{display:flex;gap:10px;align-items:flex-start}
.wl .m{flex:1;min-width:0}
.wl .hd{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}
.wl .ww{font-family:Georgia,serif;font-size:17px;font-weight:700}
.wl .mn{margin-top:4px;font-size:14px;line-height:1.7}
.wl .sn{margin-top:3px;color:var(--muted);font-style:italic;font-size:12px;line-height:1.6}
.wl .mt{margin-top:3px;color:var(--muted);font-size:11.5px}
.blur .mn{filter:blur(6px);user-select:none}
.spk{border:1px solid var(--line);background:var(--card);border-radius:12px;font-size:12px;padding:3px 10px;color:var(--accent2)}
textarea#exp{width:100%;height:140px;font-size:12px;font-family:monospace}
.tip{color:var(--muted);font-size:12.5px;line-height:1.8;margin-top:8px}
.empty{text-align:center;color:var(--muted);padding:50px 10px}
</style>
</head>
<body>
<header>📖 六级生词本 <span style="font-weight:400;font-size:12px;color:var(--muted)" id="meta"></span></header>
<div id="envbar"></div>
<nav>
  <button data-v="review" class="on">复习</button>
  <button data-v="book">生词本</button>
  <button data-v="export">进度导出</button>
</nav>
<main>
  <section class="view on" id="v-review">
    <div id="rev-setup">
      <div class="card">
        <div class="row" style="margin-bottom:10px">
          <select id="scope"><option value="due">今日到期</option><option value="unmastered">未掌握</option><option value="difficult">高频错词</option><option value="all">全部</option></select>
          <select id="mode"><option value="word">看词回忆</option><option value="context">例句挖空</option><option value="drill">易混辨析</option></select>
        </div>
        <button class="btn g" id="resume" style="display:none;width:100%;margin-bottom:10px"></button>
        <button class="btn" style="width:100%" id="start">开始复习</button>
        <div class="tip" id="counts"></div>
        <div class="tip">到期模式每轮最多 25 个，先复习旧词，最多加入 5 个新词。其他范围和易混辨析用于练习。</div>
      </div>
    </div>
    <div id="rev-stage" style="display:none">
      <div class="pbar"><div id="pfill"></div></div>
      <div id="ptext"></div>
      <div id="rev-card"></div>
    </div>
    <div id="rev-sum" style="display:none"></div>
  </section>
  <section class="view" id="v-book">
    <div class="row" style="margin-bottom:10px">
      <input id="q" placeholder="搜索单词…" style="flex:1">
      <button class="btn g" id="hidecn">🙈 隐藏中文</button>
    </div>
    <div id="booklist"></div>
  </section>
  <section class="view" id="v-export">
    <div class="card">
      <b>手机复习进度</b>
      <div class="tip">在手机上复习后，点下面按钮生成进度码 → <b>复制全部内容</b> → 通过微信发到电脑 → 在电脑端生词本点「📥 手机进度」粘贴导入。</div>
      <div style="margin-top:10px"><button class="btn" id="genexp" style="width:100%">生成进度码</button></div>
      <textarea id="exp" style="margin-top:10px;display:none" readonly></textarea>
      <button class="btn g" id="copyexp" style="display:none;margin-top:8px;width:100%">复制全部</button>
      <button class="btn g" id="dlbtn" style="display:none;margin-top:8px;width:100%">下载进度文件（推荐）</button>
      <div style="margin-top:16px"><b>导入进度码 / 进度文件内容（恢复进度）</b></div>
      <textarea id="imp" style="margin-top:8px;width:100%;height:110px;font-size:12px;font-family:monospace" placeholder="粘贴之前导出的进度码 JSON"></textarea>
      <button class="btn g" id="impbtn" style="margin-top:8px;width:100%">导入并合并（只取更新的记录）</button>
      <div class="tip" id="impmsg"></div>
    </div>
    <div class="card tip">
      使用说明：本文件是词库的<b>离线快照</b>，手机复习进度保存在本机浏览器里；电脑上新收的词需要重新生成发送。
      想实时同步：手机和电脑连同一 Wi-Fi，运行电脑上的 start-手机局域网.bat，手机浏览器打开提示的网址即可。
    </div>
  </section>
</main>
<script>
__WB_REVIEW_POLICY__
const D = __WB_DATA__;
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s==null?'':s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LS1 = 'wbMobileV1', LS2 = 'wbMobileV1_bk';
let storageOk = true;
function lsGet(k){ try { return localStorage.getItem(k); } catch(e) { storageOk = false; return null; } }
function lsSet(k, v){ try { localStorage.setItem(k, v); return true; } catch(e) { storageOk = false; return false; } }
function seedAll(){
  const srs = {};
  D.words.forEach(w => { srs[w.word] = { level:w.level, interval_days:w.interval_days, due:w.due,
    known_count:w.known_count, wrong_count:w.wrong_count, last_review:w.last_review }; });
  return { srs, created: Date.now() };
}
function newerInto(cur, inc){
  if (!cur || (inc.last_review||0) > (cur.last_review||0)) return inc;
  return cur;
}
let S = (function(){
  // 双键读取 + 逐词合并（防止单键损坏丢全部）
  let stored = null;
  for (const k of [LS1, LS2]) {
    const raw = lsGet(k);
    if (!raw) continue;
    try {
      const s = JSON.parse(raw);
      if (!s || !s.srs) continue;
      if (!stored) { stored = s; continue; }
      for (const w in s.srs) stored.srs[w] = newerInto(stored.srs[w], s.srs[w]);
      const events = new Map([...(stored.events || []), ...(s.events || [])].map(e => [e.id, e]));
      stored.events = [...events.values()];
    } catch(e) {}
  }
  if (stored) {
    // 补充快照里新增的词，不覆盖已有进度
    D.words.forEach(w => {
      if (!stored.srs[w.word]) stored.srs[w.word] = { level:w.level, interval_days:w.interval_days,
        due:w.due, known_count:w.known_count, wrong_count:w.wrong_count, last_review:w.last_review };
    });
    return stored;
  }
  return seedAll();
})();
function save(){
  const j = JSON.stringify(S);
  const a = lsSet(LS1, j), b = lsSet(LS2, j);
  try { sessionStorage.setItem('wbMobileV1_s', j); } catch(e) {}
  return a || b;
}
function live(w){ return Object.assign({}, w, S.srs[w.word] || {}); }
function speak(t){ try { new Audio('https://dict.youdao.com/dictvoice?audio=' + encodeURIComponent(t) + '&type=2').play().catch(()=>{}); } catch(e){} }
$('#meta').textContent = D.generated_at + ' · ' + D.words.length + '词';

/* ---------- 存储体检 + 环境提示 ---------- */
let storageSavedOk = null;
(function envCheck(){
  const bar = $('#envbar');
  const msgs = [];
  if (/MicroMessenger/i.test(navigator.userAgent)) {
    msgs.push(['#fdeaea', '#c0564f', '⚠ 你在微信内置浏览器中打开——关掉后进度会丢失！请点右上角「···」→ 选择浏览器打开，或把文件保存到手机后用系统浏览器打开。']);
  }
  if (location.protocol === 'file:') {
    msgs.push(['#fdf3dd', '#8a6d1a', '本地文件模式：部分浏览器不给本地文件保存数据。建议用系统浏览器或 Chrome/Edge 打开；复习完可在「进度导出」下载进度文件备份。']);
  }
  if (!storageOk) {
    msgs.push(['#fdeaea', '#c0564f', '⚠ 此浏览器禁止本页面保存数据，进度无法记忆！请换用系统浏览器 / Chrome / Edge 打开。']);
  }
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch(e) {}
  bar.innerHTML = msgs.map(m =>
    '<div style="background:' + m[0] + ';color:' + m[1] + ';padding:9px 14px;font-size:12.5px;line-height:1.7">' + m[2] + '</div>'
  ).join('');
  window.__storageOk = storageOk;
})();

/* ---------- 断点续背：保存/恢复复习会话 ---------- */
function saveSession(){
  if (!rv || !rv.active) return;
  S.session = {
    queue: rv.queue.map(w => w.word), idx: rv.idx, mode: rv.mode,
    drill: rv.drill, scope: rv.scope, missedList: rv.missedList, total: rv.total, done: rv.done,
    savedAt: Date.now(),
  };
  return save();
}
function clearSession(){ delete S.session; return save(); }
function restoreSession(){
  const ss = S.session;
  if (!ss || !ss.queue || ss.idx >= ss.queue.length) return false;
  const queue = ss.queue.slice(ss.idx).map(nm => D.words.find(w => w.word === nm)).filter(Boolean);
  if (!queue.length) return false;
  startReview({ queue, mode: ss.mode, drill: ss.drill, scope: ss.scope,
    missedList: ss.missedList || [], total: ss.total, done: ss.done || 0 });
  return true;
}
function startReview(opt){
  rv = { active:true, queue:opt.queue, idx:opt.idx||0, revealed:false,
    mode:opt.mode, drill:opt.drill||null, scope:opt.scope||'due',
    missed:new Set((opt.missedList||[]).map(x => x.w.word)),
    missedList:opt.missedList||[], total:opt.total||opt.queue.length, done:opt.done||0 };
  $('#rev-setup').style.display = 'none';
  $('#rev-sum').style.display = 'none';
  $('#rev-stage').style.display = '';
  showCard();
  saveSession();
}

/* ---------- 导航 ---------- */
$$('nav button').forEach(b => b.addEventListener('click', () => {
  $$('nav button').forEach(x => x.classList.toggle('on', x === b));
  $$('.view').forEach(v => v.classList.toggle('on', v.id === 'v-' + b.dataset.v));
  if (b.dataset.v === 'review') showSetup();
  if (b.dataset.v === 'book') renderBook();
}));

/* ---------- 复习 ---------- */
let rv = null;
function showSetup(){
  const now = Date.now()/1000;
  const due = D.words.filter(w => (S.srs[w.word].due||0) <= now);
  const old = due.filter(w => S.srs[w.word].last_review).length;
  const un = D.words.filter(w => (S.srs[w.word].level||0) < 2).length;
  $('#counts').textContent = '到期旧词 ' + old + ' · 待学新词 ' + (due.length-old) + ' · 未掌握 ' + un + ' · 共 ' + D.words.length + ' 词'
    + '。' + ReviewPolicy.stats(S.events, now)
    + (storageSavedOk === false ? ' · ⚠ 存储不可写' : '');
  // 断点续背按钮
  const ss = S.session;
  const btn = $('#resume');
  if (ss && ss.queue && ss.idx < ss.queue.length) {
    const left = ss.queue.length - ss.idx;
    const ago = Math.max(1, Math.round((Date.now() - (ss.savedAt||Date.now()))/60000));
    btn.textContent = '▶ 继续上次复习（第 ' + (ss.idx+1) + ' 张 / 共 ' + ss.queue.length + '，' + ago + ' 分钟前中断）';
    btn.style.display = '';
    btn.onclick = () => { if (!restoreSession()) { btn.style.display = 'none'; } };
  } else {
    btn.style.display = 'none';
  }
  $('#rev-setup').style.display = '';
  $('#rev-stage').style.display = 'none';
  $('#rev-sum').style.display = 'none';
}
$('#start').addEventListener('click', startBatch);
function startBatch(){
  const scope = $('#scope').value, mode = $('#mode').value, now = Date.now()/1000;
  const list = ReviewPolicy.batch(D.words.map(live), scope, mode, D.conf, now, 25);
  if (!list.length) { alert('这个范围没有需要复习的词'); return; }
  let drill = null;
  if (mode === 'drill') {
    drill = {};
    list.forEach(w => {
      const others = D.conf[w.word].filter(x => x !== w.word).slice(0, 3);
      const opts = [w.word, ...others];
      for (let i = opts.length-1; i > 0; i--) { const j = Math.floor(Math.random()*(i+1)); [opts[i],opts[j]]=[opts[j],opts[i]]; }
      drill[w.word] = opts;
    });
  }
  startReview({ queue:list, mode, scope, drill });
}
function prog(){
  $('#pfill').style.width = (rv.total ? rv.done/rv.total*100 : 0) + '%';
  $('#ptext').textContent = '已通过 ' + rv.done + '/' + rv.total + (rv.queue.length-rv.idx > 0 ? ' · 还剩 ' + (rv.queue.length-rv.idx) + ' 个' : '');
}
function showCard(){
  const w = rv.queue[rv.idx];
  rv.revealed = false; drillPickPending = null;
  prog();
  const c = $('#rev-card');
  const isDrill = rv.mode === 'drill';
  const masked = rv.mode === 'context' && ReviewPolicy.mask(w.sentence, w.word);
  const ctx = masked ? '<div class="ctx">' + esc(masked) + '</div>' : '';
  if (isDrill) {
    const ms = w.meanings.slice(0,3).map(m => '<div>' + sp(m) + '</div>').join('');
    const opts = (rv.drill[w.word]||[w.word]).map(o => '<button data-w="' + esc(o) + '">' + esc(o) + '</button>').join('');
    c.innerHTML = '<div class="drillq">选出与释义对应的单词（' + (rv.idx+1) + '）</div>'
      + '<div class="dm">' + ms + '</div><div class="opts">' + opts + '</div>';
    $$('#rev-card .opts button').forEach(b => b.addEventListener('click', () => drillPick(b)));
    return;
  }
  c.innerHTML = '<div id="rev-prompt"' + (masked ? ' style="display:none"' : '') + '>'
    + '<div class="w' + (w.word.length>18?' small':'') + '">' + (masked ? '' : esc(w.word)) + '</div>'
    + '<div class="ph">' + (w.phonetic ? '/'+esc(w.phonetic)+'/' : '') + '</div>'
    + '<button class="spk" id="rev-say">🔊 朗读</button></div>'
    + ctx
    + '<div id="back" style="display:none"></div>'
    + '<button class="btn" id="reveal" style="margin-top:6px">' + (masked ? '核对单词和释义' : '显示中文') + '</button>'
    + '<div class="grades" id="gr" style="display:none">'
    + '<button class="g0">😵 不认识</button><button class="g1">🤔 模糊</button><button class="g2">✅ 认识</button></div>';
  $('#reveal').addEventListener('click', reveal);
  $('#rev-say').addEventListener('click', () => speak(w.word));
  $$('#gr button').forEach((b,i) => b.addEventListener('click', () => grade(i)));
}
function sp(m){ return esc(m).replace(/^([a-z]{1,4}\.)\s/, '<span class="p">$1</span> '); }
function backHtml(w){
  const ms = w.meanings.map(m => '<div>' + sp(m) + '</div>').join('') || '<span style="color:var(--muted)">（未填释义）</span>';
  const morph = D.morph[w.word] ? '<div class="morph">🧩 ' + esc(D.morph[w.word]) + '</div>' : '';
  const grp = (D.conf[w.word]||[]).filter(x => x !== w.word);
  const cf = grp.length ? '<div class="cf">⚠ 易混：' + grp.map(esc).join('、') + '</div>' : '';
  const sent = w.sentence ? '<div class="sent">文中：' + esc(w.sentence) + '</div>' : '';
  return '<div class="ms">' + ms + '</div>' + sent + morph + cf;
}
function reveal(){
  if (!rv.active || rv.revealed) return;
  rv.revealed = true;
  const w = rv.queue[rv.idx];
  $('#rev-prompt .w').textContent = w.word;
  $('#rev-prompt').style.display = '';
  $('#back').innerHTML = backHtml(w);
  $('#back').style.display = '';
  const r = $('#reveal'); if (r) r.style.display = 'none';
  $('#gr').style.display = 'flex';
}
let drillPickPending = null;
function drillPick(btn){
  if (!rv.active || rv.revealed) return;
  rv.revealed = true;
  const w = rv.queue[rv.idx];
  const ok = btn.dataset.w.toLowerCase() === w.word.toLowerCase();
  drillPickPending = { w, result: ok ? 2 : 0 };
  $$('#rev-card .opts button').forEach(b => {
    if (b.dataset.w.toLowerCase() === w.word.toLowerCase()) b.classList.add('ok');
    else if (b === btn) b.classList.add('no');
  });
  const c = $('#rev-card');
  c.insertAdjacentHTML('beforeend', '<div id="back" style="display:none"></div>'
    + '<div class="res ' + (ok?'ok':'no') + '">' + (ok?'✓ 答对了':'✗ 正确答案：'+esc(w.word)) + '</div>'
    + '<button class="btn" id="dnext">下一个</button>');
  $('#back').innerHTML = backHtml(w);
  $('#back').style.display = '';
  $('#dnext').addEventListener('click', drillNext);
  btn.blur();
}
async function drillNext(){
  const p = drillPickPending; if (!p) return;
  drillPickPending = null;
  await applyGrade(p.w, p.result);
}
async function grade(i){
  if (!rv.active || !rv.revealed || rv.mode === 'drill') return;
  const w = rv.queue[rv.idx];
  await applyGrade(w, i);
}
async function applyGrade(w, result){
  const retry = rv.missed.has(w.word);
  if (ReviewPolicy.schedules(rv.scope, rv.mode, retry)) {
    const now = Date.now()/1000;
    const previous = S.srs[w.word];
    S.events = (S.events || []).concat(ReviewPolicy.event(w.word, result, previous, rv.mode, now));
    S.srs[w.word] = ReviewPolicy.next(previous, result, now);
  }
  if (result === 2) {
    rv.done++;
  } else if (!retry) {
    rv.missed.add(w.word);
    rv.missedList.push({w, result});
    rv.queue.push(w);
  }
  rv.idx++;
  const finished = rv.idx >= rv.queue.length;
  storageSavedOk = finished ? clearSession() : saveSession();
  if (!storageSavedOk) alert('复习进度暂存在页面内，请在关闭前导出进度。');
  if (finished) return summary();
  showCard();
}
function summary(){
  rv.active = false;
  $('#rev-stage').style.display = 'none';
  const box = $('#rev-sum'); box.style.display = '';
  const missed = rv.missedList;
  const n0 = missed.filter(x => x.result===0).length, n1 = missed.filter(x => x.result===1).length;
  const more = ReviewPolicy.schedules(rv.scope, rv.mode, false) &&
    D.words.some(w => (S.srs[w.word].due || 0) <= Date.now()/1000);
  box.innerHTML = '<div class="card" style="text-align:center">'
    + '<h2 style="margin-bottom:10px">本轮完成 🎉</h2>'
    + '<div class="row" style="justify-content:center;gap:22px;margin-bottom:8px">'
    + '<span>一次通过 <b style="color:var(--accent)">' + (rv.total-missed.length) + '</b></span>'
    + '<span>不认识 <b style="color:var(--danger)">' + n0 + '</b></span>'
    + '<span>模糊 <b style="color:var(--warn)">' + n1 + '</b></span></div>'
    + (missed.length
      ? '<div class="tip">' + missed.map(x => esc(x.w.word)).join('、') + '</div>'
        + '<button class="btn" id="again" style="width:100%;margin-top:8px">再来一轮没掌握的（' + missed.length + '）</button>'
      : '<div class="tip">全部一次通过，漂亮！</div>')
    + (more ? '<button class="btn g" id="nextbatch" style="width:100%;margin-top:8px">继续下一批</button>' : '')
    + '<button class="btn g" id="backsetup" style="width:100%;margin-top:8px">返回</button></div>';
  const a = $('#again');
  if (a) a.addEventListener('click', () => {
    const list = missed.map(x => x.w);
    startReview({ queue:list, mode:rv.mode, drill:rv.drill, scope:'practice' });
  });
  if (more) {
    $('#nextbatch').addEventListener('click', () => {
      $('#scope').value = 'due';
      $('#mode').value = rv.mode;
      startBatch();
    });
  }
  $('#backsetup').addEventListener('click', showSetup);
}

/* ---------- 生词本 ---------- */
let hideCn = false;
$('#hidecn').addEventListener('click', () => {
  hideCn = !hideCn;
  $('#hidecn').textContent = hideCn ? '👁 显示中文' : '🙈 隐藏中文';
  renderBook();
});
$('#q').addEventListener('input', renderBook);
function lvText(l){ return l>=2 ? '<span class="lv lv2">已掌握</span>' : l===1 ? '<span class="lv lv1">模糊</span>' : '<span class="lv lv0">生词</span>'; }
function renderBook(){
  const kw = $('#q').value.trim().toLowerCase();
  const now = Date.now()/1000;
  const list = D.words.map(live).filter(w => !kw || w.word.includes(kw));
  $('#booklist').innerHTML = list.length ? '' : '<div class="empty">没有匹配的词</div>';
  const frag = [];
  list.forEach(w => {
    const due = w.last_review ? ((w.due||0) <= now ? '今天该复习' : Math.ceil(((w.due||0)-now)/86400) + '天后复习') : '';
    frag.push('<div class="card wl' + (hideCn?' blur':'') + '"><div class="m"><div class="hd">'
      + '<span class="ww">' + esc(w.word) + '</span>'
      + '<span class="ph">' + (w.phonetic?'/'+esc(w.phonetic)+'/':'') + '</span>' + lvText(w.level)
      + (due ? '<span class="lv lv1">' + due + '</span>' : '')
      + '</div><div class="mn">' + w.meanings.map(m => '<div>' + sp(m) + '</div>').join('') + '</div>'
      + (w.sentence ? '<div class="sn">文中：' + esc(w.sentence) + '</div>' : '')
      + (D.morph[w.word] ? '<div class="mt">🧩 ' + esc(D.morph[w.word]) + '</div>' : '')
      + '</div><button class="spk" onclick="speak(\'' + esc(w.word).replace(/'/g,'') + '\')">🔊</button></div>');
  });
  $('#booklist').insertAdjacentHTML('beforeend', frag.join(''));
}

/* ---------- 导出 ---------- */
$('#genexp').addEventListener('click', () => {
  const data = { exported_at: Date.now()/1000, exported_str: new Date().toLocaleString(), progress: S.srs, events: S.events || [], version: 2 };
  const ta = $('#exp');
  ta.value = JSON.stringify(data);
  ta.style.display = '';
  $('#copyexp').style.display = '';
  $('#dlbtn').style.display = '';
});
$('#dlbtn').addEventListener('click', () => {
  const data = { exported_at: Date.now()/1000, progress: S.srs, events: S.events || [], version: 2 };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '生词本进度-' + new Date().toISOString().slice(0,10) + '.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  $('#impmsg').textContent = '已下载到手机「下载」文件夹，可通过微信发回电脑导入';
});
$('#impbtn').addEventListener('click', () => {
  const raw = $('#imp').value.trim();
  if (!raw) { $('#impmsg').textContent = '请先粘贴进度码 JSON'; return; }
  let j;
  try { j = JSON.parse(raw); } catch(e) { $('#impmsg').textContent = '⚠ 不是有效的 JSON'; return; }
  try {
    const result = ReviewPolicy.merge(S, j);
    const previous = S;
    S = result.state;
    if (!save()) {
      S = previous;
      throw new Error('保存失败，请重试或导出当前进度');
    }
    $('#impmsg').textContent = '✓ 已合并 ' + result.merged + ' 个词，新增 ' + result.added + ' 条复习历史';
  } catch (e) {
    $('#impmsg').textContent = '⚠ ' + e.message;
    return;
  }
  showSetup();
});
$('#copyexp').addEventListener('click', () => {
  const ta = $('#exp');
  ta.select(); ta.setSelectionRange(0, 999999);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch(e) {}
  if (!ok && navigator.clipboard) { navigator.clipboard.writeText(ta.value).then(()=>alert('已复制')); return; }
  alert(ok ? '已复制，去微信粘贴发送到电脑' : '请手动长按全选复制');
});

showSetup();
</script>
</body>
</html>
'''

    with open(os.path.join(ROOT, 'miniprogram', 'utils', 'review-policy.js'), encoding='utf-8') as f:
        policy = f.read()
    html = template.replace('__WB_REVIEW_POLICY__', policy).replace('__WB_DATA__', data_json)
    with open(OUT_PATH, 'w', encoding='utf-8') as f:
        f.write(html)
    print('已生成:', OUT_PATH, '(%.0f KB, %d 词, %d 组易混词, %d 条构词)' % (
        os.path.getsize(OUT_PATH) / 1024, len(words), len(conf['groups']), len(morphs)))


if __name__ == '__main__':
    main()
