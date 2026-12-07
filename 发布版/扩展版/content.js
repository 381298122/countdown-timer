/* 网页内浮层 v1.3.0：常驻悬浮 HUD + 浏览器内部直接渲染的主面板。
 *
 * 设计要点（对应实机反馈）：
 *  1) 不用 iframe —— 网页 CSP / 扩展页 iframe 会只留下一个空白阴影框。面板所有 DOM 与样式
 *     都在本文件的 Shadow DOM 内生成，浏览器内部显示，绝不新建窗口。
 *  2) 每 300ms hud-query 拉取后台引擎的实时 view（derive 基于 endAt - now 计算），
 *     HUD 与面板倒计时都能一秒一秒走；后台隐藏 offscreen 的 setInterval 被节流也不影响。
 *  3) 输入焦点优先：面板打开时只认面板内部输入焦点（B 站常把焦点放在搜索框，
 *     不能再因此让面板快捷键全部失效）；光标在网页输入框里且面板未开时，全局键一律放行，
 *     绝不误伤正在运行的计时器。
 *  4) 闹钟语义：响铃中 Esc 只停铃、转正计时；该计时器仍被选中时再按 Esc 才重置；
 *     其余情况 Esc 不碰任何运行中的计时器。
 *  5) 按键最高优先级：document_start 注入 + window 捕获阶段 + consume(preventDefault +
 *     stopImmediatePropagation) + 手动插入字符；另由 MAIN world 的 shared/priority.js
 *     在面板打开时屏蔽网页自己注册的键盘快捷键（见该文件注释与选项页说明）。
 */
'use strict';
const Core = self.CDXCore || null;
const BARE_KEYS = ['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight', 'MetaLeft', 'MetaRight'];
let keys = Core ? Object.assign({}, Core.KEY_CFG_DEFAULT) : { openPanel: 'Shift+KeyC' };
let openSig = keys.openPanel || 'Shift+KeyC';
let ringPreset = 'urgent';
let hudPos = 'top-right';
let armed = false, lastView = null;
let host = null, shadow = null, hud = null, hudBar = null, folded = false;
let panel = null, panelOpen = false, focusPending = false;
let els = {};
let listSig = null, editingId = null;      // null = 强制重建列表（首帧 / 编辑结束 / 新建后）
let webCtx = null, webRingTimer = null, webRingRetry = 0;
let lastChip = { id: null, t: 0 }, chipTimer = null;

