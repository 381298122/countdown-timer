/* 本地可验证测试：内核逻辑 + 引擎集成 + 语法 + 清单/资源引用 + 发布隔离。
 * 用法：node tests/run-node.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const cp = require('child_process');
const os = require('os');
const ROOT = path.resolve(__dirname, '..');
let failures = 0;
function report(name, ok, detail) {
  if (!ok) failures++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : ''));
}
function load(file, ctx) {
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), ctx, { filename: file });
}
function walk(d, rel, out) {
  for (const n of fs.readdirSync(d)) {
    const p = path.join(d, n), r = rel ? rel + '/' + n : n, s = fs.statSync(p);
    if (s.isDirectory()) walk(p, r, out); else out.push(r);
  }
  return out;
}

async function main() {
  console.log('=== 1. 内核逻辑测试（与 DCC 内测试同源） ===');
  const ctx = vm.createContext({ console: console });
  load('shared/core.js', ctx);
  load('shared/selftest.js', ctx);
  const res = vm.runInNewContext('CDXSelfTest.run(CDXCore)', ctx);
  const groups = {};
  for (const c of res.cases) {
    groups[c.group] = groups[c.group] || { p: 0, f: 0 };
    if (c.ok) groups[c.group].p++;
    else { groups[c.group].f++; console.log('  FAIL [' + c.group + '] ' + c.name + ' -> ' + c.err); }
  }
  for (const g of Object.keys(groups)) report('分组 ' + g, groups[g].f === 0, groups[g].p + ' 通过 / ' + groups[g].f + ' 失败');
  report('内核用例合计 ' + res.passed + '/' + res.total, res.failed === 0);

  console.log('\n=== 2. 引擎集成测试（模拟 Chrome API，加载真实 offscreen.js） ===');
  const er = await require('./engine.test').run();
  er.cases.forEach(c => report(c.name, c.ok, c.ok ? '' : c.err));
  report('引擎用例合计 ' + er.passed + '/' + er.total, er.failed === 0);

  console.log('\n=== 3. 语法检查 ===');
  const files = walk(ROOT, '', []);
  for (const f of files.filter(f => f.endsWith('.js'))) {
    const r = cp.spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
    report('语法 ' + f, r.status === 0, r.status === 0 ? '' : (r.stderr || '').split('\n')[0]);
  }

  console.log('\n=== 4. manifest 与资源引用 ===');
  let mf = null;
  try { mf = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')); report('manifest.json 可解析', true); }
  catch (e) { report('manifest.json 可解析', false, e.message); }
  if (mf) {
    const refs = [];
    refs.push(mf.action && mf.action.default_popup, mf.options_ui && mf.options_ui.page,
      mf.background && mf.background.service_worker);
    if (mf.content_scripts) mf.content_scripts.forEach(c => (c.js || []).forEach(j => refs.push(j)));
    if (mf.action && mf.action.default_icon) Object.values(mf.action.default_icon).forEach(v => refs.push(v));
    if (mf.icons) Object.values(mf.icons).forEach(v => refs.push(v));
    for (const r of refs.filter(Boolean)) report('引用存在 ' + r, fs.existsSync(path.join(ROOT, r)));
    report('manifest_version = 3', mf.manifest_version === 3);
    report('已配置 options_ui', !!(mf.options_ui && mf.options_ui.page));
    const cds = mf.commands || {};
    const badKeys = Object.keys(cds).filter(k => {
      const s = cds[k].suggested_key; if (!s) return false;
      const vals = typeof s === 'string' ? [s] : Object.values(s);
      return vals.some(v => !/^(Ctrl|Alt|MacCtrl|Command)\+/.test(v));   // Chrome 要求含 Ctrl/Alt，Shift 不能单独用
    });
    report('所有命令建议键符合 Chrome 规则（含 Ctrl/Alt）', badKeys.length === 0, badKeys.join(','));
    report('浏览器级备用呼出键 = Ctrl+Shift+K', !!(cds['toggle-panel'] && cds['toggle-panel'].suggested_key.default === 'Ctrl+Shift+K'));
    const js = (mf.content_scripts && mf.content_scripts[0] && mf.content_scripts[0].js) || [];
    report('内容脚本加载按键内核 + 捕获脚本', js.includes('shared/core.js') && js.includes('content.js'));
    report('扩展内默认呼出键仍为 Shift+C', vm.runInNewContext('CDXCore.KEY_CFG_DEFAULT.openPanel', ctx) === 'Shift+KeyC');
    report('已配置内容脚本（全局 Esc）', !!(mf.content_scripts && mf.content_scripts.length));
    report('offscreen 权限', (mf.permissions || []).includes('offscreen'));
    report('storage 权限', (mf.permissions || []).includes('storage'));
    report('alarms 权限', (mf.permissions || []).includes('alarms'));
  }
  for (const f of files.filter(f => f.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const refs = [...html.matchAll(/(?:src|href)="([^"#][^"]*)"/g)].map(m => m[1]).filter(x => !/^(https?:|chrome:|data:)/.test(x));
    for (const r of refs) report('HTML 引用 ' + f + ' -> ' + r, fs.existsSync(path.join(ROOT, r)));
  }
  // v1.2.0 架构检查：网页内浮层直接渲染、实时 view、输入焦点优先、闹钟语义
  const csrc = fs.readFileSync(path.join(ROOT, 'content.js'), 'utf8');
  const swAll = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const offAll = fs.readFileSync(path.join(ROOT, 'offscreen.js'), 'utf8');
  const popjs = fs.readFileSync(path.join(ROOT, 'popup.js'), 'utf8');
  report('面板由内容脚本直接渲染（无 iframe / 无新窗口）',
    csrc.includes('buildPanel') && !/createElement\(['"]iframe|panelFrame|getURL\('popup\.html'\)/.test(csrc)
    && !csrc.includes('windows.create'));
  report('网页浮层含 HUD + 面板 + 三个行内按钮',
    csrc.includes('cdx-hud') && csrc.includes('cdx-panel') &&
    csrc.includes('b-toggle') && csrc.includes('b-stop') && csrc.includes('b-del'));
  report('不再声明网页可访问的 iframe 资源', !JSON.stringify(mf).includes('web_accessible_resources'));
  report('实时拉取后台 view（不依赖被节流的后台广播）',
    csrc.includes('hud-query') && csrc.includes('setInterval(query'));
  report('输入焦点优先：typing() 早于所有全局键',
    csrc.includes('if (typing()) return;') &&
    csrc.indexOf('if (typing()) return;') < csrc.indexOf('s === openSig'));
  report('Esc 走闹钟语义且不误停运行计时器',
    csrc.includes('alarm.dismiss') && csrc.includes('consume(e)') &&
    csrc.includes('warmAudio') && !csrc.includes("cmd('timer.stop'"));
  report('SW 不再创建任何窗口', !swAll.includes('windows.create'));
  report('SW 是状态唯一真理源：读存档→命令→写回→派生',
    swAll.includes('function loadState') && swAll.includes('handleStateCmd') &&
    swAll.includes('C.applyCommand') && swAll.includes('await saveState') && swAll.includes('deriveView'));
  report('HUD 视图由 SW 直接从 storage 派生，绝不委托 offscreen 读状态',
    swAll.includes("'hud-query'") && swAll.includes('deriveView') && !swAll.includes('forwardToEngine'));
  report('后台到点：SW 推进 tick 并调度一次性 alarm 触发响铃',
    swAll.includes('C.tick(S, now)') && swAll.includes('scheduleNextFinish') && swAll.includes("'cdx-finish'"));
  report('offscreen 退化为无状态副作用 worker（仅音频/图标/延后命令）',
    !offAll.includes('function refresh(now)') && offAll.includes('function playRing') &&
    offAll.includes("'worker'") && offAll.includes("'worker-ready'"));
  report('状态查询只在有变更时落盘（避免每 300ms 写 storage）', swAll.includes("cmd !== 'state.get'"));
  report('popup 仅在列表空白时聚焦输入框', /if \(!V\.rows\.length\)/.test(popjs) && /if \(focusDone \|\| !V\) return/.test(popjs));
  report('状态立即落盘（无延迟写）', !offAll.includes('persistPending'));

  // v1.2.1 架构检查：小键盘、浮层层级、关页面后的状态恢复
  const coreAll = fs.readFileSync(path.join(ROOT, 'shared/core.js'), 'utf8');
  report('小键盘数字 / 回车归一化', /Numpad\(\[0-9\]\)/.test(coreAll) && coreAll.includes("code === 'NumpadEnter' && e.key === 'Enter'"));
  report('输入框与行内编辑支持小键盘回车', /NumpadEnter/.test(csrc) && /NumpadEnter/.test(popjs));
  report('非输入焦点时数字键直接带入输入框', /els\.add\.value \+= e\.key/.test(csrc) && /addInput\.value \+= e\.key/.test(popjs));
  report('浮层宿主挂 documentElement 并设最高 z-index',
    csrc.includes('parent.appendChild(host)') && /host\.style\.cssText[^\n]*z-index:2147483647/.test(csrc));
  report('HUD / 面板默认右上角，可切右下角（避开顶部横幅）',
    /\.cdx-hud\{[^}]*top:10px/.test(csrc) && /\.cdx-panel\{[^}]*top:42px/.test(csrc) &&
    csrc.includes(':host(.cdx-bottom)') && csrc.includes('cdx-bottom'));
  report('SW 以 storage 为唯一真理源并直接派生视图',
    swAll.includes("importScripts('shared/core.js')") && swAll.includes('function loadState') && swAll.includes('deriveView'));
  report('hud-query 始终由 SW 从 storage 派生（无 offscreen 依赖）', swAll.includes("'hud-query'") && !swAll.includes('forwardToEngine'));
  report('offscreen 文档仍按需创建（音频/图标副作用所需）', swAll.includes('chrome.offscreen.createDocument'));
  report('offscreen 就绪信号可让 SW 放心发送副作用消息', offAll.includes("kind: 'worker-ready'"));
  report('storage 写入检查 lastError', /chrome\.runtime\.lastError/.test(offAll) || /chrome\.runtime\.lastError/.test(swAll));
  report('popup 轮询走 hud-query 兜底', /function fetchView/.test(popjs) && /kind: 'hud-query'/.test(popjs));
  // DCC 注册表覆盖：命令必须都能被 SW（applyCommand）或 offscreen（延后命令）或内核处理
  const dcc = fs.readFileSync(path.join(ROOT, 'debug/dcc.js'), 'utf8');
  const off = offAll;
  const sw = swAll;
  const cmds = [...dcc.matchAll(/cmd: '([^']+)'/g)].map(m => m[1]);
  const missing = cmds.filter(c => !off.includes("case '" + c + "'") && !sw.includes("'" + c + "'") && !coreAll.includes("case '" + c + "'"));
  report('DCC 命令全部有真实处理（' + cmds.length + ' 项，含内核）', missing.length === 0, missing.join(','));

  // v1.3.0 架构检查：新建不自动开始 / 超时正计时 / 最后使用选中 / 按键最高优先级
  const optHtml = fs.readFileSync(path.join(ROOT, 'options.html'), 'utf8');
  const optJs = fs.readFileSync(path.join(ROOT, 'options.js'), 'utf8');
  const popCss = fs.readFileSync(path.join(ROOT, 'popup.css'), 'utf8');
  const priority = fs.existsSync(path.join(ROOT, 'shared/priority.js'))
    ? fs.readFileSync(path.join(ROOT, 'shared/priority.js'), 'utf8') : '';
  const cs = (mf.content_scripts || []);
  report('版本号 = 1.3.4', mf.version === '1.3.4');
  report('内容脚本 document_start 最早注入',
    cs.length >= 1 && cs.every(c => c.run_at === 'document_start'));
  report('MAIN world 键盘守卫已声明且文件存在',
    cs.some(c => c.world === 'MAIN' && (c.js || []).includes('shared/priority.js')) && !!priority);
  report('MAIN world 守卫会屏蔽网页键盘监听',
    priority.includes('var proto = window.EventTarget && window.EventTarget.prototype') &&
    priority.includes('proto.addEventListener =') && priority.includes('if (active) return undefined'));
  report('两个世界用 postMessage 同步面板状态',
    priority.includes('cdx-priority-ready') && csrc.includes('priorityFlag(') && csrc.includes("tag: 'cdx-priority'"));
  report('按键在 window 捕获阶段且统一 consume',
    /window\.addEventListener\('keydown'/.test(csrc) && /}, true\);/.test(csrc) &&
    csrc.includes('function consume(e)') && csrc.includes('stopImmediatePropagation') &&
    (csrc.match(/consume\(e\)/g) || []).length >= 10);
  report('输入字符手动插入，不依赖事件到达 target',
    csrc.includes('function insertAtCursor') && csrc.includes('deleteAtCursor') &&
    csrc.includes('insertAtCursor(own, e.key)'));
  report('面板打开时只认 Shadow DOM 输入焦点（B 站搜索框不再吞键）',
    /panelOpen\) \{\s*[\s\S]*?shadow\.activeElement/.test(csrc));
  report('DOM 未就绪时重试建宿主（适配 document_start）',
    csrc.includes('function boot()') && csrc.includes("document.addEventListener('DOMContentLoaded', boot"));
  report('内核：新建只入库不自动开始',
    coreAll.includes("state: 'idle'") && /function addTimer[\s\S]{0,500}?新建 .*（未开始）/.test(coreAll));
  report('内核：停铃后从到点时刻起算超时正计时',
    coreAll.includes('overdueSince') && coreAll.includes('function stopRinging') &&
    coreAll.includes("t.overdueSince = t.countStart || t.endAt || now") &&
    coreAll.includes("(od ? '+' : '') + fmt"));
  report('内核：Tab 稳定顺序 + 最后使用选中',
    coreAll.includes('function stableTimers') && coreAll.includes('lastUsedId') &&
    coreAll.includes('S.selectedId = S.lastUsedId'));
  report('内核：barRank 到点项排最前（毫秒时间戳不污染排序）',
    coreAll.includes('(t.ringing ? -2e9 : -1e9)'));
  report('到点项红色样式：网页浮层 + 原生 popup + 图标',
    csrc.includes('.right.overdue') && csrc.includes('cdx-chip.overdue') &&
    popCss.includes('.right.overdue') && popCss.includes('.chip.overdue') &&
    offAll.includes('b.overdue'));
  report('悬浮窗位置可在选项页设置并落真实 prefs',
    optHtml.includes('id="hudPos"') && optJs.includes("cmd('hud.set'") &&
    coreAll.includes("case 'hud.set'") && csrc.includes('applyHudPos'));
  report('选项页说明已同步 v1.3.0 新规则',
    optHtml.includes('不会自动开始计时') && optHtml.includes('最后一次使用的那个计时器') &&
    optHtml.includes('超时正计时') && optHtml.includes('右上角') && optHtml.includes('主世界'));
  report('网页浮层（in-page 面板）不再含底部迷你胶囊条 barwrap',
    !csrc.includes('barwrap') && !csrc.includes('barlabel'));
  report('网页浮层（in-page 面板）不再含选项按钮（选项在原生 popup）',
    !csrc.includes(`data-act="opt"`));
  report('右侧悬浮窗在无运行中计时器时整体隐藏（updateHud 按 bar 显隐）',
    csrc.includes('function updateHud') && csrc.includes('hud.style.display'));
  report('SW 确保 offscreen 存在只用于副作用，且每次确认存活',
    swAll.includes('hasDocument') && swAll.includes('chrome.offscreen.createDocument'));
  report('测试套件覆盖 persistence 重架构使用场景',
    fs.readFileSync(path.join(ROOT, 'shared/selftest.js'), 'utf8').includes('批量新建 1~10 分钟') &&
    fs.readFileSync(path.join(ROOT, 'tests/engine.test.js'), 'utf8').includes('模拟「扩展重载」'));

  // v1.3.4 回归：呼出面板空白（listSig 缓存未随 DOM 清空失效）
  report('showPanel 先失效 listSig 再用 lastView 铺底',
    /function showPanel\(\)[\s\S]{0,1200}?listSig = null[\s\S]{0,600}?buildRows\(seed\)/.test(csrc) &&
    csrc.includes('const seed = (lastView && lastView.rows && lastView.rows.length)'));
  report('applyView 以 DOM 行数兜底强制重建',
    csrc.includes("querySelectorAll('.row').length") && csrc.includes('rowCount !== rows.length'));
  report('hidePanel 同步失效渲染缓存',
    /function hidePanel\(\)[\s\S]{0,400}?editingId = null; listSig = null;/.test(csrc));
  report('DCC 注册面板诊断/重绘命令',
    dcc.includes("id: 'panel.diag'") && dcc.includes("id: 'panel.rerender'") &&
    dcc.includes("local: 'panelDiag'") && dcc.includes("local: 'panelRerender'") &&
    dcc.includes("'panel.diag'") && dcc.includes("'panel.rerender'"));
  report('内容脚本实现 DCC 面板诊断/重绘且接真实 view',
    csrc.includes("m.kind === 'panel.diag'") && csrc.includes("m.kind === 'panel.rerender'") &&
    csrc.includes('applyView(lastView)') && csrc.includes('reply({ ok: true'));

  console.log('\n=== 4b. 面板渲染一致性（加载真实 content.js 函数） ===');
  {
    const slice = (src, a, b) => {
      const i = src.indexOf(a), j = src.indexOf(b, i);
      if (i < 0 || j < 0) throw new Error('源码定位失败：' + a);
      return src.slice(i, j);
    };
    const makeEl = tag => {
      const e = {
        tagName: String(tag || 'div').toUpperCase(), className: '', dataset: {}, textContent: '', style: {}, children: [],
        set innerHTML(v) { this.children = []; this._html = String(v); },
        get innerHTML() { return this._html || ''; },
        appendChild(c) { this.children.push(c); return c; },
        querySelector(sel) {
          if (sel === '.empty') return this.children.find(c => c.className === 'empty') || null;
          const m = /^\.row\[data-id="(\d+)"\]$/.exec(sel);
          if (m) return this.children.find(c => c.className === 'row' && String(c.dataset.id) === m[1]) || null;
          if (['.left', '.right', '.b-toggle'].indexOf(sel) >= 0) {
            this._parts = this._parts || {};
            if (!this._parts[sel]) this._parts[sel] = makeEl('div');
            return this._parts[sel];
          }
          return null;
        },
        querySelectorAll(sel) { return sel === '.row' ? this.children.filter(c => c.className === 'row') : []; }
      };
      const flags = new Set();
      e.classList = {
        toggle(c, on) { if (on === undefined) on = !flags.has(c); if (on) flags.add(c); else flags.delete(c); },
        contains(c) { return flags.has(c); }
      };
      return e;
    };
    const listEl = makeEl('div');
    const fnSrc = slice(csrc, 'function buildRows(rows)', 'function beginEdit(id)')
      + '\n' + slice(csrc, 'function applyView(v)', 'function query()')
      + '\n' + slice(csrc, 'function showPanel()', 'function hidePanel()');
    const ctx = vm.createContext({
      console: console, document: { createElement: makeEl },
      els: { list: listEl, hint: { textContent: '' }, add: {}, preview: {} },
      lastView: null, panelOpen: false, focusPending: false, editingId: null, listSig: null,
      ringPreset: 'urgent', armed: false, hudBar: null, panel: { style: {}, focus() {}, blur() {} },
      ensureHost: () => true, buildPanel: () => {}, priorityFlag: () => {},
      cmd: () => Promise.resolve({ view: null }), query: () => {},
      renderChips: () => {}, updateHud: () => {}, applyHudPos: () => {},
      startWebRing: () => {}, stopWebRing: () => {}, autoFocus: () => {}
    });
    vm.runInContext(fnSrc, ctx, { filename: 'content.js#render' });
    const run = expr => vm.runInContext(expr, ctx);
    const rowsOf = () => run("els.list.querySelectorAll('.row').length");
    const view = sel => JSON.stringify({
      rows: [1, 2, 3].map(id => ({ id: id, left: id + '分钟', right: '01:00', state: 'idle', selected: id === sel, ringing: false })),
      selectedId: sel, prefs: {}, bar: [], ringing: false, clock: {}
    });
    run('lastView = null; showPanel(); applyView(' + view(1) + ');');
    report('首次呼出渲染 3 行', rowsOf() === 3, '实际 ' + rowsOf());
    run('showPanel(); applyView(' + view(1) + ');');
    report('连续呼出（签名未变）仍 3 行', rowsOf() === 3, '实际 ' + rowsOf());
    run('applyView(' + view(1) + ');');
    report('300ms 轮询同签名仍 3 行', rowsOf() === 3, '实际 ' + rowsOf());
    run("els.list.innerHTML = ''; applyView(" + view(1) + ');');
    report('DOM 被清空后 applyView 自愈', rowsOf() === 3, '实际 ' + rowsOf());
    run('applyView(' + view(2) + ');');
    report('切换选中后 3 行且新选中项高亮', rowsOf() === 3 &&
      run("els.list.querySelector('.row[data-id=\"2\"]').classList.contains('sel')") === true);
    run("editingId = 2; els.list.innerHTML = ''; applyView(" + view(2) + ');');
    report('编辑态不强制重建（保住编辑框）', run('editingId') === 2 && rowsOf() === 0);
    run("editingId = null; applyView({rows: [], prefs: {}, bar: [], clock: {}});");
    report('空列表显示空提示且 0 行', rowsOf() === 0 && run("!!els.list.querySelector('.empty')") === true);
  }

  console.log('\n=== 5. 发布隔离 ===');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cdx-release-'));
  const build = cp.spawnSync(process.execPath, [path.join(ROOT, 'tools/build-release.js'), '--out', tmp], { encoding: 'utf8' });
  report('发布版构建成功', build.status === 0, build.status === 0 ? '' : (build.stderr || '').split('\n')[0]);
  if (build.status === 0) {
    const cfg = fs.readFileSync(path.join(tmp, 'config.js'), 'utf8');
    report('发布版 DEV_MODE = false', /CDX_DEV_MODE\s*=\s*false/.test(cfg));
    report('发布版不含 debug/', !fs.existsSync(path.join(tmp, 'debug')));
    report('发布版不含 tests/', !fs.existsSync(path.join(tmp, 'tests')));
    report('发布版不含 selftest.js', !fs.existsSync(path.join(tmp, 'shared/selftest.js')));
    const m = JSON.parse(fs.readFileSync(path.join(tmp, 'manifest.json'), 'utf8'));
    report('发布版 manifest 无调试引用', !JSON.stringify(m).includes('debug/'));
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('\n=== 6. Chrome 实机清单校验（可选） ===');
  if (process.env.CDX_VERIFY_CHROME === '1') {
    const vr = cp.spawnSync(process.execPath, [path.join(ROOT, 'tools/verify-chrome.js')], { encoding: 'utf8', timeout: 60000 });
    const out = String(vr.stdout || '').trim();
    if (out.startsWith('SKIP')) console.log(out);
    else report('Chrome --pack-extension 接受清单', vr.status === 0, out.replace(/\n/g, ' '));
  } else console.log('SKIP（设置 CDX_VERIFY_CHROME=1 启用本机 Chrome 实机校验）');

  console.log('\n=== 7. CDP 运行时验证（可选） ===');
  if (process.env.CDX_VERIFY_RUNTIME === '1') {
    const rr = cp.spawnSync(process.execPath, [path.join(ROOT, 'tools/verify-runtime.js')], { encoding: 'utf8', timeout: 120000 });
    const text = String(rr.stdout || '').trim();
    if (text.startsWith('SKIP')) console.log(text);
    else {
      console.log(text);
      if (rr.status !== 0) failures++;
    }
  } else console.log('SKIP（设置 CDX_VERIFY_RUNTIME=1 启用无头 Chrome + CDP 运行时验证）');

  console.log('\n=== 8. 真实浏览器端到端验证（可选） ===');
  if (process.env.CDX_VERIFY_E2E === '1') {
    const ee = cp.spawnSync(process.execPath, [path.join(ROOT, 'tests/e2e-panel.js')], { encoding: 'utf8', timeout: 180000 });
    console.log(String(ee.stdout || '').trim());
    if (ee.status !== 0) { failures++; console.log(String(ee.stderr || '').trim()); }
  } else console.log('SKIP（设置 CDX_VERIFY_E2E=1 启用真实 Chrome 面板渲染端到端验证）');

  console.log('\n=== 汇总：' + (failures === 0 ? '全部通过（内核 ' + res.total + ' + 引擎 ' + er.total + ' + 静态检查）' : failures + ' 项失败') + ' ===');
  process.exit(failures === 0 ? 0 : 1);
}
main().catch(e => { console.error(e); process.exit(1); });
