// An imported 3D model (lib/model.ts) as something elastic: a 3D-printed coil spring, a flat spiral
// (clock) spring, or anything bendy (a flexure, a ruler, a leaf spring). Its wire, coils and strip are
// worked out from the model itself (rays across it), unless its settings give them; then the same
// textbook numbers as the built-in springs (parts/elastic.ts): k = 4 G J / (pi D^3 n) for a coil
// (J: its wire's twisting constant, round or flat), E b t^3 / 12 L for a spiral, E I / length to bend.
import * as THREE from 'three';
import { ELASTIC, GPA, MPA, elasticOptions, flexBuild, longest, pickMesh } from '../parts/elastic';
import { group, mat } from '../parts/geo';
import type { BodyDef, ColliderDef, JointDef, ParamDef, V3 } from '../parts/types';
import { hullOf } from './model';

export const MODEL_ELASTIC_PARAMS: ParamDef[] = [
  { key: 'elastic', label: 'Elastic', kind: 'select', options: [
    { value: 'rigid', label: 'No: rigid' },
    { value: 'bendy', label: 'Bendy (bends along its length)' },
    { value: 'coil', label: 'Coil spring (squeezes along its height)' },
    { value: 'spiral', label: 'Spiral spring (its middle winds round)' },
  ] },
  { key: 'elasticMaterial', label: 'Printed in / made of', kind: 'select', options: elasticOptions(['petg', 'pla', 'nylon', 'tpu', 'springSteel', 'phosphorBronze', 'brass', 'steel', 'aluminium', 'acrylic', 'wood', 'rubber', 'foam']) },
  { key: 'springWire', label: 'Spring wire / strip thickness (0: work it out)', kind: 'number', min: 0, max: 30, step: 0.05, unit: 'mm' },
  { key: 'springCoils', label: 'Spring coils (0: count them)', kind: 'number', min: 0, max: 80, step: 0.5 },
];
export const MODEL_ELASTIC_DEFAULTS = { elastic: 'rigid', elasticMaterial: 'petg', springWire: 0, springCoils: 0 };

/** the value `q` of the way up the sorted list (0.5: the median) */
const pct = (xs: number[], q: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * q))];
};
const median = (xs: number[]) => pct(xs, 0.5);

/** where a ray goes in and out of the model: [in, out] distances along it */
function segments(target: THREE.Mesh, from: THREE.Vector3, dir: THREE.Vector3, far: number) {
  const rc = new THREE.Raycaster(from, dir, 0, far);
  const hits = rc.intersectObject(target, false).map((h) => h.distance).sort((a, b) => a - b);
  // (two triangles meeting on the ray give the same point twice)
  const ds: number[] = [];
  for (const d of hits) if (!ds.length || d - ds[ds.length - 1] > 1e-4) ds.push(d);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < ds.length; i += 2) out.push([ds[i], ds[i + 1]]);
  return out;
}

const shapeCache = new WeakMap<THREE.BufferGeometry, Map<string, any>>();
function cached<T>(geo: THREE.BufferGeometry, key: string, make: () => T): T {
  let m = shapeCache.get(geo);
  if (!m) shapeCache.set(geo, (m = new Map()));
  if (!m.has(key)) m.set(key, make());
  return m.get(key);
}
const probe = (geo: THREE.BufferGeometry) => new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));

/** a coil spring standing on its end (Y up): its wire across (radially) and along (axially), its
 *  outer radius, and how many times a line up its side crosses the wire */
export function measureCoil(geo: THREE.BufferGeometry) {
  return cached(geo, 'coil', () => {
    geo.computeBoundingBox();
    const bb = geo.boundingBox!, H = bb.max.y - bb.min.y;
    const Rout = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z) / 2;
    const m = probe(geo);
    const across: number[] = [];
    for (let k = 0; k < 32; k++) {
      const y = bb.min.y + (H * (k + 0.5)) / 32;
      for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const from = new THREE.Vector3(-dx * (Rout + 1), y, -dz * (Rout + 1));
        const s = segments(m, from, new THREE.Vector3(dx, 0, dz), 2 * Rout + 2)[0];
        if (s && s[1] - s[0] < Rout * 0.75) across.push(s[1] - s[0]);
      }
    }
    // (rays at all heights cut a round wire off its middle too: its thickness is near the longest
    //  cuts; a flat (printed, square) wire's cuts are all about the same)
    const b = pct(across, 0.85);
    const round = median(across) / b < 0.93;
    const Rmid = Rout - (Number.isFinite(b) ? b / 2 : Rout * 0.1);
    const along: number[] = [];
    const counts: number[] = [];
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * 2 * Math.PI;
      const segs = segments(m, new THREE.Vector3(Rmid * Math.cos(a), bb.max.y + 1, Rmid * Math.sin(a)), new THREE.Vector3(0, -1, 0), H + 2);
      counts.push(segs.length);
      for (const [p, q] of segs) if (q - p < H * 0.3) along.push(q - p);
    }
    const h = pct(along, 0.85);
    const crossings = counts.reduce((x, y) => x + y, 0) / counts.length;
    return { H, Rout, b, h, round, crossings, ok: Number.isFinite(b) && Number.isFinite(h) && crossings >= 1.5 };
  });
}

