/* 网页版「手动排序」验证测试（无需浏览器，仅 Node）。
 * 用法：node tests/sort.test.js
 *
 * 验证点：
 *  1) 排序逻辑本体：选中项上移(-1)/下移(+1)一格、到顶/到底边界不动、其余项相对顺序不变；
 *  2) DOM 顺序与 timers 数组一致（appendChild 重排）；
 *  3) 排序后落盘（save 被调用）；
 *  4) 快捷键/设置项/help 文案的静态接线（ALT+Q 上移、ALT+A 下移、设置面板两项，无行内图标按钮）。
 * 调试入口：本测试即最小可行 DCC——把 HTML 内的纯函数抽出，在 mock 环境里直接调用真实逻辑，
 *           可重复验证，不污染发布版单文件（不往页面注入临时调试 UI）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const HTML = path.resolve(__dirname, '..', '倒计时.html');
const src = fs.readFileSync(HTML, 'utf8');

let fail = 0;
function report(name, ok, detail) {
  if (!ok) fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : ''));
}

// 从真实 HTML 中抽取 moveSelected 函数源码，保证测的就是页面在用的逻辑
function extractFn(name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('未找到函数 ' + name);
  let i = src.indexOf('{', start), depth = 0, end = -1;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  if (end < 0) throw new Error('函数 ' + name + ' 括号未闭合');
  return src.slice(start, end);
}

// 构造 mock：timers 顺序、DOM 节点顺序、save/render 计数
function makeHarness(timerIds, selected) {
  const state = {
    saveCalls: 0, renderCalls: 0,
    timers: timerIds.map(id => ({ id })),
    selectedId: selected
  };
  const dom = [];
  const rows = {};
  state.timers.forEach(t => {
    const node = { id: t.id };
    rows[t.id] = node;
    dom.push(node);
  });
  const ctx = {
    timers: state.timers,
    rows,
    listEl: { appendChild(el) { const i = dom.indexOf(el); if (i >= 0) dom.splice(i, 1); dom.push(el); } },
    save() { state.saveCalls++; },
    render() { state.renderCalls++; },
    get selectedId() { return state.selectedId; },
    set selectedId(v) { state.selectedId = v; }
  };
  // selectedId 是脚本里的全局变量，vm 用 getter/setter 代理到 state
  Object.defineProperty(ctx, 'selectedId', {
    get: () => state.selectedId, set: v => { state.selectedId = v; }, configurable: true
  });
  vm.createContext(ctx);
  vm.runInContext(extractFn('moveSelected'), ctx);
  state.move = ctx.moveSelected;
  state.ids = () => state.timers.map(t => t.id);
  state.domIds = () => dom.map(n => n.id);
  return state;
}

console.log('=== 1. 排序逻辑（抽取 HTML 中真实 moveSelected） ===');
{
  const h = makeHarness([1, 2, 3], 2);
  h.move(-1);
  report('上移一位：2 与 1 交换，其余不动', h.ids().join(',') === '2,1,3', '实际 ' + h.ids().join(','));
  report('DOM 顺序随数组同步', h.domIds().join(',') === '2,1,3', '实际 ' + h.domIds().join(','));
  report('选中项保持不变', h.selectedId === 2);
  report('排序后落盘 + 重渲染', h.saveCalls === 1 && h.renderCalls === 1);
}
{
  const h = makeHarness([1, 2, 3], 2);
  h.move(1);
  report('下移一位：2 与 3 交换', h.ids().join(',') === '1,3,2', '实际 ' + h.ids().join(','));
  report('下移 DOM 同步', h.domIds().join(',') === '1,3,2');
}
{
  const h = makeHarness([1, 2, 3], 1);
  h.move(-1);
  report('到顶再上移：不动、不落盘', h.ids().join(',') === '1,2,3' && h.saveCalls === 0, '实际 ' + h.ids().join(',') + ' save=' + h.saveCalls);
}
{
  const h = makeHarness([1, 2, 3], 3);
  h.move(1);
  report('到底再下移：不动、不落盘', h.ids().join(',') === '1,2,3' && h.saveCalls === 0, '实际 ' + h.ids().join(',') + ' save=' + h.saveCalls);
}
{
  const h = makeHarness([1, 2, 3], 2);
  h.move(-1); h.move(1);
  report('上移再下移回到原序', h.ids().join(',') === '1,2,3' && h.domIds().join(',') === '1,2,3');
}

console.log('\n=== 2. 快捷键 / 设置项 / 帮助接线（无图标按钮） ===');
report('默认快捷键含 ALT+Q(上移)、ALT+A(下移)',
  /moveUp:'Alt\+KeyQ'/.test(src) && /moveDown:'Alt\+KeyA'/.test(src));
report('设置面板含「上移排序 / 下移排序」两项',
  /\{f:'moveUp',label:'上移排序'\}/.test(src) && /\{f:'moveDown',label:'下移排序'\}/.test(src));
report('键盘处理接 moveSelected(-1/+1)',
  /sig===keyCfg\.moveUp\)\{e\.preventDefault\(\);moveSelected\(-1\)/.test(src) &&
  /sig===keyCfg\.moveDown\)\{e\.preventDefault\(\);moveSelected\(1\)/.test(src));
report('未添加上下移图标按钮（仅快捷键）',
  !/b-up|b-down|ICO\.up|ICO\.down/.test(src));
report('页面内帮助说明写入新快捷键', /Alt\+Q<\/code> 上移所选/.test(src) && /Alt\+A<\/code> 下移所选/.test(src));

console.log('\n=== 汇总：' + (fail === 0 ? '全部通过' : fail + ' 项失败') + ' ===');
process.exit(fail === 0 ? 0 : 1);
