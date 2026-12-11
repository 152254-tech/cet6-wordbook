const { speak } = require('../../utils/store.js');

Page({
  data: { q: '', hideCn: false, list: [] },

  onLoad() {
    this.setData({ hideCn: !!wx.getStorageSync('wbHideCn') });
    this.render();
  },
  onShow() { this.render(); },

  onQ(e) { this.setData({ q: e.detail.value }); this.render(); },
  onHideCn() {
    const v = !this.data.hideCn;
    this.setData({ hideCn: v });
    wx.setStorageSync('wbHideCn', v);
    this.render();
  },

  render() {
    const app = getApp();
    const kw = this.data.q.trim().toLowerCase();
    const now = Date.now() / 1000;
    const list = app.data.words
      .filter(w => !kw || w.word.indexOf(kw) >= 0)
      .map(w => {
        const s = app.srs.srs[w.word];
        const merged = Object.assign({}, w, s);
        merged.lvText = s.level >= 2 ? '已掌握' : s.level === 1 ? '模糊' : '生词';
        merged.lvCls = 'lv' + (s.level || 0);
        if (s.last_review) {
          merged.due = (s.due || 0) <= now ? '今天该复习' : Math.ceil(((s.due || 0) - now) / 86400) + '天后复习';
        }
        merged.morph = app.data.morph[w.word] || '';
        merged.cf = (app.data.conf[w.word] || []).filter(x => x !== w.word).join('、');
        return merged;
      });
    this.setData({ list });
  },

  say(e) { speak(e.currentTarget.dataset.w); },
});