const CSS = `
/* 默认右上角（用户使用场景）：宿主挂 documentElement + z-index 2147483647，
   因此不会被 B 站等网页的固定顶部横幅盖住；选项页可切到右下角（host 加 .cdx-bottom）。 */
.cdx-hud{position:fixed;right:12px;top:10px;display:flex;gap:4px;align-items:center;z-index:2147483647;
  font:600 12px/1.3 Consolas,Menlo,monospace;opacity:.9;pointer-events:auto}
:host(.cdx-bottom) .cdx-hud{top:auto;bottom:12px}
:host(.cdx-bottom) .cdx-panel{top:auto;bottom:46px}
.cdx-hud:hover{opacity:1}
.cdx-hudbar{display:flex;gap:4px;align-items:center}
.cdx-chip{min-width:52px;padding:3px 7px;text-align:center;border:2px solid #0067c0;border-radius:12px;
  background:#fff;color:#1b1b1b;cursor:pointer;box-shadow:0 1px 5px rgba(0,0,0,.2);user-select:none}
.cdx-chip:hover{background:#eaf2fb}
.cdx-chip.ring{border-color:#d32f2f;background:#ffe8e8;color:#d32f2f;animation:cdx-blink .8s infinite}
.cdx-chip.overdue,.chip.overdue{border-color:#d32f2f;background:#fff1f1;color:#d32f2f}
@keyframes cdx-blink{50%{opacity:.45}}
.cdx-open,.cdx-fold{width:24px;height:24px;border:2px solid #0067c0;border-radius:12px;background:#fff;color:#0067c0;
  cursor:pointer;font:700 13px/20px Consolas,monospace;text-align:center;box-shadow:0 1px 5px rgba(0,0,0,.2)}
.cdx-fold{color:#767676;border-color:#b0b0b0}
.cdx-panel{position:fixed;right:12px;top:42px;width:348px;max-height:calc(100vh - 56px);overflow:auto;
  background:#f7f7f7;color:#1b1b1b;border:1px solid #d8d8d8;border-radius:8px;
  box-shadow:0 8px 28px rgba(0,0,0,.28);z-index:2147483647;padding:7px;
  font:13px/1.4 "Segoe UI",system-ui,"Microsoft YaHei",sans-serif}
.cdx-panel:focus{outline:none}
.cdx-panel *{box-sizing:border-box;margin:0;padding:0}
.hd{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;font-size:12px;color:#767676}
.hd b{font-size:13px;color:#1b1b1b;font-weight:600}
.xbtn{width:22px;height:22px;border:1px solid #e0e0e0;border-radius:4px;background:#fff;cursor:pointer;color:#767676;font-size:12px}
.xbtn:hover{background:#eee;color:#d32f2f}
.addbar{display:flex;gap:5px}
.add{flex:1;min-width:0;padding:5px 7px;font:13px/1.4 Consolas,Menlo,monospace;border:1px solid #e0e0e0;border-radius:4px;background:#fff;outline:none;color:#1b1b1b}
.add:focus{border-color:#0067c0}
.ok{flex:none;padding:5px 10px;font-size:12px;font-weight:600;border:1px solid #0067c0;border-radius:4px;background:#0067c0;color:#fff;cursor:pointer}
.ok:hover{background:#0058a8}
.preview{height:17px;padding:2px 2px 0;font-size:11px;color:#767676}
.preview.ok{color:#107c10}.preview.err{color:#d32f2f}
.list{display:flex;flex-direction:column;background:#fff;border:1px solid #e0e0e0;border-radius:5px;overflow:hidden}
.row{display:grid;grid-template-columns:140px 76px 1fr;align-items:center;column-gap:5px;height:27px;padding:0 4px;
  border-bottom:1px solid #efefef;cursor:default}
.row:last-child{border-bottom:none}
.row:hover{background:#fafafa}
.row.sel{background:#e8f3e8;box-shadow:inset 3px 0 0 #107c10}
.row.ring{background:#fff1f1}
.row.overdue{background:#fff6f6}
.left{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:13px;padding:3px 4px;
  border:1px solid transparent;border-radius:3px;cursor:text}
.left:hover{border-color:#e0e0e0}
.left input{width:100%;font:13px/1.2 Consolas,Menlo,monospace;border:1px solid #0067c0;border-radius:3px;outline:none;padding:1px 3px}
.right{min-width:0;text-align:right;font:600 13px/1.2 Consolas,Menlo,monospace;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden}
.right.ring,.right.overdue{color:#d32f2f;font-weight:700}
.right.idle{color:#767676;font-weight:400}
.ops{display:flex;justify-content:flex-end;gap:1px;visibility:hidden}
.row:hover .ops,.row.sel .ops{visibility:visible}
.ibtn{width:25px;height:23px;display:inline-flex;align-items:center;justify-content:center;padding:0;
  border:1px solid transparent;background:transparent;border-radius:3px;cursor:pointer;color:#1b1b1b;font-size:12px}
.ibtn:hover{background:#e6e6e6;border-color:#e0e0e0}
.ibtn.del{color:#d32f2f}.ibtn.del:hover{background:#ffe2e2;border-color:#f0b4b4}
.empty{padding:16px 0;text-align:center;color:#767676;font-size:12px}
.foot{display:flex;align-items:center;justify-content:space-between;margin-top:6px;padding-top:5px;border-top:1px solid #e0e0e0}
.hint{font-size:10px;color:#767676}
`;

// ---------- 消息 ----------
function post(msg) {
  try { chrome.runtime.sendMessage(msg, () => { void chrome.runtime.lastError; }); }
  catch (e) { /* 扩展重载中 */ }
}
function cmd(name, args) {
  return new Promise(resolve => {
    try { chrome.runtime.sendMessage({ tag: 'cdx', kind: 'cmd', cmd: name, args: args || {} }, r => resolve(r || { ok: false })); }
    catch (e) { resolve({ ok: false }); }
  });
}
function doCmd(name, args) { cmd(name, args).then(r => { if (r && r.view) applyView(r.view); }); }
// MAIN world 的按键守卫需要知道面板是否打开：用 postMessage 跨越隔离世界通信。
// 面板打开时守卫会屏蔽网页自己注册的 keydown 监听（B 站播放器 / 搜索框快捷键等）。
function priorityFlag(open) {
  try { window.postMessage({ tag: 'cdx-priority', open: !!open }, '*'); } catch (e) { /* 忽略 */ }
}

