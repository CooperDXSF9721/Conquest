// App shell: menus, lobby, game loop, input and HUD.
import {
  createGame, step, applyCommand, toSnapshot, fromSnapshot, moveArmies, nationTitle, can,
  nationRegions, validateTarget, regionType, defenseMultiplier, upgradeCost, bribePrice,
  addNotice, addLatePlayer, rel, TYPE_INFO, HUMAN_COLORS, DIFFICULTY, WIN_SHARE,
} from './game.js';
import { GOVS, ROLES, COMMON, CATEGORY_ROLE, findAbility } from './governments.js';
import { MAP_SIZES } from './map.js';
import { Renderer } from './render.js';
import { TabTransport, FirebaseTransport } from './net.js';
import { isFirebaseConfigured } from './firebase-config.js';
import { fmt, fmtTime } from './util.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SLOT_NAMES = ['Blue', 'Green', 'Gold', 'Pink'];
const TICK = 0.1;

const renderer = new Renderer($('#map'));

const app = {
  mode: 'menu', // menu | single | lobby | game
  net: null,
  netKind: null,
  isAuthority: true,
  myId: 'local',
  state: null,
  demo: null,
  meta: null,
  players: {},
  settings: { mapSize: 'medium', aiCount: 5, difficulty: 'normal', mode: 'coop' },
  me: { name: '', slot: 0, role: 'leader', gov: 'capitalism', nationName: '' },
  pct: 0.5,
  selected: new Set(),
  hover: -1,
  inspect: -1,
  mouseWorld: null,
  drag: null,
  panning: null,
  targeting: null,
  paused: false,
  speed: 1,
  acc: 0,
  lastPublish: 0,
  lastStateAt: 0,
  lastNotice: 0,
  overShown: false,
  htmlCache: {},
};

// ======================================================================= screens

function showScreen(id) {
  $$('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
  $('#hud').classList.toggle('hidden', id !== null);
}

function toast(msg, kind = '') {
  if (!msg) return;
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 2600);
  while ($('#toasts').children.length > 4) $('#toasts').firstChild.remove();
}

function setHTML(el, html) {
  const key = el.id || el;
  if (app.htmlCache[key] === html) return;
  app.htmlCache[key] = html;
  el.innerHTML = html;
}

// ======================================================================= menu

function playerName() {
  return ($('#player-name').value.trim() || 'Commander').slice(0, 18);
}

function initMenu() {
  $('#player-name').value = localStorage.getItem('conquest-name') || '';
  $('#room-name').value = $('#player-name').value;
  const syncName = (from, to) => () => { $(to).value = $(from).value; localStorage.setItem('conquest-name', $(from).value); };
  $('#player-name').addEventListener('input', syncName('#player-name', '#room-name'));
  $('#room-name').addEventListener('input', syncName('#room-name', '#player-name'));
  if (!isFirebaseConfigured()) {
    $('#online-hint').innerHTML = 'Online co-op needs a free Firebase project. See <b>docs/FIREBASE_SETUP.md</b>. Until then, try co-op across tabs on this device.';
  }
  $('#btn-single').onclick = () => openSetup('single');
  $('#btn-online').onclick = () => {
    if (!isFirebaseConfigured()) { toast('Online co-op is not set up yet. Add your Firebase config (docs/FIREBASE_SETUP.md).', 'err'); return; }
    openRoomScreen('firebase');
  };
  $('#btn-local').onclick = () => openRoomScreen('tabs');
  $('#btn-help').onclick = () => $('#modal-help').classList.remove('hidden');
  $$('[data-back]').forEach((b) => (b.onclick = () => backToMenu()));
  $$('[data-close]').forEach((b) => (b.onclick = () => b.closest('.modal').classList.add('hidden')));

  const params = new URLSearchParams(location.search);
  if (params.get('room')) {
    const kind = params.get('net') === 'tabs' ? 'tabs' : 'firebase';
    if (kind === 'firebase' && !isFirebaseConfigured()) return;
    openRoomScreen(kind);
    $('#join-code').value = params.get('room').toUpperCase();
  }
}

function openRoomScreen(kind) {
  app.netKind = kind;
  $('#room-title').textContent = kind === 'firebase' ? 'Online Co-op' : 'Co-op on this device';
  $('#room-desc').textContent = kind === 'firebase'
    ? 'Create a room and send the code (or invite link) to your friends. Everyone plays in real time over the internet.'
    : 'Open this page in another tab or window of the same browser and join with the room code. Handy for testing co-op without a server.';
  $('#room-error').textContent = '';
  showScreen('screen-room');
  $('#btn-host').onclick = () => hostRoom();
  $('#btn-join').onclick = () => joinRoom($('#join-code').value.trim());
  $('#join-code').onkeydown = (e) => { if (e.key === 'Enter') joinRoom($('#join-code').value.trim()); };
}

