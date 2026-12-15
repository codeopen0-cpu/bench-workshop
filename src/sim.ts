// Running the bench: physics with Rapier. Parts glued together become ONE rigid body (with all their
// shapes), so glue never wobbles; only real moving joints (servo shafts, motor hubs) are joints, each
// driven by a motor with the actuator's real torque limit and speed.
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { kickAt, kickTwist } from './kicks';
import { alive, safeContact } from './lib/contact';
import { Mechanics, invInertia as invInertiaOf } from './mechanics';
import { ElasticSim, type BandDef } from './elastic';
import { AirDrag } from './airDrag';
import { MagnetSim, type MagnetBody, type SteelBody } from './magnets';
import { drawThruster, stepThruster, type Thruster } from './thrusters';
import { FluidSim, type FluidOptions } from './fluid';
import { HeatSim, PART_HEAT, type PieceInfo } from './heat';
import { AIR_T, glow } from './materials';
import { P0, type Chamber } from './fluidGas';
import { placeTrackLinks, type TrackLook } from './parts/mechanics';
import * as THREE from 'three';
import { GRAVITY, KGCM, type ActuatorSpec, type JointDef, type Shape } from './parts/types';
import type { PartView } from './views';

type R = typeof RAPIER_NS;
export const STEP = 1 / 240; // physics step, s

export interface Member {
  view: PartView;
  body: string;
  obj: THREE.Object3D;
  offPos: THREE.Vector3; // body frame relative to its rigid group, at the start
  offRot: THREE.Quaternion;
  /** `${uid}/${body}` */
  key: string;
  /** its mass (g) and the middle of its shapes in its own frame (cm) */
  mass: number;
  com: THREE.Vector3;
}
/** Every joint between two rigid pieces (motors' and free ones), so one can be made again when glue
 *  breaks and a piece it holds becomes a rigid body of its own. */
export interface JointRec {
  view: PartView;
  def: JointDef;
  ga: Group;
  gb: Group;
  /** the member each side belongs to */
  aKey: string;
  bKey: string;
  joint: RAPIER_NS.ImpulseJoint;
  /** the anchor in each side's rigid-body frame; the axis in both (they share their frame's turn) */
  la: THREE.Vector3;
  lb: THREE.Vector3;
  axis: THREE.Vector3;
  slide: boolean;
  act: Actuator | null;
  /** an elastic joint that snapped: it isn't made again */
  broken?: boolean;
}
export interface Group {
  key: string;
  members: Member[];
  rb: RAPIER_NS.RigidBody;
  fixed: boolean;
}

export interface Actuator {
  id: string; // `${uid}/${joint}`
  view: PartView;
  def: JointDef;
  spec: ActuatorSpec;
  joint: RAPIER_NS.RevoluteImpulseJoint;
  ga: Group;
  gb: Group;
  axis: THREE.Vector3; // world axis at the start (= local axis of both groups)
  start: number; // the angle the joint started at (servo horn start angle), rad
  // commands
  target: number; // servo: wanted angle (rad); motor: power -1..1
  cmd: number; // servo: the target as it slews at the servo's speed
  volts: number;
  // readouts
  angle: number;
  speed: number;
  stalledFor: number;
  stallReported: boolean;
  /** driven by its wires (a device), not by the run panel's slider */
  electrical: boolean;
  limp: boolean; // no power / no signal / burnt: no torque at all
  /** the angle counted over any number of turns (steppers, free axles), rad */
  total: number;
  /** stepper: steps lost to overload, as an angle (its position is off by this much from what it was told) */
  slip: number;
  /** stepper: how fast its target moves (rad/s, smoothed): it follows without lagging behind */
  tvel: number;
  lastTarget: number;
  /** a slide joint: positions in cm along the axis */
  slide: boolean;
  la: THREE.Vector3; // the joint's anchor in each side's body frame (slide joints measure between them)
  lb: THREE.Vector3;
  /** a ratchet (a free axle that turns one way): holding against being turned back now */
  holding?: boolean;
}

const keyOf = (uid: string, body: string) => `${uid}/${body}`;

/** what the hand holds: a rigid piece, by a point on it, pulled to a target */
interface Hold {
  rb: RAPIER_NS.RigidBody; local: THREE.Vector3; target: THREE.Vector3;
  /** the member it took hold of (glue breaking can take that piece away from the rest) */
  key: string;
  /** which way it faces about the vertical (rad), turned by Q / E */
  yaw: number;
  /** too heavy to lift: said once */
  heavyTold: boolean;
  /** how hard it pulls: 1 = normal (the wheel changes it; no top limit) */
  strength: number;
}
/** a shape's outside surface, cm2 (for the heat it loses to the air) */
const areaOf = (s: Shape) =>
  s.kind === 'box' ? 8 * (s.hx * s.hy + s.hy * s.hz + s.hz * s.hx)
  : s.kind === 'cylinder' ? 2 * Math.PI * s.radius * (s.radius + 2 * s.halfHeight)
  : s.kind === 'ball' ? 4 * Math.PI * s.radius ** 2
  : 4.84 * Math.cbrt(volumeOf(s)) ** 2;
const volumeOf = (s: Shape) =>
  s.kind === 'box' ? 8 * s.hx * s.hy * s.hz
  : s.kind === 'cylinder' ? Math.PI * s.radius ** 2 * 2 * s.halfHeight
  : s.kind === 'hull' ? Math.max(1e-4, s.volume)
  : (4 / 3) * Math.PI * s.radius ** 3;

/** a pin as drawn: a red ball head on a short steel needle (the point is where it holds) */
function pinLook() {
  const g = new THREE.Group();
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.45, 16, 12), new THREE.MeshStandardMaterial({ color: 0xd62828, roughness: 0.35, emissive: 0x401010 }));
  head.position.y = 1.6;
  const needle = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.02, 1.6, 8), new THREE.MeshStandardMaterial({ color: 0xc8ccd2, metalness: 0.9, roughness: 0.25 }));
  needle.position.y = 0.8;
  g.add(head, needle);
  g.userData.pinMark = true;
  g.traverse((o) => (o.userData.ghost = true));
  return g;
}

export class Sim {
  world: RAPIER_NS.World;
  groups: Group[] = [];
  actuators: Actuator[] = [];
  time = 0;
  warnings: string[] = [];
  private byKey = new Map<string, Group>();
  private grab: Hold | null = null;
  /** more pieces held at once (marked with Ctrl+click, then one of them dragged): each keeps where it
   *  was from the first one, so they move as a bunch */
  private grabMore: (Hold & { offset: THREE.Vector3 })[] = [];
  /** touch surfaces of library parts ("touch" in their shape): `${uid}/${tag}` -> colliders */
  private tagged = new Map<string, RAPIER_NS.Collider[]>();
  /** every body's colliders, by part uid / body name */
  private bodyColliders = new Map<string, RAPIER_NS.Collider[]>();
  /** which part each collider belongs to (by collider handle): what a thermal camera's ray hit */
  private colliderOwner = new Map<number, string>();
  /** gears, belts, tank tracks, roller wheels */
  mech!: Mechanics;
  private tracks: { data: TrackLook; act: Actuator }[] = [];
  /** brushless motors with propellers, by part uid */
  thrusters = new Map<string, Thruster>();
  /** From an ESC: how hard its motor goes (0..1), on how many volts, which way its phases turn it. */
  setThruster(uid: string, throttle: number, volts: number, phase: 1 | -1 = 1) {
    const t = this.thrusters.get(uid);
    if (!t) return null;
    t.throttle = Math.max(0, Math.min(1, throttle));
    t.volts = Math.max(0, volts);
    t.phase = phase;
    return t;
  }
  /** the pushing ball: follows the mouse while you hold Shift (it shoves things) */
  private hand: { rb: RAPIER_NS.RigidBody; col: RAPIER_NS.Collider; on: boolean } | null = null;
  /** what a hand can do: about 60 N (lifts 6 kg), and turn things with about 3 N*m */
  static HAND_FORCE = 60e5; // g*cm/s^2
  static HAND_TORQUE = 3e7; // g*cm^2/s^2

