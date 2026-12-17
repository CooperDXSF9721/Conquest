// Procedural world map: Voronoi regions over noise-shaped continents,
// connected by land borders and sea lanes.
import { makeRng, makeNoise, dist, polyCentroid, makeName } from './util.js';

export const WORLD_W = 2000;
export const WORLD_H = 1250;

export const MAP_SIZES = {
  small: { regions: 60, label: 'Small (60 regions)' },
  medium: { regions: 95, label: 'Medium (95 regions)' },
  large: { regions: 140, label: 'Large (140 regions)' },
};

// Clip a convex polygon (vertices carry `e`, the label of the edge leaving
// that vertex) to the half-plane of points closer to site a than site b.
function clipHalfPlane(poly, ax, ay, bx, by, label) {
  const mx = (ax + bx) / 2, my = (ay + by) / 2;
  const nx = bx - ax, ny = by - ay;
  const side = (p) => (p.x - mx) * nx + (p.y - my) * ny; // <= 0 means inside
  const out = [];
  for (let k = 0; k < poly.length; k++) {
    const p = poly[k], q = poly[(k + 1) % poly.length];
    const sp = side(p), sq = side(q);
    const pin = sp <= 0, qin = sq <= 0;
    if (pin) out.push(p);
    if (pin !== qin) {
      const t = sp / (sp - sq);
      const I = { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, e: pin ? label : p.e };
      out.push(I);
    }
  }
  return out;
}

