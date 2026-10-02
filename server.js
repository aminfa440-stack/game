'use strict';
// مافیا آنلاین — سرور بدون وابستگی (فقط Node 18+)
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = +process.env.PORT || 3000;
const DB = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const SP = +process.env.SPEED || 1;          // برای تست: زمان فازها را کوتاه می‌کند
const MIN = +process.env.MIN_PLAYERS || 5;   // حداقل بازیکن
let users = {}; try { users = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch {}
let st = null; const save = () => { clearTimeout(st); st = setTimeout(() => fs.writeFile(DB, JSON.stringify(users), () => {}), 300); };

const sessions = new Map(), streams = new Map(), rooms = new Map(), seen = {}, regIp = {}, lastChat = {};
const ROLES = { gf: 'پدرخوانده', mf: 'مافیا', doc: 'دکتر', det: 'کارآگاه', sn: 'تک‌تیرانداز', arm: 'زره‌پوش', cit: 'شهروند' };
const ORDER = ['gf', 'mf', 'doc', 'det', 'cit', 'sn', 'arm', 'mf'];
const isM = r => r === 'gf' || r === 'mf';
const nm = k => (users[k] ? users[k].name : '؟');
const roomOf = k => { for (const r of rooms.values()) if (r.members.includes(k)) return r; return null; };

function mkRoom(name, host) {
  let id; do id = crypto.randomBytes(2).toString('hex').toUpperCase(); while (rooms.has(id));
  const r = { id, name: name || 'اتاق ' + nm(host), host, members: [host], phase: 'lobby', day: 0, endsAt: 0, players: [], log: [], chat: [], acts: {}, res: {}, win: null, last: Date.now() };
  rooms.set(id, r); return r;
}
function chans(r, k) {
  const p = r.players.find(x => x.k === k), ph = r.phase, c = [];
  if (p && !p.alive && ph !== 'over') c.push(['dead', '👻 قبرستان']);
  else if (ph === 'lobby' || ph === 'over' || (p && p.alive && (ph === 'day' || ph === 'vote'))) c.push(['all', '🗣️ عمومی']);
  if (p && p.alive && isM(p.role) && ph === 'night') c.push(['mafia', '🔪 مافیا']);
  return c;
}
// نمای شخصی هر بازیکن: فقط چیزی که حق دیدنش را دارد
function view(k) {
  const me = { u: k, un: users[k].u, name: users[k].name }, r = roomOf(k);
  if (!r) return { me, rooms: [...rooms.values()].map(x => ({ id: x.id, name: x.name, n: x.members.length, ph: x.phase, host: nm(x.host) })) };
  const p = r.players.find(x => x.k === k), ph = r.phase, key = r.day + ph;
  const reveal = x => ph === 'over' || !x.alive || x.k === k || (p && isM(p.role) && isM(x.role));
  const pl = ph === 'lobby' ? r.members.map(m => ({ u: m, name: nm(m) }))
    : r.players.map(x => ({ u: x.k, name: nm(x.k), alive: x.alive, away: !r.members.includes(x.k), role: reveal(x) ? x.role : null }));
  const vis = m => m.ch === 'all' || ph === 'over' || (m.ch === 'mafia' && p && isM(p.role)) || (m.ch === 'dead' && p && !p.alive);
  let votes = null, picks = null;
  const A = x => { const a = r.acts[x.k]; return a && a.key === key ? a.t : null; };
  if (ph === 'vote') { votes = {}; r.players.forEach(x => { const t = A(x); if (x.alive && t && t !== 'skip') (votes[t] = votes[t] || []).push(nm(x.k)); }); }
  if (ph === 'night' && p && p.alive && isM(p.role)) { picks = {}; r.players.forEach(x => { const t = A(x); if (x.alive && isM(x.role) && t && t !== 'skip') picks[nm(x.k)] = nm(t); }); }
  return { me, room: {
    id: r.id, name: r.name, host: r.host, phase: ph, day: r.day, ms: Math.max(0, r.endsAt - Date.now()), players: pl, win: r.win,
    you: p ? { role: p.role, alive: p.alive, shot: !!p.shot, res: r.res[k] || [], act: A(p) } : null,
    chans: chans(r, k), canStart: r.host === k && ph === 'lobby' && r.members.length >= MIN,
    spectators: ph === 'lobby' ? 0 : r.members.filter(m => !r.players.some(x => x.k === m)).length,
    ready: ph === 'day' ? r.players.filter(x => x.alive && A(x)).length : 0, votes, picks,
    log: r.log.slice(-40), chat: r.chat.filter(vis).slice(-100).map(m => ({ t: m.t, name: nm(m.k), me: m.k === k, ch: m.ch, txt: m.txt }))
  } };
}
let pt = null;
function push() {
  if (pt) return;
  pt = setTimeout(() => { pt = null;
    for (const [k, set] of streams) if (set.size && users[k]) { let d; try { d = 'data: ' + JSON.stringify(view(k)) + '\n\n'; } catch (e) { continue; } set.forEach(res => res.write(d)); }
  }, 40);
}

/* ---------- منطق بازی ---------- */
const winner = P => { const a = P.filter(p => p.alive), m = a.filter(p => isM(p.role)).length;
  return !m ? '🏙️ شهروندان پیروز شدند!' : m >= a.length - m ? '🔪 مافیا پیروز شد!' : null; };
function startGame(r) {
  const ids = r.members.slice(0, 8), rl = ORDER.slice(0, ids.length);
  for (let i = rl.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rl[i], rl[j]] = [rl[j], rl[i]]; }
  r.players = ids.map((k, i) => ({ k, role: rl[i], alive: true }));
  Object.assign(r, { phase: 'night', day: 1, endsAt: Date.now() + 45000 * SP, acts: {}, res: {}, win: null, chat: [], log: [{ t: Date.now(), s: '🎬 بازی شروع شد! نقش‌ها پخش شد؛ شب اول...' }] });
}
function advance(r) {
  const now = Date.now(), P = r.players, f = k => P.find(p => p.k === k), key = r.day + r.phase;
  const g = k => { const a = r.acts[k]; return a && a.key === key ? a.t : null; };
  const S = s => r.log.push({ t: Date.now(), s });
  if (r.phase === 'day') { r.phase = 'vote'; r.endsAt = now + 40000 * SP; S('🗳️ وقت رأی‌گیری است!'); return; }
  if (r.phase === 'night') {
    const al = P.filter(p => p.alive), mf = al.filter(p => isM(p.role)), gf = mf.find(p => p.role === 'gf');
    let tg = gf && g(gf.k) && g(gf.k) !== 'skip' ? g(gf.k) : null;
    if (!tg) { const c = {}; mf.forEach(m => { const x = g(m.k); if (x && x !== 'skip') c[x] = (c[x] || 0) + 1; }); tg = Object.keys(c).sort((a, b) => c[b] - c[a])[0] || null; }
    const dc = al.find(p => p.role === 'doc'), sa = dc && g(dc.k), dead = new Set();
    S('🌅 صبح شد...');
    if (tg && f(tg)) { const v = f(tg);
      if (sa === tg) S('🔫 مافیا شلیک کرد اما دکتر به‌موقع رسید و جان یک نفر را نجات داد!');
      else if (v.role === 'arm' && !v.armor) { v.armor = 1; S('🔫 مافیا شلیک کرد اما هدف زره‌پوش بود و زنده ماند!'); }
      else dead.add(v.k);
    } else S('🤫 مافیا امشب شلیک نکرد.');
    const sn = al.find(p => p.role === 'sn' && !p.shot), st2 = sn && g(sn.k);
    if (sn && st2 && st2 !== 'skip' && f(st2)) { sn.shot = 1; const v = f(st2);
      if (sa === st2) S('🎯 تک‌تیرانداز شلیک کرد ولی دکتر هدف را نجات داد.');
      else if (isM(v.role)) { dead.add(v.k); S('🎯 تک‌تیرانداز یک مافیا را نشانه رفت!'); }
      else { dead.add(sn.k); S('🎯 تک‌تیرانداز یک بی‌گناه را زد و تقاصش را پس داد!'); } }
    const dt = al.find(p => p.role === 'det'), dq = dt && g(dt.k);
    if (dt && dq && dq !== 'skip' && f(dq)) (r.res[dt.k] = r.res[dt.k] || []).push('شب ' + r.day + ': ' + nm(dq) + ' ← ' + (f(dq).role === 'mf' ? 'مافیا 🔪' : 'شهروند (بی‌گناه) 🙂'));
    dead.forEach(k => { const v = f(k); v.alive = false; S('☠️ ' + nm(k) + ' کشته شد؛ او «' + ROLES[v.role] + '» بود.'); });
    if (!dead.size) S('😮‍💨 امشب کسی از دنیا نرفت.');
    const w = winner(P);
    if (w) { S(w); r.phase = 'over'; r.win = w; r.endsAt = 0; } else { r.phase = 'day'; r.endsAt = now + 75000 * SP; }
    return;
  }
  const c = {};
  P.forEach(p => { const t = g(p.k); if (p.alive && t && t !== 'skip' && f(t)) c[t] = (c[t] || 0) + 1; });
  const top = Object.keys(c).sort((a, b) => c[b] - c[a]);
  if (top.length && (top.length === 1 || c[top[0]] > c[top[1]])) { const v = f(top[0]); v.alive = false; S('⚖️ با ' + c[top[0]] + ' رأی، ' + nm(v.k) + ' اعدام شد؛ او «' + ROLES[v.role] + '» بود.'); }
  else S('⚖️ رأی‌ها به نتیجه نرسید؛ کسی اعدام نشد.');
  const w = winner(P);
  if (w) { S(w); r.phase = 'over'; r.win = w; r.endsAt = 0; }
  else { S('🌙 شب می‌شود...'); r.phase = 'night'; r.day++; r.endsAt = now + 45000 * SP; }
}
function tickRoom(r) {
  const ph = r.phase; if (ph !== 'night' && ph !== 'day' && ph !== 'vote') return false;
  const key = r.day + ph, need = r.players.filter(x => x.alive && r.members.includes(x.k));
  if (Date.now() >= r.endsAt || (need.length && need.every(x => r.acts[x.k] && r.acts[x.k].key === key))) { advance(r); return true; }
  return false;
}
function leave(r, k) {
  r.members = r.members.filter(m => m !== k);
  if (r.host === k) r.host = r.members[0] || r.host;
  if (!r.members.length && r.phase !== 'night' && r.phase !== 'day' && r.phase !== 'vote') rooms.delete(r.id);
}
setInterval(() => {
  let ch = false;
  for (const r of [...rooms.values()]) {
    if (tickRoom(r)) ch = true;
    if (r.phase === 'lobby' || r.phase === 'over') for (const k of [...r.members]) {
      const on = streams.get(k); if ((!on || !on.size) && Date.now() - (seen[k] || 0) > 90000) { leave(r, k); ch = true; } }
    if (!r.members.length && Date.now() - r.last > 600000) { rooms.delete(r.id); ch = true; }
    if (r.members.length) r.last = Date.now();
  }
  if (ch) push();
}, 1000);