// ---------- Shadow DOM 宿主 ----------
function applyHudPos(pos) {
  if (pos === 'top-right' || pos === 'bottom-right') hudPos = pos;
  if (host) host.classList.toggle('cdx-bottom', hudPos === 'bottom-right');
}
function ensureHost() {
  if (!document.documentElement) return false;
  if (host && document.documentElement.contains(host)) return true;
  panel = null; hudBar = null;                    // 宿主被页面重建过，面板与胶囊容器一并作废
  host = document.createElement('div');
  host.id = 'cdx-host';
  // 最高 z-index + 挂在 documentElement：避开 body 上的 transform / overflow 层叠上下文，
  // 也避免被网页 fixed 顶部导航栏（如 B 站横幅）盖住。
  host.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;';
  const parent = document.documentElement || document.body;
  try { parent.appendChild(host); }
  catch (e) { (document.body || parent).appendChild(host); }
  shadow = host.attachShadow({ mode: 'closed' });
  const st = document.createElement('style'); st.textContent = CSS; shadow.appendChild(st);
  buildHud();
  applyHudPos();
  return true;
}
function buildHud() {
  hud = document.createElement('div'); hud.className = 'cdx-hud'; hud.style.display = 'none';  // 无运行中计时器时整体隐藏
  hudBar = document.createElement('div'); hudBar.className = 'cdx-hudbar';
  const open = document.createElement('div');
  open.className = 'cdx-open'; open.textContent = '⏱'; open.title = '呼出 / 关闭倒计时面板';
  open.addEventListener('click', e => { e.stopPropagation(); if (panelOpen) hidePanel(); else showPanel(); });
  const fold = document.createElement('div');
  fold.className = 'cdx-fold'; fold.textContent = '−'; fold.title = '折叠 / 展开悬浮显示';
  fold.addEventListener('click', e => {
    e.stopPropagation(); folded = !folded;
    hudBar.style.display = folded ? 'none' : 'flex';
    fold.textContent = folded ? '+' : '−';
  });
  hud.appendChild(hudBar); hud.appendChild(open); hud.appendChild(fold); shadow.appendChild(hud);
  hudBar.addEventListener('click', e => chipClick(e,
    () => lastChip, v => { lastChip = v; }, () => chipTimer, t => { chipTimer = t; }));
}
// 单击暂停 / 双击重置（HUD 与面板内的胶囊共用同一交互）
function chipClick(e, getLast, setLast, getTimer, setTimer) {
  const chip = e.target.closest('.cdx-chip, .chip'); if (!chip) return;
  const id = Number(chip.dataset.id), t = Date.now(), last = getLast();
  if (last.id === id && t - last.t < 320) {
    clearTimeout(getTimer()); setLast({ id: null, t: 0 });
    doCmd('timer.stop', { id });                     // 双击重置 → 回到初始值
  } else {
    setLast({ id: id, t: t });
    setTimer(setTimeout(() => {
      if (getLast().id === id) { doCmd('timer.pause', { id }); setLast({ id: null, t: 0 }); }
    }, 260));
  }
}
function renderChips(container, bar, emptyText) {
  if (!container) return;
  const ids = bar.map(b => String(b.id));
  let em = container.querySelector('.bar-empty');
  Array.prototype.slice.call(container.children).forEach(c => {
    if (c.classList.contains('bar-empty')) return;
    if (c.dataset.id == null || !ids.includes(c.dataset.id)) c.remove();
  });
  if (!bar.length) {
    if (!emptyText) { if (em) em.remove(); return; }
    if (!em) { em = document.createElement('span'); em.className = 'bar-empty'; container.appendChild(em); }
    if (em.textContent !== emptyText) em.textContent = emptyText;
    return;
  }
  if (em) em.remove();
  const cls = container === hudBar ? 'cdx-chip' : 'chip';
  bar.forEach((b, i) => {
    let c = container.querySelector('[data-id="' + b.id + '"]');
    if (!c) {
      c = document.createElement('div'); c.className = cls; c.dataset.id = b.id;
      c.title = '单击暂停 / 双击重置（回到初始值）'; container.appendChild(c);
    }
    if (c.textContent !== b.text) c.textContent = b.text;
    c.classList.toggle('ring', !!b.ringing);       // 只有正在响铃才闪烁
    c.classList.toggle('overdue', !!b.overdue);    // 停铃后是静态红色正计时
    if (container.children[i] !== c) container.insertBefore(c, container.children[i] || null);
  });
}

// 右侧悬浮窗整体显隐：只有「有运行中 / 响铃 / 超时正计时」的计时器才出现；
// 列表里全是未开始的，或什么都没有时，整个悬浮窗（含呼出按钮）都不显示。
function updateHud(bar) {
  if (hud) hud.style.display = (bar && bar.length) ? 'flex' : 'none';
}

