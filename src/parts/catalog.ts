// The built-in parts bin. Every part's origin is the middle of the face it sits on, and its +Y
// points away from whatever it is placed on, so placing = "put this face on that surface".
import * as THREE from 'three';
import { ELECTRONICS } from './electronics';
import { POWER } from './power';
import { boxMesh, cylMesh, group, mesh } from './geo';
import { servoCaseLook, servoHornLook, servoLeadLook } from './servoLook';
import type { BodyDef, PartBuild, PartType, Q4, V3 } from './types';
import { ELASTIC, FROM_BLOCK, flexBuild, longest } from './elastic';
import { MAGNETS } from './magnets';
import { HEAT_PARTS, materialChoices } from './heat';

const MATERIALS: Record<string, { label: string; density: number }> = {
  plastic: { label: 'Plastic / PLA (1.24 g/cm3)', density: 1.24 },
  wood: { label: 'Wood / plywood (0.6)', density: 0.6 },
  aluminium: { label: 'Aluminium (2.7)', density: 2.7 },
  steel: { label: 'Steel (7.85)', density: 7.85 },
  foam: { label: 'Foam (0.05)', density: 0.05 },
  cardboard: { label: 'Cardboard (0.7)', density: 0.7 },
  acrylic: { label: 'Acrylic, clear (1.18)', density: 1.18 },
  graphite: { label: 'Clay-graphite (crucibles, 1.8)', density: 1.8 },
  ceramic: { label: 'Ceramic / fire brick (2.3)', density: 2.3 },
  glass: { label: 'Borosilicate glass (2.23)', density: 2.23 },
};
/** clear acrylic or glass: see-through, and slippery (polished) */
function clearIf<T extends THREE.Object3D>(o: T, material: string): T {
  if (material !== 'acrylic' && material !== 'glass') return o;
  o.traverse((m) => {
    const mm = (m as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (!mm || !(m as THREE.Mesh).isMesh) return;
    mm.transparent = true;
    mm.opacity = 0.28;
    mm.roughness = 0.05;
    mm.depthWrite = false;
    (m as THREE.Mesh).castShadow = false;
  });
  return o;
}
const frictionOf = (material: string) => (material === 'acrylic' ? 0.2 : undefined);
const materialOptions = Object.entries(MATERIALS).map(([value, m]) => ({ value, label: m.label }));

const ROT_Y_TO_Z: Q4 = [Math.SQRT1_2, 0, 0, Math.SQRT1_2]; // +90 deg about X: the body's Y axis becomes Z

const boxVolume = (w: number, h: number, d: number) => w * h * d;

/** steel: magnets pull it (every piece, by its steel's volume) */
function steely(build: PartBuild, material: string): PartBuild {
  if (material === 'steel') for (const b of build.bodies) b.iron = b.mass / MATERIALS.steel.density;
  return build;
}

/** "Bends": rigid (as always), as its own material, or as a springy one (parts/elastic.ts) */
const bendParam = {
  key: 'flex', label: 'Bends (elastic)', kind: 'select' as const,
  options: [
    { value: 'rigid', label: 'No: rigid' },
    { value: 'bends', label: 'Yes, as its material' },
    ...['springSteel', 'petg', 'nylon', 'tpu', 'rubber', 'foam'].map((v) => ({ value: v, label: `Yes, like ${ELASTIC[v].label.toLowerCase()}` })),
  ],
};
const bendingOf = (p: Record<string, any>) => (!p.flex || p.flex === 'rigid' ? null : ELASTIC[p.flex === 'bends' ? FROM_BLOCK[p.material] ?? 'pla' : p.flex] ?? null);

/** a block (or plate) that bends along its longest side */
function bendyBlock(p: Record<string, any>): PartBuild {
  const size: V3 = [p.w, p.h, p.d];
  const ax = longest(size);
  const n = 6, segs = [1, 1, 1];
  segs[ax] = n * 4;
  const geo = new THREE.BoxGeometry(p.w, p.h, p.d, segs[0], segs[1], segs[2]);
  geo.translate(0, p.h / 2, 0);
  return flexBuild({
    geometry: geo, color: p.color, min: [-p.w / 2, 0, -p.d / 2], max: [p.w / 2, p.h, p.d / 2], axis: ax,
    mass: boxVolume(p.w, p.h, p.d) * MATERIALS[p.material].density, material: bendingOf(p)!, section: { kind: 'box' }, pieces: n,
  });
}

// ---------------------------------------------------------------------------------------- structure

const block: PartType = {
  id: 'block',
  name: 'Block',
  category: 'Structure',
  description: 'A solid block. Glue things onto it, or use it as a body, a base or a weight. "Bends" makes it elastic: it bends along its longest side and springs back, as stiff as its material and shape make it (a ruler, a leaf spring, a diving board); bent too far it stays bent, or snaps if brittle.',
  swatch: '#c98a4b',
  params: [
    { key: 'w', label: 'Width', kind: 'number', min: 0.2, max: 200, step: 0.1, unit: 'cm' },
    { key: 'h', label: 'Height', kind: 'number', min: 0.1, max: 200, step: 0.1, unit: 'cm' },
    { key: 'd', label: 'Depth', kind: 'number', min: 0.2, max: 200, step: 0.1, unit: 'cm' },
    { key: 'material', label: 'Material', kind: 'select', options: materialOptions },
    bendParam,
    { key: 'color', label: 'Colour', kind: 'color' },
  ],
  defaults: { w: 6, h: 3, d: 4, material: 'wood', flex: 'rigid', color: '#c98a4b' },
  build: (p) => steely(bendingOf(p) ? bendyBlock(p) : {
    bodies: [
      {
        name: 'body',
        pos: [0, p.h / 2, 0],
        mass: boxVolume(p.w, p.h, p.d) * MATERIALS[p.material].density,
        colliders: [{ shape: { kind: 'box', hx: p.w / 2, hy: p.h / 2, hz: p.d / 2 }, friction: frictionOf(p.material), frictionMin: p.material === 'acrylic' || undefined }],
        visual: clearIf(boxMesh(p.w, p.h, p.d, p.color), p.material),
      },
    ],
    joints: [],
  }, p.material),
};

const plate: PartType = {
  ...block,
  id: 'plate',
  name: 'Plate',
  description: 'A flat sheet (a chassis, a deck, a bracket). Same as a block, just thin. "Bends" makes it springy: a thin strip bends easily across its flat side and hardly at all on edge, as a real one does.',
  swatch: '#8fa3b8',
  defaults: { w: 12, h: 0.3, d: 9, material: 'plastic', flex: 'rigid', color: '#8fa3b8' },
};

const rod: PartType = {
  id: 'rod',
  name: 'Rod',
  category: 'Structure',
  description: 'A round rod or post, standing up from where it is placed. "Bends" makes it elastic: a wire, a whip, a flexible antenna.',
  swatch: '#b0b6c2',
  params: [
    { key: 'r', label: 'Radius', kind: 'number', min: 0.05, max: 50, step: 0.05, unit: 'cm' },
    { key: 'len', label: 'Length', kind: 'number', min: 0.2, max: 300, step: 0.1, unit: 'cm' },
    { key: 'material', label: 'Material', kind: 'select', options: materialOptions },
    bendParam,
    { key: 'color', label: 'Colour', kind: 'color' },
  ],
  defaults: { r: 0.4, len: 8, material: 'aluminium', flex: 'rigid', color: '#b0b6c2' },
  build: (p) => steely(bendingOf(p) ? flexBuild({
    geometry: new THREE.CylinderGeometry(p.r, p.r, p.len, 24, 24).translate(0, p.len / 2, 0), color: p.color,
    min: [-p.r, 0, -p.r], max: [p.r, p.len, p.r], axis: 1, mass: Math.PI * p.r * p.r * p.len * MATERIALS[p.material].density,
    material: bendingOf(p)!, section: { kind: 'rod', r: p.r }, pieces: 6,
  }) : {
    bodies: [
      {
        name: 'body',
        pos: [0, p.len / 2, 0],
        mass: Math.PI * p.r * p.r * p.len * MATERIALS[p.material].density,
        colliders: [{ shape: { kind: 'cylinder', halfHeight: p.len / 2, radius: p.r } }],
        visual: cylMesh(p.r, p.len, p.color),
      },
    ],
    joints: [],
  }, p.material),
};

const ball: PartType = {
  id: 'ball',
  name: 'Ball',
  category: 'Structure',
  description: 'A ball: to roll, to throw at your robot, or as a test load.',
  swatch: '#e05d5d',
  params: [
    { key: 'r', label: 'Radius', kind: 'number', min: 0.1, max: 50, step: 0.1, unit: 'cm' },
    { key: 'material', label: 'Material', kind: 'select', options: materialOptions },
    { key: 'color', label: 'Colour', kind: 'color' },
  ],
  defaults: { r: 2, material: 'plastic', color: '#e05d5d' },
  build: (p) => steely({
    bodies: [
      {
        name: 'body',
        pos: [0, p.r, 0],
        mass: (4 / 3) * Math.PI * p.r ** 3 * MATERIALS[p.material].density,
        // (rolling resistance by what it's made of: a steel ball rolls furthest, a foam one stops soon)
        colliders: [{ shape: { kind: 'ball', radius: p.r }, restitution: 0.4, roll: ({ steel: 0.0015, aluminium: 0.0015, plastic: 0.003, wood: 0.003, cardboard: 0.01, foam: 0.04 } as Record<string, number>)[p.material] ?? 0.003 }],
        visual: mesh(new THREE.SphereGeometry(p.r, 32, 20), p.color),
      },
    ],
    joints: [],
  }, p.material),
};

const cup: PartType = {
  id: 'cup',
  name: 'Cup',
  category: 'Structure',
  description: 'An open cup: a floor and a round wall, hollow inside, to hold water (a Water part placed on its floor, or poured from the hand while running) or small things. Water sloshes in it and weighs on it; a full cup is top-heavy.',
  swatch: '#e02828',
  params: [
    { key: 'dia', label: 'Diameter (outside)', kind: 'number', min: 1, max: 60, step: 0.1, unit: 'cm' },
    { key: 'h', label: 'Height', kind: 'number', min: 1, max: 60, step: 0.1, unit: 'cm' },
    { key: 't', label: 'Wall', kind: 'number', min: 0.1, max: 3, step: 0.05, unit: 'cm' },
    { key: 'material', label: 'Material', kind: 'select', options: materialOptions },
    { key: 'color', label: 'Colour', kind: 'color' },
  ],
  defaults: { dia: 7, h: 8, t: 0.25, material: 'plastic', color: '#e02828' },
  build: (p) => {
    const R = p.dia / 2, H = p.h, t = Math.min(p.t, R * 0.4, H * 0.4);
    // the wall: 20 flat pieces round it (a little overlapped, so no gap lets a drop through)
    const n = 20;
    const fr = frictionOf(p.material) ?? 0.4;
    // the floor: three flat squares turned 30 deg apart (a 12-sided plate reaching under the wall),
    // a hair above the bottom so the cup stands on its rim, as a real one does. (A round floor touched
    // the table through the engine's rough contact for cylinders: after a jolt it carried the whole
    // cup from the wrong place and a cup on a steep plate stuck fast instead of sliding.)
    const lift = Math.min(0.05, t * 0.2);
    const s = R - t * 0.6;
    const colliders: import('./types').ColliderDef[] = [0, 1, 2].map((k) => {
      const a = (k * Math.PI) / 6;
      return { shape: { kind: 'box' as const, hx: s, hy: t / 2 - lift / 2, hz: s }, pos: [0, -H / 2 + t / 2 + lift / 2, 0] as [number, number, number], rot: [0, Math.sin(a / 2), 0, Math.cos(a / 2)] as [number, number, number, number], friction: fr };
    });
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const r = R - t / 2;
      colliders.push({
        // (the wall goes right down: it is what the cup stands on, as a real cup stands on its rim)
        shape: { kind: 'box', hx: R * Math.tan(Math.PI / n) + t * 0.3, hy: H / 2, hz: t / 2 },
        pos: [r * Math.sin(a), 0, r * Math.cos(a)],
        rot: [0, Math.sin(a / 2), 0, Math.cos(a / 2)],
        friction: fr,
      });
    }
    const pts = [[0.001, 0], [R, 0], [R, H], [R - t, H], [R - t, t], [0.001, t]].map(([x, y]) => new THREE.Vector2(x, y - H / 2));
    const look = mesh(new THREE.LatheGeometry(pts, 48), p.color, 0, 0, 0, { side: THREE.DoubleSide });
    const vol = Math.PI * R * R * t + 2 * Math.PI * (R - t / 2) * t * (H - t);
    return steely({
      bodies: [{ name: 'body', pos: [0, H / 2, 0], mass: vol * MATERIALS[p.material].density, colliders, visual: clearIf(look, p.material) }],
      joints: [],
    }, p.material);
  },
};

