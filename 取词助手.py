# -*- coding: utf-8 -*-
"""
全局划词收词助手 —— 有道"Ctrl+C 取词"模式的生词本版
在任意程序（包括桌面 PDF 阅读器、Word、网页）里选中文字，按一下 Ctrl+C，
鼠标旁会弹出收词小窗：勾选释义 → 「＋加入生词本」，Esc 或点关闭收起。
自动启动本地服务，也可以复用 start.bat 已启动的服务。关闭状态窗口退出助手。
"""
import ctypes
import json
import os
import queue
import re
import threading
import time
import tkinter as tk
from tkinter import messagebox
import urllib.parse
import urllib.request
import webbrowser

BASE = 'http://127.0.0.1:8931'
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
UA = {'User-Agent': 'Mozilla/5.0 WordBookHelper/1.0'}

TAG_MAP = {'CET4': '四级', 'CET6': '六级', '考研': '考研', 'TOEFL': '托福',
           'IELTS': '雅思', 'GRE': 'GRE', 'GMAT': 'GMAT', '商务英语': '商务'}


def api_get(path):
    with OPENER.open(urllib.request.Request(BASE + path, headers=UA), timeout=10) as r:
        return json.loads(r.read().decode('utf-8'))


def api_post(path, body):
    data = json.dumps(body).encode('utf-8')
    req = urllib.request.Request(BASE + path, data=data,
                                 headers={**UA, 'Content-Type': 'application/json'})
    with OPENER.open(req, timeout=10) as r:
        result = json.loads(r.read().decode('utf-8'))
    if result.get('err') or result.get('ok') is False:
        raise RuntimeError(result.get('err') or result.get('msg') or '保存失败')
    return result


def clean_text(t):
    """清洗取词结果：去首尾引号标点、合并空白、去掉 PDF 取词带出的孤立字母碎片"""
    t = t.strip().replace('\r', ' ').replace('\n', ' ')
    t = re.sub(r'\s+', ' ', t)
    t = re.sub(r'^["\'\u2018\u201C(\s]+', '', t)
    t = re.sub(r'[\s"\'\u2019\u201D).,!?;:]+$', '', t)
    parts = t.split(' ')
    if len(parts) >= 2 and re.fullmatch(r'[A-Za-z]', parts[0]) \
            and parts[0].lower() not in ('a', 'i'):
        parts.pop(0)
    if len(parts) >= 2 and re.fullmatch(r'[A-Za-z]', parts[-1]) \
            and parts[-1].lower() not in ('a', 'i'):
        parts.pop()
    return ' '.join(parts).strip()


def classify_text(t):
    words = len([w for w in t.split(' ') if w])
    core = re.sub(r'^[\s"\'‘“(.]+', '', t)
    core = re.sub(r'[\s"\'’”).,!?;:]+$', '', core)
    mid_sentence = re.search(r'[.!?;]', core) or len(re.findall(r',', core)) >= 2
    return 'sentence' if (words >= 10 or mid_sentence) else 'phrase'


def valid_selection(t):
    return bool(t) and len(t) <= 400 and bool(re.search(r'[A-Za-z]', t)) and re.fullmatch(
        r'[A-Za-z0-9](?:[A-Za-z0-9\s\.,!?\-;:\'\u2019\u2018\u201C\u201D()%\u2013\u2014\u2026\u4e00-\u9fff]*[A-Za-z0-9.!?)%\u2014\u4e00-\u9fff])?', t)


