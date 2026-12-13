/*!
 * WHO FX v1.1.0 — one-time opening takeover
 * Boot lines -> glitch -> red flash -> ACCESS GRANTED -> reveal.
 *
 * Drop-in:
 *   <script src="fx.js" data-auto></script>        in <head>: covers the page before first paint
 * or manual:
 *   <script src="fx.js"></script>
 *   <script>WHO_FX.play(function(){ startThePage(); });</script>
 *   <script>WHO_FX.play({ phase:'open' });</script>   options alone are fine too
 *
 * API:
 *   WHO_FX.play(cb, {speed, force, reduced, phase})  -> Promise<boolean>   runs once per session
 *   WHO_FX.replay(cb, {speed, reduced})              -> Promise<boolean>   ignores the session flag
 *   WHO_FX.played() / WHO_FX.reset() / WHO_FX.on(fn) / WHO_FX.off(fn) / WHO_FX.resume()
 *   a callback passed while a run is already playing is queued and fires at reveal
 *   (testing: play(cb,{hold:'boot'|'glitch'|'flash'|'granted'|'reveal'}) freezes that frame until resume())
 *   DOM events: whofx:start whofx:boot whofx:glitch whofx:flash whofx:granted whofx:reveal whofx:end
 *
 * No dependencies, no WebGL, no audio, no network. Session flag: sessionStorage 'who_fx_v1'.
 * Loaded late, it still covers the page immediately; loaded in <head>, nothing paints before it.
 */
