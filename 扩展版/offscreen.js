/* 无状态副作用 worker：只负责播放铃声、绘制工具栏图标、加载自定义音频、执行 DCC 延后命令。
 *
 * 不持有任何计时状态——所有状态变更由 SW 完成并写入 chrome.storage.local，SW 把需要
 * 音频 / 画布 / IndexedDB / 动态脚本的副作用指令转发到这里。因此 offscreen 文档被浏览器
 * 回收后重新创建也不会丢失任何计时数据（数据在 storage，不在本文档）。 */
'use strict';
const Core = self.CDXCore;
const STATE_KEY = 'cdx_state_v1';
const PREFS_KEY = 'cdx_prefs_v1';
const AUDIO_DB = 'cdx_audio';

let P = Core ? Core.defaultPrefs() : { ring: { preset: 'urgent', customName: '', hasCustom: false }, hudPos: 'top-right' };
let ringVol = 1;                       // 音量来自 S.params.ringVol；worker 无状态，缓存最近一次已知值
let audioCtx = null, masterGain = null, audioEl = null, audioURL = null, ringTimer = null, ringGen = 0, previewTimer = null;
let depsErrors = [];
const snapshots = [];

// ---------- 存储 ----------
function storageGet(key) {
  return new Promise(res => { try { chrome.storage.local.get(key, o => res(o ? o[key] : undefined)); } catch (e) { res(undefined); } });
}
function storageSet(obj) {
  return new Promise((res, rej) => { try { chrome.storage.local.set(obj, () => { const e = chrome.runtime && chrome.runtime.lastError; if (e) rej(new Error(String(e.message || e))); else res(); }); } catch (e) { rej(e); } });
}
function withTimeout(p, ms, label) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(label + ' 超时')), ms))]);
}
function logError(msg) { depsErrors.push(msg); if (depsErrors.length > 10) depsErrors.shift(); }

// ---------- 自定义铃声（IndexedDB） ----------
function dbOpen() {
  return withTimeout(new Promise((res, rej) => {
    try {
      const req = indexedDB.open(AUDIO_DB, 1);
      req.onupgradeneeded = () => { try { req.result.createObjectStore('files'); } catch (e) { /* 已存在 */ } };
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error || new Error('IndexedDB 打开失败'));
    } catch (e) { rej(e); }
  }), 1500, 'IndexedDB 打开');
}
async function loadCustomAudio() {
  try {
    const db = await dbOpen();
    const rec = await withTimeout(new Promise((res, rej) => {
      try {
        const q = db.transaction('files').objectStore('files').get('custom');
        q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error || new Error('自定义铃声读取失败'));
      } catch (e) { rej(e); }
    }), 1500, '自定义铃声读取');
    if (rec && rec.blob) {
      if (audioURL) URL.revokeObjectURL(audioURL);
      audioURL = URL.createObjectURL(rec.blob);
      audioEl = new Audio(audioURL); audioEl.loop = true;
      P.ring.hasCustom = true;
      if (rec.name) P.ring.customName = rec.name;
    } else { P.ring.hasCustom = false; audioEl = null; }
  } catch (e) { P.ring.hasCustom = false; audioEl = null; logError('自定义铃声读取失败'); }
  if (P.ring.preset === 'custom' && !P.ring.hasCustom) { P.ring.preset = 'urgent'; logError('自定义铃声缺失，已回退急促警报'); }
  await storageSet({ [PREFS_KEY]: P }).catch(() => {});
}

