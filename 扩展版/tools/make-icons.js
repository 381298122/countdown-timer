/* 生成扩展静态图标（纯 Node，无第三方依赖）。
 * 用法：node tools/make-icons.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const OUT = path.resolve(__dirname, '..', 'icons');

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function lineDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy;
  let t = L ? ((px - x1) * dx + (py - y1) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}
function png(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const c = (size - 1) / 2, r = size * .46, lw = Math.max(1.4, size * .055);
  for (let y = 0; y < size; y++) {
    const off = y * (1 + size * 4);
    raw[off] = 0;                                    // filter: none
    for (let x = 0; x < size; x++) {
      const p = off + 1 + x * 4;
      const d = Math.hypot(x - c, y - c);
      let R = 0, G = 0, B = 0, A = 0;
      if (d <= r && d >= r - Math.max(1.5, size * .075)) { R = 0; G = 103; B = 192; A = 255; }  // 蓝色圆环
      else if (d < r) { R = 255; G = 255; B = 255; A = 245; }                                   // 白底
      else if (d <= r + 1) { R = 0; G = 103; B = 192; A = 120; }
      if (d < r) {
        const h1 = lineDist(x, y, c, c, c, c - r * .55);
        const h2 = lineDist(x, y, c, c, c + r * .55, c + r * .1);
        if (Math.min(h1, h2) < lw / 2) { R = 0; G = 103; B = 192; A = 255; }
        if (Math.hypot(x - c, y - c) < lw * .7) { R = 0; G = 103; B = 192; A = 255; }
      }
      raw[p] = R; raw[p + 1] = G; raw[p + 2] = B; raw[p + 3] = A;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))
  ]);
}
fs.mkdirSync(OUT, { recursive: true });
[16, 32, 48, 128].forEach(s => {
  fs.writeFileSync(path.join(OUT, 'icon' + s + '.png'), png(s));
  console.log('生成 icons/icon' + s + '.png');
});
