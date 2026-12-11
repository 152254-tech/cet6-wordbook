/* 共享工具：SRS 存储 + live 词对象 */
const SRS_KEY = 'wbSRS_V1';

function loadSRS(data) {
  let s = wx.getStorageSync(SRS_KEY);
  if (!s || !s.srs) {
    const srs = {};
    data.words.forEach(w => {
      srs[w.word] = {
        level: w.level, interval_days: w.interval_days, due: w.due,
        known_count: w.known_count, wrong_count: w.wrong_count,
        last_review: w.last_review,
      };
    });
    s = { srs, created: Date.now() };
    wx.setStorageSync(SRS_KEY, s);
  } else {
    // 快照新增的词补充进来，不覆盖已有进度
    data.words.forEach(w => {
      if (!s.srs[w.word]) {
        s.srs[w.word] = {
          level: w.level, interval_days: w.interval_days, due: w.due,
          known_count: w.known_count, wrong_count: w.wrong_count,
          last_review: w.last_review,
        };
      }
    });
  }
  return s;
}

function saveSRS(s) {
  try { wx.setStorageSync(SRS_KEY, s); return true; } catch (e) { return false; }
}

function live(data, srs, word) {
  const w = data.words.find(x => x.word === word) || word;
  const extra = srs.srs[typeof word === 'string' ? word : word.word] || {};
  return Object.assign({}, w, extra);
}

function speak(text) {
  // 体验版需在右上角胶囊→开发调试→打开调试 后可用（域名未配置）
  try {
    const a = wx.createInnerAudioContext();
    a.src = 'https://dict.youdao.com/dictvoice?audio=' +
      encodeURIComponent(text) + '&type=2';
    a.play();
    a.onEnded(() => a.destroy());
    a.onError(() => { a.destroy(); });
  } catch (e) { /* 忽略 */ }
}

module.exports = { SRS_KEY, loadSRS, saveSRS, live, speak };
