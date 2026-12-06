// Gas: what boils or evaporates off the drops (fluid.ts), as parcels of vapour that drift in the air.
// Each parcel is some grams of one substance at a temperature. It rises or sinks by how heavy it is
// next to the air at its temperature (steam and hot air rise, carbon dioxide and iodine vapour sink,
// cold nitrogen pours down), spreads out to fill the space it is in, bounces off parts, and takes the
// temperature of what it touches. Where there is more of it than the air can hold at a surface's
// temperature (its vapour pressure there), it condenses on that surface: dew that runs together
// into drops and drips, or frost and crystals that stay where they formed (iodine on a cold lid).
// In a liquid it is a bubble and comes straight up. Two gases that react make what they make where
// they meet (ammonia and hydrogen chloride: a white smoke of ammonium chloride).
//
// A sealed box (a Chamber part, sim.ts) keeps what is inside it; from an open one it drifts off into
// the room and is gone after a while (the room is big). The box's pressure is the air sealed in it
// plus the gas: nRT/V.
//
// Units: cm, g, s, degrees C; pressures in Pa.
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { AIR_T, vapourPressure, type Kind, type Reaction } from './materials';
import { Enclosures, type ShutHost } from './gasPressure';

export { vapourPressure };
export const P0 = 101325; // Pa: the air's pressure
const RGAS = 8.314; // J/mol/K
const M_AIR = 28.96; // g/mol
const CAP = 2000; // parcels at most
const RAD = 0.35; // a parcel's size for meeting parts, cm
const SPREAD = 1.6; // parcels closer than this push apart (gas fills its space), cm
const NEAR = 3; // the reach that counts as "here" for how much of a gas there is, cm
const BUOY = 36; // cm/s: how fast a gas much lighter than air rises (and a heavy one falls)
const MAXV = 28; // cm/s: a parcel's top speed (a step moves it less than a thin wall is thick)
const OPEN_LIFE = 18; // s: how long a parcel lasts out in the open room before it has spread too thin to matter
const DEW_CELL = 0.7; // cm: dew and frost gather in cells this size on each part
const STIR = 320; // cm/s2: the air's stirring (a random push on each parcel: room air moves a few cm/s)
const SMOKE_P = 100; // Pa: a substance whose vapour pressure is below this where it is can't stay a gas: a smoke
const FOAM_ML = 1.2; // mL of gas in one cell of foam (cells sit this far apart: the cube root, about 1 cm)
const FOAM_GAP = Math.cbrt(FOAM_ML);
const FOAM_SAG = 4; // cm/s: foam with nothing under it settles at this
const FOAM_SLUMP = 0.6; // how far a cell of foam slides sideways off the one under it, for each cm it is lifted

/** what the gas works with: the drops' table, the parts near it, and the drops */
export interface GasHost extends ShutHost {
  kinds(): Kind[];
  reactions(): Reaction[];
  /** the signed distance from a point to the nearest part's surface within reach (inside: below
   *  0; Infinity: none near), the way out of it in `out`, and the body it is on */
  probe(px: number, py: number, pz: number, out: { nx: number; ny: number; nz: number; rb: RAPIER_NS.RigidBody | null }): number;
  /** a liquid drop there */
  inLiquid(px: number, py: number, pz: number): boolean;
  /** the kind of the liquid there (-1: none) */
  liquidAt(px: number, py: number, pz: number): number;
  /** how hot a part's body is */
  partT(rb: RAPIER_NS.RigidBody | null): number;
  /** a new drop (condensed dew, or the smoke settled), of this kind and mass */
  addDrop(px: number, py: number, pz: number, kind: number, T: number, mass: number): boolean;
  /** a drop of this kind has this mass */
  dropMass(kind: number, T: number): number;
  /** heat flows this many times faster than real */
  heatSpeed(): number;
  /** the sealed boxes: each one's inside (its body, its centre and half sizes in the body's frame) */
  chambers(): Chamber[];
  /** the body is still there */
  hasBody(rb: RAPIER_NS.RigidBody): boolean;
  /** a substance's (or named mixture's) kind by id, -1: none */
  kindOf(id: string): number;
  /** heat into a part (J): what dew gives up as it condenses on it */
  heatPart(rb: RAPIER_NS.RigidBody, J: number): void;
  /** a soft puff of smoke or steam there (only to see: it grows and fades) */
  puff(px: number, py: number, pz: number, r: number, g: number, b: number): void;
}
export interface Chamber {
  key: string;
  name: string;
  rb: RAPIER_NS.RigidBody;
  centre: THREE.Vector3; // in the body's frame
  half: THREE.Vector3;
  /** the box's turn in the body's frame (none: lined up with it) */
  q?: THREE.Quaternion;
  /** still closed (its lid on) */
  sealed: boolean;
  /** what is in it now (filled in by the gas each step) */
  moles: number;
  pressure: number; // Pa
  gasT: number;
  grams: Map<string, number>;
}

interface Deposit { rb: RAPIER_NS.RigidBody; local: THREE.Vector3; kind: number; m: number; T: number }

export class GasSim {
  n = 0;
  readonly x = new Float32Array(CAP * 3);
  readonly v = new Float32Array(CAP * 3);
  readonly T = new Float32Array(CAP);
  readonly m = new Float32Array(CAP);
  readonly kind = new Int32Array(CAP);
  readonly age = new Float32Array(CAP);
  /** -1 out in the room, or the chamber it is in */
  readonly room = new Int16Array(CAP);
  /** a bubble in a liquid (shown small and white) */
  readonly bubble = new Uint8Array(CAP);
  /** more of it here than the air can hold at its temperature: a fog (shown denser) */
  readonly fog = new Uint8Array(CAP);
  /** foam: seconds left before it bursts (0: not foam). A bubble that comes up out of a liquid that
   *  foams (vinegar, soapy water) stays on top as a cell of foam, held up by the liquid or the foam
   *  under it, pushed up by what comes after it, until it bursts and its gas goes into the air */
  readonly foam = new Float32Array(CAP);
  /** the liquid a bubble is in (its kind; -1 none) */
  private liq = new Int32Array(CAP).fill(-1);
  /** gas that can't foam: foam that has burst, or gas that sank into a liquid from above (only
   *  bubbles that came up from in the liquid make foam) */
  private noFoam = new Uint8Array(CAP);
  /** s since it was made (age is reset while it is in a box: this isn't) */
  private since = new Float32Array(CAP);
  /** s left of a blast: gas let out of a closed space at high pressure (out of a cannon's muzzle)
   *  flies on at its own speed, slowed by the air, before it drifts like the rest */
  readonly jet = new Float32Array(CAP);
  /** dew and frost on parts, by body and cell */
  readonly deposits = new Map<string, Deposit>();
  readonly stat = { made: 0, condensed: 0, dripped: 0, reacted: 0, vented: 0, gone: 0, bubbles: 0, depositG: 0, foamed: 0, popped: 0, foamTop: -Infinity, foamMost: 0, blasted: 0 };
  /** the points drawn: parcels, then deposits */
  readonly points: THREE.Points;
  private geo: THREE.BufferGeometry;
  private pos: Float32Array;
  private col: Float32Array;
  private seed = 99;
  private chambersNow: Chamber[] = [];
  private hash = new Map<number, number[]>();
  private probeOut = { nx: 0, ny: 0, nz: 0, rb: null as RAPIER_NS.RigidBody | null };
  /** gas shut in by parts (not a Sealed chamber): its pressure, pushing them */
  readonly shut: Enclosures;

