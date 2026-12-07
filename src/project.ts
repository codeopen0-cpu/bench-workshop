// A project: the parts on the bench, what each is glued to, and where. This is what gets saved.
import { PART_BY_ID } from './parts/catalog';
import type { Q4, V3 } from './parts/types';

export interface PartInst {
  uid: string;
  type: string;
  name: string;
  params: Record<string, any>;
  /** Glued to this body of another part (null = loose on the bench). pos/rot are then in that body's frame. */
  parent: { uid: string; body: string } | null;
  pos: V3;
  rot: Q4;
  /** Fixed to the bench: doesn't fall or move (a stand, a wall, a test rig). */
  pinned?: boolean;
}

export interface PinRef {
  uid: string;
  pin: string;
}
export interface Wire {
  id: string;
  a: PinRef;
  b: PinRef;
  color: string;
  /** cable length, cm: it can slacken but never stretch; pulled tight it drags the part at its other end */
  length?: number;
  /** an end pulled off its pin: where its plug lies now (world, cm). `a`/`b` still name the pin it
   *  was on, so it can go back. */
  loose?: { a?: V3; b?: V3 };
  /** places along the cable where it is clipped (in order from a to b): on a part (in its mount
   *  body's frame) or, without `uid`, held in the air (world) */
  bends?: { uid?: string; p: V3 }[];
  /** a ready-made jumper (10, 20 or 30 cm): its length stays put when parts move, and the bench
   *  says when it is too short for where it goes */
  jumper?: number;
  /** wires joined side by side in a ribbon cable (the same id); they lie together */
  ribbon?: string;
}
/** the jumper lengths sold ready-made (cm) */
export const JUMPER_LENGTHS = [10, 20, 30];
/** both ends on their pins (so it carries current) */
export const plugged = (w: Wire) => !w.loose?.a && !w.loose?.b;
export interface Program {
  lang: 'js' | 'arduino' | 'python'; // JavaScript, simple Arduino C++ (translated to JavaScript), or MicroPython (RP2040 boards: the real MicroPython runs it)
  source: string;
  firmware?: string; // rp2040 boards: a .uf2 to run instead, base64
  firmwareName?: string;
}

export interface Project {
  format: 'bench-workshop';
  version: 1;
  name: string;
  parts: PartInst[];
  wires: Wire[];
  programs: Record<string, Program>; // by part uid
  boards?: any[]; // (unused: own boards are libraries now)
  /** the libraries its parts come from (written on save, so whoever opens it knows what to install) */
  libraries?: { id: string; name: string; version: string }[];
  /** the bench's Wi-Fi network, that boards with Wi-Fi join (default: "Workshop" / "bench1234") */
  wifi?: { ssid: string; pass: string };
  /** how bright the room is, 0 (dark) .. 1 (a lit room, the default): light sensors see it */
  room?: number;
  /** gravity as a share of Earth's (default 1): 0.165 the Moon, 0.1 floaty */
  gravity?: number;
  /** how strong the glue is (glue.ts GLUES): 'hot', 'super', 'strong' (the default), 'none' (never breaks) */
  glue?: string;
  /** belts between pulleys (part uids): they turn together, the same way, by their sizes */
  belts?: Belt[];
  /** rubber bands between two points on parts (elastic.ts): they pull, and snap past 8x their length */
  bands?: Band[];
  /** batteries drain this many times faster than real time (default 1): 60 = an hour a minute */
  batteryTime?: number;
  /** heat flows this many times faster than real (default 1): only how fast things warm and cool */
  heatTime?: number;
  /** when it was last changed (ISO): batteries lose charge on the shelf from then till it's opened */
  savedAt?: string;
}
export interface Band {
  id: string;
  /** each end: a point on a part's body, in that body's frame (cm) */
  a: { uid: string; body: string; at: V3 };
  b: { uid: string; body: string; at: V3 };
  /** unstretched, end to end, cm */
  rest: number;
  width: number; // mm
  thick: number; // mm
  color?: string;
  /** rubber (default), string, yarn or fishing (elastic.ts BAND_KINDS) */
  kind?: string;
}
export interface Belt {
  id: string;
  a: string;
  b: string;
  color?: string;
}