/** a flat spiral lying down (Y up): its strip's thickness, its turns, its hub's radius and its outside */
export function measureSpiral(geo: THREE.BufferGeometry) {
  return cached(geo, 'spiral', () => {
    geo.computeBoundingBox();
    const bb = geo.boundingBox!, Hy = bb.max.y - bb.min.y;
    const Rout = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z) / 2;
    const m = probe(geo);
    const lens: number[] = [];
    const turns: number[] = [];
    const hubs: number[] = [];
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * 2 * Math.PI;
      const dir = new THREE.Vector3(-Math.cos(a), 0, -Math.sin(a));
      const from = dir.clone().multiplyScalar(-(Rout + 1)).setY((bb.min.y + bb.max.y) / 2);
      // (from outside to the middle: each piece of strip crossed, then the hub if it has one)
      const segs = segments(m, from, dir, 2 * Rout + 2).filter(([p]) => p < Rout + 1);
      if (!segs.length) continue;
      const last = segs[segs.length - 1];
      const hub = last[1] > Rout + 1 - Rout * 0.02; // (reaches the middle: a solid hub)
      const strip = hub ? segs.slice(0, -1) : segs;
      for (const [p, q] of strip) lens.push(q - p);
      turns.push(strip.length);
      hubs.push(hub ? Rout + 1 - last[0] : strip.length ? Rout + 1 - strip[strip.length - 1][1] : Rout * 0.2);
    }
    const t = median(lens);
    const n = turns.length ? turns.reduce((x, y) => x + y, 0) / turns.length : 0;
    const rHub = Math.max(0.05, median(hubs));
    return { Hy, Rout, t, n, rHub, ok: Number.isFinite(t) && n >= 1 };
  });
}

interface Built { bodies: BodyDef[]; joints: JointDef[] }

/** The model as an elastic part, or null to keep it rigid. `geo` is its drawing (part frame, Y up,
 *  bottom on y = 0), `hullsAll` its solid shape as one piece list (for "bendy" it is cut in slabs). */
