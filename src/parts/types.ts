// What a part is made of. Units everywhere: centimetres, grams, seconds, radians.
// (Small robot parts are a few cm; working in cm keeps the physics numbers well-sized.)
import type * as THREE from 'three';

export type V3 = [number, number, number];
export type Q4 = [number, number, number, number]; // x, y, z, w

export type Shape =
  | { kind: 'box'; hx: number; hy: number; hz: number } // half sizes
  | { kind: 'cylinder'; halfHeight: number; radius: number } // along the body's Y axis
  | { kind: 'ball'; radius: number }
  /** a convex piece given by its corner points (x, y, z, x, y, z...): an imported 3D model's shape is a
   *  few of these (see lib/model.ts); `volume` is its size in cm^3, for sharing out the mass */
  | { kind: 'hull'; points: Float32Array; volume: number };

export interface ColliderDef {
  shape: Shape;
  pos?: V3; // in the body's frame
  rot?: Q4;
  friction?: number; // default 0.7
  restitution?: number; // default 0.1
  /** a touch-sensing surface (a library part's "touch"): the run reports what presses on it */
  tag?: string;
  /** its friction is the lower of its own and what it touches (a mecanum wheel's rollers: 0, the
   *  sim adds the grip they really have, one way only) */
  frictionMin?: boolean;
  /** its friction is the higher of its own and what it touches (a felt liner) */
  frictionMax?: boolean;
  /** its bounce is the higher of its own and what it hits (a ping pong ball bounces off wood) */
  bounceMax?: boolean;
  /** rolling resistance of its surface (coefficient: the share of the load that holds back a roll;
   *  default 0.002, hard and smooth; a rubber tyre 0.012, felt 0.08): the softer of two decides */
  roll?: number;
  /** this shape is the steel of a body that has `iron` (magnets pull on these shapes; with none
   *  marked, on all its shapes) */
  iron?: boolean;
  /** which shapes it doesn't touch in the physics engine (Rapier collision groups: membership << 16
   *  | filter): an escape wheel's teeth and its anchor's pallets meet in escape2d.ts instead */
  groups?: number;
}

/** A permanent magnet (magnets.ts): a dipole along `axis` (body frame, its north pole's way) at
 *  `at`. Two magnets pull or push and turn each other; a magnet pulls steel. */
export interface MagnetDef {
  at: V3;
  axis: V3;
  /** its magnetic moment, A*m^2 (remanence x volume / mu0: an N42 10 x 3 mm disc is about 0.24) */
  moment: number;
  /** how hard it holds onto a thick steel plate, touching, pole on (as sold: "pull force"), N */
  pull: number;
  /** how fast the pull falls off as a gap opens, cm (about its pole face's size) */
  reach: number;
}

/** One rigid piece of a part. A servo has two: the case and the horn (joined by a motor). */
export interface BodyDef {
  name: string;
  pos: V3; // in the part's frame
  rot?: Q4;
  mass: number; // grams
  colliders: ColliderDef[];
  visual: THREE.Object3D; // drawn in the body's frame
  /** it's a magnet (magnets.ts) */
  magnet?: MagnetDef;
  /** it's steel or iron: magnets pull it. Its steel's volume, cm^3 (a small piece is pulled less
   *  than a thick plate) */
  iron?: number;
}

export interface ActuatorSpec {
  /** servo: goes to an angle; motor: spins with a power -1..1; stepper: goes to an angle any number
   *  of turns away (and skips steps when overloaded); free: no motor, just a little friction */
  kind: 'servo' | 'motor' | 'stepper' | 'free';
  maxTorque: number; // kg*cm (as on datasheets), at the rated voltage (slide joints: kg-force)
  speed: number; // rad/s with no load (slide joints: cm/s)
  minAngle?: number; // servo travel, rad (slide joints: cm)
  maxAngle?: number;
  ratedVolts: number;
  /** driven by a library part's code (not by a slider in the run panel) */
  byCode?: boolean;
  /** (stepper kind) a multi-turn servo: it knows where it is, so it never loses steps; overloaded,
   *  it stalls and keeps trying, as a servo does */
  feedback?: boolean;
  /** (free kind) a ratchet: it turns only one way (1: + about its axis, -1: the other), and holds
   *  against the other with this much (kg*cm) */
  oneWay?: 1 | -1;
  holdTorque?: number;
}

/** An elastic joint (elastic.ts): it springs back to where it started, as stiff as its material and
 *  shape make it. revolute: a torsion or spiral spring; prismatic: a coil spring; ball: a piece of a
 *  bendy object bending (about the two axes across `axis`) and twisting (about `axis`). */
