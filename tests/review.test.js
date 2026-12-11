const assert = require('node:assert/strict');
const test = require('node:test');
const policy = require('../miniprogram/utils/review-policy.js');

test('due batch prioritizes old cards and limits new cards', () => {
  const fresh = Array.from({ length: 8 }, (_, i) => ({ word: 'new' + i, due: 0 }));
  const old = { word: 'old', due: 10, last_review: 1, wrong_count: 8 };
  const future = { word: 'future', due: 30, last_review: 1, wrong_count: 5 };
  const words = [...fresh, old, future];
  assert.deepEqual(policy.batch(words, 'due', 'word', {}, 20, 25), [old, ...fresh.slice(0, 5)]);
  assert.deepEqual(policy.batch(words, 'difficult', 'word', {}, 20, 25), [old, future]);
  assert.deepEqual(policy.batch(words, 'due', 'drill', { old: ['old', 'future'] }, 20, 5), [old]);
});

test('cloze masks exact targets and falls back when missing', () => {
  assert.equal(policy.mask('Act on it. Take action, then act again.', 'act'), '____ on it. Take action, then ____ again.');
  assert.equal(policy.mask('You can take it for granted.', 'take it for granted'), 'You can ____.');
  assert.equal(policy.mask('Take action.', 'act'), '');
});

test('history merge is atomic, deduplicates events, and supports old progress files', () => {
  const rec = policy.next({}, 0, 100000);
  const event = policy.event('act', 0, {}, 'word', 100000);
  const current = { srs: { act: rec }, events: [] };
  const merged = policy.merge(current, { progress: { act: rec }, events: [event] });
  assert.equal(merged.added, 1);
  assert.equal(policy.merge(merged.state, { progress: {}, events: [event] }).added, 0);
  assert.equal(policy.merge(current, { act: rec }).merged, 0);
  assert.throws(() => policy.merge(current, { progress: { act: null }, events: [event] }));
  assert.throws(() => policy.merge(merged.state, { progress: {}, events: [{ ...event, result: 2 }] }));
  assert.deepEqual(current, { srs: { act: rec }, events: [] });
  const delayed = { ...event, reviewed_at: 200000, previous_review: 100000, result: 2 };
  assert.match(policy.stats([event, delayed], 200000), /清楚记得 100%/);
});

test('mini program completes a missed-card round without promoting the retry', async () => {
  let page;
  const stored = new Map();
  const word = { word: 'act', meanings: ['行动'], sentence: 'They act quickly.' };
  const initial = { level: 2, due: 0, last_review: 1, interval_days: 16, wrong_count: 4 };
  const app = { data: { words: [word], conf: {}, morph: {} }, srs: { srs: { act: initial } } };
  global.Page = options => { page = options; };
  global.getApp = () => app;
  global.wx = {
    getStorageSync: key => stored.get(key),
    setStorageSync: (key, value) => stored.set(key, structuredClone(value)),
    removeStorageSync: key => stored.delete(key),
  };
  require('../miniprogram/pages/review/review.js');
  page.setData = values => Object.assign(page.data, values);
  page.onLoad();
  page.onMode({ detail: { value: 1 } });
  page.start();
  assert.equal(page.data.ctxMask, 'They ____ quickly.');
  page.reveal();
  await page.grade({ currentTarget: { dataset: { r: 0 } } });
  const failed = structuredClone(app.srs.srs.act);
  assert.equal(failed.wrong_count, 5);
  assert.equal(failed.interval_days, 0);
  assert.equal(app.srs.events.length, 1);
  page.reveal();
  await page.grade({ currentTarget: { dataset: { r: 2 } } });
  assert.equal(page.data.summary, true);
  assert.equal(page.data.sumText.n0, 1);
  assert.deepEqual(app.srs.srs.act, failed);
  assert.equal(app.srs.events.length, 1);
  assert.equal(stored.has('wbSession'), false);
});
