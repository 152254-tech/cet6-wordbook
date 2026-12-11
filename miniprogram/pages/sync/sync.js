const ReviewPolicy = require('../../utils/review-policy.js');
const { saveSRS } = require('../../utils/store.js');

Page({
  data: { expText: '', impText: '', impMsg: '', stat: '' },

  onLoad() { this.stat(); },

  stat() {
    const app = getApp();
    const s = app.srs.srs;
    const now = Date.now() / 1000;
    let due = 0;
    Object.keys(s).forEach(k => { if ((s[k].due || 0) <= now) due++; });
    this.setData({ stat: '共 ' + app.data.words.length + ' 词 · 今日到期 ' + due });
  },

  genExp() {
    const j = {
      exported_at: Date.now() / 1000,
      exported_str: new Date().toLocaleString(),
      progress: getApp().srs.srs,
      version: 2,
      events: getApp().srs.events || [],
    };
    const text = JSON.stringify(j);
    this.setData({ expText: text });
    wx.setClipboardData({
      data: text,
      success: () => wx.showToast({ title: '进度码已复制，去微信粘贴发给电脑', icon: 'none', duration: 3000 }),
    });
  },

  doImport() {
    const raw = this.data.impText.trim();
    if (!raw) return;
    let j;
    try { j = JSON.parse(raw); } catch (e) {
      this.setData({ impMsg: '⚠ 不是有效的 JSON' });
      return;
    }
    const app = getApp();
    try {
      const result = ReviewPolicy.merge(app.srs, j);
      if (!saveSRS(result.state)) throw new Error('保存失败，请重试');
      app.srs = result.state;
      this.setData({ impMsg: '✓ 已合并 ' + result.merged + ' 个词，新增 ' + result.added + ' 条复习历史' });
    } catch (e) {
      this.setData({ impMsg: '⚠ ' + e.message });
      return;
    }
    this.stat();
  },

  onImp(e) { this.setData({ impText: e.detail.value }); },
});
