// Sweet Logo Studio JPEG worker: entropy (Huffman) coding of the quantised DCT
// coefficients made on the GPU (gpu.js), plus the SHA-256 of the result.
// Baseline JFIF, 1080 x 2400, YCbCr 4:2:0. Runs off the UI thread.
'use strict';
const W = 1080, H = 2400, YW = 1088, CW = 544, MX = 68, MY = 150;
const ZZ = (() => {                       // zigzag position -> natural index
  const z = []; let x = 0, y = 0;
  for (let i = 0; i < 64; i++) {
    z.push(y * 8 + x);
    if ((x + y) % 2 === 0) { if (x === 7) y++; else if (y === 0) x++; else { x++; y--; } }
    else { if (y === 7) x++; else if (x === 0) y++; else { x--; y++; } }
  }
  return z;
})();
const DC_L = [[0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]];
const DC_C = [[0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]];
const AC_L = [[0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d], [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08,
  0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59,
  0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6,
  0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa]];
const AC_C = [[0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77], [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91,
  0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
  0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58,
  0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
  0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4,
  0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
  0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa]];

function huff([bits, vals]) {             // canonical codes: symbol -> [code, length]
  const code = new Int32Array(256), len = new Uint8Array(256);
  let c = 0, k = 0;
  for (let l = 1; l <= 16; l++) { for (let i = 0; i < bits[l - 1]; i++) { code[vals[k]] = c++; len[vals[k]] = l; k++; } c <<= 1; }
  return { code, len };
}
// Optimal (length-limited to 16 bits) Huffman table from symbol counts, as in
// JPEG Annex K.2 / libjpeg jpeg_gen_optimal_table. Returns [bits[16], vals].
function optimal(counts) {
  const freq = new Float64Array(257); for (let i = 0; i < 256; i++) freq[i] = counts[i];
  freq[256] = 1;                          // reserved, keeps an all-ones code out of use
  const size = new Int32Array(257), others = new Int32Array(257).fill(-1);
  for (;;) {
    let c1 = -1, c2 = -1, v = 1e300;
    for (let i = 0; i <= 256; i++) if (freq[i] && freq[i] <= v) { v = freq[i]; c1 = i; }
    v = 1e300;
    for (let i = 0; i <= 256; i++) if (freq[i] && freq[i] <= v && i !== c1) { v = freq[i]; c2 = i; }
    if (c2 < 0) break;
    freq[c1] += freq[c2]; freq[c2] = 0;
    size[c1]++; while (others[c1] >= 0) { c1 = others[c1]; size[c1]++; }
    others[c1] = c2;
    size[c2]++; while (others[c2] >= 0) { c2 = others[c2]; size[c2]++; }
  }
  const bits = new Int32Array(33);
  for (let i = 0; i <= 256; i++) if (size[i]) bits[size[i]]++;
  for (let i = 32; i > 16; i--) {
    while (bits[i] > 0) { let j = i - 2; while (bits[j] === 0) j--; bits[i] -= 2; bits[i - 1]++; bits[j + 1] += 2; bits[j]--; }
  }
  let i = 16; while (bits[i] === 0) i--; bits[i]--;
  const vals = [];
  for (let l = 1; l <= 32; l++) for (let k = 0; k < 256; k++) if (size[k] === l) vals.push(k);
  return [Array.from(bits.subarray(1, 17)), vals];
}
let HDL = huff(DC_L), HDC = huff(DC_C), HAL = huff(AC_L), HAC = huff(AC_C);
let TDL = DC_L, TDC = DC_C, TAL = AC_L, TAC = AC_C;

let out = new Uint8Array(1 << 20), pos = 0, acc = 0, nbits = 0;
function ensure(n) { if (pos + n > out.length) { const o = new Uint8Array(Math.max(out.length * 2, pos + n)); o.set(out.subarray(0, pos)); out = o; } }
function bytes(arr) { ensure(arr.length); for (const b of arr) out[pos++] = b; }
function put(code, n) {                   // MSB first, with 0xFF byte stuffing
  acc = (acc << n) | (code & ((1 << n) - 1)); nbits += n;
  while (nbits >= 8) {
    const b = (acc >>> (nbits - 8)) & 255; nbits -= 8;
    if (pos + 2 > out.length) ensure(2);
    out[pos++] = b; if (b === 255) out[pos++] = 0;
  }
  acc &= (1 << nbits) - 1;
}
const nbit = (v) => { v = v < 0 ? -v : v; let n = 0; while (v) { n++; v >>= 1; } return n; };

