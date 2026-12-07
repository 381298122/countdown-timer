/* CDXCore —— 倒计时扩展纯逻辑内核
 * 无 DOM / 无 chrome API 依赖。可在 offscreen、popup、options、service worker、Node 中复用。
 * 所有真实状态变更必须经由本文件的函数，调试系统只调用本文件，不另造逻辑。
 */
(function (root) {
  'use strict';

  // ---------- 常量：沿用网页应用 ----------
  var RINGTONES = {
    urgent:   { name: '急促警报', wave: 'square',   events: [[0,1245,.11],[.13,1245,.11],[.26,1245,.11]], period: .4,  vol: .5 },
    buzz:     { name: '蜂鸣震动', wave: 'square',   events: [[0,420,.28]], period: .28, vol: .5 },
    siren:    { name: '防空警报', wave: 'sawtooth', events: [[0,620,1.2,980],[1.2,980,1.2,620]], period: 2.4, vol: .5 },
    twotone:  { name: '双音警笛', wave: 'square',   events: [[0,850,.38],[.42,1250,.38]], period: .82, vol: .5 },
    screamer: { name: '高频尖啸', wave: 'sine',     events: [[0,1900,.22],[.26,1900,.22],[.52,1900,.22]], period: .74, vol: .6 },
    rapid:    { name: '机枪速射', wave: 'square',   events: [[0,950,.055],[.095,950,.055],[.19,950,.055]], period: .26, vol: .55 },
    thump:    { name: '重锤强音', wave: 'sine',     events: [[0,210,.2],[0,840,.2],[.28,210,.2],[.28,840,.2]], period: .5, vol: .6 },
    none:     { name: '静音', events: [] }
  };

  // 默认快捷键沿用 倒计时.html；新增 openPanel（呼出/关闭面板）默认 Shift+C
  var KEY_CFG_DEFAULT = {
    next: 'Tab', prev: 'Backquote', toggle: 'Space', reset: 'Escape', retry: 'KeyR',
    del: 'Delete', focus: 'KeyN', edit: 'F2', stop: 'Escape', openPanel: 'Shift+KeyC'
  };
  var KEY_ITEMS = [
    { f: 'openPanel', label: '呼出 / 关闭面板' },
    { f: 'next',      label: '切换下一个' },
    { f: 'prev',      label: '切换上一个' },
    { f: 'toggle',    label: '开始 / 暂停' },
    { f: 'reset',     label: '停止所选' },
    { f: 'retry',     label: '重新计时' },
    { f: 'edit',      label: '修改时间' },
    { f: 'del',       label: '删除所选' },
    { f: 'focus',     label: '聚焦输入框' },
    { f: 'stop',      label: '取消闹铃' }
  ];
  var KEY_NAMES = { Space:'空格', Escape:'Esc', Delete:'Delete', Tab:'Tab', Enter:'Enter', Backspace:'Backspace',
    Backquote:'`', ArrowUp:'↑', ArrowDown:'↓', ArrowLeft:'←', ArrowRight:'→', Control:'Ctrl', Alt:'Alt',
    Shift:'Shift', Meta:'Meta', F2:'F2',
    NumpadEnter:'小键盘 Enter', NumpadDecimal:'小键盘 .', NumpadAdd:'小键盘 +',
    NumpadSubtract:'小键盘 -', NumpadMultiply:'小键盘 *', NumpadDivide:'小键盘 /' };

  function defaultPrefs() {
    return { keys: Object.assign({}, KEY_CFG_DEFAULT),
      ring: { preset: 'urgent', customName: '', hasCustom: false },
      hudPos: 'top-right' };                 // 悬浮窗位置：top-right（默认，右上角）/ bottom-right
  }
  // 配置容错：自定义音频丢失时回退到默认铃声；非法键位回退默认值
  function sanitizePrefs(raw) {
    var p = defaultPrefs();
    if (!raw || typeof raw !== 'object') return p;
    if (raw.keys && typeof raw.keys === 'object') {
      KEY_ITEMS.forEach(function (it) {
        if (typeof raw.keys[it.f] === 'string' && raw.keys[it.f].trim()) p.keys[it.f] = raw.keys[it.f];
      });
    }
    if (raw.ring && typeof raw.ring === 'object') {
      var r = raw.ring;
      if (typeof r.preset === 'string' && (r.preset === 'custom' || RINGTONES[r.preset])) p.ring.preset = r.preset;
      p.ring.customName = typeof r.customName === 'string' ? r.customName : '';
      p.ring.hasCustom = !!r.hasCustom;
      if (p.ring.preset === 'custom' && !p.ring.hasCustom) p.ring.preset = 'urgent';
    }
    if (raw.hudPos === 'top-right' || raw.hudPos === 'bottom-right') p.hudPos = raw.hudPos;
    return p;
  }

  // ---------- 输入识别 / 格式化（沿用网页应用） ----------
  function parseInput(str) {
    var t = String(str == null ? '' : str).trim().replace(/\s+/g, '').toLowerCase();
    if (!t) return null;
    var m = t.match(/^(\d+)([hms])$/);
    if (m) { var n = parseInt(m[1], 10), u = m[2]; if (u === 'h') return n * 3600; if (u === 'm') return n * 60; return n; }
    if (t.indexOf(':') >= 0) {
      var parts = t.split(':').map(function (x) { return parseInt(x || '0', 10); });
      if (parts.length > 3 || parts.some(isNaN)) return null;
      while (parts.length < 3) parts.unshift(0);
      if (parts[1] > 59 || parts[2] > 59) return null;
      var s = parts[0] * 3600 + parts[1] * 60 + parts[2];
      return s > 0 ? s : null;
    }
    if (/^\d+$/.test(t)) {
      var n2 = t.length, h = 0, mm = 0, ss = 0;
      var secs = parseInt(t, 10);
      if (n2 <= 2) return secs > 0 ? secs : null;
      if (n2 === 3) { mm = parseInt(t[0], 10); ss = parseInt(t.slice(1), 10); }
      else if (n2 === 4) { mm = parseInt(t.slice(0, 2), 10); ss = parseInt(t.slice(2), 10); }
      else { ss = parseInt(t.slice(-2), 10); mm = parseInt(t.slice(-4, -2), 10); h = parseInt(t.slice(0, -4), 10) || 0; }
      if (mm > 59 || ss > 59) return secs > 0 ? secs : null;
      var total = h * 3600 + mm * 60 + ss;
      return total > 0 ? total : null;
    }
    return null;
  }
  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec));
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    var mm = String(m).padStart(2, '0'), ss = String(s).padStart(2, '0');
    return h > 0 ? h + ':' + mm + ':' + ss : m + ':' + ss;
  }
  function durName(sec) {
    sec = Math.max(0, Math.floor(sec));
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60, r = '';
    if (h > 0) r += h + '小时';
    if (m > 0) r += m + '分钟';
    if (s > 0) r += s + '秒';
    return r || '0秒';
  }
  function keySig(e) {
    if (e.code === 'ControlLeft' || e.code === 'ControlRight') return 'Control';
    if (e.code === 'AltLeft' || e.code === 'AltRight') return 'Alt';
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') return 'Shift';
    if (e.code === 'MetaLeft' || e.code === 'MetaRight') return 'Meta';
    var s = '';
    if (e.ctrlKey) s += 'Ctrl+';
    if (e.altKey) s += 'Alt+';
    if (e.shiftKey) s += 'Shift+';
    if (e.metaKey) s += 'Meta+';
    var code = e.code;
    // 小键盘（NumLock 开启时）与主键盘等价：数字、回车统一归一化，
    // 这样用小键盘设置的快捷键和主键盘互通，输入框里的小键盘数字也不会被当成陌生键。
    // NumLock 关闭时 e.key 会变成 End / Home 等导航键，此时保持 NumpadX 原样，不冒充数字。
    var np = /^Numpad([0-9])$/.exec(code);
    if (np && e.key === np[1]) code = 'Digit' + np[1];
    else if (code === 'NumpadEnter' && e.key === 'Enter') code = 'Enter';
    return s + code;
  }
  function fmtSig(sig) {
    var parts = String(sig || '').split('+'), code = parts[parts.length - 1];
    var name = KEY_NAMES[code] || code.replace(/^Key/, '').replace(/^Digit/, '');
    return parts.slice(0, -1).join('+') + (parts.length > 1 ? '+' : '') + name;
  }

  // ---------- 统一时钟（虚拟时间，供统一时间控制与真实计时共用） ----------
  function createClock(real) {
    real = real == null ? Date.now() : real;
    return { realBase: real, virtualBase: real, speed: 1, paused: false, pausedAt: 0 };
  }
  function clockNow(c, real) {
    real = real == null ? Date.now() : real;
    if (!c) return real;
    return c.paused ? c.pausedAt : c.virtualBase + (real - c.realBase) * c.speed;
  }
  function pauseClock(c, real) {
    real = real == null ? Date.now() : real;
    if (c.paused) return c;
    return { realBase: c.realBase, virtualBase: c.virtualBase, speed: c.speed, paused: true, pausedAt: clockNow(c, real) };
  }
  function resumeClock(c, real) {
    real = real == null ? Date.now() : real;
    if (!c.paused) return c;
    return { realBase: real, virtualBase: c.pausedAt, speed: c.speed, paused: false, pausedAt: 0 };
  }
  function stepClock(c, seconds, real) {
    real = real == null ? Date.now() : real;
    var n = clockNow(c, real) + seconds * 1000;
    return { realBase: real, virtualBase: n, speed: c.speed, paused: c.paused, pausedAt: c.paused ? n : 0 };
  }
  function setSpeed(c, speed, real) {
    real = real == null ? Date.now() : real;
    var n = clockNow(c, real);
    return { realBase: real, virtualBase: n, speed: Math.max(0.1, Math.min(1000, Number(speed) || 1)), paused: c.paused, pausedAt: c.paused ? n : 0 };
  }
  function resetClock(real) { return createClock(real); }

  // ---------- 状态 ----------
  function createState(real) {
    return { timers: [], seq: 1, selectedId: null, pendingResetId: null, lastUsedId: null,
      clock: createClock(real), params: { tickMs: 200, ringVol: 1, barMax: 0 }, log: [] };
  }
  function logEvent(S, now, type, msg) {
    S.log.push({ t: Math.round(now), type: type, msg: msg });
    if (S.log.length > 60) S.log.shift();
  }
  function sanitizeState(raw, real) {
    var S = createState(real);
    if (!raw || typeof raw !== 'object') return S;
    if (Array.isArray(raw.log)) S.log = raw.log.filter(function (x) { return x && typeof x === 'object'; }).slice(-60);
    if (raw.params && typeof raw.params === 'object') {
      if (Number(raw.params.tickMs) >= 50) S.params.tickMs = Number(raw.params.tickMs);
      if (Number(raw.params.ringVol) >= 0) S.params.ringVol = Number(raw.params.ringVol);
      S.params.barMax = Number(raw.params.barMax) || 0;
    }
    if (raw.clock && typeof raw.clock === 'object' && Number.isFinite(raw.clock.virtualBase)) {
      S.clock = {
        realBase: Number(raw.clock.realBase) || real, virtualBase: Number(raw.clock.virtualBase),
        speed: Number(raw.clock.speed) || 1, paused: !!raw.clock.paused, pausedAt: Number(raw.clock.pausedAt) || 0
      };
      if (S.clock.paused) S.clock.pausedAt = S.clock.pausedAt || S.clock.virtualBase;
    }
    if (Array.isArray(raw.timers)) {
      raw.timers.forEach(function (d) {
        if (!d || typeof d !== 'object') return;
        var dur = Number(d.duration);
        if (!Number.isFinite(dur) || dur <= 0) return;               // 损坏数据：丢弃
        var st = ['idle', 'running', 'paused', 'finished'].indexOf(d.state) >= 0 ? d.state : 'idle';
        var rem = Number(d.remaining);
        if (!Number.isFinite(rem) || rem < 0) rem = dur;
        var id = Number(d.id);
        if (!Number.isFinite(id)) id = S.seq;
        S.timers.push({ id: id, duration: dur, state: st, remaining: Math.min(rem, dur),
          endAt: Number(d.endAt) || 0, countStart: Number(d.countStart) || 0,
          overdueSince: Number(d.overdueSince) || 0, ringing: !!d.ringing });
        S.seq = Math.max(S.seq, id + 1);
      });
    }
    if (Number.isFinite(Number(raw.seq)) && Number(raw.seq) > S.seq) S.seq = Number(raw.seq);
    if (Number(raw.pendingResetId) && S.timers.some(function (t) { return t.id === Number(raw.pendingResetId); })) S.pendingResetId = Number(raw.pendingResetId);
    if (Number(raw.selectedId) && S.timers.some(function (t) { return t.id === Number(raw.selectedId); })) S.selectedId = Number(raw.selectedId);
    if (Number(raw.lastUsedId) && S.timers.some(function (t) { return t.id === Number(raw.lastUsedId); })) S.lastUsedId = Number(raw.lastUsedId);
    return S;
  }

  // ---------- 派生视图 ----------
  function isOverdue(t) { return t.state === 'finished' && !!t.overdueSince && !t.ringing; }
  function remainingOf(t, now) {
    if (t.state === 'running') return Math.max(0, Math.ceil((t.endAt - now) / 1000));
    if (t.state === 'finished') {
      // 停铃后是「超时正计时」：从到点时刻起算已经过去多久（不是从按停铃起算）
      if (isOverdue(t)) return Math.max(0, Math.floor((now - t.overdueSince) / 1000));
      return 0;                                  // 响铃中固定 0:00
    }
    return Math.max(0, Math.floor(t.remaining));
  }
  function showInBar(t, S) {
    return t.state === 'running' ||
      (t.state === 'finished' && (t.ringing || !!t.overdueSince || S.pendingResetId === t.id));
  }
  function barRank(t, now) {
    // 已到点的永远排最前（响铃 > 超时正计时），再按到点先后；其余按剩余时间短→长。
    // 基准必须是远小于任何剩余秒数的负数；不能把 countStart（毫秒时间戳，约 1.7e12）
    // 直接加进来，否则到点项会被排到所有运行项之后。
    if (t.state === 'finished') return (t.ringing ? -2e9 : -1e9) + ((t.countStart || 0) - now) / 1000;
    return remainingOf(t, now);
  }
  function sortedTimers(S, now) {
    var a = [], b = [];
    S.timers.forEach(function (t) { (showInBar(t, S) ? a : b).push(t); });
    a.sort(function (x, y) { return barRank(x, now) - barRank(y, now) || x.id - y.id; });
    b.sort(function (x, y) { return x.duration - y.duration || x.id - y.id; });
    return a.concat(b);
  }
  function barTimers(S, now) {
    return sortedTimers(S, now).filter(function (t) { return showInBar(t, S); });
  }
  // Tab / ` 用「稳定顺序」（设定时长 + id）遍历：批量建 1~10 分钟后，
  // 启动 6 分钟会让它跳到列表顶部，此时再按 Tab 仍应到 7 分钟，而不是回到 1 分钟。
  function stableTimers(S) {
    return S.timers.slice().sort(function (a, b) { return a.duration - b.duration || a.id - b.id; });
  }
  function autoSelect(S, now) {
    var running = S.timers.filter(function (t) { return t.state === 'running'; });
    if (running.length) {                        // 有运行中：仍选剩余时间最短的
      running.sort(function (x, y) { return remainingOf(x, now) - remainingOf(y, now) || x.id - y.id; });
      S.selectedId = running[0].id; return S.selectedId;
    }
    // 无运行中：自动选中「最后一次使用的计时器」（用户最新要求）
    if (S.lastUsedId != null && findTimer(S, S.lastUsedId)) {
      S.selectedId = S.lastUsedId; return S.selectedId;
    }
    var all = sortedTimers(S, now);
    S.selectedId = all.length ? all[0].id : null;
    return S.selectedId;
  }
  function diagnostics(S, now) {
    var running = S.timers.filter(function (t) { return t.state === 'running'; }).length;
    var ringing = S.timers.filter(function (t) { return t.ringing; }).length;
    var overdue = S.timers.filter(isOverdue).length;
    var missing = [];
    if (!S.timers.length) missing.push('无计时器');
    if (!running && !ringing) missing.push('无运行中的计时器');
    return { ok: true, timers: S.timers.length, running: running, ringing: ringing, overdue: overdue,
      pendingReset: S.pendingResetId, selected: S.selectedId, lastUsed: S.lastUsedId,
      clockPaused: !!S.clock.paused, clockSpeed: S.clock.speed, now: Math.round(now), missing: missing };
  }
  function derive(S, now) {
    var sorted = sortedTimers(S, now);
    return {
      now: now,
      rows: sorted.map(function (t) {
        var od = isOverdue(t);
        return { id: t.id, left: durName(t.duration), right: (od ? '+' : '') + fmt(remainingOf(t, now)),
          state: t.state, duration: t.duration, remaining: remainingOf(t, now),
          ringing: t.ringing, overdue: od, selected: t.id === S.selectedId, inBar: showInBar(t, S) };
      }),
      bar: sorted.filter(function (t) { return showInBar(t, S); }).map(function (t) {
        var od = isOverdue(t);
        return { id: t.id, text: (od ? '+' : '') + fmt(remainingOf(t, now)),
          remaining: remainingOf(t, now), ringing: t.ringing,
          finished: t.state === 'finished', overdue: od };
      }),
      ringing: S.timers.some(function (t) { return t.ringing; }),
      pendingResetId: S.pendingResetId, selectedId: S.selectedId, lastUsedId: S.lastUsedId,
      clock: Object.assign({}, S.clock), params: Object.assign({}, S.params),
      log: S.log.slice(-12), diagnostics: diagnostics(S, now)
    };
  }

  // ---------- 真实状态操作 ----------
  function findTimer(S, id) { return S.timers.find(function (t) { return t.id === id; }) || null; }
  function addTimer(S, secs, now) {
    var v = parseInput(secs);
    if (!v) return null;
    // 按用户最新使用场景：新建只是新建，不自动开始；要按空格 / ▶ 才启动。
    var t = { id: S.seq++, duration: v, state: 'idle', remaining: v, endAt: 0,
      countStart: 0, overdueSince: 0, ringing: false };
    S.timers.push(t);
    S.selectedId = t.id; S.lastUsedId = t.id;
    logEvent(S, now, 'add', '新建 ' + durName(v) + '（未开始）');
    return t;
  }
  function startTimer(S, id, now) {
    var t = findTimer(S, id); if (!t || t.state === 'running') return false;   // 重复开始幂等
    if (t.state === 'finished') { t.state = 'idle'; t.remaining = t.duration; }
    t.state = 'running'; t.ringing = false; t.overdueSince = 0; t.endAt = now + t.remaining * 1000;
    if (S.pendingResetId === id) S.pendingResetId = null;
    S.lastUsedId = id;
    logEvent(S, now, 'start', '#' + id + ' 开始');
    return true;
  }
  function pauseTimer(S, id, now) {
    var t = findTimer(S, id); if (!t || t.state !== 'running') return false;
    t.remaining = Math.max(0, Math.ceil((t.endAt - now) / 1000));
    t.state = 'paused'; S.lastUsedId = id;
    logEvent(S, now, 'pause', '#' + id + ' 暂停');
    if (S.selectedId === id) autoSelect(S, now);
    return true;
  }
  function toggleTimer(S, id, now) {
    var t = findTimer(S, id); if (!t) return false;
    return t.state === 'running' ? pauseTimer(S, id, now) : startTimer(S, id, now);
  }
  function stopTimer(S, id, now) {
    var t = findTimer(S, id); if (!t) return false;
    t.state = 'idle'; t.remaining = t.duration; t.endAt = 0;
    t.countStart = 0; t.overdueSince = 0; t.ringing = false;
    if (S.pendingResetId === id) S.pendingResetId = null;
    S.lastUsedId = id;
    logEvent(S, now, 'stop', '#' + id + ' 停止并回到初始');
    if (S.selectedId === id) autoSelect(S, now);
    return true;
  }
  function restartTimer(S, id, now) {
    var t = findTimer(S, id); if (!t) return false;
    t.state = 'running'; t.remaining = t.duration; t.endAt = now + t.duration * 1000;
    t.countStart = 0; t.overdueSince = 0; t.ringing = false;
    if (S.pendingResetId === id) S.pendingResetId = null;
    S.lastUsedId = id;
    logEvent(S, now, 'restart', '#' + id + ' 重新计时');
    return true;
  }
  function editTimer(S, id, raw, now) {
    var t = findTimer(S, id); if (!t) return false;
    var v = parseInput(raw); if (!v) return false;
    t.duration = v; t.remaining = v; t.ringing = false; t.overdueSince = 0;
    if (t.state === 'running') t.endAt = now + v * 1000;
    else if (t.state === 'finished') { t.state = 'idle'; t.endAt = 0; t.countStart = 0; }
    else t.endAt = 0;
    if (S.pendingResetId === id) S.pendingResetId = null;
    S.lastUsedId = id;
    logEvent(S, now, 'edit', '#' + id + ' 改为 ' + durName(v));
    return true;
  }
  function deleteTimer(S, id, now) {
    var t = findTimer(S, id); if (!t) return false;
    S.timers = S.timers.filter(function (x) { return x.id !== id; });
    if (S.pendingResetId === id) S.pendingResetId = null;
    if (S.lastUsedId === id) S.lastUsedId = null;
    logEvent(S, now, 'delete', '#' + id + ' 删除');
    if (S.selectedId === id) autoSelect(S, now);
    return true;
  }
  function tick(S, now) {
    var fired = [];
    S.timers.forEach(function (t) {
      if (t.state === 'running' && t.endAt <= now) {
        t.state = 'finished'; t.remaining = 0; t.countStart = t.endAt;
        t.overdueSince = 0; t.ringing = true;      // 响铃中显示 0:00，不开始正计时
        fired.push(t.id);
        logEvent(S, now, 'finish', '#' + t.id + ' 到点响铃');
      }
    });
    return fired;
  }
  // Esc 语义（按用户最终要求）：
  //  1) 响铃中：只取消铃声，并自动选中该到点计时器（不重置、不碰其他计时器）
  //  2) 该计时器仍被选中时再按 Esc：重置它回初始值（不删除）
  //  3) 其他任何情况（含正在输入、无待重置项、选中的是别的计时器）：什么都不做
  //  输入框内的 Esc 由 UI 层吞掉，不进入本函数。
  // 停铃 = 进入「超时正计时」：从到点时刻（不是按停铃时刻）起算，
  // 这样外出回来才按停铃，也能看到一共超时了多久。
  function stopRinging(S, now, label) {
    var ringing = S.timers.filter(function (t) { return t.ringing; });
    if (!ringing.length) return null;
    ringing.sort(function (a, b) { return a.countStart - b.countStart || a.id - b.id; });
    ringing.forEach(function (t) {
      t.ringing = false;
      t.overdueSince = t.countStart || t.endAt || now;
    });
    S.pendingResetId = ringing[0].id;
    S.selectedId = ringing[0].id;                // 停铃即选中，便于紧接着按 Esc 重置
    S.lastUsedId = ringing[0].id;
    logEvent(S, now, 'dismiss', label + '：停铃并选中 #' + S.pendingResetId + '（开始超时正计时）');
    return S.pendingResetId;
  }
  function dismissEsc(S, now) {
    var first = stopRinging(S, now, '第 1 步');
    if (first != null) return { step: 1, id: first };
    if (S.pendingResetId != null && S.selectedId === S.pendingResetId) {
      var id = S.pendingResetId;
      stopTimer(S, id, now);                     // 清 overdueSince，回到初始值
      // 多个计时器同时响铃时，停铃会让它们一起进入正计时；重置完这一个后，
      // 把待重置指针交给下一个超时项，避免另一个永远停在红色 +M:SS 无法收尾。
      var rest = S.timers.filter(isOverdue).sort(function (a, b) {
        return a.overdueSince - b.overdueSince || a.id - b.id;
      });
      if (rest.length) { S.pendingResetId = rest[0].id; S.selectedId = rest[0].id; }
      else { S.pendingResetId = null; autoSelect(S, now); }
      logEvent(S, now, 'dismiss', '第 2 步：重置 #' + id + ' 回到初始值');
      return { step: 2, id: id };
    }
    return { step: 0, id: null };               // 不误伤正在运行的计时器
  }
  // 响铃时任意键只停铃（同第 1 步），不触发重置
  function dismissAny(S, now, keyCode) {
    if (keyCode === 'Escape') return dismissEsc(S, now);
    var first = stopRinging(S, now, '任意键');
    return first != null ? { step: 1, id: first } : { step: 0, id: null };
  }
  function selectStep(S, dir, now) {
    var list = stableTimers(S);                 // 稳定顺序：启动后重排也不会打断「一路 Tab」
    if (!list.length) { S.selectedId = null; return null; }
    var i = list.findIndex(function (t) { return t.id === S.selectedId; });
    var n = i < 0 ? 0 : (i + dir + list.length) % list.length;
    S.selectedId = list[n].id;
    logEvent(S, now, 'select', '选中 #' + S.selectedId);
    return S.selectedId;
  }

  // 统一命令入口：SW 与后台音频/图标 worker 共用，保证「状态是唯一真理、存于 storage」的模型下
  // 命令语义只有一份。纯逻辑、不碰 chrome API、不产生音频 / 绘制副作用。
  // 返回 { ok, defer, prefs, state }：defer=true 表示需要音频 / 画布 / IndexedDB / 动态脚本，转交后台 worker；
  // prefs=true 表示改了 P（需写 PREFS_KEY）；state 可能为新建后的 S（scene.*）。
  var DEFER_CMDS = ['ring.reload', 'ring.preview', 'ring.stop', 'state.snapshot', 'state.restore',
    'event.finish', 'event.ring', 'deps.check', 'storage.inspect', 'log.tail', 'test.run', 'icon.refresh'];
  function applyCommand(S, P, cmd, args, now) {
    args = args || {};
    var out = { ok: true, defer: false, prefs: false, state: S };
    if (DEFER_CMDS.indexOf(cmd) >= 0) { out.defer = true; out.ok = false; return out; }
    switch (cmd) {
      case 'state.get': break;
      case 'panel.open': autoSelect(S, now); break;
      case 'ui.select': S.selectedId = args.id; break;
      case 'ui.selectStep': selectStep(S, Number(args.dir) || 1, now); break;
      case 'timer.add': out.ok = !!addTimer(S, args.value, now); break;
      case 'timer.start': out.ok = startTimer(S, args.id, now); break;
      case 'timer.pause': out.ok = pauseTimer(S, args.id, now); break;
      case 'timer.toggle': out.ok = toggleTimer(S, args.id, now); break;
      case 'timer.stop': out.ok = stopTimer(S, args.id, now); break;
      case 'timer.restart': out.ok = restartTimer(S, args.id, now); break;
      case 'timer.edit': out.ok = editTimer(S, args.id, args.value, now); break;
      case 'timer.delete': out.ok = deleteTimer(S, args.id, now); break;
      case 'alarm.dismiss': dismissAny(S, now, args.keyCode || 'Escape'); break;
      case 'hud.set':
        P.hudPos = args.pos === 'bottom-right' ? 'bottom-right' : 'top-right'; out.prefs = true; break;
      case 'ring.set':
        P.ring.preset = (RINGTONES[args.preset] || args.preset === 'custom') ? args.preset : 'urgent';
        if (P.ring.preset === 'custom' && !P.ring.hasCustom) P.ring.preset = 'urgent';
        out.prefs = true; break;
      case 'keys.set': P.keys[args.fn] = args.sig; out.prefs = true; break;
      case 'keys.reset': P.keys = Object.assign({}, KEY_CFG_DEFAULT); out.prefs = true; break;
      case 'params.set':
        if (args.key === 'tickMs' && Number(args.value) >= 50) S.params.tickMs = Number(args.value);
        else if (args.key === 'ringVol' && Number(args.value) >= 0) S.params.ringVol = Number(args.value);
        else if (args.key === 'barMax') S.params.barMax = Math.max(0, Number(args.value) || 0);
        else out.ok = false;
        break;
      case 'state.setTimer': {
        var t = findTimer(S, args.id); if (!t) { out.ok = false; break; }
        var p = args.patch || {};
        ['state', 'duration', 'remaining', 'endAt', 'countStart', 'ringing'].forEach(function (k) {
          if (p[k] !== undefined) t[k] = p[k];
        });
        break;
      }
      case 'state.setSelected': S.selectedId = args.id; break;
      case 'scene.reset': S = createState(); break;
      case 'scene.demo': {
        S = createState();
        var dn = clockNow(S.clock);
        addTimer(S, '30', dn); addTimer(S, '200', dn); addTimer(S, '10300', dn);
        startTimer(S, 1, dn); startTimer(S, 2, dn);
        stopTimer(S, 2, dn);                 // 混合：1 个运行中 + 2 个未开始
        autoSelect(S, dn);
        logEvent(S, dn, 'debug', '构造演示场景（新建不自动开始）');
        break;
      }
      case 'scene.corrupt': S = sanitizeState({ timers: [{ id: 1, duration: -5, state: '???' }, { id: 2, duration: 60 }] }, Date.now()); break;
      case 'time.pause': S.clock = pauseClock(S.clock, now); break;
      case 'time.resume': S.clock = resumeClock(S.clock, now); break;
      case 'time.step': S.clock = stepClock(S.clock, Number(args.seconds) || 1, now); break;
      case 'time.setSpeed': S.clock = setSpeed(S.clock, args.speed, now); break;
      case 'time.reset': S.clock = resetClock(now); break;
      default: out.ok = false;
    }
    out.state = S;
    return out;
  }

  var API = {
    RINGTONES: RINGTONES, KEY_CFG_DEFAULT: KEY_CFG_DEFAULT, KEY_ITEMS: KEY_ITEMS, KEY_NAMES: KEY_NAMES,
    defaultPrefs: defaultPrefs, sanitizePrefs: sanitizePrefs,
    parseInput: parseInput, fmt: fmt, durName: durName, keySig: keySig, fmtSig: fmtSig,
    createClock: createClock, clockNow: clockNow, pauseClock: pauseClock, resumeClock: resumeClock,
    stepClock: stepClock, setSpeed: setSpeed, resetClock: resetClock,
    createState: createState, sanitizeState: sanitizeState, logEvent: logEvent,
    remainingOf: remainingOf, isOverdue: isOverdue, showInBar: showInBar,
    sortedTimers: sortedTimers, stableTimers: stableTimers, barTimers: barTimers,
    autoSelect: autoSelect, diagnostics: diagnostics, derive: derive, findTimer: findTimer,
    addTimer: addTimer, startTimer: startTimer, pauseTimer: pauseTimer, toggleTimer: toggleTimer,
    stopTimer: stopTimer, restartTimer: restartTimer, editTimer: editTimer, deleteTimer: deleteTimer,
    tick: tick, stopRinging: stopRinging, dismissEsc: dismissEsc, dismissAny: dismissAny, selectStep: selectStep,
    applyCommand: applyCommand, DEFER_CMDS: DEFER_CMDS
  };
  root.CDXCore = API;
})(typeof self !== 'undefined' ? self : globalThis);
