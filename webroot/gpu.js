// Sweet Logo Studio GPU frame engine (WebGL2).
// 1. Composite: the decoded video frame (hardware decoder -> GPU texture, no copy
//    through the CPU) is fitted, scaled and offset onto the 1080 x 2400 canvas with
//    the background colour and footer overlay.
// 2. JPEG transform: colour conversion (RGB -> YCbCr), 4:2:0 chroma subsampling,
//    the 8 x 8 DCT and quantisation run as fragment shaders. Only the quantised
//    coefficients are read back; jpegw.js does the (sequential) Huffman pass.
// create() returns null when WebGL2 or float render targets are missing; the
// caller then falls back to canvas.toBlob.
(function (root) {
  'use strict';
  const W = 1080, H = 2400;
  const YW = 1088, YH = 2400;            // luma plane padded to whole 16 x 16 MCUs
  const CW = 544, CH = 1200;             // chroma planes (4:2:0)
  const BASE_Y = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
    18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
  const BASE_C = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99];
  function quantTables(quality) {
    const q = Math.max(1, Math.min(100, Math.round(quality * 100)));
    const s = q < 50 ? 5000 / q : 200 - q * 2;
    const f = (b) => b.map((v) => Math.max(1, Math.min(255, Math.floor((v * s + 50) / 100))));
    return { y: f(BASE_Y), c: f(BASE_C) };
  }

  const VS = `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;
  // Output row y of every offscreen target is image row y counted from the top.
  const FS_COMP = `#version 300 es
precision highp float;
uniform sampler2D src; uniform sampler2D ov;
uniform vec4 rect; uniform vec3 bg; uniform int hasSrc; uniform int hasOv;
out vec4 o;
void main(){
  vec2 p = gl_FragCoord.xy;
  vec3 c = bg;
  if (hasSrc == 1) {
    vec2 uv = (p - rect.xy) / rect.zw;
    if (uv.x >= 0.0 && uv.y >= 0.0 && uv.x <= 1.0 && uv.y <= 1.0) c = texture(src, uv).rgb;
  }
  if (hasOv == 1) { vec4 v = texture(ov, p / vec2(${W}.0, ${H}.0)); c = mix(c, v.rgb, v.a); }
  o = vec4(c, 1.0);
}`;
  const FS_SHOW = `#version 300 es
precision highp float;
uniform sampler2D comp; uniform vec2 view; out vec4 o;
void main(){ vec2 uv = gl_FragCoord.xy / view; o = vec4(texture(comp, vec2(uv.x, 1.0 - uv.y)).rgb, 1.0); }`;
  const FS_ROW = `#version 300 es
precision highp float;
uniform sampler2D comp; uniform int plane;
out vec4 o;
const float PI = 3.14159265358979;
float px(ivec2 q){
  vec3 rgb;
  if (plane == 0) rgb = texelFetch(comp, min(q, ivec2(${W - 1}, ${H - 1})), 0).rgb;
  else {
    ivec2 s = q * 2;
    rgb = texelFetch(comp, min(s, ivec2(${W - 1}, ${H - 1})), 0).rgb + texelFetch(comp, min(s + ivec2(1, 0), ivec2(${W - 1}, ${H - 1})), 0).rgb
        + texelFetch(comp, min(s + ivec2(0, 1), ivec2(${W - 1}, ${H - 1})), 0).rgb + texelFetch(comp, min(s + ivec2(1, 1), ivec2(${W - 1}, ${H - 1})), 0).rgb;
    rgb *= 0.25;
  }
  rgb *= 255.0;
  if (plane == 0) return dot(rgb, vec3(0.299, 0.587, 0.114)) - 128.0;
  if (plane == 1) return dot(rgb, vec3(-0.168736, -0.331264, 0.5));
  return dot(rgb, vec3(0.5, -0.418688, -0.081312));
}
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  int u = p.x & 7; int bx = p.x - u;
  float s = 0.0;
  for (int k = 0; k < 8; k++) s += px(ivec2(bx + k, p.y)) * cos(float((2 * k + 1) * u) * PI / 16.0);
  o = vec4(s * (u == 0 ? 0.353553391 : 0.5), 0.0, 0.0, 1.0);
}`;
  const FS_COL = `#version 300 es
