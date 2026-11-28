// Sweet Logo Studio WebUI. All root work goes through scripts/logo_tool.sh.
(function () {
  'use strict';
  const MOD = '/data/adb/modules/sweet_logo_studio';
  const DATA = '/data/adb/sweet_logo_studio';
  const SD_IMPORT = '/sdcard/SweetLogoStudio/import';
  const TOOL = 'sh ' + MOD + '/scripts/logo_tool.sh';
  const BASE = ((document.currentScript && document.currentScript.src) || location.href).replace(/[^/]*$/, '');
  const B = window.SLSBmp;
  const W = B.W, H = B.H;
  const MAX_VIDEO_SECONDS = 60;
  const MAX_BLOB_BYTES = 300 * 1024 * 1024;
  const READ_CHUNK = 786432;         // bytes per chunk read from the device (matches logo_tool.sh)
  const FRAME_QUALITY = 0.85;        // JPEG quality of boot animation frames
  const SLOT_NOTES = [
    'Boot logo for a locked bootloader.',
    'Shown in fastboot mode (Volume Down + Power).',
    'Boot logo for an unlocked bootloader. This is the one your phone shows.',
    'Shown only when the system is damaged.',
  ];
  const VIEWS = ['library', 'import', 'device'];
  const TITLES = { library: 'Your Logos', import: 'Import', device: 'Device' };

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const S = { info: null, entries: [], anims: [], animState: {}, previews: new Map(), animPreviews: new Map(), slotCache: new Map(), busy: false, filter: 'all', page: 0, detailId: null, debug: true };
  let pvRaf = 0, pvT0 = 0, pvTimeout = 0;
  const icon = (id, cls) => '<svg class="icon' + (cls ? ' ' + cls : '') + '"><use href="#i-' + id + '"/></svg>';

  // ------------------------------------------------------------ shell
  const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
  async function tool(...args) {
    let r;
    try { r = await KSU.exec(TOOL + ' ' + args.map(q).join(' ')); } catch (e) {
      return { ok: false, error: 'no_bridge', message: String(e.message || e) };
    }
    const lines = String(r.stdout || '').trim().split('\n');
    try { return JSON.parse(lines[lines.length - 1]); } catch (e) {
      return { ok: false, error: 'bad_output', message: (r.stderr || r.stdout || 'no output').slice(0, 400) };
    }
  }
  function jslog(msg, level) {
    const m = String(msg == null ? '' : msg).slice(0, 480);
    try { if (level === 'warn') console.warn('[sls] ' + m); else if (level === 'err') console.error('[sls] ' + m); else console.log('[sls] ' + m); } catch (e) {}
    return tool('jslog', m).catch(() => {});
  }
  function initlog(step, ok, extra) { S.debug && jslog('init:' + step + '=' + (ok ? 'ok' : 'ERR') + (extra ? ' ' + extra : '')); }
  window.addEventListener('error', (e) => jslog('error: ' + e.message + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno));
  window.addEventListener('unhandledrejection', (e) => jslog('rejection: ' + (e.reason && (e.reason.stack || e.reason.message) || e.reason)));

  // ------------------------------------------------------------ ui helpers
  // Activity pill: drops in from the top with a spring, shows what happened
  // (spinner while working, check on success, alert on failure), swipe up to dismiss.
  let snackTimer = 0;
  const reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const haptic = (p) => { try { if (navigator.vibrate) navigator.vibrate(p || 8); } catch (e) { /* not allowed */ } };
  function snackKind(msg, ms) {
    if (/^(failed|cannot|not set|rejected|export failed|restore failed|upload failed)/i.test(msg) || /failed:/i.test(msg)) return 'err';
    if ((ms || 0) >= 30000 || /…$/.test(msg)) return 'busy';
    return 'ok';
  }
  function snack(msg, ms, kind) {
    const el = $('#snack');
    const k = kind || snackKind(msg, ms);
    const ic = k === 'busy' ? '<i class="spin"></i>' : icon(k === 'err' ? 'alert' : 'check');
    const same = !el.hidden && el.dataset.k === k;
    el.dataset.k = k;
    el.className = 'snack k-' + k;
    el.innerHTML = '<span class="bub">' + ic + '</span><span class="tx">' + esc(msg) + '</span>';
    if (!same) { el.hidden = false; el.classList.remove('in'); void el.offsetWidth; }
    el.classList.add('in');
    if (!same && k !== 'busy') haptic(k === 'err' ? [12, 40, 12] : 8);
    clearTimeout(snackTimer);
    snackTimer = setTimeout(hideSnack, ms || 3200);
  }
  function hideSnack() {
    const el = $('#snack');
    if (el.hidden) return;
    el.classList.remove('in'); el.classList.add('out');
    setTimeout(() => { el.hidden = true; el.classList.remove('out'); }, 260);
  }
  (function snackSwipe() {
    const el = $('#snack'); let y0 = null;
    el.addEventListener('touchstart', (e) => { y0 = e.touches[0].clientY; el.style.transition = 'none'; }, { passive: true });
    el.addEventListener('touchmove', (e) => { if (y0 == null) return; const d = Math.min(0, e.touches[0].clientY - y0); el.style.transform = 'translate3d(0,' + d + 'px,0)'; }, { passive: true });
    el.addEventListener('touchend', (e) => {
      if (y0 == null) return;
      const d = e.changedTouches[0].clientY - y0; y0 = null; el.style.transition = ''; el.style.transform = '';
      if (d < -24) { clearTimeout(snackTimer); hideSnack(); }
    });
  })();
  // Confetti burst for finished actions (canvas, transform-free, ~1 s, GPU-cheap).
  function celebrate(origin) {
    if (reduceMotion) return;
    const c = document.createElement('canvas'), dpr = Math.min(2, devicePixelRatio || 1);
    c.className = 'confetti'; c.width = innerWidth * dpr; c.height = innerHeight * dpr;
    document.body.appendChild(c);
    const x = c.getContext('2d'); x.scale(dpr, dpr);
    const r = origin ? origin.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
    const ox = r.left + r.width / 2, oy = r.top + r.height / 2;
    const cols = ['#E4FF3C', '#7CF29A', '#FFFFFF', '#8AB4FF', '#FFB547'];
    const ps = Array.from({ length: 70 }, () => { const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.4, v = 6 + Math.random() * 9;
      return { x: ox, y: oy, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.4, w: 5 + Math.random() * 5, h: 8 + Math.random() * 6, c: cols[(Math.random() * cols.length) | 0] }; });
    const t0 = performance.now();
    (function f(t) {
      const k = (t - t0) / 1100;
      x.clearRect(0, 0, innerWidth, innerHeight);
      for (const p of ps) { p.vy += 0.35; p.vx *= 0.985; p.x += p.vx; p.y += p.vy; p.r += p.vr;
        x.save(); x.globalAlpha = Math.max(0, 1 - k); x.translate(p.x, p.y); x.rotate(p.r); x.fillStyle = p.c; x.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); x.restore(); }
      if (k < 1) requestAnimationFrame(f); else c.remove();
    })(t0);
    haptic([10, 30, 18]);
  }
  // Count a number up inside an element (micro feedback on stats).
  function countUp(el, to, suffix) {
    const from = parseFloat(el.textContent) || 0;
    if (reduceMotion || from === to) { el.textContent = to + (suffix || ''); return; }
    const t0 = performance.now(), d = 420;
    (function f(t) { const k = Math.min(1, (t - t0) / d), e = 1 - Math.pow(1 - k, 3);
      el.textContent = Math.round(from + (to - from) * e) + (suffix || ''); if (k < 1) requestAnimationFrame(f); })(t0);
  }
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDate = (t) => (t ? new Date(t * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');
  const fmtSize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n > 1024 ? Math.round(n / 1024) + ' KB' : n + ' B');
  const fmtTime = (s) => (s >= 60 ? Math.floor(s / 60) + ' min ' + Math.round(s % 60) + ' s' : Math.max(1, Math.round(s)) + ' s');
  const sourceLabel = (s) => ({ original: 'Original', pack: 'Built-in', zip: 'Splash zip', img: 'logo.img', image: 'Picture', video: 'Video frame', detected: 'Detected' })[s] || s;
  const isMine = (e) => ['zip', 'img', 'image', 'video'].includes(e.source);

  function sheet(html) {
    const sh = $('#sheet'), m = $('#modal');
    const wasOpen = !m.hidden && !m.classList.contains('closing');
    sh.innerHTML = '<div class="grab"></div>' + html;
    m.classList.remove('closing');
    if (!wasOpen) { m.hidden = false; sh.style.transform = ''; sh.classList.remove('enter'); void sh.offsetWidth; sh.classList.add('enter'); }
    else { sh.classList.remove('morph'); void sh.offsetWidth; sh.classList.add('morph'); }
    return sh;
  }
  function closeSheet() {
    const m = $('#modal'), sh = $('#sheet');
    if (m.hidden || m.classList.contains('closing')) return;
    m.classList.add('closing');
    setTimeout(() => { if (!m.classList.contains('closing')) return; m.hidden = true; m.classList.remove('closing'); sh.innerHTML = ''; sh.style.transform = ''; }, 240);
  }
  (function sheetDrag() {
    const sh = $('#sheet'); let y0 = null, dy = 0, t0 = 0;
    sh.addEventListener('touchstart', (e) => {
      if (S.busy || sh.scrollTop > 0) { y0 = null; return; }
      y0 = e.touches[0].clientY; dy = 0; t0 = performance.now();
    }, { passive: true });
    sh.addEventListener('touchmove', (e) => {
      if (y0 == null) return;
      dy = e.touches[0].clientY - y0;
      if (dy <= 0) { sh.style.transform = ''; return; }
      e.preventDefault();
      sh.classList.add('drag');
      sh.style.transform = 'translate3d(0,' + dy + 'px,0)';
    }, { passive: false });
    sh.addEventListener('touchend', () => {
      if (y0 == null) return;
      y0 = null; sh.classList.remove('drag');
      const v = dy / Math.max(1, performance.now() - t0);
      if (dy > 120 || (dy > 30 && v > 0.6)) { sh.style.transform = 'translate3d(0,100%,0)'; haptic(6); closeSheet(); }
      else sh.style.transform = '';
    });
  })();
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' && !S.busy) closeSheet(); });

  function confirmBox(title, text, okLabel, danger) {
    return new Promise((resolve) => {
      const b = sheet('<h3>' + esc(title) + '</h3><p class="lede">' + text + '</p><div class="acts">' +
        '<button class="btn neutral" data-a="no" type="button">Cancel</button>' +
        '<button class="btn ' + (danger ? 'outline-danger' : 'accent') + '" data-a="yes" type="button">' + esc(okLabel) + '</button></div>');
      b.querySelector('[data-a=no]').onclick = () => { closeSheet(); resolve(false); };
      b.querySelector('[data-a=yes]').onclick = () => { closeSheet(); resolve(true); };
    });
  }
  function promptBox(title, value) {
    return new Promise((resolve) => {
      const b = sheet('<h3>' + esc(title) + '</h3><input type="text" class="text" maxlength="40" id="pbIn">' +
        '<div class="acts"><button class="btn neutral" data-a="no" type="button">Cancel</button>' +
        '<button class="btn accent" data-a="yes" type="button">Save</button></div>');
      const inp = b.querySelector('#pbIn'); inp.value = value || ''; inp.focus();
      b.querySelector('[data-a=no]').onclick = () => { closeSheet(); resolve(null); };
      b.querySelector('[data-a=yes]').onclick = () => { const v = inp.value; closeSheet(); resolve(v); };
    });
  }
  function setRangeFill(el) { el.style.setProperty('--p', ((el.value - el.min) / (el.max - el.min)) * 100 + '%'); }
  function segSet(sel, v) {
    const seg = document.querySelector(sel); if (!seg) return;
    const bs = Array.from(seg.querySelectorAll('button'));
    let idx = 0;
    bs.forEach((b, i) => { const on = b.dataset.v === String(v); b.classList.toggle('on', on); if (on) idx = i; });
    seg.style.setProperty('--n', String(bs.length)); seg.style.setProperty('--k', String(idx));
    if (!seg.querySelector('.thumb')) seg.insertAdjacentHTML('afterbegin', '<i class="thumb"></i>');
  }
  function segVal(sel) { const b = document.querySelector(sel + ' button.on'); return b ? b.dataset.v : null; }

  // ------------------------------------------------------------ webview -> device upload engine
  // The manager passes commands to a root shell; chunk size is probed once
  // (large chunks when the command goes through the shell's stdin, 90 KB when
  // it is passed as an argument limited to 128 KiB).
  let CHUNK = 0;
  async function chunkSize() {
    if (CHUNK) return CHUNK;
    try {
      const n = 3 * (1 << 20);
      const r = await KSU.exec("printf '%s' '" + 'A'.repeat(n) + "' | wc -c");
      CHUNK = r.errno === 0 && parseInt(String(r.stdout).trim(), 10) === n ? 1000000 : 90000;
    } catch (e) { CHUNK = 90000; }
    jslog('upload chunk size ' + CHUNK);
    return CHUNK;
  }
  // Write bytes to an absolute path on the device (paths are built by this script only).
  async function uploadToPath(bytes, path, onProgress) {
    const ch = await chunkSize();
    const b64 = B.toBase64(bytes);
    if (b64.length <= ch) {
      const r = await KSU.exec("printf '%s' '" + b64 + "' | base64 -d > " + q(path));
      if (r.errno !== 0) throw new Error('write failed: ' + (r.stderr || r.errno));
      if (onProgress) onProgress(1);
      return;
    }
    const tmp = path + '.b64';
    let r = await KSU.exec(': > ' + q(tmp));
    if (r.errno !== 0) throw new Error('cannot create ' + tmp);
    for (let i = 0; i < b64.length; i += ch) {
      r = await KSU.exec("printf '%s' '" + b64.slice(i, i + ch) + "' >> " + q(tmp));
      if (r.errno !== 0) throw new Error('write failed: ' + (r.stderr || r.errno));
      if (onProgress) onProgress(Math.min(1, (i + ch) / b64.length));
    }
    r = await KSU.exec('base64 -d ' + q(tmp) + ' > ' + q(path) + ' && rm -f ' + q(tmp));
    if (r.errno !== 0) throw new Error('decode failed: ' + (r.stderr || r.errno));
  }
  // Library uploads (slot BMP, preview) go through logo_tool.sh, which checks the hash.
  async function upload(bytes, kind, sha, entryId, onProgress) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const tok = ('u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)).replace(/[^a-z0-9]/g, '');
      let r = await tool('up_begin', tok);
      if (!r.ok) throw new Error(r.message);
      const ch = await chunkSize();
      const b64 = B.toBase64(bytes);
      const path = DATA + '/tmp/up_' + tok + '.b64';
      for (let i = 0; i < b64.length; i += ch) {
        const res = await KSU.exec("printf '%s' '" + b64.slice(i, i + ch) + "' >> " + path);
        if (res.errno !== 0) throw new Error('upload write failed: ' + (res.stderr || res.errno));
        if (onProgress) onProgress(Math.min(1, (i + ch) / b64.length));
      }
      r = await tool('up_finish', tok, kind, sha, entryId || '');
      if (r.ok) return r;
      if (r.error !== 'hash_mismatch' || attempt === 1) throw new Error(r.message || r.error);
      jslog('upload hash mismatch, retrying once');
    }
    throw new Error('upload failed');
  }
  async function readChunks(cmd, arg, size, onProgress) {
    const n = Math.max(1, Math.ceil(size / READ_CHUNK));
    const parts = [];
    for (let i = 0; i < n; i++) {
      const r = await tool(cmd, arg, String(i));
      if (!r.ok) throw new Error(r.message || 'read failed');
      parts.push(B.fromBase64(r.data));
      if (onProgress) onProgress((i + 1) / n);
    }
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  async function getSlot(hash) {
    if (S.slotCache.has(hash)) {
      const v = S.slotCache.get(hash);
      S.slotCache.delete(hash); S.slotCache.set(hash, v);
      return v;
    }
    const p = (async () => {
      const info = await tool('slotsize', hash);
      if (!info.ok) throw new Error(info.message);
      const bmp = await B.gunzip(await readChunks('slotchunk', hash, info.size));
      try { return await createImageBitmap(new Blob([bmp], { type: 'image/bmp' })); } catch (e) { return new ImageData(B.decodeSlot(bmp), W, H); }
    })();
    S.slotCache.set(hash, p);
    while (S.slotCache.size > 6) S.slotCache.delete(S.slotCache.keys().next().value);
    try { return await p; } catch (e) { S.slotCache.delete(hash); throw e; }
  }
  async function canvasJpeg(canvas, q8) {
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', q8));
    return new Uint8Array(await blob.arrayBuffer());
  }
  async function makeThumbJpeg(source) {
    const c = document.createElement('canvas'); c.width = 270; c.height = 600;
    let src = source;
    if (source instanceof ImageData) {
      src = document.createElement('canvas'); src.width = W; src.height = H;
      src.getContext('2d').putImageData(source, 0, 0);
    }
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, 270, 600);
    return canvasJpeg(c, 0.86);
  }
  async function ensurePreview(entry) {
    if (S.previews.has(entry.id)) return S.previews.get(entry.id);
    if (entry.preview) {
      const r = await tool('preview', entry.id);
      if (r.ok) { S.previews.set(entry.id, r.data); return r.data; }
    }
    const jpg = await makeThumbJpeg(await getSlot(entry.slots[0]));
    await upload(jpg, 'preview', await B.sha256Hex(jpg), entry.id);
    const url = 'data:image/jpeg;base64,' + B.toBase64(jpg);
    S.previews.set(entry.id, url);
    return url;
  }
  async function animPreview(a) {
    if (S.animPreviews.has(a.id)) return S.animPreviews.get(a.id);
    // Always return an array. A sampled strip makes the tile play; a single
    // still is the fallback when the zip has no readable frames.
    let out = null;
    try {
      const r = await tool('anim_strip', a.id, '8');
      if (r.ok && Array.isArray(r.frames) && r.frames.length) out = r.frames;
    } catch (e) { /* fall through */ }
    if (!out) {
      const r = await tool('anim_preview', a.id);
      if (!r.ok) throw new Error(r.message || r.error);
      out = [r.data];
    }
    S.animPreviews.set(a.id, out);
    return out;
  }
  // Preview cache that survives reopening the WebUI (keyed by entry id + slot hash).
  const idb = (() => {
    let dbp = null;
    const open = () => dbp || (dbp = new Promise((res) => {
      try { const r = indexedDB.open('sls', 1); r.onupgradeneeded = () => r.result.createObjectStore('p'); r.onsuccess = () => res(r.result); r.onerror = () => res(null); } catch (e) { res(null); }
    }));
    const tx = async (mode, fn) => { const db = await open(); if (!db) return null; return new Promise((res) => { const t = db.transaction('p', mode); const q = fn(t.objectStore('p')); t.oncomplete = () => res(q && q.result); t.onerror = () => res(null); }); };
    return { get: (k) => tx('readonly', (st) => st.get(k)), set: (k, v) => tx('readwrite', (st) => st.put(v, k)) };
  })();
  // At most two preview reads run at once, and only for tiles near the screen.
  const thumbQ = { n: 0, list: [] };
  function thumbRun(job) { return new Promise((res, rej) => { thumbQ.list.push([job, res, rej]); thumbPump(); }); }
  function thumbPump() {
    while (thumbQ.n < 2 && thumbQ.list.length) {
      const [job, res, rej] = thumbQ.list.shift(); thumbQ.n++;
      job().then(res, rej).finally(() => { thumbQ.n--; thumbPump(); });
    }
  }
  const thumbIO = 'IntersectionObserver' in window ? new IntersectionObserver((es) => {
    for (const e of es) if (e.isIntersecting) { thumbIO.unobserve(e.target); const go = e.target.__load; e.target.__load = null; if (go) go(); }
  }, { rootMargin: '300px 0px' }) : null;
  function fillThumb(container, loader, badge, key) {
    const put = (urls, fresh) => {
      const list = (Array.isArray(urls) ? urls : [urls]).filter(Boolean);
      if (!list.length) { container.textContent = 'No preview'; return; }
      container.textContent = '';
      container.classList.remove('skel');
      if (container.__cycle) { clearInterval(container.__cycle); container.__cycle = null; }
      // Two stacked imgs: the incoming frame fades in over the outgoing one,
      // so stepping frames never flashes black and never shows a static tile.
      const mk = (src) => {
        const img = document.createElement('img'); img.alt = ''; img.decoding = 'async';
        img.className = 'lay'; img.src = src;
        img.onload = () => { container.classList.add('ready'); img.classList.add('on'); };
        return img;
      };
      let front = mk(list[0]);
      container.appendChild(front);
      if (badge) container.insertAdjacentHTML('beforeend', badge);
      if (list.length > 1 && !reduceMotion) {
        let i = 0;
        container.__cycle = setInterval(() => {
          if (!document.body.contains(container)) { clearInterval(container.__cycle); container.__cycle = null; return; }
          i = (i + 1) % list.length;
          const nxt = mk(list[i]);
          const prev = front;
          front = nxt;
          container.insertBefore(nxt, prev.nextSibling);
          const swap = () => {
            nxt.classList.add('on');
            // Remove every older layer once the new frame is fully faded in.
            setTimeout(() => {
              container.querySelectorAll('img.lay').forEach((el) => { if (el !== front) el.remove(); });
            }, 200);
          };
          if (nxt.complete && nxt.naturalWidth) swap();
          else nxt.addEventListener('load', swap, { once: true });
        }, 150);
      }
      if (fresh && key) idb.set(key, list);   // cache the WHOLE strip
    };
    const load = async () => {
      if (key) {
        const hit = await idb.get(key);
        // Old caches held a single string; upgrade those to arrays by refetching.
        if (Array.isArray(hit) && hit.length) { put(hit, false); return; }
      }
      try { put(await thumbRun(loader), true); } catch (err) { container.textContent = 'No preview'; jslog('preview: ' + err.message); }
    };
    container.textContent = ''; container.classList.add('skel');
    if (thumbIO) { container.__load = () => { container.classList.remove('skel'); load(); }; thumbIO.observe(container); }
    else load();
  }

  // ------------------------------------------------------------ data
  async function refresh() {
    const [info, list, anims] = await Promise.all([tool('info'), tool('list'), tool('anim_list')]);
    if (!info.ok) { fatal(info.message || info.error); initlog('refresh', false, info.message || info.error); return false; }
    S.info = info; S.entries = list.ok ? list.entries : []; S.anims = anims.ok ? anims.anims : []; S.animState = anims.ok ? anims : {};
    for (const fn of [['renderTop', renderTop], ['renderBanner', renderBanner], ['renderLibrary', renderLibrary], ['renderDevice', renderDevice]]) {
      try { if (fn[1]) fn[1](); initlog(fn[0], true); }
      catch (e) { jslog('render:' + fn[0] + ' ERR ' + e.message, 'err'); initlog(fn[0], false, e.message); }
    }
    try { if (!$('#detail').hidden && S.detailId) openDetail(S.detailId, true); } catch (e) { jslog('render:detail ERR ' + e.message, 'err'); }
    return true;
  }
  const entryById = (id) => S.entries.find((e) => e.id === id);
  const animById = (id) => S.anims.find((a) => a.id === id);
  const currentEntry = () => S.entries.find((e) => e.current) || entryById(S.info && S.info.current_entry);
  const linkedAnim = (entryId) => S.anims.filter((a) => a.logo_entry === entryId).sort((a, b) => b.created - a.created)[0];

  function fatal(msg) {
    const el = $('#banner');
    el.innerHTML = '<p><b>Cannot reach the root tool</b>' + esc(msg) + ' Open this page from the KernelSU manager (module WebUI) with root granted.</p>';
    el.hidden = false;
    $('#grid').innerHTML = '';
  }
  function renderTop() {
    const i = S.info;
    const dev = i.device_selected === 'auto' ? i.device_detected : i.device_selected;
    $('#devChipText').textContent = dev + (i.dry_run ? ' · dry run' : '');
    $('#devChip').classList.toggle('ok', !!i.backup_ok && !i.dry_run);
    $('#devChip').classList.toggle('dry', !!i.dry_run);
  }
  function renderBanner() {
    const i = S.info, el = $('#banner');
    const det = i.pending_detected, re = i.pending_reapply;
    const lb = S.animState.last_boot || '';
    if (!det && !lb.startsWith('disabled')) { el.hidden = true; return; }
    if (lb.startsWith('disabled') && !det) {
      el.innerHTML = '<p><b>Boot animation turned off</b>The last two boots did not finish, so the custom boot animation was switched off as a safety measure.</p>' +
        '<div class="acts"><button class="btn sm neutral" id="bnDismiss" type="button">OK</button></div>';
    } else if (det === 'invalid') {
      el.innerHTML = '<p><b>The logo partition changed</b>Something outside this app wrote a logo that does not match the known layout. Nothing was imported.</p>' +
        '<div class="acts"><button class="btn sm neutral" id="bnDismiss" type="button">OK</button></div>';
    } else {
      const d = entryById(det), r = entryById(re);
      el.innerHTML = '<p><b>The logo changed outside this app</b>Probably a firmware update or a recovery zip. Saved as "' + esc(d ? d.name : det) + '".' +
        (r ? ' Put ' + esc(r.name) + ' back?' : '') + '</p><div class="acts">' +
        (r ? '<button class="btn sm accent" id="bnReapply" type="button">Re-apply</button>' : '') +
        '<button class="btn sm neutral" id="bnDismiss" type="button">Dismiss</button></div>';
    }
    el.hidden = false;
    $('#bnDismiss').onclick = async () => { await tool('dismiss'); S.info.pending_detected = ''; S.animState.last_boot = ''; el.hidden = true; };
    const rb = $('#bnReapply');
    if (rb) rb.onclick = () => { const r = entryById(re); if (r) applyFlow(r); };
  }

  function sortedEntries() {
    const order = { original: 0, pack: 1 };
    return S.entries.slice().sort((a, b) => {
      const oa = order[a.source] ?? 2, ob = order[b.source] ?? 2;
      if (oa !== ob) return oa === 2 ? -1 : ob === 2 ? 1 : oa - ob;
      if (oa === 1) return a.name.localeCompare(b.name);
      return (b.created || 0) - (a.created || 0);
    });
  }
  function filtered() {
    const f = S.filter;
    return sortedEntries().filter((e) => {
      if (f === 'hidden') return e.hidden;
      if (e.hidden) return false;
      if (f === 'pack') return e.source === 'pack';
      if (f === 'mine') return isMine(e);
      if (f === 'detected') return e.source === 'detected' || e.source === 'original';
      return true;
    });
  }
  function renderLibrary() {
    const vis = S.entries.filter((e) => !e.hidden);
    const counts = {
      all: vis.length,
      pack: vis.filter((e) => e.source === 'pack').length,
      mine: vis.filter(isMine).length,
      detected: vis.filter((e) => e.source === 'detected' || e.source === 'original').length,
      hidden: S.entries.length - vis.length,
    };
    $$('#filterChips .chip').forEach((c) => {
      const f = c.dataset.f;
      c.classList.toggle('on', f === S.filter);
      c.hidden = f === 'hidden' && counts.hidden === 0 && S.filter !== 'hidden';
      c.innerHTML = esc({ all: 'All', pack: 'Built-in', mine: 'Mine', detected: 'Detected', hidden: 'Hidden' }[f]) + ' <span class="n">' + counts[f] + '</span>';
    });

    const cur = currentEntry(), hero = $('#hero');
    if (cur) {
      hero.innerHTML = '<div class="txt"><div><span class="badge">' + icon('check') + 'On your phone</span>' +
        '<h3>' + esc(cur.name) + '</h3><div class="meta">' + esc(sourceLabel(cur.source)) +
        (cur.applied_count ? ' · applied ' + esc(String(cur.applied_count)) + '×' : '') + ' · verified</div></div>' +
        '<span class="go">View screens' + icon('arrow', 'sm') + '</span></div><div class="th">Loading</div>';
      hero.onclick = () => { haptic(6); openDetail(cur.id, false, hero.querySelector('.th')); };
      hero.disabled = false;
      fillThumb(hero.querySelector('.th'), () => ensurePreview(cur), '', 'e:' + cur.id + ':' + cur.slots[0]);
    } else {
      hero.innerHTML = '<div class="txt"><div><span class="badge neutral">' + icon('alert') + 'Unknown logo</span>' +
        '<h3>Not in library</h3><div class="meta">The partition holds a logo this app has not seen. It is saved at the next boot.</div></div></div>';
      hero.onclick = null;
      hero.disabled = true;
    }
    hero.hidden = false;

    // Boot animations row
    const row = $('#animRow');
    $('#animHead').hidden = row.hidden = !S.anims.length;
    $('#animCount').textContent = S.anims.length ? (S.animState.active ? '1 active' : 'ROM default active') : '';
    row.innerHTML = '';
    S.anims.slice().sort((a, b) => b.created - a.created).forEach((a) => {
      const c = document.createElement('button');
      c.type = 'button'; c.className = 'anim' + (a.active ? ' active' : '');
      const _fps = Number(a.fps) > 0 ? Number(a.fps) : 30;
      const _fr = Number(a.frames) > 0 ? Number(a.frames) : 0;
      const _secs = _fr ? (_fr / _fps).toFixed(1) : '0.0';
      c.innerHTML = '<div class="th"></div><div><b>' + esc(a.name) + '</b><span>' + _secs + ' s · ' + esc(String(_fps)) + ' fps · ' + fmtSize(a.size) + '</span>' +
        (a.active ? '<span class="badge">' + icon('check') + 'Boot animation</span>' : '') + '</div>';
      fillThumb(c.querySelector('.th'), () => animPreview(a), icon('film'), 'a:' + a.id + ':' + (a.sha256 || a.created));
      c.onclick = () => animSheet(a.id);
      row.appendChild(c);
    });

    const list = filtered();
    const lc = $('#libCount'); countUp(lc, list.length, list.length === 1 ? ' logo' : ' logos');
    const grid = $('#grid');
    grid.innerHTML = list.length ? '' : '<p class="empty">Nothing here yet.</p>';
    for (const e of list) {
      const t = document.createElement('button');
      t.type = 'button';
      t.className = 'tile' + (e.current ? ' current' : '') + (e.hidden ? ' is-hidden' : '');
      t.style.setProperty('--i', String(Math.min(grid.childElementCount, 12)));
      t.innerHTML = '<div class="th">Loading</div><div class="nm">' + esc(e.name) + '</div><div class="mt">' +
        esc(sourceLabel(e.source)) + ' · ' + (e.applied_count ? e.applied_count + '× applied' : esc(fmtDate(e.created))) + '</div>';
      t.onclick = () => { haptic(6); openDetail(e.id, false, t.querySelector('.th')); };
      grid.appendChild(t);
      fillThumb(t.querySelector('.th'), () => ensurePreview(e), e.current ? '<span class="badge">' + icon('check') + 'On phone</span>' : '', 'e:' + e.id + ':' + e.slots[0]);
    }
  }
  $$('#filterChips .chip').forEach((c) => { c.onclick = () => { if (S.filter === c.dataset.f) return; haptic(6); S.filter = c.dataset.f; $('#grid').classList.remove('swap'); void $('#grid').offsetWidth; $('#grid').classList.add('swap'); renderLibrary(); }; });

  // ------------------------------------------------------------ pager: finger-tracking page swipes + liquid glass lens
  const track = $('#track'), lens = $('#lens'), pager = $('#pager');
  // pos is a fractional page index (0..2); the track and the lens follow it.
  // Only transforms change (compositor only, no layout or paint), at most once per frame.
  let posWant = null, posRaf = 0, lastPos = 0;
  function writePos() {
    posRaf = 0;
    const { pos, animate } = posWant;
    track.classList.toggle('settle', animate); lens.classList.toggle('settle', animate);
    const v = animate ? 0 : Math.min(0.35, Math.abs(pos - lastPos) * 6);   // stretch with speed
    lastPos = pos;
    track.style.transform = 'translate3d(' + (-pos * 100) + '%,0,0)';
    lens.style.transform = 'translate3d(' + (pos * 100) + '%,0,0) scale(' + (1 + v) + ',' + (1 - v * 0.35) + ')';
  }
  function setPos(pos, animate) {
    posWant = { pos, animate: !!animate };
    if (animate) { if (posRaf) cancelAnimationFrame(posRaf); writePos(); return; }
    if (!posRaf) posRaf = requestAnimationFrame(writePos);
  }
  function goPage(i, animate) {
    S.page = Math.max(0, Math.min(VIEWS.length - 1, i));
    setPos(S.page, animate !== false);
    const v = VIEWS[S.page];
    $$('.tab').forEach((t) => {
      const on = t.dataset.view === v, was = t.classList.contains('on');
      t.classList.toggle('on', on);
      if (on && !was) { t.classList.remove('pop'); void t.offsetWidth; t.classList.add('pop'); haptic(6); }
    });
    const st = $('#screenTitle');
    if (st.textContent !== TITLES[v]) { st.classList.remove('swap'); void st.offsetWidth; st.textContent = TITLES[v]; st.classList.add('swap'); }
    if (v === 'import') scanImports();
  }
  $$('.tab').forEach((t) => { t.onclick = () => goPage(VIEWS.indexOf(t.dataset.view)); });
  $('#devChip').onclick = () => goPage(2);
  (function pagerGestures() {
    let x0 = 0, y0 = 0, t0 = 0, mode = null, dx = 0;
    const width = () => pager.clientWidth || window.innerWidth;
    pager.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) { mode = 'ignore'; return; }
      const el = e.target;
      // Horizontal scrollers (chips, animation row, sliders) keep their own swipe.
      if (el.closest('.chips, .anim-row, input[type=range], .video-wrap')) { mode = 'ignore'; return; }
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = performance.now(); mode = null; dx = 0;
    }, { passive: true });
    pager.addEventListener('touchmove', (e) => {
      if (mode === 'ignore' || mode === 'v') return;
      const x = e.touches[0].clientX, y = e.touches[0].clientY;
      dx = x - x0;
      const dy = y - y0;
      if (!mode) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        mode = Math.abs(dx) > Math.abs(dy) * 1.15 ? 'h' : 'v';
        if (mode === 'v') return;
      }
      e.preventDefault();
      let p = S.page - dx / width();
      if (p < 0) p = p * 0.3;                                   // rubber band at the edges
      if (p > VIEWS.length - 1) p = VIEWS.length - 1 + (p - VIEWS.length + 1) * 0.3;
      setPos(p, false);
    }, { passive: false });
    const end = () => {
      if (mode !== 'h') { mode = null; return; }
      const v = dx / Math.max(1, performance.now() - t0);        // px per ms
      let target = S.page;
      if (dx < -width() * 0.28 || v < -0.45) target = S.page + 1;
      else if (dx > width() * 0.28 || v > 0.45) target = S.page - 1;
      mode = null;
      goPage(target, true);
    };
    pager.addEventListener('touchend', end);
    pager.addEventListener('touchcancel', end);
  })();

  // ------------------------------------------------------------ pushed screens with edge swipe back
  function pushOpen(el) {
    el.hidden = false;
    document.body.classList.add('pushed');
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('in')));
  }
  function pushClose(el, after) {
    el.classList.remove('in');
    const done = () => {
      el.hidden = true; el.removeEventListener('transitionend', done);
      if ($('#detail').hidden && $('#create').hidden) document.body.classList.remove('pushed');
      if (after) after();
    };
    el.addEventListener('transitionend', done);
    setTimeout(() => { if (!el.hidden && !el.classList.contains('in')) done(); }, 600);
  }
  function edgeBack(el, close) {
    let x0 = null, y0 = 0, t0 = 0, dx = 0, mode = null;
    el.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      if (t.clientX > 28 || S.busy) { x0 = null; return; }
      x0 = t.clientX; y0 = t.clientY; t0 = performance.now(); dx = 0; mode = null;
    }, { passive: true });
    el.addEventListener('touchmove', (e) => {
      if (x0 == null) return;
      const t = e.touches[0];
      dx = Math.max(0, t.clientX - x0);
      if (!mode) {
        if (dx < 6 && Math.abs(t.clientY - y0) < 6) return;
        mode = dx > Math.abs(t.clientY - y0) ? 'h' : 'v';
        if (mode === 'v') { x0 = null; return; }
        el.classList.add('drag');
      }
      e.preventDefault();
      el.style.transform = 'translateX(' + dx + 'px)';
    }, { passive: false });
    const end = () => {
      if (x0 == null || mode !== 'h') { x0 = null; return; }
      x0 = null;
      el.classList.remove('drag');
      el.style.transform = '';
      const v = dx / Math.max(1, performance.now() - t0);
      if (dx > el.clientWidth * 0.33 || v > 0.5) close(); else el.classList.add('in');
    };
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
  }

  // ------------------------------------------------------------ detail
  let dv = { slot: 0, compare: false };
  function buildSlots(entry, s13) {
    const s = entry.slots.slice();
    const o = entryById('original');
    if (s13 === 'original' && o) { s[1] = o.slots[1]; s[3] = o.slots[3]; }
    return s;
  }
  async function drawSlot(canvas, hash) {
    const ctx = canvas.getContext('2d');
    if (!hash) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); return; }
    try { const s = await getSlot(hash); if (s instanceof ImageData) ctx.putImageData(s, 0, 0); else ctx.drawImage(s, 0, 0, W, H); } catch (e) { jslog('drawSlot: ' + e.message); }
  }
  async function renderDetailMedia(dir) {
    const e = entryById(S.detailId); if (!e) return;
    const cur = currentEntry();
    const same = !cur || cur.id === e.id;
    const cmp = dv.compare && !same;
    $('#media').classList.toggle('cmp', cmp);
    $('#pvCurFig').hidden = !cmp;
    $('#compareBtn').classList.toggle('on', cmp);
    $('#actCompare').classList.toggle('on', cmp);
    segSet('#slotPills', dv.slot);
    const s13 = S.info.slot13_default || 'entry';
    $('#slotNote').textContent = SLOT_NOTES[dv.slot] + ((dv.slot === 1 || dv.slot === 3) && s13 === 'original' ? ' Applying uses the phone\'s original here (Device settings).' : '');
    const mi = $('#mediaIn');
    if (dir) { mi.style.transition = 'none'; mi.style.transform = 'translateX(' + (dir * 24) + 'px)'; mi.style.opacity = '0.4'; }
    await Promise.all([drawSlot($('#pvNew'), buildSlots(e, s13)[dv.slot]), cmp ? drawSlot($('#pvCur'), cur.slots[dv.slot]) : null]);
    if (dir) { requestAnimationFrame(() => { mi.style.transition = ''; mi.style.transform = ''; mi.style.opacity = ''; }); }
  }
  // Macro transition: the tapped thumbnail flies into the detail view.
  function flyFrom(srcEl) {
    if (reduceMotion || !srcEl) return;
    const img = srcEl.querySelector('img'); if (!img) return;
    const r = srcEl.getBoundingClientRect();
    const g = img.cloneNode(); g.className = 'fly';
    const h = Math.min(innerHeight * 0.64, 680), w = h * 9 / 20;
    Object.assign(g.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    document.body.appendChild(g);
    requestAnimationFrame(() => {
      g.style.transform = 'translate3d(' + ((innerWidth - w) / 2 - r.left) + 'px,' + (-r.top + 4) + 'px,0) scale(' + (w / r.width) + ',' + (h / r.height) + ')';
      g.style.borderRadius = '6px';
    });
    setTimeout(() => { g.style.opacity = '0'; }, 380);
    setTimeout(() => g.remove(), 620);
  }
  function openDetail(id, keepState, fromEl) {
    if (fromEl) flyFrom(fromEl);
    const e = entryById(id);
    if (!e) { if (!$('#detail').hidden) pushClose($('#detail')); return; }
    if (!keepState || S.detailId !== id) dv = { slot: 0, compare: false };
    S.detailId = id;
    const cur = currentEntry();
    const la = linkedAnim(e.id);
    $('#detailTitle').textContent = e.name;
    $('#detailSub').textContent = [sourceLabel(e.source), e.source_file && e.source !== 'pack' ? e.source_file : '',
      e.applied_count ? 'applied ' + e.applied_count + '×' : 'added ' + fmtDate(e.created), la ? 'has a boot animation' : ''].filter(Boolean).join(' · ');
    const noCmp = !cur || cur.id === e.id;
    $('#actCompare').disabled = noCmp;
    $('#compareBtn').hidden = noCmp;
    $('#actHide').innerHTML = icon(e.hidden ? 'eye' : 'eyeoff', 'sm') + (e.hidden ? 'Unhide' : 'Hide');
    $('#actDelete').hidden = !!e.locked;
    const ab = $('#applyBtn');
    ab.textContent = e.current ? (la && !la.active ? 'Set its boot animation' : 'On your phone') : 'Apply logo';
    ab.disabled = !!e.current && !(la && !la.active);
    if ($('#detail').hidden) pushOpen($('#detail'));
    renderDetailMedia();
  }
  const closeDetail = () => pushClose($('#detail'), () => { S.detailId = null; });
  $('#detailClose').onclick = closeDetail;
  edgeBack($('#detail'), closeDetail);
  const toggleCompare = () => { dv.compare = !dv.compare; renderDetailMedia(); };
  $('#compareBtn').onclick = toggleCompare;
  $('#actCompare').onclick = toggleCompare;
  $$('#slotPills .chip').forEach((b) => { b.onclick = () => { const n = +b.dataset.v; const d = n > dv.slot ? 1 : -1; dv.slot = n; renderDetailMedia(d); }; });
  (function slotSwipe() {
    let x0 = null;
    const m = $('#media');
    m.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX > 28 ? e.touches[0].clientX : null; }, { passive: true });
    m.addEventListener('touchend', (e) => {
      if (x0 == null) return;
      const dx = e.changedTouches[0].clientX - x0; x0 = null;
      if (Math.abs(dx) < 50) return;
      dv.slot = (dv.slot + (dx < 0 ? 1 : 3)) % 4;
      renderDetailMedia(dx < 0 ? 1 : -1);
    });
  })();
  $('#applyBtn').onclick = () => {
    const e = entryById(S.detailId); if (!e) return;
    const la = linkedAnim(e.id);
    if (e.current && la && !la.active) animApply(la); else applyFlow(e);
  };
  $('#actImg').onclick = () => exportEntry('img');
  $('#actZip').onclick = () => exportEntry('zip');
  $('#actRename').onclick = renameEntry;
  $('#actHide').onclick = hideEntry;
  $('#actDelete').onclick = deleteEntry;

  // ------------------------------------------------------------ apply
  async function applyFlow(e) {
    if (S.busy) return;
    const cur = currentEntry();
    let s13 = S.info.slot13_default || 'entry';
    const dry = !!S.info.dry_run;
    const la = linkedAnim(e.id);
    const [before, after] = await Promise.all([cur ? ensurePreview(cur).catch(() => '') : '', ensurePreview(e).catch(() => '')]);
    const b = sheet('<h3>Apply ' + esc(e.name) + '</h3>' +
      '<p class="lede">Writes the logo partition. Shows on the next reboot. Your original is backed up and can be restored any time.</p>' +
      (dry ? '<p class="lede warn">Dry run is on: everything runs except the write.</p>' : '') +
      '<div class="ba"><figure><div class="th">' + (before ? '<img alt="" src="' + before + '">' : '') + '</div>Now</figure>' + icon('arrow') +
      '<figure><div class="th">' + (after ? '<img alt="" src="' + after + '">' : '') + '</div>After reboot</figure></div>' +
      '<p class="label">Fastboot and "destroyed" screens</p>' +
      '<div class="seg" id="apS13"><button data-v="entry" type="button">From this logo</button><button data-v="original" type="button">Phone\'s original</button></div>' +
      (la ? '<label class="toggle first"><span><b>Also set its boot animation</b><small>' + esc(la.name) + ' · ' + (la.frames / la.fps).toFixed(1) + ' s</small></span><input type="checkbox" id="apAnim" checked><i></i></label>' : '') +
      '<div class="progress"><div class="ring" id="apRing"><svg viewBox="0 0 36 36"><circle class="trk" cx="18" cy="18" r="15.5"/><circle class="val" cx="18" cy="18" r="15.5"/></svg><b id="apPct">0%</b></div>' +
      '<ul class="steps" id="apSteps">' +
      ['build:Build image', 'validate:Validate', 'write:Write partition', 'verify:Read back and verify'].concat(la ? ['anim:Boot animation'] : [])
        .map((s) => { const [k, t] = s.split(':'); return '<li data-s="' + k + '">' + icon('dot') + t + '</li>'; }).join('') +
      '</ul></div><div id="apResult"></div>' +
      '<div class="acts" id="apActs"><button class="btn neutral" id="apCancel" type="button">Cancel</button>' +
      '<button class="btn accent" id="apGo" type="button">' + (dry ? 'Dry run' : 'Apply') + '</button></div>');
    segSet('#apS13', s13);
    b.querySelectorAll('#apS13 button').forEach((x) => { x.onclick = () => { if (!S.busy) { s13 = x.dataset.v; segSet('#apS13', s13); } }; });
    const ring = (pct, err) => {
      b.querySelector('#apRing .val').style.strokeDashoffset = String(97.4 * (1 - pct / 100));
      b.querySelector('#apRing').classList.toggle('err', !!err);
      countUp(b.querySelector('#apPct'), Math.round(pct), '%');
    };
    const step = (k, st) => {
      const li = b.querySelector('[data-s=' + k + ']'); if (!li) return;
      li.className = st || '';
      li.querySelector('use').setAttribute('href', st === 'done' ? '#i-check' : st === 'err' ? '#i-alert' : '#i-dot');
    };
    const finish = (html, rebootable) => {
      b.querySelector('#apResult').innerHTML = html;
      const acts = b.querySelector('#apActs');
      acts.innerHTML = '<button class="btn neutral" id="apDone" type="button">Done</button>' +
        (rebootable ? '<button class="btn accent" id="apReboot" type="button">' + icon('power', 'sm') + 'Reboot now</button>' : '');
      acts.querySelector('#apDone').onclick = () => { closeSheet(); refresh(); };
      const rb = acts.querySelector('#apReboot');
      if (rb) rb.onclick = rebootFlow;
    };
    b.querySelector('#apCancel').onclick = closeSheet;
    b.querySelector('#apGo').onclick = async () => {
      S.busy = true;
      const wantAnim = la && b.querySelector('#apAnim') && b.querySelector('#apAnim').checked;
      b.querySelector('#apActs').innerHTML = '<button class="btn neutral" disabled type="button" style="flex:1">Working…</button>';
      b.querySelectorAll('#apS13 button, #apAnim').forEach((x) => { x.disabled = true; });
      try {
        step('build', 'run'); ring(8);
        const bl = await tool('build', e.id, '--slot13', s13);
        if (!bl.ok) { step('build', 'err'); ring(25, true); finish('<p class="result err">' + esc(bl.message || bl.error) + '</p>'); return; }
        step('build', 'done'); step('validate', 'run'); ring(30);
        const v = await tool('validate', bl.image);
        if (!v.ok || !v.valid || v.mode !== 'strict') {
          step('validate', 'err'); ring(50, true);
          finish('<p class="result err">Validation failed: ' + esc(v.reason || v.message || 'unexpected header') + '</p>'); return;
        }
        step('validate', 'done'); step('write', 'run'); ring(55);
        const r = await tool('apply', e.id, '--slot13', s13);
        if (!r.ok) {
          step('write', r.error === 'verify_failed_restored' ? 'done' : 'err'); step('verify', 'err'); ring(100, true);
          finish('<p class="result err">' + esc(r.message || r.error) + '</p>'); return;
        }
        step('write', 'done'); step('verify', 'done'); ring(wantAnim ? 85 : 100);
        let animMsg = '';
        if (la) {
          if (wantAnim && !r.dry_run) {
            step('anim', 'run');
            const ar = await tool('anim_apply', la.id);
            step('anim', ar.ok ? 'done' : 'err');
            animMsg = ar.ok ? ' Boot animation set.' : ' Boot animation not set: ' + esc(ar.message || ar.error);
          } else step('anim', '');
          ring(100);
        }
        let msg;
        if (r.already) msg = 'This logo is already on the partition.';
        else if (r.dry_run) msg = 'Dry run finished. Nothing was written.';
        else msg = 'Written and verified. Reboot to see the new logo.';
        finish('<p class="result ok">' + msg + animMsg + '</p><p class="hash">SHA256 ' + esc(r.sha256) + '</p>', !!r.written || !!animMsg);
        b.querySelector('#apRing').classList.add('win');
        if (r.written) celebrate(b.querySelector('#apRing'));
      } finally {
        S.busy = false;
      }
    };
  }
  async function rebootFlow() {
    closeSheet();
    if (!(await confirmBox('Reboot now?', 'The phone restarts and shows the new Mi logo and boot animation.', 'Reboot', false))) { refresh(); return; }
    await KSU.exec('svc power reboot || reboot');
  }
  async function exportEntry(fmt) {
    const e = entryById(S.detailId); if (!e) return;
    snack('Exporting ' + (fmt === 'zip' ? 'recovery zip' : 'logo.img') + '…', 60000);
    const r = await tool('export', e.id, fmt);
    snack(r.ok ? 'Saved to ' + r.path : 'Export failed: ' + (r.message || r.error), 6000);
  }
  async function renameEntry() {
    const e = entryById(S.detailId); if (!e) return;
    const v = await promptBox('Rename', e.name);
    if (v == null) return;
    const r = await tool('rename', e.id, v);
    if (!r.ok) { snack(r.message); return; }
    await refresh();
  }
  async function hideEntry() {
    const e = entryById(S.detailId); if (!e) return;
    await tool('hide', e.id, e.hidden ? '0' : '1');
    snack(e.hidden ? 'Back in the library' : 'Hidden. Find it under the Hidden filter.', 2500);
    await refresh();
  }
  async function deleteEntry() {
    const e = entryById(S.detailId); if (!e) return;
    if (!(await confirmBox('Delete ' + e.name + '?', 'It is removed from the library. This cannot be undone.', 'Delete', true))) return;
    const r = await tool('delete', e.id);
    if (!r.ok) { snack(r.message); return; }
    S.previews.delete(e.id);
    closeDetail();
    await refresh();
  }

  // ------------------------------------------------------------ boot animations
  async function animSheet(id) {
    const a = animById(id); if (!a) return;
    const _p = await animPreview(a).catch(() => null);
    const _frames = Array.isArray(_p) ? _p.filter(Boolean) : (_p ? [_p] : []);
    const url = _frames[0] || '';
    const last = S.animState.last_boot || '';
    const _fps = Number(a.fps) > 0 ? Number(a.fps) : 30;
    const _framesN = Number(a.frames) > 0 ? Number(a.frames) : (_frames.length || 0);
    const _secs = _framesN ? (_framesN / _fps) : 0;
    const b = sheet('<h3>' + esc(a.name) + '</h3>' +
      '<p class="lede">' + (_secs ? _secs.toFixed(1) + ' s · ' : '') + _framesN + ' frames at ' + _fps + ' fps · ' + (a.mode === 'hold' ? 'holds the last frame' : 'loops') + ' · ' + fmtSize(a.size) + '</p>' +
      '<div class="anim-preview"><div class="th">' + (url ? '<img alt="" class="lay on" src="' + url + '">' : '') + '</div></div>' +
      (a.active ? '<p class="lede">' + icon('check', 'sm') + ' This is your boot animation. Last boot: ' + esc(last || 'not booted with it yet') + '</p>' :
        '<p class="lede">Plays after the Mi logo while Android starts. Applied in memory at boot; no partition is changed.</p>') +
      '<div class="acts">' + (a.active ? '<button class="btn neutral" id="anOff" type="button">Use ROM animation</button>' :
        '<button class="btn accent" id="anSet" type="button">Set as boot animation</button>') + '</div>' +
      '<div class="acts"><button class="btn neutral" id="anRaw" type="button">' + icon('share', 'sm') + 'bootanimation.zip</button>' +
      '<button class="btn neutral" id="anMod" type="button">' + icon('zip', 'sm') + 'Flashable module</button></div>' +
      '<div class="acts"><button class="btn neutral" id="anRen" type="button">' + icon('pen', 'sm') + 'Rename</button>' +
      '<button class="btn outline-danger" id="anDel" type="button"' + (a.active ? ' disabled' : '') + '>' + icon('trash', 'sm') + 'Delete</button></div>');
    // Play the sampled frames inside the sheet preview too, with the same
    // cross-fade the tiles use so the preview never flashes black.
    const pv = b.querySelector('.anim-preview .th');
    if (pv && _frames.length > 1 && !reduceMotion) {
      let pi = 0, front = pv.querySelector('img');
      const timer = setInterval(() => {
        if (!document.body.contains(pv)) { clearInterval(timer); return; }
        pi = (pi + 1) % _frames.length;
        const nxt = document.createElement('img');
        nxt.alt = ''; nxt.className = 'lay'; nxt.src = _frames[pi];
        const prev = front; front = nxt;
        pv.insertBefore(nxt, prev.nextSibling);
        const swap = () => {
          nxt.classList.add('on');
          setTimeout(() => { pv.querySelectorAll('img.lay').forEach((el) => { if (el !== front) el.remove(); }); }, 200);
        };
        if (nxt.complete && nxt.naturalWidth) swap();
        else nxt.addEventListener('load', swap, { once: true });
      }, 150);
    }
    const set = b.querySelector('#anSet'), off = b.querySelector('#anOff');
    if (set) set.onclick = () => { closeSheet(); animApply(a); };
    if (off) off.onclick = async () => { closeSheet(); const r = await tool('anim_off'); snack(r.ok ? 'The ROM animation plays from the next boot.' : r.message, 4000); refresh(); };
    const exp = async (fmt) => {
      closeSheet(); snack('Exporting…', 120000);
      const r = await tool('anim_export', a.id, fmt);
      snack(r.ok ? 'Saved to ' + r.path + (fmt === 'module' ? ' (install it in any KernelSU or Magisk manager)' : '') : 'Export failed: ' + (r.message || r.error), 8000);
    };
    b.querySelector('#anRaw').onclick = () => exp('raw');
    b.querySelector('#anMod').onclick = () => exp('module');
    b.querySelector('#anRen').onclick = async () => {
      closeSheet();
      const v = await promptBox('Rename', a.name); if (v == null) return;
      const r = await tool('anim_rename', a.id, v); if (!r.ok) snack(r.message); refresh();
    };
    b.querySelector('#anDel').onclick = async () => {
      closeSheet();
      if (!(await confirmBox('Delete ' + a.name + '?', 'The boot animation is removed. This cannot be undone.', 'Delete', true))) return;
      const r = await tool('anim_delete', a.id); if (!r.ok) snack(r.message); S.animPreviews.delete(a.id); refresh();
    };
  }
  async function animApply(a) {
    snack('Setting boot animation…', 30000);
    const r = await tool('anim_apply', a.id);
    if (!r.ok) { snack('Not set: ' + (r.message || r.error), 7000); return; }
    await refresh();
    const b = sheet('<h3>Boot animation set</h3><p class="lede">' + esc(a.name) + ' plays after the Mi logo from the next boot. ' +
      'It is applied in memory at boot; if two boots in a row do not finish, it switches itself off.</p>' +
      '<div class="acts"><button class="btn neutral" id="abDone" type="button">Later</button><button class="btn accent" id="abReboot" type="button">' + icon('power', 'sm') + 'Reboot now</button></div>');
    hideSnack(); celebrate(b.querySelector('h3'));
    b.querySelector('#abDone').onclick = closeSheet;
    b.querySelector('#abReboot').onclick = rebootFlow;
  }

  // ------------------------------------------------------------ create
  // Frame sources: a video (seeking the hidden <video>) or an animated GIF/WebP
  // (decoded with ImageDecoder). Both give frameAt(t) -> something drawImage accepts.
  const ed = { src: null, srcName: '', srcType: '', frameTime: 0, fit: 'contain', scale: 100, x: 0, y: 0, bg: '#000000', overlay: true, footer: false, motion: 'none', adj: { br: 0, ct: 0, sa: 0, ex: 0 }, intro: 'none', outro: 'none', textLayers: [] };
  S.src = null;
  const closeCreate = () => { if (!S.busy) pushClose($('#create')); };
  $('#fab').onclick = () => { pushOpen($('#create')); scanSources(); };
  $('#createClose').onclick = closeCreate;
  edgeBack($('#create'), closeCreate);
  $('#srcPick').onclick = () => $('#srcFile').click();
  $('#srcFile').onchange = () => {
    const f = $('#srcFile').files[0];
    $('#srcFile').value = '';
    if (f) { $$('#srcChips .chip').forEach((x) => x.classList.remove('on')); openSource(f, f.name); }
  };

  const isVideoName = (n) => /\.(mp4|m4v|webm|mkv|mov|3gp)$/i.test(n);
  const isGifName = (n) => /\.(gif|webp)$/i.test(n);
  const mimeFor = (n) => (/\.gif$/i.test(n) ? 'image/gif' : /\.webp$/i.test(n) ? 'image/webp' : /\.png$/i.test(n) ? 'image/png' :
    /\.jpe?g$/i.test(n) ? 'image/jpeg' : /\.webm$/i.test(n) ? 'video/webm' : isVideoName(n) ? 'video/mp4' : 'application/octet-stream');

  function seekVideo(v, t) {
    return new Promise((resolve, reject) => {
      const to = setTimeout(() => { v.removeEventListener('seeked', on); reject(new Error('seek timed out at ' + t.toFixed(3) + ' s')); }, 6000);
      const on = () => { clearTimeout(to); resolve(); };
      v.addEventListener('seeked', on, { once: true });
      v.currentTime = t;
    });
  }
  async function videoSource(blob, name) {
    const url = URL.createObjectURL(blob);
    const v = $('#video');
    v.src = url;
    await new Promise((res, rej) => {
      const to = setTimeout(() => rej(new Error('the video did not load')), 20000);
      v.onloadeddata = () => { clearTimeout(to); res(); };
      v.onerror = () => { clearTimeout(to); rej(new Error('this video cannot be decoded here; re-encode it as H.264 MP4')); };
      v.load();
    });
    if (!v.videoWidth) throw new Error('this video cannot be decoded here; re-encode it as H.264 MP4');
    let dur = v.duration;
    if (!isFinite(dur)) { await seekVideo(v, 1e6).catch(() => {}); dur = v.duration; await seekVideo(v, 0).catch(() => {}); }
    let queue = Promise.resolve();
    return {
      kind: 'video', name, width: v.videoWidth, height: v.videoHeight, duration: dur,
      frameAt(t) {
        const tt = Math.max(0, Math.min(dur - 0.001, t));
        // Isolate each seek. A hung/rejected seek must NOT poison the shared
        // promise chain; otherwise every later frameAt waits forever and the
        // encode loop freezes (seen as a stall on the final frame).
        queue = queue.catch(() => {}).then(() => {
          if (Math.abs(v.currentTime - tt) < 1e-4) return v;
          return seekVideo(v, tt);
        }).then(() => v);
        return queue;
      },
      // A plain canvas snapshot of the frame at time t. drawImage(videoElement)
      // right after a seek can still paint the previous frame, so the Mi logo
      // ended up showing the LAST frame of the video instead of the first.
      async snapshot(t) {
        await this.frameAt(t);
        const c = document.createElement('canvas');
        c.width = v.videoWidth; c.height = v.videoHeight;
        const cx = c.getContext('2d', { willReadFrequently: true });
        // Two rAFs: one to let the decoder publish the seeked frame, one to be sure.
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        cx.drawImage(v, 0, 0, c.width, c.height);
        return c;
      },
      dispose() { v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); },
    };
  }
  async function animatedImageSource(blob, name) {
    if (!('ImageDecoder' in window)) return null;
    const dec = new ImageDecoder({ data: await blob.arrayBuffer(), type: blob.type || mimeFor(name) });
    await dec.tracks.ready;
    const tr = dec.tracks.selectedTrack;
    if (!tr || tr.frameCount < 2) { dec.close(); return null; }
    const frames = [];
    let t = 0;
    for (let i = 0; i < tr.frameCount && i < 3000; i++) {
      const { image } = await dec.decode({ frameIndex: i });
      const d = image.duration ? image.duration / 1e6 : 0.1;
      const bmp = await createImageBitmap(image);
      image.close();
      frames.push({ t, d: d > 0.005 ? d : 0.1, bmp });
      t += frames[frames.length - 1].d;
    }
    dec.close();
    return {
      kind: 'gif', name, width: frames[0].bmp.width, height: frames[0].bmp.height, duration: t,
      async frameAt(time) { if (time <= 0) return frames[0].bmp; for (const f of frames) if (time < f.t + f.d) return f.bmp; return frames[frames.length - 1].bmp; },
      dispose() { frames.forEach((f) => f.bmp.close && f.bmp.close()); },
    };
  }

  // Build an always source from a still image using a Ken-Burns motion preset.
  // frameAt(t) returns a full-frame 1080x2400 canvas with the motion baked in,
  // so the rest of the pipeline (render/build/preview) treats it like video.
  // Text source: a background canvas + animated text layers. S.src is a fake
  // source object that yields a blank background; the actual text is drawn by
  // render()'s text layer pipeline (animated by progress).
  function textSource(name) {
    const duration = 6;
    const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    const cx = canvas.getContext('2d');
    return {
      kind: 'text', name, width: W, height: H, duration,
      async frameAt() { cx.fillStyle = ed.bg; cx.fillRect(0, 0, W, H); return canvas; },
      dispose() {},
    };
  }
  function imageMotionSource(img, name, motion) {
    const W0 = img.width, H0 = img.height;
    const duration = 6;
    const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    const cx = canvas.getContext('2d', { willReadFrequently: true });
    function tf(p) {
      // p in [0,1] -> {scale, dx, dy} in output space
      if (motion === 'zoom') {
        const z = 1 + 0.35 * p;          // zoom 100% -> 135%
        return { scale: z, dx: 0, dy: 0 };
      }
      if (motion === 'pan') {
        // pan across a slightly zoomed image
        return { scale: 1.25, dx: -0.5 * W * p * 0.3, dy: 0 };
      }
      return { scale: 1, dx: 0, dy: 0 };
    }
    return {
      kind: 'gif', name, width: W, height: H, duration,
      async frameAt(t) {
        const p = Math.max(0, Math.min(1, t / duration));
        const { scale, dx, dy } = tf(p);
        cx.fillStyle = '#000'; cx.fillRect(0, 0, W, H);
        const dw = W0 * scale, dh = H0 * scale;
        const x = (W - dw) / 2 + dx, y = (H - dh) / 2 + dy;
        cx.imageSmoothingQuality = 'high';
        cx.drawImage(img, x, y, dw, dh);
        return canvas;
      },
      dispose() { img.close && img.close(); },
    };
  }

  // Open any picked or imported file in the Create screen.
  async function openSource(blob, name) {
    if ($('#create').hidden) pushOpen($('#create'));
    if (S.src) { S.src.dispose(); S.src = null; }
    snack('Opening ' + name + '…', 30000);
    try {
      const type = blob.type || mimeFor(name);
      let src = null;
      if (type.startsWith('video/') || isVideoName(name)) src = await videoSource(blob, name);
      else if (type === 'image/gif' || type === 'image/webp' || isGifName(name)) src = await animatedImageSource(blob, name).catch(() => null);
      if (src) {
        if (src.duration > MAX_VIDEO_SECONDS + 0.5) { src.dispose(); throw new Error('it is ' + src.duration.toFixed(1) + ' s long; the limit is ' + MAX_VIDEO_SECONDS + ' s'); }
        S.src = src;
        ed.frameTime = 0;
        $('#srcBox').hidden = false;
        $('#scrub').value = 0; setRangeFill($('#scrub'));
        $('#frameTime').textContent = '0.000 s';
        $('#animLen').value = String(Math.min(MAX_VIDEO_SECONDS, Math.floor(src.duration * 2) / 2 || 0.5));
        startEditor(await src.frameAt(0), name, 'video');
        snack(name + ': ' + src.width + ' × ' + src.height + ', ' + src.duration.toFixed(1) + ' s', 2500);
      } else {
        const bmp = await createImageBitmap(blob);
        if (S.src) { S.src.dispose(); S.src = null; }
        ed.motion = 'none';
        $('#srcBox').hidden = true;
        startEditor(bmp, name, 'image');
        snack('Loaded ' + bmp.width + ' × ' + bmp.height, 2000);
      }
      $('#editor').scrollIntoView({ behavior: 'smooth' });
    } catch (e) {
      snack('Cannot open ' + name + ': ' + e.message, 8000);
      jslog('open ' + name + ': ' + e.message);
    }
  }

  async function scanSources() {
    const r = await tool('scan');
    const box = $('#srcChips');
    box.innerHTML = '';
    if (!r.ok) return;
    for (const f of r.files.filter((x) => ['png', 'jpg', 'webp', 'gif', 'video'].includes(x.type))) {
      const c = document.createElement('button');
      c.type = 'button'; c.className = 'chip' + (ed.srcName === f.name ? ' on' : '');
      c.innerHTML = icon(f.type === 'video' || f.type === 'gif' ? 'video' : 'image') + esc(f.name);
      c.title = fmtSize(f.size) + ' in the import folder';
      c.onclick = () => { $$('#srcChips .chip').forEach((x) => x.classList.toggle('on', x === c)); openImported(f); };
      box.appendChild(c);
    }
  }
  async function openImported(f) {
    try {
      if (f.size > MAX_BLOB_BYTES) throw new Error('File is larger than ' + fmtSize(MAX_BLOB_BYTES));
      if ($('#create').hidden) pushOpen($('#create'));
      snack('Reading ' + f.name + '…', 120000);
      const bytes = await readChunks('filechunk', f.path, f.size, (p) => snack('Reading ' + f.name + ' ' + Math.round(p * 100) + '%', 120000));
      await openSource(new Blob([bytes], { type: mimeFor(f.name) }), f.name);
    } catch (e) { snack('Cannot open: ' + e.message, 6000); }
  }

  // Logo frame scrubber: the editor shows the chosen frame live.
  let scrubBusy = false, scrubWant = null;
  async function showFrame(t) {
    if (!S.src) return;
    scrubWant = t;
    if (scrubBusy) return;
    scrubBusy = true;
    while (scrubWant != null) {
      const tt = scrubWant; scrubWant = null;
      ed.src = await S.src.frameAt(tt).catch(() => ed.src);
      ed.frameTime = tt;
      $('#frameTime').textContent = tt.toFixed(3) + ' s';
      drawEditor();
    }
    scrubBusy = false;
    updateAnimOpts();
  }
  $('#scrub').oninput = () => { setRangeFill($('#scrub')); if (S.src) showFrame(($('#scrub').value / 1000) * S.src.duration); };
  const stepFrame = (d) => {
    if (!S.src) return;
    const t = Math.max(0, Math.min(S.src.duration, ed.frameTime + d));
    $('#scrub').value = Math.round((t / S.src.duration) * 1000); setRangeFill($('#scrub'));
    showFrame(t);
  };
  $('#frameBack').onclick = () => stepFrame(-1 / 30);
  $('#frameFwd').onclick = () => stepFrame(1 / 30);

  function startEditor(drawable, name, type) {
    ed.src = drawable; ed.srcName = name; ed.srcType = type;
    if (type === 'text') { if (S.src) S.src.dispose(); S.src = textSource(name); }
    if (type === 'image' && ed.motion !== 'none' && S.src) {
      const msrc = imageMotionSource(drawable, name, ed.motion);
      S.src = msrc; ed.srcType = 'video'; ed.src = drawable;
    }
    $('#editor').hidden = false; $('#saveBar').hidden = false;
    $('#logoName').value = name.replace(/\.[^.]+$/, '').slice(0, 40);
    const animated = type === 'video' || type === 'text' || (type === 'image' && ed.motion !== 'none');
    $('#animBox').hidden = false;
    $('#animBox .card-h').textContent = animated ? 'Boot animation' : 'Apply';
    $('#animOn').closest('label').hidden = !animated;
    // consistent panel visibility per source type
    const fx = $('#fxBox'), tb = $('#textBox'), mr = $('#motionRow');
    if (fx) fx.hidden = false;
    if (tb) tb.hidden = type !== 'text';
    if (mr) mr.hidden = type !== 'image';
    drawEditor();
    updateAnimOpts();
    // auto-play in loop while editing (toggle controls it)
    const po = $('#previewOn');
    if (po && po.checked && animated) startPreview(); else stopPreview();
  }
  function animWanted() { return !!S.src && $('#animOn').checked && (ed.srcType === 'video' || ed.srcType === 'text' || ed.motion !== 'none'); }
  function updateSaveLabel() {
    const a = animWanted(), applyA = a && $('#setAnim').checked, applyL = $('#setLogo').checked;
    $('#saveLogo').textContent = applyA && applyL ? 'Apply logo + animation' : applyA ? 'Set boot animation' : a ? 'Save animation' : applyL ? 'Save & apply device logo' : 'Save to library';
    // The device logo is a still image by hardware design; say so instead of
    // implying the logo itself will move.
    const note = $('#logoStaticNote');
    if (note) note.hidden = !applyL;
  }
  function updateAnimOpts() {
    const animated = !!S.src && ($('#animOn').checked) && (ed.srcType === 'video' || ed.srcType === 'text' || ed.motion !== 'none');
    $('#animOpts').hidden = !animated || !$('#animOn').checked;
    if (animated) {
      const srcDur = S.src && S.src.duration ? S.src.duration : 6;
      const remain = Math.max(0.5, srcDur - ed.frameTime);
      const len = $('#animLen');
      len.max = String(Math.max(0.5, Math.min(MAX_VIDEO_SECONDS, Math.floor(remain * 2) / 2)));
      if (+len.value > +len.max) len.value = len.max;
      setRangeFill(len);
      const fps = +segVal('#fpsSeg') || 30;
      const secs = Math.max(0.5, Math.min(+$('#animLen').value, Math.max(0.5, (S.src.duration || 6) - ed.frameTime)));
      $('#animLen').value = String(secs);
      $('#animLenV').textContent = secs.toFixed(1) + ' s';
      const frames = Math.max(1, Math.round(secs * fps));
      const kind = ed.motion !== 'none' ? ' · Ken-Burns motion' : ed.srcType === 'text' ? ' · text animation' : '';
      $('#animEst').textContent = frames + ' frames at ' + fps + ' fps (' + secs.toFixed(1) + ' s)' + kind + ' · about ' + fmtSize(frames * 140 * 1024) +
        (frames > 900 ? '. High frame counts take longer and use more storage.' : '.');
    }
    updateSaveLabel();
  }
  $('#animOn').onchange = updateAnimOpts;
  $('#setAnim').onchange = updateSaveLabel;
  $('#setLogo').onchange = updateSaveLabel;
  $('#animLen').oninput = updateAnimOpts;
  $$('#fpsSeg button').forEach((b) => { b.onclick = () => { segSet('#fpsSeg', b.dataset.v); updateAnimOpts(); }; });
  $$('#modeSeg button').forEach((b) => { b.onclick = () => segSet('#modeSeg', b.dataset.v); });

  function drawRobotHead(ctx, cx, cy, w) {
    const r = w / 2;
    ctx.save();
    ctx.fillStyle = '#3ddc84'; ctx.strokeStyle = '#3ddc84';
    ctx.beginPath(); ctx.moveTo(cx - r, cy); ctx.arc(cx, cy, r, Math.PI, 0); ctx.closePath(); ctx.fill();
    ctx.lineWidth = Math.max(2, w * 0.06); ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(cx - r * 0.5, cy - r * 0.86); ctx.lineTo(cx - r * 0.75, cy - r * 1.25);
    ctx.moveTo(cx + r * 0.5, cy - r * 0.86); ctx.lineTo(cx + r * 0.75, cy - r * 1.25); ctx.stroke();
    ctx.fillStyle = '#000';
    ctx.beginPath(); ctx.arc(cx - r * 0.42, cy - r * 0.45, r * 0.11, 0, Math.PI * 2); ctx.arc(cx + r * 0.42, cy - r * 0.45, r * 0.11, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  // Where the source lands on the 1080 x 2400 output: [dx, dy, dw, dh].
  function placeRect(sw, sh) {
    let s = ed.fit === 'contain' ? Math.min(W / sw, H / sh) : ed.fit === 'cover' ? Math.max(W / sw, H / sh) : 1;
    s *= ed.scale / 100;
    const dw = sw * s, dh = sh * s;
    return [(W - dw) / 2 + (ed.x / 100) * (W / 2), (H - dh) / 2 + (ed.y / 100) * (H / 2), dw, dh];
  }
  function drawFooter(ctx, cw) {
    const k = cw / W, y = 2265 * k, fs = 40 * k;
    ctx.font = '500 ' + fs + 'px system-ui, Roboto, sans-serif';
    ctx.textBaseline = 'middle';
    const text = 'Powered by android';
    const tw = ctx.measureText(text).width, head = 52 * k, gap = 16 * k;
    const x0 = (cw - (head + gap + tw)) / 2;
    drawRobotHead(ctx, x0 + head / 2, y + head * 0.28, head);
    ctx.fillStyle = '#d6d6d6';
    ctx.fillText(text, x0 + head + gap, y);
  }
  // Render one picture or video frame with the editor settings. Coordinates are
  // scaled from the 1080 x 2400 output, so the logo and the animation frames match.
  function adjFilter() {
    const a = ed.adj; const parts = [];
    if (a.br) parts.push('brightness(' + (1 + a.br / 100) + ')');
    if (a.ct) parts.push('contrast(' + (1 + a.ct / 100) + ')');
    if (a.sa) parts.push('saturate(' + (1 + a.sa / 100) + ')');
    if (a.ex) parts.push('brightness(' + (1 + a.ex / 100) + ')');  // exposure ~ brightness
    return parts.length ? parts.join(' ') : 'none';
  }
  function textProgress(p, anim, i, total) {
    // returns {alpha, ox, oy, s, rot} for a text layer at overall progress p
    const t = Math.max(0, Math.min(1, p));
    let alpha = 1, ox = 0, oy = 0, s = 1, rot = 0;
    const EASE = (x) => x < 0.5 ? 4*x*x*x : 1 - Math.pow(-2*x+2,3)/2;
    const e = EASE(t);
    switch (anim) {
      case 'fade': alpha = t; break;
      case 'slideUp': oy = (1 - e) * 300; alpha = t; break;
      case 'slideDown': oy = -(1 - e) * 300; alpha = t; break;
      case 'slideLeft': ox = (1 - e) * 500; alpha = t; break;
      case 'slideRight': ox = -(1 - e) * 500; alpha = t; break;
      case 'zoom': s = 0.4 + 0.6 * e; alpha = t; break;
      case 'type': alpha = t < 0.2 ? t / 0.2 : 1; break;
      case 'wave': oy = Math.sin(t * Math.PI * 4) * 40 * (1 - t); alpha = t; break;
      case 'glow': alpha = 0.55 + 0.45 * Math.sin(t * Math.PI * 3); break;
      case 'letter': { const step = total ? 1 / total : 1; alpha = t >= i * step ? Math.min(1, (t - i*step) / step) : 0; break; }
      case 'bounce': oy = -Math.abs(Math.sin(t * Math.PI * 2)) * 60 * (1 - t); alpha = t; break;
      default: alpha = 1;
    }
    return { alpha, ox, oy, s, rot };
  }
  function drawTextLayers(ctx, cw, ch, p) {
    const k = cw / W;
    const layers = ed.textLayers;
    if (!layers.length) return;
    const total = layers.length;
    layers.forEach((L, idx) => {
      if (!L.text) return;
      const { alpha, ox, oy, s, rot } = textProgress(p, L.anim, idx, total);
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      // Editor scale/offset sliders apply to the text block too.
      const userScale = (ed.scale || 100) / 100;
      const fontPx = L.size * k * userScale;
      ctx.font = '900 ' + fontPx + 'px ' + (L.font || 'system-ui, Roboto, sans-serif');
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = L.color || '#ffffff';
      const cx = cw / 2 + ox * k + ((ed.x || 0) / 100) * (cw / 2);
      const cy = ch / 2 + oy * k + ((ed.y || 0) / 100) * (ch / 2);
      ctx.translate(cx, cy); ctx.scale(s, s); ctx.rotate(rot);
      // glow shadow
      if (L.anim === 'glow') { ctx.shadowColor = L.color || '#fff'; ctx.shadowBlur = 30 * k; }
      ctx.fillText(L.text, 0, 0);
      ctx.restore();
    });
  }
  function render(ctx, cw, ch, guides, source, p) {
    const src = source || ed.src;
    const k = cw / W;
    const prog = (typeof p === 'number') ? p : 1;
    ctx.save();
    ctx.fillStyle = ed.bg; ctx.fillRect(0, 0, cw, ch);

    // intro/outro transform (slide / zoom / fade), centered on the panel.
    const fx = ed.intro === 'none' ? 0 : prog < 0.2 ? 1 - prog / 0.2 : 0;
    const fxOut = ed.outro === 'none' ? 0 : prog > 0.8 ? (prog - 0.8) / 0.2 : 0;
    let tx = 0, ty = 0, ts = 1;
    const act = fx > 0 ? ed.intro : fxOut > 0 ? ed.outro : 'none';
    const f = Math.max(fx, fxOut);
    if (act === 'slideL') tx = -f * cw;
    else if (act === 'slideR') tx = f * cw;
    else if (act === 'slideUp') ty = -f * ch;
    else if (act === 'slideDown') ty = f * ch;
    else if (act === 'zoomIn') ts = 0.6 + 0.4 * (1 - f);
    else if (act === 'zoomOut') ts = 1 + 0.35 * f;
    else if (act === 'fade') ctx.globalAlpha = 1 - f;
    else if (act === 'fadeUp') { ctx.globalAlpha = 1 - f; ty = -f * ch * 0.6; }
    else if (act === 'fadeDown') { ctx.globalAlpha = 1 - f; ty = f * ch * 0.6; }
    if (tx || ty || ts !== 1) { ctx.translate(cw / 2, ch / 2); if (ts !== 1) ctx.scale(ts, ts); ctx.translate(-cw / 2 + tx, -ch / 2 + ty); }

    if (src) {
      const [dx, dy, dw, dh] = placeRect(src.videoWidth || src.width, src.videoHeight || src.height);
      ctx.imageSmoothingQuality = 'high';
      const flt = adjFilter(); if (flt !== 'none') ctx.filter = flt;
      ctx.drawImage(src, dx * k, dy * k, dw * k, dh * k);
      if (flt !== 'none') ctx.filter = 'none';
    }
    drawTextLayers(ctx, cw, ch, prog);
    ctx.restore();
    if (ed.footer) drawFooter(ctx, cw);
    if (guides) {
      ctx.fillStyle = 'rgba(255,255,255,0.10)'; ctx.fillRect(0, 0, cw, 96 * k);
      ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(540 * k, 52 * k, 26 * k, 0, Math.PI * 2); ctx.stroke();
    }
  }
  function drawEditor() { const c = $('#edCanvas'); render(c.getContext('2d'), c.width, c.height, ed.overlay); }
  $$('#fitSeg button').forEach((b) => { b.onclick = () => { ed.fit = b.dataset.v; segSet('#fitSeg', ed.fit); drawEditor(); }; });
  [['scale', 'scaleV', '%'], ['offX', 'offXV', ''], ['offY', 'offYV', '']].forEach(([id, lab, suf]) => {
    const el = $('#' + id);
    setRangeFill(el);
    el.oninput = () => {
      const v = +el.value;
      if (id === 'scale') ed.scale = v; else if (id === 'offX') ed.x = v; else ed.y = v;
      $('#' + lab).textContent = v + suf;
      setRangeFill(el);
      drawEditor();
    };
  });
  // ------------------------------------------------------------ adjust + intro/outro
  const FXVALS = { br: 'brV', ct: 'ctV', sa: 'saV', ex: 'exV' };
  Object.keys(FXVALS).forEach((key) => {
    const el = $('#' + key);
    setRangeFill(el);
    el.oninput = () => { ed.adj[key] = +el.value; $('#' + FXVALS[key]).textContent = el.value; setRangeFill(el); drawEditor(); };
  });
  $('#fxReset').onclick = () => { ed.adj = { br: 0, ct: 0, sa: 0, ex: 0 }; ['br','ct','sa','ex'].forEach((k) => { const el = $('#'+k); if (el) { el.value = '0'; setRangeFill(el); $('#'+k+'V').textContent = '0'; } }); snack('Adjustments reset'); drawEditor(); };
  $$('#introSeg button').forEach((b) => { b.onclick = () => { ed.intro = b.dataset.v; segSet('#introSeg', ed.intro); drawEditor(); }; });
  $$('#outroSeg button').forEach((b) => { b.onclick = () => { ed.outro = b.dataset.v; segSet('#outroSeg', ed.outro); drawEditor(); }; });

  // ------------------------------------------------------------ text logo
  function makeTextCanvas() {
    // Background-only; the text is drawn by drawTextLayers in render() so it is
    // never doubled and animates with the chosen preset.
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const cx = c.getContext('2d');
    cx.fillStyle = ed.bg; cx.fillRect(0, 0, W, H);
    return c;
  }
  $('#txtText').oninput = () => { ed.textLayers = [{ text: $('#txtText').value, color: $('#txtColor').value, size: +$('#txtSize').value, anim: segVal('#txtAnimSeg') }]; if (ed.srcType === 'text') { ed.src = makeTextCanvas(); drawEditor(); } };
  $('#txtColor').oninput = () => { if (ed.textLayers.length) ed.textLayers[0].color = $('#txtColor').value; if (ed.srcType === 'text') { ed.src = makeTextCanvas(); drawEditor(); } };
  $('#txtSize').oninput = () => { $('#txtSizeV').textContent = $('#txtSize').value; if (ed.textLayers.length) ed.textLayers[0].size = +$('#txtSize').value; if (ed.srcType === 'text') { ed.src = makeTextCanvas(); drawEditor(); } };
  $$('#txtAnimSeg button').forEach((b) => { b.onclick = () => { segSet('#txtAnimSeg', b.dataset.v); if (ed.textLayers.length) ed.textLayers[0].anim = b.dataset.v; }; });
  $('#srcText').onclick = () => {
    if (S.src) { S.src.dispose(); S.src = null; }
    ed.srcType = 'text'; ed.motion = 'none';
    $('#srcBox').hidden = true;
    $('#editor').hidden = false; $('#saveBar').hidden = false;
    $('#textBox').hidden = false; $('#fxBox').hidden = false;
    $('#animBox').hidden = false; $('#animBox .card-h').textContent = 'Boot animation';
    $('#animOn').closest('label').hidden = false;
    const mr = $('#motionRow'); if (mr) mr.hidden = true;
    ed.textLayers = [{ text: $('#txtText').value || 'LOGO', color: $('#txtColor').value || '#ffffff', size: +$('#txtSize').value || 90, anim: segVal('#txtAnimSeg') || 'fade' }];
    ed.src = makeTextCanvas();
    $('#logoName').value = 'Text logo';
    startEditor(ed.src, 'Text logo', 'text');
    drawEditor();
  };

  setRangeFill($('#scrub'));
  $('#bg').oninput = () => { ed.bg = $('#bg').value; drawEditor(); };
  $('#overlay').onchange = () => { ed.overlay = $('#overlay').checked; drawEditor(); };
  $('#footer').onchange = () => { ed.footer = $('#footer').checked; drawEditor(); };

  // ------------------------------------------------------------ save: convert + apply with a real progress view
  function progressSheet(title, steps) {
    const b = sheet('<h3>' + esc(title) + '</h3><p class="lede" id="pgLede">Keep this screen open.</p>' +
      '<div class="live-wrap" id="pgLive" hidden><div class="live-frame" id="pgLiveF"></div><span class="engine" id="pgEngine"></span></div>' +
      '<div class="prog-big"><div class="bar"><i id="pgBar"></i></div><div class="meta"><span id="pgInfo">Starting…</span><b id="pgPct">0%</b></div></div>' +
      '<ul class="steps" id="pgSteps">' + steps.map(([k, t]) => '<li data-s="' + k + '">' + icon('dot') + '<span>' + t + '</span><small></small></li>').join('') + '</ul>' +
      '<div id="pgResult"></div><div class="acts" id="pgActs"><button class="btn neutral" id="pgCancel" type="button">Cancel</button></div>');
    const api = {
      cancelled: false,
      engine(label, canvas) {
        b.querySelector('#pgLive').hidden = false;
        b.querySelector('#pgEngine').textContent = label;
        if (canvas) b.querySelector('#pgLiveF').appendChild(canvas); else b.querySelector('#pgLiveF').hidden = true;
      },
      set(pct, info) { b.querySelector('#pgBar').style.width = pct.toFixed(1) + '%'; b.querySelector('#pgPct').textContent = Math.floor(pct) + '%'; if (info != null) b.querySelector('#pgInfo').textContent = info; },
      step(k, st, note) {
        const li = b.querySelector('[data-s=' + k + ']'); if (!li) return;
        if (st != null) { li.className = st; li.querySelector('use').setAttribute('href', st === 'done' ? '#i-check' : st === 'err' ? '#i-alert' : '#i-dot'); }
        if (note != null) li.querySelector('small').textContent = note;
      },
      done(html, buttons) {
        b.querySelector('#pgResult').innerHTML = html;
        b.querySelector('#pgLede').hidden = true;
        b.querySelector('#pgActs').innerHTML = buttons;
        return b;
      },
    };
    b.querySelector('#pgCancel').onclick = () => { api.cancelled = true; const t = b.querySelector('#pgCancel'); t.disabled = true; t.textContent = 'Cancelling…'; };
    return api;
  }

  // ------------------------------------------------------------ GPU frame engine
  // Decode: the hardware video decoder (<video> playback, frames taken with
  // requestVideoFrameCallback, no per-frame seeking). Composite, colour conversion,
  // DCT and quantisation: WebGL2 shaders (gpu.js). Huffman + SHA-256: jpegw.js in a
  // Worker. Falls back to canvas.toBlob when the GPU path is missing or fails its
  // self-test, so a build always works.
  const FE = { tried: false, gpu: null, workers: [], seq: 0, waits: new Map(), mode: 'cpu', why: '' };
  function workerEncode(planes) {
    const id = ++FE.seq, q = FE.gpu.quant();
    return new Promise((resolve, reject) => {
      FE.waits.set(id, { resolve, reject });
      FE.workers[id % FE.workers.length].postMessage({ id, y: planes.y.buffer, cb: planes.cb.buffer, cr: planes.cr.buffer, qy: q.y, qc: q.c }, [planes.y.buffer, planes.cb.buffer, planes.cr.buffer]);
    });
  }
  async function decodeRgba(jpg) {
    const bmp = await createImageBitmap(new Blob([jpg], { type: 'image/jpeg' }));
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bmp, 0, 0); bmp.close();
    return x.getImageData(0, 0, W, H).data;
  }
  async function frameEngine() {
    if (FE.tried) return FE;
    FE.tried = true;
    try {
      if (!window.SLSGpu) throw new Error('gpu.js missing');
      const cv = document.createElement('canvas'); cv.width = 270; cv.height = 600; cv.className = 'live';
      const g = SLSGpu.create(cv);
      if (!g) throw new Error('WebGL2 with float render targets is not available');
      // Two Huffman workers (the phone has two big cores); results are matched by id.
      const nw = Math.max(2, Math.min(6, (navigator.hardwareConcurrency || 4) - 1));
      for (let k = 0; k < nw; k++) {
        const wk = new Worker(BASE + 'jpegw.js');
        wk.onmessage = (e) => {
          const w = FE.waits.get(e.data.id); if (!w) return;
          FE.waits.delete(e.data.id);
          if (e.data.error) w.reject(new Error(e.data.error)); else w.resolve({ jpg: new Uint8Array(e.data.jpg), sha: e.data.sha, ms: e.data.ms });
        };
        FE.workers.push(wk);
      }
      FE.gpu = g;
      // Self-test: a test card through the GPU encoder must decode and match.
      const t = document.createElement('canvas'); t.width = 540; t.height = 1200;
      const x = t.getContext('2d');
      const gr = x.createLinearGradient(0, 0, 540, 1200); gr.addColorStop(0, '#e4ff3c'); gr.addColorStop(0.5, '#3d7bff'); gr.addColorStop(1, '#ff5a5f');
      x.fillStyle = gr; x.fillRect(0, 0, 540, 1200);
      x.fillStyle = '#fff'; x.font = 'bold 120px sans-serif'; x.fillText('GPU', 140, 640);
      g.setQuality(FRAME_QUALITY); g.setLayout([0, 0, W, H], '#000000', null); g.composite(t);
      const ref = g.pixels();
      const t0 = performance.now();
      const enc = await workerEncode(g.transform());
      const got = await decodeRgba(enc.jpg);
      let se = 0;
      for (let i = 0; i < ref.length; i += 4) for (let c = 0; c < 3; c++) { const d = ref[i + c] - got[i + c]; se += d * d; }
      const psnr = 10 * Math.log10(255 * 255 / (se / (W * H * 3)));
      jslog('gpu engine: ' + g.renderer + ', self-test PSNR ' + psnr.toFixed(1) + ' dB, ' + Math.round(performance.now() - t0) + ' ms, ' + fmtSize(enc.jpg.length));
      if (!(psnr > 30)) throw new Error('self-test PSNR ' + psnr.toFixed(1) + ' dB');
      FE.mode = 'gpu';
    } catch (e) {
      FE.why = e.message; FE.mode = 'cpu';
      FE.workers.forEach((w) => w.terminate());
      if (FE.gpu) FE.gpu.dispose();
      FE.gpu = null; FE.workers = [];
      jslog('gpu engine off, using canvas.toBlob: ' + e.message);
    }
    return FE;
  }

  // Frames from the playing video: each decoded frame is composited on the GPU at
  // once; when the next frame arrives the previous one is encoded for every output
  // time it covers (so 24 -> 30 fps repeats frames and 60 -> 30 skips them).
  function streamVideo(v, start, fps, total, emit, isCancelled, wait) {
    return new Promise((resolve, reject) => {
      let i = 0, done = false, lastPF = -1, drops = 0, watchdog = 0;
      const g = FE.gpu;
      const finish = (err) => {
        if (done) return; done = true;
        clearTimeout(watchdog); v.pause(); v.onended = null; v.playbackRate = 1;
        jslog('stream: ' + i + '/' + total + ' frames, ' + drops + ' dropped by the compositor');
        if (err) reject(err); else resolve(i);
      };
      const arm = () => { clearTimeout(watchdog); watchdog = setTimeout(() => finish(Object.assign(new Error('the video stopped delivering frames'), { at: i })), 8000); };
      const flush = (m) => {
        const idx = [];
        while (i < total && start + i / fps < m - 1e-4) idx.push(i++);
        if (idx.length) emit(idx);
      };
      // Step mode: pause on every presented frame, composite it, then resume, so the
      // decoder never runs ahead of the encoder and the compositor drops nothing.
      const onFrame = async (now, md) => {
        if (done) return;
        v.pause();
        if (isCancelled()) { finish(new Error('cancelled')); return; }
        if (lastPF >= 0 && md.presentedFrames > lastPF + 1) {
          drops += md.presentedFrames - lastPF - 1;
          v.playbackRate = Math.max(0.25, v.playbackRate * 0.75);
        }
        lastPF = md.presentedFrames;
        flush(md.mediaTime);
        if (i >= total) { finish(); return; }
        g.composite(v);
        g.show();
        if (wait.full()) { clearTimeout(watchdog); await wait.drain(); if (done) return; }
        arm();
        v.requestVideoFrameCallback(onFrame);
        v.play().catch(finish);
      };
      v.onended = () => { flush(Infinity); finish(); };
      g.composite(v); g.show();                                  // the seeked logo frame
      v.muted = true; v.playbackRate = 0.75;
      arm();
      v.requestVideoFrameCallback(onFrame);
      v.play().catch(finish);
    });
  }

  async function buildAnimation(pg, logoId, name, from, to) {
    const fps = +segVal('#fpsSeg');
    let mode = segVal('#modeSeg');
    if (document.getElementById('loopUntilBoot') && document.getElementById('loopUntilBoot').checked) mode = 'loopboot';
    const secs = Math.max(0.5, Math.min(+$('#animLen').value, Math.max(0.5, (S.src.duration || 6) - ed.frameTime)));
    const frames = Math.max(1, Math.round(secs * fps));
    const start = ed.frameTime;
    const job = ('j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)).replace(/[^a-z0-9]/g, '');
    pg.step('frames', 'run', 'warming up the GPU');
    const fe = await frameEngine();
    const jb = await tool('anim_begin', job);
    if (!jb.ok) throw new Error(jb.message);
    const realGpu = fe.mode === 'gpu' ? fe.gpu : null;
    const hasFx = Object.values(ed.adj).some((v) => v) || ed.intro !== 'none' || ed.outro !== 'none' || ed.textLayers.length;
    // Use the GPU whenever available. If fx/text is active we pre-render each frame
    // into a canvas (render() applies adjustments/text/intro/outro) and then push
    // that canvas through the GPU encoder, so DCT/quantisation/Huffman stay fast.
    const gpu = realGpu;
    const manifest = new Array(frames);
    let sent = 0, ready = 0, uploaded = 0;
    const t0 = performance.now();
    pg.engine(gpu ? 'GPU · ' + (gpu.renderer || 'WebGL2') + (hasFx ? ' + fx' : '') : 'CPU · canvas (' + (fe.why || 'no GPU') + ')', gpu ? gpu.canvas : null);
    pg.step('frames', 'run', '0 / ' + frames);
    const fxCanvas = document.createElement('canvas'); fxCanvas.width = W; fxCanvas.height = H;
    const fxCtx = fxCanvas.getContext('2d', { willReadFrequently: true });

    // Ordered pipeline: encoded frames upload one after another while the GPU and
    // the worker already work on the next ones.
    const queue = [];
    let drainers = [];
    // Parallel upload pool: up to UPLOAD_POOL JPEGs are written concurrently instead
    // of one-at-a-time. This is the main bottleneck in long encode jobs.
    const UPLOAD_POOL = 3;
    const uploadQ = [];
    let activeUploads = 0;
    let uploadDrainers = [];
    const pumpUploads = () => {
      while (activeUploads < UPLOAD_POOL && uploadQ.length) {
        const task = uploadQ.shift(); activeUploads++;
        task().finally(() => { activeUploads--; pumpUploads(); });
      }
      if (!activeUploads && !uploadQ.length) {
        const d = uploadDrainers; uploadDrainers = []; d.forEach((r) => r());
      }
    };
    const waitUploads = () => new Promise((r) => { if (!activeUploads && !uploadQ.length) r(); else uploadDrainers.push(r); });
    // Encode backpressure waits ONLY on the buffered queue; the upload pool is
    // drained separately by waitUploads() at the end. Mixing them caused a
    // deadlock: when the queue filled, neither path woken the producer.
    const wait = { full: () => queue.length >= 5, drain: () => new Promise((r) => { if (queue.length < 2) r(); else drainers.push(r); }) };
    let failure = null;
    const progress = () => {
      const el = (performance.now() - t0) / 1000, eta = uploaded > 3 ? el / uploaded * (frames - uploaded) : 0;
      pg.set(from + (uploaded / frames) * (to - from - 4), 'Frame ' + uploaded + ' of ' + frames + ' · ' + fmtSize(sent) + ' sent' + (eta ? ' · about ' + fmtTime(eta) + ' left' : ''));
      pg.step('frames', null, uploaded + ' / ' + frames);
    };
    const emit = (indices, encoded) => {
      queue.push(encoded);
      uploadQ.push(async () => {
        if (!(failure || pg.cancelled)) {
          try {
            const { jpg, sha } = await encoded;
            ready += indices.length;
            await Promise.all(indices.map(async (i) => {
              if (pg.cancelled) { failure = new Error('cancelled'); return; }
              const fname = String(i).padStart(5, '0') + '.jpg';
              manifest[i] = sha + '  ' + fname;
              await uploadToPath(jpg, jb.dir + '/part0/' + fname);
              sent += jpg.length; uploaded++; progress();
            }));
          } catch (e) { failure = failure || e; }
        }
        // Always unwind the queue + wake the producer, even on cancel/failure.
        queue.shift();
        if (queue.length < 2) { const d = drainers; drainers = []; d.forEach((r) => r()); }
      });
      pumpUploads();
    };
    const encodeCurrent = () => workerEncode(gpu.transform());
    const cpuCanvas = gpu ? null : document.createElement('canvas');
    const cpuEncode = async (frame, prog) => {
      if (!cpuCanvas.width) { cpuCanvas.width = W; cpuCanvas.height = H; }
      render(cpuCanvas.getContext('2d'), W, H, false, frame, (typeof prog === 'number') ? prog : 1);
      const jpg = await canvasJpeg(cpuCanvas, FRAME_QUALITY);
      return { jpg, sha: await B.sha256Hex(jpg) };
    };

    try {
      let next = 0;
      if (gpu) {
        const first = await S.src.frameAt(start);
        gpu.setQuality(FRAME_QUALITY);
        let ov = null;
        if (ed.footer) { ov = document.createElement('canvas'); ov.width = W; ov.height = H; drawFooter(ov.getContext('2d'), W); }
        gpu.setLayout(placeRect(first.videoWidth || first.width, first.videoHeight || first.height), ed.bg, ov);
        if (!hasFx && S.src.kind === 'video' && 'requestVideoFrameCallback' in HTMLVideoElement.prototype) {
          try {
            next = await streamVideo(first, start, fps, frames, (idx) => emit(idx, encodeCurrent()), () => pg.cancelled, wait);
          } catch (e) {
            if (e.message === 'cancelled') throw e;
            next = e.at || 0;
            jslog('stream fell back to seeking at frame ' + next + ': ' + e.message);
          }
        }
      }
      for (let i = next; i < frames; i++) {                      // seek path (GIFs, fallback)
        if (pg.cancelled) throw new Error('cancelled');
        if (failure) throw failure;
        const frame = await S.src.frameAt(start + i / fps);       // frame 0 is exactly the logo frame
        if (gpu && hasFx) { const prog = frames > 1 ? i / (frames - 1) : 1; render(fxCtx, W, H, false, frame, prog); gpu.composite(fxCanvas); gpu.show(); emit([i], encodeCurrent()); }
        else if (gpu) { gpu.composite(frame); gpu.show(); emit([i], encodeCurrent()); }
        else { const prog = frames > 1 ? i / (frames - 1) : 1; emit([i], cpuEncode(frame, prog)); }
        if (wait.full()) await wait.drain();
      }
      await waitUploads();
      if (failure) throw failure;
      if (pg.cancelled) throw new Error('cancelled');
      if (manifest.some((m) => !m)) throw new Error('some frames are missing');
      await uploadToPath(new TextEncoder().encode(manifest.join('\n') + '\n'), jb.dir + '/manifest.sha256');
      const el = (performance.now() - t0) / 1000;
      jslog('anim frames: ' + frames + ' in ' + el.toFixed(1) + ' s (' + (frames / el).toFixed(1) + ' fps) via ' + fe.mode);
      pg.step('frames', 'done', frames + ' frames · ' + fmtSize(sent) + ' · ' + (frames / el).toFixed(1) + ' fps');
      pg.step('pack', 'run'); pg.set(to - 4, 'Checking every frame and packing the animation…');
      const r = await tool('anim_build', job, String(fps), mode, name, String(frames), ed.srcName, start.toFixed(3), logoId || '');
      if (!r.ok) throw new Error(r.message || r.error);
      pg.step('pack', 'done', fmtSize(r.size));
      return r;
    } catch (e) {
      failure = failure || e;
      await chain.catch(() => {});
      await tool('anim_abort', job);
      if (S.src && S.src.kind === 'video') {
        if (S.src.snapshot) await S.src.snapshot(ed.frameTime).catch(() => {});
        else await S.src.frameAt(ed.frameTime).catch(() => {});
      }
      throw e;
    }
  }

  $('#saveLogo').onclick = async () => {
    if (!ed.src || S.busy) return;
    const withAnim = animWanted();
    const setAnim = withAnim && $('#setAnim').checked;
    const setLogo = $('#setLogo').checked;
    const name = $('#logoName').value.trim() || 'My logo';
    S.busy = true;
    const steps = [['logo', 'Mi logo']].concat(withAnim ? [['frames', 'Animation frames'], ['pack', 'Verify and pack']] : [])
      .concat(setLogo ? [['applyLogo', 'Write Mi logo']] : []).concat(setAnim ? [['applyAnim', 'Set boot animation']] : []);
    const pg = progressSheet(withAnim ? 'Converting your video' : 'Saving your logo', steps);
    let logoId = null, anim = null, wroteLogo = false, setA = false;
    const notes = [];
    try {
      // Take a real snapshot of the chosen frame for the Mi logo. Using the
      // video element directly painted a stale (usually last) frame.
      let logoSrc = ed.src;
      let logoProg = 1;
      if (ed.srcType === 'text' && ed.textLayers.length) {
        logoSrc = null;                    // background only; text layers animate
        logoProg = 1;
      } else if (S.src && ed.srcType === 'video' && S.src.snapshot) {
        logoSrc = await S.src.snapshot(ed.frameTime);
        ed.src = logoSrc;
      }
      let logoEnd = withAnim ? 10 : 70;
      if (setLogo) {
        pg.step('logo', 'run'); pg.set(2, 'Rendering the Mi logo…');
        const c = document.createElement('canvas'); c.width = W; c.height = H;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        render(ctx, W, H, false, logoSrc, logoProg);
        const bmp = B.encodeSlot(ctx.getImageData(0, 0, W, H).data);
        const sha = await B.sha256Hex(bmp);
        const gz = await B.gzip(bmp);
        await upload(gz, 'slotgz', sha, '', (p) => pg.set(2 + p * (logoEnd - 6), 'Uploading the Mi logo · ' + fmtSize(gz.length * p) + ' of ' + fmtSize(gz.length)));
        const r = await tool('create', ed.srcType, name, sha, sha, ed.srcName, ed.srcType === 'video' ? ed.frameTime.toFixed(3) : '');
        if (!r.ok) throw new Error(r.message || r.error);
        logoId = r.id;
        const jpg = await makeThumbJpeg(c);
        await upload(jpg, 'preview', await B.sha256Hex(jpg), r.id);
        S.previews.set(r.id, 'data:image/jpeg;base64,' + B.toBase64(jpg));
        pg.step('logo', 'done', r.duplicate ? 'already in library' : 'saved');
      }
      pg.set(logoEnd, '');
      if (withAnim) anim = await buildAnimation(pg, logoId, name, logoEnd, 90);
      // buildAnimation seeks the video to the end; restore the chosen frame so
      // the editor and any later render still show the right picture.
      if (S.src && ed.srcType === 'video' && S.src.snapshot) {
        ed.src = await S.src.snapshot(ed.frameTime);
        drawEditor();
      }
      if (setLogo) {
        pg.step('applyLogo', 'run'); pg.set(92, 'Writing the Mi logo (validate, write, read back)…');
        const ar = await tool('apply', logoId);
        if (ar.ok) { wroteLogo = !!ar.written; pg.step('applyLogo', 'done', ar.already ? 'already on phone' : ar.dry_run ? 'dry run' : 'verified'); }
        else { pg.step('applyLogo', 'err'); notes.push('Mi logo not written: ' + (ar.message || ar.error)); }
      }
      if (setAnim && anim) {
        pg.step('applyAnim', 'run'); pg.set(97, 'Setting the boot animation…');
        const sr = await tool('anim_apply', anim.id);
        if (sr.ok) { setA = true; pg.step('applyAnim', 'done', 'next boot'); } else { pg.step('applyAnim', 'err'); notes.push('Boot animation not set: ' + (sr.message || sr.error)); }
      }
      pg.set(100, 'Done');
      await refresh();
      const what = ['the Mi logo' + (wroteLogo ? ' (written and verified)' : '')];
      if (anim) what.push('a ' + fmtSize(anim.size) + ' boot animation' + (setA ? ' (set for the next boot)' : ''));
      const reboot = wroteLogo || setA;
      const b = pg.done('<p class="result ' + (notes.length ? 'err' : 'ok') + '">Saved ' + what.join(' and ') + '.' + (notes.length ? ' ' + esc(notes.join(' ')) : '') + '</p>' +
        (reboot ? '<p class="lede">Reboot to see the Mi logo flow into the animation.</p>' : ''),
        '<button class="btn neutral" id="pgClose" type="button">Done</button>' +
        (reboot ? '<button class="btn accent" id="pgReboot" type="button">' + icon('power', 'sm') + 'Reboot now</button>' : '<button class="btn accent" id="pgOpen" type="button">Review</button>'));
      if (!notes.length) celebrate(b.querySelector('#pgResult'));
      b.querySelector('#pgClose').onclick = () => { closeSheet(); pushClose($('#create')); goPage(0); };
      const ob = b.querySelector('#pgOpen');
      if (ob) ob.onclick = () => { closeSheet(); pushClose($('#create'), () => { goPage(0, false); openDetail(logoId); }); };
      const rb = b.querySelector('#pgReboot');
      if (rb) rb.onclick = rebootFlow;
    } catch (e) {
      const cancelled = e.message === 'cancelled';
      jslog('save: ' + e.message);
      pg.step(withAnim && logoId ? 'frames' : 'logo', 'err');
      const b = pg.done('<p class="result err">' + (cancelled ? 'Cancelled.' + (logoId ? ' The Mi logo was saved; the animation was not.' : '') : 'Failed: ' + esc(e.message)) + '</p>',
        '<button class="btn neutral" id="pgClose" type="button">Close</button>');
      b.querySelector('#pgClose').onclick = () => { closeSheet(); refresh(); };
    } finally {
      S.busy = false;
    }
  };

  // ------------------------------------------------------------ import
  $('#impPick').onclick = () => $('#impFile').click();
  $('#impFile').onchange = async () => {
    const f = $('#impFile').files[0];
    $('#impFile').value = '';
    if (!f || S.busy) return;
    if (!/\.(zip|img|bin)$/i.test(f.name)) { openSource(f, f.name); return; }   // video, GIF, picture -> Create
    if (f.size > 67108864 + 4096) { snack('That file is too large to be a logo image or splash zip.', 6000); return; }
    S.busy = true;
    const box = $('#impProgress'), bar = box.querySelector('i'), txt = box.querySelector('span');
    box.hidden = false; bar.style.width = '0%';
    const safe = f.name.replace(/[^A-Za-z0-9._ ()-]/g, '_').slice(0, 80) || 'upload.zip';
    try {
      txt.textContent = 'Reading ' + f.name + '…';
      const bytes = new Uint8Array(await f.arrayBuffer());
      await KSU.exec('mkdir -p ' + q(SD_IMPORT));
      await uploadToPath(bytes, SD_IMPORT + '/' + safe, (p) => { bar.style.width = (p * 85).toFixed(1) + '%'; txt.textContent = 'Uploading · ' + fmtSize(bytes.length * p) + ' of ' + fmtSize(bytes.length); });
      bar.style.width = '92%'; txt.textContent = 'Checking the logo image…';
      const r = await tool('import', SD_IMPORT + '/' + safe);
      bar.style.width = '100%';
      if (r.ok) {
        txt.textContent = r.duplicate ? 'Valid. Already in your library.' : 'Valid. Added to your library.';
        await refresh();
        if (entryById(r.id)) setTimeout(() => { goPage(0); openDetail(r.id); }, 600);
      } else txt.textContent = 'Rejected: ' + (r.message || r.error);
      scanImports();
    } catch (e) {
      txt.textContent = 'Upload failed: ' + e.message;
    } finally { S.busy = false; }
  };
  async function scanImports() {
    const r = await tool('scan');
    const list = $('#impList');
    if (!r.ok) { list.innerHTML = '<p class="res err">' + esc(r.message) + '</p>'; return; }
    const files = r.files.filter((f) => ['zip', 'zip_anim', 'zip_nologo', 'img', 'video', 'gif', 'png', 'jpg', 'webp'].includes(f.type));
    if (!files.length) { list.innerHTML = '<p class="muted">Nothing there yet.</p>'; return; }
    list.innerHTML = '';
    for (const f of files) {
      const it = document.createElement('div'); it.className = 'row';
      const media = ['video', 'gif', 'png', 'jpg', 'webp'].includes(f.type);
      const moving = f.type === 'video' || f.type === 'gif';
      const label = { img: 'Device logo image', zip: 'Splash zip (device logo)', zip_anim: 'Boot animation (moves)', zip_nologo: 'Zip without logo.img', video: 'Video (logo + animation)', gif: 'Animated image', png: 'Picture', jpg: 'Picture', webp: 'Picture' }[f.type];
      it.innerHTML = '<div class="ic">' + icon(f.type === 'img' ? 'file' : f.type === 'zip_anim' ? 'film' : media ? (moving ? 'video' : 'image') : 'zip') + '</div>' +
        '<div class="tx"><b>' + esc(f.name) + '</b><span>' + esc(label) + ' · ' + fmtSize(f.size) + '</span><div class="res"></div></div>' +
        (f.type === 'zip_nologo' ? '' : '<button class="btn sm accent" type="button">' + (f.type === 'zip_anim' ? 'Import animation' : media ? (moving ? 'Make animation' : 'Make logo') : 'Import') + '</button>');
      const btn = it.querySelector('button');
      if (btn && media) btn.onclick = () => openImported(f);
      else if (btn) btn.onclick = async () => {
        btn.disabled = true; btn.textContent = 'Checking…';
        const res = await tool('import', f.path);
        const out = it.querySelector('.res');
        if (res.ok) {
          out.className = 'res ok';
          out.textContent = res.duplicate ? 'Valid. Already in the library.' : (f.type === 'zip_anim' ? 'Imported as a boot animation.' : 'Valid. Added to the library.');
          btn.textContent = 'Done'; btn.className = 'btn sm neutral';
          await refresh();
          if (f.type === 'zip_anim' && res.id) setTimeout(() => { animSheet(res.id); }, 500);
        } else {
          out.className = 'res err';
          out.textContent = 'Rejected: ' + (res.message || res.error);
          btn.textContent = 'Import'; btn.disabled = false;
        }
      };
      list.appendChild(it);
    }
  }
  $('#impRefresh').onclick = scanImports;

  // ------------------------------------------------------------ logs viewer
  {
    const box = $('#logBox'), btn = $('#logBtn'), copyBtn = $('#logCopyBtn');
    const loadLogs = async () => {
      btn.disabled = true; btn.textContent = 'Loading…';
      const r = await tool('log_tail', '150');
      btn.disabled = false;
      if (!r.ok) { btn.textContent = 'Show logs'; snack(r.message || r.error); return; }
      const lines = (r.lines || []).map((l) => (typeof l === 'string' ? l : (l && l.line) || '')).filter(Boolean);
      box.textContent = lines.length ? lines.join('\n') : 'Log is empty.';
      box.hidden = false; box.scrollTop = box.scrollHeight;
      btn.textContent = 'Refresh logs';
      copyBtn.hidden = false;
    };
    btn.onclick = () => { if (!box.hidden && btn.textContent === 'Refresh logs') { loadLogs(); return; } loadLogs(); };
    copyBtn.onclick = () => {
      const text = box.textContent || '';
      const doCopy = () => {
        navigator.clipboard.writeText(text).then(() => snack('Logs copied to clipboard.'), () => { try { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); snack('Logs copied.'); } catch (e) { snack('Copy failed.'); } });
      };
      if (navigator.clipboard && window.isSecureContext) doCopy(); else {
        try { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); snack('Logs copied.'); } catch (e) { snack('Copy failed.'); }
      }
    };
  }

  // ------------------------------------------------------------ device
  function renderDevice() {
    const i = S.info;
    const cur = currentEntry();
    const rows = [
      ['Detected', esc(i.device_detected), ''],
      ['Logo node', esc(i.node) + ' · ' + fmtSize(i.node_size), ''],
      ['On the partition', esc(cur ? cur.name : 'unknown logo'), ''],
      ['Original backup', i.backup_ok ? 'Verified' : 'Missing or damaged', i.backup_ok ? 'ok' : 'bad'],
      ['Partition SHA256', '<code>' + esc((i.partition_sha || '').slice(0, 16)) + '…</code>', ''],
      ['Module', esc(i.version), ''],
      ['Root', esc(i.root), ''],
    ];
    // `v` is HTML on purpose (the sha row wraps it in <code>), but `c` is a CSS
    // class and must never come from device data unchecked.
    $('#devInfo').innerHTML = rows.map(([k, v, c]) => '<dt>' + esc(k) + '</dt><dd class="' + esc(c) + '">' + v + '</dd>').join('');
    const act = animById(S.animState.active);
    const lb = S.animState.last_boot || '';
    $('#animInfo').innerHTML = [
      ['Active', act ? esc(act.name) : 'ROM default', act ? 'ok' : ''],
      ['Last boot', esc(lb || 'no custom animation yet'), lb.startsWith('mounted') ? 'ok' : lb.startsWith('disabled') || lb.startsWith('skipped') ? 'bad' : ''],
      ['ROM file', '<code>' + esc(S.animState.target || 'none found') + '</code>', ''],
      ['Method', 'In-memory bind mount at boot; no partition is written', ''],
    ].map(([k, v, c]) => '<dt>' + esc(k) + '</dt><dd class="' + c + '">' + v + '</dd>').join('');
    $('#animOffBtn').hidden = !act;
    segSet('#devSeg', i.device_selected || 'auto');
    const sel = i.device_selected, warn = $('#devWarn');
    warn.hidden = !(sel && sel !== 'auto' && sel !== i.device_detected);
    warn.textContent = 'Selected ' + sel + ' but the phone reports ' + i.device_detected + '. Both use the same logo layout.';
    segSet('#s13Seg', i.slot13_default || 'entry');
    $('#dryRun').checked = !!i.dry_run;
    $('#purge').checked = !!i.purge_on_uninstall;
    $('#origText').innerHTML = 'Backed up from this phone at install. A copy is in <code>' + esc(i.backup_sd) +
      '</code>: keep one on a PC. Without the module it can be flashed with <code>fastboot flash logo logo_original.img</code>.';
  }
  async function setSetting(k, v) {
    const r = await tool('settings', k, v);
    if (!r.ok) snack(r.message);
    await refresh();
  }
  $$('#devSeg button').forEach((b) => {
    b.onclick = async () => {
      const v = b.dataset.v;
      if (v === (S.info.device_selected || 'auto')) return;
      if (v !== 'auto' && v !== S.info.device_detected &&
        !(await confirmBox('Use ' + v + '?', 'The phone reports ' + esc(S.info.device_detected) + '. Only change this if detection is wrong.', 'Use ' + v, true))) return;
      setSetting('device_selected', v);
    };
  });
  $$('#s13Seg button').forEach((b) => { b.onclick = () => { if (b.dataset.v !== S.info.slot13_default) setSetting('slot13_default', b.dataset.v); }; });
  $('#dryRun').onchange = () => setSetting('dry_run', $('#dryRun').checked ? '1' : '0');
  $('#purge').onchange = () => setSetting('purge_on_uninstall', $('#purge').checked ? '1' : '0');
  $('#fwBtn').onclick = async () => {
    const btn = $('#fwBtn'); btn.disabled = true; btn.textContent = 'Reading…';
    const r = await tool('fwinfo');
    btn.disabled = false; btn.textContent = 'Read again';
    if (!r.ok) { snack(r.message); return; }
    const rom = (r.vendor_fingerprint.match(/V\d+\.\d+\.\d+\.\d+\.\w+/) || [r.vendor_fingerprint])[0];
    $('#fwInfo').innerHTML = '<dt>ROM vendor blobs</dt><dd>' + esc(rom) + '</dd>' +
      r.parts.map((x) => '<dt>' + esc(x.part) + '</dt><dd>' + esc(x.version || 'no version string') + '<br><code>' + esc(x.sha256.slice(0, 16)) + '…</code></dd>').join('');
  };
  $('#animOffBtn').onclick = async () => { const r = await tool('anim_off'); snack(r.ok ? 'The ROM animation plays from the next boot.' : r.message, 4000); refresh(); };
  $('#disableBtn').onclick = async () => {
    if (!(await confirmBox('Restore and disable?', 'Writes the original logo back, verifies it, turns off the custom boot animation and disables the module. Reboot afterwards.', 'Restore and disable', true))) return;
    const r = await tool('restore_disable');
    snack(r.ok ? 'Original logo restored. The module is disabled after a reboot.' : 'Failed: ' + (r.message || r.error), 8000);
    await refresh();
  };
  $('#restoreBtn').onclick = async () => {
    if (!(await confirmBox('Restore the original logo?', 'Writes the logo partition with the backup taken at install, then verifies it.', 'Restore', true))) return;
    snack('Restoring…', 60000);
    const r = await tool('restore');
    if (r.ok) snack(r.already ? 'The original logo is already on the partition.' : r.dry_run ? 'Dry run: nothing written.' : 'Original restored and verified. Reboot to see it.', 6000);
    else snack('Restore failed: ' + (r.message || r.error), 8000);
    await refresh();
  };

  // ------------------------------------------------------------ live preview
  // Plays the animation inside the editor canvas using the current editor
  // settings (fit/scale/offset/bg/footer) and the chosen loop/hold mode.
  function stopPreview() {
    if (pvRaf) { cancelAnimationFrame(pvRaf); pvRaf = 0; }
    if (pvTimeout) { clearTimeout(pvTimeout); pvTimeout = 0; }
    const po = $('#previewOn'); if (po) po.checked = false;
  }
  function startPreview() {
    if (!S.src || !ed.src) return;
    stopPreview();
    const fps = +segVal('#fpsSeg') || 30, mode = segVal('#modeSeg');
    const dur = (S.src.duration || 6);
    const start = ed.frameTime;
    const secs = Math.max(0.5, Math.min(+$('#animLen').value, dur - ed.frameTime));
    const end = start + secs;
    pvT0 = performance.now();
    const step = 1000 / fps;
    const c = $('#edCanvas'), ctx = c.getContext('2d');
    const render_ = (frame, prog) => { render(ctx, c.width, c.height, ed.overlay, frame, prog); };
    let t = start;
    const tick = async () => {
      if (!pvRaf) return;
      let now = performance.now();
      let seek = start + ((now - pvT0) / 1000) * 1;
      if (mode === 'hold' && seek > end) seek = end;
      if (seek >= end) {
        if (mode === 'loop' || mode === 'loopboot') { pvT0 = now; seek = start; }
        else { stopPreview(); if (ed.src) render_(ed.src); return; }
      }
      try {
        const frame = await S.src.frameAt(seek);
        const prog = secs > 0 ? (seek - start) / secs : 1;
        render_(frame, prog);
      } catch (e) { /* keep last frame */ }
      pvRaf = requestAnimationFrame(tick);
    };
    pvRaf = requestAnimationFrame(tick);
    const po = $('#previewOn'); if (po) po.checked = true;
  }
  $('#previewOn').onchange = () => { if ($('#previewOn').checked) startPreview(); else stopPreview(); };
  $$('#motionSeg button').forEach((b) => {
    b.onclick = () => {
      ed.motion = b.dataset.v; segSet('#motionSeg', ed.motion);
      if (ed.srcType === 'image' && S.src) {
        // rebuild animated source when motion is enabled
        if (ed.motion !== 'none') { S.src = imageMotionSource(ed.src, ed.srcName, ed.motion); ed.srcType = 'video'; }
        startEditor(ed.src, ed.srcName, 'video');
      }
      updateAnimOpts(); drawEditor();
    };
  });

  // Every button: a light tick on press (the spring squish is in CSS).
  document.addEventListener('pointerdown', (e) => { const b = e.target.closest('button:not(:disabled)'); if (b && !b.closest('.tile, .chip, .tab')) haptic(5); }, { passive: true });
  // Toggles: squash the knob on change.
  document.addEventListener('change', (e) => { const t = e.target; if (t.matches && t.matches('.toggle input')) { const i = t.nextElementSibling; i.classList.remove('boing'); void i.offsetWidth; i.classList.add('boing'); haptic(6); } });

  // Back key / gesture: close the top layer first.
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#modal').hidden && !S.busy) closeSheet();
    else if (!$('#detail').hidden) closeDetail();
    else if (!$('#create').hidden) closeCreate();
  });

  // Test hooks for the desktop mock only (tools/webui_mock); absent on the phone.
  if (window.SLS_FIXTURE) window.__sls = { openSource };

  // ------------------------------------------------------------ start
  (function start() {
    try {
      initlog('begin', true, 'booting webui');
      goPage(0, false);
      $('#grid').innerHTML = '<div class="tile"><div class="th skel"></div></div>'.repeat(4);
      initlog('grid', true);
    } catch (e) { jslog('init:grid ERR ' + e.message, 'err'); }
    if (!KSU.available()) { fatal('The KernelSU WebUI bridge is not available.'); initlog('ksu', false, 'missing'); return; }
    initlog('ksu', true);
    tool('unstage').catch((e) => jslog('init:unstage ERR ' + e.message, 'err'));
    refresh().then((ok) => initlog('refresh', !!ok)).catch((e) => { jslog('init:refresh ERR ' + e.message, 'err'); fatal('Boot data could not be loaded: ' + e.message); });
    initlog('end', true);
  })();
})();
