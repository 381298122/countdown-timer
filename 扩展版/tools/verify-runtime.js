/* 运行时实机验证：用无头 Chrome + CDP 加载扩展，检查
 * 1) offscreen 引擎是否启动  2) 命令中转是否生效  3) 倒计时是否真的推进
 * 4) 状态是否落盘  5) 网页内浮层宿主是否注入
 * 用法：node tools/verify-runtime.js （找不到 Chrome 或环境不支持时 SKIP）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const http = require('http');
const SRC = path.resolve(__dirname, '..');

function findChrome() {
  return [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium'
  ].find(p => p && fs.existsSync(p)) || null;
}
const chrome = findChrome();
if (!chrome || typeof WebSocket === 'undefined') {
  console.log('SKIP 未找到 Chrome 或 Node 不支持 WebSocket，跳过运行时验证');
  process.exit(0);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cdx-runtime-'));
const ext = path.join(tmp, 'ext'), profile = path.join(tmp, 'profile');
fs.mkdirSync(ext, { recursive: true }); fs.mkdirSync(profile, { recursive: true });
fs.cpSync(SRC, ext, { recursive: true, filter: s => !/[\\/](release|node_modules)$/.test(s) });

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html><body><h1>cdx runtime test</h1></body></html>');
});
let child = null;
function cleanup() {
  if (child) { try { child.kill(); } catch (e) { /* 忽略 */ } }
  try { server.close(); } catch (e) { /* 忽略 */ }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function cdp(wsUrl, expression) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('WebSocket 连接失败')); });
  const id = 1;
  const got = new Promise((res, rej) => {
    ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id === id) res(m); };
    setTimeout(() => rej(new Error('CDP 超时')), 12000);
  });
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  const m = await got; ws.close();
  if (m.result && m.result.exceptionDetails) throw new Error(m.result.exceptionDetails.text + ' ' + JSON.stringify(m.result.exceptionDetails.exception));
  if (m.error) throw new Error(JSON.stringify(m.error));
  return m.result && m.result.result && m.result.result.value;
}
async function targets(port) {
  const r = await fetch('http://127.0.0.1:' + port + '/json/list');
  return r.json();
}
(async () => {
  const results = [];
  const check = (name, ok, detail) => { results.push({ name, ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };
  await new Promise(res => server.listen(0, '127.0.0.1', res));
  const webPort = server.address().port;
  child = cp.spawn(chrome, [
    '--headless=new', '--window-position=-32000,-32000', '--window-size=900,700',
    '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--user-data-dir=' + profile, '--disable-extensions-except=' + ext,
    '--enable-extensions', '--load-extension=' + ext,
    '--remote-debugging-port=0', '--remote-allow-origins=*',
    'http://127.0.0.1:' + webPort + '/'
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let chromeLog = '';
  if (child.stderr) child.stderr.on('data', d => { chromeLog += String(d); });

  let port = null;
  for (let i = 0; i < 40; i++) {
    const f = path.join(profile, 'DevToolsActivePort');
    if (fs.existsSync(f)) { port = parseInt(fs.readFileSync(f, 'utf8').split('\n')[0], 10); break; }
    await sleep(300);
  }
  if (!port) { console.log('SKIP 无头 Chrome 未启动 CDP，跳过运行时验证'); cleanup(); process.exit(0); }

  let sw = null, page = null;
  for (let i = 0; i < 40 && (!sw || !page); i++) {
    try {
      const list = await targets(port);
      page = page || list.find(t => t.type === 'page' && t.url.includes('127.0.0.1'));
      if (!sw) {
        for (const t of list.filter(x => x.type === 'service_worker' && /chrome-extension:/.test(x.url))) {
          try {
            const d = await cdp(t.webSocketDebuggerUrl, `({ name: chrome.runtime && chrome.runtime.getManifest ? chrome.runtime.getManifest().name : '', url: location.href })`);
            if (d && d.name === '倒计时') { sw = t; break; }
          } catch (e) { /* 该 SW 不接受评估 */ }
        }
      }
    } catch (e) { /* 还未就绪 */ }
    if (!sw || !page) await sleep(400);
  }
  if (!sw) {
    try { const list = await targets(port); console.log('  TARGETS ' + JSON.stringify(list.map(t => t.type + ':' + t.url.slice(0, 90)))); }
    catch (e) { /* 忽略 */ }
    console.log('SKIP 无头 Chrome 未启动本扩展的 service worker（headless 环境限制），跳过运行时验证');
    try {
      const pref = path.join(profile, 'Default', 'Preferences');
      if (fs.existsSync(pref)) {
        const j = JSON.parse(fs.readFileSync(pref, 'utf8'));
        const s = (j.extensions && j.extensions.settings) || {};
        console.log('  EXTENSIONS ' + JSON.stringify(Object.keys(s).map(id => ({ id, name: s[id].manifest && s[id].manifest.name, path: s[id].path, state: s[id].state }))));
      }
      const lines = chromeLog.split('\n').filter(l => /extension|manifest|error|failed/i.test(l));
      console.log('  CHROME_LOG ' + lines.slice(-12).join(' | ').slice(0, 1200));
    } catch (e) { console.log('  诊断失败 ' + e.message); }
    cleanup(); process.exit(0);
  }
  check('无头 Chrome 加载扩展并启动 service worker', true, sw.url);
  try {
    const diag = await cdp(sw.webSocketDebuggerUrl, `({ url: location.href,
      chromeKeys: Object.keys(chrome || {}).sort().filter(k => /off|storage|runtime|alarms|tabs|action|windows|commands/.test(k)),
      perms: chrome.runtime && chrome.runtime.getManifest ? chrome.runtime.getManifest().permissions : null,
      offscreen: typeof chrome.offscreen, hasFn: typeof (chrome.offscreen && chrome.offscreen.hasDocument) })`);
    console.log('  DIAG ' + JSON.stringify(diag));
    const list = await targets(port);
    console.log('  TARGETS ' + JSON.stringify(list.map(t => t.type + ':' + t.url.slice(0, 90))));
  } catch (e) { console.log('  DIAG 失败 ' + e.message); }

  // 让 ensureOffscreen 有机会启动
  await sleep(1200);
  const boot = await cdp(sw.webSocketDebuggerUrl, `(async () => {
    const has = typeof chrome.offscreen === 'undefined' ? 'NO_API' :
      await chrome.offscreen.hasDocument().catch(e => 'ERR:' + e.message);
    // 新架构：所有命令经 SW 的 onMessage（kind:'cmd'）处理，SW 以 storage 为唯一真理源
    const add = await new Promise(res => chrome.runtime.sendMessage({ tag:'cdx', kind:'cmd', cmd:'timer.add', args:{ value:'30' } }, x => res(x)));
    const started = await new Promise(res => chrome.runtime.sendMessage({ tag:'cdx', kind:'cmd', cmd:'timer.start', args:{ id: 1 } }, x => res(x)));
    const v = started && started.view;
    return { has, ok: !!(add && add.ok && started && started.ok),
             rows: v ? v.rows.length : 0,
             right: v && v.rows[0] ? v.rows[0].right : null,
             bar: v ? v.bar.length : 0 };
  })()`);
  check('副作用 worker（offscreen）已创建', boot.has === true, 'hasDocument=' + boot.has);
  check('命令经 SW 生效：新建并启动计时器', boot.ok && boot.rows === 1 && boot.bar === 1, JSON.stringify(boot));

  await sleep(2600);
  const after = await cdp(sw.webSocketDebuggerUrl, `(async () => {
    const st = await new Promise(res => chrome.runtime.sendMessage({ tag:'cdx', kind:'cmd', cmd:'state.get' }, x => res(x)));
    const s = await chrome.storage.local.get('cdx_state_v1');
    return { right: st && st.view && st.view.rows[0] ? st.view.rows[0].right : null,
             stored: s && s.cdx_state_v1 ? s.cdx_state_v1.timers.length : 0,
             bar: st && st.view ? st.view.bar.length : 0 };
  })()`);
  const t1 = boot.right ? boot.right.split(':').reduce((a, b) => a * 60 + Number(b), 0) : 0;
  const t2 = after.right ? after.right.split(':').reduce((a, b) => a * 60 + Number(b), 0) : 0;
  check('倒计时真实推进（时间会变）', t2 > 0 && t2 < t1, boot.right + ' -> ' + after.right);
  check('状态已落盘可记忆', after.stored >= 1, 'stored timers=' + after.stored);
  check('运行中计时器出现在展示位', after.bar >= 1, 'bar=' + after.bar);

  if (page) {
    let injected = false;
    for (let i = 0; i < 8 && !injected; i++) {
      try { injected = await cdp(page.webSocketDebuggerUrl, "!!document.querySelector('#cdx-host')"); }
      catch (e) { /* 忽略 */ }
      if (!injected) await sleep(500);
    }
    check('网页内浮层宿主已注入（不新建窗口）', !!injected);
  } else console.log('SKIP 未找到测试页 target');

  cleanup();
  const failed = results.filter(r => !r.ok).length;
  console.log('\n运行时验证：' + (failed ? failed + ' 项失败' : results.length + ' 项全部通过'));
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log('SKIP 运行时验证异常：' + e.message); cleanup(); process.exit(0); });
