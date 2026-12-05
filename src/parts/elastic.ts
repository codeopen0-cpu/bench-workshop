// Elastic things: what materials spring back with, coil springs, a mainspring in its barrel, a clock's
// escapement, and the builder that makes any long thing bendy (a ruler, a leaf spring, a plastic
// flexure, an imported 3D model). What they do when running is in elastic.ts.
//
// The numbers are the textbook ones: a coil spring's k = G d^4 / (8 D^3 n), a spiral spring's
// torque per radian = E b t^3 / (12 L), a beam's bending stiffness E I over its length. Units as
// everywhere here: cm, g, s (a stiffness in Pa is x10 in g/(cm*s^2)).
import * as THREE from 'three';
import { boxMesh, cylMesh, group, mat, mesh } from './geo';
import type { BodyDef, ColliderDef, EscapementDef, JointDef, MechDef, PartType, V3 } from './types';
import { escGeometry, leverGeometry, type EscGeom, type LeverGeom, type P2 } from '../escape2d';

/** an elastic material: E and G in GPa, stresses in MPa, density g/cm^3; zeta: how fast it stops
 *  ringing (share of critical damping); brittle: it snaps instead of bending for good */
export interface ElasticMaterial {
  label: string;
  E: number;
  G: number;
  yieldMPa: number;
  breakMPa: number;
  density: number;
  zeta: number;
  brittle?: boolean;
}
export const ELASTIC: Record<string, ElasticMaterial> = {
  springSteel: { label: 'Spring steel / music wire', E: 205, G: 79, yieldMPa: 1500, breakMPa: 1900, density: 7.85, zeta: 0.004 },
  stainless: { label: 'Stainless spring steel', E: 193, G: 69, yieldMPa: 1100, breakMPa: 1300, density: 7.9, zeta: 0.004 },
  phosphorBronze: { label: 'Phosphor bronze', E: 110, G: 42, yieldMPa: 600, breakMPa: 700, density: 8.8, zeta: 0.006 },
  brass: { label: 'Brass (spring temper)', E: 110, G: 40, yieldMPa: 450, breakMPa: 550, density: 8.5, zeta: 0.006 },
  steel: { label: 'Plain steel (bends and stays bent)', E: 200, G: 79, yieldMPa: 250, breakMPa: 400, density: 7.85, zeta: 0.006 },
  aluminium: { label: 'Aluminium', E: 69, G: 26, yieldMPa: 270, breakMPa: 310, density: 2.7, zeta: 0.006 },
  pla: { label: '3D print, PLA (snaps)', E: 3.5, G: 1.3, yieldMPa: 50, breakMPa: 58, density: 1.24, zeta: 0.03, brittle: true },
  petg: { label: '3D print, PETG', E: 2.1, G: 0.78, yieldMPa: 50, breakMPa: 70, density: 1.27, zeta: 0.04 },
  nylon: { label: 'Nylon', E: 2.0, G: 0.75, yieldMPa: 50, breakMPa: 75, density: 1.14, zeta: 0.04 },
  tpu: { label: '3D print, TPU (flexible)', E: 0.026, G: 0.009, yieldMPa: 30, breakMPa: 40, density: 1.21, zeta: 0.12 },
  rubber: { label: 'Rubber', E: 0.002, G: 0.0007, yieldMPa: 12, breakMPa: 15, density: 1.1, zeta: 0.1 },
  wood: { label: 'Wood (pine)', E: 9, G: 0.6, yieldMPa: 35, breakMPa: 60, density: 0.5, zeta: 0.02, brittle: true },
  plywood: { label: 'Plywood', E: 8, G: 0.5, yieldMPa: 30, breakMPa: 50, density: 0.65, zeta: 0.02, brittle: true },
  acrylic: { label: 'Acrylic (snaps)', E: 3.2, G: 1.2, yieldMPa: 60, breakMPa: 70, density: 1.18, zeta: 0.02, brittle: true },
  cardboard: { label: 'Cardboard', E: 1.5, G: 0.5, yieldMPa: 8, breakMPa: 10, density: 0.7, zeta: 0.06 },
  foam: { label: 'Foam', E: 0.01, G: 0.003, yieldMPa: 0.3, breakMPa: 0.5, density: 0.05, zeta: 0.15 },
};
export const elasticOptions = (ids = Object.keys(ELASTIC)) => ids.map((value) => ({ value, label: ELASTIC[value].label }));
/** the built-in blocks' materials, as elastic ones */
export const FROM_BLOCK: Record<string, string> = { plastic: 'pla', wood: 'wood', aluminium: 'aluminium', steel: 'steel', foam: 'foam', cardboard: 'cardboard' };
export const GPA = 1e10; // GPa -> g/(cm*s^2)
export const MPA = 1e7;

/** A mesh only for picking (click to glue onto it): unseen, but the mouse finds it. */
export function pickMesh(geo: THREE.BufferGeometry, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false }));
  m.position.set(x, y, z);
  m.userData.pickOnly = true;
  return m;
}

// ------------------------------------------------------------------------------------------ bendy things

export interface FlexOptions {
  /** the whole thing's drawing, in the part's frame (it is skinned to the pieces) */
  geometry: THREE.BufferGeometry;
  color: string;
  materialExtra?: Partial<THREE.MeshStandardMaterialParameters>;
  /** its box in the part's frame */
  min: V3;
  max: V3;
  /** along which of the part's axes it bends (0 x, 1 y, 2 z): its longest */
  axis: 0 | 1 | 2;
  mass: number;
  material: ElasticMaterial;
  /** its cross-section: a box (its box's other two sizes) or a round rod (radius) */
  section: { kind: 'box' } | { kind: 'rod'; r: number };
  pieces?: number;
  /** each piece's solid shape, in the piece's frame (default: its slab of the box, or a rod piece) */
  colliders?: (i: number, lo: number, hi: number, centre: V3) => ColliderDef[];
  /** stiffness x this (a model that fills only part of its box: about that share as stiff) */
  stiffnessScale?: number;
}

