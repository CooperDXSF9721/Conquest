// Networking transports for co-op. Both expose the same interface:
//
//   await t.connect()
//   await t.createRoom()            -> code   (caller becomes host)
//   await t.joinRoom(code)
//   t.updateMe(record)              lobby record {name, slot, role, gov, nationName}
//   t.setMeta(meta)                 host only {host, status, settings}
//   t.onMeta(cb) / t.onPlayers(cb)  players: { uid: record }
//   t.sendCommand(cmd)              client -> host
//   t.onCommand(cb(uid, cmd))       host
//   t.publishState(json)            host -> clients
//   t.onState(cb(json))
//   t.leave()
//
// The host is authoritative: it runs the simulation and streams snapshots.
import { firebaseConfig, FIREBASE_SDK_VERSION } from './firebase-config.js';
import { uid as makeUid } from './util.js';

export function makeRoomCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 5; i++) s += A[Math.floor(Math.random() * A.length)];
  return s;
}

class Emitter {
  constructor() { this.handlers = {}; this.last = {}; }
  on(k, cb) { (this.handlers[k] ||= []).push(cb); }
  emit(k, ...a) { for (const cb of this.handlers[k] || []) cb(...a); }
  // Like emit, but remembers the value so late subscribers still get it.
  emitSticky(k, v) { this.last[k] = v; this.emit(k, v); }
  sub(k, cb) { this.on(k, cb); if (k in this.last) cb(this.last[k]); }
}

// ---------------------------------------------------------------------------
// Same-device transport: several browser tabs talk over BroadcastChannel.
// Great for trying co-op without any server.
// ---------------------------------------------------------------------------
export class TabTransport extends Emitter {
  constructor() {
    super();
    this.kind = 'tabs';
    this.uid = sessionStorage.getItem('conquest-uid') || makeUid();
    sessionStorage.setItem('conquest-uid', this.uid);
    this.isHost = false;
    this.players = {};
    this.seen = {};
    this.meta = null;
    this.lastState = null;
  }
  async connect() {}

  _open(code) {
    this.code = code;
    this.ch = new BroadcastChannel('conquest-room-' + code);
    this.ch.onmessage = (e) => this._recv(e.data);
    this.timer = setInterval(() => this._heartbeat(), 1500);
    window.addEventListener('beforeunload', () => this.leave());
  }

  async createRoom() {
    const code = makeRoomCode();
    this.isHost = true;
    this._open(code);
    return code;
  }

  async joinRoom(code) {
    code = code.toUpperCase();
    this._open(code);
    this.ch.postMessage({ k: 'join', uid: this.uid });
    const ok = await new Promise((res) => {
      const t = setTimeout(() => res(false), 2000);
      this.on('meta', () => { clearTimeout(t); res(true); });
    });
    if (!ok) { this.leave(); throw new Error('Room not found. Is the host tab still open on this device?'); }
  }

  _recv(m) {
    if (this.isHost) {
      if (m.k === 'join') { this.seen[m.uid] = Date.now(); this._broadcastLobby(); if (this.lastState) this.ch.postMessage({ k: 'state', json: this.lastState }); }
      if (m.k === 'me') { this.seen[m.uid] = Date.now(); this.players[m.uid] = m.rec; this._broadcastLobby(); this.emitSticky('players', { ...this.players }); }
      if (m.k === 'leave') { delete this.players[m.uid]; this._broadcastLobby(); this.emitSticky('players', { ...this.players }); }
      if (m.k === 'cmd') this.emit('command', m.uid, m.cmd);
    } else {
      if (m.k === 'meta') { this.hostSeen = Date.now(); this.meta = m.meta; this.emitSticky('meta', m.meta); }
      if (m.k === 'players') { this.players = m.players; this.emitSticky('players', { ...m.players }); }
      if (m.k === 'state') { this.hostSeen = Date.now(); this.emitSticky('state', m.json); }
    }
  }

  _broadcastLobby() {
    if (!this.ch) return;
    this.ch.postMessage({ k: 'meta', meta: this.meta });
    this.ch.postMessage({ k: 'players', players: this.players });
  }

  _heartbeat() {
    if (this.isHost) {
      // Drop lobby players whose tabs closed without saying goodbye.
      const now = Date.now();
      let changed = false;
      for (const id of Object.keys(this.players)) {
        if (id !== this.uid && now - (this.seen[id] || 0) > 8000) { delete this.players[id]; changed = true; }
      }
      if (changed) this.emitSticky('players', { ...this.players });
      this._broadcastLobby();
    } else {
      if (this.myRec) this.ch.postMessage({ k: 'me', uid: this.uid, rec: this.myRec });
      if (this.hostSeen && Date.now() - this.hostSeen > 7000) { this.hostSeen = 0; this.emit('hostLost'); }
    }
  }

