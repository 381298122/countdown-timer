/* Service Worker：状态唯一真理源（存于 chrome.storage.local）。
 *
 * 设计要点（彻底解决「切换页面 / 重启 / 关机后再打开，计时器就不见了」）：
 *  1) 计时器以绝对 endAt 时间戳持久化；每次读取都按 endAt - now 重新派生剩余时间，
 *     与原版 倒计时.html（localStorage 存 endAt、load 时重算）同一思路——不依赖任何常驻后台进程。
 *  2) SW 直接 importScripts('shared/core.js')，所有命令由 SW 读存档 → tick（到点检测）→
 *     applyCommand → 写回 storage → 派生视图。HUD 轮询得到的视图永远从 storage 实时算出，
 *     offscreen 被浏览器回收也不影响正确性。
 *  3) offscreen.js 仅作为无状态副作用 worker：播放铃声、绘制工具栏图标、加载自定义音频。
 *  4) 后台到点响铃：每条状态变更后调度一个「到点时刻」一次性 alarm；alarm 触发时 SW 再 tick
 *     一次并响铃，随后重新调度下一个到点时刻（无需每秒唤醒，省电）。
 */
'use strict';

const OFFSCREEN_URL = 'offscreen.html';
const STATE_KEY = 'cdx_state_v1';
const PREFS_KEY = 'cdx_prefs_v1';
let lastView = null;
let lastIconSec = -1;
let popupPort = null;
let ringingState = false;
let offscreenReady = false;

// SW 是 classic worker，可 importScripts。内核不可用时降级（不依赖后台也能读存档兜底）。
try { importScripts('shared/core.js'); } catch (e) { /* 内核不可用则跳过 */ }
const C = self.CDXCore;

// ---------- 存储（唯一真理源） ----------
function loadState() {
  return new Promise(resolve => {
    if (!C) { resolve({ S: null, P: null }); return; }
    try {
      chrome.storage.local.get([STATE_KEY, PREFS_KEY], o => {
        const S = C.sanitizeState(o && o[STATE_KEY], Date.now());
        const P = C.sanitizePrefs(o && o[PREFS_KEY]);
        resolve({ S, P });
      });
    } catch (e) { resolve({ S: C ? C.createState() : null, P: C ? C.defaultPrefs() : null }); }
  });
}
function saveState(S, P) {
  return new Promise((res, rej) => {
    const obj = {};
    if (S != null) obj[STATE_KEY] = S;
    if (P != null) obj[PREFS_KEY] = P;
    if (!Object.keys(obj).length) { res(); return; }
    try {
      chrome.storage.local.set(obj, () => {
        const e = chrome.runtime && chrome.runtime.lastError;
        if (e) rej(new Error(String(e.message || e))); else res();
      });
    } catch (e) { rej(e); }
  });
}

// ---------- 视图派生（SW 直接算，绝不依赖 offscreen） ----------
function deriveView(S, P, now) {
  const v = C.derive(S, now);
  v.prefs = P;
  v.deps = { ok: true, source: 'sw', storage: true,
    timers: S.timers.length, running: S.timers.filter(t => t.state === 'running').length };
  v.ringingNow = !!v.ringing;
  return v;
}

// 处理一个状态命令：读存档 → tick（到点检测）→ applyCommand → 写回 → 派生视图 → 副作用
async function handleStateCmd(cmd, args, sendResponse, opts) {
  opts = opts || {};
  const broadcast = opts.broadcast !== false;          // 默认广播；hud-query 不广播（由轮询自行应用）
  if (!C) { if (sendResponse) sendResponse({ ok: false, error: '内核不可用' }); return; }
  const { S, P } = await loadState();
  const now = C.clockNow(S.clock);
  const fired = C.tick(S, now);                       // 仅 mutate：到点 → finished + ringing
  const out = C.applyCommand(S, P, cmd, args, now);
  const changed = fired.length > 0 || (out.ok && cmd !== 'state.get');
  if (changed) {
    try { await saveState(out.state, out.prefs ? P : null); }
    catch (e) { /* 写入失败不影响本次响应；下一次命令 / 轮询会重试 */ }
  }
  const now2 = C.clockNow(out.state.clock);
  const v = deriveView(out.state, P, now2);
  lastView = v;
  v.fired = fired.length;
  if (fired.length) await triggerRing();
  updateIcon(v);
  if (broadcast) broadcastView(v);
  noteRinging(v);
  if (sendResponse) sendResponse({ ok: out.ok, view: v, bar: v.bar || [], ringing: !!v.ringing, pendingResetId: v.pendingResetId });
  scheduleNextFinish(out.state);
}

