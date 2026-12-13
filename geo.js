/*!
 * WHO_GEO 1.0 — מיקום מדויק, בלי שרת ובלי מפתח API.
 *
 * חוזה לשימוש (w4 / index.html):
 *   <script src="geo.js"></script>
 *
 *   const r = await WHO_GEO.resolve();
 *   // r = { lat, lon, accuracy_m, precision: 'gps'|'ip'|'none',
 *   //       city, region, country, street, source, honest_label }
 *
 *   WHO_GEO.requestPrecise()  // מבקש שוב הרשאת מיקום מדויק (כשאין, או אחרי דחייה)
 *
 * כללי אמינות:
 *   - GPS (enableHighAccuracy) + Nominatim (6 שניות) => precision 'gps',
 *     honest_label כולל את שם הרחוב ואת הדיוק במטרים.
 *   - דחייה / חוסר תמיכה / timeout => נשאר אומדן IP, אבל אף פעם לא מציגים
 *     את העיר שלו כעובדה: precision 'ip', honest_label = "אזור מוערך" + רדיוס
 *     בק"מ + מקור. העיר מוחזרת רק ב-estimated_city.
 *   - 0,0 או דיוק מעל 5000 מטר נפסלים ועוברים למסלול IP.
 *   - בלי מפתח, בלי שרת: עובד מ-file:// ומאחסון סטטי, ונכשל בשקט
 *     ל-precision 'none' עם honest_label "לא זוהה" במקום לזרוק שגיאה.
 */
