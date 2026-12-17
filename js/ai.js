// Computer-controlled nations: expand, gang up on weak targets, reinforce
// frontiers, spend gold on their government's powers and play diplomacy.
import {
  nationRegions, hostileOwner, defenseMultiplier, mods, sendArmies, useAbility,
  upgradeRegion, upgradeCost, nationStrength, rel, setRel, addLog, nationTitle,
  bribePrice, DIFFICULTY, friendly,
} from './game.js';
import { GOVS } from './governments.js';
import { dist } from './util.js';

export function runAI(state, n, dt) {
  n.aiTimer -= dt;
  if (n.aiTimer > 0) return;
  const diff = DIFFICULTY[state.settings.difficulty] || DIFFICULTY.normal;
  n.aiTimer = diff.aiInterval * (0.8 + Math.random() * 0.4);
  const own = nationRegions(state, n.id);
  if (!own.length) return;
  attack(state, n, own, diff);
  reinforce(state, n, own);
  spend(state, n, own);
  n.aiDiplo = (n.aiDiplo || 0) - diff.aiInterval;
  if (n.aiDiplo <= 0) { n.aiDiplo = 15 + Math.random() * 15; diplomacyTurn(state, n, diff); }
}

function attack(state, n, own, diff) {
  const R = state.regions, M = state.map.regions;
  const atkMul = mods(state, n).attackMul;
  const ownSet = new Set(own);
  const targets = new Set();
  for (const id of own) for (const x of M[id].links) if (!ownSet.has(x) && hostileOwner(state, n.id, R[x].owner)) targets.add(x);
  const early = state.time < 150;
  const options = [];
  for (const x of targets) {
    const r = R[x];
    if (r.owner >= 0 && !state.nations[r.owner].isAI && state.time < diff.grace) continue;
    const need = (r.troops * defenseMultiplier(state, x)) / atkMul * 1.15 + 3;
    let value = 1;
    if (r.owner >= 0 && state.nations[r.owner].capital === x) value += 2.5;
    if (M[x].type === 'industry' || M[x].type === 'port') value += 0.4;
    if (r.owner < 0) value += early ? 0.8 : 0.2;
    else if (!state.nations[r.owner].isAI) value += 0.3 * diff.aiAggro;
    const attackers = M[x].links.filter((y) => ownSet.has(y));
    const available = attackers.reduce((s, y) => s + Math.max(0, R[y].troops - reserve(state, n, y)), 0);
    if (available > need) options.push({ x, need, score: value / (need + 15), attackers });
  }
  options.sort((a, b) => b.score - a.score);
  const maxAttacks = Math.max(1, Math.round(1 + diff.aiAggro * 1.5));
  const used = new Set();
  let done = 0;
  for (const o of options) {
    if (done >= maxAttacks) break;
    const attackers = o.attackers.filter((y) => !used.has(y));
    const available = attackers.reduce((s, y) => s + Math.max(0, R[y].troops - reserve(state, n, y)), 0);
    if (available <= o.need) continue;
    const ratio = Math.min(1, (o.need * 1.25) / available);
    for (const y of attackers) {
      const spare = Math.max(0, R[y].troops - reserve(state, n, y));
      const pct = (spare * ratio) / R[y].troops;
      if (pct > 0.02) sendArmies(state, n.id, [y], o.x, pct);
      used.add(y);
    }
    done++;
  }
}

function reserve(state, n, id) {
  const base = state.nations[n.id].capital === id ? 20 : 5;
  return base + state.regions[id].troops * 0.12;
}

function isFrontier(state, n, id) {
  return state.map.regions[id].links.some((x) => state.regions[x].owner !== n.id && !friendly(state, n.id, state.regions[x].owner));
}

function reinforce(state, n, own) {
  const R = state.regions, M = state.map.regions;
  const frontier = own.filter((id) => isFrontier(state, n, id));
  if (!frontier.length) return;
  for (const id of own) {
    if (R[id].troops < 25 || frontier.includes(id)) continue;
    let best = frontier[0], bd = Infinity;
    for (const f of frontier) { const d = dist(M[id].cx, M[id].cy, M[f].cx, M[f].cy); if (d < bd) { bd = d; best = f; } }
    sendArmies(state, n.id, [id], best, 0.75);
  }
}

