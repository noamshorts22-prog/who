/* who/extra.js — extra device signals for the WHO page.
   No network calls, no cookies, no permission prompts. Pure browser read-outs.
   Contract: window.WHO_EXTRA.collect() -> [{key,label_he,value,confidence,how,group}]
   confidence: "exact" (direct API read) | "inferred" (derived, reason in `how`) | "unavailable" (API missing, value null).
   Nothing here is guessed: a missing API yields value:null + confidence:"unavailable". */
(function () {
  "use strict";

  var VERSION = "1.0.3";
  var _q = { bytes: null, state: 0 }; /* 0 pending, 1 ok, 2 unavailable */

  var _ready = (function () {
    try {
      if (navigator.storage && typeof navigator.storage.estimate === "function") {
        return navigator.storage.estimate().then(function (e) {
          if (e && typeof e.quota === "number" && e.quota > 0) { _q.bytes = e.quota; _q.state = 1; }
          else { _q.state = 2; }
        }).catch(function () { _q.state = 2; });
      }
    } catch (e) {}
    _q.state = 2;
    return Promise.resolve();
  })();

  function hash(text) {
    var h = 2166136261;
    for (var i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
    var g = (h >>> 0).toString(16);
    while (g.length < 8) g = "0" + g;
    return g.slice(0, 8);
  }

  function gpuRaw() {
    try {
      var c = document.createElement("canvas");
      var gl = c.getContext("webgl") || c.getContext("experimental-webgl");
      if (!gl) return { v: null, why: "WebGL אינו זמין בדפדפן הזה" };
      var ext = gl.getExtension("WEBGL_debug_renderer_info");
      if (!ext) return { v: null, why: "הדפדפן חסם את WEBGL_debug_renderer_info" };
      var r = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
      if (!r) return { v: null, why: "ה-API החזיר ערך ריק" };
      return { v: String(r).slice(0, 160), why: "" };
    } catch (e) { return { v: null, why: "שגיאה בקריאת WebGL" }; }
  }

  /* The raw readouts are exposed separately so a test can hash them with its
     own implementation: canvasBits() is the toDataURL() string, fontBits() the
     measured width bit-string. The fingerprints are hash() of exactly those. */
  function canvasBits() {
    try {
      var c = document.createElement("canvas");
      c.width = 220; c.height = 44;
      var x = c.getContext("2d");
      x.textBaseline = "top";
      x.font = "600 15px Arial";
      x.fillStyle = "#f60";
      x.fillText("WHO-fp-2026 ✓", 2, 2);
      x.fillStyle = "rgba(0,120,255,.55)";
      x.fillRect(52, 18, 120, 14);
      x.globalCompositeOperation = "multiply";
      x.fillStyle = "rgba(255,0,90,.35)";
      x.beginPath(); x.arc(150, 22, 18, 0, Math.PI * 2); x.fill();
      var d = c.toDataURL();
      return d || null;
    } catch (e) { return null; }
  }

  function fontBits() {
    try {
      var c = document.createElement("canvas");
      c.width = 320; c.height = 20;
      var x = c.getContext("2d");
      var probe = "mmmmmmmmmmlliWWQ@#";
      var base = "monospace";
      x.font = "16px " + base;
      var bw = x.measureText(probe).width;
      var fonts = ["Arial", "Helvetica", "Times New Roman", "Courier New", "Georgia", "Verdana",
        "Tahoma", "Trebuchet MS", "Impact", "Comic Sans MS", "Segoe UI", "Roboto", "Heebo"];
      var bits = "";
      for (var i = 0; i < fonts.length; i++) {
        x.font = '16px "' + fonts[i] + '", ' + base;
        var w = x.measureText(probe).width;
        bits += Math.abs(w - bw) > 0.5 ? "1" : "0";
      }
      x.font = '16px "' + fonts[0] + '", ' + base;
      var m = x.measureText("Wg");
      bits += "|" + Math.round(m.width * 10) + "|" + Math.round(m.actualBoundingBoxAscent || 0);
      return bits || null;
    } catch (e) { return null; }
  }

  function canvasHash() {
    var b = canvasBits();
    return b === null ? null : hash(b);
  }

  function fontHash() {
    var b = fontBits();
    return b === null ? null : hash(b);
  }

  function conn() {
    return navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;
  }

  function fmtOffset(mins) {
    if (typeof mins !== "number" || isNaN(mins)) return null;
    var sign = mins <= 0 ? "+" : "-";
    var m = Math.abs(mins);
    var h = Math.floor(m / 60), mm = m % 60;
    return sign + (h < 10 ? "0" : "") + h + ":" + (mm < 10 ? "0" : "") + mm;
  }

  function displayMode() {
    var modes = ["standalone", "minimal-ui", "fullscreen", "window-controls-overlay", "browser"];
    if (window.matchMedia) {
      for (var i = 0; i < modes.length; i++) {
        try { if (matchMedia("(display-mode: " + modes[i] + ")").matches) return modes[i]; } catch (e) {}
      }
    }
    return null;
  }

  function inApp() {
    var u = navigator.userAgent || "";
    if (/Instagram/i.test(u)) return "Instagram";
    if (/FBAN|FBAV|FB_IAB/i.test(u)) return "Facebook";
    if (/WhatsApp/i.test(u)) return "WhatsApp";
    if (/TikTok|BytedanceWebview|musical_ly|Bytedance/i.test(u)) return "TikTok";
    if (/Snapchat/i.test(u)) return "Snapchat";
    return null;
  }

  function isMobile() {
    var uad = navigator.userAgentData;
    if (uad && typeof uad.mobile === "boolean") return { v: uad.mobile, exact: true };
    var u = navigator.userAgent || "";
    return { v: /Mobi|Android|iPhone|iPad|iPod/i.test(u), exact: false };
  }

  function quotaGB() {
    if (_q.state === 1) return Math.round((_q.bytes / 1073741824) * 100) / 100;
    return null;
  }

  function collect() {
    var out = [];
    function add(key, label, value, confidence, how, group) {
      out.push({ key: key, label_he: label, value: value, confidence: confidence, how: how, group: group });
    }
    function addMaybe(key, label, value, howExact, group) {
      if (value === null || value === undefined) add(key, label, null, "unavailable", "ה-API אינו זמין בדפדפן הזה", group);
      else add(key, label, value, "exact", howExact, group);
    }

    var g = gpuRaw();
    if (g.v === null) add("gpu", "מעבד גרפי (GPU)", null, "unavailable", g.why, "חומרה");
    else add("gpu", "מעבד גרפי (GPU)", g.v, "exact", "WebGL · WEBGL_debug_renderer_info → UNMASKED_RENDERER_WEBGL", "חומרה");

    addMaybe("cores", "ליבות מעבד", navigator.hardwareConcurrency || null,
      "navigator.hardwareConcurrency — מספר הליבות שהדפדפן חושף", "חומרה");
    addMaybe("mem", "זיכרון RAM (GB)", typeof navigator.deviceMemory === "number" ? navigator.deviceMemory : null,
      "navigator.deviceMemory — הערכה מעוגלת של הדפדפן, לא הצריכה החופשית", "חומרה");
    addMaybe("touch", "נקודות מגע", typeof navigator.maxTouchPoints === "number" ? navigator.maxTouchPoints : null,
      "navigator.maxTouchPoints — כמה אצבעות המסך מזהה בו-זמנית", "חומרה");

    var mm = typeof window.matchMedia === "function";
    if (!mm) {
      add("pointer", "סוג מצביע", null, "unavailable", "matchMedia אינו זמין בדפדפן הזה", "חומרה");
    } else {
      var coarse = matchMedia("(pointer: coarse)").matches;
      var fine = matchMedia("(pointer: fine)").matches;
      add("pointer", "סוג מצביע", coarse ? "coarse" : (fine ? "fine" : "none"), "exact",
        "matchMedia('(pointer: coarse)') / '(pointer: fine)' — אצבע מול עכבר", "חומרה");
    }

    addMaybe("screen", "רזולוציית מסך", screen.width + "×" + screen.height,
      "screen.width × screen.height — רזולוציית המסך בפיקסלים לוגיים", "מסך");
    if (typeof window.devicePixelRatio === "number" && window.devicePixelRatio > 0) {
      add("dpr", "יחס פיקסלים", Math.round(window.devicePixelRatio * 100) / 100, "exact",
        "window.devicePixelRatio — פיקסלים פיזיים לכל פיקסל לוגי", "מסך");
    } else {
      add("dpr", "יחס פיקסלים", null, "unavailable", "window.devicePixelRatio אינו מספר בדפדפן הזה", "מסך");
    }
    addMaybe("color_depth", "עומק צבע", screen.colorDepth || null,
      "screen.colorDepth — ביטים לכל פיקסל", "מסך");
    addMaybe("orientation", "כיוון מסך", (screen.orientation && screen.orientation.type) || null,
      "screen.orientation.type — לאורך או לרוחב", "מסך");

    var langs = (navigator.languages && navigator.languages.length)
      ? Array.prototype.slice.call(navigator.languages) : [navigator.language];
    addMaybe("languages", "שפות מועדפות", langs.filter(Boolean).join(", "),
      "navigator.languages — לפי סדר העדפה", "שפה וזמן");
    addMaybe("timezone", "אזור זמן (IANA)", (function () {
      try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch (e) { return null; }
    })(), "Intl.DateTimeFormat().resolvedOptions().timeZone — אזור הזמן שהמכשיר מוגדר אליו; אינו מיקום GPS", "שפה וזמן");
    addMaybe("utc_offset", "היסט משעה אוניברסלית", fmtOffset(new Date().getTimezoneOffset()),
      "new Date().getTimezoneOffset() — ההפרש הנוכחי מ-UTC", "שפה וזמן");

    var c = conn();
    addMaybe("conn_type", "סוג חיבור", c && c.type ? c.type : null,
      "navigator.connection.type", "רשת");
    addMaybe("conn_effective", "איכות חיבור אפקטיבית", c && c.effectiveType ? c.effectiveType : null,
      "navigator.connection.effectiveType — slow-2g עד 4g", "רשת");
    addMaybe("conn_downlink", "מהירות הורדה (Mbps)", c && typeof c.downlink === "number" ? c.downlink : null,
      "navigator.connection.downlink", "רשת");
    addMaybe("conn_rtt", "זמן הלוך־חזור (ms)", c && typeof c.rtt === "number" ? c.rtt : null,
      "navigator.connection.rtt", "רשת");
    addMaybe("conn_savedata", "מצב חיסכון בנתונים", c && typeof c.saveData === "boolean" ? c.saveData : null,
      "navigator.connection.saveData", "רשת");
    addMaybe("online", "מחובר לרשת", typeof navigator.onLine === "boolean" ? navigator.onLine : null, "navigator.onLine", "רשת");

    var q = quotaGB();
    if (q === null) add("quota", "מכסת אחסון (GB)", null, "unavailable",
      _q.state === 0 ? "ממתין ל-navigator.storage.estimate()" : "navigator.storage.estimate() אינו זמין", "אחסון");
    else add("quota", "מכסת אחסון (GB)", q, "exact", "navigator.storage.estimate().quota — התקרה הכוללת, לא הפנוי", "אחסון");

    var plat = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || null;
    addMaybe("platform", "פלטפורמה", plat, "navigator.userAgentData.platform / navigator.platform", "דפדפן");

    var mob = isMobile();
    add("mobile", "מכשיר נייד", mob.v, mob.exact ? "exact" : "inferred",
      mob.exact ? "navigator.userAgentData.mobile" : "נגזר מ-userAgent (אין User-Agent Client Hints בדפדפן הזה)", "דפדפן");

    addMaybe("cookies", "עוגיות מאופשרות", typeof navigator.cookieEnabled === "boolean" ? navigator.cookieEnabled : null, "navigator.cookieEnabled — לא נקראות עוגיות, רק הדגל", "דפדפן");
    addMaybe("dnt", "בקשת לא לעקוב (DNT)", navigator.doNotTrack || window.doNotTrack || navigator.msDoNotTrack || null,
      "navigator.doNotTrack / window.doNotTrack", "דפדפן");

    var dm = displayMode();
    addMaybe("display_mode", "מצב תצוגה", dm, "matchMedia('(display-mode: …)')", "דפדפן");
    add("standalone", "מצב אפליקציה (PWA)", dm === "standalone" || navigator.standalone === true, "exact",
      "display-mode standalone או navigator.standalone", "דפדפן");

    var ia = inApp();
    add("inapp", "דפדפן פנימי באפליקציה", ia || "דפדפן רגיל", "inferred",
      ia ? "טוקן userAgent של " + ia + " (FBAN/FBAV/Instagram/WhatsApp/TikTok)" : "לא נמצא טוקן של אפליקציה ב-userAgent", "דפדפן");

    var ch = canvasHash();
    if (ch === null) add("canvas_fp", "טביעת אצבע (Canvas)", null, "unavailable", "ציור הקנבס נכשל", "טביעת אצבע");
    else add("canvas_fp", "טביעת אצבע (Canvas)", ch, "inferred",
      "גיבוב של פיקסלים שצוירו בקנבס; יציב לאותו דפדפן, אינו מזהה אדם", "טביעת אצבע");

    var fh = fontHash();
    if (fh === null) add("font_fp", "טביעת אצבע (גופנים)", null, "unavailable", "מדידת גופנים נכשלה", "טביעת אצבע");
    else add("font_fp", "טביעת אצבע (גופנים)", fh, "inferred",
      "גיבוב של רוחבי טקסט לרשימת גופנים; משקף אילו גופנים מותקנים", "טביעת אצבע");

    return out;
  }

  function map() {
    var out = {}, arr = collect();
    for (var i = 0; i < arr.length; i++) out[arr[i].key] = arr[i].value;
    return out;
  }

  function payload() {
    var m = map();
    var net = [];
    if (m.conn_type) net.push(m.conn_type);
    if (m.conn_effective) net.push(String(m.conn_effective).toUpperCase());
    if (typeof m.conn_downlink === "number") net.push(Math.round(m.conn_downlink) + " Mbps");
    if (typeof m.conn_rtt === "number") net.push(m.conn_rtt + " ms");
    if (m.conn_savedata === true) net.push("save-data");
    return { extra: m, net: net.join(" · ") };
  }

  window.WHO_EXTRA = {
    version: VERSION,
    ready: _ready,
    collect: collect,
    map: map,
    payload: payload,
    canvasBits: canvasBits,
    fontBits: fontBits,
    canvasHash: canvasHash,
    fontHash: fontHash,
    ua: navigator.userAgent
  };
})();