const chamber: PartType = {
  id: 'chamber',
  name: 'Sealed chamber (clear box)',
  category: 'Structure',
  description: 'A clear box with a lid: put things in it (a Water part of dry ice, iodine on a hot plate, two dishes of ammonia and hydrochloric acid) and watch the gases they give off. Shut, it keeps its gas in and the gauge on the front shows the pressure; latches hold the lid down until the gas pushes harder than they can take, then it pops. Lift the lid off by hand (grab it) to open it, and put it back to close it. Without latches (0) the lid only rests there, held down by its weight, and rattles like a pot lid.',
  swatch: '#9ec9e6',
  params: [
    { key: 'w', label: 'Width (inside)', kind: 'number', min: 4, max: 80, step: 0.5, unit: 'cm' },
    { key: 'h', label: 'Height (inside)', kind: 'number', min: 4, max: 80, step: 0.5, unit: 'cm' },
    { key: 'd', label: 'Depth (inside)', kind: 'number', min: 4, max: 80, step: 0.5, unit: 'cm' },
    { key: 't', label: 'Wall', kind: 'number', min: 0.3, max: 2, step: 0.05, unit: 'cm' },
    { key: 'material', label: 'Material', kind: 'select', options: materialOptions },
    { key: 'lid', label: 'Lid on', kind: 'bool' },
    { key: 'burst', label: 'Latches hold up to (over the air)', kind: 'number', min: 0, max: 1000, step: 5, unit: 'kPa' },
    { key: 'color', label: 'Colour', kind: 'color' },
  ],
  defaults: { w: 20, h: 16, d: 14, t: 0.5, material: 'acrylic', lid: true, burst: 40, color: '#cfe6f5' },
  build: (p) => {
    const w = p.w, h = p.h, d = p.d, t = Math.max(0.3, p.t);
    const H = h + t; // the box without its lid: floor and walls
    const dens = MATERIALS[p.material].density;
    const fr = frictionOf(p.material);
    const box = (hx: number, hy: number, hz: number, x: number, y: number, z: number) => ({ shape: { kind: 'box' as const, hx, hy, hz }, pos: [x, y, z] as [number, number, number], friction: fr });
    // (body frame: the box's middle, its floor's underside at -H/2)
    const yF = -H / 2 + t / 2, yW = -H / 2 + t + h / 2;
    const colliders = [
      box(w / 2 + t, t / 2, d / 2 + t, 0, yF, 0),
      box(t / 2, h / 2, d / 2 + t, -(w / 2 + t / 2), yW, 0), box(t / 2, h / 2, d / 2 + t, w / 2 + t / 2, yW, 0),
      box(w / 2, h / 2, t / 2, 0, yW, -(d / 2 + t / 2)), box(w / 2, h / 2, t / 2, 0, yW, d / 2 + t / 2),
    ];
    const look = new THREE.Group();
    for (const c of colliders) look.add(boxMesh(c.shape.hx * 2, c.shape.hy * 2, c.shape.hz * 2, p.color, ...c.pos));
    clearIf(look, p.material);
    // the edges, so the clear box can be seen
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w + 2 * t, H, d + 2 * t)), new THREE.LineBasicMaterial({ color: 0x9fb7c8, transparent: true, opacity: 0.6 }));
    look.add(edges);
    // the pressure gauge on the front: a dial, 0 to 3 atmospheres (the needle turns while it runs)
    const R = Math.min(1.6, h / 6, w / 6);
    const gauge = new THREE.Group();
    gauge.position.set(w / 2 - R - 0.6, yW + h / 2 - R - 0.6, d / 2 + t + 0.15);
    const face = mesh(new THREE.CylinderGeometry(R, R, 0.3, 32), '#f4f4ee');
    face.rotation.x = Math.PI / 2;
    const rim = mesh(new THREE.TorusGeometry(R, 0.18, 8, 32), '#5b6068');
    rim.position.z = 0.1;
    const ticks = new THREE.Group();
    for (let i = 0; i <= 6; i++) {
      const a = (-135 + i * 45) * (Math.PI / 180);
      const tk = boxMesh(0.08, R * 0.22, 0.05, i === 2 ? '#2a6b2a' : '#222', Math.sin(a) * R * 0.78, Math.cos(a) * R * 0.78, 0.17);
      tk.rotation.z = -a;
      ticks.add(tk);
    }
    const needle = new THREE.Group();
    needle.name = 'gaugeNeedle';
    const nm = boxMesh(0.1, R * 0.8, 0.05, '#c62828', 0, R * 0.38, 0);
    needle.add(nm);
    needle.position.z = 0.22;
    needle.rotation.z = (135 - 2 * 45) * (Math.PI / 180) * 1; // (1 atmosphere: no more than the air)
    gauge.add(face, rim, ticks, needle, cylMesh(0.15, 0.1, '#222', 0, 0, 0.25));
    (gauge.children[4] as THREE.Mesh).rotation.x = Math.PI / 2;
    look.add(gauge);
    const vol = 2 * ((w + 2 * t) * (d + 2 * t) * t / 2) + 2 * (t * h * (d + 2 * t)) + 2 * (w * h * t);
    const bodies: PartBuild['bodies'] = [{ name: 'body', pos: [0, H / 2, 0], mass: vol * dens, colliders, visual: look }];
    const seat: [number, number, number] = [0, H / 2 + t / 2 + 0.01, 0];
    if (p.lid) {
      const lw = w + 2 * t, ld = d + 2 * t;
      const lidLook = clearIf(group(boxMesh(lw, t, ld, p.color), boxMesh(Math.min(4, w / 3), 0.8, 1.2, '#5b6068', 0, t / 2 + 0.4, 0)), p.material);
      lidLook.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(lw, t, ld)), new THREE.LineBasicMaterial({ color: 0x9fb7c8, transparent: true, opacity: 0.6 })));
      // (and a lip underneath that sits just inside the walls, so it can't slide off)
      bodies.push({
        name: 'lid', pos: [0, H + t / 2 + 0.01, 0], mass: lw * ld * t * dens + 15,
        colliders: [box(lw / 2, t / 2, ld / 2, 0, 0, 0), box(w / 2 - 0.15, 0.25, d / 2 - 0.15, 0, -t / 2 - 0.25, 0), box(Math.min(4, w / 3) / 2, 0.4, 0.6, 0, t / 2 + 0.4, 0)],
        visual: lidLook,
      });
    }
    return steely({
      bodies, joints: [],
      chamber: { body: 'body', lid: p.lid ? 'lid' : undefined, seat, centre: [0, -H / 2 + t + h / 2, 0], half: [w / 2, h / 2, d / 2], burst: p.burst },
    }, p.material);
  },
};

