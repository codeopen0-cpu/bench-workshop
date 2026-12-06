// Heat parts: a hot plate, a furnace, a tray or mould. And the list of materials the Water part and
// the pouring hand can be (built in, and any a library adds).
import * as THREE from 'three';
import { boxMesh, cylMesh, group, mesh } from './geo';
import type { ColliderDef, PartType } from './types';
import { libraryMaterials, MIXTURES, SUBSTANCES, type Mixture, type Reaction, type Substance } from '../materials';

/** what the Water part can be made of (libraries add to this list: lib/store.ts) */
export const materialChoices: { value: string; label: string; color: string; lib?: string }[] = [
  ...SUBSTANCES.map((s) => ({ value: s.id, label: `${s.label}: ${s.note ?? ''}`.replace(/: $/, ''), color: s.powderColor ?? s.color })),
  ...MIXTURES.map((m) => ({ value: m.id, label: `${m.label}: ${m.note ?? ''}`.replace(/: $/, ''), color: m.solidColor ?? m.color })),
];

/** a library's materials into the app (checked already: lib/format.ts materialsProblem) */
export function addLibraryMaterials(libId: string, m: { substances?: any[]; mixtures?: any[]; reactions?: any[] }) {
  removeLibraryMaterials(libId);
  const subs = (m.substances ?? []).map((x: any) => ({ color: '#9a9a9a', ...x })) as Substance[];
  const mixes = (m.mixtures ?? []).map((x: any) => ({ color: '#9a9a9a', ...x })) as Mixture[];
  const reactions = (m.reactions ?? []) as Reaction[];
  libraryMaterials.set(libId, { subs, mixes, reactions });
  for (const x of [...subs, ...mixes])
    materialChoices.push({ value: x.id, label: `${x.label}${x.note ? `: ${x.note}` : ''} (${libId})`, color: (x as any).powderColor ?? (x as any).solidColor ?? x.color, lib: libId });
  console.info(`[materials] ${libId}: ${subs.length} substances, ${mixes.length} mixtures${reactions.length ? `, ${reactions.length} reactions` : ''} added (${[...subs, ...mixes, ...reactions].map((x) => x.id).join(', ')})`);
}
export function removeLibraryMaterials(libId: string) {
  if (!libraryMaterials.delete(libId)) return;
  for (let i = materialChoices.length - 1; i >= 0; i--) if (materialChoices[i].lib === libId) materialChoices.splice(i, 1);
}

/** a ring of flat boxes round the y axis (a round wall water can't slip through) */
function ring(R: number, t: number, y0: number, y1: number, n: number, friction?: number): ColliderDef[] {
  const out: ColliderDef[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, r = R - t / 2;
    out.push({
      shape: { kind: 'box', hx: R * Math.tan(Math.PI / n) + t * 0.3, hy: (y1 - y0) / 2, hz: t / 2 },
      pos: [r * Math.sin(a), (y0 + y1) / 2, r * Math.cos(a)], rot: [0, Math.sin(a / 2), 0, Math.cos(a / 2)], friction,
    });
  }
  return out;
}