// ---------- 主面板（内容脚本直接渲染，非 iframe / 非新窗口） ----------
function buildPanel() {
  panel = document.createElement('div');
  panel.className = 'cdx-panel'; panel.tabIndex = -1; panel.style.display = 'none';
  panel.innerHTML =
    '<div class="hd"><b>倒计时</b><button class="xbtn" type="button" data-act="close" title="关闭面板">✕</button></div>' +
    '<div class="addbar"><input class="add" type="text" placeholder="输入时长，如 200 / 30 / 10300" autocomplete="off" spellcheck="false">' +
    '<button class="ok" type="button" data-act="ok">OK</button></div>' +
    '<div class="preview"></div><div class="list"></div>' +
    '<div class="foot"><span class="hint"></span></div>';
  shadow.appendChild(panel);
  els = {
    add: panel.querySelector('.add'), preview: panel.querySelector('.preview'),
    list: panel.querySelector('.list'),
    hint: panel.querySelector('.hint')
  };

  panel.addEventListener('click', e => {
    const act = e.target.closest('[data-act]');
    if (act) {
      const a = act.dataset.act;
      if (a === 'close') hidePanel();
      else if (a === 'ok') doAdd();
      else if (a === 'opt') post({ tag: 'cdx', kind: 'open-options' });
      return;
    }
    const btn = e.target.closest('.ibtn');
    const row = e.target.closest('.row');
    if (!row) return;
    const id = Number(row.dataset.id);
    if (btn) {
      if (btn.classList.contains('b-toggle')) doCmd('timer.toggle', { id });
      else if (btn.classList.contains('b-stop')) doCmd('timer.stop', { id });
      else if (btn.classList.contains('b-del')) doCmd('timer.delete', { id });
      return;
    }
    if (e.target.closest('.left')) { beginEdit(id); return; }
    doCmd('ui.select', { id });
  });
  els.add.addEventListener('input', refreshPreview);
  els.add.addEventListener('keydown', e => {
    e.stopPropagation();                              // 输入中：绝不落到全局快捷键
    if (e.key === 'Enter' || e.code === 'NumpadEnter') { e.preventDefault(); doAdd(); }
    else if (e.key === 'Escape') { e.preventDefault(); els.add.value = ''; refreshPreview(); els.add.blur(); }
  });
}
function showPanel() {
  if (!ensureHost()) return;                     // document_start 时 DOM 可能还没就绪
  if (!panel) buildPanel();
  panel.style.display = 'block'; panelOpen = true; focusPending = true;
  priorityFlag(true);
  try { panel.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
  // v1.3.4 修复「呼出面板空白、按上一个/下一个才出现」：
  // 旧版先 buildRows([]) 清空列表 DOM 却保留 listSig；若接下来 view 的签名与上次相同，
  // applyView 只走 updateRows（靠 .row[data-id] 找已有行），DOM 已被清空 → 一行都画不出来，
  // 直到 Tab / ` 改变 selectedId 让签名变化才重建。必须先失效缓存，再用真实数据铺底。
  listSig = null; editingId = null;
  // lastView 由 300ms 轮询持续更新，含真实计时器；先用它铺满列表，消除空白帧。
  // 无历史 view（刚加载）才显示空占位。异步 panel.open / hud-query 到达后再实时覆盖。
  const seed = (lastView && lastView.rows && lastView.rows.length) ? lastView.rows : [];
  if (els.list) buildRows(seed);
  // 打开即按闹钟逻辑自动选中：运行中选剩余最少；无运行选「最后一次使用」；列表空白选 null
  cmd('panel.open').then(r => { if (r && r.view) applyView(r.view); });
  query();
}
function hidePanel() {
  if (!panel) return;
  panel.style.display = 'none'; panelOpen = false; focusPending = false;
  priorityFlag(false);
  editingId = null; listSig = null;          // 缓存与 DOM 一起失效，下次呼出必定重建
  try { panel.blur(); } catch (e) { /* 忽略 */ }
}
function autoFocus(rowCount) {
  // 只有列表一片空白才聚焦输入框；有计时器时焦点留给面板，快捷键可直接操作
  if (rowCount === 0) { try { els.add.focus(); els.add.select(); } catch (e) { /* 忽略 */ } }
  else { try { panel.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ } }
}

// ---------- 输入行 ----------
function refreshPreview() {
  if (!els.preview) return;
  const raw = els.add.value.trim(), v = Core ? Core.parseInput(raw) : null;
  if (!raw) { els.preview.textContent = ''; els.preview.className = 'preview'; }
  else if (v) { els.preview.textContent = '将计时：' + Core.durName(v) + '（' + Core.fmt(v) + '）'; els.preview.className = 'preview ok'; }
  else { els.preview.textContent = '无法识别，示例：200 / 30 / 10300 / 1:20:30'; els.preview.className = 'preview err'; }
}
function doAdd() {
  const raw = els.add.value;
  if (!Core || !Core.parseInput(raw)) { try { els.add.focus(); } catch (e) { /* 忽略 */ } return; }
  listSig = null;
  doCmd('timer.add', { value: raw });
  els.add.value = ''; refreshPreview();
  try { els.add.blur(); panel.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
}

// ---------- 列表 ----------
function buildRows(rows) {
  els.list.innerHTML = '';
  if (!rows.length) {
    const e = document.createElement('div');
    e.className = 'empty'; e.textContent = '暂无计时器，上方输入时长回车或点 OK';
    els.list.appendChild(e); return;
  }
  rows.forEach(r => {
    const el = document.createElement('div');
    el.className = 'row'; el.dataset.id = r.id;
    el.innerHTML = '<div class="left" title="点击修改时长"></div><div class="right"></div>' +
      '<div class="ops">' +
        '<button class="ibtn b-toggle" type="button"></button>' +
        '<button class="ibtn b-stop" type="button" title="停止并回到初始">■</button>' +
        '<button class="ibtn b-del" type="button" title="删除">✕</button>' +
      '</div>';
    els.list.appendChild(el);
  });
  updateRows(rows);
}
function updateRows(rows) {
  rows.forEach(r => {
    const el = els.list.querySelector('.row[data-id="' + r.id + '"]');
    if (!el) return;
    el.classList.toggle('sel', !!r.selected);
    el.classList.toggle('ring', !!r.ringing);
    el.classList.toggle('overdue', !!r.overdue);
    const left = el.querySelector('.left');
    if (editingId !== r.id) left.textContent = r.left;
    const right = el.querySelector('.right');
    if (right.textContent !== r.right) right.textContent = r.right;
    right.className = 'right' + (r.overdue ? ' overdue'
      : (r.ringing || r.state === 'finished' ? ' ring'
        : (r.state === 'idle' || r.state === 'paused' ? ' idle' : '')));
    const tg = el.querySelector('.b-toggle');
    const glyph = r.state === 'running' ? '⏸' : '▶';
    if (tg.textContent !== glyph) tg.textContent = glyph;
    tg.title = r.state === 'running' ? '暂停' : '开始';
  });
}
function beginEdit(id) {
  if (editingId != null || !lastView) return;
  const el = els.list.querySelector('.row[data-id="' + id + '"]');
  if (!el) return;
  const row = (lastView.rows || []).find(r => r.id === id);
  if (!row) return;
  const left = el.querySelector('.left');
  editingId = id; left.textContent = '';
  const inp = document.createElement('input');
  inp.type = 'text'; inp.value = Core ? Core.fmt(row.duration) : String(row.duration);
  inp.dataset.role = 'edit';
  left.appendChild(inp);
  try { inp.focus(); inp.select(); } catch (e) { /* 忽略 */ }
  let done = false;
  const finish = commit => {
    if (done) return; done = true;
    const v = inp.value; editingId = null; listSig = null;
    left.textContent = row.left;
    if (commit && Core && Core.parseInput(v)) doCmd('timer.edit', { id: id, value: v });
    else cmd('state.get').then(r => { if (r && r.view) applyView(r.view); });
  };
  inp.__cdxFinish = finish;                       // 供 window 捕获阶段接管按键时调用
  inp.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter' || e.code === 'NumpadEnter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  inp.addEventListener('blur', () => finish(true));
}

// ---------- 渲染：一律使用后台实时 view ----------
function applyView(v) {
  if (!v) return;
  lastView = v;
  if (v.prefs && v.prefs.ring && v.prefs.ring.preset) ringPreset = v.prefs.ring.preset;
  if (v.prefs && v.prefs.hudPos) applyHudPos(v.prefs.hudPos);
  const ringing = !!v.ringing;
  if (ringing !== armed) {
    armed = ringing;
    if (armed) startWebRing(); else stopWebRing();
  }
  renderChips(hudBar, v.bar || [], '');
  updateHud(v.bar || []);
  if (!panelOpen) return;
  const rows = v.rows || [];
  const sig = rows.map(r => [r.id, r.left, r.state, r.selected ? 1 : 0, r.ringing ? 1 : 0].join(':')).join('|');
  // 防御：DOM 被清空 / 宿主重建 / 其它路径漏渲染时，即使签名没变也必须重建。
  // 单靠 updateRows 只能改已存在的 .row，空 DOM 上它是空操作 —— 这正是列表空白的根因。
  const rowCount = els.list ? els.list.querySelectorAll('.row').length : 0;
  const needBuild = sig !== listSig || (editingId == null && rowCount !== rows.length);
  if (needBuild) {
    if (editingId == null) { listSig = sig; buildRows(rows); }
    else updateRows(rows);                 // 编辑中不重建，保住编辑框
  } else updateRows(rows);
  els.hint.textContent = v.ringing
    ? '响铃中：按 Esc 停铃并开始超时正计时'
    : (v.pendingResetId != null ? '停铃中（红色 +M:SS = 超时多久）：再按 Esc 重置'
      : (v.clock && v.clock.paused ? '时钟已暂停（DCC）' : '悬停或选中一行显示操作按钮 · 空格开始'));
  if (focusPending) { focusPending = false; autoFocus(rows.length); }
}
function query() {
  try {
    chrome.runtime.sendMessage({ tag: 'cdx', kind: 'hud-query' }, r => {
      void chrome.runtime.lastError;
      if (!r) return;
      if (r.view) { applyView(r.view); return; }
      // 引擎暂不可用：至少让 HUD 保持可点击，不伪造计时状态
      const ringing = !!r.ringing;
      if (ringing !== armed) { armed = ringing; if (armed) startWebRing(); else stopWebRing(); }
      renderChips(hudBar, r.bar || [], '');
      updateHud(r.bar || []);
    });
  } catch (e) { /* 扩展重载中 */ }
}

// ---------- 网页端响铃兜底（offscreen 音频受浏览器限制时仍可响） ----------
// 关键修复（v1.3.2 后反馈）：仅在确有响铃需要发声时才触碰 AudioContext。
// 此前 warmAudio 绑在页面手势上、每次 pointerdown/keydown 都尝试 resume()，
// 在普通页面（如 jandan.net）缺少页面级用户手势时会触发 Chrome 自动播放策略警告
// "AudioContext was not allowed to start..."，污染控制台。主响铃由 offscreen 负责，
// 网页端只是兜底，故「无响铃就完全不碰 AudioContext」即可消除该噪音。
function warmAudio() {
  if (!armed) return;                            // 无响铃则静默跳过，杜绝控制台警告
  try {
    if (!webCtx) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) webCtx = new AC(); }
    if (webCtx && webCtx.state === 'suspended') { const p = webCtx.resume(); if (p && p.catch) p.catch(() => {}); }
  } catch (e) { /* 静默吞掉 autoplay 策略报错 */ }
}
// 用捕获阶段：面板内输入框会 stopPropagation，不能依赖冒泡来预热音频。
// 监听挂到 window.top.document，避免跨域 iframe 内错误的 document 让手势失效。
const warmDoc = (window.top && window.top.document) || document;
warmDoc.addEventListener('pointerdown', warmAudio, true);
warmDoc.addEventListener('keydown', warmAudio, true);
function webBeep() {
  const ctx = webCtx;
  if (!ctx || ctx.state !== 'running') return false;
  const all = Core ? Core.RINGTONES : null;
  const spec = (all && all[ringPreset]) || (all && all.urgent) || null;
  if (!spec) return false;
  if (!spec.events || !spec.events.length) return true;         // 静音铃声：不发声但算正常
  spec.events.forEach(ev => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    const t0 = ctx.currentTime + ev[0], d = ev[2];
    o.type = spec.wave || 'square'; o.frequency.setValueAtTime(ev[1], t0);
    if (ev[3] !== undefined) o.frequency.linearRampToValueAtTime(ev[3], t0 + d);
    g.gain.setValueAtTime(.0001, t0);
    g.gain.linearRampToValueAtTime(.35, t0 + .015);
    g.gain.exponentialRampToValueAtTime(.0001, t0 + d);
    o.connect(g); g.connect(ctx.destination); o.start(t0); o.stop(t0 + d + .05);
  });
  return true;
}
function startWebRing() {
  warmAudio(); stopWebRing();
  const played = webBeep();
  const spec = (Core && Core.RINGTONES && Core.RINGTONES[ringPreset]) || (Core && Core.RINGTONES && Core.RINGTONES.urgent);
  const period = (spec && spec.period) || 1.2;
  webRingTimer = setInterval(() => { if (!webBeep()) warmAudio(); }, Math.max(200, period * 1000));
  if (played) return;                         // 已在响，不必补响
  // AudioContext 可能在首次手势前为 suspended：短暂重试，解锁后立刻补一声
  webRingRetry = 0;
  const retry = () => {
    if (!armed || webRingRetry++ > 10) return;
    if (webBeep()) return;
    warmAudio(); setTimeout(retry, 250);
  };
  setTimeout(retry, 120);
}
function stopWebRing() { if (webRingTimer) { clearInterval(webRingTimer); webRingTimer = null; } }

