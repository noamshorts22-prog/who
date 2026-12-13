/*!
 * WHO_PHOTOS — gallery capture module for the who page.
 * Multi-select, 1600px JPEG compression in canvas, independent EXIF read
 * (DateTimeOriginal / GPS / Model), upload with real progress, metadata in the
 * same JSON shape ops.html already reads.
 *
 * Transport is byte-identical to the page: PUT https://ntfy.sh/<topic> with a
 * Filename header, then one JSON message {id,type:'photos',...} with photos[].
 *
 * window.WHO_PHOTOS.init(opts) -> api
 *
 *   opts.mount        element: the module builds its own gallery inside it
 *   opts.pick/input/grid/track/trackbar/stat
 *                     elements index.html already has; when these are given the
 *                     module drives them and builds no UI of its own
 *   opts.start(files, metas)
 *                     hand the picked files to the page's own pipeline instead
 *                     of this module's
 *   opts.send(obj)    publish the photos message through the page's transport
 *   opts.from, pageId, test, topic, endpoint, concurrency, maxEdge, quality
 *
 *   window.WHO_PHOTOS.open()   opens the picker on the last instance
 *   window.WHO_PHOTOS.demo()   runs the demo gallery, if the page passed demoPick
 *
 * A tile is always a 320px thumbnail drawn from the file the person selected
 * (never a drawn placeholder), carrying the real GPS and date badges.
 */