/** A long thing in `pieces` pieces along its length, each joined to the next by an elastic joint
 *  as stiff as its material and section make it (E I / length, and G J / length for twisting), and
 *  drawn as one smooth skinned mesh that bends with them. The first piece is "body" (what it sits on
 *  and what was glued to it before keep working); the others "flex1", "flex2"... */
export function flexBuild(o: FlexOptions): { bodies: BodyDef[]; joints: JointDef[] } {
  const n = Math.max(2, Math.min(12, o.pieces ?? 6));
  const ax = o.axis, u = (ax + 1) % 3, v = (ax + 2) % 3; // (u, v: the two axes across)
  const len = o.max[ax] - o.min[ax];
  const s = len / n;
  const size = [o.max[0] - o.min[0], o.max[1] - o.min[1], o.max[2] - o.min[2]];
  const mid: V3 = [(o.min[0] + o.max[0]) / 2, (o.min[1] + o.max[1]) / 2, (o.min[2] + o.max[2]) / 2];
  const E = o.material.E * GPA * (o.stiffnessScale ?? 1), G = o.material.G * GPA * (o.stiffnessScale ?? 1);
  // second moments of area: bending about u (it bows along v) and about v; twisting
  let Iu: number, Iv: number, J: number, cu: number, cv: number;
  if (o.section.kind === 'rod') {
    const r = o.section.r;
    Iu = Iv = (Math.PI * r ** 4) / 4;
    J = (Math.PI * r ** 4) / 2;
    cu = cv = r;
  } else {
    const du = size[u], dv = size[v];
    Iu = (du * dv ** 3) / 12;
    Iv = (dv * du ** 3) / 12;
    const a = Math.max(du, dv), b = Math.min(du, dv);
    J = a * b ** 3 * (1 / 3) * (1 - 0.63 * (b / a));
    cu = du / 2;
    cv = dv / 2;
  }
  const unit = (i: number): V3 => [i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0];
  const centres: V3[] = [];
  for (let i = 0; i < n; i++) {
    const c: V3 = [...mid];
    c[ax] = o.min[ax] + s * (i + 0.5);
    centres.push(c);
  }
  // the skinned drawing: in the first piece's frame; bone i sits at piece i's origin. (Each triangle
  // with corners of its own, so where a joint snaps the drawing can come apart there.)
  const geo = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
  geo.translate(-centres[0][0], -centres[0][1], -centres[0][2]);
  const pos = geo.getAttribute('position');
  const skinIndex: number[] = [], skinWeight: number[] = [];
  for (let k = 0; k < pos.count; k++) {
    const t = (pos.getComponent(k, ax) + centres[0][ax] - o.min[ax]) / s - 0.5; // (in pieces from the first centre)
    const i0 = Math.max(0, Math.min(n - 1, Math.floor(t)));
    const i1 = Math.min(n - 1, i0 + 1);
    const f = i0 === i1 ? 0 : Math.max(0, Math.min(1, t - i0));
    skinIndex.push(i0, i1, 0, 0);
    skinWeight.push(1 - f, f, 0, 0);
  }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
  const bones: THREE.Bone[] = [];
  const inverses: THREE.Matrix4[] = [];
  for (let i = 0; i < n; i++) {
    const b = new THREE.Bone();
    b.name = `flex-bone-${i}`;
    bones.push(b);
    inverses.push(new THREE.Matrix4().makeTranslation(-(centres[i][0] - centres[0][0]), -(centres[i][1] - centres[0][1]), -(centres[i][2] - centres[0][2])));
  }
  const skinned = new THREE.SkinnedMesh(geo, mat(o.color, o.materialExtra));
  skinned.castShadow = skinned.receiveShadow = true;
  skinned.frustumCulled = false;
  skinned.bind(new THREE.Skeleton(bones, inverses), new THREE.Matrix4());
  skinned.raycast = () => {}; // (the pieces' pick boxes answer the mouse: something glued on the far end goes on that piece)
  skinned.userData.flex = true;
  /** joint i (between pieces i-1 and i) snapped: each triangle there goes wholly with the piece its
   *  middle is in, so the drawing parts where the thing broke */
  const tear = (i: number) => {
    const si = geo.getAttribute('skinIndex') as THREE.BufferAttribute, sw = geo.getAttribute('skinWeight') as THREE.BufferAttribute;
    const cut = o.min[ax] + s * i - centres[0][ax]; // (the joint's place, in the drawing's frame)
    let moved = 0;
    for (let t = 0; t * 3 < pos.count; t++) {
      const mid = (pos.getComponent(t * 3, ax) + pos.getComponent(t * 3 + 1, ax) + pos.getComponent(t * 3 + 2, ax)) / 3;
      const side = mid >= cut ? i : i - 1;
      for (let k = t * 3; k < t * 3 + 3; k++) {
        const a = si.getX(k), b = si.getY(k);
        if ((a === i - 1 && b === i) || (a === i && b === i - 1)) {
          si.setXY(k, side, side);
          sw.setXY(k, 1, 0);
          moved++;
        }
      }
    }
    si.needsUpdate = sw.needsUpdate = true;
    console.info(`[flex] torn at joint ${i}: ${moved} corners now go with one side`);
  };

  const bodies: BodyDef[] = [];
  const joints: JointDef[] = [];
  const halves: V3 = [size[0] / 2, size[1] / 2, size[2] / 2];
  halves[ax] = s / 2;
  for (let i = 0; i < n; i++) {
    const name = i === 0 ? 'body' : `flex${i}`;
    const lo = o.min[ax] + s * i, hi = lo + s;
    const cols = o.colliders?.(i, lo, hi, centres[i]) ?? (o.section.kind === 'rod'
      ? [{ shape: { kind: 'cylinder' as const, halfHeight: s / 2, radius: o.section.r }, rot: ax === 1 ? undefined : ax === 0 ? ([0, 0, -Math.SQRT1_2, Math.SQRT1_2] as [number, number, number, number]) : ([Math.SQRT1_2, 0, 0, Math.SQRT1_2] as [number, number, number, number]) }]
      : [{ shape: { kind: 'box' as const, hx: halves[0], hy: halves[1], hz: halves[2] } }]);
    const visual = group(bones[i], pickMesh(new THREE.BoxGeometry(halves[0] * 2, halves[1] * 2, halves[2] * 2)));
    if (i === 0) visual.add(skinned);
    bodies.push({ name, pos: centres[i], mass: o.mass / n, colliders: cols, visual });
    if (i > 0) {
      const anchor: V3 = [...centres[i]];
      anchor[ax] = lo;
      const yieldStress = o.material.yieldMPa * MPA, breakStress = o.material.breakMPa * MPA;
      // (brittle things snap at their strength; a metal strip folds and kinks but doesn't break from
      //  bending; other plastics tear only well past it)
      const metal = !o.material.brittle && o.material.E >= 50;
      joints.push({
        kind: 'ball', name: `bend${i}`, a: i === 1 ? 'body' : `flex${i - 1}`, b: name, anchor, axis: unit(ax),
        spring: {
          k: (E * Iu) / s, k2: (E * Iv) / s, kTwist: (G * J) / s, across: unit(u), zeta: Math.max(0.05, o.material.zeta * 3),
          bend: { s, cu, cv, E, yieldStress, breakStress: o.material.brittle ? breakStress : metal ? Infinity : breakStress * 2.5 },
          label: 'it', broke: () => tear(i),
        },
      });
    }
  }
  return { bodies, joints };
}