/* ---------- عملیات کاربران ---------- */
function doAction(k, b) {
  let r = roomOf(k);
  switch (b.a) {
    case 'rename': { const n = String(b.name || '').replace(/\s+/g, ' ').trim().slice(0, 14); if (!n) return 'نام نمایشی خالی است'; users[k].name = n; save(); return; }
    case 'create': if (r) return 'اول از اتاق فعلی خارج شو'; mkRoom(String(b.name || '').trim().slice(0, 20), k); return;
    case 'join': {
      if (r) return 'اول از اتاق فعلی خارج شو';
      const t = rooms.get(String(b.id || '').toUpperCase()); if (!t) return 'اتاق پیدا نشد';
      const inGame = ['night', 'day', 'vote'].includes(t.phase), isP = t.players.some(x => x.k === k);
      if (!inGame && t.members.length >= 8) return 'اتاق پر است';
      if (inGame && !isP && t.members.length >= 40) return 'اتاق پر است';
      t.members.push(k); return;
    }
    case 'leave': if (r) leave(r, k); return;
  }
  if (!r) return 'در هیچ اتاقی نیستی';
  const p = r.players.find(x => x.k === k), ph = r.phase;
  switch (b.a) {
    case 'start': if (r.host !== k || ph !== 'lobby') return 'فقط میزبان در لابی'; if (r.members.length < MIN) return 'حداقل ' + MIN + ' نفر لازم است'; startGame(r); return;
    case 'new': if (r.host !== k || ph !== 'over') return 'امکان‌پذیر نیست';
      r.members.slice(8).forEach(m => leave(r, m)); Object.assign(r, { phase: 'lobby', players: [], day: 0, endsAt: 0, acts: {}, res: {}, win: null, log: [], chat: [] }); return;
    case 'kick': if (r.host !== k || ph !== 'lobby' || b.u === k) return 'امکان‌پذیر نیست'; r.members = r.members.filter(m => m !== b.u); return;
    case 'chat': {
      const txt = String(b.txt || '').trim().slice(0, 200); if (!txt) return;
      if (!chans(r, k).some(c => c[0] === b.ch)) return 'الان اجازه‌ی این چت را نداری';
      if (Date.now() - (lastChat[k] || 0) < 400) return; lastChat[k] = Date.now();
      r.chat.push({ t: Date.now(), k, ch: b.ch, txt }); if (r.chat.length > 200) r.chat.shift(); return;
    }
    case 'act': {
      if (!['night', 'day', 'vote'].includes(ph) || !p || !p.alive) return 'الان نمی‌توانی';
      const t = b.t, al = x => r.players.some(y => y.k === x && y.alive); let ok;
      if (ph === 'day') ok = t === 'ready';
      else if (ph === 'vote') ok = t === 'skip' || (al(t) && t !== k);
      else if (p.role === 'cit' || p.role === 'arm') ok = t === 'skip';
      else if (p.role === 'doc') ok = al(t);
      else if (p.role === 'sn') ok = t === 'skip' || (!p.shot && al(t) && t !== k);
      else ok = al(t) && t !== k && !(isM(p.role) && isM(r.players.find(y => y.k === t).role));
      if (!ok) return 'انتخاب نامعتبر'; r.acts[k] = { key: r.day + ph, t }; tickRoom(r); return;
    }
  }
  return 'دستور نامعتبر';
}

