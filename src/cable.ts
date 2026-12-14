// Cables you can see hang, swing and lie on things: each wire is a chain of points (a rope, by
// position-based steps) under gravity, a little stiff (so a jumper doesn't fold like a chain), that
// can't pass through the parts' shapes or the bench top. Its ends are plugs: a plugged end sits on
// its pin and leaves in the direction the pin faces; an unplugged one goes wherever it falls (or is
// carried). Bend points clip the cable to a place on a part (or hold it in the air while building).
// Drawn as a tube that is updated in place; each plug is a small Dupont housing.
import * as THREE from 'three';
import { ConvexHull } from 'three/examples/jsm/math/ConvexHull.js';
import type { Shape } from './parts/types';
import type { PartView } from './views';

/** cable radius (cm): a 22 AWG jumper is about 1.6 mm thick */
export const CABLE_R = 0.08;
/** a Dupont plug's housing: square section and length (cm), and the metal pin a loose plug shows */
export const PLUG_W = 0.25, PLUG_L = 1.2, PLUG_PIN = 0.6;
const RING = 6; // sides of the tube
const SPACING = 0.45; // cm between the chain's points (more for long cables, up to MAX_NODES)
const MAX_NODES = 140;
const G = 981; // cm/s^2

/** a part shape where a cable can't go, in the world now */
export interface Obstacle {
  shape: Shape;
  /** world -> its own frame */
  inv: THREE.Matrix4;
  /** its own frame -> world (for the push's direction) */
  m: THREE.Matrix4;
  min: THREE.Vector3;
  max: THREE.Vector3;
  /** straight down (world), in its own frame */
  down: THREE.Vector3;
  /** the part and body it is on */
  uid: string;
  body: string;
}

/** Every part's shapes, placed where their bodies are now (the run moves the bodies' frames). */
export function gatherObstacles(views: Iterable<PartView>, out: Obstacle[] = []): Obstacle[] {
  out.length = 0;
  const local = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
  const corner = new THREE.Vector3();
  for (const v of views) {
    if (v.build.water) continue;
    for (const b of v.build.bodies) {
      const obj = v.bodies.get(b.name);
      if (!obj) continue;
      obj.updateWorldMatrix(true, false);
      for (const c of b.colliders) {
        const shape = c.shape;
        p.set(...(c.pos ?? [0, 0, 0]));
        q.set(...(c.rot ?? [0, 0, 0, 1]));
        local.compose(p, q, one);
        const m = new THREE.Matrix4().multiplyMatrices(obj.matrixWorld, local);
        // (its box in its own frame: a model's convex piece is not centred on it)
        let lo: THREE.Vector3, hi: THREE.Vector3;
        if (shape.kind === 'hull') ({ lo, hi } = hullInfo(shape.points));
        else {
          hi = halfSize(shape);
          lo = hi.clone().negate();
        }
        const min = new THREE.Vector3(Infinity, Infinity, Infinity), max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
        for (let i = 0; i < 8; i++) {
          corner.set(i & 1 ? hi.x : lo.x, i & 2 ? hi.y : lo.y, i & 4 ? hi.z : lo.z).applyMatrix4(m);
          min.min(corner);
          max.max(corner);
        }
        const inv = m.clone().invert();
        out.push({ shape, m, inv, min, max, down: new THREE.Vector3(0, -1, 0).transformDirection(inv), uid: v.inst.uid, body: b.name });
      }
    }
  }
  return out;
}

/** A model's convex piece, for cables: its faces' planes (normal x, y, z and offset, so that
 *  n·p − c is how far outside that face p is) and its box. Worked out once per piece. */
