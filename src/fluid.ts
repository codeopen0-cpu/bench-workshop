// Water: a particle fluid (position-based fluids, Macklin and Mueller 2013). Each drop is a little
// parcel of water, about `size` across; the drops keep their spacing (the water doesn't squash), slide
// past each other, and fall. Where a drop would go into a part it is pushed back out, and the part
// gets the push the other way: water in a cup weighs on the cup, a jet of water shoves what it hits,
// a moving wall sweeps the water along. Where it hits hard it throws spray (fluidSpray.ts). (Not
// shown: surface tension beyond a little cohesion, wetting.)
//
// Units as everywhere here: cm, g, s. A drop of size d holds d^3 of water (1 g per cm^3).
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { kickAt, kickTwist } from './kicks';
import { FluidSurface } from './fluidSurface';
import { Spray } from './fluidSpray';

type R = typeof RAPIER_NS;
type Collider = RAPIER_NS.Collider;
type RigidBody = RAPIER_NS.RigidBody;

/** a block of water placed before the run: filled with drops when the run starts */
export interface WaterBlock {
  name: string;
  round: boolean;
  /** width (round: across), height, depth, cm, from its base's middle up */
  w: number;
  h: number;
  d: number;
  matrix: THREE.Matrix4;
}

export interface FluidOptions {
  /** drop size (the spacing of the drops), cm */
  size: number;
  /** most drops at once */
  cap: number;
}

/** something the water meets: one collider, where it is this step */
interface Obstacle {
  col: Collider;
  /** 0 box, 1 cylinder, 2 ball, 3 capsule, 4 anything else (asked of the physics engine) */
  kind: number;
  a: number;
  b: number;
  c: number;
  /** where it is: its middle, and its turn as a matrix (its own axes in world terms, by rows) */
  t: Float64Array;
  m: Float64Array;
  /** the body it's on, if water can push that (a free body), and that body's motion */
  body: number;
  /** a world box round it (grown by a drop) */
  lo: [number, number, number];
  hi: [number, number, number];
}

interface BodyMotion {
  rb: RigidBody;
  free: boolean;
  v: [number, number, number];
  w: [number, number, number];
  com: [number, number, number];
  /** what the water gave it this step: impulse, and twist about its centre of mass */
  J: [number, number, number];
  T: [number, number, number];
}

const MAXN = 64; // neighbours each drop keeps track of
const PLANES = 6; // parts' surfaces each drop keeps track of in a step
const ITERS = 3; // (default: FluidSim.iters)
const FRICTION = 0.4; // (how much of its sliding along a surface a drop loses, each step it touches: water wets what it runs on)
const VISCOSITY = 0.08;
const MAX_SPEED = 600; // cm/s

export class FluidSim {
  readonly size: number;
  readonly cap: number;
  n = 0;
  x: Float64Array;
  v: Float64Array;
  private p: Float64Array;
  private dp: Float64Array;
  private lam: Float64Array;
  private bg: Float64Array;
  private nb: Int32Array;
  private nc: Int32Array;
  private gw: Float64Array;
  /** each drop's contact planes this step (at most PLANES): the surface of a part it is near, as
   *  seen from where it started the step (n . p >= d), and the body that part is on */
  private plN: Float64Array;
  private plD: Float64Array;
  private plB: Int32Array;
  private plC: Uint8Array;
  /** each plane's share of the wall's push in the density step (0: not counted, a nearer one faces the same way) */
  private plW: Float64Array;
  // the kernel
  private h: number;
  private h2: number;
  private K6: number;
  private KS: number;
  private rho0: number;
  private eps: number;
  /** a wall's share of a drop's density by the drop's distance from it (walls count as if water
   *  carried on into them: a drop by a wall is as crowded as one in the middle), and its slope */
  private bTab: Float64Array;
  private dbTab: Float64Array;
  private bLo: number;
  private bStep: number;
  private rad: number;
  private mass: number;
  // spatial hash
  private tableBits: number;
  private cellStart: Int32Array;
  private sorted: Int32Array;
  private cellOf: Int32Array;
  // what it meets this step
  private obs: Obstacle[] = [];
  private global: number[] = [];
  private bodies: BodyMotion[] = [];
  private bodyIdx = new Map<number, number>();
  private shapeCache = new Map<number, { kind: number; a: number; b: number; c: number; reach: number }>();
  private grid = new Map<number, number[]>();
  private gridSize = 2;
  /** the pushes on free bodies from the last water step, given out over the physics steps until the next */
  private pending: { rb: RigidBody; J: [number, number, number]; T: [number, number, number]; com: [number, number, number] }[] = [];
  private stepsPer: number;
  private stepCount = 0;
  // the pouring hand
  private source: THREE.Vector3 | null = null;
  private rate = 60; // cm^3/s
  private emitAcc = 0;
  private emitSeq = 0;
  private fills: WaterBlock[] = [];
  // drawing
  surface: FluidSurface | null = null;
  /** the fine droplets it throws off where it hits hard */
  readonly spray: Spray;
  /** each drop's speed before the water step's pushes (after falling): what it was heading to do */
  private vPre: Float64Array;
  private runRoot: THREE.Group;
  // what it did (for the log)
  private stat = { ms: 0, steps: 0, pushes: 0, lost: 0, poured: 0, capTold: false, lastLog: 0, maxSpeed: 0, kicks: 0 };
  time = 0;
  /** solver passes each water step */
  iters = ITERS;
  /** how strongly water holds together (see solveDensity) */
  cohesion = 0.04;
  private frBody = 0;
  private frLone = 0;

