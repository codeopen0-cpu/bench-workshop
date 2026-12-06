// Gas shut in by parts: its pressure, and the push it gives them.
//
// Each step, the space each cloud of gas is in is found by filling outwards from it through a grid
// of small cells, cell by cell, as long as nothing solid is between two cells. A fill that runs on
// past MAX_CELLS (about a litre), or into space already known to be open, is the open room: gas
// there spreads away and pushes on nothing. A fill that stops is a closed space (a bottle with its
// cap on, a cannon's bore with the ball in it): its gas, n moles at T in V, is at nRT/V over the
// air, and each cell face where the fill met a part pushes that part outwards with that pressure on
// the face's area.
//
// A part the gas pushes moves in the same step, and as it moves the space grows and the pressure
// falls (adiabatically: the gas cools as it does work). A cannon's charge goes off in a few ms, far
// shorter than a step, so each pushed part is worked out over the step as a piston: N small steps,
// the pressure falling as the space grows behind it, until it has gone as far as it can before the
// gas gets past it (a ball leaving the muzzle). The push it gets is what that gives it.
//
// Units: cm, g, s; pressures in Pa (1 Pa on 1 cm2 = 10 g*cm/s2).
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { kickAt } from './kicks';
import type { Kind } from './materials';

type RigidBody = RAPIER_NS.RigidBody;

const H = 0.4; // cm: a cell (gaps narrower than this hold gas: a ball in a bore, a lid resting on a cup)
const MAX_CELLS = 15000; // a closed space at most this many cells (about 0.96 L); more: the open room
const BUDGET = 60000; // distance lookups a step, at most (more gas than that waits for the next step)
const OPEN_KEEP = 0.4; // s: space found open is taken as open this long before it is looked at again
const REACH = 30; // cm: how far round the gas the parts are gathered for the fill
const GAMMA = 1.3; // hot gas's ratio of heats (it cools as it expands: T * (V0/V)^(GAMMA-1))
const RGAS = 8.314;
const SUBSTEPS = 48;
const MIN_DP = 200; // Pa: less than this over the air pushes on nothing worth the work
const MIN_CELLS = 8; // a pocket smaller than this (half a mL) between parts that nearly touch: not a space (its gas leaks out)
const DIRS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

export interface ShutHost {
  /** gather the parts in a world box for `solid` (returns how many shapes) */
  solidsAround(lo: number[], hi: number[]): number;
  /** signed distance to the nearest gathered part (inside: below 0; Infinity: none near), the way
   *  out and the body in `out`; `skip`: leave that body out */
  solid(px: number, py: number, pz: number, out: { nx: number; ny: number; nz: number; rb: RigidBody | null } | null, skip?: RigidBody, shift?: { rb: RigidBody; x: number; y: number; z: number }): number;
  log(msg: string, level?: 'info' | 'warn' | 'bad'): void;
  nameOf(rb: RigidBody): string;
  /** the body rests against something fixed (or far heavier) on the side it would be pushed to
   *  (u): that holds it, and takes the push */
  blocked(rb: RigidBody, ux: number, uy: number, uz: number): boolean;
  /** how far (cm, up to max) the body can slide along this unit direction before it hits a part */
  freeAlong(rb: RigidBody, dx: number, dy: number, dz: number, max: number): number;
}

/** the parcels (GasSim's own arrays) */
export interface ShutGas {
  blast(i: number, ux: number, uy: number, uz: number, speed: number, secs: number): void;
  n: number;
  readonly x: Float32Array;
  readonly T: Float32Array;
  readonly m: Float32Array;
  readonly kind: Int32Array;
  readonly room: Int16Array;
  readonly age: Float32Array;
}

/** a closed space this step */
export interface ShutSpace {
  /** cm3 */
  vol: number;
  /** Pa over the air */
  dp: number;
  /** moles of gas in it, its temperature (C), grams of all that is in it */
  mol: number;
  T: number;
  grams: number;
  /** where it is (its first cell) */
  at: [number, number, number];
  /** the parts it pushes on: name, N */
  pushes: { name: string; N: number }[];
}

