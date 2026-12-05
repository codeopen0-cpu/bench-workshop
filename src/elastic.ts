// Elastic things while running (the parts are in parts/elastic.ts):
//  - springs on joints: a coil spring (slide), a torsion or mainspring (turn: any number of turns,
//    wound by its controls), a bendy object's pieces (bend and twist). Each is the joint's own motor
//    holding it toward its rest with the spring's stiffness and some damping (the engine solves that
//    implicitly, so even stiff steel stays steady). Pushed past what its material takes, it takes a
//    set (its rest moves) or, brittle, it snaps (the joint goes).
//  - rubber bands between two points: they only pull, harder the more they stretch, and snap.
//  - escapements: a clock's escape wheel held and let on half a tooth per swing of its pendulum or
//    balance, which it pushes on as it goes.
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { kickAt, kickTwist } from './kicks';
import { invInertia } from './mechanics';
import { escContacts, escSolve, leverStep, type P2 } from './escape2d';
import type { EscapementDef, SpringDef } from './parts/types';
import { KGCM } from './parts/types';
import type { Group, JointRec, Member } from './sim';
import type { PartView } from './views';

type R = typeof RAPIER_NS;
const v3 = (p: { x: number; y: number; z: number }) => new THREE.Vector3(p.x, p.y, p.z);
const quat = (r: { x: number; y: number; z: number; w: number }) => new THREE.Quaternion(r.x, r.y, r.z, r.w);
const TAU = 2 * Math.PI;

export interface SpringState {
  rec: JointRec;
  def: SpringDef;
  kind: 'revolute' | 'prismatic' | 'ball';
  view: PartView;
  /** where it rests (rad / cm); it moves when it takes a set */
  rest: number;
  /** windable: how far it is wound (rad); a slide spring: where it rests besides `rest` (cm) */
  wind: number;
  /** revolute: the angle counted over turns (rad); prismatic: the travel (cm) */
  total: number;
  last: number;
  damping: number;
  broken: boolean;
  setTold: boolean;
  slipTold: boolean;
  /** the most it was moved from rest (cm, rad; ball: bend stress as a share of breaking) */
  peak: number;
  /** a balance's hairspring: its escapement pushes with it, in the same small steps as its lever and
   *  teeth (the engine's motor is left slack) */
  own?: boolean;
  /** ball: stiffness and damping about the world's x, y, z at the start (the joint's frame), and the targets */
  kAxes?: [number, number, number];
  cAxes?: [number, number, number];
  targets?: [number, number, number];
  /** ball: the axes across (u, v) in the first piece's frame */
  u?: THREE.Vector3;
  v?: THREE.Vector3;
}

export interface BandDef {
  id: string;
  a: { uid: string; body: string; at: [number, number, number] };
  b: { uid: string; body: string; at: [number, number, number] };
  /** unstretched span between its two ends, cm */
  rest: number;
  width: number; // mm
  thick: number; // mm
  color?: string;
  /** what it is (BAND_KINDS): a rubber band (the default), or a string that hardly stretches */
  kind?: string;
}
/** What a band can be. Rubber: two strands of E ~1.5 MPa rubber, stiffening near its limit, snaps
 *  past 8x its length. The strings are single lines that pull only (slack when pushed, as a real
 *  string goes), stretch a little (EA: the pull that would double their length, N) and break at a
 *  pull (N): cotton string ~60 N at 5 % stretch, yarn ~25 N at 25 %, 10 lb fishing line ~45 N at
 *  20 %. (Their stiffness is capped by what the step can hold on light ends, as a rubber band's.) */
export const BAND_KINDS: Record<string, { label: string; color: string; dia?: number; EA?: number; breakN?: number }> = {
  rubber: { label: 'Rubber band', color: '#c8553d' },
  string: { label: 'Cotton string', color: '#e9e2cc', dia: 1.5, EA: 1200, breakN: 60 },
  yarn: { label: 'Yarn', color: '#8e5bb5', dia: 3, EA: 100, breakN: 25 },
  fishing: { label: 'Fishing line', color: '#bfe3ee', dia: 0.35, EA: 225, breakN: 45 },
};
const kindOf = (b: BandDef) => BAND_KINDS[b.kind ?? 'rubber'] ?? BAND_KINDS.rubber;
interface BandState {
  def: BandDef;
  ga: Group;
  gb: Group;
  la: THREE.Vector3; // in each side's rigid body frame
  lb: THREE.Vector3;
  k: number;
  broken: boolean;
  stretch: number;
  force: number;
  peak: number;
}

interface EscState {
  def: EscapementDef;
  view: PartView;
  wheel: JointRec;
  osc: JointRec;
  /** a balance's Swiss lever: its arbor's joint */
  lever?: JointRec;
  /** the most smaller steps the lever escapement has taken in one (debug) */
  substeps?: number;
  /** the impulse pin has pushed the lever (debug: told once) */
  pinTold?: boolean;
  ownTold?: boolean;
  /** the lever escapement's three spins as it left them last step (wheel, lever, balance): what the
   *  engine's step did to them since (the mainspring, the hairspring) is what it will do again */
  vSet?: number[];
  /** its natural swing (rad/s), once known */
  omegaN?: number;
  /** its pallets are off the teeth (swung past their arcs): the wheel runs free */
  free?: boolean;
  /** the escape wheel's angle, counted on; the way its train turns it; where it and the oscillator
   *  were when this push began */
  wheelLast: number;
  wheelTotal: number;
  wheelAt: number;
  thAt: number;
  zero: number;
  oscTotal: number;
  oscLast: number;
  engaged: boolean;
  s: number;
  dir: number;
  r: number;
  phi: number;
  locked: boolean | null;
  beats: number[];
  amp: number;
  ampNow: number;
  kicked: boolean;
  told: Set<string>;
  holdTorque: number;
  /** its real shapes (escape2d.ts): the parts' members, to find where they are */
  memberOf?: (key: string) => Member | undefined;
  /** the pallet a tooth last pushed on (a new one: a beat) */
  lastPallet?: number;
  /** the deepest a tooth and a pallet have overlapped, cm (debug) */
  deepest?: number;
}

/** a joint's turn about its axis: side b against side a, rad (-pi..pi) */
function relAngle(ga: Group, gb: Group, axis: THREE.Vector3) {
  const rel = quat(ga.rb.rotation()).invert().multiply(quat(gb.rb.rotation()));
  const s = rel.x * axis.x + rel.y * axis.y + rel.z * axis.z;
  let a = 2 * Math.atan2(s, rel.w);
  if (a > Math.PI) a -= TAU;
  if (a < -Math.PI) a += TAU;
  return a;
}
/** a slide joint's travel: how far b's anchor is from a's along the axis, cm */
function relSlide(rec: JointRec) {
  const qa = quat(rec.ga.rb.rotation()), qb = quat(rec.gb.rb.rotation());
  const pa = rec.la.clone().applyQuaternion(qa).add(v3(rec.ga.rb.translation()));
  const pb = rec.lb.clone().applyQuaternion(qb).add(v3(rec.gb.rb.translation()));
  return pb.sub(pa).dot(rec.axis.clone().applyQuaternion(qa));
}
/** b's spin against a's about a world direction, rad/s */
const relSpin = (ga: Group, gb: Group, n: THREE.Vector3) => v3(gb.rb.angvel()).sub(v3(ga.rb.angvel())).dot(n);

