// Authoritative game simulation. The host (or single-player client) owns the
// state, runs step() on a fixed tick and applies player commands. Everything
// in `state` except `state.map` is plain JSON so it can be sent to clients.
import { generateMap, pickCapitals } from './map.js';
import { GOVS, COMMON, CATEGORY_ROLE, findAbility } from './governments.js';
import { makeRng, makeName, dist, clamp } from './util.js';
import { runAI, aiConsiderProposal } from './ai.js';

export const HUMAN_COLORS = ['#2f7bff', '#1fb86a', '#f0b414', '#e0469f'];
export const AI_COLORS = ['#d9432f', '#8e4bd6', '#ef7d1a', '#17a2a2', '#8a6a3b', '#5b6b8a', '#b8325e', '#6f9a1d'];
export const NEUTRAL_COLOR = '#cfc6a8';
export const WIN_SHARE = 0.7;

const TYPE = {
  capital: { troops: 2.0, gold: 3.0, label: 'Capital' },
  town: { troops: 1.0, gold: 1.0, label: 'Town' },
  farm: { troops: 1.4, gold: 0.6, label: 'Farmland' },
  industry: { troops: 0.7, gold: 2.4, label: 'Industrial' },
  port: { troops: 0.9, gold: 1.8, label: 'Port' },
};
export const TYPE_INFO = TYPE;

export const DIFFICULTY = {
  easy: { label: 'Easy', aiInterval: 2.6, aiProd: 0.85, aiAggro: 0.6, grace: 150 },
  normal: { label: 'Normal', aiInterval: 1.7, aiProd: 1.0, aiAggro: 1.0, grace: 90 },
  hard: { label: 'Hard', aiInterval: 1.0, aiProd: 1.2, aiAggro: 1.4, grace: 45 },
};

const ARMY_SPEED = 60;
const TROOP_RATE = 0.55; // global pacing knob for troop growth

// ---------------------------------------------------------------- setup

/**
 * humans: [{ id, name, slot, role, gov, nationName }]
 * settings: { mode: 'coop'|'versus', aiCount, difficulty, mapSize, seed }
 */
export function createGame(settings, humans) {
  const seed = settings.seed ?? Math.floor(Math.random() * 1e9);
  const map = generateMap(seed, settings.mapSize);
  const rng = makeRng(seed ^ 0x5eed);

  const slots = [...new Set(humans.map((h) => h.slot))].sort((a, b) => a - b);
  const nationCount = slots.length + settings.aiCount;
  const caps = pickCapitals(map, nationCount, rng);

  const nations = [];
  slots.forEach((slot, i) => {
    const members = humans.filter((h) => h.slot === slot);
    const leader = members.find((m) => m.role === 'leader') || members[0];
    nations.push(makeNation(nations.length, {
      baseName: (leader.nationName || '').trim().slice(0, 24) || makeName(rng),
      gov: leader.gov || 'capitalism',
      color: HUMAN_COLORS[slot % HUMAN_COLORS.length],
      isAI: false,
      team: settings.mode === 'versus' ? i : 0,
      slot,
    }));
  });
  const govKeys = Object.keys(GOVS);
  for (let i = 0; i < settings.aiCount; i++) {
    nations.push(makeNation(nations.length, {
      baseName: makeName(rng),
      gov: rng.pick(govKeys),
      color: AI_COLORS[i % AI_COLORS.length],
      isAI: true,
      team: 100 + i,
    }));
  }

  const regions = map.regions.map((r) => ({
    owner: -1,
    troops: Math.round(14 + rng() * 26 + (r.type === 'industry' ? 10 : 0)),
    fort: 0,
    dev: 0,
  }));

  nations.forEach((n, i) => {
    const capId = caps[i];
    n.capital = capId;
    regions[capId].owner = i;
    regions[capId].troops = 45;
    regions[capId].fort = 1;
    const near = map.regions[capId].neighbors.filter((x) => regions[x].owner === -1).slice(0, 2);
    for (const x of near) { regions[x].owner = i; regions[x].troops = 15; }
  });

  const rel = nations.map((a) => nations.map((b) => (a.id === b.id ? 'self' : a.team === b.team ? 'ally' : 'war')));

  const players = {};
  for (const h of humans) {
    const nationId = slots.indexOf(h.slot);
    players[h.id] = { name: h.name, nation: nationId, role: h.role };
  }

  const state = {
    version: 1,
    seed,
    settings: { ...settings, seed },
    time: 0,
    regions,
    nations,
    rel,
    relSince: nations.map(() => nations.map(() => 0)),
    armies: [],
    nextId: 1,
    players,
    proposals: [],
    log: [],
    chat: [],
    pings: [],
    notices: [],
    eventTimer: 80,
    checkTimer: 1,
    winner: null,
  };
  Object.defineProperty(state, 'map', { value: map, enumerable: false, writable: true });
  addLog(state, 'The age of ideologies begins. Conquer the world!', 'good');
  return state;
}

