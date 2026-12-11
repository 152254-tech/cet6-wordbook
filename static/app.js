'use strict';
/* 六级阅读生词本 - 前端逻辑 */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const TAG_MAP = { 'CET4': '四级', 'CET6': '六级', '考研': '考研', 'TOEFL': '托福', 'IELTS': '雅思', 'GRE': 'GRE', 'GMAT': 'GMAT', '商务英语': '商务' };
const LEVEL_TEXT = { 0: '生词', 1: '模糊', 2: '已掌握' };

const settings = Object.assign({ maxSenses: 3, autoPopup: true },
  JSON.parse(localStorage.getItem('wbSettings') || '{}'));
const saveSettings = () => localStorage.setItem('wbSettings', JSON.stringify(settings));

const state = {
  words: [],
  articles: [],
  article: null,
  hideChinese: false,
  confusables: { map: {}, groups: [] },
  popup: { word: '', data: null, sentence: '', exists: null, editing: false },
  review: { active: false, queue: [], idx: 0, revealed: false, mode: 'word', wrong: [] },
};

async function loadConfusables() {
  try {
    const d = await api('/api/confusables');
    const map = {};
    d.groups.forEach(g => g.words.forEach(w => {
      map[w.word] = g.words.map(x => x.word);
    }));
    state.confusables = { map, groups: d.groups };
  } catch (e) {
    state.confusables = { map: {}, groups: [] };
  }
}

async function api(path, method = 'GET', body, signal) {
  const opt = method === 'POST'
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }
    : {};
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal) {
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  }
  const timer = setTimeout(abort, path.startsWith('/api/lookup') ? 45000 : 15000);
  try {
    const r = await fetch(path, { ...opt, signal: controller.signal });
    const j = await r.json();
    if (!r.ok || j.err) throw new Error(j.err || '请求失败');
    return j;
  } catch (e) {
    if (signal && signal.aborted) throw e;
    if (e.name === 'AbortError') throw new Error('服务响应超时，请检查生词本启动窗口后重试');
    if (e instanceof TypeError) throw new Error('连接不到本地服务，请双击 start.bat，保持启动窗口打开');
    throw e;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', abort);
  }
}

function toast(msg, ms = 2000) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._h);
  toast._h = setTimeout(() => t.classList.remove('show'), ms);
}

/* 朗读：有道 dictvoice 免费接口（type=1 英音 2 美音，任意文本自动转 TTS） */
function speak(text, accent = 'us') {
  if (!text) return;
  const type = accent === 'uk' ? 1 : 2;
  try {
    const a = new Audio('https://dict.youdao.com/dictvoice?audio=' +
      encodeURIComponent(text) + '&type=' + type);
    a.play().catch(() => toast('朗读失败，请检查网络'));
  } catch (e) { /* 忽略 */ }
}

let autoSpeak = localStorage.getItem('wbAutoSpeak') !== '0';

/* ================= 顶栏 / 标签页 ================= */

function switchTab(name) {
  $$('.tab').forEach(b => b.classList.toggle('active', b.id === 'tab-' + name));
  $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
  if (name === 'book') renderBook();
  if (name === 'review' && !state.review.active) renderReviewSetup();
}

/* ================= 数据加载 ================= */

async function loadWords() {
  state.words = (await api('/api/words')).words;
  $('#book-count').textContent = state.words.length || '';
  loadConfusables();
}

async function loadArticles() {
  state.articles = (await api('/api/articles')).articles;
  renderArticleList();
}

/* ================= 阅读：文章 ================= */

function renderArticleList() {
  const box = $('#article-list');
  box.innerHTML = '';
  state.articles.forEach(a => {
    const div = document.createElement('div');
    div.className = 'article-item' + (state.article && state.article.id === a.id ? ' current' : '');
    div.innerHTML = `<span class="a-title">${esc(a.title)}</span>
      <span class="a-meta">${a.word_count ? a.word_count + ' 词' : ''}</span>
      <button class="a-del" title="删除文章（生词保留）">✕</button>`;
    div.addEventListener('click', async e => {
      if (e.target.classList.contains('a-del')) {
        e.stopPropagation();
        if (confirm(`删除文章「${a.title}」？\n（已收藏的生词会保留）`)) {
          const button = e.target;
          button.disabled = true;
          $('#article-status').textContent = '正在删除文章…';
          try {
            await api('/api/articles/delete', 'POST', { id: a.id });
            hidePopup();
            if (state.article && state.article.id === a.id) {
              state.article = null;
              $('#article-body').innerHTML = '';
              $('#article-title-view').classList.add('hidden');
              $('#article-empty').classList.remove('hidden');
              localStorage.removeItem('wbLastArticle');
            }
            state.articles = state.articles.filter(article => article.id !== a.id);
            renderArticleList();
            $('#article-status').textContent = '文章已删除，收藏的生词已保留。';
            await loadWords();
            await loadArticles();
            toast('已删除');
          } catch (err) {
            $('#article-status').textContent = '删除未完成：' + err.message;
            toast('删除未完成：' + err.message, 6000);
          } finally { button.disabled = false; }
        }
        return;
      }
      openArticle(a.id);
    });
    box.appendChild(div);
  });
}

function openArticle(id) {
  const a = state.articles.find(x => x.id === id);
  if (!a) return;
  hidePopup();
  state.article = a;
  localStorage.setItem('wbLastArticle', id);
  $('#article-empty').classList.add('hidden');
  $('#article-title-view').classList.remove('hidden');
  $('#article-title-view').textContent = a.title;
  renderArticleBody(a);
  renderArticleList();
}

function renderArticleBody(a) {
  const body = $('#article-body');
  body.innerHTML = '';
  const known = new Set(state.words.map(w => w.word));
  const re = /[A-Za-z][A-Za-z'\u2019-]*/g;
  formatReadingText(a.text).split(/\n+/).forEach(par => {
    if (!par.trim()) return;
    const p = document.createElement('p');
    if (/^[A-D]\)/.test(par.trim())) p.className = 'reading-option';
    if (/^\d{1,3}\.\s/.test(par.trim())) p.className = 'reading-question';
    let last = 0, m;
    while ((m = re.exec(par))) {
      if (m.index > last) p.appendChild(document.createTextNode(par.slice(last, m.index)));
      const span = document.createElement('span');
      span.className = 'word' + (known.has(m[0].toLowerCase()) ? ' known' : '');
      span.textContent = m[0];
      span.addEventListener('click', () => {
        if (document.getSelection().toString()) return; // 有选区时交给 mouseup 处理
        const r = document.createRange();
        r.selectNodeContents(span);
        document.getSelection().removeAllRanges();
        document.getSelection().addRange(r);
        popupFromSelection();
      });
      p.appendChild(span);
      last = m.index + m[0].length;
    }
    if (last < par.length) p.appendChild(document.createTextNode(par.slice(last)));
    body.appendChild(p);
  });
}

$('#btn-load-sample').addEventListener('click', () => {
  $('#article-title').value = '示例 · The Quiet Cost of Multitasking';
  $('#article-text').value = SAMPLE_TEXT;
});

function cleanPastedText(t) {
  t = formatReadingText(t.replace(/\r\n?/g, '\n'));
  return t.split(/\n{2,}/).flatMap(par => {
    par = par.replace(/([A-Za-z])-\n([a-z])/g, '$1$2')           // 英文断词连字符
             .replace(/\b(\d{1,4})([a-z]{2,})\b/g, '$1 $2')      // PDF数字粘连 60years→60 years
             .replace(/([\u4e00-\u9fff])\n+/g, '$1')              // 中文行直接接
             .replace(/\n+/g, ' ')                                // 段内换行并成空格
             .replace(/[ \t]{2,}/g, ' ').trim();
    // 选项版式通用规则：粘在同段的 A)/B)/C)/D) 拆开成独立段
    par = formatReadingText(par);
    return splitLongParas(par).split('\n\n').filter(Boolean);
  }).join('\n\n');
}

