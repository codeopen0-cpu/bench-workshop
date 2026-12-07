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
  /** g/mol: how heavy its gas is next to air (29): steam rises, carbon dioxide sinks */
  molar?: number;
  /** its gas's colour, and how thick it looks (0 clear .. 1): iodine violet, chlorine green. None:
   *  a clear gas, seen only where it fogs */
  gasColor?: string;
  gasAlpha?: number;
  /** so cold as a gas that the air's own water fogs round it (liquid nitrogen, dry ice) */
  fogCold?: boolean;
  /** s: how long the bubbles that come up out of it last on top as foam (0: they burst at once, as
   *  in clean water; vinegar a second or two; soapy water most of a minute). A mix foams like its
   *  most foaming part, even at 1 % of it. */
  foam?: number;
}

/** What two substances make where they meet. `where`: 'gas' two gases in the air (ammonia and
 *  hydrogen chloride: smoke), 'liquid' both in one drop (baking soda in vinegar: fizz), 'touch' a gas
 *  and a drop it touches (a liquid, a powder's grain or a frozen bit) that has the other in it (steam
 *  on white copper sulfate turns it blue; carbon dioxide bubbled through limewater turns it milky),
 *  'burn' one substance on its own once it is as hot as minT (black powder: its products come off
 *  hot, and its heat sets alight the grains touching it). Amounts are grams per "unit" (their molar
 *  masses), so what goes in weighs what comes out. */
export interface Reaction {
  id: string;
  label: string;
  where: 'gas' | 'liquid' | 'touch' | 'burn';
  from: Record<string, number>;
  to: Record<string, number>;
  /** how fast, per second (share of what could react) */
  rate: number;
  /** heat given off, J per g of what reacts (taken in: below 0) */
  heat: number;
  /** it only starts this hot (C) */
  minT?: number;
  note?: string;
}