const water: PartType = {
  id: 'water',
  name: 'Water (or any material)',
  category: 'Structure',
  description: 'Stuff put in before the run: water, oil, honey, mercury, a metal, sand, salt... Place it on the floor inside a cup, a tank, a tray or a crucible, sized to fit (round or square). At Run a liquid turns into drops that flow, slosh and weigh on whatever holds them; a powder into grains that heap; something solid at its temperature (copper at room temperature, ice below 0 C) into one solid piece. Set how hot it starts: water at -10 C is ice, copper at 1150 C is molten. While running, the Water menu lets the hand pour more.',
  swatch: '#2a7fd4',
  params: [
    { key: 'material', label: 'Material', kind: 'select', options: materialChoices },
    { key: 'temp', label: 'Starts at', kind: 'number', min: -200, max: 2500, step: 1, unit: 'C' },
    { key: 'form', label: 'Below its melting point', kind: 'select', options: [{ value: 'piece', label: 'One solid piece (an ingot, an ice cube)' }, { value: 'powder', label: 'A powder or grains (sand, filings)' }] },
    { key: 'shape', label: 'Shape', kind: 'select', options: [{ value: 'round', label: 'Round' }, { value: 'box', label: 'Square' }] },
    { key: 'w', label: 'Width (round: across)', kind: 'number', min: 0.5, max: 100, step: 0.1, unit: 'cm' },
    { key: 'h', label: 'Height', kind: 'number', min: 0.5, max: 100, step: 0.1, unit: 'cm' },
    { key: 'd', label: 'Depth (square)', kind: 'number', min: 0.5, max: 100, step: 0.1, unit: 'cm' },
  ],
  defaults: { material: 'water', temp: 20, form: 'piece', shape: 'round', w: 6, h: 4, d: 6 },
  build: (p) => {
    const round = p.shape !== 'box';
    const d = round ? p.w : p.d;
    const geo = round ? new THREE.CylinderGeometry(p.w / 2, p.w / 2, p.h, 40) : new THREE.BoxGeometry(p.w, p.h, d);
    const col = materialChoices.find((m) => m.value === p.material)?.color ?? '#2a7fd4';
    const look = mesh(geo, col, 0, 0, 0, { transparent: true, opacity: 0.5, roughness: 0.1, depthWrite: false });
    look.castShadow = false;
    const vol = round ? Math.PI * (p.w / 2) ** 2 * p.h : p.w * p.h * d;
    return {
      bodies: [{
        name: 'body', pos: [0, p.h / 2, 0], mass: vol,
        colliders: [{ shape: round ? { kind: 'cylinder', halfHeight: p.h / 2, radius: p.w / 2 } : { kind: 'box', hx: p.w / 2, hy: p.h / 2, hz: d / 2 } }],
        visual: look,
      }],
      joints: [],
      water: { round, w: p.w, h: p.h, d, material: p.material ?? 'water', temp: p.temp ?? 20, form: p.form === 'powder' ? 'powder' : 'piece' },
    };
  },
};

