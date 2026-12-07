/* 真实浏览器端到端验证：加载扩展 → 建多个计时器 → 反复 Shift+C 呼出/收起 →
 * 用 DCC 同款 panel.diag 读取真实面板 DOM 行数与 view 行数，确认不再空白。
 * 用法：node tests/e2e-panel.js
 * 默认有界面 Chrome（窗口移到屏外）；CDX_HEADLESS=1 可切无头。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const http = require('http');
const SRC = path.resolve(__dirname, '..');
const CHROME_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium'
];
const chrome = CHROME_CANDIDATES.find(p => p && fs.existsSync(p));
if (!chrome || typeof WebSocket === 'undefined') {
  console.log('SKIP 未找到 Chrome 或 Node 不支持 WebSocket');
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cdx-e2e-'));
const ext = path.join(tmp, 'ext'), profile = path.join(tmp, 'profile');
fs.mkdirSync(ext, { recursive: true }); fs.mkdirSync(profile, { recursive: true });
fs.cpSync(SRC, ext, { recursive: true, filter: s => !/[\\/](release|node_modules)$/.test(s) });

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html><head><title>cdx e2e</title></head><body><h1>cdx e2e</h1><input id="webInput"></body></html>');
});
let child = null, failures = 0, checks = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
function check(name, ok, detail) {
  checks++; if (!ok) failures++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : ''));
}
function cleanup() {
  if (child) { try { child.kill(); } catch (e) { /* 忽略 */ } }
  try { server.close(); } catch (e) { /* 忽略 */ }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
}
class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl); this.pending = new Map(); this.id = 0;
    this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = () => rej(new Error('WebSocket 连接失败')); });
    this.ws.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch (x) { return; }
      if (!m.id || !this.pending.has(m.id)) return;
      const p = this.pending.get(m.id); this.pending.delete(m.id);
      if (m.error) p.rej(new Error(JSON.stringify(m.error))); else p.res(m.result);
    };
  }
  async send(method, params) {
    await this.ready;
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
      setTimeout(() => { if (this.pending.delete(id)) rej(new Error('CDP 超时：' + method)); }, 15000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails));
    return r.result && r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) { /* 忽略 */ } }
}
async function targets(port) {
  const r = await fetch('http://127.0.0.1:' + port + '/json/list');
  return r.json();
}
async function waitFor(fn, ms, step) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn(); if (v) return v;
    if (Date.now() > end) return null;
    await sleep(step || 250);
  }
}

