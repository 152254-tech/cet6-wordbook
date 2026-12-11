/* 六级阅读生词本 - 后台服务工作者
   与本地服务(127.0.0.1:8931)通信、右键菜单、翻译面板（sidePanel / 弹窗兜底） */

const BASE = 'http://127.0.0.1:8931';
let panelWindowId = null;

async function api(path, opts) {
  const r = await fetch(BASE + path, opts);
  return r.json();
}

function post(path, body) {
  return api(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function notify(title, message) {
  try {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: title,
      message: String(message || '').slice(0, 300),
    });
  } catch (e) { /* 忽略 */ }
}

/* ---------- 右键菜单（浏览器内置 PDF 阅读器也能用） ---------- */

chrome.runtime.onInstalled.addListener(() => {
  try { chrome.sidePanel.setOptions({ path: 'panel.html', enabled: true }); } catch (e) {}
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'wb-panel',
      title: '📖 六级生词本 · 查词 / 翻译所选',
      contexts: ['selection'],
    });
  });
});

function classifyText(text) {
  const words = text.split(/\s+/).filter(Boolean).length;
  const core = text.replace(/^[\s"'‘“(.]+/, '').replace(/[\s"'’”).,!?;:]+$/, '');
  const midSentence = /[.!?;]/.test(core) || (core.match(/,/g) || []).length >= 2;
  return (words >= 10 || midSentence) ? 'sentence' : 'phrase';
}

/* PDF 取词常见伪影：孤立字母碎片（如 "o viewed"），掐头去尾时顺手清掉 */
function cleanText(t) {
  t = t.trim().replace(/\s+/g, ' ')
    .replace(/^["'\u2018\u201C(\s]+/, '')
    .replace(/[\s"'\u2019\u201D).,!?;:]+$/, '');
  const parts = t.split(' ');
  if (parts.length >= 2 && /^[A-Za-z]$/.test(parts[0]) && !/^[ai]$/i.test(parts[0])) parts.shift();
  if (parts.length >= 2 && /^[A-Za-z]$/.test(parts[parts.length - 1]) && !/^[ai]$/i.test(parts[parts.length - 1])) parts.pop();
  return parts.join(' ').trim();
}

async function makeCard(rawText) {
  const text = cleanText(rawText || '');
  if (!text || text.length > 400) return null;
  const mode = classifyText(text);
  const d = await api('/api/lookup?q=' + encodeURIComponent(text) + '&mode=' + mode);
  if (!d.found) return null;
  const card = {
    mode: mode,
    word: text,
    phonetic: d.phonetic || '',
    tags: d.tags || [],
    forms: d.forms || [],
    senses: d.senses || [],
    source: d.source || '',
    ts: Date.now(),
  };
  await chrome.storage.session.set({ wbCard: card });
  return card;
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const text = (info.selectionText || '').trim();
  if (!text) return;
  try {
    const card = await makeCard(text);
    if (!card) return notify('没有查到', '词典和机翻都没有结果，请确认生词本服务已启动');
    await openPanel(tab);
  } catch (e) {
    notify('连接失败', '请先启动生词本服务（双击 start.bat）');
  }
});

async function openPanel(tab) {
  // 优先用浏览器侧边栏面板（持久、不打断阅读）
  try {
    if (chrome.sidePanel && tab && tab.id) {
      await chrome.sidePanel.open({ tabId: tab.id });
      return;
    }
  } catch (e) { /* 落到弹窗兜底 */ }
  // 兜底：小窗口（已开着就复用并聚焦，内容由 storage.onChanged 自动刷新）
  try {
    if (panelWindowId != null) {
      await chrome.windows.get(panelWindowId);
      await chrome.windows.update(panelWindowId, { focused: true, drawAttention: true });
      return;
    }
  } catch (e) { panelWindowId = null; }
  try {
    const win = await chrome.windows.create({
      url: chrome.runtime.getURL('panel.html'),
      type: 'popup', width: 420, height: 640, top: 60, left: 60,
    });
    panelWindowId = win.id;
    chrome.windows.onRemoved.addListener(id => {
      if (id === panelWindowId) panelWindowId = null;
    });
  } catch (e) {
    notify('无法打开面板', '请更新浏览器到较新版本');
  }
}

/* ---------- 内容脚本 / 面板 / 弹窗的消息路由 ---------- */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'lookup') {
        return sendResponse(await api('/api/lookup?q=' + encodeURIComponent(msg.q) +
          '&mode=' + (msg.mode || 'phrase')));
      }
      if (msg.type === 'add') return sendResponse(await post('/api/words', msg.body));
      if (msg.type === 'delete') {
        return sendResponse(await post('/api/words/delete', { id: msg.id }));
      }
      if (msg.type === 'cardFor') {
        const card = await makeCard(msg.text);
        return sendResponse({ ok: !!card });
      }
      if (msg.type === 'words') return sendResponse(await api('/api/words'));
      if (msg.type === 'ping') {
        const d = await api('/api/words');
        return sendResponse({ ok: true, count: (d.words || []).length });
      }
      sendResponse({ err: 'unknown message' });
    } catch (e) {
      sendResponse({ err: '服务未启动（双击 start.bat）' });
    }
  })();
  return true; // 异步响应
});
