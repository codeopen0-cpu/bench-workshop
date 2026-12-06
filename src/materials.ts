// What the drops (fluid.ts) are made of: substances, and the mixtures they make. Each substance has
// its real numbers: densities, melting and boiling points, the heat it takes to warm it, melt it and
// boil it, how well it carries heat, how thick it is as a liquid. A drop is a mix of substances (by
// mass): pure water, pure copper, or 70 % copper and 30 % zinc, which is brass. Mixtures with a name
// (brass, bronze, solder, steel, soda-lime glass, brine) have their own numbers; any other mix is
// worked out from its parts.
//
// Units as everywhere here: cm, g, s; temperatures in degrees C; heats in J per g (and per g per K);
// heat flow in W (J/s); thermal conductivity in W per cm per K (a hundredth of the usual W/m/K);
// viscosity in Pa*s (water 0.001).
//
// Libraries can add substances and mixtures (data only: the same fields, checked by checkMaterial).

/** a pure substance */
export interface Substance {
  id: string;
  label: string;
  /** what it mixes with as a liquid: drops of the same group run together (copper and zinc into
   *  brass); different groups don't (oil on water, metal under glass) */
  group: string;
  /** density as a solid, as a liquid, and as a powder poured loose (with the air between grains), g/cm3 */
  solid: number;
  liquid: number;
  bulk?: number;
  /** melting point, and the heat that takes (J/g) */
  melt: number;
  fusion: number;
  /** boiling point, and the heat that takes (J/g) */
  boil: number;
  vapor: number;
  /** heat to warm a gram by 1 K, solid and liquid, J/g/K */
  cSolid: number;
  cLiquid: number;
  /** thermal conductivity, W/cm/K */
  k: number;
  /** viscosity as a liquid just above its melting point, Pa*s; and how much thinner it gets (log10
   *  of it falls by this much for each 100 K hotter: glass, honey) */
  visc: number;
  viscFall?: number;
  /** how it looks as a liquid, solid and powder (#rrggbb), and what kind of surface */
  color: string;
  solidColor?: string;
  powderColor?: string;
  look?: Look;
  /** 0..1: how well it glows and radiates (a shiny molten metal 0.15, glass and sand 0.9) */
  emissivity: number;
  /** how strongly the liquid holds together (water 0.04; mercury and molten metals bead up) */
  cohesion?: number;
  /** as a solid it dissolves into liquids of these groups (salt into water, carbon into iron) */
  dissolvesIn?: string[];
  /** the most of it a liquid it dissolves into can hold (mass share: salt in water 0.27) */
  maxIn?: number;
  /** the liquid's thermal expansion, per K (what makes warm water rise) */
  expansion?: number;
  /** a heap of its powder: how steep it stands (friction, tan of the angle: dry sand about 0.65) */
  friction?: number;
  /** a short note on what it is (shown in the menus) */
  note?: string;
}

/** a named mixture: a range of mixes of substances, with its own numbers */
export interface Mixture {
  id: string;
  label: string;
  group?: string;
  /** what it is made of: each substance's share by mass, [least, most] (others: 2 % in all at most) */
  of: Record<string, [number, number]>;
  /** its melting (and boiling) point: a number, or by one substance's share: [[share, deg C], ...] */
  melt: number | Curve;
  boil?: number | Curve;
  /** what boils out of it first (water out of brine, zinc out of brass) */
  volatile?: string;
  solid?: number;
  liquid?: number;
  fusion?: number;
  cSolid?: number;
  cLiquid?: number;
  k?: number;
  visc?: number;
  viscFall?: number;
  /** glass: no melting point; it thickens as it cools (Vogel-Fulcher: log10 Pa*s = A + B / (T - C)) */
  vft?: [number, number, number];
  color: string;
  solidColor?: string;
  look?: Look;
  emissivity?: number;
  cohesion?: number;
  note?: string;
}

export interface Curve { by: string; at: [number, number][] }

export type Look = 'water' | 'oil' | 'metal' | 'glass' | 'mercury' | 'honey' | 'matte';

// ------------------------------------------------------------------------------------ the data