export function modelElastic(name: string, geo: THREE.BufferGeometry, color: string, mass: number, p: Record<string, any>): Built | null {
  const kind = p.elastic;
  if (!kind || kind === 'rigid') return null;
  const mtl = ELASTIC[p.elasticMaterial] ?? ELASTIC.petg;
  const wire = Number(p.springWire) > 0 ? Number(p.springWire) / 10 : 0;
  const coils = Number(p.springCoils) > 0 ? Number(p.springCoils) : 0;
  const look = (g: THREE.BufferGeometry) => {
    const ms = new THREE.Mesh(g, mat(color, { roughness: 0.55, metalness: 0.05 }));
    ms.castShadow = ms.receiveShadow = true;
    ms.raycast = () => {}; // (the ends' pick shapes answer the mouse: glue to the end you click)
    return ms;
  };
  geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const size = bb.getSize(new THREE.Vector3()).toArray() as V3;

  if (kind === 'coil') {
    const c = measureCoil(geo);
    const H = c.H;
    let b = wire || c.b, h = wire || c.h;
    if (!Number.isFinite(b) || b <= 0) b = H / 20;
    if (!Number.isFinite(h) || h <= 0) h = b;
    const nt = coils ? coils + 1 : c.ok ? c.crossings : 6;
    const n = coils || Math.max(0.5, nt - 1);
    const D = Math.max(2 * c.Rout - b, b * 1.5);
    const A = Math.max(b, h), B = Math.min(b, h);
    // its wire's twisting constant: round (an ellipse, pi a^3 b^3 / (a^2 + b^2) on the half sizes) or
    // flat (a rectangle; a square's is 0.141 a^4)
    const round = wire > 0 || c.round;
    const J = round ? (Math.PI * (A / 2) ** 3 * (B / 2) ** 3) / ((A / 2) ** 2 + (B / 2) ** 2) : A * B ** 3 * (1 / 3) * (1 - 0.63 * (B / A)) * (B / A > 0.9 ? 1.15 : 1);
    const k = (4 * mtl.G * GPA * J) / (Math.PI * D ** 3 * n);
    // (the most stress in it: torque / (alpha a b^2) flat; 16 T / pi d^3 round, alpha = pi/16 then)
    const alpha = round ? Math.PI / 16 : 0.208 + 0.125 * (1 - B / A);
    const Fy = (0.56 * mtl.yieldMPa * MPA * alpha * A * B * B) / (D / 2);
    const Fb = (0.56 * mtl.breakMPa * MPA * alpha * A * B * B) / (D / 2);
    const solid = Math.min(H * 0.95, nt * h);
    const yieldAt = Fy / k, breakAt = mtl.brittle ? Fb / k : Math.max(H * 4, (Fb / k) * 3);
    const info = [`worked out: wire ${(b * 10).toFixed(2)} x ${(h * 10).toFixed(2)} mm, ${n.toFixed(1)} active coils, ${(D * 10).toFixed(1)} mm across`, `rate ${(k / 1e6).toFixed(3)} N/mm, takes a set past ${(yieldAt * 10).toFixed(1)} mm`];
    console.info(`[model spring] ${name}: coil, ${info.join('; ')}${c.ok || (wire && coils) ? '' : ' (guessed: the model didn\'t measure cleanly; set the wire and coils)'}`);
    const shown = look(geo);
    shown.userData.sharedGeo = true; // (the model's one geometry: not disposed with the part)
    const end = (y: number): ColliderDef => ({ shape: { kind: 'cylinder', halfHeight: Math.max(0.02, h / 2), radius: c.Rout }, pos: [0, y, 0] });
    const endPick = (y: number) => pickMesh(new THREE.CylinderGeometry(c.Rout, c.Rout, Math.max(0.05, h), 20), 0, y, 0);
    return {
      bodies: [
        { name: 'body', pos: [0, 0, 0], mass: mass / 2, colliders: [end(h / 2)], visual: group(shown, endPick(h / 2)) },
        { name: 'top', pos: [0, H, 0], mass: mass / 2, colliders: [end(-h / 2)], visual: group(endPick(-h / 2)) },
      ],
      joints: [{
        kind: 'prismatic', name: 'spring', a: 'body', b: 'top', anchor: [0, H, 0], axis: [0, 1, 0],
        spring: {
          k, zeta: Math.max(0.03, mtl.zeta * 4), label: 'the spring', restLen: H, info,
          min: solid - H, max: Math.max(H * 5, yieldAt * 3), yieldAt, breakAt,
          look: (st) => { shown.scale.y = Math.max(solid, H + st.travel) / H; },
        },
      }],
    };
  }

  if (kind === 'spiral') {
    const s = measureSpiral(geo);
    let t = wire || s.t;
    if (!Number.isFinite(t) || t <= 0) t = s.Rout / 30;
    const n = coils || (s.ok ? s.n : 4);
    const rIn = Math.min(s.rHub, s.Rout * 0.8);
    const L = Math.PI * n * (rIn + s.Rout);
    const bw = s.Hy;
    const k = (mtl.E * GPA * bw * t ** 3) / (12 * L);
    const My = (mtl.yieldMPa * MPA * bw * t ** 2) / 6;
    const maxWind = My / k;
    const info = [`worked out: strip ${(t * 10).toFixed(2)} mm thick, ${(bw * 10).toFixed(1)} mm wide, ${n.toFixed(1)} turns (${L.toFixed(1)} cm long)`, `${((k * 2 * Math.PI) / 1e4).toFixed(2)} N*mm a turn, winds up to ${(maxWind / (2 * Math.PI)).toFixed(2)} turns`];
    console.info(`[model spring] ${name}: spiral, ${info.join('; ')}${s.ok || (wire && coils) ? '' : ' (guessed: the model didn\'t measure cleanly; set the strip and turns)'}`);
    // the drawing: each point turns by how far in it is (the hub all the way, the outside not at all)
    const g = geo.clone();
    const pos = g.getAttribute('position') as THREE.BufferAttribute, nor = g.getAttribute('normal') as THREE.BufferAttribute | undefined;
    const p0 = Float32Array.from(pos.array as Float32Array), n0 = nor ? Float32Array.from(nor.array as Float32Array) : null;
    const share = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const r = Math.hypot(p0[i * 3], p0[i * 3 + 2]);
      share[i] = Math.max(0, Math.min(1, (s.Rout - r) / Math.max(1e-3, s.Rout - rIn)));
    }
    const shown = look(g);
    let drawn = 0;
    const turn = (arr: Float32Array, src: Float32Array, i: number, a: number) => {
      const c = Math.cos(a), sn = Math.sin(a), x = src[i * 3], z = src[i * 3 + 2];
      // (turning about +Y, as the joint does)
      arr[i * 3] = c * x + sn * z;
      arr[i * 3 + 2] = -sn * x + c * z;
    };
    const lookFn = (st: { turned: number }) => {
      if (Math.abs(st.turned - drawn) < 0.01) return;
      drawn = st.turned;
      const pa = pos.array as Float32Array, na = nor?.array as Float32Array | undefined;
      for (let i = 0; i < pos.count; i++) {
        turn(pa, p0, i, st.turned * share[i]);
        if (na && n0) turn(na, n0, i, st.turned * share[i]);
      }
      pos.needsUpdate = true;
      if (nor) nor.needsUpdate = true;
      g.computeBoundingSphere();
    };
    // the outside: a ring of boxes (what it is held by); the hub: a cylinder (what turns)
    const ring: ColliderDef[] = [];
    const segN = 12;
    for (let i = 0; i < segN; i++) {
      const a = (i / segN) * 2 * Math.PI;
      const r = s.Rout - t / 2, half = Math.PI * s.Rout / segN;
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -a);
      ring.push({ shape: { kind: 'box', hx: Math.max(0.02, t / 2), hy: bw / 2, hz: half }, pos: [r * Math.cos(a), bw / 2, r * Math.sin(a)], rot: [q.x, q.y, q.z, q.w] });
    }
    return {
      bodies: [
        { name: 'body', pos: [0, 0, 0], mass: mass * 0.6, colliders: ring, visual: group(shown, pickMesh(new THREE.CylinderGeometry(s.Rout, s.Rout, bw, 24, 1, true), 0, bw / 2, 0)) },
        { name: 'hub', pos: [0, 0, 0], mass: mass * 0.4, colliders: [{ shape: { kind: 'cylinder', halfHeight: bw / 2, radius: rIn }, pos: [0, bw / 2, 0] }], visual: group(pickMesh(new THREE.CylinderGeometry(rIn, rIn, bw, 16), 0, bw / 2, 0)) },
      ],
      joints: [{
        kind: 'revolute', name: 'arbor', a: 'body', b: 'hub', anchor: [0, 0, 0], axis: [0, 1, 0],
        spring: { k, zeta: Math.max(0.05, mtl.zeta * 4), windable: true, wind: 0, maxWind, brittle: !!mtl.brittle, label: 'the spiral spring', info, look: lookFn },
      }],
    };
  }

  // bendy: cut along its longest side; each piece's solid shape is the model's points in its slab
  const ax = longest(size);
  const pos = geo.getAttribute('position').array as Float32Array;
  let vol = 0;
  for (let i = 0; i < pos.length; i += 9) {
    const ax_ = pos[i], ay = pos[i + 1], az = pos[i + 2], bx = pos[i + 3], by = pos[i + 4], bz = pos[i + 5], cx = pos[i + 6], cy = pos[i + 7], cz = pos[i + 8];
    vol += (ax_ * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  const boxVol = size[0] * size[1] * size[2];
  const fill = Math.max(0.05, Math.min(1, Math.abs(vol) / Math.max(1e-6, boxVol)));
  console.info(`[model spring] ${name}: bendy along ${'xyz'[ax]}, ${(size[ax]).toFixed(1)} cm long, fills ${(fill * 100).toFixed(0)} % of its box (as stiff as that share)`);
  return flexBuild({
    geometry: geo, color, materialExtra: { roughness: 0.55, metalness: 0.05 },
    min: bb.min.toArray() as V3, max: bb.max.toArray() as V3, axis: ax, mass,
    material: mtl, section: { kind: 'box' }, stiffnessScale: fill, pieces: 8,
    colliders: (_i, lo, hi, centre) => {
      const pts: number[] = [];
      const pad = (hi - lo) * 0.02;
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i + ax];
        if (x >= lo - pad && x <= hi + pad) pts.push(pos[i] - centre[0], pos[i + 1] - centre[1], pos[i + 2] - centre[2]);
      }
      // (the slab's ends cut through it: its corners there too, so the hull fills the slab)
      const h = pts.length >= 12 ? hullOf(pts) : null;
      if (h) return [{ shape: { kind: 'hull', points: new Float32Array(h.p), volume: Math.max(1e-4, h.vol) } }];
      const half: V3 = [size[0] / 2, size[1] / 2, size[2] / 2];
      half[ax] = (hi - lo) / 2;
      return [{ shape: { kind: 'box', hx: half[0], hy: half[1], hz: half[2] } }];
    },
  });
}