(function (global) {
  'use strict';

  var VERSION = '1.0';
  var NOMINATIM = 'https://nominatim.openstreetmap.org/reverse';
  var BIGDATACLOUD = 'https://api.bigdatacloud.net/data/reverse-geocode-client';
  var IPWHO = 'https://ipwho.is/';
  var IPAPI = 'https://ipapi.co/json/';
  var IP_RADIUS_KM = 25;
  var MAX_ACCURACY_M = 5000;
  var DEFAULT_POSITION_MS = 8000;
  var DEFAULT_REVERSE_MS = 6000;
  var DEFAULT_IP_MS = 4000;

  function toNum(v) {
    var n = typeof v === 'number' ? v : parseFloat(v);
    return isFinite(n) ? n : null;
  }

  function clean(v) {
    return typeof v === 'string' ? v.trim() : '';
  }

  function empty(precision) {
    return {
      lat: null,
      lon: null,
      accuracy_m: null,
      precision: precision || 'none',
      city: '',
      region: '',
      country: '',
      street: '',
      source: '',
      honest_label: 'לא זוהה'
    };
  }

  function withTimeout(promise, ms, label) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        reject(new Error((label || 'timeout') + ':timeout'));
      }, ms);
      promise.then(function (v) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
      }, function (e) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  function requestJson(fetchFn, url, init, timeoutMs, label) {
    if (typeof fetchFn !== 'function') {
      return Promise.reject(new Error('no-fetch'));
    }
    return withTimeout(
      Promise.resolve().then(function () {
        return fetchFn(url, init || {});
      }).then(function (res) {
        if (!res) throw new Error('no-response');
        if (res.ok === false) throw new Error('http ' + (res.status || ''));
        return res.json();
      }),
      timeoutMs,
      label
    );
  }

  /* ---------- GPS ---------- */

  function getFix(geo, timeoutMs) {
    return new Promise(function (resolve) {
      if (!geo || typeof geo.getCurrentPosition !== 'function') {
        return resolve({ ok: false, reason: 'unavailable' });
      }
      var settled = false;
      function settle(v) {
        if (settled) return;
        settled = true;
        resolve(v);
      }
      var timer = setTimeout(function () {
        settle({ ok: false, reason: 'timeout' });
      }, timeoutMs + 250);
      try {
        geo.getCurrentPosition(
          function (pos) {
            clearTimeout(timer);
            var c = pos && pos.coords;
            var lat = c ? toNum(c.latitude) : null;
            var lon = c ? toNum(c.longitude) : null;
            var acc = c ? toNum(c.accuracy) : null;
            if (lat === null || lon === null || acc === null) {
              return settle({ ok: false, reason: 'invalid' });
            }
            if (lat === 0 && lon === 0) {
              return settle({ ok: false, reason: 'zero' });
            }
            if (acc > MAX_ACCURACY_M) {
              return settle({ ok: false, reason: 'coarse', accuracy_m: Math.round(acc) });
            }
            settle({ ok: true, lat: lat, lon: lon, accuracy_m: Math.round(acc) });
          },
          function (err) {
            clearTimeout(timer);
            var code = err && err.code;
            settle({
              ok: false,
              reason: code === 1 ? 'denied' : (code === 3 ? 'timeout' : 'error')
            });
          },
          { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 }
        );
      } catch (e) {
        clearTimeout(timer);
        settle({ ok: false, reason: 'error' });
      }
    });
  }

  /* ---------- reverse geocoding ---------- */

  function reverseNominatim(lat, lon, fetchFn, timeoutMs) {
    var url = NOMINATIM +
      '?format=jsonv2&zoom=18&addressdetails=1&accept-language=he' +
      '&lat=' + encodeURIComponent(lat) +
      '&lon=' + encodeURIComponent(lon);
    return requestJson(fetchFn, url, { headers: { Accept: 'application/json' } }, timeoutMs, 'nominatim')
      .then(function (j) {
        var a = (j && j.address) || {};
        var road = clean(a.road || a.pedestrian || a.footway || a.path || a.square);
        var hn = clean(a.house_number);
        return {
          street: [road, hn].filter(Boolean).join(' '),
          city: clean(a.city || a.town || a.village || a.municipality || a.hamlet),
          region: clean(a.state || a.county || a.state_district),
          country: clean(a.country),
          via: 'OpenStreetMap'
        };
      })
      .catch(function () {
        return null;
      });
  }

  function reverseBigDataCloud(lat, lon, fetchFn, timeoutMs) {
    var url = BIGDATACLOUD +
      '?latitude=' + encodeURIComponent(lat) +
      '&longitude=' + encodeURIComponent(lon) +
      '&localityLanguage=he';
    return requestJson(fetchFn, url, null, timeoutMs, 'bigdatacloud')
      .then(function (j) {
        return {
          street: clean(j && j.street),
          city: clean(j && (j.city || j.locality)),
          region: clean(j && (j.principalSubdivision || j.principalSubdivisionCode)),
          country: clean(j && j.countryName),
          via: 'BigDataCloud'
        };
      })
      .catch(function () {
        return null;
      });
  }

  function reverseGeocode(lat, lon, fetchFn, timeoutMs) {
    return reverseNominatim(lat, lon, fetchFn, timeoutMs).then(function (rev) {
      if (rev) return rev;
      /* Nominatim יכול להיכשל מ-file:// (בלי Referer). גיבוי בלי מפתח. */
      return reverseBigDataCloud(lat, lon, fetchFn, Math.min(timeoutMs, 5000));
    });
  }

  /* ---------- IP estimate ---------- */

  function ipWhoIs(fetchFn, timeoutMs) {
    return requestJson(fetchFn, IPWHO, { cache: 'no-store' }, timeoutMs, 'ipwho.is')
      .then(function (j) {
        if (!j || j.success === false) throw new Error('ipwho.is');
        var lat = toNum(j.latitude);
        var lon = toNum(j.longitude);
        if (lat === null || lon === null) throw new Error('ipwho.is:no-coords');
        return {
          lat: lat,
          lon: lon,
          city: clean(j.city),
          region: clean(j.region),
          country: clean(j.country),
          source: 'ipwho.is'
        };
      });
  }

  function ipApiCo(fetchFn, timeoutMs) {
    return requestJson(fetchFn, IPAPI, { cache: 'no-store' }, timeoutMs, 'ipapi.co')
      .then(function (j) {
        if (!j || j.error) throw new Error('ipapi.co');
        var lat = toNum(j.latitude);
        var lon = toNum(j.longitude);
        if (lat === null || lon === null) throw new Error('ipapi.co:no-coords');
        return {
          lat: lat,
          lon: lon,
          city: clean(j.city),
          region: clean(j.region),
          country: clean(j.country_name || j.country),
          source: 'ipapi.co'
        };
      });
  }

  function ipEstimate(fetchFn, timeoutMs) {
    if (typeof fetchFn !== 'function') return Promise.resolve(null);
    return ipWhoIs(fetchFn, timeoutMs)
      .catch(function () {
        return ipApiCo(fetchFn, timeoutMs);
      })
      .catch(function () {
        return null;
      });
  }

  /* ---------- result builders ---------- */

  function gpsLabel(r) {
    if (r.street) {
      return 'מיקום מדויק · ' + r.street + ' · ±' + r.accuracy_m + ' מטר';
    }
    if (r.city) {
      return 'מיקום GPS · ' + r.city + ' · הרחוב לא זוהה · ±' + r.accuracy_m + ' מטר';
    }
    return 'מיקום GPS · ±' + r.accuracy_m + ' מטר · הרחוב לא זוהה';
  }

  function buildGps(fix, rev) {
    var r = empty('gps');
    r.lat = +fix.lat.toFixed(6);
    r.lon = +fix.lon.toFixed(6);
    r.accuracy_m = fix.accuracy_m;
    r.precision = 'gps';
    r.source = 'GPS · ' + (rev ? rev.via : 'מכשיר');
    if (rev) {
      r.street = rev.street;
      r.city = rev.city;
      r.region = rev.region;
      r.country = rev.country;
    }
    r.honest_label = gpsLabel(r);
    return r;
  }

  function ipLabel(r) {
    return 'אזור מוערך · רדיוס כ-' + r.radius_km + ' ק״מ · מקור: ' + r.source;
  }

  function buildIp(ip, reason) {
    if (!ip) return empty('none');
    var r = empty('ip');
    r.lat = +ip.lat.toFixed(6);
    r.lon = +ip.lon.toFixed(6);
    r.accuracy_m = IP_RADIUS_KM * 1000;
    r.precision = 'ip';
    /* city נשאר ריק בכוונה: האומדן לא מוצג כעובדה. */
    r.estimated_city = ip.city;
    r.estimated_region = ip.region;
    r.estimated_country = ip.country;
    r.radius_km = IP_RADIUS_KM;
    r.source = 'IP · ' + ip.source;
    r.reason = reason || '';
    r.honest_label = ipLabel(r);
    return r;
  }

  /* ---------- options ---------- */

  function readOptions(opts) {
    opts = opts || {};
    var nav = global.navigator;
    return {
      geolocation: opts.geolocation !== undefined
        ? opts.geolocation
        : (nav && nav.geolocation ? nav.geolocation : null),
      fetch: opts.fetch !== undefined
        ? opts.fetch
        : (typeof global.fetch === 'function' ? global.fetch.bind(global) : null),
      positionTimeoutMs: toNum(opts.positionTimeoutMs) || DEFAULT_POSITION_MS,
      reverseTimeoutMs: toNum(opts.reverseTimeoutMs) || DEFAULT_REVERSE_MS,
      ipTimeoutMs: toNum(opts.ipTimeoutMs) || DEFAULT_IP_MS
    };
  }

  /* ---------- public API ---------- */

  function resolve(opts) {
    var o = readOptions(opts);
    return getFix(o.geolocation, o.positionTimeoutMs)
      .then(function (fix) {
        if (!fix.ok) {
          return ipEstimate(o.fetch, o.ipTimeoutMs).then(function (ip) {
            return buildIp(ip, fix.reason);
          });
        }
        return reverseGeocode(fix.lat, fix.lon, o.fetch, o.reverseTimeoutMs).then(function (rev) {
          return buildGps(fix, rev);
        });
      })
      .catch(function () {
        return empty('none');
      });
  }

  function requestPrecise(opts) {
    /* אותה שרשרת כמו resolve: קודם GPS, ואם אין הרשאה נשאר אומדן IP. */
    return resolve(opts);
  }

  global.WHO_GEO = {
    version: VERSION,
    resolve: resolve,
    requestPrecise: requestPrecise
  };
})(typeof window !== 'undefined' ? window : this);