export function generateMap(seed, sizeKey = 'medium') {
  const rng = makeRng(seed);
  const noise = makeNoise(rng);
  const target = (MAP_SIZES[sizeKey] || MAP_SIZES.medium).regions;
  const landFraction = 0.5;
  const total = Math.round(target / landFraction);

  // Best-candidate sampling for evenly spread sites.
  const sites = [];
  const margin = 10;
  for (let i = 0; i < total; i++) {
    let best = null, bestD = -1;
    for (let c = 0; c < 12; c++) {
      const x = margin + rng() * (WORLD_W - margin * 2), y = margin + rng() * (WORLD_H - margin * 2);
      let d = Infinity;
      for (const s of sites) { const dd = (s.x - x) ** 2 + (s.y - y) ** 2; if (dd < d) d = dd; }
      if (d > bestD) { bestD = d; best = { x, y }; }
    }
    sites.push(best);
  }

  // Elevation: fractal noise pushed down near the map edges.
  const ox = rng() * 100, oy = rng() * 100;
  for (const s of sites) {
    const nx = s.x / WORLD_W, ny = s.y / WORLD_H;
    const edge = Math.min(nx, 1 - nx, ny * 1.3, (1 - ny) * 1.3);
    const falloff = Math.min(1, edge * 5);
    s.h = noise(ox + nx * 4, oy + ny * 2.6, 5) * (0.35 + 0.65 * falloff);
  }
  const sorted = sites.map((s) => s.h).sort((a, b) => b - a);
  const threshold = sorted[Math.floor(total * landFraction)];
  sites.forEach((s) => (s.land = s.h > threshold));

  // Voronoi cells by half-plane clipping (fine for a few hundred sites).
  const cells = sites.map((s, i) => {
    let poly = [
      { x: 0, y: 0, e: -1 }, { x: WORLD_W, y: 0, e: -1 },
      { x: WORLD_W, y: WORLD_H, e: -1 }, { x: 0, y: WORLD_H, e: -1 },
    ];
    // Sort others by distance so the polygon shrinks fast.
    const order = sites.map((o, j) => j).filter((j) => j !== i)
      .sort((a, b) => (sites[a].x - s.x) ** 2 + (sites[a].y - s.y) ** 2 - ((sites[b].x - s.x) ** 2 + (sites[b].y - s.y) ** 2));
    for (const j of order) {
      const o = sites[j];
      // Skip sites too far to affect the current polygon.
      let maxR = 0;
      for (const p of poly) maxR = Math.max(maxR, (p.x - s.x) ** 2 + (p.y - s.y) ** 2);
      if ((o.x - s.x) ** 2 + (o.y - s.y) ** 2 > 4 * maxR) break;
      poly = clipHalfPlane(poly, s.x, s.y, o.x, o.y, j);
    }
    return poly;
  });

  // Keep land cells, remapping neighbour labels.
  const landIdx = new Map();
  sites.forEach((s, i) => { if (s.land) landIdx.set(i, landIdx.size); });
  let regions = [];
  sites.forEach((s, i) => {
    if (!s.land) return;
    const poly = cells[i].map((p) => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10, landIdx.has(p.e) ? landIdx.get(p.e) : -1]);
    const c = polyCentroid(poly);
    const neighbors = [...new Set(poly.map((p) => p[2]).filter((e) => e >= 0))];
    const coastal = poly.some((p) => p[2] === -1);
    regions.push({ id: regions.length, poly, cx: c.x, cy: c.y, area: c.area, neighbors, sea: [], coastal });
  });

  // Make adjacency symmetric.
  for (const r of regions) for (const n of r.neighbors) if (!regions[n].neighbors.includes(r.id)) regions[n].neighbors.push(r.id);

  // Connected components over land borders.
  const comp = new Array(regions.length).fill(-1);
  let compCount = 0;
  for (const r of regions) {
    if (comp[r.id] >= 0) continue;
    const stack = [r.id]; comp[r.id] = compCount;
    while (stack.length) { const c = stack.pop(); for (const n of regions[c].neighbors) if (comp[n] < 0) { comp[n] = compCount; stack.push(n); } }
    compCount++;
  }

  // Sea lanes: join every component to the rest (Kruskal over coastal pairs).
  const coastal = regions.filter((r) => r.coastal);
  const pairs = [];
  for (let i = 0; i < coastal.length; i++) for (let j = i + 1; j < coastal.length; j++) {
    const a = coastal[i], b = coastal[j];
    if (a.neighbors.includes(b.id)) continue;
    pairs.push([dist(a.cx, a.cy, b.cx, b.cy), a.id, b.id]);
  }
  pairs.sort((x, y) => x[0] - y[0]);
  const parent = Array.from({ length: compCount }, (_, i) => i);
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const addLane = (a, b) => { regions[a].sea.push(b); regions[b].sea.push(a); };
  for (const [, a, b] of pairs) {
    const ca = find(comp[a]), cb = find(comp[b]);
    if (ca !== cb) { parent[ca] = cb; addLane(a, b); }
  }
  // A few extra short lanes between different landmasses for route variety.
  let extras = Math.max(2, Math.round(compCount * 0.8));
  for (const [d, a, b] of pairs) {
    if (extras <= 0) break;
    if (comp[a] !== comp[b] && d < 260 && !regions[a].sea.includes(b) && regions[a].sea.length < 2 && regions[b].sea.length < 2) { addLane(a, b); extras--; }
  }

  // Region types and names.
  for (const r of regions) {
    const roll = rng();
    if (r.sea.length) r.type = 'port';
    else if (roll < 0.14) r.type = 'industry';
    else if (roll < 0.34) r.type = 'farm';
    else r.type = 'town';
    r.name = makeName(rng);
    r.links = [...r.neighbors, ...r.sea];
  }

  return { seed, width: WORLD_W, height: WORLD_H, regions, sizeKey };
}

// Spread capitals apart with farthest-point sampling.
export function pickCapitals(map, count, rng) {
  const cands = map.regions.filter((r) => r.links.length >= 2);
  const caps = [rng.pick(cands)];
  while (caps.length < count) {
    let best = null, bestD = -1;
    for (const r of cands) {
      if (caps.includes(r)) continue;
      const d = Math.min(...caps.map((c) => dist(c.cx, c.cy, r.cx, r.cy)));
      if (d > bestD) { bestD = d; best = r; }
    }
    caps.push(best);
  }
  return caps.map((c) => c.id);
}