interface HullInfo { planes: Float32Array; lo: THREE.Vector3; hi: THREE.Vector3 }
const hullInfos = new WeakMap<Float32Array, HullInfo>();
let hullsTold = 0;
function hullInfo(pts: Float32Array): HullInfo {
  let got = hullInfos.get(pts);
  if (got) return got;
  const lo = new THREE.Vector3(Infinity, Infinity, Infinity), hi = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  const vs: THREE.Vector3[] = [];
  for (let i = 0; i + 2 < pts.length; i += 3) {
    const v = new THREE.Vector3(pts[i], pts[i + 1], pts[i + 2]);
    vs.push(v);
    lo.min(v);
    hi.max(v);
  }
  const planes: number[] = [];
  try {
    const seen = new Set<string>();
    for (const f of new ConvexHull().setFromPoints(vs).faces) {
      // (its faces come as triangles: a flat side is one plane, kept once)
      const key = `${Math.round(f.normal.x * 500)},${Math.round(f.normal.y * 500)},${Math.round(f.normal.z * 500)},${Math.round(f.constant * 500)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      planes.push(f.normal.x, f.normal.y, f.normal.z, f.constant);
    }
  } catch {
    planes.length = 0; // (flat or too few points: its box stands in)
  }
  if (planes.length < 16) {
    planes.length = 0;
    planes.push(1, 0, 0, hi.x, -1, 0, 0, -lo.x, 0, 1, 0, hi.y, 0, -1, 0, -lo.y, 0, 0, 1, hi.z, 0, 0, -1, -lo.z);
  }
  got = { planes: new Float32Array(planes), lo, hi };
  hullInfos.set(pts, got);
  if (hullsTold < 3) {
    hullsTold++;
    console.log(`[cable] a model piece is ${planes.length / 4} flat sides for wires to go round (${vs.length} corners)`);
  }
  return got;
}

function halfSize(s: Shape) {
  if (s.kind === 'box') return new THREE.Vector3(s.hx, s.hy, s.hz);
  if (s.kind === 'ball') return new THREE.Vector3(s.radius, s.radius, s.radius);
  if (s.kind === 'cylinder') return new THREE.Vector3(s.radius, s.halfHeight, s.radius);
  return new THREE.Vector3(1, 1, 1);
}

/** Signed distance from the shape's surface (its own frame; negative inside), and the way out
 *  (`n`, its own frame, unit). `avoid` (its own frame, unit): a way a point inside must not be sent
 *  out (down into the bench, for a piece standing on it), so it goes out through another face. */
function sdf(s: Shape, x: number, y: number, z: number, n: THREE.Vector3, avoid?: THREE.Vector3): number {
  const bad = (a: number, b: number, c: number) => !!avoid && a * avoid.x + b * avoid.y + c * avoid.z > 0.5;
  if (s.kind === 'hull') {
    // (the face it is furthest outside of, or least inside: exact inside and on the faces, a
    // little short off an edge or corner, which only rounds them for the cable)
    const pl = hullInfo(s.points).planes;
    let best = -Infinity, bi = 0, ok = -Infinity, oi = -1;
    for (let i = 0; i < pl.length; i += 4) {
      const d = pl[i] * x + pl[i + 1] * y + pl[i + 2] * z - pl[i + 3];
      if (d > best) { best = d; bi = i; }
      if (d > ok && !bad(pl[i], pl[i + 1], pl[i + 2])) { ok = d; oi = i; }
    }
    if (best < 0 && oi >= 0 && bad(pl[bi], pl[bi + 1], pl[bi + 2])) { best = ok; bi = oi; }
    n.set(pl[bi], pl[bi + 1], pl[bi + 2]);
    return best;
  }
  if (s.kind === 'ball') {
    const l = Math.hypot(x, y, z);
    if (l < 1e-9) n.set(0, 1, 0);
    else n.set(x / l, y / l, z / l);
    return l - s.radius;
  }
  if (s.kind === 'cylinder') {
    const rr = Math.hypot(x, z);
    const dr = rr - s.radius, dy = Math.abs(y) - s.halfHeight;
    const sy = y < 0 ? -1 : 1;
    const ux = rr > 1e-9 ? x / rr : 1, uz = rr > 1e-9 ? z / rr : 0;
    if (dr > 0 && dy > 0) {
      const l = Math.hypot(dr, dy);
      n.set((ux * dr) / l, (sy * dy) / l, (uz * dr) / l);
      return l;
    }
    if ((dr > dy && !bad(ux, 0, uz)) || bad(0, sy, 0)) { n.set(ux, 0, uz); return dr; }
    n.set(0, sy, 0);
    return dy;
  }
  // box
  const h = s.kind === 'box' ? s : { hx: 1, hy: 1, hz: 1 };
  const qx = Math.abs(x) - h.hx, qy = Math.abs(y) - h.hy, qz = Math.abs(z) - h.hz;
  if (qx > 0 || qy > 0 || qz > 0) {
    const ox = Math.max(qx, 0), oy = Math.max(qy, 0), oz = Math.max(qz, 0);
    const l = Math.hypot(ox, oy, oz);
    n.set((Math.sign(x) * ox) / l, (Math.sign(y) * oy) / l, (Math.sign(z) * oz) / l);
    return l;
  }
  // inside: out through the nearest face (that isn't the way to avoid)
  const sx = Math.sign(x) || 1, sy = Math.sign(y) || 1, sz = Math.sign(z) || 1;
  const fx = bad(sx, 0, 0) ? -Infinity : qx, fy = bad(0, sy, 0) ? -Infinity : qy, fz = bad(0, 0, sz) ? -Infinity : qz;
  if (fx >= fy && fx >= fz) { n.set(sx, 0, 0); return qx; }
  if (fy >= fz) { n.set(0, sy, 0); return qy; }
  n.set(0, 0, sz);
  return qz;
}

/** The way a pin faces (its body's frame): out of the nearest surface of its own body, so a plug
 *  stands on a header pin and comes off a terminal sideways. Up when nothing is near. */
const pinDirs = new WeakMap<PartView, Map<string, THREE.Vector3>>();
export function pinDirection(v: PartView, pin: string): THREE.Vector3 {
  let m = pinDirs.get(v);
  if (!m) pinDirs.set(v, (m = new Map()));
  const got = m.get(pin);
  if (got) return got;
  const d = v.build.pins?.find((p) => p.id === pin);
  const out = new THREE.Vector3(0, 1, 0);
  if (d) {
    const body = v.build.bodies.find((b) => b.name === d.body);
    let best = 0.6; // (a surface further than this doesn't decide it)
    const n = new THREE.Vector3(), q = new THREE.Quaternion(), p = new THREE.Vector3();
    for (const c of body?.colliders ?? []) {
      q.set(...(c.rot ?? [0, 0, 0, 1]));
      p.set(...d.pos).sub(new THREE.Vector3(...(c.pos ?? [0, 0, 0]))).applyQuaternion(q.clone().invert());
      const s = sdf(c.shape, p.x, p.y, p.z, n);
      if (Math.abs(s) < best) {
        best = Math.abs(s);
        out.copy(n).applyQuaternion(q);
      }
    }
  }
  m.set(pin, out);
  return out;
}

/** where a cable's end is held: a plug on a pin (its back end, and the way the plug faces), or a
 *  point it is clipped to (a bend point), or nothing (free) */
export interface Hold {
  at: THREE.Vector3;
  /** a plug on a pin: the pin itself and the way the plug faces (the cable leaves the plug's back) */
  pin?: THREE.Vector3;
  dir?: THREE.Vector3;
}

/** One cable: a chain of points between its ends, with bend points held in between. */
export class Cable {
  n = 0;
  x = new Float32Array(0);
  px = new Float32Array(0);
  private start = new Float32Array(0);
  seg = 0;
  /** which points are held (index -> what holds it), set each frame */
  held = new Map<number, Hold>();
  /** where each hold sits along the chain (0..n-1): ends and bends */
  holdAt: number[] = [];
  length = 0;
  awake = 60;
  /** frames it has moved since something last woke it */
  busy = 0;
  /** (shaking in place: its points summed over a window of frames, and the last window's average) */
  private winSum = new Float64Array(0);
  private winMean = new Float32Array(0);
  private winN = 0;
  /** Add this frame's shape to the window. Every WIN frames: true if its average shape has barely
   *  moved since the last window, i.e. it isn't settling anywhere, only shaking (a taut cable round
   *  a part, its length and the part pushing it back and forth). Then it's laid in that average
   *  shape, still. */
  shaking(): boolean {
    const WIN = 30, x = this.x;
    if (this.winSum.length !== x.length) {
      this.winSum = new Float64Array(x.length);
      this.winMean = new Float32Array(x.length);
      this.winN = -1;
    }
    if (this.winN < 0) { this.winSum.fill(0); this.winN = 0; }
    for (let i = 0; i < x.length; i++) this.winSum[i] += x[i];
    if (++this.winN < WIN) return false;
    let drift = 0;
    const first = !this.winMean.some((v) => v !== 0);
    for (let i = 0; i < x.length; i++) {
      const m = this.winSum[i] / WIN;
      drift = Math.max(drift, Math.abs(m - this.winMean[i]));
      this.winMean[i] = m;
    }
    this.winN = -1;
    if (first || drift > 0.01) return false;
    // (still: in its average shape, with no speed)
    for (let i = 0; i < x.length; i++) x[i] = this.px[i] = this.winMean[i];
    for (const [i, hd] of this.held) {
      const k = i * 3;
      x[k] = this.px[k] = hd.at.x; x[k + 1] = this.px[k + 1] = hd.at.y; x[k + 2] = this.px[k + 2] = hd.at.z;
    }
    return true;
  }
  /** start a fresh window (it was woken) */
  restartWindow() { this.winN = -1; this.winMean.fill(0); }
  /** the obstacles near it this frame */
  near: Obstacle[] = [];
  mesh: THREE.Mesh;
  plugs: [THREE.Mesh, THREE.Mesh];
  tips: [THREE.Mesh, THREE.Mesh];
  /** shape key: rebuilt when the length or the number of holds changes */
  key = '';

  constructor(public id: string, mat: THREE.Material, plugMat: THREE.Material, plugGeo: THREE.BufferGeometry, tipMat: THREE.Material, tipGeo: THREE.BufferGeometry) {
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
    this.mesh.castShadow = true;
    this.mesh.userData = { wireId: id };
    this.mesh.frustumCulled = false;
    this.plugs = [0, 1].map((i) => {
      const m = new THREE.Mesh(plugGeo, plugMat);
      m.userData = { wireId: id, plug: i ? 'b' : 'a' };
      m.castShadow = true;
      return m;
    }) as [THREE.Mesh, THREE.Mesh];
    this.tips = [0, 1].map((i) => {
      const m = new THREE.Mesh(tipGeo, tipMat);
      m.userData = { wireId: id, plug: i ? 'b' : 'a' };
      return m;
    }) as [THREE.Mesh, THREE.Mesh];
  }

  /** (Re)make the chain for `length` cm through these points (ends and bends, in order): laid along
   *  them, bowed up a little so a cable that has to go over something starts above it. */
  reset(length: number, through: THREE.Vector3[]) {
    const n = Math.max(4, Math.min(MAX_NODES, Math.round(length / SPACING) + 1));
    this.n = n;
    this.length = length;
    this.seg = length / (n - 1);
    this.x = new Float32Array(n * 3);
    this.px = new Float32Array(n * 3);
    // where each hold goes along the chain: by the share of the straight path to it
    const d = [0];
    for (let i = 1; i < through.length; i++) d.push(d[i - 1] + through[i].distanceTo(through[i - 1]));
    const total = Math.max(1e-6, d[d.length - 1]);
    this.holdAt = d.map((x) => Math.round((x / total) * (n - 1)));
    for (let i = 1; i < this.holdAt.length; i++) if (this.holdAt[i] <= this.holdAt[i - 1]) this.holdAt[i] = Math.min(n - 1, this.holdAt[i - 1] + 1);
    const p = new THREE.Vector3();
    for (let k = 0; k < through.length - 1; k++) {
      const i0 = this.holdAt[k], i1 = this.holdAt[k + 1];
      const a = through[k], b = through[k + 1];
      const bow = Math.min(3, a.distanceTo(b) * 0.25);
      for (let i = i0; i <= i1; i++) {
        const t = i1 > i0 ? (i - i0) / (i1 - i0) : 0;
        p.copy(a).lerp(b, t);
        p.y += bow * 4 * t * (1 - t);
        this.x[i * 3] = this.px[i * 3] = p.x;
        this.x[i * 3 + 1] = this.px[i * 3 + 1] = p.y;
        this.x[i * 3 + 2] = this.px[i * 3 + 2] = p.z;
      }
    }
    this.awake = 120;
    this.busy = 0;
    this.buildMesh();
  }

  /** a point of the chain */
  at(i: number, out = new THREE.Vector3()) {
    return out.set(this.x[i * 3], this.x[i * 3 + 1], this.x[i * 3 + 2]);
  }

  /** One frame of the rope: gravity, its length, a little stiffness, the holds, and out of the
   *  parts and the bench. Returns how far its points moved (cm, the most). */
  step(dt: number, iters = Math.max(12, Math.min(40, Math.round(900 / this.n)))): number {
    const n = this.n, x = this.x, px = this.px;
    const h = Math.min(dt, 1 / 30);
    const damp = 0.96;
    let moved = 0;
    if (this.start.length !== x.length) this.start = new Float32Array(x.length);
    this.start.set(x);
    for (let i = 0; i < n; i++) {
      const k = i * 3;
      const vx = (x[k] - px[k]) * damp, vy = (x[k + 1] - px[k + 1]) * damp, vz = (x[k + 2] - px[k + 2]) * damp;
      px[k] = x[k]; px[k + 1] = x[k + 1]; px[k + 2] = x[k + 2];
      x[k] += vx; x[k + 1] += vy - G * h * h; x[k + 2] += vz;
    }
    const seg = this.seg;
    const n3 = new THREE.Vector3(), lp = new THREE.Vector3();
    const pinHolds = () => {
      for (const [i, hd] of this.held) {
        const k = i * 3;
        x[k] = hd.at.x; x[k + 1] = hd.at.y; x[k + 2] = hd.at.z;
        px[k] = x[k]; px[k + 1] = x[k + 1]; px[k + 2] = x[k + 2];
      }
    };
    for (let it = 0; it < iters; it++) {
      // length: each link back to its length (a held point doesn't move)
      for (let i = 0; i < n - 1; i++) {
        const a = i * 3, b = a + 3;
        const dx = x[b] - x[a], dy = x[b + 1] - x[a + 1], dz = x[b + 2] - x[a + 2];
        const l = Math.hypot(dx, dy, dz) || 1e-9;
        const ha = this.held.has(i), hb = this.held.has(i + 1);
        if (ha && hb) continue;
        const wa = ha ? 0 : hb ? 1 : 0.5, wb = hb ? 0 : ha ? 1 : 0.5;
        const c = (l - seg) / l;
        x[a] += dx * c * wa; x[a + 1] += dy * c * wa; x[a + 2] += dz * c * wa;
        x[b] -= dx * c * wb; x[b + 1] -= dy * c * wb; x[b + 2] -= dz * c * wb;
      }
      // stiffness: a point's two neighbours are kept at least this far apart, so the cable bends in
      // curves (no sharper than about 25 degrees a link: a jumper bends round about a cm) instead of folding like a chain
      const skip = seg * 1.95;
      for (let i = 0; i < n - 2; i++) {
        const a = i * 3, b = a + 6;
        const dx = x[b] - x[a], dy = x[b + 1] - x[a + 1], dz = x[b + 2] - x[a + 2];
        const l = Math.hypot(dx, dy, dz) || 1e-9;
        if (l >= skip) continue;
        const ha = this.held.has(i), hb = this.held.has(i + 2);
        if (ha && hb) continue;
        const wa = ha ? 0 : hb ? 1 : 0.5, wb = hb ? 0 : ha ? 1 : 0.5;
        const c = ((l - skip) / l) * 0.5;
        x[a] += dx * c * wa; x[a + 1] += dy * c * wa; x[a + 2] += dz * c * wa;
        x[b] -= dx * c * wb; x[b + 1] -= dy * c * wb; x[b + 2] -= dz * c * wb;
      }
      pinHolds();
      // out of the parts and the bench
      const r = CABLE_R + 0.02;
      for (let i = 0; i < n; i++) {
        if (this.held.has(i)) continue;
        const k = i * 3;
        if (x[k + 1] < r) {
          x[k + 1] = r;
          // (friction on the bench: it doesn't slide about once it lies there)
          px[k] += (x[k] - px[k]) * 0.6;
          px[k + 2] += (x[k + 2] - px[k + 2]) * 0.6;
        }
        for (const o of this.near) {
          const X = x[k], Y = x[k + 1], Z = x[k + 2];
          if (X < o.min.x - r || X > o.max.x + r || Y < o.min.y - r || Y > o.max.y + r || Z < o.min.z - r || Z > o.max.z + r) continue;
          lp.set(X, Y, Z).applyMatrix4(o.inv);
          // (a piece standing on the bench: never out through its bottom, into the bench)
          const s = sdf(o.shape, lp.x, lp.y, lp.z, n3, o.min.y < r + 0.05 ? o.down : undefined);
          if (s >= r) continue;
          lp.addScaledVector(n3, r - s).applyMatrix4(o.m);
          x[k] = lp.x; x[k + 1] = lp.y; x[k + 2] = lp.z;
          px[k] += (x[k] - px[k]) * 0.5;
          px[k + 1] += (x[k + 1] - px[k + 1]) * 0.5;
          px[k + 2] += (x[k + 2] - px[k + 2]) * 0.5;
        }
      }
    }
    pinHolds();
    // (the last word on length, both ways along it: a cable doesn't stretch)
    for (let pass = 0; pass < 2; pass++)
      for (let i = 0; i < n - 1; i++) {
        const a = pass ? n - 1 - i : i, b = pass ? a - 1 : a + 1;
        if (this.held.has(b)) continue;
        const ka = a * 3, kb = b * 3;
        const dx = x[kb] - x[ka], dy = x[kb + 1] - x[ka + 1], dz = x[kb + 2] - x[ka + 2];
        const l = Math.hypot(dx, dy, dz);
        if (l <= seg * 1.02) continue;
        const k = (seg * 1.02) / l;
        x[kb] = x[ka] + dx * k; x[kb + 1] = x[ka + 1] + dy * k; x[kb + 2] = x[ka + 2] + dz * k;
      }
    for (let i = 0; i < n * 3; i++) moved = Math.max(moved, Math.abs(x[i] - this.start[i]));
    return moved;
  }

  /** how far past its length the cable is pulled (cm: its points' path minus its length) */
  stretch() {
    let s = 0;
    for (let i = 0; i < this.n - 1; i++) {
      const a = i * 3, b = a + 3;
      s += Math.hypot(this.x[b] - this.x[a], this.x[b + 1] - this.x[a + 1], this.x[b + 2] - this.x[a + 2]);
    }
    return s - this.length;
  }

  // ---------------------------------------------------------------------------------- drawing
  private ringPos = new Float32Array(0);
  private buildMesh() {
    const n = this.n;
    const g = new THREE.BufferGeometry();
    this.ringPos = new Float32Array(n * RING * 3);
    g.setAttribute('position', new THREE.BufferAttribute(this.ringPos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * RING * 3), 3));
    const idx: number[] = [];
    for (let i = 0; i < n - 1; i++)
      for (let j = 0; j < RING; j++) {
        const a = i * RING + j, b = i * RING + ((j + 1) % RING), c = a + RING, d = b + RING;
        idx.push(a, c, b, b, c, d);
      }
    g.setIndex(idx);
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
  }

  /** the tube along the points now, and the plugs at its ends */
  draw(ends: [Hold | null, Hold | null]) {
    const n = this.n, x = this.x;
    const pos = this.ringPos, nor = (this.mesh.geometry.getAttribute('normal') as THREE.BufferAttribute).array as Float32Array;
    const t = new THREE.Vector3(), u = new THREE.Vector3(), w = new THREE.Vector3(), prevU = new THREE.Vector3(0, 0, 0);
    const p = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      this.at(Math.max(0, i - 1), a);
      this.at(Math.min(n - 1, i + 1), b);
      t.subVectors(b, a);
      if (t.lengthSq() < 1e-12) t.set(1, 0, 0);
      t.normalize();
      // (a frame carried along the cable, so the tube doesn't twist)
      if (i === 0 || prevU.lengthSq() < 0.5) {
        u.set(0, 1, 0);
        if (Math.abs(t.y) > 0.9) u.set(1, 0, 0);
      } else u.copy(prevU);
      u.addScaledVector(t, -u.dot(t)).normalize();
      prevU.copy(u);
      w.crossVectors(t, u);
      this.at(i, p);
      for (let j = 0; j < RING; j++) {
        const ang = (j / RING) * Math.PI * 2, c = Math.cos(ang), s = Math.sin(ang);
        const nx = u.x * c + w.x * s, ny = u.y * c + w.y * s, nz = u.z * c + w.z * s;
        const k = (i * RING + j) * 3;
        pos[k] = p.x + nx * CABLE_R; pos[k + 1] = p.y + ny * CABLE_R; pos[k + 2] = p.z + nz * CABLE_R;
        nor[k] = nx; nor[k + 1] = ny; nor[k + 2] = nz;
      }
    }
    const g = this.mesh.geometry;
    g.getAttribute('position').needsUpdate = true;
    g.getAttribute('normal').needsUpdate = true;
    g.computeBoundingSphere();
    // the plugs: on a pin, from the pin back to the cable; loose, on from the cable's end the way
    // it was going, with its metal pin showing
    for (let e = 0; e < 2; e++) {
      const hd = ends[e], plug = this.plugs[e], tip = this.tips[e];
      const iEnd = e === 0 ? 0 : n - 1, iIn = e === 0 ? 1 : n - 2;
      this.at(iEnd, p);
      let front: THREE.Vector3, dir: THREE.Vector3;
      if (hd?.pin && hd.dir) {
        dir = hd.dir.clone();
        front = hd.pin.clone();
        tip.visible = false;
      } else {
        dir = p.clone().sub(this.at(iIn, a));
        if (p.y < 0.6) dir.y *= 0.15; // (lying on the bench: flat on it)
        if (dir.lengthSq() < 1e-12) dir.set(1, 0, 0);
        dir.normalize().negate(); // (from the plug's front back to the cable)
        front = p.clone().addScaledVector(dir, -PLUG_L);
        tip.visible = true;
        tip.position.copy(front).addScaledVector(dir, -PLUG_PIN / 2);
        tip.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      }
      plug.position.copy(front).addScaledVector(dir, PLUG_L / 2);
      plug.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    }
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.removeFromParent();
    for (const m of [...this.plugs, ...this.tips]) m.removeFromParent();
  }
}

/** the obstacles whose boxes come near a cable's points (its box, a cm bigger) */
export function nearObstacles(c: Cable, all: Obstacle[]) {
  const lo = new THREE.Vector3(Infinity, Infinity, Infinity), hi = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  for (let i = 0; i < c.n; i++) {
    const k = i * 3;
    lo.x = Math.min(lo.x, c.x[k]); lo.y = Math.min(lo.y, c.x[k + 1]); lo.z = Math.min(lo.z, c.x[k + 2]);
    hi.x = Math.max(hi.x, c.x[k]); hi.y = Math.max(hi.y, c.x[k + 1]); hi.z = Math.max(hi.z, c.x[k + 2]);
  }
  const m = 1 + c.seg * 2;
  c.near = all.filter((o) => o.max.x > lo.x - m && o.min.x < hi.x + m && o.max.y > lo.y - m && o.min.y < hi.y + m && o.max.z > lo.z - m && o.min.z < hi.z + m);
}