// ---------------------------------------------------------------------------------------- motion

const wheel: PartType = {
  id: 'wheel',
  name: 'Wheel',
  category: 'Motion',
  description: 'A rubber-tyred wheel. Put it on a motor hub or a servo horn: its axle lines up with the face you put it on.',
  swatch: '#30333a',
  params: [
    { key: 'r', label: 'Radius', kind: 'number', min: 0.5, max: 30, step: 0.1, unit: 'cm' },
    { key: 'width', label: 'Width', kind: 'number', min: 0.2, max: 10, step: 0.1, unit: 'cm' },
    { key: 'grip', label: 'Grip (friction)', kind: 'number', min: 0, max: 3, step: 0.05 },
  ],
  defaults: { r: 3.3, width: 2.6, grip: 1.2 },
  build: (p) => {
    const tyre = cylMesh(p.r, p.width, '#25272c', 0, 0, 0, 40);
    const hub = cylMesh(p.r * 0.45, p.width * 1.02, '#e8c547', 0, 0, 0, 24);
    const spoke = boxMesh(p.r * 1.5, p.width * 1.03, p.r * 0.18, '#e8c547');
    return {
      bodies: [
        {
          name: 'body',
          pos: [0, p.width / 2, 0],
          mass: 22 * (p.r / 3.3) ** 2 * (p.width / 2.6),
          // (a rubber tyre gives as it rolls: rolling resistance 0.012, as on a hard floor)
          colliders: [{ shape: { kind: 'cylinder', halfHeight: p.width / 2, radius: p.r }, friction: p.grip, roll: 0.012 }],
          visual: group(tyre, hub, spoke),
        },
      ],
      joints: [],
    };
  },
};