/** A rubber band's look: two flat strands from a to b. */
export function bandMesh(color = '#c8553d') {
  const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color, roughness: 0.8 }));
  m.castShadow = true;
  m.userData.band = true;
  return m;
}
export function placeBand(m: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3, widthMm: number, thickMm: number, stretch = 0) {
  const d = Math.max(1e-3, a.distanceTo(b));
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), b.clone().sub(a).normalize());
  // (stretched, it gets thinner: rubber keeps its volume)
  const thin = 1 / Math.sqrt(1 + Math.max(0, stretch));
  m.scale.set((widthMm / 10) * thin * 2.2, (thickMm / 10) * thin, d);
}
/** a band's stiffness, g/s^2: a rubber band's two strands of E ~1.5 MPa rubber, or a string's EA */
export const bandK = (b: BandDef) => {
  const k = kindOf(b);
  if (k.EA) return (k.EA * 1e5) / Math.max(0.5, b.rest);
  return (2 * 1.5e7 * (b.width / 10) * (b.thick / 10)) / Math.max(0.5, b.rest);
};
/** how thick to draw it (mm): a string is round, a rubber band flat */
export const bandLook = (b: BandDef) => {
  const k = kindOf(b);
  return k.dia ? { w: k.dia / 2.2, t: k.dia } : { w: b.width, t: b.thick };
};

export class ElasticSim {
  springs: SpringState[] = [];
  bands: BandState[] = [];
  escapements: EscState[] = [];
  private byJoint = new Map<JointRec, SpringState>();

  constructor(
    private R: R,
    private world: RAPIER_NS.World,
    private dt: number,
    private log: (m: string, l?: 'info' | 'warn' | 'bad') => void,
    private gravity: () => number,
    /** the simulation's time, s (beats are counted in it, not in real time) */
    private now: () => number,
  ) {}

  // ------------------------------------------------------------------------------------ springs

  /** A spring joint was (re)made: set its motor up as its spring. */
  onJoint(rec: JointRec) {
    const def = rec.def.spring;
    if (!def) return;
    let st = this.byJoint.get(rec);
    if (!st) {
      const kind = rec.def.kind === 'ball' ? 'ball' : rec.slide ? 'prismatic' : 'revolute';
      st = { rec, def, kind, view: rec.view, rest: 0, wind: def.wind ?? 0, total: 0, last: 0, damping: 0, broken: false, setTold: false, slipTold: false, peak: 0 };
      this.byJoint.set(rec, st);
      this.springs.push(st);
    }
    if (st.broken) {
      this.world.removeImpulseJoint(rec.joint, true);
      return;
    }
    const zeta = def.zeta ?? 0.02;
    const R = this.R;
    if (st.kind === 'ball') {
      // stiffness about the world's x, y, z (the joint's frame: bodies start world-aligned): the bend
      // and twist stiffnesses turned into those axes (the diagonal of that tensor)
      const ax = rec.axis.clone().normalize();
      const across = new THREE.Vector3(...(def.across ?? [1, 0, 0])).transformDirection(rec.view.root.matrixWorld).normalize();
      const u = across.clone().sub(ax.clone().multiplyScalar(across.dot(ax))).normalize();
      const v = ax.clone().cross(u).normalize();
      st.u = u;
      st.v = v;
      const k1 = def.k, k2 = def.k2 ?? def.k, kt = def.kTwist ?? def.k;
      const K = [0, 0, 0].map((_, i) => {
        const e = [0, 0, 0];
        e[i] = 1;
        const E = new THREE.Vector3(...e);
        return k1 * u.dot(E) ** 2 + k2 * v.dot(E) ** 2 + kt * ax.dot(E) ** 2;
      }) as [number, number, number];
      st.kAxes = K;
      // (not steadied as a coil spring is: a bendy thing's pieces given inertia swung in big slow
      //  waves; its chain holds its bend right as it is. Its joints get more solver passes: sim.ts)
      st.targets ??= [0, 0, 0];
      st.cAxes = K.map((k, i) => {
        const e = new THREE.Vector3(i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0);
        const inv = invInertia(rec.ga.rb, e) + invInertia(rec.gb.rb, e);
        return inv > 0 ? 2 * zeta * Math.sqrt(k / inv) : 0;
      }) as [number, number, number];
      const raw = (rec.joint as any).rawSet;
      const h = rec.joint.handle;
      for (let i = 0; i < 3; i++) {
        raw.jointConfigureMotorModel(h, 3 + i, R.MotorModel.ForceBased);
        raw.jointConfigureMotorPosition(h, 3 + i, st.targets[i], K[i], st.cAxes[i]);
      }
      return;
    }
    const j = rec.joint as RAPIER_NS.RevoluteImpulseJoint;
    j.configureMotorModel(R.MotorModel.ForceBased);
    this.steady(rec, st);
    if (st.kind === 'prismatic') {
      const ma = rec.ga.fixed ? Infinity : rec.ga.rb.mass(), mb = rec.gb.fixed ? Infinity : rec.gb.rb.mass();
      const m = ma === Infinity ? mb : mb === Infinity ? ma : (ma * mb) / (ma + mb);
      st.damping = 2 * zeta * Math.sqrt(def.k * (Number.isFinite(m) ? m : 1));
      j.setLimits(def.min ?? -1e4, def.max ?? 1e4);
      j.configureMotorPosition(st.rest + st.wind, def.k, st.damping);
    } else {
      const n = rec.axis;
      const inv = invInertia(rec.ga.rb, n) + invInertia(rec.gb.rb, n);
      st.damping = inv > 0 ? 2 * zeta * Math.sqrt(def.k / inv) : 0;
      st.last = relAngle(rec.ga, rec.gb, rec.axis);
    }
    console.info(`[elastic] ${rec.view.inst.name}: ${def.label ?? rec.def.name} ${st.kind} spring, k ${def.k.toExponential(2)}, damping ${st.damping.toExponential(2)}`);
  }

  /** All joints made: a bendy thing's pieces get drag on their own motion, as its material and the
   *  air give it. Its joints' damping only knows their two neighbours, so a heavy weight on a soft
   *  bar swung on and on (and swings past 60 degrees at a joint fed it: rubber with 63 g on its end
   *  swung harder and harder). Damping each joint for everything beyond it made the solver chatter;
   *  drag on the pieces, which the engine solves itself, settles it. Rubber, foam, TPU most (about
   *  2 a second), plastics some (0.6), steel little (0.35). */
  finishBends() {
    const drag = new Map<Group, number>();
    for (const st of this.springs) if (st.kind === 'ball' && !st.broken)
      for (const g of [st.rec.ga, st.rec.gb]) if (!g.fixed) drag.set(g, Math.max(drag.get(g) ?? 0, 7 * (st.def.zeta ?? 0.05)));
    for (const [g, d] of drag) {
      g.rb.setAngularDamping(Math.max(g.rb.angularDamping(), d));
      g.rb.setLinearDamping(Math.max(g.rb.linearDamping(), d * 0.5));
    }
    if (drag.size) console.info(`[elastic] ${drag.size} bendy pieces given drag (${[...new Set(drag.values())].map((d) => d.toFixed(2)).join(', ')} a second)`);
  }