/** The substances built in. (Sources: CRC Handbook values, rounded.) */
export const SUBSTANCES: Substance[] = [
  {
    id: 'water', label: 'Water', group: 'water', solid: 0.917, liquid: 1.0, melt: 0, fusion: 334, boil: 100, vapor: 2257,
    cSolid: 2.05, cLiquid: 4.18, k: 0.006, visc: 0.0018, viscFall: 0.35, color: '#1d6fc4', solidColor: '#cfe8f7', look: 'water',
    emissivity: 0.95, cohesion: 0.04, expansion: 0.0004, note: 'freezes at 0 C, boils at 100 C',
  },
  {
    id: 'oil', label: 'Cooking oil', group: 'oil', solid: 0.93, liquid: 0.92, melt: -10, fusion: 120, boil: 300, vapor: 250,
    cSolid: 1.7, cLiquid: 2.0, k: 0.0017, visc: 0.06, viscFall: 0.45, color: '#d9b43a', look: 'oil', emissivity: 0.9, cohesion: 0.03,
    expansion: 0.0007, note: 'floats on water and does not mix with it',
  },
  {
    id: 'honey', label: 'Honey', group: 'water', solid: 1.45, liquid: 1.42, melt: -40, fusion: 50, boil: 140, vapor: 2257,
    cSolid: 2.0, cLiquid: 2.5, k: 0.005, visc: 10, viscFall: 0.9, color: '#c98a16', look: 'honey', emissivity: 0.9, cohesion: 0.05,
    expansion: 0.0005, note: 'thick: ten thousand times thicker than water; mixes into water',
  },
  {
    id: 'mercury', label: 'Mercury', group: 'metal', solid: 14.18, liquid: 13.53, melt: -38.8, fusion: 11.4, boil: 356.7, vapor: 295,
    cSolid: 0.135, cLiquid: 0.14, k: 0.083, visc: 0.0015, color: '#c8ccd2', look: 'mercury', emissivity: 0.1, cohesion: 0.2,
    expansion: 0.00018, note: 'a metal that is liquid at room temperature; steel floats on it',
  },
  {
    id: 'copper', label: 'Copper', group: 'metal', solid: 8.96, liquid: 8.02, bulk: 4.5, melt: 1085, fusion: 205, boil: 2562, vapor: 4730,
    cSolid: 0.385, cLiquid: 0.495, k: 4.0, visc: 0.004, color: '#d9733a', solidColor: '#b87333', look: 'metal', emissivity: 0.15,
    cohesion: 0.12, expansion: 0.0001, friction: 0.55, note: 'melts at 1085 C',
  },
  {
    id: 'zinc', label: 'Zinc', group: 'metal', solid: 7.14, liquid: 6.57, bulk: 3.5, melt: 419.5, fusion: 112, boil: 907, vapor: 1763,
    cSolid: 0.388, cLiquid: 0.48, k: 1.16, visc: 0.0035, color: '#b9c0c6', solidColor: '#a8b0b6', look: 'metal', emissivity: 0.1,
    cohesion: 0.1, expansion: 0.00015, friction: 0.55, note: 'melts at 420 C and boils at 907 C: below copper\'s melting point',
  },
  {
    id: 'tin', label: 'Tin', group: 'metal', solid: 7.29, liquid: 6.99, bulk: 3.8, melt: 231.9, fusion: 59.2, boil: 2602, vapor: 2490,
    cSolid: 0.228, cLiquid: 0.25, k: 0.67, visc: 0.0019, color: '#d4d8dc', solidColor: '#c4c8cc', look: 'metal', emissivity: 0.1,
    cohesion: 0.1, expansion: 0.0001, friction: 0.55, note: 'melts at 232 C',
  },
  {
    id: 'lead', label: 'Lead', group: 'metal', solid: 11.34, liquid: 10.66, bulk: 6, melt: 327.5, fusion: 23, boil: 1749, vapor: 866,
    cSolid: 0.129, cLiquid: 0.142, k: 0.35, visc: 0.0026, color: '#9aa0a8', solidColor: '#7d838b', look: 'metal', emissivity: 0.1,
    cohesion: 0.1, expansion: 0.00012, friction: 0.6, note: 'melts at 328 C; poisonous',
  },
  {
    id: 'aluminium', label: 'Aluminium', group: 'metal', solid: 2.70, liquid: 2.375, bulk: 1.4, melt: 660.3, fusion: 397, boil: 2470, vapor: 10900,
    cSolid: 0.897, cLiquid: 1.18, k: 2.37, visc: 0.0013, color: '#e2e5e8', solidColor: '#c9ced3', look: 'metal', emissivity: 0.1,
    cohesion: 0.1, expansion: 0.00012, friction: 0.55, note: 'melts at 660 C',
  },
  {
    id: 'iron', label: 'Iron', group: 'metal', solid: 7.87, liquid: 6.98, bulk: 3.2, melt: 1538, fusion: 247, boil: 2862, vapor: 6090,
    cSolid: 0.449, cLiquid: 0.82, k: 0.80, visc: 0.0055, color: '#bfc3c8', solidColor: '#6e7278', look: 'metal', emissivity: 0.35,
    cohesion: 0.12, expansion: 0.0001, friction: 0.6, note: 'melts at 1538 C; a little carbon makes it steel',
  },
  {
    id: 'gold', label: 'Gold', group: 'metal', solid: 19.3, liquid: 17.31, bulk: 9, melt: 1064, fusion: 64.5, boil: 2970, vapor: 1645,
    cSolid: 0.129, cLiquid: 0.149, k: 3.18, visc: 0.005, color: '#ffcf4a', solidColor: '#d4af37', look: 'metal', emissivity: 0.05,
    cohesion: 0.12, expansion: 0.0001, friction: 0.55, note: 'melts at 1064 C',
  },
  {
    id: 'silver', label: 'Silver', group: 'metal', solid: 10.49, liquid: 9.32, bulk: 5, melt: 961.8, fusion: 105, boil: 2162, vapor: 2390,
    cSolid: 0.235, cLiquid: 0.31, k: 4.29, visc: 0.0039, color: '#e8eaec', solidColor: '#c0c0c0', look: 'metal', emissivity: 0.05,
    cohesion: 0.12, expansion: 0.0001, friction: 0.55, note: 'melts at 962 C',
  },
  {
    id: 'carbon', label: 'Charcoal (carbon)', group: 'carbon', solid: 2.0, liquid: 1.8, bulk: 0.5, melt: 3550, fusion: 8000, boil: 4000, vapor: 30000,
    cSolid: 0.71, cLiquid: 0.71, k: 0.01, visc: 1, color: '#222222', powderColor: '#26221f', look: 'matte', emissivity: 0.95,
    friction: 0.7, dissolvesIn: ['metal'], maxIn: 0.05, note: 'does not melt; dissolves into molten iron, making steel or cast iron',
  },
  {
    id: 'sand', label: 'Sand (silica)', group: 'silicate', solid: 2.65, liquid: 2.2, bulk: 1.6, melt: 1713, fusion: 156, boil: 2950, vapor: 11800,
    cSolid: 0.74, cLiquid: 1.4, k: 0.014, visc: 3e5, viscFall: 0.5, color: '#fff2c8', solidColor: '#e8f2f0', powderColor: '#d8c08a',
    look: 'glass', emissivity: 0.9, cohesion: 0.06, friction: 0.65,
    note: 'melts at 1713 C into a glass so thick it barely flows; soda ash and lime make it melt far cooler',
  },
  {
    id: 'soda', label: 'Soda ash', group: 'silicate', solid: 2.54, liquid: 1.97, bulk: 1.0, melt: 851, fusion: 316, boil: 1600, vapor: 3000,
    cSolid: 1.04, cLiquid: 1.6, k: 0.01, visc: 0.004, color: '#f4f4ee', powderColor: '#f2f2ec', look: 'glass', emissivity: 0.9,
    friction: 0.6, dissolvesIn: ['silicate'], note: 'sodium carbonate: melts at 851 C and dissolves sand, the start of glass',
  },
  {
    id: 'lime', label: 'Lime', group: 'silicate', solid: 3.34, liquid: 2.9, bulk: 1.0, melt: 2613, fusion: 900, boil: 2850, vapor: 6000,
    cSolid: 0.75, cLiquid: 1.0, k: 0.02, visc: 0.01, color: '#ffffff', powderColor: '#f6f4ef', look: 'matte', emissivity: 0.9,
    friction: 0.6, dissolvesIn: ['silicate'], note: 'calcium oxide: makes glass hard and keeps water from dissolving it',
  },
  {
    id: 'salt', label: 'Salt', group: 'salt', solid: 2.16, liquid: 1.55, bulk: 1.2, melt: 801, fusion: 482, boil: 1465, vapor: 2900,
    cSolid: 0.88, cLiquid: 1.1, k: 0.06, visc: 0.0015, color: '#f4f6f8', powderColor: '#f4f4f4', look: 'matte', emissivity: 0.9,
    friction: 0.6, dissolvesIn: ['water'], maxIn: 0.265, note: 'dissolves in water (a third of its weight at most); left behind when the water boils off',
  },
];