export const newProject = (name = 'Untitled'): Project => ({ format: 'bench-workshop', version: 1, name, parts: [], wires: [], programs: {}, boards: [] });

let counter = 0;
export function newUid(): string {
  counter++;
  return `p${Date.now().toString(36)}${counter.toString(36)}`;
}

export function uniqueName(project: Project, base: string): string {
  const used = new Set(project.parts.map((p) => p.name));
  for (let i = 1; ; i++) {
    const n = `${base} ${i}`;
    if (!used.has(n)) return n;
  }
}

/** Check a loaded file; returns the problems found (empty = fine). Unknown part types are dropped. */
export function validate(data: any): { project: Project | null; problems: string[] } {
  const problems: string[] = [];
  if (!data || data.format !== 'bench-workshop') return { project: null, problems: ['not a Bench Workshop project file'] };
  if (data.version !== 1) problems.push(`made by a newer version (format ${data.version}); some things may not load`);
  const parts: PartInst[] = [];
  const uids = new Set<string>();
  for (const p of data.parts ?? []) {
    const type = PART_BY_ID.get(p.type);
    if (!type) {
      problems.push(`unknown part type "${p.type}" (${p.name}) left out`);
      continue;
    }
    if (!p.uid || uids.has(p.uid)) p.uid = newUid();
    uids.add(p.uid);
    parts.push({
      uid: p.uid,
      type: p.type,
      name: String(p.name ?? type.name),
      params: { ...type.defaults, ...(p.params ?? {}) },
      parent: p.parent ?? null,
      pos: (p.pos ?? [0, 0, 0]) as V3,
      rot: (p.rot ?? [0, 0, 0, 1]) as Q4,
      pinned: !!p.pinned,
    });
  }
  for (const p of parts)
    if (p.parent && !parts.some((q) => q.uid === p.parent!.uid)) {
      problems.push(`${p.name} was glued to a part that's missing; it's loose now`);
      p.parent = null;
    }
  const wires: Wire[] = [];
  for (const w of data.wires ?? []) {
    if (!w?.a || !w?.b || !uids.has(w.a.uid) || !uids.has(w.b.uid)) {
      problems.push('a wire to a missing part was left out');
      continue;
    }
    wires.push({ id: w.id || newUid(), a: { uid: w.a.uid, pin: String(w.a.pin) }, b: { uid: w.b.uid, pin: String(w.b.pin) }, color: w.color || '#e04848', length: Number(w.length) > 0 ? Number(w.length) : undefined,
      ...looseAndBends(w, uids),
      ...(JUMPER_LENGTHS.includes(Number(w.jumper)) ? { jumper: Number(w.jumper), length: Number(w.jumper) } : {}),
      ...(typeof w.ribbon === 'string' && w.ribbon ? { ribbon: w.ribbon.slice(0, 40) } : {}) });
  }
  const programs: Record<string, Program> = {};
  for (const [uid, prog] of Object.entries<any>(data.programs ?? {}))
    if (uids.has(uid) && prog && typeof prog.source === 'string')
      programs[uid] = { lang: prog.lang === 'arduino' || prog.lang === 'python' ? prog.lang : 'js', source: prog.source, firmware: prog.firmware, firmwareName: prog.firmwareName };
  return {
    project: { format: 'bench-workshop', version: 1, name: String(data.name ?? 'Untitled'), parts, wires, programs, boards: Array.isArray(data.boards) ? data.boards : [],
      wifi: data.wifi && typeof data.wifi.ssid === 'string' ? { ssid: String(data.wifi.ssid).slice(0, 32), pass: String(data.wifi.pass ?? '').slice(0, 63) } : undefined,
      room: typeof data.room === 'number' && data.room >= 0 && data.room <= 1 ? data.room : undefined,
      gravity: typeof data.gravity === 'number' && data.gravity >= 0 && data.gravity <= 3 ? data.gravity : undefined,
      glue: typeof data.glue === 'string' && ['hot', 'super', 'strong', 'none'].includes(data.glue) ? data.glue : undefined,
      batteryTime: typeof data.batteryTime === 'number' && data.batteryTime >= 1 && data.batteryTime <= 86400 ? data.batteryTime : undefined,
      heatTime: typeof data.heatTime === 'number' && data.heatTime > 1 && data.heatTime <= 100 ? data.heatTime : undefined,
      savedAt: typeof data.savedAt === 'string' && !Number.isNaN(Date.parse(data.savedAt)) ? data.savedAt : undefined,
      belts: Array.isArray(data.belts) ? data.belts.filter((b: any) => b && uids.has(b.a) && uids.has(b.b) && b.a !== b.b).map((b: any) => ({ id: String(b.id || newUid()), a: String(b.a), b: String(b.b), color: typeof b.color === 'string' ? b.color : undefined })) : undefined,
      bands: Array.isArray(data.bands) ? data.bands.filter((b: any) => b?.a && b?.b && uids.has(b.a.uid) && uids.has(b.b.uid) && Number(b.rest) > 0).map((b: any): Band => {
        const end = (e: any) => ({ uid: String(e.uid), body: String(e.body ?? 'body'), at: (Array.isArray(e.at) && e.at.length === 3 ? e.at.map(Number) : [0, 0, 0]) as V3 });
        return { id: String(b.id || newUid()), a: end(b.a), b: end(b.b), rest: Number(b.rest), width: Math.max(0.3, Math.min(20, Number(b.width) || 1.5)), thick: Math.max(0.2, Math.min(10, Number(b.thick) || 0.8)), color: typeof b.color === 'string' ? b.color : undefined, ...(['string', 'yarn', 'fishing'].includes(b.kind) ? { kind: b.kind } : {}) };
      }) : undefined },
    problems,
  };
}