// ---------- 键盘：输入焦点优先，闹钟语义分层 ----------
function typing() {
  if (panelOpen) {
    // 面板打开时只认面板内部的输入焦点；网页把焦点放在搜索框（B 站常见）
    // 不该让面板快捷键失效。输入框字符由下面的 own 分支直接接管。
    const b = shadow && shadow.activeElement;
    return !!(b && (b.tagName === 'INPUT' || b.tagName === 'TEXTAREA' || b.isContentEditable));
  }
  const a = document.activeElement;
  return !!(a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable));
}
function sig(e) { return Core ? Core.keySig(e) : ''; }
function consume(e) {                        // 面板内已处理的按键，不再让网页脚本插手
  e.preventDefault();
  if (e.stopImmediatePropagation) e.stopImmediatePropagation();
}
function ownInput() {
  if (!shadow || !shadow.activeElement) return null;
  const a = shadow.activeElement;
  return a && a.tagName === 'INPUT' ? a : null;
}
function insertAtCursor(inp, txt) {
  const s = inp.selectionStart == null ? inp.value.length : inp.selectionStart;
  const e2 = inp.selectionEnd == null ? s : inp.selectionEnd;
  inp.value = inp.value.slice(0, s) + txt + inp.value.slice(e2);
  const p = s + txt.length;
  try { inp.setSelectionRange(p, p); } catch (x) { /* 忽略 */ }
  inp.dispatchEvent(new Event('input', { bubbles: true }));
}
function deleteAtCursor(inp, forward) {
  let s = inp.selectionStart == null ? inp.value.length : inp.selectionStart;
  let e2 = inp.selectionEnd == null ? s : inp.selectionEnd;
  if (s === e2) {
    if (forward) e2 = Math.min(inp.value.length, e2 + 1);
    else s = Math.max(0, s - 1);
  }
  if (s === e2) return;
  inp.value = inp.value.slice(0, s) + inp.value.slice(e2);
  try { inp.setSelectionRange(s, s); } catch (x) { /* 忽略 */ }
  inp.dispatchEvent(new Event('input', { bubbles: true }));
}
// window 捕获阶段 + document_start 注入：比页面脚本（B 站播放器等）更早拿到按键。
// 内容脚本在 isolated world，无法真正删除网页监听器；但面板打开时我们已处理的按键
// 会被 consume 掉（preventDefault + stopImmediatePropagation），输入也不再依赖事件到达 target。
window.addEventListener('keydown', e => {
  if (e.isComposing) return;
  const own = panelOpen ? ownInput() : null;
  if (own) {
    // 响铃 / 待重置时 Esc 优先走闹钟流程（这时没有「正在运行」的计时器会被误取消）
    const alarmKey = armed || !!(lastView && lastView.ringing) ||
      !!(lastView && lastView.pendingResetId != null && e.code === 'Escape');
    if (alarmKey && (e.code === 'Escape' || e.key === 'Escape')) {
      consume(e); doCmd('alarm.dismiss', { keyCode: 'Escape' }); return;
    }
    if (e.key && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      consume(e); insertAtCursor(own, e.key); return;
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      consume(e); deleteAtCursor(own, e.key === 'Delete'); return;
    }
    if (e.key === 'Enter' || e.code === 'NumpadEnter') {
      consume(e); if (own.__cdxFinish) own.__cdxFinish(true); else doAdd(); return;
    }
    if (e.key === 'Escape') {
      consume(e);
      if (own.__cdxFinish) own.__cdxFinish(false);
      else { els.add.value = ''; refreshPreview(); els.add.blur(); try { panel.focus({ preventScroll: true }); } catch (x) { /* 忽略 */ } }
      return;
    }
    return;                                    // 方向键 / Tab / Home 等仍交给浏览器
  }
  // 光标在网页输入框里（面板未开）：所有全局键一律放行，绝不误伤运行中的计时器
  if (typing()) return;
  const s = sig(e);
  const v = lastView || {};

  if (panelOpen) {
    if (s === openSig) { consume(e); hidePanel(); return; }
    // 响铃中：Esc（或任意键）只走停铃；待重置项仍被选中时，Esc 才走重置
    if (BARE_KEYS.indexOf(e.code) >= 0) return;
    if (armed || v.ringing || (v.pendingResetId != null && e.code === 'Escape')) {
      consume(e);
      doCmd('alarm.dismiss', { keyCode: e.code });
      return;
    }
    // 焦点不在输入框时，主键盘 / 小键盘数字直接带进输入框，连打数字即可建计时器；
    // 已被用户绑定成快捷键的键位优先走快捷键，不抢输入。
    const bound = Object.keys(keys).some(k => keys[k] === s);
    const digit = !bound && /^[0-9]$/.test(e.key) && /^(Digit|Numpad)/.test(e.code)
      && !e.ctrlKey && !e.altKey && !e.metaKey && els.add;
    if (digit) {
      consume(e);
      try { els.add.focus(); els.add.value += e.key; refreshPreview(); } catch (x) { /* 忽略 */ }
      return;
    }
    // 回车 / 小键盘回车：输入框有内容就新建，没内容就聚焦输入框
    if (!bound && (e.code === 'Enter' || e.code === 'NumpadEnter' || e.key === 'Enter') && els.add) {
      consume(e);
      if (els.add.value.trim()) doAdd();
      else { try { els.add.focus(); } catch (x) { /* 忽略 */ } }
      return;
    }
    if (e.code === 'Escape') { consume(e); hidePanel(); return; }
    if (s === keys.next) { consume(e); doCmd('ui.selectStep', { dir: 1 }); return; }
    if (s === keys.prev) { consume(e); doCmd('ui.selectStep', { dir: -1 }); return; }
    if (s === keys.focus) { consume(e); try { els.add.focus(); els.add.select(); } catch (x) { /* 忽略 */ } return; }
    if (s === keys.edit) { consume(e); if (v.selectedId != null) beginEdit(v.selectedId); return; }
    if (v.selectedId == null) return;
    const id = v.selectedId;
    if (s === keys.toggle) { consume(e); doCmd('timer.toggle', { id }); }
    else if (s === keys.retry) { consume(e); doCmd('timer.restart', { id }); }
    else if (s === keys.del) { consume(e); doCmd('timer.delete', { id }); }
    return;
  }

  // 面板未展开：浏览网页时只用呼出键 + 响铃 / 待重置时的 Esc
  if (s === openSig) { consume(e); showPanel(); return; }
  if (e.code === 'Escape' && (armed || v.pendingResetId != null)) {
    consume(e);
    // 直接取命令返回的 view：连按两下 Esc 时第二次不必等 300ms 轮询就能看到待重置状态
    doCmd('alarm.dismiss', { keyCode: 'Escape' });
    return;
  }
  // 响铃中随手按任意「实体键」也能停铃；纯修饰键 / 输入法组合不算
  if (armed && BARE_KEYS.indexOf(e.code) < 0 && !e.isComposing) {
    consume(e);
    doCmd('alarm.dismiss', { keyCode: e.code });
  }
}, true);