/** the box's long axis (the one it bends along) */
export const longest = (size: V3): 0 | 1 | 2 => (size[0] >= size[1] && size[0] >= size[2] ? 0 : size[1] >= size[2] ? 1 : 2);

// ------------------------------------------------------------------------------------------ coil spring

/** a coil spring's numbers, from its wire, size and material (cm, g, s) */
export function coilSpring(p: { wire: number; od: number; length: number; turns: number; material: string; type?: string }) {
  const m = ELASTIC[p.material] ?? ELASTIC.springSteel;
  const d = p.wire / 10, OD = p.od / 10, n = Math.max(0.5, p.turns);
  const D = Math.max(OD - d, d * 1.5); // (its mean diameter)
  const nt = n + 2; // (a closed end at each end: one dead coil)
  // (a compression spring shorter than its coils pressed together can't be made: it is made a
  //  quarter longer than that, and says so)
  const asked = p.length / 10, minL = p.type === 'extension' ? nt * d : nt * d * 1.25;
  const L0 = Math.max(asked, minL);
  const tooShort = asked < minL - 1e-9;
  const C = D / d;
  const wahl = (4 * C - 1) / (4 * C - 4) + 0.615 / C; // (the stress is higher on the inside of the coil)
  const k = (m.G * GPA * d ** 4) / (8 * D ** 3 * n); // g/s^2: force per cm
  const tauY = 0.56 * m.yieldMPa * MPA, tauB = 0.56 * m.breakMPa * MPA;
  const Fy = (tauY * Math.PI * d ** 3) / (8 * D * wahl), Fb = (tauB * Math.PI * d ** 3) / (8 * D * wahl);
  const extension = p.type === 'extension';
  const solid = nt * d;
  return {
    m, d, OD, D, L0, n, nt, k, solid, extension, tooShort,
    mass: ((Math.PI ** 2 * D * nt * d ** 2) / 4) * m.density,
    /** cm it can move before it takes a set (or snaps, brittle) */
    yieldAt: Fy / k,
    breakAt: m.brittle ? Fb / k : Math.max(L0 * 4, (Fb / k) * 3),
    /** N per mm, for people */
    rate: k / 1e5 / 10,
  };
}

/** A helix from y = 0 to y = h: closed (dead) end coils, the rest spread evenly. */
function helixGeometry(c: ReturnType<typeof coilSpring>, h: number) {
  const pts: THREE.Vector3[] = [];
  const steps = Math.min(600, Math.ceil(c.nt * 20));
  const r = c.D / 2, d = c.d;
  const activeH = Math.max(c.n * d * 1.02, h - d - 2 * d);
  for (let i = 0; i <= steps; i++) {
    const turns = (i / steps) * c.nt;
    let y: number;
    if (c.extension) y = d / 2 + (turns / c.nt) * (h - d); // (an extension spring: coils side by side, stretched evenly)
    else if (turns < 1) y = d / 2 + turns * d;
    else if (turns > c.nt - 1) y = h - d / 2 - (c.nt - turns) * d;
    else y = d / 2 + d + ((turns - 1) / c.n) * activeH;
    const a = turns * 2 * Math.PI;
    pts.push(new THREE.Vector3(r * Math.cos(a), Math.min(h - d / 2, Math.max(d / 2, y)), r * Math.sin(a)));
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), steps, d / 2, 6, false);
}

