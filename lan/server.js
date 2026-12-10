'use strict';
/* كافيه زوما — سيرفر محلي للشاشتين (كاشير + شاشة العميل)
   Node فقط، بدون أي مكتبة خارجية. */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data.json');

let state = { seq: 1, orders: [], ready: [], sales: [] };
try {
  const raw = fs.readFileSync(DATA, 'utf8');
  const d = JSON.parse(raw);
  if (d && typeof d === 'object') state = Object.assign(state, d);
} catch (e) { /* أول تشغيل */ }

function save() {
  try {
    fs.writeFileSync(DATA + '.tmp', JSON.stringify(state));
    fs.renameSync(DATA + '.tmp', DATA);
  } catch (e) { console.error('حفظ: ' + e.message); }
}

function lanIP() {
  const nets = os.networkInterfaces();
  const all = [];
  for (const name of Object.keys(nets)) {
    for (const n of nets[name] || []) {
      if (n.family === 'IPv4' && !n.internal) all.push({ name: name, address: n.address });
    }
  }
  const wifi = all.find(function (c) { return /wi-?fi|wlan|wireless/i.test(c.name); });
  const pick = wifi || all[0];
  return pick ? pick.address : '127.0.0.1';
}

const IP = lanIP();
const KIOSK_URL = 'http://' + IP + ':' + PORT + '/kiosk';

const clients = new Set();

function broadcast() {
  const payload = 'data: ' + JSON.stringify({
    seq: state.seq,
    orders: state.orders,
    ready: state.ready
  }) + '\n\n';
  for (const res of clients) {
    try { res.write(payload); } catch (e) { clients.delete(res); }
  }
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.webmanifest': 'application/manifest+json'
};