function formatReadingText(text) {
  return text
    .replace(/(?<=[.!?])\s+(\d{1,3}\.)(?:\s*\n\s*|\s+)(?=[A-Z])/g, '\n\n$1 ')
    .replace(/(?<=[.!?])\s*(?=[A-D]\))|[ \t]+(?=[A-D]\))/g, '\n\n')
    .replace(/(^|\n)([A-D])\)\s*/g, '$1$2) ');
}

function splitLongParas(par) {
  // PDF 复制常没有空行分段：超过 600 字的长段按每 2 句切成小段，方便阅读
  if (par.length <= 600) return par;
  const sents = par.match(/[^.!?]+(?:[.!?]+["'\u2019\u201D]?\s*|$)/g) || [par];
  const chunks = [];
  for (let i = 0; i < sents.length; i += 2) {
    const c = sents.slice(i, i + 2).join(' ').trim();
    if (c) chunks.push(c);
  }
  return chunks.join('\n\n');
}

$('#btn-save-article').addEventListener('click', async () => {
  const button = $('#btn-save-article');
  if (button.disabled) return;
  const raw = $('#article-text').value.trim();
  if (!raw) return toast('请先粘贴文章正文，或点「上传 PDF」');
  const text = cleanPastedText(raw);
  const title = $('#article-title').value.trim() || text.slice(0, 24) + '…';
  button.disabled = true;
  $('#article-status').textContent = '正在保存文章…';
  try {
  const res = await api('/api/articles', 'POST', { title, text });
  $('#article-text').value = '';
  $('#article-title').value = '';
  await loadArticles();
  openArticle(res.id);
  toast('文章已保存，选中单词即可查词');
  $('#article-status').textContent = '文章已保存，可以开始取词。';
  } catch (err) {
    $('#article-status').textContent = '保存未完成：' + err.message;
    toast('保存未完成：' + err.message, 6000);
  } finally { button.disabled = false; }
});

$('#pdf-file').addEventListener('change', async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  toast('正在提取 PDF 文字…', 60000);
  try {
    const buf = await f.arrayBuffer();
    const r = await fetch('/api/extract-pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf' },
      body: buf,
    });
    const j = await r.json();
    if (j.err) throw new Error(j.err);
    $('#article-text').value = j.text;
    if (!$('#article-title').value.trim()) {
      $('#article-title').value = f.name.replace(/\.pdf$/i, '');
    }
    toast(`提取完成（共 ${j.pages} 页），检查无误后点「保存并阅读」`, 3500);
  } catch (err) {
    toast('提取失败：' + err.message, 5000);
  }
});

$('#btn-clipboard').addEventListener('click', async () => {
  const button = $('#btn-clipboard');
  if (button.disabled) return;
  button.disabled = true;
  $('#paste-box').open = true;
  $('#article-status').textContent = '正在读取剪贴板，请留意浏览器的权限提示…';
  let timer;
  try {
    if (!navigator.clipboard || !navigator.clipboard.readText) throw new Error('浏览器未提供剪贴板读取');
    const t = await Promise.race([
      navigator.clipboard.readText(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('读取超时')), 3000); }),
    ]);
    if (!t || !t.trim()) {
      $('#article-status').textContent = '剪贴板没有文字，请先复制文章正文。';
      return;
    }
    $('#article-text').value = t;
    $('#article-text').focus();
    $('#article-status').textContent = '已填入文章，检查后点「保存并阅读」。';
    toast('已从剪贴板填入，点「保存并阅读」即可');
  } catch (err) {
    $('#article-text').focus();
    $('#article-status').textContent = '浏览器未允许直接读取。已定位到正文框，请按 Ctrl+V 粘贴，再点「保存并阅读」。';
    toast('请在正文框里按 Ctrl+V 粘贴', 5000);
  } finally { clearTimeout(timer); button.disabled = false; }
});

const SAMPLE_TEXT = `For years, multitasking has been praised as a hallmark of productivity. Yet a growing body of research suggests that juggling several tasks at once may impose a subtle but substantial tax on the brain. When people switch between activities, their attention does not divide evenly; instead, it stutters, and comprehension deteriorates.

In one experiment, participants who read a passage while anticipating frequent interruptions recalled markedly less than those who read in silence. The gap widened when the interruptions carried emotional weight, such as alarming news alerts. Researchers suspect that a residue of attention lingers on the previous task, blunting our grip on the current one.

The implications reach beyond the campus. Surgeons, pilots and drivers all operate in environments where a momentary lapse can be catastrophic. Some companies have begun to designate "quiet hours", shielding employees from notifications. The prevalence of such policies indicates a growing consensus: concentration is not a personal quirk but a resource worth protecting.`;

/* ================= 查词弹窗 ================= */