const key = (ix: number, iy: number, iz: number) => ((ix & 1023) << 20) | ((iy & 1023) << 10) | (iz & 1023);

export class Enclosures {
  time = 0;
  /** the closed spaces this step */
  spaces: ShutSpace[] = [];
  readonly stat = { steps: 0, fills: 0, opened: 0, probes: 0, ms: 0, peak: 0, peakVol: 0, launches: 0, fastest: 0, fastestName: '', blasts: 0 };
  private openUntil = new Map<number, number>();
  private dist = new Map<number, number>();
  private label = new Map<number, number>();
  private q = new Int32Array((MAX_CELLS + 64) * 3);
  private faces: number[] = [];
  private probes = 0;
  private out = { nx: 0, ny: 0, nz: 0, rb: null as RigidBody | null };
  private lastMax = 0;
  private lastLog = -1;
  private toldAt = new Map<number, number>();

  constructor(private host: ShutHost) {}

  /** a cell's distance to the parts (looked up once a step) */
  private D(ix: number, iy: number, iz: number) {
    const k = key(ix, iy, iz);
    let d = this.dist.get(k);
    if (d === undefined) {
      d = this.host.solid((ix + 0.5) * H, (iy + 0.5) * H, (iz + 0.5) * H, null);
      if (!isFinite(d)) d = 1e9;
      this.dist.set(k, d);
      this.probes++;
    }
    return d;
  }

  /** fill out from a cell: the closed space's cell count (its boundary faces in this.faces), or -1: open */
  private fill(sx: number, sy: number, sz: number, rid: number) {
    const q = this.q, label = this.label, faces = this.faces;
    faces.length = 0;
    let head = 0, tail = 0, open = false, starved = false;
    q[0] = sx; q[1] = sy; q[2] = sz; tail = 1;
    label.set(key(sx, sy, sz), rid);
    while (head < tail && !open) {
      const ax = q[head * 3], ay = q[head * 3 + 1], az = q[head * 3 + 2];
      head++;
      const da = this.D(ax, ay, az);
      for (let d = 0; d < 6; d++) {
        const dir = DIRS[d];
        const bx = ax + dir[0], by = ay + dir[1], bz = az + dir[2], kb = key(bx, by, bz);
        const lb = label.get(kb);
        if (lb === rid) continue;
        const db = this.D(bx, by, bz);
        // (nothing solid on the way from one cell's middle to the next: both clear of the parts by
        //  more than the cell between them, together)
        if (db > 0 && da + db > H) {
          if ((lb !== undefined && lb !== -2) || (this.openUntil.get(kb) ?? -1) > this.time || tail >= MAX_CELLS) { open = true; break; }
          // (out of lookups this step: not known either way, so not remembered as open)
          if (this.probes > BUDGET * 1.5) { open = true; starved = true; break; }
          label.set(kb, rid);
          q[tail * 3] = bx; q[tail * 3 + 1] = by; q[tail * 3 + 2] = bz;
          tail++;
        } else faces.push(ax, ay, az, d);
      }
    }
    if (!open) return tail;
    // the open room: every cell it reached is open (for a while)
    const until = this.time + OPEN_KEEP;
    for (let c = 0; c < tail; c++) {
      const k = key(q[c * 3], q[c * 3 + 1], q[c * 3 + 2]);
      label.set(k, -1);
      if (!starved) this.openUntil.set(k, until);
    }
    if (!starved) this.stat.opened++;
    return -1;
  }