function notifyRingState(ringing) {
  try {
    chrome.tabs.query({}, tabs => {
      (tabs || []).forEach(t => {
        try { const p = chrome.tabs.sendMessage(t.id, { tag: 'cdx', kind: 'ring-state', ringing: ringing }); if (p && p.catch) p.catch(() => {}); }
        catch (e) { /* 该页未注入内容脚本 */ }
      });
    });
  } catch (e) { /* 忽略 */ }
}
function broadcastView(v) {
  try {
    chrome.tabs.query({}, tabs => {
      (tabs || []).forEach(t => {
        try { const p = chrome.tabs.sendMessage(t.id, { tag: 'cdx', kind: 'state', payload: v }); if (p && p.catch) p.catch(() => {}); }
        catch (e) { /* 该页未注入内容脚本 */ }
      });
    });
  } catch (e) { /* 忽略 */ }
}
// 跟踪响铃状态：变化时通知内容脚本（网页端响铃），并从响铃→静音时令 offscreen 停掉音频循环。
// 这是 v1.3.2 后的关键修复：SW 改由 storage 派生状态后，alarm.dismiss 只改了 storage 里的 ringing，
// 若不同步让 offscreen 停止 playRing 的 setTimeout 循环，按 Esc 也关不掉铃声。
function noteRinging(v) {
  const was = ringingState;
  ringingState = !!v.ringing;
  if (ringingState !== was) notifyRingState(ringingState);
  if (was && !ringingState) stopRingWorker();
}
function stopRingWorker() {
  ensureOffscreen().then(() => sendWorker({ tag: 'cdx', kind: 'worker', action: 'stop-ring' }));
}

// ---------- offscreen 副作用 worker ----------
async function ensureOffscreen() {
  try {
    const has = (chrome.offscreen && chrome.offscreen.hasDocument) ? await chrome.offscreen.hasDocument() : false;
    if (has) { offscreenReady = true; return true; }
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ['AUDIO_PLAYBACK'],
      justification: '后台持续计时到点响铃与工具栏倒计时图标绘制'
    });
    offscreenReady = true;
    return true;
  } catch (e) {
    offscreenReady = /single offscreen|already exists/i.test(String(e && e.message || e));
    return offscreenReady;
  }
}
function sendWorker(msg) {
  return new Promise(resolve => {
    if (!offscreenReady) { resolve(false); return; }
    try {
      chrome.runtime.sendMessage(msg, resp => {
        const e = chrome.runtime && chrome.runtime.lastError;
        if (e) { offscreenReady = false; resolve(false); }
        else resolve(resp || true);
      });
    } catch (e) { offscreenReady = false; resolve(false); }
  });
}
async function triggerRing() {
  await ensureOffscreen();
  let tries = 0;
  const attempt = () => {
    sendWorker({ tag: 'cdx', kind: 'worker', action: 'play-ring' }).then(ok => {
      if (!ok && tries++ < 6) setTimeout(attempt, 150);
    });
  };
  attempt();
}
function updateIcon(v) {
  const sec = Math.floor((v && v.now || 0) / 1000);
  if (sec === lastIconSec && !(v && v.ringing)) return;   // 秒未变且不响铃则不重绘，避免每 300ms 重画
  lastIconSec = sec;
  sendWorker({ tag: 'cdx', kind: 'worker', action: 'draw-icon', view: v });
}

// ---------- 后台到点调度（一次性 alarm 指向最近一个到点时刻） ----------
function scheduleNextFinish(S) {
  if (!C) return;
  const now = C.clockNow(S.clock);
  let next = Infinity;
  S.timers.forEach(t => { if (t.state === 'running' && t.endAt > now) next = Math.min(next, t.endAt); });
  try {
    if (next === Infinity) chrome.alarms.clear('cdx-finish', () => {});
    else chrome.alarms.create('cdx-finish', { when: next + 250 });
  } catch (e) { /* 忽略 */ }
}
chrome.alarms.onAlarm.addListener(a => {
  if (a.name === 'cdx-finish') onFinishAlarm();
  else if (a.name === 'cdx-tick') onTickAlarm();
});
async function onFinishAlarm() {
  if (!C) return;
  const { S, P } = await loadState();
  const now = C.clockNow(S.clock);
  const fired = C.tick(S, now);
  let v;
  if (fired.length) {
    try { await saveState(S, null); } catch (e) { /* 重试下次 */ }
    v = deriveView(S, P, now); lastView = v;
    await triggerRing();
    broadcastView(v);
    noteRinging(v);
  } else {
    v = deriveView(S, P, now);
  }
  updateIcon(v);
  scheduleNextFinish(S);
}
// 每分钟兜底：重算最近到点并刷新图标（覆盖 alarm 被漏触发 / 无页面打开时图标静止的情况）
async function onTickAlarm() {
  if (!C) return;
  const { S, P } = await loadState();
  const now = C.clockNow(S.clock);
  const fired = C.tick(S, now);
  if (fired.length) { try { await saveState(S, null); } catch (e) {} const v = deriveView(S, P, now); lastView = v; await triggerRing(); broadcastView(v); noteRinging(v); }
  updateIcon(deriveView(S, P, now));
  scheduleNextFinish(S);
}

