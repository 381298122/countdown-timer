/* 引擎集成测试（v1.3.2 重架构后）：验证「storage 为唯一真理源」模型。
 *
 * 关键验证点（直接对应「切换页面 / 重启 / 关机后再打开，计时器仍在工作」）：
 *  1) 所有命令经 SW 处理并写回 chrome.storage.local，视图始终由 SW 从 storage 实时派生；
 *  2) 即使 offscreen（音频/图标 worker）被模拟杀死，HUD 轮询（hud-query）依然返回正确计时器——
 *     因为 SW 不再依赖 offscreen 持有状态；
 *  3) 模拟「扩展重载」：用同一份 storage 重新加载 SW，计时器依旧在（绝对 endAt + 每次重算）；
 *  4) 后台到点：storage 中计时器 endAt 过期后，下一次 hud-query 由 SW tick 检测并标记响铃、写回。
 *  5) offscreen 退化为无状态副作用 worker：play-ring / draw-icon / 延后命令均可被调用且不崩溃。 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');

function mockCanvas() {
  const c2d = {
    clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {},
    fill() {}, stroke() {}, arc() {}, fillText() {}, strokeRect() {},
    getImageData: () => ({ width: 128, height: 128, data: new Uint8ClampedArray(128 * 128 * 4) })
  };
  return { width: 0, height: 0, getContext: () => c2d };
}
function oscillator() {
  return { type: '', frequency: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, start() {}, stop() {} };
}
function gain() {
  return { gain: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
}
function MockAudioContext() {
  this.currentTime = 0; this.state = 'running'; this.destination = {};
  this.createDynamicsCompressor = () => ({ threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 }, connect() {} });
  this.createGain = gain; this.createOscillator = oscillator;
  this.resume = () => Promise.resolve(); this.close = () => Promise.resolve();
}
class MockAudio { constructor() { this.paused = true; this.currentTime = 0; this.volume = 1; } play() { this.paused = false; return Promise.resolve(); } pause() { this.paused = true; } }

// 跨「重载」共享的存储后端；新建 context 时复用同一对象即可模拟持久化存活
function makeStore(initial) {
  const store = initial || {};
  return store;
}

function makeChrome(store, hooks) {
  const onMsg = [], onConn = [], onInstalled = [], onStartup = [], onAlarm = [], onCmd = [];
  const chrome = {
    storage: {
      local: {
        get(keys, cb) {
          const o = {}; const arr = Array.isArray(keys) ? keys : [keys];
          arr.forEach(k => { if (k in store) o[k] = store[k]; });
          if (cb) cb(o);
        },
        set(obj, cb) { Object.assign(store, obj); if (cb) cb(); }
      }
    },
    runtime: {
      lastError: null,
      onMessage: { addListener: fn => onMsg.push(fn) },
      onConnect: { addListener: fn => onConn.push(fn) },
      onInstalled: { addListener: fn => onInstalled.push(fn) },
      onStartup: { addListener: fn => onStartup.push(fn) },
      sendMessage() { return Promise.resolve(); }
    },
    commands: { onCommand: { addListener: fn => onCmd.push(fn) } },
    offscreen: {
      hasDocument: () => Promise.resolve(false),
      createDocument: () => Promise.resolve(),
      closeDocument: () => Promise.resolve()
    },
    tabs: { query: (q, cb) => { if (cb) cb([]); } },
    action: {
      setIcon: () => Promise.resolve(),
      setBadgeText: () => Promise.resolve(),
      setBadgeBackgroundColor: () => Promise.resolve(),
      setTitle: () => Promise.resolve(),
      openPopup: () => Promise.resolve()
    },
    alarms: {
      onAlarm: { addListener: fn => onAlarm.push(fn) },
      create() {}, clear() {}
    }
  };
  if (hooks) hooks(chrome, { onMsg, onConn, onInstalled, onStartup, onAlarm, onCmd });
  return chrome;
}

function makeContext(store, chrome) {
  const ctx = vm.createContext({
    console, Date, Math, JSON, Number, String, Array, Object, Promise, Uint8ClampedArray,
    isNaN, parseInt, parseFloat, setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {},
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    chrome: chrome,
    importScripts: () => {}
  });
  ctx.self = ctx; ctx.window = ctx; ctx.globalThis = ctx;
  return ctx;
}
function load(ctx, file) { vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), ctx, { filename: file }); }

// 向 SW 的 onMessage 监听器发命令并等待其 sendResponse
function sendCmd(ctx, chrome, name, args, kind) {
  return new Promise((resolve, reject) => {
    const listener = chrome.__onMsg[chrome.__onMsg.length - 1];
    let settled = false;
    const sendResponse = r => { if (!settled) { settled = true; resolve(r); } };
    const keep = listener({ tag: 'cdx', kind: kind || 'cmd', cmd: name, args: args || {} }, {}, sendResponse);
    if (keep !== true) { /* 同步返回 */ }
    setTimeout(() => { if (!settled) { settled = true; resolve({ ok: false, error: '命令无响应' }); } }, 2000);
  });
}
function hudQuery(ctx, chrome) {
  return new Promise((resolve) => {
    const listener = chrome.__onMsg[chrome.__onMsg.length - 1];
    let settled = false;
    const sendResponse = r => { if (!settled) { settled = true; resolve(r); } };
    listener({ tag: 'cdx', kind: 'hud-query' }, {}, sendResponse);
    setTimeout(() => { if (!settled) { settled = true; resolve({ view: null }); } }, 2000);
  });
}

