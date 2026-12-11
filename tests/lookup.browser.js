// Run with node tests/lookup.browser.js. Uses Chrome and an isolated temporary database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check) {
  for (let i = 0; i < 100; i++) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw new Error('Timed out waiting for browser');
}

const python = spawn('python', ['-u', '-c', `
import server, tempfile, os, json, time
def lookup(word, mode='auto'):
    if word == 'slow':
        time.sleep(0.6)
    return {'word': word, 'senses': ['v. act 行动', 'n. 行为', 'n. 幕'],
            'source': 'dict', 'found': True, 'phonetic': 'test',
            'tags': ['CET6'], 'sentence_mode': mode == 'sentence'}
server.lookup = lookup
with tempfile.TemporaryDirectory() as directory:
    server.DB_PATH = os.path.join(directory, 'test.sqlite')
    server.init_db()
    with server.db() as db:
        db.execute('INSERT INTO articles(title,text) VALUES (?,?)',
                   ('Reading test', 'They act quickly. They react calmly.'))
    with server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler) as http:
        print(http.server_port, flush=True)
        http.serve_forever()
`], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
let port;
python.stdout.once('data', chunk => { port = Number(chunk.toString().trim()); });
python.stderr.on('data', chunk => process.stderr.write(chunk));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wordbook-lookup-'));
const browserPath = process.env.CHROME_PATH || (process.platform === 'win32'
  ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'google-chrome');
const browser = spawn(browserPath, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions',
  '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
], { stdio: 'ignore' });
let socket;

