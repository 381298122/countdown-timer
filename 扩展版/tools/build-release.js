/* 生成发布版：DEV_MODE=false，剔除调试系统、测试套件与工具脚本。
 * 用法：node tools/build-release.js --out <目录>
 */
'use strict';
const fs = require('fs');
const path = require('path');
const SRC = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const oi = args.indexOf('--out');
const OUT = path.resolve(oi >= 0 ? args[oi + 1] : path.join(SRC, 'release'));
const SKIP_DIR = new Set(['debug', 'tests', 'tools', 'release', 'node_modules', '.git']);
const SKIP_FILE = new Set(['selftest.js']);

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    const src = path.join(from, name), dst = path.join(to, name);
    const st = fs.statSync(src);
    if (st.isDirectory()) { if (!SKIP_DIR.has(name)) copyDir(src, dst); }
    else if (!SKIP_FILE.has(name)) fs.copyFileSync(src, dst);
  }
}
// 防误删：输出目录不得是源目录本身或它的父目录
if (OUT === SRC || SRC.startsWith(OUT + path.sep)) {
  console.error('拒绝：输出目录不能是源目录或其父目录 -> ' + OUT);
  process.exit(1);
}
fs.rmSync(OUT, { recursive: true, force: true });
copyDir(SRC, OUT);
const cfg = path.join(OUT, 'config.js');
fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf8').replace(/CDX_DEV_MODE\s*=\s*true/, 'CDX_DEV_MODE = false'));
const files = [];
(function walk(d, rel) {
  for (const n of fs.readdirSync(d)) {
    const p = path.join(d, n), s = fs.statSync(p), r = rel ? rel + '/' + n : n;
    if (s.isDirectory()) walk(p, r); else files.push(r);
  }
})(OUT, '');
console.log(JSON.stringify({ out: OUT, files: files.length, devMode: false, excluded: ['debug/*', 'tests/*', 'tools/*', 'shared/selftest.js'] }, null, 2));