function classifySelection(t) {
  const words = t.split(/\s+/).filter(Boolean).length;
  // 掐头去尾后再判断：尾部拖上的句号/逗号不算句子标志
  const core = t.replace(/^[\s"'‘“(.]+/, '').replace(/[\s"'’”).,!?;:]+$/, '');
  const midSentence = /[.!?;]/.test(core) || (core.match(/,/g) || []).length >= 2;
  return (words >= 6 || /[?!。！？]/.test(t) || midSentence ||
    /^(how|why|what|when|where|who|which)\s/i.test(t)) ? 'sentence' : 'phrase';
}

function popupFromSelection() {
  const sel = document.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return false;
  const text = sel.toString().trim().replace(/\s+/g, ' ')
    .replace(/^["'\u2018\u201C(\s]+/, '')
    .replace(/[\s"'\u2019\u201D)]+$/, '');
  if (!text) return false;
  if (text.length > 4000) { toast('一次最多翻译 4000 字符，请分段选择'); return false; }
  if (!/[A-Za-z]/.test(text)) return false;
  const range = sel.getRangeAt(0);
  const startEl = range.startContainer.nodeType === 1
    ? range.startContainer : range.startContainer.parentElement;
  if (!startEl || !startEl.closest('#article-body')) return false;
  if (!$('#article-body').contains(range.endContainer)) return false;
  if (!$('#popup').classList.contains('hidden') && state.popup.word === text) return true;
  openPopup(text, range, getSentenceFromRange(), classifySelection(text));
  return true;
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

// (container, offset) 边界在 p 全文中的字符位置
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

function getSentenceFromRange() {
  const sel = document.getSelection();
  if (!sel || !sel.rangeCount) return { text: '', startCut: false, endCut: false };
  const range = sel.getRangeAt(0);
  const startEl = range.startContainer.nodeType === 1
    ? range.startContainer : range.startContainer.parentElement;
  const p = startEl && startEl.closest('p');
  if (!p) return { text: '', startCut: false, endCut: false };
  if (!p.contains(range.endContainer)) {
    return { text: sel.toString().trim().replace(/\s+/g, ' '), startCut: false, endCut: false };
  }
  const full = p.textContent;
  const start = boundaryOffset(p, range.startContainer, range.startOffset);
  const end = Math.min(full.length, boundaryOffset(p, range.endContainer, range.endOffset));
  let s = start, e = end;
  const isEnd = ch => /[.!?;；]/.test(ch);
  while (s > 0 && !isEnd(full[s - 1])) s--;
  while (e < full.length && !isEnd(full[e])) e++;
  if (e < full.length) e++;
  // 返回干净的完整句（无省略号装饰），装饰在展示时加
  return { text: full.slice(s, e).trim(), startCut: s > 0, endCut: e < full.length };
}

function positionPopup(rect) {
  rect = rect || state.popup.rect;
  if (!rect) return;
  const popup = $('#popup');
  popup.classList.remove('hidden');
  const w = popup.offsetWidth, h = popup.offsetHeight;
  let left = Math.max(8, Math.min(rect.left, window.innerWidth - w - 12));
  let top = rect.bottom + 8;
  if (top + h > window.innerHeight - 10) top = Math.max(8, rect.top - h - 8);
  popup.style.left = left + 'px';
  popup.style.top = top + 'px';
}

async function openPopup(rawWord, range, sentInfo, mode = 'phrase') {
  const word = rawWord.trim().replace(/^['\u2019-]+|['\u2019-]+$/g, '');
  if (!word) return;
  const popup = $('#popup');
  hidePopup(false);
  const sent = (sentInfo && sentInfo.text) ? sentInfo : { text: '', startCut: false, endCut: false };
  const translateText = word;
  const p = { word, data: null, sentence: sent.text, exists: null, editing: false, mode,
    articleId: sent.text && state.article ? state.article.id : null, controller: new AbortController() };
  state.popup = p;

  $('#p-word').textContent = mode === 'sentence' ? '句子翻译' : word;
  $('#p-phonetic').textContent = '';
  $('#p-tags').innerHTML = '';
  $('#p-speak').innerHTML = '';
  $('#p-morph').innerHTML = '';
  morphToken['p-morph'] = null;
  $('#p-manual-text').value = '';
  $('#p-senses-rest').innerHTML = '';
  $('#p-more').open = false;
  $('#p-retry').classList.add('hidden');
  $('#p-translate').classList.toggle('hidden', mode === 'sentence');
  $('#p-status').textContent = mode === 'sentence' ? '正在翻译所选文本…' : '正在查词…';
  $('#p-hint').classList.toggle('hidden', mode === 'sentence');
  $('#p-more').classList.add('hidden');
  $('#p-manual').classList.add('hidden');
  $('#p-sentence').innerHTML = '';
  $('#p-add-sent').classList.add('hidden');
  $('#p-add-sent').disabled = false;
  $('#p-remove').classList.add('hidden');
  $('#p-editbtn').classList.remove('hidden');
  $('#p-editbtn').textContent = '编辑释义';
  $('#p-editbtn').disabled = true;
  $('#p-add').classList.remove('hidden');
  $('#p-add').textContent = '＋ 加入生词本';
  $('#p-add').disabled = true;
  const sentHtml = sent.text
    ? (sent.startCut ? '… ' : '') +
      esc(sent.text).replace(new RegExp(
        '(' + esc(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi'), '<b>$1</b>') +
      (sent.endCut ? ' …' : '')
    : '';
  $('#p-sentence').innerHTML = sentHtml ? '文中：' + sentHtml : '';

  const popRect = range.getBoundingClientRect();
  state.popup.rect = popRect;
  positionPopup(popRect);
  $('#p-senses').innerHTML = '<div class="popup-loading">' +
    (mode === 'sentence' ? '翻译中…' : '查询中…') + '</div>';

  const exists = mode === 'phrase'
    ? (state.words.find(w => w.word === word.toLowerCase()) || null) : null;
  state.popup.exists = exists;

  let data;
  try {
    data = await api('/api/lookup?q=' + encodeURIComponent(translateText) + '&mode=' + mode,
      'GET', undefined, p.controller.signal);
  } catch (e) {
    if (state.popup !== p || p.controller.signal.aborted) return;
    const fail = mode === 'sentence' ? '翻译失败' : '查词失败';
    $('#p-senses').innerHTML = `<div class="popup-loading">${fail}：${esc(e.message)}</div>`;
    $('#p-status').textContent = '查询失败，可以重试或手动填写释义。';
    $('#p-retry').classList.remove('hidden');
    $('#p-editbtn').disabled = false;
    $('#p-add').disabled = false;
    positionPopup();
    return;
  }
  // 弹窗被关掉后不再填充
  if (state.popup !== p || p.controller.signal.aborted) return;
  if (exists) {
    const saved = JSON.parse(exists.meanings || '[]');
    data = { ...data, senses: [...new Set([...saved, ...(data.senses || [])])] };
  }
  state.popup.data = data;
  if (!data.found) {
    $('#p-retry').classList.remove('hidden');
    $('#p-status').textContent = data.translation_error || '未查到，可重试或手动填写';
  }
  $('#p-editbtn').disabled = false;
  $('#p-add').disabled = false;
  $('#p-status').textContent = exists ? '已收藏，勾选或编辑后可保存修改。' :
    ({ dict: '词典释义', web: '网络释义，请结合原文核对', mt: '机器翻译，请结合原文核对' }[data.source] || data.translation_error || '未查到，可手动填写释义');
  if (exists) {
    $('#p-add').textContent = '保存修改';
    $('#p-remove').classList.remove('hidden');
  }
  fillPopup(data, !!exists);
  positionPopup();  // 内容填充后按真实高度重新定位，保证不出屏、可滚动
}

function senseLabel(s) {
  const m = s.match(/^([a-z]{1,4}\.)\s*(.*)$/);
  return m ? `<span class="sense-pos">${esc(m[1])}</span><span>${esc(m[2])}</span>`
           : `<span>${esc(s)}</span>`;
}

function fillPopup(data, exists) {
  const senses = data.senses || [];
  if (data.sentence_mode) {
    // 整句翻译：默认只展示译文；仍留一个可选项让它能收进生词本
    $('#p-senses').innerHTML = senses.length
      ? '<div class="mt-line">' + esc(senses[0]) + '</div>'
      : '<div class="popup-loading">翻译失败，请检查网络后重试</div>';
    $('#p-add').classList.add('hidden');
    $('#p-editbtn').classList.add('hidden');
    $('#p-remove').classList.add('hidden');
    $('#p-add-sent').classList.toggle('hidden', !senses.length);
    $('#p-tags').innerHTML = '<span class="tag">机翻 · 整句翻译</span>';
    $('#p-hint').classList.add('hidden');
    $('#p-speak').innerHTML = senses.length
      ? '<button class="speak-btn" data-accent="us" title="朗读句子">🔊</button>' : '';
    return;
  }
  $('#p-add-sent').classList.add('hidden');
  $('#p-speak').innerHTML = '';
  if (data.source === 'mt') {
    $('#p-tags').innerHTML = '<span class="tag">机翻</span>';
  }
  if (data.phonetic) $('#p-phonetic').textContent = '/' + data.phonetic + '/';
  if ((data.tags || []).length) {
    $('#p-tags').innerHTML = (data.source === 'mt' ? $('#p-tags').innerHTML : '') +
      data.tags.slice(0, 3).map(t => {
        const label = TAG_MAP[t] || t;
        return `<span class="tag${t === 'CET6' ? ' cet6' : ''}">${esc(label)}</span>`;
      }).join('');
  }
  const saved = exists ? JSON.parse(state.popup.exists.meanings || '[]') : [];
  const n = Math.max(1, settings.maxSenses, saved.length);
  const selected = s => exists ? saved.includes(s) : senses.indexOf(s) < settings.maxSenses;
  if (!senses.length) {
    $('#p-senses').innerHTML = '<div class="popup-loading">词典中没有查到，可手动填写释义。</div>';
    $('#p-manual').classList.remove('hidden');
    return;
  }
  const main = senses.slice(0, n), rest = senses.slice(n);
  $('#p-senses').innerHTML = main.map((s, i) =>
    `<label><input type="checkbox" data-i="${i}" ${selected(s) ? 'checked' : ''}> ${senseLabel(s)}</label>`
  ).join('') +
    ((data.forms || []).length
      ? `<div class="wfs-line">词形：${esc(data.forms.join('；'))}</div>` : '');
  if (rest.length) {
    $('#p-more').classList.remove('hidden');
    $('#p-senses-rest').innerHTML = rest.map((s, j) =>
      `<label><input type="checkbox" data-i="${n + j}"> ${senseLabel(s)}</label>`
    ).join('');
  }
  renderMorphInto($('#p-morph'), state.popup.word.toLowerCase());
  // 发音按钮：有音标给英/美双选，否则给通用朗读
  $('#p-speak').innerHTML = data.phonetic
    ? '<button class="speak-btn" data-accent="uk" title="英音">英</button>' +
      '<button class="speak-btn" data-accent="us" title="美音">美</button>'
    : '<button class="speak-btn" data-accent="us">🔊</button>';
}

$('#p-speak').addEventListener('click', e => {
  const b = e.target.closest('.speak-btn');
  if (b) speak(state.popup.word, b.dataset.accent);
});
$('#p-more').addEventListener('toggle', () => positionPopup());  // 展开更多释义后重新定位
$('#p-editbtn').addEventListener('click', () => setTimeout(() => positionPopup(), 0));

function checkedSenses() {
  const data = state.popup.data || { senses: [] };
  return $$('#popup input[type=checkbox]:checked')
    .map(cb => data.senses[+cb.dataset.i])
    .filter(Boolean);
}

function hidePopup(clearSel = true) {
  if (state.popup.controller) state.popup.controller.abort();
  morphToken['p-morph'] = null;
  $('#popup').classList.add('hidden');
  if (clearSel) document.getSelection().removeAllRanges();
}

async function popupAdd() {
  const p = state.popup;
  if (p.saving) return;
  let meanings;
  if (p.editing) {
    meanings = $('#p-manual-text').value.split('\n').map(s => s.trim()).filter(Boolean);
  } else if (checkedSenses().length) {
    meanings = checkedSenses();
  } else if (!$('#p-manual').classList.contains('hidden')) {
    meanings = $('#p-manual-text').value.split('\n').map(s => s.trim()).filter(Boolean);
  } else {
    meanings = [];
  }
  if (!meanings.length) return toast('请至少勾选或填写一条释义');
  p.saving = true;
  $('#p-add').disabled = true;
  try {
    const res = p.exists ? await api('/api/words/update', 'POST', { id: p.exists.id, meanings }) :
      await api('/api/words', 'POST', {
        word: p.word,
        phonetic: (p.data && p.data.phonetic) || '',
        meanings,
        sentence: p.sentence,
        article_id: p.articleId,
      });
    toast(p.exists ? '释义已保存 ✔' : res.exists ? '该词已在生词本' : '已加入生词本 ✔');
    if (state.popup === p) hidePopup();
    await loadWords();
    markCollectedWords();
  } catch (e) { toast('保存失败：' + e.message); }
  finally { p.saving = false; if (state.popup === p) $('#p-add').disabled = false; }
}

function markCollectedWords() {
  const known = new Set(state.words.map(w => w.word));
  $$('#article-body .word').forEach(el => el.classList.toggle('known', known.has(el.textContent.toLowerCase())));
}

$('#lookup-form').addEventListener('submit', e => {
  e.preventDefault();
  const text = $('#lookup-text').value.trim().replace(/\s+/g, ' ');
  if (!text) return;
  openPopup(text, $('#lookup-form'), null, classifySelection(text));
});
$('#p-retry').addEventListener('click', () => {
  const p = state.popup;
  openPopup(p.word, { getBoundingClientRect: () => p.rect },
    { text: p.sentence }, p.mode);
});
$('#p-translate').addEventListener('click', () => {
  const p = state.popup;
  openPopup(p.word, { getBoundingClientRect: () => p.rect }, { text: p.sentence }, 'sentence');
});
window.addEventListener('resize', () => {
  if (!$('#popup').classList.contains('hidden')) positionPopup();
});

/* 弹窗事件 */
$('#p-close').addEventListener('click', () => hidePopup());
$('#p-add').addEventListener('click', popupAdd);
$('#p-add-sent').addEventListener('click', async () => {
  const p = state.popup;
  if (p.saving) return;
  const meanings = ((p.data && p.data.senses) || []).slice(0, 1);
  if (!meanings.length) return toast('没有译文，无法收藏');
  p.saving = true;
  $('#p-add-sent').disabled = true;
  try {
    const res = await api('/api/words', 'POST', {
      word: p.word, phonetic: '', meanings, sentence: p.sentence,
      article_id: p.articleId,
    });
    toast(res.exists ? '已在生词本中' : '已收进生词本 ✔');
    if (state.popup === p) hidePopup();
    await loadWords();
    markCollectedWords();
  } catch (e) { toast('保存失败：' + e.message); }
  finally { p.saving = false; if (state.popup === p) $('#p-add-sent').disabled = false; }
});
$('#p-remove').addEventListener('click', async () => {
  const p = state.popup;
  if (!p.exists || p.saving) return;
  p.saving = true;
  try {
    await api('/api/words/delete', 'POST', { id: p.exists.id });
    toast('已移出生词本');
    if (state.popup === p) hidePopup();
    await loadWords();
    markCollectedWords();
  } catch (e) { toast('移除失败：' + e.message); }
  finally { p.saving = false; }
});
$('#p-editbtn').addEventListener('click', () => {
  const p = state.popup;
  p.editing = !p.editing;
  if (p.editing) {
    const pre = checkedSenses().length ? checkedSenses()
      : (p.data && p.data.senses ? p.data.senses.slice(0, settings.maxSenses) : []);
    $('#p-manual').classList.remove('hidden');
    $('#p-manual-text').value = p.draft === undefined ? pre.join('\n') : p.draft;
    $('#p-manual-text').placeholder = '每行一条释义，可自由修改';
    $('#p-editbtn').textContent = '改用勾选';
    $('#p-senses').innerHTML = '';
    $('#p-more').classList.add('hidden');
  } else {
    p.draft = $('#p-manual-text').value;
    $('#p-manual').classList.add('hidden');
    $('#p-editbtn').textContent = '编辑释义';
    fillPopup(p.data || { senses: [] }, !!p.exists);
  }
});

document.addEventListener('mouseup', e => {
  if (!(e.target instanceof Element) || e.target.closest('#popup')) return;
  if (!e.target.closest('#article-body')) { hidePopup(); return; }
  if (!settings.autoPopup) return;
  setTimeout(() => popupFromSelection(), 0);
});
$('#article-body').addEventListener('keyup', e => {
  if (settings.autoPopup && e.key === 'Shift') popupFromSelection();
});
document.addEventListener('mousedown', e => {
  if (e.target instanceof Element && !e.target.closest('#popup')) hidePopup();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') hidePopup();
});

/* ================= 生词本 ================= */

function renderBook() {
  const list = $('#book-list');
  const kw = $('#book-search').value.trim().toLowerCase();
  const filter = $('#book-filter').value;
  const artSel = $('#book-article');
  const curArt = artSel.value;
  const sources = [...new Set(state.words.map(w => w.article_title).filter(Boolean))];
  artSel.innerHTML = '<option value="">全部来源</option>' +
    sources.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
  if (curArt && sources.includes(curArt)) artSel.value = curArt;
  const artFilter = artSel.value;
  let words = state.words.filter(w =>
    (!kw || w.word.includes(kw)) &&
    (!artFilter || w.article_title === artFilter) &&
    (filter === 'all' || (filter === 'mastered' ? w.level >= 2 : w.level < 2)));
  list.innerHTML = '';
  $('#book-empty').classList.toggle('hidden', state.words.length > 0);
  if (!words.length) {
    list.innerHTML = state.words.length
      ? '<div class="empty-tip">没有符合条件的生词</div>' : '';
    return;
  }
  words.forEach(w => {
    const meanings = JSON.parse(w.meanings || '[]');
    const dueTxt = dueLabel(w);
    const card = document.createElement('div');
    card.className = 'word-card';
    card.innerHTML = `
      <div class="w-main">
        <div class="w-head">
          <span class="w-word">${esc(w.word)}</span>
          <button class="speak-btn row-speak" data-word="${esc(w.word)}" title="朗读">🔊</button>
          <span class="w-phon">${w.phonetic ? '/' + esc(w.phonetic) + '/' : ''}</span>
          <span class="w-level lv${w.level}">${LEVEL_TEXT[w.level] || ''}</span>
          ${dueTxt ? `<span class="w-due">${dueTxt}</span>` : ''}
        </div>
        <div class="w-meanings">${renderMeanings(meanings, w.id)}</div>
        ${w.sentence ? `<div class="w-sentence">文中：${esc(w.sentence)}</div>` : ''}
        <div class="w-meta">
          ${w.article_title ? '来自「' + esc(w.article_title) + '」 · ' : ''}
          ${w.create_time ? new Date(w.create_time * 1000).toLocaleDateString() : ''}
          ${w.known_count || w.wrong_count ? ` · 认 ${w.known_count} 错 ${w.wrong_count}` : ''}
        </div>
      </div>
      <div class="w-actions">
        <button class="edit">编辑</button>
        <button class="del">删除</button>
      </div>`;
    card.querySelector('.del').addEventListener('click', async () => {
      if (!confirm(`从生词本删除「${w.word}」？`)) return;
      await api('/api/words/delete', 'POST', { id: w.id });
      await loadWords();
      renderBook();
      if (state.article) renderArticleBody(state.article);
      toast('已删除');
    });
    card.querySelector('.edit').addEventListener('click', () => {
      const box = card.querySelector('.w-meanings');
      if (box.querySelector('textarea')) return;
      box.innerHTML = `<textarea class="w-edit-area">${esc(meanings.join('\n'))}</textarea>
        <div class="btn-row" style="margin-top:6px">
          <button class="ghost save-m">保存</button>
        </div>`;
      box.querySelector('.save-m').addEventListener('click', async () => {
        const ms = box.querySelector('textarea').value.split('\n').map(s => s.trim()).filter(Boolean);
        await api('/api/words/update', 'POST', { id: w.id, meanings: ms });
        await loadWords();
        renderBook();
        toast('已保存');
      });
    });
    list.appendChild(card);
  });
}

function dueLabel(w) {
  if (!(w.last_review)) return '';
  const now = Date.now() / 1000;
  const due = w.due || 0;
  if (due <= now) return '今天该复习';
  const days = Math.ceil((due - now) / 86400);
  return days + ' 天后复习';
}

function renderMeanings(meanings, wid) {
  if (!meanings.length) return '<span class="muted">（未填写释义）</span>';
  const html = meanings.map(m => {
    const m2 = esc(m).replace(/^([a-z]{1,4}\.)\s/, '<span class="sense-pos">$1</span> ');
    return `<div>${m2}</div>`;
  }).join('');
  if (!state.hideChinese) return html;
  return `<div class="blurred" data-wid="${wid}" title="点击显示">${html}</div>`;
}

$('#book-list').addEventListener('click', e => {
  const sp = e.target.closest('.row-speak');
  if (sp) { speak(sp.dataset.word); return; }
  const b = e.target.closest('.blurred');
  if (b) b.classList.remove('blurred');
});

$('#book-article').addEventListener('change', renderBook);

$('#book-search').addEventListener('input', renderBook);
$('#book-filter').addEventListener('change', renderBook);

$('#btn-hide-chinese').addEventListener('click', () => {
  state.hideChinese = !state.hideChinese;
  $('#btn-hide-chinese').classList.toggle('on', state.hideChinese);
  $('#btn-hide-chinese').textContent = state.hideChinese ? '👁 显示中文' : '🙈 隐藏中文';
  renderBook();
});

$('#btn-import-progress').addEventListener('click', () => {
  $('#sync-text').value = '';
  $('#sync-mask').classList.remove('hidden');
});
$('#sync-cancel').addEventListener('click', () => $('#sync-mask').classList.add('hidden'));
$('#sync-ok').addEventListener('click', async () => {
  let j;
  try {
    j = JSON.parse($('#sync-text').value.trim());
  } catch (e) {
    return toast('内容不是有效的 JSON，请粘贴手机版导出的进度码');
  }
  const progress = j && (j.progress || j);
  if (typeof progress !== 'object') return toast('进度码格式不对');
  try {
    const res = await api('/api/import-progress', 'POST', { progress, events: j.events || [] });
    $('#sync-mask').classList.add('hidden');
    await loadWords();
    renderBook();
    toast('已合并 ' + res.merged + ' 个词，新增 ' + res.events_added + ' 条复习历史');
  } catch (e) {
    toast('导入失败：' + e.message);
  }
});

$('#btn-export').addEventListener('click', () => { location.href = '/api/export'; });
$('#btn-export-progress').addEventListener('click', async () => {
  try {
    const data = await api('/api/progress');
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = '生词本进度与历史.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) { toast('导出失败：' + e.message); }
});

$('#btn-import').addEventListener('click', async () => {
  const lines = $('#import-text').value.split('\n').map(s => s.trim()).filter(Boolean);
  if (!lines.length) return toast('请先填入单词');
  const existing = new Set(state.words.map(w => w.word));
  const todo = [...new Set(lines.map(s => s.toLowerCase()))].filter(w => !existing.has(w));
  const skip = lines.length - todo.length;
  if (!todo.length) return toast('这些词都已在生词本中');
  let added = 0;
  const failed = [];
  for (let i = 0; i < todo.length; i++) {
    toast(`导入中 ${i + 1}/${todo.length} …`, 60000);
    try {
      const d = await api('/api/lookup?q=' + encodeURIComponent(todo[i]));
      const meanings = (d.senses || []).slice(0, settings.maxSenses);
      await api('/api/words', 'POST', { word: todo[i], phonetic: d.phonetic || '', meanings });
      added++;
    } catch (e) {
      failed.push(todo[i]);
    }
  }
  $('#import-text').value = '';
  await loadWords();
  renderBook();
  if (state.article) renderArticleBody(state.article);
  toast(`导入完成：新增 ${added} 个${skip ? `，跳过已存在 ${skip} 个` : ''}${failed.length ? `，失败：${failed.join(', ')}` : ''}`, 4000);
});

/* ================= 复习 ================= */

function renderReviewSetup() {
  api('/api/progress').then(data => {
    $('#review-history').textContent = ReviewPolicy.stats(data.events, Date.now() / 1000);
  }).catch(() => { $('#review-history').textContent = '复习统计暂时无法读取'; });
  const now = Date.now() / 1000;
  const all = state.words.length;
  const un = state.words.filter(w => w.level < 2).length;
  const due = state.words.filter(w => (w.due || 0) <= now);
  const dueOld = due.filter(w => w.last_review).length;
  const cap = Math.max(5, Number(localStorage.getItem('wbCap')) || 25);
  if (!$('#rev-cap').value) $('#rev-cap').value = cap;
  $('#rev-counts').textContent = all
    ? `到期旧词 ${dueOld} · 待学新词 ${due.length - dueOld} · 到期模式每轮最多 ${cap} 个 · 未掌握 ${un} · 全部 ${all}`
    : '生词本还是空的，先去阅读里收藏生词吧';
  $('#auto-speak').checked = autoSpeak;
  $('#review-setup').classList.remove('hidden');
  $('#review-stage').classList.add('hidden');
  $('#review-summary').classList.add('hidden');
}

$('#rev-cap').addEventListener('change', e => {
  const v = Math.max(5, Math.min(200, Number(e.target.value) || 25));
  e.target.value = v;
  localStorage.setItem('wbCap', v);
  renderReviewSetup();
});

$('#btn-spread').addEventListener('click', async () => {
  const now = Date.now() / 1000;
  const due = state.words.filter(w => (w.due || 0) <= now).length;
  const cap = Math.max(5, Number($('#rev-cap').value) || 25);
  if (due <= cap) return toast('积压不超过每日上限，无需分摊');
  if (!confirm(`把 ${due} 个到期词按每天 ${cap} 个分摊到约 ${Math.ceil(due / cap)} 天？\n（只调整出现时间，不改记忆进度；期间建议暂停收新词）`)) return;
  try {
    const res = await api('/api/spread', 'POST', { per_day: cap });
    await loadWords();
    renderReviewSetup();
    toast(`已分摊：${res.spread} 个词 → 每天约 ${res.per_day} 个，共 ${res.days} 天`);
  } catch (e) {
    toast('分摊失败：' + e.message);
  }
});

$('#auto-speak').addEventListener('change', e => {
  autoSpeak = e.target.checked;
  localStorage.setItem('wbAutoSpeak', autoSpeak ? '1' : '0');
});

$('#btn-start-review').addEventListener('click', startReviewBatch);

async function startReviewBatch() {
  if (state.review.active) return;
  const scope = $('#rev-scope').value;
  const mode = $('#rev-mode').value;
  const now = Date.now() / 1000;
  if (mode === 'drill') await loadConfusables();
  if (state.review.active) return;
  const cap = Math.max(5, Number($('#rev-cap').value) || 25);
  const list = ReviewPolicy.batch(state.words, scope, mode, state.confusables.map, now, cap);
  if (!list.length) return toast('这个范围内没有需要复习的生词');
  let drill = null;
  if (mode === 'drill') {
    drill = {};
    list.forEach(w => {
      const others = state.confusables.map[w.word].filter(x => x !== w.word).slice(0, 3);
      const opts = [w.word, ...others];
      for (let i = opts.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [opts[i], opts[j]] = [opts[j], opts[i]];
      }
      drill[w.word] = opts;
    });
  }
  state.review = {
    active: true, queue: list, idx: 0, revealed: false,
    mode, scope, drill,
    missed: new Set(), missedList: [],
    total: list.length, done: 0,
  };
  $('#review-setup').classList.add('hidden');
  $('#review-summary').classList.add('hidden');
  $('#review-stage').classList.remove('hidden');
  showReviewCard();
}

function showReviewCard() {
  const rv = state.review;
  const w = rv.queue[rv.idx];
  rv.revealed = false;
  rv.request = null;
  drillPending = null;
  $('#progress-fill').style.width = (rv.total ? rv.done / rv.total * 100 : 0) + '%';
  $('#progress-text').textContent = `已通过 ${rv.done} / ${rv.total}` +
    (rv.queue.length - rv.idx > 0 ? ` · 还剩 ${rv.queue.length - rv.idx} 个` : '');
  const isDrill = rv.mode === 'drill';
  const masked = rv.mode === 'context' && ReviewPolicy.mask(w.sentence, w.word);
  $('#rev-word').classList.toggle('hidden', isDrill || !!masked);
  $('#rev-phonetic').classList.toggle('hidden', isDrill || !!masked);
  $('#rev-speak').classList.toggle('hidden', isDrill || !!masked);
  $('#drill-front').classList.toggle('hidden', !isDrill);
  $('#btn-reveal').classList.toggle('hidden', isDrill);
  $('#btn-reveal').textContent = masked ? '核对单词和释义' : '显示中文';
  $('#btn-drill-next').classList.add('hidden');
  $('#drill-result').classList.add('hidden');
  $('#rev-back').classList.add('hidden');
  $('#rev-actions').classList.remove('hidden');
  $('#grade-actions').classList.add('hidden');
  if (isDrill) {
    // 辨析题：只给中文释义，选对应的英文词（选项来自自己生词本里的相似词）
    $('#rev-context').classList.add('hidden');
    const meanings = JSON.parse(w.meanings || '[]').slice(0, 3);
    $('#drill-meanings').innerHTML = meanings.map(m =>
      `<div>${esc(m).replace(/^([a-z]{1,4}\.)\s/, '<span class="sense-pos">$1</span> ')}</div>`
    ).join('') || '<span class="muted">（这个词还没填释义）</span>';
    const opts = rv.drill[w.word] || [w.word];
    $('#drill-opts').innerHTML = opts.map(o =>
      `<button class="opt-btn" data-w="${esc(o)}">${esc(o)}</button>`).join('');
    $$('#drill-opts .opt-btn').forEach(b =>
      b.addEventListener('click', () => drillPick(b)));
    return;
  }
  $('#rev-word').textContent = w.word;
  $('#rev-word').classList.toggle('long', w.word.length > 24);
  $('#rev-phonetic').textContent = w.phonetic ? '/' + w.phonetic + '/' : '';
  if (autoSpeak && !masked) speak(w.word);
  const ctx = $('#rev-context');
  ctx.classList.toggle('hidden', !masked);
  ctx.textContent = masked || '';
}

function revealCard() {
  const rv = state.review;
  if (!rv.active || rv.revealed || rv.mode === 'drill') return;
  rv.revealed = true;
  const w = rv.queue[rv.idx];
  for (const id of ['#rev-word', '#rev-phonetic', '#rev-speak']) $(id).classList.remove('hidden');
  const meanings = JSON.parse(w.meanings || '[]');
  $('#rev-meanings').innerHTML = meanings.map(m =>
    `<div>${esc(m).replace(/^([a-z]{1,4}\.)\s/, '<span class="sense-pos">$1</span> ')}</div>`
  ).join('') || '<span class="muted">（这个词还没填释义，去生词本里补充吧）</span>';
  $('#rev-sentence').textContent = w.sentence ? '文中：' + w.sentence : '';
  renderMorphInto($('#rev-morph'), w.word);
  const grp = (state.confusables.map[w.word] || []).filter(x => x !== w.word);
  $('#rev-confuse').innerHTML = grp.length
    ? `<div class="cf-title">⚠ 易混：${grp.map(x => esc(x)).join('、')}</div>` : '';
  $('#rev-back').classList.remove('hidden');
  $('#rev-actions').classList.add('hidden');
  $('#grade-actions').classList.remove('hidden');
}

/* ---- 构词拆解：长单词按 后缀链+前缀 拆成组块（chunking），并标注是否来自生词本内的词 ---- */
const SUFFIX_TABLE = [
  ['ically', '副词后缀'], ['ation', '名词后缀·动作/结果'], ['ition', '名词后缀'],
  ['tion', '名词后缀·动作/结果'], ['sion', '名词后缀'], ['ment', '名词后缀·结果/手段'],
  ['ness', '名词后缀·性质'], ['able', '形容词后缀·可…的'], ['ible', '形容词后缀·可…的'],
  ['ally', '副词后缀'], ['ical', '形容词后缀'], ['ous', '形容词后缀·多…的'],
  ['ious', '形容词后缀'], ['ive', '形容词后缀·有…性质'], ['ful', '形容词后缀·充满…的'],
  ['less', '形容词后缀·无…的'], ['ance', '名词后缀·状态'], ['ence', '名词后缀·状态'],
  ['ize', '动词后缀·使…化'], ['ise', '动词后缀·使…化'], ['ify', '动词后缀·使…化'],
  ['ic', '形容词后缀'], ['ary', '形容词后缀'], ['ly', '副词后缀·以…方式'],
  ['al', '形容词后缀'], ['er', '名词后缀·…的人/物'], ['or', '名词后缀·…的人/物'],
  ['ing', '现在分词/动名词'],
].sort((a, b) => b[0].length - a[0].length);

const PREFIX_TABLE = [
  ['un', '不/相反'], ['re', '再次'], ['in', '不/向内'], ['im', '不'], ['il', '不'], ['ir', '不'],
  ['dis', '相反/去除'], ['pre', '预先'], ['post', '之后'], ['over', '过度'], ['under', '不足/在下'],
  ['sub', '下/次级'], ['trans', '转变/横穿'], ['inter', '之间/相互'], ['anti', '反对'],
  ['auto', '自动/自己'], ['mis', '错误'], ['non', '非'], ['super', '超过'], ['out', '超过'],
  ['de', '去除/向下'], ['ex', '向外/前任'], ['en', '使…'], ['con', '共同'], ['com', '共同'],
  ['pro', '向前'],
].sort((a, b) => b[0].length - a[0].length);   // 最长前缀优先（inter 优先于 in）

function morphCandidates(word) {
  const book = new Set(state.words.map(w => w.word));
  const steps = [];
  let cur = word;
  for (let depth = 0; depth < 3; depth++) {
    const hit = SUFFIX_TABLE.find(([suf]) =>
      cur.endsWith(suf) && cur.length - suf.length >= 4);
    if (!hit) break;
    const suf = hit[0];
    const stem = cur.slice(0, -suf.length);
    // 候选（拼写还原），每个候选带自己的后缀标注
    const cands = [{ stem, suf }];
    if (suf === 'ally') {
      cands.push({ stem: stem + 'ic', suf }, { stem: stem + 'al', suf }, { stem: stem + 'y', suf });
    }
    if (stem.endsWith('i')) cands.push({ stem: stem.slice(0, -1) + 'y', suf });
    if (suf === 'tion' || suf === 'sion') {
      cands.push({ stem: stem.slice(0, -1) + 'e', suf });
      if (stem.endsWith('pt')) {
        cands.push({ stem: stem.slice(0, -2) + 'be', suf }, { stem: stem.slice(0, -2) + 've', suf });
      }
      if (cur.length - 3 >= 4) cands.push({ stem: cur.slice(0, -3), suf: 'ion' });  // oppress+ion 型
    }
    if (suf === 'ation') {
      cands.push({ stem: stem + 'ate', suf }, { stem: stem.slice(0, -1) + 'e', suf });
    }
    if (suf === 'ment') cands.push({ stem: stem.slice(0, -1) + 'e', suf });
    cands.push({ stem: stem + 'e', suf });
    const inBook = cands.find(c => book.has(c.stem));
    const base = inBook ? inBook.stem : stem;
    steps.push({ stem: base, suf, desc: hit[1], inBook: !!inBook, cands });
    cur = base;
    // 多级拆词仅在中间产物是生词本真实词时继续（否则停在已验证的最长链）
    if (!inBook) break;
  }
  if (!steps.length) {
    // 无后缀链：仅当前缀能落在生词本的真实词上时给前缀
    if (word.length >= 8) {
      const ph = PREFIX_TABLE.find(([p]) => word.startsWith(p) && word.length - p.length >= 4);
      const rest = ph ? word.slice(ph[0].length) : null;
      if (ph && book.has(rest)) return { steps: [], pre: { pre: ph[0], desc: ph[1], rest }, deepest: rest };
    }
    return null;
  }
  const last = steps[steps.length - 1];
  let pre = null;
  const ph = PREFIX_TABLE.find(([p]) => last.stem.startsWith(p) && last.stem.length - p.length >= 4);
  if (ph) {
    const rest = last.stem.slice(ph[0].length);
    if (book.has(rest)) pre = { pre: ph[0], desc: ph[1], rest };
  }
  return { steps, pre, deepest: last.stem };
}

let morphInfoCache = JSON.parse(localStorage.getItem('wbMorphInfo') || '{}');

function bookMeaning(w) {
  const x = state.words.find(v => v.word === w);
  if (!x) return null;
  const ms = JSON.parse(x.meanings || '[]');
  return ms[0] || null;
}

function buildMorphHtml(word, m, deepestInfo) {
  if (!m) return '';
  const bookRest = m.pre && state.words.some(v => v.word === m.pre.rest);
  const anchored = m.steps.some(s => s.inBook) ||
    (deepestInfo != null) || bookRest;
  if (!anchored) return '';
  const segs = [];
  if (m.pre) {
    segs.push(`<b>${esc(m.pre.pre)}-</b><span class="muted">(${esc(m.pre.desc)})</span>`);
    if (!m.steps.length) {
      const meaning = bookMeaning(m.pre.rest) || (deepestInfo && deepestInfo.meaning);
      segs.push(`<b>${esc(m.pre.rest)}</b>` +
        (meaning ? `<span class="muted">(${esc(meaning)})</span>` : ''));
    }
  }
  // 后缀链：最深层词干先出现，之后按剥离的逆序逐个补后缀
  const n = m.steps.length;
  for (let i = n - 1; i >= 0; i--) {
    const st = m.steps[i];
    if (i === n - 1) {
      let shown = st.stem, meaning = bookMeaning(st.stem);
      if (deepestInfo) {
        shown = deepestInfo.text;
        meaning = meaning || deepestInfo.meaning;
      }
      segs.push(`<b>${esc(shown)}</b>` +
        (meaning ? `<span class="muted">(${esc(meaning)})</span>` : ''));
      const sufLabel = deepestInfo && deepestInfo.suf ? deepestInfo.suf : st.suf;
      segs.push(`<b>+ ${esc(sufLabel)}</b><span class="muted">(${esc(st.desc)})</span>`);
    } else {
      segs.push(`<b>+ ${esc(st.suf)}</b><span class="muted">(${esc(st.desc)})</span>`);
    }
  }
  return segs.join(' ');
}

async function resolveDeepest(word, m) {
  if (!m || !m.steps.length) return null;
  const deepest = m.steps[m.steps.length - 1].stem;
  if (morphInfoCache[deepest] !== undefined) return morphInfoCache[deepest];
  // 长候选优先（真词根多为完整动词/名词，如 communicate 优于 commun）
  const ordered = [...(m.steps[m.steps.length - 1].cands || [{ stem: deepest, suf: '' }])]
    .sort((a, b) => b.stem.length - a.stem.length);
  for (const c of ordered) {
    if (c.stem.length < 3) continue;
    try {
      const d = await api('/api/lookup?q=' + encodeURIComponent(c.stem) + '&mode=phrase');
      if (d.found && d.source === 'dict' && d.senses && d.senses.length &&
          !/人名|姓氏|缩写|abbr/i.test(d.senses[0])) {
        const info = { text: c.stem, meaning: d.senses[0], suf: c.suf };
        morphInfoCache[deepest] = info;
        localStorage.setItem('wbMorphInfo', JSON.stringify(morphInfoCache));
        return info;
      }
    } catch (e) { return null; }
  }
  morphInfoCache[deepest] = null;
  localStorage.setItem('wbMorphInfo', JSON.stringify(morphInfoCache));
  return null;
}

const morphToken = {};
function renderMorphInto(el, word) {
  const key = el.id || 'morph';
  morphToken[key] = word;
  const m = morphCandidates(word);
  if (!m) { el.innerHTML = ''; return; }
  const deepest = m.steps.length ? m.steps[m.steps.length - 1].stem : null;
  const info = deepest && morphInfoCache[deepest] !== undefined ? morphInfoCache[deepest] : undefined;
  const html = buildMorphHtml(word, m, info);
  el.innerHTML = html ? '🧩 ' + html : '';
  // 最底层词干未验证 → 有道查证是否真词（按候选长度优先，结果缓存），是则补释义并修正拼写
  if (deepest && morphInfoCache[deepest] === undefined) {
    resolveDeepest(word, m).then(info2 => {
      if (morphToken[key] !== word) return;
      const html2 = buildMorphHtml(word, m, info2);
      el.innerHTML = html2 ? '🧩 ' + html2 : '';
    });
  }
}
let drillPending = null;

function drillPick(btn) {
  const rv = state.review;
  if (!rv.active || rv.revealed) return;
  rv.revealed = true;
  const w = rv.queue[rv.idx];
  const correct = btn.dataset.w.toLowerCase() === w.word.toLowerCase();
  drillPending = { w, result: correct ? 2 : 0 };
  $$('#drill-opts .opt-btn').forEach(b => {
    b.disabled = true;
    if (b.dataset.w.toLowerCase() === w.word.toLowerCase()) b.classList.add('correct');
    else if (b === btn) b.classList.add('wrong');
  });
  // 翻面：单词 + 释义 + 易混对比
  $('#rev-word').textContent = w.word;
  $('#rev-word').classList.toggle('long', w.word.length > 24);
  $('#rev-phonetic').textContent = w.phonetic ? '/' + w.phonetic + '/' : '';
  $('#rev-phonetic').classList.remove('hidden');
  $('#rev-speak').classList.remove('hidden');
  if (autoSpeak) speak(w.word);
  const meanings = JSON.parse(w.meanings || '[]');
  $('#rev-meanings').innerHTML = meanings.map(m =>
    `<div>${esc(m).replace(/^([a-z]{1,4}\.)\s/, '<span class="sense-pos">$1</span> ')}</div>`
  ).join('') || '<span class="muted">（这个词还没填释义）</span>';
  $('#rev-sentence').textContent = w.sentence ? '文中：' + w.sentence : '';
  renderMorphInto($('#rev-morph'), w.word);
  const grp = (state.confusables.map[w.word] || []).filter(x => x !== w.word);
  $('#rev-confuse').innerHTML = grp.length ? '<div class="cf-title">⚠ 易混对比</div>' +
    grp.map(x => {
      const cw = state.words.find(v => v.word === x);
      const ms = cw ? JSON.parse(cw.meanings || '[]').slice(0, 2).join('；') : '';
      return `<div class="cf-row"><b class="cf-word">${esc(x)}</b> ` +
        `<span class="muted">${esc(ms)}</span>` +
        `<button class="speak-btn cf-spk" data-w="${esc(x)}">🔊</button></div>`;
    }).join('') : '';
  $('#rev-back').classList.remove('hidden');
  $('#drill-front').classList.add('hidden');
  const res = $('#drill-result');
  res.textContent = correct ? '✓ 答对了' : '✗ 答错了，正确答案是 ' + w.word;
  res.className = correct ? 'drill-ok' : 'drill-bad';
  $('#btn-drill-next').classList.remove('hidden');
}

async function drillNext() {
  const rv = state.review;
  if (!rv.active || !drillPending) return;
  const { result } = drillPending;
  drillPending = null;
  await applyReviewGrade(result);
}

$('#rev-confuse').addEventListener('click', e => {
  const b = e.target.closest('.cf-spk');
  if (b) speak(b.dataset.w);
});

async function grade(result) {
  const rv = state.review;
  if (!rv.active || !rv.revealed || rv.mode === 'drill') return;
  await applyReviewGrade(result);
}

async function applyReviewGrade(result) {
  const rv = state.review;
  if (rv.saving) return;
  const w = rv.queue[rv.idx];
  const retry = rv.missed.has(w.id);
  if (ReviewPolicy.schedules(rv.scope, rv.mode, retry)) {
    const buttons = $$('#grade-actions button');
    if (!rv.request) {
      const id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
      rv.request = { id: w.id, result, mode: rv.mode, request_id: id };
    }
    rv.saving = true;
    buttons.forEach(b => { b.disabled = true; });
    result = rv.request.result;
    try {
      const res = await api('/api/review', 'POST', rv.request);
      Object.assign(w, res.review);
      const cached = state.words.find(x => x.id === w.id);
      if (cached) Object.assign(cached, res.review);
    } catch (e) {
      toast('未确认保存，点原评分重试：' + e.message, 3500);
      return;
    } finally {
      rv.saving = false;
      buttons.forEach(b => { b.disabled = false; });
    }
  }
  if (result === 2) {
    rv.done++;
  } else if (!retry) {
    rv.missed.add(w.id);
    rv.missedList.push({ word: w, result });
    rv.queue.push(w);
  }
  rv.idx++;
  if (rv.idx >= rv.queue.length) return showSummary();
  showReviewCard();
}

function showSummary() {
  const rv = state.review;
  rv.active = false;
  $('#review-stage').classList.add('hidden');
  const box = $('#review-summary');
  box.classList.remove('hidden');
  const missed = rv.missedList || [];
  const nWrong = missed.filter(x => x.result === 0).length;
  const nFuzzy = missed.filter(x => x.result === 1).length;
  box.innerHTML = `
    <h2>本轮复习完成 🎉</h2>
    <div class="sum-row">
      <div class="sum-item good"><div class="n">${rv.total - missed.length}</div>一次通过</div>
      <div class="sum-item bad"><div class="n">${nWrong}</div>不认识</div>
      <div class="sum-item mid"><div class="n">${nFuzzy}</div>模糊</div>
    </div>
    ${missed.length ? `
      <p class="muted">这些词首次回忆时卡住了，各加练了一次：</p>
      <div class="sum-words">${missed.map(x =>
        `<span class="chip${x.result === 1 ? ' mid' : ''}">${esc(x.word.word)}</span>`).join('')}</div>
      <div class="rev-actions">
        <button class="primary" id="btn-again-wrong">现在再来一轮没掌握的（${missed.length}）</button>
        <button class="ghost" id="btn-back-setup">返回</button>
      </div>` : `
      <p class="muted">全部一次通过，漂亮！</p>
      <div class="rev-actions"><button class="primary" id="btn-back-setup">返回</button></div>`}
  `;
  const again = $('#btn-again-wrong');
  if (again) again.addEventListener('click', () => {
    const list = missed.map(x => x.word);
    if (!list.length) return;
    // 关键：新建一轮完整会话（active 必须置回 true，否则第一张卡点击/按键全部无效）
    state.review = {
      active: true, queue: list, idx: 0, revealed: false,
      mode: rv.mode, scope: 'practice', drill: rv.drill, missed: new Set(), missedList: [],
      total: list.length, done: 0,
    };
    $('#review-summary').classList.add('hidden');
    $('#review-stage').classList.remove('hidden');
    showReviewCard();
  });
  // 积压赶进度：今日上限批次背完后，还有积压可继续下一批
  const now = Date.now() / 1000;
  const stillDue = state.words.filter(w => (w.due || 0) <= now).length;
  if (ReviewPolicy.schedules(rv.scope, rv.mode, false) && stillDue > 0) {
    box.insertAdjacentHTML('beforeend', `
      <div class="rev-actions" style="margin-top:8px">
        <button class="ghost" id="btn-next-batch">继续下一批（还有 ${stillDue} 个积压）</button>
      </div>`);
    $('#btn-next-batch').addEventListener('click', () => {
      startReviewBatch();
    });
  }
  $('#btn-back-setup').addEventListener('click', renderReviewSetup);
}

$('#btn-reveal').addEventListener('click', revealCard);
$('#btn-stop-review').addEventListener('click', () => {
  if (state.review.saving) return toast('正在保存当前评分');
  state.review.active = false;
  renderReviewSetup();
});
$('#rev-speak').addEventListener('click', () => speak(state.review.queue[state.review.idx].word));
$('#btn-grade-0').addEventListener('click', () => grade(0));
$('#btn-grade-1').addEventListener('click', () => grade(1));
$('#btn-grade-2').addEventListener('click', () => grade(2));

document.addEventListener('keydown', e => {
  if (!state.review.active) return;
  if (!$('#view-review').classList.contains('active') || e.repeat) return;
  const rv = state.review;
  if (rv.mode === 'drill') {
    if (rv.revealed && (e.code === 'Space' || e.code === 'Enter')) {
      e.preventDefault();
      drillNext();
    }
    return;   // 辨析模式打分靠点选项，1/2/3 无效
  }
  if (e.code === 'Space') { e.preventDefault(); revealCard(); return; }
  if (state.review.revealed) {
    if (e.key === '1') grade(0);
    if (e.key === '2') grade(1);
    if (e.key === '3') grade(2);
  }
});

/* ================= 帮助 / 设置 / 初始化 ================= */

$('#auto-popup').addEventListener('change', e => {
  settings.autoPopup = e.target.checked;
  saveSettings();
});

$('#help-mask').addEventListener('click', e => {
  if (e.target.id === 'help-mask' || e.target.id === 'btn-help-close')
    $('#help-mask').classList.add('hidden');
});

$('#tab-read').addEventListener('click', () => switchTab('read'));
$('#tab-book').addEventListener('click', () => switchTab('book'));
$('#tab-review').addEventListener('click', () => switchTab('review'));

// 首次使用自动弹帮助
if (!localStorage.getItem('wbHelpSeen')) {
  $('#help-mask').classList.remove('hidden');
  localStorage.setItem('wbHelpSeen', '1');
}

(async function init() {
  $('#auto-popup').checked = settings.autoPopup;
  await Promise.all([loadWords(), loadArticles()]);
  const last = +localStorage.getItem('wbLastArticle') || 0;
  const a = state.articles.find(x => x.id === last) || state.articles[0];
  if (a) openArticle(a.id);
})().catch(error => {
  $('#article-status').textContent = '加载失败：' + error.message;
  toast('加载失败：' + error.message, 6000);
});
