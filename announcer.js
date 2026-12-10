/* =====================================================================
   المنادي — محرك الصوت داخل الكاشير
   نقطة الدخول الواحدة: Announcer.say(text)  (ونفسها window.announce)
   ---------------------------------------------------------------------
   دلوقتي: بيشتغل من بنك الأصوات المحلي (bank-1.js + bank-2.js).
           لو النص مش موجود بالحرف، بيدوّر على أي اسم/جملة معروفة جواه
           وينطقها بالترتيب (مثلاً: "طلب رقم ٦٨ جاهز يا أحمد" ← بينطق "أحمد").
   بكرة:  حط رابط الـ Worker في PROXY، وأي نص هيتولّد بصوت ar-eg-concierge-4
           من غير أي تغيير في واجهة الكاشير.
   ===================================================================== */
(function (global) {
  'use strict';

  var VOICE = 'ar-eg-concierge-4';
  var PROXY = 'https://mounadi-tts.mohamednnaser54.workers.dev';            /* ← رابط الـ Worker بكرة (فاضي = التوليد مقفول) */

  var bank = new Map();      /* key → clip (مطابقة كاملة) */
  var keys = [];             /* [{key, clip}] مرتبة بالأطول، للبحث داخل الجملة */
  var list = [];
  var audio = null;
  var volume = 1;
  var seq = 0;               /* كل نداء بياخد رقم، والجديد بيلغي القديم */

  function normalize(s) {
    return String(s == null ? '' : s)
      .replace(/[\u0610-\u061A\u064B-\u0652\u0670\u0640\u06D6-\u06ED]/g, '') /* تشكيل وتطويل */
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

  /* يبني البنك من window.BANK (اللي بيتحمّل من bank-1.js و bank-2.js) */
  function build() {
    var raw = Array.isArray(global.BANK) ? global.BANK : [];
    list = raw.filter(function (c) { return c && c.text && c.src; })
      .map(function (c) {
        return { id: c.id || '', kind: c.kind || '', text: c.text, ms: c.ms || 0, file: c.src, key: normalize(c.text) };
      });
    bank = new Map();
    keys = [];
    list.forEach(function (c) {
      if (c.key && !bank.has(c.key)) { bank.set(c.key, c); keys.push(c); }
    });
    keys.sort(function (a, b) { return b.key.length - a.key.length; });
    return list.length;
  }

  function lookup(text) { return bank.get(normalize(text)) || null; }

  /* يقطّع جملة طويلة لأجزاء معروفة من البنك، بترتيب ظهورها في الجملة */
  function compose(text) {
    var n = ' ' + normalize(text) + ' ';
    var marks = [];
    keys.forEach(function (c) {
      if (!c.key) return;
      var k = ' ' + c.key + ' ';
      var i = n.indexOf(k);
      while (i >= 0) {
        var s = i, e = i + k.length;
        var clash = false;
        for (var j = 0; j < marks.length; j++) {
          if (s < marks[j].end && e > marks[j].start) { clash = true; break; }
        }
        if (!clash) marks.push({ start: s, end: e, clip: c });
        i = n.indexOf(k, i + 1);
      }
    });
    marks.sort(function (a, b) { return a.start - b.start; });
    return marks.map(function (m) { return m.clip; });
  }

  function stop() {
    seq++;
    if (audio) { try { audio.pause(); audio.currentTime = 0; } catch (e) {} audio = null; }
  }

  function playFile(file, my) {
    return new Promise(function (resolve, reject) {
      if (my !== seq) { resolve('aborted'); return; }
      var a = new Audio(file);
      a.preload = 'auto';
      a.volume = volume;
      audio = a;
      a.addEventListener('ended', function () { if (audio === a) audio = null; resolve('done'); });
      a.addEventListener('error', function () { if (audio === a) audio = null; reject(new Error('playback')); });
      var p = a.play();
      if (p && p.catch) p.catch(reject);
    });
  }

  async function playClips(clips, my) {
    for (var i = 0; i < clips.length; i++) {
      if (my !== seq) return 'aborted';
      var r = await playFile(clips[i].file, my);
      if (r === 'aborted') return 'aborted';
    }
    return 'done';
  }

  /* نقطة الدخول الوحيدة */
  async function say(text) {
    var clean = String(text == null ? '' : text).trim();
    if (!clean) return { ok: false, reason: 'empty', text: clean };

    stop();                 /* أي نداء شغال بيتوقف */
    var my = seq;

    /* 1) مطابقة كاملة مع البنك */
    var hit = bank.get(normalize(clean));
    if (hit) {
      try {
        var r1 = await playClips([hit], my);
        if (r1 === 'aborted') return { ok: false, reason: 'aborted', text: clean };
        return { ok: true, source: 'cache', text: clean, parts: [hit.text] };
      } catch (e) {
        return { ok: false, reason: 'playback', text: clean };
      }
    }

    /* 2) أجزاء معروفة جوه الجملة (أسماء أو جمل) */
    var parts = compose(clean);
    if (parts.length) {
      try {
        var r2 = await playClips(parts, my);
        if (r2 === 'aborted') return { ok: false, reason: 'aborted', text: clean };
        return { ok: true, source: 'composed', text: clean, parts: parts.map(function (c) { return c.text; }) };
      } catch (e) {
        return { ok: false, reason: 'playback', text: clean };
      }
    }

    /* 3) التوليد المباشر بكرة — بيتغيّر هنا وبس */
    if (PROXY) {
      try {
        var res = await fetch(PROXY, {method:'POST', headers:{'Content-Type':'application/json','X-Mounadi-Key':'b4869322b81434c4f9243a8183906bd8'}, body: JSON.stringify({t: clean})}).catch(() => ({ok:false, status:0}));        if (res.ok) {
          var blob = await res.blob();
          var url = URL.createObjectURL(blob);
          var tmp = { file: url };
          var r3 = await playClips([tmp], my);
          if (r3 === 'aborted') return { ok: false, reason: 'aborted', text: clean };
          return { ok: true, source: 'live', text: clean };
        }
        if (res.status === 429) return { ok: false, reason: 'quota', text: clean };
        return { ok: false, reason: (res.status === 0 ? 'offline' : 'proxy'), text: clean, status: res.status };      } catch (e) {
        return { ok: false, reason: 'playback', text: clean };      }
    }

    return { ok: false, reason: 'miss', text: clean };
  }

  var api = {
    VOICE: VOICE,
    say: say,
    stop: stop,
    load: build,
    normalize: normalize,
    lookup: lookup,
    compose: compose,
    get count() { return list.length; },
    get list() { return list; },
    get live() { return !!PROXY; },
    get volume() { return volume; },
    set volume(v) { volume = Math.min(1, Math.max(0, +v || 0)); }
  };

  build();
  global.Announcer = api;
  global.announce = function (t) { return api.say(t); };
})(typeof window !== 'undefined' ? window : this);
