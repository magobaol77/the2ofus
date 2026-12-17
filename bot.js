// Happy Family – automa (bot) che gioca con le regole complete.
// Per ogni scelta simula ogni opzione con il motore vero, dal punto in cui si trova,
// fino alla fine del round (avversari giocati con la politica rapida), poi valuta lo stato con una funzione a pesi.
// Le carte future vengono rimescolate nella simulazione: il bot non "vede" il mazzo.
// v2 (01/12): punta alle milestone. v3 (01/12): parchi (chiudere/rubare), scelte di dettaglio, orizzonte fino a fine round,
// affinità con la famiglia, più simulazioni per mossa. v4 (01/12): il denaro non satura più a 40 monete (rendita), equilibrio tra i due lavoratori.
// Misurato (2 giocatori): v2 batte v1 77%, v3 batte v2 65%, correzione denaro +8,5 PV sulla v3.
'use strict';
const BOT_DEFAULT_WEIGHTS = {
  coin: 0.35, coinK: 150, income: 0.8, cardInc: 0.35, hand: 1.0, jolly: 0.7, icon: 0.22, distinct: 0.1,
  tree: 0, parkLead: 0, benefit: 1.8, culture: 0.45, stressHigh: 0.4,
  upJolly: 2, upPesca: 2, upMano: 1, kidCharge: 1, opp: 1, rPerMs: 2, noise: 0.05,
  roomCell: 1.0, houseProg: 0, chainTurns: 2, targetRounds: 7, earlyIncome: 0, roomInc: 0.45, dreamReady: 1.4,
  msProg: 0, msEarly: 0, parkDanger: 0.5, iconConc: 0.12, blockRisk: 0.5,
  // v2/v3: per tornare alla v1 metti a 0 rMode, msVal, msNext, houseV2, treeV2, polV2, famW, horizon; sampleMul 1, wPow 0, coinK 40; houseProg 4, targetRounds 0, tree 0.8, parkLead 1
  rMode: 1,        // 1 = durata stimata dalla durata attesa e dal leader in milestone, non dal ritmo lento osservato
  msVal: 7,        // valore di ogni milestone collocata (oltre ai PV della riga): tempo, corsa alla fine partita
  msNext: 5.5,       // avanzamento verso la prossima milestone di ogni fonte (parchi, casa, Sogni, Cultura 13, Stress 1)
  roomHand: 0,     // v2: valore in mano delle Stanze piazzabili, in proporzione alle caselle che coprono nelle aree incomplete
  houseV2: 1,      // v2: piazzamento in casa che completa le aree (evita la zona bianca senza bonus)
  treeV2: 1,       // v3: gli alberi valgono solo come probabilità di vincere il parco (chiudere/rubare un parco non 'perde' alberi)
  msFirst: 0,      // v3: bonus per la prima milestone di ogni linea (parchi, casa, Sogni): giocare in orizzontale
  polV2: 1,        // v3: scelte di dettaglio (Hobby, parco, Upgrade) consapevoli di milestone e parchi
  famW: 1.5,
  msMoney: 1,      // v4: la milestone della rendita a 30 conta nell'avanzamento (peso relativo alle altre fonti)
  wPow: 1,         // v4: forza dell'azione migliore di OGNI lavoratore: due lavoratori utili, non uno solo
  horizon: 1,      // v3: simula fino a fine round (1) o solo fino a fine turno (0)
  sampleMul: 2,    // v3: moltiplicatore delle simulazioni per opzione (più alto = più forte e più lento)         // v3: affinità con il potere della propria famiglia (carte e tableau che lo attivano)
  msNextPow: 1.5,    // curvatura: >1 premia di più quando si è vicini alla soglia
};
const Bot = {
  busy: false,
  weights: {},
  maxRollouts: 90,
  stats: { decisions: 0, rollouts: 0, ms: 0 },
  base: null,
  W(pid) { return Object.assign({}, BOT_DEFAULT_WEIGHTS, typeof BOT_TRAINED_WEIGHTS !== 'undefined' ? BOT_TRAINED_WEIGHTS : {}, this.base || {}, this.weights[pid] || {}); },
};

