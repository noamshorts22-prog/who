/*!
 * WHO DEEP v1.0.0 — the signals the browser gives away without a permission prompt,
 * plus the three one-tap reveals (motion, clipboard, model hints).
 *
 * Contract with index.html:
 *   WHO_DEEP.model()        -> Promise<{name,code,confidence,how,size,os}>
 *   WHO_DEEP.modelSync()    -> same shape, synchronous fallback
 *   WHO_DEEP.refresh(ms)    -> Promise<fps>  (measured with requestAnimationFrame)
 *   WHO_DEEP.Scope(canvas)  -> {push(v), start(), stop(), resize()}
 *   WHO_DEEP.motionStart(cb)-> Promise<boolean> (true when sensor events flow)
 *   WHO_DEEP.clipboard()    -> Promise<{ok,text?,reason?}>
 *   WHO_DEEP.battery()      -> Promise<{level,charging}|null>
 *   WHO_DEEP.fingerprint()  -> 8 hex chars
 *
 * No network, no cookies, no storage writes. Pure browser read-outs.
 */
(function (win, doc) {
  'use strict';
  if (win.WHO_DEEP && win.WHO_DEEP.version) return;

  var VERSION = '1.0.0';

  /* ---------------- helpers ---------------- */

  function hash(text) {
    var h = 2166136261;
    for (var i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
    var g = (h >>> 0).toString(16);
    while (g.length < 8) g = '0' + g;
    return g.slice(0, 8);
  }

  function tz() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; }
  }

  function gpuRaw() {
    try {
      var c = doc.createElement('canvas');
      var gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (!gl) return '';
      var ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (!ext) return '';
      return String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
    } catch (e) { return ''; }
  }

  function dprBucket(d) {
    if (d >= 2.5) return 3;
    if (d >= 1.8) return 2;
    return 1;
  }

  /* ---------------- phone model ---------------- */

  var SAMSUNG = {
    'SM-S938B': 'Galaxy S25 Ultra', 'SM-S938U': 'Galaxy S25 Ultra', 'SM-S938W': 'Galaxy S25 Ultra',
    'SM-S936B': 'Galaxy S25+', 'SM-S931B': 'Galaxy S25',
    'SM-S928B': 'Galaxy S24 Ultra', 'SM-S926B': 'Galaxy S24+', 'SM-S921B': 'Galaxy S24',
    'SM-S918B': 'Galaxy S23 Ultra', 'SM-S916B': 'Galaxy S23+', 'SM-S911B': 'Galaxy S23',
    'SM-S908B': 'Galaxy S22 Ultra', 'SM-S906B': 'Galaxy S22+', 'SM-S901B': 'Galaxy S22',
    'SM-F966B': 'Galaxy Z Fold7', 'SM-F956B': 'Galaxy Z Fold6', 'SM-F946B': 'Galaxy Z Fold5',
    'SM-F766B': 'Galaxy Z Flip7', 'SM-F741B': 'Galaxy Z Flip6', 'SM-F731B': 'Galaxy Z Flip5',
    'SM-A566B': 'Galaxy A56', 'SM-A556B': 'Galaxy A55', 'SM-A546B': 'Galaxy A54',
    'SM-A366B': 'Galaxy A36', 'SM-A356B': 'Galaxy A35', 'SM-A346B': 'Galaxy A34',
    'SM-A266B': 'Galaxy A26', 'SM-A256B': 'Galaxy A25', 'SM-A246B': 'Galaxy A24',
    'SM-G998B': 'Galaxy S21 Ultra', 'SM-G996B': 'Galaxy S21+', 'SM-G991B': 'Galaxy S21',
    'SM-N986B': 'Galaxy Note20 Ultra', 'SM-N981B': 'Galaxy Note20',
    'SM-M336B': 'Galaxy M33', 'SM-M236B': 'Galaxy M23',
    'SM-X710': 'Galaxy Tab S9', 'SM-X910': 'Galaxy Tab S9 Ultra'
  };

  function samsungName(code) {
    code = String(code || '').toUpperCase().replace(/\s+/g, '').trim();
    if (!code) return '';
    if (SAMSUNG[code]) return SAMSUNG[code];
    var m = code.match(/^SM-([A-Z]\d{3})/);
    if (m) return 'Galaxy ' + m[1];
    return '';
  }

  /* iPhone families by CSS viewport + pixel ratio. Apple does not expose the
     marketing name; this maps the exact screen geometry to the model family.
     It is an inference and the page labels it as one. */
  var IPHONE = {
    '320x568@2': { size: '4.0″', name: 'iPhone SE (1st)' },
    '375x667@2': { size: '4.7″', name: 'iPhone 6/7/8/SE 2/SE 3' },
    '414x736@3': { size: '5.5″', name: 'iPhone 6/7/8 Plus' },
    '375x812@3': { size: '5.4–5.8″', name: 'iPhone X/XS/11 Pro/12 mini/13 mini' },
    '414x896@3': { size: '6.5″', name: 'iPhone XS Max/11 Pro Max' },
    '414x896@2': { size: '6.1″', name: 'iPhone XR/11' },
    '390x844@3': { size: '6.1″', name: 'iPhone 12/13/14' },
    '428x926@3': { size: '6.7″', name: 'iPhone 12 Pro Max/13 Pro Max/14 Plus' },
    '393x852@3': { size: '6.1″', name: 'iPhone 14 Pro/15/15 Pro/16' },
    '430x932@3': { size: '6.7″', name: 'iPhone 14 Pro Max/15 Plus/15 Pro Max/16 Plus' },
    '402x874@3': { size: '6.3″', name: 'iPhone 16 Pro' },
    '440x956@3': { size: '6.9″', name: 'iPhone 16 Pro Max' }
  };

  function iphoneFamily() {
    var w = screen.width, h = screen.height;
    if (w > h) { var t = w; w = h; h = t; }
    var key = w + 'x' + h + '@' + dprBucket(win.devicePixelRatio || 1);
    return IPHONE[key] || null;
  }

  function modelSync() {
    var u = navigator.userAgent || '';
    var out = { name: '', code: '', confidence: 'unavailable', how: '', size: '', os: '' };
    if (/iPhone/i.test(u)) {
      var f = iphoneFamily();
      if (f) {
        out.name = f.name; out.size = f.size;
        out.confidence = 'inferred';
        out.how = 'גודל המסך והצפיפות';
      } else {
        out.name = 'iPhone';
        out.confidence = 'inferred';
        out.how = 'userAgent';
      }
      return out;
    }
    if (/Android/i.test(u)) {
      var m = u.match(/Android[\d.\s]+;\s*([^;)]+?)(?:\s+Build|\))/);
      if (m) {
        out.code = m[1].trim();
        out.name = samsungName(out.code) || out.code;
        out.confidence = 'exact';
        out.how = 'userAgent';
      }
    }
    return out;
  }

  function model() {
    var out = modelSync();
    if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
      return navigator.userAgentData.getHighEntropyValues(['model', 'platformVersion'])
        .then(function (h) {
          if (h && h.model && h.model !== 'K') {
            out.code = h.model;
            out.name = samsungName(h.model) || h.model;
            out.confidence = 'exact';
            out.how = 'User-Agent Client Hints';
          }
          if (h && h.platformVersion) out.os = String(h.platformVersion);
          return out;
        })
        .catch(function () { return out; });
    }
    return Promise.resolve(out);
  }

  /* ---------------- refresh rate ---------------- */

  function refresh(ms) {
    ms = ms || 700;
    return new Promise(function (res) {
      if (!win.requestAnimationFrame) return res(0);
      var frames = 0, start = 0, done = false;
      function finish(v) { if (done) return; done = true; res(v); }
      function tick(t) {
        if (!start) start = t;
        frames++;
        if (t - start < ms) win.requestAnimationFrame(tick);
        else {
          var fps = frames / ((t - start) / 1000);
          var near = [60, 90, 120, 144].reduce(function (a, b) {
            return Math.abs(b - fps) < Math.abs(a - fps) ? b : a;
          });
          finish(Math.abs(near - fps) <= 8 ? near : Math.round(fps));
        }
      }
      win.requestAnimationFrame(tick);
      win.setTimeout(function () {
        finish(frames > 2 ? Math.round(frames / (ms / 1000)) : 0);
      }, ms + 350);
    });
  }

  /* ---------------- live scope ---------------- */

  function Scope(canvas) {
    var ctx = canvas.getContext('2d');
    var W = 0, H = 0, DPR = 1;
    var samples = [], energy = 0, active = false, raf = 0, phase = 0;

    function resize() {
      var r = canvas.getBoundingClientRect();
      DPR = Math.min(2, win.devicePixelRatio || 1);
      W = Math.max(1, Math.round(r.width));
      H = Math.max(1, Math.round(r.height));
      canvas.width = Math.round(W * DPR);
      canvas.height = Math.round(H * DPR);
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    }

    function push(v) {
      energy = Math.max(-1, Math.min(1, v));
    }

    function loop() {
      if (!active) return;
      phase += 0.055;
      var idle = Math.sin(phase * 1.7) * 0.035 + Math.sin(phase * 6.3) * 0.018;
      var sample = energy + idle + (Math.random() - 0.5) * 0.018;
      samples.push(sample);
      if (samples.length > 150) samples.shift();
      energy *= 0.9;
      draw();
      raf = win.requestAnimationFrame(loop);
    }

    function draw() {
      ctx.clearRect(0, 0, W, H);
      ctx.strokeStyle = 'rgba(184,255,56,.10)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, H / 2);
      ctx.lineTo(W, H / 2);
      ctx.stroke();
      ctx.beginPath();
      for (var i = 0; i < samples.length; i++) {
        var x = samples.length > 1 ? (i / (samples.length - 1)) * W : W;
        var y = H / 2 - samples[i] * H * 0.42;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#b8ff38';
      ctx.lineWidth = 1.6;
      ctx.shadowColor = 'rgba(184,255,56,.6)';
      ctx.shadowBlur = 7;
      ctx.stroke();
      ctx.shadowBlur = 0;
      var last = samples[samples.length - 1] || 0;
      ctx.fillStyle = '#b8ff38';
      ctx.beginPath();
      ctx.arc(W - 2, H / 2 - last * H * 0.42, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    function start() {
      if (active) return;
      active = true;
      resize();
      raf = win.requestAnimationFrame(loop);
    }
    function stop() {
      active = false;
      if (raf) win.cancelAnimationFrame(raf);
      raf = 0;
    }

    start();
    return { push: push, start: start, stop: stop, resize: resize };
  }

  /* ---------------- motion ---------------- */

  function motionStart(onSample) {
    if (typeof win.DeviceMotionEvent === 'undefined') return Promise.resolve(false);

    function handler(e) {
      var a = e.accelerationIncludingGravity || e.acceleration;
      if (!a) return;
      onSample(a.x || 0, a.y || 0, a.z || 0, e);
    }

    if (typeof win.DeviceMotionEvent.requestPermission === 'function') {
      return win.DeviceMotionEvent.requestPermission().then(function (p) {
        if (p !== 'granted') return false;
        win.addEventListener('devicemotion', handler, { passive: true });
        return true;
      }).catch(function () { return false; });
    }

    win.addEventListener('devicemotion', handler, { passive: true });
    return Promise.resolve(true);
  }

  /* ---------------- clipboard ---------------- */

  function clipboard() {
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      return Promise.resolve({ ok: false, reason: 'unsupported' });
    }
    return navigator.clipboard.readText().then(function (t) {
      return { ok: true, text: String(t || '') };
    }).catch(function () {
      return { ok: false, reason: 'denied' };
    });
  }

  /* ---------------- battery ---------------- */

  function battery() {
    if (!navigator.getBattery) return Promise.resolve(null);
    return navigator.getBattery().then(function (b) {
      return { level: Math.round(b.level * 100), charging: !!b.charging };
    }).catch(function () { return null; });
  }

  /* ---------------- fingerprint ---------------- */

  function fingerprint() {
    var bits = [
      navigator.userAgent,
      screen.width + 'x' + screen.height + 'x' + screen.colorDepth,
      win.devicePixelRatio || 1,
      navigator.hardwareConcurrency || '',
      navigator.deviceMemory || '',
      navigator.language || '',
      tz(),
      gpuRaw()
    ].join('|');
    return hash(bits);
  }

  win.WHO_DEEP = {
    version: VERSION,
    model: model,
    modelSync: modelSync,
    refresh: refresh,
    Scope: Scope,
    motionStart: motionStart,
    clipboard: clipboard,
    battery: battery,
    fingerprint: fingerprint,
    gpuRaw: gpuRaw
  };
})(window, document);