/** Parts in an order where every parent comes before what is glued to it. */
export function parentFirst(parts: PartInst[]): PartInst[] {
  const byUid = new Map(parts.map((p) => [p.uid, p]));
  const out: PartInst[] = [];
  const seen = new Set<string>();
  const visit = (p: PartInst, stack: Set<string>) => {
    if (seen.has(p.uid)) return;
    if (stack.has(p.uid)) {
      p.parent = null; // a glue loop can't exist; break it
      return;
    }
    stack.add(p.uid);
    if (p.parent) {
      const q = byUid.get(p.parent.uid);
      if (q) visit(q, stack);
      else p.parent = null;
    }
    seen.add(p.uid);
    out.push(p);
  };
  for (const p of parts) visit(p, new Set());
  return out;
}

/** Everything glued (directly or not) to part `uid`, the part itself included. */
export function subtree(parts: PartInst[], uid: string): Set<string> {
  const out = new Set([uid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of parts)
      if (p.parent && out.has(p.parent.uid) && !out.has(p.uid)) {
        out.add(p.uid);
        grew = true;
      }
  }
  return out;
}

const v3 = (a: any): V3 | undefined => (Array.isArray(a) && a.length === 3 && a.every((x: any) => Number.isFinite(Number(x))) ? (a.map(Number) as V3) : undefined);
/** a saved wire's unplugged ends and bend points, checked */
function looseAndBends(w: any, uids: Set<string>): Pick<Wire, 'loose' | 'bends'> {
  const out: Pick<Wire, 'loose' | 'bends'> = {};
  const la = v3(w.loose?.a), lb = v3(w.loose?.b);
  if (la || lb) out.loose = { ...(la ? { a: la } : {}), ...(lb ? { b: lb } : {}) };
  if (Array.isArray(w.bends)) {
    const bends = w.bends.slice(0, 32).map((b: any) => ({ uid: typeof b?.uid === 'string' && uids.has(b.uid) ? b.uid : undefined, p: v3(b?.p) })).filter((b: any) => b.p);
    if (bends.length) out.bends = bends.map((b: any) => (b.uid ? { uid: b.uid, p: b.p } : { p: b.p }));
  }
  return out;
}

/** A new wire's length: the distance between its pins plus some slack, rounded up to half a cm. */
export const wireLengthFor = (dist: number) => Math.ceil((dist * 1.15 + 1.5) * 2) / 2;
