// Permanent magnets (the physics: ../magnets.ts). Each one's strength comes from its size and grade:
// its moment is remanence x volume / mu0, and its pull onto a thick steel plate is the field at its
// face (the plate doubling it, as a mirror image would) squared, x the face's area / (2 mu0). An N42
// 9.5 x 3.2 mm disc works out at 14.4 N; K&J Magnetics lists 14.7 N for that one.
import * as THREE from 'three';
import { boxMesh, cylMesh, group, mesh } from './geo';
import type { MagnetDef, PartType, V3 } from './types';

const MU0 = 4e-7 * Math.PI;
/** remanence, T */
const GRADES: Record<string, { label: string; br: number; density: number }> = {
  N35: { label: 'Neodymium N35', br: 1.18, density: 7.5 },
  N42: { label: 'Neodymium N42', br: 1.3, density: 7.5 },
  N52: { label: 'Neodymium N52', br: 1.44, density: 7.5 },
  ferrite: { label: 'Ferrite (ceramic)', br: 0.39, density: 4.9 },
};
const gradeParam = { key: 'grade', label: 'Grade', kind: 'select' as const, options: Object.entries(GRADES).map(([value, g]) => ({ value, label: `${g.label} (${g.br} T)` })) };
const northParam = { key: 'north', label: 'North pole', kind: 'select' as const, options: [{ value: 'out', label: 'Away from where it sits' }, { value: 'in', label: 'Toward where it sits' }] };

/** a magnet magnetised through `t` (cm), with a face of `area` (cm^2) */
export function magnetOf(grade: string, area: number, t: number, at: V3, axis: V3): MagnetDef {
  const br = GRADES[grade]?.br ?? 1.3;
  const R = Math.sqrt(area / Math.PI); // (a round face of the same area)
  const B = (br * t) / Math.sqrt(t * t + R * R); // at the face, on a plate
  const pull = (B * B * area * 1e-4) / (2 * MU0);
  return { at, axis, moment: (br * area * t * 1e-6) / MU0, pull: Math.round(pull * 100) / 100, reach: (R + t) / 2 };
}

const nickel = { metalness: 0.85, roughness: 0.3 };

const disc: PartType = {
  id: 'magnet-disc',
  name: 'Disc magnet',
  category: 'Magnets',
  description: 'A neodymium (or ferrite) disc magnet, magnetised through its thickness. Magnets pull or push each other (north to south pulls, like to like pushes) and turn to line up; they pick up steel (steel blocks, plates, rods, balls, and library parts marked steel). Its pull comes from its size and grade: an N42 10 x 3 mm disc holds about 15 N on a thick steel plate, much less on a paper clip or across a gap. The red face is its north pole.',
  swatch: '#c9ccd2',
  params: [
    { key: 'dia', label: 'Diameter', kind: 'number', min: 0.2, max: 10, step: 0.1, unit: 'cm' },
    { key: 't', label: 'Thickness', kind: 'number', min: 0.05, max: 5, step: 0.05, unit: 'cm' },
    gradeParam,
    northParam,
  ],
  defaults: { dia: 1, t: 0.3, grade: 'N42', north: 'out' },
  build: (p) => {
    const r = p.dia / 2, up = p.north !== 'in' ? 1 : -1;
    const g = GRADES[p.grade] ?? GRADES.N42;
    const look = g.br < 1 ? '#3a3b3f' : '#c9ccd2';
    return {
      bodies: [{
        name: 'body',
        pos: [0, p.t / 2, 0],
        mass: Math.PI * r * r * p.t * g.density,
        colliders: [{ shape: { kind: 'cylinder', halfHeight: p.t / 2, radius: r }, friction: 0.4 }],
        magnet: magnetOf(p.grade, Math.PI * r * r, p.t, [0, 0, 0], [0, up, 0]),
        visual: group(
          mesh(new THREE.CylinderGeometry(r, r, p.t, 40), look, 0, 0, 0, nickel),
          // (its north face, in red)
          cylMesh(r * 0.55, 0.004, '#d0393b', 0, (up * p.t) / 2, 0, 32),
        ),
      }],
      joints: [],
    };
  },
};

