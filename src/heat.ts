// Heat in the parts: each rigid piece that heat reaches has one temperature (a small part evens out
// fast), warmed or cooled by what touches it, by the air, and by heaters. A hot plate's element puts
// its power in and a thermostat holds it at its setting; a furnace's lined chamber glows at its
// setting and warms what is inside it by radiation. Two pieces that touch pass heat between them, by
// how far apart their temperatures are. The drops (fluid.ts) touch the pieces too: hot water warms a
// cup, a cold mould takes the heat out of molten brass.
//
// A piece's temperature starts at the room's (20 C). Pieces heat never reaches are not tracked.
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { AIR_T, SIGMA } from './materials';

type RigidBody = RAPIER_NS.RigidBody;

/** A heater on a part (PartBuild.heater). */
export interface HeaterDef {
  kind: 'plate' | 'furnace';
  /** the body that is the heater (its element, or the furnace's lining) */
  body: string;
  /** most power it puts in, W */
  power: number;
  /** its thermostat: it holds itself at this, C */
  set: number;
  /** a furnace's chamber, in that body's frame: a round hole from y0 up to y1, radius r */
  chamber?: { r: number; y0: number; y1: number };
  /** heat lost through its lining, W per K above the room (a furnace: well lined, little) */
  ua?: number;
  /** it starts at its setting (heated up before the run), not at room temperature */
  preheated?: boolean;
}

/** what the sim knows of a rigid piece, for its heat */
export interface PieceInfo {
  name: string;
  mass: number;
  /** J/g/K, how well it radiates (0..1), its surface, cm2 */
  c: number;
  emissivity: number;
  area: number;
  /** what happens to it too hot (a plastic part melts), and from what temperature */
  limit?: { at: number; what: string };
  /** its heater; `local` takes the heater's body frame to the rigid piece's (glued parts share one) */
  heater?: HeaterDef & { name: string; local?: THREE.Matrix4 };
}

interface Rec {
  rb: RigidBody;
  info: PieceInfo;
  T: number;
  C: number;
  /** heat in this step, J */
  Q: number;
  told: boolean;
  /** the heater's power this step, W */
  power: number;
}

/** a furnace's chamber, where it is this step (for the drops and the pieces in it) */
export interface Zone {
  rb: RigidBody;
  T: number;
  r: number;
  y0: number;
  y1: number;
  /** world -> chamber frame */
  inv: THREE.Matrix4;
  /** chamber frame -> the rigid piece's */
  local: THREE.Matrix4 | null;
}

/** the parts' thermal numbers by what they are made of */
export const PART_HEAT: Record<string, { c: number; emissivity: number; limit?: { at: number; what: string } }> = {
  plastic: { c: 1.5, emissivity: 0.9, limit: { at: 170, what: 'PLA softens and melts' } },
  wood: { c: 1.7, emissivity: 0.9, limit: { at: 300, what: 'wood chars and catches fire' } },
  aluminium: { c: 0.9, emissivity: 0.1, limit: { at: 660, what: 'aluminium melts' } },
  steel: { c: 0.49, emissivity: 0.35, limit: { at: 1400, what: 'steel melts' } },
  foam: { c: 1.3, emissivity: 0.9, limit: { at: 100, what: 'foam shrivels and melts' } },
  cardboard: { c: 1.4, emissivity: 0.9, limit: { at: 230, what: 'cardboard catches fire' } },
  acrylic: { c: 1.47, emissivity: 0.9, limit: { at: 160, what: 'acrylic softens and melts' } },
  graphite: { c: 0.71, emissivity: 0.9, limit: { at: 2800, what: 'a clay-graphite crucible fails' } },
  ceramic: { c: 0.85, emissivity: 0.9, limit: { at: 1700, what: 'ceramic softens' } },
  glass: { c: 0.83, emissivity: 0.9, limit: { at: 820, what: 'borosilicate glass softens' } },
  electronics: { c: 1.0, emissivity: 0.9, limit: { at: 90, what: 'electronics fail' } },
};

const H_AIR = 0.001; // W/cm2/K: still air on a warm surface (10 W/m2/K)
const H_TOUCH = 0.05; // W/cm2/K: two hard pieces resting on each other (500 W/m2/K)

export class HeatSim {
  /** how much faster than real time heat flows (a furnace takes minutes to melt metal; at 10x, tens of seconds) */
  speed = 1;
  private recs = new Map<number, Rec>();
  zones: Zone[] = [];
  private zoneOf = new Map<number, Zone>();
  private tick = 0;
  private stat = { last: 0 };
  time = 0;