  constructor(
    private R: R,
    private world: RAPIER_NS.World,
    runRoot: THREE.Group,
    private log: (msg: string, level?: 'info' | 'warn' | 'bad') => void,
    opts: FluidOptions,
    /** physics step, s; the water steps once every `stepsPer` of them */
    private physStep: number,
    stepsPer = 2,
  ) {
    this.runRoot = runRoot;
    this.size = Math.max(0.2, Math.min(2, opts.size));
    this.cap = Math.max(100, Math.min(30000, Math.round(opts.cap)));
    this.stepsPer = stepsPer;
    const N = this.cap;
    this.x = new Float64Array(N * 3);
    this.v = new Float64Array(N * 3);
    this.p = new Float64Array(N * 3);
    this.dp = new Float64Array(N * 3);
    this.lam = new Float64Array(N);
    this.bg = new Float64Array(N * 3);
    this.nb = new Int32Array(N * MAXN);
    this.nc = new Int32Array(N);
    this.gw = new Float64Array(N * MAXN * 3);
    this.plN = new Float64Array(N * PLANES * 3);
    this.plD = new Float64Array(N * PLANES);
    this.plB = new Int32Array(N * PLANES);
    this.plC = new Uint8Array(N);
    this.plW = new Float64Array(N * PLANES);
    this.vPre = new Float64Array(N * 3);
    this.cellOf = new Int32Array(N);
    this.sorted = new Int32Array(N);
    this.tableBits = Math.ceil(Math.log2(N * 2));
    this.cellStart = new Int32Array((1 << this.tableBits) + 1);

    const d = this.size;
    this.rad = d / 2;
    this.mass = d * d * d;
    this.h = 2 * d;
    this.h2 = this.h * this.h;
    this.K6 = 315 / (64 * Math.PI * this.h ** 9);
    this.KS = -45 / (Math.PI * this.h ** 6);
    // the density of water at rest: drops on a grid at their spacing (what a block of water starts as)
    let rho = 0, g2 = 0;
    const k = Math.ceil(this.h / d);
    for (let i = -k; i <= k; i++)
      for (let j = -k; j <= k; j++)
        for (let l = -k; l <= k; l++) {
          const r2 = (i * i + j * j + l * l) * d * d;
          if (r2 >= this.h2) continue;
          rho += this.K6 * (this.h2 - r2) ** 3;
        }
    this.rho0 = rho;
    for (let i = -k; i <= k; i++)
      for (let j = -k; j <= k; j++)
        for (let l = -k; l <= k; l++) {
          const r2 = (i * i + j * j + l * l) * d * d;
          if (r2 >= this.h2 || r2 === 0) continue;
          const r = Math.sqrt(r2);
          g2 += ((this.KS * (this.h - r) ** 2) / this.rho0) ** 2;
        }
    this.eps = 0.05 * g2;
    // the walls' share, from a drop's middle at distance s from the wall (s from -rad to h)
    const NT = 128;
    this.bTab = new Float64Array(NT + 1);
    this.dbTab = new Float64Array(NT + 1);
    this.bLo = -this.rad;
    this.bStep = (this.h - this.bLo) / NT;
    for (let t = 0; t <= NT; t++) {
      const sd = this.bLo + t * this.bStep;
      let b = 0;
      for (let kk = 0; ; kk++) {
        const zl = sd + d / 2 + kk * d;
        if (zl >= this.h) break;
        for (let i = -k; i <= k; i++)
          for (let j = -k; j <= k; j++) {
            const r2 = (i * i + j * j) * d * d + zl * zl;
            if (r2 < this.h2) b += this.K6 * (this.h2 - r2) ** 3;
          }
      }
      this.bTab[t] = b;
    }
    for (let t = 0; t <= NT; t++) this.dbTab[t] = (this.bTab[Math.min(NT, t + 1)] - this.bTab[Math.max(0, t - 1)]) / ((Math.min(NT, t + 1) - Math.max(0, t - 1)) * this.bStep);
    this.gridSize = Math.max(2, 1.5 * this.h);
    this.spray = new Spray(this.size);
    this.runRoot.add(this.spray.points);
  }

  /** water placed before the run: filled once the physics has taken its first step (the parts are
   *  where they are then, and drops that would sit inside one are left out) */
  addBlocks(blocks: WaterBlock[]) {
    this.fills.push(...blocks);
  }

  /** Pour from a point (null: stop), `rate` cm^3 (mL) a second. */
  pour(at: THREE.Vector3 | null, rate = this.rate) {
    this.source = at ? at.clone() : null;
    this.rate = Math.max(1, rate);
    if (!at) this.emitAcc = 0;
  }
  get pouring() {
    return !!this.source;
  }
  /** mL of water there is */
  get volume() {
    return this.n * this.mass;
  }

  clear() {
    const had = this.n;
    this.n = 0;
    this.spray.clear();
    this.fills = [];
    this.surface?.update(this.x, 0);
    this.pending = [];
    if (had) this.log(`water: all ${had} drops (${Math.round(had * this.mass)} mL) taken away`);
  }

  // ------------------------------------------------------------------------------ each physics step

  /** before the physics step: the water's push on the parts it touches (its weight on a cup's floor,
   *  a jet's shove), shared out over the physics steps between two water steps */
  beforeWorld() {
    if (!this.pending.length) return;
    const f = 1 / this.stepsPer;
    for (const q of this.pending) {
      if (!this.world.getRigidBody(q.rb.handle)) continue;
      kickAt(q.rb, { x: q.J[0] * f, y: q.J[1] * f, z: q.J[2] * f }, { x: q.com[0], y: q.com[1], z: q.com[2] });
      kickTwist(q.rb, { x: q.T[0] * f, y: q.T[1] * f, z: q.T[2] * f });
    }
  }

  /** after the physics step: every `stepsPer` steps, the water moves on */
  afterStep() {
    this.time += this.physStep;
    if (++this.stepCount % this.stepsPer) return;
    this.pending = [];
    if (!this.n && !this.source && !this.fills.length) return;
    const t0 = performance.now();
    if (this.fills.length) this.fillBlocks();
    this.step(this.physStep * this.stepsPer);
    this.waterSteps++;
    this.stat.ms += performance.now() - t0;
    this.stat.steps++;
    if (this.time - this.stat.lastLog >= 5) this.report();
  }

  private report() {
    const s = this.stat;
    if (s.steps) {
      console.info(`[fluid] t=${this.time.toFixed(1)} s: ${this.n} drops (${Math.round(this.volume)} mL), meeting ${this.obs.length} shapes; ${(s.ms / s.steps).toFixed(2)} ms a water step; fastest ${Math.round(s.maxSpeed)} cm/s; pushed out of parts ${s.pushes} times, pushes given to ${s.kicks} part-steps; surface ${this.surfStat.tris} triangles, ${(this.surfStat.ms / Math.max(1, this.surfStat.count)).toFixed(2)} ms each; poured ${Math.round(s.poured * this.mass)} mL, lost off the bench ${s.lost}`);
      const sp = this.spray.stat;
      if (sp.made || this.spray.n) console.info(`[fluid] spray: ${sp.made} droplets thrown off, ${this.spray.n} in the air now; ${sp.landed} fell back in the water, ${sp.onParts} landed on parts, ${sp.aged} dried up in the air${sp.full ? `, ${sp.full} not made (${this.spray.cap} in the air already)` : ''}`);
      sp.made = 0; sp.landed = 0; sp.onParts = 0; sp.aged = 0; sp.full = 0;
    }
    this.surfStat.ms = 0; this.surfStat.count = 0;
    s.ms = 0; s.steps = 0; s.pushes = 0; s.lost = 0; s.poured = 0; s.maxSpeed = 0; s.kicks = 0;
    s.lastLog = this.time;
  }

