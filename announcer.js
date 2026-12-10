/* =====================================================================
   المنادي — محرك الأصوات (بنك الأصوات في bank/*.js)
   نقطة دخول واحدة:  Announcer.say(text)           ← أي نص أو اسم
                     Announcer.announce({no, name}) ← نداء طلب كامل
   التحميل: idx.js (فهرس صغير) بيتحمّل مع الصفحة، والأجزاء الثقيلة
   (أرقام/مقاطع/أسماء) بتتحمّل في الخلفية بعد ما الصفحة تجهز،
   والجمل (lines) بتتحمّل أول ما تُستخدم. كله بيتكاش بعد أول مرة.
   التوليد المباشر بكرة: رابط الـ Worker في PROXY — نفس النداء بالظبط.
   ===================================================================== */
(function (global) {
  'use strict';

  var PROXY = '';                     /* ← رابط الـ Worker بكرة (فاضي = مقفول) */
  var BASE = global.MOUNADI_BANK_BASE || 'bank/';   /* مكان أجزاء البنك */

  var ready = false, clips = [], parts = [];
  var byId = new Map(), byText = new Map(), names = [];
  var ctx = null, gain = null, buffers = new Map(), partLoaded = {}, partLoading = {};
  var volume = 1, seq = 0;

  function normalize(s) {
    return String(s == null ? '' : s)
      .replace(/[\u0610-\u061A\u064B-\u0652\u0670\u0640\u06D6-\u06ED]/g, '')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي')
      .replace(/[٠-٩]/g, function (d) { return String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)); })
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim().replace(/\s+/g, ' ')
      .toLowerCase();
  }

  function build() {
    var idx = global.BANKIDX;
    if (!idx || !idx.clips) {
      /* احتياطي: البنك القديم المدمج (bank-1.js / bank-2.js) */
      var legacy = Array.isArray(global.BANK) ? global.BANK : [];
      clips = legacy.filter(function (c) { return c && c.text && c.src; })
        .map(function (c) { return { id: c.id, kind: c.kind, text: c.text, src: c.src, part: null, i: 0 }; });
      parts = [];
      byId = new Map(); byText = new Map(); names = [];
      clips.forEach(function (c) {
        byId.set(c.id, c);
        var k = normalize(c.text);
        if (k && !byText.has(k)) byText.set(k, c);
        if (String(c.kind || '').indexOf('name') === 0) names.push(c);
      });
      ready = clips.length > 0;
      return clips.length;
    }
    clips = idx.clips;
    parts = idx.parts || [];
    byId = new Map(); byText = new Map(); names = [];
    clips.forEach(function (c) {
      byId.set(c.id, c);
      var k = normalize(c.text);
      if (k && !byText.has(k)) byText.set(k, c);
      if (c.kind === 'name') names.push(c);
    });
    ready = true;
    return clips.length;
  }

  /* يحمّل جزء من البنك (bank/<part>.js) مرة واحدة بس */
  function ensurePart(name) {
    if (!name || partLoaded[name]) return Promise.resolve();
    if (partLoading[name]) return partLoading[name];
    partLoading[name] = new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = BASE + name + '.js';
      s.async = true;
      s.onload = function () { partLoaded[name] = true; delete partLoading[name]; res(); };
      s.onerror = function () { delete partLoading[name]; rej(new Error('part ' + name)); };
      document.head.appendChild(s);
    });
    return partLoading[name];
  }

  function b64buffer(b64) {
    var bin = atob(b64), n = bin.length, u = new Uint8Array(n);
    for (var i = 0; i < n; i++) u[i] = bin.charCodeAt(i);
    return u.buffer;
  }

  function ensureCtx() {
    if (!ctx) {
      var AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      gain = ctx.createGain();
      gain.gain.value = volume;
      gain.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') { try { ctx.resume(); } catch (e) {} }
    return ctx;
  }

  function getBuffer(c) {
    if (buffers.has(c.id)) return Promise.resolve(buffers.get(c.id));
    if (!c.part && c.src) {
      return fetch(c.src).then(function (r) { return r.arrayBuffer(); })
        .then(function (ab) { return new Promise(function (res, rej) { ctx.decodeAudioData(ab, res, rej); }); })
        .then(function (buf) { buffers.set(c.id, buf); return buf; });
    }
    return ensurePart(c.part).then(function () {
      var arr = (global.BANKPARTS || {})[c.part];
      if (!arr || !arr[c.i]) throw new Error('missing clip ' + c.id);
      return new Promise(function (res, rej) {
        ctx.decodeAudioData(b64buffer(arr[c.i]), res, rej);
      });
    }).then(function (buf) { buffers.set(c.id, buf); return buf; });
  }

  /* يشغّل المقاطع ورا بعض من غير فراغ (Web Audio) */
  function playClips(list) {
    var my = ++seq;
    if (!list.length) return Promise.resolve('empty');
    var c = ensureCtx();
    if (!c) return Promise.reject(new Error('no-audio'));
    var bufs = [], i = 0;
    function next() {
      if (my !== seq) return Promise.resolve('aborted');
      if (i >= list.length) return Promise.resolve('ready');
      return getBuffer(list[i++]).then(function (b) { bufs.push(b); return next(); });
    }
    return next().then(function (st) {
      if (st !== 'ready' || my !== seq) return 'aborted';
      var t = c.currentTime + 0.04;
      bufs.forEach(function (b) {
        var src = c.createBufferSource();
        src.buffer = b;
        src.connect(gain);
        src.start(t);
        t += b.duration;
      });
      var total = Math.max(150, (t - c.currentTime) * 1000);
      return new Promise(function (res) { setTimeout(function () { res(my === seq ? 'done' : 'aborted'); }, total); });
    });
  }

  function stop() {
    seq++;
    if (ctx && gain) {
      try { gain.disconnect(); } catch (e) {}
      gain = ctx.createGain();
      gain.gain.value = volume;
      gain.connect(ctx.destination);
    }
  }

  function findName(name, gender) {
    var k = normalize(name);
    if (!k) return null;
    var hit = byText.get(k);
    if (hit && hit.kind === 'name') return hit;
    for (var i = 0; i < names.length; i++) {
      if (normalize(names[i].text) === k) {
        if (gender && names[i].gender !== gender) continue;
        return names[i];
      }
    }
    return null;
  }

  function pickSuffix(pref, gender, prefixId) {
    var g = gender === 'f' ? 'f' : 'm';
    var base = pref || 'sx03';
    var tries = [base + g, base, 'sx03' + g, 'sx03', 'sx06', 'sx08'];
    for (var i = 0; i < tries.length; i++) {
      var c = byId.get(tries[i]);
      if (!c) continue;
      if (Array.isArray(c.compat) && c.compat.length && prefixId && c.compat.indexOf(prefixId) < 0) continue;
      return c;
    }
    return null;
  }

  function playUrl(url) {
    var c = ensureCtx();
    return fetch(url).then(function (r) { return r.arrayBuffer(); })
      .then(function (ab) { return new Promise(function (res, rej) { c.decodeAudioData(ab, res, rej); }); })
      .then(function (buf) {
        var src = c.createBufferSource();
        src.buffer = buf; src.connect(gain); src.start(c.currentTime + 0.02);
        return new Promise(function (res) { setTimeout(res, Math.max(200, buf.duration * 1000)); });
      });
  }

  /* النداء الكامل: «طلب رقم» + الرقم + «جاهز يا» + الاسم + لاحقة المكان */
  function announce(o) {
    var opts = o || {};
    var no = +opts.no || 0;
    var hasNum = no > 0 && no <= 120 && byId.has('num' + ('00' + no).slice(-3));
    var nm = findName(opts.name, opts.gender);
    if (!nm) {
      if (PROXY) {
        return fetch(PROXY + '?t=' + encodeURIComponent(opts.name || ''))
          .then(function (r) { return r.ok ? r.blob() : null; })
          .then(function (b) {
            if (!b) return { ok: false, reason: 'miss-name', text: String(opts.name || '') };
            return playUrl(URL.createObjectURL(b)).then(function () { return { ok: true, source: 'live', text: String(opts.name || '') }; });
          })
          .catch(function () { return { ok: false, reason: 'miss-name', text: String(opts.name || '') }; });
      }
      return Promise.resolve({ ok: false, reason: 'miss-name', text: String(opts.name || '') });
    }
    var ids = [];
    if (hasNum && byId.has(opts.prefix || 'px01')) ids.push(opts.prefix || 'px01');
    if (hasNum) ids.push('num' + ('00' + no).slice(-3));
    if (byId.has('px04')) ids.push('px04');
    ids.push(nm.id);
    var sx = pickSuffix(opts.suffix, nm.gender, ids[0]);
    if (sx) ids.push(sx.id);
    var list = ids.map(function (id) { return byId.get(id); }).filter(Boolean);
    return playClips(list).then(function (st) {
      if (st === 'aborted') return { ok: false, reason: 'aborted' };
      return { ok: true, source: 'segments', ids: ids, text: nm.text, gender: nm.gender, hasNumber: hasNum };
    }, function (e) { return { ok: false, reason: 'playback', error: String(e && e.message || e) }; });
  }

  /* أي نص: مطابقة كاملة، ولا أسماء معروفة جوه الجملة، ولا التوليد المباشر */
  function say(text) {
    var clean = String(text == null ? '' : text).trim();
    if (!clean) return Promise.resolve({ ok: false, reason: 'empty', text: clean });
    var hit = byText.get(normalize(clean));
    if (hit) {
      return playClips([hit]).then(function (st) {
        if (st === 'aborted') return { ok: false, reason: 'aborted', text: clean };
        return { ok: true, source: 'cache', text: clean, parts: [hit.text] };
      }, function (e) { return { ok: false, reason: 'playback', text: clean, error: String(e && e.message || e) }; });
    }
    var n = ' ' + normalize(clean) + ' ', marks = [];
    names.forEach(function (c) {
      var k = ' ' + normalize(c.text) + ' ';
      if (!k.trim()) return;
      var i = n.indexOf(k);
      while (i >= 0) {
        var s = i, e = i + k.length, clash = false;
        for (var j = 0; j < marks.length; j++) if (s < marks[j].end && e > marks[j].start) { clash = true; break; }
        if (!clash) marks.push({ start: s, end: e, clip: c });
        i = n.indexOf(k, i + 1);
      }
    });
    marks.sort(function (a, b) { return a.start - b.start; });
    if (marks.length) {
      var list = marks.map(function (m) { return m.clip; });
      return playClips(list).then(function (st) {
        if (st === 'aborted') return { ok: false, reason: 'aborted', text: clean };
        return { ok: true, source: 'composed', text: clean, parts: list.map(function (c) { return c.text; }) };
      }, function (e) { return { ok: false, reason: 'playback', text: clean, error: String(e && e.message || e) }; });
    }
    if (PROXY) {
      return fetch(PROXY + '?t=' + encodeURIComponent(clean)).then(function (r) {
        if (r.status === 429) return { ok: false, reason: 'quota', text: clean };
        if (!r.ok) return { ok: false, reason: 'proxy', text: clean, status: r.status };
        return r.blob().then(function (b) {
          return playUrl(URL.createObjectURL(b)).then(function () { return { ok: true, source: 'live', text: clean }; });
        });
      }).catch(function () { return { ok: false, reason: 'offline', text: clean }; });
    }
    return Promise.resolve({ ok: false, reason: 'miss', text: clean });
  }

  /* تحميل مسبق في الخلفية: الأرقام والمقاطع الأول، وبعدهم الأسماء.
     الجمل (lines) بتتحمّل أول ما تُستخدم بس. */
  function preload(which) {
    var order = which || parts.filter(function (p) { return p.indexOf('seg-') === 0; })
      .concat(
        parts.filter(function (p) { return p.indexOf('num-') === 0; }),
        parts.filter(function (p) { return p.indexOf('name-') === 0; })
      );
    return order.reduce(function (p, name) {
      return p.then(function () { return ensurePart(name).catch(function () {}); });
    }, Promise.resolve());
  }

  var api = {
    load: function () { return Promise.resolve(build() || clips.length); },
    preload: preload,
    say: say, announce: announce, stop: stop, normalize: normalize, ensurePart: ensurePart,
    get ready() { return ready; },
    get count() { return clips.length; },
    get names() { return names; },
    get list() { return clips; },
    get base() { return BASE; },
    get volume() { return volume; },
    set volume(v) { volume = Math.min(1, Math.max(0, +v || 0)); if (gain) gain.gain.value = volume; }
  };

  build();
  global.Announcer = api;
  global.announce = function (t) { return api.say(t); };

  if (typeof document !== 'undefined') {
    var start = function () {
      /* نبدأ بعد ما الصفحة تبقى جاهزة، وبهدوء، عشان أول شاشة تفضل سريعة */
      setTimeout(function () {
        var idle = global.requestIdleCallback || function (f) { return setTimeout(f, 200); };
        idle(function () { preload(); });
      }, 600);
    };
    if (document.readyState === 'complete') start();
    else global.addEventListener('load', start);
  }
})(typeof window !== 'undefined' ? window : this);
