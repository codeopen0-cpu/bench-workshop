// Solid pieces of the drops' stuff: a casting, once the metal poured into a mould has frozen right
// through; an ice cube; a block of zinc put in before the run. Each is a rigid body like any part (it
// rests in its mould, can be tipped out, picked up, dropped in water: ice floats, brass sinks), made of
// the little cells it froze from. Each cell keeps its own temperature and mix: heat flows between
// cells, out to the air and into what the piece touches, and a cell that melts again comes off as a
// drop (an ice cube melting away in warm water, a piece of copper going back into the crucible).
//
// Its shape for the physics: boxes over its cells (neighbouring cells merged into as few boxes as
// will cover them); for the eye: a smooth surface wrapped round its cells (fluidSurface.ts), coloured
// by what each is and glowing as hot as it is.
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { FluidSurface } from './fluidSurface';
import type { HeatSim } from './heat';
import { AIR_T, glow, heatInto, HEAT_BOILED, HEAT_MELTED, SIGMA, type MaterialTable } from './materials';

type R = typeof RAPIER_NS;
type RigidBody = RAPIER_NS.RigidBody;
type Collider = RAPIER_NS.Collider;

/** one cell of a piece, as it starts */
export interface CellIn {
  /** where it is, in the piece's own frame */
  x: number;
  y: number;
  z: number;
  kind: number;
  T: number;
  m: number;
  comp: Float32Array;
}

const H_AIR = 0.001;
const H_TOUCH = 0.05;

export class Clump {
  rb: RigidBody;
  cols: Collider[] = [];
  n = 0;
  /** each cell: where it is in the piece's frame, what it is, its temperature, how much is melted, its mass, its mix */
  lp: Float32Array;
  kind: Uint16Array;
  T: Float32Array;
  f: Float32Array;
  b: Float32Array;
  m: Float64Array;
  comp: Float32Array;
  /** heat into each cell this step, J */
  Q: Float64Array;
  /** each cell's grid place (for finding the cell at a point) and its neighbours (for heat) */
  private cell = new Map<number, number>();
  private nbA: Int32Array = new Int32Array(0);
  private nbB: Int32Array = new Int32Array(0);
  private faces: Uint8Array = new Uint8Array(0);
  /** the grid's offset in the piece's frame */
  private o = [0, 0, 0];
  readonly root = new THREE.Group();
  surface: FluidSurface | null = null;
  /** its shape needs making again (cells came off) */
  dirty = false;
  colourAt = -1;
  /** when it was made (run time, s): for a moment it can't be flung (it may start a hair inside its mould) */
  born = -1;
  name: string;