/** a named mixture: a range of mixes of substances, with its own numbers */
export interface Mixture {
  id: string;
  label: string;
  group?: string;
  /** what it is made of: each substance's share by mass, [least, most] (others: 2 % in all at most) */
  of: Record<string, [number, number]>;
  /** the mix a Water part or the hand makes of it (default: the middle of each range) */
  typical?: Record<string, number>;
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
    id: 'water', molar: 18.02, label: 'Water', group: 'water', solid: 0.917, liquid: 1.0, melt: 0, fusion: 334, boil: 100, vapor: 2257,
    cSolid: 2.05, cLiquid: 4.18, k: 0.006, visc: 0.0018, viscFall: 0.35, color: '#1d6fc4', solidColor: '#cfe8f7', look: 'water',
    emissivity: 0.95, cohesion: 0.04, expansion: 0.0004, note: 'freezes at 0 C, boils at 100 C',
  },
  {
    id: 'oil', molar: 880, label: 'Cooking oil', group: 'oil', solid: 0.93, liquid: 0.92, melt: -10, fusion: 120, boil: 300, vapor: 250,
    cSolid: 1.7, cLiquid: 2.0, k: 0.0017, visc: 0.06, viscFall: 0.45, color: '#d9b43a', look: 'oil', emissivity: 0.9, cohesion: 0.03,
    expansion: 0.0007, note: 'floats on water and does not mix with it',
  },
  {
    id: 'honey', molar: 18.02, label: 'Honey', group: 'water', solid: 1.45, liquid: 1.42, melt: -40, fusion: 50, boil: 140, vapor: 2257,
    cSolid: 2.0, cLiquid: 2.5, k: 0.005, visc: 10, viscFall: 0.9, color: '#c98a16', look: 'honey', emissivity: 0.9, cohesion: 0.05,
    expansion: 0.0005, note: 'thick: ten thousand times thicker than water; mixes into water',
  },
  {
    id: 'mercury', molar: 200.6, label: 'Mercury', group: 'metal', solid: 14.18, liquid: 13.53, melt: -38.8, fusion: 11.4, boil: 356.7, vapor: 295,
    cSolid: 0.135, cLiquid: 0.14, k: 0.083, visc: 0.0015, color: '#c8ccd2', look: 'mercury', emissivity: 0.1, cohesion: 0.2,
    expansion: 0.00018, note: 'a metal that is liquid at room temperature; steel floats on it',
  },
  {
    id: 'copper', molar: 63.55, label: 'Copper', group: 'metal', solid: 8.96, liquid: 8.02, bulk: 4.5, melt: 1085, fusion: 205, boil: 2562, vapor: 4730,
    cSolid: 0.385, cLiquid: 0.495, k: 4.0, visc: 0.004, color: '#d9733a', solidColor: '#b87333', look: 'metal', emissivity: 0.15,
    cohesion: 0.12, expansion: 0.0001, friction: 0.55, note: 'melts at 1085 C',
  },
  {
    id: 'zinc', molar: 65.38, label: 'Zinc', group: 'metal', solid: 7.14, liquid: 6.57, bulk: 3.5, melt: 419.5, fusion: 112, boil: 907, vapor: 1763,
    cSolid: 0.388, cLiquid: 0.48, k: 1.16, visc: 0.0035, color: '#b9c0c6', solidColor: '#a8b0b6', look: 'metal', emissivity: 0.1,
    cohesion: 0.1, expansion: 0.00015, friction: 0.55, note: 'melts at 420 C and boils at 907 C: below copper\'s melting point',
  },
  {
    id: 'tin', molar: 118.7, label: 'Tin', group: 'metal', solid: 7.29, liquid: 6.99, bulk: 3.8, melt: 231.9, fusion: 59.2, boil: 2602, vapor: 2490,
    cSolid: 0.228, cLiquid: 0.25, k: 0.67, visc: 0.0019, color: '#d4d8dc', solidColor: '#c4c8cc', look: 'metal', emissivity: 0.1,
    cohesion: 0.1, expansion: 0.0001, friction: 0.55, note: 'melts at 232 C',
  },
  {
    id: 'lead', molar: 207.2, label: 'Lead', group: 'metal', solid: 11.34, liquid: 10.66, bulk: 6, melt: 327.5, fusion: 23, boil: 1749, vapor: 866,
    cSolid: 0.129, cLiquid: 0.142, k: 0.35, visc: 0.0026, color: '#9aa0a8', solidColor: '#7d838b', look: 'metal', emissivity: 0.1,
    cohesion: 0.1, expansion: 0.00012, friction: 0.6, note: 'melts at 328 C; poisonous',
  },
  {
    id: 'aluminium', molar: 26.98, label: 'Aluminium', group: 'metal', solid: 2.70, liquid: 2.375, bulk: 1.4, melt: 660.3, fusion: 397, boil: 2470, vapor: 10900,
    cSolid: 0.897, cLiquid: 1.18, k: 2.37, visc: 0.0013, color: '#e2e5e8', solidColor: '#c9ced3', look: 'metal', emissivity: 0.1,
    cohesion: 0.1, expansion: 0.00012, friction: 0.55, note: 'melts at 660 C',
  },
  {
    id: 'iron', molar: 55.85, label: 'Iron', group: 'metal', solid: 7.87, liquid: 6.98, bulk: 3.2, melt: 1538, fusion: 247, boil: 2862, vapor: 6090,
    cSolid: 0.449, cLiquid: 0.82, k: 0.80, visc: 0.0055, color: '#bfc3c8', solidColor: '#6e7278', look: 'metal', emissivity: 0.35,
    cohesion: 0.12, expansion: 0.0001, friction: 0.6, note: 'melts at 1538 C; a little carbon makes it steel',
  },
  {
    id: 'gold', molar: 197, label: 'Gold', group: 'metal', solid: 19.3, liquid: 17.31, bulk: 9, melt: 1064, fusion: 64.5, boil: 2970, vapor: 1645,
    cSolid: 0.129, cLiquid: 0.149, k: 3.18, visc: 0.005, color: '#ffcf4a', solidColor: '#d4af37', look: 'metal', emissivity: 0.05,
    cohesion: 0.12, expansion: 0.0001, friction: 0.55, note: 'melts at 1064 C',
  },
  {
    id: 'silver', molar: 107.9, label: 'Silver', group: 'metal', solid: 10.49, liquid: 9.32, bulk: 5, melt: 961.8, fusion: 105, boil: 2162, vapor: 2390,
    cSolid: 0.235, cLiquid: 0.31, k: 4.29, visc: 0.0039, color: '#e8eaec', solidColor: '#c0c0c0', look: 'metal', emissivity: 0.05,
    cohesion: 0.12, expansion: 0.0001, friction: 0.55, note: 'melts at 962 C',
  },
  {
    id: 'carbon', molar: 12.01, label: 'Charcoal (carbon)', group: 'carbon', solid: 2.0, liquid: 1.8, bulk: 0.5, melt: 3550, fusion: 8000, boil: 4000, vapor: 30000,
    cSolid: 0.71, cLiquid: 0.71, k: 0.01, visc: 1, color: '#222222', powderColor: '#26221f', look: 'matte', emissivity: 0.95,
    friction: 0.7, dissolvesIn: ['metal'], maxIn: 0.05, note: 'does not melt; dissolves into molten iron, making steel or cast iron',
  },
  {
    id: 'sand', molar: 60.08, label: 'Sand (silica)', group: 'silicate', solid: 2.65, liquid: 2.2, bulk: 1.6, melt: 1713, fusion: 156, boil: 2950, vapor: 11800,
    cSolid: 0.74, cLiquid: 1.4, k: 0.014, visc: 3e5, viscFall: 0.5, color: '#fff2c8', solidColor: '#e8f2f0', powderColor: '#d8c08a',
    look: 'glass', emissivity: 0.9, cohesion: 0.06, friction: 0.65,
    note: 'melts at 1713 C into a glass so thick it barely flows; soda ash and lime make it melt far cooler',
  },
  {
    id: 'soda', molar: 106, label: 'Soda ash', group: 'silicate', solid: 2.54, liquid: 1.97, bulk: 1.0, melt: 851, fusion: 316, boil: 1600, vapor: 3000,
    cSolid: 1.04, cLiquid: 1.6, k: 0.01, visc: 0.004, color: '#f4f4ee', powderColor: '#f2f2ec', look: 'glass', emissivity: 0.9,
    friction: 0.6, dissolvesIn: ['silicate'], note: 'sodium carbonate: melts at 851 C and dissolves sand, the start of glass',
  },
  {
    id: 'lime', molar: 56.08, label: 'Lime', group: 'silicate', solid: 3.34, liquid: 2.9, bulk: 1.0, melt: 2613, fusion: 900, boil: 2850, vapor: 6000,
    cSolid: 0.75, cLiquid: 1.0, k: 0.02, visc: 0.01, color: '#ffffff', powderColor: '#f6f4ef', look: 'matte', emissivity: 0.9,
    friction: 0.6, dissolvesIn: ['silicate'], note: 'calcium oxide: makes glass hard and keeps water from dissolving it',
  },
  {
    id: 'salt', molar: 58.44, label: 'Salt', group: 'salt', solid: 2.16, liquid: 1.55, bulk: 1.2, melt: 801, fusion: 482, boil: 1465, vapor: 2900,
    cSolid: 0.88, cLiquid: 1.1, k: 0.06, visc: 0.0015, color: '#f4f6f8', powderColor: '#f4f4f4', look: 'matte', emissivity: 0.9,
    friction: 0.6, dissolvesIn: ['water'], maxIn: 0.265, note: 'dissolves in water (a third of its weight at most); left behind when the water boils off',
  },
  // --- things that are gases, or turn to gas easily (for the sealed chamber and gas experiments)
  {
    // (below 5 atmospheres it never melts: at -78.5 C it turns straight from a solid to a gas)
    id: 'co2', molar: 44.01, label: 'Carbon dioxide (dry ice)', group: 'co2', solid: 1.56, liquid: 1.1, bulk: 0.9, melt: -56.6, fusion: 196, boil: -78.5, vapor: 375,
    cSolid: 0.85, cLiquid: 2.0, k: 0.006, visc: 0.0001, color: '#e8eef2', solidColor: '#eef3f6', powderColor: '#eef3f6', look: 'matte', emissivity: 0.9,
    friction: 0.6, fogCold: true, note: 'dry ice: at -78.5 C it turns straight into gas, heavier than air (it pours and pools); the cold fogs the air',
  },
  {
    id: 'nitrogen', molar: 28.01, label: 'Nitrogen', group: 'cryo', solid: 1.03, liquid: 0.807, melt: -210, fusion: 25.7, boil: -195.8, vapor: 199,
    cSolid: 1.5, cLiquid: 2.04, k: 0.0014, visc: 0.00016, color: '#dfe9f0', solidColor: '#f0f4f6', look: 'water', emissivity: 0.9, cohesion: 0.01,
    fogCold: true, note: 'boils at -196 C: on anything at room temperature it boils hard, and its cold gas fogs the air and pours down',
  },
  {
    id: 'iodine', molar: 253.8, label: 'Iodine', group: 'iodine', solid: 4.93, liquid: 3.96, bulk: 2.5, melt: 113.7, fusion: 62, boil: 184.3, vapor: 164,
    cSolid: 0.214, cLiquid: 0.32, k: 0.0045, visc: 0.002, color: '#4a1240', solidColor: '#3a3440', powderColor: '#45404c', look: 'metal', emissivity: 0.8,
    friction: 0.6, gasColor: '#8a2be2', gasAlpha: 0.45,
    note: 'dark grey crystals that give off a violet gas when warmed, well before they melt (114 C); the gas grows crystals again on anything cold',
  },
  {
    id: 'ammonia', molar: 17.03, label: 'Ammonia', group: 'water', solid: 0.82, liquid: 0.68, melt: -77.7, fusion: 332, boil: -33.3, vapor: 1371,
    cSolid: 2.1, cLiquid: 4.7, k: 0.005, visc: 0.00026, color: '#e6f0f6', solidColor: '#f2f6f8', look: 'water', emissivity: 0.9, cohesion: 0.03,
    note: 'a gas at room temperature, lighter than air, that dissolves in water (household ammonia); with hydrogen chloride it makes white smoke',
  },
  {
    id: 'hcl', molar: 36.46, label: 'Hydrogen chloride', group: 'water', solid: 1.5, liquid: 1.19, melt: -114.2, fusion: 55, boil: -85.1, vapor: 443,
    cSolid: 0.8, cLiquid: 1.6, k: 0.004, visc: 0.0004, color: '#eef4ee', solidColor: '#f4f6f4', look: 'water', emissivity: 0.9, cohesion: 0.03,
    note: 'a gas a little heavier than air; dissolved in water it is hydrochloric acid, which fumes',
  },
  {
    // (it doesn't melt at normal pressure: at 338 C it turns to gas, coming apart into ammonia and
    //  hydrogen chloride, which join again as smoke when they cool)
    id: 'nh4cl', molar: 53.49, label: 'Ammonium chloride', group: 'salt', solid: 1.53, liquid: 1.4, bulk: 0.8, melt: 520, fusion: 300, boil: 338, vapor: 3000,
    cSolid: 1.6, cLiquid: 1.6, k: 0.006, visc: 0.002, color: '#f8f8f8', powderColor: '#f6f6f6', look: 'matte', emissivity: 0.9, friction: 0.6,
    dissolvesIn: ['water'], maxIn: 0.27, gasColor: '#f4f4f4', gasAlpha: 0.55,
    note: 'a white salt; made as a white smoke where ammonia and hydrogen chloride meet',
  },
  {
    id: 'acetic', molar: 60.05, label: 'Acetic acid', group: 'water', solid: 1.27, liquid: 1.05, melt: 16.6, fusion: 192, boil: 118, vapor: 395,
    cSolid: 1.5, cLiquid: 2.05, k: 0.0018, visc: 0.0012, color: '#f2f2e6', solidColor: '#f6f6f0', look: 'water', emissivity: 0.9, cohesion: 0.03, foam: 1,
    note: 'the acid in vinegar (vinegar is about 5 % of it in water); fizzes with baking soda',
  },
  {
    id: 'bicarb', molar: 84.01, label: 'Baking soda', group: 'salt', solid: 2.2, liquid: 1.8, bulk: 1.0, melt: 1000, fusion: 300, boil: 1500, vapor: 2000,
    cSolid: 1.0, cLiquid: 1.2, k: 0.006, visc: 0.002, color: '#fbfbfb', powderColor: '#fafafa', look: 'matte', emissivity: 0.9, friction: 0.6,
    dissolvesIn: ['water'], maxIn: 0.09, note: 'sodium bicarbonate: in vinegar (or any acid) it fizzes, giving off carbon dioxide',
  },
  {
    id: 'acetate', molar: 82.03, label: 'Sodium acetate', group: 'salt', solid: 1.53, liquid: 1.45, bulk: 0.9, melt: 324, fusion: 200, boil: 881, vapor: 1500,
    cSolid: 1.2, cLiquid: 1.6, k: 0.006, visc: 0.002, color: '#f6f6f6', powderColor: '#f4f4f4', look: 'matte', emissivity: 0.9, friction: 0.6,
    dissolvesIn: ['water'], maxIn: 0.55, foam: 2, note: 'what is left in the water after baking soda and vinegar fizz',
  },
  {
    id: 'soap', molar: 300, label: 'Dish soap', group: 'water', solid: 1.05, liquid: 1.03, melt: -10, fusion: 200, boil: 250, vapor: 800,
    cSolid: 2, cLiquid: 3.5, k: 0.0045, visc: 0.4, color: '#6cc35a', solidColor: '#7fd06e', look: 'water', emissivity: 0.9, cohesion: 0.06, foam: 40,
    note: 'washing-up liquid: a squirt in water makes the bubbles that come up out of it last as foam (baking soda volcano, dry ice bubbles)',
  },
  // --- things that burn
  {
    // (bought ready made, as a powder: it doesn't melt or boil, it burns)
    id: 'blackpowder', molar: 100, label: 'Black powder (gunpowder)', group: 'powder', solid: 1.7, liquid: 1.7, bulk: 0.95, melt: 2000, fusion: 200, boil: 3000, vapor: 3000,
    cSolid: 1.1, cLiquid: 1.2, k: 0.003, visc: 0.01, color: '#2a2a2a', powderColor: '#2b2b2d', look: 'matte', emissivity: 0.95, friction: 0.55,
    note: 'ready-made black powder: catches at about 300 C (an igniter, a flame, a hot plate) and burns in a flash into hot gas and white smoke. Shut in (a bore with a ball in it), its gas pushes',
  },
  {
    // (the white smoke and the fouling it leaves: what black powder's potassium ends up as)
    id: 'potash', molar: 138.2, label: 'Potassium carbonate (powder smoke)', group: 'salt', solid: 2.43, liquid: 1.9, bulk: 0.9, melt: 891, fusion: 230, boil: 3000, vapor: 2000,
    cSolid: 0.9, cLiquid: 1.2, k: 0.006, visc: 0.003, color: '#ededea', powderColor: '#efefec', look: 'matte', emissivity: 0.9, friction: 0.6,
    dissolvesIn: ['water'], maxIn: 0.5, gasColor: '#e9e9e4', gasAlpha: 0.6,
    note: 'the thick white smoke black powder makes; it settles as a white dust',
  },
  // --- for the touch reactions (a gas on a powder or in a liquid)
  {
    // (anhydrous copper(II) sulfate: the classic test for water; it is poisonous, so only in the app)
    id: 'cuso4', molar: 159.6, label: 'Copper sulfate (dry, white)', group: 'salt', solid: 3.6, liquid: 3.0, bulk: 1.4, melt: 590, fusion: 200, boil: 650, vapor: 1500,
    cSolid: 0.63, cLiquid: 0.8, k: 0.006, visc: 0.003, color: '#e6ece8', powderColor: '#e4e8e2', look: 'matte', emissivity: 0.9, friction: 0.6,
    note: 'dried copper sulfate: a greyish-white powder that turns bright blue where water (or steam) touches it',
  },
  {
    // (CuSO4.5H2O: what it is with its water back; above about 100 C it gives the water off again)
    id: 'bluevitriol', molar: 249.7, label: 'Copper sulfate (blue crystals)', group: 'salt', solid: 2.29, liquid: 2.0, bulk: 1.1, melt: 590, fusion: 200, boil: 650, vapor: 1500,
    cSolid: 1.1, cLiquid: 1.3, k: 0.006, visc: 0.003, color: '#1f6fd6', solidColor: '#2a7be0', powderColor: '#2f80e4', look: 'matte', emissivity: 0.9, friction: 0.6,
    dissolvesIn: ['water'], maxIn: 0.18, note: 'blue copper sulfate: white copper sulfate with its water taken back in',
  },
  {
    id: 'slakedlime', molar: 74.09, label: 'Slaked lime (limewater)', group: 'salt', solid: 2.21, liquid: 2.0, bulk: 0.5, melt: 580, fusion: 300, boil: 2850, vapor: 3000,
    cSolid: 1.2, cLiquid: 1.4, k: 0.006, visc: 0.003, color: '#f6f6f2', powderColor: '#f4f4f0', look: 'matte', emissivity: 0.9, friction: 0.6,
    dissolvesIn: ['water'], maxIn: 0.02, note: 'calcium hydroxide: a little dissolves in water as limewater, which carbon dioxide turns milky',
  },
  {
    id: 'chalk', molar: 100.09, label: 'Chalk (calcium carbonate)', group: 'chalk', solid: 2.71, liquid: 2.5, bulk: 1.0, melt: 1339, fusion: 500, boil: 2850, vapor: 3000,
    cSolid: 0.84, cLiquid: 1.0, k: 0.022, visc: 0.01, color: '#fbfbf8', powderColor: '#fafaf7', look: 'matte', emissivity: 0.9, friction: 0.65,
    note: 'calcium carbonate: does not dissolve in water, so it clouds it white',
  },
];

