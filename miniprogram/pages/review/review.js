const { live, speak, saveSRS } = require('../../utils/store.js');
const ReviewPolicy = require('../../utils/review-policy.js');
const SCOPES = ['due', 'unmastered', 'difficult', 'all'];
const MODES = ['word', 'context', 'drill'];

Page({
  data: {
    scope: 'due',
    mode: 'word',
    autoSpeak: true,
    capInput: 25,
    capNote: '',
    counts: '',
    stage: false,      // 是否处于答题界面
    summary: false,
    w: null,           // 当前词（含 srs 字段）
    reveal: false,
    ctxMask: '',
    drillMeanings: [],
    drillOpts: [],
    drillPick: null,   // {chosen, correct}
    back: false,
    progress: 0,
    ptext: '',
    sumText: null,
    missedChips: [],
    morph: '',
    cf: '',
  },

  onLoad() {
    this.setData({ autoSpeak: !!wx.getStorageSync('wbAutoSpeak'), capInput: Math.max(5, Number(wx.getStorageSync('wbCap')) || 25) });
    this.refreshCounts();
    // 断点续背：上次复习中途退出过 → 询问是否继续
    const ss = wx.getStorageSync('wbSession');
    if (ss && ss.queue && ss.idx < ss.queue.length) {
      wx.showModal({
        title: '继续上次复习？',
        content: '第 ' + (ss.idx + 1) + ' 张 / 共 ' + ss.queue.length + '，还有 ' +
          (ss.queue.length - ss.idx) + ' 张没背完',
        confirmText: '继续',
        cancelText: '重新开始',
        success: res => {
          if (!res.confirm) { try { wx.removeStorageSync('wbSession'); } catch (e) {} return; }
          const queue = ss.queue.slice(ss.idx).map(nm => getApp().data.words.find(w => w.word === nm)).filter(Boolean);
          if (!queue.length) return;
          this.startReview({
            queue, mode: ss.mode, drill: ss.drill, scope: ss.scope,
            missedList: ss.missedList || [], total: ss.total, done: ss.done || 0,
          });
        },
      });
    }
  },

  onShow() {
    this.refreshCounts();
  },

  onScope(e) {
    this.setData({ scope: SCOPES[Number(e.detail.value)] || 'due', scopeIndex: Number(e.detail.value) });
  },
  onMode(e) {
    this.setData({ mode: MODES[Number(e.detail.value)] || 'word' });
  },
  onAutoSpeak(e) {
    this.setData({ autoSpeak: e.detail.value });
    wx.setStorageSync('wbAutoSpeak', e.detail.value);
    getApp().globalData.autoSpeak = e.detail.value;
  },

  say() { const w = this.data.w; if (w) speak(w.word); },

  startReview(opt) {
    this.rv = {
      active: true, queue: opt.queue, idx: opt.idx || 0, revealed: false,
      mode: opt.mode, drill: opt.drill || null, scope: opt.scope || 'due',
      missed: new Set((opt.missedList || []).map(x => x.w.word)), missedList: opt.missedList || [],
      total: opt.total || opt.queue.length, done: opt.done || 0,
    };
    this.setData({ mode: opt.mode, stage: true, summary: false, missedChips: [], sumText: null });
    this.showCard();
    this.saveSession();
  },

  refreshCounts() {
    const app = getApp();
    const now = Date.now() / 1000;
    let due = 0, un = 0;
    app.data.words.forEach(w => {
      const s = app.srs.srs[w.word];
      if ((s.due || 0) <= now) due++;
      if ((s.level || 0) < 2) un++;
    });
    this.setData({ counts: '今日到期 ' + due + ' · 未掌握 ' + un + ' · 共 ' + app.data.words.length +
      ' 词。' + ReviewPolicy.stats(app.srs.events, now) });
  },

  start() {
    const app = getApp();
    const scope = this.data.scope, mode = this.data.mode;
    const now = Date.now() / 1000;
    const cap = this.data.capInput;
    const list = ReviewPolicy.batch(app.data.words.map(w => live(app.data, app.srs, w.word)),
      scope, mode, app.data.conf, now, cap);
    if (!list.length) {
      wx.showToast({ title: '这个范围没有需要复习的词', icon: 'none' });
      return;
    }
    let drill = null;
    if (mode === 'drill') {
      drill = {};
      list.forEach(w => {
        const others = app.data.conf[w.word].filter(x => x !== w.word).slice(0, 3);
        const opts = [w.word].concat(others);
        for (let i = opts.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          const t = opts[i]; opts[i] = opts[j]; opts[j] = t;
        }
        drill[w.word] = opts;
      });
    }
    this.startReview({ queue: list, idx: 0, mode, drill, missedList: [], total: list.length, done: 0, scope });
  },

  onCap(e) {
    const v = Math.max(5, Math.min(200, Number(e.detail.value) || 25));
    wx.setStorageSync('wbCap', v);
    this.setData({ capInput: v });
    this.refreshCounts();
  },

  saveSession() {
    const rv = this.rv;
    if (!rv || !rv.active) return;
    try { wx.setStorageSync('wbSession', {
      queue: rv.queue.map(w => w.word), idx: rv.idx, mode: rv.mode,
      drill: rv.drill, scope: rv.scope, missedList: rv.missedList, total: rv.total, done: rv.done,
      savedAt: Date.now(),
    }); } catch (e) { wx.showToast({ title: '续背位置保存失败', icon: 'none' }); }
  },
  clearSession() { try { wx.removeStorageSync('wbSession'); } catch (e) {} },

  showCard() {
    const rv = this.rv;
    const w = rv.queue[rv.idx];
    rv.revealed = false;
    this.drillPending = null;
    const app = getApp();
    const prog = rv.total ? Math.round(rv.done / rv.total * 100) : 0;
    const confList = app.data.conf[w.word] || [];
    this.setData({
      w,
      reveal: false,
      back: false,
      progress: prog,
      ptext: '已通过 ' + rv.done + '/' + rv.total +
        (rv.queue.length - rv.idx > 0 ? ' · 还剩 ' + (rv.queue.length - rv.idx) + ' 个' : ''),
      ctxMask: rv.mode === 'context' ? ReviewPolicy.mask(w.sentence, w.word) : '',
      drillMeanings: [], drillOpts: [], drillPick: null,
      morph: app.data.morph[w.word] || '',
      cf: confList.filter(x => x !== w.word).join('、'),
    });
    if (rv.mode === 'drill') {
      const ms = (w.meanings || []).slice(0, 3);
      this.setData({ drillMeanings: ms, drillOpts: (rv.drill[w.word] || [w.word]) });
      return;
    }
    if (this.data.autoSpeak && !this.data.ctxMask) speak(w.word);
  },

  reveal() {
    const rv = this.rv;
    if (!rv.active || rv.revealed || rv.mode === 'drill') return;
    rv.revealed = true;
    this.setData({ reveal: true, back: true });
  },

  pick(e) {
    if (this.data.drillPick) return;
    const rv = this.rv;
    const w = rv.queue[rv.idx];
    const chosen = e.currentTarget.dataset.w;
    const correct = chosen.toLowerCase() === w.word.toLowerCase();
    this.drillPending = { w, result: correct ? 2 : 0 };
    this.setData({ drillPick: { chosen, correct }, back: true });
    if (this.data.autoSpeak) speak(w.word);
  },

  async grade(e) {
    if (!this.rv || !this.rv.revealed || this.rv.mode === 'drill') return;
    const result = Number(e.currentTarget.dataset.r);
    await this.applyGrade(result);
  },
  async drillNext() {
    const p = this.drillPending;
    if (!p) return;
    this.drillPending = null;
    await this.applyGrade(p.result);
  },

  async applyGrade(result) {
    const rv = this.rv;
    if (!rv || !rv.active || ![0, 1, 2].includes(result)) return;
    const w = rv.queue[rv.idx];
    const app = getApp();
    const retry = rv.missed.has(w.word);
    if (ReviewPolicy.schedules(rv.scope, rv.mode, retry)) {
      const previous = app.srs.srs[w.word];
      const now = Date.now() / 1000;
      const events = app.srs.events || [];
      app.srs.events = events.concat(ReviewPolicy.event(w.word, result, previous, rv.mode, now));
      app.srs.srs[w.word] = ReviewPolicy.next(previous, result, now);
      if (!saveSRS(app.srs)) {
        app.srs.srs[w.word] = previous;
        app.srs.events = events;
        wx.showToast({ title: '进度保存失败，请重试', icon: 'none' });
        return;
      }
    }
    if (result === 2) {
      rv.done++;
    } else if (!retry) {
      rv.missed.add(w.word);
      rv.missedList.push({ w, result });
      rv.queue.push(w);
    }
    rv.idx++;
    if (rv.idx >= rv.queue.length) { this.clearSession(); return this.summary(); }
    this.saveSession();
    this.showCard();
  },

  summary() {
    const rv = this.rv;
    const app = getApp();
    rv.active = false;
    const missed = rv.missedList;
    const n0 = missed.filter(x => x.result === 0).length;
    const n1 = missed.filter(x => x.result === 1).length;
    // 积压赶进度：今日到期还有剩余 → 提供再来一批
    const now = Date.now() / 1000;
    const stillDue = app.data.words.filter(w => (app.srs.srs[w.word].due || 0) <= now).length;
    this.setData({
      stage: false,
      summary: true,
      sumText: { pass: rv.total - missed.length, n0, n1 },
      missedChips: missed.map(x => ({ word: x.w.word, result: x.result })),
      moreBatch: ReviewPolicy.schedules(rv.scope, rv.mode, false) && stillDue > 0,
      moreCount: stillDue,
    });
    this.refreshCounts();
  },
  nextBatch() {
    this.setData({ summary: false, scope: 'due', scopeIndex: 0 });
    this.start();
  },
  again() {
    const missed = this.rv.missedList;
    const list = missed.map(x => x.w);
    this.startReview({ queue: list, idx: 0, mode: this.rv.mode, drill: this.rv.drill,
      missedList: [], total: list.length, done: 0, scope: 'practice' });
  },
  backSetup() { this.setData({ stage: false, summary: false }); this.refreshCounts(); },
});