export const coilSpringPart: PartType = {
  id: 'coil-spring',
  name: 'Coil spring',
  category: 'Motion',
  description: 'A coil spring: squeeze or stretch it and it pushes back, as stiff as its wire, size and material make it (k = G d^4 / 8 D^3 n). Glue things to its top end (click the top) and its bottom sits on what you put it on. Squeezed until its coils touch, it stops; pushed past what its wire can take it takes a set (comes back shorter), a 3D-printed one snaps. An extension spring pulls instead: its coils start closed. Its settings show its rate (N/mm) and how far it goes before taking a set.',
  swatch: '#b9c2cc',
  params: [
    { key: 'type', label: 'Kind', kind: 'select', options: [{ value: 'compression', label: 'Compression (pushes)' }, { value: 'extension', label: 'Extension (pulls)' }] },
    { key: 'wire', label: 'Wire thickness', kind: 'number', min: 0.1, max: 10, step: 0.05, unit: 'mm' },
    { key: 'od', label: 'Outside diameter', kind: 'number', min: 1, max: 100, step: 0.5, unit: 'mm' },
    { key: 'length', label: 'Free length', kind: 'number', min: 2, max: 500, step: 1, unit: 'mm' },
    { key: 'turns', label: 'Active coils', kind: 'number', min: 1, max: 60, step: 0.5 },
    { key: 'material', label: 'Material', kind: 'select', options: elasticOptions(['springSteel', 'stainless', 'phosphorBronze', 'brass', 'petg', 'pla', 'nylon', 'tpu']) },
    { key: 'color', label: 'Colour', kind: 'color' },
  ],
  defaults: { type: 'compression', wire: 1, od: 10, length: 30, turns: 8, material: 'springSteel', color: '#b9c2cc' },
  mountBody: 'base',
  build: (p) => {
    const c = coilSpring(p as any);
    const d = c.d, L0 = c.L0;
    const helix = mesh(helixGeometry(c, L0), p.color, 0, -d / 2, 0, { metalness: 0.75, roughness: 0.3 });
    let shownH = L0;
    const look = (st: { travel: number }) => {
      const h = Math.max(c.solid, L0 + st.travel);
      if (Math.abs(h - shownH) < L0 * 0.004) return;
      shownH = h;
      helix.geometry.dispose();
      helix.geometry = helixGeometry(c, h);
    };
    // (each end coil as a flat ring to stand on and to glue to)
    const end = (): ColliderDef => ({ shape: { kind: 'cylinder', halfHeight: d / 2, radius: c.OD / 2 } });
    return {
      bodies: [
        { name: 'base', pos: [0, d / 2, 0], mass: c.mass / 2, colliders: [end()], visual: group(helix, pickMesh(new THREE.CylinderGeometry(c.OD / 2, c.OD / 2, d, 16))) },
        { name: 'top', pos: [0, L0 - d / 2, 0], mass: c.mass / 2, colliders: [end()], visual: group(pickMesh(new THREE.CylinderGeometry(c.OD / 2, c.OD / 2, d, 16))) },
      ],
      joints: [{
        kind: 'prismatic', name: 'spring', a: 'base', b: 'top', anchor: [0, L0 - d / 2, 0], axis: [0, 1, 0],
        spring: {
          k: c.k, zeta: Math.max(0.03, c.m.zeta * 4), label: 'the spring', restLen: L0,
          ...(c.tooShort ? { info: [`made ${(L0 * 10).toFixed(1)} mm long: ${p.length} mm is shorter than its ${c.nt} coils of ${p.wire} mm wire pressed together`] } : {}),
          min: c.extension ? 0 : c.solid - L0, max: Math.max(L0 * 5, c.yieldAt * 3),
          yieldAt: c.yieldAt, breakAt: c.breakAt, look,
          // (an extension spring's coils press together: it pulls from the start (its initial
          //  tension), about a fifth of what takes it to its limit; prismatic `wind` = where it rests, cm)
          ...(c.extension ? { wind: -0.2 * c.yieldAt } : {}),
        },
      }],
    };
  },
};

// ------------------------------------------------------------------------------------------ mainspring

/** a spiral spring's numbers: torque per radian E b t^3 / 12 L, and how far it winds */
export function spiralSpring(p: { width: number; thick: number; length: number; material: string }) {
  const m = ELASTIC[p.material] ?? ELASTIC.springSteel;
  const b = p.width / 10, t = p.thick / 10, L = p.length;
  const k = (m.E * GPA * b * t ** 3) / (12 * L);
  const My = (m.yieldMPa * MPA * b * t ** 2) / 6; // (the bending moment it takes a set at)
  return { m, b, t, L, k, maxWind: My / k, maxTorque: My, mass: b * t * L * m.density };
}

/** the strip coiled between the arbor (r) and the barrel: wound up by `wound` rad, it gathers round
 *  the arbor; its outer end turns with the barrel (`turned`) */
function spiralGeometry(L: number, t: number, b: number, r: number, R: number, wound: number, turned: number) {
  const n0 = Math.max(1, L / (Math.PI * (r + R)));
  const n = Math.max(1, n0 + wound / (2 * Math.PI));
  const outer = Math.min(R, Math.max(r + n * t * 1.1, L / (Math.PI * n) - r));
  const steps = Math.min(1500, Math.ceil(n * 48));
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const a = f * n * 2 * Math.PI + turned * f;
    const rr = r + (outer - r) * f;
    const x = rr * Math.cos(a), z = rr * Math.sin(a);
    pos.push(x, 0, z, x, b, z);
    if (i < steps) {
      const k = i * 2;
      idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** a spur gear's outline for the barrel and the escape wheel (sharp teeth for an escape wheel) */
function wheelGeometry(teeth: number, m: number, t: number, escape = false) {
  const r = (m * teeth) / 2, ra = r + m, rf = Math.max(0.05, r - 1.25 * m);
  const s = new THREE.Shape();
  const pitch = (2 * Math.PI) / teeth;
  for (let k = 0; k < teeth; k++) {
    const a = k * pitch;
    const pts: [number, number][] = escape
      ? [[rf, a], [ra, a + pitch * 0.15], [rf, a + pitch * 0.35], [rf, a + pitch]]
      : [[rf, a - pitch * 0.27], [ra, a - pitch * 0.15], [ra, a + pitch * 0.15], [rf, a + pitch * 0.27], [rf, a + pitch / 2]];
    pts.forEach(([rr, ang], i) => {
      const x = rr * Math.cos(ang), y = rr * Math.sin(ang);
      if (k === 0 && i === 0) s.moveTo(x, y);
      else s.lineTo(x, y);
    });
  }
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: false, curveSegments: 8 });
  g.rotateX(-Math.PI / 2);
  g.translate(0, -t / 2, 0);
  g.computeVertexNormals();
  return g;
}

