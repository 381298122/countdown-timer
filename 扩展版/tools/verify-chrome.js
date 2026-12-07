/* 实机清单校验：用本机 Chrome 的 --pack-extension 打包扩展，验证清单能被 Chrome 接受。
 * 用法：node tools/verify-chrome.js  （找不到 Chrome 时返回 SKIP，不算失败）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const SRC = path.resolve(__dirname, '..');

function findChrome() {
  const c = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'
  ];
  return c.find(p => p && fs.existsSync(p)) || null;
}
const chrome = findChrome();
if (!chrome) { console.log('SKIP 未找到 Chrome，跳过实机清单校验'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cdx-verify-'));
const ext = path.join(tmp, 'ext'), profile = path.join(tmp, 'profile');
fs.mkdirSync(ext, { recursive: true }); fs.mkdirSync(profile, { recursive: true });
fs.cpSync(SRC, ext, { recursive: true, filter: s => !/[\\/](release|node_modules)$/.test(s) });
let r;
try {
  r = cp.spawnSync(chrome, [
    '--pack-extension=' + ext, '--user-data-dir=' + profile,
    '--no-message-box', '--no-first-run'
  ], { encoding: 'utf8', timeout: 45000, windowsHide: true });
} catch (e) {
  console.log('FAIL Chrome 打包进程异常：' + e.message);
  fs.rmSync(tmp, { recursive: true, force: true }); process.exit(1);
}
const crx = path.join(tmp, 'ext.crx');
const ok = r.status === 0 && fs.existsSync(crx) && fs.statSync(crx).size > 1000;
console.log((ok ? 'PASS ' : 'FAIL ') + 'Chrome 实机清单校验（--pack-extension）');
console.log('  Chrome: ' + chrome);
console.log('  exit=' + r.status + '  crx=' + (fs.existsSync(crx) ? fs.statSync(crx).size + ' bytes' : '未生成'));
if (!ok) {
  console.log('  stdout: ' + String(r.stdout || '').trim());
  console.log('  stderr: ' + String(r.stderr || '').trim());
}
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