(function (win, doc) {
  'use strict';

  if (win.WHO_FX && win.WHO_FX.version) return;

  var VERSION = '1.1.0';
  var KEY = 'who_fx_v1';
  var ROOT_ID = 'whofx';
  var VEIL_ID = 'whofx-veil';
  var CSS_ID = 'whofx-css';
  var MONO = 'ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace';
  var HEB = "'Heebo',system-ui,-apple-system,'Segoe UI',Arial,sans-serif";

  var LINES = [
    ['incoming link', '1'],
    ['tracing source', '1 hop'],
    ['device fingerprint', 'matched'],
    ['permissions', 'not requested'],
    ['profile', '15/15']
  ];

  var memSeen = false;
  var playing = null;
  var timers = [];
  var intervals = [];
  var subs = [];
  var cbs = [];
  var root = null;
  var els = {};
  var savedOverflow = null;
  var resumeHold = null;
  var savedBodyOverflow = null;

  /* ---------------- tiny helpers ---------------- */

  function reduced() {
    try { return !!(win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches); }
    catch (e) { return false; }
  }

  function seen() {
    if (memSeen) return true;
    try { return win.sessionStorage.getItem(KEY) === '1'; }
    catch (e) { return false; }
  }

  function mark() {
    memSeen = true;
    try { win.sessionStorage.setItem(KEY, '1'); } catch (e) {}
  }

  function wait(ms) {
    return new Promise(function (res) { timers.push(win.setTimeout(res, Math.max(0, ms))); });
  }

  function clamp(n) {
    n = isFinite(n) ? n : 1;
    return Math.max(0.5, Math.min(3, n));
  }

  function safe(fn) {
    if (typeof fn !== 'function') return;
    try { fn(); } catch (e) { win.setTimeout(function () { throw e; }, 0); }
  }

  function haptic(pattern) {
    try { if (!reduced() && win.navigator.vibrate) win.navigator.vibrate(pattern); } catch (e) {}
  }

  function randHex(n) {
    var s = '', g = '0123456789ABCDEF';
    for (var i = 0; i < n; i++) s += g.charAt(Math.random() * 16 | 0);
    return s;
  }

  function flushCbs() {
    var list = cbs;
    cbs = [];
    for (var i = 0; i < list.length; i++) safe(list[i]);
  }

  function clearTimers() {
    for (var i = 0; i < timers.length; i++) win.clearTimeout(timers[i]);
    for (var j = 0; j < intervals.length; j++) win.clearInterval(intervals[j]);
    timers = [];
    intervals = [];
  }

  function emit(type, data) {
    var ev = {
      type: type,
      t: Math.round((win.performance && win.performance.now) ? win.performance.now() : Date.now()),
      version: VERSION
    };
    if (data) for (var k in data) if (Object.prototype.hasOwnProperty.call(data, k)) ev[k] = data[k];
    for (var i = 0; i < subs.length; i++) { try { subs[i](ev); } catch (e) {} }
    try {
      var ce;
      if (typeof win.CustomEvent === 'function') ce = new win.CustomEvent('whofx:' + type, { detail: ev });
      else { ce = doc.createEvent('CustomEvent'); ce.initCustomEvent('whofx:' + type, true, true, ev); }
      doc.dispatchEvent(ce);
    } catch (e) {}
  }

  /* ---------------- styles ---------------- */

  var CSS = [
    '#whofx{position:fixed;top:0;left:0;right:0;bottom:0;height:100vh;height:100dvh;z-index:2147483000;background:#050608;color:#eef1f3;',
    'overscroll-behavior:none;',
    'font-family:' + MONO + ';display:none;align-items:center;justify-content:center;padding:56px 18px;',
    'overflow:hidden;touch-action:none;contain:layout paint;-webkit-user-select:none;user-select:none;',
    '-webkit-tap-highlight-color:transparent}',
    '#whofx *{box-sizing:border-box;margin:0;padding:0}',
    '#whofx .whofx-grid{position:absolute;top:0;left:0;right:0;bottom:0;pointer-events:none;',
    'background-image:linear-gradient(rgba(184,255,56,.055) 1px,transparent 1px),linear-gradient(90deg,rgba(184,255,56,.055) 1px,transparent 1px);',
    'background-size:44px 44px;opacity:.7;',
    '-webkit-mask-image:radial-gradient(120% 90% at 50% 45%,#000 30%,transparent 78%);',
    'mask-image:radial-gradient(120% 90% at 50% 45%,#000 30%,transparent 78%)}',
    '#whofx .whofx-scan{position:absolute;top:0;left:0;right:0;bottom:0;pointer-events:none;opacity:.45;',
    'background:repeating-linear-gradient(180deg,rgba(255,255,255,.035) 0 1px,transparent 1px 3px)}',
    '#whofx .whofx-beam{position:absolute;left:0;right:0;top:-10%;height:1px;pointer-events:none;',
    'background:linear-gradient(90deg,transparent,rgba(184,255,56,.55),transparent);',
    'box-shadow:0 0 12px rgba(184,255,56,.35);animation:whofx-beam 2.6s linear infinite}',
    '#whofx .whofx-vig{position:absolute;top:0;left:0;right:0;bottom:0;pointer-events:none;',
    'background:radial-gradient(120% 90% at 50% 40%,transparent 42%,rgba(0,0,0,.6) 100%)}',
    '#whofx .whofx-top{position:absolute;top:calc(14px + env(safe-area-inset-top));left:16px;right:16px;',
    'display:flex;justify-content:space-between;align-items:center;font-size:10px;letter-spacing:.24em;color:#5b626b;z-index:20;direction:ltr}',
    '#whofx .whofx-top b{color:#8d949c;font-weight:500}',
    '#whofx .whofx-hop{color:#b8ff38}',
    '#whofx .whofx-stage{position:relative;width:100%;max-width:430px;z-index:2;transition:opacity .12s}',
    '#whofx .whofx-boot{transition:opacity .12s;direction:ltr;text-align:left}',
    '#whofx .whofx-boot.off{opacity:0}',
    '#whofx .whofx-line{display:flex;align-items:baseline;gap:8px;padding:5px 0;font-size:12px;line-height:1.7;',
    'color:#7d848d;opacity:0;transform:translateY(3px);transition:opacity .18s,transform .18s}',
    '#whofx .whofx-line.on{opacity:1;transform:none}',
    '#whofx .whofx-k{color:#aab1b9;white-space:nowrap}',
    '#whofx .whofx-dots{flex:1;min-width:12px;border-bottom:1px dotted #20262c;transform:translateY(-3px)}',
    '#whofx .whofx-v{color:#b8ff38;font-variant-numeric:tabular-nums;white-space:nowrap;direction:ltr}',
    '#whofx .whofx-caret{display:inline-block;width:7px;height:13px;background:#b8ff38;vertical-align:-2px;',
    'animation:whofx-blink .9s steps(2) infinite}',
    '#whofx .whofx-tears{position:absolute;top:0;left:0;right:0;bottom:0;overflow:hidden;pointer-events:none;z-index:9}',
    '#whofx .whofx-tears i{position:absolute;left:-4%;width:108%;display:block;opacity:0;will-change:transform,opacity}',
    '#whofx.whofx-glitch .whofx-boot{text-shadow:-2px 0 rgba(255,74,61,.9),2px 0 rgba(64,255,208,.8)}',
    '#whofx .whofx-flash{position:absolute;top:0;left:0;right:0;bottom:0;background:#ff4a3d;opacity:0;',
    'pointer-events:none;z-index:5;transition:opacity .34s ease-out}',
    '#whofx .whofx-flash.on{opacity:.62;transition:opacity .05s linear}',
    '#whofx .whofx-warn{position:absolute;left:50%;top:33%;transform:translate(-50%,-50%);z-index:6;',
    'font-size:10px;letter-spacing:.34em;color:#ff6a5f;border:1px solid rgba(255,74,61,.55);',
    'background:rgba(30,4,2,.72);padding:7px 12px;border-radius:4px;opacity:0;pointer-events:none;',
    'transition:opacity .12s;white-space:nowrap}',
    '#whofx .whofx-warn.on{opacity:1}',
    '#whofx .whofx-grant{position:absolute;top:0;left:0;right:0;bottom:0;z-index:8;display:flex;',
    'flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:0 20px;text-align:center;',
    'opacity:0;transform:scale(.965);pointer-events:none;',
    'transition:opacity .18s ease,transform .4s cubic-bezier(.2,.8,.2,1)}',
    '#whofx .whofx-grant.on{opacity:1;transform:none}',
    '#whofx .whofx-grant b{font-size:clamp(21px,6.6vw,32px);letter-spacing:.16em;color:#b8ff38;font-weight:700;',
    'text-shadow:0 0 26px rgba(184,255,56,.5);line-height:1.15;direction:ltr}',
    '#whofx .whofx-sub{font-size:10px;letter-spacing:.2em;color:#7d848d;direction:ltr}',
    '#whofx .whofx-he{font-family:' + HEB + ';font-size:19px;font-weight:800;color:#eef1f3;margin-top:4px;unicode-bidi:plaintext}',
    '#whofx .whofx-ret{position:absolute;left:50%;top:50%;width:min(360px,86vw);height:132px;',
    'transform:translate(-50%,-50%);pointer-events:none}',
    '#whofx .whofx-ret i{position:absolute;width:16px;height:16px;border:1.5px solid rgba(184,255,56,.7);opacity:0}',
    '#whofx .whofx-grant.on .whofx-ret i{opacity:.85}',
    '#whofx .whofx-ret i:nth-child(1){top:0;left:0;border-right:0;border-bottom:0}',
    '#whofx .whofx-ret i:nth-child(2){top:0;right:0;border-left:0;border-bottom:0}',
    '#whofx .whofx-ret i:nth-child(3){bottom:0;left:0;border-right:0;border-top:0}',
    '#whofx .whofx-ret i:nth-child(4){bottom:0;right:0;border-left:0;border-top:0}',
    '#whofx .whofx-bottom{position:absolute;bottom:calc(16px + env(safe-area-inset-bottom));left:16px;right:16px;',
    'display:flex;align-items:center;gap:10px;font-size:10px;letter-spacing:.14em;color:#5b626b;z-index:20;direction:ltr}',
    '#whofx .whofx-bar{flex:1;height:1px;background:#181d22;overflow:hidden}',
    '#whofx .whofx-bar i{display:block;height:100%;width:0;background:#b8ff38;transition:width .3s ease;box-shadow:0 0 8px rgba(184,255,56,.8)}',
    '#whofx .whofx-seam{position:absolute;left:0;right:0;bottom:0;height:2px;z-index:30;opacity:0;pointer-events:none;',
    'background:linear-gradient(90deg,transparent,#b8ff38,transparent);box-shadow:0 0 20px rgba(184,255,56,.9)}',
    '#whofx.whofx-out{transform:translate3d(0,-101%,0);transition:transform .44s cubic-bezier(.65,0,.2,1)}',
    '#whofx.whofx-out .whofx-stage,#whofx.whofx-out .whofx-grant,#whofx.whofx-out .whofx-top,#whofx.whofx-out .whofx-bottom{opacity:0;transition:opacity .12s}',
    '#whofx.whofx-out .whofx-seam{opacity:1}',
    '#whofx-veil{position:fixed;top:0;left:0;right:0;bottom:0;background:#050608;z-index:2147482998}',
    '@keyframes whofx-blink{50%{opacity:0}}',
    '@keyframes whofx-beam{0%{transform:translateY(0)}100%{transform:translateY(120vh)}}',
    '@media (prefers-reduced-motion:reduce){',
    '#whofx .whofx-beam,#whofx .whofx-caret{animation:none}',
    '#whofx .whofx-line{transition:none;transform:none}',
    '#whofx.whofx-out{transition:opacity .16s}',
    '}'
  ].join('');

  function injectCss() {
    if (doc.getElementById(CSS_ID)) return;
    var st = doc.createElement('style');
    st.id = CSS_ID;
    st.textContent = CSS;
    (doc.head || doc.documentElement).appendChild(st);
  }

  /* ---------------- DOM ---------------- */

  function build() {
    if (root) return;
    injectCss();
    root = doc.createElement('div');
    root.id = ROOT_ID;
    root.setAttribute('aria-hidden', 'true');
    root.innerHTML = [
      '<div class="whofx-grid"></div>',
      '<div class="whofx-scan"></div>',
      '<div class="whofx-beam"></div>',
      '<div class="whofx-vig"></div>',
      '<div class="whofx-top"><span>SB · LINK <b id="whofx-lid"></b></span><span class="whofx-hop">1 HOP</span></div>',
      '<div class="whofx-stage"><div class="whofx-boot"></div></div>',
      '<div class="whofx-tears"></div>',
      '<div class="whofx-flash"></div>',
      '<div class="whofx-warn">SIGNAL OVERRIDE</div>',
      '<div class="whofx-grant">',
        '<span class="whofx-ret"><i></i><i></i><i></i><i></i></span>',
        '<b role="status" aria-live="polite">ACCESS GRANTED</b>',
        '<span class="whofx-sub">target acquired · 0 permissions asked</span>',
        '<span class="whofx-he">מצאתי אותך.</span>',
      '</div>',
      '<div class="whofx-bottom"><span>LINK</span><span class="whofx-bar"><i></i></span><span id="whofx-pct">0%</span></div>',
      '<div class="whofx-seam"></div>'
    ].join('');
    (doc.body || doc.documentElement).appendChild(root);

    els = {
      boot: root.querySelector('.whofx-boot'),
      grant: root.querySelector('.whofx-grant'),
      flash: root.querySelector('.whofx-flash'),
      warn: root.querySelector('.whofx-warn'),
      tears: root.querySelector('.whofx-tears'),
      bar: root.querySelector('.whofx-bar i'),
      pct: root.querySelector('#whofx-pct'),
      lid: root.querySelector('#whofx-lid')
    };
    if (els.lid) els.lid.textContent = '0x' + randHex(6);
  }

  function show() {
    var v = doc.getElementById(VEIL_ID);
    if (v && v.parentNode) v.parentNode.removeChild(v);
    build();
    root.classList.remove('whofx-out', 'whofx-glitch', 'whofx-granted');
    els.grant.classList.remove('on');
    els.flash.classList.remove('on');
    els.warn.classList.remove('on');
    els.boot.classList.remove('off');
    els.boot.innerHTML = '';
    els.tears.innerHTML = '';
    els.pct.textContent = '0%';
    els.bar.style.width = '0%';
    root.style.display = 'flex';
  }

  function cleanup() {
    clearTimers();
    if (root && root.parentNode) root.parentNode.removeChild(root);
    root = null;
    els = {};
    unlock();
    var v = doc.getElementById(VEIL_ID);
    if (v && v.parentNode) v.parentNode.removeChild(v);
  }

  function lock() {
    try {
      savedOverflow = doc.documentElement.style.overflow;
      doc.documentElement.style.overflow = 'hidden';
      if (doc.body) {
        savedBodyOverflow = doc.body.style.overflow;
        doc.body.style.overflow = 'hidden';
      }
    } catch (e) {}
  }

  function unlock() {
    try {
      doc.documentElement.style.overflow = savedOverflow || '';
      if (doc.body) doc.body.style.overflow = savedBodyOverflow || '';
    } catch (e) {}
    savedOverflow = null;
    savedBodyOverflow = null;
  }

  function veil() {
    if (doc.getElementById(VEIL_ID) || root) return;
    injectCss();                       /* the veil is styled by the same sheet as the overlay */
    var v = doc.createElement('div');
    v.id = VEIL_ID;
    v.setAttribute('aria-hidden', 'true');
    (doc.body || doc.documentElement).appendChild(v);
  }

  /* ---------------- sequence ---------------- */

  function settle(el, text, ms) {
    if (!(ms > 0) || reduced()) { el.textContent = text; return Promise.resolve(); }
    var glyph = '0123456789ABCDEF#%*+=/<>';
    var start = Date.now();
    return new Promise(function (res) {
      var iv = win.setInterval(function () {
        var k = (Date.now() - start) / ms;
        if (k >= 1) {
          win.clearInterval(iv);
          el.textContent = text;
          res();
          return;
        }
        var out = '';
        for (var i = 0; i < text.length; i++) {
          out += Math.random() < k ? text.charAt(i) : glyph.charAt(Math.random() * glyph.length | 0);
        }
        el.textContent = out;
      }, 28);
      intervals.push(iv);
    });
  }

  function typeBoot(speed) {
    var step = Math.round(70 / speed);
    var d = Promise.resolve();
    LINES.forEach(function (pair, i) {
      d = d.then(function () {
        if (!root) return;
        var row = doc.createElement('div');
        row.className = 'whofx-line';
        row.innerHTML = '<span class="whofx-k"></span><span class="whofx-dots"></span><span class="whofx-v"></span>';
        row.querySelector('.whofx-k').textContent = pair[0];
        els.boot.appendChild(row);
        void row.offsetWidth;
        row.classList.add('on');
        if (els.pct) {
          var p = Math.round(((i + 1) / LINES.length) * 78) + '%';
          els.pct.textContent = p;
          els.bar.style.width = p;
        }
        return settle(row.querySelector('.whofx-v'), pair[1], Math.round(60 / speed));
      }).then(function () { return wait(step); });
    });
    return d.then(function () {
      if (!root) return;
      var row = doc.createElement('div');
      row.className = 'whofx-line on whofx-acq';
      row.innerHTML = '<span class="whofx-k">$ acquiring target</span><span class="whofx-caret"></span>';
      els.boot.appendChild(row);
      els.pct.textContent = '92%';
      els.bar.style.width = '92%';
      return wait(Math.round(120 / speed));
    });
  }

  function glitch(ms) {
    if (!(ms > 60) || !root) return Promise.resolve();
    root.classList.add('whofx-glitch');
    var host = els.tears;
    host.innerHTML = '';
    var bars = [];
    for (var i = 0; i < 6; i++) {
      var b = doc.createElement('i');
      b.style.top = (6 + Math.random() * 88) + '%';
      b.style.height = (1 + Math.random() * 6) + 'px';
      b.style.background = i % 3 ? 'rgba(184,255,56,.55)' : 'rgba(255,74,61,.55)';
      host.appendChild(b);
      bars.push(b);
    }
    return new Promise(function (res) {
      var finished = false;
      function finish() {
        if (finished) return;
        finished = true;
        if (root) root.classList.remove('whofx-glitch');
        host.innerHTML = '';
        res();
      }
      timers.push(win.setTimeout(finish, ms + 220));   /* hidden tab: rAF may never fire */
      var t0 = (win.performance && win.performance.now) ? win.performance.now() : Date.now();
      function frame(t) {
        if (finished) return;
        var k = (t - t0) / ms;
        for (var i = 0; i < bars.length; i++) {
          bars[i].style.transform = 'translate3d(' + (Math.random() * 24 - 12) + 'px,0,0) scaleY(' + (0.4 + Math.random() * 2.2) + ')';
          bars[i].style.opacity = String(0.25 + Math.random() * 0.6);
        }
        if (k < 1) win.requestAnimationFrame(frame);
        else finish();
      }
      win.requestAnimationFrame(frame);
    });
  }

  function flash(ms) {
    if (!root) return Promise.resolve();
    els.flash.classList.add('on');
    els.warn.classList.add('on');
    els.boot.classList.add('off');
    var inMs = Math.min(110, Math.round(ms * 0.3));
    return wait(inMs).then(function () {
      els.flash.classList.remove('on');
      return wait(ms - inMs);
    }).then(function () {
      els.warn.classList.remove('on');
    });
  }

  function grantOn() {
    if (!root) return;
    els.grant.classList.add('on');
    if (els.warn) els.warn.classList.remove('on');
    if (els.pct) els.pct.textContent = '100%';
    if (els.bar) els.bar.style.width = '100%';
    els.boot.classList.add('off');
    haptic([12, 30, 18]);
  }

  function reveal(cb, ms) {
    if (!root) { if (cb) cbs.push(cb); flushCbs(); return Promise.resolve(); }
    root.classList.add('whofx-out');
    emit('reveal');
    if (cb) cbs.push(cb);
    flushCbs();
    return wait(ms).then(function () { cleanup(); emit('end'); });
  }

  function gate(stage, opts) {
    if (!opts.hold) return Promise.resolve();
    var want = opts.hold === true ? 'granted' : opts.hold;
    if (want !== stage) return Promise.resolve();
    return new Promise(function (res) {
      resumeHold = res;
      timers.push(win.setTimeout(function () { if (resumeHold === res) resumeHold = null; res(); }, 15000));
    });
  }

  function run(cb, opts) {
    var speed = clamp(opts.speed || 1);
    var rm = opts.reduced !== undefined ? !!opts.reduced : reduced();
    show();
    lock();
    emit('start', { reduced: rm, speed: speed, phase: opts.phase || null, demo: !!opts.demo, from: opts.from || null });

    var chain = Promise.resolve();
    if (rm) {
      els.boot.innerHTML = '<div class="whofx-line on"><span class="whofx-k">link</span><span class="whofx-dots"></span><span class="whofx-v">acquired</span></div>';
      els.pct.textContent = '100%';
      els.bar.style.width = '100%';
      chain = chain.then(function () { emit('boot', { reduced: true }); return wait(420); })
        .then(function () { return gate('boot', opts); })
        .then(function () { emit('granted', { reduced: true }); grantOn(); return gate('granted', opts); })
        .then(function () { return wait(240); });
      return chain.then(function () { return gate('reveal', opts); })
        .then(function () { return reveal(cb, 200); });
    }

    chain = chain.then(function () { emit('boot'); return typeBoot(speed); })
      .then(function () { return gate('boot', opts); })
      .then(function () { return wait(Math.round(80 / speed)); })
      .then(function () { emit('glitch'); return glitch(Math.round(240 / speed)); })
      .then(function () { return gate('glitch', opts); })
      .then(function () { emit('flash'); return flash(Math.round(340 / speed)); })
      .then(function () { return gate('flash', opts); })
      .then(function () { emit('granted'); grantOn(); return gate('granted', opts); })
      .then(function () { return wait(Math.round(520 / speed)); });

    return chain.then(function () { return gate('reveal', opts); })
      .then(function () { return reveal(cb, Math.round(400 / speed)); });
  }

  /* ---------------- public ---------------- */

  function play(cb, opts) {
    if (cb && typeof cb === 'object' && !opts) { opts = cb; cb = null; }
    opts = opts || {};
    if (typeof cb === 'function' && cbs.indexOf(cb) < 0) cbs.push(cb);
    if (playing) return playing;
    if (!opts.force && seen()) {
      emit('skip');
      flushCbs();
      return Promise.resolve(false);
    }
    mark();
    playing = new Promise(function (resolve) {
      try {
        run(null, opts).then(function () { playing = null; resolve(true); }, function (err) {
          cleanup();
          playing = null;
          emit('error', { message: String((err && err.message) || err) });
          flushCbs();
          resolve(false);
        });
      } catch (e) {
        cleanup();
        playing = null;
        emit('error', { message: String((e && e.message) || e) });
        flushCbs();
        resolve(false);
      }
    });
    return playing;
  }

  var API = {
    version: VERSION,
    key: KEY,
    play: play,
    replay: function (cb, opts) {
      opts = opts || {};
      opts.force = true;
      return play(cb, opts);
    },
    played: seen,
    resume: function () {
      if (resumeHold) { var r = resumeHold; resumeHold = null; r(); }
    },
    reset: function () {
      memSeen = false;
      try { win.sessionStorage.removeItem(KEY); } catch (e) {}
      emit('reset');
    },
    on: function (fn) {
      if (typeof fn === 'function' && subs.indexOf(fn) < 0) subs.push(fn);
      return function () { API.off(fn); };
    },
    off: function (fn) {
      var i = subs.indexOf(fn);
      if (i >= 0) subs.splice(i, 1);
    },
    supports: function () {
      return !!(win.Promise && win.requestAnimationFrame && doc.createElement);
    }
  };

  win.WHO_FX = API;

  /* ---------------- auto wiring ---------------- */

  var self = doc.currentScript;
  var auto = !!(self && self.hasAttribute('data-auto'));
  if (!auto) {
    try { auto = !!doc.querySelector('script[data-auto][src*="fx"]'); } catch (e) {}
  }

  var qs;
  try { qs = new win.URLSearchParams(win.location.search); } catch (e) { qs = { has: function () { return false; }, get: function () { return null; } }; }
  var off = qs.has('nofx') || qs.get('fx') === 'off';

  if (!off && !seen()) {
    if (doc.body) veil();
    else if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', veil);
    else veil();
  }

  if (auto && !off) {
    var kick = function () {
      var cb = typeof win.WHO_FX_ON_REVEAL === 'function' ? win.WHO_FX_ON_REVEAL : null;
      play(cb, { force: qs.get('fx') === 'replay' });
    };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', kick);
    else win.setTimeout(kick, 0);
  }

  win.setTimeout(function () {
    if (playing || root) return;              /* the run owns the screen now */
    var v = doc.getElementById(VEIL_ID);
    if (v && v.parentNode) v.parentNode.removeChild(v);
  }, 2600);

})(window, document);