function botRoundsLeft(w) {
  if (G.phase === 'over' || G.phase === 'final' || G.endTrigger != null) return 0;
  const mx = Math.max(...G.players.map(p => p.milestonesPlaced));
  if (w.rMode >= 0.5) {
    // durata attesa (targetRounds) e milestone del leader: chi è a 5 chiude presto, qualunque sia il ritmo
    const T = w.targetRounds || 7;
    return Math.max(0.5, Math.min(T + 0.5 - G.round, (6 - mx) * 1.3, 12));
  }
  const pace = mx > 0 ? Math.max(1, G.round / mx) : w.rPerMs;
  let R = Math.max(0.5, Math.min(12, (6 - mx) * Math.min(4, pace)));
  if (w.targetRounds) R = Math.min(R, Math.max(0.5, w.targetRounds + 0.5 - G.round));
  return R;
}
// v3: quanto una carta attiva il potere continuo della famiglia (0 = nulla)
function botFamAff(p, c) {
  if (c.kind === 'dream') return 0;
  const d = cardData(c); const ic = d.icone || [];
  switch (p.family) {
    case 'The Builders': return c.kind === 'room' ? 1 : 0;
    case 'The Selfstarters': return c.kind === 'prof' ? 0.5 : 0;
    case 'The Leaders': return ic.filter(i => i === 'Leadership').length;
    case 'The Dreamers': return ic.filter(i => i === 'Creatività').length;
    case 'The Socials': return (d.beneficio || (d.benefici || []).length) ? 1 : 0;
    case 'The Savers': { const L = logicOf(c.name); return JSON.stringify(L.imm || []).includes('income') ? 1 : 0; }
    case 'The Brightwoods': { const L = logicOf(c.name); return JSON.stringify(L.imm || L.rendita || []).includes('culture') ? 1 : 0; }
    case 'The Brighton': { const L = logicOf(c.name); return JSON.stringify(L.imm || []).includes('upgrade') ? 1 : 0; }
    case 'The Greenfields': { const L = logicOf(c.name); return JSON.stringify(L.imm || L.rendita || []).includes('trees') ? 0.7 : 0; }
    case 'The Adaptives': return d.prereq ? 0.7 : 0;
  }
  return 0;
}
function botFamTableau(p) { let n = 0; for (const c of allTableauCards(p)) n += botFamAff(p, c); return n; }
function botCardValue(p, c) {
  if (c.kind === 'dream') return 2;
  const d = cardData(c); const L = logicOf(c.name);
  let v = (typeof d.pv === 'number' ? d.pv : 0) + d.icone.length * 1.6 + (L.imm ? 1.5 : 0) + (L.rendita ? 2 : 0) + (L.end ? 2 : 0) + ((d.beneficio || (d.benefici || []).length) ? 1 : 0) - d.costo * 0.12;
  if (canPlay(p, c, 0)) v += 1;
  { const W = Bot.W(p.id); if (W.famW) v += botFamAff(p, c) * W.famW * 2; }
  if (c.kind === 'room') { const W = Bot.W(p.id); if (W.roomCell) v += (d.dim || 0) * W.roomCell + (p.msGot.house < 3 && d.dim > 0 ? W.roomCell : 0); }
  return v;
}
function botEvalPlayer(p, R, w) {
  const f = Math.min(1, R / 3);
  let v = liveScore(p);
  const early = 1 + (w.earlyIncome || 0) * Math.max(0, Math.min(1, (R - 3) / 5));
  const money = p.coins * Math.min(1, R / 1.5) + p.income * Math.min(R, 8) * w.income * early;
  v += w.coin * w.coinK * (1 - Math.exp(-money / w.coinK));
  const [d, s] = CARD_INCOME[p.cardInc]; v += (d - 0.5 * s) * R * w.cardInc;
  {
    const lim = handLimit(p);
    const free = w.roomHand && p.msGot.house < 3 ? botFreeAreaCells(p) : 0;
    const hv = p.hand.map(c => { let x = c.kind === 'dream' ? 0.6 : (canPlay(p, c, 0) ? 1.3 : 0.8); if (free && c.kind === 'room') { const d = cardData(c); if (d.dim > 0) x += w.roomHand * Math.min(d.dim, free) / 3; } return x; }).sort((a, b) => b - a).slice(0, lim);
    v += hv.reduce((a, b) => a + b, 0) * w.hand * f;
  }
  v += p.jolly * w.jolly * f;
  for (let k = 0; k < 2; k++) {
    const iw = iconsW(p, k);
    v += ICONS.reduce((a, i) => a + Math.min(5, iw[i]), 0) * w.icon * R;
    if (w.iconConc) v += ICONS.reduce((a, i) => { const n = Math.min(5, iw[i]); return a + n * (n - 1) / 2; }, 0) * w.iconConc * Math.min(R, 6);
  }
  if (w.roomInc) v += p.rooms.filter(c => logicOf(c.name).rendita).length * w.roomInc * Math.min(R, 8);
  if (w.dreamReady && MEDAL_LEVELS.some(l => p.medals[l].some(Boolean))) {
    const names = G.dreams.filter(d => !Object.values(d.spots).includes(p.id)).map(d => d.card.name).concat(p.hand.filter(c => c.kind === 'dream').map(c => c.name));
    const ready = names.filter(n => bestDreamLevel(p, n) >= 0).length;
    v += Math.min(2, ready) * w.dreamReady * f;
  }
  if (w.msProg) {
    const prog = (steps, got, cur) => { if (got >= steps.length) return 0; const prev = got ? steps[got - 1] : 0; return Math.max(0, Math.min(1, (cur - prev) / (steps[got] - prev))); };
    v += (prog(MILESTONE_SOURCES.parks, p.msGot.parks, p.parksJoined) + prog(MILESTONE_SOURCES.house, p.msGot.house, areasCompleted(p)) + prog(MILESTONE_SOURCES.dreams, p.msGot.dreams, p.medalsPlaced.length)) * w.msProg * f;
  }
  if (w.msEarly) v += p.milestonesPlaced * w.msEarly * Math.min(1, R / 4);
  if (w.msVal) v += p.milestonesPlaced * w.msVal;
  if (w.famW) v += botFamTableau(p) * w.famW;
  if (w.wPow) for (let k = 0; k < 2; k++) {
    const iw = iconsW(p, k); let s = Math.floor(distinctW(p, k) / 2);
    for (const a of ICONS) s = Math.max(s, Math.min(5, iw[a]));
    v += Math.sqrt(s) * w.wPow * Math.min(R, 6);
  }
  if (w.msNext) v += botMsNext(p, w) * w.msNext * Math.max(0.3, f);
  if (w.msFirst) { const firsts = (p.msGot.parks > 0) + (p.msGot.house > 0) + (p.msGot.dreams > 0); v += firsts * w.msFirst; }
  if (w.houseProg && p.msGot.house < 3) {
    let best = 0;
    for (const t of ['B', 'G', 'V']) { let tot = 0, cov = 0; for (let r = 0; r < 6; r++) for (let c = 0; c < 6; c++) if (houseType(p, r, c) === t) { tot++; if (p.house[r][c]) cov++; } if (tot && cov < tot) best = Math.max(best, cov / tot); }
    v += best * best * w.houseProg * f;
  }
  v += Math.max(distinctW(p, 0), distinctW(p, 1)) * w.distinct * R;
  for (const pk of G.parks.visible) {
    if (!pk) continue; const t = pk.trees[p.id] || 0; if (!t) continue;
    const others = Object.entries(pk.trees).filter(([k]) => +k !== p.id).map(([, x]) => x);
    if (w.treeV2) {
      // valore atteso del parco: PV + avanzamento milestone, pesato per probabilità di vincerlo e vicinanza alla chiusura
      const mo = Math.max(0, ...others), fill = Math.min(1, totalTrees(pk) / PARK[pk.id].sogliaInaugurazione);
      const pw = t > mo ? 0.85 : t === mo ? 0.5 : Math.max(0, 0.3 - 0.1 * (mo - t));
      v += pw * (PARK[pk.id].pv + 2) * (0.4 + 0.6 * fill) * w.treeV2 * Math.max(0.5, f);
      continue;
    }
    v += t * w.tree * f;
    if (t >= Math.max(0, ...others)) v += PARK[pk.id].pv * w.parkLead * Math.min(1, totalTrees(pk) / PARK[pk.id].sogliaInaugurazione);
  }
  v += BENEFITS.filter(b => p.benefits[b]).length * w.benefit * f;
  v += p.culture * w.culture * f;
  v -= Math.max(0, p.stress - 12) * w.stressHigh * f;
  v += ((p.upgrades.jolly - 1) * w.upJolly + (p.upgrades.pesca - 1) * w.upPesca + (p.upgrades.mano - 1) * w.upMano) * f;
  if (p.famSlots.child2) v += p.kidCharges * w.kidCharge * f;
  return v;
}
// avanzamento verso la prossima milestone di ciascuna fonte (0..1 ciascuna)
function botMsNext(p, w) {
  const pw = w.msNextPow || 1;
  const step = (steps, got, cur) => { if (got >= steps.length) return 0; const prev = got ? steps[got - 1] : 0; return Math.max(0, Math.min(1, (cur - prev) / (steps[got] - prev))); };
  let tot = 0;
  let exp = p.parksJoined;
  for (const pk of G.parks.visible) {
    if (!pk) continue; const t = pk.trees[p.id] || 0; if (!t) continue;
    const others = Math.max(0, ...Object.entries(pk.trees).filter(([k]) => +k !== p.id).map(([, x]) => x));
    if (t >= others) exp += 0.85 * Math.min(1, totalTrees(pk) / PARK[pk.id].sogliaInaugurazione);
  }
  tot += Math.pow(step(MILESTONE_SOURCES.parks, p.msGot.parks, exp), pw);
  if (p.msGot.house < 3) {
    let best = 0;
    for (const t of ['B', 'G', 'V']) { let n = 0, cov = 0; for (let r = 0; r < 6; r++) for (let c = 0; c < 6; c++) if (houseType(p, r, c) === t) { n++; if (p.house[r][c]) cov++; } if (n && cov < n) best = Math.max(best, cov / n); }
    tot += Math.pow(best, pw);
  }
  if (p.msGot.dreams < 3) {
    let ready = 0;
    if (MEDAL_LEVELS.some(l => p.medals[l].some(Boolean))) {
      const names = G.dreams.filter(d => !Object.values(d.spots).includes(p.id)).map(d => d.card.name).concat(p.hand.filter(c => c.kind === 'dream').map(c => c.name));
      ready = names.some(n => bestDreamLevel(p, n) >= 0) ? 0.6 : 0;
    }
    tot += Math.pow(step(MILESTONE_SOURCES.dreams, p.msGot.dreams, p.medalsPlaced.length + ready), pw);
  }
  if (!p.msGot.culture && p.culture >= 7) tot += Math.pow((p.culture - 7) / 6, pw);
  if (!p.msGot.stress && p.stress <= 8) tot += Math.pow((9 - p.stress) / 8, pw);
  // rendita denaro a 30: milestone anche a metà/fine partita
  if (w.msMoney && !p.msGot.money && p.income >= 12) tot += w.msMoney * Math.pow((p.income - 12) / (MONEY_MILESTONE - 12), pw);
  return tot;
}
function botRisks(p, R, w) {
  let r = 0;
  if (w.parkDanger) for (const pk of G.parks.visible) {
    if (!pk) continue; const d = PARK[pk.id]; const rem = d.sogliaInaugurazione - totalTrees(pk);
    let worst = 0;
    for (const q of G.players) {
      if (q.id === p.id || G.passed.includes(q.id) || q.trees <= 0) continue;
      const others = Math.max(0, ...G.players.filter(o => o.id !== q.id).map(o => pk.trees[o.id] || 0));
      const need = Math.max(rem, others - (pk.trees[q.id] || 0), 1);
      if (need <= 2 && need <= q.trees) worst = Math.max(worst, need === 1 ? 1 : 0.6);
    }
    r += worst * w.parkDanger * (d.pv + 3);
  }
  if (w.blockRisk && G.phase === 'actions') {
    const others = G.players.filter(q => q.id !== p.id && !G.passed.includes(q.id)).length;
    for (let k = 0; k < 2; k++) {
      if (!p.workersAvail[k]) continue;
      let s = 0;
      for (const sd of G.spaceDefs) if (!G.spaces[sd.id]) for (const a of sd.actions) s = Math.max(s, a === 'DayOut' ? Math.floor(distinctW(p, k) / 2) : Math.min(5, iconsW(p, k)[a]));
      if (s >= 3) r += w.blockRisk * (s - 2) * others;
    }
  }
  return r;
}
function botEval(pid, w) {
  const R = botRoundsLeft(w);
  const me = botEvalPlayer(P(pid), R, w) - botRisks(P(pid), R, w);
  const others = G.players.filter(q => q.id !== pid).map(q => botEvalPlayer(q, R, w));
  return me - (others.length ? w.opp * Math.max(...others) : 0);
}