function makeNation(id, o) {
  return {
    id, baseName: o.baseName, gov: o.gov, color: o.color, isAI: o.isAI, team: o.team, slot: o.slot ?? -1,
    gold: 200, income: 0, stability: GOVS[o.gov].passives.stabilityTarget, alive: true, capital: -1,
    buffs: {}, cooldowns: {}, electionTimer: 180, aiTimer: 2 + Math.random() * 2,
    stats: { captured: 0, lost: 0, peakRegions: 0 }, eliminatedAt: null,
  };
}

/** Rebuild a client-side state from a snapshot string (map regenerated from seed). */
export function fromSnapshot(json, cachedMap) {
  const s = JSON.parse(json);
  if (s.R) {
    s.regions = [];
    for (let i = 0; i < s.R.length; i += 4) s.regions.push({ owner: s.R[i], troops: s.R[i + 1], fort: s.R[i + 2], dev: s.R[i + 3] });
    delete s.R;
    s.armies = s.armies.map(([id, owner, troops, path, seg, t]) => ({ id, owner, troops, path, seg, t: t / 1000 }));
  }
  const map = cachedMap && cachedMap.seed === s.seed && cachedMap.sizeKey === s.settings.mapSize
    ? cachedMap : generateMap(s.seed, s.settings.mapSize);
  Object.defineProperty(s, 'map', { value: map, enumerable: false, writable: true });
  return s;
}

export function toSnapshot(state) {
  // Clients only display the recent log, so trim it to keep packets small.
  const slim = {
    ...state,
    log: state.log.slice(-10), chat: state.chat.slice(-10), notices: state.notices.slice(-6),
    relSince: undefined,
    regions: undefined,
    R: state.regions.flatMap((r) => [r.owner, Math.round(r.troops), r.fort, r.dev]),
    armies: state.armies.map((a) => [a.id, a.owner, Math.round(a.troops), a.path, a.seg, Math.round(a.t * 1000)]),
  };
  return JSON.stringify(slim, (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 10) / 10 : v));
}

// ---------------------------------------------------------------- queries

export function nationTitle(n) {
  return `${GOVS[n.gov].titles[0]} ${n.baseName}`;
}

export const rel = (state, a, b) => (a === b ? 'self' : a < 0 || b < 0 ? 'war' : state.rel[a][b]);
export const friendly = (state, a, b) => { const r = rel(state, a, b); return r === 'self' || r === 'ally'; };
export const hostileOwner = (state, me, owner) => owner === -1 || rel(state, me, owner) === 'war';

export function mods(state, n) {
  const p = GOVS[n.gov].passives;
  const t = state.time, b = n.buffs;
  const m = { ...p };
  if (b.plan > t) { m.troopMul *= 2; m.goldMul *= 2; }
  if (b.stimulus > t) { m.troopMul *= 1.5; m.goldMul *= 1.5; }
  if (b.march > t) { m.speedMul *= 1.6; m.attackMul *= 1.25; }
  if (b.trade > t) m.goldMul *= 1.4;
  if (b.coalition > t) { m.troopMul *= 0.75; m.goldMul *= 0.75; }
  if (n.isAI) { const d = DIFFICULTY[state.settings.difficulty] || DIFFICULTY.normal; m.troopMul *= d.aiProd; m.goldMul *= d.aiProd; }
  m.stabMul = 0.6 + 0.8 * (n.stability / 100);
  return m;
}

export function regionType(state, id) {
  const r = state.regions[id];
  if (r.owner >= 0 && state.nations[r.owner].capital === id) return 'capital';
  return state.map.regions[id].type;
}

export function defenseMultiplier(state, id) {
  const r = state.regions[id];
  if (r.owner < 0) return 1;
  const n = state.nations[r.owner];
  const m = mods(state, n);
  let d = m.defenseMul * (1 + 0.35 * r.fort);
  if (n.capital === id) {
    d *= n.gov === 'empire' ? 2 : 1.5;
    if (n.buffs.guard > state.time) d *= 4;
  }
  return d;
}

export function regionCap(state, id) {
  const r = state.regions[id];
  if (r.owner < 0) return 45;
  const n = state.nations[r.owner];
  const isCap = n.capital === id;
  return (isCap ? 300 : 150) * GOVS[n.gov].passives.capMul * (1 + 0.5 * r.dev);
}

export function nationRegions(state, nid) {
  const out = [];
  state.regions.forEach((r, i) => { if (r.owner === nid) out.push(i); });
  return out;
}

export function nationStrength(state, nid) {
  let s = 0;
  state.regions.forEach((r) => { if (r.owner === nid) s += r.troops + 10; });
  for (const a of state.armies) if (a.owner === nid) s += a.troops;
  return s;
}

/** Can this player act in this category? Unfilled roles fall back to the leader. */
export function can(state, playerId, category) {
  const p = state.players[playerId];
  if (!p) return false;
  const nation = state.nations[p.nation];
  if (!nation || !nation.alive) return false;
  if (category === 'chat') return true;
  const members = Object.values(state.players).filter((q) => q.nation === p.nation);
  const filled = new Set(members.map((q) => q.role));
  if (category === 'move') return p.role === 'leader' || p.role === 'general' || !filled.has('general') && !filled.has('leader');
  const role = CATEGORY_ROLE[category];
  if (p.role === role) return true;
  return p.role === 'leader' && !filled.has(role);
}