  constructor(
    private world: RAPIER_NS.World,
    private log: (msg: string, level?: 'info' | 'warn' | 'bad') => void,
    /** what a rigid body is (null: not a part, like the bench) */
    private lookup: (rb: RigidBody) => PieceInfo | null,
    heaters: RigidBody[],
    speed = 1,
  ) {
    this.speed = speed;
    for (const rb of heaters) {
      const r = this.rec(rb);
      if (!r || !r.info.heater) continue;
      const h = r.info.heater;
      if (h.preheated) r.T = h.set;
      if (h.chamber) {
        const z: Zone = { rb, T: r.T, r: h.chamber.r, y0: h.chamber.y0, y1: h.chamber.y1, inv: new THREE.Matrix4(), local: h.local ?? null };
        this.zones.push(z);
        this.zoneOf.set(rb.handle, z);
      }
      this.log(`heat: ${h.name}: a ${h.kind === 'furnace' ? 'furnace' : 'hot plate'} of ${h.power} W, set to ${h.set} C${h.preheated ? ' (starts hot)' : ' (starts cold: it takes a while to heat up)'}`);
    }
    this.placeZones();
  }

  private rec(rb: RigidBody): Rec | null {
    let r = this.recs.get(rb.handle);
    if (r) return r;
    const info = this.lookup(rb);
    if (!info) return null;
    r = { rb, info, T: AIR_T, C: Math.max(0.01, info.mass * info.c), Q: 0, told: false, power: 0 };
    this.recs.set(rb.handle, r);
    return r;
  }

  /** a piece's temperature (room temperature if heat hasn't reached it), C */
  tempOf(rb: RigidBody | null) {
    if (!rb) return AIR_T;
    return this.recs.get(rb.handle)?.T ?? AIR_T;
  }
  /** heat into a piece (J; out: below 0), from the drops */
  addHeat(rb: RigidBody, Q: number) {
    const r = this.rec(rb);
    if (r) r.Q += Q;
  }
  /** a part's own heater, run by its code (a library heater cartridge, a Peltier's hot side): W into
   *  this piece from now on (0: off). `key`: whose, so two on one piece add up. */
  setPower(rb: RigidBody, key: string, watts: number) {
    let m = this.powers.get(rb.handle);
    if (!m) { if (!watts) return; m = { rb, by: new Map() }; this.powers.set(rb.handle, m); }
    if (watts) m.by.set(key, watts); else m.by.delete(key);
    if (!m.by.size) this.powers.delete(rb.handle);
  }
  private powers = new Map<number, { rb: RigidBody; by: Map<string, number> }>();
  /** is this piece tracked (does heat reach it)? */
  tracked(rb: RigidBody) {
    return this.recs.has(rb.handle);
  }

  /** the furnace chamber a point is in, if any */
  zoneAt(x: number, y: number, z: number): Zone | null {
    for (const zn of this.zones) {
      const e = zn.inv.elements;
      const lx = e[0] * x + e[4] * y + e[8] * z + e[12];
      const ly = e[1] * x + e[5] * y + e[9] * z + e[13];
      const lz = e[2] * x + e[6] * y + e[10] * z + e[14];
      if (ly >= zn.y0 && ly <= zn.y1 && lx * lx + lz * lz <= zn.r * zn.r) return zn;
    }
    return null;
  }

  private placeZones() {
    for (const z of this.zones) {
      const t = z.rb.translation(), q = z.rb.rotation();
      z.inv.compose(new THREE.Vector3(t.x, t.y, t.z), new THREE.Quaternion(q.x, q.y, q.z, q.w), new THREE.Vector3(1, 1, 1));
      if (z.local) z.inv.multiply(z.local);
      z.inv.invert();
      z.T = this.recs.get(z.rb.handle)?.T ?? AIR_T;
    }
  }