export const mainspringPart: PartType = {
  id: 'mainspring',
  name: 'Mainspring (barrel)',
  category: 'Motion',
  description: 'A clock\'s mainspring: a strip of spring steel coiled in a barrel, wound up to drive a clock or a wind-up toy. Its base sits on a plate; the barrel turns on it, pulled round by the spring (torque = E b t^3 / 12 L for each radian wound), and its gear drives the next wheel. While running: "Wind" buttons wind it (as a key does, the click holding it), "Let down" lets it go. Wound further than its strip can take, it slips (as a real one\'s bridle does). Its status shows the turns, the torque and the energy left.',
  swatch: '#c9a45a',
  params: [
    { key: 'width', label: 'Strip width', kind: 'number', min: 0.5, max: 30, step: 0.5, unit: 'mm' },
    { key: 'thick', label: 'Strip thickness', kind: 'number', min: 0.03, max: 2, step: 0.01, unit: 'mm' },
    { key: 'length', label: 'Strip length', kind: 'number', min: 2, max: 300, step: 1, unit: 'cm' },
    { key: 'R', label: 'Barrel radius', kind: 'number', min: 0.4, max: 10, step: 0.05, unit: 'cm' },
    { key: 'teeth', label: 'Barrel gear teeth (0: none)', kind: 'number', min: 0, max: 200, step: 1 },
    { key: 'module', label: 'Gear module (tooth size)', kind: 'number', min: 0.03, max: 0.6, step: 0.01, unit: 'cm' },
    { key: 'wound', label: 'Wound at the start', kind: 'number', min: 0, max: 30, step: 0.25, unit: 'turns' },
    { key: 'material', label: 'Material', kind: 'select', options: elasticOptions(['springSteel', 'stainless', 'phosphorBronze', 'brass', 'petg', 'pla', 'nylon']) },
  ],
  defaults: { width: 3, thick: 0.2, length: 30, R: 1.2, teeth: 48, module: 0.06, wound: 0, material: 'springSteel' },
  mountBody: 'base',
  build: (p) => {
    const sp = spiralSpring(p as any);
    const R = p.R, r = Math.max(0.12, R * 0.22), hb = 0.25, H = sp.b + 0.2;
    const teeth = Math.round(p.teeth), m = p.module;
    const rg = (m * teeth) / 2;
    // the spiral sits in the base's frame (it doesn't turn with the barrel as a whole: its outer end does)
    const spiral = mesh(spiralGeometry(sp.L, sp.t, sp.b, r, R * 0.96, p.wound * 2 * Math.PI, 0), '#3b3f45', 0, hb + 0.1, 0, { metalness: 0.8, roughness: 0.35, side: THREE.DoubleSide });
    let shown = [NaN, NaN];
    const look = (st: { travel: number; wind: number; turned: number }) => {
      const wound = st.wind - st.turned;
      if (Math.abs(wound - shown[0]) < 0.02 && Math.abs(st.turned - shown[1]) < 0.02) return;
      shown = [wound, st.turned];
      spiral.geometry.dispose();
      spiral.geometry = spiralGeometry(sp.L, sp.t, sp.b, r, R * 0.96, Math.max(0, wound), st.turned);
    };
    const barrelVis = group(
      mesh(new THREE.CylinderGeometry(R, R, 0.1, 40), '#c9a45a', 0, 0.05, 0, { metalness: 0.6, roughness: 0.35 }),
      mesh(new THREE.CylinderGeometry(R + 0.05, R + 0.05, H, 40, 1, true), '#c9a45a', 0, H / 2, 0, { metalness: 0.6, roughness: 0.35, side: THREE.DoubleSide }),
    );
    const mech: MechDef[] = [];
    if (teeth >= 6) {
      barrelVis.add(mesh(wheelGeometry(teeth, m, 0.25), '#d8b46a', 0, 0.125, 0, { metalness: 0.6, roughness: 0.35 }));
      mech.push({ kind: 'gear', body: 'barrel', at: [0, 0.125, 0], axis: [0, 1, 0], radius: rg, teeth, width: 0.25 });
    }
    return {
      bodies: [
        { name: 'base', pos: [0, 0, 0], mass: 8,
          colliders: [{ shape: { kind: 'cylinder', halfHeight: hb / 2, radius: Math.min(R, 0.9) }, pos: [0, hb / 2, 0] }, { shape: { kind: 'cylinder', halfHeight: H / 2, radius: r }, pos: [0, hb + H / 2, 0] }],
          visual: group(cylMesh(Math.min(R, 0.9), hb, '#4a4f57', 0, hb / 2, 0), cylMesh(r, H + 0.3, '#b9bec7', 0, hb + H / 2, 0, 16), spiral) },
        { name: 'barrel', pos: [0, hb, 0], mass: Math.max(1, Math.PI * R * R * 0.1 * 8.5 + 2 * Math.PI * R * H * 0.05 * 8.5) + sp.mass,
          // (its floor and gear only: the spring and arbor inside are drawn, not solid)
          colliders: [{ shape: { kind: 'cylinder', halfHeight: 0.125, radius: Math.max(R, teeth >= 6 ? rg - 1.25 * m : 0) }, pos: [0, 0.125, 0] }],
          visual: barrelVis },
      ],
      joints: [{
        kind: 'revolute', name: 'arbor', a: 'base', b: 'barrel', anchor: [0, hb, 0], axis: [0, 1, 0],
        spring: { k: sp.k, zeta: 0.15, windable: true, wind: p.wound * 2 * Math.PI, maxWind: sp.maxWind, label: 'the mainspring', look },
      }],
      mech,
    };
  },
};

// ------------------------------------------------------------------------------------------ escapement