function botPolicy(pid, pr) {
  const p = P(pid);
  if (pr.type === 'multi') {
    const keep = /tenere|tieni/i.test(pr.title);
    const sc = pr.options.map((o, i) => ({ i, v: o.card ? botCardValue(p, o.card) : 0 }));
    sc.sort((a, b) => keep ? b.v - a.v : a.v - b.v);
    return sc.slice(0, pr.min).map(x => pr.options[x.i].value);
  }
  if (pr.type === 'house') return botHouseHeuristic(p, pr.placements);
  if (pr.type === 'setup') return { keep: botBestKeep(p, pr), family: 0 };
  const en = pr.options.map((o, i) => Object.assign({ i }, o)).filter(o => !o.disabled);
  if (!en.length) return pr.options[0].value;
  const t = pr.title || '';
  const pick = fn => { let best = en[0], bv = -1e9; for (const o of en) { const v = fn(o); if (v > bv) { bv = v; best = o; } } return best.value; };
  if (pr.turnMenu) {
    const np = en.filter(o => o.value.t !== 'pass'); if (!np.length) return en[0].value;
    return pick(o => { const v = o.value; if (v.t === 'hobby') return hobbyPrice(p) <= 2 ? 3.5 - hobbyPrice(p) * 0.5 : 1; if (v.t === 'coins') return 0.5; if (v.t !== 'place') return 0; return (v.a === 'DayOut' ? distinctW(p, v.w) / 2 : Math.min(5, iconsW(p, v.w)[v.a])) + 0.1; });
  }
  if (/carta da giocare/.test(t)) return pick(o => o.value === 'none' ? -5 : o.card ? botCardValue(p, o.card) : 0);
  if (/Sotto quale lavoratore/.test(t)) return pick(o => -distinctW(p, o.value));
  if (/Prendi una carta|Pesca|prendi una carta/.test(t)) return pick(o => o.value === 'deck' ? 2.5 : o.card ? botCardValue(p, o.card) - displayCost(p, o.value) * 0.35 : 0);
  if (/Upgrade/.test(t)) return pick(o => ({ jolly: 4, pesca: 3, mano: 2, verde: 1 }[o.value] || 0));
  if (/Azione Hobby/.test(t)) return pick(o => ({ medal: 6, play: 5, tree: 4, pick: 3, draw: 2, jolly: 1 }[HOBBY_MENU[o.value].id] || 0));
  if (/gettone Beneficio/.test(t)) return pick(o => /nuovo/.test(o.label) ? 2 : /girare/.test(o.label) ? 1 : 0);
  if (/disco medaglia/.test(t)) return pick(o => { const m = o.label.match(/da (\d+) PV/); return m ? +m[1] : 0; });
  if (/Sogno e livello/.test(t)) return pick(o => /oro/.test(o.label) ? 3 : /argento/.test(o.label) ? 2 : 1);
  if (pr.context === 'park' && Bot.W(pid).polV2) {
    const m = t.match(/Pianta (\d+)/); const n = m ? +m[1] : 1;
    return pick(o => { const pk = G.parks.visible[o.value]; if (!pk) return -9; const d = PARK[pk.id]; const mine = (pk.trees[pid] || 0) + n;
      const mo = Math.max(0, ...Object.entries(pk.trees).filter(([k]) => +k !== pid).map(([, x]) => x)); const tot = totalTrees(pk) + n;
      let v = 0; if (tot >= d.sogliaInaugurazione) v = mine >= mo ? 20 + d.pv : -10; // chiudo: lo vinco (parità = chi è di turno) oppure lo regalo
      else v = (mine > mo ? 5 : mine === mo ? 3 : -2) + tot / d.sogliaInaugurazione + d.pv * 0.3;
      if (!pk.trees[pid] && (pk.trees[pid] || 0) + n >= d.sogliaPersonale) v += 2; // bonus personale
      return v; });
  }
  if (/Azione Hobby/.test(t) && Bot.W(pid).polV2) return pick(o => { const id = HOBBY_MENU[o.value].id;
    if (id === 'medal') return 10;
    if (id === 'play') return 6;
    if (id === 'tree') { // utile solo se chiude/ruba un parco o dà il bonus personale
      let b = 0; for (const pk of G.parks.visible) { if (!pk) continue; const d = PARK[pk.id]; const mine = (pk.trees[pid] || 0) + 1; const mo = Math.max(0, ...Object.entries(pk.trees).filter(([k]) => +k !== pid).map(([, x]) => x));
        if (totalTrees(pk) + 1 >= d.sogliaInaugurazione && mine >= mo) b = Math.max(b, 9); else if (mine === d.sogliaPersonale) b = Math.max(b, 5); else if (mine > mo) b = Math.max(b, 3); }
      return b || 1; }
    return { pick: 4, draw: 3.5, jolly: 2 }[id] || 0; });
  if (pr.context === 'park') return pick(o => { const pk = G.parks.visible[o.value]; if (!pk) return 0; const mine = pk.trees[pid] || 0; return mine * 2 + totalTrees(pk) / PARK[pk.id].sogliaInaugurazione; });
  return pick(o => (o.value === 'none' || o.value === -1 || o.value === 0 && o.label === 'No' || o.value === null || o.label === 'Basta' || o.label === 'No') ? -1 : 1 - o.i * 0.01);
}
function botBestKeep(p, pr) {
  return pr.options.map(o => ({ v: botCardValue(p, o.card), id: o.value })).sort((a, b) => b.v - a.v).slice(0, pr.keepN).map(x => x.id);
}
function botFreeAreaCells(p) { let n = 0; for (let r = 0; r < 6; r++) for (let c = 0; c < 6; c++) if (!p.house[r][c] && houseType(p, r, c) !== 'W') n++; return n; }
function botAreaFrac(p) { const o = {}; for (const t of ['B', 'G', 'V']) { let n = 0, cov = 0; for (let r = 0; r < 6; r++) for (let c = 0; c < 6; c++) if (houseType(p, r, c) === t) { n++; if (p.house[r][c]) cov++; } o[t] = { n, cov }; } return o; }
function botPlacementScore(p, cells, fr) {
  let v = 0;
  const add = {};
  for (const [y, x] of cells) {
    const b = HOUSE_BONUS[p.board][y + ',' + x];
    if (b) v += 2;
    const t = houseType(p, y, x);
    if (t === 'W') { if (!b) v -= 1.5; }
    else { add[t] = (add[t] || 0) + 1; v += 1 + 3 * fr[t].cov / fr[t].n; }
    for (const [dy, dx] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const yy = y + dy, xx = x + dx; if (yy < 0 || yy > 5 || xx < 0 || xx > 5) v += 0.3; else if (p.house[yy][xx]) v += 0.5; }
  }
  for (const t in add) if (fr[t].cov < fr[t].n && fr[t].cov + add[t] >= fr[t].n) v += 8; // completa un'area
  return v;
}
function botHouseHeuristic(p, placements) {
  if (Bot.W(p.id).houseV2) { const fr = botAreaFrac(p); let best = 0, bv = -1e9; placements.forEach((cells, i) => { const v = botPlacementScore(p, cells, fr); if (v > bv) { bv = v; best = i; } }); return best; }
  let best = 0, bv = -1e9;
  placements.forEach((cells, i) => {
    let v = 0;
    for (const [y, x] of cells) {
      if (HOUSE_BONUS[p.board][y + ',' + x]) v += 2;
      for (const [dy, dx] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const yy = y + dy, xx = x + dx; if (yy < 0 || yy > 5 || xx < 0 || xx > 5) v += 0.3; else if (p.house[yy][xx]) v += 0.5; }
    }
    if (v > bv) { bv = v; best = i; }
  });
  return best;
}

