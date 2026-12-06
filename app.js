'use strict';
/* JimboxGames: hub de minijuegos. El navegador del master es el anfitrión (PeerJS, P2P). */
const PREFIX = 'jimboxgames-v1-';
const qs = new URLSearchParams(location.search);
const PEER_OPTS = (() => {
  const ps = qs.get('ps'); // solo para pruebas locales: ?ps=host:puerto
  if (!ps) return { debug: 0 };
  const [host, port] = ps.split(':');
  return { host, port: +port || 9000, path: '/', secure: false, debug: 0 };
})();
const $ = s => document.querySelector(s);
const app = $('#app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rid = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pick = a => a[Math.random() * a.length | 0];
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9ñ ]/g, '').replace(/\s+/g, ' ').trim();
const myId = localStorage.mf_pid || (localStorage.mf_pid = rid(10));

const L = { role: null, name: localStorage.mf_name || '', step: 'home', code: (qs.get('sala') || '').toUpperCase(), err: '' };
if (L.code) L.role = 'player', L.step = 'name';
const AUTO_JOIN = L.code && L.name && sessionStorage.mf_join === L.code;

function toast(t) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = t; document.body.appendChild(d); setTimeout(() => d.remove(), 2200); }

/* ====================== JUEGOS (lógica del anfitrión) ====================== */
const GAMES = {
  impostor: {
    name: 'IMPOSTOR', em: '🕵️', min: 3, desc: 'Escribes una frase para el impostor y otra para el resto. Todos dicen una palabra y al final votan.',
    start(H) { H.st.d = { i: 0 }; this.setup(H); },
    setup(H) {
      H.clearTimer(); H.x.votes = {}; H.x.imp = null;
      Object.assign(H.st.d, { order: [], voted: 0, res: null, imp: null, caught: null, impText: null, partText: null });
      H.st.phase = 'setup'; L.ms = { step: 'texts', imp: '', part: '', who: 'rand' }; L.showImp = false; H.sync();
    },
    next(H) { this.setup(H); },
    launch(H, impText, partText, who) {
      const ids = H.online().map(p => p.id); if (ids.length < this.min) return toast(`Se necesitan al menos ${this.min} jugadores conectados`);
      const imp = who !== 'rand' && ids.includes(who) ? who : pick(ids);
      Object.assign(H.x, { imp, impText, partText, votes: {} });
      const d = H.st.d; d.i++; d.order = shuffle(ids); d.voted = 0; d.res = null;
      H.st.phase = 'play'; L.showImp = false; H.sync();
    },
    toVote(H) { H.st.phase = 'vote'; H.st.d.voted = 0; H.x.votes = {}; H.sync(); },
    act(H, pid, a) {
      if (H.st.phase !== 'vote' || a.a !== 'vote' || !H.player(a.v) || a.v === pid) return;
      H.x.votes[pid] = a.v; H.st.d.voted = Object.keys(H.x.votes).length;
      if (H.st.d.voted >= H.online().length) this.reveal(H); else H.sync();
    },
    reveal(H) {
      H.clearTimer(); const d = H.st.d, c = {};
      for (const v of Object.values(H.x.votes)) c[v] = (c[v] || 0) + 1;
      const sorted = Object.entries(c).sort((a, b) => b[1] - a[1]);
      const caught = sorted.length > 0 && sorted[0][0] === H.x.imp && (sorted.length < 2 || sorted[1][1] < sorted[0][1]);
      if (caught) { for (const p of H.st.players) if (p.id !== H.x.imp && H.x.votes[p.id] === H.x.imp) H.add(p.id, 1); }
      else H.add(H.x.imp, 3);
      Object.assign(d, { res: sorted.map(([id, n]) => ({ id, n })), imp: H.x.imp, caught, impText: H.x.impText, partText: H.x.partText });
      H.st.phase = 'reveal'; H.sync();
    },
    priv(H, pid) {
      if (!H.x.imp) return {};
      return { text: pid === H.x.imp ? H.x.impText : H.x.partText, vote: H.x.votes?.[pid] || null };
    }
  },

  evita: {
    name: 'EVITA LA PALABRA', em: '🚫', min: 2, desc: 'Escribes una palabra secreta de una categoría. Quien escriba la misma queda fuera. Gana el último en pie.',
    start(H) { H.st.d = { round: 0, alive: H.online().map(p => p.id), winner: null }; H.st.players.forEach(p => H.add(p.id, 0)); this.setup(H); },
    setup(H) {
      const d = H.st.d; H.clearTimer();
      d.alive = d.alive.filter(id => H.player(id));
      Object.assign(d, { cat: null, locked: [], res: null, word: null, allOut: false });
      H.x.word = null; H.x.ans = {}; H.x.elim = {};
      L.ev = { cat: L.ev?.cat || '', word: '' };
      H.st.phase = 'setup'; H.sync();
    },
    next(H) { this.setup(H); },
    lockMaster(H, cat, word) {
      const d = H.st.d; d.round++; d.cat = cat; H.x.word = word; H.x.ans = {}; H.x.elim = {}; d.locked = [];
      H.st.phase = 'write'; H.sync();
    },
    act(H, pid, a) {
      const d = H.st.d;
      if (H.st.phase !== 'write' || a.a !== 'evword' || !d.alive.includes(pid) || H.x.ans[pid]) return;
      const w = String(a.v || '').trim().slice(0, 40); if (!w) return;
      H.x.ans[pid] = w; d.locked = Object.keys(H.x.ans); H.sync();
    },
    toggle(H, pid) { H.x.elim[pid] = !H.x.elim[pid]; render(); },
    confirm(H) {
      const d = H.st.d;
      const res = d.alive.map(id => ({ id, w: H.x.ans[id] || null, out: !!H.x.elim[id] }));
      const stay = res.filter(r => !r.out).map(r => r.id);
      d.allOut = stay.length === 0;
      if (!d.allOut) { d.alive = stay; } else res.forEach(r => r.out = false);
      d.alive.forEach(id => H.add(id, 1));
      d.res = res; d.word = H.x.word; H.st.phase = 'reveal';
      if (d.alive.length === 1) { d.winner = d.alive[0]; H.add(d.winner, 3); }
      H.sync();
    },
    reveal(H) { this.confirm(H); },
    priv(H, pid) { const d = H.st.d; return { alive: d.alive?.includes(pid), myWord: H.x.ans?.[pid] || null }; }
  }
};
const SOON = ['Juego 3', 'Juego 4'];