export interface SpringDef {
  /** stiffness: revolute g*cm^2/s^2 per rad (torque per radian); prismatic g/s^2 (force per cm);
   *  ball: bending, per rad, about the first axis across */
  k: number;
  /** ball: bending about the second axis across (`across` names the first), and twisting */
  k2?: number;
  kTwist?: number;
  /** ball: the first axis across `axis` (part frame) */
  across?: V3;
  /** damping as a share of critical (default 0.02: a springy part rings for a while) */
  zeta?: number;
  /** prismatic: travel from the start, cm (the coils touching; the most it stretches) */
  min?: number;
  max?: number;
  /** past this from rest (cm, rad; ball: rad of bend) it takes a set; past breakAt it breaks */
  yieldAt?: number;
  breakAt?: number;
  /** a mainspring: wound (rad) at the start, and windable by its part's controls */
  wind?: number;
  windable?: boolean;
  /** the most it can be wound (rad): beyond it, it slips (a mainspring's bridle) */
  maxWind?: number;
  /** a windable one that snaps when forced past maxWind (3D-printed: no bridle to slip on) */
  brittle?: boolean;
  /** prismatic: its length at rest (cm), for its status */
  restLen?: number;
  /** what it was worked out to be (an imported model's spring: its wire, coils, rate), for its status */
  info?: string[];
  /** what it is, for messages ("the mainspring") */
  label?: string;
  /** ball: the piece's length (cm) and half its thickness across `across` (cu) and across the other
   *  way (cv), its material's stiffness (g/(cm*s^2)) and the stress it takes a set at and breaks at
   *  (same units): the joint works out how hard it is bent */
  bend?: { s: number; cu: number; cv: number; E: number; yieldStress: number; breakStress: number };
  /** it snapped: its look comes apart there (a bendy thing's drawing tears at that joint) */
  broke?: () => void;
  /** redraws its look: how far it is from rest (cm or rad), the wind (rad), how far it has turned */
  look?: (s: { travel: number; wind: number; turned: number }) => void;
}

export interface JointDef {
  kind: 'revolute' | 'prismatic' | 'ball'; // turns about the axis / slides along it / bends any way (springs only)
  name: string;
  a: string; // body that stays (e.g. the servo case)
  b: string; // body that turns (the horn)
  anchor: V3; // part frame
  axis: V3; // part frame, unit
  actuator?: ActuatorSpec;
  /** it springs back (elastic.ts) */
  spring?: SpringDef;
}

/** A clock's escapement (elastic.ts): the escape wheel (a gear on `wheel`, turned by the train) is held
 *  still, and let on half a tooth each time the oscillator (`osc`: a pendulum, or a balance wheel on a
 *  hairspring) swings through the middle, giving it a push as it goes. */
export interface EscapementDef {
  wheel: string; // body names; both turn about `axis` on joints from `frame`
  osc: string;
  frame: string;
  teeth: number;
  /** how far either side of the middle the oscillator is pushed, degrees */
  impulseDeg: number;
  /** its swing at the start, degrees either side (a nudge to set it going) */
  startDeg: number;
  kind: 'pendulum' | 'balance';
  /** a pendulum's anchor: how far either side of the middle (degrees) its pallets stay in the teeth
   *  (their locking faces are arcs round its pivot). Swung further, they come off the teeth and the
   *  wheel runs free. (A balance's lever is held by its banking: always in.) */
  clearDeg?: number;
  /** a pendulum's anchor and escape wheel as real shapes (escape2d.ts): its teeth and pallets touch,
   *  and the locking, the push and the drop come from that */
  geom?: import('../escape2d').EscGeom;
  /** a balance's Swiss lever (escape2d.ts leverGeometry): the body carrying the pallets and the fork,
   *  on its own arbor between the escape wheel and the balance, whose impulse pin meets the fork */
  lever?: string;
  leverGeom?: import('../escape2d').LeverGeom;
}

export interface ParamDef {
  key: string;
  label: string;
  kind: 'number' | 'color' | 'select' | 'bool';
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: { value: string; label: string }[];
}

/** What a pin is for: decides its colour, and lets the checks spot mistakes. */
export type PinKind =
  | 'gnd' // ground
  | 'vin' // power in (with a voltage range)
  | 'vout' // power out (a regulator or battery terminal)
  | 'io' // a microcontroller pin: in, out, PWM (analog if `analog`)
  | 'in' // a logic / signal input (sensor TRIG, servo signal, driver IN)
  | 'out' // a logic / signal output (sensor ECHO, button)
  | 'motor' // high-current terminal (motor wire, driver output)
  | 'i2c' // SDA / SCL
  | 'port'; // one contact of a click-together module port

export interface PinDef {
  id: string; // unique within the part, e.g. "GP7", "+", "SIG"
  label?: string; // shown next to it (default: id)
  body: string;
  pos: V3; // body frame
  kind: PinKind;
  analog?: boolean; // io pin with an ADC
  /** vin: the voltage range it accepts; above max = damaged */
  vmin?: number;
  vmax?: number;
  /** a resistor on the part pulls it up or down: fine to leave unwired (EN, OE, RUN...) */
  pulled?: 'up' | 'down';
}