  constructor(private set: ClumpSet, cells: CellIn[], rb: RigidBody, name: string) {
    const N = cells.length, E = set.table.count;
    this.rb = rb;
    this.name = name;
    this.lp = new Float32Array(N * 3);
    this.kind = new Uint16Array(N);
    this.T = new Float32Array(N);
    this.f = new Float32Array(N);
    this.b = new Float32Array(N);
    this.m = new Float64Array(N);
    this.comp = new Float32Array(N * E);
    this.Q = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const c = cells[i];
      this.lp[i * 3] = c.x; this.lp[i * 3 + 1] = c.y; this.lp[i * 3 + 2] = c.z;
      this.kind[i] = c.kind; this.T[i] = Math.min(c.T, set.table.kinds[c.kind].melt); this.f[i] = 0; this.m[i] = c.m;
      this.comp.set(c.comp.subarray(0, E), i * E);
    }
    this.n = N;
    this.root.name = name;
  }

  get mass() {
    let s = 0;
    for (let i = 0; i < this.n; i++) s += this.m[i];
    return s;
  }

  /** the grid key of a point in the piece's frame */
  private key(x: number, y: number, z: number) {
    const d = this.set.size;
    return (((Math.round((x - this.o[0]) / d) + 512) & 1023) << 20) | (((Math.round((y - this.o[1]) / d) + 512) & 1023) << 10) | ((Math.round((z - this.o[2]) / d) + 512) & 1023);
  }

  /** Its cells into the grid, its boxes for the physics, its neighbours for heat. */
  build(R: R, world: RAPIER_NS.World) {
    const d = this.set.size, n = this.n, lp = this.lp;
    // (the grid set where the cells best line up with it)
    for (let a = 0; a < 3; a++) {
      let sx = 0, sy = 0;
      for (let i = 0; i < n; i++) { const ang = (lp[i * 3 + a] / d) * Math.PI * 2; sx += Math.cos(ang); sy += Math.sin(ang); }
      this.o[a] = (Math.atan2(sy, sx) / (Math.PI * 2)) * d;
    }
    this.cell.clear();
    for (let i = 0; i < n; i++) {
      const k = this.key(lp[i * 3], lp[i * 3 + 1], lp[i * 3 + 2]);
      if (!this.cell.has(k)) this.cell.set(k, i);
    }
    // neighbours (heat): cells within 1.3 spacings; and how many of its six sides are open to the air
    const A: number[] = [], B: number[] = [];
    const cnt = new Uint8Array(n);
    const r2 = (1.3 * d) ** 2;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = lp[i * 3] - lp[j * 3], dy = lp[i * 3 + 1] - lp[j * 3 + 1], dz = lp[i * 3 + 2] - lp[j * 3 + 2];
        if (dx * dx + dy * dy + dz * dz < r2) { A.push(i); B.push(j); cnt[i]++; cnt[j]++; }
      }
    }
    this.nbA = Int32Array.from(A);
    this.nbB = Int32Array.from(B);
    // (open sides: on the grid, the six next places with no cell in them. Counting near cells instead
    //  found almost none open: frozen drops don't sit on a grid, and the diagonal ones counted too)
    const gx = (k: number) => ((k >> 20) & 1023) - 512, gy = (k: number) => ((k >> 10) & 1023) - 512, gz = (k: number) => (k & 1023) - 512;
    const K = (x: number, y: number, z: number) => (((x + 512) & 1023) << 20) | (((y + 512) & 1023) << 10) | ((z + 512) & 1023);
    this.faces = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const k = this.key(lp[i * 3], lp[i * 3 + 1], lp[i * 3 + 2]), x = gx(k), y = gy(k), z = gz(k);
      let open = 0;
      for (const [a, b, c] of SIX) if (!this.cell.has(K(x + a, y + b, z + c))) open++;
      this.faces[i] = open;
    }
    void cnt;
    // boxes: cells merged along x, then rows along z, then layers along y
    for (const c of this.cols) world.removeCollider(c, false);
    this.cols = [];
    this.colBox.clear();
    const occ = new Map<number, boolean>();
    for (const k of this.cell.keys()) occ.set(k, true);
    const used = new Set<number>();
    const keys = [...occ.keys()].sort((a, b) => a - b);
    const boxes: [number, number, number, number, number, number][] = [];
    for (const k0 of keys) {
      if (used.has(k0)) continue;
      const x0 = gx(k0), y0 = gy(k0), z0 = gz(k0);
      let x1 = x0;
      while (occ.has(K(x1 + 1, y0, z0)) && !used.has(K(x1 + 1, y0, z0))) x1++;
      let z1 = z0;
      const rowFree = (z: number, y: number) => { for (let x = x0; x <= x1; x++) if (!occ.has(K(x, y, z)) || used.has(K(x, y, z))) return false; return true; };
      while (rowFree(z1 + 1, y0)) z1++;
      let y1 = y0;
      const layerFree = (y: number) => { for (let z = z0; z <= z1; z++) if (!rowFree(z, y)) return false; return true; };
      while (layerFree(y1 + 1)) y1++;
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) used.add(K(x, y, z));
      boxes.push([x0, y0, z0, x1, y1, z1]);
    }
    const M = this.mass;
    let vol = 0;
    for (const b of boxes) vol += (b[3] - b[0] + 1) * (b[4] - b[1] + 1) * (b[5] - b[2] + 1) * d * d * d;
    const rho = M / Math.max(1e-6, vol);
    // (a hair smaller than the cells: it froze touching its mould, and mustn't start inside it)
    const shrink = 0.12 * d;
    this.boxList = boxes;
    for (const b of boxes) {
      const hx = ((b[3] - b[0] + 1) * d) / 2 - shrink, hy = ((b[4] - b[1] + 1) * d) / 2 - shrink, hz = ((b[5] - b[2] + 1) * d) / 2 - shrink;
      const cx = this.o[0] + ((b[0] + b[3]) / 2) * d, cy = this.o[1] + ((b[1] + b[4]) / 2) * d, cz = this.o[2] + ((b[2] + b[5]) / 2) * d;
      const desc = R.ColliderDesc.cuboid(Math.max(0.02, hx), Math.max(0.02, hy), Math.max(0.02, hz)).setTranslation(cx, cy, cz)
        .setDensity(rho * ((hx + shrink) * (hy + shrink) * (hz + shrink)) / Math.max(1e-6, hx * hy * hz)).setFriction(0.6).setRestitution(0.1);
      const col = world.createCollider(desc, this.rb);
      this.colBox.set(col.handle, this.cols.length);
      this.cols.push(col);
    }
    this.rb.wakeUp();
    this.boxes = boxes.length;
    this.dirty = false;
    this.makeLook();
  }
  boxes = 0;
  private touchedOnce = new Set<number>();
  /** its boxes on the grid [x0,y0,z0,x1,y1,z1], and which box each collider is */
  private boxList: number[][] = [];
  private colBox = new Map<number, number>();

  /** the cell at (or nearest) a world point, within a spacing; -1: none */
  cellAt(x: number, y: number, z: number) {
    const t = this.rb.translation(), q = this.rb.rotation();
    const v = this.set.tmpV.set(x - t.x, y - t.y, z - t.z).applyQuaternion(this.set.tmpQ.set(-q.x, -q.y, -q.z, q.w));
    const d = this.set.size;
    // (the cell it is in, or the nearest beside it)
    const k = this.key(v.x, v.y, v.z);
    const at = this.cell.get(k);
    if (at !== undefined) return at;
    let best = -1, bd = (1.6 * d) ** 2;
    for (const off of OFFS) {
      const j = this.cell.get(this.key(v.x + off[0] * d, v.y + off[1] * d, v.z + off[2] * d));
      if (j === undefined) continue;
      const dx = this.lp[j * 3] - v.x, dy = this.lp[j * 3 + 1] - v.y, dz = this.lp[j * 3 + 2] - v.z, dd = dx * dx + dy * dy + dz * dz;
      if (dd < bd) { bd = dd; best = j; }
    }
    return best;
  }

  /** a cell's place in the world, and how fast it moves there */
  worldOf(i: number, out: THREE.Vector3, vel?: THREE.Vector3) {
    const t = this.rb.translation(), q = this.rb.rotation();
    out.set(this.lp[i * 3], this.lp[i * 3 + 1], this.lp[i * 3 + 2]).applyQuaternion(this.set.tmpQ.set(q.x, q.y, q.z, q.w)).add(this.set.tmpV.set(t.x, t.y, t.z));
    if (vel) {
      const lv = this.rb.linvel(), av = this.rb.angvel(), c = this.rb.worldCom();
      const rx = out.x - c.x, ry = out.y - c.y, rz = out.z - c.z;
      vel.set(lv.x + av.y * rz - av.z * ry, lv.y + av.z * rx - av.x * rz, lv.z + av.x * ry - av.y * rx);
    }
    return out;
  }

  /** a cell is gone (melted off, dissolved): the last takes its place */
  remove(i: number) {
    const last = this.n - 1, E = this.set.table.count;
    if (i !== last) {
      for (let c = 0; c < 3; c++) this.lp[i * 3 + c] = this.lp[last * 3 + c];
      this.kind[i] = this.kind[last]; this.T[i] = this.T[last]; this.f[i] = this.f[last]; this.b[i] = this.b[last];
      this.m[i] = this.m[last]; this.Q[i] = this.Q[last];
      this.comp.copyWithin(i * E, last * E, last * E + E);
    }
    this.n--;
    this.dirty = true;
  }

  /** what it looks like: a surface round its cells, in its own frame */
  makeLook() {
    const n = this.n, K = this.set.table.kinds;
    // (its look: that of most of its cells)
    const tally = new Map<string, number>();
    for (let i = 0; i < n; i++) { const l = K[this.kind[i]].look; tally.set(l, (tally.get(l) ?? 0) + this.m[i]); }
    let look = 'matte', best = -1;
    for (const [l, w] of tally) if (w > best) { best = w; look = l; }
    if (!this.surface || this.surface.look !== look) {
      this.surface?.dispose();
      this.surface = new FluidSurface(this.set.size * 1.02, look as any, true);
      this.surface.mesh.userData.clump = this;
      this.root.add(this.surface.mesh);
    }
    const col = this.set.colTmp(n), glo = this.set.gloTmp(n);
    this.colours(col, glo);
    this.surface.update(this.lp, null, n, col, glo);
    this.colourAt = -1;
  }

  colours(col: Float32Array, glo: Float32Array) {
    const K = this.set.table.kinds, g: [number, number, number] = [0, 0, 0];
    const heatView = this.set.heatView;
    for (let i = 0; i < this.n; i++) {
      const k = K[this.kind[i]];
      const c = heatView ? heatColour(this.T[i]) : k.solidColor;
      col[i * 3] = ((c >> 16) & 255) / 255; col[i * 3 + 1] = ((c >> 8) & 255) / 255; col[i * 3 + 2] = (c & 255) / 255;
      glow(heatView ? 0 : this.T[i], g);
      glo[i * 3] = g[0]; glo[i * 3 + 1] = g[1]; glo[i * 3 + 2] = g[2];
    }
  }

  sync(frame: number) {
    const t = this.rb.translation(), q = this.rb.rotation();
    this.root.position.set(t.x, t.y, t.z);
    this.root.quaternion.set(q.x, q.y, q.z, q.w);
    // (its glow, as it cools: a few times a second)
    if (this.surface && frame - this.colourAt >= 8) {
      this.colourAt = frame;
      const col = this.set.colTmp(this.n), glo = this.set.gloTmp(this.n);
      this.colours(col, glo);
      this.surface.recolour(this.lp, this.n, col, glo);
    }
  }

  /** heat inside it (between its cells), to the air or a furnace's chamber, and to the parts it touches */
  heat(h: number, heat: HeatSim | null) {
    const K = this.set.table.kinds, d = this.set.size, T = this.T, Q = this.Q;
    // between its cells
    for (let p = 0; p < this.nbA.length; p++) {
      const i = this.nbA[p], j = this.nbB[p];
      if (i >= this.n || j >= this.n) continue;
      const ki = K[this.kind[i]], kj = K[this.kind[j]];
      const k = (2 * ki.k * kj.k) / Math.max(1e-9, ki.k + kj.k);
      const Ci = this.m[i] * ki.cSolid, Cj = this.m[j] * kj.cSolid, Cr = (Ci * Cj) / (Ci + Cj);
      // (each pair at most 6% of the way to even per step: with a dozen neighbours a cell still can't
      //  swing past them. 15% let one cell overshoot back and forth, pinned at its melting point)
      const a = Math.min(0.06, (k * d * h) / Cr);
      const q = a * Cr * (T[j] - T[i]);
      Q[i] += q; Q[j] -= q;
    }
    // to the air (or a furnace's hot chamber) from its open sides
    const v = this.set.tmpW;
    for (let i = 0; i < this.n; i++) {
      if (!this.faces[i]) continue;
      const k = K[this.kind[i]];
      this.worldOf(i, v);
      const z = heat?.zoneAt(v.x, v.y, v.z);
      const amb = z ? z.T : AIR_T, Tk = T[i] + 273.15, Ta = amb + 273.15;
      const A = this.faces[i] * d * d;
      let q = (H_AIR * (T[i] - amb) + k.emissivity * SIGMA * (Tk ** 4 - Ta ** 4)) * A * h;
      const most = 0.3 * this.m[i] * k.cSolid * Math.abs(T[i] - amb);
      if (Math.abs(q) > most) q = Math.sign(q) * most;
      Q[i] -= q;
    }
    // to the parts it touches (a mould, a crucible, the hot plate)
    if (heat) {
      const w = this.set.world;
      const once = this.touchedOnce;
      once.clear();
      for (const c1 of this.cols) {
        w.contactPairsWith(c1, (c2) => {
          const rb2 = c2.parent();
          if (!rb2 || rb2.handle === this.rb.handle || this.set.byBody.has(rb2.handle)) return;
          w.contactPair(c1, c2, (mf, flipped) => {
            let touching = false;
            for (let k = 0; k < mf.numContacts(); k++) if (mf.contactDist(k) < 0.05) { touching = true; break; }
            if (!touching) return;
            // (the whole face of the box that rests against the part: every cell on it, not only the
            //  few points the physics keeps. A casting lying in its mould touches it along its bottom)
            const bi = this.colBox.get(c1.handle);
            if (bi === undefined) return;
            const bx = this.boxList[bi];
            const nw = mf.normal();
            const q = this.rb.rotation();
            const ln = this.set.tmpV.set(nw.x, nw.y, nw.z).applyQuaternion(this.set.tmpQ.set(-q.x, -q.y, -q.z, q.w));
            if (flipped) ln.negate();
            const ax = Math.abs(ln.x) >= Math.abs(ln.y) && Math.abs(ln.x) >= Math.abs(ln.z) ? 0 : Math.abs(ln.y) >= Math.abs(ln.z) ? 1 : 2;
            const pos = (ax === 0 ? ln.x : ax === 1 ? ln.y : ln.z) > 0;
            const lo = [bx[0], bx[1], bx[2]], hi = [bx[3], bx[4], bx[5]];
            if (pos) lo[ax] = hi[ax]; else hi[ax] = lo[ax];
            const Tp = heat.tempOf(rb2);
            for (let gx2 = lo[0]; gx2 <= hi[0]; gx2++)
              for (let gy2 = lo[1]; gy2 <= hi[1]; gy2++)
                for (let gz2 = lo[2]; gz2 <= hi[2]; gz2++) {
                  const i = this.cell.get(((gx2 + 512) & 1023) << 20 | ((gy2 + 512) & 1023) << 10 | ((gz2 + 512) & 1023));
                  if (i === undefined || i >= this.n) continue;
                  // (a cell touches a part once a step, however many boxes or points meet it there)
                  const key = rb2.handle * 100003 + i;
                  if (once.has(key)) continue;
                  once.add(key);
                  const C = this.m[i] * K[this.kind[i]].cSolid;
                  const qq = Math.max(-0.3, Math.min(0.3, (H_TOUCH * d * d * h) / C)) * C * (T[i] - Tp);
                  Q[i] -= qq;
                  heat.addHeat(rb2, qq);
                }
          });
        });
      }
    }
  }
}