async function makeTransport() {
  const t = app.netKind === 'firebase' ? new FirebaseTransport() : new TabTransport();
  await t.connect();
  return t;
}

async function hostRoom() {
  $('#room-error').textContent = 'Connecting…';
  try {
    const t = await makeTransport();
    const code = await t.createRoom();
    app.net = t; app.myId = t.uid; app.isAuthority = true;
    app.meta = { host: t.uid, status: 'lobby', settings: app.settings };
    wireTransport();
    t.setMeta(app.meta);
    app.me = { ...app.me, name: playerName(), slot: 0, role: 'leader' };
    t.updateMe(app.me);
    openSetup('lobby', code);
  } catch (e) {
    console.error(e);
    $('#room-error').textContent = 'Could not create room: ' + (e.message || e);
  }
}

async function joinRoom(code) {
  if (!code) { $('#room-error').textContent = 'Enter a room code.'; return; }
  $('#room-error').textContent = 'Joining…';
  try {
    const t = await makeTransport();
    await t.joinRoom(code);
    app.net = t; app.myId = t.uid; app.isAuthority = t.isHost;
    wireTransport();
    app.me = { ...app.me, name: playerName(), slot: 0, role: t.isHost ? 'leader' : 'general' };
    t.updateMe(app.me);
    openSetup('lobby', code.toUpperCase());
  } catch (e) {
    console.error(e);
    $('#room-error').textContent = e.message || String(e);
  }
}

function wireTransport() {
  const t = app.net;
  t.onMeta((meta) => {
    app.meta = meta;
    if (!app.isAuthority && meta.settings) app.settings = { ...app.settings, ...meta.settings };
    if (app.mode === 'lobby') renderLobby();
    if (!app.isAuthority && meta.status === 'playing' && app.state && app.mode !== 'game') enterGame();
  });
  t.onPlayers((players) => {
    app.players = players;
    if (app.mode === 'lobby') renderLobby();
    // Late joiners or reconnects during a hosted game.
    if (app.isAuthority && app.state && app.mode === 'game') {
      for (const [id, rec] of Object.entries(players)) addLatePlayer(app.state, id, rec);
    }
  });
  t.onHostLost(() => { if (app.mode !== 'menu') toast('Lost contact with the host.', 'err'); });
  if (app.isAuthority) {
    t.onCommand((uid, cmd) => {
      if (!app.state) return;
      const res = applyCommand(app.state, uid, cmd);
      if (!res.ok || res.msg) addNotice(app.state, uid, res);
    });
  } else {
    t.onState((json) => {
      app.state = fromSnapshot(json, app.state?.map);
      app.lastStateAt = performance.now();
      if (app.mode !== 'game' && app.meta?.status === 'playing') enterGame();
      for (const n of app.state.notices) {
        if (n.id > app.lastNotice && n.to === app.myId) { app.lastNotice = n.id; toast(n.msg || (n.ok ? 'Done.' : 'Failed.'), n.ok ? 'ok' : 'err'); }
      }
    });
  }
}

// ======================================================================= setup & lobby