const caster: PartType = {
  id: 'caster',
  name: 'Ball caster',
  category: 'Motion',
  description: 'A slippery ball under a small holder: the third "wheel" of a two-wheeled robot.',
  swatch: '#9aa0aa',
  params: [{ key: 'r', label: 'Ball radius', kind: 'number', min: 0.3, max: 3, step: 0.05, unit: 'cm' }],
  defaults: { r: 0.8 },
  build: (p) => {
    const holderH = p.r * 1.2;
    return {
      bodies: [
        {
          name: 'body',
          pos: [0, 0, 0],
          mass: 12,
          colliders: [
            { shape: { kind: 'box', hx: p.r * 1.3, hy: holderH / 2, hz: p.r * 1.3 }, pos: [0, holderH / 2, 0] },
            // the ball sticks out on the far side (+Y): flip the caster onto the underside of a chassis
            { shape: { kind: 'ball', radius: p.r }, pos: [0, holderH + p.r * 0.6, 0], friction: 0.02, frictionMin: true, restitution: 0 }, // (it rolls in its holder: the bench's grip doesn't count)
          ],
          visual: group(
            boxMesh(p.r * 2.6, holderH, p.r * 2.6, '#6b717c', 0, holderH / 2, 0),
            mesh(new THREE.SphereGeometry(p.r, 24, 16), '#d9dde4', 0, holderH + p.r * 0.6, 0, { metalness: 0.8, roughness: 0.25 }),
          ),
        },
      ],
      joints: [],
    };
  },
};