const SIX = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const OFFS: number[][] = [];
for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) if (a || b || c) OFFS.push([a, b, c]);

/** a temperature's colour for the heat view: blue cold, green room, yellow, red, white hot */
export function heatColour(T: number) {
  const stops: [number, number][] = [[-30, 0x2040ff], [0, 0x30a0ff], [20, 0x30c060], [60, 0xd0d020], [100, 0xff8000], [400, 0xff2000], [1000, 0xff60c0], [1600, 0xffffff]];
  if (T <= stops[0][0]) return stops[0][1];
  for (let s = 1; s < stops.length; s++) if (T <= stops[s][0]) {
    const [a, A] = stops[s - 1], [b, B] = stops[s], f = (T - a) / (b - a);
    const ch = (sh: number) => Math.round(((A >> sh) & 255) * (1 - f) + ((B >> sh) & 255) * f);
    return (ch(16) << 16) | (ch(8) << 8) | ch(0);
  }
  return 0xffffff;
}

/** All the solid pieces of a run. */
export class ClumpSet {
  clumps: Clump[] = [];
  byBody = new Map<number, Clump>();
  tmpV = new THREE.Vector3();
  tmpW = new THREE.Vector3();
  tmpQ = new THREE.Quaternion();
  heatView = false;
  private col = new Float32Array(0);
  private glo = new Float32Array(0);
  private frame = 0;
  private rebuildAt = 0;
  stat = { made: 0, meltedOff: 0, split: 0, sublimedG: 0 };