function fillSelect(sel, options, value) {
  sel.innerHTML = options.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(value) ? ' selected' : ''}>${esc(l)}</option>`).join('');
}

function govCardsHTML(selected) {
  return Object.entries(GOVS).map(([k, g]) => `
    <button type="button" class="gov-card ${k}${k === selected ? ' on' : ''}" data-gov="${k}">
      <span class="gi">${g.icon}</span><b>${g.name}</b>
      <p>${g.tagline}</p>
      <ul>${g.perks.map((p) => `<li>${p}</li>`).join('')}</ul>
    </button>`).join('');
}

function openSetup(mode, code) {
  app.mode = mode;
  app.me.name = playerName();
  $('#setup-title').textContent = mode === 'single' ? 'New Game' : 'Co-op Lobby';
  $('#room-code-box').classList.toggle('hidden', mode !== 'lobby');
  $('#seat-row').classList.toggle('hidden', mode !== 'lobby');
  $('#lobby-players').classList.toggle('hidden', mode !== 'lobby');
  $('#mode-field').classList.toggle('hidden', mode !== 'lobby');
  $('#setup-error').textContent = '';
  if (code) {
    $('#room-code').textContent = code;
    $('#btn-copy-link').onclick = () => {
      const url = `${location.origin}${location.pathname}?room=${code}&net=${app.netKind}`;
      navigator.clipboard?.writeText(url).then(() => toast('Invite link copied!', 'ok'), () => toast(url));
    };
  }
  $('#nation-name').value = app.me.nationName || '';
  $('#nation-name').oninput = () => { app.me.nationName = $('#nation-name').value; pushMe(); };
  $('#gov-cards').onclick = (e) => {
    const c = e.target.closest('[data-gov]');
    if (!c) return;
    app.me.gov = c.dataset.gov;
    $('#gov-cards').innerHTML = govCardsHTML(app.me.gov);
    pushMe();
  };
  $('#gov-cards').innerHTML = govCardsHTML(app.me.gov);

  fillSelect($('#set-map'), Object.entries(MAP_SIZES).map(([k, v]) => [k, v.label]), app.settings.mapSize);
  fillSelect($('#set-ai'), [1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, `${n} rival${n > 1 ? 's' : ''}`]), app.settings.aiCount);
  fillSelect($('#set-diff'), Object.entries(DIFFICULTY).map(([k, v]) => [k, v.label]), app.settings.difficulty);
  $('#set-mode').value = app.settings.mode;
  const onSetting = () => {
    app.settings = { mapSize: $('#set-map').value, aiCount: +$('#set-ai').value, difficulty: $('#set-diff').value, mode: $('#set-mode').value };
    if (app.net && app.isAuthority) app.net.setMeta({ ...app.meta, settings: app.settings });
  };
  ['#set-map', '#set-ai', '#set-diff', '#set-mode'].forEach((s) => ($(s).onchange = onSetting));
  if (app.net && app.isAuthority) onSetting();

  fillSelect($('#my-slot'), [0, 1, 2, 3].map((i) => [i, `Nation ${i + 1} (${SLOT_NAMES[i]})`]), app.me.slot);
  fillSelect($('#my-role'), Object.entries(ROLES).map(([k, r]) => [k, `${r.icon} ${r.name}`]), app.me.role);
  $('#my-slot').onchange = () => { app.me.slot = +$('#my-slot').value; pushMe(); };
  $('#my-role').onchange = () => { app.me.role = $('#my-role').value; pushMe(); };

  $('#btn-start').onclick = () => (mode === 'single' ? startSingle() : startHosted());
  $('#btn-setup-back').onclick = () => backToMenu();
  showScreen('screen-setup');
  renderLobby();
}

function pushMe() {
  if (app.net) app.net.updateMe(app.me);
  renderLobby();
}

function renderLobby() {
  const lobby = app.mode === 'lobby';
  const host = !lobby || app.isAuthority;
  const role = lobby ? app.me.role : 'leader';
  $('#leader-fields').classList.toggle('hidden', role !== 'leader');
  $('#role-hint').textContent = lobby ? ROLES[role].desc + (role !== 'leader' ? ' Your nation\'s Leader picks its name and government.' : '') : '';
  $('#host-settings').classList.toggle('hidden', !host);
  $('#btn-start').classList.toggle('hidden', !host);
  const s = app.settings;
  $('#settings-readonly').textContent = host ? '' :
    `Map: ${MAP_SIZES[s.mapSize]?.label || s.mapSize} · ${s.aiCount} AI rivals · ${DIFFICULTY[s.difficulty]?.label || ''} · ${s.mode === 'versus' ? 'Versus' : 'Co-op'}. Waiting for the host to start…`;
  if (!lobby) return;
  const list = Object.entries(app.players).sort((a, b) => a[1].slot - b[1].slot);
  $('#player-list').innerHTML = list.map(([id, p]) => `
    <li><span class="sw" style="background:${HUMAN_COLORS[p.slot] || '#888'}"></span>
      <b>${esc(p.name)}</b>${id === app.myId ? ' <small>(you)</small>' : ''}${app.meta?.host === id ? ' <small>· host</small>' : ''}
      <span class="pmeta">Nation ${p.slot + 1} · ${ROLES[p.role]?.icon || ''} ${ROLES[p.role]?.short || ''}
      ${p.role === 'leader' ? `<br>${GOVS[p.gov]?.icon || ''} ${esc(p.nationName || 'Unnamed')}` : ''}</span></li>`).join('');
}

function backToMenu() {
  if (app.net) { app.net.leave(); app.net = null; }
  app.mode = 'menu';
  app.state = null;
  app.isAuthority = true;
  app.myId = 'local';
  app.selected.clear();
  app.targeting = null;
  app.overShown = false;
  app.paused = false;
  $('#modal-over').classList.add('hidden');
  history.replaceState(null, '', location.pathname);
  startDemo();
  showScreen('screen-menu');
}

// ======================================================================= starting games

function startSingle() {
  app.isAuthority = true;
  app.myId = 'local';
  const humans = [{ id: 'local', name: playerName(), slot: 0, role: 'leader', gov: app.me.gov, nationName: app.me.nationName }];
  app.state = createGame({ ...app.settings, mode: 'coop' }, humans);
  enterGame();
}

function startHosted() {
  const entries = Object.entries(app.players);
  if (!entries.length) { $('#setup-error').textContent = 'No players yet.'; return; }
  // Each nation needs exactly one Leader; fix up the seating automatically.
  const humans = entries.map(([id, p]) => ({ id, name: p.name, slot: +p.slot || 0, role: p.role || 'general', gov: p.gov, nationName: p.nationName }));
  const bySlot = new Map();
  for (const h of humans) (bySlot.get(h.slot) || bySlot.set(h.slot, []).get(h.slot)).push(h);
  for (const members of bySlot.values()) {
    const leaders = members.filter((m) => m.role === 'leader');
    if (!leaders.length) members[0].role = 'leader';
    leaders.slice(1).forEach((m) => (m.role = 'general'));
  }
  app.state = createGame({ ...app.settings }, humans);
  app.meta = { ...app.meta, status: 'playing', settings: app.settings };
  app.net.setMeta(app.meta);
  app.net.publishState(toSnapshot(app.state));
  enterGame();
}

function enterGame() {
  app.mode = 'game';
  app.overShown = false;
  app.selected.clear();
  app.htmlCache = {};
  app.acc = 0;
  showScreen(null);
  renderer.setMap(app.state.map);
  const me = app.state.players[app.myId];
  const n = me && app.state.nations[me.nation];
  if (n && n.capital >= 0) {
    const c = app.state.map.regions[n.capital];
    renderer.focus(c.cx, c.cy, Math.max(renderer.cam.z, 0.9));
  }
  const solo = !app.net;
  $('#btn-pause').classList.toggle('hidden', !solo);
  $('#btn-speed').classList.toggle('hidden', !solo);
  $('#chat-form').classList.toggle('hidden', solo);
  $('#team-box').classList.toggle('hidden', solo);
  if (!localStorage.getItem('conquest-helped')) { localStorage.setItem('conquest-helped', '1'); $('#modal-help').classList.remove('hidden'); }
}

function startDemo() {
  app.demo = createGame({ mapSize: 'medium', aiCount: 7, difficulty: 'normal', mode: 'coop', demo: true }, []);
  for (let i = 0; i < 200; i++) step(app.demo, TICK);
  renderer.setMap(app.demo.map);
}

// ======================================================================= commands

function myPlayer() { return app.state?.players[app.myId] || null; }
function myNationId() { const p = myPlayer(); return p ? p.nation : -1; }

function command(cmd) {
  if (!app.state) return;
  if (app.isAuthority) {
    const res = applyCommand(app.state, app.myId, cmd);
    if (!res.ok) toast(res.msg, 'err');
    else if (res.msg) toast(res.msg, 'ok');
    return res;
  }
  app.net.sendCommand(cmd);
  return { ok: true };
}

function sendTo(target) {
  if (!app.selected.size) return;
  command({ type: 'send', from: [...app.selected], to: target, pct: app.pct });
}

// ======================================================================= input

const canvas = $('#map');
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('pointerdown', (e) => {
  if (app.mode !== 'game') return;
  canvas.setPointerCapture(e.pointerId);
  const w = renderer.toWorld(e.clientX, e.clientY);
  const id = renderer.hit(app.state, w.x, w.y);
  const st = app.state;
  const nid = myNationId();
  if (e.button !== 0) { app.panning = { x: e.clientX, y: e.clientY, moved: false, button: e.button }; return; }
  if (app.targeting) {
    if (id >= 0) { command({ type: 'ability', id: app.targeting.id, target: id }); app.targeting = null; }
    return;
  }
  if (id >= 0) app.inspect = id;
  if (id >= 0 && st.regions[id].owner === nid && can(st, app.myId, 'move')) {
    if (e.shiftKey) { app.selected.has(id) ? app.selected.delete(id) : app.selected.add(id); }
    else if (!app.selected.has(id)) { app.selected.clear(); app.selected.add(id); }
    app.drag = { start: id, x: e.clientX, y: e.clientY, moved: false };
    return;
  }
  if (id >= 0 && app.selected.size) { sendTo(id); if (!e.shiftKey) app.selected.clear(); return; }
  app.panning = { x: e.clientX, y: e.clientY, moved: false, button: 0 };
});

canvas.addEventListener('pointermove', (e) => {
  if (!app.state && !app.demo) return;
  const w = renderer.toWorld(e.clientX, e.clientY);
  app.mouseWorld = w;
  if (app.mode === 'game') app.hover = renderer.hit(app.state, w.x, w.y);
  if (app.panning) {
    const dx = e.clientX - app.panning.x, dy = e.clientY - app.panning.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) app.panning.moved = true;
    renderer.pan(dx, dy);
    app.panning.x = e.clientX; app.panning.y = e.clientY;
  }
  if (app.drag && Math.hypot(e.clientX - app.drag.x, e.clientY - app.drag.y) > 8) app.drag.moved = true;
});

canvas.addEventListener('pointerup', (e) => {
  if (app.drag) {
    const target = app.hover;
    if (app.drag.moved && target >= 0 && target !== app.drag.start) {
      sendTo(target);
      if (!e.shiftKey) app.selected.clear();
    }
    app.drag = null;
  }
  if (app.panning) {
    if (!app.panning.moved) {
      if (app.panning.button === 2) { app.selected.clear(); app.targeting = null; }
      if (app.panning.button === 0 && app.hover < 0) app.selected.clear();
    }
    app.panning = null;
  }
});

canvas.addEventListener('pointerleave', () => { app.hover = -1; });

canvas.addEventListener('wheel', (e) => {
  if (app.mode !== 'game') return;
  e.preventDefault();
  renderer.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015));
}, { passive: false });

window.addEventListener('keydown', (e) => {
  if (app.mode !== 'game') return;
  if (e.target.tagName === 'INPUT') {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  const st = app.state, nid = myNationId();
  const k = e.key.toLowerCase();
  if (['1', '2', '3', '4'].includes(k)) setPct([0.25, 0.5, 0.75, 1][+k - 1]);
  else if (k === 'escape') { app.selected.clear(); app.targeting = null; }
  else if (k === 'a' && nid >= 0) { app.selected = new Set(nationRegions(st, nid)); }
  else if (k === 'f' && nid >= 0 && st.nations[nid].capital >= 0) { const c = st.map.regions[st.nations[nid].capital]; renderer.focus(c.cx, c.cy); }
  else if (k === 'g' && app.mouseWorld) command({ type: 'ping', x: Math.round(app.mouseWorld.x), y: Math.round(app.mouseWorld.y) });
  else if (k === 'p' && !app.net) togglePause();
  else if (k === 'enter' && app.net) { e.preventDefault(); $('#chat-input').focus(); }
  else if (['w', 'arrowup'].includes(k)) renderer.pan(0, 80);
  else if (['s', 'arrowdown'].includes(k)) renderer.pan(0, -80);
  else if (['d', 'arrowright'].includes(k)) renderer.pan(-80, 0);
  else if (['arrowleft'].includes(k)) renderer.pan(80, 0);
  else if (k === '=' || k === '+') renderer.zoomAt(innerWidth / 2, innerHeight / 2, 1.2);
  else if (k === '-') renderer.zoomAt(innerWidth / 2, innerHeight / 2, 1 / 1.2);
});

function setPct(p) {
  app.pct = p;
  $$('.tb-send button').forEach((b) => b.classList.toggle('on', +b.dataset.pct === p));
}
$$('.tb-send button').forEach((b) => (b.onclick = () => setPct(+b.dataset.pct)));

function togglePause() {
  app.paused = !app.paused;
  $('#btn-pause').textContent = app.paused ? '▶' : '❚❚';
  toast(app.paused ? 'Paused' : 'Resumed');
}
$('#btn-pause').onclick = togglePause;
$('#btn-speed').onclick = () => { app.speed = app.speed >= 3 ? 1 : app.speed + 1; $('#btn-speed').textContent = app.speed + '×'; };
$('#btn-ingame-help').onclick = () => $('#modal-help').classList.remove('hidden');
$('#btn-quit').onclick = () => { if (confirm('Leave this game?')) backToMenu(); };
$('#btn-over-menu').onclick = () => backToMenu();
$('#btn-over-watch').onclick = () => $('#modal-over').classList.add('hidden');

$('#chat-form').onsubmit = (e) => {
  e.preventDefault();
  const text = $('#chat-input').value.trim();
  if (text) command({ type: 'chat', text });
  $('#chat-input').value = '';
  $('#chat-input').blur();
};

// Dynamic panels use pointerdown delegation so re-renders never eat a click.
$('#abilities').addEventListener('pointerdown', (e) => {
  const b = e.target.closest('[data-ability]');
  if (!b || b.disabled) return;
  const st = app.state, nid = myNationId();
  const ab = findAbility(st.nations[nid].gov, b.dataset.ability);
  if (!ab) return;
  if (ab.target) { app.targeting = ab; app.selected.clear(); }
  else command({ type: 'ability', id: ab.id });
});

$('#nation-list').addEventListener('pointerdown', (e) => {
  const b = e.target.closest('[data-dip]');
  if (b) { command({ type: 'diplo', target: +b.dataset.nation, action: b.dataset.dip }); return; }
  const li = e.target.closest('[data-focus]');
  if (li && app.state) {
    const n = app.state.nations[+li.dataset.focus];
    if (n.capital >= 0) { const c = app.state.map.regions[n.capital]; renderer.focus(c.cx, c.cy); }
  }
});

$('#proposals').addEventListener('pointerdown', (e) => {
  const b = e.target.closest('[data-prop]');
  if (b) command({ type: 'respond', id: +b.dataset.prop, accept: b.dataset.accept === '1' });
});

$('#region-panel').addEventListener('pointerdown', (e) => {
  const b = e.target.closest('[data-upgrade]');
  if (b && !b.disabled) command({ type: 'upgrade', region: +b.dataset.region, kind: b.dataset.upgrade });
});

$('#btn-reform').onclick = () => {
  const n = app.state.nations[myNationId()];
  if (!n) return;
  $('#reform-cards').innerHTML = govCardsHTML(n.gov);
  $('#modal-reform').classList.remove('hidden');
};
$('#reform-cards').onclick = (e) => {
  const c = e.target.closest('[data-gov]');
  if (!c) return;
  command({ type: 'reform', gov: c.dataset.gov });
  $('#modal-reform').classList.add('hidden');
};

// ======================================================================= HUD

function updateHud() {
  const st = app.state;
  const me = myPlayer();
  const nid = me ? me.nation : -1;
  const n = nid >= 0 ? st.nations[nid] : null;
  const total = st.regions.length;
  const t = st.time;

  if (n) {
    const g = GOVS[n.gov];
    $('#tb-flag').style.background = n.color;
    $('#tb-flag').textContent = g.icon;
    $('#tb-name').textContent = nationTitle(n);
    $('#tb-sub').textContent = `${g.name}${app.net ? ` · ${ROLES[me.role].icon} ${ROLES[me.role].name}` : ''}`;
    $('#tb-gold').textContent = fmt(n.gold);
    $('#tb-income').textContent = `+${n.income.toFixed(1)}/s`;
    const own = nationRegions(st, nid);
    const troops = own.reduce((s, i) => s + st.regions[i].troops, 0) + st.armies.filter((a) => a.owner === nid).reduce((s, a) => s + a.troops, 0);
    $('#tb-troops').textContent = fmt(troops);
    const teamCount = st.regions.filter((r) => r.owner >= 0 && st.nations[r.owner].team === n.team).length;
    $('#tb-regions').textContent = own.length;
    $('#tb-share').textContent = `${Math.round((teamCount / total) * 100)}% / ${Math.round(WIN_SHARE * 100)}%`;
    const stab = Math.round(n.stability);
    $('#tb-stab').style.width = stab + '%';
    $('#tb-stab').style.background = stab > 60 ? 'var(--green)' : stab > 30 ? 'var(--gold)' : 'var(--red)';
    $('#tb-stab-n').textContent = stab;
  }
  $('#tb-time').textContent = fmtTime(t);
  $('#spectator').classList.toggle('hidden', !!(n && n.alive) || !!st.winner);
  $('#panel-right').classList.toggle('hidden', !(n && n.alive));

  // Nations
  const canState = n && can(st, app.myId, 'state');
  const counts = st.nations.map((x) => nationRegions(st, x.id).length);
  const order = st.nations.map((x) => x.id).sort((a, b) => (st.nations[b].alive - st.nations[a].alive) || counts[b] - counts[a]);
  setHTML($('#nation-list'), order.map((id) => {
    const x = st.nations[id];
    const r = nid >= 0 ? rel(st, nid, id) : 'war';
    const label = id === nid ? 'you' : r;
    let buttons = '';
    if (canState && x.alive && id !== nid) {
      if (r === 'war') buttons = `<button data-dip="peace" data-nation="${id}">☮ Peace</button>`;
      else if (r === 'peace') buttons = `<button data-dip="ally" data-nation="${id}">🤝 Ally</button><button data-dip="war" data-nation="${id}">⚔ War</button>`;
      else if (r === 'ally' && x.team !== n.team) buttons = `<button data-dip="war" data-nation="${id}">⚔ Betray</button>`;
    }
    return `<li class="${x.alive ? '' : 'dead'}" data-focus="${id}"><div class="nrow"><span class="sw" style="background:${x.color}"></span>
      <span class="nname" title="${esc(nationTitle(x))}">${GOVS[x.gov].icon} ${esc(nationTitle(x))}${x.isAI ? '' : ' 👤'}</span>
      <span class="ncount">${x.alive ? counts[id] : '☠'}</span>
      <span class="relb ${id === nid ? 'self' : r}">${label}</span></div>${buttons ? `<div class="dip">${buttons}</div>` : ''}</li>`;
  }).join(''));

  setHTML($('#proposals'), st.proposals.filter((p) => p.to === nid && canState).map((p) => `
    <div class="proposal">${esc(nationTitle(st.nations[p.from]))} offers ${p.kind === 'ally' ? 'an alliance' : 'peace'}.
    <div class="dip"><button data-prop="${p.id}" data-accept="1">Accept</button><button data-prop="${p.id}" data-accept="0">Decline</button></div></div>`).join(''));

  if (app.net) {
    const team = Object.entries(st.players).filter(([, p]) => n && st.nations[p.nation]?.team === n.team)
      .sort((a, b) => a[1].nation - b[1].nation);
    setHTML($('#team-list'), team.map(([id, p]) => `<li><span class="sw" style="background:${st.nations[p.nation].color};width:10px;height:10px;border-radius:2px;display:inline-block"></span>
      <span class="${id === app.myId ? 'me' : ''}">${esc(p.name)}</span> <small>${ROLES[p.role].icon} ${ROLES[p.role].short}${p.nation !== nid ? ' · ally' : ''}</small></li>`).join(''));
  }

  if (n && n.alive) updatePowers(st, n);
  updateRegionPanel(st, nid);
  updateLog(st);

  $('#targeting').classList.toggle('hidden', !app.targeting);
  if (app.targeting) $('#targeting').textContent = `${app.targeting.icon} ${app.targeting.name}: click a target region (Esc to cancel)`;

  if (st.winner && !app.overShown) showGameOver(st, n);
}

function updatePowers(st, n) {
  const g = GOVS[n.gov];
  $('#powers-title').textContent = `${g.icon} ${g.name} powers`;
  setHTML($('#abilities'), g.abilities.map((ab) => {
    const left = Math.max(0, (n.cooldowns[ab.id] || 0) - st.time);
    const allowed = can(st, app.myId, ab.category);
    const costTxt = ab.id === 'bribe' ? 'varies' : ab.cost ? ab.cost + 'g' : 'free';
    const poor = ab.cost > n.gold;
    const disabled = !allowed || left > 0 || poor;
    return `<button class="ability${poor ? ' poor' : ''}" data-ability="${ab.id}" ${disabled ? 'disabled' : ''} title="${esc(ab.desc)}">
      <span class="ai">${ab.icon}</span><span class="at"><b>${ab.name}<span>${costTxt}</span></b><small>${ab.desc}</small></span>
      ${left > 0 ? `<span class="cd" style="width:${(left / ab.cooldown) * 100}%"></span>` : ''}
      ${!allowed ? `<span class="lock">🔒 ${ROLES[CATEGORY_ROLE[ab.category]].name} only</span>` : ''}</button>`;
  }).join(''));
  const reformLeft = Math.max(0, (n.cooldowns.reform || 0) - st.time);
  $('#btn-reform').disabled = !can(st, app.myId, 'state') || reformLeft > 0 || n.gold < COMMON.reform.cost;
  $('#btn-reform').innerHTML = `🔄 Change government <small>${reformLeft > 0 ? Math.ceil(reformLeft) + 's' : COMMON.reform.cost + 'g'}</small>`;

  const t = st.time, b = n.buffs;
  const buffs = [
    [b.plan, '🏗 Five-Year Plan'], [b.stimulus, '📈 Stimulus'], [b.march, '🐎 Grand March'], [b.guard, '🛡 Royal Guard'],
    [b.trade, '🚢 Trade deal'], [b.coalition, '🗳 Coalition', true],
  ].filter(([until]) => until > t).map(([until, label, bad]) => `<span class="buff${bad ? ' bad' : ''}">${label} ${Math.ceil(until - t)}s</span>`);
  if (n.gov === 'capitalism') buffs.push(`<span class="buff">🗳 Election in ${Math.ceil(n.electionTimer)}s</span>`);
  if (n.stability < 25) buffs.push('<span class="buff bad">🔥 Unrest: uprisings likely</span>');
  setHTML($('#buffs'), buffs.join(''));
}

function updateRegionPanel(st, nid) {
  const id = app.hover >= 0 ? app.hover : app.inspect;
  if (id < 0) { setHTML($('#region-panel'), '<p class="hint">Hover a region for details.</p>'); return; }
  const r = st.regions[id], m = st.map.regions[id];
  const type = regionType(st, id);
  const owner = r.owner >= 0 ? st.nations[r.owner] : null;
  let up = '';
  if (r.owner === nid && nid >= 0) {
    const allowed = can(st, app.myId, 'economy');
    const gold = st.nations[nid].gold;
    up = `<div class="rp-up">${['fort', 'dev'].map((k) => {
      const lvl = r[k], max = COMMON[k].max;
      const cost = upgradeCost(st, id, k);
      const dis = !allowed || lvl >= max || gold < cost;
      return `<button class="btn small" data-upgrade="${k}" data-region="${id}" ${dis ? 'disabled' : ''} title="${COMMON[k].desc}">${COMMON[k].icon} ${COMMON[k].name} ${lvl >= max ? '(max)' : cost + 'g'}</button>`;
    }).join('')}</div>${allowed ? '' : '<p class="hint">Upgrades are the Minister\'s job.</p>'}`;
  }
  const n = nid >= 0 ? st.nations[nid] : null;
  const priceLine = n && n.gov === 'capitalism' && r.owner !== nid && !(owner && owner.capital === id)
    ? `<span>Buy price</span><b>${bribePrice(st, nid, id)}g</b>` : '';
  setHTML($('#region-panel'), `
    <div class="rp-title"><span class="sw" style="width:10px;height:10px;border-radius:2px;background:${owner ? owner.color : '#cfc6a8'}"></span>${esc(m.name)}</div>
    <div class="rp-grid">
      <span>Owner</span><b>${owner ? esc(nationTitle(owner)) : 'Unclaimed'}</b>
      <span>Type</span><b>${TYPE_INFO[type].label}${m.sea.length ? ' · sea lane' : ''}</b>
      <span>Troops</span><b>${Math.floor(r.troops)}</b>
      <span>Defense</span><b>×${defenseMultiplier(st, id).toFixed(2)}</b>
      <span>Fort / Dev</span><b>${r.fort} / ${r.dev}</b>
      ${priceLine}
    </div>${up}`);
}

function updateLog(st) {
  const entries = st.log.slice(-7).map((l) => ({ ...l, chat: false }));
  if (app.net) for (const c of st.chat.slice(-5)) entries.push({ t: c.t, text: `${c.from}: ${c.text}`, kind: 'chat', chat: true });
  entries.sort((a, b) => a.t - b.t);
  setHTML($('#log'), entries.slice(-8).map((l) => `<li class="${l.kind}"><span class="lt">${fmtTime(l.t)}</span>${esc(l.text)}</li>`).join(''));
}

function showGameOver(st, n) {
  app.overShown = true;
  const won = n && st.winner.team === n.team;
  $('#over-title').textContent = won ? '🏆 Victory!' : n ? '☠ Defeat' : 'Game over';
  const winners = st.nations.filter((x) => x.team === st.winner.team).map(nationTitle).join(' & ');
  $('#over-reason').textContent = `${winners || 'Nobody'}: ${st.winner.reason} after ${fmtTime(st.winner.time)}.`;
  $('#over-stats').innerHTML = '<tr><th>Nation</th><th>Gov</th><th>Peak regions</th><th>Captured</th><th>Lost</th></tr>' +
    st.nations.map((x) => `<tr><td><span style="color:${x.color}">■</span> ${esc(nationTitle(x))}${x.isAI ? '' : ' 👤'}</td><td>${GOVS[x.gov].icon}</td>
      <td>${x.stats.peakRegions}</td><td>${x.stats.captured}</td><td>${x.stats.lost}</td></tr>`).join('');
  $('#modal-over').classList.remove('hidden');
}

// ======================================================================= main loop

let last = performance.now();
let hudTimer = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (app.mode === 'game' && app.state) {
    const st = app.state;
    if (app.isAuthority) {
      if (!app.paused) {
        app.acc += dt * app.speed;
        while (app.acc >= TICK) { step(st, TICK); app.acc -= TICK; }
      }
      if (app.net && now - app.lastPublish > 250) { app.lastPublish = now; app.net.publishState(toSnapshot(st)); }
    } else {
      moveArmies(st, dt, false); // smooth army motion between snapshots
      if (now - app.lastStateAt > 8000 && app.lastStateAt) { app.lastStateAt = 0; toast('No updates from the host. They may have left.', 'err'); }
    }
    const nid = myNationId();
    const view = {
      hover: app.hover, selected: app.selected, drag: app.drag?.moved, mouseWorld: app.mouseWorld, myNation: nid,
      targeting: !!app.targeting,
      targetValid: app.targeting && app.hover >= 0 && !validateTarget(st, nid, app.targeting, app.hover),
    };
    renderer.draw(st, view, now);
    hudTimer -= dt;
    if (hudTimer <= 0) { hudTimer = 0.15; updateHud(); }
  } else if (app.demo) {
    step(app.demo, dt * 2);
    if (app.demo.time > 600) startDemo();
    renderer.cam.x += Math.sin(now / 9000) * 0.15;
    renderer.draw(app.demo, { hover: -1, selected: new Set(), myNation: -1 }, now);
  }
  requestAnimationFrame(frame);
}

initMenu();
startDemo();
requestAnimationFrame(frame);

// Exposed for debugging in the browser console.
window.conquest = app;
window.conquestRenderer = renderer;