/** The reactions built in. */
export const REACTIONS: Reaction[] = [
  {
    id: 'ammonium-chloride-smoke', label: 'Ammonia + hydrogen chloride: white smoke', where: 'gas',
    from: { ammonia: 17.03, hcl: 36.46 }, to: { nh4cl: 53.49 }, rate: 6, heat: 3300,
    note: 'NH3 + HCl -> NH4Cl, a fine white smoke that settles as a white dust',
  },
  {
    id: 'baking-soda-vinegar', label: 'Baking soda + acetic acid: fizz', where: 'liquid',
    // (NaHCO3 + CH3COOH -> CH3COONa + H2O + CO2: 84 + 60 = 82 + 18 + 44)
    from: { bicarb: 84.01, acetic: 60.05 }, to: { acetate: 82.03, water: 18.02, co2: 44.01 }, rate: 1.5, heat: -130,
    note: 'NaHCO3 + CH3COOH -> CH3COONa + H2O + CO2 (the carbon dioxide comes off as bubbles)',
  },
  {
    id: 'copper-sulfate-water', label: 'Water on white copper sulfate: it turns blue', where: 'touch',
    // (CuSO4 + 5 H2O -> CuSO4.5H2O: 159.6 + 90.1 = 249.7; it warms as it takes the water in)
    from: { cuso4: 159.6, water: 90.08 }, to: { bluevitriol: 249.68 }, rate: 30, heat: 310,
    note: 'CuSO4 + 5 H2O -> CuSO4.5H2O: steam or a drop of water touching the white powder turns it blue',
  },
  {
    id: 'limewater-co2', label: 'Carbon dioxide in limewater: it turns milky', where: 'touch',
    // (Ca(OH)2 + CO2 -> CaCO3 + H2O: 74.1 + 44.0 = 100.1 + 18.0)
    from: { slakedlime: 74.09, co2: 44.01 }, to: { chalk: 100.09, water: 18.01 }, rate: 10, heat: 1500,
    note: 'Ca(OH)2 + CO2 -> CaCO3 + H2O: bubbles of carbon dioxide make chalk, which clouds the water white',
  },
  {
    id: 'black-powder-burn', label: 'Black powder burns', where: 'burn',
    // (about 44 % of it comes off as gas, at about 2000 C; the rest as smoke and fouling)
    from: { blackpowder: 100 }, to: { co2: 32, nitrogen: 12, potash: 56 }, rate: 40, heat: 2800, minT: 300,
    note: 'burns fast once it is at about 300 C: hot carbon dioxide and nitrogen, and white smoke',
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
  {
    id: 'vinegar', label: 'Vinegar', group: 'water', of: { water: [0.8, 0.999], acetic: [0.001, 0.2] }, typical: { water: 0.95, acetic: 0.05 },
    melt: { by: 'acetic', at: [[0.001, 0], [0.2, -8]] }, boil: 100.5, volatile: 'water', liquid: 1.01,
    color: '#e8e2c8', solidColor: '#eef0f0', look: 'water', emissivity: 0.95, cohesion: 0.04, note: 'acetic acid in water (about 5 %)',
  },
  {
    // (household cleaner is 5-10 %, the strong one 25-30 %: that boils at about 38 C and gives off
    //  ammonia gas at room temperature)
    id: 'ammonia-water', label: 'Ammonia solution (28 %)', group: 'water', of: { water: [0.65, 0.999], ammonia: [0.001, 0.35] }, typical: { water: 0.72, ammonia: 0.28 },
    melt: { by: 'ammonia', at: [[0.001, 0], [0.03, -3], [0.3, -40]] }, boil: { by: 'ammonia', at: [[0.001, 100], [0.03, 95], [0.1, 75], [0.2, 50], [0.28, 38], [0.35, 30]] },
    volatile: 'ammonia', liquid: 0.9, color: '#dde9f2', solidColor: '#eef2f6', look: 'water', emissivity: 0.95, cohesion: 0.04,
    note: 'ammonia dissolved in water: the strong one (28 %) gives off ammonia gas at room temperature',
  },
  {
    id: 'hydrochloric', label: 'Hydrochloric acid (37 %)', group: 'water', of: { water: [0.6, 0.999], hcl: [0.001, 0.4] }, typical: { water: 0.63, hcl: 0.37 },
    melt: { by: 'hcl', at: [[0.001, 0], [0.03, -3], [0.2, -25], [0.38, -26]] }, boil: { by: 'hcl', at: [[0.001, 100], [0.03, 102], [0.2, 108], [0.3, 80], [0.37, 52], [0.4, 45]] },
    volatile: 'hcl', liquid: 1.18, color: '#eef4e8', solidColor: '#f4f6f0', look: 'water', emissivity: 0.95, cohesion: 0.04,
    note: 'hydrogen chloride in water: the strong one (37 %) fumes, giving off hydrogen chloride gas',
  },
  {
    // (before limewater: the first that fits names a drop, and a drop of limewater with any chalk
    //  in it is milky)
    id: 'milky-limewater', label: 'Milky water (chalk in it)', group: 'water', of: { water: [0.9, 0.999], chalk: [0.001, 0.1], slakedlime: [0, 0.03] },
    melt: 0, boil: 100, volatile: 'water', liquid: 1.02, color: '#dfe6ea', solidColor: '#eef2f4', look: 'water', emissivity: 0.95, cohesion: 0.04,
    note: 'water clouded white by fine chalk in it (limewater that carbon dioxide has gone through)',
  },
  {
    // (clear: slaked lime dissolves only to about 0.17 %; a little more counts too, so it stays limewater)
    id: 'limewater', label: 'Limewater', group: 'water', of: { water: [0.97, 0.9995], slakedlime: [0.0005, 0.03] }, typical: { water: 0.985, slakedlime: 0.015 },
    melt: 0, boil: 100, volatile: 'water', liquid: 1.0, color: '#2f7cc8', solidColor: '#dcedf6', look: 'water', emissivity: 0.95, cohesion: 0.04,
    note: 'slaked lime dissolved in water: clear, but carbon dioxide bubbled through it turns it milky (chalk)',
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
  /** as a gas: g/mol, colour (-1: clear), how thick it looks, fogs the air when cold */
  molar: number;
  gasColor: number;
  gasAlpha: number;
  fogCold: boolean;
  foam: number;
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

  /** what reacts with what (built in, and libraries'), whose substances are all in the table */
  reactions: Reaction[] = [];

  constructor(extra: { subs?: Substance[]; mixes?: Mixture[]; reactions?: Reaction[]; from?: string }[] = []) {
    this.subs = [...SUBSTANCES];
    this.mixes = [...MIXTURES];
    for (const e of extra) {
      for (const s of e.subs ?? []) if (!this.subs.some((x) => x.id === s.id)) { this.subs.push(s); if (e.from) this.from.set(s.id, e.from); }
      for (const m of e.mixes ?? []) if (!this.mixes.some((x) => x.id === m.id) && Object.keys(m.of).every((id) => this.subs.some((x) => x.id === id))) { this.mixes.push(m); if (e.from) this.from.set(m.id, e.from); }
    }
    this.subs.forEach((s, i) => this.index.set(s.id, i));
    for (const s of this.subs) this.groupOf(s.group);
    for (const r of [...REACTIONS, ...extra.flatMap((e) => e.reactions ?? [])])
      if (!this.reactions.some((x) => x.id === r.id) && [...Object.keys(r.from), ...Object.keys(r.to)].every((id) => this.index.has(id))) this.reactions.push(r);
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
      molar: s.molar ?? 50, gasColor: s.gasColor ? hex(s.gasColor, -1) : -1, gasAlpha: s.gasAlpha ?? 0, fogCold: !!s.fogCold, foam: s.foam ?? 0,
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
    let vS = 0, vL = 0, vB = 0, melt = 0, fus = 0, boil = Infinity, cS = 0, cL = 0, k = 0, lv = 0, em = 0, coh = 0, ex = 0, fr = 0, vap = 0, mol = 0;
    let vol = -1, volB = Infinity;
    // (a little soap makes it all foam)
    let foam = 0;
    for (const [e, w] of parts) foam = Math.max(foam, (this.subs[e].foam ?? 0) * Math.min(1, w / 0.01));
    // (something dissolved in it - baking soda or salt in water, carbon in iron - doesn't lift its
    //  melting point to its own: a solution freezes a little cooler than what it is dissolved in)
    const solventG = this.groupOf(s0.group);
    for (const [e, w] of parts) {
      const s = this.subs[e];
      const dissolved = e !== parts[0][0] && (this.mask(s.dissolvesIn) & (1 << solventG)) !== 0;
      vS += w / s.solid; vL += w / s.liquid; vB += w / (s.bulk ?? s.solid * 0.6);
      melt += w * (dissolved ? s0.melt - 20 : s.melt); fus += w * s.fusion; cS += w * s.cSolid; cL += w * s.cLiquid; k += w * s.k;
      lv += w * Math.log10(Math.max(1e-4, s.visc)); em += w * s.emissivity; coh += w * (s.cohesion ?? 0.04);
      ex += w * (s.expansion ?? 0.0002); fr += w * (s.friction ?? 0.6); vap += w * s.vapor; mol += w / (s.molar ?? 50);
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
      molar: 1 / Math.max(1e-6, mol), gasColor: -1, gasAlpha: 0, fogCold: false, foam,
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
      for (const [sid, [lo, hi]] of Object.entries(m.of)) c[this.index.get(sid)!] = m.typical?.[sid] ?? (lo + hi) / 2;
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
      if (boil < melt) {
        // (it never melts here: at its boiling point it turns straight to gas, taking the heat of
        //  melting and of boiling together: dry ice)
        const L = K.fusion + K.vapor;
        if (bo > 0) {
          t = boil;
          const db = q / L;
          if (bo + db >= 1) { bo = 1; q = 0; ev = HEAT_BOILED; }
          else if (bo + db <= 0) { q += bo * L; bo = 0; t = boil - 1e-6; }
          else { bo += db; q = 0; }
        } else if (q > 0) {
          const room = Math.max(0, (boil - t) * c);
          if (q <= room) { t += q / c; q = 0; } else { t = boil; q -= room; bo = 1e-7; }
        } else { t += q / c; q = 0; }
        continue;
      }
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
export const libraryMaterials = new Map<string, { subs: Substance[]; mixes: Mixture[]; reactions?: Reaction[] }>();
/** a run's table of materials: the built-in ones and the installed libraries' */
export function materialTable() {
  return new MaterialTable([...libraryMaterials].map(([from, m]) => ({ subs: m.subs, mixes: m.mixes, reactions: m.reactions, from })));
}

const RGAS = 8.314; // J/mol/K
const P_AIR = 101325; // Pa
/** A substance's vapour pressure at T (Pa): how much of it the air over it can hold. From its boiling
 *  point and heat of boiling (Clausius-Clapeyron); below its melting point, a solid's, with the heats
 *  of melting and boiling together (sublimation: iodine, dry ice). A mix: its boiling point, with
 *  what boils out of it. */
export function vapourPressure(k: Kind, T: number) {
  if (!(k.molar > 0)) return 0;
  const TK = Math.max(-270, T) + 273.15, Tb = k.boil + 273.15, Tm = k.melt + 273.15;
  const cc = (L: number, T0: number, P: number) => P * Math.exp(Math.min(4, ((L * k.molar) / RGAS) * (1 / T0 - 1 / TK)));
  if (k.boil < k.melt) return cc(k.fusion + k.vapor, Tb, P_AIR);
  if (T >= k.melt) return cc(k.vapor, Tb, P_AIR);
  // (a solid: from the liquid's at the melting point down, with the bigger heat)
  const pm = P_AIR * Math.exp(((k.vapor * k.molar) / RGAS) * (1 / Tb - 1 / Tm));
  return cc(k.fusion + k.vapor, Tm, pm);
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
  if (x.gasColor !== undefined && !/^#[0-9a-f]{6}$/i.test(x.gasColor)) return `${kind} ${x.id}: gasColor must be #rrggbb`;
  if (x.fogCold !== undefined && typeof x.fogCold !== 'boolean') return `${kind} ${x.id}: fogCold is true or false`;
  const ranges: [string, number, number][] = [
    ['solid', 0.05, 25], ['liquid', 0.05, 25], ['bulk', 0.05, 25], ['fusion', 0, 10000], ['vapor', 0, 50000],
    ['cSolid', 0.05, 20], ['cLiquid', 0.05, 20], ['k', 0.0001, 5], ['visc', 0.0001, 1e9], ['viscFall', 0, 5], ['emissivity', 0, 1],
    ['cohesion', 0, 0.3], ['maxIn', 0, 1], ['expansion', 0, 0.01], ['friction', 0, 1.5], ['molar', 1, 2000], ['gasAlpha', 0, 1], ['foam', 0, 600],
  ];
  for (const [f, lo, hi] of ranges) if (x[f] !== undefined && !num(x[f], lo, hi)) return `${kind} ${x.id}: ${f} must be a number from ${lo} to ${hi}`;
  const temp = (v: any) => num(v, -273, 5000) || (v && typeof v === 'object' && typeof v.by === 'string' && Array.isArray(v.at) && v.at.length >= 1 && v.at.length <= 16 && v.at.every((p: any) => Array.isArray(p) && num(p[0], 0, 1) && num(p[1], -273, 5000)));
  if (kind === 'substance') {
    if (typeof x.group !== 'string' || !/^[a-z0-9-]{1,24}$/.test(x.group)) return `substance ${x.id}: group must be 1-24 of a-z, 0-9, -`;
    for (const f of ['solid', 'liquid', 'fusion', 'vapor', 'cSolid', 'cLiquid', 'k', 'visc', 'emissivity']) if (x[f] === undefined) return `substance ${x.id}: needs ${f}`;
    if (!num(x.melt, -273, 5000) || !num(x.boil, -273, 6000) || x.boil === x.melt) return `substance ${x.id}: melt and boil must be -273 to 5000 C and not the same (boil below melt: it turns straight to gas, as dry ice does)`;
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
    if (x.typical !== undefined && !(x.typical && typeof x.typical === 'object' && Object.entries(x.typical).every(([id, v]) => x.of[id] && num(v, x.of[id][0], x.of[id][1])))) return `mixture ${x.id}: typical gives a share within its range for some of its substances`;
  }
  return null;
}

/** A library's reaction: its fields in range, its substances known. Returns what is wrong, or null. */
export function checkReaction(x: any, known: (id: string) => boolean): string | null {
  const num = (v: any, lo: number, hi: number) => typeof v === 'number' && isFinite(v) && v >= lo && v <= hi;
  if (!x || typeof x !== 'object') return 'a reaction must be an object';
  if (typeof x.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(x.id)) return 'reaction id must be 1-40 of a-z, 0-9, -';
  if (typeof x.label !== 'string' || !x.label || x.label.length > 80) return `reaction ${x.id}: label must be 1-80 characters`;
  if (!['gas', 'liquid', 'touch', 'burn'].includes(x.where)) return `reaction ${x.id}: where must be gas, liquid, touch or burn`;
  for (const side of ['from', 'to']) {
    const o = x[side];
    if (!o || typeof o !== 'object' || !Object.keys(o).length || Object.keys(o).length > 4) return `reaction ${x.id}: ${side} lists 1-4 substances with their grams`;
    for (const [id, g] of Object.entries(o)) {
      if (!known(id)) return `reaction ${x.id}: no substance "${id}"`;
      if (!num(g, 0.001, 10000)) return `reaction ${x.id}: ${id} must be 0.001 to 10000 g`;
    }
  }
  if (x.where === 'gas' && Object.keys(x.from).length !== 2) return `reaction ${x.id}: a gas reaction takes exactly 2 substances`;
  if (x.where === 'touch' && Object.keys(x.from).length !== 2) return `reaction ${x.id}: a touch reaction takes exactly 2 substances (the gas, and what is in the drop it touches)`;
  if (x.where === 'burn' && (Object.keys(x.from).length !== 1 || x.minT === undefined)) return `reaction ${x.id}: a burn reaction takes exactly 1 substance, and minT (the temperature it catches at)`;
  const a = Object.values(x.from as Record<string, number>).reduce((s, v) => s + v, 0), b = Object.values(x.to as Record<string, number>).reduce((s, v) => s + v, 0);
  if (Math.abs(a - b) > 0.02 * a) return `reaction ${x.id}: what comes out (${b} g) must weigh what goes in (${a} g)`;
  if (!num(x.rate, 0.001, 100)) return `reaction ${x.id}: rate must be 0.001 to 100 per second`;
  if (!num(x.heat, -20000, 20000)) return `reaction ${x.id}: heat must be -20000 to 20000 J per g`;
  if (x.minT !== undefined && !num(x.minT, -273, 4000)) return `reaction ${x.id}: minT must be -273 to 4000 C`;
  if (x.note !== undefined && (typeof x.note !== 'string' || x.note.length > 200)) return `reaction ${x.id}: note at most 200 characters`;
  return null;
}
