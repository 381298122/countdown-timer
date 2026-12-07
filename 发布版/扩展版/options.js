/* 选项页：快捷键、铃声、使用说明；DEV_MODE 时挂载统一开发者控制台 DCC */
'use strict';
const Core = self.CDXCore;
let keys = Object.assign({}, Core.KEY_CFG_DEFAULT);
let ring = { preset: 'urgent', customName: '', hasCustom: false };
let hudPos = 'top-right';
let capturing = null, V = null, lastPrefsSig = '';

function cmd(name, args) {
  return new Promise(resolve => {
    chrome.runtime.sendMessage({ tag: 'cdx', kind: 'cmd', cmd: name, args: args || {} }, r => resolve(r || { ok: false }));
  });
}
function msg(id, text, ok) {
  const el = document.getElementById(id);
  el.textContent = text || ''; el.className = 'msg' + (ok ? ' ok' : '');
}
function syncPrefs(v) {
  if (!v || !v.prefs) return;
  const sig = JSON.stringify(v.prefs);
  if (sig === lastPrefsSig) return;            // 后台每 400ms 广播，配置未变时不重绘 DOM
  lastPrefsSig = sig;
  if (!capturing) keys = Object.assign({}, v.prefs.keys);
  ring = Object.assign({}, v.prefs.ring);
  hudPos = v.prefs.hudPos === 'bottom-right' ? 'bottom-right' : 'top-right';
  const sel = document.getElementById('hudPos');
  if (sel && sel.value !== hudPos) sel.value = hudPos;
  renderKeys(); renderRings();
}

// ---------- 悬浮窗位置 ----------
document.getElementById('hudPos').addEventListener('change', async e => {
  const pos = e.target.value === 'bottom-right' ? 'bottom-right' : 'top-right';
  const r = await cmd('hud.set', { pos: pos });
  if (r && r.view) syncPrefs(r.view);
  msg('hudMsg', r && r.ok ? '已切换到' + (pos === 'bottom-right' ? '右下角' : '右上角') : '设置失败，请重试', !!(r && r.ok));
});

// ---------- 快捷键 ----------
function renderKeys() {
  const box = document.getElementById('keyRows');
  box.innerHTML = '';
  Core.KEY_ITEMS.forEach(it => {
    const row = document.createElement('div'); row.className = 'key-row';
    const span = document.createElement('span'); span.textContent = it.label;
    const btn = document.createElement('button'); btn.type = 'button';
    btn.className = 'keybtn' + (capturing === it.f ? ' capturing' : '');
    btn.textContent = capturing === it.f ? '请按键…' : Core.fmtSig(keys[it.f]);
    btn.title = it.f;
    btn.addEventListener('click', () => { capturing = capturing === it.f ? null : it.f; renderKeys(); msg('keyMsg', ''); });
    row.appendChild(span); row.appendChild(btn); box.appendChild(row);
  });
}
window.addEventListener('keydown', e => {
  if (!capturing) return;
  e.preventDefault(); e.stopPropagation();
  const sig = Core.keySig(e);
  if (sig === keys[capturing]) { capturing = null; renderKeys(); return; }
  const clash = Core.KEY_ITEMS.find(it => it.f !== capturing && keys[it.f] === sig &&
    !((it.f === 'reset' && capturing === 'stop') || (it.f === 'stop' && capturing === 'reset')));
  if (clash) { msg('keyMsg', '按键「' + Core.fmtSig(sig) + '」已被「' + clash.label + '」占用'); return; }
  const fn = capturing;
  cmd('keys.set', { fn: fn, sig: sig }).then(r => {
    if (r.ok) { keys[fn] = sig; msg('keyMsg', '已设置 ' + Core.fmtSig(sig) + (fn === 'openPanel' ? '；请同步浏览器级呼出键' : ''), true); }
    capturing = null; renderKeys();
  });
}, true);
document.getElementById('keyReset').addEventListener('click', () => {
  cmd('keys.reset').then(() => { keys = Object.assign({}, Core.KEY_CFG_DEFAULT); capturing = null; renderKeys(); msg('keyMsg', '已恢复默认快捷键', true); });
});
document.getElementById('chromeKeys').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

