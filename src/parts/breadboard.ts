// The solderless breadboard: holes 0.1 inch apart, joined inside in strips. Each column's five holes
// a-e are one strip and f-j another (the channel down the middle keeps them apart, for a chip to sit
// across); each power rail along the sides is one long strip. Every hole is a pin, so a wire's plug
// goes into any of them; and a part put on the board with its legs (or header pins) over holes is
// joined to those holes, as when it is pushed in.
import * as THREE from 'three';
import type { PartType, PinDef, V3 } from './types';
import type { PartView } from '../views';

const P = 0.254; // 0.1 inch
const TOP = 0.85; // the board's height, cm
const ROWS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
/** each row's place across the board (in pitches): a-e, then the channel (3 pitches), then f-j */
const ROW_Z = [-5.5, -4.5, -3.5, -2.5, -1.5, 1.5, 2.5, 3.5, 4.5, 5.5];
/** the rails: [id prefix, place across (pitches), label] */
const RAILS: [string, number, string][] = [
  ['T+', -9.5, 'top + rail'], ['T-', -8.5, 'top - rail'], ['B-', 8.5, 'bottom - rail'], ['B+', 9.5, 'bottom + rail'],
];

interface Size { cols: number; rails: boolean; w: number; d: number; label: string }
const SIZES: Record<string, Size> = {
  mini: { cols: 17, rails: false, w: 4.6, d: 3.5, label: 'Mini (170 holes)' },
  half: { cols: 30, rails: true, w: 8.25, d: 5.5, label: 'Half size (400 holes)' },
  full: { cols: 63, rails: true, w: 16.5, d: 5.5, label: 'Full size (830 holes)' },
};
const sizeOf = (p: Record<string, any>) => SIZES[p.size] ?? SIZES.half;

/** every hole: its pin id, where it is on the top (x, z), and the strip it is in */
export function breadboardHoles(p: Record<string, any>) {
  const s = sizeOf(p);
  const out: { id: string; label: string; x: number; z: number; strip: string }[] = [];
  const x0 = -((s.cols - 1) * P) / 2;
  for (let c = 0; c < s.cols; c++)
    for (let r = 0; r < 10; r++)
      out.push({ id: `${ROWS[r]}${c + 1}`, label: `hole ${ROWS[r]}${c + 1}`, x: x0 + c * P, z: ROW_Z[r] * P, strip: `${c + 1}${r < 5 ? 'a-e' : 'f-j'}` });
  if (s.rails) {
    // (rail holes come in fives, with a gap after each: over the same columns as the rows)
    let n = 0;
    for (let c = 0; c < s.cols - 1; c++) {
      if (c % 6 === 5) continue;
      n++;
      for (const [pre, z, label] of RAILS) out.push({ id: `${pre}${n}`, label: `${label} ${n}`, x: x0 + (c + 0.5) * P, z: z * P, strip: pre });
    }
  }
  return out;
}

/** the holes joined inside the board: each strip's holes, as pairs to its first */
function stripShorts(holes: ReturnType<typeof breadboardHoles>): [string, string][] {
  const first = new Map<string, string>();
  const out: [string, string][] = [];
  for (const h of holes) {
    const f = first.get(h.strip);
    if (f === undefined) first.set(h.strip, h.id);
    else out.push([f, h.id]);
  }
  return out;
}