/** The mixtures built in. */
export const MIXTURES: Mixture[] = [
  {
    id: 'brass', label: 'Brass', group: 'metal', of: { copper: [0.55, 0.96], zinc: [0.04, 0.45] },
    // (liquidus of copper-zinc: 70/30 melts at about 955 C, 60/40 at 905)
    melt: { by: 'zinc', at: [[0.04, 1065], [0.15, 1025], [0.3, 955], [0.45, 900]] },
    boil: 1100, volatile: 'zinc', solid: 8.5, liquid: 7.6, fusion: 168, cSolid: 0.38, cLiquid: 0.47, k: 1.2, visc: 0.0035,
    color: '#f0b048', solidColor: '#d4a940', look: 'metal', emissivity: 0.12, cohesion: 0.12,
    note: 'copper and zinc; above about 1100 C the zinc boils out of it',
  },
  {
    id: 'bronze', label: 'Bronze', group: 'metal', of: { copper: [0.75, 0.97], tin: [0.03, 0.25] },
    melt: { by: 'tin', at: [[0.03, 1070], [0.12, 1000], [0.25, 880]] }, solid: 8.8, liquid: 7.9, fusion: 180, cSolid: 0.38, cLiquid: 0.47,
    k: 0.6, visc: 0.004, color: '#e3904a', solidColor: '#cd7f32', look: 'metal', emissivity: 0.15, cohesion: 0.12, note: 'copper and tin',
  },
  {
    id: 'solder', label: 'Solder (tin-lead)', group: 'metal', of: { tin: [0.3, 0.9], lead: [0.1, 0.7] },
    // (eutectic: 63 % tin melts all at once at 183 C)
    melt: { by: 'tin', at: [[0.3, 255], [0.5, 215], [0.63, 183], [0.75, 205], [0.9, 225]] }, solid: 8.4, liquid: 8.1, fusion: 45,
    cSolid: 0.18, cLiquid: 0.2, k: 0.5, visc: 0.002, color: '#d0d4d8', solidColor: '#b8bcc0', look: 'metal', emissivity: 0.1, cohesion: 0.1,
    note: 'tin and lead; 63/37 melts at 183 C',
  },
  {
    id: 'pewter', label: 'Pewter', group: 'metal', of: { tin: [0.85, 0.99], copper: [0.01, 0.15] },
    melt: { by: 'copper', at: [[0.01, 232], [0.15, 300]] }, solid: 7.3, liquid: 7.0, fusion: 60, cSolid: 0.23, cLiquid: 0.25, k: 0.5,
    visc: 0.002, color: '#cfd3d6', solidColor: '#a9adb0', look: 'metal', emissivity: 0.1, cohesion: 0.1, note: 'mostly tin',
  },
  {
    id: 'steel', label: 'Steel', group: 'metal', of: { iron: [0.97, 0.9998], carbon: [0.0002, 0.021] },
    melt: { by: 'carbon', at: [[0.0002, 1535], [0.01, 1458], [0.021, 1380]] }, solid: 7.85, liquid: 7.0, fusion: 250, cSolid: 0.49,
    cLiquid: 0.82, k: 0.5, visc: 0.006, color: '#c8ccd0', solidColor: '#8a9096', look: 'metal', emissivity: 0.35, cohesion: 0.12,
    note: 'iron with a little carbon',
  },
  {
    id: 'cast-iron', label: 'Cast iron', group: 'metal', of: { iron: [0.94, 0.979], carbon: [0.021, 0.05] },
    // (the eutectic, 4.3 % carbon, melts at 1147 C: far cooler than iron)
    melt: { by: 'carbon', at: [[0.021, 1380], [0.03, 1260], [0.043, 1147], [0.05, 1200]] }, solid: 7.2, liquid: 6.9, fusion: 230,
    cSolid: 0.46, cLiquid: 0.8, k: 0.5, visc: 0.006, color: '#c4c8cc', solidColor: '#55595e', look: 'metal', emissivity: 0.4,
    cohesion: 0.12, note: 'iron with 2 to 5 % carbon: melts hundreds of degrees cooler than iron',
  },
  {
    id: 'electrum', label: 'Electrum (gold-silver)', group: 'metal', of: { gold: [0.2, 0.9], silver: [0.1, 0.8] },
    melt: { by: 'gold', at: [[0.2, 980], [0.9, 1055]] }, color: '#ffe08a', solidColor: '#e0c870', look: 'metal', emissivity: 0.05,
    cohesion: 0.12, note: 'gold and silver',
  },
  {
    id: 'soda-lime-glass', label: 'Soda-lime glass', group: 'silicate', of: { sand: [0.55, 0.85], soda: [0.08, 0.3], lime: [0.03, 0.25] },
    // (window and bottle glass: soft at 720 C, worked at about 1000 C)
    melt: 720, vft: [-2.6, 4316, 245], solid: 2.5, liquid: 2.4, fusion: 0, cSolid: 0.84, cLiquid: 1.3, k: 0.01,
    color: '#ffd9a0', solidColor: '#d6efe4', look: 'glass', emissivity: 0.9, cohesion: 0.08,
    note: 'sand, soda ash and lime: window and bottle glass. Softens at about 720 C, flows like honey at 1000 C',
  },
  {
    id: 'soda-glass', label: 'Water glass (soda-silica)', group: 'silicate', of: { sand: [0.4, 0.9], soda: [0.1, 0.6] },
    melt: { by: 'soda', at: [[0.1, 1300], [0.25, 850], [0.6, 820]] }, vft: [-2.8, 4000, 230], solid: 2.4, liquid: 2.3, fusion: 0,
    cSolid: 0.84, cLiquid: 1.3, k: 0.01, color: '#ffd9a0', solidColor: '#e4f0ea', look: 'glass', emissivity: 0.9, cohesion: 0.08,
    note: 'sand and soda ash without lime: glass that water slowly dissolves',
  },
  {
    id: 'brine', label: 'Salt water', group: 'water', of: { water: [0.5, 0.999], salt: [0.001, 0.5] },
    // (freezing point down, boiling point up: about 2 K and 0.6 K for sea water)
    melt: { by: 'salt', at: [[0, 0], [0.035, -2.3], [0.1, -7], [0.233, -21], [0.5, -21]] },
    boil: { by: 'salt', at: [[0, 100], [0.035, 100.6], [0.1, 102], [0.265, 108.5], [0.5, 110]] }, volatile: 'water',
    liquid: 1.0, color: '#2a78c4', solidColor: '#d8ecf6', look: 'water', emissivity: 0.95, cohesion: 0.04, note: 'water with salt in it',
  },
];

