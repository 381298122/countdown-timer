/* 弹出主面板：紧凑两列列表 + 行内三按钮 + 工具栏同款迷你倒计时 */
'use strict';
const Core = self.CDXCore;
const listEl = document.getElementById('list');
const barEl = document.getElementById('bar');
const addInput = document.getElementById('addInput');
const preview = document.getElementById('preview');
let V = null, editingId = null, listSig = '', barSig = '', focusDone = false;
let lastBarClick = { id: null, t: 0 }, barSingleTimer = null;
function closePanel() { window.close(); }
// 打开面板时自动选中；只有列表一片空白才聚焦输入框，有计时器时焦点留给面板让快捷键可用
function autoFocus() {
  if (focusDone || !V) return;
  if (!V.rows.length) { addInput.focus(); addInput.select(); }
  else { try { document.body.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ } }
  focusDone = true;
}

function cmd(name, args) {
  return new Promise(resolve => {
    chrome.runtime.sendMessage({ tag: 'cdx', kind: 'cmd', cmd: name, args: args || {} }, r => resolve(r || { ok: false }));
  });
}
function after(r) { if (r && r.view) render(r.view); }

// ---------- 输入行 ----------
function refreshPreview() {
  const raw = addInput.value.trim(), v = Core.parseInput(raw);
  if (!raw) { preview.textContent = ''; preview.className = ''; }
  else if (v) { preview.textContent = '将计时：' + Core.durName(v) + '（' + Core.fmt(v) + '）'; preview.className = 'ok'; }
  else { preview.textContent = '无法识别，示例：200 / 30 / 10300 / 1:20:30'; preview.className = 'err'; }
}
addInput.addEventListener('input', refreshPreview);
function doAdd() {
  const v = Core.parseInput(addInput.value);
  if (!v) { addInput.focus(); return; }
  cmd('timer.add', { value: addInput.value }).then(after);
  addInput.value = ''; refreshPreview(); addInput.blur();
}
addInput.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.code === 'NumpadEnter') { e.preventDefault(); doAdd(); }
  else if (e.key === 'Escape') { addInput.value = ''; refreshPreview(); addInput.blur(); }
});
document.getElementById('addBtn').addEventListener('click', doAdd);
document.getElementById('optBtn').addEventListener('click', () => chrome.runtime.openOptionsPage());

