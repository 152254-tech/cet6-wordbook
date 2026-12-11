const data = require('./data.js');
const { loadSRS } = require('./utils/store.js');

App({
  globalData: { autoSpeak: true },
  data,
  srs: null,
  onLaunch() {
    this.srs = loadSRS(data);
    const v = wx.getStorageSync('wbAutoSpeak');
    if (v !== '' && v !== undefined) this.globalData.autoSpeak = !!v;
  },
  saveSRS(s) {
    try { wx.setStorageSync('wbSRS_V1', s); } catch (e) {}
  },
});