function botHideFuture() {
  G.rngState = (Math.random() * 4294967296) >>> 0;
  shuffle(G.deck); shuffle(G.parks.stack);
}
async function botRollout(snap, before, k, cand, pid, title, w) {
  const realG = G, ra = IO.ask, ru = IO.update, rl = IO.log;
  let n = 0, ok = true;
  G = JSON.parse(snap); G._answers = []; G._decisions = 0;
  IO.update = () => { }; IO.log = () => { };
  IO.ask = (qpid, pr) => {
    const i = n++;
    if (i < k) return Promise.resolve(before[i]);
    if (i === k) { if (pr.title !== title) ok = false; botHideFuture(); return Promise.resolve(cand); }
    if (n > 600) return Promise.reject(new Error('bot: troppe richieste'));
    return Promise.resolve(botPolicy(qpid, pr));
  };
  let val = -1e9;
  try {
    await step();
    for (let t = 0; t < (w.chainTurns || 0) && ok && G.phase === 'actions'; t++) { const nx = nextActive(); if (!nx || nx.pid !== pid) break; await step(); }
    // v3: orizzonte lungo, si gioca (con la politica rapida) fino a fine round, avversari compresi
    if (w.horizon) { const r0 = G.round; for (let t = 0; t < 12 && ok && G.phase === 'actions' && G.round === r0; t++) await step(); }
    if (ok && n > k) val = botEval(pid, w);
  }
  catch (e) { val = -1e9; }
  finally { G = realG; IO.ask = ra; IO.update = ru; IO.log = rl; }
  Bot.stats.rollouts++;
  return val;
}
function botCandidates(pid, pr) {
  const p = P(pid);
  if (pr.type === 'setup') { const keep = botBestKeep(p, pr); return pr.families.map((f, i) => ({ keep, family: i })); }
  if (pr.draft) return [pr.options.map(o => ({ v: botCardValue(p, o.card), id: o.value })).sort((a, b) => b.v - a.v)[0].id];
  if (pr.type === 'house') {
    let idx = pr.placements.map((_, i) => i);
    if (idx.length > 40) {
      const fr = Bot.W(pid).houseV2 ? botAreaFrac(p) : null;
      const sc = idx.map(i => { let v = 0; if (fr) v = botPlacementScore(p, pr.placements[i], fr); else for (const [y, x] of pr.placements[i]) if (HOUSE_BONUS[p.board][y + ',' + x]) v++; return { i, v: v + Math.random() * 0.5 }; });
      idx = sc.sort((a, b) => b.v - a.v).slice(0, 40).map(x => x.i);
    }
    return idx;
  }
  const out = [];
  for (const o of pr.options) {
    if (o.disabled) continue;
    if (pr.turnMenu && o.value.t === 'place') {
      const base = o.value.a === 'DayOut' ? distinctW(p, o.value.w) : iconsW(p, o.value.w)[o.value.a];
      for (let j = 0; j <= jollyLeft(p) && (j === 0 || base + j <= (o.value.a === 'DayOut' ? 9 : 5)); j++) out.push(Object.assign({}, o.value, { j }));
    } else out.push(o.value);
  }
  return out;
}
Bot.decide = async function (pid, pr) {
  const t0 = Date.now(); Bot.stats.decisions++;
  if (pr.type === 'multi') return botPolicy(pid, pr);
  const cands = botCandidates(pid, pr);
  if (cands.length === 0) return botPolicy(pid, pr);
  if (cands.length === 1) return cands[0];
  const snap = HISTORY[HISTORY.length - 1];
  if (!snap) return botPolicy(pid, pr);
  const before = (G._answers || []).slice(); const k = before.length;
  const w = Bot.W(pid);
  const samples = Math.max(1, Math.round((cands.length <= 4 ? 3 : cands.length <= 12 ? 2 : 1) * (w.sampleMul || 1)));
  Bot.busy = true;
  let best = null, bv = -Infinity;
  try {
    for (const c of cands) {
      let s = 0; for (let r = 0; r < samples; r++) s += await botRollout(snap, before, k, c, pid, pr.title, w);
      const v = s / samples + Math.random() * w.noise;
      if (v > bv) { bv = v; best = c; }
    }
  } finally { Bot.busy = false; }
  Bot.stats.ms += Date.now() - t0;
  if (bv <= -1e8) return botPolicy(pid, pr);
  return best;
};
try { const sw = typeof localStorage !== 'undefined' && localStorage.getItem('happyfamily.botweights'); if (sw) Bot.base = JSON.parse(sw); } catch (e) { }
if (typeof module !== 'undefined') module.exports = { Bot };