async function main() {
  await until(() => port);
  const portFile = path.join(profile, 'DevToolsActivePort');
  const debugPort = await until(() => fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]);
  const targets = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json();
  socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', reject);
  });
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const reply = JSON.parse(event.data);
    if (pending.has(reply.id)) {
      pending.get(reply.id)(reply);
      pending.delete(reply.id);
    }
  });
  const send = (method, params) => new Promise(resolve => {
    pending.set(++sequence, resolve);
    socket.send(JSON.stringify({ id: sequence, method, params }));
  });
  const run = async expression => {
    const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (reply.result.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception.description);
    return reply.result.result.value;
  };
  const base = 'http://127.0.0.1:' + port;
  await send('Page.navigate', { url: base });
  await until(() => run('typeof state !== "undefined" && state.article && $$("#article-body .word").length'));
  await run("$('#help-mask').classList.add('hidden'); $$('#article-body .word')[1].click()");
  await until(() => run('state.popup.data !== null'));
  assert.equal(await run("$('#p-word').textContent"), 'act');
  assert.equal(await run("$('#p-speak button').textContent"), '英');
  assert.equal(await run('state.popup.sentence'), 'They act quickly.');
  assert.match(await run("$('#p-sentence').textContent"), /文中：They act quickly\./);
  await run("$('#p-editbtn').click(); $('#p-manual-text').value = 'v. 采取行动'; popupAdd()");
  let words = (await (await fetch(base + '/api/words')).json()).words;
  assert.deepEqual(JSON.parse(words[0].meanings), ['v. 采取行动']);
  assert.equal(await run("$$('#article-body .word')[1].classList.contains('known')"), true);
  assert.equal(await run("state.article.id"), words[0].article_id);
  console.log('PASS click lookup, pronunciation, context, edited meanings and collection marker');

  await run("$$('#article-body .word')[1].click()");
  await until(() => run('state.popup.data !== null && !$("#popup").classList.contains("hidden")'));
  assert.equal(await run("$('#p-add').textContent"), '保存修改');
  assert.deepEqual(await run('checkedSenses()'), ['v. 采取行动']);
  await run("$('#p-editbtn').click(); $('#p-manual-text').value = 'v. 行动，表演'; popupAdd()");
  words = (await (await fetch(base + '/api/words')).json()).words;
  assert.equal(words.length, 1);
  assert.deepEqual(JSON.parse(words[0].meanings), ['v. 行动，表演']);
  console.log('PASS saved word editing without duplicate entries');

  await run(`window.originalFetch = window.fetch;
    window.fetch = (url, opts) => {
      if (url.startsWith('/api/lookup')) return originalFetch(url);
      return originalFetch(url, opts);
    };
    openPopup('slow', $('#lookup-form'), null);
    openPopup('fast', $('#lookup-form'), null)`);
  await until(() => run('state.popup.data && state.popup.data.word === "fast"'));
  await delay(800);
  assert.equal(await run('state.popup.data.word'), 'fast');
  await run("openPopup('slow', $('#lookup-form'), null); hidePopup()");
  await delay(800);
  assert.equal(await run("$('#popup').classList.contains('hidden') && state.popup.data === null"), true);
  console.log('PASS delayed responses cannot overwrite newer results or reopen closed popup');

  await run(`window.fetch = (url, opts) => url.startsWith('/api/lookup')
    ? Promise.reject(new Error('Test connection failure')) : originalFetch(url, opts);
    $('#lookup-text').value = 'retry'; $('#lookup-form').requestSubmit()`);
  await until(() => run('!$("#p-retry").classList.contains("hidden")'));
  await run("window.fetch = originalFetch; $('#p-retry').click()");
  await until(() => run('state.popup.data && state.popup.data.word === "retry"'));
  await run(`window.fetch = (url, opts) => url === '/api/words'
      && opts.method === 'POST' ? Promise.reject(new Error('Save failed')) : originalFetch(url, opts);
    $('#p-editbtn').click(); $('#p-manual-text').value='v. 重试'; popupAdd()`);
  assert.equal(await run("$('#popup').classList.contains('hidden')"), false);
  assert.equal(await run("$('#p-manual-text').value"), 'v. 重试');
  await run("window.fetch=originalFetch; popupAdd()");
  assert.equal((await (await fetch(base + '/api/words')).json()).words.length, 2);
  console.log('PASS query retry and failed save preserves edited text');

  await run("openPopup('They act quickly.', $('#lookup-form'), {text:'They act quickly. They react calmly.'}, 'sentence')");
  await until(() => run('state.popup.data && state.popup.data.sentence_mode'));
  assert.equal(await run('state.popup.data.word'), 'They act quickly.');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await run('positionPopup()');
  assert.equal(await run("document.documentElement.scrollWidth <= innerWidth"), true);
  assert.equal(await run("$('#popup').getBoundingClientRect().left >= 0 && $('#popup').getBoundingClientRect().right <= innerWidth"), true);
  console.log('PASS selected sentence translation and narrow screen bounds');

  await run(`hidePopup(); window.confirm = () => true;
    window.fetch = (url, opts) => url === '/api/articles/delete'
      ? Promise.reject(new TypeError('Failed to fetch')) : originalFetch(url, opts);
    $('.a-del').click()`);
  await until(() => run("$('#article-status').textContent.includes('连接不到本地服务')"));
  assert.equal(await run("state.articles.length"), 1);
  assert.equal(await run("$('.a-del').disabled"), false);
  await run("window.fetch = originalFetch; $('.a-del').click()");
  await until(() => run('state.articles.length === 0 && state.article === null'));
  assert.equal((await (await fetch(base + '/api/articles')).json()).articles.length, 0);
  assert.equal((await (await fetch(base + '/api/words')).json()).words.length, 2);
  assert.equal(await run("$('#article-body').textContent"), '');
  console.log('PASS deletion connection failure, retry, article removal and preserved vocabulary');

  await run(`Object.defineProperty(navigator, 'clipboard', { configurable: true,
    value: { readText: () => Promise.resolve('Clipboard reading passage.') } });
    $('#btn-clipboard').click()`);
  await until(() => run("$('#article-text').value === 'Clipboard reading passage.'"));
  await run(`Object.defineProperty(navigator, 'clipboard', { configurable: true,
    value: { readText: () => Promise.reject(new Error('Permission denied')) } });
    $('#btn-clipboard').click()`);
  await until(() => run("$('#article-status').textContent.includes('Ctrl+V')"));
  assert.equal(await run('document.activeElement.id'), 'article-text');
  assert.equal(await run("$('#article-text').value"), 'Clipboard reading passage.');
  await run(`Object.defineProperty(navigator, 'clipboard', { configurable: true,
    value: { readText: () => new Promise(() => {}) } }); $('#btn-clipboard').click()`);
  await until(() => run("!$('#btn-clipboard').disabled && $('#article-status').textContent.includes('Ctrl+V')"));
  await run("$('#btn-save-article').click()");
  await until(() => run('state.articles.length === 1 && state.article !== null'));
  assert.equal(await run('state.article.text'), 'Clipboard reading passage.');
  console.log('PASS clipboard success, denied permission, timeout fallback and save passage');
  assert.equal(await run("classifySelection('How did the author respond to the Captcha test?')"), 'sentence');
  assert.equal(await run("classifySelection('account for')"), 'phrase');
  const formatted = await run("formatReadingText('The end. 51.\\n\\nHow did he respond?A)He clicked. B)He waited.')");
  assert.match(formatted, /51\. How did he respond\?\n\nA\) He clicked\.\n\nB\) He waited\./);
  assert.equal(await run("splitLongParas('An example. '.repeat(60) + 'Tail without punctuation').endsWith('Tail without punctuation')"), true);
  await run("$('#lookup-text').value = 'How did the author respond to the Captcha test?'; $('#lookup-form').requestSubmit()");
  await until(() => run('state.popup.data && state.popup.data.sentence_mode'));
  assert.equal(await run("$('#p-word').textContent"), '句子翻译');
  await run(`const longText = 'The researchers considered how technology affects people in everyday life. '.repeat(15);
    state.article.text = longText; renderArticleBody(state.article);
    const selected = document.createRange(); selected.selectNodeContents($('#article-body'));
    getSelection().removeAllRanges(); getSelection().addRange(selected); popupFromSelection()`);
  await until(() => run('state.popup.data && state.popup.data.word.length > 800'));
  assert.equal(await run('state.popup.data.sentence_mode'), true);
  console.log('PASS short questions, long selections, option layout and unpunctuated paragraph tails');
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  if (socket) socket.close();
  python.kill();
  browser.kill();
});