  /** A stiff spring on a light end: the step can't follow it, and Rapier's spring motor then pushes
   *  the wrong amount, even the wrong way (3 N up on a coil spring's bare 0.87 g top shortened it by
   *  1 mm). Such an end gets more inertia, not weight (its gravity is scaled to match), until the
   *  spring's swing takes about 12 steps: it then moves a little more slowly, but holds its force
   *  right. (Rapier: with 100 g on the end the force came out within 2 %.) */
  private extra = new Map<number, { rb: RAPIER_NS.RigidBody; real: number; m: number; i: number }>();
  private steady(rec: JointRec, st: SpringState) {
    const sides = [rec.ga, rec.gb].filter((g) => !g.fixed && g.rb.isDynamic());
    if (!sides.length) return;
    const per = 4 * this.dt * this.dt * sides.length; // (k * per = what keeps omega * dt <= 0.5)
    for (const g of sides) {
      const rb = g.rb;
      let e = this.extra.get(rb.handle);
      if (!e) this.extra.set(rb.handle, (e = { rb, real: rb.mass(), m: 0, i: 0 }));
      let m = e.m, i = e.i;
      if (st.kind === 'prismatic') m = Math.max(m, st.def.k * per - e.real);
      else {
        const own = invInertia(rb, rec.axis.clone().applyQuaternion(quat(rec.ga.rb.rotation())));
        if (own > 0) i = Math.max(i, st.def.k * per - (1 / own - e.i));
      }
      if (m <= e.m + 1e-9 && i <= e.i + 1e-9) continue;
      const com = (rb as any).localCom?.() ?? { x: 0, y: 0, z: 0 };
      rb.setAdditionalMassProperties(m, com, { x: i, y: i, z: i }, { x: 0, y: 0, z: 0, w: 1 }, true);
      rb.setGravityScale(e.real / (e.real + m), true);
      console.info(`[elastic] ${rec.view.inst.name}: a light end on a stiff spring: ${m > e.m ? `${(m / e.real).toFixed(1)}x its mass ` : ''}${i > e.i ? `+${i.toExponential(1)} g*cm^2 ` : ''}added as inertia only (weight unchanged), so the step holds its spring right`);
      e.m = m;
      e.i = i;
    }
  }

  springsOf(uid: string) {
    return this.springs.filter((s) => s.view.inst.uid === uid);
  }

  /** Wind a windable spring by `turns` (as its key does; its click holds it). Returns how far it went. */
  wind(uid: string, turns: number) {
    const st = this.springsOf(uid).find((s) => s.def.windable && !s.broken);
    if (!st) return 0;
    const before = st.wind;
    const max = st.def.maxWind ?? Infinity;
    st.wind = Math.min(st.total + max, st.wind + turns * TAU);
    if (st.wind < st.total) st.wind = Math.max(st.total, st.wind);
    const done = (st.wind - before) / TAU;
    if (turns > 0 && done < turns - 1e-3) this.log(`${st.view.inst.name}: fully wound (${((st.wind - st.total) / TAU).toFixed(2)} turns): it won't take more`, 'warn');
    console.info(`[elastic] ${st.view.inst.name}: wound ${done.toFixed(2)} turns, now ${((st.wind - st.total) / TAU).toFixed(2)} turns up`);
    return done;
  }
  /** Let a mainspring down: its click lets go and it unwinds itself (it stays as it is, relaxed). */
  letDown(uid: string) {
    const st = this.springsOf(uid).find((s) => s.def.windable);
    if (!st) return;
    st.wind = st.total;
    console.info(`[elastic] ${st.view.inst.name}: let down`);
  }