/** a flat bar between two points in a plane at height y (x, z in the plane) */
function flatBar(x1: number, z1: number, x2: number, z2: number, w: number, color: string, y: number, h = 0.14) {
  const dx = x2 - x1, dz = z2 - z1;
  const b = boxMesh(Math.hypot(dx, dz), h, w, color, (x1 + x2) / 2, y, (z1 + z2) / 2);
  b.rotation.y = Math.atan2(-dz, dx);
  return b;
}

/** An outline in the x-z plane made solid: `t` thick about y = `y` (its look). */
function slab(outline: P2[], t: number, y: number) {
  const sh = new THREE.Shape();
  outline.forEach(([x, z], i) => (i ? sh.lineTo(x, -z) : sh.moveTo(x, -z)));
  sh.closePath();
  const g = new THREE.ExtrudeGeometry(sh, { depth: t, bevelEnabled: false });
  g.rotateX(-Math.PI / 2); // (the shape's y becomes -z: back to +z)
  g.translate(0, y - t / 2, 0);
  g.computeVertexNormals();
  return g;
}
/** the same outline as a solid for the physics (a convex hull), and its volume */
function slabHull(outline: P2[], t: number, y: number, groups: number): ColliderDef {
  const pts: number[] = [];
  for (const yy of [y - t / 2, y + t / 2]) for (const [x, z] of outline) pts.push(x, yy, z);
  let area = 0;
  outline.forEach(([x1, z1], i) => {
    const [x2, z2] = outline[(i + 1) % outline.length];
    area += x1 * z2 - x2 * z1;
  });
  return { shape: { kind: 'hull', points: new Float32Array(pts), volume: Math.max(1e-5, (Math.abs(area) / 2) * t) }, friction: 0.1, groups };
}
// (the escape wheel and the anchor's pallets: the physics engine leaves them to each other,
//  escape2d.ts works out how they meet; both still touch everything else)
const TEETH_GROUP = (0x0002 << 16) | 0xfffe;
const PALLET_GROUP = (0x0001 << 16) | 0xfffd;

/** The escape wheel's look: its rim and spokes, and the teeth exactly as the physics has them. */
function escWheelVisual(g: EscGeom, tw: number) {
  const out = group();
  const brass = { metalness: 0.6, roughness: 0.35 };
  // the rim: a ring from just inside the teeth's roots
  const ring = new THREE.Shape();
  const n = 96;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    if (i) ring.lineTo(g.Rr * Math.sin(a), -g.Rr * Math.cos(a));
    else ring.moveTo(g.Rr * Math.sin(a), -g.Rr * Math.cos(a));
  }
  const inner = g.Rr * 0.78;
  const hole = new THREE.Path();
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    if (i) hole.lineTo(inner * Math.sin(a), -inner * Math.cos(a));
    else hole.moveTo(inner * Math.sin(a), -inner * Math.cos(a));
  }
  ring.holes.push(hole);
  const rg = new THREE.ExtrudeGeometry(ring, { depth: tw, bevelEnabled: false, curveSegments: 4 });
  rg.rotateX(-Math.PI / 2);
  rg.translate(0, -tw / 2, 0);
  rg.computeVertexNormals();
  out.add(mesh(rg, '#d8b46a', 0, 0, 0, brass));
  // four spokes and the hub
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 4;
    const b = boxMesh(inner * 2.02, tw * 0.9, Math.max(0.08, g.Rr * 0.08), '#d8b46a');
    b.rotation.y = a;
    out.add(b);
  }
  out.add(cylMesh(Math.max(0.12, g.Rr * 0.14), tw * 1.2, '#c9a45a', 0, 0, 0, 20));
  // the teeth
  const teeth = g.toothShapes.map((t) => slab(t, tw, 0));
  for (const t of teeth) out.add(mesh(t, '#d8b46a', 0, 0, 0, brass));
  return out;
}

/** The anchor as the physics has it: its two pallets (polished steel, their pointed tips the impulse
 *  faces, their sides the locking faces), each on an arm from the hub on the arbor. */
function escAnchorVisual(g: EscGeom, tp: number, dy: number, m: number) {
  const out = group();
  const steel = '#5b6470';
  for (const pal of g.pallets) {
    out.add(mesh(slab(pal, tp, dy), '#d5d8dc', 0, 0, 0, { metalness: 0.9, roughness: 0.2 }));
    // the arm: from the hub to the pallet's outer end (its back, away from the wheel)
    const x = (pal[2][0] + pal[3][0]) / 2, z = (pal[2][1] + pal[3][1]) / 2;
    out.add(flatBar(0, 0, x, z, Math.max(0.12, g.wp * 1.1), steel, dy, tp * 0.8));
  }
  out.add(cylMesh(Math.max(0.15, m * 2), tp * 1.4, steel, 0, dy, 0, 16));
  return out;
}

/** A balance's Swiss lever as the physics has it: two ruby pallet stones on arms from the hub, the
 *  lever's arm out to the fork with its two prongs (their tips sloped into the slot: the horns). */
function leverVisual(g: EscGeom, L: LeverGeom, tp: number, dy: number) {
  const out = group();
  const steel = '#5b6470', ruby = '#c2185b';
  for (const pal of g.pallets) {
    out.add(mesh(slab(pal, tp, dy), ruby, 0, 0, 0, { metalness: 0.1, roughness: 0.15 }));
    const x = (pal[2][0] + pal[3][0]) / 2, z = (pal[2][1] + pal[3][1]) / 2;
    out.add(flatBar(0, 0, x, z, Math.max(0.1, g.wp * 1.4), steel, dy, tp * 0.7));
  }
  out.add(mesh(slab(L.arm, tp * 0.8, dy), steel, 0, 0, 0, { metalness: 0.8, roughness: 0.3 }));
  for (const pr of L.prongs) out.add(mesh(slab(pr, tp * 0.8, dy), steel, 0, 0, 0, { metalness: 0.8, roughness: 0.3 }));
  out.add(cylMesh(Math.max(0.1, (L.arm[1][0] - L.arm[0][0]) * 1.2), tp * 1.4, steel, 0, dy, 0, 16)); // (its hub)
  return out;
}