// ---------------------------------------------------------------- logging

export function addLog(state, text, kind = 'info', nations = []) {
  state.log.push({ t: Math.round(state.time), text, kind, nations });
  if (state.log.length > 60) state.log.splice(0, state.log.length - 60);
}

// ---------------------------------------------------------------- movement

export function findPath(state, nid, from, to) {
  if (from === to) return null;
  const map = state.map;
  const N = map.regions.length;
  const d = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const done = new Uint8Array(N);
  d[from] = 0;
  for (;;) {
    let u = -1, best = Infinity;
    for (let i = 0; i < N; i++) if (!done[i] && d[i] < best) { best = d[i]; u = i; }
    if (u < 0) return null;
    if (u === to) break;
    done[u] = 1;
    // Only travel through friendly territory; anything else must be the destination.
    if (u !== from && !friendly(state, nid, state.regions[u].owner)) continue;
    const ru = map.regions[u];
    for (const v of ru.links) {
      const w = dist(ru.cx, ru.cy, map.regions[v].cx, map.regions[v].cy);
      if (d[u] + w < d[v]) { d[v] = d[u] + w; prev[v] = u; }
    }
  }
  const path = [];
  for (let c = to; c >= 0; c = prev[c]) path.unshift(c);
  return path[0] === from ? path : null;
}

export function sendArmies(state, nid, fromIds, to, pct) {
  const target = state.regions[to];
  if (!target) return { ok: false, msg: 'No such region.' };
  const owner = target.owner;
  if (owner >= 0 && rel(state, nid, owner) === 'peace') {
    return { ok: false, msg: `You are at peace with ${nationTitle(state.nations[owner])}. Declare war first.` };
  }
  pct = clamp(pct || 0.5, 0.05, 1);
  let sent = 0;
  for (const from of fromIds) {
    const r = state.regions[from];
    if (!r || r.owner !== nid || from === to) continue;
    const n = Math.floor(r.troops * pct);
    if (n < 1) continue;
    const path = findPath(state, nid, from, to);
    if (!path) continue;
    r.troops -= n;
    state.armies.push({ id: state.nextId++, owner: nid, troops: n, path, seg: 0, t: 0 });
    sent += n;
  }
  return sent > 0 ? { ok: true, sent } : { ok: false, msg: 'No route or not enough troops.' };
}

export function armyPosition(state, a) {
  const R = state.map.regions;
  const p = R[a.path[a.seg]], q = R[a.path[Math.min(a.seg + 1, a.path.length - 1)]];
  return { x: p.cx + (q.cx - p.cx) * a.t, y: p.cy + (q.cy - p.cy) * a.t };
}

/** Advance armies along their paths; `resolve` is false on clients (prediction only). */
export function moveArmies(state, dt, resolve = true) {
  const R = state.map.regions;
  const keep = [];
  for (const a of state.armies) {
    const n = state.nations[a.owner];
    let remaining = ARMY_SPEED * (n ? mods(state, n).speedMul : 1) * dt;
    let alive = true;
    while (remaining > 0) {
      const p = R[a.path[a.seg]], q = R[a.path[a.seg + 1]];
      if (!q) { alive = false; break; }
      const len = Math.max(1, dist(p.cx, p.cy, q.cx, q.cy));
      const left = (1 - a.t) * len;
      if (remaining < left) { a.t += remaining / len; remaining = 0; break; }
      remaining -= left;
      a.seg++; a.t = 0;
      const node = a.path[a.seg];
      if (!resolve) { if (a.seg >= a.path.length - 1) { a.seg = a.path.length - 2; a.t = 1; break; } continue; }
      const last = a.seg >= a.path.length - 1;
      if (last || !friendly(state, a.owner, state.regions[node].owner)) {
        arrive(state, a, node);
        alive = false;
        break;
      }
    }
    if (alive) keep.push(a);
  }
  state.armies = keep;
}

function arrive(state, army, id) {
  const r = state.regions[id];
  const me = army.owner;
  if (!state.nations[me]?.alive) return;
  if (r.owner === me) { r.troops += army.troops; return; }
  if (r.owner >= 0 && rel(state, me, r.owner) === 'ally') { r.troops += army.troops; return; }
  if (r.owner >= 0 && rel(state, me, r.owner) === 'peace') {
    const home = state.regions[army.path[0]];
    if (home.owner === me) home.troops += army.troops; // treaty signed mid-march: go home
    return;
  }
  const atkMul = mods(state, state.nations[me]).attackMul;
  const atk = army.troops * atkMul;
  const defMul = defenseMultiplier(state, id);
  const def = r.troops * defMul;
  if (atk > def) {
    const remaining = Math.max(1, (atk - def) / atkMul);
    captureRegion(state, id, me);
    r.troops = remaining;
  } else {
    r.troops = Math.max(0, (def - atk) / defMul);
  }
}

