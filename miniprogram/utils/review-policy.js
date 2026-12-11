const ReviewPolicy = {
  newLimit: 5,

  batch(words, scope, mode, conf, now, cap) {
    let list = words.filter(w => {
      if (mode === 'drill' && (!conf[w.word] || conf[w.word].length < 2)) return false;
      if (scope === 'due') return (w.due || 0) <= now;
      if (scope === 'unmastered') return w.level < 2;
      if (scope === 'recent') return now - w.create_time < 7 * 86400;
      if (scope === 'difficult') return w.wrong_count >= 5;
      return true;
    });
    if (scope === 'difficult') {
      return list.sort((a, b) => b.wrong_count - a.wrong_count);
    }
    list.sort((a, b) => Number(!a.last_review) - Number(!b.last_review)
      || (a.due || 0) - (b.due || 0)
      || (a.create_time || a.created || 0) - (b.create_time || b.created || 0));
    if (scope === 'due') {
      let newCount = 0;
      list = list.filter(w => w.last_review || newCount++ < ReviewPolicy.newLimit).slice(0, cap);
    }
    return list;
  },

  mask(sentence, word) {
    if (!sentence || !word) return '';
    const target = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('(^|[^A-Za-z0-9])(' + target + ')(?![A-Za-z0-9])', 'gi');
    let matched = false;
    const masked = sentence.replace(re, (_, before) => {
      matched = true;
      return before + '____';
    });
    return matched ? masked : '';
  },

  schedules(scope, mode, retry) {
    return scope === 'due' && mode !== 'drill' && !retry;
  },

  event(word, result, previous, mode, now) {
    return { id: 'r-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2),
      word, result, reviewed_at: now, previous_review: previous.last_review || 0, mode };
  },

  validEvent(e) {
    return e && typeof e.id === 'string' && e.id.length > 0 && e.id.length <= 100 &&
      typeof e.word === 'string' && [0, 1, 2].includes(e.result) &&
      ['word', 'context'].includes(e.mode) &&
      Number.isFinite(e.reviewed_at) && e.reviewed_at > 0 && e.reviewed_at < 1e12 &&
      Number.isFinite(e.previous_review) && e.previous_review >= 0 &&
      e.previous_review <= e.reviewed_at;
  },

  merge(current, payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('进度码格式错误');
    const progress = payload.progress || payload;
    if (!progress || typeof progress !== 'object' || Array.isArray(progress)) throw new Error('进度格式错误');
    const next = { ...current, srs: { ...current.srs } };
    let merged = 0;
    for (const [word, rec] of Object.entries(progress)) {
      if (!Object.prototype.hasOwnProperty.call(next.srs, word)) continue;
      if (!rec || ![0, 1, 2].includes(rec.level) ||
          !['interval_days', 'known_count', 'wrong_count'].every(k =>
            Number.isSafeInteger(rec[k]) && rec[k] >= 0) ||
          !['last_review', 'due'].every(k => Number.isFinite(rec[k]) && rec[k] >= 0 && rec[k] < 1e12)) {
        throw new Error(word + ' 的复习记录无效');
      }
      const old = next.srs[word];
      if (rec.last_review > (old.last_review || 0)) {
        next.srs[word] = { ...rec, known_count: Math.max(rec.known_count, old.known_count || 0),
          wrong_count: Math.max(rec.wrong_count, old.wrong_count || 0) };
        merged++;
      }
    }
    const events = new Map((current.events || []).map(e => [e.id, e]));
    if (payload.events !== undefined && !Array.isArray(payload.events)) throw new Error('复习历史格式错误');
    let added = 0;
    for (const e of payload.events || []) {
      if (!ReviewPolicy.validEvent(e)) throw new Error('复习历史包含无效记录');
      const old = events.get(e.id);
      if (old && ['word', 'result', 'reviewed_at', 'previous_review', 'mode'].some(k => old[k] !== e[k])) {
        throw new Error('复习记录编号冲突');
      }
      if (!old) { events.set(e.id, e); added++; }
    }
    next.events = [...events.values()];
    return { state: next, merged, added };
  },

  stats(events, now) {
    const recent = (events || []).filter(e => e.reviewed_at <= now && e.reviewed_at >= now - 7 * 86400);
    const delayed = recent.filter(e => e.previous_review > 0 && e.reviewed_at - e.previous_review >= 86400);
    const recalled = delayed.filter(e => e.result === 2).length;
    return '近 7 天正式评分 ' + recent.length + ' 次 · 间隔至少 24 小时的复习 ' + delayed.length +
      (delayed.length ? ' 次，清楚记得 ' + Math.round(recalled / delayed.length * 100) + '%' : ' 次，等待积累记录');
  },

  next(state, result, now) {
    // Keep the offline rules in sync with server.py's do_review.
    const interval = result === 2 ? Math.min(60, Math.max(1, (state.interval_days || 0) * 2)) : result;
    return {
      level: result,
      known_count: (state.known_count || 0) + Number(result === 2),
      wrong_count: (state.wrong_count || 0) + Number(result === 0),
      interval_days: interval,
      due: now + Math.max(1, interval) * 86400,
      last_review: now,
    };
  },
};

if (typeof module !== 'undefined') module.exports = ReviewPolicy;