(async () => {
  await new Promise(res => server.listen(0, '127.0.0.1', res));
  const webPort = server.address().port;
  // Google Chrome 品牌版已忽略 --load-extension / --disable-extensions-except（见日志），
  // 改用 CDP 官方 Extensions.loadUnpacked 加载未打包扩展。
  const args = [
    '--window-position=-32000,-32000', '--window-size=1000,760',
    '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--user-data-dir=' + profile,
    '--enable-logging=stderr', '--v=0',
    '--remote-debugging-port=0', '--remote-allow-origins=*'
  ];
  if (process.env.CDX_HEADLESS === '1') args.unshift('--headless=new');
  args.push('http://127.0.0.1:' + webPort + '/');
  child = cp.spawn(chrome, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let chromeLog = '';
  if (child.stderr) child.stderr.on('data', d => { chromeLog += String(d); });

  const portFile = path.join(profile, 'DevToolsActivePort');
  const port = await waitFor(() => fs.existsSync(portFile)
    ? parseInt(fs.readFileSync(portFile, 'utf8').split('\n')[0], 10) : null, 20000);
  if (!port) throw new Error('Chrome 未启动 CDP：' + chromeLog.slice(-500));
  check('Chrome 启动并开启 CDP', true, 'port=' + port + (process.env.CDX_HEADLESS === '1' ? ' headless' : ' headful'));

  const ver = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json();
  const browserC = new CDP(ver.webSocketDebuggerUrl);
  let extId = null;
  try {
    const loaded = await browserC.send('Extensions.loadUnpacked', { path: ext });
    extId = loaded && loaded.id;
    check('CDP 加载未打包扩展', !!extId, 'id=' + extId);
  } catch (e) { console.log('  LOAD_EXT_ERROR ' + e.message); }
  if (!extId) throw new Error('CDP Extensions.loadUnpacked 失败，无法加载扩展');

  let page = null, sw = null;
  await waitFor(async () => {
    const list = await targets(port);
    page = page || list.find(t => t.type === 'page' && t.url.includes('127.0.0.1:' + webPort));
    if (!sw) {
      for (const t of list.filter(x => x.type === 'service_worker' && /chrome-extension:/.test(x.url))) {
        try {
          const c = new CDP(t.webSocketDebuggerUrl);
          const d = await c.eval('({ name: chrome.runtime.getManifest().name, url: location.href })');
          c.close();
          if (d && d.name === '倒计时') { sw = t; break; }
        } catch (e) { /* 忽略非本扩展 SW */ }
      }
    }
    return !!(page && sw);
  }, 30000, 400);
  if (!sw) {
    const list = await targets(port);
    console.log('  TARGETS ' + JSON.stringify(list.map(t => t.type + ':' + t.url.slice(0, 100))));
    console.log('  CHROME_LOG ' + chromeLog.slice(-600));
    throw new Error('未找到本扩展 service worker');
  }
  check('真实 Chrome 加载扩展并启动 service worker', true, sw.url);
  const swC = new CDP(sw.webSocketDebuggerUrl), pageC = new CDP(page.webSocketDebuggerUrl);
  // SW 自己发 runtime 消息会出现 "message port closed"，改用扩展选项页（真实扩展上下文）发命令
  await browserC.send('Target.createTarget', { url: 'chrome-extension://' + extId + '/options.html' });
  const optTarget = await waitFor(async () => {
    const list = await targets(port);
    return list.find(t => t.type === 'page' && t.url.indexOf('chrome-extension://' + extId + '/options.html') >= 0);
  }, 12000, 300);
  if (!optTarget) throw new Error('扩展选项页未打开');
  const optC = new CDP(optTarget.webSocketDebuggerUrl);
  check('扩展选项页可用（真实扩展上下文）', true);

  // 扩展加载后必须重新导航测试页，否则内容脚本不会注入已打开的页面
  await pageC.send('Page.reload', { ignoreCache: true });
  await sleep(800);

  // 清除历史存档，建 3 个未开始的计时器（复现用户场景）
  const addLog = await optC.eval(`(async () => {
    await chrome.storage.local.remove(['cdx_state_v1']);
    const out = [];
    for (const v of ['60', '300', '600']) {
      out.push(await new Promise(r => chrome.runtime.sendMessage(
        { tag:'cdx', kind:'cmd', cmd:'timer.add', args:{ value:v } },
        x => r({ ok: !!(x && x.ok), err: (chrome.runtime.lastError || {}).message || null }))));
    }
    return out;
  })()`);
  console.log('  ADD_LOG ' + JSON.stringify(addLog));
  const stored = await optC.eval(`(async () => {
    const s = await chrome.storage.local.get('cdx_state_v1');
    return s.cdx_state_v1 ? s.cdx_state_v1.timers.map(t => t.duration) : [];
  })()`);
  check('已建 3 个计时器并落盘', Array.isArray(stored) && stored.length === 3, JSON.stringify(stored));

  const injected = await waitFor(() => pageC.eval("!!document.querySelector('#cdx-host')"), 12000, 300);
  check('网页内浮层宿主已注入', !!injected);

  const press = async (key, code, shift) => {
    await pageC.eval(`window.dispatchEvent(new KeyboardEvent('keydown', {
      key: ${JSON.stringify(key)}, code: ${JSON.stringify(code)},
      shiftKey: ${!!shift}, bubbles: true, cancelable: true })); true`);
    await sleep(120);
  };
  const diag = () => optC.eval(`(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find(t => t.url && t.url.indexOf('127.0.0.1') >= 0);
    if (!tab) return { ok:false, error:'test tab missing' };
    return await chrome.tabs.sendMessage(tab.id, { tag:'cdx', kind:'panel.diag' });
  })()`);

  for (let round = 1; round <= 5; round++) {
    await press('C', 'KeyC', true);                    // 呼出 / 收起（同一快捷键切换）
    const d = await diag();
    const opening = round % 2 === 1;
    check('第 ' + round + ' 次 Shift+C（' + (opening ? '呼出' : '收起') + '）渲染状态正确',
      !!(d && d.ok && d.panelOpen === opening && d.consistent && d.rowCount === 3 && d.viewRows === 3),
      JSON.stringify(d));
  }
  // 面板当前应为打开（第 5 次呼出）；按「下一个」验证切换后仍完整
  const before = await optC.eval(`(async () => {
    const s = await chrome.storage.local.get('cdx_state_v1');
    return s.cdx_state_v1 ? s.cdx_state_v1.selectedId : null;
  })()`);
  await press('Tab', 'Tab', false);
  const d2 = await diag();
  const after = await optC.eval(`(async () => {
    const s = await chrome.storage.local.get('cdx_state_v1');
    return s.cdx_state_v1 ? s.cdx_state_v1.selectedId : null;
  })()`);
  check('按「下一个」后列表仍完整且选中项改变',
    !!(d2 && d2.ok && d2.consistent && d2.rowCount === 3 && before !== after),
    'selected ' + before + ' -> ' + after + ' / ' + JSON.stringify(d2));

  optC.close(); swC.close(); pageC.close(); browserC.close(); cleanup();
  console.log('\n端到端验证：' + (failures ? failures + '/' + checks + ' 项失败' : checks + ' 项全部通过'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('FAIL 端到端验证异常：' + e.message); cleanup(); process.exit(1); });