export function captureRegion(state, id, newOwner) {
  const r = state.regions[id];
  const prev = r.owner;
  r.owner = newOwner;
  r.fort = Math.max(0, r.fort - 1);
  const winner = newOwner >= 0 ? state.nations[newOwner] : null;
  if (winner) { winner.stats.captured++; winner.stability = clamp(winner.stability + (prev >= 0 ? 1 : 0.5), 0, 100); }
  if (prev >= 0) {
    const loser = state.nations[prev];
    loser.stats.lost++;
    loser.stability = clamp(loser.stability - 2, 0, 100);
    if (loser.capital === id) {
      const loot = Math.floor(loser.gold * 0.5);
      loser.gold -= loot;
      if (winner) winner.gold += loot;
      loser.stability = clamp(loser.stability - 30, 0, 100);
      const rest = nationRegions(state, prev);
      if (rest.length) {
        loser.capital = rest.reduce((a, b) => (state.regions[a].troops >= state.regions[b].troops ? a : b));
        addLog(state, `${winner ? nationTitle(winner) : 'Rebels'} captured the capital of ${nationTitle(loser)}! The government flees to ${state.map.regions[loser.capital].name}.`, 'war', [prev, newOwner]);
      } else loser.capital = -1;
    }
    if (!nationRegions(state, prev).length) eliminate(state, prev, newOwner);
  }
}

function eliminate(state, nid, by) {
  const n = state.nations[nid];
  if (!n.alive) return;
  n.alive = false;
  n.capital = -1;
  n.eliminatedAt = state.time;
  state.armies = state.armies.filter((a) => a.owner !== nid);
  addLog(state, `☠ ${nationTitle(n)} has fallen${by >= 0 ? ` to ${nationTitle(state.nations[by])}` : ''}.`, 'bad', [nid, by]);
}

// ---------------------------------------------------------------- tick

export function step(state, dt) {
  if (state.winner) return;
  state.time += dt;
  const t = state.time;
  const N = state.nations;
  const nm = N.map((n) => (n.alive ? mods(state, n) : null));
  const income = N.map(() => 0);
  const counts = N.map(() => 0);

  state.regions.forEach((r, id) => {
    if (r.owner < 0) {
      if (r.troops < 45) r.troops = Math.min(45, r.troops + 0.12 * dt);
      return;
    }
    const n = N[r.owner], m = nm[r.owner];
    counts[r.owner]++;
    const type = regionType(state, id);
    let base = TYPE[type].troops;
    if (n.gov === 'communism') base = Math.max(base, 1.2);
    const devMul = 1 + 0.3 * r.dev;
    const cap = regionCap(state, id);
    if (r.troops < cap) r.troops = Math.min(cap, r.troops + TROOP_RATE * base * devMul * m.troopMul * m.stabMul * dt);
    else r.troops -= (r.troops - cap) * 0.05 * dt;
    income[r.owner] += TYPE[type].gold * devMul * m.goldMul * m.stabMul;
  });

  N.forEach((n, i) => {
    if (!n.alive) return;
    n.income = income[i];
    n.gold += income[i] * dt;
    n.stats.peakRegions = Math.max(n.stats.peakRegions, counts[i]);
    // Stability drifts toward a target shaped by ideology, wars and size.
    let target = GOVS[n.gov].passives.stabilityTarget;
    const wars = N.filter((o) => o.alive && o.id !== i && state.rel[i][o.id] === 'war').length;
    target -= Math.min(12, wars * 1.5);
    if (n.gov === 'empire' && counts[i] > 12) target -= (counts[i] - 12) * 0.8;
    if (n.gov === 'communism' && counts[i] > 20) target -= (counts[i] - 20) * 0.3;
    target = clamp(target, 5, 95);
    const diff = target - n.stability;
    n.stability = clamp(n.stability + Math.sign(diff) * Math.min(Math.abs(diff), 0.25 * dt), 0, 100);

    // Unrest: very low stability sparks uprisings.
    if (n.stability < 25 && Math.random() < 0.025 * dt) {
      const own = nationRegions(state, i).filter((x) => x !== n.capital);
      if (own.length) {
        const x = own[Math.floor(Math.random() * own.length)];
        const r = state.regions[x];
        r.troops = Math.max(20, r.troops * 0.8);
        captureRegion(state, x, -1);
        n.stability = clamp(n.stability + 4, 0, 100);
        addLog(state, `🔥 Uprising! ${state.map.regions[x].name} breaks away from ${nationTitle(n)}.`, 'bad', [i]);
      }
    }

    if (n.gov === 'capitalism') {
      n.electionTimer -= dt;
      if (n.electionTimer <= 0) { n.electionTimer = 180; election(state, n); }
    }
  });

  moveArmies(state, dt, true);

  for (const n of N) if (n.alive && n.isAI) runAI(state, n, dt);

  state.eventTimer -= dt;
  if (state.eventTimer <= 0) { state.eventTimer = 70 + Math.random() * 50; worldEvent(state); }

  state.pings = state.pings.filter((p) => p.until > t);
  state.proposals = state.proposals.filter((p) => p.expires > t);

  state.checkTimer -= dt;
  if (state.checkTimer <= 0) { state.checkTimer = 1; checkVictory(state); }
}