// ---------- 音频上下文 / 铃声 ----------
function getCtx() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { logError('AudioContext 不可用'); return null; }
    try {
      audioCtx = new AC();
      const comp = audioCtx.createDynamicsCompressor();
      comp.threshold.value = -18; comp.knee.value = 20; comp.ratio.value = 12;
      comp.attack.value = .002; comp.release.value = .2;
      masterGain = audioCtx.createGain(); masterGain.gain.value = .55;
      masterGain.connect(comp); comp.connect(audioCtx.destination);
    } catch (e) { logError('音频设备初始化失败：' + e.message); return null; }
  }
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}
function stopRing() {
  ringGen++;
  if (ringTimer) { clearTimeout(ringTimer); ringTimer = null; }
  if (audioEl) { try { audioEl.pause(); audioEl.currentTime = 0; } catch (e) { /* 忽略 */ } }
}
function playRing() {
  stopRing();
  let preset = P.ring.preset;
  if (preset === 'none') return;
  if (preset === 'custom') {
    if (audioEl) { try { audioEl.currentTime = 0; audioEl.play().catch(() => logError('自定义铃声播放失败')); } catch (e) { logError('自定义铃声播放失败'); } }
    else { preset = 'urgent'; logError('自定义铃声缺失，改用预设铃声'); }
  }
  if (preset !== 'custom') {
    const spec = Core.RINGTONES[preset] || Core.RINGTONES.urgent;
    const ctx = getCtx(); if (!ctx) return;
    const gen = ++ringGen, vol = ringVol;
    const loop = () => {
      if (gen !== ringGen) return;
      const base = ctx.currentTime;
      spec.events.forEach(ev => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = spec.wave || 'sine';
        const t0 = base + ev[0], d = ev[2], peak = Math.max(.01, (spec.vol || .55) * vol);
        o.frequency.setValueAtTime(ev[1], t0);
        if (ev[3] !== undefined) o.frequency.linearRampToValueAtTime(ev[3], t0 + d);
        g.gain.setValueAtTime(.0001, t0);
        g.gain.linearRampToValueAtTime(peak, t0 + .015);
        g.gain.setValueAtTime(peak, t0 + d * .7);
        g.gain.exponentialRampToValueAtTime(.0001, t0 + d);
        o.connect(g); g.connect(masterGain);
        o.start(t0); o.stop(t0 + d + .05);
      });
      ringTimer = setTimeout(loop, spec.period * 1000);
    };
    loop();
  }
}
function previewRing() {
  if (previewTimer) clearTimeout(previewTimer);
  playRing();
  previewTimer = setTimeout(() => { stopRing(); previewTimer = null; }, 1500);
}

// ---------- 工具栏图标 ----------
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
}
function drawIcon(view) {
  if (view && view.params && Number(view.params.ringVol) >= 0) ringVol = Number(view.params.ringVol);
  const SZ = 128;
  const barMax = (view.params && view.params.barMax) > 0 ? view.params.barMax : (view.bar ? view.bar.length : 0);
  const bar = (view.bar || []).slice(0, barMax || view.bar.length);
  let cv;
  try { cv = document.createElement('canvas'); cv.width = SZ; cv.height = SZ; }
  catch (e) { logError('图标画布创建失败'); return; }
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, SZ, SZ);
  if (!bar.length) {
    ctx.strokeStyle = '#8a8a8a'; ctx.lineWidth = 8;
    ctx.beginPath(); ctx.arc(64, 64, 44, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(64, 38); ctx.lineTo(64, 66); ctx.lineTo(84, 76); ctx.stroke();
  } else {
    const rows = bar.length <= 3 ? 1 : 2;
    const cols = Math.ceil(bar.length / rows);
    const pad = 5, gap = 4;
    const cw = (SZ - pad * 2 - gap * (cols - 1)) / cols;
    const ch = (SZ - pad * 2 - gap * (rows - 1)) / rows;
    bar.forEach((b, i) => {
      const c = i % cols, r = Math.floor(i / cols);
      const x = pad + c * (cw + gap), y = pad + r * (ch + gap);
      const hot = !!(b.ringing || b.finished || b.overdue);
      ctx.fillStyle = b.ringing ? '#ffe8e8' : '#ffffff';
      ctx.strokeStyle = hot ? '#d32f2f' : '#0067c0';
      ctx.lineWidth = Math.max(3, 6 / cols);
      roundRect(ctx, x, y, cw, ch, Math.min(12, ch / 3)); ctx.fill(); ctx.stroke();
      const text = b.text;
      let fs = Math.min(ch * .62, cw / Math.max(3.4, text.length * .62));
      ctx.font = '600 ' + Math.max(9, fs) + 'px Consolas, Menlo, monospace';
      ctx.fillStyle = hot ? '#d32f2f' : '#1b1b1b';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(text, x + cw / 2, y + ch / 2 + 1, cw - 4);
    });
  }
  try { const data = ctx.getImageData(0, 0, SZ, SZ); chrome.action.setIcon({ imageData: data }).catch(() => logError('图标更新失败')); }
  catch (e) { logError('图标绘制失败'); }
  try {
    if (bar.length) {
      const first = bar[0];
      chrome.action.setBadgeText({ text: first.text.length > 5 ? first.text.slice(0, 5) : first.text });
      chrome.action.setBadgeBackgroundColor({ color: view.ringing ? '#d32f2f' : '#0067c0' });
    } else chrome.action.setBadgeText({ text: '' });
    chrome.action.setTitle({ title: bar.length ? '倒计时（点击暂停 / 双击重置，按 Esc 停铃）\n' + bar.map(b => b.text).join('  ·  ') : '倒计时：无运行中的计时器' });
  } catch (e) { logError('角标更新失败'); }
}