interface ServoSpec {
  id: string;
  name: string;
  description: string;
  w: number; h: number; d: number; // case
  ear: number; earY: number; // mounting ears: length each side, height
  shaftX: number; // output shaft offset along X from the centre
  boss: number; // height of the round boss on top
  horn: number; // horn arm length
  mass: number;
  torque: number; // kg*cm
  speed: number; // rad/s
  volts: number;
  color: string;
  model: string; // on its sticker
  sticker: string;
  clear?: boolean; // see-through case
  metalSpline?: boolean;
}

function servoType(s: ServoSpec): PartType {
  return {
    id: s.id,
    name: s.name,
    category: 'Motion',
    description: s.description,
    swatch: s.color,
    params: [{ key: 'start', label: 'Horn angle at start', kind: 'number', min: -90, max: 90, step: 1, unit: 'deg' }],
    defaults: { start: 0 },
    mountBody: 'case',
    build: (p) => {
      const topY = s.h + s.boss;
      const hornT = Math.max(0.15, s.d * 0.12);
      const start = (p.start * Math.PI) / 180;
      const caseBody: BodyDef = {
        name: 'case',
        pos: [0, 0, 0],
        mass: s.mass * 0.92,
        colliders: [
          { shape: { kind: 'box', hx: s.w / 2, hy: s.h / 2, hz: s.d / 2 }, pos: [0, s.h / 2, 0] },
          { shape: { kind: 'box', hx: s.w / 2 + s.ear, hy: 0.12, hz: s.d / 2 }, pos: [0, s.earY, 0] },
        ],
        visual: servoCaseLook(s),
      };
      const hornBody: BodyDef = {
        name: 'horn',
        pos: [s.shaftX, topY + hornT / 2, 0],
        rot: [0, Math.sin(start / 2), 0, Math.cos(start / 2)],
        mass: s.mass * 0.08,
        colliders: [
          { shape: { kind: 'cylinder', halfHeight: hornT / 2, radius: s.d * 0.32 } },
          { shape: { kind: 'box', hx: s.horn / 2, hy: hornT / 2, hz: s.d * 0.18 }, pos: [s.horn / 2, 0, 0] },
        ],
        visual: servoHornLook(s, hornT),
      };
      // the three-wire lead (brown GND, red V+, orange signal) ends in a plug beside the case
      const plugX = -s.w / 2 - 0.55;
      caseBody.visual.add(servoLeadLook(s, plugX, 0.45));
      return {
        pins: [
          { id: 'GND', label: 'GND (brown)', body: 'case', pos: [plugX - 0.25, 0.45, -0.25], kind: 'gnd' },
          { id: 'V+', label: 'V+ (red)', body: 'case', pos: [plugX - 0.25, 0.45, 0], kind: 'vin', vmin: 4, vmax: s.volts > 5 ? 7.4 : 6.5 },
          { id: 'SIG', label: 'Signal (orange)', body: 'case', pos: [plugX - 0.25, 0.45, 0.25], kind: 'in' },
        ],
        bodies: [caseBody, hornBody],
        joints: [
          {
            kind: 'revolute',
            name: 'shaft',
            a: 'case',
            b: 'horn',
            anchor: [s.shaftX, topY, 0],
            axis: [0, 1, 0],
            actuator: {
              kind: 'servo',
              maxTorque: s.torque,
              speed: s.speed,
              minAngle: -Math.PI / 2,
              maxAngle: Math.PI / 2,
              ratedVolts: s.volts,
            },
          },
        ],
      };
    },
  };
}