  constructor(
    private R: R,
    views: PartView[],
    runRoot: THREE.Group,
    private log: (msg: string, level?: 'info' | 'warn' | 'bad') => void,
    belts: { a: string; b: string }[] = [],
    bands: BandDef[] = [],
    /** water: the drops' size and how many there can be; the water parts (filled at the first step) */
    water: FluidOptions & { blocks: PartView[]; heatSpeed?: number } = { size: 0.6, cap: 4000, blocks: [] },
  ) {
    this.world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
    this.world.timestep = STEP;
    // (the engine's tolerances are for metres unless told: here 1 unit = 1 cm. Without this, light
    //  feet carrying a heavy robot through a chain of joints slowly sank into the bench and it fell)
    this.world.integrationParameters.lengthUnit = 100;
    this.world.integrationParameters.numSolverIterations = 12;
    // ...but the contact look-ahead and the overlap it lets stand scale with it too (to 2 cm and
    // 5 mm): a line robot's sensors met a phantom wall above the next strip of tape and its caster
    // snagged where two strips meet. Those two keep their old sizes: 0.2 mm and 0.05 mm.
    this.world.integrationParameters.normalizedPredictionDistance = 0.0002;
    this.world.integrationParameters.normalizedAllowedLinearError = 0.00005;

    // the bench top: a big fixed slab with its top at y = 0
    const ground = this.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, -5, 0));
    const benchTop = this.world.createCollider(R.ColliderDesc.cuboid(2000, 5, 2000).setFriction(0.8), ground);
    this.rollOf.set(benchTop.handle, Sim.ROLL_BENCH);

    for (const v of views) v.root.updateWorldMatrix(true, true);

    // 1. rigid groups: union-find over "glued to"
    const parent = new Map<string, string>();
    const find = (k: string): string => {
      let r = k;
      while (parent.get(r) !== r) r = parent.get(r)!;
      parent.set(k, r);
      return r;
    };
    const union = (a: string, b: string) => {
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent.set(ra, rb);
    };
    parent.set('WORLD', 'WORLD');
    for (const v of views) for (const b of v.bodies.keys()) parent.set(keyOf(v.inst.uid, b), keyOf(v.inst.uid, b));
    for (const v of views) {
      const mount = keyOf(v.inst.uid, v.mountBody);
      // (a part placed on something that isn't in the run, like a block of water, stands on its own)
      if (v.inst.parent && parent.has(keyOf(v.inst.parent.uid, v.inst.parent.body))) union(mount, keyOf(v.inst.parent.uid, v.inst.parent.body));
      if (v.inst.pinned) union(mount, 'WORLD');
    }

    // 2. one Rapier body per group, all members' shapes on it. Bodies start world-aligned (rotation =
    //    identity), so a joint axis in world terms is the same axis in both bodies' frames.
    const membersByRoot = new Map<string, Member[]>();
    const tmpP = new THREE.Vector3(), tmpQ = new THREE.Quaternion(), tmpS = new THREE.Vector3();
    for (const v of views)
      for (const [name, obj] of v.bodies) {
        obj.matrixWorld.decompose(tmpP, tmpQ, tmpS);
        const root = find(keyOf(v.inst.uid, name));
        if (!membersByRoot.has(root)) membersByRoot.set(root, []);
        const def = v.build.bodies.find((b) => b.name === name)!;
        // (the middle of its shapes, by their volume: where its mass is)
        const com = new THREE.Vector3();
        let vol = 0;
        for (const c of def.colliders) {
          const cv = volumeOf(c.shape);
          com.addScaledVector(new THREE.Vector3(...(c.pos ?? [0, 0, 0])), cv);
          vol += cv;
        }
        if (vol > 0) com.multiplyScalar(1 / vol);
        const m: Member = { view: v, body: name, obj, offPos: tmpP.clone(), offRot: tmpQ.clone(), key: keyOf(v.inst.uid, name), mass: def.mass, com };
        membersByRoot.get(root)!.push(m);
        this.members.set(m.key, m);
      }
    for (const [root, members] of membersByRoot) {
      const fixed = find('WORLD') === root;
      const centre = new THREE.Vector3();
      let massSum = 0;
      for (const m of members) {
        centre.addScaledVector(m.offPos, m.mass);
        massSum += m.mass;
      }
      centre.multiplyScalar(1 / Math.max(massSum, 1e-6));
      const desc = (fixed ? R.RigidBodyDesc.fixed() : R.RigidBodyDesc.dynamic()).setTranslation(centre.x, centre.y, centre.z);
      // (never put to sleep: with the engine counting in cm, "at rest" became anything slower than
      //  40 cm/s, and a 1.5 cm/s linear actuator, a slow servo or a creeping robot stopped dead after
      //  a moment. The bench's scenes are small: staying awake costs little.)
      if (!fixed) desc.setCanSleep(false);
      const rb = this.world.createRigidBody(desc);
      // (a little air drag on turning. Balls used to get 1.2 here as a stand-in for rolling resistance,
      //  which slowed a ball in the air as much as on felt; rollingResistance() does it by surface now)
      if (!fixed) rb.setAngularDamping(0.05);
      const g: Group = { key: root, members, rb, fixed };
      for (const m of members) {
        m.offPos.sub(centre); // now relative to the body's (world-aligned) origin
        this.makeColliders(m, rb);
        this.byKey.set(m.key, g);
      }
      this.groups.push(g);
    }

    // 3. joints, with motors where the part has an actuator there (springs: elastic.ts)
    this.elastic = new ElasticSim(R, this.world, STEP, log, () => this.g, () => this.time);
    this.air = new AirDrag(R, this.world, STEP, log, (rb) => {
      const g = this.groups.find((x) => x.rb === rb);
      return g ? [...new Set(g.members.map((m) => m.view.inst.name))].join(' + ') : 'a loose piece';
    });
    for (const v of views)
      for (const j of v.build.joints) {
        const ga = this.byKey.get(keyOf(v.inst.uid, j.a))!, gb = this.byKey.get(keyOf(v.inst.uid, j.b))!;
        if (ga === gb) {
          this.warn(`${v.inst.name}: its ${j.name} can't turn: the moving side is glued back to its own case (directly or through other parts)`);
          continue;
        }
        const anchor = new THREE.Vector3(...j.anchor).applyMatrix4(v.root.matrixWorld);
        const axis = new THREE.Vector3(...j.axis).transformDirection(v.root.matrixWorld).normalize();
        const pa = ga.rb.translation(), pb = gb.rb.translation();
        const rec: JointRec = {
          view: v, def: j, ga, gb, aKey: keyOf(v.inst.uid, j.a), bKey: keyOf(v.inst.uid, j.b), joint: null as any,
          la: new THREE.Vector3(anchor.x - pa.x, anchor.y - pa.y, anchor.z - pa.z),
          lb: new THREE.Vector3(anchor.x - pb.x, anchor.y - pb.y, anchor.z - pb.z),
          axis, slide: j.kind === 'prismatic', act: null,
        };
        if (j.actuator && !j.spring) {
          const spec = j.actuator;
          const start = spec.kind === 'servo' && !spec.byCode ? ((v.inst.params.start ?? 0) * Math.PI) / 180 : 0;
          rec.act = {
            id: `${v.inst.uid}/${j.name}`, view: v, def: j, spec, joint: null as any, ga, gb, axis, start,
            target: spec.kind === 'servo' ? start : 0, cmd: start, volts: spec.ratedVolts,
            angle: start, speed: 0, stalledFor: 0, stallReported: false, electrical: !!spec.byCode, limp: false,
            total: start, slip: 0, tvel: 0, lastTarget: 0, slide: rec.slide, la: rec.la, lb: rec.lb,
          };
          this.actuators.push(rec.act);
        }
        this.makeJoint(rec);
        this.joints.push(rec);
      }

    // 3b. mechanics: gears, pulleys and belts, tank tracks' wheels, roller wheels (mechanics.ts)
    this.mech = new Mechanics(this.world, log);
    for (const v of views)
      for (const d of v.build.mech ?? []) {
        const obj = v.bodies.get(d.body), g = this.byKey.get(keyOf(v.inst.uid, d.body));
        if (!obj || !g) continue;
        const c = new THREE.Vector3(...d.at).applyMatrix4(obj.matrixWorld);
        const n = new THREE.Vector3(...d.axis).transformDirection(obj.matrixWorld).normalize();
        const t = g.rb.translation();
        // (rigid bodies start world-aligned: their frame is the world's turned by nothing)
        this.mech.add({ def: d, view: v, rb: g.rb, local: c.sub(new THREE.Vector3(t.x, t.y, t.z)), axisL: n, colliders: this.bodyColliders.get(keyOf(v.inst.uid, d.body)) ?? [], grip: Number(v.inst.params.grip ?? 1) });
      }
    if (this.mech.items.length) this.mech.link(belts);

    // 3c. clocks' escapements, and rubber bands (elastic.ts)
    this.elastic.mech = this.mech;
    this.elastic.finishBends();
    for (const v of views) if (v.build.escapement) this.elastic.addEscapement(v, v.build.escapement, this.joints, (k) => this.members.get(k));
    for (const b of bands) if (!this.elastic.addBand(b, (k) => this.byKey.get(k), (k) => this.members.get(k))) this.warn(`a rubber band to a missing part was left out`);
    if (this.elastic.springs.length || this.elastic.bands.length) console.info(`[elastic] ${this.elastic.springs.length} springs, ${this.elastic.bands.length} rubber bands, ${this.elastic.escapements.length} escapements`);
    // a bendy thing's light pieces in a chain, pulled hard: one solver pass let its joints gape (3.6 cm
    // on a PLA strip yanked by a 64x grip); four close that 4.5x. Only for builds with bendy parts,
    // so nothing else changes
    if (this.elastic.springs.some((s) => s.kind === 'ball')) {
      this.world.integrationParameters.numInternalPgsIterations = 4;
      console.info('[elastic] bendy parts: 4 solver passes for their joints');
    }

    // magnets, and the steel they pull (magnets.ts)
    const mags: MagnetBody[] = [], steel: SteelBody[] = [];
    for (const m of this.members.values()) {
      const def = m.view.build.bodies.find((b) => b.name === m.body);
      const g = this.byKey.get(m.key);
      if (!def || !g || (!def.magnet && !def.iron)) continue;
      const all = this.bodyColliders.get(m.key) ?? [];
      const name = m.view.build.bodies.length > 1 ? `${m.view.inst.name} (${m.body})` : m.view.inst.name;
      const reachOf = (at: THREE.Vector3, cols: RAPIER_NS.Collider[]) => {
        const c = g.rb.translation(), w = new THREE.Vector3(c.x, c.y, c.z).add(at);
        let r = 0;
        for (const col of cols) {
          const t = col.translation(), sh = def.colliders[all.indexOf(col)]?.shape;
          const own = !sh ? 1 : sh.kind === 'box' ? Math.hypot(sh.hx, sh.hy, sh.hz) : sh.kind === 'cylinder' ? Math.hypot(sh.halfHeight, sh.radius) : sh.kind === 'ball' ? sh.radius : Math.cbrt(sh.volume) * 2;
          r = Math.max(r, w.distanceTo(new THREE.Vector3(t.x, t.y, t.z)) + own);
        }
        return r;
      };
      if (def.magnet) {
        const d = def.magnet;
        const at = new THREE.Vector3(...d.at).applyQuaternion(m.offRot).add(m.offPos);
        mags.push({ name, rb: g.rb, at, axis: new THREE.Vector3(...d.axis).applyQuaternion(m.offRot).normalize(), moment: d.moment, pull: d.pull, reach: d.reach, cols: all, r: reachOf(at, all) });
      }
      if (def.iron) {
        const marked = all.filter((_, i) => def.colliders[i]?.iron);
        const cols = marked.length ? marked : all;
        const at = m.offPos.clone();
        steel.push({ name, rb: g.rb, at, vol: def.iron, cols, r: reachOf(at, cols) });
      }
    }
    if (mags.length) this.magnets = new MagnetSim(R, this.world, mags, steel, STEP, log);

    // brushless motors with propellers (thrusters.ts): their ESC sets them going
    for (const v of views) {
      const d = v.build.thruster;
      const obj = d && v.bodies.get(d.body), g = d && this.byKey.get(keyOf(v.inst.uid, d.body));
      if (!d || !obj || !g) continue;
      const c = new THREE.Vector3(...d.at).applyMatrix4(obj.matrixWorld);
      const t = g.rb.translation();
      const blades: THREE.Object3D[] = [], discs: THREE.Object3D[] = [];
      obj.traverse((o) => { if (o.userData.prop) blades.push(o); if (o.userData.propDisc) discs.push(o); });
      this.thrusters.set(v.inst.uid, {
        view: v, def: d, rb: g.rb, local: c.sub(new THREE.Vector3(t.x, t.y, t.z)), axisL: new THREE.Vector3(...d.axis).transformDirection(obj.matrixWorld).normalize(),
        throttle: 0, volts: 0, phase: 1, omega: 0, angle: 0, blades, discs, thrust: 0, torque: 0, power: 0,
      });
      // (a flying thing meets the air: it doesn't keep speeding up or spinning forever)
      if (!g.fixed) {
        g.rb.setLinearDamping(Math.max(g.rb.linearDamping(), 0.25));
        g.rb.setAngularDamping(Math.max(g.rb.angularDamping(), 0.6));
      }
    }

    // tank tracks: their links go round as their sprocket turns (drawn in sync)
    for (const v of views)
      for (const b of v.bodies.values())
        b.traverse((o) => {
          if (!o.userData.track) return;
          const act = this.actuators.find((a) => a.view === v && a.def.name === 'sprocket');
          if (act) this.tracks.push({ data: o.userData.track, act });
        });

    // water (fluid.ts): poured from the hand while running, and the water parts, filled with drops
    this.fluid = new FluidSim(R, this.world, runRoot, log, water, STEP, 2);
    this.fluid.nameOf = (rb) => {
      const g = this.groups.find((x) => x.rb.handle === rb.handle);
      if (!g) return 'a part';
      const names = [...new Set(g.members.map((m) => m.view.inst.name))];
      return `"${names[0]}"${names.length > 1 ? ` (glued to ${names.length - 1} more)` : ''}`;
    };
    const blocks = water.blocks.flatMap((v) => {
      const d = v.build.water;
      if (!d) return [];
      v.root.updateWorldMatrix(true, true);
      v.root.visible = false;
      return [{ name: v.inst.name, round: d.round, w: d.w, h: d.h, d: d.d, matrix: v.root.matrixWorld.clone(), material: d.material, temp: d.temp, form: d.form }];
    });
    if (blocks.length) this.fluid.addBlocks(blocks);

    // heat (heat.ts): hot plates and furnaces, and every piece heat reaches
    const heaters: RAPIER_NS.RigidBody[] = [];
    for (const g of this.groups) if (g.members.some((m) => m.view.build.heater)) heaters.push(g.rb);
    this.heat = new HeatSim(this.world, log, (rb) => this.pieceInfo(rb), heaters, water.heatSpeed ?? 1);
    this.fluid.heat = this.heat;
    this.setupChambers();
    this.setupIgniters();

    // 4. drawing: every body moves to runRoot and follows its group from now on
    for (const g of this.groups) for (const m of g.members) runRoot.attach(m.obj);
    this.pinRoot = new THREE.Group();
    this.pinRoot.name = 'pins';
    runRoot.add(this.pinRoot);

    const loose = this.groups.filter((g) => !g.fixed).length;
    this.log(`running: ${this.groups.length} rigid pieces (${loose} free), ${this.actuators.length} motors`);
    for (const w of this.warnings) this.log(w, 'warn');
  }

  private warn(msg: string) {
    this.warnings.push(msg);
  }

  /** every member (a part's body) by `${uid}/${body}` */
  members = new Map<string, Member>();
  /** springs, rubber bands, escapements */
  elastic!: ElasticSim;
  /** air drag on everything that moves (airDrag.ts) */
  air!: AirDrag;
  /** every joint between rigid pieces */
  joints: JointRec[] = [];
  /** which member each collider belongs to (by collider handle) */
  colliderMember = new Map<number, string>();

  /** A member's shapes on a rigid body (its offPos / offRot: where it sits in that body's frame). */
  private makeColliders(m: Member, rb: RAPIER_NS.RigidBody) {
    const R = this.R;
    const def = m.view.build.bodies.find((b) => b.name === m.body)!;
    const totalVol = def.colliders.reduce((s, c) => s + volumeOf(c.shape), 0) || 1;
    const list: RAPIER_NS.Collider[] = [];
    for (const c of def.colliders) {
      const lp = new THREE.Vector3(...(c.pos ?? [0, 0, 0])).applyQuaternion(m.offRot).add(m.offPos);
      const lq = m.offRot.clone().multiply(new THREE.Quaternion(...(c.rot ?? [0, 0, 0, 1])));
      const s = c.shape;
      const cd =
        s.kind === 'box' ? R.ColliderDesc.cuboid(s.hx, s.hy, s.hz)
        : s.kind === 'cylinder' ? R.ColliderDesc.cylinder(s.halfHeight, s.radius)
        : s.kind === 'hull'
          // (a piece of an imported model; if its points make no solid, a small ball stands in)
          ? R.ColliderDesc.convexHull(s.points) ?? R.ColliderDesc.ball(Math.max(0.05, Math.cbrt(s.volume) / 2))
        : R.ColliderDesc.ball(s.radius);
      const vol = volumeOf(s);
      cd.setTranslation(lp.x, lp.y, lp.z)
        .setRotation({ x: lq.x, y: lq.y, z: lq.z, w: lq.w })
        .setDensity((def.mass * (vol / totalVol)) / vol)
        .setFriction(c.friction ?? 0.7)
        .setRestitution(c.restitution ?? 0.1);
      if (c.frictionMin) cd.setFrictionCombineRule(R.CoefficientCombineRule.Min);
      if (c.frictionMax) cd.setFrictionCombineRule(R.CoefficientCombineRule.Max);
      if (c.bounceMax) cd.setRestitutionCombineRule(R.CoefficientCombineRule.Max);
      if (c.groups !== undefined) cd.setCollisionGroups(c.groups);
      const col = this.world.createCollider(cd, rb);
      list.push(col);
      // (round things roll: rolling resistance acts on them; every surface has its coefficient)
      if (c.roll !== undefined) this.rollOf.set(col.handle, c.roll);
      if (s.kind === 'ball' || s.kind === 'cylinder') this.rollers.set(col.handle, col);
      this.colliderOwner.set(col.handle, m.view.inst.uid);
      this.colliderMember.set(col.handle, m.key);
      if (c.tag) {
        const k = `${m.view.inst.uid}/${c.tag}`;
        if (!this.tagged.has(k)) this.tagged.set(k, []);
        this.tagged.get(k)!.push(col);
      }
    }
    this.bodyColliders.set(m.key, list);
    return list;
  }
  /** a member's colliders */
  collidersOf(key: string) {
    return this.bodyColliders.get(key) ?? [];
  }
  /** the rigid piece a member is in */
  groupOf(key: string) {
    return this.byKey.get(key);
  }

  /** (Re)make a joint between its two rigid bodies, with its limits and motor. */
  private makeJoint(rec: JointRec) {
    const R = this.R;
    const { la, lb, axis } = rec;
    if (rec.broken) return; // (an elastic joint that snapped stays snapped)
    const data = rec.def.kind === 'ball'
      ? R.JointData.spherical({ x: la.x, y: la.y, z: la.z }, { x: lb.x, y: lb.y, z: lb.z })
      : rec.slide
      ? R.JointData.prismatic({ x: la.x, y: la.y, z: la.z }, { x: lb.x, y: lb.y, z: lb.z }, { x: axis.x, y: axis.y, z: axis.z })
      : R.JointData.revolute({ x: la.x, y: la.y, z: la.z }, { x: lb.x, y: lb.y, z: lb.z }, { x: axis.x, y: axis.y, z: axis.z });
    const joint = this.world.createImpulseJoint(data, rec.ga.rb, rec.gb.rb, true) as RAPIER_NS.RevoluteImpulseJoint;
    joint.setContactsEnabled(false);
    rec.joint = joint;
    // a spring: its motor is the spring (elastic.ts)
    if (rec.def.spring) {
      this.elastic.onJoint(rec);
      return;
    }
    const a = rec.act;
    if (!a) {
      if (rec.slide) joint.setLimits(-5, 5); // (a slide with no stated travel: a short one)
      return;
    }
    a.joint = joint;
    a.ga = rec.ga;
    a.gb = rec.gb;
    a.la = rec.la;
    a.lb = rec.lb;
    joint.configureMotorModel(R.MotorModel.ForceBased);
    if (a.spec.kind === 'servo' || (rec.slide && a.spec.minAngle !== undefined))
      joint.setLimits((a.spec.minAngle ?? -Math.PI) - a.start, (a.spec.maxAngle ?? Math.PI) - a.start);
    this.applyMotor(a);
  }

  /** wires inside one rigid piece at the start (no rope needed): if glue breaks between their ends,
   *  they become ropes then. Their ends in their members' own frames. */
  private latentWires: { id: string; aKey: string; bKey: string; aLocal: THREE.Vector3; bLocal: THREE.Vector3; length: number }[] = [];

  /** Glue gave way: the members in `keys` leave group `g` and become a rigid body of their own, moving
   *  as they were. Joints, wires, gears, propellers and the hand that held them follow. */
  splitOff(g: Group, keys: Set<string>): Group | null {
    const R = this.R;
    const leaving = g.members.filter((m) => keys.has(m.key));
    if (!leaving.length || leaving.length === g.members.length) return null;
    const t = g.rb.translation(), r = g.rb.rotation();
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const tv = new THREE.Vector3(t.x, t.y, t.z);
    // the new body: at its members' middle (in the old body's frame), turned as the old one is now
    const c = new THREE.Vector3();
    let mass = 0;
    for (const m of leaving) {
      c.addScaledVector(m.offPos, m.mass);
      mass += m.mass;
    }
    c.multiplyScalar(1 / Math.max(mass, 1e-6));
    const cw = c.clone().applyQuaternion(q).add(tv);
    const lin = g.rb.linvel(), ang = g.rb.angvel(), com = g.rb.worldCom();
    const w = new THREE.Vector3(ang.x, ang.y, ang.z);
    const v = new THREE.Vector3(lin.x, lin.y, lin.z).add(w.clone().cross(cw.clone().sub(new THREE.Vector3(com.x, com.y, com.z))));
    const desc = R.RigidBodyDesc.dynamic().setTranslation(cw.x, cw.y, cw.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setCanSleep(false);
    const rb = this.world.createRigidBody(desc);
    rb.setLinvel({ x: v.x, y: v.y, z: v.z }, true);
    rb.setAngvel({ x: w.x, y: w.y, z: w.z }, true);
    rb.setLinearDamping(g.fixed ? 0 : g.rb.linearDamping());
    rb.setAngularDamping(g.fixed ? 0.05 : Math.max(0.05, g.rb.angularDamping()));
    const ng: Group = { key: `${leaving[0].key}#split${this.groups.length}`, members: leaving, rb, fixed: false };
    // the members' shapes move over
    for (const m of leaving) {
      for (const col of this.bodyColliders.get(m.key) ?? []) {
        for (const [k, list] of this.tagged) {
          const i = list.indexOf(col);
          if (i >= 0) list.splice(i, 1);
          if (!list.length) this.tagged.delete(k);
        }
        this.colliderOwner.delete(col.handle);
        this.colliderMember.delete(col.handle);
        this.world.removeCollider(col, false);
      }
      m.offPos.sub(c);
      this.makeColliders(m, rb);
      this.byKey.set(m.key, ng);
    }
    g.members = g.members.filter((m) => !keys.has(m.key));
    if (!g.fixed) g.rb.recomputeMassPropertiesFromColliders();
    this.groups.push(ng);
    // joints: a side that left is now on the new body (its anchor moved in that frame by c)
    for (const j of this.joints) {
      const aMoved = keys.has(j.aKey) && j.ga === g, bMoved = keys.has(j.bKey) && j.gb === g;
      if (!aMoved && !bMoved) continue;
      this.world.removeImpulseJoint(j.joint, true);
      if (aMoved) { j.ga = ng; j.la.sub(c); }
      if (bMoved) { j.gb = ng; j.lb.sub(c); }
      this.makeJoint(j);
    }
    // wires already ropes
    for (const wr of this.wireRopes) {
      if (wr.ga === g && keys.has(wr.aKey)) { wr.ga = ng; wr.la.sub(c); }
      if (wr.gb === g && keys.has(wr.bKey)) { wr.gb = ng; wr.lb.sub(c); }
    }
    // wires that were inside one piece and now span two: ropes from now on
    for (let i = this.latentWires.length - 1; i >= 0; i--) {
      const lw = this.latentWires[i];
      const ga = this.byKey.get(lw.aKey), gb = this.byKey.get(lw.bKey);
      if (!ga || !gb || ga === gb) continue;
      this.latentWires.splice(i, 1);
      const ma = this.members.get(lw.aKey)!, mb = this.members.get(lw.bKey)!;
      const la = lw.aLocal.clone().applyQuaternion(ma.offRot).add(ma.offPos);
      const lb = lw.bLocal.clone().applyQuaternion(mb.offRot).add(mb.offPos);
      this.wireRopes.push({ id: lw.id, ga, gb, aKey: lw.aKey, bKey: lw.bKey, la, lb, length: lw.length, peak: 0 });
      this.ropes++;
      console.info(`[glue] wire ${lw.id} now joins two pieces: it holds its length (${lw.length.toFixed(1)} cm) from now on`);
    }
    // gears, wheels and propellers on the pieces that left
    for (const it of this.mech.items)
      if (it.rb === g.rb && keys.has(keyOf(it.view.inst.uid, it.def.body))) {
        it.rb = rb;
        it.local.sub(c);
        it.colliders = this.bodyColliders.get(keyOf(it.view.inst.uid, it.def.body)) ?? [];
      }
    for (const th of this.thrusters.values())
      if (th.rb === g.rb && keys.has(keyOf(th.view.inst.uid, th.def.body))) {
        th.rb = rb;
        th.local.sub(c);
      }
    for (const h of [this.grab, ...this.grabMore])
      if (h && h.rb === g.rb && keys.has(h.key)) {
        h.rb = rb;
        h.local.sub(c);
      }
    console.info(`[glue] ${leaving.map((m) => m.view.inst.name + (m.body === 'body' ? '' : ` (${m.body})`)).join(', ')} came off as a piece of its own: ${mass.toFixed(0)} g, moving ${v.length().toFixed(1)} cm/s`);
    return ng;
  }

  private applyMotor(a: Actuator) {
    // Force-based motors in real units (g*cm^2/s^2). (Acceleration-based ones ignore the load's
    // inertia: an MG996R sagged 24 deg under 6 % of its torque, 2026-11-14.)
    if (a.spec.kind === 'free' && a.holding) {
      // a ratchet's click: it holds against being turned back
      const hold = (a.spec.holdTorque ?? 50) * KGCM;
      a.joint.configureMotorVelocity(0, hold / 0.002);
      a.joint.setMotorMaxForce(hold);
      return;
    }
    if (a.spec.kind === 'free') {
      // no motor: an axle or hinge with a little friction (its "torque" is that friction)
      const f = a.spec.maxTorque * KGCM;
      a.joint.configureMotorVelocity(0, f / Math.max(a.spec.speed, 1e-3));
      a.joint.setMotorMaxForce(f);
      return;
    }
    const v = a.limp ? 0 : a.volts / a.spec.ratedVolts;
    const torque = a.spec.maxTorque * KGCM * v;
    if (a.spec.kind === 'stepper') {
      // a stepper holds its position with its full torque; where it goes is set every step (step())
      const err = a.target - a.slip - a.total;
      const top = a.spec.speed * Math.min(1, v);
      const vel = Math.max(-top, Math.min(top, a.tvel + err * 60));
      a.joint.configureMotorVelocity(vel, torque / Math.max(a.spec.speed * 0.05, 1e-3));
      a.joint.setMotorMaxForce(torque);
      a.ga.rb.wakeUp();
      a.gb.rb.wakeUp();
      return;
    }
    if (a.spec.kind === 'servo') {
      if (a.limp) {
        // no signal (or no power): its gearbox still holds it back, a good part of its torque (a
        // hobby servo's gears are hard to turn by hand: a limp robot sags, it doesn't drop)
        const f = a.spec.maxTorque * KGCM * 0.2;
        a.joint.configureMotorVelocity(0, f / Math.max(a.spec.speed * 0.02, 1e-3));
        a.joint.setMotorMaxForce(f);
        a.ga.rb.wakeUp();
        a.gb.rb.wakeUp();
        return;
      }
      // a hobby servo's controller gives full torque within ~3 deg of error; damping 0.03 s of it
      // keeps light horns calm and heavy arms from bouncing. The speed limit comes from slewing `cmd`.
      const k = torque / 0.05;
      a.joint.configureMotorPosition(a.cmd - a.start, k, k * 0.03);
    } else {
      // a DC motor: torque falls linearly from stall (at 0 rpm) to 0 (at no-load speed)
      const noLoad = a.spec.speed * v;
      // a geared motor that isn't driven (no power, or its driver coasting) is held back by its
      // gearbox's friction: it stops within a turn or so instead of spinning on (about 8 % of stall)
      const friction = a.spec.maxTorque * KGCM * 0.08;
      if (Math.abs(a.target) * v < 0.02) {
        a.joint.configureMotorVelocity(0, friction / Math.max(a.spec.speed, 1e-3));
        a.joint.setMotorMaxForce(friction);
        a.ga.rb.wakeUp();
        a.gb.rb.wakeUp();
        return;
      }
      a.joint.configureMotorVelocity(noLoad * a.target, torque / Math.max(noLoad, 1e-3));
    }
    a.joint.setMotorMaxForce(torque);
    a.ga.rb.wakeUp();
    a.gb.rb.wakeUp();
  }

  actuatorOf(uid: string) {
    return this.actuators.find((a) => a.view.inst.uid === uid);
  }
  /** From a device: servo angle (rad) or motor direction (-1..1), the volts it gets, or limp. */
  driveActuator(a: Actuator, target: number, volts: number, limp: boolean) {
    const changed = a.limp !== limp || Math.abs(a.volts - volts) > 0.05 || (a.spec.kind === 'motor' && Math.abs(a.target - target) > 0.01);
    if (a.spec.kind === 'servo') {
      const t = Math.min(a.spec.maxAngle ?? Math.PI, Math.max(a.spec.minAngle ?? -Math.PI, target));
      if (Math.abs(t - a.target) > 1e-4) {
        a.target = t;
        a.stalledFor = 0;
        a.stallReported = false;
      }
    } else if (a.spec.kind === 'stepper') a.target = target;
    else if (a.spec.kind === 'motor') a.target = Math.max(-1, Math.min(1, target));
    a.volts = Math.max(0, volts);
    a.limp = limp;
    a.electrical = true;
    if (changed) this.applyMotor(a);
  }
  ropes = 0;
  /** wires between pieces that move apart: slack is free; pulled tight they pull back, and pulled too
   *  hard they snap (a jumper pulls off its pin) */
  private wireRopes: { id: string; ga: Group; gb: Group; aKey: string; bKey: string; la: THREE.Vector3; lb: THREE.Vector3; length: number; peak: number }[] = [];
  /** the pull (N) that snaps a wire: a jumper's pin comes off its header at about this */
  static WIRE_BREAK_N = 5;
  /** a wire snapped: its id, the pull that did it (N), and the end that came off its pin (the one on
   *  the lighter piece: the cable stays on the heavier one) */
  onWireSnap: ((id: string, newtons: number, end: 'a' | 'b') => void) | null = null;
  /** A wire as a rope between two pins (world points now: at the start, or later when a plug is
   *  pushed on mid-run). Wires within one rigid piece need nothing (unless its glue breaks). */
  addWire(id: string, aKey: { uid: string; body: string }, aWorld: THREE.Vector3, bKey: { uid: string; body: string }, bWorld: THREE.Vector3, length: number) {
    const ka = keyOf(aKey.uid, aKey.body), kb = keyOf(bKey.uid, bKey.body);
    const ga = this.byKey.get(ka), gb = this.byKey.get(kb);
    if (!ga || !gb) return false;
    if (ga === gb) {
      // (inside one rigid piece: nothing to do unless glue between its ends breaks)
      const ma = this.members.get(ka), mb = this.members.get(kb);
      if (ma && mb) {
        const local = (m: Member, p: THREE.Vector3) => this.toBody(ga, p).sub(m.offPos).applyQuaternion(m.offRot.clone().invert());
        this.latentWires.push({ id, aKey: ka, bKey: kb, aLocal: local(ma, aWorld), bLocal: local(mb, bWorld), length: Math.max(length, aWorld.distanceTo(bWorld)) });
      }
      return false;
    }
    this.wireRopes.push({
      id, ga, gb, aKey: ka, bKey: kb,
      la: this.toBody(ga, aWorld),
      lb: this.toBody(gb, bWorld),
      length: Math.max(length, aWorld.distanceTo(bWorld)),
      peak: 0,
    });
    this.ropes++;
    return true;
  }
  /** a world point in a piece's own frame (it may have turned since the start) */
  private toBody(g: Group, p: THREE.Vector3) {
    const t = g.rb.translation(), r = g.rb.rotation();
    return new THREE.Vector3(p.x - t.x, p.y - t.y, p.z - t.z).applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w).invert());
  }
  /** A wire's rope is gone (its plug was pulled off a pin). */
  removeWire(id: string) {
    const n = this.wireRopes.length + this.latentWires.length;
    this.wireRopes = this.wireRopes.filter((r) => r.id !== id);
    this.latentWires = this.latentWires.filter((r) => r.id !== id);
    return this.wireRopes.length + this.latentWires.length < n;
  }
  /** each step: tight wires pull their ends together; too hard a pull snaps one */
  private pullWires() {
    const q = new THREE.Quaternion(), pa = new THREE.Vector3(), pb = new THREE.Vector3();
    const va = new THREE.Vector3(), vb = new THREE.Vector3(), w = new THREE.Vector3();
    const at = (g: Group, local: THREE.Vector3, out: THREE.Vector3, vel: THREE.Vector3) => {
      const r = g.rb.rotation(), t = g.rb.translation(), lv = g.rb.linvel(), av = g.rb.angvel();
      q.set(r.x, r.y, r.z, r.w);
      const off = local.clone().applyQuaternion(q);
      out.set(t.x, t.y, t.z).add(off);
      vel.set(lv.x, lv.y, lv.z).add(w.set(av.x, av.y, av.z).cross(off));
    };
    for (let i = this.wireRopes.length - 1; i >= 0; i--) {
      const r = this.wireRopes[i];
      at(r.ga, r.la, pa, va);
      at(r.gb, r.lb, pb, vb);
      const d = pa.distanceTo(pb);
      const over = d - r.length;
      if (over <= 0) continue; // slack: no pull
      const dir = pb.clone().sub(pa).divideScalar(Math.max(d, 1e-6));
      const opening = vb.clone().sub(va).dot(dir); // cm/s apart
      // a stiff spring for the pieces it joins (their combined mass, fixed ones count as endless)
      const ma = r.ga.fixed ? Infinity : r.ga.rb.mass(), mb = r.gb.fixed ? Infinity : r.gb.rb.mass();
      const m = ma === Infinity ? mb : mb === Infinity ? ma : (ma * mb) / (ma + mb);
      const om = 60;
      const f = Math.max(0, m * (om * om * over + 2 * om * opening)); // g*cm/s^2
      const newtons = f / 1e5;
      r.peak = Math.max(r.peak, newtons);
      if (newtons > Sim.WIRE_BREAK_N || over > r.length * 0.5 + 2) {
        this.wireRopes.splice(i, 1);
        // (the plug on the piece that is getting away comes off; a fixed one never moves)
        const end: 'a' | 'b' = r.ga.fixed ? 'b' : r.gb.fixed ? 'a' : r.ga.rb.mass() < r.gb.rb.mass() ? 'a' : 'b';
        console.info(`[wire] ${r.id} snapped: pulled with ${newtons.toFixed(1)} N, ${over.toFixed(2)} cm past its length; its ${end} end came off its pin`);
        this.onWireSnap?.(r.id, newtons, end);
        continue;
      }
      const imp = dir.multiplyScalar(f * STEP);
      if (!r.ga.fixed) kickAt(r.ga.rb, { x: imp.x, y: imp.y, z: imp.z }, { x: pa.x, y: pa.y, z: pa.z });
      if (!r.gb.fixed) kickAt(r.gb.rb, { x: -imp.x, y: -imp.y, z: -imp.z }, { x: pb.x, y: pb.y, z: pb.z });
    }
  }

  /** The rigid body a part's body ended up in. */
  rigidOf(uid: string, body: string) {
    return this.byKey.get(keyOf(uid, body))?.rb;
  }
  /** Distance (cm) to the first thing along a ray, ignoring `exclude`; null = nothing within max. */
  /** like raycast, and which part it hit (its uid; null: the bench floor or nothing) */
  raycastHit(origin: THREE.Vector3, dir: THREE.Vector3, max: number, exclude?: RAPIER_NS.RigidBody, uid?: string): { d: number; uid: string | null } | null {
    const ray = new this.R.Ray({ x: origin.x, y: origin.y, z: origin.z }, { x: dir.x, y: dir.y, z: dir.z });
    const f = this.castFilter(exclude, uid);
    const hit = this.world.castRay(ray, max, true, undefined, undefined, undefined, f.rb, f.pred);
    return hit ? { d: hit.timeOfImpact, uid: this.colliderOwner.get(hit.collider.handle) ?? null } : null;
  }
  /** what a sensor's ray passes through: its own rigid body (it and what it's glued to). But everything
   *  pinned is one fixed body (with the walls and courses): a pinned sensor passes only its own part. */
  private castFilter(exclude?: RAPIER_NS.RigidBody, uid?: string) {
    if (exclude && uid && exclude.isFixed()) return { rb: undefined, pred: (col: RAPIER_NS.Collider) => this.colliderOwner.get(col.handle) !== uid };
    return { rb: exclude, pred: undefined };
  }
  raycast(origin: THREE.Vector3, dir: THREE.Vector3, max: number, exclude?: RAPIER_NS.RigidBody, uid?: string) {
    const ray = new this.R.Ray({ x: origin.x, y: origin.y, z: origin.z }, { x: dir.x, y: dir.y, z: dir.z });
    const f = this.castFilter(exclude, uid);
    const hit = this.world.castRay(ray, max, true, undefined, undefined, undefined, f.rb, f.pred);
    return hit ? hit.timeOfImpact : null;
  }

  /** Servo: angle in degrees (-90..90). Motor: power in percent (-100..100). */
  command(id: string, value: number) {
    const a = this.actuators.find((x) => x.id === id);
    if (!a) return;
    if (a.spec.kind === 'free') return;
    if (a.spec.kind === 'stepper') a.target = (value * Math.PI) / 180;
    else if (a.spec.kind === 'servo') {
      const rad = (value * Math.PI) / 180;
      a.target = Math.min(a.spec.maxAngle ?? Math.PI, Math.max(a.spec.minAngle ?? -Math.PI, rad));
    } else {
      a.target = Math.max(-1, Math.min(1, value / 100));
      this.applyMotor(a);
    }
    a.stalledFor = 0;
    a.stallReported = false;
  }

  /** Relative angle of the joint's moving side about its axis, rad (servo: absolute horn angle). */
  private jointAngle(a: Actuator) {
    const qa = a.ga.rb.rotation(), qb = a.gb.rb.rotation();
    if (a.slide) {
      // how far the moving side's anchor has slid from the fixed side's, along the axis (cm)
      const ta = a.ga.rb.translation(), tb = a.gb.rb.translation();
      const qA = new THREE.Quaternion(qa.x, qa.y, qa.z, qa.w), qB = new THREE.Quaternion(qb.x, qb.y, qb.z, qb.w);
      const pa = a.la.clone().applyQuaternion(qA).add(new THREE.Vector3(ta.x, ta.y, ta.z));
      const pb = a.lb.clone().applyQuaternion(qB).add(new THREE.Vector3(tb.x, tb.y, tb.z));
      return pb.sub(pa).dot(a.axis.clone().applyQuaternion(qA)) + a.start;
    }
    const rel = new THREE.Quaternion(qa.x, qa.y, qa.z, qa.w).invert().multiply(new THREE.Quaternion(qb.x, qb.y, qb.z, qb.w));
    const s = rel.x * a.axis.x + rel.y * a.axis.y + rel.z * a.axis.z;
    let ang = 2 * Math.atan2(s, rel.w);
    if (ang > Math.PI) ang -= 2 * Math.PI;
    if (ang < -Math.PI) ang += 2 * Math.PI;
    return ang + a.start;
  }

  /** what a rigid piece is, for its heat (null: the bench, a frozen drop's piece, anything not a part) */
  private pieceInfo(rb: RAPIER_NS.RigidBody): PieceInfo | null {
    const g = this.groups.find((x) => x.rb.handle === rb.handle);
    if (!g) return null;
    let mass = 0, C = 0, eps = 0, area = 0, limit: PieceInfo['limit'];
    let heater: PieceInfo['heater'];
    for (const m of g.members) {
      const def = m.view.build.bodies.find((b) => b.name === m.body);
      const tid = m.view.type.id;
      const mat = tid === 'furnace' ? 'ceramic' : tid === 'hotplate' ? 'steel' : m.view.build.heatAs && PART_HEAT[m.view.build.heatAs] ? m.view.build.heatAs : typeof m.view.inst.params.material === 'string' && PART_HEAT[m.view.inst.params.material] ? m.view.inst.params.material : m.view.build.pins?.length ? 'electronics' : 'plastic';
      const ph = PART_HEAT[mat];
      const a = def ? def.colliders.reduce((s, c) => s + areaOf(c.shape), 0) : 10;
      mass += m.mass;
      C += m.mass * ph.c;
      eps += ph.emissivity * a;
      area += a;
      // (the weakest part glued in sets the piece's limit: a servo on a hot plate fails first)
      if (ph.limit && (!limit || ph.limit.at < limit.at) && !m.view.build.heater) limit = ph.limit;
      const h = m.view.build.heater;
      if (h && h.body === m.body) {
        const local = new THREE.Matrix4().compose(m.offPos, m.offRot, new THREE.Vector3(1, 1, 1));
        heater = { ...h, name: m.view.inst.name, local };
      }
    }
    if (mass <= 0) return null;
    const names = [...new Set(g.members.map((m) => m.view.inst.name))];
    return { name: names.length > 1 ? `${names[0]} (+${names.length - 1} glued)` : names[0], mass, c: C / mass, emissivity: eps / Math.max(area, 1e-6), area, limit, heater };
  }

  /** The hand takes hold of a part at a point (the whole rigid piece it is glued into). */
  grabStart(rbHandleOf: THREE.Object3D, worldPoint: THREE.Vector3) {
    const g = this.groups.find((x) => x.members.some((m) => m.obj === rbHandleOf));
    if (!g || g.fixed) return false;
    const held = g.members.find((m) => m.obj === rbHandleOf)!;
    const p = g.rb.translation(), q = g.rb.rotation();
    const rq = new THREE.Quaternion(q.x, q.y, q.z, q.w);
    const local = worldPoint.clone().sub(new THREE.Vector3(p.x, p.y, p.z)).applyQuaternion(rq.clone().invert());
    this.grab = { rb: g.rb, key: held.key, local, target: worldPoint.clone(), yaw: 2 * Math.atan2(rq.y, rq.w), heavyTold: false, strength: this.grip };
    this.grabMore = [];
    this.handPush(null); // (the palm closes round it: it doesn't also push)
    g.rb.wakeUp();
    const kg = g.rb.mass() / 1000;
    console.info(`[hand] holding ${g.members[0].view.inst.name}${g.members.length > 1 ? ` (+${g.members.length - 1} glued)` : ''}: ${kg.toFixed(3)} kg`);
    return true;
  }
  /** The hand takes hold of a solid piece the drops froze into (a cast ingot): not a part, its own body. */
  grabPiece(rb: RAPIER_NS.RigidBody, worldPoint: THREE.Vector3, name: string) {
    if (!this.world.bodies.contains(rb.handle)) return false;
    const p = rb.translation(), q = rb.rotation();
    const rq = new THREE.Quaternion(q.x, q.y, q.z, q.w);
    const local = worldPoint.clone().sub(new THREE.Vector3(p.x, p.y, p.z)).applyQuaternion(rq.clone().invert());
    this.grab = { rb, key: '', local, target: worldPoint.clone(), yaw: 2 * Math.atan2(rq.y, rq.w), heavyTold: false, strength: this.grip };
    this.grabMore = [];
    this.handPush(null);
    console.info(`[hand] holding ${name}: ${(rb.mass() / 1000).toFixed(3)} kg, ${Math.round(this.fluid.clumps.tempOfBody(rb))} C`);
    return true;
  }
  /** Hold these too (after grabStart), each by its point: they keep where they are from the first one
   *  and go where it goes. Pieces already held, or fixed to the bench, are left out. Returns how many. */
  grabAlso(items: { obj: THREE.Object3D; point: THREE.Vector3 }[]) {
    if (!this.grab) return 0;
    const held = new Set([this.grab.rb.handle]);
    for (const it of items) {
      const g = this.groups.find((x) => x.members.some((m) => m.obj === it.obj));
      if (!g || g.fixed || held.has(g.rb.handle)) continue;
      held.add(g.rb.handle);
      const p = g.rb.translation(), q = g.rb.rotation();
      const rq = new THREE.Quaternion(q.x, q.y, q.z, q.w);
      const local = it.point.clone().sub(new THREE.Vector3(p.x, p.y, p.z)).applyQuaternion(rq.clone().invert());
      const key = g.members.find((m) => m.obj === it.obj)!.key;
      this.grabMore.push({ rb: g.rb, key, local, target: it.point.clone(), offset: it.point.clone().sub(this.grab.target), yaw: 2 * Math.atan2(rq.y, rq.w), heavyTold: false, strength: this.grip });
      g.rb.wakeUp();
    }
    if (this.grabMore.length) console.info(`[hand] holding ${this.grabMore.length + 1} pieces at once`);
    return this.grabMore.length;
  }
  grabMove(worldTarget: THREE.Vector3) {
    if (!this.grab) return;
    this.grab.target.copy(worldTarget);
    for (const h of this.grabMore) h.target.copy(worldTarget).add(h.offset);
  }
  /** how many pieces the hand holds */
  get heldCount() {
    return this.grab ? 1 + this.grabMore.length : 0;
  }
  /** where the hold is pulling what it holds to (null: holding nothing) */
  grabTarget(): THREE.Vector3 | null {
    return this.grab ? this.grab.target.clone() : null;
  }
  /** gravity now, cm/s^2 (Earth: 981) */
  g = GRAVITY;
  /** gravity as a share of Earth's (1 Earth, 0.165 the Moon...): it changes at once, even mid-run */
  setGravity(f: number) {
    this.g = GRAVITY * Math.max(0, Math.min(3, f));
    this.world.gravity = { x: 0, y: -this.g, z: 0 };
    for (const gr of this.groups) if (!gr.fixed) gr.rb.wakeUp();
    console.info(`[sim] gravity ${(this.g / 100).toFixed(2)} m/s2`);
  }
  /** How hard the grab pulls (kept for the next grab too): 1 normal, down to 0.05; no top limit. */
  grip = 1;
  setGrip(x: number) {
    this.grip = Math.max(0.05, Number.isFinite(x) ? x : this.grip);
    for (const h of [this.grab, ...this.grabMore]) {
      if (!h) continue;
      h.strength = this.grip;
      h.heavyTold = false;
      h.rb.wakeUp();
    }
    console.info(`[hand] grip ${Math.round(this.grip * 100)} % (${Math.round((Sim.HAND_FORCE * this.grip) / 1e5)} N most)`);
    return this.grip;
  }
  /** Turn what the hand holds about the vertical (Q / E), degrees. */
  grabTurn(deg: number) {
    if (!this.grab) return;
    const a = (deg * Math.PI) / 180;
    this.grab.yaw += a;
    this.grab.rb.wakeUp();
    // (a bunch held turns as one, round the first one: each keeps its place from it, turned)
    const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), a);
    for (const h of this.grabMore) {
      h.offset.applyQuaternion(turn);
      h.target.copy(this.grab.target).add(h.offset);
      h.yaw += a;
      h.rb.wakeUp();
    }
  }
  grabEnd() {
    if (this.grab) {
      const v = this.grab.rb.linvel();
      console.info(`[hand] let go${this.grabMore.length ? ` of ${this.grabMore.length + 1} pieces` : ''} at ${Math.hypot(v.x, v.y, v.z).toFixed(1)} cm/s`);
    }
    this.grab = null;
    this.grabMore = [];
  }
  get holding() {
    return !!this.grab;
  }
  /** The hand on one held piece, each step: a firm spring from the held point to its target, plus
   *  holding its weight up, all within what a hand can do (heavy things sag and drag; a robot's whole
   *  weight hangs from it). Each piece of a bunch gets its own (the hand's strength is per piece). */
  private hold(h: Hold) {
    const rb = h.rb;
    // (a frozen piece that melted again, or broke in two, is a new body: the hand lets go)
    if (!h.key && !this.world.bodies.contains(rb.handle)) {
      console.info('[hand] the piece it held melted or broke apart: let go');
      if (this.grab === h) this.grab = null;
      return;
    }
    const qq = rb.rotation(), tt = rb.translation();
    const p = h.local.clone().applyQuaternion(new THREE.Quaternion(qq.x, qq.y, qq.z, qq.w)).add(new THREE.Vector3(tt.x, tt.y, tt.z));
    const c = rb.translation(), v = rb.linvel(), w = rb.angvel();
    const r = p.clone().sub(new THREE.Vector3(c.x, c.y, c.z));
    const vp = new THREE.Vector3(v.x, v.y, v.z).add(new THREE.Vector3(w.x, w.y, w.z).cross(r));
    const str = h.strength;
    // firmer: it follows the mouse more tightly, up to the stiffest spring a 1/240 s step can hold
    // steady (beyond that only its force grows: there is no top limit to that)
    const k = Math.min(120, 14 * Math.sqrt(str));
    const maxF = Sim.HAND_FORCE * str;
    const mass = rb.mass();
    // (its weight: mass x gravity scale; a light spring end given inertia only weighs what it did)
    const weight = mass * rb.gravityScale() * this.g;
    const f = h.target.clone().sub(p).multiplyScalar(k * k).sub(vp.multiplyScalar(2 * k)).multiplyScalar(mass).add(new THREE.Vector3(0, weight, 0));
    if (f.length() > maxF) {
      f.setLength(maxF);
      if (!h.heavyTold && weight > maxF * 0.9) {
        h.heavyTold = true;
        this.log(`too heavy to lift at this grip (${(mass / 1000).toFixed(1)} kg): scroll up for a firmer grip, or drag it`, 'warn');
      }
    }
    // pulled at the point you took it by: lift a board by its edge and it tips, hang a robot by its
    // top and it dangles (as with a real hand)
    kickAt(rb, { x: f.x * STEP, y: f.y * STEP, z: f.z * STEP }, { x: p.x, y: p.y, z: p.z });
    // turning about the vertical stays where Q / E put it (so it doesn't spin round on its grab
    // point); the other ways it swings freely, calmed a little as a hand would
    const q = rb.rotation();
    const yawNow = 2 * Math.atan2(q.y, q.w);
    let err = h.yaw - yawNow;
    err = Math.atan2(Math.sin(err), Math.cos(err));
    const pi = rb.principalInertia();
    const inertia = (pi.x + pi.y + pi.z) / 3;
    const kr = Math.min(80, 10 * Math.sqrt(str));
    const tq = new THREE.Vector3(-w.x * 3, err * kr * kr - w.y * 2 * kr, -w.z * 3).multiplyScalar(inertia);
    if (tq.length() > Sim.HAND_TORQUE * str) tq.setLength(Sim.HAND_TORQUE * str);
    kickTwist(rb, { x: tq.x * STEP, y: tq.y * STEP, z: tq.z * STEP }, p);
  }
  grabPoint(): THREE.Vector3 | null {
    if (!this.grab) return null;
    const p = this.grab.rb.translation(), q = this.grab.rb.rotation();
    return this.grab.local.clone().applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w)).add(new THREE.Vector3(p.x, p.y, p.z));
  }

  // ---------------------------------------------------------------------------------- igniters
  /** the Igniter parts: where each one's hot tip is on its rigid piece */
  private igniters: { uid: string; name: string; rb: RAPIER_NS.RigidBody; tip: THREE.Vector3; r: number; delay: number; timed: boolean; fired: number }[] = [];
  private setupIgniters() {
    for (const g of this.groups) for (const m of g.members) {
      const ig = m.view.build.igniter;
      if (!ig || m.body !== ig.body) continue;
      this.igniters.push({
        uid: m.view.inst.uid, name: m.view.inst.name, rb: g.rb,
        tip: new THREE.Vector3(...ig.tip).applyQuaternion(m.offRot).add(m.offPos),
        r: ig.r, delay: ig.delay ?? 0, timed: false, fired: 0,
      });
      console.info(`[burn] ${m.view.inst.name}: an igniter${ig.delay ? `, set to fire ${ig.delay} s into the run` : ''} (its Fire button in the run panel, or 2.5 V or more across its + and - pins)`);
    }
  }
  /** an igniter fires: what burns within reach of its tip catches */
  ignite(uid: string, why: string) {
    const ig = this.igniters.find((x) => x.uid === uid);
    if (!ig || !this.world.bodies.contains(ig.rb.handle)) return 0;
    const t = ig.rb.translation(), r = ig.rb.rotation();
    const p = ig.tip.clone().applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w)).add(new THREE.Vector3(t.x, t.y, t.z));
    const lit = this.fluid.ignite(p.x, p.y, p.z, ig.r);
    ig.fired++;
    this.log(lit ? `burn: "${ig.name}" fired (${why}): ${lit} grains caught` : `burn: "${ig.name}" fired (${why}), but nothing that burns is within ${ig.r} cm of its tip`, lit ? 'info' : 'warn');
    return lit;
  }

  // ---------------------------------------------------------------------------------- sealed boxes
  /** the Chamber parts: each box's inside (for the gas), its lid, latches and gauge */
  /** how far a lid can be off its seat (cm) and still keep the gas in */
  static SEAL = 0.2;
  private boxes: { c: Chamber; lid: RAPIER_NS.RigidBody | null; seat: THREE.Vector3; up: THREE.Vector3; area: number; burst: number; latched: boolean; needle: THREE.Object3D | null; wasSealed: boolean; peak: number; offAt?: number }[] = [];
  private setupChambers() {
    for (const g of this.groups) for (const m of g.members) {
      const ch = m.view.build.chamber;
      if (!ch || m.body !== ch.body) continue;
      const lidG = ch.lid ? this.groups.find((x) => x !== g && x.members.some((mm) => mm.view === m.view && mm.body === ch.lid)) : undefined;
      const c: Chamber = {
        key: `${m.view.inst.uid}`, name: m.view.inst.name, rb: g.rb,
        centre: new THREE.Vector3(...ch.centre).applyQuaternion(m.offRot).add(m.offPos),
        half: new THREE.Vector3(...ch.half), q: m.offRot.clone(),
        sealed: !!lidG, moles: 0, pressure: P0, gasT: AIR_T, grams: new Map(),
      };
      this.boxes.push({
        c, lid: lidG ? lidG.rb : null,
        seat: new THREE.Vector3(...(ch.seat ?? [0, 0, 0])).applyQuaternion(m.offRot).add(m.offPos),
        up: new THREE.Vector3(0, 1, 0).applyQuaternion(m.offRot),
        area: 4 * ch.half[0] * ch.half[2], burst: ch.burst, latched: ch.burst > 0, needle: m.obj.getObjectByName('gaugeNeedle') ?? null,
        wasSealed: !!lidG, peak: P0,
      });
      // (a lid that pops comes down fast on walls half a centimetre thick: swept, so it lands on
      //  them rather than slipping through between two steps)
      if (lidG) lidG.rb.enableCcd(true);
      console.info(`[gas] ${c.name}: a box of ${(8 * ch.half[0] * ch.half[1] * ch.half[2] / 1000).toFixed(2)} L, ${lidG ? `lid on, ${ch.burst > 0 ? `latches hold up to ${ch.burst} kPa over the air` : 'no latches (the lid only rests on it)'}` : 'no lid (open)'}`);
    }
    this.fluid.chambers = this.boxes.map((b) => b.c);
  }
  /** each step: is each box shut (its lid on its seat)? The gas inside pushes on the lid (latched:
   *  the latches take it, until it's more than they can hold); the gauge shows the pressure */
  private chamberStep() {
    const q = new THREE.Quaternion(), t = new THREE.Vector3(), up = new THREE.Vector3();
    this.boxes.forEach((b, j) => {
      const c = b.c;
      if (!this.world.bodies.contains(c.rb.handle)) return;
      const r = c.rb.rotation(), tr = c.rb.translation();
      q.set(r.x, r.y, r.z, r.w);
      t.set(tr.x, tr.y, tr.z);
      up.copy(b.up).applyQuaternion(q);
      let sealed = false, lift = 0;
      if (b.lid && this.world.bodies.contains(b.lid.handle)) {
        const lt = b.lid.translation(), lr = b.lid.rotation();
        const seat = b.seat.clone().applyQuaternion(q).add(t);
        const lidUp = new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion(lr.x, lr.y, lr.z, lr.w));
        const off = new THREE.Vector3(lt.x, lt.y, lt.z).sub(seat);
        lift = off.dot(up);
        sealed = off.length() < Sim.SEAL && lidUp.dot(up) > 0.99;
      }
      // (no gas in it yet: just the air shut in, at the walls' temperature)
      if (!this.fluid.gas.n) c.pressure = sealed ? P0 * ((this.heat.tempOf(c.rb) + 273.15) / (AIR_T + 273.15)) : P0;
      if (sealed !== b.wasSealed) {
        if (!sealed) {
          const over = Math.max(0, b.peak - P0);
          // (a burst: what was in it rushes out, faster the harder it was pushing)
          this.fluid.gas.vent(j, up, Math.min(160, over / 1000 * 3));
          console.info(`[gas] ${c.name}: opened (lid off) at ${(b.peak / 1000).toFixed(1)} kPa; its gas is out in the room now`);
          b.offAt = this.time;
        } else console.info(`[gas] ${c.name}: shut (lid back on its seat)`);
        b.wasSealed = sealed;
      }
      // (after it came off: where the lid ends up, once it has stopped)
      if (b.offAt !== undefined && b.lid && this.time - b.offAt > 0.5) {
        const lv = b.lid.linvel();
        if (Math.hypot(lv.x, lv.y, lv.z) < 2) {
          const lt = b.lid.translation();
          console.info(`[gas] ${c.name}: the lid came to rest ${lift.toFixed(1)} cm ${lift >= 0 ? 'above' : 'below'} its seat, at (${lt.x.toFixed(1)}, ${lt.y.toFixed(1)}, ${lt.z.toFixed(1)}), ${(this.time - b.offAt).toFixed(1)} s after it came off${lift < -1 && Math.hypot(lt.x - t.x, lt.z - t.z) < c.half.x ? ' - INSIDE the box: it went through the walls' : ''}`);
          b.offAt = undefined;
        }
      }
      c.sealed = sealed;
      if (!sealed) c.pressure = P0;
      b.peak = c.pressure;
      const dP = c.pressure - P0;
      if (sealed && b.latched && dP > b.burst * 1000) {
        b.latched = false;
        this.log(`${c.name}: the gas inside pushed ${(dP / 1000).toFixed(0)} kPa over the air: more than the latches hold (${b.burst} kPa). The lid blew off!`, 'warn');
      }
      // the gas pushing the lid up (and the floor down), when nothing holds it: Pa x cm2 / 10 = g cm/s2 x ... (1 Pa on 1 cm2 = 1e-4 N = 10 g cm/s2)
      if (sealed && b.lid && (!b.latched || b.burst <= 0) && Math.abs(dP) > 1) {
        let F = dP * b.area * 10 * STEP;
        // (pushing up, the gas does work only until the lid is off its seat: after that it's out.
        //  In one step of 1/240 s a hard push would carry the lid far past that, so the push is no
        //  more than the speed that work gives: v^2 = v0^2 + 2 a gap)
        if (F > 0) {
          const m = b.lid.mass(), lv = b.lid.linvel();
          const v0 = Math.max(0, lv.x * up.x + lv.y * up.y + lv.z * up.z);
          const gap = Math.max(0.01, Sim.SEAL - Math.max(0, lift));
          const most = m * (Math.sqrt(v0 * v0 + 2 * (F / STEP / m) * gap) - v0);
          F = Math.min(F, Math.max(0, most));
        }
        const lt = b.lid.translation();
        kickAt(b.lid, { x: up.x * F, y: up.y * F, z: up.z * F }, { x: lt.x, y: lt.y, z: lt.z });
        kickAt(c.rb, { x: -up.x * F, y: -up.y * F, z: -up.z * F }, { x: tr.x, y: tr.y, z: tr.z });
        b.lid.wakeUp();
      }
      // the gauge: 0 to 3 atmospheres over 270 degrees
      if (b.needle) {
        const atm = Math.max(0, Math.min(3, c.pressure / P0));
        b.needle.rotation.z = ((135 - atm * 90) * Math.PI) / 180;
      }
    });
  }
  /** each box: its pressure (kPa), how hot its gas is, sealed or not, and what gas is in it */
  chamberReadings() {
    return this.boxes.map((b) => ({ name: b.c.name, kPa: b.c.pressure / 1000, gasT: b.c.gasT, sealed: b.c.sealed, latched: b.latched, burst: b.burst, grams: [...b.c.grams] }));
  }

  // ---------------------------------------------------------------------------------- pins
  /** Pins stuck through pieces into the air where they are: one pin and the piece only turns about
   *  that point (a ball joint); two and it only turns about the line through them (a hinge); three
   *  not in a line hold it still. Each pinned piece is joined to a fixed body of its own, made where
   *  the piece was when the latest pin went in (so the pins' points match in both). */
  private pins = new Map<number, { rb: RAPIER_NS.RigidBody; name: string; locals: THREE.Vector3[]; anchor: RAPIER_NS.RigidBody | null; joint: RAPIER_NS.ImpulseJoint | null; marks: THREE.Object3D[] }>();
  private pinRoot: THREE.Group | null = null;
  /** Pin (or unpin, when there is a pin within 1 cm) what the hand holds, at the point it holds it by.
   *  Returns how many pins that piece has now, or -1 when the hand holds nothing that can be pinned. */
  pinHeld(): number {
    if (!this.grab) return -1;
    const rb = this.grab.rb;
    if (!this.world.bodies.contains(rb.handle) || rb.isFixed()) return -1;
    const g = this.groups.find((x) => x.rb === rb);
    const name = g ? g.members[0].view.inst.name : 'the piece';
    let pin = this.pins.get(rb.handle);
    if (!pin) this.pins.set(rb.handle, (pin = { rb, name, locals: [], anchor: null, joint: null, marks: [] }));
    const at = this.grab.local.clone();
    const near = pin.locals.findIndex((l) => l.distanceTo(at) < 1);
    if (near >= 0) pin.locals.splice(near, 1);
    else {
      // (a fourth pin has nothing left to stop: the oldest comes out)
      if (pin.locals.length >= 3) pin.locals.shift();
      pin.locals.push(at);
    }
    this.rebuildPin(pin);
    return pin.locals.length;
  }
  /** Take every pin out of a piece (by any object of the part, or a frozen piece's body). */
  unpin(rb: RAPIER_NS.RigidBody) {
    const pin = this.pins.get(rb.handle);
    if (!pin) return 0;
    const n = pin.locals.length;
    pin.locals = [];
    this.rebuildPin(pin);
    return n;
  }
  /** the rigid body a drawn object of a part moves with */
  bodyOf(obj: THREE.Object3D): RAPIER_NS.RigidBody | null {
    const g = this.groups.find((x) => x.members.some((m) => m.obj === obj));
    return g ? g.rb : null;
  }
  /** the body the hand holds (null: nothing) */
  heldBody() {
    return this.grab ? this.grab.rb : null;
  }
  /** how many pins hold a piece */
  pinCount(rb: RAPIER_NS.RigidBody) {
    return this.pins.get(rb.handle)?.locals.length ?? 0;
  }
  private rebuildPin(pin: { rb: RAPIER_NS.RigidBody; name: string; locals: THREE.Vector3[]; anchor: RAPIER_NS.RigidBody | null; joint: RAPIER_NS.ImpulseJoint | null; marks: THREE.Object3D[] }) {
    const R = this.R, rb = pin.rb;
    if (pin.joint && this.world.impulseJoints.contains(pin.joint.handle)) this.world.removeImpulseJoint(pin.joint, true);
    if (pin.anchor && this.world.bodies.contains(pin.anchor.handle)) this.world.removeRigidBody(pin.anchor);
    pin.joint = pin.anchor = null;
    for (const m of pin.marks) m.removeFromParent();
    pin.marks = [];
    rb.wakeUp();
    const L = pin.locals;
    if (!L.length) {
      this.pins.delete(rb.handle);
      console.info(`[pin] ${pin.name}: no pins, it moves freely`);
      return;
    }
    const t = rb.translation(), r = rb.rotation();
    pin.anchor = this.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(t.x, t.y, t.z).setRotation(r));
    const v = (a: THREE.Vector3) => ({ x: a.x, y: a.y, z: a.z });
    let kind: string;
    let data: RAPIER_NS.JointData;
    // (three pins in a line hold no more than two: still a hinge, about that line)
    const area = L.length === 3 ? L[1].clone().sub(L[0]).cross(L[2].clone().sub(L[0])).length() : 0;
    if (L.length === 3 && area > 0.25) {
      kind = 'held still (3 pins)';
      data = R.JointData.fixed(v(L[0]), { x: 0, y: 0, z: 0, w: 1 }, v(L[0]), { x: 0, y: 0, z: 0, w: 1 });
    } else if (L.length >= 2) {
      const far = L.length === 3 ? [L[1], L[2]].reduce((a, b) => (b.distanceTo(L[0]) > a.distanceTo(L[0]) ? b : a)) : L[1];
      const axis = far.clone().sub(L[0]);
      if (axis.length() < 0.05) axis.set(0, 1, 0);
      axis.normalize();
      kind = `a hinge (${L.length} pins in a line)`;
      data = R.JointData.revolute(v(L[0]), v(L[0]), v(axis));
    } else {
      kind = 'turns about 1 pin';
      data = R.JointData.spherical(v(L[0]), v(L[0]));
    }
    pin.joint = this.world.createImpulseJoint(data, pin.anchor, rb, true);
    pin.joint.setContactsEnabled(false);
    // the pins drawn: a red head on a steel needle, at each point (they stay where they went in)
    if (this.pinRoot) {
      const q = new THREE.Quaternion(r.x, r.y, r.z, r.w), o = new THREE.Vector3(t.x, t.y, t.z);
      for (const l of L) {
        const m = pinLook();
        m.position.copy(l.clone().applyQuaternion(q).add(o));
        this.pinRoot.add(m);
        pin.marks.push(m);
      }
    }
    const w = L.map((l) => l.clone().applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w)).add(new THREE.Vector3(t.x, t.y, t.z)));
    console.info(`[pin] ${pin.name}: ${kind}, at ${w.map((p) => `(${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})`).join(' ')}`);
  }
  /** each step: a piece that melted, broke apart or was taken away loses its pins */
  private pinsCheck() {
    for (const [h, pin] of this.pins) {
      if (this.world.bodies.contains(h)) continue;
      for (const m of pin.marks) m.removeFromParent();
      if (pin.anchor && this.world.bodies.contains(pin.anchor.handle)) this.world.removeRigidBody(pin.anchor);
      this.pins.delete(h);
      console.info(`[pin] ${pin.name} is gone (melted or broke apart): its pins came out`);
    }
  }
  /** The solid hand (the palm, pushing things) at a point, or away (null). It moves there over the
   *  next step, so what it bumps gets the hand's speed. */
  handPush(at: THREE.Vector3 | null) {
    if (!at) {
      if (this.hand?.on) {
        this.hand.on = false;
        this.hand.col.setEnabled(false);
      }
      return;
    }
    if (!this.hand) {
      const rb = this.world.createRigidBody(this.R.RigidBodyDesc.kinematicPositionBased().setTranslation(at.x, at.y, at.z));
      // a ball 2.4 cm across; it also reports touching fixed (pinned) things
      const col = this.world.createCollider(
        this.R.ColliderDesc.ball(1.2).setFriction(0.9).setActiveCollisionTypes(this.R.ActiveCollisionTypes.ALL),
        rb,
      );
      this.hand = { rb, col, on: false };
      console.info('[hand] pushing ball made');
    }
    if (!this.hand.on) {
      this.hand.on = true;
      this.hand.col.setEnabled(true);
      this.hand.rb.setTranslation({ x: at.x, y: at.y, z: at.z }, true);
    }
    this.hand.rb.setNextKinematicTranslation({ x: at.x, y: at.y, z: at.z });
  }
  get pushing() {
    return !!this.hand?.on;
  }
  /** Is this collider the hand's palm? */
  private isHand(c: RAPIER_NS.Collider) {
    return !!this.hand && this.hand.col.handle === c.handle;
  }

  /** Where a part's body is and how it moves: position (cm) and orientation in the world, velocity
   *  (cm/s) and spin (rad/s, world axes). From the physics now, not the last drawn frame. */
  poseOf(uid: string, body = 'body') {
    const g = this.byKey.get(keyOf(uid, body));
    if (!g) return null;
    const m = g.members.find((x) => x.view.inst.uid === uid && x.body === body)!;
    const t = g.rb.translation(), r = g.rb.rotation(), lv = g.rb.linvel(), av = g.rb.angvel();
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const off = m.offPos.clone().applyQuaternion(q);
    const w = new THREE.Vector3(av.x, av.y, av.z);
    return {
      pos: off.clone().add(new THREE.Vector3(t.x, t.y, t.z)),
      quat: q.clone().multiply(m.offRot),
      vel: new THREE.Vector3(lv.x, lv.y, lv.z).add(w.clone().cross(off)),
      spin: w,
      fixed: g.fixed,
    };
  }

  /** What presses on a part's touch surface now: force in newtons, whether anything touches it, and
   *  whether the hand does. Things glued into the same rigid piece don't count (they are one thing). */
  touch(uid: string, tag: string) {
    const cols = this.tagged.get(`${uid}/${tag}`);
    let impulse = 0, touching = false, hand = false;
    if (!cols) return { force: 0, touching, hand };
    for (const c of cols)
      this.world.contactPairsWith(c, (other) => {
        this.world.contactPair(c, other, (man) => {
          let any = false;
          for (let i = 0; i < man.numContacts(); i++) {
            if (man.contactDist(i) <= 0.05) any = true;
            impulse += man.contactImpulse(i);
          }
          if (any) {
            touching = true;
            if (this.isHand(other)) hand = true;
          }
        });
      });
    // an impulse in g*cm/s over one step: force in g*cm/s^2, and 1 N = 1e5 g*cm/s^2
    return { force: impulse / STEP / 1e5, touching, hand };
  }

  step() {
    // servos slew toward their target at their rated speed (no-load); steppers head for theirs
    for (const a of this.actuators) {
      if (a.spec.kind === 'free' && a.spec.oneWay) {
        // a ratchet: turning the wrong way, its click catches (it lets go when turned the right way)
        const back = a.speed * a.spec.oneWay < -0.02;
        if (back !== !!a.holding) {
          a.holding = back;
          this.applyMotor(a);
        }
        continue;
      }
      if (a.spec.kind === 'stepper') {
        const raw = (a.target - a.lastTarget) / STEP;
        a.lastTarget = a.target;
        a.tvel += (raw - a.tvel) * 0.25;
        this.applyMotor(a);
        continue;
      }
      if (a.spec.kind === 'servo') {
        const maxStep = a.spec.speed * (a.volts / a.spec.ratedVolts) * STEP;
        const d = a.target - a.cmd;
        if (Math.abs(d) > 1e-6) {
          a.cmd += Math.max(-maxStep, Math.min(maxStep, d));
          this.applyMotor(a);
        }
      }
    }
    if (this.pins.size) this.pinsCheck();
    if (this.boxes.length) this.chamberStep();
    if (this.grab) this.hold(this.grab);
    for (const h of this.grabMore) this.hold(h);
    if (this.wireRopes.length) this.pullWires();
    this.elastic.before();
    if (this.rollers.size) this.rollingResistance();
    this.magnets?.step();
    if (this.mech.items.length) this.mech.before(STEP);
    for (const t of this.thrusters.values()) stepThruster(t, STEP);
    this.magnets?.beforeWorld();
    this.fluid.beforeWorld();
    this.air.step();
    this.world.step();
    this.magnets?.after();
    if (this.mech.items.length) this.mech.after(STEP);
    this.elastic.afterStep();
    this.fluid.afterStep();
    if (this.unsinkOn) this.unsink();
    this.fastPiecesCcd();
    if (this.stepCount % 2 === 1) this.heat.step(STEP * 2);
    this.time += STEP;
    if (++this.stepCount % 12 === 0) this.refreshStaleContacts();
    this.stepActuators();
    // glue: what each glued joint carried this step (and whether it held)
    this.glue?.afterStep();
  }

  private stepCount = 0;
  private ccdOn = new Set<number>();
  private ccdTold = 0;
  /** A piece knocked to several m/s moves more than a cm a step and could pass through a thin part
   *  between two steps. A piece faster than 4 m/s gets swept collision checks from then on (cannon
   *  tower blocks hit at 18 m/s, 2026-12-06). */
  private fastPiecesCcd() {
    for (const g of this.byKey.values()) {
      const rb = g.rb;
      if (g.fixed || this.ccdOn.has(rb.handle) || !rb.isDynamic()) continue;
      const v = rb.linvel();
      if (v.x * v.x + v.y * v.y + v.z * v.z < 400 * 400) continue;
      // (only once it flies free: swept checks stop a piece at the first touch along its way, so a
      //  ball sliding out of a barrel it rests against stuck in it for 17 ms while the drone carrying
      //  the barrel tipped from the kick back, and came out 30 degrees off, 2026-12-06)
      const touched = new Set<number>();
      for (let i = 0; i < rb.numColliders(); i++) {
        this.world.contactPairsWith(rb.collider(i), (o) => {
          this.world.contactPair(rb.collider(i), o, (man) => { if (man.numContacts() > 0) touched.add(o.parent()?.handle ?? -1); });
        });
      }
      if (touched.size) {
        // (still touching what launched it, so no swept checks yet; but in its next step it can go
        //  half a metre, through a target in front of the muzzle, and the contact it is leaving only
        //  clears a step later: a cannonball at 116 m/s went through a 4 cm ball 45 cm away,
        //  2026-12-06. So: its way through the next step, looked along, past the bodies it touches now;
        //  something there, and it is put against it, for the contact to take the hit)
        this.sweepAhead(rb, v, touched);
        continue;
      }
      this.ccdOn.add(rb.handle);
      if (rb.isCcdEnabled()) continue;
      rb.enableCcd(true);
      if (this.ccdTold++ < 5) console.info(`[sim] "${this.colliderOwner.get(rb.collider(0)?.handle ?? -1) ?? '?'}" got going at ${(Math.hypot(v.x, v.y, v.z) / 100).toFixed(1)} m/s: swept collision checks on, so it cannot pass through thin parts`);
    }
  }
  private sweptTold = 0;
  /** a fast piece that touches something: what is in its way over the next step (but the bodies it
   *  touches now: a barrel's rim it slides past), and if something is, it is moved up against that */
  private sweepAhead(rb: RAPIER_NS.RigidBody, v: { x: number; y: number; z: number }, touched: Set<number>) {
    let first = 1, hitC: RAPIER_NS.Collider | null = null;
    for (let i = 0; i < Math.min(4, rb.numColliders()); i++) {
      const c = rb.collider(i);
      if (c.isSensor()) continue;
      const hit = this.world.castShape(c.translation(), c.rotation(), { x: v.x * STEP, y: v.y * STEP, z: v.z * STEP }, c.shape, 0, first, false,
        undefined, undefined, undefined, rb, (o: RAPIER_NS.Collider) => !touched.has(o.parent()?.handle ?? -1));
      if (hit && hit.time_of_impact < first) { first = hit.time_of_impact; hitC = hit.collider; }
    }
    if (!hitC) return;
    const t = rb.translation(), k = Math.max(0, first - 0.02) * STEP;
    rb.setTranslation({ x: t.x + v.x * k, y: t.y + v.y * k, z: t.z + v.z * k }, true);
    // (and swept checks from now: put a cm short of it, plain contacts don't reach it before it is
    //  through; and it has left what it touched)
    this.ccdOn.add(rb.handle);
    if (!rb.isCcdEnabled()) rb.enableCcd(true);
    if (this.sweptTold++ < 5) console.info(`[sim] "${this.colliderOwner.get(rb.collider(0)?.handle ?? -1) ?? '?'}" at ${(Math.hypot(v.x, v.y, v.z) / 100).toFixed(1)} m/s would have gone through "${this.colliderOwner.get(hitC.handle) ?? '?'}" ${(first * STEP * Math.hypot(v.x, v.y, v.z)).toFixed(1)} cm ahead in one step: moved up against it`);
  }
  /** how much overlap two resting pieces may keep (cm): 0.1 mm */
  static UNSINK_TOL = 0.01;
  /** the most a piece is pushed out in one step (cm) */
  static UNSINK_MAX = 0.05;
  /** off: the engine's own contacts only (for comparing) */
  unsinkOn = true;
  private unsinkStats = { steps: 0, pushes: 0, worst: 0, told: 0, since: 0 };
  /** The engine's contacts are soft, and how hard they push back goes by the lighter piece's mass: a
   *  light piece under a heavy one is pressed into what it stands on, about 0.12 mm per its own weight
   *  carried. Five 1 cm wooden blocks stacked sank 7 mm into each other; a 4 kg block went straight
   *  through a 1 mm plate onto the bench (2026-12-07). More solver iterations or stiffer contacts did
   *  not fix it. So after each step, pieces that overlap more than 0.1 mm are pushed back out, from
   *  the bottom up: whatever touches a fixed body (the bench, a pinned part) first, then what rests
   *  on those, each by its overlap with the one below as it is after that one moved (so a stack comes
   *  out whole in one step). Overlaps are measured fresh, not read from the engine's kept contacts. */
  /** (unsink: the shape pairs that touch or nearly do, found every few steps; checked every step) */
  private unsinkNear: [RAPIER_NS.Collider, RAPIER_NS.Collider][] = [];
  private unsinkStale = 0;
  private unsinkFind() {
    const w = this.world;
    const seen = new Set<number>(), done = new Set<number>();
    // (pieces joined by a joint, or of one part (a spring's coils, a bendy plate's pieces), may
    //  overlap as they are made: those are left alone)
    const joined = new Set<number>();
    const pk = (a: number, b: number) => Math.min(a, b) * 1048576 + Math.max(a, b);
    // (pieces on a mechanism's joint (a wheel and its motor, a servo's horn and case, a hinge's
    //  leaves) hang on it: lifted out of what they press on, the joint pulls them back and they lose
    //  their grip, so they are left alone. Glued parts are one piece, with no joint between them.)
    const onMechanism = new Set<number>();
    for (const j of this.joints) {
      joined.add(pk(j.ga.rb.handle, j.gb.rb.handle));
      onMechanism.add(j.ga.rb.handle);
      onMechanism.add(j.gb.rb.handle);
    }
    // (and pins, magnets held together: no pushing across any joint)
    w.impulseJoints.forEach((j) => { joined.add(pk(j.body1().handle, j.body2().handle)); });
    // (shapes set not to push each other: their solver groups say so)
    const pushes = (a: RAPIER_NS.Collider, b: RAPIER_NS.Collider) => {
      const ga = a.solverGroups(), gb = b.solverGroups();
      return ((ga >>> 16) & gb) !== 0 && ((gb >>> 16) & ga) !== 0;
    };
    this.unsinkNear = [];
    for (const g of this.byKey.values()) {
      const rb = g.rb;
      if (g.fixed || !rb.isDynamic() || seen.has(rb.handle)) continue;
      seen.add(rb.handle);
      for (let i = 0; i < rb.numColliders(); i++) {
        const c = rb.collider(i);
        if (c.isSensor()) continue;
        w.contactPairsWith(c, (o) => {
          // (the engine's pair list can still name a shape removed since its last step)
          if (!alive(o)) {
            if (this.unsinkStale++ === 0) console.info('[sim] unsink: the engine still listed a removed shape as touching (a solid piece rebuilt its boxes); skipped it, no crash');
            return;
          }
          const ob = o.parent();
          if (!ob || ob.handle === rb.handle || o.isSensor()) return;
          // (each pair of shapes once: two moving pieces are both gone through)
          const key = pk(c.handle, o.handle);
          if (done.has(key)) return;
          done.add(key);
          if (joined.has(pk(rb.handle, ob.handle))) return;
          if (onMechanism.has(rb.handle) || onMechanism.has(ob.handle)) return;
          const oc = this.colliderOwner.get(o.handle);
          if (oc !== undefined && oc === this.colliderOwner.get(c.handle)) return;
          if (!pushes(c, o)) return;
          if (safeContact(c, o, 0.2)) this.unsinkNear.push([c, o]);
        });
      }
    }
  }
  private unsink() {
    type Pair = { a: RAPIER_NS.RigidBody; b: RAPIER_NS.RigidBody; nx: number; ny: number; nz: number; d: number };
    const pairs: Pair[] = [];
    const tol = Sim.UNSINK_TOL;
    if (this.stepCount % 8 === 0) this.unsinkFind();
    for (const [c, o] of this.unsinkNear) {
      if (!alive(c) || !alive(o)) {
        // (the old check asked the JS side, which still listed a shape the engine had removed:
        //  asking the engine about it then stopped it for good. Brass foundry, 2026-12-09)
        if (this.unsinkStale++ === 0) console.info('[sim] unsink: a shape removed since the last look (a solid piece rebuilt its boxes) was skipped, no crash');
        continue;
      }
      const rb = c.parent(), ob = o.parent();
      if (!rb || !ob) continue;
      const sc = safeContact(c, o, 0);
      if (!sc || -sc.distance <= tol) continue;
      // normal1: out of c, towards o. Pair b = c's piece; n points from a (o's) to b (c's)
      pairs.push({ a: ob, b: rb, nx: -sc.normal1.x, ny: -sc.normal1.y, nz: -sc.normal1.z, d: -sc.distance });
    }
    const st = this.unsinkStats;
    st.steps++;
    if (!pairs.length) return;
    // how far each piece is from something fixed, through the overlapping contacts
    const level = new Map<number, number>();
    for (const p of pairs) {
      if (!p.a.isDynamic()) level.set(p.a.handle, 0);
      if (!p.b.isDynamic()) level.set(p.b.handle, 0);
    }
    for (let pass = 0, changed = true; changed && pass < 24; pass++) {
      changed = false;
      for (const p of pairs) {
        const la = level.get(p.a.handle), lb = level.get(p.b.handle);
        if (la !== undefined && p.b.isDynamic() && (lb === undefined || lb > la + 1)) { level.set(p.b.handle, la + 1); changed = true; }
        if (lb !== undefined && p.a.isDynamic() && (la === undefined || la > lb + 1)) { level.set(p.a.handle, lb + 1); changed = true; }
      }
    }
    const lv = (b: RAPIER_NS.RigidBody) => level.get(b.handle) ?? 1e9;
    pairs.sort((p, q) => Math.min(lv(p.a), lv(p.b)) - Math.min(lv(q.a), lv(q.b)));
    const shift = new Map<number, { x: number; y: number; z: number }>();
    const zero = { x: 0, y: 0, z: 0 };
    const move = (b: RAPIER_NS.RigidBody, nx: number, ny: number, nz: number, by: number, other: RAPIER_NS.RigidBody | null) => {
      const s = shift.get(b.handle) ?? { x: 0, y: 0, z: 0 };
      const t = b.translation();
      b.setTranslation({ x: t.x + nx * by, y: t.y + ny * by, z: t.z + nz * by }, true);
      s.x += nx * by; s.y += ny * by; s.z += nz * by;
      shift.set(b.handle, s);
      // (and no speed into the other one: it would only press in again)
      const v = b.linvel(), vo = other?.isDynamic() ? other.linvel() : zero;
      const rel = (v.x - vo.x) * nx + (v.y - vo.y) * ny + (v.z - vo.z) * nz;
      if (rel < 0) b.setLinvel({ x: v.x - rel * nx, y: v.y - rel * ny, z: v.z - rel * nz }, true);
    };
    for (const p of pairs) {
      // lo: the piece nearer something fixed; up: the one pushed out of it. n: from lo to up
      let lo = p.a, up = p.b, nx = p.nx, ny = p.ny, nz = p.nz;
      if (lv(p.b) < lv(p.a) || !p.b.isDynamic()) { lo = p.b; up = p.a; nx = -nx; ny = -ny; nz = -nz; }
      if (!up.isDynamic()) continue;
      const sl = shift.get(lo.handle) ?? zero, su = shift.get(up.handle) ?? zero;
      const over = p.d + (sl.x - su.x) * nx + (sl.y - su.y) * ny + (sl.z - su.z) * nz - tol;
      if (over <= 0) continue;
      const by = Math.min(over, Sim.UNSINK_MAX);
      if (lv(lo) >= 1e9 && lo.isDynamic()) {
        // (neither rests on anything fixed: both give, by their masses)
        const ml = lo.mass(), mu = up.mass(), k = ml / Math.max(1e-9, ml + mu);
        move(up, nx, ny, nz, by * k, lo);
        move(lo, -nx, -ny, -nz, by * (1 - k), up);
      } else move(up, nx, ny, nz, by, lo);
      st.pushes++;
      st.worst = Math.max(st.worst, over + tol);
    }
    if (st.told < 6 && st.worst > 0.03 && this.time - st.since > 2) {
      st.told++;
      st.since = this.time;
      console.info(`[sim] unsink: pieces pressed ${(st.worst * 10).toFixed(2)} mm into each other were pushed back out (${st.pushes} pushes in ${st.steps} steps)`);
      st.worst = 0;
    }
  }
  private staleFixed = new Map<string, number>();
  private staleTold = 0;
  /** The physics engine keeps each contact from step to step and only nudges it while the two
   *  pieces move a little relative to each other (tolerances meant for metres: here hundredths of a
   *  cm). Now and then a kept contact goes stale: its two points end up a cm or more apart, and a
   *  piece rests on a contact that is no longer there. A cup on a servo-tilted plate hovered 1.5 mm
   *  above it and stuck fast at 16 deg instead of sliding (2026-12-05). Every 1/20 s: a moving
   *  piece's contacts whose two sides have parted are rebuilt from scratch (its shape set again to
   *  what it is: the engine then recomputes them). */
  private refreshStaleContacts() {
    const w = this.world;
    const seen = new Set<number>();
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    for (const g of this.byKey.values()) {
      if (g.fixed || seen.has(g.rb.handle) || !g.rb.isDynamic()) continue;
      seen.add(g.rb.handle);
      for (let i = 0; i < g.rb.numColliders(); i++) {
        const col = g.rb.collider(i);
        let stale = 0;
        w.contactPairsWith(col, (other) => {
          if (stale) return;
          w.contactPair(col, other, (man, flipped) => {
            const c1 = flipped ? other : col, c2 = flipped ? col : other;
            const r1 = c1.rotation(), t1 = c1.translation(), r2 = c2.rotation(), t2 = c2.translation();
            for (let k = 0; k < man.numContacts(); k++) {
              const p1 = man.localContactPoint1(k), p2 = man.localContactPoint2(k);
              if (!p1 || !p2) continue;
              a.set(p1.x, p1.y, p1.z).applyQuaternion(new THREE.Quaternion(r1.x, r1.y, r1.z, r1.w)).add(new THREE.Vector3(t1.x, t1.y, t1.z));
              b.set(p2.x, p2.y, p2.z).applyQuaternion(new THREE.Quaternion(r2.x, r2.y, r2.z, r2.w)).add(new THREE.Vector3(t2.x, t2.y, t2.z));
              const gap = a.distanceTo(b) - Math.abs(man.contactDist(k));
              if (gap > 0.1) stale = Math.max(stale, gap);
            }
          });
        });
        if (!stale) continue;
        // (set again to what it is: the engine drops what it kept and works the contact out anew)
        const s = col.shape.type;
        if (s === this.R.ShapeType.Cuboid) col.setHalfExtents(col.halfExtents()!);
        else if (s === this.R.ShapeType.Ball) col.setRadius(col.radius());
        else if (s === this.R.ShapeType.Cylinder) col.setHalfHeight(col.halfHeight());
        else continue;
        const who = this.colliderOwner.get(col.handle) ?? '?';
        const n = (this.staleFixed.get(who) ?? 0) + 1;
        this.staleFixed.set(who, n);
        if (this.staleTold < 20) {
          this.staleTold++;
          const name = g.members.find((m) => m.view.inst.uid === who)?.view.inst.name ?? who;
          console.info(`[sim] stale contact on "${name}" rebuilt (its two sides ${stale.toFixed(2)} cm apart; ${n} so far on it, ${this.time.toFixed(2)} s)`);
        }
      }
    }
  }

  /** water: drops poured from the hand, and the water parts' */
  fluid!: FluidSim;
  /** heat in the parts: hot plates, furnaces, what they warm */
  heat!: HeatSim;
  /** magnets and the steel they pull (none: no magnets in the build) */
  magnets: MagnetSim | null = null;
  /** round colliders (balls, cylinders): what rolls */
  private rollers = new Map<number, RAPIER_NS.Collider>();
  /** each surface's rolling resistance coefficient, where it isn't the default */
  private rollOf = new Map<number, number>();
  static ROLL = 0.002; // (hard, smooth: glass, steel, varnished wood)
  static ROLL_BENCH = 0.003; // (the bench top: wood)
  private rollTold = false;

  /** Rolling resistance: real rolling things slow down (the surface and the roller give a little as
   *  they roll, and that costs energy); the physics engine has none, so a marble rolled for ever.
   *  Each round piece touching something gets a twist against its rolling of c x the push x its
   *  rolling radius (c: the softer surface's coefficient, at most enough to stop it this step), so a
   *  marble rolls metres on wood, a rubber tyre needs a little push to keep going, and felt stops a
   *  marble in a hand's width. */
  private rollingResistance() {
    const w = this.world;
    for (const [h, col] of this.rollers) {
      if (!col.isValid()) { this.rollers.delete(h); continue; }
      const rb = col.parent();
      if (!rb || !rb.isDynamic()) continue;
      const mine = this.rollOf.get(h) ?? Sim.ROLL;
      w.contactPairsWith(col, (other) => {
        w.contactPair(col, other, (man, flipped) => {
          const k = man.numContacts();
          if (!k) return;
          let lam = 0;
          const p = new THREE.Vector3();
          const c1 = flipped ? other : col;
          const r1 = c1.rotation(), t1 = c1.translation();
          const q1 = new THREE.Quaternion(r1.x, r1.y, r1.z, r1.w);
          for (let i = 0; i < k; i++) {
            const imp = man.contactImpulse(i);
            const lp = man.localContactPoint1(i);
            if (!imp || !lp) continue;
            lam += imp;
            p.addScaledVector(new THREE.Vector3(lp.x, lp.y, lp.z).applyQuaternion(q1).add(new THREE.Vector3(t1.x, t1.y, t1.z)), imp);
          }
          if (lam <= 0) return;
          p.divideScalar(lam);
          const nn = man.normal();
          const n = new THREE.Vector3(nn.x, nn.y, nn.z).normalize();
          const orb = other.parent();
          const wo = orb && orb.isDynamic() ? orb.angvel() : { x: 0, y: 0, z: 0 };
          const wv = rb.angvel();
          const rel = new THREE.Vector3(wv.x - wo.x, wv.y - wo.y, wv.z - wo.z);
          rel.addScaledVector(n, -rel.dot(n)); // (its roll: spinning in place about the contact's normal is not rolling)
          const spin = rel.length();
          if (spin < 1e-3) return;
          const cc = Math.max(mine, this.rollOf.get(other.handle) ?? (orb && orb.isDynamic() ? Sim.ROLL : Sim.ROLL_BENCH));
          const ct = col.translation();
          const rr = p.distanceTo(new THREE.Vector3(ct.x, ct.y, ct.z));
          const axis = rel.divideScalar(spin);
          const inv = invInertiaOf(rb, axis) + (orb && orb.isDynamic() ? invInertiaOf(orb, axis) : 0);
          if (inv <= 0) return;
          // (the push this step: the contact's impulse over the step; at most what stops its roll)
          const J = Math.min(cc * (lam / STEP) * rr * STEP, spin / inv);
          kickTwist(rb, { x: -axis.x * J, y: -axis.y * J, z: -axis.z * J });
          if (orb && orb.isDynamic()) kickTwist(orb, { x: axis.x * J, y: axis.y * J, z: axis.z * J });
        });
      });
    }
    if (!this.rollTold) {
      this.rollTold = true;
      console.info(`[sim] rolling resistance on ${this.rollers.size} round pieces (${this.rollOf.size} surfaces with their own coefficient)`);
    }
  }

  /** the glue check (glue.ts), set by the app once the bench runs */
  glue: { afterStep(): void; dispose(): void } | null = null;

  private stepActuators() {
    for (const a of this.actuators) {
      const prev = a.angle;
      a.angle = this.jointAngle(a);
      let d = a.angle - prev;
      if (!a.slide) {
        if (d > Math.PI) d -= 2 * Math.PI;
        if (d < -Math.PI) d += 2 * Math.PI;
      }
      a.speed = d / STEP;
      a.total += d;
      if (a.spec.kind === 'stepper' && a.spec.feedback) {
        // a multi-turn servo: it measures where it is, so it never slips; it can stall (and says so)
        const err = a.target - a.total;
        // (stuck: short of its goal and not turning, for a while)
        a.stalledFor = Math.abs(err) > 0.15 && Math.abs(a.speed) < 0.05 && !a.limp ? a.stalledFor + STEP : 0;
        if (a.stalledFor > 0.6 && !a.stallReported) {
          a.stallReported = true;
          this.log(`${a.view.inst.name} can't reach ${Math.round((a.target * 180) / Math.PI)} deg: stuck at ${Math.round((a.total * 180) / Math.PI)} deg. Something is in the way, or the load is more than its ${a.spec.maxTorque} kg*cm.`, 'warn');
        }
        if (a.stalledFor === 0 && a.stallReported && Math.abs(err) < 0.05) a.stallReported = false;
      } else if (a.spec.kind === 'stepper' && !a.limp) {
        // overloaded (or told to go faster than it can): a real stepper loses the steps it can't make,
        // and from then on it is off by that much; it doesn't catch up
        const err = a.target - a.slip - a.total;
        // (a library's commands can arrive a few steps late when the PC runs several steps per frame:
        //  allow for that much lag at the speed it's going; a real overload keeps falling behind)
        if (Math.abs(err) > 0.35 + Math.abs(a.tvel) * 0.2) {
          a.slip += err;
          if (!a.stallReported) {
            a.stallReported = true;
            this.log(`${a.view.inst.name} skipped steps: the load is too much for its ${a.spec.maxTorque} kg*cm, or it was told to step faster than it can. It is now off from where the program thinks it is.`, 'warn');
          }
        }
      }
      if (a.spec.kind === 'servo') {
        const lag = Math.abs(a.cmd - a.angle);
        const settled = Math.abs(a.target - a.cmd) < 1e-6;
        a.stalledFor = settled && lag > 0.12 && !a.limp ? a.stalledFor + STEP : 0;
        if (a.stalledFor > 0.6 && !a.stallReported) {
          a.stallReported = true;
          const u = (x: number) => (a.slide ? `${x.toFixed(1)} cm` : `${Math.round((x * 180) / Math.PI)} deg`);
          this.log(
            `${a.view.inst.name} can't reach ${u(a.target)}: stuck at ${u(a.angle)}. ` +
              `Either something is in the way, or the load needs more than its ${a.spec.maxTorque} kg*cm (a stronger servo, a shorter arm, or less weight).`,
            'warn',
          );
        }
      }
    }
  }

  /** Move every body's drawing to where its rigid group is now. */
  sync() {
    for (const t of this.tracks) placeTrackLinks(t.data, t.act.total);
    for (const t of this.thrusters.values()) drawThruster(t);
    this.elastic.sync();
    this.fluid.sync();
    this.syncGlow();
    const p = new THREE.Vector3(), q = new THREE.Quaternion();
    for (const g of this.groups) {
      const t = g.rb.translation(), r = g.rb.rotation();
      p.set(t.x, t.y, t.z);
      q.set(r.x, r.y, r.z, r.w);
      for (const m of g.members) {
        m.obj.position.copy(m.offPos).applyQuaternion(q).add(p);
        m.obj.quaternion.copy(q).multiply(m.offRot);
      }
    }
  }

  /** heaters glow at their temperature (a furnace's lining orange at 1100 C; a hot plate at 250 C doesn't) */
  private glowing: { mesh: THREE.Mesh; rb: RAPIER_NS.RigidBody; was: number }[] | null = null;
  private syncGlow() {
    if (!this.glowing) {
      this.glowing = [];
      for (const g of this.groups)
        for (const m of g.members)
          m.obj.traverse((o) => {
            const mm = o as THREE.Mesh;
            if (!o.userData.heatGlow || !mm.isMesh) return;
            mm.material = (mm.material as THREE.MeshStandardMaterial).clone();
            (mm.material as THREE.MeshStandardMaterial).emissiveIntensity = 1; // (the parts' look leaves it at 0)
            this.glowing!.push({ mesh: mm, rb: g.rb, was: -1 });
          });
    }
    const c: [number, number, number] = [0, 0, 0];
    for (const gl of this.glowing) {
      const T = this.heat.tempOf(gl.rb);
      if (Math.abs(T - gl.was) < 3) continue;
      gl.was = T;
      glow(T, c);
      (gl.mesh.material as THREE.MeshStandardMaterial).emissive.setRGB(c[0], c[1], c[2]);
    }
  }

  dispose() {
    this.glue?.dispose();
    this.glue = null;
    this.fluid?.dispose();
    this.world.free();
  }
}
