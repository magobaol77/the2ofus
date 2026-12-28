// the 2 of us – partita online (senza server proprio).
// Chi ospita fa girare il motore nel suo browser; gli ospiti ricevono lo stato (senza le mani altrui, il mazzo e il seme)
// e solo le richieste che li riguardano. La connessione è diretta tra i browser (WebRTC, libreria PeerJS in peerjs.min.js);
// il servizio pubblico gratuito di PeerJS serve solo a farli incontrare tramite il codice della stanza.
'use strict';
const NET = (() => {
  const PREFIX = 'the2ofus-hf-';
  const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const CHUNK = 48000;          // caratteri per messaggio (il canale dati regge circa 256 KB per messaggio)
  const PING_MS = 5000, DEAD_MS = 17000;
  const PROTO = 2;             // 2 = plancia S e partita introduttiva
  // Ponte (TURN) facoltativo e più affidabile: incolla qui l'indirizzo delle credenziali Metered/Open Relay
  // (es. 'https://NOMEAPP.metered.live/api/v1/turn/credentials?apiKey=CHIAVE'). Vuoto = solo i server gratuiti di PeerJS.
  const TURN_URL = '';
  const ICE_BASE = [
    { urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' },
  ];
  let iceServers = ICE_BASE.slice(), iceReady = null;
  function loadIce() {
    if (iceReady) return iceReady;
    if (!TURN_URL) return (iceReady = Promise.resolve());
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = setTimeout(() => ctl && ctl.abort(), 5000);
    iceReady = fetch(TURN_URL, ctl ? { signal: ctl.signal } : {}).then(r => r.json()).then(list => { if (Array.isArray(list) && list.length) iceServers = ICE_BASE.concat(list); })
      .catch(e => console.warn('ponte TURN non disponibile', e)).finally(() => clearTimeout(t));
    return iceReady;
  }

  let role = null;              // 'host' | 'guest' | null
  let peer = null, code = null;
  let status = '';              // riga di stato mostrata nella barra e nella finestra
  // chi ospita
  let seats = [];               // [{type:'host'|'remote'|'ai', name, token, conn, lastSent, seen}]
  let started = false, rps = {}, askId = 0, dirtyT = null, openTries = 0;
  // ospite
  let closed = false;           // l'ospite resta a guardare la partita dopo che la stanza è stata chiusa
  let hostConn = null, hostSeen = 0, mySeat = 0, myName = '', myToken = '', welcomed = false, gotState = false, lastWait = null, seatsInfo = [], lobbyInfo = null, reconnectT = null, scoresShown = false;
  let pingT = null;
  const parts = {};

  // ---------- utilità ----------
  function fingerprint() {
    // stessi dati delle carte e stesse regole speciali: altrimenti host e ospite vedrebbero cose diverse
    let s = PROTO + '|' + JSON.stringify(HF_DATA) + '|' + Object.keys(CARD_LOGIC).join(',') + '|' + JSON.stringify(SPACES) + '|' + JSON.stringify([HOUSE_BONUS, MEDAL_ROWS, MILESTONE_SOURCES]);
    try { s += Object.values(SPECIALS).map(f => f.toString()).join(''); } catch (e) { }
    let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(16);
  }
  const FP = (() => { try { return fingerprint(); } catch (e) { return '?'; } })();
  const store = {
    get(k, d) { try { const v = localStorage.getItem('hf.net.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('hf.net.' + k, JSON.stringify(v)); } catch (e) { } },
  };
  const rnd = n => { let c = ''; for (let i = 0; i < n; i++) c += ALPH[Math.floor(Math.random() * ALPH.length)]; return c; };
  const cleanName = s => String(s || '').replace(/[<>]/g, '').trim().slice(0, 24) || 'Ospite';
  const isOpen = c => !!(c && c.open);
  function sendStr(conn, s) {
    if (!isOpen(conn)) return false;
    try {
      if (s.length <= CHUNK) conn.send({ t: 'raw', d: s });
      else { const id = rnd(8), n = Math.ceil(s.length / CHUNK); for (let i = 0; i < n; i++) conn.send({ t: 'part', id, i, n, d: s.slice(i * CHUNK, (i + 1) * CHUNK) }); }
      return true;
    } catch (e) { console.warn('invio non riuscito', e); return false; }
  }
  const send = (conn, obj) => sendStr(conn, JSON.stringify(obj));
  function recv(data, handler) {
    if (!data || typeof data !== 'object') return;
    if (data.t === 'raw') return handler(JSON.parse(data.d));
    if (data.t === 'part') {
      const b = parts[data.id] || (parts[data.id] = { n: data.n, got: 0, a: [] });
      if (b.a[data.i] == null) { b.a[data.i] = data.d; b.got++; }
      if (b.got === b.n) { delete parts[data.id]; handler(JSON.parse(b.a.join(''))); }
    }
  }
  function setStatus(s) { status = s; drawModal(); drawBar(); }
  function botBusy() { return typeof Bot !== 'undefined' && Bot.busy; }
  function newPeer(id) {
    if (typeof Peer === 'undefined') { setStatus('Manca il file peerjs.min.js nella cartella del gioco.'); return null; }
    const opts = { debug: 1, config: { iceServers } };
    const p = id ? new Peer(id, opts) : new Peer(opts);
    p.on('disconnected', () => { setTimeout(() => { if (peer === p && !p.destroyed) try { p.reconnect(); } catch (e) { } }, 2500); });
    return p;
  }
  function startPing() {
    clearInterval(pingT);
    pingT = setInterval(() => {
      const now = Date.now();
      if (role === 'host') for (const s of seats) {
        if (!isOpen(s.conn)) continue;
        send(s.conn, { t: 'ping' });
        if (now - (s.seen || now) > DEAD_MS) { const c = s.conn; hostDrop(c); try { c.close(); } catch (e) { } }
      }
      if (role === 'guest' && isOpen(hostConn)) {
        send(hostConn, { t: 'ping' });
        if (now - hostSeen > DEAD_MS) { const c = hostConn; hostConn = null; try { c.close(); } catch (e) { } setStatus('Connessione persa: riprovo…'); scheduleReconnect(); }
      }
    }, PING_MS);
  }

  // ---------- chi ospita ----------
  function openRoom(c, onOk) {
    code = c; setStatus('Apro la stanza ' + code + '…');
    loadIce().then(() => { if (role === 'host' && !peer && code === c) openRoomNow(c, onOk); });
  }
  function openRoomNow(c, onOk) {
    const p = newPeer(PREFIX + code); if (!p) return;
    peer = p;
    p.on('open', () => { openTries = 0; setStatus(started ? 'Stanza ' + code + ' riaperta: gli altri possono rientrare.' : 'Stanza aperta. Manda il codice agli altri giocatori.'); startPing(); if (onOk) onOk(); });
    p.on('connection', conn => hostAccept(conn));
    p.on('error', err => {
      if (peer !== p) return;
      if (err.type === 'unavailable-id') {
        // nuova stanza: codice già usato, ne prendo un altro; stanza ripresa: il vecchio collegamento non è ancora scaduto, riprovo
        try { p.destroy(); } catch (e) { } peer = null;
        if (!started) return openRoom(rnd(5), onOk);
        if (++openTries > 25) return setStatus('Non riesco a riaprire la stanza ' + code + '. Ricarica la pagina tra un minuto.');
        setStatus('Riapro la stanza ' + code + '… (tentativo ' + openTries + ')');
        return setTimeout(() => { if (role === 'host' && !peer) openRoom(code); }, 4000);
      }
      if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error' || err.type === 'socket-closed') setStatus('Problema di rete con il servizio delle stanze (' + err.type + '). Riprovo da solo; le connessioni già aperte continuano.');
      else console.warn('PeerJS', err.type, err);
    });
  }
  function hostAccept(conn) {
    conn.on('data', d => { try { recv(d, m => hostMsg(conn, m)); } catch (e) { console.warn(e); } });
    conn.on('close', () => hostDrop(conn));
    conn.on('error', () => hostDrop(conn));
  }
  function seatOf(conn) { return seats.findIndex(s => s.conn === conn); }
  function hostMsg(conn, m) {
    if (botBusy()) return setTimeout(() => hostMsg(conn, m), 80); // l'automa sta simulando su una copia di G: aspetto
    const i = seatOf(conn); if (i >= 0) seats[i].seen = Date.now();
    if (m.t === 'ping') return;
    if (m.t === 'hello') {
      if (m.fp !== FP) { send(conn, { t: 'reject', reason: 'I file del gioco sono diversi da quelli di chi ospita. Usate tutti la stessa versione della cartella.' }); return setTimeout(() => conn.close(), 500); }
      let s = seats.find(x => x.type === 'remote' && x.token && x.token === m.token);
      if (!s && !started) s = seats.find(x => x.type === 'remote' && !x.token);
      if (!s && started) s = seats.find(x => x.type === 'remote' && !isOpen(x.conn) && x.name.toLowerCase() === cleanName(m.name).toLowerCase());
      if (!s) { send(conn, { t: 'reject', reason: started ? 'La partita è già iniziata e non c\'è un posto libero con il tuo nome.' : 'La stanza è al completo.' }); return setTimeout(() => conn.close(), 500); }
      if (s.conn && s.conn !== conn) { const old = s.conn; s.conn = null; try { old.close(); } catch (e) { } }
      s.conn = conn; s.token = m.token; s.seen = Date.now(); s.lastSent = null;
      if (!started) s.name = cleanName(m.name);
      const idx = seats.indexOf(s);
      if (started && G && G.online) G.online.seats[idx].token = m.token;
      send(conn, { t: 'welcome', seat: idx, name: s.name, code, host: seats[0].name });
      if (!started) broadcastLobby();
      else { flushTo(s, true); if (rps[idx]) sendAsk(idx); }
      drawModal(); if (started) render();
      return;
    }
    if (m.t === 'answer') {
      const r = rps[i];
      if (i < 0 || !r || m.id !== r.id) return;
      delete rps[i]; r.resolve(m.v); render();
      return;
    }
    if (m.t === 'undoTurn') {
      const r = rps[i];
      if (i < 0 || !r || !canUndoTurn(i)) return;
      delete rps[i]; send(conn, { t: 'cancel', id: r.id }); r.reject({ undoTurn: true, pid: i });
      return;
    }
  }
  function hostDrop(conn) {
    const i = seatOf(conn); if (i < 0) return;
    const s = seats[i]; s.conn = null;
    if (!started) { s.token = null; s.name = ''; broadcastLobby(); drawModal(); }
    else render();
  }
  function lobbyPublic() { return { t: 'lobby', intro: !!hostCfg.intro, seats: seats.map(s => ({ type: s.type, name: s.name, on: s.type !== 'remote' || isOpen(s.conn) })) }; }
  function broadcastLobby() { const m = lobbyPublic(); seats.forEach(s => isOpen(s.conn) && send(s.conn, m)); }
  function redact(seat) {
    const g = Object.assign({}, G);
    g.deck = G.deck.map(() => 0); g.rngState = 0; g._answers = []; g.online = { guest: true }; delete g.hsRecorded;
    g.cfg = Object.assign({}, G.cfg, { seed: null });
    g.parks = Object.assign({}, G.parks, { stack: G.parks.stack.map(() => 0), unused: [] });
    g.players = G.players.map(p => p.id === seat ? p : Object.assign({}, p, { hand: p.hand.map(() => ({ uid: 0, kind: 'hidden', name: '' })) }));
    return g;
  }
  function flushTo(s, force) {
    if (!isOpen(s.conn) || !G) return;
    if (botBusy()) { s.lastSent = null; return dirty(); }
    const idx = seats.indexOf(s);
    const str = JSON.stringify({ t: 'state', G: redact(idx), wait: waitInfo(), seats: lobbyPublic().seats });
    if (!force && str === s.lastSent) return;
    s.lastSent = str; sendStr(s.conn, str);
  }
  function flush() {
    if (role !== 'host' || !started || !G) return;
    if (botBusy()) return dirty();   // durante la simulazione dell'automa G è una copia: aspetto
    seats.forEach(s => s.type === 'remote' && flushTo(s));
  }
  function dirty() { if (role !== 'host' || dirtyT) return; dirtyT = setTimeout(() => { dirtyT = null; flush(); }, 40); }
  function sendAsk(pid) {
    const r = rps[pid]; if (!r) return; const s = seats[pid]; if (!isOpen(s.conn)) return;
    if (botBusy()) return setTimeout(() => sendAsk(pid), 60);
    flushTo(s);
    send(s.conn, { t: 'ask', id: r.id, pid, prompt: r.prompt });
  }
  function remoteAsk(pid, prompt) {
    return new Promise((resolve, reject) => { rps[pid] = { id: ++askId, pid, prompt, resolve, reject }; if (!prompt.parallel) BOTTHINK = null; render(); sendAsk(pid); });
  }
  function hostStart() {
    abortPending(); HISTORY.length = 0; GAMEGEN++; BOTTHINK = null;
    newGame({ players: seats.map((s, i) => ({ name: s.name || 'Giocatore ' + (i + 1), board: 'ABCD'[i], ai: s.type === 'ai' })), draft: hostCfg.draft, intro: hostCfg.intro });
    G.online = { code, mySeat: 0, seats: seats.map(s => ({ type: s.type, name: s.name, token: s.token || null })) };
    G.startedAt = Date.now(); started = true;
    closeModal(); hideHome();
    SEL = 0; SELW = null; JOLLY = 0; running = false; start();
  }
  function resumeHost(online) {
    leave(true);
    role = 'host'; started = true;
    seats = online.seats.map(s => ({ type: s.type, name: s.name, token: s.token, conn: null }));
    openRoom(online.code);
  }

  // ---------- ospite ----------
  function join(c, name) {
    leave(true);
    role = 'guest'; code = String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); myName = cleanName(name);
    const toks = store.get('tokens', {}); myToken = toks[code] || (toks[code] = rnd(16)); store.set('tokens', toks);
    store.set('last', { code, name: myName });
    welcomed = false; gotState = false; scoresShown = false; lobbyInfo = null; closed = false;
    setStatus('Mi collego al servizio delle stanze…');
    loadIce().then(() => {
      if (role !== 'guest' || peer) return;
      const p = newPeer(); if (!p) return;
      peer = p;
      p.on('open', () => { setStatus('Stanza ' + code + ': apro il canale diretto con chi ospita…'); connectHost(); });
      bindGuestErrors(p);
    });
    // se dopo 12 s il servizio delle stanze non ha risposto, lo dico
    setTimeout(() => { if (role === 'guest' && !welcomed && (!peer || !peer.open)) setStatus('Il servizio delle stanze (PeerJS) non risponde da questo PC: controlla la connessione a internet, un firewall o un antivirus.'); }, 12000);
  }
  function bindGuestErrors(p) {
    p.on('error', err => {
      if (peer !== p) return;
      if (err.type === 'peer-unavailable') {
        if (welcomed || hostConn === null && reconnectT) { setStatus('Chi ospita non è raggiungibile: riprovo…'); scheduleReconnect(); }
        else setStatus('Stanza ' + code + ' non trovata. Controlla il codice e che chi ospita abbia la stanza aperta.');
      } else if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error') setStatus('Problema di rete (' + err.type + '): riprovo…');
      else console.warn('PeerJS', err.type, err);
    });
  }
  function iceState(conn) { try { const pc = conn.peerConnection; return pc ? pc.iceConnectionState + '/' + pc.connectionState : 'nessuno'; } catch (e) { return '?'; } }
  function connectHost() {
    if (role !== 'guest' || !peer || peer.destroyed) return;
    const conn = peer.connect(PREFIX + code, { reliable: true, serialization: 'json' });
    hostConn = conn;
    setTimeout(() => {
      if (hostConn !== conn || conn.open || role !== 'guest') return;
      const st = iceState(conn);
      setStatus('La stanza ' + code + ' esiste ma il canale diretto non si apre (stato: ' + st + '). ' + (welcomed ? 'Riprovo…' : 'Di solito è il router o un firewall che blocca il collegamento tra i due PC. Riprovo…'));
      try { conn.close(); } catch (e) { } hostConn = null; scheduleReconnect();
    }, 15000);
    conn.on('open', () => { hostSeen = Date.now(); send(conn, { t: 'hello', name: myName, token: myToken, fp: FP }); startPing(); });
    conn.on('data', d => { if (hostConn !== conn) return; hostSeen = Date.now(); try { recv(d, guestMsg); } catch (e) { console.warn(e); } });
    conn.on('close', () => { if (hostConn !== conn) return; hostConn = null; if (role === 'guest' && welcomed) { setStatus('Connessione persa: riprovo…'); scheduleReconnect(); } });
  }
  function scheduleReconnect() {
    if (reconnectT || role !== 'guest' || closed) return;
    reconnectT = setTimeout(() => { reconnectT = null; if (role === 'guest' && !isOpen(hostConn)) connectHost(); }, 3000);
  }
  function guestMsg(m) {
    if (m.t === 'ping') return;
    if (m.t === 'reject') { const r = m.reason; leave(true); setStatus(r); openModal('join'); return; }
    if (m.t === 'welcome') { welcomed = true; mySeat = m.seat; setStatus('Sei nella stanza ' + code + '.'); drawModal(); return; }
    if (m.t === 'lobby') { lobbyInfo = m; seatsInfo = m.seats; drawModal(); return; }
    if (m.t === 'bye') { closed = true; clearInterval(pingT); clearTimeout(reconnectT); reconnectT = null; const p = peer; peer = null; hostConn = null; try { p && p.destroy(); } catch (e) { } setStatus('Chi ospitava ha chiuso la stanza.'); if (G && gotState) render(); return; }
    if (m.t === 'state') {
      const first = !gotState;
      if (first) { abortPending(); GAMEGEN++; BOTTHINK = null; indexData(); HISTORY.length = 0; }
      G = m.G; lastWait = m.wait; seatsInfo = m.seats; gotState = true;
      if (first) { closeModal(); hideHome(); SEL = mySeat; SELW = null; JOLLY = 0; setStatus('Partita in corso.'); }
      render();
      if (G.phase === 'over' && !scoresShown) { scoresShown = true; showScores(); }
      return;
    }
    if (m.t === 'cancel') { if (PENDING && PENDING.netId === m.id) { PENDING = null; houseState = null; SELW = null; JOLLY = 0; render(); } return; }
    if (m.t === 'ask') {
      if (PENDING && PENDING.netId === m.id) return; // richiesta già aperta (rinvio dopo riconnessione)
      showLocalPrompt(m.pid, m.prompt, v => send(hostConn, { t: 'answer', id: m.id, v }), () => { });
      PENDING.netId = m.id;
      return;
    }
  }

  // ---------- comuni ----------
  function leave(silent) {
    if (role === 'host') seats.forEach(s => isOpen(s.conn) && send(s.conn, { t: 'bye' }));
    clearInterval(pingT); clearTimeout(reconnectT); reconnectT = null; clearTimeout(dirtyT); dirtyT = null;
    const p = peer; peer = null; if (p) setTimeout(() => { try { p.destroy(); } catch (e) { } }, 300);
    if (role === 'guest' && PENDING && PENDING.netId != null) { PENDING = null; }
    if (role === 'guest' && gotState) G = null; // lo stato dell'ospite è incompleto (mani altrui nascoste): non si gioca in locale
    closed = false;
    role = null; seats = []; started = false; rps = {}; hostConn = null; welcomed = false; gotState = false; lobbyInfo = null; seatsInfo = [];
    if (!silent) setStatus('');
    drawBar();
  }
  function waitInfo() {
    if (role === 'guest') return lastWait && !(lastWait.pid === mySeat && !lastWait.bot) ? lastWait : null;
    const open = Object.values(rps);
    if (open.length) { const r = open[0]; return { pid: r.pid, title: r.prompt.title, turn: !!r.prompt.turnMenu, end: !!r.prompt.endTurn, others: open.slice(1).map(x => x.pid), offline: !isOpen(seats[r.pid] && seats[r.pid].conn) }; }
    if (BOTTHINK) return { pid: BOTTHINK.pid, title: BOTTHINK.title, bot: true, turn: !!(BOTTHINK.title === 'sceglie la mossa') };
    if (PENDING) return { pid: PENDING.pid, title: PENDING.prompt.title, turn: !!PENDING.prompt.turnMenu, end: !!PENDING.prompt.endTurn };
    return null;
  }
  function seatList() { return role === 'host' ? seats.map(s => ({ type: s.type, name: s.name, on: s.type !== 'remote' || isOpen(s.conn) })) : seatsInfo; }
  function seatTag(pid) {
    const s = seatList()[pid]; if (!s) return '';
    if (pid === (role === 'host' ? 0 : mySeat)) return ' · tu';
    if (s.type === 'ai') return ' · automa';
    if (s.type === 'host') return ' · ospita';
    return s.on ? ' · online' : ' · <b style="color:#C0392B">non collegato</b>';
  }

  // ---------- barra in alto ----------
  function drawBar() {
    let el = document.getElementById('netBar');
    if (!role && !status) { if (el) el.hidden = true; return; }
    if (!el) { el = document.createElement('span'); el.id = 'netBar'; el.className = 'pill netbar'; const hi = document.getElementById('hinfo'); if (hi && hi.parentNode) hi.parentNode.insertBefore(el, hi.nextSibling); else document.body.appendChild(el); }
    if (!role) { el.hidden = true; return; }
    el.hidden = false;
    const conn = role === 'host' ? !!(peer && peer.open) : isOpen(hostConn);
    el.innerHTML = '<i class="nd ' + (conn ? 'ok' : 'ko') + '"></i>Online · stanza <b>' + esc(code || '') + '</b>' + (status && !/^(Partita in corso\.|Stanza aperta.*|Sei nella stanza.*)$/.test(status) ? ' · ' + esc(status) : '');
  }

  // ---------- finestra stanza ----------
  let mode = null; // 'host' | 'join'
  let hostCfg = { nP: 2, types: ['host', 'remote', 'remote', 'remote'], draft: false, intro: false };
  function ensureModal() {
    let m = document.getElementById('mNet');
    if (!m) { m = document.createElement('div'); m.className = 'modal'; m.id = 'mNet'; m.innerHTML = '<div class="box netbox" id="netBox"></div>'; document.body.appendChild(m); }
    return m;
  }
  function openModal(md) { mode = md; ensureModal().classList.add('on'); drawModal(); }
  function closeModal() { const m = document.getElementById('mNet'); if (m) m.classList.remove('on'); mode = null; }
  function seatRowsHTML(list, editable) {
    return list.map((s, i) => {
      const col = (typeof PLAYER_COLORS !== 'undefined' && PLAYER_COLORS[i]) || '#888';
      let what;
      if (editable && i > 0) what = '<div class="seg2" data-nseat="' + i + '">' + [['remote', 'Amico online'], ['ai', 'Automa']].map(([v, l]) => '<button type="button" data-v="' + v + '"' + (s.type === v ? ' class="on"' : '') + '>' + l + '</button>').join('') + '</div>';
      else if (s.type === 'host') what = '<span class="nst ok">ospita</span>';
      else if (s.type === 'ai') what = '<span class="nst">automa</span>';
      else what = s.on ? '<span class="nst ok">collegato</span>' : '<span class="nst wait">in attesa…</span>';
      return '<div class="nseat"><span class="seat-n" style="--pc:' + col + '">' + (i + 1) + '</span><span class="nnm">' + esc(s.name || (s.type === 'remote' ? 'posto libero' : '')) + (i === mySeatView() ? ' <span class="small">(tu)</span>' : '') + '</span>' + what + '</div>';
    }).join('');
  }
  function mySeatView() { return role === 'guest' ? (welcomed ? mySeat : -1) : 0; }
  function drawModal() {
    const box = document.getElementById('netBox'); if (!box || !mode) return;
    let h = '<div class="nethead"><h3>' + (mode === 'host' ? 'Crea una stanza online' : 'Entra in una stanza') + '</h3><button class="btn" id="nClose">Chiudi</button></div>';
    if (mode === 'host') {
      const open = role === 'host' && !started;
      if (!open) {
        const nm = store.get('name', '') || '';
        h += '<label>Il tuo nome <input id="nName" maxlength="24" value="' + esc(nm) + '" placeholder="es. Simone"></label>';
        h += '<div class="hp-row"><span class="hp-lab">Giocatori</span><div class="pills">' + [2, 3, 4].map(k => '<button type="button" data-nnp="' + k + '"' + (k === hostCfg.nP ? ' class="on"' : '') + '>' + k + '</button>').join('') + '</div></div>';
        h += '<div class="hp-row"><span class="hp-lab">Tipo di partita</span><div class="seg2" id="nIntro" title="Introduttiva: tutti con la stessa plancia (S) e la stessa famiglia (The Heirs).">' + [[0, 'Normale'], [1, 'Introduttiva']].map(o => '<button type="button" data-v="' + o[0] + '"' + (!!o[0] === !!hostCfg.intro ? ' class="on"' : '') + '>' + o[1] + '</button>').join('') + '</div></div>';
        h += '<div class="hp-row"><span class="hp-lab">Carte iniziali</span><div class="seg2" id="nDraft">' + [[0, 'Normale'], [1, 'Draft']].map(o => '<button type="button" data-v="' + o[0] + '"' + (!!o[0] === !!hostCfg.draft ? ' class="on"' : '') + '>' + o[1] + '</button>').join('') + '</div></div>';
        const list = []; for (let i = 0; i < hostCfg.nP; i++) list.push({ type: i ? hostCfg.types[i] : 'host', name: i ? (hostCfg.types[i] === 'ai' ? 'Automa ' + i : 'posto per un amico') : (nm || 'Tu') });
        h += '<div class="nseats">' + seatRowsHTML(list, true) + '</div>';
        h += '<p class="small">Il gioco gira sul tuo computer: tienilo aperto per tutta la partita. Gli automi giocano da te.</p>';
        h += '<div class="btns"><button class="go" id="nOpen">Apri la stanza</button></div>';
      } else {
        const ready = seats.every(s => s.type !== 'remote' || isOpen(s.conn));
        h += '<div class="ncode"><span class="small">Codice della stanza</span><b id="nCode">' + esc(code || '…') + '</b><button class="btn" id="nCopy">Copia</button></div>';
        h += '<p class="small">Manda il codice agli altri: aprono il gioco, scelgono <b>Entra in una stanza</b> e lo scrivono. Devono avere la stessa versione della cartella del gioco.</p>';
        if (hostCfg.intro) h += '<p class="small">Partita introduttiva: tutti con la plancia S e la famiglia The Heirs.</p>';
        h += '<div class="nseats">' + seatRowsHTML(lobbyPublic().seats, false) + '</div>';
        h += '<div class="btns"><button class="go" id="nStart"' + (ready && peer && peer.open ? '' : ' disabled') + '>' + (ready ? 'Inizia la partita' : 'Aspetto i giocatori…') + '</button><button class="btn" id="nLeave">Chiudi la stanza</button></div>';
      }
    } else {
      const inRoom = role === 'guest';
      if (!inRoom) {
        const last = store.get('last', {}) || {};
        h += '<label>Codice della stanza <input id="nJCode" maxlength="8" value="' + esc(last.code || '') + '" placeholder="es. K7M2Q" style="text-transform:uppercase;letter-spacing:.15em;font-weight:800"></label>';
        h += '<label>Il tuo nome <input id="nJName" maxlength="24" value="' + esc(last.name || store.get('name', '') || '') + '" placeholder="es. Luca"></label>';
        h += '<p class="small">Se rientri dopo una disconnessione usa lo stesso nome: riprendi il tuo posto.</p>';
        h += '<div class="btns"><button class="go" id="nJoin">Entra</button></div>';
      } else {
        h += '<div class="ncode"><span class="small">Codice</span><b>' + esc(code) + '</b></div>';
        if (lobbyInfo) h += (lobbyInfo.intro ? '<p class="small">Partita introduttiva: tutti con la plancia S e la famiglia The Heirs.</p>' : '') + '<div class="nseats">' + seatRowsHTML(lobbyInfo.seats, false) + '</div><p class="small">Aspetta che chi ospita inizi la partita.</p>';
        h += '<div class="btns"><button class="btn" id="nLeave">Esci dalla stanza</button></div>';
      }
    }
    if (status) h += '<p class="nstatus">' + esc(status) + '</p>';
    box.innerHTML = h;
    const q = s => box.querySelector(s);
    q('#nClose').onclick = closeModal;
    box.querySelectorAll('[data-nnp]').forEach(b => b.onclick = () => { saveName(); hostCfg.nP = +b.dataset.nnp; drawModal(); });
    box.querySelectorAll('#nIntro button').forEach(b => b.onclick = () => { saveName(); hostCfg.intro = b.dataset.v === '1'; drawModal(); });
    box.querySelectorAll('#nDraft button').forEach(b => b.onclick = () => { saveName(); hostCfg.draft = b.dataset.v === '1'; drawModal(); });
    box.querySelectorAll('[data-nseat] button').forEach(b => b.onclick = () => { saveName(); hostCfg.types[+b.parentElement.dataset.nseat] = b.dataset.v; drawModal(); });
    if (q('#nOpen')) q('#nOpen').onclick = () => {
      saveName();
      const nm = cleanName(store.get('name', '') || 'Giocatore 1');
      leave(true); role = 'host'; started = false;
      seats = []; for (let i = 0; i < hostCfg.nP; i++) { const t = i ? hostCfg.types[i] : 'host'; seats.push({ type: t, name: i === 0 ? nm : t === 'ai' ? 'Automa ' + i : '', token: null, conn: null }); }
      if (!seats.some(s => s.type === 'remote')) { setStatus('Serve almeno un posto per un amico online (altrimenti usa la partita normale).'); role = null; seats = []; return; }
      openRoom(rnd(5));
      drawModal();
    };
    if (q('#nCopy')) q('#nCopy').onclick = () => { const t = code; const done = () => setStatus('Codice copiato: ' + t); if (navigator.clipboard) navigator.clipboard.writeText(t).then(done, () => setStatus('Copia a mano il codice: ' + t)); else setStatus('Copia a mano il codice: ' + t); };
    if (q('#nStart')) q('#nStart').onclick = () => { broadcastLobby(); hostStart(); };
    if (q('#nLeave')) q('#nLeave').onclick = () => { leave(); setStatus(''); drawModal(); };
    if (q('#nJoin')) q('#nJoin').onclick = () => {
      const c = q('#nJCode').value, n = q('#nJName').value;
      if (!c.trim()) return setStatus('Scrivi il codice della stanza.');
      if (!n.trim()) return setStatus('Scrivi il tuo nome.');
      store.set('name', cleanName(n)); join(c, n);
    };
    const inp = q('#nJCode') || q('#nName'); if (inp && document.activeElement === document.body) inp.focus();
  }
  function saveName() { const i = document.getElementById('nName'); if (i) store.set('name', cleanName(i.value)); }

  // ---------- pulsanti nella schermata iniziale ----------
  function installHome() {
    const menu = document.querySelector('.home-menu'); if (!menu || document.getElementById('hNetHost')) return;
    const wrap = document.createElement('div'); wrap.className = 'home-net';
    wrap.innerHTML = '<button class="hbtn" id="hNetHost"><img src="icons/meeple.png" alt="">Crea stanza online</button><button class="hbtn" id="hNetJoin"><img src="icons/famiglia.png" alt="">Entra in una stanza</button>';
    menu.parentNode.insertBefore(wrap, menu);
    document.getElementById('hNetHost').onclick = () => { if (role === 'guest') leave(); openModal('host'); };
    document.getElementById('hNetJoin').onclick = () => { if (role === 'host') { if (!confirm('Stai ospitando una stanza: vuoi chiuderla?')) return; leave(); } openModal('join'); };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installHome); else installHome();
  window.addEventListener('beforeunload', () => { if (role === 'host') seats.forEach(s => isOpen(s.conn) && send(s.conn, { t: 'ping' })); });

  return {
    get role() { return role; },
    get mySeat() { return role === 'guest' ? mySeat : 0; },
    active: () => role === 'host' ? started : role === 'guest' ? gotState : false,
    isRemoteSeat: pid => role === 'host' && started && !!seats[pid] && seats[pid].type === 'remote',
    remoteAsk, resumeHost, leave, waitInfo, seatTag,
    requestUndo() { if (role === 'guest' && isOpen(hostConn) && PENDING) send(hostConn, { t: 'undoTurn' }); },
    pendingPids: () => Object.keys(rps).map(Number),
    dirty, afterRender() { if (role === 'host') dirty(); drawBar(); },
    _debug: () => ({ role, code, started, fp: FP, turn: !!TURN_URL, ice: iceServers.length, peerOpen: !!(peer && peer.open), peerId: peer && peer.id, conn: hostConn ? { open: hostConn.open, ice: iceState(hostConn) } : null, hostConns: seats.map(s => s.conn ? iceState(s.conn) : null), seats: seats.map(s => ({ type: s.type, name: s.name, on: isOpen(s.conn) })), rps: Object.keys(rps), mySeat, welcomed, gotState, status }),
  };
})();
