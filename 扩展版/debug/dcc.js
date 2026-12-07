/* 统一开发者控制台 DCC（仅开发版）
 * 全部命令注册到同一注册表，可搜索、按分类筛选、调用；命令经 cmd() 发送到 offscreen 真实引擎，
 * 不修改本地 UI 假状态。危险命令二次确认 + 自动快照 + 可恢复。
 */
'use strict';
(function () {
  const CATS = ['全部', '状态查看', '修改属性', '设置状态', '触发事件', '推进时间', '查依赖', '看结果', '重置场景', '测试'];
  const REG = [
    // 状态查看
    { id: 'state.get', cat: '状态查看', name: '查看完整状态', desc: '计时器、选中、时钟、参数、诊断', cmd: 'state.get', args: [] },
    { id: 'log.tail', cat: '状态查看', name: '最近事件', desc: '引擎事件流（含错误 / 警告）', cmd: 'log.tail', args: [{ k: 'count', label: '条数', def: '30' }] },
    { id: 'deps.check', cat: '查依赖', name: '检查依赖', desc: 'offscreen / storage / IndexedDB / 音频 / 引擎就绪 / 按需推进次数', cmd: 'deps.check', args: [] },
    { id: 'storage.inspect', cat: '查依赖', name: '检查本地存档', desc: '直接读 cdx_state_v1：计时器数量 / 状态 / 时钟，排查关页面后状态丢失', cmd: 'storage.inspect', args: [] },
    { id: 'icon.refresh', cat: '查依赖', name: '刷新工具栏图标', desc: '立即重绘扩展按钮区描边倒计时', cmd: 'icon.refresh', args: [] },
    // 修改属性
    { id: 'params.tickMs', cat: '修改属性', name: '设置 tick 周期', desc: '真实主循环间隔（≥50ms），立即重启循环', cmd: 'params.set', args: [{ k: 'key', label: 'key', def: 'tickMs', fixed: true }, { k: 'value', label: '毫秒', def: '200' }] },
    { id: 'params.ringVol', cat: '修改属性', name: '设置铃声音量倍率', desc: '作用于真实播放音量', cmd: 'params.set', args: [{ k: 'key', label: 'key', def: 'ringVol', fixed: true }, { k: 'value', label: '倍率', def: '1' }] },
    { id: 'params.barMax', cat: '修改属性', name: '设置展示位上限', desc: '0 = 不限制；影响工具栏图标绘制', cmd: 'params.set', args: [{ k: 'key', label: 'key', def: 'barMax', fixed: true }, { k: 'value', label: '个数', def: '0' }] },
    // 设置状态（危险）
    { id: 'state.setTimer', cat: '设置状态', name: '强制设置计时器字段', desc: '绕过正常规则直接改状态；先快照，可恢复', danger: true, cmd: 'state.setTimer', args: [{ k: 'id', label: 'id', def: '1' }, { k: 'patch', label: 'JSON', def: '{"state":"running","remaining":10}' }] },
    { id: 'state.setSelected', cat: '设置状态', name: '强制设置选中', desc: '直接改 selectedId', cmd: 'state.setSelected', args: [{ k: 'id', label: 'id', def: '1' }] },
    // 触发事件
    { id: 'timer.add', cat: '触发事件', name: '新建计时器', desc: '走真实新增逻辑（仅新建，不自动开始；要再执行「开始」）', cmd: 'timer.add', args: [{ k: 'value', label: '时长', def: '30' }] },
    { id: 'timer.toggle', cat: '触发事件', name: '开始 / 暂停', desc: '所选或指定 id', cmd: 'timer.toggle', args: [{ k: 'id', label: 'id', def: '1' }] },
    { id: 'timer.start', cat: '触发事件', name: '开始', desc: '真实开始（已运行则幂等）', cmd: 'timer.start', args: [{ k: 'id', label: 'id', def: '1' }] },
    { id: 'timer.pause', cat: '触发事件', name: '暂停', desc: '真实暂停', cmd: 'timer.pause', args: [{ k: 'id', label: 'id', def: '1' }] },
    { id: 'timer.stop', cat: '触发事件', name: '停止并回到初始', desc: '真实停止，退出展示位', cmd: 'timer.stop', args: [{ k: 'id', label: 'id', def: '1' }] },
    { id: 'timer.restart', cat: '触发事件', name: '重新计时', desc: '从初始值立刻重新开始', cmd: 'timer.restart', args: [{ k: 'id', label: 'id', def: '1' }] },
    { id: 'timer.edit', cat: '触发事件', name: '修改时长', desc: '走真实输入识别与编辑', cmd: 'timer.edit', args: [{ k: 'id', label: 'id', def: '1' }, { k: 'value', label: '时长', def: '200' }] },
    { id: 'timer.delete', cat: '触发事件', name: '删除计时器', desc: '真实删除并自动切换选中', cmd: 'timer.delete', args: [{ k: 'id', label: 'id', def: '1' }] },
    { id: 'ui.selectStep', cat: '触发事件', name: '切换选中', desc: 'dir=1 下一个 / -1 上一个', cmd: 'ui.selectStep', args: [{ k: 'dir', label: 'dir', def: '1' }] },
    { id: 'panel.autoSelect', cat: '触发事件', name: '模拟呼出面板自动选中', desc: '不弹面板，直接执行 autoSelect（运行选剩余最少 / 无运行选最后一次使用）', cmd: 'panel.open', args: [] },
    { id: 'alarm.dismiss', cat: '触发事件', name: 'Esc 两步停铃 / 重置', desc: '第 1 步停铃并进入红色超时正计时，第 2 步重置回初始值', cmd: 'alarm.dismiss', args: [{ k: 'keyCode', label: '按键', def: 'Escape' }] },
    { id: 'hud.top', cat: '修改属性', name: '悬浮窗设右上角', desc: '所有网页的常驻描边倒计时移到右上角（默认）', cmd: 'hud.set', args: [{ k: 'pos', label: 'pos', def: 'top-right', fixed: true }] },
    { id: 'hud.bottom', cat: '修改属性', name: '悬浮窗设右下角', desc: '顶部横幅遮挡时可切换；改动立即生效', cmd: 'hud.set', args: [{ k: 'pos', label: 'pos', def: 'bottom-right', fixed: true }] },
    { id: 'event.finish', cat: '触发事件', name: '强制到点', desc: '把指定计时器推到 0 并响铃', cmd: 'event.finish', args: [{ k: 'id', label: 'id', def: '1' }] },
    { id: 'event.ring', cat: '触发事件', name: '直接播放铃声', desc: '验证音频链路', cmd: 'event.ring', args: [] },
    { id: 'ring.preview', cat: '触发事件', name: '试听铃声', desc: '后台引擎播放 1.5 秒', cmd: 'ring.preview', args: [] },
    { id: 'ring.stop', cat: '触发事件', name: '停止铃声', desc: '停止后台播放', cmd: 'ring.stop', args: [] },
    { id: 'panel.openPopup', cat: '触发事件', name: '呼出 / 关闭扩展面板', desc: '走 SW 真实开关逻辑', local: 'openPanel', args: [] },
    { id: 'panel.diag', cat: '看结果', name: '诊断网页浮层渲染', desc: '只读：面板开关 / DOM 行数 / 缓存签名 / 一致性，定位「列表空白」', local: 'panelDiag', args: [] },
    { id: 'panel.rerender', cat: '触发事件', name: '用真实 view 重绘网页面板', desc: '走 content.js 真实 applyView；未开面板则先呼出，再用实时 view 覆盖', local: 'panelRerender', args: [] },
    // 推进时间
    { id: 'time.pause', cat: '推进时间', name: '暂停时钟', desc: '虚拟时间停止，计时器冻结', cmd: 'time.pause', args: [] },
    { id: 'time.resume', cat: '推进时间', name: '恢复时钟', desc: '从暂停处继续', cmd: 'time.resume', args: [] },
    { id: 'time.step', cat: '推进时间', name: '单步 / 指定周期推进', desc: 'seconds 可为负；真实影响倒计时与到点', cmd: 'time.step', args: [{ k: 'seconds', label: '秒', def: '1' }] },
    { id: 'time.setSpeed', cat: '推进时间', name: '调整速度', desc: '0.1 ~ 1000 倍速', cmd: 'time.setSpeed', args: [{ k: 'speed', label: '倍速', def: '2' }] },
    { id: 'time.reset', cat: '推进时间', name: '重置时钟', desc: '恢复 1 倍速真实时间', cmd: 'time.reset', args: [], danger: true },
    // 看结果
    { id: 'result.last', cat: '看结果', name: '查看最近执行结果', desc: '本控制台最后一次命令返回', local: 'last' },
    { id: 'result.view', cat: '看结果', name: '查看派生视图', desc: 'rows / bar / diagnostics 快照', local: 'view' },
    // 重置场景
    { id: 'state.snapshot', cat: '重置场景', name: '保存场景快照', desc: '记录当前完整状态，便于恢复', cmd: 'state.snapshot', args: [], local: 'snapshot' },
    { id: 'state.restore', cat: '重置场景', name: '恢复最近快照', desc: '回滚到上一次快照', danger: true, local: 'restore' },
    { id: 'scene.reset', cat: '重置场景', name: '重置全部场景', desc: '清空所有计时器与时钟（不可自动撤销，先快照）', danger: true, cmd: 'scene.reset', args: [] },
    { id: 'scene.demo', cat: '重置场景', name: '构造演示场景', desc: '运行中 + 未开始混合，验证排序', cmd: 'scene.demo', args: [] },
    { id: 'scene.corrupt', cat: '重置场景', name: '构造损坏数据', desc: '验证容错加载，不会崩溃', danger: true, cmd: 'scene.corrupt', args: [] },
    // 测试
    { id: 'test.run', cat: '测试', name: '运行完整测试套件', desc: '正常 / 边界 / 资源不足 / 依赖缺失 / 设备损坏 / 失败 / 多系统 / 恢复 / 重复执行 / 时间控制 / 排序', local: 'test' }
  ];

  let api = null, root = null, cat = '全部', q = '', lastResult = null, snapshots = [], confirmId = null, timer = null, panelDiag = null;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function init(container, a) {
    root = container; api = a;
    root.innerHTML = '';
    const head = el('div', 'dcc-head');
    head.appendChild(el('h2', '', '统一开发者控制台 DCC'));
    head.appendChild(el('span', 'dcc-cmd cat', '仅开发版 · 全部命令接真实引擎'));
    root.appendChild(head);
    const status = el('div', 'dcc-status'); status.id = 'dccStatus'; root.appendChild(status);
    const tabs = el('div', 'dcc-tabs'); tabs.id = 'dccTabs'; root.appendChild(tabs);
    const search = el('input', 'dcc-search'); search.type = 'text';
    search.placeholder = '搜索命令 / 说明 / 分类 / id …';
    search.addEventListener('input', () => { q = search.value.trim().toLowerCase(); renderCmds(); });
    root.appendChild(search);
    const grid = el('div', 'dcc-grid');
    const left = el('div', 'dcc-box'); left.id = 'dccCmds';
    const right = el('div', 'dcc-box'); right.id = 'dccDiag';
    grid.appendChild(left); grid.appendChild(right); root.appendChild(grid);
    renderTabs(); renderCmds(); renderDiag();
    if (timer) clearInterval(timer);
    timer = setInterval(renderDiag, 500);
  }
  function renderTabs() {
    const box = document.getElementById('dccTabs'); box.innerHTML = '';
    CATS.forEach(c => {
      const b = el('button', 'dcc-tab' + (cat === c ? ' on' : ''), c);
      b.type = 'button';
      b.addEventListener('click', () => { cat = c; renderTabs(); renderCmds(); });
      box.appendChild(b);
    });
  }
  function renderCmds() {
    const box = document.getElementById('dccCmds'); if (!box) return;
    box.innerHTML = '';
    box.appendChild(el('h3', '', '命令注册表（' + REG.length + ' 项）'));
    const list = REG.filter(r =>
      (cat === '全部' || r.cat === cat) &&
      (!q || (r.id + r.name + r.desc + r.cat).toLowerCase().indexOf(q) >= 0));
    if (!list.length) { box.appendChild(el('div', 'desc', '无匹配命令')); return; }
    list.forEach(r => {
      const row = el('div', 'dcc-cmd' + (r.danger ? ' danger' : ''));
      const meta = el('div', 'meta');
      meta.appendChild(el('div', 'name', (r.danger ? '⚠ ' : '') + r.name));
      meta.appendChild(el('div', 'desc', r.desc));
      meta.appendChild(el('div', 'cat', r.cat + ' · ' + r.id));
      row.appendChild(meta);
      const ctrl = el('div');
      const inputs = [];
      (r.args || []).forEach(a => {
        const i = el('input'); i.type = 'text'; i.value = a.def; i.title = a.k + (a.fixed ? '（固定）' : '');
        i.placeholder = a.label; i.dataset.k = a.k;
        if (a.fixed) i.readOnly = true;
        inputs.push(i); ctrl.appendChild(i);
      });
      const btn = el('button', '', r.danger ? '设置…' : '执行'); btn.type = 'button';
      btn.addEventListener('click', () => {
        let a;
        try { a = collectArgs(r, inputs); } catch (e) { record(r.id + ' 参数错误：' + e.message, 'err'); return; }
        if (r.danger && confirmId !== r.id) {
          confirmId = r.id; renderCmds(); return;
        }
        confirmId = null;
        run(r, a);
      });
      ctrl.appendChild(btn);
      row.appendChild(ctrl);
      box.appendChild(row);
      if (r.danger && confirmId === r.id) {
        const cf = el('div', 'dcc-cmd danger');
        cf.appendChild(el('div', 'name', '⚠ 此操作可能导致重大状态变化！将自动保存快照，确认后执行。'));
        const yes = el('button', '', '确认执行'); yes.type = 'button';
        yes.addEventListener('click', () => {
          let a;
          try { a = collectArgs(r, inputs); } catch (e) { record(r.id + ' 参数错误：' + e.message, 'err'); return; }
          confirmId = null; run(r, a);
        });
        const no = el('button', '', '取消'); no.type = 'button';
        no.addEventListener('click', () => { confirmId = null; renderCmds(); });
        cf.appendChild(yes); cf.appendChild(no);
        box.appendChild(cf);
      }
    });
  }
  function collectArgs(r, inputs) {
    const a = {};
    inputs.forEach(i => {
      let v = i.value;
      if (i.dataset.k === 'patch') { try { v = JSON.parse(v); } catch (e) { throw new Error('patch 不是合法 JSON'); } }
      else if (['id', 'dir', 'seconds', 'count', 'speed', 'value'].includes(i.dataset.k) && v !== '' && !isNaN(Number(v))) v = Number(v);
      a[i.dataset.k] = v;
    });
    return a;
  }
  function record(text, kind) {
    lastResult = { text: text, kind: kind || 'ok', t: new Date().toLocaleTimeString() };
    renderDiag();
  }
  // 从选项页找到最近访问的普通网页标签页：chrome:// 与扩展页没有内容脚本。
  async function inPage(kind) {
    let tabs = [];
    try { tabs = await new Promise(res => chrome.tabs.query({}, r => res(r || []))); }
    catch (e) { return { ok: false, error: '读取标签页失败：' + e.message }; }
    const usable = tabs.filter(t => t.id != null && t.url && !/^(chrome:|chrome-extension:|about:|edge:)/.test(t.url));
    if (!usable.length) return { ok: false, error: '没有可注入的网页标签页（chrome:// 等页面不支持）' };
    usable.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
    const tab = usable.find(t => t.active) || usable[0];
    try {
      return await new Promise(res => chrome.tabs.sendMessage(tab.id, { tag: 'cdx', kind: kind }, r => {
        void chrome.runtime.lastError;
        res(r || { ok: false, error: '内容脚本无响应' });
      }));
    } catch (e) { return { ok: false, error: '内容脚本无响应：' + e.message }; }
  }
  async function run(r, args) {
    try {
      if (r.danger && r.local !== 'restore') {   // 恢复命令不能把当前状态当新快照，否则会恢复成自己
        const snap = await api.cmd('state.snapshot');
        if (snap && snap.snapshot) snapshots.push(snap.snapshot);
      }
      if (r.local === 'last') { record(lastResult ? JSON.stringify(lastResult) : '尚无执行结果', 'ok'); return; }
      if (r.local === 'view') { record(JSON.stringify(summary(api.getView()), null, 2), 'ok'); return; }
      if (r.local === 'snapshot') { const s = await api.cmd('state.snapshot'); if (s.snapshot) snapshots.push(s.snapshot); record('已保存快照 #' + snapshots.length, 'ok'); return; }
      if (r.local === 'restore') {
        if (!snapshots.length) { record('无快照可恢复', 'err'); return; }
        const res = await api.cmd('state.restore', { snapshot: snapshots[snapshots.length - 1] });
        record('已恢复快照 #' + snapshots.length + ' / ok=' + res.ok, res.ok ? 'ok' : 'err'); return;
      }
      if (r.local === 'openPanel') {
        chrome.runtime.sendMessage({ tag: 'cdx', kind: 'request-open-panel' }, res => {
          record('面板开关指令已发送 / ok=' + !!(res && res.ok), 'ok');
        });
        return;
      }
      if (r.local === 'panelDiag' || r.local === 'panelRerender') {
        const d = await inPage(r.local === 'panelDiag' ? 'panel.diag' : 'panel.rerender');
        if (r.local === 'panelDiag') panelDiag = d;
        record((r.local === 'panelDiag' ? '网页浮层诊断' : '真实 view 重绘') + '：\n' + JSON.stringify(d, null, 2),
          d.ok ? 'ok' : 'err');
        return;
      }
      if (r.local === 'test') {
        const local = self.CDXSelfTest ? self.CDXSelfTest.run(api.Core) : { total: 0, passed: 0, failed: 1, cases: [] };
        const remote = await api.cmd('test.run');
        const rr = remote && remote.result ? remote.result : { total: 0, passed: 0, failed: 1, cases: [] };
        const bad = local.cases.filter(c => !c.ok).concat(rr.cases.filter(c => !c.ok));
        record('页面内核：' + local.passed + '/' + local.total + '；后台引擎：' + rr.passed + '/' + rr.total +
          '\n合计失败：' + bad.length + (bad.length ? '\n' + bad.map(c => '  ✗ [' + c.group + '] ' + c.name + ' → ' + c.err).join('\n') : ''),
          bad.length ? 'err' : 'ok');
        return;
      }
      const res = await api.cmd(r.cmd, args);
      record(r.id + ' → ok=' + !!res.ok + '\n' + JSON.stringify(compact(res), null, 2), res.ok ? 'ok' : 'err');
      renderCmds();
    } catch (e) { record(r.id + ' 执行异常：' + e.message, 'err'); }
  }
  function compact(res) {
    if (!res) return null;
    const o = { ok: res.ok };
    if (res.deps) o.deps = res.deps;
    if (res.storage) o.storage = res.storage;
    if (res.result) o.result = { total: res.result.total, passed: res.result.passed, failed: res.result.failed };
    if (res.log) o.logCount = res.log.length;
    if (res.view) o.view = summary(res.view);
    if (res.error) o.error = res.error;
    return o;
  }
  function summary(v) {
    if (!v) return null;
    return {
      now: Math.round(v.now), selectedId: v.selectedId, lastUsedId: v.lastUsedId,
      ringing: v.ringing, pendingResetId: v.pendingResetId,
      clock: { paused: v.clock && v.clock.paused, speed: v.clock && v.clock.speed },
      rows: (v.rows || []).map(r => ({ id: r.id, left: r.left, right: r.right, state: r.state,
        sel: r.selected, bar: r.inBar, overdue: r.overdue })),
      bar: (v.bar || []).map(b => b.text), diagnostics: v.diagnostics, deps: v.deps && { ok: v.deps.ok, errors: v.deps.errors }
    };
  }

  function renderDiag() {
    const box = document.getElementById('dccDiag'); if (!box) return;
    const v = api.getView();
    const st = document.getElementById('dccStatus');
    if (st) {
      const d = v ? v.diagnostics : {};
      st.innerHTML = '';
      [['计时器', d.timers != null ? d.timers : '–'], ['运行中', d.running != null ? d.running : '–'],
       ['响铃', d.ringing != null ? d.ringing : '–'],
       ['时钟', v ? (v.clock.paused ? '暂停' : v.clock.speed + 'x') : '–']].forEach(p => {
        const c = el('div'); c.appendChild(el('b', '', String(p[1]))); c.appendChild(document.createTextNode(p[0])); st.appendChild(c);
      });
    }
    box.innerHTML = '';
    box.appendChild(el('h3', '', '诊断信息'));
    const pre = el('div', 'dcc-log');
    if (!v) pre.textContent = '状态未就绪：offscreen 引擎可能未启动（检查依赖）';
    else {
      const d = v.diagnostics, dep = v.deps || {};
      pre.textContent =
        '当前状态：' + (d.ok ? '正常' : '异常') + ' | 计时器 ' + d.timers + ' | 运行中 ' + d.running + ' | 响铃 ' + d.ringing + '\n' +
        '选中：#' + (d.selected == null ? '无' : d.selected) + ' | 待重置：#' + (d.pendingReset == null ? '无' : d.pendingReset) + '\n' +
        '时钟：' + (d.clockPaused ? '已暂停' : '运行中') + ' / ' + d.clockSpeed + 'x | 虚拟时间 ' + d.now + '\n' +
        '依赖：offscreen=' + dep.offscreen + ' storage=' + dep.storage + ' IndexedDB=' + dep.indexedDB +
        ' audioCtx=' + dep.audioContext + ' customAudio=' + dep.customAudio + ' action=' + dep.action + '\n' +
        '缺少资源：' + (d.missing.length ? d.missing.join('、') : '无') + '\n' +
        '错误 / 警告：' + ((dep.errors || []).length ? dep.errors.join(' | ') : '无') + '\n' +
        '网页浮层：' + (panelDiag ? (panelDiag.ok === false ? '不可诊断（' + panelDiag.error + '）'
          : (panelDiag.consistent ? '正常（DOM ' + panelDiag.rowCount + ' / view ' + panelDiag.viewRows + ' 行）'
            : '不一致（DOM ' + panelDiag.rowCount + ' / view ' + panelDiag.viewRows + ' 行，面板' + (panelDiag.panelOpen ? '已开' : '未开') + '）'))
          : '未诊断（执行「诊断网页浮层渲染」）');
    }
    box.appendChild(pre);

    box.appendChild(el('h3', '', '最近事件（引擎日志）'));
    const log = el('div', 'dcc-log');
    (v ? v.log : []).slice(-14).reverse().forEach(x => {
      const line = el('div', (x.type === 'error' || x.type === 'warn' ? 'err' : ''), '[' + x.type + '] ' + x.msg);
      log.appendChild(line);
    });
    if (!(v && v.log.length)) log.appendChild(el('div', '', '（无事件）'));
    box.appendChild(log);

    box.appendChild(el('h3', '', '最近执行结果'));
    const out = el('div', 'dcc-log ' + (lastResult ? lastResult.kind : ''));
    out.textContent = lastResult ? lastResult.t + '  ' + lastResult.text : '（尚无执行结果）';
    box.appendChild(out);

    box.appendChild(el('h3', '', '恢复方案'));
    const rec = el('div', 'dcc-log');
    rec.textContent = '已保存快照：' + snapshots.length + ' 个。危险命令执行前自动快照；「恢复最近快照」可回滚。';
    box.appendChild(rec);
  }

  window.CDXDCC = { init: init, registry: REG, categories: CATS };
})();