function spend(state, n, own) {
  const R = state.regions, M = state.map.regions;
  const gov = GOVS[n.gov];
  if (Math.random() < 0.3) {
    const ready = gov.abilities.filter((a) => !(n.cooldowns[a.id] > state.time) && n.gold >= a.cost + 60);
    const ab = ready[Math.floor(Math.random() * ready.length)];
    if (ab) {
      let target = null;
      const adjacentForeign = [];
      for (const id of own) for (const x of M[id].links) if (R[x].owner !== n.id && !friendly(state, n.id, R[x].owner)) adjacentForeign.push(x);
      if (ab.target === 'own') {
        const front = own.filter((id) => isFrontier(state, n, id));
        target = (front.length ? front : own).reduce((a, b) => (R[a].troops < R[b].troops ? a : b));
      } else if (ab.target === 'foreignAdjacent') {
        if (!adjacentForeign.length) return;
        if (ab.id === 'bribe') {
          const cheap = adjacentForeign.filter((x) => !(R[x].owner >= 0 && state.nations[R[x].owner].capital === x))
            .sort((a, b) => bribePrice(state, n.id, a) - bribePrice(state, n.id, b))[0];
          if (cheap == null || bribePrice(state, n.id, cheap) > n.gold - 50) return;
          target = cheap;
        } else target = adjacentForeign.reduce((a, b) => (R[a].troops < R[b].troops ? a : b));
      } else if (ab.target === 'foreign') {
        // Trade deals: AIs use them to buy peace when losing.
        const enemies = adjacentForeign.filter((x) => R[x].owner >= 0);
        if (!enemies.length || n.stability > 40) return;
        target = enemies[0];
      }
      if (ab.id === 'purge' && n.stability > 35) return;
      if (ab.id === 'provincialTax' && n.stability < 50) return;
      if (['fiveYearPlan', 'massMobilization'].includes(ab.id) && n.stability < 45) return;
      useAbility(state, n.id, ab.id, target);
      return;
    }
  }
  if (n.gold > 350) {
    const pick = n.capital >= 0 && R[n.capital].dev < 3 ? n.capital : own[Math.floor(Math.random() * own.length)];
    const kind = isFrontier(state, n, pick) && R[pick].fort < 2 && Math.random() < 0.5 ? 'fort' : 'dev';
    if (R[pick][kind] < 3 && upgradeCost(state, pick, kind) < n.gold - 100) upgradeRegion(state, n.id, pick, kind);
  }
}

function diplomacyTurn(state, n, diff) {
  const mine = nationStrength(state, n.id);
  for (const o of state.nations) {
    if (!o.alive || o.id === n.id || o.team === n.team) continue;
    const r = rel(state, n.id, o.id);
    const theirs = nationStrength(state, o.id);
    if ((r === 'peace' || r === 'ally') && !(n.buffs.ceasefireWith === o.id && n.cooldowns['war_' + o.id] > state.time)) {
      const since = state.time - state.relSince[n.id][o.id];
      // Betrayal when much stronger and the treaty is old.
      const ratio = r === 'ally' ? 2.6 : 1.9;
      if (since > 60 && mine > theirs * ratio && Math.random() < 0.25 * diff.aiAggro) {
        setRel(state, n.id, o.id, 'war');
        addLog(state, `⚔ ${nationTitle(n)} ${r === 'ally' ? 'betrays its ally' : 'breaks the peace with'} ${nationTitle(o)}!`, 'war', [n.id, o.id]);
        return;
      }
    }
    // Overwhelmed AIs sue for peace with other AIs.
    if (r === 'war' && o.isAI && mine < theirs * 0.6 && Math.random() < 0.3) {
      if (aiConsiderProposal(state, o, n.id, 'peace')) {
        setRel(state, n.id, o.id, 'peace');
        addLog(state, `🕊 ${nationTitle(n)} and ${nationTitle(o)} sign a peace treaty.`, 'info', [n.id, o.id]);
        return;
      }
    }
  }
}

export function aiConsiderProposal(state, ai, fromId, kind) {
  if (ai.cooldowns['ask_' + fromId] > state.time) return false;
  const mine = nationStrength(state, ai.id);
  const theirs = nationStrength(state, fromId);
  const diff = DIFFICULTY[state.settings.difficulty] || DIFFICULTY.normal;
  const wars = state.nations.filter((o) => o.alive && o.id !== ai.id && state.rel[ai.id][o.id] === 'war').length;
  if (kind === 'peace') {
    if (mine < theirs * 1.3 && Math.random() < 0.8 / diff.aiAggro) return true;
    return wars >= 3 && Math.random() < 0.4;
  }
  if (kind === 'ally') {
    const since = state.time - state.relSince[ai.id][fromId];
    return rel(state, ai.id, fromId) === 'peace' && since > 40 && mine < theirs * 1.1 && Math.random() < 0.7;
  }
  return false;
}