  updateMe(rec) {
    this.myRec = { ...this.myRec, ...rec };
    if (this.isHost) { this.players[this.uid] = this.myRec; this._broadcastLobby(); this.emitSticky('players', { ...this.players }); }
    else this.ch.postMessage({ k: 'me', uid: this.uid, rec: this.myRec });
  }
  setMeta(meta) { this.meta = meta; this._broadcastLobby(); this.emitSticky('meta', meta); }
  onMeta(cb) { this.sub('meta', cb); }
  onPlayers(cb) { this.sub('players', cb); }
  onHostLost(cb) { this.on('hostLost', cb); }
  sendCommand(cmd) { this.ch.postMessage({ k: 'cmd', uid: this.uid, cmd }); }
  onCommand(cb) { this.on('command', cb); }
  publishState(json) { this.lastState = json; this.ch?.postMessage({ k: 'state', json }); }
  onState(cb) { this.sub('state', cb); }
  leave() {
    if (!this.ch) return;
    try { this.ch.postMessage({ k: 'leave', uid: this.uid }); } catch { /* closed */ }
    clearInterval(this.timer);
    this.ch.close();
    this.ch = null;
  }
}

// ---------------------------------------------------------------------------
// Firebase Realtime Database transport for real online play.
//
// rooms/{code}/meta              host-owned: {host, status, settings, updated}
// rooms/{code}/players/{uid}     each player's lobby record
// rooms/{code}/commands/{push}   client orders, consumed and deleted by host
// rooms/{code}/state             host snapshot (JSON string), ~5 times a second
// ---------------------------------------------------------------------------
export class FirebaseTransport extends Emitter {
  constructor() {
    super();
    this.kind = 'firebase';
    this.isHost = false;
    this.unsubs = [];
  }

  async connect() {
    const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;
    const [appMod, authMod, db] = await Promise.all([
      import(`${base}/firebase-app.js`),
      import(`${base}/firebase-auth.js`),
      import(`${base}/firebase-database.js`),
    ]);
    this.db = db;
    const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(firebaseConfig);
    const auth = authMod.getAuth(app);
    const cred = await authMod.signInAnonymously(auth);
    this.uid = cred.user.uid;
    this.database = db.getDatabase(app);
  }

  r(path) { return this.db.ref(this.database, `rooms/${this.code}${path ? '/' + path : ''}`); }

  async createRoom() {
    const { get } = this.db;
    for (let tries = 0; tries < 5; tries++) {
      this.code = makeRoomCode();
      const snap = await get(this.r('meta'));
      if (!snap.exists()) break;
    }
    this.isHost = true;
    await this.db.set(this.r('meta'), { host: this.uid, status: 'lobby', settings: {}, updated: this.db.serverTimestamp() });
    this._listen();
    // Clear stale state from a previous game with the same code.
    await this.db.remove(this.r('state'));
    await this.db.remove(this.r('commands'));
    return this.code;
  }

  async joinRoom(code) {
    this.code = code.toUpperCase();
    const snap = await this.db.get(this.r('meta'));
    if (!snap.exists()) throw new Error('Room not found. Check the code.');
    this.isHost = snap.val().host === this.uid; // rejoining as host after a refresh
    this._listen();
  }

  _listen() {
    const { onValue, onChildAdded, remove } = this.db;
    this.unsubs.push(onValue(this.r('meta'), (s) => { if (s.exists()) this.emitSticky('meta', s.val()); }));
    this.unsubs.push(onValue(this.r('players'), (s) => this.emitSticky('players', s.val() || {})));
    if (this.isHost) {
      this.unsubs.push(onChildAdded(this.r('commands'), (s) => {
        const v = s.val();
        remove(s.ref);
        try { this.emit('command', v.uid, JSON.parse(v.cmd)); } catch { /* ignore bad command */ }
      }));
    } else {
      this.unsubs.push(onValue(this.r('state'), (s) => { if (s.exists()) this.emitSticky('state', s.val()); }));
    }
  }

  updateMe(rec) {
    this.myRec = { ...this.myRec, ...rec };
    const me = this.r('players/' + this.uid);
    this.db.set(me, this.myRec);
    if (!this.disconnectSet) { this.db.onDisconnect(me).remove(); this.disconnectSet = true; }
  }
  setMeta(meta) { this.db.set(this.r('meta'), { ...meta, updated: this.db.serverTimestamp() }); }
  onMeta(cb) { this.sub('meta', cb); }
  onPlayers(cb) { this.sub('players', cb); }
  onHostLost(cb) { this.on('hostLost', cb); }
  sendCommand(cmd) { this.db.push(this.r('commands'), { uid: this.uid, cmd: JSON.stringify(cmd) }); }
  onCommand(cb) { this.on('command', cb); }
  publishState(json) { this.db.set(this.r('state'), json); }
  onState(cb) { this.sub('state', cb); }
  leave() {
    for (const u of this.unsubs) try { u(); } catch { /* already gone */ }
    this.unsubs = [];
    if (this.code && this.uid) this.db?.remove(this.r('players/' + this.uid));
  }
}
