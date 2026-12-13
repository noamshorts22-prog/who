/*
 * share.js - renders the QR and the wa.me link for dist/share.html
 * No network calls: the QR is drawn locally from assets/qrcode.js.
 */
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var MSG = window.WHO_SHARE_MESSAGE || 'פתח את הקישור. תוך שנייה תראה מה הטלפון שלך מספר עליך.';

  function cleanUrl(raw) {
    var u;
    try { u = new URL(raw, location.href); } catch (e) { return ''; }
    ['demo', 'auto', 'fast', 'nophoto'].forEach(function (k) { u.searchParams.delete(k); });
    return u.toString();
  }

  function defaultUrl() {
    var qs = new URLSearchParams(location.search);
    var fallback = window.WHO_SHARE_URL || new URL('index.html', location.href).toString();
    var u = qs.get('u') ? cleanUrl(qs.get('u')) : cleanUrl(fallback);
    var t = qs.get('topic');
    if (t && /^[A-Za-z0-9_-]{4,40}$/.test(t)) {
      var x = new URL(u);
      x.searchParams.set('topic', t);
      u = x.toString();
    }
    return u;
  }

  function svgFor(text, cell) {
    var qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    var n = qr.getModuleCount(), m = 4, size = n + m * 2, d = '';
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        if (qr.isDark(r, c)) d += 'M' + (c + m) + ' ' + (r + m) + 'h1v1h-1z';
      }
    }
    var px = Math.max(160, Math.round(cell || 260));
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + px + '" height="' + px +
      '" viewBox="0 0 ' + size + ' ' + size + '" shape-rendering="crispEdges" role="img" aria-label="QR">' +
      '<rect width="100%" height="100%" fill="#ffffff"/>' +
      '<path d="' + d + '" fill="#050608"/></svg>';
  }

  var state = { url: defaultUrl() };

  function pretty(u) { try { return decodeURI(u); } catch (e) { return u; } }

  function render() {
    var url = state.url;
    $('#link').value = pretty(url);
    var qrBox = $('#qr');
    try {
      qrBox.innerHTML = svgFor(url);
      qrBox.classList.remove('bad');
      $('#qrnote').textContent = '';
      $('#dl').disabled = false;
    } catch (e) {
      qrBox.innerHTML = '';
      qrBox.classList.add('bad');
      $('#qrnote').textContent = 'הכתובת ארוכה מדי ל-QR. קצר אותה או השאר רק את שם הדף.';
      $('#dl').disabled = true;
    }
    var text = MSG + '\n' + url;
    $('#wa').href = 'https://wa.me/?text=' + encodeURIComponent(text);
    $('#bubbleText').textContent = MSG;
    $('#bubbleLink').textContent = pretty(url);
    var isFile = /^file:/.test(url);
    $('#filewarn').hidden = !isFile;
  }

  function setUrl(raw) {
    var u = cleanUrl(raw);
    if (!u) return;
    state.url = u;
    render();
  }

  $('#link').addEventListener('input', function (e) { setUrl(e.target.value); });

  $('#copy').addEventListener('click', function () {
    var text = MSG + '\n' + state.url;
    var done = function () {
      $('#copy').textContent = 'הועתק';
      setTimeout(function () { $('#copy').textContent = 'העתק הודעה'; }, 1600);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else fallback();
    function fallback() {
      var t = document.createElement('textarea');
      t.value = text;
      t.style.position = 'fixed';
      t.style.opacity = '0';
      document.body.appendChild(t);
      t.select();
      try { document.execCommand('copy'); done(); } catch (e) {}
      t.remove();
    }
  });

  $('#dl').addEventListener('click', function () {
    var svg = $('#qr').innerHTML;
    if (!svg) return;
    var blob = new Blob([svg], { type: 'image/svg+xml' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'qr-who.svg';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 3000);
  });

  $('#open').addEventListener('click', function () { window.open(state.url, '_blank', 'noopener'); });

  render();
})();