const sg90 = servoType({
  id: 'servo-sg90',
  name: 'Servo SG90 (micro)',
  description: 'The common 9 g micro servo: 1.8 kg*cm at 4.8 V, 180 deg travel. Glue things to its horn to move them.',
  w: 2.3, h: 2.25, d: 1.22, ear: 0.45, earY: 1.6, shaftX: 0.55, boss: 0.4, horn: 1.6,
  mass: 9, torque: 1.8, speed: 10.5, volts: 4.8, color: '#3d6fd8',
  model: 'SG90', sticker: '#1d4fb8', clear: true,
});
const mg996 = servoType({
  id: 'servo-mg996r',
  name: 'Servo MG996R (standard)',
  description: 'A standard-size metal-gear servo: 10 kg*cm at 6 V, 55 g. For arms and legs that lift real weight.',
  w: 4.07, h: 3.78, d: 1.97, ear: 0.7, earY: 2.8, shaftX: 1.0, boss: 0.5, horn: 2.4,
  mass: 55, torque: 10, speed: 7.5, volts: 6, color: '#202226',
  model: 'MG996R', sticker: '#2c5fd1', metalSpline: true,
});

const ttMotor: PartType = {
  id: 'motor-tt',
  name: 'Gear motor (TT, 1:48)',
  description: 'The yellow hobby gear motor: about 200 rpm and 0.8 kg*cm at 6 V. Put a wheel on its hub.',
  category: 'Motion',
  swatch: '#e8c547',
  params: [],
  defaults: {},
  mountBody: 'case',
  build: () => {
    // 70 x 22 x 19 mm, the shaft 11 mm from the gearbox's end, 37 mm over both shafts
    const H = 2.2, D = 1.9, back = -2.7, front = 4.3, shaftX = -1.6;
    const hubLen = 0.9;
    return {
      pins: [ // the two solder tabs on the motor's end cap
        { id: 'M+', label: 'Motor +', body: 'case', pos: [front + 0.05, H / 2 + 0.45, 0], kind: 'motor' },
        { id: 'M-', label: 'Motor -', body: 'case', pos: [front + 0.05, H / 2 - 0.45, 0], kind: 'motor' },
      ],
      bodies: [
        {
          name: 'case',
          pos: [0, 0, 0],
          mass: 28,
          colliders: [{ shape: { kind: 'box', hx: (front - back) / 2, hy: H / 2, hz: D / 2 }, pos: [(front + back) / 2, H / 2, 0] }],
          visual: group(
            boxMesh(4.0, H, D, '#e8c547', back + 2.0, H / 2, 0),
            mesh(new THREE.CylinderGeometry(H * 0.42, H * 0.42, 3.0, 24), '#c7c9cc', front - 1.5, H / 2, 0, { metalness: 0.7, roughness: 0.3 }).rotateZ(Math.PI / 2),
            mesh(new THREE.CylinderGeometry(0.27, 0.27, hubLen, 12), '#f2f2f2', shaftX, H / 2, -D / 2 - hubLen / 2).rotateX(Math.PI / 2), // the shaft's other end
          ),
        },
        {
          name: 'hub',
          pos: [shaftX, H / 2, D / 2 + hubLen / 2],
          rot: ROT_Y_TO_Z,
          mass: 2,
          colliders: [{ shape: { kind: 'cylinder', halfHeight: hubLen / 2, radius: 0.45 } }],
          visual: group(cylMesh(0.45, hubLen, '#f2f2f2', 0, 0, 0, 6)),
        },
      ],
      joints: [
        {
          kind: 'revolute',
          name: 'shaft',
          a: 'case',
          b: 'hub',
          anchor: [shaftX, H / 2, D / 2],
          axis: [0, 0, 1],
          actuator: { kind: 'motor', maxTorque: 0.8, speed: 21, ratedVolts: 6 },
        },
      ],
    };
  },
};