function election(state, n) {
  if (n.stability >= 60) {
    n.gold += 150; n.stability = clamp(n.stability + 5, 0, 100);
    addLog(state, `🗳 ${nationTitle(n)} re-elects its government in a landslide. +150 gold.`, 'good', [n.id]);
  } else if (n.stability >= 35) {
    addLog(state, `🗳 ${nationTitle(n)} holds a close election. The government survives.`, 'info', [n.id]);
  } else {
    n.buffs.coalition = state.time + 45;
    n.stability = clamp(n.stability + 15, 0, 100);
    addLog(state, `🗳 ${nationTitle(n)}'s government loses the election! A shaky coalition cuts production 25% for 45s.`, 'bad', [n.id]);
  }
}

function worldEvent(state) {
  const R = state.regions, M = state.map.regions;
  const alive = state.nations.filter((n) => n.alive);
  const roll = Math.random();
  if (roll < 0.25) {
    const paid = new Set();
    R.forEach((r, i) => { if (r.owner >= 0 && M[i].type === 'farm') { state.nations[r.owner].gold += 60; paid.add(r.owner); } });
    addLog(state, '🌾 Bumper harvest! Every farmland pays its owner 60 gold.', 'good', [...paid]);
  } else if (roll < 0.45) {
    const x = Math.floor(Math.random() * R.length);
    for (const y of [x, ...M[x].neighbors]) R[y].troops *= 0.7;
    addLog(state, `🦠 Plague strikes ${M[x].name}. It and its neighbours lose 30% of their troops.`, 'bad', [R[x].owner]);
  } else if (roll < 0.65) {
    const x = Math.floor(Math.random() * R.length);
    if (R[x].owner >= 0) { state.nations[R[x].owner].gold += 150; addLog(state, `⛏ Gold rush in ${M[x].name}! ${nationTitle(state.nations[R[x].owner])} gains 150 gold.`, 'good', [R[x].owner]); }
    else { R[x].troops += 20; addLog(state, `⛏ Gold rush in unclaimed ${M[x].name}. Militias flock there (+20 troops).`, 'info'); }
  } else if (roll < 0.82) {
    const n = alive[Math.floor(Math.random() * alive.length)];
    if (!n) return;
    n.stability = clamp(n.stability - 12, 0, 100);
    addLog(state, `✊ General strike in ${nationTitle(n)}! −12 stability.`, 'bad', [n.id]);
  } else {
    const n = alive[Math.floor(Math.random() * alive.length)];
    if (!n) return;
    n.stability = clamp(n.stability + 15, 0, 100);
    addLog(state, `🎉 A wave of patriotism sweeps ${nationTitle(n)}. +15 stability.`, 'good', [n.id]);
  }
}

function checkVictory(state) {
  if (state.settings.demo) return;
  const total = state.regions.length;
  const byTeam = new Map();
  state.regions.forEach((r) => { if (r.owner >= 0) { const tm = state.nations[r.owner].team; byTeam.set(tm, (byTeam.get(tm) || 0) + 1); } });
  const aliveTeams = new Set(state.nations.filter((n) => n.alive).map((n) => n.team));
  for (const [team, cnt] of byTeam) {
    if (cnt / total >= WIN_SHARE || aliveTeams.size === 1) {
      const reason = aliveTeams.size === 1 ? 'All rivals eliminated' : `Controls ${Math.round((cnt / total) * 100)}% of the world`;
      state.winner = { team, reason, time: state.time };
      const names = state.nations.filter((n) => n.team === team).map(nationTitle).join(' & ');
      addLog(state, `🏆 ${names} has conquered the world! (${reason})`, 'good');
      return;
    }
  }
  // Every human nation gone: the AI wins by default.
  if (!state.nations.some((n) => !n.isAI && n.alive)) {
    const best = [...byTeam.entries()].sort((a, b) => b[1] - a[1])[0];
    state.winner = { team: best ? best[0] : -1, reason: 'All player nations were destroyed', time: state.time };
  }
}

// ---------------------------------------------------------------- actions

function cooldownLeft(state, n, key) {
  return Math.max(0, (n.cooldowns[key] || 0) - state.time);
}

export function bribePrice(state, nid, id) {
  const r = state.regions[id];
  return Math.ceil(Math.max(10, r.troops) * (r.owner < 0 ? 4 : 9));
}

function adjacentToNation(state, nid, id) {
  return state.map.regions[id].links.some((x) => state.regions[x].owner === nid);
}

export function validateTarget(state, nid, ability, target) {
  if (!ability.target) return null;
  const r = state.regions[target];
  if (!r) return 'Pick a region on the map.';
  if (ability.target === 'own') return r.owner === nid ? null : 'Pick one of your own regions.';
  if (r.owner === nid) return 'Pick a region you do not own.';
  if (r.owner >= 0 && rel(state, nid, r.owner) === 'ally') return 'That region belongs to an ally.';
  if (ability.target === 'foreign') return r.owner >= 0 ? null : 'Pick a region owned by another nation.';
  if (ability.target === 'foreignAdjacent') return adjacentToNation(state, nid, target) ? null : 'Pick a region that borders your territory.';
  return null;
}

