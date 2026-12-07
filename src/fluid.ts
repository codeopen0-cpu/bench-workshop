// Liquids, powders and what they turn into: a particle model (position-based fluids, Macklin and
// Mueller 2013, with the unified solids of Macklin et al. 2014). Each drop is a little parcel of
// something (materials.ts): water, oil, molten copper, a pinch of sand. It has its own mass, mix and
// temperature.
//
//   Liquid drops keep their spacing (a liquid doesn't squash), slide past each other and fall. A
//   heavy drop next to a light one is moved less by their shared push, so mercury sinks through water
//   and oil floats on it. Drops of the same group (metals, or water and what dissolves in it) run
//   together: copper and zinc become brass.
//   Powder grains (sand, metal filings, salt) don't keep a spacing: they rest on each other, held by
//   friction, so a heap stands at its angle and an hourglass runs.
//   Frozen drops hold together as one rigid lump while they freeze; once the lump has frozen right
//   through it becomes a solid piece of its own, a rigid body like any part (fluidClumps.ts).
//
// Heat: each drop's temperature, warmed and cooled by its neighbours, the parts it touches (heat.ts:
// hot plates, furnaces, a cold mould), and the air. It takes its real heats to warm, melt and boil
// (materials.ts heatInto): water stays at 100 C until it has all boiled off; brass freezes in its
// mould; sand melts into glass at 1713 C, or far cooler with soda ash and lime in it.
//
// Where a drop would go into a part it is pushed back out, and the part gets the push the other way:
// water in a cup weighs on the cup, a jet of water shoves what it hits. Where water hits hard it
// throws spray (fluidSpray.ts); what boils gives off steam.
//
// Units as everywhere here: cm, g, s; temperatures in C, heat in J.
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { kickAt, kickTwist } from './kicks';
import { FluidSurface, lookMaterial } from './fluidSurface';
import { Spray, Steam } from './fluidSpray';
import { ClumpSet, heatColour, type CellIn } from './fluidClumps';
import type { HeatSim } from './heat';
import { AIR_T, glow, heatInto, HEAT_BOILED, HEAT_FROZE, HEAT_MELTED, materialTable, MaterialTable, SIGMA, vapourPressure, viscPull, viscosityAt, type Kind, type Reaction } from './materials';
import { GasSim, P0, type Chamber, type GasHost } from './fluidGas';

type R = typeof RAPIER_NS;
type Collider = RAPIER_NS.Collider;
type RigidBody = RAPIER_NS.RigidBody;

/** what a drop is doing */
export const LIQUID = 0, POWDER = 1, FROZEN = 2;

/** a block of stuff placed before the run: filled with drops (or made a solid piece) when the run starts */
export interface WaterBlock {
  name: string;
  round: boolean;
  /** width (round: across), height, depth, cm, from its base's middle up */
  w: number;
  h: number;
  d: number;
  matrix: THREE.Matrix4;
  /** what it is (a substance or mixture id; water if not given), how hot, and as what: as it comes at
   *  that temperature (liquid if it is above its melting point, else one solid piece), or a powder */
  material?: string;
  temp?: number;
  form?: 'auto' | 'piece' | 'powder';
}

export interface FluidOptions {
  /** drop size (the spacing of the drops), cm */
  size: number;
  /** most drops at once */
  cap: number;
  /** what things are made of (with any libraries' substances): one for the run */
  table?: MaterialTable;
}

/** what the pouring hand pours */
export interface PourWhat {
  material: string;
  temp: number;
  form: 'auto' | 'powder';
}

/** something the drops meet: one collider, where it is this step */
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
  rb: RigidBody | null;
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

/** drops frozen together: they move as one rigid lump (shape matching) */
/** a stream: what it makes (new stuff), or what a pump took in at its inlet, in order */
interface Emitter {
  at: THREE.Vector3;
  dir: THREE.Vector3;
  speed: number;
  r: number;
  rate: number;
  what: PourWhat | null;
  queue: { kind: number; T: number; m: number; phase: number; comp: Float32Array }[] | null;
  acc: number;
  seq: number;
}

interface FrozenGroup {
  members: number[];
  /** its turn (from where its members were when it formed), as a quaternion x, y, z, w */
  q: [number, number, number, number];
  /** since when its members have been the same, s */
  since: number;
  sig: number;
  /** pulled out of its shape: made again from where its drops are now */
  torn?: boolean;
}

/** how hard two liquids that don't mix push apart where they meet, cm/s a step (see viscosity) */
const UNMIX = 1.5;
/** how much of the push from Archimedes each side of where two liquids meet gets (see step) */
const ARCHIMEDES = 0.5;
const MAXN = 64; // neighbours each drop keeps track of
const PLANES = 6; // parts' surfaces each drop keeps track of in a step
const ITERS = 3; // (default: FluidSim.iters)
const FRICTION = 0.4; // (how much of its sliding along a surface a drop loses, each step it touches: water wets what it runs on)
const MAX_SPEED = 600; // cm/s
const H_AIR = 0.001; // W/cm2/K
/** how well heat passes between a drop and a part it touches, W/cm2/K: a liquid wets it (boiling,
 *  far better: the bubbles stir it), a frozen drop rests on it, a grain of powder barely touches */
const H_WET = 0.05, H_BOILING = 0.4, H_FROZEN = 0.03, H_GRAIN = 0.008;
/** K above its boiling point: a surface this much hotter holds the liquid off on a film of its gas
 *  (the Leidenfrost effect), which lets through only H_FILM W/cm2/K */
const LEIDENFROST = 100, H_FILM = 0.015;
/** how fast drops of one group run together (a share of their difference, per second), and how fast a
 *  grain dissolves into a liquid (a share of it a second): salt into water, copper into molten zinc */
const MIX_RATE = 1.2, DISSOLVE_SAME = 0.06, DISSOLVE_INTO = 0.25;
/** evaporation: g per cm2 per s when the air over it holds none of it and its vapour pressure is a
 *  whole atmosphere (hot water just under boiling loses about a gram a minute from a mug) */
const EVAP = 0.0012;
/** cm: the grid the gas's search for what it is shut in uses for the parts round it */
const SOLID_GRID = 3;

export class FluidSim {
  readonly size: number;
  readonly cap: number;
  readonly table: MaterialTable;
  n = 0;
  x: Float64Array;
  v: Float64Array;
  /** each drop: what it is (a kind in the table), what it's doing, its temperature, how much of it is
   *  melted (0..1) and boiled off (0..1), its mass (g), its mix (shares by substance) */
  kind: Uint16Array;
  phase: Uint8Array;
  T: Float32Array;
  fm: Float32Array;
  bo: Float32Array;
  m: Float64Array;
  comp: Float32Array;
  private uid: Int32Array;
  private nextUid = 1;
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
  // heat, mixing, grains, freezing
  private dQ: Float64Array;
  private tAvg: Float32Array;
  private kill: Uint8Array;
  private changed: Uint8Array;
  private grp: Int32Array;
  private rest: Float32Array;
  private gdp: Float64Array;
  private gcnt: Uint16Array;
  private groups: FrozenGroup[] = [];
  private groupsDirty = false;
  private groupsAt = 0;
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
  /** a drop's volume, cm3 (its spacing cubed) */
  readonly vol: number;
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
  private pourWhat: PourWhat = { material: 'water', temp: AIR_T, form: 'auto' };
  private emitters = new Map<string, Emitter>();
  private drains = new Map<string, { at: THREE.Vector3; r: number; rate: number; into: string | null; acc: number }>();
  private flows = new Map<string, number>();
  private emitSeq = 0;
  private fills: WaterBlock[] = [];
  // drawing
  private surfaces = new Map<string, FluidSurface>();
  private grains: THREE.InstancedMesh | null = null;
  private colA: Float32Array;
  private gloA: Float32Array;
  /** the fine droplets it throws off where it hits hard */
  readonly spray: Spray;
  readonly steam: Steam;
  /** what boils and evaporates off: gas in the air (fluidGas.ts) */
  readonly gas: GasSim;
  /** the sealed boxes (sim.ts fills this in from the Chamber parts) */
  chambers: Chamber[] = [];
  /** a body's part's name, for messages (set by the sim) */
  nameOf: ((rb: RigidBody) => string) | null = null;
  /** solid pieces: castings, ice, blocks put in before the run */
  readonly clumps: ClumpSet;
  /** heat in the parts (hot plates, furnaces, moulds), if the run has any */
  heat: HeatSim | null = null;
  /** colour the drops by temperature (blue cold .. white hot) instead of by what they are */
  heatView = false;
  /** each drop's speed before the water step's pushes (after falling): what it was heading to do */
  private vPre: Float64Array;
  private runRoot: THREE.Group;
  // what it did (for the log)
  private stat = { ms: 0, steps: 0, pushes: 0, lost: 0, poured: 0, capTold: false, lastLog: 0, maxSpeed: 0, kicks: 0, melted: 0, froze: 0, boiled: 0, boiledG: 0, mixed: 0, dissolved: 0, merged: 0, split: 0, pieces: 0, torn: 0, sorted: 0, drained: 0, evapG: 0, reacted: 0, gasMs: 0, film: 0, burnedG: 0, lit: 0, burnFrom: '' };
  time = 0;
  /** solver passes each water step */
  iters = ITERS;
  /** how strongly water holds together (see solveDensity: each kind has its own; this is water's) */
  cohesion = 0.04;
  private frBody = 0;
  private frLone = 0;
  /** what's there this step: any grains or frozen drops, more than one kind, anything warm or cold */
  private anySolid = false;
  private anyMix = false;
  private anyHeat = false;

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
    this.table = opts.table ?? materialTable();
    this.stepsPer = stepsPer;
    const N = this.cap, E = this.table.count;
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
    this.kind = new Uint16Array(N);
    this.phase = new Uint8Array(N);
    this.T = new Float32Array(N);
    this.fm = new Float32Array(N);
    this.bo = new Float32Array(N);
    this.m = new Float64Array(N);
    this.comp = new Float32Array(N * E);
    this.uid = new Int32Array(N);
    this.dQ = new Float64Array(N);
    this.tAvg = new Float32Array(N);
    this.kill = new Uint8Array(N);
    this.changed = new Uint8Array(N);
    this.grp = new Int32Array(N).fill(-1);
    this.rest = new Float32Array(N * 3);
    this.gdp = new Float64Array(N * 3);
    this.gcnt = new Uint16Array(N);
    this.colA = new Float32Array(N * 3);
    this.gloA = new Float32Array(N * 3);