precision highp float;
uniform sampler2D rows; uniform float Q[64];
out vec4 o;
const float PI = 3.14159265358979;
float coef(int x, int y){
  int v = y & 7; int by = y - v;
  float s = 0.0;
  for (int k = 0; k < 8; k++) s += texelFetch(rows, ivec2(x, by + k), 0).r * cos(float((2 * k + 1) * v) * PI / 16.0);
  s *= (v == 0 ? 0.353553391 : 0.5);
  return clamp(floor(s / Q[v * 8 + (x & 7)] + 0.5), -2047.0, 2047.0) + 2048.0;
}
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  float a = coef(p.x * 2, p.y), b = coef(p.x * 2 + 1, p.y);
  float ah = floor(a / 256.0), bh = floor(b / 256.0);
  o = vec4(a - ah * 256.0, ah, b - bh * 256.0, bh) / 255.0;
}`;

  function create(previewCanvas) {
    const canvas = previewCanvas || document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false, alpha: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    if (!gl) return null;
    const floatRT = gl.getExtension('EXT_color_buffer_float');
    if (!floatRT) return null;
    const info = (() => {
      const d = gl.getExtension('WEBGL_debug_renderer_info');
      return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    })();

    function prog(fs) {
      const mk = (type, src) => {
        const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s));
        return s;
      };
      const p = gl.createProgram();
      gl.attachShader(p, mk(gl.VERTEX_SHADER, VS)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
      gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(p));
      const u = {};
      const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); const name = a.name.replace(/\[0\]$/, ''); u[name] = gl.getUniformLocation(p, a.name); }
      return { p, u };
    }
    let P;
    try { P = { comp: prog(FS_COMP), show: prog(FS_SHOW), row: prog(FS_ROW), col: prog(FS_COL) }; } catch (e) { console.warn(e); return null; }

    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    function tex(w, h, ifmt, fmt, type, filter) {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      if (w) gl.texStorage2D(gl.TEXTURE_2D, 1, ifmt, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter || gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter === gl.LINEAR_MIPMAP_LINEAR ? gl.LINEAR : (filter || gl.NEAREST));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    }
    function fbo(t) {
      const f = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('framebuffer incomplete');
      return f;
    }
    let T;
    try {
      const compT = tex(W, H, gl.RGBA8, 0, 0, gl.LINEAR);
      const rowY = tex(YW, YH, gl.R32F), rowC = tex(CW, CH, gl.R32F);
      const outY = tex(YW / 2, YH, gl.RGBA8), outC = tex(CW / 2, CH, gl.RGBA8);
      T = {
        src: tex(0, 0, 0, 0, 0, gl.LINEAR_MIPMAP_LINEAR), ov: tex(0, 0, 0, 0, 0, gl.LINEAR),
        comp: compT, compF: fbo(compT),
        rowY, rowYF: fbo(rowY), rowC, rowCF: fbo(rowC),
        outY, outYF: fbo(outY), outC, outCF: fbo(outC),
      };
    } catch (e) { console.warn(e); return null; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    let layout = { rect: [0, 0, W, H], bg: [0, 0, 0], hasOv: 0 };
    let q = quantTables(0.85);
    const bufY = new Uint8Array(YW / 2 * YH * 4), bufCb = new Uint8Array(CW / 2 * CH * 4), bufCr = new Uint8Array(CW / 2 * CH * 4);

    function draw(target, w, h) { gl.bindFramebuffer(gl.FRAMEBUFFER, target); gl.viewport(0, 0, w, h); gl.drawArrays(gl.TRIANGLES, 0, 3); }

    const api = {
      renderer: info,
      canvas,
      setQuality(v) { q = quantTables(v); },
      quant() { return q; },
      // rect: [dx, dy, dw, dh] in output pixels; bg: '#rrggbb'; overlay: canvas or null
      setLayout(rect, bg, overlay) {
        const n = parseInt(String(bg || '#000000').slice(1), 16);
        layout = { rect, bg: [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255], hasOv: overlay ? 1 : 0 };
        if (overlay) {
          gl.bindTexture(gl.TEXTURE_2D, T.ov);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, overlay);
        }
      },
      // Upload a frame (video element, VideoFrame, ImageBitmap, canvas) and composite it.
      composite(source) {
        gl.bindTexture(gl.TEXTURE_2D, T.src);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.useProgram(P.comp.p);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.src); gl.uniform1i(P.comp.u.src, 0);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, T.ov); gl.uniform1i(P.comp.u.ov, 1);
        gl.uniform4fv(P.comp.u.rect, layout.rect);
        gl.uniform3fv(P.comp.u.bg, layout.bg);
        gl.uniform1i(P.comp.u.hasSrc, source ? 1 : 0);
        gl.uniform1i(P.comp.u.hasOv, layout.hasOv);
        draw(T.compF, W, H);
        gl.activeTexture(gl.TEXTURE0);
      },
      // Draw the last composite into the visible canvas (live preview).
      show() {
        gl.useProgram(P.show.p);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.comp); gl.uniform1i(P.show.u.comp, 0);
        gl.uniform2f(P.show.u.view, canvas.width, canvas.height);
        draw(null, canvas.width, canvas.height);
      },
      // DCT + quantisation of the last composite. Returns packed coefficient planes
      // (copies, safe to transfer to a worker).
      transform() {
        gl.activeTexture(gl.TEXTURE0);
        const planes = [[0, T.rowYF, YW, YH, T.outYF, bufY, q.y], [1, T.rowCF, CW, CH, T.outCF, bufCb, q.c], [2, T.rowCF, CW, CH, T.outCF, bufCr, q.c]];
        for (const [pl, rowF, pw, ph, outF, buf, qt] of planes) {
          gl.useProgram(P.row.p);
          gl.bindTexture(gl.TEXTURE_2D, T.comp); gl.uniform1i(P.row.u.comp, 0); gl.uniform1i(P.row.u.plane, pl);
          draw(rowF, pw, ph);
          gl.useProgram(P.col.p);
          gl.bindTexture(gl.TEXTURE_2D, pl === 0 ? T.rowY : T.rowC); gl.uniform1i(P.col.u.rows, 0);
          gl.uniform1fv(P.col.u.Q, qt);
          draw(outF, pw / 2, ph);
          gl.readPixels(0, 0, pw / 2, ph, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return { y: bufY.slice(), cb: bufCb.slice(), cr: bufCr.slice() };
      },
      // RGBA pixels of the last composite (top row first), for the logo BMP.
      pixels() {
        const out = new Uint8Array(W * H * 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, T.compF);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, out);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return out;
      },
      lost: () => gl.isContextLost(),
      dispose() { const e = gl.getExtension('WEBGL_lose_context'); if (e) e.loseContext(); },
    };
    return api;
  }

  root.SLSGpu = { create, quantTables, W, H, YW, YH, CW, CH };
})(window);