// ---------- 列表 ----------
function buildRows(rows) {
  listEl.innerHTML = '';
  if (!rows.length) {
    const e = document.createElement('div');
    e.id = 'empty'; e.textContent = '暂无计时器，上方输入时长回车或点 OK';
    listEl.appendChild(e); return;
  }
  rows.forEach(r => {
    const el = document.createElement('div');
    el.className = 'row' + (r.selected ? ' sel' : '') + (r.ringing ? ' ring' : '') + (r.overdue ? ' overdue' : '');
    el.dataset.id = r.id; el.dataset.keep = '';
    el.innerHTML =
      '<div class="left" title="点击修改时长"></div>' +
      '<div class="right"></div>' +
      '<div class="acts">' +
        '<button class="ibtn b-toggle" type="button" title="开始 / 暂停"></button>' +
        '<button class="ibtn b-stop" type="button" title="停止并回到初始">' + CDX_ICONS.stop + '</button>' +
        '<button class="ibtn b-del" type="button" title="删除">' + CDX_ICONS.del + '</button>' +
      '</div>';
    listEl.appendChild(el);
  });
  updateRows(rows, true);
}
function updateRows(rows, force) {
  rows.forEach(r => {
    const el = listEl.querySelector('.row[data-id="' + r.id + '"]');
    if (!el) return;
    el.classList.toggle('sel', !!r.selected);
    el.classList.toggle('ring', !!r.ringing);
    el.classList.toggle('overdue', !!r.overdue);
    const left = el.querySelector('.left');
    if (editingId !== r.id) left.textContent = r.left;
    const right = el.querySelector('.right');
    right.textContent = r.right;
    right.className = 'right' + (r.overdue ? ' overdue'
      : (r.ringing || r.state === 'finished' ? ' ring'
        : (r.state === 'idle' || r.state === 'paused' ? ' idle' : '')));
    const tg = el.querySelector('.b-toggle');
    tg.innerHTML = r.state === 'running' ? CDX_ICONS.pause : CDX_ICONS.play;
    tg.title = r.state === 'running' ? '暂停' : '开始';
  });
}
function beginEdit(id) {
  const el = listEl.querySelector('.row[data-id="' + id + '"]');
  if (!el || editingId != null) return;
  const left = el.querySelector('.left');
  const row = V.rows.find(r => r.id === id);
  editingId = id;
  left.textContent = '';
  const inp = document.createElement('input');
  inp.type = 'text'; inp.value = Core.fmt(row.duration);
  left.appendChild(inp); inp.focus(); inp.select();
  let done = false;
  const finish = (commit) => {
    if (done) return; done = true;
    const v = inp.value; editingId = null;
    if (commit && Core.parseInput(v)) cmd('timer.edit', { id: id, value: v }).then(after);
    else cmd('state.get').then(after);
  };
  inp.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter' || e.code === 'NumpadEnter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  inp.addEventListener('blur', () => finish(true));
}
listEl.addEventListener('click', e => {
  const btn = e.target.closest('.ibtn');
  const row = e.target.closest('.row');
  if (!row) return;
  const id = Number(row.dataset.id);
  if (btn) {
    if (btn.classList.contains('b-toggle')) cmd('timer.toggle', { id }).then(after);
    else if (btn.classList.contains('b-stop')) cmd('timer.stop', { id }).then(after);
    else cmd('timer.delete', { id }).then(after);
    return;
  }
  if (e.target.closest('.left')) { beginEdit(id); return; }
  cmd('ui.select', { id }).then(after);
});

// ---------- 工具栏同款迷你倒计时（可交互落点） ----------
function renderBar(bar) {
  const sig = bar.map(b => b.id + ':' + b.text + ':' + (b.ringing ? 1 : 0) + ':' + (b.overdue ? 1 : 0)).join('|');
  if (sig === barSig) return;
  barSig = sig;
  barEl.innerHTML = '';
  if (!bar.length) {
    const s = document.createElement('span'); s.className = 'bar-empty'; s.textContent = '无运行中的计时器';
    barEl.appendChild(s); return;
  }
  bar.forEach(b => {
    const c = document.createElement('span');
    c.className = 'chip' + (b.ringing ? ' ring' : '') + (b.overdue ? ' overdue' : '');
    c.dataset.id = b.id; c.textContent = b.text;
    c.title = '单击暂停 / 双击重置（回到初始值）';
    barEl.appendChild(c);
  });
}
barEl.addEventListener('click', e => {
  const chip = e.target.closest('.chip'); if (!chip) return;
  const id = Number(chip.dataset.id), t = Date.now();
  if (lastBarClick.id === id && t - lastBarClick.t < 320) {
    clearTimeout(barSingleTimer); lastBarClick = { id: null, t: 0 };
    cmd('timer.stop', { id }).then(after);
  } else {
    lastBarClick = { id: id, t: t };
    barSingleTimer = setTimeout(() => {
      if (lastBarClick.id === id) { cmd('timer.pause', { id }).then(after); lastBarClick = { id: null, t: 0 }; }
    }, 260);
  }
});

// ---------- 渲染 ----------
function render(v) {
  V = v;
  const sig = v.rows.map(r => r.id + ':' + r.left + ':' + r.state + ':' + (r.selected ? 1 : 0) +
    ':' + (r.ringing ? 1 : 0) + ':' + (r.overdue ? 1 : 0)).join('|');
  if (sig !== listSig) {
    if (editingId == null) { listSig = sig; buildRows(v.rows); }
    else updateRows(v.rows, false);   // 编辑中不重建行，保持 listSig，结束后自动补齐
  } else updateRows(v.rows, false);
  renderBar(v.bar);
  autoFocus();
  document.getElementById('hint').textContent = v.ringing
    ? '响铃中：按 Esc 停铃并开始超时正计时'
    : (v.pendingResetId != null ? '停铃中（红色 +M:SS = 超时多久）：再按 Esc 重置'
      : (v.clock.paused ? '时钟已暂停（DCC）' : '新建只入库；选中一行按空格开始'));
}