const blk = new Int32Array(64);
// Packed plane: texel (x>>1, y) holds coefficients x&~1 and x|1, 12 bits each, +2048.
function loadBlock(buf, tw, bx, by) {
  for (let v = 0; v < 8; v++) {
    let o = ((by * 8 + v) * tw + bx * 4) * 4;
    for (let u = 0; u < 8; u += 2, o += 4) {
      blk[v * 8 + u] = (buf[o] | (buf[o + 1] << 8)) - 2048;
      blk[v * 8 + u + 1] = (buf[o + 2] | (buf[o + 3] << 8)) - 2048;
    }
  }
}
// Statistics pass: count the symbols encodeBlock would emit.
function countBlock(prev, dc, ac) {
  dc[nbit(blk[0] - prev)]++;
  let run = 0;
  for (let k = 1; k < 64; k++) {
    const v = blk[ZZ[k]];
    if (v === 0) { run++; continue; }
    while (run > 15) { ac[0xf0]++; run -= 16; }
    ac[(run << 4) | nbit(v)]++; run = 0;
  }
  if (run) ac[0]++;
  return blk[0];
}
function encodeBlock(prev, dc, ac) {
  const d = blk[0] - prev, n = nbit(d);
  put(dc.code[n], dc.len[n]);
  if (n) put(d < 0 ? d + (1 << n) - 1 : d, n);
  let run = 0;
  for (let k = 1; k < 64; k++) {
    const v = blk[ZZ[k]];
    if (v === 0) { run++; continue; }
    while (run > 15) { put(ac.code[0xf0], ac.len[0xf0]); run -= 16; }
    const s = nbit(v), sym = (run << 4) | s;
    put(ac.code[sym], ac.len[sym]);
    put(v < 0 ? v + (1 << s) - 1 : v, s);
    run = 0;
  }
  if (run) put(ac.code[0], ac.len[0]);
  return blk[0];
}
function header(qy, qc) {
  bytes([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  bytes([0xff, 0xdb, 0, 132, 0]); bytes(ZZ.map((i) => qy[i])); bytes([1]); bytes(ZZ.map((i) => qc[i]));
  bytes([0xff, 0xc0, 0, 17, 8, H >> 8, H & 255, W >> 8, W & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  const dht = (cls, t) => { bytes([cls, ...t[0], ...t[1]]); return 17 + t[1].length; };
  const n = 2 + (17 + TDL[1].length) + (17 + TAL[1].length) + (17 + TDC[1].length) + (17 + TAC[1].length);
  bytes([0xff, 0xc4, n >> 8, n & 255]); dht(0x00, TDL); dht(0x10, TAL); dht(0x01, TDC); dht(0x11, TAC);
  bytes([0xff, 0xda, 0, 12, 3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);
}
function scan(y, cb, cr, fy, fc) {
  const ty = YW / 2, tc = CW / 2;
  let py = 0, pb = 0, pr = 0;
  for (let my = 0; my < MY; my++) {
    for (let mx = 0; mx < MX; mx++) {
      loadBlock(y, ty, mx * 2, my * 2); py = fy(py);
      loadBlock(y, ty, mx * 2 + 1, my * 2); py = fy(py);
      loadBlock(y, ty, mx * 2, my * 2 + 1); py = fy(py);
      loadBlock(y, ty, mx * 2 + 1, my * 2 + 1); py = fy(py);
      loadBlock(cb, tc, mx, my); pb = fc(pb, 0);
      loadBlock(cr, tc, mx, my); pr = fc(pr, 1);
    }
  }
}
function encode(y, cb, cr, qy, qc, optimize) {
  if (optimize) {
    const dl = new Int32Array(256), al = new Int32Array(256), dc = new Int32Array(256), ac = new Int32Array(256);
    scan(y, cb, cr, (p) => countBlock(p, dl, al), (p) => countBlock(p, dc, ac));
    TDL = optimal(dl); TAL = optimal(al); TDC = optimal(dc); TAC = optimal(ac);
    HDL = huff(TDL); HAL = huff(TAL); HDC = huff(TDC); HAC = huff(TAC);
  } else {
    TDL = DC_L; TDC = DC_C; TAL = AC_L; TAC = AC_C;
    HDL = huff(DC_L); HDC = huff(DC_C); HAL = huff(AC_L); HAC = huff(AC_C);
  }
  pos = 0; acc = 0; nbits = 0;
  header(qy, qc);
  const ty = YW / 2, tc = CW / 2;
  let py = 0, pb = 0, pr = 0;
  for (let my = 0; my < MY; my++) {
    for (let mx = 0; mx < MX; mx++) {
      loadBlock(y, ty, mx * 2, my * 2); py = encodeBlock(py, HDL, HAL);
      loadBlock(y, ty, mx * 2 + 1, my * 2); py = encodeBlock(py, HDL, HAL);
      loadBlock(y, ty, mx * 2, my * 2 + 1); py = encodeBlock(py, HDL, HAL);
      loadBlock(y, ty, mx * 2 + 1, my * 2 + 1); py = encodeBlock(py, HDL, HAL);
      loadBlock(cb, tc, mx, my); pb = encodeBlock(pb, HDC, HAC);
      loadBlock(cr, tc, mx, my); pr = encodeBlock(pr, HDC, HAC);
    }
  }
  if (nbits) put(0x7f, 8 - nbits);       // pad with ones
  bytes([0xff, 0xd9]);
  return out.slice(0, pos);
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    const t0 = performance.now();
    const jpg = encode(new Uint8Array(m.y), new Uint8Array(m.cb), new Uint8Array(m.cr), m.qy, m.qc, m.optimize !== false);
    const t1 = performance.now();
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', jpg));
    const sha = Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
    self.postMessage({ id: m.id, jpg: jpg.buffer, sha, ms: t1 - t0 }, [jpg.buffer]);
  } catch (err) {
    self.postMessage({ id: m.id, error: String(err && err.message || err) });
  }
};
