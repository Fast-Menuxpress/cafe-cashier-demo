/* net.js — وضع السيرفر المحلي (جهازين على نفس الواي فاي)
   لو الصفحة مفتوحة من جيت هب أو من ملف، الملف ده بيعدي من غير ما يغيّر أي حاجة،
   والصفحة بتشتغل بوضعها القديم (تخزين المتصفح). */
(function () {
  'use strict';

  var isKiosk = /kiosk/i.test(location.pathname);
  var ZOMA = window.ZOMA = { mode: 'local', orders: [], ready: [], info: null, lastSeq: 1 };
  var OUTBOX = 'zoma_outbox_v1';
  var LASTSEQ = 'zoma_lastseq_v1';

  function j(p, body) {
    var opt = body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {};
    return fetch(p, opt).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    });
  }

  function uid() {
    try { return (crypto.randomUUID ? crypto.randomUUID() : 'c' + Date.now() + Math.random().toString(16).slice(2)); }
    catch (e) { return 'c' + Date.now() + Math.random().toString(16).slice(2); }
  }

  /* ---------- شاشة الكاشير ---------- */
  function cashier() {
    var banner = document.createElement('div');
    banner.id = 'zomaNet';
    banner.innerHTML =
      '<div class="zRow"><span class="zLbl">شاشة العميل على التابلت:</span>' +
      '<span class="zUrl" id="zUrl"></span>' +
      '<button class="zCopy" onclick="ZOMA.copy()">نسخ الرابط</button>' +
      '<button class="zMin" onclick="ZOMA.min()">إخفاء</button>' +
      '<span class="zDot" id="zDot" title="حالة الاتصال"></span>' +
      '<span class="zState" id="zState">متصل</span></div>' +
      '<button class="zShow" onclick="ZOMA.min()">إظهار رابط التابلت</button>';
    var st = document.createElement('style');
    st.textContent =
      '#zomaNet{position:sticky;top:0;z-index:50;background:#12211c;color:#fff;padding:5px 14px;box-shadow:0 2px 10px #0003;font-size:14px}' +
      '#zomaNet .zRow{display:flex;align-items:center;gap:10px;flex-wrap:wrap}' +
      '#zomaNet .zLbl{color:#9fd3b3;font-size:13px}' +
      '#zomaNet .zUrl{font-size:22px;font-weight:bold;direction:ltr;font-family:ui-monospace,Menlo,Consolas,monospace}' +
      '#zomaNet .zCopy{background:#1f7a4d;color:#fff;border:0;border-radius:8px;padding:5px 10px;font-family:inherit;font-size:13px;font-weight:bold;cursor:pointer}' +
      '#zomaNet .zMin{background:transparent;color:#9fd3b3;border:1px solid #3d5a4d;border-radius:8px;padding:5px 9px;font-family:inherit;font-size:12px;cursor:pointer}' +
      '#zomaNet .zDot{width:9px;height:9px;border-radius:50%;background:#39c07a;display:inline-block}' +
      '#zomaNet .zDot.off{background:#e2563b}' +
      '#zomaNet .zState{font-size:12px;color:#9fd3b3}' +
      '#zomaNet .zShow{display:none;background:#1f7a4d;color:#fff;border:0;border-radius:8px;padding:6px 10px;font-family:inherit;font-size:13px;font-weight:bold;cursor:pointer}' +
      '#zomaNet.min{padding:4px 14px}' +
      '#zomaNet.min .zRow{display:none}' +
      '#zomaNet.min .zShow{display:inline-block}' +
      '@media(max-width:700px){#zomaNet .zUrl{font-size:16px}}';
    document.head.appendChild(st);
    document.body.insertBefore(banner, document.body.firstChild);
    document.getElementById('zUrl').textContent = ZOMA.info.kioskUrl;

    ZOMA.min = function () {
      banner.classList.toggle('min');
    };
    setTimeout(function () { banner.classList.add('min'); }, 25000);

    ZOMA.copy = function () {
      var t = ZOMA.info.kioskUrl;
      if (navigator.clipboard) navigator.clipboard.writeText(t);
      var b = document.querySelector('#zomaNet .zCopy');
      if (b) { b.textContent = 'اتنسخ ✓'; setTimeout(function () { b.textContent = 'نسخ الرابط'; }, 1500); }
    };

    function setLive(on) {
      var d = document.getElementById('zDot'), s = document.getElementById('zState');
      if (d) d.className = 'zDot' + (on ? '' : ' off');
      if (s) s.textContent = on ? 'متصل' : 'الاتصال اتقطع — بستنى';
    }

    /* لوحة طلبات شاشة العميل بقت من السيرفر */
    window.kioskList = function () { return ZOMA.orders; };
    window.kioskWrite = function () {};
    window.renderKiosk = function () {
      var P = $('kioskPanel'), l = ZOMA.orders;
      if (!P) return;
      var c = $('kpCount'); if (c) c.textContent = l.length ? '(' + l.length + ')' : '';
      P.classList.toggle('show', l.length > 0);
      $('kpList').innerHTML = l.map(function (o) {
        return '<div class="kItem">' +
          '<div class="kTop"><span class="kno">#' + arNum(o.no) + '</span>' +
          '<span class="knm">' + (o.name ? esc(o.name) : '<span style="color:#999">بدون اسم</span>') + '</span>' +
          '<span class="ktot">' + fmt(o.total || 0) + ' ج</span></div>' +
          '<div class="kitems">' + (o.items || []).map(function (i) { return esc(i.n) + ' ×' + i.q; }).join('، ') + '</div>' +
          '<div class="kbtns"><button class="kPay" onclick="kioskPay(' + o.no + ')">💵 ادفع</button>' +
          '<button class="kNo" onclick="kioskCancel(' + o.no + ')">إلغاء</button></div></div>';
      }).join('');
    };

    window.kioskPay = function (no) {
      j('/api/pay', { no: no }).then(function (res) {
        var o = res.order;
        var sale = {
          no: o.no, t: o.t, d: today(), name: o.name || '', items: o.items || [],
          sub: o.total, disc: 0, service: 0, total: o.total, src: 'kiosk'
        };
        D.sales.push(sale);
        if (D.seq <= o.no) D.seq = o.no + 1;
        save();
        if (D.set && D.set.auto) autoCall(o.no);
        printInvoice(sale);
      }).catch(function () { alert('مفيش اتصال بالسيرفر — جرّب تاني.'); });
    };

    window.kioskCancel = function (no) {
      j('/api/cancel', { no: no }).catch(function () {});
    };

    /* «خلص» في قائمة الجاهز تمسح من السيرفر كمان */
    window.doneOrder = function (no) {
      j('/api/ready-done', { no: no }).catch(function () {});
    };

    function apply(s) {
      ZOMA.orders = s.orders || [];
      ZOMA.ready = s.ready || [];
      if (typeof D !== 'undefined') {
        D.ready = ZOMA.ready.slice(0, 12);
        if (s.seq && D.seq < s.seq) D.seq = s.seq;
        renderKiosk();
        renderReady();
      }
    }

    j('/api/state').then(apply).catch(function () {});

    function connect() {
      try {
        var es = new EventSource('/api/events');
        es.onopen = function () { setLive(true); };
        es.onmessage = function (e) {
          try { apply(JSON.parse(e.data)); setLive(true); } catch (err) {}
        };
        es.onerror = function () { setLive(false); };
      } catch (e) { setLive(false); }
    }
    connect();
    setInterval(function () { j('/api/state').then(apply).catch(function () { setLive(false); }); }, 8000);
  }

  /* ---------- شاشة العميل ---------- */
  function kiosk() {
    var badge = document.createElement('div');
    badge.id = 'zBadge';
    var st = document.createElement('style');
    st.textContent =
      '#zBadge{position:fixed;top:10px;left:12px;z-index:60;font-size:13px;font-weight:bold;padding:6px 12px;border-radius:999px;' +
      'background:#1f7a4d;color:#fff;box-shadow:0 3px 10px #0002}' +
      '#zBadge.off{background:#b4491f}';
    document.head.appendChild(st);
    document.body.appendChild(badge);

    function setBadge(on, txt) {
      badge.className = on ? '' : 'off';
      badge.textContent = txt || (on ? 'متصل بالكاشير' : 'مفيش اتصال — طلبك بيتحفظ');
    }
    setBadge(true);

    function outbox() {
      try { return JSON.parse(localStorage.getItem(OUTBOX) || '[]'); } catch (e) { return []; }
    }
    function setOutbox(l) { try { localStorage.setItem(OUTBOX, JSON.stringify(l.slice(0, 50))); } catch (e) {} }
    function lastSeq() { return Number(localStorage.getItem(LASTSEQ) || 0) || 0; }
    function setLastSeq(n) { try { localStorage.setItem(LASTSEQ, String(n)); } catch (e) {} }

    ZOMA.lastSeq = lastSeq() || 1;
    j('/api/state').then(function (s) {
      if (s && s.seq) { ZOMA.lastSeq = s.seq; setLastSeq(s.seq); }
      flush();
    }).catch(function () { setBadge(false); });

    function send(o) {
      return j('/api/order', o).then(function (res) {
        if (res && res.seq) { ZOMA.lastSeq = res.seq; setLastSeq(res.seq); }
        setBadge(true);
        return res;
      });
    }

    function flush() {
      var l = outbox();
      if (!l.length) { setBadge(true); return; }
      var o = l[0];
      send(o).then(function () {
        var rest = outbox().filter(function (x) { return x.cid !== o.cid; });
        setOutbox(rest);
        if (rest.length) flush(); else setBadge(true);
      }).catch(function () { setBadge(false); });
    }

    window.confirmOrder = function () {
      var ids = Object.keys(cart);
      if (!ids.length) return;
      var name = ($('name').value || '').trim().slice(0, 24);
      var items = ids.map(function (i) { return { n: MENU[i].n, p: MENU[i].p, q: cart[i], c: MENU[i].c }; });
      var total = items.reduce(function (a, x) { return a + x.p * x.q; }, 0);
      var pending = outbox().length;
      var prov = Math.max(1, (ZOMA.lastSeq || 1) + pending);
      var order = { cid: uid(), name: name, items: items, total: total, no: prov, t: Date.now() };

      send(order).then(function (res) {
        var o = (res && res.order) || order;
        showDone(o);
        cart = {}; renderCart();
      }).catch(function () {
        var l = outbox(); l.push(order); setOutbox(l);
        setBadge(false);
        showDone(order, true);
        cart = {}; renderCart();
      });
    };

    /* الزرار كان متوصّل بالدالة القديمة وقت التحميل — نعيد ربطه بالدالة الجديدة */
    var b = $('okBtn');
    if (b && b.parentNode) {
      var b2 = b.cloneNode(true);
      b.parentNode.replaceChild(b2, b);
      b2.addEventListener('click', function () { window.confirmOrder(); });
    }

    window.addEventListener('online', function () { setBadge(true); flush(); });
    setInterval(flush, 5000);
  }

  /* ---------- التشغيل ---------- */
  j('/api/info').then(function (info) {
    if (!info || !info.kioskUrl) return;
    ZOMA.mode = 'server';
    ZOMA.info = info;
    try { (isKiosk ? kiosk : cashier)(); } catch (e) { console.error('net.js', e); }
  }).catch(function () { /* وضع جيت هب / ملف محلي */ });
})();
