/* CDXSelfTest —— 共用测试套件：Node (tests/run-node.js) 与浏览器内 DCC 均调用同一份断言 */
(function (root) {
  'use strict';
  function run(Core) {
    var cases = [];
    function check(group, name, fn) {
      try { fn(); cases.push({ group: group, name: name, ok: true }); }
      catch (e) { cases.push({ group: group, name: name, ok: false, err: String(e && e.message || e) }); }
    }
    function eq(a, b, msg) {
      if (a !== b) throw new Error((msg || '') + ' 期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a));
    }
    function ok(v, msg) { if (!v) throw new Error(msg || '断言失败'); }
    var R = 1000000;
    function mk() { return Core.createState(R); }
    function now(S) { return Core.clockNow(S.clock, R); }
    function adv(S, sec) { S.clock = Core.stepClock(S.clock, sec, R); return now(S); }
    function ids(v) { return v.map(function (t) { return t.id; }); }
    // v1.3.0：新建只入库、不自动开始。旧用例里需要「已开始」的场景统一走 addRun。
    function addIdle(S, str) { return Core.addTimer(S, str, now(S)); }
    function addRun(S, str) { var t = addIdle(S, str); Core.startTimer(S, t.id, now(S)); return t; }
    function rowOf(v, id) { return v.rows.find(function (r) { return r.id === id; }); }

    // ---- 1 正常：输入识别 ----
    check('正常', '纯数字：30 → 30秒', function () { eq(Core.parseInput('30'), 30); });
    check('正常', '纯数字：200 → 2分钟(120秒)', function () { eq(Core.parseInput('200'), 120); });
    check('正常', '纯数字：10300 → 1小时3分钟(3780秒)', function () { eq(Core.parseInput('10300'), 3780); });
    check('正常', '纯数字：12030 → 1:20:30', function () { eq(Core.parseInput('12030'), 4830); });
    check('正常', '冒号格式 1:20:30', function () { eq(Core.parseInput('1:20:30'), 4830); });
    check('正常', '单位格式 90s / 5m / 2h', function () {
      eq(Core.parseInput('90s'), 90); eq(Core.parseInput('5m'), 300); eq(Core.parseInput('2h'), 7200);
    });
    check('正常', '中文时长 1小时30分钟30秒', function () {
      eq(Core.durName(5430), '1小时30分钟30秒'); eq(Core.durName(3780), '1小时3分钟');
      eq(Core.durName(60), '1分钟'); eq(Core.durName(1), '1秒');
    });
    check('正常', '右列阿拉伯数字 1:30:30 / 2:00', function () {
      eq(Core.fmt(5430), '1:30:30'); eq(Core.fmt(120), '2:00');
    });
    check('正常', '快捷键签名 Shift+C', function () {
      var sig = Core.keySig({ code: 'KeyC', shiftKey: true, ctrlKey: false, altKey: false, metaKey: false });
      eq(sig, 'Shift+KeyC'); eq(Core.fmtSig(sig), 'Shift+C');
    });
    check('正常', '小键盘数字 / 回车归一化；NumLock 关闭时不冒充数字', function () {
      eq(Core.keySig({ code: 'Numpad1', key: '1' }), 'Digit1');
      eq(Core.keySig({ code: 'Numpad0', key: '0' }), 'Digit0');
      eq(Core.keySig({ code: 'Numpad9', key: '9', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }), 'Ctrl+Digit9');
      eq(Core.keySig({ code: 'NumpadEnter', key: 'Enter' }), 'Enter');
      eq(Core.keySig({ code: 'Numpad1', key: 'End' }), 'Numpad1', 'NumLock 关闭时应保持独立键位');
      eq(Core.fmtSig('Digit1'), '1'); eq(Core.fmtSig('NumpadDecimal'), '小键盘 .');
    });
    check('正常', '新建只入库：不自动开始、不进展示位', function () {
      var S = mk(), t = addIdle(S, '200');
      ok(t, '未创建'); eq(t.state, 'idle'); eq(t.remaining, 120); eq(t.endAt, 0);
      eq(S.selectedId, t.id); eq(S.lastUsedId, t.id);
      eq(Core.derive(S, now(S)).bar.length, 0, '未开始不应出现在悬浮展示位');
      eq(Core.derive(S, now(S)).rows[0].left, '2分钟');
      eq(Core.derive(S, now(S)).rows[0].right, '2:00');
    });
    check('正常', '开始 / 暂停 / 停止 / 重新计时', function () {
      var S = mk(), t = addIdle(S, '60');
      eq(t.state, 'idle');
      ok(Core.startTimer(S, t.id, now(S))); eq(Core.findTimer(S, t.id).state, 'running');
      var n = adv(S, 10);
      ok(Core.toggleTimer(S, t.id, n) === true); eq(Core.findTimer(S, t.id).state, 'paused');
      eq(Core.remainingOf(Core.findTimer(S, t.id), n), 50);
      ok(Core.toggleTimer(S, t.id, n) === true); eq(Core.findTimer(S, t.id).state, 'running');
      Core.stopTimer(S, t.id, n); eq(Core.findTimer(S, t.id).state, 'idle');
      eq(Core.findTimer(S, t.id).remaining, 60);
      Core.restartTimer(S, t.id, n); eq(Core.findTimer(S, t.id).state, 'running');
    });

    // ---- 2 边界 ----
    check('边界', '空 / 非法 / 0 / 负数 → null', function () {
      eq(Core.parseInput(''), null); eq(Core.parseInput('abc'), null);
      eq(Core.parseInput('0'), null); eq(Core.parseInput('-5'), null);
    });
    check('边界', '分秒越界回退为总秒数', function () { eq(Core.parseInput('9999'), 9999); });
    check('边界', '60秒 / 59秒 / 3600秒 格式化', function () {
      eq(Core.fmt(60), '1:00'); eq(Core.fmt(59), '0:59'); eq(Core.fmt(3600), '1:00:00');
    });
    check('边界', '空列表：排序 / 自动选中 / 视图不报错', function () {
      var S = mk(), v = Core.derive(S, now(S));
      eq(v.rows.length, 0); eq(v.bar.length, 0); eq(v.selectedId, null);
      eq(Core.autoSelect(S, now(S)), null); eq(Core.selectStep(S, 1, now(S)), null);
      ok(v.diagnostics.missing.indexOf('无计时器') >= 0, '诊断未报告缺少计时器');
    });
    check('边界', '单计时器切换选中仍是自己', function () {
      var S = mk(), t = addIdle(S, '60');
      eq(Core.selectStep(S, 1, now(S)), t.id);
    });
    check('边界', '修改时长为超大值不溢出', function () {
      var S = mk(), t = addIdle(S, '60');
      ok(Core.editTimer(S, t.id, '2h', now(S))); eq(Core.findTimer(S, t.id).duration, 7200);
    });

    // ---- 3 资源不足 ----
    check('资源不足', '自定义铃声文件缺失时回退 urgent', function () {
      var p = Core.sanitizePrefs({ ring: { preset: 'custom', hasCustom: false } });
      eq(p.ring.preset, 'urgent');
    });
    check('资源不足', '未知铃声回退 urgent', function () {
      eq(Core.sanitizePrefs({ ring: { preset: 'nope' } }).ring.preset, 'urgent');
    });
    check('资源不足', '无运行计时器时诊断给出缺项', function () {
      var S = mk(); addIdle(S, '60'); Core.stopTimer(S, 1, now(S));
      var d = Core.derive(S, now(S)).diagnostics;
      ok(d.missing.indexOf('无运行中的计时器') >= 0);
    });

    // ---- 4 依赖缺失 ----
    check('依赖缺失', '默认配置含全部功能键 + 新增呼出键', function () {
      var k = Core.defaultPrefs().keys;
      eq(k.openPanel, 'Shift+KeyC'); eq(k.next, 'Tab'); eq(k.prev, 'Backquote');
      eq(k.toggle, 'Space'); eq(k.reset, 'Escape'); eq(k.del, 'Delete');
      eq(k.focus, 'KeyN'); eq(k.edit, 'F2'); eq(k.retry, 'KeyR'); eq(k.stop, 'Escape');
      eq(Core.KEY_ITEMS.length, 10);
    });
    check('依赖缺失', '快捷键配置缺项自动补默认值', function () {
      var p = Core.sanitizePrefs({ keys: { next: 'ArrowDown' } });
      eq(p.keys.next, 'ArrowDown'); eq(p.keys.openPanel, 'Shift+KeyC');
    });
    check('依赖缺失', '损坏的 prefs 输入返回可用默认值', function () {
      eq(Core.sanitizePrefs(null).ring.preset, 'urgent');
      eq(Core.sanitizePrefs('bad').keys.toggle, 'Space');
    });
    check('依赖缺失', '悬浮窗位置默认右上角，非法值回退', function () {
      eq(Core.defaultPrefs().hudPos, 'top-right');
      eq(Core.sanitizePrefs({ hudPos: 'bottom-right' }).hudPos, 'bottom-right');
      eq(Core.sanitizePrefs({ hudPos: 'left' }).hudPos, 'top-right');
    });
    check('依赖缺失', '全部 8 个预设铃声 + 静音齐备', function () {
      eq(Object.keys(Core.RINGTONES).length, 8);
      ok(Core.RINGTONES.none.events.length === 0);
    });
    check('依赖缺失', 'v1.3.0 新增 API 齐备', function () {
      ok(typeof Core.isOverdue === 'function');
      ok(typeof Core.stopRinging === 'function');
      ok(typeof Core.stableTimers === 'function');
    });

    // ---- 5 设备损坏 ----
    check('设备损坏', '存储为空 / 非对象 → 干净初始状态', function () {
      var a = Core.sanitizeState(null, R), b = Core.sanitizeState('bad', R);
      eq(a.timers.length, 0); eq(b.timers.length, 0); eq(a.clock.speed, 1);
    });
    check('设备损坏', '计时器缺字段 / 非法时长 / 非法状态被修复', function () {
      var S = Core.sanitizeState({ timers: [
        { id: 1, duration: 60, state: '???', remaining: -9 },
        { id: 2, duration: 0, state: 'running' },
        { id: 3, duration: 'x' },
        { id: 4, duration: 90, state: 'running', endAt: R + 90000 }
      ], seq: 9 }, R);
      eq(S.timers.length, 2);
      eq(S.timers[0].state, 'idle'); ok(S.timers[0].remaining >= 0);
      eq(S.seq, 9);
    });
    check('设备损坏', '时钟字段不全时回退真实时间', function () {
      var S = Core.sanitizeState({ clock: { paused: true } }, R);
      ok(Number.isFinite(Core.clockNow(S.clock, R)));
    });
    check('设备损坏', 'overdueSince / lastUsedId / ringing 跨恢复保持', function () {
      var S = mk(); addIdle(S, '30'); addIdle(S, '90');
      Core.startTimer(S, 1, now(S));
      var n = adv(S, 31); Core.tick(S, n);
      Core.dismissEsc(S, n);                       // 停铃 → 正计时
      var S2 = Core.sanitizeState(JSON.parse(JSON.stringify(S)), R);
      eq(S2.timers[0].state, 'finished'); eq(S2.timers[0].overdueSince, R + 30000);
      eq(S2.lastUsedId, 1); eq(S2.pendingResetId, 1);
      ok(Core.isOverdue(Core.findTimer(S2, 1)), '恢复后仍应处于超时正计时');
    });

    // ---- 6 失败路径 ----
    check('失败路径', '非法编辑输入不改动计时器', function () {
      var S = mk(), t = addIdle(S, '60');
      eq(Core.editTimer(S, t.id, 'abc', now(S)), false);
      eq(Core.findTimer(S, t.id).duration, 60);
    });
    check('失败路径', '对不存在 id 操作不抛错', function () {
      var S = mk();
      eq(Core.startTimer(S, 99, now(S)), false); eq(Core.stopTimer(S, 99, now(S)), false);
      eq(Core.deleteTimer(S, 99, now(S)), false); eq(Core.editTimer(S, 99, '60', now(S)), false);
    });
    check('失败路径', '暂停非运行计时器不生效', function () {
      var S = mk(), t = addIdle(S, '60'); Core.stopTimer(S, t.id, now(S));
      eq(Core.pauseTimer(S, t.id, now(S)), false);
    });

    // ---- 7 多系统影响 ----
    check('多系统影响', '删除正在响铃的计时器：铃声/展示位/选中同步', function () {
      var S = mk(); addRun(S, '60'); addRun(S, '90');
      var n = adv(S, 70), fired = Core.tick(S, n);
      eq(fired.length, 1); eq(Core.derive(S, n).ringing, true);
      Core.deleteTimer(S, 1, n);
      var v = Core.derive(S, n);
      eq(v.ringing, false); eq(v.rows.length, 1);
      ok(v.bar.every(function (b) { return b.id !== 1; }));
      eq(v.selectedId, 2);
    });
    check('多系统影响', '到点后仍在展示位显示 0:00（响铃中）', function () {
      var S = mk(); addRun(S, '30');
      var n = adv(S, 31); Core.tick(S, n);
      var v = Core.derive(S, n);
      eq(v.bar.length, 1); eq(v.bar[0].text, '0:00'); eq(v.bar[0].ringing, true);
    });
    check('多系统影响', '停止后退出展示位，运行中的排在未开始之前', function () {
      var S = mk(); addRun(S, '30'); addRun(S, '90');
      var n = now(S);
      eq(Core.barTimers(S, n).length, 2);
      Core.stopTimer(S, 1, n);
      var v = Core.derive(S, n);
      eq(v.bar.length, 1); eq(v.bar[0].id, 2);
      eq(v.rows[0].id, 2, '已开始的排最上'); eq(v.rows[1].id, 1);
    });
    check('多系统影响', 'ESC 两步：停铃 → 正计时 → 回到初始值（不删除）', function () {
      var S = mk(); addRun(S, '60');
      var n = adv(S, 61); Core.tick(S, n);
      var a = Core.dismissEsc(S, n);
      eq(a.step, 1); eq(Core.derive(S, n).ringing, false);
      eq(Core.derive(S, n).bar.length, 1, '停铃后应仍在展示位');
      var b = Core.dismissEsc(S, n);
      eq(b.step, 2); eq(S.timers.length, 1, '计时器不应被删除');
      eq(S.timers[0].state, 'idle'); eq(S.timers[0].remaining, 60);
      eq(Core.derive(S, n).bar.length, 0, '按掉后不应再出现在展示位');
      eq(Core.derive(S, n).rows[0].left, '1分钟');
    });
    check('多系统影响', '响铃时按非 Esc 键只停铃，不重置', function () {
      var S = mk(); addRun(S, '60');
      var n = adv(S, 61); Core.tick(S, n);
      eq(Core.dismissAny(S, n, 'KeyX').step, 1);
      eq(S.timers[0].state, 'finished');
      eq(Core.dismissAny(S, n, 'Escape').step, 2);
      eq(S.timers[0].state, 'idle');
    });
    check('多系统影响', '多个响铃：先重置最早到点的，再把待重置交给下一个', function () {
      var S = mk(); addRun(S, '30'); addRun(S, '31');
      var n = adv(S, 32); Core.tick(S, n);
      eq(Core.dismissEsc(S, n).id, 1);
      eq(Core.findTimer(S, 1).state, 'finished', '第 1 步不重置');
      eq(Core.dismissEsc(S, n).id, 1);
      eq(Core.findTimer(S, 1).state, 'idle');
      eq(S.pendingResetId, 2, '另一个超时项应接棒，不能永远停在红色 +M:SS');
      eq(Core.dismissEsc(S, n).id, 2);
      eq(Core.findTimer(S, 2).state, 'idle');
    });

    // ---- 7b 闹钟语义（用户实机反馈：输入框 Esc 不得误伤运行计时器） ----
    check('闹钟语义', '正在运行时按 Esc 绝不误停计时器', function () {
      var S = mk(); addRun(S, '60');
      var n = adv(S, 10), before = Core.findTimer(S, 1).endAt, sel = S.selectedId;
      eq(Core.dismissEsc(S, n).step, 0);
      eq(S.timers[0].state, 'running');
      eq(Core.findTimer(S, 1).endAt, before, '截止时间戳不能被改动');
      eq(S.selectedId, sel); eq(S.pendingResetId, null);
      eq(Core.derive(S, n).bar.length, 1, '运行中的计时器仍在展示位');
    });
    check('闹钟语义', '未响铃时任意键不改变运行状态', function () {
      var S = mk(); addRun(S, '30');
      var n = adv(S, 5);
      eq(Core.dismissAny(S, n, 'KeyX').step, 0);
      eq(S.timers[0].state, 'running');
    });
    check('闹钟语义', '停铃后选中被切走，再按 Esc 不重置；重新选中才重置', function () {
      var S = mk(); addRun(S, '30'); addRun(S, '90');
      var n = adv(S, 31); Core.tick(S, n);
      eq(Core.dismissEsc(S, n).step, 1);
      eq(S.selectedId, 1, '停铃即选中到点计时器');
      S.selectedId = 2;
      eq(Core.dismissEsc(S, n).step, 0);
      eq(Core.findTimer(S, 1).state, 'finished', '到点项保持原状，未被重置');
      eq(S.pendingResetId, 1);
      S.selectedId = 1;
      eq(Core.dismissEsc(S, n).step, 2, '重新选中后才重置');
    });

    // ---- 7c v1.3.0 用户完整使用场景 ----
    check('使用场景', '批量新建 1~10 分钟全部 idle，按设定时长升序', function () {
      var S = mk();
      for (var i = 1; i <= 10; i++) addIdle(S, String(i * 100));
      eq(S.timers.length, 10);
      ok(S.timers.every(function (t) { return t.state === 'idle'; }), '新建不能自动开始');
      var v = Core.derive(S, now(S));
      eq(v.bar.length, 0, '没有开始计时的，展示位为空');
      eq(ids(Core.sortedTimers(S, now(S))).join(','), '1,2,3,4,5,6,7,8,9,10');
      eq(S.lastUsedId, 10);
    });
    check('使用场景', 'Tab 稳定遍历：启动 6 分钟后继续 Tab 仍到 7 分钟', function () {
      var S = mk();
      for (var i = 1; i <= 10; i++) addIdle(S, String(i * 100));
      S.selectedId = null;
      var seq = [];
      for (var j = 0; j < 10; j++) seq.push(Core.selectStep(S, 1, now(S)));
      eq(seq.join(','), '1,2,3,4,5,6,7,8,9,10');
      S.selectedId = 5;
      eq(Core.selectStep(S, 1, now(S)), 6);
      eq(Core.toggleTimer(S, 6, now(S)), true, '空格开始 6 分钟');
      eq(Core.selectStep(S, 1, now(S)), 7, '列表重排后 Tab 仍应到 7 分钟');
      eq(Core.toggleTimer(S, 7, now(S)), true, '空格开始 7 分钟');
      eq(S.lastUsedId, 7, '最后一次使用的是 7 分钟');
      var v = Core.derive(S, now(S));
      eq(v.bar.length, 2, '右上角应有两个描边倒计时');
      eq(v.bar.map(function (b) { return b.text; }).join(','), '6:00,7:00');
    });
    check('使用场景', '6 分钟到点响铃 0:00，并排在两个胶囊最前', function () {
      var S = mk(); addRun(S, '600'); addRun(S, '700');
      var n = adv(S, 361); Core.tick(S, n);
      var v = Core.derive(S, n);
      eq(v.ringing, true); eq(v.bar[0].id, 1, '到点项必须排最前（barRank 回归）');
      eq(v.bar[0].text, '0:00'); eq(v.bar[0].overdue, false, '响铃中还不算正计时');
      eq(v.bar.length, 2, '7 分钟仍在展示位');
    });
    check('使用场景', '第 1 次 Esc：停铃并转为红色 +M:SS 超时正计时', function () {
      var S = mk(); addRun(S, '600'); addRun(S, '700');      // 600 = 6 分钟，700 = 7 分钟
      var n = adv(S, 360); Core.tick(S, n);
      var a = Core.dismissEsc(S, n);
      var v = Core.derive(S, n);
      eq(a.step, 1); eq(v.ringing, false);
      eq(v.pendingResetId, 1); eq(v.selectedId, 1);
      eq(v.bar[0].text, '+0:00'); eq(v.bar[0].overdue, true);
      eq(rowOf(v, 1).right, '+0:00'); eq(rowOf(v, 1).overdue, true);
      eq(v.diagnostics.overdue, 1);
    });
    check('使用场景', '正计时持续一秒一秒增长（+0:05、+0:06）', function () {
      var S = mk(); addRun(S, '600');                        // 6 分钟 = 360 秒
      var n = adv(S, 360); Core.tick(S, n); Core.dismissEsc(S, n);
      eq(Core.derive(S, adv(S, 5)).bar[0].text, '+0:05');
      eq(Core.derive(S, adv(S, 1)).bar[0].text, '+0:06');
    });
    check('使用场景', '外出回来才停铃：从原始到点时刻算，直接显示 +2:00', function () {
      var S = mk(); addRun(S, '600');                        // 6 分钟 = 360 秒
      var n = adv(S, 360); Core.tick(S, n);
      var later = adv(S, 120);                    // 铃响了 2 分钟才回来按 Esc
      Core.dismissEsc(S, later);
      var v = Core.derive(S, later);
      eq(v.bar[0].text, '+2:00'); eq(v.rows[0].right, '+2:00');
      eq(Core.findTimer(S, 1).overdueSince, R + 360000);
    });
    check('使用场景', '第 2 次 Esc：变回未开始的 6 分钟并退出悬浮窗', function () {
      var S = mk(); addRun(S, '600'); addRun(S, '700');
      var n = adv(S, 361); Core.tick(S, n);
      eq(Core.dismissEsc(S, n).step, 1);
      var b = Core.dismissEsc(S, n);
      var v = Core.derive(S, n);
      eq(b.step, 2);
      eq(rowOf(v, 1).state, 'idle'); eq(rowOf(v, 1).left, '6分钟');
      eq(rowOf(v, 1).right, '6:00'); eq(rowOf(v, 1).overdue, false);
      eq(v.bar.length, 1, '只剩 7 分钟'); eq(v.bar[0].id, 2);
      eq(v.diagnostics.overdue, 0);
    });
    check('使用场景', '7 分钟响铃两步重置后，呼出面板自动选中最后一次使用的 7 分钟', function () {
      var S = mk();
      for (var i = 1; i <= 10; i++) addIdle(S, String(i * 100));
      Core.startTimer(S, 6, now(S)); Core.startTimer(S, 7, now(S));
      var n = adv(S, 361); Core.tick(S, n);
      Core.dismissEsc(S, n); Core.dismissEsc(S, n);          // 6 分钟两步收尾
      var n2 = adv(S, 60); Core.tick(S, n2);                 // 7 分钟到点
      eq(Core.derive(S, n2).ringing, true);
      Core.dismissEsc(S, n2); Core.dismissEsc(S, n2);        // 7 分钟两步收尾
      var v = Core.derive(S, n2);
      eq(v.bar.length, 0, '两个都重置后展示位清空');
      eq(S.lastUsedId, 7, '最后一次使用是 7 分钟');
      eq(Core.autoSelect(S, n2), 7, '呼出面板应停在 7 分钟，而不是 1 分钟');
      eq(Core.derive(S, n2).selectedId, 7);
      ok(S.timers.length === 10, '计时器一个都没被删，只是回到未开始');
    });
    check('使用场景', '呼出自动选中：运行选剩余最少 / 无运行选最后使用 / 空白为 null', function () {
      var S = mk();
      eq(Core.autoSelect(S, now(S)), null, '列表空白不选中任何项（UI 才聚焦输入框）');
      addIdle(S, '90'); addIdle(S, '30');                    // 新建顺序决定 lastUsedId = 2
      eq(Core.autoSelect(S, now(S)), 2, '无运行时选最后一次使用的 30 秒');
      Core.startTimer(S, 1, now(S)); Core.startTimer(S, 2, now(S));
      var n = adv(S, 10);
      eq(Core.autoSelect(S, n), 2, '运行中选剩余时间最短的');
      Core.stopTimer(S, 2, n);
      eq(Core.autoSelect(S, n), 1, '剩下唯一运行中的被选中');
    });
    check('使用场景', 'lastUsedId 由开始 / 停止 / 修改 / 停铃持续维护', function () {
      var S = mk(); addIdle(S, '30'); addIdle(S, '90');
      eq(S.lastUsedId, 2);
      Core.startTimer(S, 1, now(S)); eq(S.lastUsedId, 1);
      Core.stopTimer(S, 2, now(S)); eq(S.lastUsedId, 2);
      Core.editTimer(S, 1, '200', now(S)); eq(S.lastUsedId, 1);
      Core.deleteTimer(S, 1, now(S)); eq(S.lastUsedId, null, '删掉最后使用项要清空，避免指针悬空');
      eq(Core.autoSelect(S, now(S)), 2);
    });

    // ---- 8 状态恢复 ----
    check('状态恢复', '序列化 → 恢复后运行进度一致', function () {
      var S = mk(); addRun(S, '90');
      var n = adv(S, 20), raw = JSON.parse(JSON.stringify(S));
      var S2 = Core.sanitizeState(raw, R);
      eq(Core.remainingOf(Core.findTimer(S2, 1), Core.clockNow(S2.clock, R)), 70);
      eq(S2.timers[0].duration, 90); eq(S2.selectedId, 1);
    });
    check('状态恢复', '暂停 / 响铃状态跨恢复保持', function () {
      var S = mk(); addRun(S, '30');
      var n = adv(S, 31); Core.tick(S, n); Core.dismissEsc(S, n);
      var S2 = Core.sanitizeState(JSON.parse(JSON.stringify(S)), R);
      eq(S2.timers[0].state, 'finished'); eq(S2.pendingResetId, 1);
      eq(Core.dismissEsc(S2, Core.clockNow(S2.clock, R)).step, 2);
    });

    // ---- 9 重复执行 ----
    check('重复执行', '重复开始不重置进度', function () {
      var S = mk(); addRun(S, '60');
      var n = adv(S, 10), before = Core.findTimer(S, 1).endAt;
      eq(Core.startTimer(S, 1, n), false); eq(Core.findTimer(S, 1).endAt, before);
    });
    check('重复执行', '重复删除 / 停止幂等', function () {
      var S = mk(); addIdle(S, '60');
      ok(Core.deleteTimer(S, 1, now(S))); eq(Core.deleteTimer(S, 1, now(S)), false);
      eq(S.timers.length, 0);
    });
    check('重复执行', '无响铃时反复 ESC 返回 step 0', function () {
      var S = mk();
      eq(Core.dismissEsc(S, now(S)).step, 0);
      eq(Core.dismissEsc(S, now(S)).step, 0);
    });
    check('重复执行', 'tick 重复调用不会重复触发响铃', function () {
      var S = mk(); addRun(S, '30');
      var n = adv(S, 31);
      eq(Core.tick(S, n).length, 1); eq(Core.tick(S, n).length, 0);
    });

    // ---- 10 统一时间控制 ----
    check('时间控制', '暂停后虚拟时间不前进', function () {
      var S = mk(); S.clock = Core.pauseClock(S.clock, R);
      eq(Core.clockNow(S.clock, R), Core.clockNow(S.clock, R + 5000));
    });
    check('时间控制', '恢复后继续前进', function () {
      var c = Core.pauseClock(Core.createClock(R), R);
      c = Core.resumeClock(c, R + 5000);
      eq(Core.clockNow(c, R + 7000), R + 2000);
    });
    check('时间控制', '单步推进作用于真实倒计时', function () {
      var S = mk(); addRun(S, '60');
      var n = adv(S, 45);
      eq(Core.remainingOf(Core.findTimer(S, 1), n), 15);
      eq(Core.tick(S, n).length, 0);
      var n2 = adv(S, 16);
      eq(Core.tick(S, n2).length, 1); eq(Core.derive(S, n2).ringing, true);
    });
    check('时间控制', '倍速推进使剩余时间按倍速减少', function () {
      var c = Core.setSpeed(Core.createClock(R), 2, R);
      eq(Core.clockNow(c, R + 1000), R + 2000);
    });
    check('时间控制', '重置时钟恢复 1 倍速', function () {
      var c = Core.resetClock(R);
      eq(c.speed, 1); eq(c.paused, false); eq(Core.clockNow(c, R), R);
    });

    // ---- 11 排序与选中 ----
    check('排序与选中', '运行中按剩余时间升序', function () {
      var S = mk(); addRun(S, '90'); addRun(S, '30'); addRun(S, '60');
      eq(ids(Core.sortedTimers(S, now(S))).join(','), '2,3,1');
    });
    check('排序与选中', '未开始按设定时长升序，且排在运行中之后', function () {
      var S = mk(); addIdle(S, '300'); addIdle(S, '30');
      var n = now(S);
      Core.startTimer(S, 1, n);
      eq(ids(Core.sortedTimers(S, n)).join(','), '1,2', '运行中的 300 秒应排在未开始的 30 秒之前');
    });
    check('排序与选中', '新建计时器插入到符合规则的位置（未开始组按设定时长）', function () {
      var S = mk(); addIdle(S, '300'); addIdle(S, '200');
      var t = addIdle(S, '30');
      eq(ids(Core.sortedTimers(S, now(S))).indexOf(t.id), 0);
      eq(Core.derive(S, now(S)).bar.length, 0);
    });
    check('排序与选中', '打开面板自动选中剩余时间最短', function () {
      var S = mk(); addRun(S, '90'); addRun(S, '30');
      S.selectedId = 1; eq(Core.autoSelect(S, now(S)), 2);
    });
    check('排序与选中', '停止 / 删除 / 重置后切到下一个剩余最短', function () {
      var S = mk(); addRun(S, '30'); addRun(S, '60'); addRun(S, '90');
      var n = now(S);
      eq(Core.autoSelect(S, n), 1);
      Core.stopTimer(S, 1, n); eq(Core.autoSelect(S, n), 2);
      Core.deleteTimer(S, 2, n); eq(Core.autoSelect(S, n), 3);
    });
    check('排序与选中', '展示位顺序与面板顺序一致（短→长）', function () {
      var S = mk(); addRun(S, '90'); addRun(S, '30'); addRun(S, '60');
      var v = Core.derive(S, now(S));
      eq(v.bar.map(function (b) { return b.id; }).join(','), '2,3,1');
    });
    check('排序与选中', '未开始计时器不出现在展示位', function () {
      var S = mk(); addIdle(S, '60'); Core.stopTimer(S, 1, now(S));
      eq(Core.derive(S, now(S)).bar.length, 0);
    });
    check('排序与选中', 'stableTimers 不随启动 / 到点重排', function () {
      var S = mk(); addIdle(S, '30'); addIdle(S, '90'); addIdle(S, '60');
      eq(ids(Core.stableTimers(S)).join(','), '1,3,2');
      Core.startTimer(S, 3, now(S));
      eq(ids(Core.stableTimers(S)).join(','), '1,3,2');
    });

    var failed = cases.filter(function (c) { return !c.ok; });
    return { total: cases.length, passed: cases.length - failed.length, failed: failed.length, cases: cases };
  }
  root.CDXSelfTest = { run: run };
})(typeof self !== 'undefined' ? self : globalThis);