  // ------------------------------------------------------------------------------ the water step

  private step(dt: number) {
    const g = this.world.gravity;
    this.emit(dt);
    const n = this.n;
    if (!n) {
      this.spray.clear();
      return;
    }
    const x = this.x, v = this.v, p = this.p, vPre = this.vPre;
    // 1. fall, and where each drop would go
    let lox = Infinity, loy = Infinity, loz = Infinity, hix = -Infinity, hiy = -Infinity, hiz = -Infinity;
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      v[i3] += g.x * dt; v[i3 + 1] += g.y * dt; v[i3 + 2] += g.z * dt;
      const sp = Math.sqrt(v[i3] * v[i3] + v[i3 + 1] * v[i3 + 1] + v[i3 + 2] * v[i3 + 2]);
      if (sp > MAX_SPEED) { const f = MAX_SPEED / sp; v[i3] *= f; v[i3 + 1] *= f; v[i3 + 2] *= f; }
      for (let c = 0; c < 3; c++) {
        p[i3 + c] = x[i3 + c] + v[i3 + c] * dt;
        vPre[i3 + c] = v[i3 + c];
      }
      lox = Math.min(lox, x[i3], p[i3]); hix = Math.max(hix, x[i3], p[i3]);
      loy = Math.min(loy, x[i3 + 1], p[i3 + 1]); hiy = Math.max(hiy, x[i3 + 1], p[i3 + 1]);
      loz = Math.min(loz, x[i3 + 2], p[i3 + 2]); hiz = Math.max(hiz, x[i3 + 2], p[i3 + 2]);
    }
    // (and near the spray in the air)
    const sb = this.spray.bounds();
    if (sb) {
      lox = Math.min(lox, sb[0]); loy = Math.min(loy, sb[1]); loz = Math.min(loz, sb[2]);
      hix = Math.max(hix, sb[3]); hiy = Math.max(hiy, sb[4]); hiz = Math.max(hiz, sb[5]);
    }
    // 2. the parts near the water, and which of them each drop might meet
    this.gather(lox, loy, loz, hix, hiy, hiz, dt);
    // the surfaces each drop might meet this step, seen from where it is now (so a drop can't slip
    // through a thin wall: the wall's side it is on is the side it stays on)
    for (let i = 0; i < n; i++) this.contactPlanes(i);
    // 3. its neighbours
    this.neighbours();
    // 4. keep the drops' spacing, and keep them out of the parts
    this.frBody = 1 - Math.pow(1 - FRICTION, 1 / this.iters);
    this.frLone = 1 - Math.pow(1 - 0.85, 1 / this.iters);
    for (let it = 0; it < this.iters; it++) {
      this.solveDensity(dt);
      for (let i = 0; i < n; i++) this.collide(i, dt);
    }
    // 5. how fast each went; a little viscosity; drops that left the bench are gone
    let maxSp = this.stat.maxSpeed;
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      for (let c = 0; c < 3; c++) {
        v[i3 + c] = (p[i3 + c] - x[i3 + c]) / dt;
        x[i3 + c] = p[i3 + c];
      }
      maxSp = Math.max(maxSp, Math.sqrt(v[i3] * v[i3] + v[i3 + 1] * v[i3 + 1] + v[i3 + 2] * v[i3 + 2]));
    }
    this.stat.maxSpeed = maxSp;
    // spray: a drop at the water's surface (not deep in it: fewer neighbours than a full set) stopped
    // or turned hard throws droplets off; then the droplets in the air fly on
    const spray = this.spray;
    for (let i = 0; i < n; i++) {
      if (this.nc[i] >= 26) continue;
      const i3 = i * 3;
      spray.fromImpact(x[i3], x[i3 + 1], x[i3 + 2], this.rad, vPre[i3], vPre[i3 + 1], vPre[i3 + 2], v[i3], v[i3 + 1], v[i3 + 2]);
    }
    if (spray.n) spray.step(dt, g, Math.max(0.1, 0.4 * this.size), this.nearWater, this.inPart);
    this.viscosity();
    for (let i = this.n - 1; i >= 0; i--) {
      const y = x[i * 3 + 1];
      if (y < -60 || Math.abs(x[i * 3]) > 3000 || Math.abs(x[i * 3 + 2]) > 3000 || !isFinite(y)) {
        this.removeAt(i);
        this.stat.lost++;
      }
    }
    // 6. the pushes the parts got, to give them over the next physics steps
    for (const b of this.bodies) {
      if (!b.free) continue;
      if (b.J[0] === 0 && b.J[1] === 0 && b.J[2] === 0 && b.T[0] === 0 && b.T[1] === 0 && b.T[2] === 0) continue;
      this.pending.push({ rb: b.rb, J: b.J, T: b.T, com: b.com });
      this.stat.kicks++;
    }
  }

  private removeAt(i: number) {
    const last = this.n - 1;
    if (i !== last) {
      for (let c = 0; c < 3; c++) {
        this.x[i * 3 + c] = this.x[last * 3 + c];
        this.v[i * 3 + c] = this.v[last * 3 + c];
        this.p[i * 3 + c] = this.p[last * 3 + c];
      }
    }
    this.n--;
  }

  private add(px: number, py: number, pz: number, vx: number, vy: number, vz: number) {
    if (this.n >= this.cap) {
      if (!this.stat.capTold) {
        this.stat.capTold = true;
        this.log(`water: the most drops at once (${this.cap}, ${Math.round(this.cap * this.mass)} mL) are there; no more until some are taken away (Water menu: more drops, or bigger ones)`, 'warn');
      }
      return false;
    }
    const i3 = this.n * 3;
    this.x[i3] = px; this.x[i3 + 1] = py; this.x[i3 + 2] = pz;
    this.v[i3] = vx; this.v[i3 + 1] = vy; this.v[i3 + 2] = vz;
    this.n++;
    return true;
  }

  /** the pouring hand: a stream of drops, as much as `rate` a second, coming out downwards */
  private emit(dt: number) {
    if (!this.source) return;
    const v0 = 60; // cm/s
    const d = this.size;
    this.emitAcc += this.rate * dt;
    const count = Math.floor(this.emitAcc / this.mass);
    if (!count) return;
    this.emitAcc -= count * this.mass;
    // (the stream's width: what the rate needs at that speed, but at least a drop or two across)
    const Rs = Math.max(0.75 * d, Math.sqrt(this.rate / (Math.PI * v0)));
    const S = this.source;
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let k = 0; k < count; k++) {
      const s = this.emitSeq++;
      const a = s * golden;
      const r = Rs * Math.sqrt(((s * 0.618034) % 1) * 0.9 + 0.05);
      const y = -((s * 0.7548777) % 1) * v0 * dt;
      if (!this.add(S.x + r * Math.cos(a), S.y + y, S.z + r * Math.sin(a), 0, -v0, 0)) break;
      this.stat.poured++;
    }
  }

  /** the water blocks placed before the run: drops on a grid filling each (not where a part is) */
  private fillBlocks() {
    const blocks = this.fills;
    this.fills = [];
    const d = this.size;
    for (const b of blocks) {
      const pts: THREE.Vector3[] = [];
      const nx = Math.max(1, Math.floor(b.w / d)), ny = Math.max(1, Math.floor(b.h / d)), nz = Math.max(1, Math.floor(b.d / d));
      for (let i = 0; i < nx; i++)
        for (let j = 0; j < ny; j++)
          for (let k = 0; k < nz; k++) {
            const lx = (i - (nx - 1) / 2) * d, ly = (j + 0.5) * d, lz = (k - (nz - 1) / 2) * d;
            if (b.round && Math.hypot(lx, lz) > b.w / 2 - d / 2 + 1e-6) continue;
            pts.push(new THREE.Vector3(lx, ly, lz).applyMatrix4(b.matrix));
          }
      if (!pts.length) continue;
      const lo = pts[0].clone(), hi = pts[0].clone();
      for (const q of pts) { lo.min(q); hi.max(q); }
      this.gather(lo.x, lo.y, lo.z, hi.x, hi.y, hi.z, 0);
      let added = 0, inside = 0;
      for (const q of pts) {
        const cs = this.grid.get(this.cellKey(q.x, q.y, q.z));
        let blocked = false;
        const test = (list: number[] | undefined | null) => {
          if (!list) return;
          for (const oi of list) if (!blocked && this.sdf(this.obs[oi], q.x, q.y, q.z) < this.rad * 0.8) blocked = true;
        };
        test(cs);
        test(this.global);
        if (blocked) { inside++; continue; }
        if (!this.add(q.x, q.y, q.z, 0, 0, 0)) break;
        added++;
      }
      this.log(`water: "${b.name}" filled with ${added} drops (${Math.round(added * this.mass)} mL, drops ${d} cm)${inside ? `; ${inside} left out where parts are` : ''}`);
    }
  }

  // ------------------------------------------------------------------------------ parts it meets

  private cellKey(x: number, y: number, z: number) {
    const s = this.gridSize;
    return ((Math.floor(x / s) & 1023) << 20) | ((Math.floor(y / s) & 1023) << 10) | (Math.floor(z / s) & 1023);
  }

  /** every collider near the water this step: where it is, how it moves, and the grid of which is where */
  private gather(lox: number, loy: number, loz: number, hix: number, hiy: number, hiz: number, dt: number) {
    const R = this.R;
    const m = this.h + this.rad + 1;
    lox -= m; loy -= m; loz -= m; hix += m; hiy += m; hiz += m;
    this.obs = [];
    this.global = [];
    this.bodies = [];
    this.bodyIdx.clear();
    this.grid.clear();
    const cols: Collider[] = [];
    this.world.collidersWithAabbIntersectingAabb(
      { x: (lox + hix) / 2, y: (loy + hiy) / 2, z: (loz + hiz) / 2 },
      { x: (hix - lox) / 2, y: (hiy - loy) / 2, z: (hiz - loz) / 2 },
      (c) => { cols.push(c); return true; },
    );
    for (const col of cols) {
      if (col.isSensor()) continue;
      let sh = this.shapeCache.get(col.handle);
      if (!sh) {
        const t = col.shapeType();
        if (t === R.ShapeType.Cuboid) {
          const he = col.halfExtents()!;
          sh = { kind: 0, a: he.x, b: he.y, c: he.z, reach: Math.hypot(he.x, he.y, he.z) };
        } else if (t === R.ShapeType.Cylinder) {
          sh = { kind: 1, a: col.halfHeight(), b: col.radius(), c: 0, reach: Math.hypot(col.halfHeight(), col.radius()) };
        } else if (t === R.ShapeType.Ball) {
          sh = { kind: 2, a: col.radius(), b: 0, c: 0, reach: col.radius() };
        } else if (t === R.ShapeType.Capsule) {
          sh = { kind: 3, a: col.halfHeight(), b: col.radius(), c: 0, reach: col.halfHeight() + col.radius() };
        } else {
          // (an imported shape: asked of the engine; its reach from its own points)
          let reach = 0;
          const verts = (col.shape as any).vertices as Float32Array | undefined;
          if (verts) for (let i = 0; i < verts.length; i += 3) reach = Math.max(reach, Math.hypot(verts[i], verts[i + 1], verts[i + 2]));
          sh = { kind: 4, a: 0, b: 0, c: 0, reach: reach || 50 };
        }
        this.shapeCache.set(col.handle, sh);
      }
      const tr = col.translation(), q = col.rotation();
      const t = new Float64Array([tr.x, tr.y, tr.z]);
      // its axes in world terms (columns of the turn), kept as rows: m[0..2] = its x axis, ...
      const { x: qx, y: qy, z: qz, w: qw } = q;
      const mm = new Float64Array([
        1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qz * qw), 2 * (qx * qz - qy * qw),
        2 * (qx * qy - qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qx * qw),
        2 * (qx * qz + qy * qw), 2 * (qy * qz - qx * qw), 1 - 2 * (qx * qx + qy * qy),
      ]);
      // a world box round it (a box shape: exactly, by its turned half sizes)
      let ex: number, ey: number, ez: number;
      if (sh.kind === 0) {
        ex = Math.abs(mm[0]) * sh.a + Math.abs(mm[3]) * sh.b + Math.abs(mm[6]) * sh.c;
        ey = Math.abs(mm[1]) * sh.a + Math.abs(mm[4]) * sh.b + Math.abs(mm[7]) * sh.c;
        ez = Math.abs(mm[2]) * sh.a + Math.abs(mm[5]) * sh.b + Math.abs(mm[8]) * sh.c;
      } else ex = ey = ez = sh.reach;
      const g = this.rad + 0.05;
      const lo: [number, number, number] = [tr.x - ex - g, tr.y - ey - g, tr.z - ez - g];
      const hi: [number, number, number] = [tr.x + ex + g, tr.y + ey + g, tr.z + ez + g];
      if (hi[0] < lox || lo[0] > hix || hi[1] < loy || lo[1] > hiy || hi[2] < loz || lo[2] > hiz) continue;
      // the body it's on, and how that moves
      const rb = col.parent();
      let bi = -1;
      if (rb) {
        bi = this.bodyIdx.get(rb.handle) ?? -1;
        if (bi < 0) {
          const lv = rb.linvel(), av = rb.angvel(), c = rb.worldCom();
          bi = this.bodies.length;
          this.bodies.push({ rb, free: rb.isDynamic(), v: [lv.x, lv.y, lv.z], w: [av.x, av.y, av.z], com: [c.x, c.y, c.z], J: [0, 0, 0], T: [0, 0, 0] });
          this.bodyIdx.set(rb.handle, bi);
        }
      }
      const oi = this.obs.length;
      this.obs.push({ col, kind: sh.kind, a: sh.a, b: sh.b, c: sh.c, t, m: mm, body: bi, lo, hi });
      // into the grid (only over where the water is; a huge one, like the bench top, is met everywhere)
      const s = this.gridSize;
      const x0 = Math.floor(Math.max(lo[0], lox) / s), x1 = Math.floor(Math.min(hi[0], hix) / s);
      const y0 = Math.floor(Math.max(lo[1], loy) / s), y1 = Math.floor(Math.min(hi[1], hiy) / s);
      const z0 = Math.floor(Math.max(lo[2], loz) / s), z1 = Math.floor(Math.min(hi[2], hiz) / s);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > 4096) {
        this.global.push(oi);
        continue;
      }
      for (let ix = x0; ix <= x1; ix++)
        for (let iy = y0; iy <= y1; iy++)
          for (let iz = z0; iz <= z1; iz++) {
            const k = ((ix & 1023) << 20) | ((iy & 1023) << 10) | (iz & 1023);
            const l = this.grid.get(k);
            if (l) l.push(oi);
            else this.grid.set(k, [oi]);
          }
    }
    void dt;
  }

  // the signed distance from a point to an obstacle's surface (inside: below 0), and the way out
  private nx = 0;
  private ny = 0;
  private nz = 0;
  private projTmp = { x: 0, y: 0, z: 0 };
  private sdf(o: Obstacle, px: number, py: number, pz: number): number {
    const m = o.m;
    const dx = px - o.t[0], dy = py - o.t[1], dz = pz - o.t[2];
    // into its own frame
    const lx = m[0] * dx + m[1] * dy + m[2] * dz;
    const ly = m[3] * dx + m[4] * dy + m[5] * dz;
    const lz = m[6] * dx + m[7] * dy + m[8] * dz;
    let d: number, nlx = 0, nly = 0, nlz = 0;
    if (o.kind === 0) {
      const qx = Math.abs(lx) - o.a, qy = Math.abs(ly) - o.b, qz = Math.abs(lz) - o.c;
      const ox = Math.max(qx, 0), oy = Math.max(qy, 0), oz = Math.max(qz, 0);
      const out = Math.sqrt(ox * ox + oy * oy + oz * oz);
      if (out > 0) {
        d = out;
        nlx = (Math.sign(lx) * ox) / out; nly = (Math.sign(ly) * oy) / out; nlz = (Math.sign(lz) * oz) / out;
      } else {
        d = Math.max(qx, qy, qz);
        if (d === qx) nlx = Math.sign(lx) || 1;
        else if (d === qy) nly = Math.sign(ly) || 1;
        else nlz = Math.sign(lz) || 1;
      }
    } else if (o.kind === 1 || o.kind === 3) {
      const rxz = Math.sqrt(lx * lx + lz * lz);
      const ux = rxz > 1e-9 ? lx / rxz : 1, uz = rxz > 1e-9 ? lz / rxz : 0;
      if (o.kind === 3) {
        // a capsule: round the segment along its y
        const cy = Math.max(-o.a, Math.min(o.a, ly));
        const ry = ly - cy, r = Math.sqrt(lx * lx + ry * ry + lz * lz);
        d = r - o.b;
        if (r > 1e-9) { nlx = lx / r; nly = ry / r; nlz = lz / r; } else nly = 1;
      } else {
        const dr = rxz - o.b, dyy = Math.abs(ly) - o.a, sy = Math.sign(ly) || 1;
        if (dr > 0 && dyy > 0) {
          d = Math.sqrt(dr * dr + dyy * dyy);
          nlx = (ux * dr) / d; nlz = (uz * dr) / d; nly = (sy * dyy) / d;
        } else if (dr > dyy) {
          d = dr; nlx = ux; nlz = uz;
        } else {
          d = dyy; nly = sy;
        }
      }
    } else if (o.kind === 2) {
      const r = Math.sqrt(lx * lx + ly * ly + lz * lz);
      d = r - o.a;
      if (r > 1e-9) { nlx = lx / r; nly = ly / r; nlz = lz / r; } else nly = 1;
    } else {
      const pt = this.projTmp;
      pt.x = px; pt.y = py; pt.z = pz;
      const pr = o.col.projectPoint(pt, false);
      if (!pr) { this.nx = 0; this.ny = 1; this.nz = 0; return 1e9; }
      const ex = px - pr.point.x, ey = py - pr.point.y, ez = pz - pr.point.z;
      const r = Math.hypot(ex, ey, ez);
      const s = pr.isInside ? -1 : 1;
      if (r > 1e-9) { this.nx = (s * ex) / r; this.ny = (s * ey) / r; this.nz = (s * ez) / r; } else { this.nx = 0; this.ny = 1; this.nz = 0; }
      return s * r;
    }
    // the way out, back in world terms
    this.nx = m[0] * nlx + m[3] * nly + m[6] * nlz;
    this.ny = m[1] * nlx + m[4] * nly + m[7] * nlz;
    this.nz = m[2] * nlx + m[5] * nly + m[8] * nlz;
    return d;
  }

  /** the parts' surfaces near a drop's way this step: from where it is now (x), the nearest point of
   *  each part along its way (and as far as the water's own nudges can take it), as a plane */
  private seenObs: number[] = [];
  private contactPlanes(i: number) {
    const x = this.x, p = this.p, i3 = i * 3;
    const x0 = x[i3], y0 = x[i3 + 1], z0 = x[i3 + 2];
    const ddx = p[i3] - x0, ddy = p[i3 + 1] - y0, ddz = p[i3 + 2] - z0;
    const len = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
    const reach = len + this.size * 0.8 + this.rad;
    // the grid cells along its way
    const seen = this.seenObs;
    seen.length = 0;
    const samples = Math.max(1, Math.ceil(len / (this.gridSize * 0.5)));
    let lastList: number[] | undefined;
    for (let s = 0; s <= samples; s++) {
      const f = s / samples;
      const list = this.grid.get(this.cellKey(x0 + ddx * f, y0 + ddy * f, z0 + ddz * f));
      if (!list || list === lastList) continue;
      lastList = list;
      for (let q = 0; q < list.length; q++) if (seen.indexOf(list[q]) < 0) seen.push(list[q]);
    }
    for (let q = 0; q < this.global.length; q++) if (seen.indexOf(this.global[q]) < 0) seen.push(this.global[q]);
    let cnt = 0;
    const base = i * PLANES;
    for (let q = 0; q < seen.length; q++) {
      const o = this.obs[seen[q]];
      const g = reach;
      if (x0 < o.lo[0] - g || x0 > o.hi[0] + g || y0 < o.lo[1] - g || y0 > o.hi[1] + g || z0 < o.lo[2] - g || z0 > o.hi[2] + g) continue;
      const d = this.sdf(o, x0, y0, z0);
      if (d >= reach) continue;
      // (its surface point: x - n d; the drop's middle stays a radius out from it)
      const nx = this.nx, ny = this.ny, nz = this.nz;
      const off = nx * x0 + ny * y0 + nz * z0 - d + this.rad;
      let k = cnt;
      if (cnt < PLANES) cnt++;
      else {
        // (full: this one takes the place of the farthest, if it is nearer)
        let worst = -1, wd = -Infinity;
        for (let j = 0; j < PLANES; j++) {
          const jj = base + j;
          const dj = this.plN[jj * 3] * x0 + this.plN[jj * 3 + 1] * y0 + this.plN[jj * 3 + 2] * z0 - this.plD[jj];
          if (dj > wd) { wd = dj; worst = j; }
        }
        if (d - this.rad >= wd) continue;
        k = worst;
      }
      const kk = base + k;
      this.plN[kk * 3] = nx; this.plN[kk * 3 + 1] = ny; this.plN[kk * 3 + 2] = nz;
      this.plD[kk] = off;
      this.plB[kk] = o.body;
    }
    this.plC[i] = cnt;
  }

  /** a drop past one of its planes (into a part): back out to it; the part gets the push the other way */
  private collide(i: number, dt: number) {
    const cnt = this.plC[i];
    if (!cnt) return;
    const p = this.p, i3 = i * 3, base = i * PLANES;
    for (let k = 0; k < cnt; k++) {
      const kk = base + k;
      const nx = this.plN[kk * 3], ny = this.plN[kk * 3 + 1], nz = this.plN[kk * 3 + 2];
      const px = p[i3], py = p[i3 + 1], pz = p[i3 + 2];
      const sep = nx * px + ny * py + nz * pz - this.plD[kk];
      if (sep >= 0) continue;
      const push = -sep;
      let mx = nx * push, my = ny * push, mz = nz * push;
      const bi = this.plB[kk];
      const b = bi >= 0 ? this.bodies[bi] : null;
      {
        // sliding along it: some of that (relative to the part's own motion there) is lost
        let bvx = 0, bvy = 0, bvz = 0;
        if (b) {
          const rx = px - b.com[0], ry = py - b.com[1], rz = pz - b.com[2];
          bvx = b.v[0] + b.w[1] * rz - b.w[2] * ry;
          bvy = b.v[1] + b.w[2] * rx - b.w[0] * rz;
          bvz = b.v[2] + b.w[0] * ry - b.w[1] * rx;
        }
        const rx = px - this.x[i3] - bvx * dt, ry = py - this.x[i3 + 1] - bvy * dt, rz = pz - this.x[i3 + 2] - bvz * dt;
        const rn = rx * nx + ry * ny + rz * nz;
        const tx = rx - rn * nx, ty = ry - rn * ny, tz = rz - rn * nz;
        // (a lone droplet sticks where it lands, as a real one does)
        // (shared over the solver's passes: whichever pass it touches in, it loses that much a step)
        const fr = this.nc[i] < 6 ? this.frLone : this.frBody;
        mx -= fr * tx; my -= fr * ty; mz -= fr * tz;
      }
      p[i3] += mx; p[i3 + 1] += my; p[i3 + 2] += mz;
      this.stat.pushes++;
      if (b && b.free) {
        const kf = -this.mass / dt;
        const jx = kf * mx, jy = kf * my, jz = kf * mz;
        b.J[0] += jx; b.J[1] += jy; b.J[2] += jz;
        const rx = px - b.com[0], ry = py - b.com[1], rz = pz - b.com[2];
        b.T[0] += ry * jz - rz * jy;
        b.T[1] += rz * jx - rx * jz;
        b.T[2] += rx * jy - ry * jx;
      }
    }
  }

  // ------------------------------------------------------------------------------ the water itself

  private neighbours() {
    const n = this.n, p = this.p, h = this.h, h2 = this.h2, inv = 1 / h;
    const mask = (1 << this.tableBits) - 1;
    const T = 1 << this.tableBits;
    const start = this.cellStart, sorted = this.sorted, cellOf = this.cellOf, nb = this.nb, nc = this.nc;
    start.fill(0);
    for (let i = 0; i < n; i++) {
      const c = (((Math.floor(p[i * 3] * inv) * 73856093) ^ (Math.floor(p[i * 3 + 1] * inv) * 19349663) ^ (Math.floor(p[i * 3 + 2] * inv) * 83492791)) >>> 0) & mask;
      cellOf[i] = c;
      start[c + 1]++;
    }
    for (let c = 0; c < T; c++) start[c + 1] += start[c];
    const fill = this.fillTmp ?? (this.fillTmp = new Int32Array(T));
    fill.set(start.subarray(0, T));
    for (let i = 0; i < n; i++) sorted[fill[cellOf[i]]++] = i;
    const seen = this.seenCells;
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      const px = p[i3], py = p[i3 + 1], pz = p[i3 + 2];
      const ix = Math.floor(px * inv), iy = Math.floor(py * inv), iz = Math.floor(pz * inv);
      let ns = 0, cnt = 0;
      const base = i * MAXN;
      for (let a = -1; a <= 1; a++) {
        const ha = (ix + a) * 73856093;
        for (let b = -1; b <= 1; b++) {
          const hb = ha ^ ((iy + b) * 19349663);
          for (let c = -1; c <= 1; c++) {
            const cell = ((hb ^ ((iz + c) * 83492791)) >>> 0) & mask;
            const s0 = start[cell], s1 = start[cell + 1];
            if (s0 === s1) continue;
            let dup = false;
            for (let s = 0; s < ns; s++) if (seen[s] === cell) { dup = true; break; }
            if (dup) continue;
            seen[ns++] = cell;
            for (let k = s0; k < s1; k++) {
              const j = sorted[k];
              if (j === i) continue;
              const j3 = j * 3;
              const dx = px - p[j3], dy = py - p[j3 + 1], dz = pz - p[j3 + 2];
              if (dx * dx + dy * dy + dz * dz < h2 && cnt < MAXN) nb[base + cnt++] = j;
            }
          }
        }
      }
      nc[i] = cnt;
    }
  }
  private fillTmp: Int32Array | null = null;
  private seenCells = new Int32Array(27);

  /** is there a drop of the water within a drop's spacing of this point? (a spray droplet falling
   *  back in: by the neighbour table of this water step) */
  private nearWater = (px: number, py: number, pz: number) => {
    const inv = 1 / this.h, mask = (1 << this.tableBits) - 1, x = this.x, r2 = this.size * this.size;
    const ix = Math.floor(px * inv), iy = Math.floor(py * inv), iz = Math.floor(pz * inv);
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let c = -1; c <= 1; c++) {
          const cell = ((((ix + a) * 73856093) ^ ((iy + b) * 19349663) ^ ((iz + c) * 83492791)) >>> 0) & mask;
          for (let k = this.cellStart[cell]; k < this.cellStart[cell + 1]; k++) {
            const j3 = this.sorted[k] * 3;
            const dx = px - x[j3], dy = py - x[j3 + 1], dz = pz - x[j3 + 2];
            if (dx * dx + dy * dy + dz * dz < r2) return true;
          }
        }
    return false;
  };

  /** is this point inside a part? (a spray droplet landing on one) */
  private inPart = (px: number, py: number, pz: number) => {
    const list = this.grid.get(this.cellKey(px, py, pz));
    if (list) for (let q = 0; q < list.length; q++) if (this.hitObs(list[q], px, py, pz)) return true;
    for (let q = 0; q < this.global.length; q++) if (this.hitObs(this.global[q], px, py, pz)) return true;
    return false;
  };
  private hitObs(oi: number, px: number, py: number, pz: number) {
    const o = this.obs[oi];
    if (px < o.lo[0] || px > o.hi[0] || py < o.lo[1] || py > o.hi[1] || pz < o.lo[2] || pz > o.hi[2]) return false;
    return this.sdf(o, px, py, pz) < 0;
  }

  /** every drop's crowding, and the nudges that put it right (each drop and its neighbours share) */
  private solveDensity(dt: number) {
    const n = this.n, p = this.p, h = this.h, h2 = this.h2, K6 = this.K6, KS = this.KS, inv0 = 1 / this.rho0;
    const W0 = K6 * h2 * h2 * h2;
    const nb = this.nb, gw = this.gw, lam = this.lam, dp = this.dp;
    for (let i = 0; i < n; i++) {
      const i3 = i * 3, base = i * MAXN, cnt = this.nc[i];
      let rho = W0, gx = 0, gy = 0, gz = 0, s2 = 0;
      for (let k = 0; k < cnt; k++) {
        const j = nb[base + k];
        const dx = p[i3] - p[j * 3], dy = p[i3 + 1] - p[j * 3 + 1], dz = p[i3 + 2] - p[j * 3 + 2];
        const r2 = dx * dx + dy * dy + dz * dz;
        const g3 = (base + k) * 3;
        if (r2 >= h2) { gw[g3] = 0; gw[g3 + 1] = 0; gw[g3 + 2] = 0; continue; }
        const q = h2 - r2;
        rho += K6 * q * q * q;
        const r = Math.sqrt(r2);
        if (r < 1e-9) { gw[g3] = 0; gw[g3 + 1] = 0; gw[g3 + 2] = 0; continue; }
        const f = (KS * (h - r) * (h - r) * inv0) / r;
        const ax = f * dx, ay = f * dy, az = f * dz;
        gw[g3] = ax; gw[g3 + 1] = ay; gw[g3 + 2] = az;
        gx += ax; gy += ay; gz += az;
        s2 += ax * ax + ay * ay + az * az;
      }
      // the walls it's near (one for each way they face: the nearest)
      const pc = this.plC[i];
      let bx = 0, by = 0, bz = 0;
      if (pc) {
        const pb = i * PLANES;
        for (let k = 0; k < pc; k++) {
          const kk = pb + k;
          const nx = this.plN[kk * 3], ny = this.plN[kk * 3 + 1], nz = this.plN[kk * 3 + 2];
          const sd = nx * p[i3] + ny * p[i3 + 1] + nz * p[i3 + 2] - (this.plD[kk] - this.rad);
          this.plW[kk] = 0;
          if (sd >= this.h) continue;
          let nearer = false;
          for (let j = 0; j < pc && !nearer; j++) {
            if (j === k) continue;
            const jj = pb + j;
            const mx = this.plN[jj * 3], my = this.plN[jj * 3 + 1], mz = this.plN[jj * 3 + 2];
            if (mx * nx + my * ny + mz * nz < 0.8) continue;
            const sj = mx * p[i3] + my * p[i3 + 1] + mz * p[i3 + 2] - (this.plD[jj] - this.rad);
            if (sj < sd || (sj === sd && j < k)) nearer = true;
          }
          if (nearer) continue;
          const tf = Math.max(0, Math.min(this.bTab.length - 1.001, (sd - this.bLo) / this.bStep));
          const t0 = Math.floor(tf), fr = tf - t0;
          rho += this.bTab[t0] * (1 - fr) + this.bTab[t0 + 1] * fr;
          const db = (this.dbTab[t0] * (1 - fr) + this.dbTab[t0 + 1] * fr) * inv0;
          this.plW[kk] = db;
          bx += db * nx; by += db * ny; bz += db * nz;
        }
      }
      gx += bx; gy += by; gz += bz;
      this.bg[i3] = bx; this.bg[i3 + 1] = by; this.bg[i3 + 2] = bz;
      // (a drop with too few neighbours is pulled in a little: water holds together, a spill stays a
      //  puddle and a stream a stream; COHESION is how far below its density that pull starts)
      // (only in a body of water: a thin stream pulled together like that beads up far more than a
      //  real one does)
      const C = Math.max(rho * inv0 - 1, cnt >= 12 ? -this.cohesion : 0);
      lam[i] = C !== 0 ? -C / (s2 + gx * gx + gy * gy + gz * gz + this.eps) : 0;
    }
    // the nudges: from its neighbours (each drop and its neighbour share) and from the walls (the
    // drop takes all of that, and the wall gets the push the other way: water's weight on a floor)
    // (never more than a third of a drop at once: a tight squeeze opens up over a few steps)
    const lim = this.size / 3, kf = -this.mass / dt;
    for (let i = 0; i < n; i++) {
      const base = i * MAXN, cnt = this.nc[i], li = lam[i];
      if (li === 0) {
        let any = false;
        for (let k = 0; k < cnt && !any; k++) if (lam[nb[base + k]] !== 0) any = true;
        if (!any) { dp[i * 3] = 0; dp[i * 3 + 1] = 0; dp[i * 3 + 2] = 0; continue; }
      }
      let ax = li * this.bg[i * 3], ay = li * this.bg[i * 3 + 1], az = li * this.bg[i * 3 + 2];
      for (let k = 0; k < cnt; k++) {
        const s = li + lam[nb[base + k]];
        if (s === 0) continue;
        const g3 = (base + k) * 3;
        ax += s * gw[g3]; ay += s * gw[g3 + 1]; az += s * gw[g3 + 2];
      }
      // (the gradient points from a drop towards its neighbour and lambda is negative where it's
      //  crowded: the nudge is away from its neighbours)
      const l = Math.sqrt(ax * ax + ay * ay + az * az);
      const f = l > lim ? lim / l : 1;
      dp[i * 3] = ax * f; dp[i * 3 + 1] = ay * f; dp[i * 3 + 2] = az * f;
      const pc = this.plC[i];
      if (pc && li !== 0) {
        const i3 = i * 3, pb = i * PLANES;
        for (let k = 0; k < pc; k++) {
          const kk = pb + k, w = this.plW[kk];
          if (w === 0) continue;
          const bi = this.plB[kk];
          const b = bi >= 0 ? this.bodies[bi] : null;
          if (!b || !b.free) continue;
          const m = li * w * f * kf;
          const jx = m * this.plN[kk * 3], jy = m * this.plN[kk * 3 + 1], jz = m * this.plN[kk * 3 + 2];
          b.J[0] += jx; b.J[1] += jy; b.J[2] += jz;
          const rx = p[i3] - b.com[0], ry = p[i3 + 1] - b.com[1], rz = p[i3 + 2] - b.com[2];
          b.T[0] += ry * jz - rz * jy;
          b.T[1] += rz * jx - rx * jz;
          b.T[2] += rx * jy - ry * jx;
        }
      }
    }
    for (let i = 0; i < n * 3; i++) p[i] += dp[i];
  }

  /** neighbours' speeds even out a little (water's own drag on itself) */
  private viscosity() {
    const n = this.n, x = this.x, v = this.v, h2 = this.h2, K6 = this.K6, inv0 = 1 / this.rho0;
    const dv = this.dp;
    for (let i = 0; i < n; i++) {
      const i3 = i * 3, base = i * MAXN, cnt = this.nc[i];
      let ax = 0, ay = 0, az = 0;
      for (let k = 0; k < cnt; k++) {
        const j = this.nb[base + k], j3 = j * 3;
        const dx = x[i3] - x[j3], dy = x[i3 + 1] - x[j3 + 1], dz = x[i3 + 2] - x[j3 + 2];
        const r2 = dx * dx + dy * dy + dz * dz;
        if (r2 >= h2) continue;
        const q = h2 - r2, w = K6 * q * q * q * inv0;
        ax += (v[j3] - v[i3]) * w; ay += (v[j3 + 1] - v[i3 + 1]) * w; az += (v[j3 + 2] - v[i3 + 2]) * w;
      }
      dv[i3] = ax; dv[i3 + 1] = ay; dv[i3 + 2] = az;
    }
    for (let i = 0; i < n * 3; i++) v[i] += VISCOSITY * dv[i];
  }

  // ------------------------------------------------------------------------------ drawing

  /** the water's surface (fluidSurface.ts), made again whenever the water has moved */
  private surfaceAt = -1;
  private waterSteps = 0;
  sync() {
    const n = this.n;
    this.spray.sync();
    if (!n && !this.surface) return;
    if (!this.surface) {
      this.surface = new FluidSurface(this.size);
      this.runRoot.add(this.surface.mesh);
    }
    if (this.surfaceAt === this.waterSteps && n) return;
    this.surfaceAt = this.waterSteps;
    this.surface.update(this.x, n, this.nb, this.nc, MAXN);
    this.surfStat.ms += this.surface.ms;
    this.surfStat.count++;
    this.surfStat.tris = this.surface.triangles;
  }
  private surfStat = { ms: 0, count: 0, tris: 0 };

  dispose() {
    this.spray.dispose();
    this.surface?.dispose();
    this.surface = null;
    this.n = 0;
  }
}