const blockMagnet: PartType = {
  id: 'magnet-block',
  name: 'Block magnet',
  category: 'Magnets',
  description: 'A neodymium (or ferrite) block magnet, magnetised through its thickness (the side standing up from where it sits). An N42 20 x 10 x 5 mm block holds about 38 N on a thick steel plate. The red face is its north pole.',
  swatch: '#b9bdc4',
  params: [
    { key: 'w', label: 'Width', kind: 'number', min: 0.2, max: 15, step: 0.1, unit: 'cm' },
    { key: 'd', label: 'Depth', kind: 'number', min: 0.2, max: 15, step: 0.1, unit: 'cm' },
    { key: 't', label: 'Thickness', kind: 'number', min: 0.05, max: 10, step: 0.05, unit: 'cm' },
    gradeParam,
    northParam,
  ],
  defaults: { w: 2, d: 1, t: 0.5, grade: 'N42', north: 'out' },
  build: (p) => {
    const up = p.north !== 'in' ? 1 : -1;
    const g = GRADES[p.grade] ?? GRADES.N42;
    const look = g.br < 1 ? '#3a3b3f' : '#b9bdc4';
    const face = boxMesh(p.w * 0.6, 0.004, p.d * 0.6, '#d0393b', 0, (up * p.t) / 2, 0);
    return {
      bodies: [{
        name: 'body',
        pos: [0, p.t / 2, 0],
        mass: p.w * p.d * p.t * g.density,
        colliders: [{ shape: { kind: 'box', hx: p.w / 2, hy: p.t / 2, hz: p.d / 2 }, friction: 0.4 }],
        magnet: magnetOf(p.grade, p.w * p.d, p.t, [0, 0, 0], [0, up, 0]),
        visual: group(mesh(new THREE.BoxGeometry(p.w, p.t, p.d), look, 0, 0, 0, nickel), face),
      }],
      joints: [],
    };
  },
};

const bar: PartType = {
  id: 'magnet-bar',
  name: 'Bar magnet',
  category: 'Magnets',
  description: 'The school bar magnet: ferrite, magnetised along its length, its north end red and its south end blue. Weaker than neodymium for its size (a 6 cm one holds about 8 N on steel), and its poles are at its ends.',
  swatch: '#d0393b',
  params: [
    { key: 'len', label: 'Length', kind: 'number', min: 1, max: 30, step: 0.5, unit: 'cm' },
    { key: 'w', label: 'Width', kind: 'number', min: 0.2, max: 5, step: 0.1, unit: 'cm' },
    { key: 'h', label: 'Height', kind: 'number', min: 0.2, max: 5, step: 0.1, unit: 'cm' },
    gradeParam,
  ],
  defaults: { len: 6, w: 1.5, h: 0.8, grade: 'ferrite' },
  build: (p) => {
    const g = GRADES[p.grade] ?? GRADES.ferrite;
    return {
      bodies: [{
        name: 'body',
        pos: [0, p.h / 2, 0],
        mass: p.len * p.w * p.h * g.density,
        colliders: [{ shape: { kind: 'box', hx: p.len / 2, hy: p.h / 2, hz: p.w / 2 }, friction: 0.5 }],
        // (north along +X: the red end)
        magnet: magnetOf(p.grade, p.w * p.h, p.len, [0, 0, 0], [1, 0, 0]),
        visual: group(
          boxMesh(p.len / 2, p.h, p.w, '#d0393b', p.len / 4, 0, 0),
          boxMesh(p.len / 2, p.h, p.w, '#2f62c9', -p.len / 4, 0, 0),
        ),
      }],
      joints: [],
    };
  },
};

export const MAGNETS: PartType[] = [disc, blockMagnet, bar];