  /** each step of the gas (dt, s): the closed spaces, their pressures, their pushes */
  step(g: ShutGas, K: Kind[], dt: number) {
    const t0 = performance.now();
    this.time += dt;
    this.stat.steps++;
    this.spaces = [];
    this.label.clear();
    this.dist.clear();
    this.probes = 0;
    // (forget what was open long ago)
    if (this.openUntil.size > 200000) this.openUntil.clear();
    const n = g.n, x = g.x;
    let any = false;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) {
      if (g.room[i] >= 0) continue;
      any = true;
      for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], x[i * 3 + c]); hi[c] = Math.max(hi[c], x[i * 3 + c]); }
    }
    if (!any) { this.lastMax = 0; return; }
    let prepared = false;
    const regions: { rid: number; cells: number; faces: number[]; seed: [number, number, number]; list: Int32Array }[] = [];
    for (let i = 0; i < n; i++) {
      if (g.room[i] >= 0) continue;
      const ix = Math.floor(x[i * 3] / H), iy = Math.floor(x[i * 3 + 1] / H), iz = Math.floor(x[i * 3 + 2] / H);
      const k = key(ix, iy, iz);
      if (this.label.has(k) || (this.openUntil.get(k) ?? -1) > this.time || this.probes > BUDGET) continue;
      if (!prepared) {
        this.host.solidsAround(lo.map((v) => v - REACH), hi.map((v) => v + REACH));
        prepared = true;
      }
      // (a parcel just inside a part's surface: start from the clearest cell next to it)
      let sx = ix, sy = iy, sz = iz;
      if (this.D(ix, iy, iz) <= 0) {
        let best = 0;
        for (const dir of DIRS) {
          const d = this.D(ix + dir[0], iy + dir[1], iz + dir[2]);
          if (d > best) { best = d; sx = ix + dir[0]; sy = iy + dir[1]; sz = iz + dir[2]; }
        }
        if (best <= 0 || this.label.has(key(sx, sy, sz))) { this.label.set(k, -2); continue; }
      }
      const rid = regions.length;
      this.stat.fills++;
      const cells = this.fill(sx, sy, sz, rid);
      if (cells < 0) { this.label.set(k, -1); continue; }
      if (cells < MIN_CELLS) {
        for (let c = 0; c < cells; c++) this.label.set(key(this.q[c * 3], this.q[c * 3 + 1], this.q[c * 3 + 2]), -3);
        this.label.set(k, -3);
        continue;
      }
      // (the parcel's own cell, if it started next to it, is in that space too)
      if (!this.label.has(k)) this.label.set(k, rid);
      regions.push({ rid, cells, faces: this.faces.slice(), seed: [sx, sy, sz], list: this.q.slice(0, cells * 3) });
    }
    this.stat.probes += this.probes;
    let maxDp = 0;
    for (const r of regions) {
      // what is in it: the gas (above its boiling point: smoke and mist push on nothing)
      let mol = 0, Tsum = 0, grams = 0;
      const members: number[] = [];
      for (let i = 0; i < n; i++) {
        if (g.room[i] >= 0) continue;
        if (this.label.get(key(Math.floor(x[i * 3] / H), Math.floor(x[i * 3 + 1] / H), Math.floor(x[i * 3 + 2] / H))) !== r.rid) continue;
        members.push(i);
        g.age[i] = 0; // (shut in: it doesn't spread away into the room)
        grams += g.m[i];
        const k = K[g.kind[i]];
        if (!(g.T[i] > k.boil) || !(k.molar > 0)) continue;
        const mm = g.m[i] / k.molar;
        mol += mm;
        Tsum += mm * (g.T[i] + 273.15);
      }
      const V0 = r.cells * H * H * H;
      const TK = mol > 0 ? Tsum / mol : 293.15;
      const dp = (mol * RGAS * TK) / (V0 * 1e-6);
      const space: ShutSpace = { vol: V0, dp, mol, T: TK - 273.15, grams, at: [(r.seed[0] + 0.5) * H, (r.seed[1] + 0.5) * H, (r.seed[2] + 0.5) * H], pushes: [] };
      this.spaces.push(space);
      maxDp = Math.max(maxDp, dp);
      if (dp > this.stat.peak) { this.stat.peak = dp; this.stat.peakVol = V0; }
      if (dp < MIN_DP) continue;
      // the faces where it meets parts: each pushes the part it is on, outwards
      const acc = new Map<number, { rb: RigidBody; ax: number; ay: number; az: number; px: number; py: number; pz: number; w: number; gross: number }>();
      const f = r.faces, out = this.out;
      for (let j = 0; j < f.length; j += 4) {
        const dir = DIRS[f[j + 3]];
        const px = (f[j] + 0.5 + dir[0] * 0.5) * H, py = (f[j + 1] + 0.5 + dir[1] * 0.5) * H, pz = (f[j + 2] + 0.5 + dir[2] * 0.5) * H;
        out.rb = null;
        this.host.solid(px, py, pz, out);
        const rb = out.rb as RigidBody | null;
        if (!rb || !rb.isDynamic()) continue;
        let a = acc.get(rb.handle);
        if (!a) { a = { rb, ax: 0, ay: 0, az: 0, px: 0, py: 0, pz: 0, w: 0, gross: 0 }; acc.set(rb.handle, a); }
        a.gross += H * H;
        a.ax += dir[0] * H * H; a.ay += dir[1] * H * H; a.az += dir[2] * H * H;
        a.px += px; a.py += py; a.pz += pz; a.w++;
      }
      // each part pushed: worked out over the step as pistons, all together (the same gas pushes on
      // them all, for as long as it is shut in: a ball's barrel on a flying drone is pushed back only
      // while the ball is still in it, which keeps the kick back equal to the ball's)
      let grown = 0, outAt: [number, number, number] | null = null, outDp = 0;
      let jx = 0, jy = 0, jz = 0;
      const movers: { rb: RigidBody; ux: number; uy: number; uz: number; A: number; mass: number; v0: number; L: number; burp: boolean; a: { px: number; py: number; pz: number; w: number }; s: number; v: number; why: string }[] = [];
      for (const a of acc.values()) {
        const A = Math.hypot(a.ax, a.ay, a.az);
        if (A < 0.02) continue;
        // (a body with the gas all round it is pushed the same from every side: what is left over
        //  is the grid's roughness, not a push. Only a real share of its gas side counts: a lid over
        //  an opening, a ball in a bore)
        if (A < 0.25 * a.gross) continue;
        let ux = a.ax / A, uy = a.ay / A, uz = a.az / A;
        const rb = a.rb, mass = Math.max(0.01, rb.mass());
        // (the grid's faces only point along x, y and z: a ball in a bore tilted 15 degrees summed to
        //  straight along x, hit the bore's wall and came out at 20. A hard push goes the way the part
        //  can actually go: of the ways within 45 degrees of the faces' sum, those it can slide
        //  furthest along without hitting anything (a bore's length, a neck, up off a pot), averaged)
        if (dp > 20000) [ux, uy, uz] = this.freeWay(rb, ux, uy, uz);
        // (pushed against the bench, or a fixed part: that takes it, and it stays put)
        if (this.host.blocked(rb, ux, uy, uz)) {
          space.pushes.push({ name: `${this.host.nameOf(rb)} (held)`, N: dp * A * 1e-4 });
          continue;
        }
        const lv = rb.linvel();
        const v0 = lv.x * ux + lv.y * uy + lv.z * uz;
        // (how far it can go before the gas gets past it: the space filled again with it moved
        //  further and further, until the gas leaks out)
        let L = 0.5 * H;
        this.why = '';
        for (let tryS = H; tryS <= 64; tryS *= 2) {
          if (this.probes > BUDGET || !this.closedIfMoved(r.list, r.cells, rb, ux, uy, uz, tryS, A)) break;
          L = tryS;
        }
        if (L >= H && L < 64 && this.probes <= BUDGET && this.closedIfMoved(r.list, r.cells, rb, ux, uy, uz, L * 1.5, A)) L *= 1.5;
        // (gaps narrower than about two cells hold gas here, so a seal that breaks within three cells
        //  of travel is one that breaks as soon as it moves)
        const burp = L <= 3 * H;
        if (burp && dp > 100000 && this.time - (this.toldAt.get(-rb.handle - 100000) ?? -1) > 0.5) {
          this.toldAt.set(-rb.handle - 100000, this.time);
          console.info(`[gas] ${this.host.nameOf(rb)}: ${(dp / 1000).toFixed(0)} kPa behind it, but it lets the gas out after ${L.toFixed(1)} cm along (${ux.toFixed(2)}, ${uy.toFixed(2)}, ${uz.toFixed(2)}) (${this.why || 'leaks at once'}): only a hop`);
        }
        movers.push({ rb, ux, uy, uz, A, mass, v0, L, burp, a, s: 0, v: v0, why: this.why });
      }
      // (they move apart as the gas pushes them: once they have, between them, gone as far as the
      //  freest of them can, the gas gets out, and stops pushing on all of them)
      let Lmin = Infinity;
      for (const m of movers) Lmin = Math.min(Lmin, m.L);
      const h = dt / SUBSTEPS;
      let opened = false;
      for (let k = 0; k < SUBSTEPS && movers.length; k++) {
        let went = 0, more = 0;
        for (const m of movers) { const s = Math.max(0, m.s); went += s; more += m.A * s; }
        if (went >= Lmin) { opened = true; break; }
        const P = dp * Math.pow(V0 / (V0 + more), GAMMA);
        for (const m of movers) {
          m.v += ((P * m.A * 10) / m.mass) * h;
          m.s += m.v * h;
        }
      }
      if (!opened) { let went = 0; for (const m of movers) went += Math.max(0, m.s); opened = went >= Lmin; }
      // (the gas gets out past the one that went furthest for how far it could go)
      let opener: (typeof movers)[number] | null = null;
      for (const m of movers) if (!opener || m.s / m.L > opener.s / opener.L) opener = m;
      if (movers.length > 1 && opened) console.info(`[gas] ${movers.length} parts pushed apart by one shut-in space: ${movers.map((m) => `${this.host.nameOf(m.rb)} ${((m.v - m.v0) / 100).toFixed(2)} m/s`).join(', ')}; the gas got out past ${opener ? this.host.nameOf(opener.rb) : '?'}`);
      for (const m of movers) {
        const { rb, ux, uy, uz, A, mass, v0, L, burp, a } = m;
        const s = m.s, v = m.v;
        this.why = m.why;
        const lv = rb.linvel();
        // (it lets the gas out as soon as it moves, a lid resting on a pot, a cup upside down on the
        //  bench: a hop, and the gas gets out under it)
        const dv = Math.min(burp ? 60 : 60000, v - v0);
        if (!(dv > 0)) continue;
        // (it went as far as it can this step: the gas gets past it, out the way it went)
        if (opened && m === opener && dp > 20000 && dp > outDp) { outAt = [ux, uy, uz]; outDp = dp * Math.pow(V0 / (V0 + A * L), GAMMA); }
        const J = mass * dv;
        const cp = { x: a.px / a.w, y: a.py / a.w, z: a.pz / a.w };
        kickAt(rb, { x: ux * J, y: uy * J, z: uz * J }, cp);
        jx += ux * J; jy += uy * J; jz += uz * J;
        grown += A * Math.max(0, Math.min(s, L));
        const N = (dp * A * 1e-4);
        space.pushes.push({ name: this.host.nameOf(rb), N });
        const speed = Math.hypot(lv.x + ux * dv, lv.y + uy * dv, lv.z + uz * dv);
        // (fast: the sim turns swept collision checks on for it once it is out and flying free,
        //  sim.ts fastPiecesCcd: on at once, it stuck in the bore it was sliding along)
        if (dv > 150) {
          this.stat.launches++;
          if (speed > this.stat.fastest) { this.stat.fastest = speed; this.stat.fastestName = this.host.nameOf(rb); }
          const last = this.toldAt.get(rb.handle) ?? -1;
          if (this.time - last > 0.5) {
            this.toldAt.set(rb.handle, this.time);
            this.host.log(`gas: the pressure behind ${this.host.nameOf(rb)} (${(dp / 1000).toFixed(0)} kPa over the air in ${V0.toFixed(1)} mL, ${N.toFixed(N < 10 ? 1 : 0)} N on it, free to go ${L.toFixed(1)} cm before the gas gets past it) threw it at ${(speed / 100).toFixed(1)} m/s`);
            console.info(`[gas] ${this.host.nameOf(rb)}: free to go ${L.toFixed(1)} cm (${this.why || 'still shut in at the most looked at'}), ${A.toFixed(2)} cm2 pushed on, ${mass.toFixed(1)} g, ${(dv / 100).toFixed(1)} m/s more`);
          }
        }
      }
      // the kick back: what the gas threw out, it pushed the other way on what holds it (a closed
      // space pushes equally every way: all its pushes add up to nothing). That goes to the biggest
      // part round the space that can move, a barrel on a flying drone, a loose bottle; a part
      // standing on the bench or fixed takes it and stays put. (Its walls push each other out and
      // cancel, so above it never counts as pushed itself)
      const J = Math.hypot(jx, jy, jz);
      if (J > 0) {
        const pushed = new Set(movers.map((m) => m.rb.handle));
        let back: (typeof acc extends Map<number, infer T> ? T : never) | null = null;
        for (const a of acc.values()) if (!pushed.has(a.rb.handle) && (!back || a.w > back.w)) back = a;
        if (back && !this.host.blocked(back.rb, -jx / J, -jy / J, -jz / J)) {
          kickAt(back.rb, { x: -jx, y: -jy, z: -jz }, { x: back.px / back.w, y: back.py / back.w, z: back.pz / back.w });
          const dv = J / Math.max(0.01, back.rb.mass());
          if (dv > 20 && this.time - (this.toldAt.get(-back.rb.handle - 1) ?? -1) > 0.5) {
            this.toldAt.set(-back.rb.handle - 1, this.time);
            console.info(`[gas] kick back: ${this.host.nameOf(back.rb)} pushed back ${(dv / 100).toFixed(2)} m/s (${(J / 1e5).toFixed(3)} N s, as much as the gas threw the other way)`);
          }
        }
      }
      // the gas did work: it cools as it expands
      if (grown > 0 && mol > 0) {
        const f2 = Math.pow(V0 / (V0 + grown), GAMMA - 1);
        for (const i of members) if (g.T[i] > K[g.kind[i]].boil) g.T[i] = (g.T[i] + 273.15) * f2 - 273.15;
      }
      // it got out: a blast of gas and smoke the way the part went (as fast as what was left of the
      // pressure throws it, about: the square root of 2 dp over the gas's density)
      if (outAt) {
        const speed = Math.min(2500, 150 + 6 * Math.sqrt(outDp / 1000) * 10);
        for (const i of members) g.blast(i, outAt[0], outAt[1], outAt[2], speed, 0.35);
        this.stat.blasts++;
        console.info(`[gas] blast: the shut-in gas (${(outDp / 1000).toFixed(0)} kPa over the air when it got out) blew ${members.length} parcels out at about ${(speed / 100).toFixed(1)} m/s`);
      }
    }
    // (a space that had pressure in it and now has none: the gas got out)
    if (this.lastMax > 5000 && maxDp < this.lastMax * 0.3) this.host.log(`gas: the gas that was shut in (${(this.lastMax / 1000).toFixed(0)} kPa over the air) got out`);
    this.lastMax = maxDp;
    // (now and then, the biggest closed space)
    if (maxDp > 2000 && this.time - this.lastLog > 1) {
      this.lastLog = this.time;
      const s = this.spaces.reduce((a, b) => (b.dp > a.dp ? b : a));
      console.info(`[gas] shut in: ${s.vol.toFixed(1)} mL at (${s.at.map((v) => v.toFixed(1)).join(', ')}): ${s.grams.toFixed(2)} g in it (${s.mol.toFixed(4)} mol of gas at ${Math.round(s.T)} C), ${(s.dp / 1000).toFixed(1)} kPa over the air; pushing ${s.pushes.map((p) => `${p.name} ${p.N.toFixed(1)} N`).join(', ') || 'only fixed parts'}`);
    }
    this.stat.ms += performance.now() - t0;
  }

  /** the way a pushed part can go, near u: rings of directions 5-45 degrees round it, each slid along
   *  (a shape cast); the ways it goes furthest (within 10 % of the best) averaged. All equally free
   *  (nothing near): u itself */
  private freeWay(rb: RigidBody, ux: number, uy: number, uz: number): [number, number, number] {
    const MAX = 12;
    // directions in rings round a direction d, at these angles (degrees), n round each ring
    const cone = (d: number[], degs: number[], n: number) => {
      const [dx, dy, dz] = d;
      // (two directions square to d, the first towards world up where it can be)
      let ex = -dy * dx, ey = 1 - dy * dy, ez = -dy * dz;
      let el = Math.hypot(ex, ey, ez);
      if (el < 0.1) { ex = 1 - dx * dx; ey = -dx * dy; ez = -dx * dz; el = Math.hypot(ex, ey, ez); }
      ex /= el; ey /= el; ez /= el;
      const fx = dy * ez - dz * ey, fy = dz * ex - dx * ez, fz = dx * ey - dy * ex;
      const out: number[][] = [[dx, dy, dz]];
      for (const deg of degs) {
        const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180);
        for (let k = 0; k < n; k++) {
          const a = (k * 2 * Math.PI) / n, ca = Math.cos(a) * s, sa = Math.sin(a) * s;
          out.push([dx * c + ex * ca + fx * sa, dy * c + ey * ca + fy * sa, dz * c + ez * ca + fz * sa]);
        }
      }
      return out;
    };
    // the middle of the ways it goes furthest (within `keep` of the best)
    const middle = (dirs: number[][], free: number[], keep: number) => {
      const best = Math.max(...free);
      let sx = 0, sy = 0, sz = 0;
      for (let i = 0; i < dirs.length; i++) if (free[i] >= best * keep) { sx += dirs[i][0]; sy += dirs[i][1]; sz += dirs[i][2]; }
      const l = Math.hypot(sx, sy, sz);
      return [sx / l, sy / l, sz / l];
    };
    // coarse, 5 degree steps out to 45; then fine, 1 degree steps round what that found (the ways
    // a ball gets out of a bore make a cone only a degree or two wide: the coarse steps alone came
    // out 3 degrees off, 4 cm high at 65 cm)
    const dirs = cone([ux, uy, uz], [5, 10, 15, 20, 25, 30, 35, 40, 45], 12);
    const free = dirs.map((d) => this.host.freeAlong(rb, d[0], d[1], d[2], MAX));
    let best = Math.max(...free);
    if (best <= free[0] * 1.1 || best < 0.5) return [ux, uy, uz];
    const rough = middle(dirs, free, 0.9);
    const fine = cone(rough, [1, 2, 3, 4, 5, 6], 12);
    const ffree = fine.map((d) => this.host.freeAlong(rb, d[0], d[1], d[2], MAX));
    best = Math.max(best, ...ffree);
    const m = middle(fine, ffree, 0.97);
    const out: [number, number, number] = [m[0], m[1], m[2]];
    if (this.time - (this.toldAt.get(-rb.handle - 200000) ?? -1) > 0.5) this.toldAt.set(-rb.handle - 200000, this.time);
    else return out;
    console.info(`[gas] ${this.host.nameOf(rb)}: pushed along (${out.map((v) => v.toFixed(2)).join(', ')}), ${(Math.acos(Math.min(1, out[0] * ux + out[1] * uy + out[2] * uz)) * 180 / Math.PI).toFixed(1)} degrees from the grid's (${ux.toFixed(2)}, ${uy.toFixed(2)}, ${uz.toFixed(2)}): free for ${best.toFixed(1)} cm that way, ${free[0].toFixed(1)} cm the grid's way`);
    return out;
  }

  /** would the space (its cells) still be closed with this body moved s cm along u? A fill again
   *  with the body there: closed if it stays within what the space would grow to, A*s more. */
  private moved = new Map<number, number>();
  private seen2 = new Set<number>();
  private q2 = new Int32Array((MAX_CELLS + 64) * 3);
  private why = '';
  private closedIfMoved(list: Int32Array, n: number, rb: RigidBody, ux: number, uy: number, uz: number, s: number, A: number) {
    const dist = this.moved, seen = this.seen2, q = this.q2;
    dist.clear();
    seen.clear();
    const shift = { rb, x: ux * s, y: uy * s, z: uz * s };
    const D2 = (ix: number, iy: number, iz: number) => {
      const k = key(ix, iy, iz);
      let d = dist.get(k);
      if (d === undefined) {
        d = this.host.solid((ix + 0.5) * H, (iy + 0.5) * H, (iz + 0.5) * H, null, undefined, shift);
        if (!isFinite(d)) d = 1e9;
        dist.set(k, d);
        this.probes++;
      }
      return d;
    };
    // (a round body's net push is over less than the bore it moves along: room for that, and more;
    //  gas that has got out fills without end, so it reaches any limit)
    const cap = Math.min(MAX_CELLS, Math.ceil(1.5 * n + ((A * s) / (H * H * H)) * 4 + 60));
    let tail = 0;
    for (let c = 0; c < n && !tail; c++) {
      if (D2(list[c * 3], list[c * 3 + 1], list[c * 3 + 2]) > 0) {
        q[0] = list[c * 3]; q[1] = list[c * 3 + 1]; q[2] = list[c * 3 + 2];
        seen.add(key(q[0], q[1], q[2]));
        tail = 1;
      }
    }
    if (!tail) { this.why = `at ${s} cm nothing of the space is left clear`; return false; }
    let head = 0;
    while (head < tail) {
      const ax = q[head * 3], ay = q[head * 3 + 1], az = q[head * 3 + 2];
      head++;
      const da = D2(ax, ay, az);
      for (const dir of DIRS) {
        const bx = ax + dir[0], by = ay + dir[1], bz = az + dir[2], kb = key(bx, by, bz);
        if (seen.has(kb)) continue;
        const db = D2(bx, by, bz);
        if (!(db > 0 && da + db > H)) continue;
        if (tail >= cap || this.probes > BUDGET * 1.5) { this.why = `at ${s} cm the gas reached ${tail} cells (it would fill ${cap} if still shut in)${this.probes > BUDGET * 1.5 ? ', out of lookups' : ''}`; return false; }
        seen.add(kb);
        q[tail * 3] = bx; q[tail * 3 + 1] = by; q[tail * 3 + 2] = bz;
        tail++;
      }
    }
    return true;
  }

  /** for the 5 s report */
  report() {
    const s = this.stat;
    if (!s.steps) return '';
    const line = `closed spaces: ${s.fills} fills (${s.opened} open), ${Math.round(s.probes / s.steps)} lookups and ${(s.ms / s.steps).toFixed(2)} ms a step; most pressure ${(s.peak / 1000).toFixed(1)} kPa over the air${s.peak > 0 ? ` (in ${s.peakVol.toFixed(1)} mL)` : ''}${s.launches ? `; ${s.launches} hard pushes, fastest ${s.fastestName} at ${(s.fastest / 100).toFixed(1)} m/s` : ''}${s.blasts ? `; ${s.blasts} blasts of gas let out` : ''}`;
    s.steps = 0; s.fills = 0; s.opened = 0; s.probes = 0; s.ms = 0; s.peak = 0; s.peakVol = 0; s.launches = 0; s.fastest = 0; s.fastestName = ''; s.blasts = 0;
    return line;
  }
}