export const escapementPart: PartType = {
  id: 'escapement',
  name: 'Escapement (clock)',
  category: 'Motion',
  description: 'What makes a clock tick: an escape wheel (a gear: mesh it with the last wheel of your train) and an anchor rocking with the pendulum, its two pallets dipping into the teeth of the wheel in turn. They are real shapes that touch: a tooth rests on the side of a pallet (locking the train while the pendulum swings), slides off its pointed tip as the pallet lifts out (pushing the pendulum on), and the wheel drops half a tooth onto the other pallet: tick. So the train turns at the pace of the pendulum, not as fast as the spring can spin it. Put it on an upright face with the pendulum hanging down (turn it with R). With a balance wheel instead (it works any way up) it is a Swiss lever escapement, as in a watch: the pallets ride on a lever of their own, held on one of two banking pins between beats; each time the balance swings through its middle, the ruby impulse pin on its roller drops into the fork at the end of the lever, knocks it off its banking pin (unlocking the wheel), gets its push from the fork as the tooth slides off the pallet, and leaves the fork as the lever lands on the other banking pin, so the balance swings on free. A 24.8 cm pendulum swings once a second. Its status shows the beats per minute and the swing; without a wound spring the swing dies away and it stops. Swung too far, a pallet runs into the bottom of the teeth and the anchor bangs to a stop, as a real one does.',
  swatch: '#d8b46a',
  params: [
    { key: 'kind', label: 'Swings by', kind: 'select', options: [{ value: 'pendulum', label: 'Pendulum (needs to hang)' }, { value: 'balance', label: 'Balance wheel and hairspring' }] },
    { key: 'teeth', label: 'Escape wheel teeth', kind: 'number', min: 6, max: 120, step: 1 },
    { key: 'module', label: 'Gear module (tooth size)', kind: 'number', min: 0.03, max: 0.6, step: 0.01, unit: 'cm' },
    { key: 'L', label: 'Pendulum length', kind: 'number', min: 3, max: 120, step: 0.1, unit: 'cm' },
    { key: 'bob', label: 'Pendulum bob', kind: 'number', min: 2, max: 2000, step: 1, unit: 'g' },
    { key: 'period', label: 'Balance: swing time (there and back)', kind: 'number', min: 0.1, max: 4, step: 0.05, unit: 's' },
    { key: 'impulse', label: 'Push either side of the middle', kind: 'number', min: 0.5, max: 45, step: 0.5, unit: 'deg' },
    { key: 'start', label: 'Swing at the start', kind: 'number', min: 0, max: 170, step: 1, unit: 'deg' },
  ],
  defaults: { kind: 'pendulum', teeth: 30, module: 0.06, L: 24.8, bob: 60, period: 0.5, impulse: 3, start: 8 },
  mountBody: 'frame',
  build: (p) => {
    const teeth = Math.round(p.teeth), m = p.module;
    const rw = (m * teeth) / 2;
    const pend = p.kind !== 'balance';
    // the escape wheel and the pallets as real shapes (escape2d.ts): a pendulum's anchor (a deadbeat),
    // or a balance's Swiss lever (its own lever, fork and banking pins, and the balance's impulse pin)
    const geom = escGeometry(teeth, m, p.impulse, !pend);
    const lev = pend ? null : leverGeometry(geom, p.impulse);
    const zp = geom.arbor; // (the pallets' arbor, above the wheel)
    const tf = 0.3, yw = tf + 0.2, tw = 0.25, yo = yw + tw / 2 + 0.25;
    const dy = yw + tw / 2 - yo, tp = tw; // (pallets in the wheel's plane, as thick as it)
    const rbal = Math.max(0.6, rw * 1.1), zb = lev ? zp + lev.D : 0, yb = yo + 0.45; // (the balance)
    const frameVis = lev
      ? group(
          boxMesh(Math.max(2.4, rw * 2 + 1, rbal * 2 + 0.6), tf, zb + rbal + rw + 1.1, '#4a3b2a', 0, tf / 2, (zb + rbal - rw - 0.7) / 2),
          cylMesh(0.08, yo + 0.3, '#b9bec7', 0, (yo + 0.3) / 2, 0, 10),
          cylMesh(0.08, yo + 0.3, '#b9bec7', 0, (yo + 0.3) / 2, zp, 10),
          cylMesh(0.08, yb + 0.3, '#b9bec7', 0, (yb + 0.3) / 2, zb, 10),
          // the banking pins, either side of the lever's arm
          ...lev.banks.map((b) => cylMesh(lev.rbank, yw + tw - tf, '#c9a45a', b[0], (tf + yw + tw) / 2, zp + b[1], 12)),
        )
      : group(
          boxMesh(Math.max(2.4, rw * 2 + 1), tf, zp + rw + 1.2, '#4a3b2a', 0, tf / 2, (zp - rw) / 2 + 0.1),
          cylMesh(0.08, yo + 0.3, '#b9bec7', 0, (yo + 0.3) / 2, 0, 10),
          cylMesh(0.08, yo + 0.3, '#b9bec7', 0, (yo + 0.3) / 2, zp, 10),
        );
    const wheelVis = escWheelVisual(geom, tw);
    const bodies: BodyDef[] = [];
    let oscSpring: JointDef['spring'];
    if (pend) {
      const L = p.L, bob = p.bob, br = Math.min(3, Math.max(0.6, Math.cbrt(bob / 8.5) * 0.9));
      const rod = boxMesh(0.12, 0.08, L, '#b9bec7', 0, 0, -L / 2);
      // the anchor in the plane of the wheel (the arbor of the pendulum is a little in front of it)
      bodies.push({
        name: 'osc', pos: [0, yo, zp], mass: bob + 2,
        colliders: [
          { shape: { kind: 'cylinder', halfHeight: 0.3, radius: br }, pos: [0, 0, -L] },
          ...geom.pallets.map((pal) => slabHull(pal, tp, dy, PALLET_GROUP)),
        ],
        visual: group(rod, escAnchorVisual(geom, tp, dy, m), cylMesh(br, 0.6, '#c9a45a', 0, 0, -L, 32)),
      });
    } else {
      const lv = lev!;
      // the lever: pallets, arm and fork (its own arbor where a pendulum's anchor would be). Light
      // beside the balance, as a watch's is (about a fiftieth of its inertia: a heavier one lags its
      // pin and stops short of its banking pin); its inertia is about its mass x (Lt^2 + arbor^2) / 4.7
      const Ibal = (3 * rbal * rbal * rbal * rbal) / 2;
      const leverMass = Math.max(0.01, Ibal / 50 / ((lv.Lt * lv.Lt + zp * zp) / 4.7));
      bodies.push({
        name: 'lever', pos: [0, yo, zp], mass: leverMass,
        colliders: [lv.arm, ...lv.prongs, ...geom.pallets].map((o) => slabHull(o, tp * 0.8, dy, PALLET_GROUP)),
        visual: leverVisual(geom, lv, tp, dy),
      });
      // the balance: rim, crossing, hairspring; under it the roller with the ruby impulse pin, reaching
      // down into the lever's plane. The hairspring for the asked swing time: k = I (2 pi / T)^2, with
      // the inertia of its solid shape (a disc: I = m r^2 / 2; that's what the physics turns)
      const mb = 3 * rbal * rbal;
      const I = (mb * rbal * rbal) / 2;
      oscSpring = { k: I * ((2 * Math.PI) / Math.max(0.1, p.period)) ** 2, zeta: 0.004, label: 'the hairspring' };
      const pinLen = yb - (yw + tw / 2) + tp / 2;
      bodies.push({
        name: 'osc', pos: [0, yb, zb], mass: mb,
        colliders: [{ shape: { kind: 'cylinder', halfHeight: 0.08, radius: rbal } }],
        visual: group(
          mesh(new THREE.TorusGeometry(rbal, 0.07, 8, 40).rotateX(Math.PI / 2), '#c9a45a', 0, 0, 0, { metalness: 0.7, roughness: 0.3 }),
          boxMesh(rbal * 2, 0.06, 0.08, '#c9a45a'),
          mesh(spiralGeometry(4, 0.01, 0.06, 0.1, rbal * 0.5, 0, 0), '#3b3f45', 0, 0.06, 0, { side: THREE.DoubleSide }),
          cylMesh(0.05, 0.45, '#5b6470', 0, -0.2, 0, 10), // (its staff)
          cylMesh(lv.rr * 1.3, 0.05, '#b9bec7', 0, -0.3, 0, 24), // (the roller)
          cylMesh(lv.rp, pinLen, '#c2185b', 0, -pinLen / 2, -lv.rr, 10), // (the impulse pin)
        ),
      });
    }
    const esc: EscapementDef = {
      wheel: 'wheel', osc: 'osc', frame: 'frame', teeth, impulseDeg: p.impulse, startDeg: pend ? p.start : Math.max(p.start, 90),
      kind: pend ? 'pendulum' : 'balance', geom, ...(lev ? { lever: 'lever', leverGeom: lev } : {}),
    };
    return {
      bodies: [
        { name: 'frame', pos: [0, 0, 0], mass: 20,
          colliders: lev
            ? [{ shape: { kind: 'box', hx: Math.max(1.2, rw + 0.5, rbal + 0.3), hy: tf / 2, hz: (zb + rbal + rw + 1.1) / 2 }, pos: [0, tf / 2, (zb + rbal - rw - 0.7) / 2] }]
            : [{ shape: { kind: 'box', hx: Math.max(1.2, rw + 0.5), hy: tf / 2, hz: (zp + rw + 1.2) / 2 }, pos: [0, tf / 2, (zp - rw) / 2 + 0.1] }],
          visual: frameVis },
        { name: 'wheel', pos: [0, yw + tw / 2, 0], mass: Math.max(0.5, Math.PI * rw * rw * tw * 8.5 * 0.6),
          // (its rim up to the teeth's roots; the teeth meet the pallets in escape2d.ts, as the teeth of
          //  every gear here meet other gears in mechanics.ts, not in the physics engine)
          colliders: [{ shape: { kind: 'cylinder', halfHeight: tw / 2, radius: geom.Rr }, groups: TEETH_GROUP }],
          visual: wheelVis },
        ...bodies,
      ],
      joints: [
        // (the escape wheel: no motor of its own; the escapement holds it and lets it go)
        { kind: 'revolute', name: 'escape', a: 'frame', b: 'wheel', anchor: [0, yw, 0], axis: [0, 1, 0] },
        ...(pend
          // (the pendulum's arbor: frictionless, its suspension spring)
          ? [{ kind: 'revolute' as const, name: 'pallets', a: 'frame', b: 'osc', anchor: [0, yo, zp] as V3, axis: [0, 1, 0] as V3 }]
          // (the lever's arbor; the balance's, with its hairspring)
          : [
              { kind: 'revolute' as const, name: 'lever', a: 'frame', b: 'lever', anchor: [0, yo, zp] as V3, axis: [0, 1, 0] as V3 },
              { kind: 'revolute' as const, name: 'balance', a: 'frame', b: 'osc', anchor: [0, yb, zb] as V3, axis: [0, 1, 0] as V3, spring: oscSpring },
            ]),
      ],
      mech: [{ kind: 'gear', body: 'wheel', at: [0, 0, 0], axis: [0, 1, 0], radius: rw, teeth, width: tw }],
      escapement: esc,
    };
  },
};

export const ELASTIC_PARTS: PartType[] = [coilSpringPart, mainspringPart, escapementPart];