/* ====================== ANFITRIÓN (master) ====================== */
let H = null;
function makeCode() { return Array.from(crypto.getRandomValues(new Uint8Array(4)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[b % 24]).join(''); }

function hostRoom(code, restored) {
  L.code = code; L.step = 'connecting'; render();
  const peer = new Peer(PREFIX + code, PEER_OPTS);
  H = {
    peer, conns: new Map(), x: {}, t: null,
    st: restored || { code, players: [], scores: {}, game: null, phase: 'lobby', d: {}, endsAt: 0 },
    online() { return this.st.players.filter(p => p.on); },
    player(id) { return this.st.players.find(p => p.id === id); },
    add(id, n) { this.st.scores[id] = (this.st.scores[id] || 0) + n; },
    timer(sec, cb) { this.clearTimer(); this.st.endsAt = Date.now() + sec * 1000; this.t = setTimeout(cb, sec * 1000); this.sync(); },
    clearTimer() { clearTimeout(this.t); this.t = null; this.st.endsAt = 0; },
    G() { return GAMES[this.st.game]; },
    final() { this.clearTimer(); this.st.phase = 'final'; this.sync(); },
    sync() {
      const rem = this.st.endsAt ? this.st.endsAt - Date.now() : 0;
      for (const [pid, c] of this.conns) if (c.open) try { c.send({ t: 'st', st: this.st, me: this.st.game && this.G().priv(this, pid), rem }); } catch (e) { }
      try { sessionStorage.mf_host = JSON.stringify({ st: { ...this.st, phase: 'lobby', game: null, d: {}, endsAt: 0 }, at: Date.now() }); } catch (e) { }
      render();
    },
    broadcastRaw(msg, except) { for (const [pid, c] of this.conns) if (pid !== except && c.open) try { c.send(msg); } catch (e) { } },
    draw: { seg: s => cv.seg(s), clear: () => cv.clear() }
  };
  H.st.players.forEach(p => p.on = false);
  peer.on('open', () => { L.step = 'room'; H.sync(); });
  peer.on('error', e => {
    if (e.type === 'unavailable-id') { peer.destroy(); return hostRoom(restored ? code : makeCode(), restored); }
    if (e.type === 'peer-unavailable') return;
    console.warn(e); if (L.step === 'connecting') { L.err = 'No se pudo crear la sala. Revisa tu conexión e intenta de nuevo.'; L.step = 'name'; render(); }
  });
  peer.on('disconnected', () => { setTimeout(() => { if (!peer.destroyed) peer.reconnect(); }, 1500); });
  peer.on('connection', conn => {
    conn.on('data', m => hostMsg(conn, m));
    conn.on('close', () => {
      const pid = conn.pid; if (!pid || H.conns.get(pid) !== conn) return;
      H.conns.delete(pid); const p = H.player(pid); if (p) { p.on = false; H.sync(); }
    });
  });
}

function hostMsg(conn, m) {
  if (!m || typeof m !== 'object') return;
  if (m.t === 'hello') {
    const id = String(m.id).slice(0, 20), name = String(m.name || 'Jugador').trim().slice(0, 18) || 'Jugador';
    if (H.x.kicked?.includes(id)) { conn.send({ t: 'kicked' }); return; }
    const old = H.conns.get(id); if (old && old !== conn) try { old.close(); } catch (e) { }
    conn.pid = id; H.conns.set(id, conn);
    let p = H.player(id);
    if (!p) { p = { id, name, on: true }; H.st.players.push(p); } else { p.on = true; p.name = name; }
    if (H.st.game === 'dibuja' && H.x.strokes) conn.send({ t: 'strokes', all: H.x.strokes || [] });
    H.sync(); return;
  }
  if (m.t === 'act' && conn.pid && H.st.game) H.G().act(H, conn.pid, m);
}

const M = { // acciones del master
  play(g) {
    const G = GAMES[g]; if (H.online().length < G.min) return toast(`Se necesitan al menos ${G.min} jugadores conectados`);
    H.st.game = g; H.st.scores = {}; H.x = { kicked: H.x.kicked }; G.start(H); H.sync();
  },
  next() { H.G().next(H); H.sync(); },
  reveal() { H.G().reveal(H); },
  toVote() { GAMES.impostor.toVote(H); },
  impGo() { const ms = L.ms; GAMES.impostor.launch(H, ms.imp, ms.part, ms.who); },
  lobby() { H.clearTimer(); H.st.game = null; H.st.phase = 'lobby'; H.st.d = {}; H.sync(); },
  again() { M.play(H.st.game); },
  kick(id) { H.x.kicked = [...(H.x.kicked || []), id]; const c = H.conns.get(id); if (c) { try { c.send({ t: 'kicked' }); } catch (e) { } setTimeout(() => c.close(), 300); H.conns.delete(id); } H.st.players = H.st.players.filter(p => p.id !== id); H.sync(); }
};

/* ====================== CLIENTE (jugador) ====================== */
let C = null;
function joinRoom() {
  L.step = 'connecting'; L.err = ''; render();
  if (C?.peer && !C.peer.destroyed) C.peer.destroy();
  C = { peer: new Peer(PEER_OPTS), conn: null, st: null, me: null, endsAt: 0, tries: 0, alive: true };
  const peer = C.peer;
  peer.on('open', () => connectHost());
  peer.on('error', e => {
    if (e.type === 'peer-unavailable') {
      if (C.st) return retry();
      L.err = `No encontramos la sala ${L.code}. Revisa el código o pídele al master que la abra.`; L.step = 'name'; render(); return;
    }
    console.warn(e); retry();
  });
  peer.on('disconnected', () => { if (C.alive) setTimeout(() => !peer.destroyed && peer.reconnect(), 1500); });
}
function connectHost() {
  const conn = C.peer.connect(PREFIX + L.code, { reliable: true });
  C.conn = conn;
  conn.on('open', () => { C.tries = 0; conn.send({ t: 'hello', id: myId, name: L.name }); });
  conn.on('data', clientMsg);
  conn.on('close', () => { if (C.conn === conn) retry(); });
}
function retry() {
  if (!C.alive) return;
  if (++C.tries > 15) { L.err = 'Se perdió la conexión con la sala.'; L.step = 'name'; C.alive = false; render(); return; }
  L.reconnecting = true; render();
  setTimeout(() => { if (C.alive && !C.peer.destroyed && C.peer.open) connectHost(); else if (C.alive) joinRoom(); }, 2000);
}
function clientMsg(m) {
  if (m.t === 'st') {
    const prevKey = roundKey(C.st);
    sessionStorage.mf_join = L.code; C.st = m.st; C.me = m.me; C.endsAt = m.rem ? Date.now() + m.rem : 0; L.step = 'room'; L.reconnecting = false;
    if (roundKey(C.st) !== prevKey) { cv.reset(); L.peek = false; }
    render();
  } else if (m.t === 'seg') cv.seg(m.s);
  else if (m.t === 'clear') cv.clear();
  else if (m.t === 'strokes') { cv.clear(); m.all.forEach(s => cv.seg(s)); }
  else if (m.t === 'kicked') { sessionStorage.removeItem('mf_join'); C.alive = false; C.peer.destroy(); L.err = 'El master te sacó de la sala.'; L.step = 'name'; L.code = ''; render(); }
}
const send = a => { try { C.conn?.open && C.conn.send({ t: 'act', ...a }); } catch (e) { } };
const roundKey = st => st ? `${st.game}|${st.d?.i}|${st.d?.drawer}` : '';

/* ====================== LIENZO (dibujo) ====================== */
const COLORS = ['#111111', '#e2455c', '#2f7fe0', '#2aa865', '#e0a21a', '#8a4dff', '#8b5a2b', '#ffffff'];
const cv = {
  el: null, ctx: null, color: '#111111', size: 6, last: null, strokes: [],
  ensure() {
    if (this.el) return this.el;
    const c = document.createElement('canvas'); c.width = 800; c.height = 600; this.el = c; this.ctx = c.getContext('2d');
    this.ctx.lineCap = 'round'; this.ctx.lineJoin = 'round';
    const pos = e => { const r = c.getBoundingClientRect(); return [Math.round((e.clientX - r.left) / r.width * 1000) / 1000, Math.round((e.clientY - r.top) / r.height * 1000) / 1000]; };
    c.addEventListener('pointerdown', e => { if (!this.canDraw()) return; c.setPointerCapture(e.pointerId); this.last = pos(e); this.emit([...this.last, ...this.last]); });
    c.addEventListener('pointermove', e => { if (!this.last || !this.canDraw()) return; const p = pos(e); this.emit([...this.last, ...p]); this.last = p; });
    const up = () => { this.last = null; }; c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    return c;
  },
  canDraw() { return L.role === 'player' && C?.me?.drawer && C.st?.phase === 'draw'; },
  emit(xy) { const s = [...xy, this.color, this.size]; this.seg(s); send({ a: 'seg', s }); },
  seg(s) {
    this.ensure(); const [x0, y0, x1, y1, col, size] = s, ctx = this.ctx;
    ctx.strokeStyle = col; ctx.lineWidth = size * (col === '#ffffff' ? 4 : 1);
    ctx.beginPath(); ctx.moveTo(x0 * 800, y0 * 600); ctx.lineTo(x1 * 800 + 0.01, y1 * 600); ctx.stroke();
  },
  clear() { this.ensure(); this.ctx.fillStyle = '#fff'; this.ctx.fillRect(0, 0, 800, 600); },
  reset() { this.clear(); this.color = '#111111'; this.size = 6; }
};

/* ====================== VISTAS ====================== */
const name = (st, id) => esc(st.players.find(p => p.id === id)?.name || '¿?');
const timerHtml = () => `<span class="timer" data-timer>--</span>`;
const ranking = st => {
  const rows = st.players.map(p => ({ n: p.name, s: st.scores[p.id] || 0 })).sort((a, b) => b.s - a.s);
  return `<div class="rank">${rows.map((r, i) => `<div><span>${i === 0 ? '👑 ' : (i + 1) + '. '}${esc(r.n)}</span><span>${r.s}</span></div>`).join('')}</div>`;
};
function topBar(right) {
  const g = (H || C)?.st?.game;
  return `<div class="top"><div class="brand">🎉 JimboxGames${g ? ` <span class="hide-sm">· ${GAMES[g].em} ${esc(GAMES[g].name)}</span>` : ''}</div><div class="row">${right || ''}</div></div>`;
}

function vHome() {
  const saved = (() => { try { const s = JSON.parse(sessionStorage.mf_host || 'null'); return s && Date.now() - s.at < 3 * 3600e3 ? s : null; } catch (e) { return null; } })();
  return `<div class="home">
    <div class="center"><div style="font-size:64px">🎉</div><h1>JimboxGames</h1><p class="mu">Minijuegos para jugar juntos, en la misma sala o a distancia con un link.</p></div>
    <button class="rolebtn g-dibuja" data-act="role" data-v="master"><span class="em">👑</span><span>Soy Master<small>Creo la sala y elijo los juegos</small></span></button>
    <button class="rolebtn g-trivia" data-act="role" data-v="player"><span class="em">🎮</span><span>Soy Jugador<small>Entro a una sala con un código</small></span></button>
    ${saved ? `<button class="ghost" data-act="resume">Volver a abrir mi sala ${esc(saved.st.code)}</button>` : ''}
  </div>`;
}
function vName() {
  const pl = L.role === 'player';
  return `<div class="home">
    <button class="ghost" style="align-self:flex-start" data-act="back">← Volver</button>
    <h2>${pl ? '🎮 Entrar a una sala' : '👑 Crear una sala'}</h2>
    <form class="col" data-form="go">
      <label class="mu">Tu nombre o alias</label>
      <input id="in-name" maxlength="18" autocomplete="off" placeholder="Ej: Jimbo" value="${esc(L.name)}">
      ${pl ? `<label class="mu">Código de la sala</label><input id="in-code" maxlength="4" autocomplete="off" placeholder="ABCD" style="text-transform:uppercase;letter-spacing:.3em;font-weight:800" value="${esc(L.code)}">` : ''}
      ${L.err ? `<div class="err">${esc(L.err)}</div>` : ''}
      <button class="big full" type="submit">${pl ? 'Entrar' : 'Crear sala'}</button>
    </form></div>`;
}
const vConnecting = () => `<div class="wait"><div style="font-size:48px">📡</div><h2 class="dots">Conectando</h2></div>`;

/* ---- Master ---- */
function vMaster() {
  const st = H.st, link = `${location.origin}${location.pathname}?sala=${st.code}`;
  if (!st.game) {
    const on = H.online().length;
    return topBar(`<button class="ghost" data-act="exit">Cerrar sala</button>`) + `<div class="lobbygrid">
      <div class="card center col">
        <div class="badge">Código de la sala</div><div class="code">${esc(st.code)}</div>
        <img class="qr" alt="QR" src="https://api.qrserver.com/v1/create-qr-code/?size=360x360&margin=0&data=${encodeURIComponent(link)}" onerror="this.remove()">
        <div class="mu" style="word-break:break-all;font-size:14px">${esc(link)}</div>
        <button class="full" data-act="share" data-v="${esc(link)}">📤 Compartir link</button>
      </div>
      <div class="col">
        <div class="card"><h3>Jugadores (${on})</h3>
          <div class="players">${st.players.length ? st.players.map(p => `<span class="chip ${p.on ? '' : 'off'}">${esc(p.name)}<button class="x" title="Sacar" data-act="kick" data-v="${esc(p.id)}">✕</button></span>`).join('') : '<span class="mu dots">Esperando jugadores</span>'}</div>
        </div>
        <h3 style="margin-top:6px">Elige un juego</h3>
        <div class="games">${Object.entries(GAMES).map(([k, g]) => `<button class="game g-${k}" data-act="play" data-v="${k}" ${on < g.min ? 'style="opacity:.55"' : ''}><span class="em">${g.em}</span><b>${esc(g.name)}</b><span>${esc(g.desc)}</span><span>Mín. ${g.min} jugador${g.min > 1 ? 'es' : ''}</span></button>`).join('')}${SOON.map((n, i) => `<button class="game" disabled style="background:var(--card);color:var(--mu)"><span class="em">🔒</span><b>${n}</b><span>Próximamente</span></button>`).join('')}</div>
      </div></div>`;
  }
  const end = `<button class="ghost" data-act="lobby">Salir al menú</button>`;
  return topBar(end) + (MV[st.game]?.(st) || '');
}
const MV = {
  impostor(st) {
    const d = st.d, ms = L.ms || (L.ms = { step: 'texts', imp: '', part: '', who: 'rand' });
    if (st.phase === 'final') return vFinal(st);
    const box = h => `<div class="col" style="max-width:640px;margin:0 auto;width:100%">${h}</div>`;
    if (st.phase === 'setup' && ms.step === 'texts') return box(`<h2 class="center">Ronda ${d.i + 1}: escribe los textos</h2>
      <form class="col" data-form="imptexts">
        <label class="badge" style="color:var(--red)">😈 Impostor</label>
        <input id="in-imp" maxlength="60" autocomplete="off" placeholder="Ej: Manchester City" value="${esc(ms.imp)}">
        <label class="badge" style="color:var(--d)">👥 Participantes</label>
        <input id="in-part" maxlength="60" autocomplete="off" placeholder="Ej: Manchester United" value="${esc(ms.part)}">
        <button class="big full" type="submit">Confirmar textos →</button>
      </form><p class="center mu">${H.online().length} jugadores conectados</p>`);
    if (st.phase === 'setup') {
      const on = H.online();
      return box(`<button class="ghost" style="align-self:flex-start" data-act="impEdit">← Editar textos</button>
        <div class="card"><div class="badge" style="color:var(--red)">😈 Impostor</div><div style="font-size:20px;font-weight:700">${esc(ms.imp)}</div>
        <div class="badge" style="color:var(--d);margin-top:10px">👥 Participantes</div><div style="font-size:20px;font-weight:700">${esc(ms.part)}</div></div>
        <h2 class="center">¿Quién será el impostor?</h2>
        <button class="big full g-impostor ${ms.who === 'rand' ? 'ok' : ''}" data-act="impWho" data-v="rand" style="font-size:26px;padding:28px;${ms.who === 'rand' ? 'outline:4px solid #fff' : 'opacity:.6'}">🎲 Aleatorio ${ms.who === 'rand' ? '✓' : ''}</button>
        <p class="center mu">O elígelo tú:</p>
        <div class="vote">${on.map(p => `<button class="${ms.who === p.id ? 'sel' : ''}" data-act="impWho" data-v="${esc(p.id)}">${esc(p.name)}</button>`).join('')}</div>
        <button class="big full" data-act="impGo">Enviar a los jugadores 🚀</button>`);
    }
    if (st.phase === 'play') return box(`<div class="center"><span class="pill">Ronda ${d.i} en curso</span></div>
      <h2 class="center">Cada uno dice una palabra relacionada con su texto</h2>
      <div class="card"><div class="badge">Orden de turnos</div><div class="rank" style="margin-top:10px">${d.order.map((id, i) => `<div><span>${i + 1}. ${name(st, id)}</span></div>`).join('')}</div></div>
      <button class="ghost" data-act="impShow">${L.showImp ? `😈 Impostor: <b>${name(st, H.x.imp)}</b> (toca para ocultar)` : '👁 Ver quién es el impostor'}</button>
      <button class="big full" data-act="toVote">🗳️ Iniciar votación</button>`);
    if (st.phase === 'vote') return box(`<h2 class="center">¿Quién es el impostor?</h2>
      <p class="center mu" style="font-size:22px">${d.voted}/${H.online().length} votaron · Voten desde su celular</p>
      <button class="big full" data-act="reveal">Revelar resultado</button>`);
    return box(`<h2 class="center">${d.caught ? '🎯 ¡Atraparon al impostor!' : '😈 ¡El impostor se salió con la suya!'}</h2>
      <div class="secret imp">${name(st, d.imp)}</div>
      <div class="card"><div class="badge" style="color:var(--red)">😈 Texto del impostor</div><div style="font-size:20px;font-weight:700">${esc(d.impText)}</div>
      <div class="badge" style="color:var(--d);margin-top:10px">👥 Texto de participantes</div><div style="font-size:20px;font-weight:700">${esc(d.partText)}</div></div>
      <div class="card"><div class="badge">Votos</div><div class="rank" style="margin-top:10px">${d.res.map(r => `<div><span>${name(st, r.id)}</span><span>${r.n}</span></div>`).join('') || '<p class="mu">Sin votos</p>'}</div></div>
      <div class="card"><div class="badge">Puntos</div><div style="margin-top:10px">${ranking(st)}</div></div>
      <div class="row" style="justify-content:center"><button class="big" data-act="next">Nueva ronda →</button><button class="ghost" data-act="final">Terminar sesión 🏆</button></div>`);
  },
  evita(st) {
    const d = st.d, ev = L.ev || (L.ev = { cat: '', word: '' });
    if (st.phase === 'final') return vFinal(st);
    const box = h => `<div class="col" style="max-width:680px;margin:0 auto;width:100%">${h}</div>`;
    const aliveChips = `<div class="players" style="justify-content:center">${d.alive.map(id => `<span class="chip">${name(st, id)}</span>`).join('')}</div>`;
    if (st.phase === 'setup') return box(`<div class="center"><span class="pill">Ronda ${d.round + 1} · Quedan ${d.alive.length}</span></div>
      <h2 class="center">Escribe la categoría y tu palabra secreta</h2>
      <form class="col" data-form="evmaster">
        <label class="badge">📂 Categoría (la verán los jugadores)</label>
        <input id="in-evcat" maxlength="40" autocomplete="off" placeholder="Ej: Marcas de carro" value="${esc(ev.cat)}">
        <label class="badge" style="color:var(--red)">🔒 Tu palabra (secreta)</label>
        <input id="in-evword" maxlength="40" autocomplete="off" placeholder="Ej: Ford" value="${esc(ev.word)}">
        <button class="big full" type="submit">🔒 Bloquear palabra</button>
      </form>${aliveChips}`);
    if (st.phase === 'write') {
      const rows = d.alive.map(id => {
        const w = H.x.ans[id], on = !!H.x.elim[id], same = w && norm(w) === norm(H.x.word);
        return `<div class="evrow ${on ? 'out' : ''}"><div class="grow"><div class="evname">${name(st, id)}</div>
          <div class="evword">${w ? esc(w) + (same ? ' <span class="evsame">⚠️ igual</span>' : '') : '<span class="mu dots">escribiendo</span>'}</div></div>
          <button class="switch ${on ? 'on' : ''}" data-act="evElim" data-v="${esc(id)}" aria-label="Eliminar jugador"><i></i></button>
          <span class="evlbl">${on ? 'Eliminado' : 'Eliminar'}</span></div>`;
      }).join('');
      const n = Object.values(H.x.elim).filter(Boolean).length;
      return box(`<div class="row" style="justify-content:space-between"><span class="pill">Ronda ${d.round} · 📂 ${esc(d.cat)}</span><span class="pill">Tu palabra: <b>${esc(H.x.word)}</b></span></div>
        <h2 class="center">Respuestas (${d.locked.length}/${d.alive.length})</h2>
        <div class="col">${rows}</div>
        <button class="big full g-impostor" data-act="evConfirm">Confirmar eliminados (${n})</button>`);
    }
    return box(evResult(st, true));
  }

};
function evResult(st, isM, me = {}) {
  const d = st.d, outN = d.res.filter(r => r.out).length;
  const title = d.winner ? `🏆 ¡${name(st, d.winner)} gana!` : d.allOut ? '😅 Todos dijeron la palabra: nadie sale' : outN ? `${outN} eliminado${outN > 1 ? 's' : ''}` : '😎 Nadie dijo la palabra';
  const mine = !isM ? (d.winner === myId ? '<p class="center" style="font-size:22px;font-weight:800;color:var(--c)">¡Ganaste! 🎉</p>' : me.alive ? '<p class="center" style="font-size:20px;font-weight:800;color:var(--d)">✅ Sigues en juego</p>' : '<p class="center" style="font-size:20px;font-weight:800;color:var(--red)">❌ Estás fuera</p>') : '';
  return `<h2 class="center">${title}</h2>${mine}
    <div class="center mu">📂 ${esc(d.cat)}</div><div class="badge center">Palabra del master</div><div class="secret imp" style="padding:18px">${esc(d.word)}</div>
    <div class="col">${d.res.map(r => `<div class="evrow ${r.out ? 'out' : ''}"><div class="grow"><div class="evname">${name(st, r.id)}</div><div class="evword">${r.w ? esc(r.w) : '<span class="mu">(no escribió)</span>'}</div></div><span class="evlbl" style="color:${r.out ? 'var(--red)' : 'var(--d)'}">${r.out ? '❌ Eliminado' : '✅ Continúa'}</span></div>`).join('')}</div>
    ${isM ? (d.winner ? `<div class="row" style="justify-content:center"><button class="big" data-act="again">Jugar otra vez</button><button class="ghost" data-act="lobby">Elegir otro juego</button></div>` : `<button class="big full" data-act="next">Siguiente ronda (${d.alive.length} jugadores) →</button>`) : ''}`;
}
const feedHtml = st => st.d.feed.map(f => f.ok ? `<div class="good">✅ ${esc(f.n)} adivinó</div>` : `<div><b>${esc(f.n)}:</b> ${esc(f.t)}</div>`).join('') || '<span class="mu">Aún nada…</span>';
function vFinal(st) {
  const isM = L.role === 'master';
  return `<div class="center col" style="max-width:640px;margin:0 auto;width:100%"><div style="font-size:64px">🏆</div><h2>Resultados finales</h2>${ranking(st)}
    ${isM ? `<div class="row" style="justify-content:center;margin-top:10px"><button class="big" data-act="again">Jugar otra vez</button><button class="ghost" data-act="lobby">Elegir otro juego</button></div>` : '<p class="mu">El master elige qué sigue…</p>'}</div>`;
}

/* ---- Jugador ---- */
function vPlayer() {
  const st = C.st, me = C.me || {}, my = st.players.find(p => p.id === myId);
  const bar = topBar(`${L.reconnecting ? '<span class="pill">Reconectando…</span>' : ''}<span class="pill">${esc(my?.name || L.name)}${st.game ? ' · ' + (st.scores[myId] || 0) + ' pts' : ''}</span>`);
  if (!st.game) return bar + `<div class="wait"><div style="font-size:64px">⏳</div><h2>Estás dentro de la sala ${esc(st.code)}</h2><p class="mu dots" style="font-size:18px">Esperando a que el master elija un juego</p>
      <div class="players" style="justify-content:center">${st.players.filter(p => p.on).map(p => `<span class="chip">${esc(p.name)}</span>`).join('')}</div>
      <button class="ghost" data-act="exit" style="margin-top:20px">Salir</button></div>`;
  if (st.phase === 'final') return bar + vFinal(st);
  return bar + (PV[st.game]?.(st, me) || '');
}
const waitMsg = (t, em = '⏳') => `<div class="wait"><div style="font-size:56px">${em}</div><h2>${t}</h2><p class="mu">Mira la pantalla principal</p></div>`;
const PV = {
  impostor(st, me) {
    const d = st.d;
    const card = me.text ? `<div class="badge center">Tu palabra</div><div class="secret">${esc(me.text)}</div>` : '';
    if (st.phase === 'setup' && !me.text) return waitMsg('El master está preparando la ronda', '✍️');
    if (st.phase === 'play' || (st.phase === 'setup' && me.text)) return `<div class="col" style="max-width:520px;margin:0 auto;width:100%">${card}
      <p class="center mu">Cuando sea tu turno, di una palabra relacionada. Ojo: uno de ustedes es el impostor.</p>
      ${d.order?.length ? `<div class="card"><div class="badge">Orden</div><div class="mu" style="margin-top:6px">${d.order.map(id => name(st, id)).join(' → ')}</div></div>` : ''}</div>`;
    if (st.phase === 'vote') return `<div class="col" style="max-width:520px;margin:0 auto;width:100%">${card}<h2 class="center">¿Quién es el impostor?</h2>
      <div class="vote">${st.players.filter(p => p.on && p.id !== myId).map(p => `<button class="${me.vote === p.id ? 'sel' : ''}" data-act="vote" data-v="${esc(p.id)}">${esc(p.name)}</button>`).join('')}</div>
      <p class="center mu">${me.vote ? 'Voto enviado. Puedes cambiarlo hasta que el master revele.' : 'Toca un nombre'}</p></div>`;
    const iWasImp = d.imp === myId;
    return `<div class="wait"><div style="font-size:64px">${d.caught ? (iWasImp ? '😵' : '🎯') : (iWasImp ? '😈' : '🤦')}</div>
      <h2>${iWasImp ? (d.caught ? '¡Te atraparon! Eras el impostor' : '¡Eras el impostor y no te descubrieron! +3') : (d.caught ? 'Atraparon a ' + name(st, d.imp) : name(st, d.imp) + ' era el impostor')}</h2>
      <p class="mu">Impostor: <b>${esc(d.impText)}</b> · Participantes: <b>${esc(d.partText)}</b></p></div>`;
  },
  evita(st, me) {
    const d = st.d;
    if (st.phase === 'setup') return waitMsg(me.alive ? 'El master está eligiendo su palabra' : 'Estás fuera. Mira cómo sigue el juego', me.alive ? '🤫' : '👀');
    if (st.phase === 'write') {
      if (!me.alive) return waitMsg(`Estás fuera. Categoría: ${esc(d.cat)}`, '👀');
      const head = `<div class="center"><span class="pill">Ronda ${d.round}</span></div><div class="badge center">Categoría</div><div class="q">${esc(d.cat)}</div>`;
      if (me.myWord) return `<div class="col" style="max-width:520px;margin:0 auto;width:100%">${head}<div class="badge center">Tu palabra (bloqueada 🔒)</div><div class="secret">${esc(me.myWord)}</div><p class="center mu dots">Esperando a los demás</p></div>`;
      return `<div class="col" style="max-width:520px;margin:0 auto;width:100%">${head}
        <p class="center mu">Escribe una palabra de la categoría. ¡Que no sea la del master!</p>
        <form class="col" data-form="evword"><input id="in-evp" maxlength="40" autocomplete="off" placeholder="Tu palabra">
        <button class="big full g-impostor" type="submit">🔒 Bloquear mi palabra</button></form>
        <p class="center mu" style="font-size:14px">Una vez bloqueada ya no puedes cambiarla.</p></div>`;
    }
    return `<div class="col" style="max-width:520px;margin:0 auto;width:100%">${evResult(st, false, me)}</div>`;
  }

};

/* ====================== RENDER + EVENTOS ====================== */
function render() {
  const a = document.activeElement, fid = a && a.id && a.tagName === 'INPUT' ? a.id : null, fval = fid ? a.value : null;
  let html;
  if (L.step === 'home') html = vHome();
  else if (L.step === 'name') html = vName();
  else if (L.step === 'connecting') html = vConnecting();
  else if (L.role === 'master') html = vMaster();
  else html = C?.st ? vPlayer() : vConnecting();
  patch(html);
  const slot = $('#cvslot'); if (slot && cv.ensure().parentNode !== slot) slot.appendChild(cv.el);
  if (fid) { const el = document.getElementById(fid); if (el && el !== document.activeElement) { el.value = fval; el.focus(); } }
  tick();
}
function patch(html) {
  const t = document.createElement('div'); t.innerHTML = html;
  const nw = [...t.childNodes], old = [...app.childNodes];
  if (nw.length !== old.length) { app.replaceChildren(...nw); return; }
  nw.forEach((n, i) => {
    const o = old[i];
    if (o.nodeType === 1 && n.nodeType === 1 && o.id === 'cvslot' && n.id === 'cvslot') return;
    if (!o.isEqualNode(n)) app.replaceChild(n, o);
  });
}
function tick() {
  const ends = L.role === 'master' ? H?.st.endsAt : C?.endsAt;
  document.querySelectorAll('[data-timer]').forEach(el => { const s = ends ? Math.max(0, Math.ceil((ends - Date.now()) / 1000)) : 0; el.textContent = s; el.style.color = s <= 5 ? 'var(--red)' : ''; });
}
setInterval(tick, 250);

const ACT = {
  role(v) { L.role = v; L.step = 'name'; L.err = ''; render(); setTimeout(() => $('#in-name')?.focus(), 50); },
  back() { L.step = 'home'; L.role = null; L.err = ''; history.replaceState(null, '', location.pathname + (qs.get('ps') ? '?ps=' + qs.get('ps') : '')); render(); },
  resume() { const s = JSON.parse(sessionStorage.mf_host); L.role = 'master'; L.name = localStorage.mf_name || 'Master'; hostRoom(s.st.code, s.st); },
  exit() {
    if (!confirm(L.role === 'master' ? '¿Cerrar la sala? Todos los jugadores saldrán.' : '¿Salir de la sala?')) return;
    if (H) { H.clearTimer(); H.peer.destroy(); H = null; sessionStorage.removeItem('mf_host'); }
    if (C) { C.alive = false; C.peer.destroy(); C = null; sessionStorage.removeItem('mf_join'); }
    L.step = 'home'; L.role = null; render();
  },
  share(v) { if (navigator.share) navigator.share({ title: 'JimboxGames', text: 'Únete a mi sala de juegos 🎉', url: v }).catch(() => { }); else navigator.clipboard?.writeText(v).then(() => toast('Link copiado')); },
  play: v => M.play(v), next: () => M.next(), reveal: () => M.reveal(), toVote: () => M.toVote(), lobby: () => M.lobby(), again: () => M.again(),
  final() { H.final(); }, kick: v => M.kick(v),
  ans(v) { send({ a: 'ans', v: +v }); C.me.ans = +v; render(); },
  vote(v) { send({ a: 'vote', v }); C.me.vote = v; render(); },
  peek() { L.peek = !L.peek; render(); },
  impEdit() { L.ms.step = 'texts'; render(); },
  impWho(v) { L.ms.who = v; render(); },
  impGo: () => M.impGo(),
  impShow() { L.showImp = !L.showImp; render(); },
  evElim(v) { GAMES.evita.toggle(H, v); },
  evConfirm() { GAMES.evita.confirm(H); },
  color(v) { cv.color = v; render(); }, size(v) { cv.size = +v; render(); },
  clr() { cv.clear(); send({ a: 'clr' }); }
};
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
  e.preventDefault(); ACT[b.dataset.act]?.(b.dataset.v);
});
document.addEventListener('input', e => { if (!L.ms) return; if (e.target.id === 'in-imp') L.ms.imp = e.target.value; if (e.target.id === 'in-part') L.ms.part = e.target.value; });
document.addEventListener('input', e => { if (!L.ev) return; if (e.target.id === 'in-evcat') L.ev.cat = e.target.value; if (e.target.id === 'in-evword') L.ev.word = e.target.value; });
document.addEventListener('submit', e => {
  e.preventDefault(); const f = e.target.dataset.form;
  if (f === 'go') {
    const n = $('#in-name').value.trim().slice(0, 18); if (!n) { L.err = 'Escribe tu nombre'; return render(); }
    L.name = n; localStorage.mf_name = n; L.err = '';
    if (L.role === 'master') hostRoom(makeCode());
    else { const c = ($('#in-code').value || '').toUpperCase().replace(/[^A-Z]/g, ''); if (c.length !== 4) { L.err = 'El código tiene 4 letras'; return render(); } L.code = c; joinRoom(); }
  } else if (f === 'evmaster') {
    const c = $('#in-evcat').value.trim(), w = $('#in-evword').value.trim();
    if (!c || !w) return toast('Escribe la categoría y tu palabra');
    L.ev = { cat: c, word: '' }; GAMES.evita.lockMaster(H, c, w);
  } else if (f === 'evword') {
    const w = $('#in-evp').value.trim(); if (!w) return toast('Escribe tu palabra');
    send({ a: 'evword', v: w }); C.me.myWord = w; render();
  } else if (f === 'imptexts') {
    const a = $('#in-imp').value.trim(), b = $('#in-part').value.trim();
    if (!a || !b) return toast('Escribe los dos textos');
    Object.assign(L.ms, { imp: a, part: b, step: 'pick', who: 'rand' }); render();
  } else if (f === 'guess') {
    const i = $('#in-guess'), v = i.value.trim(); if (!v) return; send({ a: 'guess', v }); i.value = ''; i.focus();
  }
});
if (AUTO_JOIN) joinRoom();
window.addEventListener('beforeunload', e => { if (H && H.st.players.length) { e.preventDefault(); e.returnValue = ''; } });
render();