export function useAbility(state, nid, id, target) {
  const n = state.nations[nid];
  const ab = findAbility(n.gov, id);
  if (!ab) return { ok: false, msg: 'Your government cannot do that.' };
  if (cooldownLeft(state, n, id) > 0) return { ok: false, msg: `${ab.name} is on cooldown.` };
  const err = validateTarget(state, nid, ab, target);
  if (err) return { ok: false, msg: err };
  let cost = ab.cost;
  if (id === 'bribe') {
    if (state.regions[target].owner >= 0 && state.nations[state.regions[target].owner].capital === target) return { ok: false, msg: 'Capitals are not for sale.' };
    cost = bribePrice(state, nid, target);
  }
  if (n.gold < cost) return { ok: false, msg: `Not enough gold (need ${cost}).` };

  const R = state.regions, M = state.map.regions, t = state.time;
  const own = nationRegions(state, nid);
  const title = nationTitle(n);
  let result = { ok: true };
  switch (id) {
    case 'fiveYearPlan':
      n.buffs.plan = t + 30; n.stability = clamp(n.stability - 6, 0, 100);
      addLog(state, `🏗 ${title} launches a Five-Year Plan!`, 'info', [nid]); break;
    case 'massMobilization':
      for (const x of own) R[x].troops *= 1.25;
      n.stability = clamp(n.stability - 8, 0, 100);
      addLog(state, `📣 ${title} orders Mass Mobilization.`, 'war', [nid]); break;
    case 'propaganda': {
      const r = R[target];
      const ownerStab = r.owner >= 0 ? N(state, r.owner).stability : 50;
      const threshold = 15 + (100 - ownerStab) * 0.4;
      if (r.troops <= threshold && !(r.owner >= 0 && N(state, r.owner).capital === target)) {
        const keep = Math.max(1, r.troops * 0.5);
        const prevOwner = r.owner;
        captureRegion(state, target, nid);
        r.troops = keep;
        addLog(state, `📻 ${M[target].name} rises up and joins ${title}!`, 'good', [nid, prevOwner]);
      } else {
        r.troops *= 0.7;
        if (r.owner >= 0) N(state, r.owner).stability = clamp(N(state, r.owner).stability - 5, 0, 100);
        addLog(state, `📻 Propaganda unsettles ${M[target].name} (−30% troops).`, 'info', [nid, r.owner]);
      }
      break;
    }
    case 'purge':
      for (const x of own) R[x].troops *= 0.85;
      n.stability = clamp(n.stability + 25, 0, 100);
      addLog(state, `🧹 ${title} purges disloyal elements.`, 'info', [nid]); break;
    case 'mercenaries': {
      const amt = Math.round(40 + 6 * (t / 60));
      R[target].troops += amt;
      result.msg = `${amt} mercenaries arrive.`;
      addLog(state, `🪖 ${title} hires ${amt} mercenaries.`, 'info', [nid]); break;
    }
    case 'bribe': {
      const prevOwner = R[target].owner;
      captureRegion(state, target, nid);
      R[target].troops = 5;
      if (prevOwner >= 0) N(state, prevOwner).stability = clamp(N(state, prevOwner).stability - 4, 0, 100);
      addLog(state, `🤝 ${title} buys ${M[target].name} for ${cost} gold.`, 'info', [nid, prevOwner]); break;
    }
    case 'stimulus':
      n.buffs.stimulus = t + 30; n.stability = clamp(n.stability + 20, 0, 100);
      addLog(state, `📈 ${title} passes a stimulus package.`, 'good', [nid]); break;
    case 'tradeDeal': {
      const o = R[target].owner, other = N(state, o);
      if (rel(state, nid, o) === 'war') {
        if (!other.isAI) { createProposal(state, nid, o, 'peace'); addLog(state, `🚢 ${title} offers ${nationTitle(other)} a trade-backed ceasefire.`, 'info', [nid, o]); }
        else {
          setRel(state, nid, o, 'peace');
          other.buffs.ceasefireWith = nid;
          other.cooldowns['war_' + nid] = t + 90;
          addLog(state, `🚢 ${title} buys a ceasefire with ${nationTitle(other)}.`, 'good', [nid, o]);
        }
      } else {
        n.buffs.trade = t + 90; other.buffs.trade = t + 90;
        addLog(state, `🚢 ${title} signs a trade deal with ${nationTitle(other)}. Both +40% gold.`, 'good', [nid, o]);
      }
      break;
    }
    case 'conscription':
      if (n.capital >= 0) R[n.capital].troops += 50;
      for (const x of own) R[x].troops *= 1.15;
      addLog(state, `⚔ ${title} decrees imperial conscription.`, 'war', [nid]); break;
    case 'grandMarch':
      n.buffs.march = t + 20;
      addLog(state, `🐎 ${title}'s legions begin a Grand March!`, 'war', [nid]); break;
    case 'provincialTax': {
      const amt = own.length * 15;
      n.gold += amt; n.stability = clamp(n.stability - 6, 0, 100);
      result.msg = `Collected ${amt} gold.`;
      addLog(state, `🏺 ${title} levies a provincial tax (+${amt} gold).`, 'info', [nid]); break;
    }
    case 'royalGuard':
      n.buffs.guard = t + 25;
      addLog(state, `🛡 The Royal Guard of ${title} mans the capital walls.`, 'info', [nid]); break;
    case 'tribute': {
      const o = R[target].owner;
      if (o < 0) {
        if (nationStrength(state, nid) > R[target].troops * 6) {
          captureRegion(state, target, nid); R[target].troops = Math.max(5, R[target].troops * 0.5);
          addLog(state, `📜 ${M[target].name} bends the knee to ${title}.`, 'good', [nid]);
        } else { n.stability = clamp(n.stability - 10, 0, 100); result.msg = 'They refused your demand.'; }
        break;
      }
      const other = N(state, o);
      if (nationStrength(state, nid) >= 1.6 * nationStrength(state, o)) {
        if (other.isAI && other.capital !== target) {
          captureRegion(state, target, nid); R[target].troops = Math.max(5, R[target].troops * 0.5);
          addLog(state, `📜 ${nationTitle(other)} cedes ${M[target].name} to ${title}.`, 'war', [nid, o]);
        } else {
          const amt = Math.floor(other.gold * 0.25); other.gold -= amt; n.gold += amt;
          addLog(state, `📜 ${nationTitle(other)} pays ${title} ${amt} gold in tribute.`, 'war', [nid, o]);
        }
      } else {
        n.stability = clamp(n.stability - 10, 0, 100);
        result.msg = `${nationTitle(other)} laughs at your demand. −10 stability.`;
        addLog(state, `📜 ${nationTitle(other)} rejects ${title}'s demand for tribute.`, 'info', [nid, o]);
      }
      break;
    }
    default: return { ok: false, msg: 'Unknown ability.' };
  }
  n.gold -= cost;
  n.cooldowns[id] = t + ab.cooldown;
  return result;
}