/** A click-together connector: 4 contacts (GND, SDA, SCL, VB). Touching opposite-gender ports connect. */
export interface PortDef {
  id: string;
  body: string;
  pos: V3; // centre of the contact row, body frame
  normal: V3; // pointing out of the board edge
  gender: 'male' | 'female';
  pins: [string, string, string, string]; // pin ids for GND, SDA, SCL, VB
}

/** Something on a body that works with other parts mechanically (see sim.ts, mechanics):
 *  gear: meshes with any gear whose teeth reach it (turning the other way, by tooth count);
 *  pulley: turns with the pulleys its belts join (the same way, by size);
 *  chain: turns with the other wheels of the same chain in this part (a tank track's wheels);
 *  mecanum / omni: a wheel of rollers that grips only one way (the rest of the time it slides). */
export interface MechDef {
  kind: 'gear' | 'pulley' | 'chain' | 'mecanum' | 'omni';
  body: string;
  /** its centre and axle, in the body's frame */
  at: V3;
  axis: V3;
  /** pitch radius (gears), belt radius (pulleys), wheel radius (chains, rollers) */
  radius: number;
  teeth?: number;
  /** a gear's thickness (it meshes only with gears beside it, not above it), cm */
  width?: number;
  /** chain: which chain in the part; mecanum: which way its rollers lean, 1 or -1 */
  group?: number;
}

/** A motor with a propeller (sim.ts, thrusters): its ESC sets the throttle; the simulation spins the
 *  rotor up and down and pushes the body along `axis` (body frame) at `at`, by the propeller formulas. */
export interface ThrusterDef {
  body: string;
  at: V3;
  axis: V3;
  kv: number; // rpm per volt
  propIn: number; // propeller diameter, inches
  pitchIn: number;
  dir: 1 | -1; // the way its propeller is made to turn (1 = clockwise seen from above)
}

export interface PartBuild {
  bodies: BodyDef[];
  joints: JointDef[];
  pins?: PinDef[];
  /** pins joined inside the part itself (a breadboard's strips, a board's GND pins) */
  shorts?: [string, string][];
  ports?: PortDef[];
  mech?: MechDef[];
  thruster?: ThrusterDef;
  escapement?: EscapementDef;
  /** a block of water (not a solid: at Run it becomes drops, fluid.ts), from its base's middle up */
  water?: { round: boolean; w: number; h: number; d: number; material?: string; temp?: number; form?: 'piece' | 'powder' };
  /** a heater (heat.ts): a hot plate's element, a furnace's lining */
  heater?: import('../heat').HeaterDef;
  /** what it is made of, for heat (heat.ts PART_HEAT), when not its "material" param */
  heatAs?: string;
  /** a box that holds gas (fluidGas.ts): its inside (centre and half sizes in `body`'s frame); sealed
   *  while `lid` sits on its seat (`seat`: the lid's centre in `body`'s frame); latches that hold the
   *  lid down until the gas inside pushes harder than `burst` kPa over the air's pressure (0: the lid
   *  only rests there, held by its weight) */
  chamber?: { body: string; lid?: string; seat?: V3; centre: V3; half: V3; burst: number };
  /** an igniter (sim.ts ignite): a hot tip at `tip` (in `body`'s frame) that sets alight what burns
   *  within `r` cm of it when it fires; `delay`: it fires by itself that many seconds into the run */
  igniter?: { body: string; tip: V3; r: number; delay?: number };
}

export interface PartType {
  id: string;
  name: string;
  category: string;
  description: string;
  swatch: string; // colour in the parts list
  params: ParamDef[];
  defaults: Record<string, number | string | boolean>;
  build(p: Record<string, any>): PartBuild;
  /** Which body is glued to whatever the part is placed on (default: the first). */
  mountBody?: string;
  /** It always stands upright (a tank track): placed on any face it keeps its Y up, turned only about
   *  the vertical; on a face looking down (a chassis' underside) it hangs below it, its top (this
   *  high, cm) against the face. */
  upright?: (p: Record<string, any>) => number;
  /** Put on the bench, it is fixed in place (a course, a wall): it can still be unfixed in its settings. */
  fixed?: boolean;
  /** Can be programmed: 'sketch' (Arduino-style program in the app) or 'rp2040' (also real .uf2 firmware). */
  programmable?: 'sketch' | 'rp2040';
}

/** kg*cm (datasheet torque) -> g*cm^2/s^2 (the physics' torque unit) */
export const KGCM = 1000 * 981;
export const GRAVITY = 981; // cm/s^2