/* ---------- HTTP ---------- */
const J = (res, c, o) => { res.writeHead(c, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); };
const readBody = req => new Promise((ok, no) => { let s = ''; req.on('data', d => { s += d; if (s.length > 4096) { no(new Error('big')); req.destroy(); } }); req.on('end', () => { try { ok(JSON.parse(s || '{}')); } catch (e) { no(e); } }); });
const NAME = /^[\w\u0600-\u06FF]{3,16}$/;
const token = k => { const t = crypto.randomBytes(16).toString('hex'); sessions.set(t, k); return t; };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && url.pathname === '/api/stream') {
      const k = sessions.get(url.searchParams.get('t'));
      if (!k || !users[k]) { res.writeHead(401); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 2000\n\n');
      if (!streams.has(k)) streams.set(k, new Set());
      streams.get(k).add(res); res.write('data: ' + JSON.stringify(view(k)) + '\n\n');
      const hb = setInterval(() => res.write(':\n\n'), 20000);
      req.on('close', () => { clearInterval(hb); streams.get(k).delete(res); seen[k] = Date.now(); });
      return;
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const b = await readBody(req), u = String(b.u || '').trim(), k = u.toLowerCase();
      if (url.pathname === '/api/register' || url.pathname === '/api/login') {
        if (!NAME.test(u)) return J(res, 400, { err: 'نام کاربری باید ۳ تا ۱۶ حرف، عدد یا _ باشد.' });
        if (url.pathname === '/api/register') {
          const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0], now = Date.now();
          regIp[ip] = (regIp[ip] || []).filter(t => now - t < 36e5); if (regIp[ip].length >= 15) return J(res, 429, { err: 'تعداد ثبت‌نام زیاد است؛ بعداً تلاش کن.' });
          if (users[k]) return J(res, 409, { err: 'این نام کاربری قبلاً گرفته شده.' });
          users[k] = { u, name: u, t: now }; regIp[ip].push(now); save();
        } else if (!users[k]) return J(res, 404, { err: 'چنین نام کاربری‌ای وجود ندارد.' });
        seen[k] = Date.now(); return J(res, 200, { token: token(k) });
      }
      if (url.pathname === '/api/do') {
        const me = sessions.get(b.tk); if (!me || !users[me]) return J(res, 401, { err: 'نشست نامعتبر' });
        const e = doAction(me, b); push(); return J(res, e ? 400 : 200, { err: e || null });
      }
      return J(res, 404, { err: 'not found' });
    }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
    }
    res.writeHead(404); res.end('not found');
  } catch (e) { if (!res.headersSent) J(res, 400, { err: 'bad request' }); else res.end(); }
}).listen(PORT, () => console.log('Mafia server on :' + PORT));