const N = (state, i) => state.nations[i];

export function upgradeCost(state, id, kind) {
  return COMMON[kind].baseCost * (state.regions[id][kind] + 1);
}

export function upgradeRegion(state, nid, id, kind) {
  const r = state.regions[id];
  const n = state.nations[nid];
  if (!r || r.owner !== nid) return { ok: false, msg: 'You can only upgrade your own regions.' };
  if (!COMMON[kind]) return { ok: false, msg: 'Unknown upgrade.' };
  if (r[kind] >= COMMON[kind].max) return { ok: false, msg: 'Already at max level.' };
  const cost = upgradeCost(state, id, kind);
  if (n.gold < cost) return { ok: false, msg: `Not enough gold (need ${cost}).` };
  n.gold -= cost;
  r[kind]++;
  return { ok: true };
}

export function reformGovernment(state, nid, gov) {
  const n = state.nations[nid];
  if (!GOVS[gov] || gov === n.gov) return { ok: false, msg: 'Pick a different government.' };
  if (cooldownLeft(state, n, 'reform') > 0) return { ok: false, msg: 'The people need time before another regime change.' };
  if (n.gold < COMMON.reform.cost) return { ok: false, msg: `Not enough gold (need ${COMMON.reform.cost}).` };
  const old = nationTitle(n);
  n.gold -= COMMON.reform.cost;
  n.gov = gov;
  n.stability = clamp(n.stability - 25, 0, 100);
  n.cooldowns.reform = state.time + COMMON.reform.cooldown;
  n.electionTimer = 180;
  addLog(state, `🔄 Revolution! ${old} is now the ${nationTitle(n)}.`, 'war', [nid]);
  return { ok: true };
}

export function setRel(state, a, b, value) {
  state.rel[a][b] = value; state.rel[b][a] = value;
  state.relSince[a][b] = state.relSince[b][a] = state.time;
}

function createProposal(state, from, to, kind) {
  if (state.proposals.some((p) => p.from === from && p.to === to && p.kind === kind)) return;
  state.proposals.push({ id: state.nextId++, from, to, kind, expires: state.time + 30 });
}