  constructor(private host: GasHost, size: number) {
    this.shut = new Enclosures(host);
    const max = CAP + 4000;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    this.geo.setDrawRange(0, 0);
    const mat = new THREE.PointsMaterial({ size: Math.max(1.6, 3.2 * size), sizeAttenuation: true, transparent: true, depthWrite: false, vertexColors: true, map: puffTexture(), alphaTest: 0.01 });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.name = 'gas';
    this.points.renderOrder = 3;
    // foam: its own bigger, more solid puffs, overlapping into a froth
    this.fpos = new Float32Array(CAP * 3);
    this.fcol = new Float32Array(CAP * 4);
    this.fgeo = new THREE.BufferGeometry();
    this.fgeo.setAttribute('position', new THREE.BufferAttribute(this.fpos, 3).setUsage(THREE.DynamicDrawUsage));
    this.fgeo.setAttribute('color', new THREE.BufferAttribute(this.fcol, 4).setUsage(THREE.DynamicDrawUsage));
    this.fgeo.setDrawRange(0, 0);
    const fmat = new THREE.PointsMaterial({ size: FOAM_GAP * 2.6, sizeAttenuation: true, transparent: true, depthWrite: false, vertexColors: true, map: puffTexture(), alphaTest: 0.01 });
    const foamPts = new THREE.Points(this.fgeo, fmat);
    foamPts.frustumCulled = false;
    foamPts.name = 'foam';
    foamPts.renderOrder = 3;
    this.points.add(foamPts);
  }
  private fgeo: THREE.BufferGeometry;
  private fpos: Float32Array;
  private fcol: Float32Array;

  private rnd() {
    this.seed = (this.seed * 16807) % 2147483647;
    return (this.seed - 1) / 2147483646;
  }