class Helper:
    def __init__(self):
        self.q = queue.Queue()
        self.root = tk.Tk()
        self.root.title('六级取词助手')
        self.root.geometry('460x240')
        self.root.minsize(400, 220)
        self.status = tk.StringVar(value='正在启动取词监听和本地服务…')
        tk.Label(self.root, text='六级取词助手', font=('Microsoft YaHei', 15, 'bold')).pack(pady=(18, 8))
        tk.Label(self.root, textvariable=self.status, wraplength=420,
                 font=('Microsoft YaHei', 10), justify='left').pack(padx=18)
        tk.Label(self.root, text='在 PDF、Word 或网页中选中英文，再按 Ctrl+C。\n查词需要联网。此窗口可以最小化，关闭即退出助手。',
                 font=('Microsoft YaHei', 10), justify='left').pack(padx=18, pady=12)
        row = tk.Frame(self.root)
        row.pack()
        tk.Button(row, text='打开生词本', command=lambda: webbrowser.open(BASE)).pack(side='left', padx=6)
        tk.Button(row, text='最小化', command=self.root.iconify).pack(side='left', padx=6)
        self.screen_w = self.root.winfo_screenwidth()
        self.screen_h = self.root.winfo_screenheight()
        self.win = None
        self.last = {'text': '', 'ts': 0.0}
        self.request_id = 0
        self.service = None
        self.hotkey = None
        self.root.protocol('WM_DELETE_WINDOW', self.stop)

    def prepare_service(self):
        try:
            api_get('/api/words')
        except Exception:
            try:
                import server
                server.init_db()
                service = server.ThreadingHTTPServer(('127.0.0.1', 8931), server.Handler)
                self.service = service
                threading.Thread(target=service.serve_forever, daemon=True).start()
            except OSError:
                # A second launcher may have started the service concurrently.
                try:
                    api_get('/api/words')
                except Exception as error:
                    self.q.put(('status', '本地服务无法连接，请打开 start.bat 查看报错。' + str(error)))
                    return
            except Exception as error:
                self.q.put(('status', '本地服务启动失败：' + str(error)))
                return
        self.q.put(('status', '✓ 取词助手已就绪。选中英文后按 Ctrl+C 试一下。'))

    def stop(self):
        if self.hotkey is not None:
            import keyboard
            keyboard.remove_hotkey(self.hotkey)
        if self.service:
            self.service.shutdown()
            self.service.server_close()
        self.root.destroy()

    # ---------- 后台线程：键盘钩子 + 查词 ----------

    def on_copy(self):
        def grab():
            time.sleep(0.35)  # 等源程序把选中内容写进剪贴板
            try:
                import pyperclip
                text = clean_text(pyperclip.paste() or '')
            except Exception:
                return
            if not valid_selection(text):
                return
            now = time.time()
            if text == self.last['text'] and now - self.last['ts'] < 2.0:
                return  # 同样的内容短时间内不重复弹
            self.last = {'text': text, 'ts': now}
            x, y = self.cursor_pos()
            self.q.put(('lookup', text, x, y))
        threading.Thread(target=grab, daemon=True).start()

    @staticmethod
    def cursor_pos():
        class POINT(ctypes.Structure):
            _fields_ = [('x', ctypes.c_long), ('y', ctypes.c_long)]
        pt = POINT()
        ctypes.windll.user32.GetCursorPos(ctypes.byref(pt))
        return pt.x, pt.y

    def lookup_worker(self, request_id, text, x, y):
        mode = classify_text(text)
        try:
            d = api_get('/api/lookup?q=%s&mode=%s' % (urllib.parse.quote(text), mode))
        except Exception as e:
            d = {'found': False, 'err': str(e)}
        self.q.put(('card', request_id, d, text, x, y, mode))

    # ---------- 主线程：轮询事件 + 弹窗 ----------

    def poll(self):
        try:
            while True:
                kind, *rest = self.q.get_nowait()
                if kind == 'lookup':
                    self.request_id += 1
                    self.status.set('正在查询：' + rest[0])
                    threading.Thread(target=self.lookup_worker,
                                     args=(self.request_id, *rest), daemon=True).start()
                elif kind == 'card':
                    request_id, *card = rest
                    if request_id == self.request_id:
                        self.status.set('查询完成。可以继续选词并按 Ctrl+C。')
                        self.show_card(*card)
                elif kind == 'status':
                    self.status.set(rest[0])
        except queue.Empty:
            pass
        self.root.after(120, self.poll)

    def show_card(self, d, text, x, y, mode):
        self.close_win()
        win = tk.Toplevel(self.root)
        self.win = win
        win.overrideredirect(True)
        win.attributes('-topmost', True)
        frame = tk.Frame(win, bg='white', highlightthickness=1,
                         highlightbackground='#3a7d5f')
        frame.pack(fill='both', expand=True)
        inner = tk.Frame(frame, bg='white')
        inner.pack(fill='both', expand=True, padx=12, pady=10)
        tk.Button(inner, text='× 关闭', bg='white', relief='flat', command=self.close_win).pack(anchor='e')
        vars_ = []

        def close(event=None):
            self.close_win()
        win.bind('<Escape>', close)

        if not d.get('found'):
            msg = '查询失败，请检查网络及本地服务。' + d.get('err', '') if 'err' in d \
                else '词典和机翻都没有查到这个词'
            tk.Label(inner, text=text, bg='white', fg='#8a8578',
                     font=('Microsoft YaHei', 11, 'bold'), wraplength=330).pack(anchor='w')
            tk.Label(inner, text=msg, bg='white', fg='#c0564f',
                     font=('Microsoft YaHei', 10), wraplength=330).pack(anchor='w', pady=(6, 0))
        elif mode == 'sentence':
            tk.Label(inner, text='🈯 句子翻译（机翻）', bg='white', fg='#2f6a4f',
                     font=('Microsoft YaHei', 10, 'bold')).pack(anchor='w')
            tk.Label(inner, text=(d.get('senses') or [''])[0], bg='#e5f0ea', fg='#2d2a26',
                     font=('Microsoft YaHei', 11), wraplength=330, justify='left',
                     padx=8, pady=6).pack(anchor='w', fill='x', pady=(6, 0))
            row = tk.Frame(inner, bg='white')
            row.pack(anchor='w', pady=(10, 0))

            def add_sent():
                try:
                    r = api_post('/api/words', {'word': text, 'phonetic': '',
                                                'meanings': [d['senses'][0]]})
                    lbl.config(text='✓ 已收进生词本' if r.get('ok') else '加入失败')
                except Exception:
                    lbl.config(text='服务未启动')
            btn = tk.Button(row, text='也收进生词本', bg='#3a7d5f', fg='white',
                            relief='flat', font=('Microsoft YaHei', 10), command=add_sent)
            btn.pack(side='left')
            lbl = tk.Label(row, text='', bg='white', fg='#3a7d5f',
                           font=('Microsoft YaHei', 9))
            lbl.pack(side='left', padx=8)
        else:
            head = tk.Frame(inner, bg='white')
            head.pack(anchor='w', fill='x')
            tk.Label(head, text=text, bg='white', fg='#2d2a26',
                     font=('Georgia', 15, 'bold')).pack(side='left')
            if d.get('phonetic'):
                tk.Label(head, text='/' + d['phonetic'] + '/', bg='white', fg='#8a8578',
                         font=('Georgia', 10)).pack(side='left', padx=6)
            tags = '  '.join(TAG_MAP.get(t, t) for t in (d.get('tags') or [])[:3])
            if tags:
                tk.Label(head, text=tags, bg='white', fg='#b06a12',
                         font=('Microsoft YaHei', 8, 'bold')).pack(side='left', padx=6)
            senses = d.get('senses') or []
            for i, s in enumerate(senses[:8]):
                v = tk.BooleanVar(value=i < 3)
                vars_.append((v, s))
                tk.Checkbutton(inner, text=s, variable=v, bg='white', fg='#2d2a26',
                               font=('Microsoft YaHei', 10), anchor='w', justify='left',
                               wraplength=320, activebackground='white').pack(fill='x')
            if (d.get('forms') or []):
                tk.Label(inner, text='词形：' + '；'.join(d['forms']), bg='white',
                         fg='#8a8578', font=('Microsoft YaHei', 9),
                         wraplength=330, justify='left').pack(anchor='w')
            row = tk.Frame(inner, bg='white')
            row.pack(anchor='w', pady=(8, 0))
            status = tk.Label(row, text='', bg='white', fg='#3a7d5f',
                              font=('Microsoft YaHei', 9))

            def add():
                picked = [s for v, s in vars_ if v.get()]
                if not picked:
                    status.config(text='请先勾选释义', fg='#c0564f')
                    return
                try:
                    r = api_post('/api/words', {'word': text, 'phonetic': d.get('phonetic', ''),
                                                'meanings': picked})
                    status.config(text='✓ 已在生词本' if r.get('exists') else '✓ 已加入生词本',
                                  fg='#3a7d5f')
                    win.after(1200, close)
                except Exception:
                    status.config(text='服务未启动，请先双击 start.bat', fg='#c0564f')
            tk.Button(row, text='＋ 加入生词本', bg='#3a7d5f', fg='white', relief='flat',
                      font=('Microsoft YaHei', 10), command=add).pack(side='left')
            tk.Button(row, text='×', bg='white', fg='#8a8578', relief='flat',
                      font=('Microsoft YaHei', 11), command=close).pack(side='left', padx=8)
            status.pack(side='left', padx=6)

        win.update_idletasks()
        w, h = win.winfo_reqwidth() + 4, win.winfo_reqheight() + 4
        wx = min(max(4, x + 14), self.screen_w - w - 8)
        wy = min(max(4, y + 16), self.screen_h - h - 40)
        win.geometry('+%d+%d' % (wx, wy))
        # Close only this card, even if a later lookup has opened another card.
        win.after(30000, lambda: self.close_win() if self.win is win else None)

    def close_win(self):
        if self.win:
            try:
                self.win.destroy()
            except Exception:
                pass
            self.win = None

    def run(self):
        import keyboard
        self.hotkey = keyboard.add_hotkey('ctrl+c', self.on_copy)
        threading.Thread(target=self.prepare_service, daemon=True).start()
        self.poll()
        self.root.mainloop()


if __name__ == '__main__':
    print('取词助手运行中：任意程序里选中文字后按 Ctrl+C 即可弹出收词窗（Esc 关闭）。')
    print('状态窗口将显示启动结果，本地服务会自动准备。关闭助手窗口即退出。')
    try:
        Helper().run()
    except Exception as error:
        import traceback
        log_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), '取词助手错误.log')
        with open(log_path, 'w', encoding='utf-8') as log:
            traceback.print_exc(file=log)
        messagebox.showerror('取词助手启动失败', str(error) + '\n详细错误已保存到：' + log_path)
        raise