(function (global) {
  'use strict';

  var VERSION = '1.2.0';
  var lastApi = null;

  var DEFAULTS = {
    endpoint: 'https://ntfy.sh/',
    topic: 'sb-k7q2m9x4rt8wzp3n',
    maxEdge: 1600,
    thumbEdge: 320,
    quality: 0.82,
    minQuality: 0.5,
    maxBytes: 880 * 1024,
    concurrency: /iPhone|iPad|iPod/.test(navigator.userAgent) ? 2 : 3,
    retries: 6,
    autoSendMeta: true,
    chunk: 12,
    maxFiles: 60,
    exifScan: 3145728,
    timeout: 70000
  };

  var LABELS = {
    head: 'GALLERY',
    pick: 'בחר תמונות',
    pickSub: 'מהגלריה · בחירה מרובה',
    more: 'בחר עוד',
    retry: 'נסה שוב',
    lead: 'בחר תמונות ואני אקח אותן. רק מה שתבחר יישלח.',
    empty: 'לא נבחרו תמונות.',
    sending: 'שולח',
    done: 'נשלחו',
    failed: 'נכשלו',
    skip: 'דלג',
    big: 'הקובץ גדול מדי',
    format: 'הדפדפן לא מצליח לפתוח את הפורמט',
    noGeo: ''
  };

  /* ---------- small helpers ---------- */

  function assign(t) {
    for (var i = 1; i < arguments.length; i++) {
      var s = arguments[i];
      if (!s) continue;
      for (var k in s) if (Object.prototype.hasOwnProperty.call(s, k)) t[k] = s[k];
    }
    return t;
  }

  function $(sel, root) {
    if (!sel) return null;
    if (typeof sel === 'string') return (root || global.document).querySelector(sel);
    return sel;
  }

  function el(tag, cls, text) {
    var n = global.document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function nowISO() { return new Date().toISOString(); }

  function fingerprint() {
    var p = [navigator.userAgent, screen.width + 'x' + screen.height, screen.colorDepth,
      navigator.hardwareConcurrency || '', navigator.deviceMemory || '',
      Intl.DateTimeFormat().resolvedOptions().timeZone || '', navigator.language || ''];
    var s = p.join('|'), h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    var g = (h >>> 0).toString(16);
    while (g.length < 8) g = '0' + g;
    return g.slice(0, 8);
  }

  function deviceInfo() {
    var ua = navigator.userAgent || '';
    var os = /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : '';
    var br = /CriOS/.test(ua) ? 'Chrome iOS' : /FxiOS/.test(ua) ? 'Firefox iOS' : /EdgiOS/.test(ua) ? 'Edge iOS'
      : /SamsungBrowser/.test(ua) ? 'Samsung' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /Firefox\//.test(ua) ? 'Firefox' : '';
    var m = ua.match(/OS (\d+[_.]\d+)/);
    var v = m ? m[1].replace('_', '.') : (ua.match(/Android (\d+[\.\d]*)/) || [])[1] || '';
    return { os: os + (v ? ' ' + v : ''), br: br };
  }

  function timeout(p, ms, fb) {
    return Promise.race([p, new Promise(function (r) { setTimeout(function () { r(fb); }, ms); })]);
  }

  /* ---------- EXIF ---------- */

  function szOf(t) { return [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8][t] || 0; }

  function tiffMeta(v, base) {
    var le, u16, u32;
    if (base + 8 > v.byteLength) return null;
    le = v.getUint16(base) === 0x4949;
    u16 = function (o) { return v.getUint16(o, le); };
    u32 = function (o) { return v.getUint32(o, le); };
    if (u16(base + 2) !== 42) return null;

    function readIFD(ptr) {
      var out = {};
      if (!(ptr > 0) || ptr + 2 > v.byteLength) return out;
      var cnt = u16(ptr);
      if (cnt > 400) return out;
      for (var i = 0; i < cnt; i++) {
        var e = ptr + 2 + i * 12;
        if (e + 12 > v.byteLength) break;
        var tag = u16(e), type = u16(e + 2), count = u32(e + 4), sz = szOf(type) * count;
        var vo = sz <= 4 ? e + 8 : base + u32(e + 8);
        if (vo < 0 || vo + sz > v.byteLength) continue;
        out[tag] = { t: type, c: count, o: vo };
      }
      return out;
    }

    var ifd0 = readIFD(base + u32(base + 4));

    function str(t) {
      if (!t) return '';
      var s = '';
      for (var i = 0; i < t.c && i < 64; i++) {
        var c = v.getUint8(t.o + i);
        if (!c) break;
        s += String.fromCharCode(c);
      }
      return s.trim();
    }

    function rat(o) {
      var d = v.getUint32(o + 4, le);
      return d ? v.getUint32(o, le) / d : 0;
    }

    function coord(t) {
      if (!t || t.c < 3) return null;
      var x = rat(t.o) + rat(t.o + 8) / 60 + rat(t.o + 16) / 3600;
      return isFinite(x) ? x : null;
    }

    var out = { date: '', time: '', make: '', model: '', cam: '', lat: null, lon: null, orientation: 0, w: 0, h: 0 };

    var ex = ifd0[0x8769] ? readIFD(base + u32(ifd0[0x8769].o)) : {};
    var dt = str(ex[0x9003]) || str(ex[0x9004]) || str(ifd0[0x0132]);
    var dm = dt.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}:\d{2}:\d{2})/);
    if (dm) { out.date = dm[1] + '-' + dm[2] + '-' + dm[3]; out.time = dm[4]; }
    else {
      dm = dt.match(/^(\d{4}):(\d{2}):(\d{2})/);
      if (dm) out.date = dm[1] + '-' + dm[2] + '-' + dm[3];
    }

    out.make = str(ifd0[0x010F]).slice(0, 24);
    out.model = str(ifd0[0x0110]).slice(0, 32);
    out.cam = [out.make, out.model].filter(Boolean).join(' ').slice(0, 40);

    if (ifd0[0x0112]) out.orientation = v.getUint16(ifd0[0x0112].o, le);
    if (ex[0xA002]) out.w = v.getUint32(ex[0xA002].o, le) || 0;
    if (ex[0xA003]) out.h = v.getUint32(ex[0xA003].o, le) || 0;

    var gps = ifd0[0x8825] ? readIFD(base + u32(ifd0[0x8825].o)) : {};
    if (gps[0x0002] && gps[0x0004]) {
      var la = coord(gps[0x0002]), lo = coord(gps[0x0004]);
      var nref = str(gps[0x0001]), eref = str(gps[0x0003]);
      if (la != null && lo != null && Math.abs(la) <= 90 && Math.abs(lo) <= 180) {
        out.lat = +(nref === 'S' ? -la : la).toFixed(5);
        out.lon = +(eref === 'W' ? -lo : lo).toFixed(5);
      }
    }
    return out;
  }

  function fromJpeg(v) {
    var off = 2, n = v.byteLength;
    while (off + 10 < n) {
      var m = v.getUint16(off);
      if (m === 0xFFE1) {
        var sz = v.getUint16(off + 2);
        if (v.getUint32(off + 4) === 0x45786966 && v.getUint16(off + 8) === 0) return tiffMeta(v, off + 10);
        if (!sz) return null;
        off += 2 + sz;
      } else if (m === 0xFFDA) {
        return null;
      } else if (m >= 0xFFC0 && m <= 0xFFFE) {
        off += 2 + v.getUint16(off + 2);
      } else {
        return null;
      }
    }
    return null;
  }

  /* HEIC keeps its Exif item inside an ISO-BMFF box, so there is no APP1
     segment at a fixed place. Scan the head of the file for the ASCII marker
     cameras write in front of the TIFF block. */
  function fromScan(v) {
    var end = Math.min(v.byteLength - 8, 3 * 1024 * 1024);
    for (var i = 0; i < end; i++) {
      if (v.getUint8(i) === 0x45 && v.getUint8(i + 1) === 0x78 && v.getUint8(i + 2) === 0x69 &&
          v.getUint8(i + 3) === 0x66 && v.getUint8(i + 4) === 0 && v.getUint8(i + 5) === 0) {
        var base = i + 6;
        var h = v.getUint16(base), t = v.getUint16(base + 2);
        if ((h === 0x4949 && t === 42) || (h === 0x4D4D && t === 42)) return tiffMeta(v, base);
      }
    }
    return null;
  }

  function parseExif(buf) {
    try {
      var v = buf instanceof DataView ? buf : new DataView(buf);
      if (v.byteLength < 12) return null;
      if (v.getUint16(0) === 0xFFD8) return fromJpeg(v);
      return fromScan(v);
    } catch (e) { return null; }
  }

  /* A JPEG keeps its APP1 block in the first kilobytes. A HEIC hides the same
     TIFF inside an ISO-BMFF item, so it needs a wider window. Reading the
     whole 12MB file on an iPhone just to find EXIF wastes the memory the
     compression step needs. */
  function readFileMeta(file) {
    if (!file || !file.size) return Promise.resolve(null);
    var type = (file.type || '').toLowerCase();
    if (type && !/^image\//.test(type)) return Promise.resolve(null);
    var jpegish = /jpe?g/.test(type) || /\.jpe?g$/i.test(file.name || '');
    var head = Math.min(file.size, jpegish ? 262144 : 4194304);
    return file.slice(0, head).arrayBuffer().then(function (ab) {
      return parseExif(ab);
    }).catch(function () { return null; });
  }

  /* ---------- decode + compress ---------- */

  function fromImageTag(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file);
      var img = new global.Image();
      img.onload = function () { URL.revokeObjectURL(url); res(img); };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('decode')); };
      img.decoding = 'async';
      img.src = url;
    });
  }

  function decode(file) {
    if (global.createImageBitmap) {
      var p = null;
      try { p = global.createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { p = null; }
      if (p && typeof p.then === 'function') {
        return p.then(function (b) { return b; }, function () {
          return global.createImageBitmap(file).catch(function () {
            return fromImageTag(file);
          });
        });
      }
    }
    return fromImageTag(file);
  }

  function dataUrlToBlob(d) {
    var parts = d.split(','), mime = (parts[0].match(/data:([^;]+)/) || [])[1] || 'image/jpeg';
    var bin = global.atob(parts[1]), n = bin.length, u = new Uint8Array(n);
    for (var i = 0; i < n; i++) u[i] = bin.charCodeAt(i);
    return new Blob([u], { type: mime });
  }

  function encode(canvas, q) {
    return new Promise(function (res) {
      if (canvas.toBlob) {
        canvas.toBlob(function (b) { res(b || null); }, 'image/jpeg', q);
      } else {
        try { res(dataUrlToBlob(canvas.toDataURL('image/jpeg', q))); } catch (e) { res(null); }
      }
    });
  }

  function compress(file, opts) {
    var o = assign({}, DEFAULTS, opts || {});
    return decode(file).then(function (bmp) {
      var w = bmp.width || bmp.naturalWidth, h = bmp.height || bmp.naturalHeight;
      if (!w || !h) throw new Error('empty');
      var s = Math.min(1, o.maxEdge / Math.max(w, h));
      var W = Math.max(1, Math.round(w * s)), H = Math.max(1, Math.round(h * s));
      var c = global.document.createElement('canvas');
      c.width = W; c.height = H;
      var x = c.getContext('2d');
      if (!x) throw new Error('canvas');
      x.fillStyle = '#fff';
      x.fillRect(0, 0, W, H);
      x.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in x) x.imageSmoothingQuality = 'high';
      x.drawImage(bmp, 0, 0, W, H);
      if (bmp.close) try { bmp.close(); } catch (e) {}

      var q = o.quality;
      return encode(c, q).then(function step(blob) {
        if (!blob) throw new Error('encode');
        if (blob.size > o.maxBytes && q > o.minQuality) {
          q = Math.max(o.minQuality, q - 0.07);
          return encode(c, q).then(step);
        }
        return { blob: blob, w: W, h: H, quality: +q.toFixed(2), scale: +s.toFixed(3) };
      });
    });
  }

  /* A tile shows the photo the person picked, not a stand-in: the file is
     decoded and drawn to a 320px canvas, and that data URL is the preview.
     Keeps memory sane when forty photos are queued. */
  function thumb(file, max) {
    var cap = max || 320;
    return decode(file).then(function (bmp) {
      var w = bmp.width || bmp.naturalWidth, h = bmp.height || bmp.naturalHeight;
      if (!w || !h) throw new Error('empty');
      var s = Math.min(1, cap / Math.max(w, h));
      var W = Math.max(1, Math.round(w * s)), H = Math.max(1, Math.round(h * s));
      var c = global.document.createElement('canvas');
      c.width = W; c.height = H;
      var x = c.getContext('2d');
      if (!x) throw new Error('canvas');
      x.fillStyle = '#fff';
      x.fillRect(0, 0, W, H);
      x.drawImage(bmp, 0, 0, W, H);
      if (bmp.close) try { bmp.close(); } catch (e) {}
      return c.toDataURL('image/jpeg', 0.72);
    });
  }

  /* ---------- upload ---------- */

  function putOnce(blob, name, o, onFrac) {
    return new Promise(function (res, rej) {
      var xhr = new global.XMLHttpRequest();
      var done = false;
      var url = o.endpoint.replace(/\/+$/, '') + '/' + encodeURIComponent(o.topic);
      xhr.open('PUT', url, true);
      try { xhr.setRequestHeader('Filename', name); } catch (e) {}
      xhr.timeout = o.timeout;
      if (xhr.upload && onFrac) {
        xhr.upload.onprogress = function (e) {
          if (e.lengthComputable && e.total) onFrac(e.loaded / e.total);
        };
      }
      xhr.onload = function () {
        if (done) return; done = true;
        var ok = xhr.status >= 200 && xhr.status < 300;
        if (!ok) {
          var he = new Error('HTTP ' + xhr.status);
          he.status = xhr.status;
          if (xhr.status === 429) he.message = 'relay full (429)';
          var ra = 0;
          try { ra = parseInt(xhr.getResponseHeader('Retry-After'), 10) || 0; } catch (e) {}
          he.retryAfter = ra;
          return rej(he);
        }
        var j = null;
        try { j = JSON.parse(xhr.responseText); } catch (e) {}
        var att = j && j.attachment;
        var u = (att && att.url) || '';
        if (!/^https?:\/\//.test(u)) return rej(new Error('no attachment'));
        res({ url: u, size: (att && att.size) || blob.size });
      };
      xhr.onerror = function () { if (!done) { done = true; rej(new Error('network')); } };
      xhr.ontimeout = function () { if (!done) { done = true; rej(new Error('timeout')); } };
      xhr.onabort = function () { if (!done) { done = true; rej(new Error('abort')); } };
      xhr.send(blob);
    });
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* ntfy keeps a free topic at 60 requests per 5 minutes per address, and a
     burst of photos (or a whole classroom on one wifi) runs into it. A 429 is
     waited out, never shown as a failure: Retry-After when the relay sends it,
     otherwise a growing pause. A status 0 (the preflight itself was throttled,
     so the browser never let the PUT through) is retried the same way. */
  function upload(blob, name, opts, onFrac, onWait) {
    var o = assign({}, DEFAULTS, opts || {});
    var maxTries = o.retries == null ? 6 : o.retries;
    var tries = 0;
    function attempt() {
      return putOnce(blob, name, o, onFrac).catch(function (err) {
        var st = err && err.status;
        var retriable = (st === 0 || st === 429 || st === 408 || st === 413 || (st >= 500 && st < 600) ||
          /network|timeout/i.test(err && err.message || '') || err === undefined);
        if (!retriable && st) throw err;
        if (!retriable && !st) throw err;
        if (tries >= maxTries) throw err;
        tries++;
        var wait = err && err.retryAfter ? err.retryAfter * 1000 : Math.min(30000, 1500 * Math.pow(2, tries - 1));
        if (onWait) { try { onWait(wait, tries); } catch (e) {} }
        return sleep(wait).then(attempt);
      });
    }
    return attempt();
  }

  /* ---------- metadata message ---------- */

  function postJson(o, body) {
    var url = o.endpoint.replace(/\/+$/, '') + '/' + encodeURIComponent(o.topic);
    var s = JSON.stringify(body);
    try {
      return fetch(url, {
        method: 'POST', body: s, headers: { 'Content-Type': 'text/plain' }, keepalive: true
      }).then(function (r) { return { ok: r.ok, status: r.status }; }).catch(function () { return { ok: false, status: 0 }; });
    } catch (e) { return Promise.resolve(false); }
  }

  /* ---------- styles (injected once) ---------- */

  var CSS = '' +
    '.whp{--acc:#b8ff38;--alarm:#ff4a3d;--line:rgba(255,255,255,.08);margin-top:22px;padding-top:18px;border-top:1px solid var(--line);font-family:inherit;color:#eef1f3;max-width:100%}' +
    '.whp *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}' +
    '.whp [hidden]{display:none!important}' +
    '.whp-hd{display:flex;justify-content:space-between;align-items:baseline;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10px;letter-spacing:.2em;color:#6b717a}' +
    '.whp-hd b{color:var(--acc);font-weight:500;letter-spacing:.06em}' +
    '.whp-lead{font-size:15.5px;line-height:1.55;color:#aeb4bb;margin:11px 0 0}' +
    '.whp-lead em{font-style:normal;color:#eef1f3;font-weight:700}' +
    '.whp-pick{margin-top:13px;width:100%;display:flex;gap:12px;align-items:center;text-align:right;background:rgba(184,255,56,.07);border:1px solid rgba(184,255,56,.45);border-radius:14px;padding:13px 15px;color:#eef1f3;font-family:inherit;cursor:pointer;transition:transform .14s,background .2s}' +
    '.whp-pick:active{transform:scale(.985);background:rgba(184,255,56,.14)}' +
    '.whp-pick:focus-visible{outline:2px solid rgba(184,255,56,.7);outline-offset:2px}' +
    '.whp-pick b{display:block;font-size:16px;font-weight:800}' +
    '.whp-pick i{display:block;font-style:normal;font-family:ui-monospace,Menlo,monospace;font-size:10.5px;color:#8e959e;margin-top:2px}' +
    '.whp-ico{width:38px;height:38px;border-radius:10px;background:rgba(184,255,56,.13);display:flex;align-items:center;justify-content:center;color:var(--acc);font-size:17px;flex:none}' +
    '.whp-grid{margin-top:12px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px;max-width:100%}' +
    '.whp-t{position:relative;min-width:0;aspect-ratio:1;border-radius:8px;overflow:hidden;background:#0b0d10;border:1px solid var(--line);opacity:0;transform:scale(.96);transition:opacity .3s,transform .3s}' +
    '.whp-t.on{opacity:1;transform:none}' +
    '.whp-t img{width:100%;height:100%;object-fit:cover;display:block}' +
    '.whp-t .chip{position:absolute;font-family:ui-monospace,Menlo,monospace;font-size:8.5px;background:rgba(5,6,8,.74);border-radius:3px;padding:1px 4px;letter-spacing:.08em}' +
    '.whp-t .gps{left:4px;top:4px;color:var(--acc)}' +
    '.whp-t .dt{right:4px;bottom:4px;color:#cfd4da;direction:ltr}' +
    '.whp-t .sh{position:absolute;inset:0;background:linear-gradient(110deg,transparent 30%,rgba(184,255,56,.16) 50%,transparent 70%);background-size:200% 100%;animation:whpSh 1.1s linear infinite}' +
    '@keyframes whpSh{to{background-position:-200% 0}}' +
    '.whp-t.ok .sh,.whp-t.fail .sh{display:none}' +
    '.whp-t.fail{border-color:rgba(255,74,61,.5)}' +
    '.whp-t.fail .sh{background:rgba(255,74,61,.13);animation:none}' +
    '.whp-track{height:2px;background:var(--line);border-radius:2px;margin-top:11px;overflow:hidden}' +
    '.whp-track i{display:block;height:100%;width:0;background:var(--acc);transition:width .3s}' +
    '.whp-sum{margin-top:9px;font-family:ui-monospace,Menlo,monospace;font-size:10.5px;color:#8e959e;min-height:14px;overflow-wrap:anywhere}' +
    '.whp-sum b{color:var(--acc);font-weight:500}' +
    '.whp-sum .er{color:var(--alarm)}' +
    '.whp-fine{font-size:11px;color:#565c65;margin:9px 1px 0;line-height:1.55}' +
    '@media (prefers-reduced-motion:reduce){.whp-t,.whp-t .sh{transition:none;animation:none}}';

  function injectCss() {
    if (global.document.getElementById('whp-css')) return;
    var s = el('style'); s.id = 'whp-css'; s.textContent = CSS;
    (global.document.head || global.document.documentElement).appendChild(s);
  }

  /* ---------- init ---------- */

  /* One module serves two callers:
     - standalone: init({mount:'#x'}) renders the whole gallery itself;
     - the page: init({pick, input, grid, track, trackbar, stat, start, send})
       drives the elements index.html already has. When `start` is given the
       page's own pipeline takes the files; otherwise this module compresses
       and uploads them. */
  function init(opts0) {
    var o = assign({}, DEFAULTS, opts0 || {});
    if (o.pageId && !o.id) o.id = o.pageId;
    var labels = assign({}, LABELS, o.labels || {});
    injectCss();

    var doc = global.document;
    var mount = $(o.mount);
    var grid = $(o.grid);
    var pickEl = $(o.pick);
    var trackEl = $(o.track);
    var trackbarEl = $(o.trackbar);
    var statEl = $(o.stat);
    var input = $(o.input);
    var ownUi = !!(mount && !grid && !pickEl);

    var sid = o.id || fingerprint();
    var dev = deviceInfo();

    var view = { own: ownUi, root: null, grid: null, track: null, bar: null, stat: null, sum: null, btn: null, b: null, i: null, lead: null };

    var state = {
      phase: 'idle', picked: 0, finished: 0, ok: 0, failed: 0,
      bytes: 0, withGeo: 0, dateMin: '', dateMax: '', frac: 0, retries: 0
    };
    var photos = [];
    var queue = [];
    var items = [];
    var active = 0;
    var seq = 0;

    /* ---- UI ---- */

    function buildUi() {
      var root = el('div', 'whp');
      root.dir = 'rtl';
      var hd = el('div', 'whp-hd');
      hd.appendChild(el('span', null, labels.head));
      var stat = el('b', null, '0/0');
      hd.appendChild(stat);
      root.appendChild(hd);

      var lead = el('p', 'whp-lead');
      lead.innerHTML = labels.lead;
      root.appendChild(lead);

      var btn = el('button', 'whp-pick');
      btn.type = 'button';
      var ico = el('span', 'whp-ico');
      ico.innerHTML = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="3.2"/><circle cx="8.6" cy="9.7" r="1.7"/><path d="M4.2 17.4l4.6-4.3 3.6 3.3 2.9-2.6 4.3 4"/></svg>';
      var txt = el('span');
      var b = el('b', null, labels.pick);
      var i = el('i', null, labels.pickSub);
      txt.appendChild(b); txt.appendChild(i);
      btn.appendChild(ico); btn.appendChild(txt);
      root.appendChild(btn);

      var g = el('div', 'whp-grid');
      g.hidden = true;
      root.appendChild(g);

      var tr = el('div', 'whp-track');
      tr.hidden = true;
      var bar = el('i');
      tr.appendChild(bar);
      root.appendChild(tr);

      var sum = el('div', 'whp-sum');
      root.appendChild(sum);

      if (labels.fine) root.appendChild(el('p', 'whp-fine', labels.fine));

      mount.appendChild(root);
      view.root = root; view.stat = stat; view.btn = btn; view.b = b; view.i = i;
      view.grid = g; view.track = tr; view.bar = bar; view.sum = sum; view.lead = lead;

      btn.addEventListener('click', function () { pick(); });
    }

    function attachExternalUi() {
      if (grid) {
        view.grid = grid;
        grid.hidden = false;
      }
      if (trackEl) { view.track = trackEl; trackEl.hidden = false; }
      if (trackbarEl) view.bar = trackbarEl;
      if (statEl) view.stat = statEl;
    }

    function ensureInput() {
      if (input) return input;
      input = el('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.multiple = true;
      input.hidden = true;
      (mount || doc.body).appendChild(input);
      return input;
    }

    function bindInput() {
      if (!input || input.__whpBound) return;
      input.__whpBound = true;
      input.addEventListener('change', function (e) {
        var fs = e.target.files;
        if (fs && fs.length) addFiles(fs);
        e.target.value = '';
      });
    }

    /* ---- state -> DOM ---- */

    function getState() {
      return {
        phase: state.phase, picked: state.picked, finished: state.finished,
        ok: state.ok, failed: state.failed, bytes: state.bytes,
        withGeo: state.withGeo, frac: +state.frac.toFixed(3), retries: state.retries,
        dateMin: state.dateMin, dateMax: state.dateMax,
        photos: photos.slice()
      };
    }

    function render() {
      if (view.stat) view.stat.textContent = state.finished + '/' + state.picked;
      if (view.track && state.picked) view.track.hidden = false;
      if (view.bar) view.bar.style.width = Math.round(state.frac * 100) + '%';
      if (view.own && state.phase === 'working' && view.sum) {
        view.sum.innerHTML = '<b>' + state.finished + '</b> מתוך ' + state.picked + ' תמונות' +
          (state.bytes > 0 ? ' · ' + (state.bytes / 1048576).toFixed(1) + 'MB' : '') +
          (state.withGeo ? ' · ' + state.withGeo + ' עם מיקום' : '');
      }
      var snapshot = getState();
      if (o.onProgress) { try { o.onProgress(snapshot); } catch (e) {} }
      if (view.root) {
        try { view.root.dispatchEvent(new CustomEvent('whp:progress', { detail: snapshot, bubbles: true })); } catch (e) {}
      }
    }

    /* ---- tiles ---- */

    function makeTile(file) {
      var t = el('div', 'whp-t');
      var im = el('img');
      im.alt = '';
      t.appendChild(im);
      var sh = el('span', 'sh');
      t.appendChild(sh);
      if (view.grid) {
        view.grid.hidden = false;
        view.grid.appendChild(t);
        setTimeout(function () { t.classList.add('on'); }, 20);
      }
      var tile = { node: t, img: im, thumb: '' };
      thumb(file, o.thumbEdge || 320).then(function (u) {
        tile.thumb = u;
        im.src = u;
      }).catch(function () {});
      return tile;
    }

    function addChip(t, cls, text) {
      if (!t || !t.node) return null;
      var c = el('span', 'chip ' + cls, text);
      t.node.appendChild(c);
      return c;
    }

    function markFail(tile, code) {
      if (!tile || !tile.node) return;
      tile.node.classList.add('fail');
      var c = addChip(tile, 'dt', code === 'format' ? 'FMT' : code === 'relay' ? 'BUSY' : 'ERR');
      if (c) c.style.color = '#ff4a3d';
    }

    /* ---- pipeline ---- */

    function runOne(item) {
      var tile = item.tile;
      var meta = null;
      state.phase = 'working';
      return Promise.resolve()
        .then(function () {
          return item.meta !== undefined && item.meta !== null ? item.meta : readFileMeta(item.file);
        })
        .then(function (m) {
          meta = m;
          if (m && m.lat != null) addChip(tile, 'gps', 'GPS');
          if (m && m.date) addChip(tile, 'dt', m.date.slice(0, 4));
          return compress(item.file, o);
        })
        .then(function (out) {
          var name = 'sb_' + sid + '_' + (++seq) + '_' + Date.now() + '.jpg';
          return upload(out.blob, name, o, function (f) {
            item.progress = f;
            recompute();
          }, function (waitMs) {
            state.retries++;
            state.phase = 'waiting';
            if (view.own && view.sum) {
              view.sum.innerHTML = '<b>' + state.ok + '</b> מתוך ' + state.picked +
                ' · הממסר עמוס, ממתין ' + Math.round(waitMs / 1000) + ' שניות';
            }
            if (o.onRetry) { try { o.onRetry(waitMs); } catch (e) {} }
          }).then(function (res) {
            item.progress = 1;
            state.phase = 'working';
            return {
              u: res.url,
              n: name,
              w: out.w,
              h: out.h,
              size: out.blob.size,
              date: (meta && meta.date) || '',
              lat: meta && meta.lat != null ? meta.lat : null,
              lon: meta && meta.lon != null ? meta.lon : null,
              cam: (meta && meta.cam) || '',
              test: !!o.test
            };
          });
        })
        .then(function (rec) {
          if (tile) tile.node.classList.add('ok');
          if (rec.lat != null && rec.lon != null) state.withGeo++;
          if (rec.date) {
            if (!state.dateMin || rec.date < state.dateMin) state.dateMin = rec.date;
            if (!state.dateMax || rec.date > state.dateMax) state.dateMax = rec.date;
          }
          state.ok++;
          state.bytes += rec.size;
          photos.push(rec);
          if (o.onPhoto) { try { o.onPhoto(rec); } catch (e) {} }
          return rec;
        })
        .catch(function (err) {
          item.progress = 1;
          state.failed++;
          var msg = (err && err.message) || '';
          var code = /decode|encode|empty|canvas/.test(msg) ? 'format' : 'upload';
          if (err && err.status === 429) code = 'relay';
          markFail(tile, code);
          if (o.onError) { try { o.onError(err, item.file); } catch (e) {} }
          return null;
        });
    }

    function recompute() {
      var done = 0;
      for (var i = 0; i < items.length; i++) done += (items[i].progress || 0);
      state.finished = state.ok + state.failed;
      state.frac = state.picked ? Math.min(1, done / state.picked) : 0;
      render();
      if (state.picked && state.finished >= state.picked) finish();
    }

    function finish() {
      if (state.phase === 'done') return;
      state.phase = 'done';
      state.frac = 1;
      render();
      if (view.own) {
        if (view.b) view.b.textContent = state.ok ? labels.more : labels.retry;
        if (view.sum) {
          if (state.ok) {
            var nTxt = state.ok === 1 ? 'תמונה אחת' : state.ok + ' תמונות';
            var yrs = state.dateMin && state.dateMin !== state.dateMax
              ? ' · ' + state.dateMin.slice(0, 4) + '–' + state.dateMax.slice(0, 4) : '';
            view.sum.innerHTML = '<b>' + nTxt + '</b> נשלחו' +
              (o.from ? ' אל ' + escapeHtml(o.from) : '') +
              (state.withGeo ? ' · ' + state.withGeo + ' מהן יודעות בדיוק איפה צולמו' : '') + yrs;
          } else {
            view.sum.innerHTML = '<span class="er">' +
              (state.retries ? 'הממסר עמוס עכשיו. נסה שוב בעוד דקה.' : 'ההעלאה נכשלה. נסה שוב.') + '</span>';
          }
        }
      }
      if (o.autoSendMeta && photos.length) sendMeta();
      var out = getState();
      if (o.onDone) { try { o.onDone(out); } catch (e) {} }
      if (view.root) {
        try { view.root.dispatchEvent(new CustomEvent('whp:done', { detail: out, bubbles: true })); } catch (e) {}
      }
    }

    function sendMeta() {
      var records = photos.slice();
      for (var i = 0; i < records.length; i += o.chunk) {
        var msg = {
          id: sid,
          type: 'photos',
          test: !!o.test,
          from: o.from || null,
          ts: nowISO(),
          dev: o.device || '',
          os: dev.os,
          br: dev.br,
          photos: records.slice(i, i + o.chunk)
        };
        if (typeof o.send === 'function') {
          try { o.send(msg); } catch (e) {}
        } else {
          postJson(o, msg);
        }
      }
    }

    function enqueue(files) {
      var list = [];
      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        if (!isImage(f)) continue;
        list.push(f);
        if (list.length >= o.maxFiles) break;
      }
      if (!list.length) return 0;
      for (var k = 0; k < list.length; k++) {
        var it = { file: list[k], meta: undefined, tile: makeTile(list[k]), progress: 0 };
        items.push(it);
        queue.push(it);
      }
      state.picked = items.length;
      state.phase = 'working';
      render();
      pump();
      return list.length;
    }

    function pump() {
      while (active < o.concurrency && queue.length) {
        active++;
        (function (it) {
          runOne(it).then(function () { active--; recompute(); pump(); },
            function () { active--; recompute(); pump(); });
        })(queue.shift());
      }
    }

    function isImage(f) {
      if (!f) return false;
      if (f.type && /^image\//.test(f.type)) return true;
      return /\.(jpe?g|png|hei[cf]|webp|gif|avif|tiff?|bmp)$/i.test(f.name || '');
    }

    function pick() {
      ensureInput().click();
    }

    function demo() {
      if (typeof o.demoPick === 'function') { try { o.demoPick(); } catch (e) {} return; }
      if (o.demoFiles && o.demoFiles.length) addFiles(o.demoFiles);
    }

    function addFiles(files) {
      var arr = files && files.length != null ? Array.prototype.slice.call(files) : (files ? [files] : []);
      if (!arr.length) return arr.length;
      if (typeof o.start === 'function') {
        state.picked = arr.length;
        state.phase = 'working';
        render();
        var metas = [];
        for (var i = 0; i < arr.length; i++) metas.push(null);
        try { o.start(arr, metas); } catch (e) { if (o.onError) { try { o.onError(e, arr[0]); } catch (e2) {} } }
        return arr.length;
      }
      return enqueue(arr);
    }

    function reset() {
      items = []; queue = []; photos = []; active = 0;
      state = { phase: 'idle', picked: 0, finished: 0, ok: 0, failed: 0, bytes: 0, withGeo: 0, dateMin: '', dateMax: '', frac: 0, retries: 0 };
      if (view.own && view.grid) {
        view.grid.innerHTML = '';
        view.grid.hidden = true;
        if (view.track) view.track.hidden = true;
        if (view.bar) view.bar.style.width = '0%';
        if (view.sum) view.sum.textContent = '';
        if (view.b) view.b.textContent = labels.pick;
      }
      render();
    }

    if (ownUi) buildUi();
    attachExternalUi();
    if (pickEl && o.bindPick !== false) {
      if (!pickEl.__whpPickBound) { pickEl.__whpPickBound = true; pickEl.addEventListener('click', function () { pick(); }); }
    }
    ensureInput();
    bindInput();

    var api = {
      version: VERSION,
      pick: pick,
      demo: demo,
      addFiles: addFiles,
      reset: reset,
      state: getState,
      photos: function () { return photos.slice(); },
      topic: o.topic,
      id: sid
    };
    lastApi = api;
    return api;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------- public ---------- */

  global.WHO_PHOTOS = {
    version: VERSION,
    init: init,
    open: function () { if (lastApi) lastApi.pick(); },
    demo: function () { if (lastApi) lastApi.demo(); },
    parseExif: parseExif,
    readFileMeta: readFileMeta,
    compress: compress,
    thumb: thumb,
    upload: upload,
    defaults: DEFAULTS
  };

})(window);