  constructor(
    private R: R,
    readonly world: RAPIER_NS.World,
    private runRoot: THREE.Object3D,
    readonly table: MaterialTable,
    readonly size: number,
    private log: (msg: string, level?: 'info' | 'warn' | 'bad') => void,
    /** a cell that melted comes off as a drop (false: there is no room for one) */
    private spawn: (x: number, y: number, z: number, vx: number, vy: number, vz: number, kind: number, T: number, m: number, comp: Float32Array) => boolean,
    /** a cell that turned straight to gas (dry ice) goes into the air as gas */
    private vapour: (x: number, y: number, z: number, kind: number, T: number, m: number) => void = () => {},
  ) {}

  /** a piece's hottest cell, C (room temperature: not a piece) */
  tempOfBody(rb: RigidBody) {
    const c = this.byBody.get(rb.handle);
    if (!c) return AIR_T;
    let t = -Infinity;
    for (let i = 0; i < c.n; i++) t = Math.max(t, c.T[i]);
    return t;
  }

  colTmp(n: number) { if (this.col.length < n * 3) this.col = new Float32Array(n * 3 * 2); return this.col; }
  gloTmp(n: number) { if (this.glo.length < n * 3) this.glo = new Float32Array(n * 3 * 2); return this.glo; }

  /** A new solid piece: its cells (in its own frame), placed at `pos` turned by `quat`, moving at `vel`. */
  make(cells: CellIn[], pos: THREE.Vector3, quat: THREE.Quaternion, vel: THREE.Vector3 | null, name: string) {
    if (!cells.length) return null;
    const desc = this.R.RigidBodyDesc.dynamic().setTranslation(pos.x, pos.y, pos.z).setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w }).setCcdEnabled(true).setCanSleep(false);
    if (vel) desc.setLinvel(vel.x, vel.y, vel.z);
    const rb = this.world.createRigidBody(desc);
    const c = new Clump(this, cells, rb, name);
    c.build(this.R, this.world);
    this.clumps.push(c);
    this.byBody.set(rb.handle, c);
    this.runRoot.add(c.root);
    c.sync(this.frame);
    this.stat.made++;
    return c;
  }

  private drop(c: Clump) {
    this.byBody.delete(c.rb.handle);
    this.world.removeRigidBody(c.rb);
    c.surface?.dispose();
    c.root.removeFromParent();
    this.clumps = this.clumps.filter((x) => x !== c);
  }

  /** the piece on a body and its cell nearest a world point (for the drops touching it) */
  cellNear(rb: RigidBody, x: number, y: number, z: number): [Clump, number] | null {
    const c = this.byBody.get(rb.handle);
    if (!c) return null;
    const i = c.cellAt(x, y, z);
    return i < 0 ? null : [c, i];
  }

  /** On by h (s of heat: the step times the heat speed): heat in each piece, cells that melt come off
   *  as drops; pieces that lost cells get their shape made again (now and then: it costs). */
  step(h: number, heat: HeatSim | null, time: number) {
    const K = this.table.kinds;
    const v = this.tmpW, vel = new THREE.Vector3();
    for (const c of [...this.clumps]) {
      if (c.born < 0) c.born = time;
      if (time - c.born < 0.3) {
        const lv = c.rb.linvel(), sp = Math.hypot(lv.x, lv.y, lv.z);
        if (sp > 40) c.rb.setLinvel({ x: (lv.x * 40) / sp, y: (lv.y * 40) / sp, z: (lv.z * 40) / sp }, true);
        const av = c.rb.angvel(), wa = Math.hypot(av.x, av.y, av.z);
        if (wa > 6) c.rb.setAngvel({ x: (av.x * 6) / wa, y: (av.y * 6) / wa, z: (av.z * 6) / wa }, true);
      }
      c.heat(h, heat);
      for (let i = c.n - 1; i >= 0; i--) {
        const q = c.Q[i];
        c.Q[i] = 0;
        if (q === 0) continue;
        const ev = heatInto(K[c.kind[i]], c.T, c.f, c.b, i, c.m[i], q);
        if (ev === HEAT_BOILED) {
          // (turned straight to gas: it leaves the piece as gas)
          c.worldOf(i, v, vel);
          this.vapour(v.x, v.y, v.z, c.kind[i], c.T[i], c.m[i]);
          c.remove(i);
          this.stat.meltedOff++;
          continue;
        }
        // (what has turned to gas so far leaves now, not only once the whole cell has: dry ice gives
        //  off its gas a little at a time as it warms, rather than all of it at the end)
        if (c.b[i] >= 0.02 && c.m[i] > 0) {
          const gone = c.m[i] * c.b[i];
          c.worldOf(i, v, vel);
          this.vapour(v.x, v.y, v.z, c.kind[i], c.T[i], gone);
          c.m[i] -= gone;
          c.b[i] = 1e-7;
          this.stat.sublimedG += gone;
        }
        if (ev === HEAT_MELTED || c.f[i] >= 1) {
          // (melted: it comes off as a drop of what it is)
          c.worldOf(i, v, vel);
          const E = this.table.count;
          if (this.spawn(v.x, v.y, v.z, vel.x, vel.y, vel.z, c.kind[i], c.T[i], c.m[i], c.comp.subarray(i * E, i * E + E))) {
            c.remove(i);
            this.stat.meltedOff++;
          } else c.f[i] = 0.999;
        }
      }
      if (!c.n) this.drop(c);
    }
    if (time - this.rebuildAt >= 0.15) {
      this.rebuildAt = time;
      for (const c of [...this.clumps]) if (c.dirty) this.rebuild(c);
    }
  }

  /** a piece that lost cells: whatever still hangs together stays one piece, the rest become pieces of their own */
  private rebuild(c: Clump) {
    const n = c.n, d = this.size, lp = c.lp;
    const seen = new Int32Array(n).fill(-1);
    const parts: number[][] = [];
    const r2 = (1.5 * d) ** 2;
    for (let s = 0; s < n; s++) {
      if (seen[s] >= 0) continue;
      const list = [s];
      seen[s] = parts.length;
      for (let q = 0; q < list.length; q++) {
        const i = list[q];
        for (let j = 0; j < n; j++) {
          if (seen[j] >= 0) continue;
          const dx = lp[i * 3] - lp[j * 3], dy = lp[i * 3 + 1] - lp[j * 3 + 1], dz = lp[i * 3 + 2] - lp[j * 3 + 2];
          if (dx * dx + dy * dy + dz * dz < r2) { seen[j] = parts.length; list.push(j); }
        }
      }
      parts.push(list);
    }
    if (parts.length <= 1) { c.build(this.R, this.world); return; }
    // (broken in pieces: the biggest stays, the others become pieces of their own)
    parts.sort((a, b) => b.length - a.length);
    const E = this.table.count;
    const t = c.rb.translation(), q = c.rb.rotation(), lv = c.rb.linvel();
    const quat = new THREE.Quaternion(q.x, q.y, q.z, q.w);
    const keep = new Set(parts[0]);
    for (const part of parts.slice(1)) {
      const cells: CellIn[] = part.map((i) => ({ x: lp[i * 3], y: lp[i * 3 + 1], z: lp[i * 3 + 2], kind: c.kind[i], T: c.T[i], m: c.m[i], comp: c.comp.slice(i * E, i * E + E) }));
      this.make(cells, new THREE.Vector3(t.x, t.y, t.z), quat, new THREE.Vector3(lv.x, lv.y, lv.z), c.name);
      this.stat.split++;
    }
    for (let i = c.n - 1; i >= 0; i--) if (!keep.has(i)) c.remove(i);
    // (removing swaps cells about: what stays is still what hung together)
    c.build(this.R, this.world);
  }

  sync() {
    this.frame++;
    for (const c of this.clumps) c.sync(this.frame);
  }

  /** for the log: each piece, its mass, what it is mostly, how hot (hottest cell) */
  describe() {
    const K = this.table.kinds;
    return this.clumps.map((c) => {
      let hot = -Infinity, cool = Infinity;
      const by = new Map<string, number>();
      for (let i = 0; i < c.n; i++) { hot = Math.max(hot, c.T[i]); cool = Math.min(cool, c.T[i]); const l = K[c.kind[i]].label; by.set(l, (by.get(l) ?? 0) + c.m[i]); }
      const what = [...by.entries()].sort((a, b) => b[1] - a[1]).map(([l, m]) => `${l} ${m.toFixed(1)} g`).join(', ');
      return `${c.name}: ${c.n} cells, ${c.mass.toFixed(1)} g (${what}), ${Math.round(cool)}..${Math.round(hot)} C, ${c.boxes} boxes`;
    });
  }

  dispose() {
    for (const c of [...this.clumps]) this.drop(c);
    void this.log;
  }
}