// closed Shadow DOM 下的外部点击会 retarget 到 host：点面板内不会误关闭
document.addEventListener('pointerdown', e => {
  if (!panelOpen) return;
  if (e.target === host) return;
  const path = e.composedPath ? e.composedPath() : [];
  if (path.indexOf(host) >= 0 || path.indexOf(panel) >= 0) return;
  hidePanel();
}, true);

// ---------- 配置 / 消息 ----------
function readPrefs() {
  try {
    chrome.storage.local.get('cdx_prefs_v1', o => {
      const p = o && o['cdx_prefs_v1'];
      if (p && p.keys) {
        keys = Object.assign({}, Core ? Core.KEY_CFG_DEFAULT : {}, p.keys);
        openSig = keys.openPanel || 'Shift+KeyC';
      }
      if (p && p.ring && p.ring.preset) ringPreset = p.ring.preset;
      if (p && p.hudPos) applyHudPos(p.hudPos);
    });
  } catch (e) { /* 扩展重载中 */ }
}
readPrefs();
try {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes['cdx_prefs_v1']) return;
    const p = changes['cdx_prefs_v1'].newValue;
    if (!p) return;
    if (p.keys) { keys = Object.assign({}, Core ? Core.KEY_CFG_DEFAULT : {}, p.keys); openSig = keys.openPanel || 'Shift+KeyC'; }
    if (p.ring && p.ring.preset) ringPreset = p.ring.preset;
    if (p.hudPos) applyHudPos(p.hudPos);
  });
} catch (e) { /* 忽略 */ }
// MAIN world 守卫启动握手：它可能比本脚本晚注入，主动询问后回一次当前面板状态
window.addEventListener('message', ev => {
  if (ev.source !== window || !ev.data || ev.data.tag !== 'cdx-priority-ready') return;
  priorityFlag(panelOpen);
});
try { chrome.runtime.sendMessage({ tag: 'cdx', kind: 'ring-query' }, r => { armed = !!(r && r.ringing); if (armed) startWebRing(); }); }
catch (e) { /* 忽略 */ }
chrome.runtime.onMessage.addListener((m, sender, sendResponse) => {
  if (!m || m.tag !== 'cdx') return;
  const reply = o => { if (sendResponse) sendResponse(o); };
  if (m.kind === 'ring-state') {
    const was = armed;                       // 与 applyView 的 ringing 变化互斥，避免重复起振 / 多响一声
    armed = !!m.ringing;
    if (armed && !was) startWebRing();
    else if (!armed) stopWebRing();
  } else if (m.kind === 'toggle-floating') {
    if (panelOpen) hidePanel(); else showPanel();
  } else if (m.kind === 'state' && m.payload) applyView(m.payload);
  // DCC 调试：只读诊断真实渲染状态（不改计时器）/ 用真实 view 重绘（仅 UI）。
  // 仅开发版 DCC 会发这两种消息；发布版无 DCC 入口，网页脚本也不能发 runtime 消息。
  else if (m.kind === 'panel.diag') {
    const rowCount = els.list ? els.list.querySelectorAll('.row').length : 0;
    const viewRows = (lastView && lastView.rows) ? lastView.rows.length : 0;
    const empty = els.list && els.list.querySelector('.empty');
    reply({ ok: true, panelOpen: panelOpen, listSig: listSig, rowCount: rowCount, viewRows: viewRows,
      emptyText: empty ? empty.textContent : '', consistent: !panelOpen || rowCount === viewRows,
      hostReady: !!host, panelReady: !!panel, selectedId: lastView ? lastView.selectedId : null });
    return true;
  } else if (m.kind === 'panel.rerender') {
    if (!panelOpen) showPanel();
    listSig = null;                          // 强制走真实 buildRows，不走缓存分支
    if (lastView) applyView(lastView);
    query();                                 // 再用实时 view 覆盖，保证显示的是当前真实状态
    const rowCount = els.list ? els.list.querySelectorAll('.row').length : 0;
    reply({ ok: true, panelOpen: panelOpen, rowCount: rowCount,
      viewRows: (lastView && lastView.rows) ? lastView.rows.length : 0 });
    return true;
  }
});

// ---------- 启动：300ms 轮询实时 view，倒计时与 HUD 一秒一秒走 ----------
// document_start 注入时 documentElement 可能还不存在，需等 DOM 就绪后补建宿主。
let bootDone = false;
function boot() {
  if (!bootDone && ensureHost()) bootDone = true;
  if (bootDone) { priorityFlag(panelOpen); return; }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else setTimeout(boot, 50);
}
boot();
setInterval(query, 300);
query();
