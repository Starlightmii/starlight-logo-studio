// Sweet Logo Studio: slot BMP encode/decode, hashing and gzip helpers.
// Works in the manager WebView and in Node (for tools/test_build.py).
(function (root) {
  'use strict';
  const W = 1080, H = 2400, ROW = W * 3, HDR = 54, BMP_SIZE = HDR + ROW * H;
  // The reference header from data/layout.json (identical in every slot of the six packs).
  const HEADER_HEX = '424d36a776000000000036000000280000003804000060090000' +
    '010018000000000000a7760000000000000000000000000000000000';
  const HEADER = new Uint8Array(HEADER_HEX.match(/../g).map((h) => parseInt(h, 16)));

  // rgba: Uint8ClampedArray or Uint8Array of W*H*4 (top-down, as from getImageData).
  // Returns the 7,776,054 byte slot BMP: reference header, then bottom-up BGR rows.
  function encodeSlot(rgba) {
    if (rgba.length !== W * H * 4) throw new Error('image must be 1080 x 2400');
    const out = new Uint8Array(BMP_SIZE);
    out.set(HEADER, 0);
    for (let y = 0; y < H; y++) {
      let s = (H - 1 - y) * W * 4;
      let d = HDR + y * ROW;
      for (let x = 0; x < W; x++, s += 4, d += 3) {
        out[d] = rgba[s + 2];
        out[d + 1] = rgba[s + 1];
        out[d + 2] = rgba[s];
      }
    }
    return out;
  }

  // Any accepted slot BMP (pixel offset 54, 24 bpp, bottom-up) -> top-down RGBA.
  function decodeSlot(bmp) {
    if (bmp.length < BMP_SIZE || bmp[0] !== 0x42 || bmp[1] !== 0x4d) throw new Error('not a slot BMP');
    const rgba = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      let s = HDR + (H - 1 - y) * ROW;
      let d = y * W * 4;
      for (let x = 0; x < W; x++, s += 3, d += 4) {
        rgba[d] = bmp[s + 2];
        rgba[d + 1] = bmp[s + 1];
        rgba[d + 2] = bmp[s];
        rgba[d + 3] = 255;
      }
    }
    return rgba;
  }

  async function sha256Hex(bytes) {
    const d = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function streamBytes(bytes, transform) {
    const stream = new Blob([bytes]).stream().pipeThrough(transform);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const gzip = (bytes) => streamBytes(bytes, new CompressionStream('gzip'));
  const gunzip = (bytes) => streamBytes(bytes, new DecompressionStream('gzip'));

  function toBase64(bytes) {
    let s = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) s += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    return btoa(s);
  }
  function fromBase64(b64) {
    const s = atob(b64);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  const api = { W, H, BMP_SIZE, HEADER, encodeSlot, decodeSlot, sha256Hex, gzip, gunzip, toBase64, fromBase64 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SLSBmp = api;
})(typeof window !== 'undefined' ? window : globalThis);