// ---------- 快捷键 ----------
document.addEventListener('keydown', e => {
  if (!V) return;
  const a = document.activeElement;
  if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT')) return;
  const sig = Core.keySig(e);
  const keys = V.prefs.keys;
  if (V.ringing) { e.preventDefault(); cmd('alarm.dismiss', { keyCode: e.code }).then(after); return; }
  if (V.pendingResetId != null && e.code === 'Escape') { e.preventDefault(); cmd('alarm.dismiss', { keyCode: 'Escape' }).then(after); return; }
  // 主键盘 / 小键盘数字直接带进输入框；小键盘回车等同主键盘回车
  const bound = Object.keys(keys).some(k => keys[k] === sig);
  if (!bound && /^[0-9]$/.test(e.key) && /^(Digit|Numpad)/.test(e.code) && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault(); addInput.focus(); addInput.value += e.key; refreshPreview(); return;
  }
  if (!bound && (e.code === 'Enter' || e.code === 'NumpadEnter' || e.key === 'Enter')) {
    e.preventDefault(); if (addInput.value.trim()) doAdd(); else addInput.focus(); return;
  }
  if (sig === keys.openPanel) { e.preventDefault(); closePanel(); return; }
  if (sig === keys.next) { e.preventDefault(); cmd('ui.selectStep', { dir: 1 }).then(after); return; }
  if (sig === keys.prev) { e.preventDefault(); cmd('ui.selectStep', { dir: -1 }).then(after); return; }
  if (sig === keys.focus) { e.preventDefault(); addInput.focus(); addInput.select(); return; }
  if (sig === keys.edit) { e.preventDefault(); if (V.selectedId != null) beginEdit(V.selectedId); return; }
  if (!V.selectedId) return;
  const id = V.selectedId;
  if (sig === keys.toggle) { e.preventDefault(); cmd('timer.toggle', { id }).then(after); }
  else if (sig === keys.reset || sig === keys.stop) {
    // 响铃 / 待重置才走闹钟流程；否则 Esc 只关面板，绝不误停正在运行的计时器
    e.preventDefault();
    if (V.ringing || V.pendingResetId != null) cmd('alarm.dismiss', { keyCode: 'Escape' }).then(after);
    else closePanel();
  }
  else if (sig === keys.retry) { e.preventDefault(); cmd('timer.restart', { id }).then(after); }
  else if (sig === keys.del) { e.preventDefault(); cmd('timer.delete', { id }).then(after); }
});

// 点击面板内的控件与列表不再误关闭；只有点击真正的空白区才关闭
// 网页内浮层（由内容脚本直接渲染）点击面板外的网页区域时，由 content.js 负责关闭
document.addEventListener('click', e => {
  if (e.target === document.body || e.target === document.documentElement || e.target.id === 'blank') closePanel();
});

// ---------- 连接后台 ----------
const port = chrome.runtime.connect({ name: 'cdx-popup' });
port.onMessage.addListener(m => { if (m && m.type === 'close') closePanel(); });
chrome.runtime.onMessage.addListener(msg => {
  if (msg && msg.tag === 'cdx' && msg.kind === 'state') render(msg.payload);
});
// 走 hud-query：SW 在后台引擎无响应时会用持久化的真实存档生成只读视图，
// 这样即使 offscreen 正在重建，面板也不会显示成空列表。
function fetchView() {
  try { chrome.runtime.sendMessage({ tag: 'cdx', kind: 'hud-query' }, r => { if (r && r.view) render(r.view); }); }
  catch (e) { /* 扩展重载中 */ }
}
cmd('panel.open').then(after);
fetchView();
// 主动轮询：隐藏的 offscreen 文档会被 Chrome 节流，不能只等广播
setInterval(() => { if (!document.hidden) fetchView(); }, 1000);