export function diplomacy(state, nid, target, action) {
  const me = state.nations[nid], other = state.nations[target];
  if (!other || !other.alive || target === nid) return { ok: false, msg: 'Invalid nation.' };
  const cur = rel(state, nid, target);
  if (action === 'war') {
    if (cur === 'war') return { ok: false, msg: 'Already at war.' };
    if (me.team === other.team) return { ok: false, msg: 'You cannot betray your co-op teammates.' };
    if (other.cooldowns['war_' + nid] > state.time && other.buffs.ceasefireWith === nid) return { ok: false, msg: 'The ceasefire you bought is still in force.' };
    setRel(state, nid, target, 'war');
    me.stability = clamp(me.stability - (cur === 'ally' ? 15 : 8), 0, 100);
    addLog(state, `⚔ ${nationTitle(me)} declares war on ${nationTitle(other)}!`, 'war', [nid, target]);
    return { ok: true };
  }
  if (action === 'peace' && cur !== 'war') return { ok: false, msg: 'You are not at war.' };
  if (action === 'ally' && cur === 'ally') return { ok: false, msg: 'Already allied.' };
  if (action === 'ally' && cur === 'war') return { ok: false, msg: 'Make peace first.' };
  if (other.isAI) {
    const yes = aiConsiderProposal(state, other, nid, action);
    if (yes) {
      setRel(state, nid, target, action === 'ally' ? 'ally' : 'peace');
      addLog(state, `🕊 ${nationTitle(other)} accepts ${action === 'ally' ? 'an alliance' : 'peace'} with ${nationTitle(me)}.`, 'good', [nid, target]);
      return { ok: true, msg: 'Accepted!' };
    }
    other.cooldowns['ask_' + nid] = state.time + 30;
    return { ok: false, msg: `${nationTitle(other)} rejects your offer.` };
  }
  createProposal(state, nid, target, action);
  return { ok: true, msg: 'Offer sent.' };
}

export function respondProposal(state, nid, pid, accept) {
  const p = state.proposals.find((q) => q.id === pid && q.to === nid);
  if (!p) return { ok: false, msg: 'That offer has expired.' };
  state.proposals = state.proposals.filter((q) => q !== p);
  if (accept) {
    setRel(state, p.from, p.to, p.kind === 'ally' ? 'ally' : 'peace');
    addLog(state, `🕊 ${nationTitle(state.nations[p.to])} accepts ${p.kind === 'ally' ? 'an alliance' : 'peace'} with ${nationTitle(state.nations[p.from])}.`, 'good', [p.from, p.to]);
  }
  return { ok: true };
}

/** Feedback for a remote player, delivered inside the next snapshot. */
export function addNotice(state, to, res) {
  state.notices.push({ id: state.nextId++, to, ok: !!res.ok, msg: res.msg || '' });
  if (state.notices.length > 20) state.notices.shift();
}

/** Add a player who joins after the game started (or rejoins on a new device). */
export function addLatePlayer(state, playerId, rec) {
  if (state.players[playerId]) return false;
  const humanNations = state.nations.filter((n) => !n.isAI && n.alive);
  if (!humanNations.length) return false;
  const nation = humanNations.find((n) => n.slot === rec.slot) || humanNations[0];
  state.players[playerId] = { name: rec.name || 'Player', nation: nation.id, role: 'general' };
  addLog(state, `${rec.name || 'A player'} joins ${nationTitle(nation)} as General.`, 'info', [nation.id]);
  return true;
}

/** Single entry point for player commands (local or over the network). */
export function applyCommand(state, playerId, cmd) {
  const p = state.players[playerId];
  if (!p || !cmd) return { ok: false, msg: 'Unknown player.' };
  const nid = p.nation;
  const nation = state.nations[nid];
  if (cmd.type === 'chat') {
    const text = String(cmd.text || '').slice(0, 200).trim();
    if (text) {
      state.chat.push({ t: Math.round(state.time), from: p.name, nation: nid, text });
      if (state.chat.length > 40) state.chat.shift();
    }
    return { ok: true };
  }
  if (cmd.type === 'ping') {
    state.pings.push({ x: +cmd.x || 0, y: +cmd.y || 0, nation: nid, name: p.name, until: state.time + 4 });
    return { ok: true };
  }
  if (!nation?.alive || state.winner) return { ok: false, msg: 'Your nation can no longer act.' };
  const deny = (cat) => ({ ok: false, msg: `Only the ${cat === 'move' ? 'Leader or General' : { state: 'Head of State', military: 'General', economy: 'Minister of Economy' }[cat]} can do that.` });
  switch (cmd.type) {
    case 'send':
      if (!can(state, playerId, 'move')) return deny('move');
      return sendArmies(state, nid, (cmd.from || []).map(Number), Number(cmd.to), Number(cmd.pct));
    case 'ability': {
      const ab = findAbility(nation.gov, cmd.id);
      if (!ab) return { ok: false, msg: 'Your government cannot do that.' };
      if (!can(state, playerId, ab.category)) return deny(ab.category);
      return useAbility(state, nid, cmd.id, cmd.target == null ? null : Number(cmd.target));
    }
    case 'upgrade':
      if (!can(state, playerId, 'economy')) return deny('economy');
      return upgradeRegion(state, nid, Number(cmd.region), cmd.kind);
    case 'reform':
      if (!can(state, playerId, 'state')) return deny('state');
      return reformGovernment(state, nid, cmd.gov);
    case 'diplo':
      if (!can(state, playerId, 'state')) return deny('state');
      return diplomacy(state, nid, Number(cmd.target), cmd.action);
    case 'respond':
      if (!can(state, playerId, 'state')) return deny('state');
      return respondProposal(state, nid, Number(cmd.id), !!cmd.accept);
    default:
      return { ok: false, msg: 'Unknown command.' };
  }
}