/** the board's top, drawn: holes, the channel, the rails' red and blue lines, row letters and column numbers */
function topTexture(p: Record<string, any>, holes: ReturnType<typeof breadboardHoles>) {
  const s = sizeOf(p);
  const k = 100; // px per cm
  const cv = document.createElement('canvas');
  cv.width = Math.round(s.w * k);
  cv.height = Math.round(s.d * k);
  const g = cv.getContext('2d');
  const tex = new THREE.CanvasTexture(cv);
  if (!g) return tex;
  const X = (x: number) => (x + s.w / 2) * k, Z = (z: number) => (z + s.d / 2) * k;
  g.fillStyle = '#f1f0ea';
  g.fillRect(0, 0, cv.width, cv.height);
  // the channel down the middle
  g.fillStyle = '#d9d8d1';
  g.fillRect(0, Z(-0.6 * P), cv.width, 1.2 * P * k);
  if (s.rails) {
    // red beside the + rails, blue beside the - rails
    g.lineWidth = 3;
    for (const [pre, zc] of [['T+', -10.2], ['T-', -7.8], ['B-', 7.8], ['B+', 10.2]] as [string, number][]) {
      g.strokeStyle = pre.endsWith('+') ? '#d33a32' : '#2f6fd1';
      g.beginPath();
      g.moveTo(X(-s.w / 2 + 0.3), Z(zc * P));
      g.lineTo(X(s.w / 2 - 0.3), Z(zc * P));
      g.stroke();
    }
  }
  g.fillStyle = '#3a3b3e';
  const hs = 0.09 * k;
  for (const h of holes) g.fillRect(X(h.x) - hs / 2, Z(h.z) - hs / 2, hs, hs);
  // labels: row letters at both ends, every fifth column's number
  g.fillStyle = '#6b6c70';
  g.font = `${Math.round(0.16 * k)}px sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const x0 = -((s.cols - 1) * P) / 2;
  for (let r = 0; r < 10; r++) {
    g.fillText(ROWS[r], X(x0 - 0.55 * P * 1.4), Z(ROW_Z[r] * P));
    g.fillText(ROWS[r], X(-x0 + 0.55 * P * 1.4), Z(ROW_Z[r] * P));
  }
  for (let c = 0; c < s.cols; c++)
    if (c === 0 || (c + 1) % 5 === 0) {
      g.fillText(String(c + 1), X(x0 + c * P), Z(-6.7 * P));
      g.fillText(String(c + 1), X(x0 + c * P), Z(6.7 * P));
    }
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export const breadboard: PartType = {
  id: 'breadboard',
  name: 'Breadboard',
  category: 'Electronics',
  description: 'A solderless breadboard. Each column\'s holes a-e are joined, and f-j (a chip sits across the middle channel); the rails along the sides are each joined end to end (+ and - for power). Plug wires into any hole, and put parts on it with their legs over holes: those legs are joined to the holes they sit in.',
  swatch: '#f1f0ea',
  params: [{ key: 'size', label: 'Size', kind: 'select', options: Object.entries(SIZES).map(([value, s]) => ({ value, label: s.label })) }],
  defaults: { size: 'half' },
  build: (p) => {
    const s = sizeOf(p);
    const holes = breadboardHoles(p);
    const side = new THREE.MeshStandardMaterial({ color: '#e8e7df', roughness: 0.7 });
    const top = new THREE.MeshStandardMaterial({ map: topTexture(p, holes), roughness: 0.75 });
    const box = new THREE.Mesh(new THREE.BoxGeometry(s.w, TOP, s.d), [side, side, top, side, side, side]);
    box.position.y = TOP / 2;
    box.castShadow = true;
    box.receiveShadow = true;
    const pins: PinDef[] = holes.map((h) => ({ id: h.id, label: h.label, body: 'body', pos: [h.x, TOP, h.z] as V3, kind: 'port' }));
    return {
      bodies: [{
        name: 'body', pos: [0, 0, 0], mass: s.w * s.d * 0.4,
        colliders: [{ shape: { kind: 'box', hx: s.w / 2, hy: TOP / 2, hz: s.d / 2 }, pos: [0, TOP / 2, 0] }],
        visual: box,
      }],
      joints: [],
      pins,
      shorts: stripShorts(holes),
    };
  },
};

/** how far (cm, across the board) a leg may be from a hole's middle and still be in it */
const IN_HOLE = 0.09;
/** Parts' pins sitting in a breadboard's holes: a leg's end on the board's top, or a header pin
 *  above it (a module pushed in), within IN_HOLE of a hole. Pairs of pin keys ("uid/pin"). */
export function breadboardContacts(views: Iterable<PartView>): [string, string][] {
  const all = [...views];
  const boards = all.filter((v) => v.inst.type === 'breadboard');
  if (!boards.length) return [];
  const out: [string, string][] = [];
  const inv = new THREE.Matrix4(), p = new THREE.Vector3();
  for (const b of boards) {
    const body = b.bodies.get('body');
    if (!body) continue;
    body.updateWorldMatrix(true, false);
    inv.copy(body.matrixWorld).invert();
    const s = sizeOf(b.inst.params);
    const holes = new Map<string, string>();
    for (const h of b.build.pins ?? []) holes.set(`${Math.round(h.pos[0] / (P / 2))},${Math.round(h.pos[2] / (P / 2))}`, h.id);
    for (const v of all) {
      if (v === b) continue;
      for (const d of v.build.pins ?? []) {
        const ob = v.bodies.get(d.body);
        if (!ob) continue;
        ob.updateWorldMatrix(true, false);
        p.set(...d.pos).applyMatrix4(ob.matrixWorld).applyMatrix4(inv);
        if (p.y < TOP - 0.3 || p.y > TOP + 0.9 || Math.abs(p.x) > s.w / 2 || Math.abs(p.z) > s.d / 2) continue;
        // (the nearest hole, on the half-pitch lattice the holes sit on)
        const kx = Math.round(p.x / (P / 2)), kz = Math.round(p.z / (P / 2));
        const id = holes.get(`${kx},${kz}`);
        if (!id) continue;
        if (Math.hypot(p.x - (kx * P) / 2, p.z - (kz * P) / 2) > IN_HOLE) continue;
        out.push([`${b.inst.uid}/${id}`, `${v.inst.uid}/${d.id}`]);
      }
    }
  }
  return out;
}

/** Where to put a part on a breadboard so its pins land in holes: the placing point moved by the
 *  least that puts its first pin over a hole. `pins`: the part's pins, world positions as they would
 *  be with the part at `at`. Returns the moved point (world), or null if it has no pins to fit. */
export function snapToHoles(board: PartView, at: THREE.Vector3, pins: THREE.Vector3[]): THREE.Vector3 | null {
  const body = board.bodies.get('body');
  if (!body || !pins.length) return null;
  body.updateWorldMatrix(true, false);
  const inv = body.matrixWorld.clone().invert();
  const holes = (board.build.pins ?? []).map((h) => new THREE.Vector2(h.pos[0], h.pos[2]));
  // (the pin nearest the part's middle decides: for a two-legged part, either leg)
  const local = pins.map((q) => q.clone().applyMatrix4(inv));
  const mid = at.clone().applyMatrix4(inv);
  local.sort((a, b) => Math.hypot(a.x - mid.x, a.z - mid.z) - Math.hypot(b.x - mid.x, b.z - mid.z));
  const lead = local[0];
  let best: THREE.Vector2 | null = null, bd = Infinity;
  for (const h of holes) {
    const d = Math.hypot(h.x - lead.x, h.y - lead.z);
    if (d < bd) { bd = d; best = h; }
  }
  if (!best || bd > 0.6) return null;
  const shift = new THREE.Vector3(best.x - lead.x, 0, best.y - lead.z);
  return mid.add(shift).applyMatrix4(body.matrixWorld);
}