// ---------- 面板开关：全部在浏览器内部，不新建窗口 ----------
async function togglePanel() {
  if (popupPort) { try { popupPort.postMessage({ type: 'close' }); } catch (e) { popupPort = null; } return; }
  let tab = null;
  try { const tabs = await chrome.tabs.query({ active: true, currentWindow: true }); tab = tabs && tabs[0]; } catch (e) { /* 忽略 */ }
  if (tab && tab.id != null) {
    try {
      const p = chrome.tabs.sendMessage(tab.id, { tag: 'cdx', kind: 'toggle-floating' });
      if (p && p.catch) p.catch(() => openNativePopup());
      return;
    } catch (e) { /* 落到原生 popup */ }
  }
  openNativePopup();
}
function openNativePopup() {
  try { if (chrome.action.openPopup) { const p = chrome.action.openPopup(); if (p && p.catch) p.catch(() => {}); } } catch (e) { /* 忽略 */ }
}

chrome.runtime.onInstalled.addListener(async () => {
  await ensureOffscreen();
  try { chrome.alarms.create('cdx-tick', { periodInMinutes: 1 }); } catch (e) { /* 忽略 */ }
  // 启动时也要对齐一次到点调度，避免遗留的运行计时器在后台不响铃
  const { S } = await loadState();
  if (S) scheduleNextFinish(S);
});
chrome.runtime.onStartup.addListener(() => { ensureOffscreen(); loadState().then(r => { if (r.S) scheduleNextFinish(r.S); }); });
if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener(command => { if (command === 'toggle-panel') togglePanel(); });
}
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'cdx-popup') return;
  popupPort = port;
  port.onDisconnect.addListener(() => { if (popupPort === port) popupPort = null; });
});

// ---------- 消息总线 ----------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.tag !== 'cdx') return false;
  if (msg.kind === 'worker-ready') { offscreenReady = true; return false; }   // offscreen 自报就绪
  if (msg.kind === 'worker' || msg.kind === 'state') return false;            // 来自 offscreen 的回执 / 旧协议，忽略
  if (msg.kind === 'ring-query') { sendResponse({ ringing: !!(lastView && lastView.ringing) }); return true; }
  if (msg.kind === 'hud-query') {
    if (!C) { sendResponse({ view: null, bar: [], ringing: false, fallback: true }); return true; }
    handleStateCmd('state.get', {}, resp => {
      sendResponse({ view: resp && resp.view, bar: (resp && resp.bar) || [], ringing: !!(resp && resp.ringing), pendingResetId: resp && resp.pendingResetId });
    }, { broadcast: false });
    return true;
  }
  if (msg.kind === 'cmd') {
    if (msg.cmd === 'panel.openPopup') { togglePanel(); sendResponse({ ok: true }); return true; }
    if (!C) { sendResponse({ ok: false, error: '内核不可用' }); return true; }
    // 需要音频 / 画布 / IndexedDB / 动态脚本的延后命令 → 转发 offscreen worker
    if (C.DEFER_CMDS.indexOf(msg.cmd) >= 0) {
      ensureOffscreen().then(() => {
        sendWorker({ tag: 'cdx', kind: 'worker', action: 'cmd', cmd: msg.cmd, args: msg.args || {} }).then(r => {
          sendResponse(r || { ok: false, error: '后台 worker 无响应（已尝试创建）' });
        });
      });
      return true;
    }
    handleStateCmd(msg.cmd, msg.args || {}, resp => { sendResponse(resp || { ok: false }); }, { broadcast: true });
    return true;
  }
  if (msg.kind === 'global-key') {
    handleStateCmd('alarm.dismiss', { keyCode: msg.keyCode }, null, { broadcast: true });
    return false;
  }
  if (msg.kind === 'open-options') { try { chrome.runtime.openOptionsPage(); } catch (e) { /* 忽略 */ } return false; }
  if (msg.kind === 'global-open-panel' || msg.kind === 'request-open-panel') { togglePanel(); return false; }
  return false;
});