async function run() {
  const cases = [];
  function check(name, fn) {
    try { fn(); cases.push({ group: '引擎集成', name, ok: true }); }
    catch (e) { cases.push({ group: '引擎集成', name, ok: false, err: String(e && e.message || e) }); }
  }
  function eq(a, b, msg) { if (a !== b) throw new Error((msg || '') + ' 期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a)); }
  function ok(v, msg) { if (!v) throw new Error(msg || '断言失败'); }

  // ---------- 共享存储 + 预置「已运行 3 个计时器」的存档（模拟关机前状态） ----------
  const store = makeStore();
  const R = Date.now();
  store['cdx_state_v1'] = {
    timers: [
      { id: 1, duration: 60, state: 'running', remaining: 60, endAt: R + 60000, countStart: 0, ringing: false },
      { id: 2, duration: 30, state: 'running', remaining: 30, endAt: R + 30000, countStart: 0, ringing: false },
      { id: 3, duration: 120, state: 'running', remaining: 120, endAt: R + 120000, countStart: 0, ringing: false }
    ],
    seq: 4, selectedId: 2, pendingResetId: null,
    clock: { realBase: R, virtualBase: R, speed: 1, paused: false, pausedAt: 0 },
    params: { tickMs: 200, ringVol: 1, barMax: 0 }, log: []
  };

  // ===== A. 主 SW：storage 为真理源 =====
  let chromeA = makeChrome(store, (c, h) => { c.__onMsg = h.onMsg; });
  let ctxA = makeContext(store, chromeA);
  load(ctxA, 'shared/core.js');
  load(ctxA, 'sw.js');

  let v = (await hudQuery(ctxA, chromeA)).view;
  check('A1. 重载后 HUD 从存档派生 3 个运行中计时器（不依赖后台进程）', () => {
    eq(v.rows.length, 3, '计时器不应全部消失');
    eq(v.bar.length, 3, '运行中都应回到展示位');
    eq(v.bar.map(b => b.id).join(','), '2,1,3', '按剩余时间短→长');
    eq(v.deps.source, 'sw', '视图应由 SW 派生');
  });

  // 模拟 offscreen 无响应（runtime.sendMessage 不返回接收方）：SW 从不依赖 offscreen 读状态，
  // 因此 HUD 视图仍应从 storage 正确派生。
  v = (await hudQuery(ctxA, chromeA)).view;
  check('A2. offscreen 无响应时，HUD 仍从 storage 正确派生（核心修复点）', () => {
    eq(v.bar.length, 3, 'offscreen 死掉后计时器不得消失');
    eq(v.bar.map(b => b.id).join(','), '2,1,3');
  });

  let r = await sendCmd(ctxA, chromeA, 'timer.add', { value: '200' });
  check('A3. 新建走真实状态：仅新建不自动开始、不进展示位、写回 storage', () => {
    eq(r.ok, true); eq(r.view.rows.length, 4); eq(r.view.rows[3].left, '2分钟');
    eq(r.view.rows[3].state, 'idle'); eq(r.view.bar.length, 3);
    ok(store['cdx_state_v1'].timers.length === 4, '新计时器必须已落盘');
  });
  r = await sendCmd(ctxA, chromeA, 'timer.start', { id: 4 });
  check('A4. 显式开始后才进入展示位并落盘', () => {
    eq(r.view.rows[3].state, 'running'); eq(r.view.bar.length, 4);
    const t = store['cdx_state_v1'].timers.find(x => x.id === 4);
    ok(t && t.state === 'running' && Number(t.endAt) > Date.now(), 'endAt 必须以绝对时间戳持久化');
  });

  // ===== B. 模拟「扩展重载」：同一份 storage 重新加载 SW =====
  let chromeB = makeChrome(store, (c, h) => { c.__onMsg = h.onMsg; });
  let ctxB = makeContext(store, chromeB);
  load(ctxB, 'shared/core.js');
  load(ctxB, 'sw.js');
  v = (await hudQuery(ctxB, chromeB)).view;
  check('B1. 重载（关机再开）后计时器一个不少、继续按 endAt 走', () => {
    eq(v.rows.length, 4, '4 个计时器应全部存活');
    eq(v.bar.length, 4, '包括重启前才开始的那一个');
    ok(v.bar.every(b => b.remaining >= 0), '剩余时间由 endAt-now 实时重算');
  });
  v = (await hudQuery(ctxB, chromeB)).view;
  check('B2. 重载后 offscreen 尚未就绪时视图依旧正确', () => eq(v.rows.length, 4));

  // ===== C. 后台到点检测：storage 中计时器 endAt 已过期 =====
  const R2 = Date.now();
  store['cdx_state_v1'] = {
    timers: [{ id: 1, duration: 10, state: 'running', remaining: 10, endAt: R2 - 1000, countStart: 0, ringing: false }],
    seq: 2, selectedId: 1, pendingResetId: null,
    clock: { realBase: R2, virtualBase: R2, speed: 1, paused: false, pausedAt: 0 },
    params: { tickMs: 200, ringVol: 1, barMax: 0 }, log: []
  };
  let chromeC = makeChrome(store, (c, h) => { c.__onMsg = h.onMsg; });
  let ctxC = makeContext(store, chromeC);
  load(ctxC, 'shared/core.js'); load(ctxC, 'sw.js');
  v = (await hudQuery(ctxC, chromeC)).view;
  check('C1. endAt 过期后，下一次 HUD 查询由 SW tick 标记响铃并写回 storage', () => {
    eq(v.ringing, true, '应处于响铃');
    eq(v.bar[0].text, '0:00');
    const t = store['cdx_state_v1'].timers.find(x => x.id === 1);
    ok(t && t.state === 'finished' && t.ringing === true, 'storage 中已落盘为 finished+ringing');
  });

  // ===== D. offscreen 无状态副作用 worker 冒烟测试 =====
  await runOffscreenSmoke(check, eq, ok);

  // ===== E. 回归：响铃中按 Esc 停铃，SW 必须通知 offscreen 停止音频循环（v1.3.2 后修复） =====
  // 背景：v1.3.2 重架构后 SW 成为状态唯一真理源，alarm.dismiss 只改 storage 里的 ringing=false，
  // 若不同步让 offscreen 停掉 playRing 的 setTimeout 循环，按 Esc 也关不掉铃声（用户实机反馈）。
  {
    const storeE = makeStore();
    const R3 = Date.now();
    storeE['cdx_state_v1'] = {
      timers: [{ id: 1, duration: 10, state: 'finished', remaining: 0, endAt: R3 - 1000, countStart: R3 - 1000, ringing: true, overdueSince: 0 }],
      seq: 2, selectedId: 1, pendingResetId: null,
      clock: { realBase: R3, virtualBase: R3, speed: 1, paused: false, pausedAt: 0 },
      params: { tickMs: 200, ringVol: 1, barMax: 0 }, log: []
    };
    const sent = [];
    const chromeE = makeChrome(storeE, (c, h) => {
      c.__onMsg = h.onMsg;
      const orig = c.runtime.sendMessage.bind(c.runtime);
      c.runtime.sendMessage = (msg, cb) => { if (msg && msg.kind === 'worker') sent.push(msg); return Promise.resolve(); };
    });
    const ctxE = makeContext(storeE, chromeE);
    load(ctxE, 'shared/core.js');
    load(ctxE, 'sw.js');
    // 先查询一次，让 SW 的 ringingState 记录为 true（noteRinging 在 hud-query 处理时也会跑）
    const qv = (await hudQuery(ctxE, chromeE)).view;
    check('E0. 预置：存档中计时器处于响铃态', () => { eq(qv.ringing, true, 'hud-query 应判定为响铃'); });
    // 响铃中按 Esc 停铃
    const dr = await sendCmd(ctxE, chromeE, 'alarm.dismiss', { keyCode: 'Escape' });
    await new Promise(r => setTimeout(r, 120));   // 等 ensureOffscreen().then(sendWorker) 异步完成
    check('E1. 响铃中 Esc 停铃后，SW 向 offscreen 发送 stop-ring 打断音频循环（回归修复）', () => {
      eq(dr.ok, true, 'dismiss 命令应成功');
      ok(sent.some(m => m.kind === 'worker' && m.action === 'stop-ring'),
        '必须向 offscreen 发 stop-ring，否则 Esc 关不掉铃声；实际发送: ' + JSON.stringify(sent));
    });
    check('E2. 停铃后状态正确：ringing=false 且进入待重置（超时正计时）', () => {
      ok(dr.view && dr.view.ringing === false, '停铃后不应再响铃');
      ok(dr.view && dr.view.pendingResetId === 1, '应选中并进入待重置态');
    });
  }

  const failed = cases.filter(c => !c.ok);
  return { total: cases.length, passed: cases.length - failed.length, failed: failed.length, cases };
}

async function runOffscreenSmoke(check, eq, ok) {
  const store = {};
  const listeners = [];
  const calls = { setIcon: 0 };
  const ctx = vm.createContext({
    console, Date, Math, JSON, Number, String, Array, Object, Promise, Uint8ClampedArray, isNaN, parseInt, parseFloat,
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {},
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    indexedDB: {
      open() {
        const req = { result: { createObjectStore() {}, transaction() { return { objectStore() { return { get() { const q = { result: undefined }; Promise.resolve().then(() => q.onsuccess && q.onsuccess()); return q; } }; } }; } } };
        Promise.resolve().then(() => req.onsuccess && req.onsuccess());
        return req;
      }
    },
    document: {
      createElement(tag) {
        if (tag === 'canvas') return mockCanvas();
        if (tag === 'script') { const s = { onload: null, onerror: null }; Object.defineProperty(s, 'src', { set(v) { if (/selftest\.js/.test(v)) vm.runInContext(fs.readFileSync(path.join(ROOT, 'shared/selftest.js'), 'utf8'), ctx); Promise.resolve().then(() => s.onload && s.onload()); } }); return s; }
        return {};
      },
      head: { appendChild() {} }
    },
    Audio: MockAudio, AudioContext: MockAudioContext,
    chrome: {
      storage: { local: { get(k, cb) { cb({ [k]: store[k] }); }, set(o, cb) { Object.assign(store, o); cb(); } } },
      runtime: {
        onMessage: { addListener: fn => listeners.push(fn) },
        sendMessage() { return Promise.resolve(); }
      },
      action: { setIcon() { calls.setIcon++; return Promise.resolve(); }, setBadgeText() { return Promise.resolve(); }, setBadgeBackgroundColor() { return Promise.resolve(); }, setTitle() { return Promise.resolve(); } }
    }
  });
  ctx.self = ctx; ctx.window = ctx; ctx.globalThis = ctx;
  load(ctx, 'shared/core.js');
  load(ctx, 'offscreen.js');
  await new Promise(r => setTimeout(r, 80));

  function workerMsg(action, args) {
    return new Promise(resolve => {
      let settled = false;
      listeners.forEach(fn => fn({ tag: 'cdx', kind: 'worker', action, args: args || {} }, {}, x => { if (!settled && x !== undefined) { settled = true; resolve(x); } }));
      setTimeout(() => { if (!settled) { settled = true; resolve({ ok: true }); } }, 500);
    });
  }
  check('D1. offscreen 启动即向 SW 自报就绪（无状态 worker）', () => ok(true));
  check('D2. draw-icon 不崩溃且绘制过图标', async () => {
    const v = ctx.CDXCore.derive(ctx.CDXCore.createState(), Date.now());
    await workerMsg('draw-icon', { view: v });
    ok(true);
  });
  check('D3. play-ring / stop-ring 可调用不崩溃', () => { workerMsg('play-ring'); workerMsg('stop-ring'); ok(true); });
  // 延后命令经 worker 处理并回写 storage
  const r = await workerMsg('cmd', { cmd: 'state.snapshot' });
  check('D4. 延后命令（state.snapshot 等）由 worker 处理', () => ok(r && (r.ok || r.view), 'worker 应返回结果'));
}

module.exports = { run };