  /** each step, before the engine's: springs' targets; bands' pulls; escapements */
  before() {
    for (const st of this.springs) {
      if (st.broken) continue;
      const rec = st.rec;
      if (st.kind === 'revolute') {
        const a = relAngle(rec.ga, rec.gb, rec.axis);
        let d = a - st.last;
        if (d > Math.PI) d -= TAU;
        if (d < -Math.PI) d += TAU;
        st.total += d;
        st.last = a;
        const disp = st.total - st.rest - st.wind;
        // (a mainspring wound past what its strip takes slips round in its barrel)
        if (st.def.windable && st.def.maxWind && Math.abs(disp) > st.def.maxWind * (st.def.brittle ? 1.15 : 1)) {
          // (a 3D-printed one has no bridle: forced past what it takes, it snaps)
          if (st.def.brittle) { this.snap(st, `wound ${this.amount(st, Math.abs(disp))}, past what it takes`); continue; }
          st.wind = st.total - st.rest + Math.sign(-disp) * st.def.maxWind;
          if (!st.slipTold) {
            st.slipTold = true;
            this.log(`${st.view.inst.name}: ${st.def.label ?? 'the spring'} slipped: it is fully wound`, 'warn');
          }
        }
        if (!st.def.windable) this.yieldOrBreak(st, disp);
        if (st.broken) continue;
        const now = st.total - st.rest - st.wind;
        // the motor's target, as far back from here as the spring is out. Rapier takes the shorter way
        // round to a target (its error wraps at half a turn), so the motor carries at most a quarter
        // turn of it (and the stiffness, solved with the step: stable however stiff), and the rest of
        // a spring wound several turns pushes as a plain torque on both sides
        if (st.own) {
          // (slack, not off: both 0 would divide 0 by 0 in the engine's motor)
          (rec.joint as RAPIER_NS.RevoluteImpulseJoint).configureMotorPosition(a, 0, 1e-6);
          continue;
        }
        const held = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, now));
        (rec.joint as RAPIER_NS.RevoluteImpulseJoint).configureMotorPosition(a - held, st.def.k, st.damping);
        if (held !== now) {
          const q = rec.ga.rb.rotation();
          const n = rec.axis.clone().applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w));
          const imp = n.multiplyScalar(-st.def.k * (now - held) * this.dt);
          if (!rec.gb.fixed) rec.gb.rb.applyTorqueImpulse({ x: imp.x, y: imp.y, z: imp.z }, true);
          if (!rec.ga.fixed) rec.ga.rb.applyTorqueImpulse({ x: -imp.x, y: -imp.y, z: -imp.z }, true);
        }
      } else if (st.kind === 'prismatic') {
        st.total = relSlide(rec);
        const disp = st.total - st.rest - st.wind;
        const restBefore = st.rest;
        this.yieldOrBreak(st, disp);
        if (!st.broken && st.rest !== restBefore) (rec.joint as RAPIER_NS.PrismaticImpulseJoint).configureMotorPosition(st.rest + st.wind, st.def.k, st.damping);
      } else this.bendCheck(st);
    }
    for (const b of this.bands) this.pullBand(b);
    for (const e of this.escapements) this.escape(e);
  }

  private yieldOrBreak(st: SpringState, disp: number) {
    const def = st.def;
    st.peak = Math.max(st.peak, Math.abs(disp));
    if (def.breakAt && Math.abs(disp) > def.breakAt) return this.snap(st, `pushed ${this.amount(st, Math.abs(disp))} from its rest`);
    if (def.yieldAt && Math.abs(disp) > def.yieldAt) {
      // it bends for good: it comes back only to where the yield left it
      st.rest += disp - Math.sign(disp) * def.yieldAt;
      if (!st.setTold) {
        st.setTold = true;
        this.log(`${st.view.inst.name}: ${def.label ?? 'it'} was pushed past what it takes (${this.amount(st, def.yieldAt)}) and took a set: it won't come all the way back`, 'warn');
      }
    }
  }
  private amount(st: SpringState, x: number) {
    return st.kind === 'prismatic' ? `${(x * 10).toFixed(1)} mm` : `${((x * 180) / Math.PI).toFixed(0)} deg`;
  }

  /** a bendy object's piece: how hard it is bent (stress at its surface); a set, or snapping */
  private bendCheck(st: SpringState) {
    const b = st.def.bend;
    if (!b || !st.u || !st.v || !st.targets) return;
    const rec = st.rec;
    const rel = quat(rec.ga.rb.rotation()).invert().multiply(quat(rec.gb.rb.rotation()));
    const im = new THREE.Vector3(rel.x, rel.y, rel.z);
    const sn = im.length();
    const ang = 2 * Math.atan2(sn, Math.abs(rel.w)) * Math.sign(rel.w || 1);
    const rv = sn > 1e-9 ? im.multiplyScalar(ang / sn) : im.multiplyScalar(2); // (its rotation vector, in piece a's frame)
    const t = new THREE.Vector3(...st.targets);
    const ex = rv.clone().sub(t); // (bent this far from where it rests)
    const bu = ex.dot(st.u), bv = ex.dot(st.v);
    // bending about u bows it along v: stress E * (angle / length) * (half the thickness that way)
    const stress = Math.max(Math.abs((b.E * bu) / b.s) * b.cv, Math.abs((b.E * bv) / b.s) * b.cu);
    st.peak = Math.max(st.peak, stress / b.breakStress);
    if (stress > b.breakStress) return this.snap(st, `bent ${((Math.hypot(bu, bv) * 180) / Math.PI).toFixed(0)} deg at one place`);
    if (stress > b.yieldStress) {
      // the part past the yield stays: its rest moves by that share
      const keep = 1 - b.yieldStress / stress;
      const shift = st.u.clone().multiplyScalar(bu * keep).add(st.v.clone().multiplyScalar(bv * keep));
      st.targets = [st.targets[0] + shift.x, st.targets[1] + shift.y, st.targets[2] + shift.z];
      const raw = (rec.joint as any).rawSet;
      for (let i = 0; i < 3; i++) raw.jointConfigureMotorPosition(rec.joint.handle, 3 + i, st.targets[i], st.kAxes![i], st.cAxes![i]);
      if (!st.setTold) {
        st.setTold = true;
        this.log(`${st.view.inst.name} was bent past what it takes and stays bent a little (it took a set)`, 'warn');
      }
    }
  }

  private snap(st: SpringState, how: string) {
    st.broken = true;
    (st.rec as any).broken = true;
    this.world.removeImpulseJoint(st.rec.joint, true);
    st.def.broke?.(); // (its drawing comes apart there too)
    this.log(`${st.view.inst.name}: ${st.def.label ?? 'it'} snapped (${how})`, 'bad');
  }

  /** what a spring holds now: N (slide) or N*m (turn), and its energy in mJ */
  reading(st: SpringState) {
    if (st.kind === 'ball') return { force: 0, energy: 0, disp: 0 };
    const disp = st.total - st.rest - st.wind;
    const f = -st.def.k * disp; // (g*cm/s^2 or g*cm^2/s^2)
    const energy = 0.5 * st.def.k * disp * disp; // g*cm^2/s^2 = 1e-7 J
    return { force: st.kind === 'prismatic' ? f / 1e5 : f / 1e7, energy: energy / 1e4, disp };
  }

  /** each drawn frame: springs' looks */
  sync() {
    for (const st of this.springs) {
      if (!st.def.look) continue;
      st.def.look({ travel: st.kind === 'prismatic' ? st.total : st.total - st.rest, wind: st.wind, turned: st.total });
    }
  }
  /** a rubber band's state while running (the app draws it): snapped, how hard it pulls (N) */
  bandState(id: string) {
    const b = this.bands.find((x) => x.def.id === id);
    return b ? { broken: b.broken, force: b.force, peak: b.peak } : null;
  }

  // ------------------------------------------------------------------------------------ rubber bands

  addBand(def: BandDef, groupOf: (key: string) => Group | undefined, member: (key: string) => Member | undefined) {
    const ka = `${def.a.uid}/${def.a.body}`, kb = `${def.b.uid}/${def.b.body}`;
    const ga = groupOf(ka), gb = groupOf(kb), ma = member(ka), mb = member(kb);
    if (!ga || !gb || !ma || !mb) return false;
    const la = new THREE.Vector3(...def.a.at).applyQuaternion(ma.offRot).add(ma.offPos);
    const lb = new THREE.Vector3(...def.b.at).applyQuaternion(mb.offRot).add(mb.offPos);
    this.bands.push({ def, ga, gb, la, lb, k: bandK(def), broken: false, stretch: 0, force: 0, peak: 0 });
    console.info(`[elastic] ${kindOf(def).label.toLowerCase()} ${def.id}: ${def.rest.toFixed(1)} cm unstretched, ${(bandK(def) / 1e5).toFixed(2)} N/cm`);
    return true;
  }
  /** a rubber band that is tight pulls its two ends together (it never pushes) */
  private pullBand(b: BandState) {
    if (b.broken || b.ga === b.gb) return;
    const qa = quat(b.ga.rb.rotation()), qb = quat(b.gb.rb.rotation());
    const ra = b.la.clone().applyQuaternion(qa), rb = b.lb.clone().applyQuaternion(qb);
    const pa = ra.clone().add(v3(b.ga.rb.translation())), pb = rb.clone().add(v3(b.gb.rb.translation()));
    const d = pa.distanceTo(pb);
    b.stretch = d - b.def.rest;
    if (b.stretch <= 0) { b.force = 0; return; }
    const strain = b.stretch / b.def.rest;
    const kind = kindOf(b.def);
    if (!kind.EA && strain > 7) {
      b.broken = true;
      this.log(`rubber band ${b.def.id} snapped: stretched to ${(strain + 1).toFixed(1)}x its length`, 'bad');
      return;
    }
    const dir = pb.clone().sub(pa).divideScalar(d);
    const va = v3(b.ga.rb.linvel()).add(v3(b.ga.rb.angvel()).cross(ra));
    const vb = v3(b.gb.rb.linvel()).add(v3(b.gb.rb.angvel()).cross(rb));
    const opening = vb.sub(va).dot(dir);
    const ma = b.ga.fixed ? Infinity : b.ga.rb.mass(), mb = b.gb.fixed ? Infinity : b.gb.rb.mass();
    const m = ma === Infinity ? mb : mb === Infinity ? ma : (ma * mb) / (ma + mb);
    // (rubber stiffens as it nears its limit; and the step can only take so stiff a pull on light
    //  ends: past that it is held to what stays steady)
    const k = Math.min(b.k * (kind.EA ? 1 : 1 + 0.04 * strain * strain), m * 150 * 150);
    const c = 2 * 0.15 * Math.sqrt(k * m);
    const f = Math.max(0, k * b.stretch + c * opening);
    b.force = f / 1e5;
    // (a string breaks at a pull, jerks included: a weight dropped on a slack line can snap it)
    if (kind.breakN && b.force > kind.breakN) {
      b.broken = true;
      this.log(`${kind.label.toLowerCase()} ${b.def.id} broke: pulled with ${b.force.toFixed(0)} N (it takes about ${kind.breakN} N)`, 'bad');
      b.force = 0;
      return;
    }
    b.peak = Math.max(b.peak, b.force);
    // a taut band twisting: rubber turns its twist into heat, so a weight spinning on it slows down
    // (most of its spin gone in a second or so) instead of spinning on and on
    const spin = v3(b.gb.rb.angvel()).sub(v3(b.ga.rb.angvel())).dot(dir);
    const ia = b.ga.fixed ? 0 : invInertia(b.ga.rb, dir), ib = b.gb.fixed ? 0 : invInertia(b.gb.rb, dir);
    if (Math.abs(spin) > 1e-3 && ia + ib > 0) {
      const tw = (-spin * Math.min(1, 3 * this.dt)) / (ia + ib);
      if (!b.gb.fixed) kickTwist(b.gb.rb, { x: dir.x * tw, y: dir.y * tw, z: dir.z * tw }, pb);
      if (!b.ga.fixed) kickTwist(b.ga.rb, { x: -dir.x * tw, y: -dir.y * tw, z: -dir.z * tw }, pa);
    }
    const imp = dir.multiplyScalar(f * this.dt);
    if (!b.ga.fixed) kickAt(b.ga.rb, { x: imp.x, y: imp.y, z: imp.z }, { x: pa.x, y: pa.y, z: pa.z });
    if (!b.gb.fixed) kickAt(b.gb.rb, { x: -imp.x, y: -imp.y, z: -imp.z }, { x: pb.x, y: pb.y, z: pb.z });
  }

  // ------------------------------------------------------------------------------------ escapements

  addEscapement(view: PartView, def: EscapementDef, joints: JointRec[], memberOf?: (key: string) => Member | undefined) {
    const wheel = joints.find((j) => j.view === view && j.def.b === def.wheel);
    const osc = joints.find((j) => j.view === view && j.def.b === def.osc);
    if (!wheel || !osc) return;
    const lever = def.lever ? joints.find((j) => j.view === view && j.def.b === def.lever) : undefined;
    if (def.lever && !lever) return;
    const phi = (def.impulseDeg * Math.PI) / 180;
    const e: EscState = {
      def, view, wheel, osc, zero: 0, oscTotal: 0, oscLast: relAngle(osc.ga, osc.gb, osc.axis), engaged: false, s: 1, dir: 0,
      wheelLast: relAngle(wheel.ga, wheel.gb, wheel.axis), wheelTotal: 0, wheelAt: 0, thAt: 0,
      r: (2 * phi) / (Math.PI / def.teeth), phi, locked: null, beats: [], amp: 0, ampNow: 0, kicked: false, told: new Set(), holdTorque: 200 * KGCM,
      memberOf, deepest: 0, lever,
    };
    if (def.kind === 'pendulum') {
      // the middle: where the bob hangs straight down (whichever way the part was put)
      const n = osc.axis.clone().normalize();
      const pivot = osc.la.clone().add(v3(osc.ga.rb.translation()));
      const rod = v3(osc.gb.rb.worldCom()).sub(pivot);
      const down = new THREE.Vector3(0, -1, 0);
      const rp = rod.clone().sub(n.clone().multiplyScalar(rod.dot(n)));
      const dp = down.clone().sub(n.clone().multiplyScalar(down.dot(n)));
      if (dp.length() < 0.3) this.log(`${view.inst.name}: its pendulum can't hang (it lies flat): put the escapement on an upright face`, 'warn');
      else if (rp.length() > 1e-6) {
        // (the angle to turn the rod by, about the axis, to point it down)
        e.zero = Math.atan2(rp.clone().cross(dp).dot(n), rp.dot(dp));
        e.oscTotal = 0;
        if (Math.abs(e.zero) > 0.05) console.info(`[escapement] ${view.inst.name}: its pendulum hangs ${((e.zero * 180) / Math.PI).toFixed(0)} deg from where it was put`);
      }
    }
    // (the escape wheel's joint: its motor holds it, or lets it go)
    (wheel.joint as RAPIER_NS.RevoluteImpulseJoint).configureMotorModel(this.R.MotorModel.ForceBased);
    this.escapements.push(e);
    if (def.leverGeom && memberOf) console.info(`[escapement] ${view.inst.name}: Swiss lever: banks at ${def.leverGeom.bankDeg.toFixed(1)} deg, the balance's lift ${(2 * def.leverGeom.liftDeg).toFixed(0)} deg, impulse pin ${(def.leverGeom.rp * 20).toFixed(2)} mm across, ${def.leverGeom.rr.toFixed(2)} cm out on the roller; lever ${def.leverGeom.Lp.toFixed(2)} cm to its fork`);
    if (def.geom && memberOf) console.info(`[escapement] ${view.inst.name}: real shapes: ${def.geom.teeth} teeth (tips ${def.geom.Rt.toFixed(2)} cm, roots ${def.geom.Rr.toFixed(2)} cm), pallets ${(def.geom.wp * 10).toFixed(1)} mm wide, arbor ${def.geom.arbor.toFixed(2)} cm above the wheel`);
    else console.info(`[escapement] ${view.inst.name}: ${def.kind}, ${def.teeth} teeth, push +-${def.impulseDeg} deg, lever ${e.r.toFixed(2)}`);
  }

  /** the gears (mechanics.ts): a locked escape wheel holds its train back through them */
  mech: { held: Set<number>; effInv(rb: RAPIER_NS.RigidBody, n: THREE.Vector3): number; settle(): void; nudge(rb: RAPIER_NS.RigidBody, n: THREE.Vector3, a: number): boolean } | null = null;

  private lock(e: EscState, on: boolean) {
    if (e.locked === on) return;
    e.locked = on;
    const h = e.wheel.gb.rb.handle;
    if (on) this.mech?.held.add(h);
    else this.mech?.held.delete(h);
    const j = e.wheel.joint as RAPIER_NS.RevoluteImpulseJoint;
    if (on) {
      j.configureMotorVelocity(0, e.holdTorque / 0.002);
      j.setMotorMaxForce(e.holdTorque);
    } else {
      j.configureMotorVelocity(0, 0);
      j.setMotorMaxForce(0);
    }
  }

  private escape(e: EscState) {
    const f = e.osc.ga, o = e.osc.gb, w = e.wheel.gb;
    const n = e.osc.axis.clone().applyQuaternion(quat(f.rb.rotation())).normalize();
    // the oscillator's angle from its middle, counted on past half a turn
    const a = relAngle(f, o, e.osc.axis);
    let d = a - e.oscLast;
    if (d > Math.PI) d -= TAU;
    if (d < -Math.PI) d += TAU;
    e.oscTotal += d;
    e.oscLast = a;
    const th = e.oscTotal - e.zero;
    // (the escape wheel's angle too, counted on)
    const aw = relAngle(e.wheel.ga, w, e.wheel.axis);
    let dw = aw - e.wheelLast;
    if (dw > Math.PI) dw -= TAU;
    if (dw < -Math.PI) dw += TAU;
    e.wheelTotal += dw;
    e.wheelLast = aw;
    const wo = relSpin(f, o, n);
    // the oscillator turns about its pivot, not its own middle: a pendulum's inertia there is its
    // bob's m d^2 as well, and a push on it is a push at the bob (a twist at its middle would just be
    // undone by the pivot)
    const pivot = e.osc.la.clone().applyQuaternion(quat(f.rb.rotation())).add(v3(f.rb.translation()));
    const rc = v3(o.rb.worldCom()).sub(pivot);
    rc.sub(n.clone().multiplyScalar(rc.dot(n)));
    const d2 = rc.lengthSq();
    const own = invInertia(o.rb, n);
    const io = own > 0 ? 1 / (1 / own + o.rb.mass() * d2) : 0;
    const swingBy = (A: number) => {
      if (!o.rb.isDynamic() || !A) return;
      if (d2 < 1e-6) return kickTwist(o.rb, { x: n.x * A, y: n.y * A, z: n.z * A });
      const F = n.clone().cross(rc).multiplyScalar(A / d2); // (rc x F = A n)
      const c = o.rb.worldCom();
      kickAt(o.rb, { x: F.x, y: F.y, z: F.z }, { x: c.x, y: c.y, z: c.z });
    };
    // its first nudge: as if swung by hand to `startDeg` and let go at the middle (a lever's balance a
    // step late: once its shapes have met the train's push on the wheel, and know it)
    if (!e.kicked && !(e.lever && !e.vSet)) {
      e.kicked = true;
      const A = (e.def.startDeg * Math.PI) / 180;
      let omegaN = 0;
      if (e.def.kind === 'pendulum') {
        const L = Math.max(0.5, v3(o.rb.worldCom()).sub(e.osc.la.clone().add(v3(f.rb.translation()))).length());
        omegaN = Math.sqrt(this.gravity() / L);
      } else {
        const sp = this.byJoint.get(e.osc);
        if (sp && io > 0) omegaN = Math.sqrt(sp.def.k * io);
      }
      e.omegaN = omegaN;
      if (io > 0 && omegaN > 0 && A > 0) {
        swingBy((A * omegaN) / io);
        console.info(`[escapement] ${e.view.inst.name}: set swinging to ${e.def.startDeg} deg (natural ${(TAU / omegaN).toFixed(2)} s a swing)`);
        // (a lever's shapes meet before the engine's first step moves anything: else the balance
        //  swings its pin into the fork's wall, unchecked for a step)
        if (e.lever && e.def.geom && e.memberOf) this.escapeLever(e);
      }
    }
    // a pendulum's air drag and its suspension's losses (a balance's are in its hairspring): Q about
    // 125, a plain clock's; without them the escapement's pushes would swing it ever higher
    if (e.def.kind === 'pendulum' && e.omegaN && io > 0) swingBy((-2 * 0.004 * e.omegaN * wo * this.dt) / io);
    e.ampNow = Math.max(e.ampNow, Math.abs(th));
    if (e.def.geom && e.memberOf) return; // (its shapes meet after the engine's step: afterStep)
    // Swung (or pushed by hand) past the ends of its pallets' locking arcs: they are off the teeth,
    // nothing holds the wheel, and the train runs free (the spring unwinding fast) until a pallet
    // comes back in and a tooth drops onto its locking face again.
    if (e.def.clearDeg !== undefined && Math.abs(th) > (e.def.clearDeg * Math.PI) / 180) {
      e.engaged = false;
      if (!e.free) {
        e.free = true;
        this.lock(e, false);
        console.info(`[escapement] ${e.view.inst.name}: swung ${((th * 180) / Math.PI).toFixed(0)} deg, past its pallets' ${e.def.clearDeg} deg: they are off the teeth and the wheel runs free`);
        if (!e.told.has('free')) {
          e.told.add('free');
          this.log(`${e.view.inst.name}: its anchor swung past the escape wheel's teeth: nothing holds the train, so it runs free until the pallets come back in`, 'warn');
        }
      }
      return;
    }
    if (e.free) {
      e.free = false;
      console.info(`[escapement] ${e.view.inst.name}: its pallets are back in the teeth`);
    }
    if (Math.abs(th) >= e.phi) {
      e.engaged = false;
      this.lock(e, true);
      return;
    }
    if (!e.engaged) {
      // a beat: a pallet meets a tooth; it pushes the way the oscillator is going
      e.engaged = true;
      e.s = Math.sign(wo) || 1;
      e.thAt = th;
      e.wheelAt = e.wheelTotal;
      e.beats.push(this.now());
      if (e.beats.length > 12) e.beats.shift();
      e.amp = e.ampNow;
      e.ampNow = 0;
      this.lock(e, false);
    }
    // the tooth on the pallet: the wheel can't run ahead of the oscillator (it pushes it instead),
    // whichever way the train turns it. (The train in step first: the wheel's speed as the gears
    // share it; and the wheel with the whole train it drives: a heavy barrel behind it takes as
    // much holding back, and gives the pendulum as much of a push.)
    this.mech?.settle();
    const wws = relSpin(f, w, n);
    if (Math.abs(wws) > 1e-3) e.dir = Math.sign(wws);
    const dir = e.dir || 1;
    const fw = dir * wws, pace = (e.s * wo) / e.r;
    const iw = this.mech ? this.mech.effInv(w.rb, n) : invInertia(w.rb, n);
    if (iw <= 0) return;
    const kickWheel = (t: number) => {
      if (w.rb.isDynamic()) kickTwist(w.rb, { x: n.x * t, y: n.y * t, z: n.z * t });
      if (f.rb.isDynamic()) kickTwist(f.rb, { x: -n.x * t, y: -n.y * t, z: -n.z * t });
    };
    let fwAfter = fw;
    if (fw > pace) {
      const P = (fw - pace) / (iw + io / (e.r * e.r));
      kickWheel(-dir * P);
      swingBy((e.s * P) / e.r);
      fwAfter = fw - P * iw;
    }
    // the train also gains speed within each step (its spring pushes it on): what it has run ahead
    // of the swing so far (half a tooth over the whole push) is taken off it, not passed on: as a
    // real tooth drops onto the next pallet, that bit is lost
    const allowed = Math.max(0, (e.s * (th - e.thAt)) / e.r);
    const ahead = dir * (e.wheelTotal - e.wheelAt) - allowed;
    if (ahead > 0 && fwAfter > 0) kickWheel((-dir * Math.min(fwAfter, (0.5 * ahead) / this.dt)) / iw);
    this.mech?.settle(); // (the train slows with its wheel)
  }

  /** The escapement as real shapes: wherever a tooth meets a pallet (escape2d.ts), the wheel (with
   *  the whole train behind it) and the pendulum are pushed apart, as hard as it takes for them not
   *  to go through each other, with the pallets' bit of friction. Locking, the push, the drop and the
   *  recoil all come from that. */
  /** After the engine's step and the gears' (the spring has pushed the train on, and the gears have
   *  turned the escape wheel to keep their ratio): the escapements' teeth and pallets meet. */
  afterStep() {
    for (const e of this.escapements) if (e.def.geom && e.memberOf) (e.lever ? this.escapeLever(e) : this.escapeShapes(e));
  }
  private escapeShapes(e: EscState) {
    const g = e.def.geom!;
    const fm = e.memberOf!(e.wheel.aKey), wm = e.memberOf!(e.wheel.bKey), om = e.memberOf!(e.osc.bKey);
    if (!fm || !wm || !om) return;
    const f = e.wheel.ga, w = e.wheel.gb, o = e.osc.gb;
    // (the pendulum turns about its pivot: its inertia there, and a push on it is one at its bob)
    const n = e.osc.axis.clone().applyQuaternion(quat(f.rb.rotation())).normalize();
    const pivot = e.osc.la.clone().applyQuaternion(quat(f.rb.rotation())).add(v3(f.rb.translation()));
    const rc = v3(o.rb.worldCom()).sub(pivot);
    rc.sub(n.clone().multiplyScalar(rc.dot(n)));
    const d2 = rc.lengthSq();
    const own = invInertia(o.rb, n);
    const io = own > 0 ? 1 / (1 / own + o.rb.mass() * d2) : 0;
    const swingBy = (A: number) => {
      if (!o.rb.isDynamic() || !A) return;
      if (d2 < 1e-6) return kickTwist(o.rb, { x: n.x * A, y: n.y * A, z: n.z * A });
      const Fv = n.clone().cross(rc).multiplyScalar(A / d2);
      const c = o.rb.worldCom();
      kickAt(o.rb, { x: Fv.x, y: Fv.y, z: Fv.z }, { x: c.x, y: c.y, z: c.z });
    };
    /** the pendulum turned about its pivot by `a` rad (put back out of a tooth) */
    const swingTo = (a: number) => {
      if (!o.rb.isDynamic() || !a) return;
      const rq = new THREE.Quaternion().setFromAxisAngle(n, a);
      const q = rq.clone().multiply(quat(o.rb.rotation()));
      const p = v3(o.rb.translation()).sub(pivot).applyQuaternion(rq).add(pivot);
      o.rb.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
      o.rb.setTranslation({ x: p.x, y: p.y, z: p.z }, true);
    };
    // each member's pose, then the wheel's and the anchor's in the frame's own plane (x, z)
    const pose = (m: Member, gr: Group) => {
      const q = quat(gr.rb.rotation());
      return { p: m.offPos.clone().applyQuaternion(q).add(v3(gr.rb.translation())), q: q.multiply(m.offRot) };
    };
    const F = pose(fm, f), W = pose(wm, w), A = pose(om, o);
    const qi = F.q.clone().invert();
    const flat = (p: THREE.Vector3): P2 => {
      const l = p.clone().sub(F.p).applyQuaternion(qi);
      return [l.x, l.z];
    };
    const turn = (q: THREE.Quaternion) => {
      const r = qi.clone().multiply(q);
      return 2 * Math.atan2(r.y, r.w);
    };
    const O = flat(W.p), Ap = flat(A.p);
    const aw = turn(W.q), aa = turn(A.q);
    const margin = Math.max(0.005, 0.05 * (g.Rt - g.Rr));
    const cs = escContacts(g, aw, O, aa, Ap, margin);
    if (!cs.length) return;
    const ny = new THREE.Vector3(0, 1, 0).applyQuaternion(F.q); // (the plane's +y: the way both turn)
    const sgn = ny.dot(n) >= 0 ? 1 : -1;
    const ww = v3(w.rb.angvel()).sub(v3(f.rb.angvel())).dot(ny);
    const wa = v3(o.rb.angvel()).sub(v3(f.rb.angvel())).dot(ny);
    this.mech?.settle();
    const iw = this.mech ? this.mech.effInv(w.rb, ny) : invInertia(w.rb, ny);
    // (speeds only: an overlap is put right below, by turning them apart, not by a push that would carry on)
    const r = escSolve(cs, O, Ap, ww, wa, w.rb.isDynamic() ? iw : 0, o.rb.isDynamic() ? io : 0, this.dt, 0);
    if (r.twistW && w.rb.isDynamic()) {
      kickTwist(w.rb, { x: ny.x * r.twistW, y: ny.y * r.twistW, z: ny.z * r.twistW });
      if (f.rb.isDynamic()) kickTwist(f.rb, { x: -ny.x * r.twistW, y: -ny.y * r.twistW, z: -ny.z * r.twistW });
      this.mech?.settle(); // (the train with its wheel)
    }
    if (r.twistA) swingBy(sgn * r.twistA);
    // overlapping: turned back apart (the wheel with its train, the pendulum about its pivot), shared
    // by how easily each turns
    const deepNow = cs.reduce((x, c) => Math.max(x, c.depth), 0);
    if (deepNow > 0.0005) {
      const fix = escSolve(cs.filter((c) => c.depth > 0), O, Ap, 0, 0, w.rb.isDynamic() ? iw : 0, o.rb.isDynamic() ? io : 0, 1, 0.9, 0, 6);
      if (fix.ww && w.rb.isDynamic() && !(this.mech?.nudge(w.rb, ny, fix.ww))) {
        const rq = new THREE.Quaternion().setFromAxisAngle(ny, fix.ww);
        const q = rq.multiply(quat(w.rb.rotation()));
        w.rb.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
      }
      if (fix.wa) swingTo(sgn * fix.wa);
    }
    // a beat: a tooth pushing on the other pallet now
    let deep = 0;
    cs.forEach((c, i) => {
      deep = Math.max(deep, c.depth);
      if (r.pushes[i] <= 0) return;
      if (c.tooth < 0 && !e.told.has('bank')) {
        e.told.add('bank');
        console.info(`[escapement] ${e.view.inst.name}: swung ${((e.ampNow * 180) / Math.PI).toFixed(1)} deg: a pallet hit the bottom of the teeth (the anchor banked)`);
      }
      if (c.tooth >= 0 && c.pallet !== e.lastPallet) {
        if (e.lastPallet === undefined) console.info(`[escapement] ${e.view.inst.name}: first tick: tooth ${c.tooth} on the ${c.pallet ? 'right' : 'left'} pallet`);
        e.lastPallet = c.pallet;
        e.beats.push(this.now());
        if (e.beats.length > 12) e.beats.shift();
        e.amp = e.ampNow;
        e.ampNow = 0;
      }
    });
    if (deep > (e.deepest ?? 0) + 0.2 * (g.Rt - g.Rr) / 4) {
      e.deepest = deep;
      console.info(`[escapement] ${e.view.inst.name}: a tooth and a pallet overlapped ${(deep * 10).toFixed(2)} mm (teeth ${((g.Rt - g.Rr) * 10).toFixed(1)} mm tall)`);
    }
  }

  /** A balance's Swiss lever (escape2d.ts leverStep): the escape wheel (with its train), the lever
   *  and the balance meet over the coming step in as many smaller steps as it takes, as real shapes;
   *  then each is given the speed it ends with, and set where those smaller steps put it (less what
   *  the engine's own step will move it). */
  private escapeLever(e: EscState) {
    const g = e.def.geom!, L = e.def.leverGeom!;
    const fm = e.memberOf!(e.wheel.aKey), wm = e.memberOf!(e.wheel.bKey), lm = e.memberOf!(e.lever!.bKey), bm = e.memberOf!(e.osc.bKey);
    if (!fm || !wm || !lm || !bm) return;
    const f = e.wheel.ga, w = e.wheel.gb, l = e.lever!.gb, o = e.osc.gb;
    const pose = (m: Member, gr: Group) => {
      const q = quat(gr.rb.rotation());
      return { p: m.offPos.clone().applyQuaternion(q).add(v3(gr.rb.translation())), q: q.multiply(m.offRot) };
    };
    const F = pose(fm, f), W = pose(wm, w), Lv = pose(lm, l), Bo = pose(bm, o);
    const qi = F.q.clone().invert();
    const flat = (p: THREE.Vector3): P2 => {
      const r = p.clone().sub(F.p).applyQuaternion(qi);
      return [r.x, r.z];
    };
    const turn = (q: THREE.Quaternion) => {
      const r = qi.clone().multiply(q);
      return 2 * Math.atan2(r.y, r.w);
    };
    const ny = new THREE.Vector3(0, 1, 0).applyQuaternion(F.q); // (the plane's +y: the way all three turn)
    const spin = (gr: Group) => v3(gr.rb.angvel()).sub(v3(f.rb.angvel())).dot(ny);
    // a body turning about its arbor (the lever's and the balance's): 1 / its inertia there, and how to
    // turn it on (a push at its centre of mass, as a twist alone would be undone by the arbor)
    const pivoted = (gr: Group, j: JointRec) => {
      const pivot = j.la.clone().applyQuaternion(quat(f.rb.rotation())).add(v3(f.rb.translation()));
      const rc = v3(gr.rb.worldCom()).sub(pivot);
      rc.sub(ny.clone().multiplyScalar(rc.dot(ny)));
      const d2 = rc.lengthSq();
      const own = invInertia(gr.rb, ny);
      const inv = own > 0 ? 1 / (1 / own + gr.rb.mass() * d2) : 0;
      /** its spin about the arbor changed by `dw` exactly as the arbor allows (its centre of mass moving
       *  round the arbor with it), so the engine's joint has nothing to undo */
      const spinBy = (dw: number) => {
        if (!gr.rb.isDynamic() || !dw) return;
        const av = gr.rb.angvel(), lv = gr.rb.linvel();
        const rf = v3(gr.rb.worldCom()).sub(pivot);
        const dl = ny.clone().cross(rf).multiplyScalar(dw);
        gr.rb.setAngvel({ x: av.x + ny.x * dw, y: av.y + ny.y * dw, z: av.z + ny.z * dw }, true);
        gr.rb.setLinvel({ x: lv.x + dl.x, y: lv.y + dl.y, z: lv.z + dl.z }, true);
      };
      const rotate = (a: number) => {
        if (!gr.rb.isDynamic() || !a) return;
        const rq = new THREE.Quaternion().setFromAxisAngle(ny, a);
        const q = rq.clone().multiply(quat(gr.rb.rotation()));
        const p = v3(gr.rb.translation()).sub(pivot).applyQuaternion(rq).add(pivot);
        gr.rb.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
        gr.rb.setTranslation({ x: p.x, y: p.y, z: p.z }, true);
      };
      return { inv, spinBy, rotate };
    };
    this.mech?.settle();
    const iw = w.rb.isDynamic() ? (this.mech ? this.mech.effInv(w.rb, ny) : invInertia(w.rb, ny)) : 0;
    const PL = pivoted(l, e.lever!), PB = pivoted(o, e.osc);
    const ang0 = [turn(W.q), turn(Lv.q), turn(Bo.q)];
    const w0 = [spin(w), spin(l), spin(o)];
    // The hairspring pushes here, in step with the shapes (its motor in the engine is left slack), and
    // the lever is poised (its weight balanced on its arbor, as a watch's is): the engine's own step
    // then has nothing more to give either of them.
    const hs = this.byJoint.get(e.osc);
    if (!e.ownTold) {
      e.ownTold = true;
      if (hs) hs.own = true;
      if (l.rb.isDynamic()) l.rb.setGravityScale(0, true);
      console.info(`[escapement] ${e.view.inst.name}: the hairspring ${hs ? `(k ${hs.def.k.toExponential(2)})` : '(none found)'} and the poised lever are worked with the shapes`);
    }
    let hair = 0;
    if (hs && !hs.broken && PB.inv > 0) {
      const a = relAngle(e.osc.ga, e.osc.gb, e.osc.axis);
      let d = a - hs.last;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      const disp = hs.total + d - hs.rest - hs.wind;
      const s = e.osc.axis.clone().applyQuaternion(quat(e.osc.ga.rb.rotation())).dot(ny) >= 0 ? 1 : -1;
      hair = (-hs.def.k * s * disp - hs.damping * w0[2]) * PB.inv * this.dt;
    }
    // The engine's next step will push the wheel on again (the mainspring through the train) before
    // it moves it: as much as it did last step. The shapes meet with that push in already, and the
    // wheel is left that much slower, so it ends the step as the shapes allow.
    const dv = [e.vSet ? w0[0] - e.vSet[0] : 0, 0, 0];
    if (Math.abs(dv[0]) > 50) dv[0] = 0; // (a grab or a knock, not the train's steady push)
    const ang = ang0.slice(), ws = w0.map((x, i) => x + dv[i]);
    ws[2] += hair;
    const r = leverStep(g, L, flat(W.p), flat(Lv.p), flat(Bo.p), ang, ws, [iw, PL.inv, PB.inv], this.dt);
    const want = ws.map((x, i) => x - dv[i]);
    // their new speeds
    const tw = iw > 0 ? (want[0] - w0[0]) / iw : 0;
    if (tw && w.rb.isDynamic()) {
      kickTwist(w.rb, { x: ny.x * tw, y: ny.y * tw, z: ny.z * tw });
      if (f.rb.isDynamic()) kickTwist(f.rb, { x: -ny.x * tw, y: -ny.y * tw, z: -ny.z * tw });
      this.mech?.settle(); // (the train with its wheel)
    }
    PL.spinBy(want[1] - w0[1]);
    PB.spinBy(want[2] - w0[2]);
    // (and the frame the other way: the teeth, the banking pins and the hairspring push on it too)
    const back = (PL.inv > 0 ? (want[1] - w0[1]) / PL.inv : 0) + (PB.inv > 0 ? (want[2] - w0[2]) / PB.inv : 0);
    if (back && f.rb.isDynamic()) kickTwist(f.rb, { x: -ny.x * back, y: -ny.y * back, z: -ny.z * back });
    e.vSet = [spin(w), spin(l), spin(o)];
    // and where the smaller steps took them, less the engine's next step at those speeds
    const off = (i: number) => {
      let d = ang[i] - (ang0[i] + ws[i] * this.dt);
      d = Math.atan2(Math.sin(d), Math.cos(d));
      return Math.abs(d) > 1e-7 ? d : 0;
    };
    const dw = off(0);
    if (dw && w.rb.isDynamic() && !(this.mech?.nudge(w.rb, ny, dw))) {
      const rq = new THREE.Quaternion().setFromAxisAngle(ny, dw);
      const q = rq.multiply(quat(w.rb.rotation()));
      w.rb.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    }
    PL.rotate(off(1));
    PB.rotate(off(2));
    // the beat: a tooth on the other pallet now; and what the debug log wants to know
    for (const c of r.pushed) {
      if (c.what === 'tooth' && (c.tooth ?? -1) >= 0 && c.pallet !== e.lastPallet) {
        if (e.lastPallet === undefined) console.info(`[escapement] ${e.view.inst.name}: first tick: tooth ${c.tooth} on the ${c.pallet ? 'right' : 'left'} pallet stone`);
        e.lastPallet = c.pallet;
        e.beats.push(this.now());
        if (e.beats.length > 12) e.beats.shift();
        e.amp = e.ampNow;
        e.ampNow = 0;
      }
      if (c.what === 'fork' && !e.pinTold) {
        e.pinTold = true;
        console.info(`[escapement] ${e.view.inst.name}: the impulse pin met the fork (balance at ${((ang0[2] * 180) / Math.PI).toFixed(1)} deg, lever at ${((ang0[1] * 180) / Math.PI).toFixed(1)} deg)`);
      }
    }
    if (r.substeps > (e.substeps ?? 0) + 3) {
      e.substeps = r.substeps;
      console.info(`[escapement] ${e.view.inst.name}: swinging ${((Math.abs(w0[2]) * 180) / Math.PI).toFixed(0)} deg/s: met in ${r.substeps} smaller steps a step`);
    }
    if (r.deepest > (e.deepest ?? 0) + 0.002) {
      e.deepest = r.deepest;
      console.info(`[escapement] ${e.view.inst.name}: two of its shapes overlapped ${(r.deepest * 10).toFixed(3)} mm (impulse pin ${(L.rp * 20).toFixed(2)} mm across)`);
    }
  }

  /** an escapement's beats per minute (simulated time; 0 when it has stopped) and swing, degrees */
  escReading(uid: string) {
    const e = this.escapements.find((x) => x.view.inst.uid === uid);
    if (!e) return null;
    const now = this.now();
    const b = e.beats;
    const recent = b.length >= 3 && now - b[b.length - 1] < 3 * ((b[b.length - 1] - b[0]) / (b.length - 1));
    const bpm = recent ? (60 * (b.length - 1)) / (b[b.length - 1] - b[0]) : 0;
    return { bpm, swing: (e.amp * 180) / Math.PI, beats: b.length };
  }
}