export function HEAT_PARTS(MATERIALS: Record<string, { label: string; density: number }>, materialOptions: { value: string; label: string }[]): PartType[] {
  const hotplate: PartType = {
    id: 'hotplate',
    name: 'Hot plate',
    category: 'Heat',
    description: 'An electric hot plate: a cast-iron plate on a steel case, with a thermostat. Stand a pot, a cup or a crucible on it. It heats up at its power (a 1000 W plate takes minutes to reach 300 C, unless it starts hot) and holds its setting. What stands on it warms through where they touch; water in a pot boils at 100 C.',
    swatch: '#3b3e44',
    params: [
      { key: 'set', label: 'Thermostat', kind: 'number', min: 30, max: 500, step: 5, unit: 'C' },
      { key: 'power', label: 'Power', kind: 'number', min: 100, max: 3000, step: 50, unit: 'W' },
      { key: 'hot', label: 'Starts hot (heated before the run)', kind: 'bool' },
      { key: 'dia', label: 'Plate diameter', kind: 'number', min: 8, max: 30, step: 0.5, unit: 'cm' },
    ],
    defaults: { set: 250, power: 1000, hot: true, dia: 15 },
    build: (p) => {
      const D = p.dia, W = D + 3, H = 6, tp = 1.2;
      const plate = cylMesh(D / 2, tp, '#2a2b2e', 0, H / 2 + tp / 2, 0, 48);
      plate.userData.heatGlow = true;
      const look = group(boxMesh(W, H, W, '#c9ccd1'), plate, boxMesh(2.2, 1.2, 0.6, '#1d1e20', 0, -H / 2 + 1.8, W / 2 + 0.3), cylMesh(0.6, 0.5, '#d33', W / 2 - 1.5, -H / 2 + 1.8, W / 2 + 0.25, 16));
      (look.children[3] as THREE.Mesh).rotation.x = Math.PI / 2;
      return {
        bodies: [{
          name: 'body', pos: [0, H / 2, 0], mass: 2200,
          colliders: [{ shape: { kind: 'box', hx: W / 2, hy: H / 2, hz: W / 2 } }, { shape: { kind: 'cylinder', halfHeight: tp / 2, radius: D / 2 }, pos: [0, H / 2 + tp / 2, 0], friction: 0.6 }],
          visual: look,
        }],
        joints: [],
        heater: { kind: 'plate', body: 'body', power: p.power, set: p.set, preheated: !!p.hot },
      };
    },
  };

  const furnace: PartType = {
    id: 'furnace',
    name: 'Furnace (crucible furnace)',
    category: 'Heat',
    description: 'A small electric crucible furnace: a thick fire-brick lining round a round chamber, open at the top. Put a crucible in it (a Cup made of clay-graphite) with metal in it. Its glowing lining heats what is inside by radiation, up to 1600 C: enough for aluminium (660), brass (about 950), copper (1085), even sand with soda ash into glass. Glue it to a servo horn to tip it and pour.',
    swatch: '#6b3a2a',
    params: [
      { key: 'set', label: 'Thermostat', kind: 'number', min: 100, max: 1600, step: 10, unit: 'C' },
      { key: 'power', label: 'Power', kind: 'number', min: 500, max: 10000, step: 100, unit: 'W' },
      { key: 'hot', label: 'Starts hot (heated before the run)', kind: 'bool' },
      { key: 'r', label: 'Chamber radius', kind: 'number', min: 3, max: 20, step: 0.5, unit: 'cm' },
      { key: 'depth', label: 'Chamber depth', kind: 'number', min: 4, max: 40, step: 0.5, unit: 'cm' },
    ],
    defaults: { set: 1150, power: 3000, hot: true, r: 6, depth: 14 },
    build: (p) => {
      const r = p.r, wall = 4, R = r + wall, floor = 3, H = floor + p.depth;
      const colliders: ColliderDef[] = [{ shape: { kind: 'cylinder', halfHeight: floor / 2, radius: R }, pos: [0, -H / 2 + floor / 2, 0] }, ...ring(R, wall, -H / 2 + floor - 0.01, H / 2, 24)];
      const shell = mesh(new THREE.LatheGeometry([[0.001, 0], [R, 0], [R, H], [r, H], [r, floor], [0.001, floor]].map(([x, y]) => new THREE.Vector2(x, y - H / 2)), 48), '#4a4f57', 0, 0, 0, { side: THREE.DoubleSide, metalness: 0.4 });
      // (the lining: the chamber's floor and wall, just inside the shell; it glows at its temperature)
      const lining = mesh(new THREE.LatheGeometry([[0.001, floor + 0.02], [r - 0.02, floor + 0.02], [r - 0.02, H - 0.02]].map(([x, y]) => new THREE.Vector2(x, y - H / 2)), 48), '#7a5c48', 0, 0, 0, { side: THREE.DoubleSide, roughness: 0.95 });
      lining.userData.heatGlow = true;
      lining.castShadow = false;
      const look = group(shell, lining);
      const vol = Math.PI * (R * R - r * r) * p.depth + Math.PI * R * R * floor;
      return {
        bodies: [{ name: 'body', pos: [0, H / 2, 0], mass: vol * 0.9, colliders, visual: look }],
        joints: [],
        heater: { kind: 'furnace', body: 'body', power: p.power, set: p.set, preheated: !!p.hot, ua: 0.3 + 0.002 * R * H, chamber: { r, y0: -H / 2 + floor, y1: H / 2 } },
      };
    },
  };

  const tray: PartType = {
    id: 'tray',
    name: 'Tray or mould',
    category: 'Heat',
    description: 'An open box: a floor and four walls. A baking tray, an ice tray, or an ingot mould: pour molten metal in it and wait, and once it has frozen right through it is a solid piece you can tip out and pick up. Steel moulds take the heat out fast; a ceramic one slowly.',
    swatch: '#7d8590',
    params: [
      { key: 'w', label: 'Width (outside)', kind: 'number', min: 1, max: 60, step: 0.1, unit: 'cm' },
      { key: 'd', label: 'Depth (outside)', kind: 'number', min: 1, max: 60, step: 0.1, unit: 'cm' },
      { key: 'h', label: 'Height', kind: 'number', min: 0.5, max: 30, step: 0.1, unit: 'cm' },
      { key: 't', label: 'Wall', kind: 'number', min: 0.1, max: 3, step: 0.05, unit: 'cm' },
      { key: 'material', label: 'Material', kind: 'select', options: materialOptions },
      { key: 'color', label: 'Colour', kind: 'color' },
    ],
    defaults: { w: 10, d: 4, h: 3, t: 0.5, material: 'steel', color: '#7d8590' },
    build: (p) => {
      const W = p.w, D = p.d, H = p.h, t = Math.min(p.t, W * 0.3, D * 0.3, H * 0.6);
      const colliders: ColliderDef[] = [
        { shape: { kind: 'box', hx: W / 2, hy: t / 2, hz: D / 2 }, pos: [0, -H / 2 + t / 2, 0] },
        { shape: { kind: 'box', hx: t / 2, hy: H / 2, hz: D / 2 }, pos: [-W / 2 + t / 2, 0, 0] },
        { shape: { kind: 'box', hx: t / 2, hy: H / 2, hz: D / 2 }, pos: [W / 2 - t / 2, 0, 0] },
        { shape: { kind: 'box', hx: W / 2, hy: H / 2, hz: t / 2 }, pos: [0, 0, -D / 2 + t / 2] },
        { shape: { kind: 'box', hx: W / 2, hy: H / 2, hz: t / 2 }, pos: [0, 0, D / 2 - t / 2] },
      ];
      const look = group(...colliders.map((c) => {
        const s = c.shape as { hx: number; hy: number; hz: number };
        return boxMesh(s.hx * 2, s.hy * 2, s.hz * 2, p.color, ...(c.pos as [number, number, number]));
      }));
      let vol = 0;
      for (const c of colliders) { const s = c.shape as { hx: number; hy: number; hz: number }; vol += 8 * s.hx * s.hy * s.hz; }
      return { bodies: [{ name: 'body', pos: [0, H / 2, 0], mass: vol * (MATERIALS[p.material]?.density ?? 7.85), colliders, visual: look }], joints: [] };
    },
  };

  const igniter: PartType = {
    id: 'igniter',
    name: 'Igniter (hot wire)',
    category: 'Heat',
    description: 'An electric igniter, like the ones that light model rockets: a hot wire on a little ceramic plug. When it fires its tip glows and sets alight what burns within its reach (black powder). Fire it with its Fire button in the run panel, with 2.5 V or more across its + and - pins (a battery and a push button, or a pin of a board through a transistor), or set it to fire by itself some seconds into the run. Glue it in the breech of a cannon, its tip in the powder.',
    swatch: '#c8743a',
    params: [
      { key: 'delay', label: 'Fires by itself after (0: only when fired)', kind: 'number', min: 0, max: 120, step: 0.5, unit: 's' },
      { key: 'reach', label: 'Reach of its tip', kind: 'number', min: 0.5, max: 5, step: 0.1, unit: 'cm' },
    ],
    defaults: { delay: 0, reach: 1.5 },
    build: (p) => {
      const plug = cylMesh(0.3, 1.2, '#e4ddd0', 0, 0.6, 0, 20);
      const coil = mesh(new THREE.TorusGeometry(0.13, 0.035, 8, 16), '#8a8f96', 0, 1.33, 0, { metalness: 0.6 });
      coil.userData.tip = true;
      const leadA = boxMesh(0.04, 0.22, 0.04, '#b0b4b8', 0.1, 1.22, 0), leadB = boxMesh(0.04, 0.22, 0.04, '#b0b4b8', -0.1, 1.22, 0);
      const wireA = boxMesh(0.05, 0.3, 0.05, '#d33', 0.15, -0.05, 0), wireB = boxMesh(0.05, 0.3, 0.05, '#222', -0.15, -0.05, 0);
      return {
        bodies: [{
          name: 'body', pos: [0, 0, 0], mass: 1.5,
          colliders: [{ shape: { kind: 'cylinder', halfHeight: 0.6, radius: 0.3 }, pos: [0, 0.6, 0] }],
          visual: group(plug, coil, leadA, leadB, wireA, wireB),
        }],
        joints: [],
        pins: [
          { id: '+', label: '+ (fire: 2.5 V or more)', body: 'body', pos: [0.15, -0.2, 0], kind: 'in' },
          { id: '-', label: '- (ground)', body: 'body', pos: [-0.15, -0.2, 0], kind: 'gnd' },
        ],
        igniter: { body: 'body', tip: [0, 1.33, 0], r: p.reach, delay: p.delay },
        heatAs: 'ceramic',
      };
    },
  };

  return [hotplate, furnace, tray, igniter];
}