  /** On by dt (s, of the run): heaters, the air, touching pieces, furnaces' glow; then each piece's
   *  temperature from the heat it got. */
  step(dt: number) {
    this.time += dt;
    const sp = this.speed, h = dt * sp;
    this.tick++;
    // 1. heaters: as much power as the thermostat lets through (full until 5 K short of the setting)
    for (const r of this.recs.values()) {
      r.power = 0;
      const ht = r.info.heater;
      if (!ht) continue;
      r.power = ht.power * Math.max(0, Math.min(1, (ht.set - r.T) / 5));
      r.Q += r.power * h;
    }
    for (const pw of this.powers.values()) {
      const r = this.rec(pw.rb);
      if (!r) continue;
      let W = 0;
      for (const v of pw.by.values()) W += v;
      r.Q += W * h;
      r.power += W;
    }
    // 2. the air: a warm piece loses heat from its surface (moving air and its own glow); a furnace
    //    loses it through its lining and its open top
    for (const r of this.recs.values()) {
      const Tk = r.T + 273.15, Ta = AIR_T + 273.15;
      const z = this.zoneOf.get(r.rb.handle);
      if (z && r.info.heater?.chamber) {
        // (the open top: a crucible standing in it hides about half the glowing lining)
        const open = 0.5 * Math.PI * z.r * z.r;
        r.Q -= ((r.info.heater.ua ?? 1) * (r.T - AIR_T) + r.info.emissivity * SIGMA * (Tk ** 4 - Ta ** 4) * open) * h;
        continue;
      }
      const inZ = this.zoneAtBody(r.rb);
      const amb = inZ ? inZ.T : AIR_T, Tb = amb + 273.15;
      // (in a furnace: the chamber's glow and hot air, on most of it)
      const A = r.info.area * (inZ ? 0.8 : 0.7);
      let q = (H_AIR * (r.T - amb) + r.info.emissivity * SIGMA * (Tk ** 4 - Tb ** 4)) * A * h;
      // (never past the surroundings' temperature in one go: a small piece at a fast heat setting)
      const most = 0.5 * r.C * Math.abs(r.T - amb);
      if (Math.abs(q) > most) q = Math.sign(q) * most;
      r.Q -= q;
      if (inZ) { const zr = this.recs.get(inZ.rb.handle); if (zr) zr.Q += q; }
    }
    // 3. pieces touching: each pair once, heat by their difference (a pot on a hot plate, a crucible
    //    in tongs); the one heat hasn't reached yet joins in when something hot touches it
    if (this.tick % 2 === 0) this.contacts(h * 2);
    // 4. temperatures
    for (const r of this.recs.values()) {
      r.T += r.Q / r.C;
      r.Q = 0;
      if (!isFinite(r.T)) r.T = AIR_T;
      const lim = r.info.limit;
      if (lim && !r.told && r.T >= lim.at) {
        r.told = true;
        this.log(`heat: ${r.info.name} is at ${Math.round(r.T)} C: ${lim.what} at about ${lim.at} C. In real life it would be ruined (here it keeps its shape).`, 'warn');
      }
    }
    this.placeZones();
    if (this.time - this.stat.last >= 5) this.report();
  }

  private zoneAtBody(rb: RigidBody) {
    if (!this.zones.length) return null;
    const c = rb.worldCom();
    const z = this.zoneAt(c.x, c.y, c.z);
    return z && z.rb.handle !== rb.handle ? z : null;
  }

  private seenPair = new Set<string>();
  private contacts(h: number) {
    const w = this.world;
    this.seenPair.clear();
    const list = [...this.recs.values()];
    for (const r of list) {
      // (only from a piece warmer or colder than the room: nothing flows between two at room temperature)
      if (Math.abs(r.T - AIR_T) < 0.5 && !r.info.heater) continue;
      for (let i = 0; i < r.rb.numColliders(); i++) {
        const c1 = r.rb.collider(i);
        w.contactPairsWith(c1, (c2) => {
          const rb2 = c2.parent();
          if (!rb2 || rb2.handle === r.rb.handle) return;
          const key = r.rb.handle < rb2.handle ? `${r.rb.handle}:${rb2.handle}:${c1.handle}:${c2.handle}` : `${rb2.handle}:${r.rb.handle}:${c2.handle}:${c1.handle}`;
          if (this.seenPair.has(key)) return;
          this.seenPair.add(key);
          let pts = 0;
          w.contactPair(c1, c2, (m) => {
            for (let k = 0; k < m.numContacts(); k++) if (m.contactDist(k) < 0.05) pts++;
          });
          if (!pts) return;
          const o = this.rec(rb2);
          if (!o) return;
          // (the touching area: a few cm2 a contact point, as much as 100 between two shapes)
          const A = Math.min(100, pts * 4);
          const Cr = (r.C * o.C) / (r.C + o.C);
          // (never more than evens them out halfway in one go, however fast heat is set to flow)
          const q = Math.max(-0.5, Math.min(0.5, (H_TOUCH * A * h) / Cr)) * Cr * (r.T - o.T);
          r.Q -= q;
          o.Q += q;
        });
      }
    }
  }

  /** what heat is doing, for the log */
  private report() {
    this.stat.last = this.time;
    const hot = [...this.recs.values()].filter((r) => Math.abs(r.T - AIR_T) >= 1).sort((a, b) => b.T - a.T).slice(0, 6);
    if (!hot.length) return;
    console.info(`[heat] t=${this.time.toFixed(1)} s${this.speed !== 1 ? ` (heat ${this.speed}x faster)` : ''}: ${hot.map((r) => `${r.info.name} ${Math.round(r.T)} C${r.info.heater ? ` (${Math.round(r.power)} W)` : ''}`).join(', ')}`);
  }

  /** each tracked piece's temperature, for the readouts: [name, C, heater power or null] */
  readings() {
    return [...this.recs.values()].map((r) => ({ name: r.info.name, T: r.T, power: r.info.heater || this.powers.has(r.rb.handle) ? r.power : null, rb: r.rb }));
  }
}