  /** some grams of a substance (a pure kind) given off at a point, moving at v; `most`: grams in a
   *  parcel at most (burning powder's gas: cut fine, so the pressure it makes is shared out evenly) */
  add(px: number, py: number, pz: number, kind: number, T: number, m: number, vx = 0, vy = 0, vz = 0, most = 0) {
    if (!(m > 0)) return;
    // (a little at a time: as many parcels as make a fair cloud, each at least a few milligrams)
    const per = most > 0 ? Math.min(most, this.perParcel(kind, T)) : this.perParcel(kind, T);
    // (a little: into a parcel of it close by that isn't full yet, rather than a parcel of its own)
    if (m < per && this.joinNear(px, py, pz, kind, T, m, per)) return;
    let left = m;
    while (left > 1e-9) {
      const mm = Math.min(left, per);
      left -= mm;
      if (this.n >= CAP && !this.makeRoom(kind, px, py, pz, mm, T)) return;
      if (this.n >= CAP) continue;
      const i = this.n++, i3 = i * 3;
      this.x[i3] = px + (this.rnd() - 0.5) * 0.3; this.x[i3 + 1] = py + this.rnd() * 0.2; this.x[i3 + 2] = pz + (this.rnd() - 0.5) * 0.3;
      this.v[i3] = vx + (this.rnd() - 0.5) * 6; this.v[i3 + 1] = vy + this.rnd() * 4; this.v[i3 + 2] = vz + (this.rnd() - 0.5) * 6;
      this.T[i] = T; this.m[i] = mm; this.kind[i] = kind; this.age[i] = 0; this.room[i] = -1; this.bubble[i] = 0; this.fog[i] = 0; this.foam[i] = 0; this.liq[i] = -1; this.noFoam[i] = 0; this.since[i] = 0; this.jet[i] = 0;
      this.stat.made++;
    }
  }
  /** how much gas a parcel holds (half a drop's worth: a mug of water boiled away is a few hundred) */
  private perParcel(kind: number, T: number) {
    const per = Math.max(0.006, this.host.dropMass(kind, T) / 2);
    // (a coloured gas is cut finer, so a little of it fills the air with tint rather than a few puffs)
    const k = this.host.kinds()[kind];
    return k && k.gasColor >= 0 && vapourPressure(k, T) >= SMOKE_P ? Math.min(per, 0.003) : per;
  }
  /** a parcel of this kind within 1.5 cm with room for m more: m goes into it */
  private joinNear(px: number, py: number, pz: number, kind: number, T: number, m: number, per: number) {
    const cx = Math.floor(px / NEAR), cy = Math.floor(py / NEAR), cz = Math.floor(pz / NEAR);
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let c = -1; c <= 1; c++) {
          const l = this.hash.get((((cx + a) & 1023) << 20) | (((cy + b) & 1023) << 10) | ((cz + c) & 1023));
          if (!l) continue;
          // (the hash is from the last step: an index may since point at another parcel, so each is checked as it is now)
          for (const j of l) {
            if (j >= this.n || this.kind[j] !== kind || this.m[j] + m > per * 1.5 || this.bubble[j] || this.foam[j]) continue;
            const dx = this.x[j * 3] - px, dy = this.x[j * 3 + 1] - py, dz = this.x[j * 3 + 2] - pz;
            if (dx * dx + dy * dy + dz * dz > 6.25) continue;
            const M = this.m[j] + m;
            this.T[j] = (this.T[j] * this.m[j] + T * m) / M;
            this.m[j] = M;
            return true;
          }
        }
    // (and the newest ones, made since the hash was: they are at the end)
    for (let j = this.n - 1; j >= Math.max(0, this.n - 40); j--) {
      if (this.kind[j] !== kind || this.m[j] + m > per * 1.5 || this.foam[j]) continue;
      const dx = this.x[j * 3] - px, dy = this.x[j * 3 + 1] - py, dz = this.x[j * 3 + 2] - pz;
      if (dx * dx + dy * dy + dz * dz > 6.25) continue;
      const M = this.m[j] + m;
      this.T[j] = (this.T[j] * this.m[j] + T * m) / M;
      this.m[j] = M;
      return true;
    }
    return false;
  }
  /** full: the new gas goes into the nearest parcel of its kind (or the oldest out in the room goes) */
  private makeRoom(kind: number, px: number, py: number, pz: number, mm: number, T: number) {
    let best = -1, bd = 9;
    for (let j = 0; j < this.n; j++) {
      if (this.kind[j] !== kind) continue;
      const dx = this.x[j * 3] - px, dy = this.x[j * 3 + 1] - py, dz = this.x[j * 3 + 2] - pz, d = dx * dx + dy * dy + dz * dz;
      if (d < bd) { bd = d; best = j; }
    }
    if (best >= 0) {
      const M = this.m[best] + mm;
      this.T[best] = (this.T[best] * this.m[best] + T * mm) / M;
      this.m[best] = M;
      return false;
    }
    let old = -1, oa = -1;
    for (let j = 0; j < this.n; j++) if (this.room[j] < 0 && this.age[j] > oa) { oa = this.age[j]; old = j; }
    if (old >= 0) this.remove(old);
    return true;
  }
  private remove(i: number) {
    const last = --this.n;
    if (i === last) return;
    const i3 = i * 3, l3 = last * 3;
    for (let c = 0; c < 3; c++) { this.x[i3 + c] = this.x[l3 + c]; this.v[i3 + c] = this.v[l3 + c]; }
    this.T[i] = this.T[last]; this.m[i] = this.m[last]; this.kind[i] = this.kind[last]; this.age[i] = this.age[last];
    this.room[i] = this.room[last]; this.bubble[i] = this.bubble[last]; this.fog[i] = this.fog[last];
    this.foam[i] = this.foam[last]; this.liq[i] = this.liq[last]; this.noFoam[i] = this.noFoam[last]; this.since[i] = this.since[last]; this.jet[i] = this.jet[last];
  }
  clear() {
    this.n = 0;
    this.deposits.clear();
    this.sync();
  }
  /** where the parcels are (for the drops' search for parts near them), or null */
  bounds(): [number, number, number, number, number, number] | null {
    if (!this.n) return null;
    let a = Infinity, b = Infinity, c = Infinity, d = -Infinity, e = -Infinity, f = -Infinity;
    for (let i = 0; i < this.n; i++) {
      const x = this.x[i * 3], y = this.x[i * 3 + 1], z = this.x[i * 3 + 2];
      if (x < a) a = x; if (y < b) b = y; if (z < c) c = z;
      if (x > d) d = x; if (y > e) e = y; if (z > f) f = z;
    }
    return [a, b, c, d, e, f];
  }

  // ------------------------------------------------------------------------------ each step

  step(dt: number, g: { x: number; y: number; z: number }) {
    const K = this.host.kinds();
    const hs = this.host.heatSpeed();
    const chambers = (this.chambersNow = this.host.chambers());
    this.whichRoom(chambers);
    this.buildHash();
    const x = this.x, v = this.v, out = this.probeOut;
    const gy = g.y / -981; // (gravity as a share of Earth's)
    const airK = AIR_T + 273.15;
    // 1. how much of each gas is near each parcel (its partial pressure there), and the push apart
    //    that makes a gas fill what holds it
    const pp = this.partial(K);
    // 2. each parcel: drift, rise or sink, bounce off parts, warm or cool, condense
    for (let i = this.n - 1; i >= 0; i--) {
      const k = K[this.kind[i]], i3 = i * 3;
      this.age[i] += dt;
      const lk = this.host.liquidAt(x[i3], x[i3 + 1], x[i3 + 2]);
      const inLiq = lk >= 0;
      // a bubble just come up out of a liquid that foams: it stays on top as foam
      this.since[i] += dt;
      if (inLiq && !this.bubble[i] && this.since[i] > 0.1) this.noFoam[i] = 1;
      if (!inLiq && this.bubble[i] && !this.foam[i] && !this.noFoam[i] && this.liq[i] >= 0) {
        const life = K[this.liq[i]]?.foam ?? 0;
        if (life > 0) this.toFoam(i, k, life);
      }
      if (inLiq) this.liq[i] = lk;
      this.bubble[i] = inLiq && !this.foam[i] ? 1 : 0;
      if (this.foam[i] > 0) { this.foamStep(i, dt, inLiq, chambers); continue; }
      if (this.jet[i] > 0) { this.jetStep(i, dt); continue; }
      const smoke = vapourPressure(k, this.T[i]) < SMOKE_P; // (too cool to stay a gas: a smoke, or a mist)
      // how heavy it is next to the air: rises if lighter, sinks if heavier (a bubble comes straight up)
      let target: number;
      if (inLiq) target = 28;
      else if (smoke) target = -1.2 * gy;
      else {
        const ratio = (k.molar / M_AIR) * (airK / (this.T[i] + 273.15));
        // (by how much of it there is: a thick plume rises or pours; a thin wisp mixed into the air
        //  hardly does, the air round it weighs nearly the same)
        const thick = Math.min(1, 0.15 + pp[i] / P0);
        target = BUOY * gy * ((1 - ratio) / (1 + ratio)) * thick;
      }
      const tau = inLiq ? 0.08 : 0.35;
      const a = Math.min(1, dt / tau);
      // (and the air's own small stirrings carry it about: it mixes through a box in a minute or so)
      const stir = inLiq ? 30 : STIR;
      v[i3] += (0 - v[i3]) * a * 0.5 + (this.rnd() - 0.5) * stir * dt;
      v[i3 + 1] += (target - v[i3 + 1]) * a + (this.rnd() - 0.5) * stir * dt;
      v[i3 + 2] += (0 - v[i3 + 2]) * a * 0.5 + (this.rnd() - 0.5) * stir * dt;
      const sp = Math.hypot(v[i3], v[i3 + 1], v[i3 + 2]);
      if (sp > MAXV) { const f = MAXV / sp; v[i3] *= f; v[i3 + 1] *= f; v[i3 + 2] *= f; }
      x[i3] += v[i3] * dt; x[i3 + 1] += v[i3 + 1] * dt; x[i3 + 2] += v[i3 + 2] * dt;
      // (in a sealed box: it stays inside, whatever the walls' shapes do)
      if (this.room[i] >= 0) this.keepIn(i, chambers[this.room[i]]);
      // parts: out of them, and bounced off
      const d = this.host.probe(x[i3], x[i3 + 1], x[i3 + 2], out);
      let surfT = NaN, surfRb: RAPIER_NS.RigidBody | null = null;
      if (d < RAD) {
        const push = RAD - d;
        x[i3] += out.nx * push; x[i3 + 1] += out.ny * push; x[i3 + 2] += out.nz * push;
        const vn = v[i3] * out.nx + v[i3 + 1] * out.ny + v[i3 + 2] * out.nz;
        if (vn < 0) { v[i3] -= 1.6 * vn * out.nx; v[i3 + 1] -= 1.6 * vn * out.ny; v[i3 + 2] -= 1.6 * vn * out.nz; }
        surfRb = out.rb;
        surfT = this.host.partT(surfRb);
      }
      // warming and cooling: quickly to a part it touches, slowly to the air (or a box's walls)
      const ch = this.room[i] >= 0 ? chambers[this.room[i]] : null;
      const around = ch ? this.host.partT(ch.rb) : AIR_T;
      if (!isNaN(surfT)) this.T[i] += (surfT - this.T[i]) * Math.min(1, (dt * hs) / 0.4);
      else this.T[i] += (around - this.T[i]) * Math.min(1, (dt * hs) / (inLiq ? 0.3 : 5));
      // more of it here than the air can hold at its temperature: a fog; at a cold surface it
      // condenses onto it (dew, frost, crystals)
      const here = pp[i];
      this.fog[i] = here > vapourPressure(k, this.T[i]) ? 1 : 0;
      if (!isNaN(surfT) && surfRb && !inLiq) {
        const can = vapourPressure(k, surfT);
        if (here > can * 1.02 || smoke) {
          const share = smoke ? 1 : Math.min(1, ((here - can) / Math.max(1, here)) * Math.min(1, (dt * hs) / 0.25));
          const dm = this.m[i] * share;
          if (dm > 0) {
            this.deposit(surfRb, x[i3] - out.nx * RAD, x[i3 + 1] - out.ny * RAD, x[i3 + 2] - out.nz * RAD, this.kind[i], surfT, dm);
            // (condensing gives up the heat it took to boil: the cold lid warms)
            this.host.heatPart(surfRb, dm * (surfT < k.melt ? k.fusion + k.vapor : k.vapor) + dm * 1.0 * Math.max(0, this.T[i] - surfT));
            this.m[i] -= dm;
            this.stat.condensed++;
          }
        }
      }
      // a bubble that reached the top of the liquid is gas again; out in the open room it spreads
      // too thin to matter after a while (or leaves the bench)
      const y = x[i3 + 1];
      if (this.m[i] < 1e-8 || y < -60 || y > 400 || Math.abs(x[i3]) > 1500 || Math.abs(x[i3 + 2]) > 1500 || (this.room[i] < 0 && this.age[i] > OPEN_LIFE)) {
        if (this.room[i] < 0 && this.age[i] > OPEN_LIFE) this.stat.gone++;
        this.remove(i);
      }
    }
    // (foam: each cell keeps its room from the others, so it piles up, spreads, and spills over)
    this.foamPack();
    // 3. gases that react where they meet
    this.react(K, dt * hs);
    // 4. the dew and frost on parts: dew that has gathered enough runs off as a drop; frost on a
    //    warm part melts (dew) or goes back to gas
    this.depositStep(K, dt * hs);
    // 5. each box's pressure, and the gas shut in by other parts: its pressure pushing them
    this.pressures(K, chambers);
    this.shut.step(this, K, dt);
  }

  // ------------------------------------------------------------------------------ blasts

  /** a parcel let out of a closed space at high pressure: off along (ux, uy, uz) at `speed` (cm/s,
   *  with some spread), for `secs` */
  blast(i: number, ux: number, uy: number, uz: number, speed: number, secs: number) {
    const i3 = i * 3, s = speed * (0.6 + 0.6 * this.rnd()), w = speed * 0.25;
    this.v[i3] = ux * s + (this.rnd() - 0.5) * w;
    this.v[i3 + 1] = uy * s + (this.rnd() - 0.5) * w;
    this.v[i3 + 2] = uz * s + (this.rnd() - 0.5) * w;
    this.jet[i] = secs * (0.7 + 0.6 * this.rnd());
    this.stat.blasted++;
  }
  /** a blasted parcel: flies on, slowed by the air, off the parts it meets; cools as it goes */
  private jetStep(i: number, dt: number) {
    const x = this.x, v = this.v, i3 = i * 3, out = this.probeOut;
    this.jet[i] -= dt;
    const f = Math.exp(-dt / 0.12);
    v[i3] *= f; v[i3 + 1] *= f; v[i3 + 2] *= f;
    // (a parcel is moved in pieces no longer than a thin wall is thick, so it doesn't pass through one)
    const sp = Math.hypot(v[i3], v[i3 + 1], v[i3 + 2]);
    const n = Math.min(12, Math.max(1, Math.ceil((sp * dt) / 0.3)));
    const h = dt / n;
    for (let k = 0; k < n; k++) {
      x[i3] += v[i3] * h; x[i3 + 1] += v[i3 + 1] * h; x[i3 + 2] += v[i3 + 2] * h;
      const d = this.host.probe(x[i3], x[i3 + 1], x[i3 + 2], out);
      if (d < RAD) {
        const push = RAD - d;
        x[i3] += out.nx * push; x[i3 + 1] += out.ny * push; x[i3 + 2] += out.nz * push;
        const vn = v[i3] * out.nx + v[i3 + 1] * out.ny + v[i3 + 2] * out.nz;
        if (vn < 0) { v[i3] -= 1.5 * vn * out.nx; v[i3 + 1] -= 1.5 * vn * out.ny; v[i3 + 2] -= 1.5 * vn * out.nz; }
      }
    }
    // (it leaves a trail of smoke: puffs that spread and fade where it went)
    const k = this.host.kinds()[this.kind[i]];
    if (this.rnd() < 0.12) {
      const c = k && k.gasColor >= 0 ? 0.9 : 0.8;
      this.host.puff(x[i3], x[i3 + 1], x[i3 + 2], c, c, c * 0.98);
    }
    // (mixing with the air it rushes into: it cools fast)
    this.T[i] += (AIR_T - this.T[i]) * Math.min(1, dt / 0.3);
    if (this.jet[i] <= 0) { this.jet[i] = 0; this.age[i] = 0; }
    const y = x[i3 + 1];
    if (y < -60 || y > 400 || Math.abs(x[i3]) > 1500 || Math.abs(x[i3 + 2]) > 1500) this.remove(i);
  }

  // ------------------------------------------------------------------------------ foam

  /** a bubble come up out of a foaming liquid: cut into cells of foam about FOAM_ML each, each
   *  lasting about `life` seconds */
  private toFoam(i: number, k: Kind, life: number) {
    const mlPerMol = ((RGAS * (this.T[i] + 273.15)) / P0) * 1e6;
    const vol = (this.m[i] / Math.max(1, k.molar)) * mlPerMol;
    const cells = Math.max(1, Math.min(60, Math.round(vol / FOAM_ML), CAP - this.n + 1));
    const mm = this.m[i] / cells, i3 = i * 3;
    this.m[i] = mm;
    this.foam[i] = life * (0.6 + 0.8 * this.rnd());
    this.v[i3] = this.v[i3 + 1] = this.v[i3 + 2] = 0;
    this.stat.foamed += cells;
    for (let c = 1; c < cells; c++) {
      const j = this.n++, j3 = j * 3;
      this.x[j3] = this.x[i3] + (this.rnd() - 0.5) * FOAM_GAP;
      this.x[j3 + 1] = this.x[i3 + 1] + this.rnd() * FOAM_GAP;
      this.x[j3 + 2] = this.x[i3 + 2] + (this.rnd() - 0.5) * FOAM_GAP;
      this.v[j3] = this.v[j3 + 1] = this.v[j3 + 2] = 0;
      this.T[j] = this.T[i]; this.m[j] = mm; this.kind[j] = this.kind[i]; this.age[j] = 0; this.room[j] = this.room[i];
      this.bubble[j] = 0; this.fog[j] = this.fog[i]; this.liq[j] = this.liq[i]; this.noFoam[j] = 0; this.since[j] = this.since[i]; this.jet[j] = 0;
      this.foam[j] = life * (0.6 + 0.8 * this.rnd());
    }
  }
  /** a cell of foam: pushed up while it is in the liquid, else settling onto what is under it (the
   *  liquid, other foam, a part); bursts when its time is up, its gas going into the air */
  private foamStep(i: number, dt: number, inLiq: boolean, chambers: Chamber[]) {
    const x = this.x, v = this.v, i3 = i * 3, out = this.probeOut;
    this.foam[i] -= dt;
    if (this.foam[i] <= 0) {
      this.foam[i] = 0;
      this.age[i] = 0;
      this.noFoam[i] = 1;
      this.stat.popped++;
      v[i3 + 1] += 2;
      return;
    }
    const a = Math.min(1, dt / 0.1);
    v[i3] *= 1 - a; v[i3 + 2] *= 1 - a;
    v[i3 + 1] += ((inLiq ? 20 : -FOAM_SAG) - v[i3 + 1]) * a;
    x[i3] += v[i3] * dt; x[i3 + 1] += v[i3 + 1] * dt; x[i3 + 2] += v[i3 + 2] * dt;
    if (this.room[i] >= 0) this.keepIn(i, chambers[this.room[i]]);
    const d = this.host.probe(x[i3], x[i3 + 1], x[i3 + 2], out);
    if (d < RAD) {
      const push = RAD - d;
      x[i3] += out.nx * push; x[i3 + 1] += out.ny * push; x[i3 + 2] += out.nz * push;
      // (foam doesn't bounce: it stops against the part)
      const vn = v[i3] * out.nx + v[i3 + 1] * out.ny + v[i3 + 2] * out.nz;
      if (vn < 0) { v[i3] -= vn * out.nx; v[i3 + 1] -= vn * out.ny; v[i3 + 2] -= vn * out.nz; }
      const Ts = this.host.partT(out.rb);
      this.T[i] += (Ts - this.T[i]) * Math.min(1, dt / 0.4);
    }
    const y = x[i3 + 1];
    if (y < -60 || Math.abs(x[i3]) > 1500 || Math.abs(x[i3 + 2]) > 1500) this.remove(i);
  }
  /** the foam's cells keep about FOAM_GAP apart (each moved half the overlap with each neighbour) */
  private foamHash = new Map<number, number[]>();
  private foamPack() {
    const g = FOAM_GAP, x = this.x, hash = this.foamHash;
    hash.clear();
    let count = 0, top = -Infinity;
    for (let i = 0; i < this.n; i++) {
      if (!(this.foam[i] > 0)) continue;
      count++;
      if (x[i * 3 + 1] > top) top = x[i * 3 + 1];
      const key = this.cellOf(x[i * 3], x[i * 3 + 1], x[i * 3 + 2], g);
      const l = hash.get(key);
      if (l) l.push(i); else hash.set(key, [i]);
    }
    if (!count) return;
    this.stat.foamTop = Math.max(this.stat.foamTop, top);
    this.stat.foamMost = Math.max(this.stat.foamMost, count);
    for (const [, l0] of hash) for (const i of l0) {
      const i3 = i * 3;
      const cx = Math.floor(x[i3] / g), cy = Math.floor(x[i3 + 1] / g), cz = Math.floor(x[i3 + 2] / g);
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++)
          for (let c = -1; c <= 1; c++) {
            const l = hash.get((((cx + a) & 1023) << 20) | (((cy + b) & 1023) << 10) | ((cz + c) & 1023));
            if (!l) continue;
            for (const j of l) {
              if (j <= i) continue;
              const j3 = j * 3;
              let dx = x[j3] - x[i3], dy = x[j3 + 1] - x[i3 + 1], dz = x[j3 + 2] - x[i3 + 2];
              let d2 = dx * dx + dy * dy + dz * dz;
              if (d2 >= g * g) continue;
              if (d2 < 1e-8) { dx = (this.rnd() - 0.5) * 0.01; dy = 0.01; dz = (this.rnd() - 0.5) * 0.01; d2 = dx * dx + dy * dy + dz * dz; }
              const d = Math.sqrt(d2), f = (g - d) / (2 * d);
              // (sideways, both give way; up and down, only the upper one moves, up: foam is held
              //  up by what is under it, and what comes up from below lifts what is on top)
              x[i3] -= dx * f; x[i3 + 2] -= dz * f;
              x[j3] += dx * f; x[j3 + 2] += dz * f;
              // (and the one on top slides off the one under it, so foam with nothing round it to
              //  hold it in slumps into a heap and runs over a rim, rather than standing as a tower)
              const up = Math.abs(dy) * f * 2, top3 = dy > 0 ? j3 : i3, sgn = dy > 0 ? 1 : -1;
              let hx = dx * sgn, hz = dz * sgn, hl = Math.hypot(hx, hz);
              if (hl < 1e-4) { const t = this.rnd() * 6.283; hx = Math.cos(t); hz = Math.sin(t); hl = 1; }
              x[top3 + 1] += up;
              x[top3] += (hx / hl) * up * FOAM_SLUMP; x[top3 + 2] += (hz / hl) * up * FOAM_SLUMP;
            }
          }
    }
  }

  /** back inside its box (a little in from the walls), bounced */
  private kq = new THREE.Quaternion();
  private kv = new THREE.Vector3();
  private keepIn(i: number, c: Chamber) {
    const t = c.rb.translation(), r = c.rb.rotation(), q = this.kq.set(r.x, r.y, r.z, r.w), i3 = i * 3;
    const p = this.kv.set(this.x[i3] - t.x, this.x[i3 + 1] - t.y, this.x[i3 + 2] - t.z).applyQuaternion(q.clone().invert()).sub(c.centre);
    if (c.q) p.applyQuaternion(c.q.clone().invert());
    const hx = c.half.x - RAD, hy = c.half.y - RAD, hz = c.half.z - RAD;
    if (Math.abs(p.x) <= hx && Math.abs(p.y) <= hy && Math.abs(p.z) <= hz) return;
    p.set(Math.max(-hx, Math.min(hx, p.x)), Math.max(-hy, Math.min(hy, p.y)), Math.max(-hz, Math.min(hz, p.z)));
    if (c.q) p.applyQuaternion(c.q);
    p.add(c.centre).applyQuaternion(q).add(new THREE.Vector3(t.x, t.y, t.z));
    this.x[i3] = p.x; this.x[i3 + 1] = p.y; this.x[i3 + 2] = p.z;
    this.v[i3] *= -0.5; this.v[i3 + 1] *= -0.5; this.v[i3 + 2] *= -0.5;
  }
  /** how much of a gas (kind) there is at a point: its partial pressure there, Pa (from the last step) */
  pressureAt(px: number, py: number, pz: number, kind: number) {
    if (!this.n) return 0;
    const K = this.host.kinds();
    // (in a sealed box: the box's own, its gas spread through it)
    const r = this.roomOf(px, py, pz);
    if (r >= 0) {
      const c = this.chambersNow[r], mol = this.boxMolLast[r]?.get(kind) ?? 0;
      const vol = 8 * c.half.x * c.half.y * c.half.z * 1e-6;
      return (mol * RGAS * (c.gasT + 273.15)) / Math.max(1e-9, vol);
    }
    const cx = Math.floor(px / NEAR), cy = Math.floor(py / NEAR), cz = Math.floor(pz / NEAR);
    let mol = 0, T = 0;
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let c = -1; c <= 1; c++) {
          const l = this.hash.get((((cx + a) & 1023) << 20) | (((cy + b) & 1023) << 10) | ((cz + c) & 1023));
          if (!l) continue;
          for (const j of l) {
            if (j >= this.n || this.kind[j] !== kind) continue;
            const dx = this.x[j * 3] - px, dy = this.x[j * 3 + 1] - py, dz = this.x[j * 3 + 2] - pz;
            if (dx * dx + dy * dy + dz * dz > NEAR * NEAR) continue;
            const mm = this.m[j] / Math.max(1, K[kind].molar);
            mol += mm; T += mm * this.T[j];
          }
        }
    if (mol <= 0) return 0;
    // (out in the room the air moves it on: a parcel's worth near doesn't stop it, a thick cloud does)
    const V = ((4 / 3) * Math.PI * NEAR ** 3) * 1e-6;
    return 0.3 * (mol * RGAS * (T / mol + 273.15)) / V;
  }
  /** the sealed box a point is in (-1: none) */
  private roomOf(px: number, py: number, pz: number) {
    const tmp = this.kv, q = this.kq;
    for (let j = 0; j < this.chambersNow.length; j++) {
      const c = this.chambersNow[j];
      if (!c.sealed) continue;
      const t = c.rb.translation(), r = c.rb.rotation();
      tmp.set(px - t.x, py - t.y, pz - t.z).applyQuaternion(q.set(r.x, r.y, r.z, r.w).invert()).sub(c.centre);
      if (c.q) tmp.applyQuaternion(c.q.clone().invert());
      if (Math.abs(tmp.x) <= c.half.x && Math.abs(tmp.y) <= c.half.y && Math.abs(tmp.z) <= c.half.z) return j;
    }
    return -1;
  }
  private boxMolLast: Map<number, number>[] = [];

  /** which sealed box each parcel is in (-1: the open room) */
  private whichRoom(ch: Chamber[]) {
    const tmp = new THREE.Vector3(), q = new THREE.Quaternion();
    const frames = ch.map((c) => {
      const t = c.rb.translation(), r = c.rb.rotation();
      q.set(r.x, r.y, r.z, r.w);
      return { t: new THREE.Vector3(t.x, t.y, t.z), inv: q.clone().invert(), bq: c.q ? c.q.clone().invert() : null, c };
    });
    for (let i = 0; i < this.n; i++) {
      this.room[i] = -1;
      for (let j = 0; j < frames.length; j++) {
        const f = frames[j];
        if (!f.c.sealed) continue;
        tmp.set(this.x[i * 3], this.x[i * 3 + 1], this.x[i * 3 + 2]).sub(f.t).applyQuaternion(f.inv).sub(f.c.centre);
        if (f.bq) tmp.applyQuaternion(f.bq);
        if (Math.abs(tmp.x) <= f.c.half.x && Math.abs(tmp.y) <= f.c.half.y && Math.abs(tmp.z) <= f.c.half.z) { this.room[i] = j; this.age[i] = 0; break; }
      }
    }
  }

  private cellOf(px: number, py: number, pz: number, s: number) {
    return ((Math.floor(px / s) & 1023) << 20) | ((Math.floor(py / s) & 1023) << 10) | (Math.floor(pz / s) & 1023);
  }
  private buildHash() {
    this.hash.clear();
    for (let i = 0; i < this.n; i++) {
      const k = this.cellOf(this.x[i * 3], this.x[i * 3 + 1], this.x[i * 3 + 2], NEAR);
      const l = this.hash.get(k);
      if (l) l.push(i);
      else this.hash.set(k, [i]);
    }
  }
  private eachNear(i: number, fn: (j: number, d2: number, dx: number, dy: number, dz: number) => void) {
    const px = this.x[i * 3], py = this.x[i * 3 + 1], pz = this.x[i * 3 + 2];
    const cx = Math.floor(px / NEAR), cy = Math.floor(py / NEAR), cz = Math.floor(pz / NEAR);
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let c = -1; c <= 1; c++) {
          const l = this.hash.get((((cx + a) & 1023) << 20) | (((cy + b) & 1023) << 10) | ((cz + c) & 1023));
          if (!l) continue;
          for (const j of l) {
            const dx = this.x[j * 3] - px, dy = this.x[j * 3 + 1] - py, dz = this.x[j * 3 + 2] - pz;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < NEAR * NEAR) fn(j, d2, dx, dy, dz);
          }
        }
  }
  /** each parcel's partial pressure of its own gas (the moles of it within NEAR, at its temperature,
   *  in that ball, or in its box if it is in one: a box's gas is all one cloud), and the spreading */
  private pp = new Float64Array(CAP);
  private partial(K: Kind[]) {
    const pp = this.pp, V = ((4 / 3) * Math.PI * NEAR * NEAR * NEAR) * 1e-6; // m3
    const v = this.v;
    // (in a box: the whole box's amount over its volume)
    const boxMol = this.chambersNow.map(() => new Map<number, number>());
    for (let i = 0; i < this.n; i++) if (this.room[i] >= 0) { const mp = boxMol[this.room[i]]; mp.set(this.kind[i], (mp.get(this.kind[i]) ?? 0) + this.m[i] / Math.max(1, K[this.kind[i]].molar)); }
    this.boxMolLast = boxMol;
    for (let i = 0; i < this.n; i++) {
      // (foam needs none of it: it keeps its spacing in foamPack, and doesn't condense)
      if (this.foam[i] > 0) { pp[i] = 0; continue; }
      const ki = this.kind[i];
      let mol = 0;
      this.eachNear(i, (j, d2, dx, dy, dz) => {
        if (this.kind[j] === ki) mol += this.m[j] / Math.max(1, K[ki].molar);
        // (closer than SPREAD: pushed apart, a gas spreading out to fill its space)
        if (j !== i && d2 < SPREAD * SPREAD && d2 > 1e-8 && !this.bubble[i] && !this.foam[i] && !this.foam[j]) {
          const d = Math.sqrt(d2), f = ((SPREAD - d) / SPREAD) * 0.6;
          v[i * 3] -= (dx / d) * f; v[i * 3 + 1] -= (dy / d) * f; v[i * 3 + 2] -= (dz / d) * f;
        }
      });
      const r = this.room[i];
      if (r >= 0) {
        const c = this.chambersNow[r];
        const vol = 8 * c.half.x * c.half.y * c.half.z * 1e-6;
        mol = Math.max(mol * (vol / V) * 0.25, boxMol[r].get(ki) ?? 0); // (a box spreads it through, but where it is thick still counts)
        pp[i] = (mol * RGAS * (this.T[i] + 273.15)) / Math.max(1e-9, vol);
      } else pp[i] = (mol * RGAS * (this.T[i] + 273.15)) / V;
    }
    return pp;
  }

  // ------------------------------------------------------------------------------ dew and frost

  private deposit(rb: RAPIER_NS.RigidBody, wx: number, wy: number, wz: number, kind: number, T: number, dm: number) {
    const t = rb.translation(), q = rb.rotation();
    const local = new THREE.Vector3(wx - t.x, wy - t.y, wz - t.z).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w).invert());
    const key = `${rb.handle}:${kind}:${Math.floor(local.x / DEW_CELL)},${Math.floor(local.y / DEW_CELL)},${Math.floor(local.z / DEW_CELL)}`;
    const d = this.deposits.get(key);
    if (d) { d.local.multiplyScalar(d.m).addScaledVector(local, dm).divideScalar(d.m + dm); d.m += dm; d.T = T; }
    else this.deposits.set(key, { rb, local, kind, m: dm, T });
    this.stat.depositG += dm;
  }
  private depositStep(K: Kind[], h: number) {
    const tmp = new THREE.Vector3(), q = new THREE.Quaternion();
    for (const [key, d] of this.deposits) {
      const k = K[d.kind];
      if (!this.host.hasBody(d.rb)) { this.deposits.delete(key); continue; }
      d.T = this.host.partT(d.rb);
      const t = d.rb.translation(), r = d.rb.rotation();
      tmp.copy(d.local).applyQuaternion(q.set(r.x, r.y, r.z, r.w)).add(new THREE.Vector3(t.x, t.y, t.z));
      // (warm enough that it goes back to gas: a little at a time, by how much the air there can take)
      const vp = vapourPressure(k, d.T);
      if (vp > P0 * 0.02) {
        const dm = Math.min(d.m, d.m * Math.min(1, (vp / P0) * h * 0.5) + 1e-5);
        d.m -= dm;
        this.add(tmp.x, tmp.y + RAD, tmp.z, d.kind, d.T, dm);
      }
      // dew (a liquid at the part's temperature) gathered into a drop's worth: it runs off as a drop
      const liquid = d.T > k.melt;
      const dropM = this.host.dropMass(d.kind, d.T);
      if (liquid && d.m >= dropM) {
        if (this.host.addDrop(tmp.x, tmp.y - 0.1, tmp.z, d.kind, d.T, dropM)) { d.m -= dropM; this.stat.dripped++; }
      }
      if (d.m < 1e-6) this.deposits.delete(key);
    }
  }

  // ------------------------------------------------------------------------------ reactions

  private react(K: Kind[], h: number) {
    const R = this.host.reactions().filter((r) => r.where === 'gas');
    if (!R.length || this.n < 2) return;
    const idOf = (i: number) => K[this.kind[i]].id;
    for (const rx of R) {
      const ids = Object.keys(rx.from);
      if (ids.length !== 2) continue;
      const [a, b] = ids;
      const prod = Object.entries(rx.to);
      for (let i = 0; i < this.n; i++) {
        if (idOf(i) !== a || this.m[i] <= 0 || this.foam[i] || (rx.minT !== undefined && this.T[i] < rx.minT)) continue;
        this.eachNear(i, (j, d2) => {
          if (this.m[i] <= 0 || this.m[j] <= 0 || this.foam[j] || idOf(j) !== b) return;
          // (as much as both have, by the reaction's proportions, at its rate)
          const units = Math.min(this.m[i] / rx.from[a], this.m[j] / rx.from[b]) * Math.min(1, rx.rate * h);
          if (units <= 0) return;
          this.m[i] -= units * rx.from[a];
          this.m[j] -= units * rx.from[b];
          const px = (this.x[i * 3] + this.x[j * 3]) / 2, py = (this.x[i * 3 + 1] + this.x[j * 3 + 1]) / 2, pz = (this.x[i * 3 + 2] + this.x[j * 3 + 2]) / 2;
          const total = units * (rx.from[a] + rx.from[b]);
          // (the heat it gives off warms it and the air it is in: about a fiftieth of it shows)
          const T = (this.T[i] + this.T[j]) / 2 + Math.max(-60, Math.min(400, rx.heat * 0.02));
          void total;
          for (const [id, share] of prod) {
            const ki = this.host.kindOf(id);
            if (ki >= 0) this.add(px, py, pz, ki, Math.min(T, 3000), units * share);
          }
          this.stat.reacted++;
        });
      }
    }
  }

  // ------------------------------------------------------------------------------ boxes

  private pressures(K: Kind[], ch: Chamber[]) {
    for (const c of ch) { c.moles = 0; c.gasT = this.host.partT(c.rb); c.grams = new Map(); }
    const Tsum = ch.map(() => 0);
    for (let i = 0; i < this.n; i++) {
      const r = this.room[i];
      if (r < 0) continue;
      const c = ch[r], k = K[this.kind[i]];
      const mol = this.m[i] / Math.max(1, k.molar);
      c.moles += mol;
      Tsum[r] += mol * this.T[i];
      c.grams.set(gasName(k), (c.grams.get(gasName(k)) ?? 0) + this.m[i]);
    }
    ch.forEach((c, j) => {
      const vol = 8 * c.half.x * c.half.y * c.half.z * 1e-6; // m3
      const wallK = this.host.partT(c.rb) + 273.15;
      // the air sealed in at the start (at 20 C), now at the walls' temperature, plus the gas
      const air = c.sealed ? P0 * (wallK / (AIR_T + 273.15)) : P0;
      const gT = c.moles > 0 ? Tsum[j] / c.moles + 273.15 : wallK;
      c.gasT = gT - 273.15;
      c.pressure = air + (c.sealed ? (c.moles * RGAS * gT) / Math.max(1e-9, vol) : 0);
    });
  }
  /** a box opened (its lid blew off, or was taken off): what was in it is in the room now */
  vent(chamber: number, up?: THREE.Vector3, speed = 0) {
    for (let i = 0; i < this.n; i++) {
      if (this.room[i] !== chamber) continue;
      this.room[i] = -1; this.age[i] = 0; this.stat.vented++;
      // (a box that burst: what was in it rushes out)
      if (up && speed > 0) {
        const i3 = i * 3, s = speed * (0.5 + this.rnd());
        this.v[i3] += up.x * s + (this.rnd() - 0.5) * speed * 0.6;
        this.v[i3 + 1] += up.y * s + (this.rnd() - 0.5) * speed * 0.6;
        this.v[i3 + 2] += up.z * s + (this.rnd() - 0.5) * speed * 0.6;
      }
    }
  }

  // ------------------------------------------------------------------------------ drawing

  sync() {
    const K = this.host.kinds();
    const pos = this.pos, col = this.col;
    let w = 0, fw = 0;
    for (let i = 0; i < this.n; i++) {
      const k = K[this.kind[i]];
      if (this.foam[i] > 0) {
        // (foam: white, thinning as it is about to burst)
        const fc = this.fog[i] || (k.fogCold && this.T[i] < 5) ? 0.9 : 0.97;
        this.fpos[fw * 3] = this.x[i * 3]; this.fpos[fw * 3 + 1] = this.x[i * 3 + 1]; this.fpos[fw * 3 + 2] = this.x[i * 3 + 2];
        this.fcol[fw * 4] = fc; this.fcol[fw * 4 + 1] = fc; this.fcol[fw * 4 + 2] = fc;
        this.fcol[fw * 4 + 3] = 0.35 + 0.5 * Math.min(1, this.foam[i] / 0.6);
        fw++;
        continue;
      }
      let r: number, g: number, b: number, a: number;
      const per = Math.max(1e-6, this.perParcel(this.kind[i], this.T[i]));
      const thick = Math.min(1, this.m[i] / per);
      if (this.bubble[i]) { r = g = b = 0.95; a = 0.5; }
      else {
        const c = k.gasColor >= 0 ? k.gasColor : 0xffffff;
        r = ((c >> 16) & 255) / 255; g = ((c >> 8) & 255) / 255; b = (c & 255) / 255;
        a = k.gasAlpha;
        // (a fog: what it carries condensed into a mist; very cold gas: the air's own water as a fog)
        if (this.fog[i] && k.gasColor < 0) { r = g = b = 0.93; a = Math.max(a, 0.22); }
        if (k.fogCold && this.T[i] < 5) { r = g = b = 0.95; a = Math.max(a, Math.min(0.45, (5 - this.T[i]) / 60)); }
        // (a smoke is solid specks: a little of it shows well)
        // (a coloured gas, such as iodine's violet: by how much of it there is around, not how big
        //  this parcel is - a few hundred pascals of it already tint the air)
        if (k.gasColor >= 0) a *= vapourPressure(k, this.T[i]) < SMOKE_P ? Math.min(1, 0.35 + 2 * thick) : Math.min(1, Math.max(thick, 0.3 + this.pp[i] / 800));
        else a *= thick;
      }
      if (a < 0.01) continue;
      pos[w * 3] = this.x[i * 3]; pos[w * 3 + 1] = this.x[i * 3 + 1]; pos[w * 3 + 2] = this.x[i * 3 + 2];
      col[w * 4] = r; col[w * 4 + 1] = g; col[w * 4 + 2] = b; col[w * 4 + 3] = a;
      w++;
    }
    // dew and frost on parts: small and fairly solid
    const tmp = new THREE.Vector3(), q = new THREE.Quaternion();
    for (const [key, d] of this.deposits) {
      if (w >= CAP + 4000) break;
      // (the piece it was on is gone - a lump that melted or dissolved: so is what was on it)
      if (!this.host.hasBody(d.rb)) { this.deposits.delete(key); continue; }
      const k = K[d.kind];
      const t = d.rb.translation(), r = d.rb.rotation();
      tmp.copy(d.local).applyQuaternion(q.set(r.x, r.y, r.z, r.w));
      const liquid = d.T > k.melt;
      const c = liquid ? k.color : k.solidColor;
      pos[w * 3] = tmp.x + t.x; pos[w * 3 + 1] = tmp.y + t.y; pos[w * 3 + 2] = tmp.z + t.z;
      col[w * 4] = ((c >> 16) & 255) / 255; col[w * 4 + 1] = ((c >> 8) & 255) / 255; col[w * 4 + 2] = (c & 255) / 255;
      col[w * 4 + 3] = Math.min(0.9, 0.25 + (d.m / Math.max(1e-6, this.host.dropMass(d.kind, d.T))) * 0.8);
      w++;
    }
    (this.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    this.geo.setDrawRange(0, w);
    (this.fgeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.fgeo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    this.fgeo.setDrawRange(0, fw);
  }
  /** what there is as gas, and on parts as dew or frost: [label, grams, how hot] */
  summary(): { label: string; grams: number; T: number; as: string }[] {
    const K = this.host.kinds();
    const by = new Map<string, { label: string; grams: number; T: number; as: string }>();
    for (let i = 0; i < this.n; i++) {
      const k = K[this.kind[i]], as = this.foam[i] > 0 ? 'foam' : this.bubble[i] ? 'bubbles' : 'gas', key = `${k.id}/${as}`;
      const r = by.get(key) ?? { label: gasName(k), grams: 0, T: 0, as };
      r.T = (r.T * r.grams + this.T[i] * this.m[i]) / Math.max(1e-9, r.grams + this.m[i]);
      r.grams += this.m[i];
      by.set(key, r);
    }
    for (const d of this.deposits.values()) {
      const k = K[d.kind], as = d.T > k.melt ? 'dew' : 'frost', key = `${k.id}/${as}`;
      const r = by.get(key) ?? { label: gasName(k), grams: 0, T: 0, as };
      r.T = (r.T * r.grams + d.T * d.m) / Math.max(1e-9, r.grams + d.m);
      r.grams += d.m;
      by.set(key, r);
    }
    return [...by.values()].sort((a, b) => b.grams - a.grams);
  }
  dispose() {
    this.geo.dispose();
    (this.points.material as THREE.Material).dispose();
    this.fgeo.dispose();
    ((this.points.children[0] as THREE.Points | undefined)?.material as THREE.Material | undefined)?.dispose();
    this.points.removeFromParent();
  }
}

/** a soft round puff for each parcel */
let puffTex: THREE.Texture | null = null;
/** a substance's name as a gas: without what its solid or liquid is called ("Carbon dioxide (dry
 *  ice)" is carbon dioxide once it is a gas) */
export function gasName(k: { label: string }) {
  return k.label.replace(/\s*\((dry ice|liquid|solid)\)$/i, '');
}

export function puffTexture() {
  if (puffTex) return puffTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.55)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  puffTex = new THREE.CanvasTexture(c);
  return puffTex;
}