function send(res, code, body, type) {
  res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function json(res, code, obj) { send(res, code, JSON.stringify(obj)); }

function readBody(req, cb) {
  let data = '';
  req.on('data', function (c) {
    data += c;
    if (data.length > 2 * 1024 * 1024) req.destroy();
  });
  req.on('end', function () {
    try { cb(null, data ? JSON.parse(data) : {}); }
    catch (e) { cb(e); }
  });
  req.on('error', function (e) { cb(e); });
}

function staticFile(res, rel) {
  const file = path.join(PUB, rel);
  if (file.indexOf(PUB) !== 0) return json(res, 403, { error: 'forbidden' });
  fs.readFile(file, function (err, buf) {
    if (err) return send(res, 404, 'مش موجود', 'text/plain; charset=utf-8');
    const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(buf);
  });
}

const server = http.createServer(function (req, res) {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;

  /* ---------- واجهة البيانات ---------- */
  if (p === '/api/info') {
    return json(res, 200, {
      ip: IP, port: PORT, kioskUrl: KIOSK_URL,
      device: os.hostname(), ready: state.ready.length, pending: state.orders.length
    });
  }

  if (p === '/api/state') {
    return json(res, 200, { seq: state.seq, orders: state.orders, ready: state.ready, ip: IP, port: PORT, kioskUrl: KIOSK_URL });
  }

  if (p === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });
    res.write('retry: 1500\n\n');
    res.write('data: ' + JSON.stringify({ seq: state.seq, orders: state.orders, ready: state.ready }) + '\n\n');
    clients.add(res);
    const ping = setInterval(function () { try { res.write(': ping\n\n'); } catch (e) {} }, 20000);
    req.on('close', function () { clearInterval(ping); clients.delete(res); });
    return;
  }

  /* ---------- طلب جديد من شاشة العميل ---------- */
  if (p === '/api/order' && req.method === 'POST') {
    return readBody(req, function (err, body) {
      if (err) return json(res, 400, { error: 'bad json' });
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) return json(res, 400, { error: 'no items' });
      const cid = String(body.cid || '');
      if (cid) {
        const dup = state.orders.concat(state.sales).find(function (o) { return o.cid === cid; });
        if (dup) return json(res, 200, { order: dup, seq: state.seq, duplicate: true });
      }
      const wanted = Number(body.no) || 0;
      const used = state.orders.some(function (o) { return o.no === wanted; }) ||
                   state.sales.some(function (o) { return o.no === wanted; }) ||
                   state.ready.some(function (o) { return o.no === wanted; });
      let no;
      if (wanted > 0 && !used) { no = wanted; if (state.seq <= no) state.seq = no + 1; }
      else { no = state.seq++; }
      const order = {
        no: no,
        cid: cid,
        t: Date.now(),
        name: String(body.name || '').slice(0, 24),
        items: items.map(function (i) {
          return { n: String(i.n || ''), p: Number(i.p) || 0, q: Number(i.q) || 1, c: String(i.c || '') };
        }),
        total: items.reduce(function (a, i) { return a + (Number(i.p) || 0) * (Number(i.q) || 0); }, 0),
        src: 'kiosk'
      };
      state.orders.unshift(order);
      save();
      broadcast();
      json(res, 200, { order: order, seq: state.seq });
    });
  }

  /* ---------- دفع / إلغاء / خلص / نادي ---------- */
  if (p === '/api/pay' && req.method === 'POST') {
    return readBody(req, function (err, body) {
      if (err) return json(res, 400, { error: 'bad json' });
      const no = Number(body.no);
      const i = state.orders.findIndex(function (o) { return o.no === no; });
      if (i < 0) return json(res, 404, { error: 'not found' });
      const o = state.orders.splice(i, 1)[0];
      o.paidAt = Date.now();
      state.sales.push(o);
      state.ready.unshift({ no: o.no, name: o.name, t: o.t, cid: o.cid || '' });
      state.ready = state.ready.slice(0, 20);
      save();
      broadcast();
      json(res, 200, { order: o, ready: state.ready });
    });
  }

  if (p === '/api/cancel' && req.method === 'POST') {
    return readBody(req, function (err, body) {
      if (err) return json(res, 400, { error: 'bad json' });
      const no = Number(body.no);
      state.orders = state.orders.filter(function (o) { return o.no !== no; });
      save();
      broadcast();
      json(res, 200, { ok: true });
    });
  }

  if (p === '/api/ready-done' && req.method === 'POST') {
    return readBody(req, function (err, body) {
      if (err) return json(res, 400, { error: 'bad json' });
      const no = Number(body.no);
      state.ready = state.ready.filter(function (o) { return o.no !== no; });
      save();
      broadcast();
      json(res, 200, { ok: true, ready: state.ready });
    });
  }

  /* ---------- الصفحات ---------- */
  if (p === '/' || p === '/index.html') return staticFile(res, 'index.html');
  if (p === '/kiosk' || p === '/kiosk/' || p === '/kiosk.html') return staticFile(res, 'kiosk.html');
  if (p === '/net.js') return staticFile(res, 'net.js');
  if (p.indexOf('/bank/') === 0 || p === '/announcer.js' || p === '/manifest.json' || p === '/icon.svg') {
    return staticFile(res, p.slice(1));
  }
  return staticFile(res, p.slice(1));
});

server.on('error', function (e) {
  if (e.code === 'EADDRINUSE') {
    console.error('\nالبورت ' + PORT + ' مشغول. اقفل البرنامج التاني أو غيّر البورت.\n');
  } else {
    console.error(e.message);
  }
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', function () {
  const line = '='.repeat(46);
  console.log('\n' + line);
  console.log('  كافيه زوما — الشاشتين شغالين');
  console.log(line);
  console.log('  الكاشير على الجهاز ده:  http://127.0.0.1:' + PORT + '/');
  console.log('  شاشة العميل (التابلت):  ' + KIOSK_URL);
  console.log(line);
  console.log('  التابلت لازم يكون على نفس الواي فاي.');
  console.log('  لو الشبكة قطعت، الطلبات بتتحفظ وتوصل لما ترجع.');
  console.log(line + '\n');
});