    const d = this.size;
    this.rad = d / 2;
    this.vol = d * d * d;
    this.h = 2 * d;
    this.h2 = this.h * this.h;
    this.K6 = 315 / (64 * Math.PI * this.h ** 9);
    this.KS = -45 / (Math.PI * this.h ** 6);
    // the density of a liquid at rest: drops on a grid at their spacing (what a block of water starts as)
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
    this.steam = new Steam(this.size);
    this.runRoot.add(this.steam.points);
    this.gas = new GasSim(this.gasHost(), this.size);
    this.runRoot.add(this.gas.points);
    this.clumps = new ClumpSet(R, world, runRoot, this.table, this.size, log, (x, y, z, vx, vy, vz, kind, T, m, comp) => this.spawnFrom(x, y, z, vx, vy, vz, kind, T, m, comp),
      (x, y, z, kind, T, m) => this.gas.add(x, y, z, this.gasKind(kind), T, m));
  }

  /** stuff placed before the run: filled once the physics has taken its first step (the parts are
   *  where they are then, and drops that would sit inside one are left out) */
  addBlocks(blocks: WaterBlock[]) {
    this.fills.push(...blocks);
  }

  /** Pour from a point (null: stop), `rate` cm^3 (mL) a second; what (water, if not said). */
  pour(at: THREE.Vector3 | null, rate = this.rate, what?: PourWhat) {
    this.source = at ? at.clone() : null;
    this.rate = Math.max(1, rate);
    if (what) this.pourWhat = { ...what };
    if (!at) { this.emitters.delete('hand'); return; }
    const e = this.emitters.get('hand');
    if (e) { e.at.copy(at); e.rate = this.rate; e.what = { ...this.pourWhat }; }
    else this.emitters.set('hand', { at: at.clone(), dir: new THREE.Vector3(0, -1, 0), speed: 60, r: 0, rate: this.rate, what: { ...this.pourWhat }, queue: null, acc: 0, seq: 0 });
  }
  /** change what is poured (while pouring too) */
  pourAs(what: PourWhat) {
    this.pourWhat = { ...what };
    const e = this.emitters.get('hand');
    if (e) e.what = { ...what };
  }
  get pouring() {
    return !!this.source;
  }

  // ---------------------------------------------------------------- ports: nozzles, drains, pumps
  // A library part's "port" (a point on it, with a way it faces and a size): its code makes stuff come
  // out there (a nozzle, a tap), takes the liquid there away (a drain), or pumps what one port takes in
  // out of another (what a pump moves is the same stuff, at the same temperature: it runs dry when its
  // inlet is out of the liquid). And what is there: how full (a level sensor, a float switch), how
  // much flows through (a flow sensor), how hot (a thermometer's probe).

  /** a stream out of `key` (null rate or 0: stop): at, the way out, its opening's radius, mL a second, what */
  setEmitter(key: string, at: THREE.Vector3, dir: THREE.Vector3, r: number, rate: number, what: PourWhat | null) {
    if (!(rate > 0)) { this.emitters.delete(key); return; }
    let e = this.emitters.get(key);
    // (as fast as that much a second needs through that opening, 5 cm/s to 3 m/s)
    const speed = Math.max(5, Math.min(300, rate / (Math.PI * Math.max(0.05, r) ** 2)));
    if (!e) { e = { at: at.clone(), dir: dir.clone().normalize(), speed, r, rate, what, queue: what ? null : [], acc: 0, seq: 0 }; this.emitters.set(key, e); }
    e.at.copy(at); e.dir.copy(dir).normalize(); e.speed = speed; e.r = r; e.rate = rate;
    e.what = what;
    if (!what && !e.queue) e.queue = [];
  }
  /** take the liquid (and grains) within r of `at` away, up to `rate` mL a second; into a pump's outlet
   *  (`into`: an emitter's key), or gone (a drain). 0: stop. */
  setDrain(key: string, at: THREE.Vector3, r: number, rate: number, into: string | null) {
    if (!(rate > 0)) { this.drains.delete(key); return; }
    const dr = this.drains.get(key);
    if (dr) { dr.at.copy(at); dr.r = r; dr.rate = rate; dr.into = into; }
    else this.drains.set(key, { at: at.clone(), r, rate, into, acc: 0 });
  }
  /** move a port (its part moved) */
  movePort(key: string, at: THREE.Vector3, dir?: THREE.Vector3) {
    const e = this.emitters.get(key);
    if (e) { e.at.copy(at); if (dir) e.dir.copy(dir).normalize(); }
    const dr = this.drains.get(key);
    if (dr) dr.at.copy(at);
  }
  /** mL a second through a port lately (out of it: above 0; into it: below 0) */
  portFlow(key: string) {
    return this.flows.get(key) ?? 0;
  }
  private noteFlow(key: string, mL: number, dt: number) {
    // (smoothed over about half a second)
    const f = this.flows.get(key) ?? 0, a = Math.min(1, dt / 0.5);
    this.flows.set(key, f + (mL / dt - f) * a);
  }
  /** what is within r of a point: how full that ball is (0..1), how hot what's there is (C, null:
   *  nothing there), what most of it is, and how much flows through it along `look` (mL/s) */
  senseAt(at: THREE.Vector3, r: number, look: THREE.Vector3) {
    const x = this.x, v = this.v, K = this.table.kinds, r2 = r * r;
    let cnt = 0, tSum = 0, flow = 0;
    const by = new Map<number, number>();
    for (let i = 0; i < this.n; i++) {
      const dx = x[i * 3] - at.x, dy = x[i * 3 + 1] - at.y, dz = x[i * 3 + 2] - at.z;
      if (dx * dx + dy * dy + dz * dz > r2) continue;
      cnt++;
      tSum += this.T[i];
      by.set(this.kind[i], (by.get(this.kind[i]) ?? 0) + 1);
      if (this.phase[i] !== FROZEN) flow += v[i * 3] * look.x + v[i * 3 + 1] * look.y + v[i * 3 + 2] * look.z;
    }
    // (a drop fills about its spacing cubed: a ball of radius r holds 4.19 r^3 / spacing^3 of them)
    const room = Math.max(1, (4.19 * r * r * r) / this.vol);
    let top = -1, best = 0;
    for (const [k, c] of by) if (c > best) { best = c; top = k; }
    return {
      level: Math.min(1, cnt / room),
      temp: cnt ? tSum / cnt : null,
      what: top >= 0 ? K[top].label : '',
      flow: (flow * this.vol) / (2 * r),
    };
  }

  private drainStep(dt: number) {
    if (!this.drains.size) return;
    const x = this.x, E = this.table.count;
    for (const [key, dr] of this.drains) {
      dr.acc = Math.min(dr.acc + dr.rate * dt, dr.rate * dt * 4 + this.vol);
      const r2 = dr.r * dr.r;
      const pump = dr.into ? this.emitters.get(dr.into) : null;
      let took = 0;
      // (nearest first)
      const near: [number, number][] = [];
      for (let i = 0; i < this.n; i++) {
        if (this.kill[i] || this.phase[i] === FROZEN) continue;
        const dx = x[i * 3] - dr.at.x, dy = x[i * 3 + 1] - dr.at.y, dz = x[i * 3 + 2] - dr.at.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 <= r2) near.push([d2, i]);
      }
      near.sort((a, b) => a[0] - b[0]);
      for (const [, i] of near) {
        if (dr.acc < this.vol) break;
        dr.acc -= this.vol;
        took += this.vol;
        if (pump?.queue && pump.queue.length < 2000) pump.queue.push({ kind: this.kind[i], T: this.T[i], m: this.m[i], phase: this.phase[i], comp: this.comp.slice(i * E, i * E + E) });
        this.kill[i] = 1;
      }
      // (nothing there to take: it doesn't save up suction)
      if (!near.length) dr.acc = Math.min(dr.acc, this.vol);
      this.noteFlow(key, -took, dt);
      this.stat.drained += took;
    }
    this.compact();
  }
  /** mL of liquid there is (its drops' volume as liquid) */
  get volume() {
    let s = 0;
    const K = this.table.kinds;
    for (let i = 0; i < this.n; i++) if (this.phase[i] === LIQUID) s += this.m[i] / K[this.kind[i]].liquid;
    return s;
  }
  /** a drop's mass, as a liquid of a kind fills its spacing */
  private nominal(i: number) {
    const K = this.table.kinds[this.kind[i]];
    return (this.phase[i] === POWDER ? K.bulk : K.liquid) * this.vol;
  }

  /** the gas's view of the drops and parts */
  private gasHost(): GasHost {
    const self = this;
    return {
      kinds: () => self.table.kinds,
      reactions: () => self.table.reactions,
      probe(px, py, pz, out) {
        let best = Infinity;
        const test = (oi: number) => {
          const o = self.obs[oi];
          if (px < o.lo[0] - 0.5 || px > o.hi[0] + 0.5 || py < o.lo[1] - 0.5 || py > o.hi[1] + 0.5 || pz < o.lo[2] - 0.5 || pz > o.hi[2] + 0.5) return;
          const d = self.sdf(o, px, py, pz);
          if (d < best) { best = d; out.nx = self.nx; out.ny = self.ny; out.nz = self.nz; out.rb = o.body >= 0 ? self.bodies[o.body].rb : null; }
        };
        const list = self.grid.get(self.cellKey(px, py, pz));
        if (list) for (let q = 0; q < list.length; q++) test(list[q]);
        for (let q = 0; q < self.global.length; q++) test(self.global[q]);
        return best;
      },
      solidsAround(lo, hi) {
        self.sobs = [];
        self.sglobal = [];
        self.sgrid.clear();
        self.collectInto(lo[0], lo[1], lo[2], hi[0], hi[1], hi[2], SOLID_GRID, self.sobs, self.sglobal, self.sgrid, () => -1);
        return self.sobs.length;
      },
      solid(px0, py0, pz0, out, skip, shift) {
        let best = Infinity;
        const test = (oi: number) => {
          const o = self.sobs[oi];
          if (skip && o.rb && o.rb.handle === skip.handle) return;
          // (a body taken as moved by `shift`: the point is looked at from where it would be)
          let px = px0, py = py0, pz = pz0;
          if (shift && o.rb && o.rb.handle === shift.rb.handle) { px -= shift.x; py -= shift.y; pz -= shift.z; }
          if (px < o.lo[0] - 0.5 || px > o.hi[0] + 0.5 || py < o.lo[1] - 0.5 || py > o.hi[1] + 0.5 || pz < o.lo[2] - 0.5 || pz > o.hi[2] + 0.5) return;
          const d = self.sdf(o, px, py, pz);
          if (d < best) { best = d; if (out) { out.nx = self.nx; out.ny = self.ny; out.nz = self.nz; out.rb = o.rb; } }
        };
        const s = SOLID_GRID;
        const cell = (x: number, y: number, z: number) => ((Math.floor(x / s) & 1023) << 20) | ((Math.floor(y / s) & 1023) << 10) | (Math.floor(z / s) & 1023);
        const list = self.sgrid.get(cell(px0, py0, pz0));
        if (list) for (let q = 0; q < list.length; q++) test(list[q]);
        // (and the moved body's own shapes, from the grid cell its point is in)
        if (shift) {
          const l2 = self.sgrid.get(cell(px0 - shift.x, py0 - shift.y, pz0 - shift.z));
          if (l2 && l2 !== list) for (let q = 0; q < l2.length; q++) { const o = self.sobs[l2[q]]; if (o.rb && o.rb.handle === shift.rb.handle && !(list && list.includes(l2[q]))) test(l2[q]); }
        }
        for (let q = 0; q < self.sglobal.length; q++) test(self.sglobal[q]);
        return best;
      },
      blocked(rb, ux, uy, uz) {
        const w = self.world;
        let hit = false;
        for (let i = 0; i < rb.numColliders() && !hit; i++) {
          const c = rb.collider(i);
          w.contactPairsWith(c, (o) => {
            if (hit) return;
            const orb = o.parent();
            if (orb && orb.handle === rb.handle) return;
            if (orb && orb.isDynamic() && orb.mass() < 5 * rb.mass()) return;
            w.contactPair(c, o, (man, flipped) => {
              if (hit || man.numContacts() === 0) return;
              const n = man.normal();
              // (the normal points from the first collider to the second: from this body into the other)
              const f = flipped ? -1 : 1;
              if ((n.x * ux + n.y * uy + n.z * uz) * f > 0.5) hit = true;
            });
          });
        }
        return hit;
      },
      freeAlong(rb, dx, dy, dz, max) {
        const w = self.world;
        let free = max;
        const n = Math.min(4, rb.numColliders());
        for (let i = 0; i < n; i++) {
          const c = rb.collider(i);
          if (c.isSensor()) continue;
          // (a little smaller than it is: one resting against a wall would otherwise hit it at once,
          //  whichever way it slid along it)
          const sh = c.shape;
          let shape: RAPIER_NS.Shape = sh;
          if (sh.type === self.R.ShapeType.Ball) shape = new self.R.Ball(Math.max(0.05, c.radius() - 0.15));
          else if (sh.type === self.R.ShapeType.Cuboid) { const e = c.halfExtents()!; shape = new self.R.Cuboid(Math.max(0.05, e.x - 0.15), Math.max(0.05, e.y - 0.15), Math.max(0.05, e.z - 0.15)); }
          else if (sh.type === self.R.ShapeType.Cylinder) shape = new self.R.Cylinder(Math.max(0.05, c.halfHeight() - 0.15), Math.max(0.05, c.radius() - 0.15));
          const hit = w.castShape(c.translation(), c.rotation(), { x: dx, y: dy, z: dz }, shape, 0, free, false, undefined, undefined, undefined, rb);
          if (hit) free = Math.min(free, hit.time_of_impact);
        }
        return free;
      },
      log: (msg, level) => self.log(msg, level),
      puff: (px, py, pz, r, g, b) => self.steam.puff(px, py, pz, 6, r, g, b),
      nameOf: (rb) => {
        const c = self.clumps.byBody.get(rb.handle);
        if (c) return `a piece of ${self.table.kinds[c.kind[0]]?.label ?? 'solid'}`;
        return self.nameOf?.(rb) ?? 'a part';
      },
      inLiquid: (px, py, pz) => self.n > 0 && self.nearWater(px, py, pz),
      liquidAt: (px, py, pz) => (self.n > 0 ? self.liquidKindAt(px, py, pz) : -1),
      partT(rb) {
        if (!rb) return AIR_T;
        if (self.clumps.byBody.has(rb.handle)) return self.clumps.tempOfBody(rb);
        return self.heat ? self.heat.tempOf(rb) : AIR_T;
      },
      addDrop: (px, py, pz, kind, T, mass) => self.add(px, py, pz, 0, -2, 0, kind, T, T > self.table.kinds[kind].melt ? LIQUID : FROZEN, mass),
      dropMass(kind, T) {
        const k = self.table.kinds[kind];
        return (T > k.melt ? k.liquid : k.solid) * self.vol;
      },
      heatSpeed: () => self.heat?.speed ?? 1,
      chambers: () => self.chambers,
      hasBody: (rb) => self.world.bodies.contains(rb.handle),
      kindOf(id) {
        const i = self.table.subIndex(id);
        return i >= 0 ? i : self.table.mixes.some((m) => m.id === id) ? self.table.kindById(id) : -1;
      },
      heatPart(rb, J) {
        if (self.heat && !self.clumps.byBody.has(rb.handle)) self.heat.addHeat(rb, J);
      },
    };
  }
  /** the gas a kind of drop gives off: what boils out of a mix first, else itself */
  private gasKind(kind: number) {
    const k = this.table.kinds[kind];
    return k.volatile >= 0 ? k.volatile : kind;
  }
  /** the gas alone (no drops left): the parts near it, then its step */
  private gasStep(dt: number) {
    const b = this.gas.bounds();
    if (b) this.gather(b[0], b[1], b[2], b[3], b[4], b[5], dt);
    this.gas.step(dt, this.world.gravity);
  }

  clear() {
    const had = this.n;
    this.n = 0;
    this.spray.clear();
    this.steam.clear();
    this.gas.clear();
    this.fills = [];
    this.groups = [];
    for (const s of this.surfaces.values()) s.update(this.x, null, 0, this.colA, this.gloA);
    if (this.grains) this.grains.count = 0;
    this.pending = [];
    const pieces = this.clumps.clumps.length;
    this.clumps.dispose();
    if (had || pieces) this.log(`water: all ${had} drops${pieces ? ` and ${pieces} solid pieces` : ''} taken away`);
  }

  // ------------------------------------------------------------------------------ each physics step

  /** before the physics step: the drops' push on the parts they touch (water's weight on a cup's
   *  floor, a jet's shove), shared out over the physics steps between two water steps */
  beforeWorld() {
    if (!this.pending.length) return;
    const f = 1 / this.stepsPer;
    for (const q of this.pending) {
      if (!this.world.getRigidBody(q.rb.handle)) continue;
      kickAt(q.rb, { x: q.J[0] * f, y: q.J[1] * f, z: q.J[2] * f }, { x: q.com[0], y: q.com[1], z: q.com[2] });
      kickTwist(q.rb, { x: q.T[0] * f, y: q.T[1] * f, z: q.T[2] * f });
    }
  }

  /** after the physics step: every `stepsPer` steps, the drops move on */
  afterStep() {
    this.time += this.physStep;
    if (++this.stepCount % this.stepsPer) return;
    this.pending = [];
    const dt = this.physStep * this.stepsPer;
    const pieces = this.clumps.clumps.length;
    // (no liquid left: the steam and fumes already in the air still rise and fade, rather than
    // hanging still where they were when the last drop froze or boiled away)
    const gas = this.gas.n > 0 || this.gas.deposits.size > 0;
    if (!this.n && !this.emitters.size && !this.fills.length && !pieces) {
      if (this.steam.n) this.steam.step(dt);
      if (gas) this.gasStep(dt);
      if (gas && this.time - this.stat.lastLog >= 5) this.report();
      return;
    }
    const t0 = performance.now();
    if (this.fills.length) this.fillBlocks();
    if (this.n || this.emitters.size) this.step(dt);
    else {
      if (this.steam.n) this.steam.step(dt); // (all of it solid now: its steam still rises away)
      if (gas) this.gasStep(dt);
    }
    if (pieces) this.clumps.step(dt * (this.heat?.speed ?? 1), this.heat, this.time);
    this.waterSteps++;
    this.stat.ms += performance.now() - t0;
    this.stat.steps++;
    if (this.time - this.stat.lastLog >= 5) this.report();
  }

  private report() {
    const s = this.stat;
    if (s.steps && (this.n || this.clumps.clumps.length)) {
      console.info(`[fluid] t=${this.time.toFixed(1)} s: ${this.n} drops (${Math.round(this.volume)} mL liquid), meeting ${this.obs.length} shapes; ${(s.ms / s.steps).toFixed(2)} ms a water step; fastest ${Math.round(s.maxSpeed)} cm/s; pushed out of parts ${s.pushes} times, pushes given to ${s.kicks} part-steps; surfaces ${this.surfStat.tris} triangles, ${(this.surfStat.ms / Math.max(1, this.surfStat.count)).toFixed(2)} ms each; poured ${s.poured} drops, lost off the bench ${s.lost}`);
      const sp = this.spray.stat;
      if (sp.made || this.spray.n) console.info(`[fluid] spray: ${sp.made} droplets thrown off, ${this.spray.n} in the air now; ${sp.landed} fell back in the water, ${sp.onParts} landed on parts, ${sp.aged} dried up in the air${sp.full ? `, ${sp.full} not made (${this.spray.cap} in the air already)` : ''}`);
      sp.made = 0; sp.landed = 0; sp.onParts = 0; sp.aged = 0; sp.full = 0;
      // what there is: each kind, as what, how much, how hot
      if (this.anyHeat || this.anyMix || this.anySolid || this.table.kinds[this.kind[0]]?.id !== 'water') {
        const sum = this.summary();
        console.info(`[fluid] what there is: ${sum.map((r) => `${r.label} (${r.as}) ${r.grams.toFixed(1)} g at ${Math.round(r.tMin)}${r.tMax - r.tMin >= 1 ? `..${Math.round(r.tMax)}` : ''} C`).join('; ')}`);
      }
      if (s.melted || s.froze || s.boiled || s.mixed || s.dissolved || s.merged || s.split || s.pieces)
        console.info(`[fluid] in the last 5 s: ${s.melted} drops melted, ${s.froze} froze, ${s.boiled} boiled away (${s.boiledG.toFixed(2)} g, ${this.steam.made} steam puffs), ${s.mixed} drops' mixes changed, ${s.dissolved} grains dissolved, ${s.merged} drops ran together, ${s.split} split, ${s.pieces} lumps became solid pieces${s.torn ? `, ${s.torn} frozen lumps pulled out of shape (made again as they were)` : ''}${s.sorted ? `, ${s.sorted} times a lighter liquid rose past a heavier one` : ''}`);
      const cs = this.clumps.stat;
      if (this.clumps.clumps.length || cs.made || cs.meltedOff) console.info(`[fluid] solid pieces: ${this.clumps.describe().join('; ') || 'none'}${cs.meltedOff ? `; ${cs.meltedOff} cells melted off as drops` : ''}${cs.split ? `; ${cs.split} broke off` : ''}${cs.sublimedG ? `; ${cs.sublimedG.toFixed(3)} g turned straight to gas` : ''}`);
      cs.made = 0; cs.meltedOff = 0; cs.split = 0; cs.sublimedG = 0;
      this.steam.made = 0;
    }
    // the gas: how much, where it went, the sealed boxes' pressures
    const gs = this.gas.stat;
    if (this.gas.n || this.gas.deposits.size || gs.made || s.evapG || s.reacted) {
      const g = this.gas.summary();
      console.info(`[gas] t=${this.time.toFixed(1)} s: ${this.gas.n} parcels (${(s.gasMs / Math.max(1, s.steps)).toFixed(2)} ms a water step); ${g.map((r) => `${r.label} (${r.as}) ${r.grams.toFixed(2)} g at ${Math.round(r.T)} C`).join('; ') || 'none left'}; in the last 5 s: ${gs.made} parcels made, ${s.evapG.toFixed(2)} g evaporated, ${gs.condensed} times it condensed on parts, ${gs.dripped} drips, ${gs.reacted} gas reactions, ${s.reacted.toFixed(2)} reaction units in drops, ${gs.gone} spread away in the room${gs.vented ? `, ${gs.vented} let out of a box` : ''}${s.film ? `; ${s.film} drop-touches rode a film of gas (Leidenfrost) on a surface far above its boiling point` : ''}${gs.foamed ? `; foam: ${gs.foamed} cells made, ${gs.popped} burst, at most ${gs.foamMost} at once, its top at ${gs.foamTop.toFixed(1)} cm high` : ''}`);
      if (s.burnedG > 0) console.info(`[fluid] burning: ${s.burnFrom}; ${s.burnedG.toFixed(2)} g burned in the last 5 s, ${s.lit} grains set alight by their neighbours`);
      const sh = this.gas.shut.report();
      if (sh) console.info(`[gas] ${sh}`);
      for (const c of this.chambers) console.info(`[gas] ${c.name}: ${(c.pressure / 1000).toFixed(1)} kPa (${(c.pressure / P0).toFixed(2)} atm), gas at ${Math.round(c.gasT)} C, ${c.sealed ? 'sealed' : 'open'}; in it: ${[...c.grams].map(([l, gr]) => `${l} ${gr.toFixed(2)} g`).join(', ') || 'only air'}`);
      gs.made = 0; gs.condensed = 0; gs.dripped = 0; gs.reacted = 0; gs.gone = 0; gs.vented = 0; gs.foamed = 0; gs.popped = 0; gs.foamMost = 0; gs.foamTop = -Infinity;
    }
    s.evapG = 0; s.reacted = 0; s.gasMs = 0; s.film = 0; s.burnedG = 0; s.lit = 0; s.burnFrom = '';
    this.surfStat.ms = 0; this.surfStat.count = 0;
    s.ms = 0; s.steps = 0; s.pushes = 0; s.lost = 0; s.poured = 0; s.maxSpeed = 0; s.kicks = 0;
    s.melted = 0; s.froze = 0; s.boiled = 0; s.boiledG = 0; s.mixed = 0; s.dissolved = 0; s.merged = 0; s.split = 0; s.pieces = 0; s.torn = 0; s.sorted = 0;
    s.lastLog = this.time;
  }

  /** what there is, by kind and state: grams, mL, coldest and hottest */
  summary() {
    const K = this.table.kinds;
    const by = new Map<string, { label: string; as: string; grams: number; mL: number; tMin: number; tMax: number; n: number }>();
    const as = ['liquid', 'powder', 'freezing'];
    for (let i = 0; i < this.n; i++) {
      const k = K[this.kind[i]], ph = this.phase[i];
      const key = `${k.label}|${ph}`;
      let r = by.get(key);
      if (!r) { r = { label: k.label, as: as[ph], grams: 0, mL: 0, tMin: Infinity, tMax: -Infinity, n: 0 }; by.set(key, r); }
      r.grams += this.m[i]; r.mL += this.m[i] / (ph === POWDER ? k.bulk : ph === FROZEN ? k.solid : k.liquid);
      r.tMin = Math.min(r.tMin, this.T[i]); r.tMax = Math.max(r.tMax, this.T[i]); r.n++;
    }
    // the gas (its volume at the air's pressure), and the dew and frost it left on parts
    for (const g of this.gas.summary()) {
      const k = this.table.kinds.find((x) => x.label === g.label);
      const mL = g.as === 'gas' && k ? ((g.grams / k.molar) * 8.314 * (g.T + 273.15) / P0) * 1e6 : k ? g.grams / (g.as === 'frost' ? k.solid : k.liquid) : 0;
      by.set(`${g.label}|${g.as}`, { label: g.label, as: g.as, grams: g.grams, mL, tMin: g.T, tMax: g.T, n: 0 });
    }
    return [...by.values()].sort((a, b) => b.grams - a.grams);
  }

  // ------------------------------------------------------------------------------ the drop step

  private step(dt: number) {
    const g = this.world.gravity;
    this.drainStep(dt);
    this.emit(dt);
    const n = this.n;
    if (!n) {
      this.spray.clear();
      if (this.steam.n) this.steam.step(dt);
      if (this.gas.n || this.gas.deposits.size) this.gasStep(dt);
      return;
    }
    const x = this.x, v = this.v, p = this.p, vPre = this.vPre;
    const K = this.table.kinds;
    // what's there (decides which of the passes below are needed)
    let solid = false, heat = !!this.heat && (this.heat.zones.length > 0 || this.clumps.clumps.length > 0), k0 = this.kind[0], mix = false;
    for (let i = 0; i < n; i++) {
      if (this.phase[i] !== LIQUID) solid = true;
      if (this.kind[i] !== k0) mix = true;
      if (!heat && Math.abs(this.T[i] - AIR_T) > 0.5) heat = true;
    }
    if (!heat && this.heat) heat = this.heatTouching();
    // (something that evaporates at room temperature: strong ammonia, dry ice, liquid nitrogen)
    if (!heat) heat = this.anyVolatile();
    this.anySolid = solid; this.anyMix = mix; this.anyHeat = heat || this.anyHeat;
    // 1. fall (and warm liquid rises: it is a little lighter than the liquid round it), and where each
    //    drop would go
    let lox = Infinity, loy = Infinity, loz = Infinity, hix = -Infinity, hiy = -Infinity, hiz = -Infinity;
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      let gx = g.x, gy = g.y, gz = g.z;
      if (heat && this.phase[i] === LIQUID) {
        const b = Math.max(0.8, Math.min(1.2, 1 - K[this.kind[i]].expansion * (this.T[i] - this.tAvg[i])));
        gx *= b; gy *= b; gz *= b;
      }
      // (two liquids: where they meet, the lighter is pushed up and the heavier down, by how much
      //  lighter or heavier it is than the liquid round it (Archimedes). The spacing the drops keep
      //  holds them up all alike, so without this oil put under water took minutes to come up.
      //  Half to each side of the meeting: the two halves add up to the real push.)
      if (mix && this.phase[i] === LIQUID) {
        const ri = K[this.kind[i]].liquid;
        let rs = 0, rn = 0;
        const nci = Math.min(this.nc[i], MAXN);
        for (let k = 0; k < nci; k++) {
          const j = this.nb[i * MAXN + k];
          if (j >= n || this.phase[j] !== LIQUID) continue;
          rs += K[this.kind[j]].liquid; rn++;
        }
        if (rn) {
          const b = Math.max(-1, Math.min(2, 1 - (ARCHIMEDES * (rs / rn - ri)) / ri));
          gx *= b; gy *= b; gz *= b;
        }
      }
      v[i3] += gx * dt; v[i3 + 1] += gy * dt; v[i3 + 2] += gz * dt;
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
    // (and near the gas)
    const gb = this.gas.bounds();
    if (gb) {
      lox = Math.min(lox, gb[0]); loy = Math.min(loy, gb[1]); loz = Math.min(loz, gb[2]);
      hix = Math.max(hix, gb[3]); hiy = Math.max(hiy, gb[4]); hiz = Math.max(hiz, gb[5]);
    }
    // 2. the parts near the drops, and which of them each drop might meet
    this.gather(lox, loy, loz, hix, hiy, hiz, dt);
    // the surfaces each drop might meet this step, seen from where it is now (so a drop can't slip
    // through a thin wall: the wall's side it is on is the side it stays on)
    for (let i = 0; i < n; i++) this.contactPlanes(i);
    // 3. its neighbours
    this.neighbours();
    // 4. keep the liquid drops' spacing, grains resting on each other, frozen lumps rigid, and all of
    //    them out of the parts
    this.frBody = 1 - Math.pow(1 - FRICTION, 1 / this.iters);
    this.frLone = 1 - Math.pow(1 - 0.85, 1 / this.iters);
    if (solid && this.groupsDirty && this.time - this.groupsAt >= 0.05) this.makeGroups();
    for (let it = 0; it < this.iters; it++) {
      this.solveDensity(dt);
      if (solid) {
        this.solveGrains();
        this.shapeMatch();
      }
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
      const sp2 = v[i3] * v[i3] + v[i3 + 1] * v[i3 + 1] + v[i3 + 2] * v[i3 + 2];
      // (a grain barely moving is at rest: a heap stays a heap instead of slowly creeping)
      if (this.phase[i] === POWDER && sp2 < 2.5 * 2.5 * this.size) { v[i3] = 0; v[i3 + 1] = 0; v[i3 + 2] = 0; }
      maxSp = Math.max(maxSp, Math.sqrt(sp2));
    }
    this.stat.maxSpeed = maxSp;
    // spray: a drop of water (or oil...) at the surface (not deep in it: fewer neighbours than a full
    // set) stopped or turned hard throws droplets off; then the droplets in the air fly on
    const spray = this.spray;
    for (let i = 0; i < n; i++) {
      if (this.nc[i] >= 26 || this.phase[i] !== LIQUID) continue;
      const lk = K[this.kind[i]].look;
      if (lk === 'metal' || lk === 'glass' || lk === 'honey') continue;
      const i3 = i * 3;
      spray.fromImpact(x[i3], x[i3 + 1], x[i3 + 2], this.rad, vPre[i3], vPre[i3 + 1], vPre[i3 + 2], v[i3], v[i3 + 1], v[i3 + 2]);
    }
    if (spray.n) spray.step(dt, g, Math.max(0.1, 0.4 * this.size), this.nearWater, this.inPart);
    this.viscosity(heat);
    // 6. heat: between drops, with the parts and pieces they touch, with the air; then melting,
    //    freezing, boiling
    const sp = this.heat?.speed ?? 1;
    if (heat) this.heatStep(dt, dt * sp);
    // 6b. what burns (black powder): hot enough, it goes up as hot gas and smoke, lighting its neighbours
    if (this.table.reactions.some((r) => r.where === 'burn')) this.burnStep(dt);
    // 6c. a gas on what it touches (steam on white copper sulfate, carbon dioxide in limewater)
    if (this.touchList().length && this.stepCount % (this.stepsPer * 4) === 0) this.touchReact(dt * 4 * sp);
    // 7. mixing: drops of one group running together, grains dissolving (every few steps: slow anyway)
    if ((mix || solid || this.mayReact()) && this.stepCount % (this.stepsPer * 4) === 0) this.mixStep(dt * 4 * sp);
    // 8. two liquids, the lighter under the heavier: they change places (oil comes up through water)
    if (mix && this.stepCount % (this.stepsPer * 2) === 0) this.sortLayers(dt * 2, heat);
    if (this.steam.n || heat) this.steam.step(dt);
    for (let i = this.n - 1; i >= 0; i--) {
      const y = x[i * 3 + 1];
      if (y < -60 || Math.abs(x[i * 3]) > 3000 || Math.abs(x[i * 3 + 2]) > 3000 || !isFinite(y)) {
        this.kill[i] = 1;
        this.stat.lost++;
      }
    }
    // 8. frozen lumps that have frozen right through become solid pieces
    if (solid && this.stepCount % (this.stepsPer * 6) === 0) this.lumpsToPieces();
    this.compact();
    // 9. the gas: drifts, condenses, reacts, fills the sealed boxes
    if (this.gas.n || this.gas.deposits.size) {
      const tg = performance.now();
      this.gas.step(dt, g);
      this.stat.gasMs += performance.now() - tg;
    }
    // 9. the pushes the parts got, to give them over the next physics steps
    for (const b of this.bodies) {
      if (!b.free) continue;
      if (b.J[0] === 0 && b.J[1] === 0 && b.J[2] === 0 && b.T[0] === 0 && b.T[1] === 0 && b.T[2] === 0) continue;
      this.pending.push({ rb: b.rb, J: b.J, T: b.T, com: b.com });
      this.stat.kicks++;
    }
  }

  /** is any part the drops touch warmer or colder than the room? */
  private heatTouching() {
    for (const b of this.bodies) if (Math.abs(this.heat!.tempOf(b.rb) - AIR_T) > 0.5) return true;
    return false;
  }

  /** drops marked to go: gone, the last ones taking their places */
  private compact() {
    for (let i = this.n - 1; i >= 0; i--) if (this.kill[i]) { this.kill[i] = 0; this.removeAt(i); }
  }

  private removeAt(i: number) {
    const last = this.n - 1;
    // (out of its frozen lump's list first: the lump holds the drops it lists together)
    const gi = this.grp[i];
    if (gi >= 0) {
      this.groupsDirty = true;
      const mm = this.groups[gi]?.members;
      if (mm) { const at = mm.indexOf(i); if (at >= 0) mm.splice(at, 1); }
    }
    if (i !== last) {
      const E = this.table.count;
      for (let c = 0; c < 3; c++) {
        this.x[i * 3 + c] = this.x[last * 3 + c];
        this.v[i * 3 + c] = this.v[last * 3 + c];
        this.p[i * 3 + c] = this.p[last * 3 + c];
        this.rest[i * 3 + c] = this.rest[last * 3 + c];
      }
      this.kind[i] = this.kind[last]; this.phase[i] = this.phase[last]; this.T[i] = this.T[last]; this.fm[i] = this.fm[last];
      this.bo[i] = this.bo[last]; this.m[i] = this.m[last]; this.uid[i] = this.uid[last]; this.tAvg[i] = this.tAvg[last];
      this.grp[i] = this.grp[last]; this.kill[i] = this.kill[last]; this.changed[i] = this.changed[last];
      this.comp.copyWithin(i * E, last * E, last * E + E);
      // (its frozen lump's list: the last drop is now here)
      const g = this.grp[i];
      if (g >= 0 && this.groups[g]) {
        const mm = this.groups[g].members, at = mm.indexOf(last);
        if (at >= 0) mm[at] = i;
      }
    }
    this.kill[last] = 0;
    this.grp[last] = -1;
    this.n--;
  }

  /** A new drop: of kind `kind`, at temperature T, as `phase`; mass (default: the kind's at that
   *  phase filling a drop's space) and mix (default: the kind's). Its melted / boiled share follows
   *  its phase. False: no room. */
  private add(px: number, py: number, pz: number, vx: number, vy: number, vz: number, kind = 0, T = AIR_T, phase = LIQUID, mass?: number, comp?: Float32Array) {
    if (this.n >= this.cap) {
      if (!this.stat.capTold) {
        this.stat.capTold = true;
        this.log(`water: the most drops at once (${this.cap}) are there; no more until some are taken away (Water menu: more drops, or bigger ones)`, 'warn');
      }
      return false;
    }
    const i = this.n, i3 = i * 3, E = this.table.count;
    const K = this.table.kinds[kind];
    this.x[i3] = px; this.x[i3 + 1] = py; this.x[i3 + 2] = pz;
    this.v[i3] = vx; this.v[i3 + 1] = vy; this.v[i3 + 2] = vz;
    this.p[i3] = px; this.p[i3 + 1] = py; this.p[i3 + 2] = pz;
    this.kind[i] = kind; this.phase[i] = phase;
    this.T[i] = T; this.tAvg[i] = T;
    this.fm[i] = phase === LIQUID ? 1 : 0;
    this.bo[i] = 0;
    // (a liquid can't be hotter than it boils, nor a solid hotter than it melts)
    if (phase === LIQUID) this.T[i] = Math.min(T, K.boil);
    else this.T[i] = Math.min(T, K.melt, K.boil);
    this.m[i] = mass ?? (phase === POWDER ? K.bulk : phase === FROZEN ? K.solid : K.liquid) * this.vol;
    if (comp) this.comp.set(comp.subarray(0, E), i * E);
    else this.comp.set(K.comp.subarray(0, E), i * E);
    this.uid[i] = this.nextUid++;
    this.grp[i] = -1;
    this.nc[i] = 0;
    this.plC[i] = 0;
    this.kill[i] = 0;
    this.changed[i] = 0;
    this.n++;
    if (phase === FROZEN) this.groupsDirty = true;
    return true;
  }

  /** a cell of a solid piece that melted: a drop of liquid where it was */
  private spawnFrom(x: number, y: number, z: number, vx: number, vy: number, vz: number, kind: number, T: number, m: number, comp: Float32Array) {
    return this.add(x, y, z, vx, vy, vz, kind, T, LIQUID, m, comp);
  }

  /** what a material id is as it comes at temperature T: its kind, and liquid or powder */
  private asMade(material: string | undefined, T: number, form: 'auto' | 'piece' | 'powder') {
    const kind = this.table.kindById(material ?? 'water');
    const K = this.table.kinds[kind];
    // (dry ice is never a liquid here: it turns straight to gas)
    const liquid = T > K.melt && K.boil > K.melt;
    return { kind, K, phase: liquid ? LIQUID : form === 'piece' ? -1 : POWDER, T: liquid ? Math.min(T, K.boil) : Math.min(T, K.melt, K.boil) };
  }

  /** the streams: the pouring hand, and parts' nozzles and pump outlets. Each comes out of a disc
   *  facing its way, as many drops a second as its rate makes */
  private emit(dt: number) {
    if (!this.emitters.size) return;
    const d = this.size;
    const golden = Math.PI * (3 - Math.sqrt(5));
    const u = new THREE.Vector3(), w = new THREE.Vector3();
    for (const [key, e] of this.emitters) {
      const made = e.what ? this.asMade(e.what.material, e.what.temp, e.what.form === 'powder' ? 'powder' : 'auto') : null;
      e.acc += e.rate * dt;
      let count = Math.floor(e.acc / this.vol);
      if (e.queue) count = Math.min(count, e.queue.length);
      if (!count) { if (e.queue && !e.queue.length) e.acc = Math.min(e.acc, this.vol); this.noteFlow(key, 0, dt); continue; }
      e.acc -= count * this.vol;
      // (the stream's width: what the rate needs at that speed, but at least a drop or two across)
      const Rs = Math.max(0.75 * d, e.r, Math.sqrt(e.rate / (Math.PI * e.speed)));
      const D = e.dir;
      u.set(Math.abs(D.y) < 0.9 ? 0 : 1, Math.abs(D.y) < 0.9 ? 1 : 0, 0).cross(D).normalize();
      w.crossVectors(D, u);
      let out = 0;
      for (let k = 0; k < count; k++) {
        const sq = e.seq++;
        const a = sq * golden;
        const r = Rs * Math.sqrt(((sq * 0.618034) % 1) * 0.9 + 0.05);
        const along = ((sq * 0.7548777) % 1) * e.speed * dt;
        const ox = u.x * r * Math.cos(a) + w.x * r * Math.sin(a) + D.x * along;
        const oy = u.y * r * Math.cos(a) + w.y * r * Math.sin(a) + D.y * along;
        const oz = u.z * r * Math.cos(a) + w.z * r * Math.sin(a) + D.z * along;
        let ok: boolean;
        if (made) ok = this.add(e.at.x + ox, e.at.y + oy, e.at.z + oz, D.x * e.speed, D.y * e.speed, D.z * e.speed, made.kind, made.T, made.phase < 0 ? POWDER : made.phase);
        else {
          const c = e.queue!.shift()!;
          ok = this.add(e.at.x + ox, e.at.y + oy, e.at.z + oz, D.x * e.speed, D.y * e.speed, D.z * e.speed, c.kind, c.T, c.phase, c.m, c.comp);
        }
        if (!ok) break;
        out++;
        this.stat.poured++;
      }
      this.noteFlow(key, out * this.vol, dt);
    }
  }

  /** the blocks placed before the run: drops (or grains) on a grid filling each (not where a part is),
   *  or one solid piece of cells on that grid */
  private fillBlocks() {
    const blocks = this.fills;
    this.fills = [];
    const d = this.size;
    for (const b of blocks) {
      const what = this.asMade(b.material, b.temp ?? AIR_T, b.form ?? 'auto');
      const pts: THREE.Vector3[] = [], local: THREE.Vector3[] = [];
      const nx = Math.max(1, Math.floor(b.w / d)), ny = Math.max(1, Math.floor(b.h / d)), nz = Math.max(1, Math.floor(b.d / d));
      for (let i = 0; i < nx; i++)
        for (let j = 0; j < ny; j++)
          for (let k = 0; k < nz; k++) {
            const lx = (i - (nx - 1) / 2) * d, ly = (j + 0.5) * d, lz = (k - (nz - 1) / 2) * d;
            if (b.round && Math.hypot(lx, lz) > b.w / 2 - d / 2 + 1e-6) continue;
            local.push(new THREE.Vector3(lx, ly, lz));
            pts.push(new THREE.Vector3(lx, ly, lz).applyMatrix4(b.matrix));
          }
      if (!pts.length) continue;
      const lo = pts[0].clone(), hi = pts[0].clone();
      for (const q of pts) { lo.min(q); hi.max(q); }
      this.gather(lo.x, lo.y, lo.z, hi.x, hi.y, hi.z, 0);
      let added = 0, inside = 0;
      const cells: CellIn[] = [];
      for (let q = 0; q < pts.length; q++) {
        const w = pts[q];
        const cs = this.grid.get(this.cellKey(w.x, w.y, w.z));
        let blocked = false;
        const test = (list: number[] | undefined | null) => {
          if (!list) return;
          for (const oi of list) if (!blocked && this.sdf(this.obs[oi], w.x, w.y, w.z) < this.rad * 0.8) blocked = true;
        };
        test(cs);
        test(this.global);
        if (blocked) { inside++; continue; }
        if (what.phase < 0) {
          cells.push({ x: local[q].x, y: local[q].y, z: local[q].z, kind: what.kind, T: what.T, m: what.K.solid * this.vol, comp: what.K.comp });
          added++;
          continue;
        }
        if (!this.add(w.x, w.y, w.z, 0, 0, 0, what.kind, what.T, what.phase)) break;
        added++;
      }
      const label = what.K.label.toLowerCase();
      if (what.phase < 0) {
        const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scl = new THREE.Vector3();
        b.matrix.decompose(pos, quat, scl);
        const c = this.clumps.make(cells, pos, quat, null, b.name);
        this.log(`water: "${b.name}" is a solid piece of ${label}: ${added} cells, ${c ? c.mass.toFixed(1) : 0} g, at ${Math.round(what.T)} C (melts at ${Math.round(what.K.melt)} C)${inside ? `; ${inside} cells left out where parts are` : ''}`);
      } else {
        const as = what.phase === LIQUID ? 'liquid' : 'powder';
        this.log(`water: "${b.name}" filled with ${added} ${what.phase === LIQUID ? 'drops' : 'grains'} of ${label} (${as}, ${Math.round(what.T)} C, ${(added * (what.phase === LIQUID ? what.K.liquid : what.K.bulk) * this.vol).toFixed(1)} g, drops ${d} cm)${inside ? `; ${inside} left out where parts are` : ''}`);
      }
    }
  }

  // ------------------------------------------------------------------------------ parts it meets

  private cellKey(x: number, y: number, z: number) {
    const s = this.gridSize;
    return ((Math.floor(x / s) & 1023) << 20) | ((Math.floor(y / s) & 1023) << 10) | (Math.floor(z / s) & 1023);
  }

  /** every collider near the drops this step: where it is, how it moves, and the grid of which is where */
  private gather(lox: number, loy: number, loz: number, hix: number, hiy: number, hiz: number, dt: number) {
    const m = this.h + this.rad + 1;
    lox -= m; loy -= m; loz -= m; hix += m; hiy += m; hiz += m;
    this.obs = [];
    this.global = [];
    this.bodies = [];
    this.bodyIdx.clear();
    this.grid.clear();
    this.collectInto(lox, loy, loz, hix, hiy, hiz, this.gridSize, this.obs, this.global, this.grid, (rb) => {
      let bi = this.bodyIdx.get(rb.handle) ?? -1;
      if (bi < 0) {
        const lv = rb.linvel(), av = rb.angvel(), c = rb.worldCom();
        bi = this.bodies.length;
        this.bodies.push({ rb, free: rb.isDynamic(), v: [lv.x, lv.y, lv.z], w: [av.x, av.y, av.z], com: [c.x, c.y, c.z], J: [0, 0, 0], T: [0, 0, 0] });
        this.bodyIdx.set(rb.handle, bi);
      }
      return bi;
    });
    void dt;
  }
  /** the colliders in a world box, into a list and a grid of cells `s` across (one too big for the
   *  grid goes in `global`, met everywhere); `bodyOf` numbers each one's body */
  private collectInto(lox: number, loy: number, loz: number, hix: number, hiy: number, hiz: number, s: number, obs: Obstacle[], global: number[], grid: Map<number, number[]>, bodyOf: (rb: RigidBody) => number) {
    const R = this.R;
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
      const bi = rb ? bodyOf(rb) : -1;
      const oi = obs.length;
      obs.push({ col, kind: sh.kind, a: sh.a, b: sh.b, c: sh.c, t, m: mm, body: bi, rb: rb ?? null, lo, hi });
      // into the grid (only over the box asked about; a huge one, like the bench top, is met everywhere)
      const x0 = Math.floor(Math.max(lo[0], lox) / s), x1 = Math.floor(Math.min(hi[0], hix) / s);
      const y0 = Math.floor(Math.max(lo[1], loy) / s), y1 = Math.floor(Math.min(hi[1], hiy) / s);
      const z0 = Math.floor(Math.max(lo[2], loz) / s), z1 = Math.floor(Math.min(hi[2], hiz) / s);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > 4096) {
        global.push(oi);
        continue;
      }
      for (let ix = x0; ix <= x1; ix++)
        for (let iy = y0; iy <= y1; iy++)
          for (let iz = z0; iz <= z1; iz++) {
            const k = ((ix & 1023) << 20) | ((iy & 1023) << 10) | (iz & 1023);
            const l = grid.get(k);
            if (l) l.push(oi);
            else grid.set(k, [oi]);
          }
    }
  }
  /** the parts round the gas, for finding what it is shut in (wider than the drops' own) */
  private sobs: Obstacle[] = [];
  private sglobal: number[] = [];
  private sgrid = new Map<number, number[]>();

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
    const ph = this.phase[i];
    // (grains and frozen lumps hold by friction: static up to their friction, sliding past it)
    const mu = ph === LIQUID ? 0 : ph === POWDER ? this.table.kinds[this.kind[i]].friction : 0.5;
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
        if (mu > 0) {
          const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
          const f = tl < mu * push ? 1 : (mu * 0.8 * push) / Math.max(1e-12, tl);
          mx -= f * tx; my -= f * ty; mz -= f * tz;
        } else {
          // (a lone droplet sticks where it lands, as a real one does)
          // (shared over the solver's passes: whichever pass it touches in, it loses that much a step)
          const fr = this.nc[i] < 6 ? this.frLone : this.frBody;
          mx -= fr * tx; my -= fr * ty; mz -= fr * tz;
        }
      }
      p[i3] += mx; p[i3 + 1] += my; p[i3 + 2] += mz;
      this.stat.pushes++;
      if (b && b.free) {
        const kf = -this.m[i] / dt;
        const jx = kf * mx, jy = kf * my, jz = kf * mz;
        b.J[0] += jx; b.J[1] += jy; b.J[2] += jz;
        const rx = px - b.com[0], ry = py - b.com[1], rz = pz - b.com[2];
        b.T[0] += ry * jz - rz * jy;
        b.T[1] += rz * jx - rx * jz;
        b.T[2] += rx * jy - ry * jx;
      }
    }
  }

  // ------------------------------------------------------------------------------ the drops themselves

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

  /** is there a liquid drop within a drop's spacing of this point? (a spray droplet falling back in:
   *  by the neighbour table of this water step) */
  private nearWater = (px: number, py: number, pz: number) => {
    const inv = 1 / this.h, mask = (1 << this.tableBits) - 1, x = this.x, r2 = this.size * this.size;
    const ix = Math.floor(px * inv), iy = Math.floor(py * inv), iz = Math.floor(pz * inv);
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let c = -1; c <= 1; c++) {
          const cell = ((((ix + a) * 73856093) ^ ((iy + b) * 19349663) ^ ((iz + c) * 83492791)) >>> 0) & mask;
          for (let k = this.cellStart[cell]; k < this.cellStart[cell + 1]; k++) {
            const j = this.sorted[k];
            if (j >= this.n) continue;
            const j3 = j * 3;
            const dx = px - x[j3], dy = py - x[j3 + 1], dz = pz - x[j3 + 2];
            if (dx * dx + dy * dy + dz * dz < r2) return true;
          }
        }
    return false;
  };

  /** the kind of the liquid drop nearest this point, within a drop's spacing (-1: none): what a
   *  bubble rising out of it carries off as foam */
  private liquidKindAt(px: number, py: number, pz: number) {
    const inv = 1 / this.h, mask = (1 << this.tableBits) - 1, x = this.x, r2 = this.size * this.size;
    const ix = Math.floor(px * inv), iy = Math.floor(py * inv), iz = Math.floor(pz * inv);
    let best = -1, bd = r2;
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let c = -1; c <= 1; c++) {
          const cell = ((((ix + a) * 73856093) ^ ((iy + b) * 19349663) ^ ((iz + c) * 83492791)) >>> 0) & mask;
          for (let k = this.cellStart[cell]; k < this.cellStart[cell + 1]; k++) {
            const j = this.sorted[k];
            if (j >= this.n || this.phase[j] !== LIQUID) continue;
            const j3 = j * 3;
            const dx = px - x[j3], dy = py - x[j3 + 1], dz = pz - x[j3 + 2], d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < bd) { bd = d2; best = this.kind[j]; }
          }
        }
    return best;
  }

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

  /** every liquid drop's crowding, and the nudges that put it right (each drop and its neighbours
   *  share; a heavy one moves less than a light one: what makes oil float and mercury sink); grains
   *  and frozen drops count in a liquid's crowding and are pushed by it, but keep no spacing of their own */
  private solveDensity(dt: number) {
    const n = this.n, p = this.p, h = this.h, h2 = this.h2, K6 = this.K6, KS = this.KS, inv0 = 1 / this.rho0;
    const W0 = K6 * h2 * h2 * h2;
    const nb = this.nb, gw = this.gw, lam = this.lam, dp = this.dp, phase = this.phase, mass = this.m;
    const K = this.table.kinds;
    for (let i = 0; i < n; i++) {
      const i3 = i * 3, base = i * MAXN, cnt = this.nc[i];
      const liquid = phase[i] === LIQUID;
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
      if (!liquid) { lam[i] = 0; this.bg[i3] = 0; this.bg[i3 + 1] = 0; this.bg[i3 + 2] = 0; continue; }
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
      // (a drop with too few neighbours is pulled in a little: a liquid holds together, a spill stays a
      //  puddle and a stream a stream; its cohesion is how far below its density that pull starts:
      //  mercury and molten metal bead up more than water)
      // (only in a body of liquid: a thin stream pulled together like that beads up far more than a
      //  real one does)
      const coh = K[this.kind[i]].cohesion * (this.cohesion / 0.04);
      const C = Math.max(rho * inv0 - 1, cnt >= 12 ? -coh : 0);
      lam[i] = C !== 0 ? -C / (s2 + gx * gx + gy * gy + gz * gz + this.eps) : 0;
    }
    // the nudges: from its neighbours (each drop and its neighbour share, by their masses) and from
    // the walls (the drop takes all of that, and the wall gets the push the other way: water's weight
    // on a floor) (never more than a third of a drop at once: a tight squeeze opens up over a few steps)
    const lim = this.size / 3;
    for (let i = 0; i < n; i++) {
      const base = i * MAXN, cnt = this.nc[i], li = lam[i], mi = mass[i];
      if (li === 0) {
        let any = false;
        for (let k = 0; k < cnt && !any; k++) if (lam[nb[base + k]] !== 0) any = true;
        if (!any) { dp[i * 3] = 0; dp[i * 3 + 1] = 0; dp[i * 3 + 2] = 0; continue; }
      }
      let ax = li * this.bg[i * 3], ay = li * this.bg[i * 3 + 1], az = li * this.bg[i * 3 + 2];
      for (let k = 0; k < cnt; k++) {
        const j = nb[base + k];
        const s = li + lam[j];
        if (s === 0) continue;
        // (shared by mass: the heavier of the two moves less; equal drops share it evenly)
        const mj = mass[j], wgt = (2 * mj) / (mi + mj);
        const g3 = (base + k) * 3;
        ax += s * wgt * gw[g3]; ay += s * wgt * gw[g3 + 1]; az += s * wgt * gw[g3 + 2];
      }
      // (the gradient points from a drop towards its neighbour and lambda is negative where it's
      //  crowded: the nudge is away from its neighbours)
      const l = Math.sqrt(ax * ax + ay * ay + az * az);
      const f = l > lim ? lim / l : 1;
      dp[i * 3] = ax * f; dp[i * 3 + 1] = ay * f; dp[i * 3 + 2] = az * f;
      const pc = this.plC[i];
      if (pc && li !== 0) {
        const kf = -mi / dt;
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

  /** grains (and frozen drops of different lumps) resting on each other: two closer than a drop's
   *  spacing are pushed apart (the lighter more), and the push holds them by friction: still up to
   *  their friction (a heap stands), sliding past it (a steeper heap slumps) */
  private solveGrains() {
    const n = this.n, p = this.p, x = this.x, nb = this.nb, phase = this.phase, mass = this.m, gdp = this.gdp, gc = this.gcnt;
    const K = this.table.kinds, d = this.size, d2 = d * d;
    gdp.fill(0, 0, n * 3);
    gc.fill(0, 0, n);
    for (let i = 0; i < n; i++) {
      if (phase[i] === LIQUID) continue;
      const i3 = i * 3, base = i * MAXN, cnt = this.nc[i];
      const wi = 1 / mass[i], gi = this.grp[i];
      const mui = phase[i] === POWDER ? K[this.kind[i]].friction : 0.5;
      for (let k = 0; k < cnt; k++) {
        const j = nb[base + k];
        if (j <= i || phase[j] === LIQUID) continue;
        // (two drops of one frozen lump: held by the lump instead)
        if (gi >= 0 && gi === this.grp[j]) continue;
        const j3 = j * 3;
        const dx = p[i3] - p[j3], dy = p[i3 + 1] - p[j3 + 1], dz = p[i3 + 2] - p[j3 + 2];
        const r2 = dx * dx + dy * dy + dz * dz;
        if (r2 >= d2 || r2 < 1e-12) continue;
        const r = Math.sqrt(r2), pen = d - r;
        const nx = dx / r, ny = dy / r, nz = dz / r;
        const wj = 1 / mass[j], si = wi / (wi + wj), sj = wj / (wi + wj);
        let cx = nx * pen, cy = ny * pen, cz = nz * pen;
        // friction: how they slid past each other this step, across the push
        const rx = (p[i3] - x[i3]) - (p[j3] - x[j3]), ry = (p[i3 + 1] - x[i3 + 1]) - (p[j3 + 1] - x[j3 + 1]), rz = (p[i3 + 2] - x[i3 + 2]) - (p[j3 + 2] - x[j3 + 2]);
        const rn = rx * nx + ry * ny + rz * nz;
        const tx = rx - rn * nx, ty = ry - rn * ny, tz = rz - rn * nz;
        const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
        if (tl > 1e-12) {
          const mu = 0.5 * (mui + (phase[j] === POWDER ? K[this.kind[j]].friction : 0.5));
          const f = tl < mu * pen ? 1 : (mu * 0.8 * pen) / tl;
          cx -= f * tx; cy -= f * ty; cz -= f * tz;
        }
        gdp[i3] += cx * si; gdp[i3 + 1] += cy * si; gdp[i3 + 2] += cz * si;
        gdp[j3] -= cx * sj; gdp[j3 + 1] -= cy * sj; gdp[j3 + 2] -= cz * sj;
        gc[i]++; gc[j]++;
      }
    }
    // (each drop's pushes averaged, a little over-relaxed: steady heaps without jitter)
    for (let i = 0; i < n; i++) {
      if (!gc[i]) continue;
      const f = 1.5 / Math.max(1, gc[i]);
      p[i * 3] += gdp[i * 3] * f; p[i * 3 + 1] += gdp[i * 3 + 1] * f; p[i * 3 + 2] += gdp[i * 3 + 2] * f;
    }
  }

  /** the frozen drops: which hang together (each lump keeps its members' places from when it formed) */
  private makeGroups() {
    this.groupsDirty = false;
    this.groupsAt = this.time;
    const n = this.n, nb = this.nb, phase = this.phase, x = this.x, K = this.table.kinds;
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (a: number): number => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
    const r2 = (1.3 * this.size) ** 2;
    for (let i = 0; i < n; i++) {
      if (phase[i] !== FROZEN) continue;
      const gi = K[this.kind[i]].group;
      for (let k = 0; k < this.nc[i]; k++) {
        const j = nb[i * MAXN + k];
        if (j >= n || phase[j] !== FROZEN || K[this.kind[j]].group !== gi) continue;
        const dx = x[i * 3] - x[j * 3], dy = x[i * 3 + 1] - x[j * 3 + 1], dz = x[i * 3 + 2] - x[j * 3 + 2];
        if (dx * dx + dy * dy + dz * dz < r2) parent[find(i)] = find(j);
      }
    }
    const byRoot = new Map<number, number[]>();
    for (let i = 0; i < n; i++) {
      if (phase[i] !== FROZEN) { this.grp[i] = -1; continue; }
      const r = find(i);
      const l = byRoot.get(r);
      if (l) l.push(i); else byRoot.set(r, [i]);
    }
    const old = new Map<number, FrozenGroup>();
    for (const g of this.groups) old.set(g.sig, g);
    const groups: FrozenGroup[] = [];
    for (const members of byRoot.values()) {
      // (who is in it, whatever order: the same members, the same lump)
      let sig = members.length * 2654435761;
      for (const i of members) sig = (sig + Math.imul(this.uid[i], 2246822519)) | 0;
      const was = old.get(sig);
      const gi = groups.length;
      for (const i of members) this.grp[i] = gi;
      if (was && was.members.length === members.length && !was.torn) {
        groups.push({ members, q: was.q, since: was.since, sig });
        continue;
      }
      // a new lump (or one that gained or lost drops): its shape as it is now, unturned
      let cx = 0, cy = 0, cz = 0, M = 0;
      for (const i of members) { const w = this.m[i]; cx += x[i * 3] * w; cy += x[i * 3 + 1] * w; cz += x[i * 3 + 2] * w; M += w; }
      cx /= M; cy /= M; cz /= M;
      for (const i of members) { this.rest[i * 3] = x[i * 3] - cx; this.rest[i * 3 + 1] = x[i * 3 + 1] - cy; this.rest[i * 3 + 2] = x[i * 3 + 2] - cz; }
      groups.push({ members, q: [0, 0, 0, 1], since: this.time, sig });
    }
    this.groups = groups;
  }

  /** each frozen lump moved as one rigid thing: its drops put where its best fit turn and middle say
   *  (Mueller et al. 2005, the turn found as in Mueller et al. 2016) */
  private shapeMatch() {
    const p = this.p, rest = this.rest, m = this.m;
    for (const g of this.groups) {
      // (a drop of it that has melted again goes its own way until the lumps are made again)
      const mem = g.members.filter((i) => i < this.n && this.phase[i] === FROZEN);
      if (mem.length !== g.members.length) this.groupsDirty = true;
      if (mem.length < 2) continue;
      let cx = 0, cy = 0, cz = 0, M = 0;
      for (const i of mem) { const w = m[i]; cx += p[i * 3] * w; cy += p[i * 3 + 1] * w; cz += p[i * 3 + 2] * w; M += w; }
      cx /= M; cy /= M; cz /= M;
      // (its shape's middle from the drops still frozen: when some of a lump melted, the rest kept
      //  fitting round the old middle, off by the same amount every step, and the lump shot away)
      let ox0 = 0, oy0 = 0, oz0 = 0;
      for (const i of mem) { const w = m[i]; ox0 += rest[i * 3] * w; oy0 += rest[i * 3 + 1] * w; oz0 += rest[i * 3 + 2] * w; }
      ox0 /= M; oy0 /= M; oz0 /= M;
      // A = sum m (p - c) rest^T
      let a00 = 0, a01 = 0, a02 = 0, a10 = 0, a11 = 0, a12 = 0, a20 = 0, a21 = 0, a22 = 0;
      for (const i of mem) {
        const w = m[i], px = (p[i * 3] - cx) * w, py = (p[i * 3 + 1] - cy) * w, pz = (p[i * 3 + 2] - cz) * w;
        const rx = rest[i * 3] - ox0, ry = rest[i * 3 + 1] - oy0, rz = rest[i * 3 + 2] - oz0;
        a00 += px * rx; a01 += px * ry; a02 += px * rz;
        a10 += py * rx; a11 += py * ry; a12 += py * rz;
        a20 += pz * rx; a21 += pz * ry; a22 += pz * rz;
      }
      const q = g.q;
      for (let it = 0; it < 6; it++) {
        // R from q
        const [qx, qy, qz, qw] = q;
        const r00 = 1 - 2 * (qy * qy + qz * qz), r01 = 2 * (qx * qy - qz * qw), r02 = 2 * (qx * qz + qy * qw);
        const r10 = 2 * (qx * qy + qz * qw), r11 = 1 - 2 * (qx * qx + qz * qz), r12 = 2 * (qy * qz - qx * qw);
        const r20 = 2 * (qx * qz - qy * qw), r21 = 2 * (qy * qz + qx * qw), r22 = 1 - 2 * (qx * qx + qy * qy);
        // omega = sum_k (R col k) x (A col k) / (|sum_k R col k . A col k| + eps)
        const wx = (r10 * a20 - r20 * a10) + (r11 * a21 - r21 * a11) + (r12 * a22 - r22 * a12);
        const wy = (r20 * a00 - r00 * a20) + (r21 * a01 - r01 * a21) + (r22 * a02 - r02 * a22);
        const wz = (r00 * a10 - r10 * a00) + (r01 * a11 - r11 * a01) + (r02 * a12 - r12 * a02);
        const den = Math.abs(r00 * a00 + r10 * a10 + r20 * a20 + r01 * a01 + r11 * a11 + r21 * a21 + r02 * a02 + r12 * a12 + r22 * a22) + 1e-9;
        const ox = wx / den, oy = wy / den, oz = wz / den;
        const ang = Math.sqrt(ox * ox + oy * oy + oz * oz);
        if (ang < 1e-9) break;
        const s = Math.sin(ang / 2) / ang, c = Math.cos(ang / 2);
        const dx = ox * s, dy = oy * s, dz = oz * s, dw = c;
        // q = dq * q
        const nx = dw * qx + dx * qw + dy * qz - dz * qy;
        const ny = dw * qy - dx * qz + dy * qw + dz * qx;
        const nz = dw * qz + dx * qy - dy * qx + dz * qw;
        const nw = dw * qw - dx * qx - dy * qy - dz * qz;
        const l = Math.hypot(nx, ny, nz, nw) || 1;
        q[0] = nx / l; q[1] = ny / l; q[2] = nz / l; q[3] = nw / l;
      }
      const [qx, qy, qz, qw] = q;
      const r00 = 1 - 2 * (qy * qy + qz * qz), r01 = 2 * (qx * qy - qz * qw), r02 = 2 * (qx * qz + qy * qw);
      const r10 = 2 * (qx * qy + qz * qw), r11 = 1 - 2 * (qx * qx + qz * qz), r12 = 2 * (qy * qz - qx * qw);
      const r20 = 2 * (qx * qz - qy * qw), r21 = 2 * (qy * qz + qx * qw), r22 = 1 - 2 * (qx * qx + qy * qy);
      // (pulled far out of its shape, a lump is not one thing any more (it is half melted, or was torn):
      //  it is made again as it is, not snapped back, which flung it)
      const far = (0.6 * this.size) ** 2;
      let torn = false;
      for (const i of mem) {
        const rx = rest[i * 3] - ox0, ry = rest[i * 3 + 1] - oy0, rz = rest[i * 3 + 2] - oz0;
        const gx = cx + r00 * rx + r01 * ry + r02 * rz - p[i * 3], gy = cy + r10 * rx + r11 * ry + r12 * rz - p[i * 3 + 1], gz = cz + r20 * rx + r21 * ry + r22 * rz - p[i * 3 + 2];
        if (gx * gx + gy * gy + gz * gz > far) { torn = true; break; }
      }
      if (torn) {
        this.groupsDirty = true;
        g.torn = true;
        this.stat.torn++;
        continue;
      }
      for (const i of mem) {
        const rx = rest[i * 3] - ox0, ry = rest[i * 3 + 1] - oy0, rz = rest[i * 3 + 2] - oz0;
        p[i * 3] = cx + r00 * rx + r01 * ry + r02 * rz;
        p[i * 3 + 1] = cy + r10 * rx + r11 * ry + r12 * rz;
        p[i * 3 + 2] = cz + r20 * rx + r21 * ry + r22 * rz;
      }
    }
  }

  /** frozen lumps that have been the same for a second, with no liquid of their own kind left
   *  touching them (frozen right through), and big enough: a solid piece each. Small ones (a frozen
   *  splash) stay as grains: shot. */
  private lumpsToPieces() {
    const K = this.table.kinds, E = this.table.count;
    for (const g of this.groups) {
      const mem = g.members;
      if (mem.length < 4 || this.time - g.since < 1) continue;
      let wet = false;
      for (const i of mem) {
        const gi = K[this.kind[i]].group;
        for (let k = 0; k < this.nc[i] && !wet; k++) {
          const j = this.nb[i * MAXN + k];
          if (j < this.n && this.phase[j] === LIQUID && K[this.kind[j]].group === gi) wet = true;
        }
        if (wet || this.kill[i]) { wet = true; break; }
      }
      if (wet) continue;
      // its middle and turn, from its drops now; its cells where its drops sit in its own frame
      let cx = 0, cy = 0, cz = 0, M = 0, vx = 0, vy = 0, vz = 0;
      for (const i of mem) { const w = this.m[i]; cx += this.x[i * 3] * w; cy += this.x[i * 3 + 1] * w; cz += this.x[i * 3 + 2] * w; vx += this.v[i * 3] * w; vy += this.v[i * 3 + 1] * w; vz += this.v[i * 3 + 2] * w; M += w; }
      cx /= M; cy /= M; cz /= M; vx /= M; vy /= M; vz /= M;
      const quat = new THREE.Quaternion(g.q[0], g.q[1], g.q[2], g.q[3]);
      const cells: CellIn[] = mem.map((i) => ({ x: this.rest[i * 3], y: this.rest[i * 3 + 1], z: this.rest[i * 3 + 2], kind: this.kind[i], T: this.T[i], m: this.m[i], comp: this.comp.slice(i * E, i * E + E) }));
      // (named for what most of it is)
      const tally = new Map<string, number>();
      for (const i of mem) { const l = K[this.kind[i]].label; tally.set(l, (tally.get(l) ?? 0) + this.m[i]); }
      const main = [...tally.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const c = this.clumps.make(cells, new THREE.Vector3(cx, cy, cz), quat, new THREE.Vector3(vx, vy, vz), `${main} casting`);
      if (!c) continue;
      for (const i of mem) this.kill[i] = 1;
      this.stat.pieces++;
      this.log(`water: ${mem.length} frozen drops of ${main.toLowerCase()} (${M.toFixed(1)} g) froze right through: now a solid piece, ${c.boxes} boxes, at ${Math.round(Math.min(...mem.map((i) => this.T[i])))}..${Math.round(Math.max(...mem.map((i) => this.T[i])))} C`);
      g.members = [];
      this.groupsDirty = true;
    }
  }

  /** neighbours' speeds even out a little (a liquid's own drag on itself: water a little, honey a
   *  lot, glass just above its softening point nearly all of it) */
  private viscosity(heat: boolean) {
    const n = this.n, x = this.x, v = this.v, h2 = this.h2, K6 = this.K6, inv0 = 1 / this.rho0;
    const K = this.table.kinds, phase = this.phase;
    const dv = this.dp;
    // each liquid drop's pull (its kind at its temperature; cached per kind when nothing is hot)
    const pull = this.lam;
    for (let i = 0; i < n; i++) {
      if (phase[i] !== LIQUID) { pull[i] = 0; continue; }
      const k = K[this.kind[i]];
      pull[i] = heat || k.vft ? viscPull(viscosityAt(k, this.T[i])) : viscPull(k.visc * 10 ** (-Math.max(0, AIR_T - k.melt) * k.viscFall / 100));
    }
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      dv[i3] = 0; dv[i3 + 1] = 0; dv[i3 + 2] = 0;
      if (phase[i] !== LIQUID) continue;
      const base = i * MAXN, cnt = this.nc[i];
      let ax = 0, ay = 0, az = 0;
      for (let k = 0; k < cnt; k++) {
        const j = this.nb[base + k], j3 = j * 3;
        if (phase[j] !== LIQUID) continue;
        const dx = x[i3] - x[j3], dy = x[i3 + 1] - x[j3 + 1], dz = x[i3 + 2] - x[j3 + 2];
        const r2 = dx * dx + dy * dy + dz * dz;
        if (r2 >= h2) continue;
        // (two liquids that don't mix (oil and water) slide past each other: little pull between them,
        //  and they push apart a little where they meet (the tension between them), so they gather
        //  into blobs and layers instead of stirring into each other)
        const same = K[this.kind[i]].group === K[this.kind[j]].group;
        const pp = same ? 0.5 * (pull[i] + pull[j]) : 0.3 * Math.min(pull[i], pull[j]);
        const q = h2 - r2, w = K6 * q * q * q * inv0 * pp;
        ax += (v[j3] - v[i3]) * w; ay += (v[j3 + 1] - v[i3 + 1]) * w; az += (v[j3 + 2] - v[i3 + 2]) * w;
        if (!same) {
          const r = Math.sqrt(r2) || 1e-6, f = (UNMIX * (1 - r / this.h) ** 2) / r;
          ax += dx * f; ay += dy * f; az += dz * f;
        }
      }
      dv[i3] = ax; dv[i3 + 1] = ay; dv[i3 + 2] = az;
    }
    for (let i = 0; i < n * 3; i++) v[i] += dv[i];
  }

  // ------------------------------------------------------------------------------ heat

  /** dt of the run (h: of heat, dt times the heat speed): heat between neighbouring drops, between a
   *  drop and the parts or solid pieces it touches, out to the air (or in from a furnace's glowing
   *  chamber); then each drop's warming, melting, freezing, boiling */
  private heatStep(dt: number, h: number) {
    const n = this.n, x = this.x, nb = this.nb, T = this.T, m = this.m, phase = this.phase, dQ = this.dQ;
    const K = this.table.kinds, d = this.size, heat = this.heat;
    dQ.fill(0, 0, n);
    const r2c = (1.5 * d) ** 2;
    // 1. between drops (each pair once): by how well each carries heat, and how far apart they are
    for (let i = 0; i < n; i++) {
      const i3 = i * 3, base = i * MAXN, cnt = this.nc[i];
      const ki = K[this.kind[i]], pi = phase[i];
      const kci = pi === POWDER ? ki.k * 0.15 : ki.k;
      const Ci = m[i] * (pi === LIQUID ? ki.cLiquid : ki.cSolid);
      let tsum = T[i], tn = 1;
      for (let k = 0; k < cnt; k++) {
        const j = nb[base + k];
        const j3 = j * 3;
        const dx = x[i3] - x[j3], dy = x[i3 + 1] - x[j3 + 1], dz = x[i3 + 2] - x[j3 + 2];
        const r2 = dx * dx + dy * dy + dz * dz;
        if (r2 >= r2c) continue;
        const kj = K[this.kind[j]];
        if (pi === LIQUID && phase[j] === LIQUID && kj.group === ki.group) { tsum += T[j]; tn++; }
        if (j <= i) continue;
        const pj = phase[j];
        const kcj = pj === POWDER ? kj.k * 0.15 : kj.k;
        let kk = (2 * kci * kcj) / Math.max(1e-12, kci + kcj);
        // (something that turns to gas below the liquid's temperature, in it: the gas it gives off
        //  stirs the liquid hard against it, so heat comes far faster than through still contact:
        //  dry ice in water, liquid nitrogen poured on a warm one)
        if ((ki.boil < T[j] - 20 || kj.boil < T[i] - 20) && Math.min(ki.boil, kj.boil) < 0) kk *= 6;
        const Cj = m[j] * (pj === LIQUID ? kj.cLiquid : kj.cSolid);
        const Cr = (Ci * Cj) / (Ci + Cj);
        const r = Math.sqrt(r2);
        const G = 0.5 * kk * d * Math.min(1, (1.5 * d - r) / (0.5 * d));
        // (at most 5% of the way to even per pair per step: two dozen neighbours can't swing it past them)
        const a = Math.min(0.05, (G * h) / Cr);
        const q = a * Cr * (T[j] - T[i]);
        dQ[i] += q; dQ[j] -= q;
      }
      this.tAvg[i] = tsum / tn;
    }
    // 2. with the parts and solid pieces it touches (each body once), and 3. the air
    const seenB = this.seenBodies;
    for (let i = 0; i < n; i++) {
      const i3 = i * 3, pc = this.plC[i], pb = i * PLANES;
      const k = K[this.kind[i]], ph = phase[i];
      const C = m[i] * (ph === LIQUID ? k.cLiquid : k.cSolid);
      let touching = 0;
      seenB.length = 0;
      for (let pq = 0; pq < pc; pq++) {
        const kk = pb + pq;
        const sep = this.plN[kk * 3] * x[i3] + this.plN[kk * 3 + 1] * x[i3 + 1] + this.plN[kk * 3 + 2] * x[i3 + 2] - this.plD[kk];
        if (sep > 0.3 * d) continue;
        touching++;
        const bi = this.plB[kk];
        if (bi < 0 || seenB.indexOf(bi) >= 0) continue;
        seenB.push(bi);
        const rb = this.bodies[bi].rb;
        const cl = this.clumps.cellNear(rb, x[i3], x[i3 + 1], x[i3 + 2]);
        // (a surface far hotter than the liquid boils: it rides on a film of its own gas that keeps
        //  most of the heat out - liquid nitrogen skating over a warm cup, water dancing on a red-hot
        //  pan - until the surface has cooled near its boiling point, then it boils hard)
        const Ts = cl ? cl[0].T[cl[1]] : heat ? heat.tempOf(rb) : T[i];
        const film = ph === LIQUID && Ts - k.boil > LEIDENFROST;
        if (film) this.stat.film++;
        const hc = ph === POWDER ? H_GRAIN : ph === FROZEN ? H_FROZEN : film ? H_FILM : this.bo[i] > 0 || T[i] >= k.boil - 1 ? H_BOILING : H_WET;
        if (cl) {
          // a solid piece: with the cell of it the drop touches
          const [c, ci] = cl;
          const kc = K[c.kind[ci]];
          const Cc = c.m[ci] * kc.cSolid, Cr = (C * Cc) / (C + Cc);
          // (a lump that turns to gas well below the liquid's temperature - dry ice in water - stirs
          //  the liquid hard against itself with its gas, as the drops of it do (the pairs above))
          const stirred = ph === LIQUID && kc.boil < 0 && kc.boil < T[i] - 20 ? 4 : 1;
          const q = Math.min(0.2, (hc * stirred * d * d * h) / Cr) * Cr * (c.T[ci] - T[i]);
          dQ[i] += q;
          c.Q[ci] -= q;
          continue;
        }
        if (!heat) continue;
        const Tp = heat.tempOf(rb);
        if (Math.abs(Tp - T[i]) < 0.01) continue;
        const q = Math.min(0.2, (hc * d * d * h) / C) * C * (Tp - T[i]);
        dQ[i] += q;
        heat.addHeat(rb, -q);
      }
      // the air (or a furnace's chamber): from the open part of its surface (fewer neighbours and no
      // wall beside it: more of it open)
      const cover = this.nc[i] + 8 * touching;
      const open = Math.max(0, Math.min(1, (28 - cover) / 14));
      if (!this.kill[i]) dQ[i] -= this.evaporate(i, h);
      if (open > 0) {
        const z = heat?.zoneAt(x[i3], x[i3 + 1], x[i3 + 2]);
        const amb = z ? z.T : AIR_T, Tk = T[i] + 273.15, Ta = amb + 273.15;
        let q = (H_AIR * (T[i] - amb) + k.emissivity * SIGMA * (Tk ** 4 - Ta ** 4)) * open * d * d * h;
        const most = 0.3 * C * Math.abs(T[i] - amb);
        if (Math.abs(q) > most) q = Math.sign(q) * most;
        dQ[i] -= q;
      }
    }
    // 4. each drop takes its heat: warming, melting, freezing, boiling
    const st = this.stat;
    for (let i = 0; i < n; i++) {
      const q = dQ[i];
      if (q === 0 || this.kill[i]) continue;
      const k = K[this.kind[i]];
      const wasBoiling = this.bo[i];
      const ev = heatInto(k, T, this.fm, this.bo, i, m[i], q);
      if (ev === HEAT_MELTED && phase[i] !== LIQUID) {
        if (phase[i] === FROZEN) this.groupsDirty = true;
        phase[i] = LIQUID;
        st.melted++;
      } else if (ev === HEAT_FROZE && phase[i] === LIQUID) {
        phase[i] = FROZEN;
        this.groupsDirty = true;
        st.froze++;
      } else if (ev === HEAT_BOILED) {
        this.boilOff(i);
      }
      // boiling: it bubbles (stirred up) and steams
      if (this.bo[i] > wasBoiling && phase[i] === LIQUID) {
        const i3 = i * 3;
        const rnd = this.rnd();
        this.v[i3] += (rnd - 0.5) * 12; this.v[i3 + 1] += this.rnd() * 14; this.v[i3 + 2] += (this.rnd() - 0.5) * 12;
        if (this.nc[i] < 24 && this.steamRises(k) && this.rnd() < 0.08 + 40 * (this.bo[i] - wasBoiling)) {
          const lk = k.look === 'metal' ? 0.85 : 0.97;
          this.steam.puff(x[i3], x[i3 + 1] + this.rad, x[i3 + 2], 25, lk, lk, lk);
        }
      }
      // (what has boiled so far goes off as gas now, not only once the whole drop has: a boiling
      //  drop gets lighter as it goes, and a sealed box fills as it boils)
      if (!this.kill[i] && ev !== HEAT_BOILED && this.bo[i] >= 0.02 && this.bo[i] > wasBoiling) this.boilPart(i);
    }
    void dt;
  }
  /** the share of a drop that has boiled (bo) leaves it as gas; the rest keeps boiling */
  private boilPart(i: number) {
    const K = this.table.kinds, E = this.table.count, k = K[this.kind[i]], share = this.bo[i];
    const i3 = i * 3;
    let gone: number;
    if (k.volatile >= 0) {
      const c = this.comp.subarray(i * E, i * E + E);
      gone = this.m[i] * c[k.volatile] * share;
      c[k.volatile] *= 1 - share;
      let s = 0;
      for (let e = 0; e < E; e++) s += c[e];
      for (let e = 0; e < E; e++) c[e] /= Math.max(1e-9, s);
      this.m[i] -= gone;
      this.bo[i] = 1e-7;
      this.gas.add(this.x[i3], this.x[i3 + 1] + this.rad * 0.5, this.x[i3 + 2], k.volatile, k.boil, gone, this.v[i3], this.v[i3 + 1], this.v[i3 + 2]);
      this.reclassify(i);
    } else {
      gone = this.m[i] * share;
      this.m[i] -= gone;
      this.bo[i] = 1e-7;
      // (the last of it: all gone)
      if (this.m[i] < 0.15 * this.nominal(i)) { gone += this.m[i]; this.m[i] = 0; this.kill[i] = 1; this.stat.boiled++; }
      this.gas.add(this.x[i3], this.x[i3 + 1] + this.rad * 0.5, this.x[i3 + 2], this.kind[i], k.boil, gone, this.v[i3], this.v[i3 + 1], this.v[i3 + 2]);
    }
    this.stat.boiledG += gone;
  }
  private seenBodies: number[] = [];
  private seed = 12345;
  private rnd() {
    this.seed = (this.seed * 16807) % 2147483647;
    return (this.seed - 1) / 2147483646;
  }

  /** Evaporation (and a solid's sublimation) from a drop's open surface (cm2) over h seconds of
   *  heat: by how much more of it the air could hold there (its vapour pressure, less what is
   *  already there). Returns the heat that took (J), which the drop loses. */
  private evaporate(i: number, h: number) {
    const k = this.table.kinds[this.kind[i]], T = this.T[i];
    // (boiling is heatInto's: this is below it)
    if (this.bo[i] > 0 || T >= k.boil) return 0;
    const vp = vapourPressure(k, T);
    if (vp < 0.03 * P0) return 0;
    const i3 = i * 3, gk = this.gasKind(this.kind[i]);
    // (its open top: no drop sitting above it)
    const d = this.size, base = i * MAXN, y = this.x[i3 + 1];
    let above = 0;
    for (let q = 0; q < this.nc[i]; q++) {
      const j = this.nb[base + q], j3 = j * 3;
      const dy = this.x[j3 + 1] - y;
      if (dy > 0.3 * d && (this.x[j3] - this.x[i3]) ** 2 + (this.x[j3 + 2] - this.x[i3 + 2]) ** 2 < d * d) above++;
    }
    const area = d * d * Math.max(0, 1 - above * 0.5);
    if (area <= 0) return 0;
    const here = this.gas.pressureAt(this.x[i3], this.x[i3 + 1], this.x[i3 + 2], gk);
    if (here >= vp) return 0;
    const E = this.table.count;
    // (what can go: all of it, or of a mix only what boils out of it)
    const can = k.volatile >= 0 ? this.m[i] * this.comp[i * E + k.volatile] : this.m[i];
    let dm = Math.min(0.25 * can, EVAP * ((vp - here) / P0) * area * h);
    if (!(dm > 1e-12)) return 0;
    const L = this.phase[i] === LIQUID ? k.vapor : k.fusion + k.vapor;
    if (k.volatile >= 0) {
      const c = this.comp.subarray(i * E, i * E + E);
      const m0 = this.m[i];
      c[k.volatile] = Math.max(0, c[k.volatile] - dm / m0);
      let s = 0;
      for (let e = 0; e < E; e++) s += c[e];
      for (let e = 0; e < E; e++) c[e] /= Math.max(1e-9, s);
      this.m[i] = m0 - dm;
      this.changed[i] = 1;
    } else {
      this.m[i] -= dm;
      // (the last of it: all gone)
      if (this.m[i] < 0.15 * this.nominal(i)) { dm += this.m[i]; this.m[i] = 0; this.kill[i] = 1; }
    }
    this.gas.add(this.x[i3], this.x[i3 + 1] + this.rad, this.x[i3 + 2], gk, T, dm);
    this.stat.evapG += dm;
    return dm * L;
  }

  /** is there a drop of something that evaporates fast at room temperature? */
  private volatileKinds = new Map<number, boolean>();
  private anyVolatile() {
    for (let i = 0; i < this.n; i++) {
      let v = this.volatileKinds.get(this.kind[i]);
      if (v === undefined) {
        v = vapourPressure(this.table.kinds[this.kind[i]], AIR_T) > 0.03 * P0;
        this.volatileKinds.set(this.kind[i], v);
      }
      if (v) return true;
    }
    return false;
  }
  /** is there a drop whose mix can react in it (baking soda in vinegar)? */
  private rxKinds = new Map<number, boolean>();
  private mayReact() {
    const R = this.table.reactions;
    if (!R.length) return false;
    for (let i = 0; i < this.n; i++) {
      const kind = this.kind[i];
      let can = this.rxKinds.get(kind);
      if (can === undefined) {
        const c = this.table.kinds[kind].comp;
        can = R.some((r) => r.where === 'liquid' && Object.keys(r.from).every((id) => { const e = this.table.subIndex(id); return e >= 0 && c[e] > 0; }));
        this.rxKinds.set(kind, can);
      }
      if (can) return true;
    }
    return false;
  }
  /** reactions inside drops (all its reactants in one liquid drop): what comes out stays in the drop,
   *  or, if it is a gas there, comes off as bubbles */
  private reactInDrops(h: number) {
    const R = this.table.reactions.filter((r) => r.where === 'liquid');
    if (!R.length) return;
    const E = this.table.count, K = this.table.kinds, comp = this.comp, m = this.m;
    for (let i = 0; i < this.n; i++) {
      if (this.kill[i] || this.phase[i] !== LIQUID) continue;
      for (const r of R) {
        let units = Infinity;
        for (const [id, g] of Object.entries(r.from)) {
          const e = this.table.subIndex(id);
          units = Math.min(units, (comp[i * E + e] * m[i]) / g);
        }
        if (!(units > 1e-7) || (r.minT !== undefined && this.T[i] < r.minT)) continue;
        const u = units * Math.min(1, r.rate * h);
        // grams of each substance in the drop, changed by the reaction
        const g = new Float64Array(E);
        for (let e = 0; e < E; e++) g[e] = comp[i * E + e] * m[i];
        let total = 0;
        for (const [id, w] of Object.entries(r.from)) { g[this.table.subIndex(id)] -= u * w; total += u * w; }
        const i3 = i * 3;
        for (const [id, w] of Object.entries(r.to)) {
          const e = this.table.subIndex(id);
          // (a gas at this temperature: it bubbles out)
          if (K[e].boil < this.T[i]) this.gas.add(this.x[i3], this.x[i3 + 1], this.x[i3 + 2], e, this.T[i], u * w);
          else g[e] += u * w;
        }
        let s = 0;
        for (let e = 0; e < E; e++) { g[e] = Math.max(0, g[e]); s += g[e]; }
        if (s <= 1e-9) { this.kill[i] = 1; break; }
        for (let e = 0; e < E; e++) comp[i * E + e] = g[e] / s;
        // (the heat it gives off, or takes in: fizzing vinegar cools a little)
        this.T[i] += (r.heat * total) / Math.max(1e-9, s * K[this.kind[i]].cLiquid);
        m[i] = s;
        this.changed[i] = 1;
        this.stat.reacted += u;
        if (m[i] < 0.15 * this.nominal(i)) this.kill[i] = 1;
      }
    }
  }

  /** touch reactions: a gas and a drop (liquid, grain or frozen bit) with the other substance in it,
   *  where the gas touches the drop. Per reaction: its two substances' indices. */
  private touchRx: { r: Reaction; a: number; b: number }[] | null = null;
  private touchList() {
    if (this.touchRx) return this.touchRx;
    this.touchRx = [];
    for (const r of this.table.reactions) {
      if (r.where !== 'touch') continue;
      const ids = Object.keys(r.from);
      const a = this.table.subIndex(ids[0]), b = this.table.subIndex(ids[1]);
      if (ids.length === 2 && a >= 0 && b >= 0) this.touchRx.push({ r, a, b });
    }
    return this.touchRx;
  }
  /** (for the log: how much the touch reactions did) */
  private touchTold = 0;
  private touchHash = new Map<number, number[]>();
  /** A gas parcel touching a drop that has the other substance of a touch reaction in it: they react
   *  at the reaction's rate (as much as both have). What comes of it stays in the drop, or, if it is a
   *  gas at the drop's temperature, comes off it; the heat goes into the drop. Steam on white copper
   *  sulfate turns it blue; carbon dioxide bubbles through limewater turn it milky. */
  private touchReact(h: number) {
    const L = this.touchList();
    const gas = this.gas;
    if (!L.length) return;
    const E = this.table.count, K = this.table.kinds, comp = this.comp, m = this.m, x = this.x;
    // the drops that have something a touch reaction takes, by 1 cm cells
    const cell = 1, hash = this.touchHash;
    hash.clear();
    const key = (a: number, b: number, c: number) => ((a & 1023) << 20) | ((b & 1023) << 10) | (c & 1023);
    for (let i = 0; i < this.n; i++) {
      if (this.kill[i]) continue;
      let any = false;
      for (const t of L) if (comp[i * E + t.a] > 0 || comp[i * E + t.b] > 0) { any = true; break; }
      if (!any) continue;
      const k = key(Math.floor(x[i * 3] / cell), Math.floor(x[i * 3 + 1] / cell), Math.floor(x[i * 3 + 2] / cell));
      const l = hash.get(k);
      if (l) l.push(i);
      else hash.set(k, [i]);
    }
    if (!hash.size) return;
    const reach = this.rad + 0.45, reach2 = reach * reach;
    const changed = new Set<number>();
    let units0 = 0;
    for (let p = 0; p < gas.n; p++) {
      const gk = gas.kind[p];
      if (gas.m[p] <= 0 || gas.foam[p] > 0) continue;
      // (a parcel is one substance: its index is its kind's)
      const px = gas.x[p * 3], py = gas.x[p * 3 + 1], pz = gas.x[p * 3 + 2];
      for (const t of L) {
        const gasIs = gk === t.a ? t.a : gk === t.b ? t.b : -1;
        if (gasIs < 0) continue;
        const other = gasIs === t.a ? t.b : t.a;
        const wg = t.r.from[K[gasIs].id], wo = t.r.from[K[other].id];
        const cx = Math.floor(px / cell), cy = Math.floor(py / cell), cz = Math.floor(pz / cell);
        for (let a = -1; a <= 1 && gas.m[p] > 0; a++)
          for (let b = -1; b <= 1 && gas.m[p] > 0; b++)
            for (let c = -1; c <= 1 && gas.m[p] > 0; c++) {
              const l = hash.get(key(cx + a, cy + b, cz + c));
              if (!l) continue;
              for (const i of l) {
                if (this.kill[i] || gas.m[p] <= 0) continue;
                const i3 = i * 3, dx = x[i3] - px, dy = x[i3 + 1] - py, dz = x[i3 + 2] - pz;
                if (dx * dx + dy * dy + dz * dz > reach2) continue;
                const go = comp[i * E + other] * m[i];
                if (!(go > 1e-9) || (t.r.minT !== undefined && Math.max(this.T[i], gas.T[p]) < t.r.minT)) continue;
                const u = Math.min(gas.m[p] / wg, go / wo) * Math.min(1, t.r.rate * h);
                if (!(u > 1e-9)) continue;
                gas.m[p] -= u * wg;
                // the drop: less of the other, plus what is made (but a gas at its temperature: off it)
                const g = new Float64Array(E);
                for (let e = 0; e < E; e++) g[e] = comp[i * E + e] * m[i];
                g[other] -= u * wo;
                for (const [id, w] of Object.entries(t.r.to)) {
                  const e = this.table.subIndex(id);
                  if (e < 0) continue;
                  if (K[e].boil < this.T[i]) gas.add(x[i3], x[i3 + 1] + this.rad, x[i3 + 2], e, this.T[i], u * w);
                  else g[e] += u * w;
                }
                let s = 0;
                for (let e = 0; e < E; e++) { g[e] = Math.max(0, g[e]); s += g[e]; }
                if (s <= 1e-9) { this.kill[i] = 1; continue; }
                for (let e = 0; e < E; e++) comp[i * E + e] = g[e] / s;
                const ki = K[this.kind[i]];
                this.T[i] += (t.r.heat * u * (wg + wo)) / Math.max(1e-9, s * (this.phase[i] === LIQUID ? ki.cLiquid : ki.cSolid));
                m[i] = s;
                changed.add(i);
                units0 += u;
              }
            }
      }
    }
    // two drops touching: one has the one substance, the other the other (a drop of water on the
    // white powder). What is made goes into the one that isn't liquid (the grain), else the first
    const r2 = (1.2 * this.size) ** 2;
    for (let i = 0; i < this.n; i++) {
      if (this.kill[i]) continue;
      const base = i * MAXN;
      for (let q = 0; q < this.nc[i]; q++) {
        const j = this.nb[base + q];
        if (j <= i || j >= this.n || this.kill[j]) continue;
        const i3 = i * 3, j3 = j * 3, dx = x[j3] - x[i3], dy = x[j3 + 1] - x[i3 + 1], dz = x[j3 + 2] - x[i3 + 2];
        if (dx * dx + dy * dy + dz * dz > r2) continue;
        for (const t of L) {
          // (which drop has which: each needs its own one, and not both in the same drop)
          let p = -1, o = -1;
          if (comp[i * E + t.a] > 0 && comp[j * E + t.b] > 0 && !(comp[i * E + t.b] > 0)) { p = i; o = j; }
          else if (comp[j * E + t.a] > 0 && comp[i * E + t.b] > 0 && !(comp[j * E + t.b] > 0)) { p = j; o = i; }
          if (p < 0) continue;
          const wa = t.r.from[K[t.a].id], wb = t.r.from[K[t.b].id];
          if (t.r.minT !== undefined && Math.max(this.T[p], this.T[o]) < t.r.minT) continue;
          const u = Math.min((comp[p * E + t.a] * m[p]) / wa, (comp[o * E + t.b] * m[o]) / wb) * Math.min(1, t.r.rate * h);
          if (!(u > 1e-9)) continue;
          const into = this.phase[p] !== LIQUID ? p : o;
          const gp = new Float64Array(E), go = new Float64Array(E);
          for (let e = 0; e < E; e++) { gp[e] = comp[p * E + e] * m[p]; go[e] = comp[o * E + e] * m[o]; }
          gp[t.a] -= u * wa;
          go[t.b] -= u * wb;
          const gi = into === p ? gp : go;
          for (const [id, w] of Object.entries(t.r.to)) {
            const e = this.table.subIndex(id);
            if (e < 0) continue;
            if (K[e].boil < this.T[into]) gas.add(x[into * 3], x[into * 3 + 1] + this.rad, x[into * 3 + 2], e, this.T[into], u * w);
            else gi[e] += u * w;
          }
          for (const [d, g] of [[p, gp], [o, go]] as [number, Float64Array][]) {
            let s = 0;
            for (let e = 0; e < E; e++) { g[e] = Math.max(0, g[e]); s += g[e]; }
            if (s <= 1e-9 || s < 0.15 * this.nominal(d)) { this.kill[d] = 1; continue; }
            for (let e = 0; e < E; e++) comp[d * E + e] = g[e] / s;
            m[d] = s;
            changed.add(d);
          }
          const ki = K[this.kind[into]];
          if (!this.kill[into]) this.T[into] += (t.r.heat * u * (wa + wb)) / Math.max(1e-9, m[into] * (this.phase[into] === LIQUID ? ki.cLiquid : ki.cSolid));
          units0 += u;
        }
      }
    }
    for (const i of changed) if (!this.kill[i]) this.reclassify(i);
    this.stat.reacted += units0;
    if (units0 > 0 && this.touchTold < 4) {
      this.touchTold++;
      console.info(`[gas] a gas reacted with ${changed.size} drop(s) it touched (${L.map((t) => t.r.label).join('; ')}): ${units0.toExponential(2)} units`);
    }
  }

  // ------------------------------------------------------------------------------ burning

  /** what a kind of drop burns as (its burn reaction, the substance that burns, and the kinds that
   *  come of it with their shares), or null */
  private burnInfo = new Map<number, { r: Reaction; e: number; to: [number, number][] } | null>();
  private burnOf(kind: number) {
    let b = this.burnInfo.get(kind);
    if (b !== undefined) return b;
    b = null;
    const c = this.table.kinds[kind].comp;
    for (const r of this.table.reactions) {
      if (r.where !== 'burn') continue;
      const [id, w] = Object.entries(r.from)[0];
      const e = this.table.subIndex(id);
      if (e < 0 || !(c[e] > 0)) continue;
      const to: [number, number][] = [];
      for (const [pid, pw] of Object.entries(r.to)) { const k = this.table.subIndex(pid); if (k >= 0) to.push([k, pw / w]); }
      b = { r, e, to };
      break;
    }
    this.burnInfo.set(kind, b);
    return b;
  }
  /** drops of something that burns, at or above the temperature it catches at: a share of it (its
   *  reaction's rate) burns this step. What comes of it goes into the air at the flame's temperature
   *  (the gas, and the smoke); the heat sets alight the grains touching it. */
  private burnStep(dt: number) {
    const n = this.n, K = this.table.kinds, E = this.table.count, x = this.x, T = this.T, m = this.m, comp = this.comp;
    const r2 = (1.6 * this.size) ** 2;
    const lightNext: number[] = [];
    for (let i = 0; i < n; i++) {
      if (this.kill[i]) continue;
      const b = this.burnOf(this.kind[i]);
      if (!b || T[i] < (b.r.minT ?? 0)) continue;
      const g0 = comp[i * E + b.e] * m[i];
      if (!(g0 > 1e-9)) continue;
      const i3 = i * 3;
      // (the last crumb of it goes all at once)
      let burn = g0 * Math.min(1, b.r.rate * dt);
      if (g0 - burn < 0.15 * this.nominal(i) * comp[i * E + b.e]) burn = g0;
      const flame = Math.min(2500, Math.max(T[i], AIR_T) + b.r.heat / 1.2);
      for (const [k, share] of b.to) {
        const gm = burn * share;
        if (gm > 0) this.gas.add(x[i3], x[i3 + 1] + this.rad * 0.5, x[i3 + 2], k, flame, gm, this.v[i3], this.v[i3 + 1] + 6, this.v[i3 + 2], K[k].gasColor >= 0 ? 0.0012 : 0.004);
      }
      if (!this.stat.burnFrom) this.stat.burnFrom = `${K[this.kind[i]].label} caught at (${x[i3].toFixed(1)}, ${x[i3 + 1].toFixed(1)}, ${x[i3 + 2].toFixed(1)}), ${Math.round(T[i])} C`;
      this.stat.burnedG += burn;
      // a flash of flame
      if (this.rnd() < 0.35) this.steam.puff(x[i3], x[i3 + 1] + this.rad, x[i3 + 2], 40, 1, 0.55 + this.rnd() * 0.25, 0.15);
      // what is left of the drop
      const left = m[i] - burn;
      if (left < 0.1 * this.nominal(i) || comp[i * E + b.e] > 0.999) {
        if (left > 1e-9 && comp[i * E + b.e] <= 0.999) {
          // (what wasn't the burning part: left as a crumb, in the air as smoke)
          for (let e = 0; e < E; e++) if (e !== b.e && comp[i * E + e] > 0) this.gas.add(x[i3], x[i3 + 1], x[i3 + 2], e, flame, comp[i * E + e] * m[i]);
        }
        m[i] = Math.max(0, left);
        if (m[i] < 0.15 * this.nominal(i)) this.kill[i] = 1;
      } else {
        for (let e = 0; e < E; e++) comp[i * E + e] = (comp[i * E + e] * m[i] - (e === b.e ? burn : 0)) / left;
        m[i] = left;
        this.changed[i] = 1;
      }
      // (it stays alight while there is any left; the grains touching it catch)
      T[i] = Math.max(T[i], (b.r.minT ?? 0) + 400);
      const base = i * MAXN;
      for (let q = 0; q < this.nc[i]; q++) {
        const j = this.nb[base + q];
        if (this.kill[j]) continue;
        const bj = this.burnOf(this.kind[j]);
        if (!bj || T[j] >= (bj.r.minT ?? 0)) continue;
        const j3 = j * 3, dx = x[j3] - x[i3], dy = x[j3 + 1] - x[i3 + 1], dz = x[j3 + 2] - x[i3 + 2];
        if (dx * dx + dy * dy + dz * dz < r2) lightNext.push(j);
      }
    }
    for (const j of lightNext) {
      const bj = this.burnOf(this.kind[j]);
      if (bj && T[j] < (bj.r.minT ?? 0)) { T[j] = (bj.r.minT ?? 0) + 1; this.stat.lit++; }
    }
  }
  /** a spark at a point (an igniter): what burns within r of it catches. Returns how many drops caught. */
  ignite(px: number, py: number, pz: number, r: number) {
    let lit = 0;
    const r2 = r * r;
    for (let i = 0; i < this.n; i++) {
      const b = this.burnOf(this.kind[i]);
      if (!b || this.kill[i]) continue;
      const i3 = i * 3, dx = this.x[i3] - px, dy = this.x[i3 + 1] - py, dz = this.x[i3 + 2] - pz;
      if (dx * dx + dy * dy + dz * dz > r2) continue;
      if (this.T[i] < (b.r.minT ?? 0)) { this.T[i] = (b.r.minT ?? 0) + 1; lit++; }
    }
    this.steam.puff(px, py, pz, 30, 1, 0.8, 0.3);
    return lit;
  }

  /** whether what boils off it rises as a steam cloud: its gas, just boiled, lighter than the air
   *  (water's steam, a metal's fume). A cold gas such as liquid nitrogen's is heavier: no rising
   *  puffs, its gas (fluidGas) pours down instead. */
  private steamRises(k: Kind) {
    const g = k.volatile >= 0 ? this.table.kinds[k.volatile] ?? k : k;
    return (g.molar / 29) * ((AIR_T + 273.15) / (g.boil + 273.15)) < 1;
  }

  /** a drop that has boiled off: gone (as steam), or, if what boils is only part of it (the water of
   *  salt water, the zinc of brass), that part gone and the rest left behind (a crust of salt) */
  private boilOff(i: number) {
    const K = this.table.kinds, E = this.table.count, k = K[this.kind[i]];
    const i3 = i * 3;
    this.stat.boiled++;
    const lk = k.look === 'metal' ? 0.85 : 0.97;
    if (this.steamRises(k)) this.steam.puff(this.x[i3], this.x[i3 + 1] + this.rad, this.x[i3 + 2], 30, lk, lk, lk);
    if (k.volatile < 0) {
      this.stat.boiledG += this.m[i];
      this.gas.add(this.x[i3], this.x[i3 + 1] + this.rad * 0.5, this.x[i3 + 2], this.kind[i], k.boil, this.m[i], this.v[i3], this.v[i3 + 1], this.v[i3 + 2]);
      this.kill[i] = 1;
      return;
    }
    const c = this.comp.subarray(i * E, i * E + E);
    const share = c[k.volatile];
    this.stat.boiledG += this.m[i] * share;
    this.gas.add(this.x[i3], this.x[i3 + 1] + this.rad * 0.5, this.x[i3 + 2], k.volatile, k.boil, this.m[i] * share, this.v[i3], this.v[i3 + 1], this.v[i3 + 2]);
    c[k.volatile] = 0;
    let s = 0;
    for (let e = 0; e < E; e++) s += c[e];
    const left = this.m[i] * (1 - share);
    if (s <= 1e-6 || left < 0.1 * this.nominal(i)) { this.kill[i] = 1; return; }
    for (let e = 0; e < E; e++) c[e] /= s;
    this.m[i] = left;
    this.bo[i] = 0;
    this.reclassify(i);
  }

  /** a drop whose mix changed: what kind it is now; if that melts or boils at another temperature,
   *  it starts melting, freezing or boiling (keeping its heat) */
  private reclassify(i: number) {
    const E = this.table.count;
    const was = this.kind[i];
    const now = this.table.kindOf(this.comp.subarray(i * E, i * E + E));
    if (now === was) return;
    this.kind[i] = now;
    const k = this.table.kinds[now], T = this.T, ph = this.phase[i];
    if (ph === LIQUID) {
      if (T[i] < k.melt) {
        const q = (T[i] - k.melt) * k.cLiquid * this.m[i];
        T[i] = k.melt; this.fm[i] = 1 - 1e-7;
        if (heatInto(k, T, this.fm, this.bo, i, this.m[i], q) === HEAT_FROZE) { this.phase[i] = FROZEN; this.groupsDirty = true; }
      } else if (T[i] > k.boil) {
        const q = (T[i] - k.boil) * k.cLiquid * this.m[i];
        T[i] = k.boil; this.bo[i] = 1e-7;
        if (heatInto(k, T, this.fm, this.bo, i, this.m[i], q) === HEAT_BOILED) this.boilOff(i);
      }
    } else if (T[i] > k.melt) {
      const q = (T[i] - k.melt) * k.cSolid * this.m[i];
      T[i] = k.melt; this.fm[i] = 1e-7;
      if (heatInto(k, T, this.fm, this.bo, i, this.m[i], q) === HEAT_MELTED) {
        if (ph === FROZEN) this.groupsDirty = true;
        this.phase[i] = LIQUID;
      }
    }
  }

  // ------------------------------------------------------------------------------ mixing

  /** over h (s, of heat): liquid drops of one group (metals; water and what dissolves in it) run
   *  together; a grain or frozen drop touching a liquid it dissolves into gives itself to it a little
   *  at a time (salt into water, copper into molten zinc, carbon into molten iron, sand into molten
   *  soda ash); drops left too small join a neighbour, drops grown too big split */
  /** A lighter liquid under a heavier one rises through it: drop by drop, the two change places, as
   *  often as a blob of the lighter would really rise through the heavier, one drop's size at a time
   *  (in water as fast as its lightness lets it, about 10 cm/s; in honey crawling, held back by how
   *  thick it is: Stokes). At this scale of drops the meeting of two layers is too smooth to turn over
   *  by itself, however long it is left. */
  private sortLayers(dt: number, heat: boolean) {
    const n = this.n, x = this.x, nb = this.nb, phase = this.phase;
    const K = this.table.kinds, d = this.size, g = this.world.gravity;
    const gl = Math.hypot(g.x, g.y, g.z);
    if (gl < 1) return;
    const ux = -g.x / gl, uy = -g.y / gl, uz = -g.z / gl;
    if (this.sortDone.length < n) this.sortDone = new Uint8Array(this.cap);
    const done = this.sortDone;
    done.fill(0, 0, n);
    let swaps = 0;
    for (let i = 0; i < n; i++) {
      if (phase[i] !== LIQUID || done[i]) continue;
      const ki = K[this.kind[i]], i3 = i * 3, base = i * MAXN, cnt = Math.min(this.nc[i], MAXN);
      for (let k = 0; k < cnt; k++) {
        const j = nb[base + k];
        if (j >= n || done[j] || phase[j] !== LIQUID || this.kind[j] === this.kind[i]) continue;
        const kj = K[this.kind[j]];
        if (kj.liquid < ki.liquid * 1.02) continue; // (j must be heavier)
        const dx = x[j * 3] - x[i3], dy = x[j * 3 + 1] - x[i3 + 1], dz = x[j * 3 + 2] - x[i3 + 2];
        const up = dx * ux + dy * uy + dz * uz;
        if (up < 0.3 * d) continue;
        const side2 = dx * dx + dy * dy + dz * dz - up * up;
        if (side2 > (0.8 * d) ** 2) continue;
        // how fast the lighter would rise: by its lightness, or held back by the thicker of the two
        const drho = (kj.liquid - ki.liquid) / kj.liquid;
        const eta = Math.max(heat ? viscosityAt(ki, this.T[i]) : ki.visc, heat ? viscosityAt(kj, this.T[j]) : kj.visc) * 10; // Pa s -> g/cm/s
        const r = d * 0.5;
        const vIn = Math.sqrt(gl * drho * 2 * d), vSt = (2 / 9) * (kj.liquid - ki.liquid) * gl * r * r / eta;
        const pr = (Math.min(vIn, vSt) * dt) / d;
        // (a fixed sequence, not Math.random: the same run goes the same way)
        this.sortSeed = (Math.imul(this.sortSeed, 1664525) + 1013904223) >>> 0;
        if (this.sortSeed / 4294967296 >= pr) continue;
        for (let c = 0; c < 3; c++) { const t = x[i3 + c]; x[i3 + c] = x[j * 3 + c]; x[j * 3 + c] = t; }
        done[i] = 1; done[j] = 1;
        swaps++;
        break;
      }
    }
    this.stat.sorted += swaps;
  }
  private sortSeed = 12345;
  private sortDone = new Uint8Array(0);

  private mixStep(h: number) {
    const n = this.n, x = this.x, nb = this.nb, phase = this.phase, m = this.m, comp = this.comp;
    const K = this.table.kinds, E = this.table.count, d = this.size;
    const r2c = (1.5 * d) ** 2;
    const ch = this.changed;
    for (let i = 0; i < n; i++) {
      if (this.kill[i]) continue;
      const i3 = i * 3, base = i * MAXN, cnt = this.nc[i];
      const ki = K[this.kind[i]];
      for (let k = 0; k < cnt; k++) {
        const j = nb[base + k];
        if (j <= i || j >= n || this.kill[j]) continue;
        const kj = K[this.kind[j]];
        const pi = phase[i], pj = phase[j];
        if (pi !== LIQUID && pj !== LIQUID) continue;
        const dx = x[i3] - x[j * 3], dy = x[i3 + 1] - x[j * 3 + 1], dz = x[i3 + 2] - x[j * 3 + 2];
        if (dx * dx + dy * dy + dz * dz >= r2c) continue;
        if (this.kind[i] === this.kind[j]) continue;
        if (pi === LIQUID && pj === LIQUID) {
          if (ki.group !== kj.group) continue;
          // both liquid, one group: their mixes even out
          const mm = Math.min(m[i], m[j]), a = Math.min(0.25, MIX_RATE * h);
          for (let e = 0; e < E; e++) {
            const dc = comp[j * E + e] - comp[i * E + e];
            if (dc === 0) continue;
            const F = a * dc * mm;
            comp[i * E + e] += F / m[i];
            comp[j * E + e] -= F / m[j];
          }
          ch[i] = 1; ch[j] = 1;
          continue;
        }
        // a solid and a liquid: does the solid dissolve into it?
        const s = pi === LIQUID ? j : i, l = pi === LIQUID ? i : j;
        const ks = K[this.kind[s]], kl = K[this.kind[l]];
        const same = ks.group === kl.group, into = (ks.dissolvesIn & (1 << kl.group)) !== 0;
        if (!same && !into) continue;
        // (the liquid holds only so much of it: salt water saturates, carbon in iron stops at 5 %)
        let top = 0;
        for (let e = 1; e < E; e++) if (comp[s * E + e] > comp[s * E + top]) top = e;
        if (into && comp[l * E + top] >= ks.maxIn) continue;
        const dm = Math.min(m[s], (same ? DISSOLVE_SAME : DISSOLVE_INTO) * h * m[s] + 0.002 * this.vol * h);
        if (dm <= 0) continue;
        const ml = m[l] + dm;
        for (let e = 0; e < E; e++) comp[l * E + e] = (comp[l * E + e] * m[l] + comp[s * E + e] * dm) / ml;
        // (it brings its heat, and takes the heat of melting it from the liquid: dissolving copper
        //  cools molten zinc)
        const Cl = m[l] * kl.cLiquid, Cs = dm * ks.cSolid;
        this.T[l] = (this.T[l] * Cl + this.T[s] * Cs) / (Cl + Cs) - (dm * ks.fusion * (same ? 1 : 0.2)) / ((Cl + Cs));
        m[l] = ml;
        m[s] -= dm;
        ch[l] = 1;
        if (m[s] < 0.08 * this.nominal(s)) {
          // all gone into it (the crumb that's left with it)
          for (let e = 0; e < E; e++) comp[l * E + e] = (comp[l * E + e] * m[l] + comp[s * E + e] * m[s]) / (m[l] + m[s]);
          m[l] += m[s];
          this.kill[s] = 1;
          this.stat.dissolved++;
        }
      }
    }
    this.reactInDrops(h);
    // what each changed drop is now
    for (let i = 0; i < n; i++) {
      if (!ch[i]) continue;
      ch[i] = 0;
      if (this.kill[i]) continue;
      const before = this.kind[i];
      this.reclassify(i);
      if (this.kind[i] !== before) this.stat.mixed++;
    }
    // drops too small (from melted powder, a shrinking grain) join a liquid neighbour of their group;
    // drops too big (grown by what dissolved into them) split in two
    for (let i = 0; i < this.n; i++) {
      if (this.kill[i] || phase[i] !== LIQUID) continue;
      const nom = this.nominal(i);
      if (m[i] < 0.6 * nom) {
        let best = -1, bd = Infinity;
        for (let k = 0; k < this.nc[i]; k++) {
          const j = nb[i * MAXN + k];
          if (j >= this.n || this.kill[j] || phase[j] !== LIQUID || K[this.kind[j]].group !== K[this.kind[i]].group) continue;
          if (m[i] + m[j] > 1.35 * this.nominal(j)) continue;
          const dx = x[i * 3] - x[j * 3], dy = x[i * 3 + 1] - x[j * 3 + 1], dz = x[i * 3 + 2] - x[j * 3 + 2], dd = dx * dx + dy * dy + dz * dz;
          if (dd < bd) { bd = dd; best = j; }
        }
        if (best >= 0) this.merge(i, best);
      } else if (m[i] > 1.7 * nom && this.n < this.cap) {
        const half = m[i] / 2;
        m[i] = half;
        const i3 = i * 3, off = this.size * 0.3;
        if (this.add(x[i3] + off * (this.rnd() - 0.5), x[i3 + 1] + off * 0.5, x[i3 + 2] + off * (this.rnd() - 0.5), this.v[i3], this.v[i3 + 1], this.v[i3 + 2], this.kind[i], this.T[i], LIQUID, half, comp.subarray(i * E, i * E + E))) {
          this.T[this.n - 1] = this.T[i];
          this.stat.split++;
        } else m[i] = half * 2;
      }
    }
  }

  /** drop a joins drop b: their masses, mixes and heat together */
  private merge(a: number, b: number) {
    const K = this.table.kinds, E = this.table.count, m = this.m, comp = this.comp;
    const ka = K[this.kind[a]], kb = K[this.kind[b]];
    const Ca = m[a] * ka.cLiquid, Cb = m[b] * kb.cLiquid;
    const mt = m[a] + m[b];
    for (let e = 0; e < E; e++) comp[b * E + e] = (comp[a * E + e] * m[a] + comp[b * E + e] * m[b]) / mt;
    this.T[b] = (this.T[a] * Ca + this.T[b] * Cb) / (Ca + Cb);
    for (let c = 0; c < 3; c++) this.v[b * 3 + c] = (this.v[a * 3 + c] * m[a] + this.v[b * 3 + c] * m[b]) / mt;
    m[b] = mt;
    this.kill[a] = 1;
    this.changed[b] = 1;
    this.reclassify(b);
    this.stat.merged++;
  }

  // ------------------------------------------------------------------------------ drawing

  /** each liquid's surface (one for each group and look: water, oil, molten metal, glass), the grains
   *  as little stones, made again whenever the drops have moved */
  private surfaceAt = -1;
  private waterSteps = 0;
  private ids = new Int32Array(0);
  private surfOf = new Int32Array(0);
  sync() {
    const n = this.n;
    this.spray.sync();
    this.steam.sync();
    this.gas.sync();
    this.clumps.heatView = this.heatView;
    this.clumps.sync();
    if (!n && !this.surfaces.size && !this.grains) return;
    if (this.surfaceAt === this.waterSteps && n) return;
    this.surfaceAt = this.waterSteps;
    const K = this.table.kinds;
    // colours and glow of every drop
    const col = this.colA, glo = this.gloA, g: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const k = K[this.kind[i]], ph = this.phase[i];
      const c = this.heatView ? heatColour(this.T[i]) : ph === LIQUID ? k.color : ph === POWDER ? k.powderColor : k.solidColor;
      col[i * 3] = ((c >> 16) & 255) / 255; col[i * 3 + 1] = ((c >> 8) & 255) / 255; col[i * 3 + 2] = (c & 255) / 255;
      glow(this.heatView ? 0 : this.T[i], g);
      glo[i * 3] = g[0]; glo[i * 3 + 1] = g[1]; glo[i * 3 + 2] = g[2];
    }
    // which surface each liquid or frozen drop is on
    if (this.ids.length < n) { this.ids = new Int32Array(this.cap); this.surfOf = new Int32Array(this.cap); }
    const keys: string[] = [], counts: number[] = [];
    let grains = 0;
    for (let i = 0; i < n; i++) {
      if (this.phase[i] === POWDER) { this.surfOf[i] = -1; grains++; continue; }
      const k = K[this.kind[i]];
      const key = `${k.group}:${k.look}`;
      let s = keys.indexOf(key);
      if (s < 0) { s = keys.length; keys.push(key); counts.push(0); }
      this.surfOf[i] = s;
      counts[s]++;
    }
    const starts: number[] = [];
    let acc = 0;
    for (let s = 0; s < keys.length; s++) { starts.push(acc); acc += counts[s]; }
    const fillAt = [...starts];
    for (let i = 0; i < n; i++) if (this.surfOf[i] >= 0) this.ids[fillAt[this.surfOf[i]]++] = i;
    for (const [key, surf] of this.surfaces) if (!keys.includes(key)) surf.update(this.x, null, 0, col, glo);
    let tris = 0, ms = 0;
    for (let s = 0; s < keys.length; s++) {
      let surf = this.surfaces.get(keys[s]);
      if (!surf) {
        surf = new FluidSurface(this.size, keys[s].split(':')[1] as any);
        this.runRoot.add(surf.mesh);
        this.surfaces.set(keys[s], surf);
      }
      const sid = s, so = this.surfOf;
      surf.update(this.x, this.ids.subarray(starts[s], starts[s] + counts[s]), counts[s], col, glo, this.nb, this.nc, MAXN, (j) => j < n && so[j] === sid);
      tris += surf.triangles; ms += surf.ms;
    }
    // the grains
    if (grains || this.grains) {
      if (!this.grains) {
        const geo = new THREE.IcosahedronGeometry(this.size * 0.5, 0);
        geo.setAttribute('glow', new THREE.InstancedBufferAttribute(new Float32Array(this.cap * 3), 3));
        const mat = lookMaterial('matte') as THREE.MeshStandardMaterial;
        mat.vertexColors = false;
        mat.onBeforeCompile = (sh) => {
          sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 glow;\nvarying vec3 vGlow;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = glow;');
          sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vGlow;').replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vGlow;');
        };
        mat.customProgramCacheKey = () => 'grain-glow';
        this.grains = new THREE.InstancedMesh(geo, mat, this.cap);
        this.grains.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.cap * 3), 3);
        this.grains.frustumCulled = false;
        this.grains.castShadow = true;
        this.grains.receiveShadow = true;
        this.grains.name = 'grains';
        this.grains.raycast = () => {};
        this.runRoot.add(this.grains);
      }
      const im = this.grains, mtx = new THREE.Matrix4(), ga = im.geometry.getAttribute('glow') as THREE.InstancedBufferAttribute;
      const ca = im.instanceColor!;
      let q = 0;
      for (let i = 0; i < n; i++) {
        if (this.phase[i] !== POWDER) continue;
        // (each grain turned its own way, so a heap doesn't look like a grid of the same stone)
        const u = this.uid[i];
        mtx.makeRotationFromEuler(new THREE.Euler(u * 1.3, u * 2.1, u * 0.7));
        mtx.setPosition(this.x[i * 3], this.x[i * 3 + 1], this.x[i * 3 + 2]);
        im.setMatrixAt(q, mtx);
        ca.setXYZ(q, col[i * 3], col[i * 3 + 1], col[i * 3 + 2]);
        ga.setXYZ(q, glo[i * 3], glo[i * 3 + 1], glo[i * 3 + 2]);
        q++;
      }
      im.count = q;
      im.instanceMatrix.needsUpdate = true;
      ca.needsUpdate = true;
      ga.needsUpdate = true;
    }
    this.surfStat.ms += ms;
    this.surfStat.count++;
    this.surfStat.tris = tris;
  }
  private surfStat = { ms: 0, count: 0, tris: 0 };

  dispose() {
    this.spray.dispose();
    this.steam.dispose();
    this.gas.dispose();
    for (const s of this.surfaces.values()) s.dispose();
    this.surfaces.clear();
    if (this.grains) {
      this.grains.removeFromParent();
      this.grains.geometry.dispose();
      (this.grains.material as THREE.Material).dispose();
      this.grains = null;
    }
    this.clumps.dispose();
    this.n = 0;
  }
}

export type { Kind };
