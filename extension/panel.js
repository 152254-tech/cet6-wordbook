/* 面板：渲染最近一次选词/选句的卡片（来自 background 写入 storage.session） */

const TAG_MAP = { CET4: '四级', CET6: '六级', 考研: '考研', TOEFL: '托福', IELTS: '雅思', GRE: 'GRE', GMAT: 'GMAT', 商务英语: '商务' };
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function speak(text, accent = 'us') {
  if (!text) return;
  try {
    const a = new Audio('https://dict.youdao.com/dictvoice?audio=' +
      encodeURIComponent(text) + '&type=' + (accent === 'uk' ? 1 : 2));
    a.play().catch(() => {});
  } catch (e) {}
}

function senseLabel(s) {
  const m = s.match(/^([a-z]{1,4}\.)\s*(.*)$/);
  return m ? `<span class="pos">${esc(m[1])}</span><span>${esc(m[2])}</span>`
           : `<span>${esc(s)}</span>`;
}

let current = null;
let justAdded = false;

function render(card) {
  const el = document.getElementById('card');
  const qInput = document.getElementById('q');
  if (card && card.word && document.activeElement !== qInput) {
    qInput.value = card.word;
  }
  if (!card) {
    el.innerHTML = '<div class="empty">在网页或 PDF 里选中文字 → 右键<br>「📖 六级生词本 · 查词 / 翻译所选」</div>';
    return;
  }
  const tags = (card.tags || []).slice(0, 3).map(t => {
    const label = TAG_MAP[t] || t;
    return `<span class="tag${t === 'CET6' ? ' cet6' : ''}">${esc(label)}</span>`;
  }).join('');
  const spk = `<button class="spk" data-accent="uk" title="英音">英</button>
               <button class="spk" data-accent="us" title="美音">美</button>`;

  let bodyHtml;
  if (card.mode === 'sentence') {
    bodyHtml = `
      <div class="head"><b>句子翻译</b><span class="tags"><span class="tag">机翻 · 整句翻译</span></span>${spk}</div>
      <div class="mt">${esc((card.senses || [])[0] || '翻译失败，请重试')}</div>
      <div class="actions" id="actions"></div>`;
  } else {
    const senses = card.senses || [];
    const list = senses.slice(0, 3).map((s, i) =>
      `<label class="sense"><input type="checkbox" data-i="${i}" ${i < 3 ? 'checked' : ''}> ${senseLabel(s)}</label>`
    ).join('');
    const rest = senses.length > 3 ? senses.slice(3).map((s, j) =>
      `<label class="sense"><input type="checkbox" data-i="${3 + j}"> ${senseLabel(s)}</label>`
    ).join('') : '';
    bodyHtml = `
      <div class="head">
        <b>${esc(card.word)}</b>
        <span class="phon">${card.phonetic ? '/' + esc(card.phonetic) + '/' : ''}</span>
        ${spk}
        <span class="tags">${tags}</span>
      </div>
      <div id="senses">${list}${rest ? '<div class="wfs" id="more-tip">还有 ' + (senses.length - 3) + ' 条释义，点此展开 ▾</div>' : ''}
        ${rest ? '<div id="rest" style="display:none">' + rest + '</div>' : ''}</div>
      ${(card.forms || []).length ? `<div class="wfs">词形：${esc(card.forms.join('；'))}</div>` : ''}
      ${justAdded ? '<div class="ok">✓ 已加入生词本（勾选后可点「更新释义」）</div>' : ''}
      <div class="actions" id="actions"></div>`;
  }
  el.innerHTML = bodyHtml;

  el.querySelectorAll('.spk').forEach(b =>
    b.addEventListener('click', () => speak(card.word, b.dataset.accent)));

  const moreTip = el.querySelector('#more-tip');
  if (moreTip) moreTip.addEventListener('click', () => {
    el.querySelector('#rest').style.display = 'block';
    moreTip.remove();
  });

  const actions = el.querySelector('#actions');
  if (card.mode === 'sentence') {
    if ((card.senses || []).length) {
      const b = document.createElement('button');
      b.className = 'btn ghost';
      b.textContent = '也收进生词本';
      b.addEventListener('click', async () => {
        const res = await chrome.runtime.sendMessage({
          type: 'add', body: { word: card.word, phonetic: '', meanings: [card.senses[0]] },
        });
        b.textContent = res && res.ok ? (res.exists ? '已在生词本中' : '已收进 ✔') : '加入失败';
      });
      actions.appendChild(b);
    }
  } else {
    const add = document.createElement('button');
    add.className = 'btn';
    add.textContent = justAdded ? '更新释义' : '＋ 加入生词本';
    add.addEventListener('click', async () => {
      const picked = [...el.querySelectorAll('input:checked')]
        .map(cb => (card.senses || [])[+cb.dataset.i]).filter(Boolean);
      if (!picked.length) { add.textContent = '请先勾选释义'; return; }
      const res = await chrome.runtime.sendMessage({
        type: 'add', body: { word: card.word, phonetic: card.phonetic || '', meanings: picked },
      });
      if (res && res.ok) {
        justAdded = true;
        add.textContent = res.exists ? '✓ 已在生词本' : '✓ 已加入';
        if (res.exists && res.id) addExistsDelete(res.id);
      } else {
        add.textContent = '加入失败';
      }
    });
    actions.appendChild(add);
  }
}

function addExistsDelete(id) {
  const actions = document.getElementById('actions');
  if (!actions || actions.querySelector('.danger')) return;
  const b = document.createElement('button');
  b.className = 'btn danger';
  b.textContent = '移出生词本';
  b.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'delete', id });
    b.textContent = '已移出';
    b.disabled = true;
    justAdded = false;
  });
  actions.appendChild(b);
}

async function load() {
  const d = await chrome.storage.session.get('wbCard');
  const card = d.wbCard;
  if (card && (!current || card.ts !== current.ts)) justAdded = false;
  current = card || null;
  render(card);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.wbCard) load();
});

/* 查询框：手动改词重查（修 PDF 取词伪影，比如 "o viewed" 里的孤立字母） */
document.getElementById('qf').addEventListener('submit', async e => {
  e.preventDefault();
  const text = document.getElementById('q').value.trim();
  if (!text) return;
  document.getElementById('card').innerHTML = '<div class="empty">查询中…</div>';
  const res = await chrome.runtime.sendMessage({ type: 'cardFor', text });
  if (!res || !res.ok) {
    document.getElementById('card').innerHTML =
      '<div class="empty">没有查到（词典和机翻都无结果）</div>';
  }
  // 成功时 storage.onChanged 会触发 load() 重新渲染
});

load();