// ------------------------------------------------------------------------------------ working them out

/** Everything the water step needs about one kind of drop, as plain numbers. */
export interface Kind {
  id: string;
  label: string;
  /** the mix it stands for (each substance's share by mass, by index in the table) */
  comp: Float32Array;
  group: number;
  solid: number;
  liquid: number;
  bulk: number;
  melt: number;
  fusion: number;
  boil: number;
  vapor: number;
  /** the substance that boils out first (-1: it all boils) */
  volatile: number;
  cSolid: number;
  cLiquid: number;
  k: number;
  visc: number;
  viscFall: number;
  vft: [number, number, number] | null;
  emissivity: number;
  cohesion: number;
  expansion: number;
  friction: number;
  /** groups it dissolves into as a solid (a bit each), and how much a liquid can hold of it */
  dissolvesIn: number;
  maxIn: number;
  color: number;
  solidColor: number;
  powderColor: number;
  look: Look;
  /** a named mixture (or a plain substance) rather than a mix worked out from its parts */
  named: boolean;
  note: string;
}

const hex = (s: string | undefined, d: number) => (s && /^#[0-9a-f]{6}$/i.test(s) ? parseInt(s.slice(1), 16) : d);
const curve = (c: number | Curve | undefined, at: (id: string) => number, d: number) => {
  if (c === undefined) return d;
  if (typeof c === 'number') return c;
  const s = at(c.by), pts = c.at;
  if (!pts.length) return d;
  if (s <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (s <= pts[i][0]) {
    const [a, A] = pts[i - 1], [b, B] = pts[i];
    return A + ((B - A) * (s - a)) / Math.max(1e-9, b - a);
  }
  return pts[pts.length - 1][1];
};

/** The table of substances and mixtures in use (the built-in ones and any libraries add), and every
 *  kind of drop met so far: a pure substance, a named mixture, or a mix worked out from its parts. */
export class MaterialTable {
  subs: Substance[] = [];
  mixes: Mixture[] = [];
  kinds: Kind[] = [];
  private index = new Map<string, number>();
  private groups = new Map<string, number>();
  private byKey = new Map<string, number>();
  /** where a library's substance or mixture came from (for the log) */
  from = new Map<string, string>();

  constructor(extra: { subs?: Substance[]; mixes?: Mixture[]; from?: string }[] = []) {
    this.subs = [...SUBSTANCES];
    this.mixes = [...MIXTURES];
    for (const e of extra) {
      for (const s of e.subs ?? []) if (!this.subs.some((x) => x.id === s.id)) { this.subs.push(s); if (e.from) this.from.set(s.id, e.from); }
      for (const m of e.mixes ?? []) if (!this.mixes.some((x) => x.id === m.id) && Object.keys(m.of).every((id) => this.subs.some((x) => x.id === id))) { this.mixes.push(m); if (e.from) this.from.set(m.id, e.from); }
    }
    this.subs.forEach((s, i) => this.index.set(s.id, i));
    for (const s of this.subs) this.groupOf(s.group);
    // every pure substance is a kind, at the index of the substance
    for (let i = 0; i < this.subs.length; i++) {
      const c = new Float32Array(this.subs.length);
      c[i] = 1;
      this.kinds.push(this.pure(i, c));
      this.byKey.set(this.keyOf(c), i);
    }
  }

  get count() { return this.subs.length; }
  sub(id: string) { const i = this.index.get(id); return i === undefined ? null : this.subs[i]; }
  subIndex(id: string) { return this.index.get(id) ?? -1; }
  groupOf(name: string) {
    let g = this.groups.get(name);
    if (g === undefined) { g = this.groups.size; this.groups.set(name, g); }
    return g;
  }

  /** the kind of drop for this mix (shares by mass, by substance index; it need not add up to 1) */
  kindOf(c: Float32Array | number[]): number {
    const E = this.subs.length;
    let tot = 0;
    for (let e = 0; e < E; e++) tot += c[e];
    const n = new Float32Array(E);
    for (let e = 0; e < E; e++) n[e] = tot > 0 ? c[e] / tot : 0;
    const key = this.keyOf(n);
    const had = this.byKey.get(key);
    if (had !== undefined) return had;
    // (worked out once for each mix met, rounded to a share of 1 %: kept from then on)
    const k = this.mixKind(n);
    this.kinds.push(k);
    const i = this.kinds.length - 1;
    this.byKey.set(key, i);
    return i;
  }

  private keyOf(c: Float32Array) {
    let s = '';
    for (let e = 0; e < c.length; e++) {
      const q = Math.round(c[e] * 100);
      if (q) s += `${e}:${q},`;
      // (tiny shares count: a pinch of carbon makes iron steel)
      else if (c[e] > 0.0001) s += `${e}:${(c[e] * 100).toFixed(2)},`;
    }
    return s;
  }

  private pure(i: number, comp: Float32Array): Kind {
    const s = this.subs[i];
    return {
      id: s.id, label: s.label, comp, group: this.groupOf(s.group), solid: s.solid, liquid: s.liquid, bulk: s.bulk ?? s.solid * 0.6,
      melt: s.melt, fusion: s.fusion, boil: s.boil, vapor: s.vapor, volatile: -1, cSolid: s.cSolid, cLiquid: s.cLiquid, k: s.k, visc: s.visc,
      viscFall: s.viscFall ?? 0.15, vft: null, emissivity: s.emissivity, cohesion: s.cohesion ?? 0.04, expansion: s.expansion ?? 0.0002,
      friction: s.friction ?? 0.6, dissolvesIn: this.mask(s.dissolvesIn), maxIn: s.maxIn ?? 1, color: hex(s.color, 0x888888),
      solidColor: hex(s.solidColor ?? s.color, 0x888888), powderColor: hex(s.powderColor ?? s.solidColor ?? s.color, 0x888888),
      look: s.look ?? 'matte', named: true, note: s.note ?? '',
    };
  }

  private mask(groups: string[] | undefined) {
    let m = 0;
    for (const g of groups ?? []) m |= 1 << this.groupOf(g);
    return m;
  }

  /** a mix: a named mixture if it fits one, else worked out from its parts */
  private mixKind(c: Float32Array): Kind {
    const E = this.subs.length;
    const share = (id: string) => { const i = this.index.get(id); return i === undefined ? 0 : c[i]; };
    // mostly one substance (98 % or more, with nothing named fitting the rest): that substance
    for (const m of this.mixes) {
      let ok = true, rest = 1;
      for (const [id, [lo, hi]] of Object.entries(m.of)) {
        const s = share(id);
        if (s < lo - 1e-6 || s > hi + 1e-6) { ok = false; break; }
        rest -= s;
      }
      if (ok && rest <= 0.02 + 1e-6) return this.named(m, c, share);
    }
    let top = 0;
    for (let e = 1; e < E; e++) if (c[e] > c[top]) top = e;
    if (c[top] >= 0.98) return { ...this.pure(top, c), comp: c };
    // a mix worked out from its parts: by mass for heats, by volume for density, the melting point
    // between theirs (a rough guess: real mixes often melt cooler than either part)
    const parts: [number, number][] = [];
    for (let e = 0; e < E; e++) if (c[e] > 0.001) parts.push([e, c[e]]);
    parts.sort((a, b) => b[1] - a[1]);
    const s0 = this.subs[parts[0][0]];
    let vS = 0, vL = 0, vB = 0, melt = 0, fus = 0, boil = Infinity, cS = 0, cL = 0, k = 0, lv = 0, em = 0, coh = 0, ex = 0, fr = 0, vap = 0;
    let vol = -1, volB = Infinity;
    for (const [e, w] of parts) {
      const s = this.subs[e];
      vS += w / s.solid; vL += w / s.liquid; vB += w / (s.bulk ?? s.solid * 0.6);
      melt += w * s.melt; fus += w * s.fusion; cS += w * s.cSolid; cL += w * s.cLiquid; k += w * s.k;
      lv += w * Math.log10(Math.max(1e-4, s.visc)); em += w * s.emissivity; coh += w * (s.cohesion ?? 0.04);
      ex += w * (s.expansion ?? 0.0002); fr += w * (s.friction ?? 0.6); vap += w * s.vapor;
      if (s.boil < boil) boil = s.boil;
      if (s.boil < volB) { volB = s.boil; vol = e; }
    }
    // (what boils first: the one with the lowest boiling point, if it isn't most of it)
    const volatile = parts.length > 1 ? vol : -1;
    const label = `${parts.slice(0, 3).map(([e, w]) => `${Math.round(w * 100)} % ${this.subs[e].label.toLowerCase()}`).join(', ')}`;
    const col = (f: (s: Substance) => string | undefined) => {
      let r = 0, g = 0, b = 0;
      for (const [e, w] of parts) {
        const h = hex(f(this.subs[e]), 0x888888);
        r += w * ((h >> 16) & 255); g += w * ((h >> 8) & 255); b += w * (h & 255);
      }
      return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b);
    };
    return {
      id: `mix:${parts.map(([e, w]) => `${this.subs[e].id}${Math.round(w * 100)}`).join('-')}`, label, comp: c,
      group: this.groupOf(s0.group), solid: 1 / vS, liquid: 1 / vL, bulk: 1 / vB, melt, fusion: fus, boil, vapor: vap, volatile,
      cSolid: cS, cLiquid: cL, k, visc: 10 ** lv, viscFall: s0.viscFall ?? 0.15, vft: null, emissivity: em, cohesion: coh, expansion: ex,
      friction: fr, dissolvesIn: this.mask(s0.dissolvesIn), maxIn: s0.maxIn ?? 1,
      color: col((s) => s.color), solidColor: col((s) => s.solidColor ?? s.color), powderColor: col((s) => s.powderColor ?? s.solidColor ?? s.color),
      look: s0.look ?? 'matte', named: false, note: 'a mix worked out from its parts',
    };
  }

  private named(m: Mixture, c: Float32Array, share: (id: string) => number): Kind {
    // (what it lacks is worked out from its parts)
    const base = this.mixFromParts(c);
    const group = m.group ? this.groupOf(m.group) : base.group;
    return {
      ...base, id: m.id, label: m.label, comp: c, group,
      solid: m.solid ?? base.solid, liquid: m.liquid ?? base.liquid,
      melt: curve(m.melt, share, base.melt), fusion: m.fusion ?? base.fusion,
      boil: curve(m.boil, share, base.boil), volatile: m.volatile ? this.subIndex(m.volatile) : base.volatile,
      cSolid: m.cSolid ?? base.cSolid, cLiquid: m.cLiquid ?? base.cLiquid, k: m.k ?? base.k, visc: m.visc ?? base.visc,
      viscFall: m.viscFall ?? base.viscFall, vft: m.vft ?? null, emissivity: m.emissivity ?? base.emissivity,
      cohesion: m.cohesion ?? base.cohesion, color: hex(m.color, base.color), solidColor: hex(m.solidColor ?? m.color, base.solidColor),
      powderColor: hex(m.solidColor ?? m.color, base.powderColor), look: m.look ?? base.look, named: true, note: m.note ?? '',
    };
  }

  private mixFromParts(c: Float32Array): Kind {
    const E = this.subs.length;
    let top = 0;
    for (let e = 1; e < E; e++) if (c[e] > c[top]) top = e;
    if (c[top] >= 0.999) return this.pure(top, c);
    const saved = [...this.mixes];
    this.mixes = [];
    try { return this.mixKind(c); } finally { this.mixes = saved; }
  }

  /** a substance's pure kind by id (or water) */
  kindById(id: string) {
    const i = this.index.get(id);
    if (i !== undefined) return i;
    // (a named mixture: its middle mix)
    const m = this.mixes.find((x) => x.id === id);
    if (m) {
      const c = new Float32Array(this.subs.length);
      for (const [sid, [lo, hi]] of Object.entries(m.of)) c[this.index.get(sid)!] = (lo + hi) / 2;
      return this.kindOf(c);
    }
    return 0;
  }

  /** the things the hand can pour and the Water part can be made of: substances, then mixtures */
  choices() {
    return [
      ...this.subs.map((s) => ({ value: s.id, label: s.label, note: s.note ?? '' })),
      ...this.mixes.map((m) => ({ value: m.id, label: m.label, note: m.note ?? '' })),
    ];
  }
}

/** the viscosity (Pa*s) of a kind as a liquid at T */
export function viscosityAt(k: Kind, T: number) {
  if (k.vft) return 10 ** Math.min(13, k.vft[0] + k.vft[1] / Math.max(1, T - k.vft[2]));
  return k.visc * 10 ** (-Math.max(0, T - k.melt) * k.viscFall / 100);
}

/** A per-step pull of a drop's speed towards its neighbours' (0..0.97) for a viscosity: water a
 *  little, oil more, honey a lot, glass just above its softening point almost all of it. (The real
 *  range is far wider than a drop model can show; this keeps their order and feel.) */
export function viscPull(eta: number) {
  return Math.max(0.05, Math.min(0.97, 0.05 + 0.105 * Math.log10(Math.max(1e-4, eta) / 0.001)));
}

/** the colour a thing glows at T (deg C): none below about 500 C (Draper point), dull red, orange,
 *  yellow, white. Returned as r, g, b 0..1 (times how bright) */
export function glow(T: number, out: [number, number, number]) {
  if (T < 480) { out[0] = 0; out[1] = 0; out[2] = 0; return out; }
  const t = T + 273.15;
  // (a blackbody's colour, fitted: Tanner Helland's curve, by kelvin / 100)
  const k = t / 100;
  let r: number, g: number, b: number;
  if (k <= 66) { r = 255; g = 99.47 * Math.log(k) - 161.12; b = k <= 19 ? 0 : 138.52 * Math.log(k - 10) - 305.04; }
  else { r = 329.7 * (k - 60) ** -0.1332; g = 288.12 * (k - 60) ** -0.0755; b = 255; }
  // (and how bright: grows steeply with temperature, like the light it gives off)
  const bright = Math.min(1.6, ((T - 480) / 900) ** 1.6 * 1.6);
  out[0] = (Math.max(0, Math.min(255, r)) / 255) * bright;
  out[1] = (Math.max(0, Math.min(255, g)) / 255) * bright;
  out[2] = (Math.max(0, Math.min(255, b)) / 255) * bright;
  return out;
}

/** what heatInto did: nothing changed state, it finished melting, it froze solid, it boiled away */
export const HEAT_NONE = 0, HEAT_MELTED = 1, HEAT_FROZE = 2, HEAT_BOILED = 3;

/** Heat Q (J; taking heat out: below 0) into thing i of kind K and mass m (g), whose state is its
 *  temperature T, how much of it is melted f (0 solid .. 1 liquid: between, it sits at its melting
 *  point while the heat goes into melting it) and how much has boiled b (0..1, at its boiling point).
 *  Warming, melting, boiling, cooling and freezing all take their real heats. */
export function heatInto(K: Kind, T: Float32Array, f: Float32Array, b: Float32Array, i: number, m: number, Q: number): number {
  let q = Q / Math.max(1e-9, m);
  let t = T[i], fr = f[i], bo = b[i], ev = HEAT_NONE;
  const melt = K.melt, boil = K.boil;
  for (let guard = 0; guard < 8 && q !== 0; guard++) {
    if (fr <= 0) {
      // solid
      const c = K.cSolid;
      if (q > 0) {
        const room = Math.max(0, (melt - t) * c);
        if (q <= room) { t += q / c; q = 0; } else { t = melt; q -= room; fr = 1e-7; }
      } else { t += q / c; q = 0; }
    } else if (fr < 1) {
      // melting (or freezing) at its melting point
      t = melt;
      if (K.fusion <= 0) { if (q > 0) { fr = 1; ev = HEAT_MELTED; } else { fr = 0; ev = HEAT_FROZE; } continue; }
      const df = q / K.fusion;
      if (fr + df >= 1) { q -= (1 - fr) * K.fusion; fr = 1; ev = HEAT_MELTED; }
      else if (fr + df <= 0) { q += fr * K.fusion; fr = 0; ev = HEAT_FROZE; }
      else { fr += df; q = 0; }
    } else {
      // liquid
      const c = K.cLiquid;
      if (bo > 0) {
        // boiling: the heat goes into turning it to vapour (cooled, the vapour that's left gives it back)
        t = boil;
        const db = q / K.vapor;
        if (bo + db >= 1) { bo = 1; q = 0; ev = HEAT_BOILED; }
        else if (bo + db <= 0) { q += bo * K.vapor; bo = 0; t = boil - 1e-6; }
        else { bo += db; q = 0; }
      } else if (q > 0) {
        const room = Math.max(0, (boil - t) * c);
        if (q <= room) { t += q / c; q = 0; } else { t = boil; q -= room; bo = 1e-7; }
      } else {
        const room = Math.max(0, (t - melt) * c);
        if (-q <= room) { t += q / c; q = 0; } else { q += room; t = melt; fr = 1 - 1e-7; }
      }
    }
  }
  T[i] = t; f[i] = fr; b[i] = bo;
  return ev;
}

/** libraries' materials (lib/store.ts adds and removes them): every run's table has them */
export const libraryMaterials = new Map<string, { subs: Substance[]; mixes: Mixture[] }>();
/** a run's table of materials: the built-in ones and the installed libraries' */
export function materialTable() {
  return new MaterialTable([...libraryMaterials].map(([from, m]) => ({ subs: m.subs, mixes: m.mixes, from })));
}

export const AIR_T = 20;
/** Stefan-Boltzmann, W/cm2/K4 */
export const SIGMA = 5.670e-12;

/** A library's substance or mixture: its fields in range (a check before the app trusts it). Returns
 *  what is wrong, or null. */
export function checkMaterial(x: any, kind: 'substance' | 'mixture', known: (id: string) => boolean): string | null {
  const num = (v: any, lo: number, hi: number) => typeof v === 'number' && isFinite(v) && v >= lo && v <= hi;
  if (!x || typeof x !== 'object') return `a ${kind} must be an object`;
  if (typeof x.id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(x.id)) return `${kind} id must be 1-32 of a-z, 0-9, -`;
  if (typeof x.label !== 'string' || !x.label || x.label.length > 48) return `${kind} ${x.id}: label must be 1-48 characters`;
  if (x.color !== undefined && !/^#[0-9a-f]{6}$/i.test(x.color)) return `${kind} ${x.id}: color must be #rrggbb`;
  for (const c of ['solidColor', 'powderColor']) if (x[c] !== undefined && !/^#[0-9a-f]{6}$/i.test(x[c])) return `${kind} ${x.id}: ${c} must be #rrggbb`;
  if (x.look !== undefined && !['water', 'oil', 'metal', 'glass', 'mercury', 'honey', 'matte'].includes(x.look)) return `${kind} ${x.id}: look must be water, oil, metal, glass, mercury, honey or matte`;
  if (x.note !== undefined && (typeof x.note !== 'string' || x.note.length > 200)) return `${kind} ${x.id}: note at most 200 characters`;
  const ranges: [string, number, number][] = [
    ['solid', 0.05, 25], ['liquid', 0.05, 25], ['bulk', 0.05, 25], ['fusion', 0, 10000], ['vapor', 0, 50000],
    ['cSolid', 0.05, 20], ['cLiquid', 0.05, 20], ['k', 0.0001, 5], ['visc', 0.0001, 1e9], ['viscFall', 0, 5], ['emissivity', 0, 1],
    ['cohesion', 0, 0.3], ['maxIn', 0, 1], ['expansion', 0, 0.01], ['friction', 0, 1.5],
  ];
  for (const [f, lo, hi] of ranges) if (x[f] !== undefined && !num(x[f], lo, hi)) return `${kind} ${x.id}: ${f} must be a number from ${lo} to ${hi}`;
  const temp = (v: any) => num(v, -273, 5000) || (v && typeof v === 'object' && typeof v.by === 'string' && Array.isArray(v.at) && v.at.length >= 1 && v.at.length <= 16 && v.at.every((p: any) => Array.isArray(p) && num(p[0], 0, 1) && num(p[1], -273, 5000)));
  if (kind === 'substance') {
    if (typeof x.group !== 'string' || !/^[a-z0-9-]{1,24}$/.test(x.group)) return `substance ${x.id}: group must be 1-24 of a-z, 0-9, -`;
    for (const f of ['solid', 'liquid', 'fusion', 'vapor', 'cSolid', 'cLiquid', 'k', 'visc', 'emissivity']) if (x[f] === undefined) return `substance ${x.id}: needs ${f}`;
    if (!num(x.melt, -273, 5000) || !num(x.boil, -273, 6000) || x.boil <= x.melt) return `substance ${x.id}: melt and boil must be -273 to 5000 C, boil above melt`;
    if (x.dissolvesIn !== undefined && !(Array.isArray(x.dissolvesIn) && x.dissolvesIn.length <= 4 && x.dissolvesIn.every((g: any) => typeof g === 'string' && g.length <= 24))) return `substance ${x.id}: dissolvesIn is a list of up to 4 groups`;
  } else {
    if (!x.of || typeof x.of !== 'object' || !Object.keys(x.of).length || Object.keys(x.of).length > 6) return `mixture ${x.id}: "of" lists 1-6 substances with [least, most] shares`;
    for (const [id, r] of Object.entries(x.of)) {
      if (!known(id)) return `mixture ${x.id}: no substance "${id}"`;
      if (!Array.isArray(r) || !num(r[0], 0, 1) || !num(r[1], 0, 1) || r[0] > r[1]) return `mixture ${x.id}: ${id} must be [least, most], 0 to 1`;
    }
    if (!temp(x.melt)) return `mixture ${x.id}: melt must be a temperature or {"by": substance, "at": [[share, C], ...]}`;
    if (x.boil !== undefined && !temp(x.boil)) return `mixture ${x.id}: boil must be a temperature or a curve`;
    if (x.vft !== undefined && !(Array.isArray(x.vft) && x.vft.length === 3 && num(x.vft[0], -10, 10) && num(x.vft[1], 0, 50000) && num(x.vft[2], -273, 2000))) return `mixture ${x.id}: vft is [A, B, C]`;
    if (x.volatile !== undefined && !(typeof x.volatile === 'string' && x.of[x.volatile])) return `mixture ${x.id}: volatile must be one of its substances`;
  }
  return null;
}