// ---------------------------------------------------------------------------------------- power + boards (shapes only for now)

const protoBoard: PartType = {
  id: 'board-proto',
  name: 'Circuit board (blank)',
  category: 'Boards',
  description: 'A plain board of any size, standing in for electronics you will add later.',
  swatch: '#2f7d4f',
  params: [
    { key: 'w', label: 'Width', kind: 'number', min: 1, max: 50, step: 0.1, unit: 'cm' },
    { key: 'd', label: 'Depth', kind: 'number', min: 1, max: 50, step: 0.1, unit: 'cm' },
    { key: 'color', label: 'Colour', kind: 'color' },
  ],
  defaults: { w: 5, d: 7, color: '#2f7d4f' },
  build: (p) => ({
    bodies: [
      {
        name: 'body',
        pos: [0, 0.08, 0],
        mass: p.w * p.d * 0.16 * 1.85 + 5,
        colliders: [{ shape: { kind: 'box', hx: p.w / 2, hy: 0.08, hz: p.d / 2 } }],
        visual: boxMesh(p.w, 0.16, p.d, p.color),
      },
    ],
    joints: [],
  }),
};

export const PARTS: PartType[] = [block, plate, rod, ball, cup, chamber, water, ...HEAT_PARTS(MATERIALS, materialOptions), ...MAGNETS, wheel, caster, sg90, mg996, ttMotor, ...POWER, protoBoard, ...ELECTRONICS];
export const PART_BY_ID = new Map(PARTS.map((p) => [p.id, p]));
/** Add part types made elsewhere (the example kit, imported boards); a type already there is replaced. */
export function registerParts(types: PartType[]) {
  for (const t of types) {
    const i = PARTS.findIndex((p) => p.id === t.id);
    if (i >= 0) PARTS[i] = t;
    else PARTS.push(t);
    PART_BY_ID.set(t.id, t);
  }
}
export function unregisterParts(ids: string[]) {
  for (const id of ids) {
    const i = PARTS.findIndex((p) => p.id === id);
    if (i >= 0) PARTS.splice(i, 1);
    PART_BY_ID.delete(id);
  }
}
export const CATEGORIES = ['Structure', 'Heat', 'Magnets', 'Motion', 'Power', 'Boards', 'Electronics', 'Modules', 'Sensors', 'Courses', 'My boards'];
