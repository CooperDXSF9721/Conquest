// Canvas renderer: ocean, regions, borders, labels, armies, pings.
import { NEUTRAL_COLOR, armyPosition, findPath } from './game.js';
import { fmt, pointInPoly } from './util.js';

const TYPE_ICON = { industry: '🏭', farm: '🌾', port: '⚓' };

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function shade(hex, f) {
  const [r, g, b] = hexToRgb(hex);
  const m = (c) => Math.round(f >= 0 ? c + (255 - c) * f : c * (1 + f));
  return `rgb(${m(r)},${m(g)},${m(b)})`;
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.cam = { x: 1000, y: 625, z: 0.6 };
    this.paths = null;
    this.mapRef = null;
    this.colorCache = new Map();
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = window.innerWidth; this.h = window.innerHeight;
    this.canvas.width = this.w * this.dpr; this.canvas.height = this.h * this.dpr;
  }

  setMap(map) {
    this.mapRef = map;
    this.paths = map.regions.map((r) => {
      const p = new Path2D();
      r.poly.forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y)));
      p.closePath();
      return p;
    });
    this.coast = new Path2D();
    map.regions.forEach((r) => {
      for (let i = 0; i < r.poly.length; i++) {
        const a = r.poly[i], b = r.poly[(i + 1) % r.poly.length];
        if (a[2] === -1) { this.coast.moveTo(a[0], a[1]); this.coast.lineTo(b[0], b[1]); }
      }
    });
    this.fit();
  }

  fit() {
    const m = this.mapRef;
    if (!m) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const r of m.regions) for (const [x, y] of r.poly) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
    this.cam.x = (minX + maxX) / 2; this.cam.y = (minY + maxY) / 2;
    this.cam.z = Math.min(this.w / (maxX - minX + 120), (this.h - 60) / (maxY - minY + 120));
  }

  focus(x, y, z) { this.cam.x = x; this.cam.y = y; if (z) this.cam.z = z; }

  toWorld(sx, sy) { return { x: (sx - this.w / 2) / this.cam.z + this.cam.x, y: (sy - this.h / 2) / this.cam.z + this.cam.y }; }
  toScreen(wx, wy) { return { x: (wx - this.cam.x) * this.cam.z + this.w / 2, y: (wy - this.cam.y) * this.cam.z + this.h / 2 }; }

  zoomAt(sx, sy, factor) {
    const before = this.toWorld(sx, sy);
    this.cam.z = Math.min(4, Math.max(0.25, this.cam.z * factor));
    const after = this.toWorld(sx, sy);
    this.cam.x += before.x - after.x; this.cam.y += before.y - after.y;
  }

  pan(dx, dy) { this.cam.x -= dx / this.cam.z; this.cam.y -= dy / this.cam.z; }

  hit(state, wx, wy) {
    if (!this.paths) return -1;
    const R = this.mapRef.regions;
    for (let i = 0; i < R.length; i++) if (pointInPoly(wx, wy, R[i].poly)) return i;
    return -1;
  }

  regionColor(state, id) {
    const owner = state.regions[id].owner;
    const base = owner < 0 ? NEUTRAL_COLOR : state.nations[owner].color;
    const key = base + id;
    let c = this.colorCache.get(key);
    if (!c) { c = shade(base, ((id * 37) % 11 - 5) / 60); this.colorCache.set(key, c); }
    return c;
  }

  draw(state, view, now) {
    const { ctx, dpr, cam, w, h } = this;
    const M = state.map;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Ocean
    const g = ctx.createRadialGradient(w / 2, h / 2, 50, w / 2, h / 2, Math.max(w, h) * 0.8);
    g.addColorStop(0, '#16345a'); g.addColorStop(1, '#0a1a31');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);

    ctx.setTransform(dpr * cam.z, 0, 0, dpr * cam.z, dpr * (w / 2 - cam.x * cam.z), dpr * (h / 2 - cam.y * cam.z));
    const px = 1 / cam.z; // one screen pixel in world units

    // Subtle ocean grid
    ctx.strokeStyle = 'rgba(255,255,255,0.035)'; ctx.lineWidth = px;
    ctx.beginPath();
    for (let x = 0; x <= M.width; x += 100) { ctx.moveTo(x, 0); ctx.lineTo(x, M.height); }
    for (let y = 0; y <= M.height; y += 100) { ctx.moveTo(0, y); ctx.lineTo(M.width, y); }
    ctx.stroke();

    // Coast glow
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(120,190,255,0.10)'; ctx.lineWidth = 26; ctx.stroke(this.coast);
    ctx.strokeStyle = 'rgba(150,210,255,0.18)'; ctx.lineWidth = 12; ctx.stroke(this.coast);

    // Sea lanes
    ctx.setLineDash([10, 9]); ctx.strokeStyle = 'rgba(200,230,255,0.35)'; ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (const r of M.regions) for (const s of r.sea) if (s > r.id) { ctx.moveTo(r.cx, r.cy); ctx.lineTo(M.regions[s].cx, M.regions[s].cy); }
    ctx.stroke(); ctx.setLineDash([]);

    // Regions
    for (let i = 0; i < M.regions.length; i++) {
      ctx.fillStyle = this.regionColor(state, i);
      ctx.fill(this.paths[i]);
    }
    // Inner borders
    ctx.strokeStyle = 'rgba(20,25,35,0.28)'; ctx.lineWidth = Math.max(0.8, px);
    for (const p of this.paths) ctx.stroke(p);

    // Nation borders and coastline
    const owners = state.regions.map((r) => r.owner);
    const coastPath = new Path2D();
    for (let i = 0; i < M.regions.length; i++) {
      const r = M.regions[i];
      const o = owners[i];
      ctx.beginPath();
      let any = false;
      for (let k = 0; k < r.poly.length; k++) {
        const a = r.poly[k], b = r.poly[(k + 1) % r.poly.length];
        const nb = a[2];
        if (nb === -1) { coastPath.moveTo(a[0], a[1]); coastPath.lineTo(b[0], b[1]); continue; }
        if (owners[nb] !== o && o >= 0) { ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); any = true; }
      }
      if (any) { ctx.strokeStyle = shade(state.nations[o].color, -0.45); ctx.lineWidth = Math.max(2.2, 2.6 * px); ctx.stroke(); }
    }
    ctx.strokeStyle = 'rgba(15,30,50,0.9)'; ctx.lineWidth = Math.max(1.6, 1.8 * px); ctx.stroke(coastPath);

    // Hover / selection / targeting highlights
    const pulse = 0.5 + 0.5 * Math.sin(now / 180);
    if (view.hover >= 0) { ctx.fillStyle = 'rgba(255,255,255,0.16)'; ctx.fill(this.paths[view.hover]); }
    for (const id of view.selected) {
      ctx.fillStyle = `rgba(255,255,255,${0.12 + 0.12 * pulse})`; ctx.fill(this.paths[id]);
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 * px; ctx.stroke(this.paths[id]);
    }
    if (view.targeting && view.hover >= 0) {
      ctx.strokeStyle = view.targetValid ? '#f2c14e' : '#ef5b4c'; ctx.lineWidth = 3.5 * px; ctx.stroke(this.paths[view.hover]);
    }

    // Route preview from the first selected region to the hovered target
    if (view.selected.size && view.hover >= 0 && !view.selected.has(view.hover) && view.myNation >= 0 && !view.targeting) {
      const from = [...view.selected][0];
      const path = findPath(state, view.myNation, from, view.hover);
      ctx.lineWidth = 3 * px;
      ctx.strokeStyle = path ? 'rgba(255,255,255,0.85)' : 'rgba(239,91,76,0.8)';
      ctx.setLineDash([8 * px, 6 * px]);
      ctx.beginPath();
      const pts = path || [from, view.hover];
      pts.forEach((id, k) => { const r = M.regions[id]; k ? ctx.lineTo(r.cx, r.cy) : ctx.moveTo(r.cx, r.cy); });
      ctx.stroke(); ctx.setLineDash([]);
    }

    // Drag arrows
    if (view.drag && view.mouseWorld) {
      ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 3 * px;
      for (const id of view.selected) {
        const r = M.regions[id];
        drawArrow(ctx, r.cx, r.cy, view.mouseWorld.x, view.mouseWorld.y, 12 * px);
      }
    }

    // Army trails (world space)
    ctx.lineWidth = 1.5 * px;
    for (const a of state.armies) {
      const p = armyPosition(state, a);
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.beginPath(); ctx.moveTo(p.x, p.y);
      for (let k = a.seg + 1; k < a.path.length; k++) ctx.lineTo(M.regions[a.path[k]].cx, M.regions[a.path[k]].cy);
      ctx.stroke();
    }

    // -------- screen-space overlay (labels stay readable at any zoom)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const showIcons = cam.z > 0.8;
    const showNames = cam.z > 1.1;
    for (let i = 0; i < M.regions.length; i++) {
      const r = M.regions[i], s = this.toScreen(r.cx, r.cy);
      if (s.x < -40 || s.y < -40 || s.x > w + 40 || s.y > h + 40) continue;
      const reg = state.regions[i];
      const isCap = reg.owner >= 0 && state.nations[reg.owner].capital === i;
      const txt = fmt(reg.troops);
      const fs = Math.round(Math.min(15, Math.max(10, 11 * Math.sqrt(cam.z))));
      ctx.font = `700 ${fs}px Inter, system-ui, sans-serif`;
      const tw = ctx.measureText(txt).width + 10;
      const bh = fs + 6;
      ctx.fillStyle = 'rgba(10,14,24,0.72)';
      roundRect(ctx, s.x - tw / 2, s.y - bh / 2, tw, bh, bh / 2); ctx.fill();
      if (reg.owner >= 0) { ctx.strokeStyle = state.nations[reg.owner].color; ctx.lineWidth = 1.5; ctx.stroke(); }
      ctx.fillStyle = '#fff'; ctx.fillText(txt, s.x, s.y + 0.5);
      if (isCap) {
        ctx.font = `${fs + 4}px serif`; ctx.fillStyle = '#ffd45a';
        ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 3;
        ctx.strokeText('★', s.x, s.y - bh / 2 - fs * 0.55); ctx.fillText('★', s.x, s.y - bh / 2 - fs * 0.55);
      }
      if (showIcons) {
        const icons = TYPE_ICON[r.type] || '';
        ctx.font = `${fs + 1}px serif`;
        if (icons) ctx.fillText(icons, s.x - tw / 2 - fs * 0.75, s.y);
        if (reg.fort || reg.dev) {
          ctx.font = `600 ${fs - 3}px Inter, sans-serif`; ctx.fillStyle = 'rgba(255,255,255,0.9)';
          const tag = (reg.fort ? '🛡' + reg.fort : '') + (reg.dev ? ' ⚙' + reg.dev : '');
          ctx.fillText(tag.trim(), s.x, s.y + bh / 2 + fs * 0.55);
        }
      }
      if (showNames) {
        ctx.font = `600 ${fs - 2}px Inter, sans-serif`; ctx.fillStyle = 'rgba(20,20,30,0.75)';
        ctx.fillText(r.name, s.x, s.y - bh / 2 - (isCap ? fs * 1.5 : fs * 0.5));
      }
    }

    // Armies
    for (const a of state.armies) {
      const p = armyPosition(state, a);
      const s = this.toScreen(p.x, p.y);
      const n = state.nations[a.owner];
      const rad = Math.min(18, 7 + Math.sqrt(a.troops) * 0.7);
      ctx.beginPath(); ctx.arc(s.x, s.y, rad, 0, Math.PI * 2);
      ctx.fillStyle = n ? n.color : '#888'; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
      ctx.font = `700 ${rad > 11 ? 11 : 9}px Inter, sans-serif`; ctx.fillStyle = '#fff';
      ctx.fillText(fmt(a.troops), s.x, s.y + 0.5);
    }

    // Pings
    for (const p of state.pings) {
      const s = this.toScreen(p.x, p.y);
      const life = (p.until - state.time) / 4;
      const n = state.nations[p.nation];
      for (let k = 0; k < 3; k++) {
        const ph = ((now / 900 + k / 3) % 1);
        ctx.beginPath(); ctx.arc(s.x, s.y, 8 + ph * 36, 0, Math.PI * 2);
        ctx.strokeStyle = (n ? n.color : '#fff'); ctx.globalAlpha = (1 - ph) * Math.max(0, life); ctx.lineWidth = 3; ctx.stroke();
      }
      ctx.globalAlpha = Math.max(0, life);
      ctx.font = '600 12px Inter, sans-serif'; ctx.fillStyle = '#fff';
      ctx.fillText('📍 ' + p.name, s.x, s.y - 50);
      ctx.globalAlpha = 1;
    }
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function drawArrow(ctx, x1, y1, x2, y2, head) {
  const ang = Math.atan2(y2 - y1, x2 - x1);
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
  ctx.lineTo(x2 - head * Math.cos(ang - 0.45), y2 - head * Math.sin(ang - 0.45));
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - head * Math.cos(ang + 0.45), y2 - head * Math.sin(ang + 0.45));
  ctx.stroke();
}
