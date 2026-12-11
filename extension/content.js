/* 六级阅读生词本 - 内容脚本
   普通网页：划词弹出查词框（与本地应用同款交互），一键加入生词本。
   使用 Shadow DOM 避免与页面样式互相污染。 */
(() => {
  if (window.__wbExtInjected) return;
  window.__wbExtInjected = true;

  const TAG_MAP = { CET4: '四级', CET6: '六级', 考研: '考研', TOEFL: '托福', IELTS: '雅思', GRE: 'GRE', GMAT: 'GMAT', 商务英语: '商务' };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let enabled = true;
  try { chrome.storage.sync.get(['enabled'], d => { enabled = d.enabled !== false; }); } catch (e) {}
  try {
    chrome.storage.onChanged.addListener(d => {
      if ('enabled' in d) enabled = d.enabled.newValue !== false;
    });
  } catch (e) {}

  /* ---------- 弹窗 DOM（Shadow DOM） ---------- */
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;';
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
  .wb-pop {
    position: fixed; width: 430px; max-width: calc(100vw - 24px); max-height: 70vh;
    overflow-y: auto; background: #fff; border-radius: 12px; border: 1px solid #e5e1d8;
    box-shadow: 0 10px 34px rgba(40,40,30,.18); padding: 14px 16px; font-size: 14px;
    color: #2d2a26; font-family: "Microsoft YaHei", system-ui, sans-serif; pointer-events: auto;
  }
  .wb-head { display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
  .wb-head b { font-size: 19px; font-family: Georgia, serif; }
  .wb-phon { color: #8a8578; font-family: Georgia, serif; }
  .wb-tags { display: inline-flex; gap: 4px; }
  .wb-tag { background: #e5f0ea; color: #2f6a4f; border-radius: 4px; font-size: 11px; padding: 1px 6px; }
  .wb-tag.cet6 { background: #fdeeda; color: #b06a12; font-weight: 700; }
  .wb-x { margin-left: auto; border: none; background: none; font-size: 20px; color: #8a8578; cursor: pointer; line-height: 1; }
  .wb-sense { display: flex; gap: 8px; align-items: baseline; padding: 2px 4px; border-radius: 6px; cursor: pointer; }
  .wb-sense:hover { background: #e5f0ea; }
  .wb-sense input { accent-color: #3a7d5f; }
  .wb-pos { color: #2f6a4f; font-weight: 600; white-space: nowrap; }
  .wb-wfs { color: #8a8578; font-size: 12.5px; margin-top: 6px; }
  .wb-mt { font-size: 15.5px; line-height: 1.85; padding: 8px 10px; background: #e5f0ea; border-radius: 8px; }
  .wb-sent { margin-top: 10px; padding: 8px 10px; background: #faf8f3; border-radius: 8px; color: #8a8578; font-size: 12.5px; line-height: 1.7; font-style: italic; }
  .wb-sent b { color: #2f6a4f; font-style: normal; }
  .wb-actions { display: flex; gap: 8px; margin-top: 12px; align-items: center; flex-wrap: wrap; }
  .wb-btn { background: #3a7d5f; color: #fff; border: none; padding: 8px 16px; border-radius: 8px; font-size: 14px; cursor: pointer; }
  .wb-btn:hover { background: #2f6a4f; }
  .wb-btn.ghost { background: transparent; border: 1px solid #e5e1d8; color: #2d2a26; }
  .wb-btn.ghost:hover { border-color: #3a7d5f; color: #2f6a4f; }
  .wb-loading { color: #8a8578; padding: 10px 0; }
  .wb-spk { border: 1px solid #e5e1d8; background: #fff; border-radius: 12px; font-size: 12px; padding: 2px 9px; color: #2f6a4f; cursor: pointer; }
  .wb-spk:hover { background: #e5f0ea; }
  .wb-toast { position: fixed; bottom: 34px; left: 50%; transform: translateX(-50%); background: #2d2a26; color: #fff; padding: 9px 20px; border-radius: 20px; font-size: 14px; z-index: 2147483647; }
  .wb-more { color: #8a8578; font-size: 13px; cursor: pointer; margin-top: 6px; }
  `;
  shadow.appendChild(style);

  let box = null;
  let lastRect = null;

  function placeBox() {
    if (!box || !lastRect) return;
    const rect = lastRect;
    const w = box.offsetWidth || 430, h = box.offsetHeight;
    let left = Math.min(Math.max(8, rect.left), window.innerWidth - w - 12);
    let top = rect.bottom + 8;
    if (top + h > window.innerHeight - 10) top = Math.max(8, rect.top - h - 8);
    box.style.left = left + 'px';
    box.style.top = top + 'px';
  }
  let toastEl = null;
  let popupSeq = 0;

  function toast(msg, ms = 2000) {
    if (toastEl) toastEl.remove();
    toastEl = document.createElement('div');
    toastEl.className = 'wb-toast';
    toastEl.textContent = msg;
    shadow.appendChild(toastEl);
    setTimeout(() => { toastEl && toastEl.remove(); toastEl = null; }, ms);
  }

  function hidePopup() {
    if (box) { box.remove(); box = null; }
  }

  function senseLabel(s) {
    const m = s.match(/^([a-z]{1,4}\.)\s*(.*)$/);
    return m ? `<span class="wb-pos">${esc(m[1])}</span><span>${esc(m[2])}</span>`
             : `<span>${esc(s)}</span>`;
  }

  function speak(text, accent = 'us') {
    if (!text) return;
    try {
      const a = new Audio('https://dict.youdao.com/dictvoice?audio=' +
        encodeURIComponent(text) + '&type=' + (accent === 'uk' ? 1 : 2));
      a.play().catch(() => {});
    } catch (e) {}
  }

  /* ---------- 选中判定（与应用内同款规则） ---------- */
  function classifySelection(t) {
    const words = t.split(/\s+/).filter(Boolean).length;
    const core = t.replace(/^[\s"'‘“(.]+/, '').replace(/[\s"'’”).,!?;:]+$/, '');
    const midSentence = /[.!?;]/.test(core) || (core.match(/,/g) || []).length >= 2;
    return (words >= 10 || midSentence) ? 'sentence' : 'phrase';
  }

  function nodeStartOffset(p, el) {
    let idx = 0, found = false;
    (function walk(n) {
      if (found) return;
      if (n === el) { found = true; return; }
      if (n.nodeType === 3) { idx += n.textContent.length; return; }
      for (const c of n.childNodes) walk(c);
    })(p);
    return idx;
  }

  function boundaryOffset(p, container, offset) {
    if (!p.contains(container)) return 0;
    const contStart = container === p ? 0 : nodeStartOffset(p, container);
    if (container.nodeType === 3) return contStart + offset;
    let idx = 0, i = 0;
    for (const c of container.childNodes) {
      if (i >= offset) break;
      idx += c.textContent.length;
      i++;
    }
    return contStart + idx;
  }

  function getSentenceFromRange(range) {
    const startEl = range.startContainer.nodeType === 1
      ? range.startContainer : range.startContainer.parentElement;
    const p = startEl && startEl.closest('p');
    if (!p) return '';
    const full = p.textContent;
    const start = boundaryOffset(p, range.startContainer, range.startOffset);
    const end = Math.min(full.length, boundaryOffset(p, range.endContainer, range.endOffset));
    let s = start, e = end;
    const isEnd = ch => /[.!?;；]/.test(ch);
    while (s > 0 && !isEnd(full[s - 1])) s--;
    while (e < full.length && !isEnd(full[e])) e++;
    if (e < full.length) e++;
    return { text: full.slice(s, e).trim(), startCut: s > 0, endCut: e < full.length };
  }

  /* ---------- 划词触发 ---------- */
  document.addEventListener('mouseup', e => {
    if (box && box.contains(e.target)) return;
    if (host.contains(e.target)) return;
    setTimeout(() => maybePopup(), 0);
  });
  document.addEventListener('mousedown', e => {
    if (box && !box.contains(e.target) && !host.contains(e.target)) hidePopup();
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') hidePopup(); });

  function maybePopup() {
    if (!enabled) return;
    const sel = document.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return;
    let text = sel.toString().trim().replace(/\s+/g, ' ')
      .replace(/^["'\u2018\u201C(\s]+/, '')
      .replace(/[\s"'\u2019\u201D).,!?;:]+$/, '');
    if (!text || text.length > 400) return;
    if (!/^[A-Za-z0-9][A-Za-z0-9\s\.,!?\-;:'\u2019\u2018\u201C\u201D()%\u2013\u2014\u2026\u4e00-\u9fff]*[A-Za-z0-9.!?)%\u2014\u4e00-\u9fff]$/.test(text)) return;
    openPopup(text, sel.getRangeAt(0), classifySelection(text));
  }

  /* ---------- 弹窗内容 ---------- */
  async function openPopup(rawWord, range, mode) {
    const word = rawWord.trim().replace(/^['\u2019-]+|['\u2019-]+$/g, '');
    if (!word) return;
    hidePopup();
    const seq = ++popupSeq;

    box = document.createElement('div');
    box.className = 'wb-pop';
    shadow.appendChild(box);
    lastRect = range.getBoundingClientRect();
    placeBox();

    const sent = getSentenceFromRange(range);
    // 句子模式翻译"完整句"，避免从句/省略结构（如 "...no longer will."）翻不全
    const translateText = (mode === 'sentence' && sent.text) ? sent.text : word;
    const sentHtml = sent.text
      ? (sent.startCut ? '… ' : '') +
        esc(sent.text).replace(new RegExp(
          '(' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\w*)', 'gi'), '<b>$1</b>') +
        (sent.endCut ? ' …' : '')
      : '';
    const sentLine = sentHtml
      ? `<div class="wb-sent">文中：${sentHtml}</div>`
      : '';

    box.innerHTML = `
      <div class="wb-head">
        <b>${esc(mode === 'sentence' ? '句子翻译' : word)}</b>
        <span class="wb-phon" id="wb-phon"></span>
        <span class="wb-tags" id="wb-tags"></span>
        <span id="wb-spk"></span>
        <button class="wb-x" id="wb-close">×</button>
      </div>
      <div id="wb-body"><div class="wb-loading">${mode === 'sentence' ? '翻译中…' : '查询中…'}</div></div>
      ${sentLine}
      <div class="wb-actions" id="wb-actions"></div>`;

    box.querySelector('#wb-close').addEventListener('click', hidePopup);

    let data;
    try {
      data = await chrome.runtime.sendMessage({ type: 'lookup', q: translateText, mode });
    } catch (e) {
      fillError(mode === 'sentence' ? '翻译失败：' : '查词失败：', e);
      return;
    }
    if (seq !== popupSeq) return; // 已被新弹窗取代
    if (data && data.err) { fillError(mode === 'sentence' ? '翻译失败：' : '查词失败：', data); return; }
    fill(data, word, mode);
    if (box) placeBox();  // 内容填充后按真实高度重新定位
  }

  function fillError(prefix, e) {
    const body = box && box.querySelector('#wb-body');
    if (body) body.innerHTML = `<div class="wb-loading">${esc(prefix)}${esc(e && e.message || e || '未知错误')}</div>`;
  }

  function fill(data, word, mode) {
    if (!box) return;
    const senses = data.senses || [];
    const actions = box.querySelector('#wb-actions');
    const tagsEl = box.querySelector('#wb-tags');
    const spkEl = box.querySelector('#wb-spk');
    const body = box.querySelector('#wb-body');

    if (mode === 'sentence') {
      body.innerHTML = senses.length
        ? `<div class="wb-mt">${esc(senses[0])}</div>`
        : '<div class="wb-loading">翻译失败，请检查网络后重试</div>';
      tagsEl.innerHTML = '<span class="wb-tag">机翻 · 整句翻译</span>';
      if (senses.length) {
        spkEl.innerHTML = '<button class="wb-spk" data-t="sent">🔊</button>';
        spkEl.querySelector('button').addEventListener('click', () => speak(word));
        const b = document.createElement('button');
        b.className = 'wb-btn ghost';
        b.textContent = '也收进生词本';
        // 译文对应完整句，收藏时存完整句
        const storeText = (mode === 'sentence' && sent.text) ? sent.text : word;
        b.addEventListener('click', () => addWord(storeText, '', [senses[0]]));
        actions.appendChild(b);
      }
      return;
    }

    if (data.phonetic) box.querySelector('#wb-phon').textContent = '/' + data.phonetic + '/';
    if (data.source === 'mt') tagsEl.innerHTML = '<span class="wb-tag">机翻</span>';
    if ((data.tags || []).length) {
      tagsEl.innerHTML = (data.source === 'mt' ? tagsEl.innerHTML : '') +
        data.tags.slice(0, 3).map(t => {
          const label = TAG_MAP[t] || t;
          return `<span class="wb-tag${t === 'CET6' ? ' cet6' : ''}">${esc(label)}</span>`;
        }).join('');
    }

    const n = 3;
    if (!senses.length) {
      body.innerHTML = '<div class="wb-loading">词典中没有查到，可在下方手动填写。</div>';
      const inp = document.createElement('textarea');
      inp.className = 'wb-mt';
      inp.style.width = '95%';
      inp.placeholder = '手动填写释义后点加入（每行一条）';
      body.appendChild(inp);
      const b = document.createElement('button');
      b.className = 'wb-btn';
      b.textContent = '＋ 加入生词本';
      b.addEventListener('click', () => {
        const ms = inp.value.split('\n').map(s => s.trim()).filter(Boolean);
        if (ms.length) addWord(word, data.phonetic || '', ms);
      });
      actions.appendChild(b);
      return;
    }

    body.innerHTML = senses.slice(0, n).map((s, i) =>
      `<label class="wb-sense"><input type="checkbox" data-i="${i}" checked> ${senseLabel(s)}</label>`
    ).join('') +
      ((data.forms || []).length ? `<div class="wb-wfs">词形：${esc(data.forms.join('；'))}</div>` : '');
    if (senses.length > n) {
      const more = document.createElement('div');
      more.className = 'wb-more';
      more.textContent = '更多释义 ▾';
      more.addEventListener('click', () => {
        more.remove();
        body.insertAdjacentHTML('beforeend', senses.slice(n).map((s, j) =>
          `<label class="wb-sense"><input type="checkbox" data-i="${n + j}"> ${senseLabel(s)}</label>`
        ).join(''));
        placeBox();  // 展开更多释义后重新定位
      });
      body.appendChild(more);
    }
    spkEl.innerHTML = data.phonetic
      ? '<button class="wb-spk" data-t="uk">英</button><button class="wb-spk" data-t="us">美</button>'
      : '<button class="wb-spk" data-t="us">🔊</button>';
    spkEl.querySelectorAll('button').forEach(b =>
      b.addEventListener('click', () => speak(word, b.dataset.t)));

    const add = document.createElement('button');
    add.className = 'wb-btn';
    add.textContent = '＋ 加入生词本';
    add.addEventListener('click', () => {
      const picked = [...body.querySelectorAll('input:checked')]
        .map(cb => senses[+cb.dataset.i]).filter(Boolean);
      if (!picked.length) return toast('请至少勾选一条释义');
      addWord(word, data.phonetic || '', picked);
    });
    actions.appendChild(add);
  }

  async function addWord(word, phonetic, meanings) {
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'add',
        body: { word, phonetic, meanings },
      });
      if (res && res.ok) {
        toast(res.exists ? '该词已在生词本' : '已加入生词本 ✔');
        hidePopup();
      } else {
        toast('加入失败：' + (res && res.msg || '未知错误'));
      }
    } catch (e) {
      toast('连接失败，请先启动生词本服务（start.bat）');
    }
  }
})();