// ---------- DCC 延后命令（需在文档内执行；读 storage 处理并回写） ----------
function viewOf(S) {
  const v = Core.derive(S, Core.clockNow(S.clock));
  v.prefs = JSON.parse(JSON.stringify(P));
  v.deps = depsCheck();
  return v;
}
function depsCheck() {
  const d = {
    offscreen: true, storage: !!(chrome.storage && chrome.storage.local),
    indexedDB: typeof indexedDB !== 'undefined', commands: !!chrome.commands,
    action: !!chrome.action, audioContext: audioCtx ? audioCtx.state : 'not-created',
    customAudio: !!audioEl, engineReady: true, source: 'worker',
    errors: depsErrors.slice(-5)
  };
  d.ok = d.storage && d.indexedDB && d.action && d.errors.length === 0;
  return d;
}
async function handleDeferred(cmd, args) {
  args = args || {};
  const st = await storageGet(STATE_KEY);
  const S = Core.sanitizeState(st, Date.now());
  let r = true;
  switch (cmd) {
    case 'ring.reload': await loadCustomAudio(); return { ok: true, view: viewOf(S) };
    case 'ring.preview': previewRing(); break;
    case 'ring.stop': stopRing(); break;
    case 'state.snapshot': snapshots.push(JSON.stringify(S)); return { ok: true, snapshot: snapshots[snapshots.length - 1], view: viewOf(S) };
    case 'state.restore':
      S = Core.sanitizeState(JSON.parse(args.snapshot), Date.now());
      await storageSet({ [STATE_KEY]: S }); break;
    case 'event.finish': {
      const t = Core.findTimer(S, args.id); if (!t) { r = false; break; }
      t.state = 'running'; t.endAt = Core.clockNow(S.clock);
      const fired = Core.tick(S, Core.clockNow(S.clock));
      await storageSet({ [STATE_KEY]: S });
      if (fired.length) playRing();
      break;
    }
    case 'event.ring': playRing(); break;
    case 'deps.check': return { ok: true, deps: depsCheck(), view: viewOf(S) };
    case 'storage.inspect': {
      const list = S.timers || [];
      return { ok: true, view: viewOf(S), storage: { exists: !!st, timers: list.length, states: list.map(t => t.state).join(','), selectedId: S.selectedId, seq: S.seq, now: Math.round(Date.now()) } };
    }
    case 'log.tail': return { ok: true, log: S.log.slice(-(args.count || 30)), view: viewOf(S) };
    case 'test.run': return { ok: true, result: await runSelfTest(), view: viewOf(S) };
    case 'icon.refresh': drawIcon(viewOf(S)); break;
    default: r = false;
  }
  return { ok: r, view: viewOf(S) };
}
function runSelfTest() {
  return new Promise(resolve => {
    if (self.CDXSelfTest) { resolve(self.CDXSelfTest.run(Core)); return; }
    const s = document.createElement('script');
    s.src = 'shared/selftest.js';
    s.onload = () => { try { resolve(self.CDXSelfTest.run(Core)); } catch (e) { resolve(failResult(e.message)); } };
    s.onerror = () => resolve(failResult('shared/selftest.js 不可用（发布版或文件缺失）'));
    document.head.appendChild(s);
  });
}
function failResult(msg) {
  return { total: 1, passed: 0, failed: 1, cases: [{ group: '依赖缺失', name: '测试套件加载', ok: false, err: msg }] };
}

// ---------- 启动 + 消息 ----------
(async function init() {
  try {
    const pr = await storageGet(PREFS_KEY);
    P = Core.sanitizePrefs(pr);
    const st = await storageGet(STATE_KEY);
    const S0 = Core.sanitizeState(st, Date.now());
    if (S0.params && Number(S0.params.ringVol) >= 0) ringVol = Number(S0.params.ringVol);
    await loadCustomAudio();
    try { getCtx(); } catch (e) { /* 预热音频上下文，失败时网页端兜底 */ }
    drawIcon(viewOf(S0));
  } catch (e) { logError('worker 初始化异常：' + String(e && e.message || e)); }
  // 自报就绪：SW 收到后才放心发送 worker 消息（避免发到尚未注册监听的文档）
  try { chrome.runtime.sendMessage({ tag: 'cdx', kind: 'worker-ready' }); } catch (e) { /* 忽略 */ }
})();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.tag !== 'cdx' || msg.kind !== 'worker') return false;
  if (msg.action === 'play-ring') { playRing(); return false; }
  if (msg.action === 'stop-ring') { stopRing(); return false; }
  if (msg.action === 'preview-ring') { previewRing(); return false; }
  if (msg.action === 'reload-audio') { loadCustomAudio().then(() => sendResponse({ ok: true })); return true; }
  if (msg.action === 'draw-icon') { if (msg.view) drawIcon(msg.view); return false; }
  if (msg.action === 'cmd') {
    handleDeferred(msg.cmd, msg.args || {}).then(r => sendResponse(r)).catch(e => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }
  return false;
});