// ---------- 铃声 ----------
function renderRings() {
  const box = document.getElementById('ringList');
  box.innerHTML = '';
  const list = Object.keys(Core.RINGTONES).map(k => ({ id: k, name: Core.RINGTONES[k].name }));
  if (ring.hasCustom) list.push({ id: 'custom', name: ring.customName || '自定义音频' });
  list.forEach(it => {
    const el = document.createElement('div');
    el.className = 'ring-item' + (ring.preset === it.id ? ' active' : '');
    el.textContent = (ring.preset === it.id ? '✓ ' : '') + it.name;
    el.title = it.name;
    el.addEventListener('click', () => {
      cmd('ring.set', { preset: it.id }).then(r => { if (r && r.view) syncPrefs(r.view); });
      msg('ringMsg', '已选择：' + it.name, true);
    });
    box.appendChild(el);
  });
}
function dbOpen() {
  return new Promise((res, rej) => {
    const q = indexedDB.open('cdx_audio', 1);
    q.onupgradeneeded = () => q.result.createObjectStore('files');
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
  });
}
async function putCustom(blob, name) {
  const db = await dbOpen();
  await new Promise((res, rej) => {
    const tx = db.transaction('files', 'readwrite');
    tx.objectStore('files').put({ name: name, blob: blob }, 'custom');
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
  });
}
async function getCustom() {
  const db = await dbOpen();
  return new Promise((res, rej) => {
    const q = db.transaction('files').objectStore('files').get('custom');
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
  });
}
document.getElementById('uploadBtn').addEventListener('click', () => document.getElementById('audioFile').click());
document.getElementById('audioFile').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  if (f.size > 15 * 1024 * 1024) { msg('ringMsg', '音频超过 15MB，请换较小的文件'); return; }
  try {
    const buf = await f.arrayBuffer();
    await putCustom(new Blob([buf], { type: f.type || 'audio/mpeg' }), f.name);
    await cmd('ring.reload');                    // 后台引擎先加载文件
    const r = await cmd('ring.set', { preset: 'custom' });
    if (r && r.view) syncPrefs(r.view);
    msg('ringMsg', '已上传并启用：' + f.name, true);
  } catch (err) { msg('ringMsg', '音频保存失败：' + err.message); }
});
// 试听：真实播放（本地 Web Audio / 本地音频元素），并让后台引擎同步试听一次
document.getElementById('previewBtn').addEventListener('click', async () => {
  if (ring.preset === 'none') { msg('ringMsg', '当前为静音'); return; }
  try {
    if (ring.preset === 'custom') {
      const rec = await getCustom();
      if (!rec || !rec.blob) throw new Error('自定义音频不可用');
      const url = URL.createObjectURL(rec.blob), a = new Audio(url);
      a.play().catch(() => {});
      setTimeout(() => { a.pause(); URL.revokeObjectURL(url); }, 1600);
    } else {
      const spec = Core.RINGTONES[ring.preset] || Core.RINGTONES.urgent;
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC(); await ctx.resume();
      for (let p = 0; p < 2; p++) {
        spec.events.forEach(ev => {
          const o = ctx.createOscillator(), g = ctx.createGain();
          o.type = spec.wave || 'sine';
          const t0 = ctx.currentTime + p * spec.period + ev[0], d = ev[2];
          o.frequency.setValueAtTime(ev[1], t0);
          if (ev[3] !== undefined) o.frequency.linearRampToValueAtTime(ev[3], t0 + d);
          g.gain.setValueAtTime(.0001, t0);
          g.gain.linearRampToValueAtTime(spec.vol || .5, t0 + .015);
          g.gain.exponentialRampToValueAtTime(.0001, t0 + d);
          o.connect(g); g.connect(ctx.destination); o.start(t0); o.stop(t0 + d + .05);
        });
      }
      setTimeout(() => ctx.close(), 2600);
    }
    await cmd('ring.preview');
    msg('ringMsg', '正在试听：' + (ring.preset === 'custom' ? ring.customName : Core.RINGTONES[ring.preset].name), true);
  } catch (err) { msg('ringMsg', '试听失败：' + err.message); }
});

// ---------- DCC 入口（仅开发版） ----------
function loadAsset(tag, attr, src, cb) {
  const el = document.createElement(tag); el[attr] = src;
  if (cb) el.onload = cb;
  document.head.appendChild(el);
}
if (typeof CDX_DEV_MODE !== 'undefined' && CDX_DEV_MODE) {
  const btn = document.getElementById('dccToggle');
  btn.hidden = false;
  btn.addEventListener('click', () => {
    const root = document.getElementById('dccRoot');
    root.hidden = !root.hidden;
    if (root.hidden) return;
    if (root.dataset.loaded) return;
    root.dataset.loaded = '1';
    loadAsset('script', 'src', 'shared/selftest.js', () => {
      loadAsset('script', 'src', 'debug/dcc.js', () => {
        if (window.CDXDCC) window.CDXDCC.init(root, { cmd: cmd, getView: () => V, Core: Core });
      });
    });
  });
}

chrome.runtime.onMessage.addListener(m => {
  if (m && m.tag === 'cdx' && m.kind === 'state') { V = m.payload; syncPrefs(V); }
});
cmd('state.get').then(r => { if (r && r.view) { V = r.view; syncPrefs(V); } });
renderKeys(); renderRings();
