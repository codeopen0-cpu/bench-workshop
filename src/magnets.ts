// Magnets: permanent magnets pull or push each other and turn to line up (as dipoles), and pull steel.
// Stepped before the physics engine's own step, as steady forces on the bodies (kicks.ts, pushAt): the
// engine works them in together with the contacts, so a magnet presses steel on as hard as it pulls
// (and a fridge magnet's friction holds it up a wall), without the contact taking it for a collision.
//
// Magnet to magnet: the dipole-dipole force and twist (exact far off). Close up a dipole's force grows
// without limit, but a real pair's doesn't: it is held to the pair's touching pull, falling off as the
// gap between their faces opens.
// Magnet to steel: the steel is magnetised by the magnet and pulled toward it: the magnet's pull when
// touching (as sold, "pull force" onto a thick plate), falling off fast as a gap opens, less off the
// poles than on them, and less on a small piece than on a thick plate.
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { pushAt, pushTwist } from './kicks';
import { safeContact } from './lib/contact';
import { invInertia } from './mechanics';
import { GRAVITY } from './parts/types';

type RB = RAPIER_NS.RigidBody;
type Col = RAPIER_NS.Collider;

const MU0 = 4e-7 * Math.PI;
const N = 1e5; // newtons -> g*cm/s^2
const NM = 1e7; // N*m -> g*cm^2/s^2
/** gaps under this (cm) are touching: from then on the magnet holds on (see hold()) */
const TOUCH = 0.01;
/** a magnet's grip sideways on what it holds (its nickel on steel) */
const GRIP = 0.4;

export interface MagnetBody {
  name: string;
  rb: RB;
  /** where it is and which way its north pole points, in the rigid body's frame */
  at: THREE.Vector3;
  axis: THREE.Vector3;
  moment: number; // A*m^2
  pull: number; // N
  reach: number; // cm
  cols: Col[];
  /** how far its shapes reach from `at`, cm */
  r: number;
}

export interface SteelBody {
  name: string;
  rb: RB;
  at: THREE.Vector3;
  vol: number; // cm^3
  cols: Col[];
  r: number;
}

interface Hold {
  joint: RAPIER_NS.ImpulseJoint;
  A: RB;
  B: RB;
  names: [string, string];
  /** how hard it holds, g*cm/s^2 */
  F: number;
  seen: number;
  /** the one its load is read from, and its way away from the other (in its own frame) */
  probe: RB | null;
  away: THREE.Vector3;
  awayLocal: THREE.Vector3 | null;
  v0: THREE.Vector3;
  load: number;
  side: number;
}

const fall = (g: number, l: number) => (1 + g / l) ** -4 * (1 + g / (4 * l)) ** -3;

export class MagnetSim {
  /** what each magnet is holding (`${magnet}|${steel}`), for the log when it picks up or lets go */
  private stuck = new Set<string>();
  private told = new Set<string>();
  private steps = 0;
  /** what each magnet holds on to (touching), by `${magnet body}|${other body}` */
  private holds = new Map<string, Hold>();
  /** our joints (not counted as the held piece's own) */
  private ours = new Set<number>();
  /** just let go: no taking hold again until this step */
  private cool = new Map<string, number>();

  constructor(
    private R: typeof RAPIER_NS,
    private world: RAPIER_NS.World,
    public magnets: MagnetBody[],
    public steel: SteelBody[],
    private dt: number,
    private log: (msg: string, level?: 'info' | 'warn' | 'bad') => void,
  ) {
    // (a magnet snaps steel onto itself fast: the contact looks ahead 1 cm for these, or a piece
    //  arriving at 60 cm/s went through a 1 mm plate between two steps before its contact was seen)
    for (const b of [...magnets, ...steel]) if (b.rb.isDynamic()) b.rb.setSoftCcdPrediction(1);
    console.info(`[magnets] ${magnets.length} magnets (${magnets.map((m) => `${m.name}: ${m.pull} N, ${m.moment.toFixed(3)} A*m^2`).join('; ')}), ${steel.length} steel pieces (${steel.map((s) => `${s.name} ${s.vol.toFixed(2)} cm^3`).join(', ')})`);
  }

  private where(rb: RB, local: THREE.Vector3) {
    const t = rb.translation(), q = rb.rotation();
    return local.clone().applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w)).add(new THREE.Vector3(t.x, t.y, t.z));
  }
  private way(rb: RB, local: THREE.Vector3) {
    const q = rb.rotation();
    return local.clone().applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w));
  }
  private velAt(rb: RB, p: THREE.Vector3) {
    if (!rb.isDynamic()) return new THREE.Vector3();
    const v = rb.linvel(), w = rb.angvel(), c = rb.worldCom();
    return new THREE.Vector3(v.x, v.y, v.z).add(new THREE.Vector3(w.x, w.y, w.z).cross(new THREE.Vector3(p.x - c.x, p.y - c.y, p.z - c.z)));
  }
  private inv(rb: RB) {
    return rb.isDynamic() ? 1 / Math.max(1e-6, rb.mass()) : 0;
  }
  /** 1 / the mass a push at p along d (unit) moves: what the push meets there, turning included */
  private effInv(rb: RB, p: THREE.Vector3, d: THREE.Vector3) {
    if (!rb.isDynamic()) return 0;
    const c = rb.worldCom();
    const k = new THREE.Vector3(p.x - c.x, p.y - c.y, p.z - c.z).cross(d);
    const kk = k.lengthSq();
    return 1 / Math.max(1e-6, rb.mass()) + (kk > 1e-12 ? kk * invInertia(rb, k.normalize()) : 0);
  }
  /** the nearest points between two sets of shapes, if within `within` cm */
  private nearest(a: Col[], b: Col[], within: number) {
    let best: RAPIER_NS.ShapeContact | null = null, ba: Col | null = null, bb: Col | null = null;
    for (const ca of a)
      for (const cb of b) {
        if (!ca.isValid() || !cb.isValid()) continue;
        const c = safeContact(ca, cb, within);
        if (c && (!best || c.distance < best.distance)) { best = c; ba = ca; bb = cb; }
      }
    return best ? { c: best, ca: ba!, cb: bb! } : null;
  }
  /** where the pull acts: on B's surface nearest A's middle (`from`), and on A's surface nearest that.
   *  (The nearest points of two flat faces are any of them, often a corner: pulled there, a plate
   *  under a magnet tipped up by its corner instead of lifting.) */
  private grips(n: { c: RAPIER_NS.ShapeContact; ca: Col; cb: Col }, from: THREE.Vector3) {
    const pb = n.cb.projectPoint(from, false)?.point ?? n.c.point2;
    const pa = n.ca.projectPoint(pb, false)?.point ?? n.c.point1;
    return { pa: new THREE.Vector3(pa.x, pa.y, pa.z), pb: new THREE.Vector3(pb.x, pb.y, pb.z) };
  }

  /** Pulls B (at pb) toward A (at pa) along -n (n: out of A, toward B) with up to F (g*cm/s^2).
   *  Across a gap: F, but no more than closes half the gap within this step (so nothing jumps through
   *  the magnet: it arrives, and the contact takes over).
   *  Touching, it holds on with a joint instead (see hold()): the physics engine's contacts are a little
   *  soft, and a light magnet's pull given as a force (14 N on 2 g) went straight through them. */
  private pull(key: string, names: [string, string], A: RB, B: RB, pa: THREE.Vector3, pb: THREE.Vector3, n: THREE.Vector3, F: number, dist: number) {
    const h = this.holds.get(key);
    if (h) {
      h.F = F;
      h.seen = this.steps;
      return;
    }
    const g = Math.max(0, dist);
    if (g <= TOUCH) {
      if ((this.cool.get(key) ?? 0) <= this.steps) this.hold(key, names, A, B, pa, pb, n, F);
      return;
    }
    const dt = this.dt;
    const rel = this.velAt(B, pb).sub(this.velAt(A, pa));
    const vn = rel.dot(n); // (+: coming apart)
    const kn = this.effInv(A, pa, n) + this.effInv(B, pb, n);
    if (kn <= 0) return;
    // (half the gap per step at most: arriving at full speed, a thin plate was passed clean through
    //  before the contact saw it)
    const fn = Math.min(F, Math.max(0, (0.5 * g) / dt + vn) / kn / dt);
    const f = n.clone().multiplyScalar(-fn);
    if (B.isDynamic()) pushAt(B, f, pb, dt);
    if (A.isDynamic()) pushAt(A, f.clone().negate(), pa, dt);
  }

  /** Touching: a joint keeps them from coming apart (a rope from the point it touches on one to the
   *  point on the other: they can still roll and swivel on each other, and the contact keeps them from
   *  going into each other), solved by the engine together with everything else. Each step after, the
   *  load on it is worked out (after()); past the magnet's pull it lets go. */
  private hold(key: string, names: [string, string], A: RB, B: RB, pa: THREE.Vector3, pb: THREE.Vector3, n: THREE.Vector3, F: number) {
    const local = (rb: RB, p: THREE.Vector3) => {
      const t = rb.translation(), q = rb.rotation();
      return p.clone().sub(new THREE.Vector3(t.x, t.y, t.z)).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w).invert());
    };
    const la = local(A, pa), lb = local(B, pb);
    // which one the load is read from: one moving freely, with no joints of its own (a magnet held on a
    // fixed steel wall: the magnet; a steel piece under a magnet: the steel)
    const free = (rb: RB) => {
      if (!rb.isDynamic()) return false;
      let other = 0;
      this.world.impulseJoints.forEachJointHandleAttachedToRigidBody(rb.handle, (jh) => { if (!this.ours.has(jh)) other++; });
      return other === 0;
    };
    const probe = free(B) ? B : free(A) ? A : null;
    const joint = this.world.createImpulseJoint(this.R.JointData.rope(Math.max(0.002, pa.distanceTo(pb) + 0.002), la, lb), A, B, true);
    joint.setContactsEnabled(true);
    this.holds.set(key, { joint, A, B, names, F, seen: this.steps, probe, away: probe === B ? n.clone() : n.clone().negate(), awayLocal: null, v0: new THREE.Vector3(), load: 0, side: 0 });
    this.ours.add(joint.handle);
    const h = this.holds.get(key)!;
    if (probe) {
      const q = probe.rotation();
      h.awayLocal = h.away.clone().applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w).invert());
    }
    console.info(`[magnets] ${names[0]} holds ${names[1]} (${(F / N).toFixed(2)} N to pull off; load read on ${probe === B ? names[1] : probe === A ? names[0] : 'neither: it just holds'})`);
  }

  private release(key: string, why: string) {
    const h = this.holds.get(key);
    if (!h) return;
    if (h.joint.isValid()) this.world.removeImpulseJoint(h.joint, true);
    this.ours.delete(h.joint.handle);
    this.holds.delete(key);
    console.info(`[magnets] ${h.names[0]} let go of ${h.names[1]} at ${(this.steps * this.dt).toFixed(2)} s: ${why}`);
  }

  /** Right before the engine's step: each held piece's speed (its load is read from the change). */
  beforeWorld() {
    for (const h of this.holds.values())
      if (h.probe) {
        const v = h.probe.linvel();
        h.v0.set(v.x, v.y, v.z);
      }
  }

  /** After the engine's step: the load on each hold, from its piece's motion. What pulled on the piece
   *  from its magnet = its mass x its change of speed - its weight - what else touched it - our own
   *  pushes. Pulled harder than the magnet's pull, it comes away; slid harder than the magnet's grip,
   *  it slides (lets go and takes hold again where it is). (Averaged over a few steps: a knock is a big
   *  load for a moment.) */
  after() {
    const dt = this.dt;
    for (const [key, h] of [...this.holds]) {
      if (h.seen < this.steps) { this.release(key, 'no longer near'); continue; }
      if (!h.probe || !h.awayLocal) continue;
      const rb = h.probe, m = rb.mass();
      const v = rb.linvel();
      const T = new THREE.Vector3(v.x, v.y, v.z).sub(h.v0).multiplyScalar(m / dt);
      T.y += m * GRAVITY * rb.gravityScale();
      const uf = rb.userForce();
      T.sub(new THREE.Vector3(uf.x, uf.y, uf.z));
      // what else touched it this step (the bench under a plate a magnet is lifting)
      const partner = rb === h.A ? h.B : h.A;
      for (let i = 0; i < rb.numColliders(); i++) {
        const c = rb.collider(i);
        this.world.contactPairsWith(c, (o) => {
          const op = o.parent();
          if (op && (op.handle === partner.handle || op.handle === rb.handle)) return;
          this.world.contactPair(c, o, (man, flipped) => {
            let imp = 0;
            for (let k = 0; k < man.numContacts(); k++) imp += man.contactImpulse(k);
            if (!imp) return;
            const nn = man.normal();
            // (the normal points out of the first shape: it pushes the first one back along -normal)
            const s = (flipped ? 1 : -1) * imp / dt;
            T.sub(new THREE.Vector3(nn.x * s, nn.y * s, nn.z * s));
          });
        });
      }
      const q = rb.rotation();
      const away = h.awayLocal.clone().applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w));
      const pullOff = -T.dot(away); // (the magnet's side pulls it back with this: the load)
      const side = T.addScaledVector(away, T.dot(away) * -1).length();
      h.load = 0.6 * h.load + 0.4 * pullOff;
      h.side = 0.6 * h.side + 0.4 * side;
      if (h.load > h.F) {
        this.cool.set(key, this.steps + 24);
        this.release(key, `pulled off (${(h.load / N).toFixed(2)} N, holds ${(h.F / N).toFixed(2)} N)`);
      } else if (h.side > GRIP * h.F + 0.05 * N) {
        this.cool.set(key, this.steps + 2);
        this.release(key, `slid (${(h.side / N).toFixed(2)} N sideways, grips ${((GRIP * h.F) / N).toFixed(2)} N)`);
      }
    }
  }

  /** A magnet's twist toward lining up with the field it's in: at most what lines it up within this
   *  step (a small magnet is light to turn and the twist close up is strong: given all at once it would
   *  swing past further each step) */
  private twist(rb: RB, T: THREE.Vector3, m: THREE.Vector3, B: THREE.Vector3) {
    const none = new THREE.Vector3();
    if (!rb.isDynamic()) return none;
    const t = T.length();
    if (t < 1e-12 || B.lengthSq() < 1e-30) return none;
    const k = T.clone().divideScalar(t);
    const off = m.angleTo(B); // (how far from lined up)
    const w = rb.angvel();
    const toward = new THREE.Vector3(w.x, w.y, w.z).dot(k);
    const ii = invInertia(rb, k);
    if (ii <= 0) return none;
    const most = Math.max(0, (0.5 * off) / this.dt - toward) / ii / this.dt;
    return k.multiplyScalar(Math.min(t, most));
  }

  step() {
    this.steps++;
    const M = this.magnets;
    // (last step's forces off: each step's are worked out afresh)
    const seen = new Set<number>();
    for (const b of [...M, ...this.steel])
      if (!seen.has(b.rb.handle) && b.rb.isDynamic()) {
        seen.add(b.rb.handle);
        b.rb.resetForces(false);
        b.rb.resetTorques(false);
      }
    // magnet to magnet
    for (let i = 0; i < M.length; i++)
      for (let j = i + 1; j < M.length; j++) {
        const a = M[i], b = M[j];
        if (a.rb.handle === b.rb.handle || (!a.rb.isDynamic() && !b.rb.isDynamic())) continue;
        const pa = this.where(a.rb, a.at), pb = this.where(b.rb, b.at);
        const d = pb.clone().sub(pa);
        const r = d.length();
        if (r < 1e-4) continue;
        const rm = r / 100;
        // (far off, under a hundredth of a gram-force: nothing)
        if ((3 * MU0 * a.moment * b.moment) / (2 * Math.PI * rm ** 4) < 1e-4) continue;
        const u = d.divideScalar(r);
        const ma = this.way(a.rb, a.axis).multiplyScalar(a.moment), mb = this.way(b.rb, b.axis).multiplyScalar(b.moment);
        const au = ma.dot(u), bu = mb.dot(u);
        // the force on b (N): 3 mu0 / (4 pi r^4) [ (ma.u) mb + (mb.u) ma + (ma.mb) u - 5 (ma.u)(mb.u) u ]
        const F = mb.clone().multiplyScalar(au).addScaledVector(ma, bu).addScaledVector(u, ma.dot(mb) - 5 * au * bu).multiplyScalar((3 * MU0) / (4 * Math.PI * rm ** 4));
        // the twists (N*m): each one's moment across the other's field, B = mu0 / (4 pi r^3) [3 (m.u) u - m]
        const k3 = MU0 / (4 * Math.PI * rm ** 3);
        const Ba = u.clone().multiplyScalar(3 * au).sub(ma).multiplyScalar(k3); // a's field at b
        const Bb = u.clone().multiplyScalar(3 * bu).sub(mb).multiplyScalar(k3); // b's field at a
        const Tb = mb.clone().cross(Ba), Ta = ma.clone().cross(Bb);
        // close up: no more than the pair's touching pull, less as the gap between them opens
        const l = (a.reach + b.reach) / 2;
        let g = r - a.r - b.r;
        let near: ReturnType<MagnetSim['nearest']> = null;
        if (g < 6 * l) {
          near = this.nearest(a.cols, b.cols, 6 * l);
          if (near) g = near.c.distance;
        }
        const dist = g;
        g = Math.max(0, g);
        const most = Math.min(a.pull, b.pull) * (1 + g / l) ** -4;
        const f = F.length();
        const s = f > most ? most / f : 1;
        const together = -F.dot(u) > 0;
        const key = `${a.rb.handle}|${b.rb.handle}`;
        if (this.holds.has(key)) {
          // stuck together: they stay as they are (the joint and the contact hold them; real magnets
          // stuck together don't turn about on each other) until something pulls them apart harder
          // than their touching pull
          this.pull(key, [a.name, b.name], a.rb, b.rb, pa, pb, u, Math.min(a.pull, b.pull) * N, 0);
          this.note(a.name, b.name, 0, Math.min(a.pull, b.pull), 'pulls');
          continue;
        }
        if (together && near) {
          // pulling together, close: along the line between their nearest points (held on once touching)
          const n = new THREE.Vector3(near.c.normal1.x, near.c.normal1.y, near.c.normal1.z).normalize();
          const { pa: p1, pb: p2 } = this.grips(near, pa);
          this.pull(key, [a.name, b.name], a.rb, b.rb, p1, p2, n, f * s * N, dist);
        } else {
          let s2 = s;
          if (!together) {
            // pushing apart: no faster than the push could make them in all (its energy: the touching
            // push over about a third of its reach). Given a whole step's worth close up, two magnets
            // forced together like to like flew apart at 30 m/s.
            const kn = this.inv(a.rb) + this.inv(b.rb);
            const vsep = this.velAt(b.rb, pb).sub(this.velAt(a.rb, pa)).dot(u);
            const vmax = Math.sqrt((2 * kn * most * N * l) / 3);
            const J = f * s * N * this.dt;
            if (kn > 0 && J > 0) s2 = s * Math.min(1, Math.max(0, vmax - vsep) / kn / J);
          }
          const f2 = F.multiplyScalar(s2 * N);
          if (b.rb.isDynamic()) pushAt(b.rb, f2, pb, this.dt);
          if (a.rb.isDynamic()) pushAt(a.rb, f2.clone().negate(), pa, this.dt);
        }
        const tb = this.twist(b.rb, Tb.multiplyScalar(s * NM), mb, Ba);
        if (tb.lengthSq()) pushTwist(b.rb, tb, this.dt, pb);
        const ta = this.twist(a.rb, Ta.multiplyScalar(s * NM), ma, Bb);
        if (ta.lengthSq()) pushTwist(a.rb, ta, this.dt, pa);
        this.note(a.name, b.name, g, f * s, together ? 'pulls' : 'pushes');
      }
    // magnet to steel
    for (const m of M)
      for (const st of this.steel) {
        if (m.rb.handle === st.rb.handle || (!m.rb.isDynamic() && !st.rb.isDynamic())) continue;
        const pm = this.where(m.rb, m.at);
        const reachOut = 6 * m.reach;
        if (pm.distanceTo(this.where(st.rb, st.at)) - m.r - st.r > reachOut) continue;
        const near = this.nearest(m.cols, st.cols, reachOut);
        if (!near) continue;
        const c = near.c;
        const g = Math.max(0, c.distance);
        const { pa: p1, pb: p2 } = this.grips(near, pm);
        const n = new THREE.Vector3(c.normal1.x, c.normal1.y, c.normal1.z).normalize(); // out of the magnet
        // on a pole it pulls hardest; off to the side, a quarter as hard (a dipole's field, squared)
        const dir = p2.clone().sub(pm);
        const cos = dir.lengthSq() > 1e-10 ? dir.normalize().dot(this.way(m.rb, m.axis)) : 1;
        const poles = (1 + 3 * cos * cos) / 4;
        // a small piece is pulled less than a thick plate (as much steel as the magnet's reach, about half)
        const size = st.vol / (st.vol + m.reach ** 3);
        const F = m.pull * poles * size * fall(g, m.reach);
        if (F < 1e-5) continue;
        this.pull(`${m.rb.handle}|${st.rb.handle}`, [m.name, st.name], m.rb, st.rb, p1, p2, n, F * N, c.distance);
        this.note(m.name, st.name, g, F, 'holds');
      }
  }

  /** the log: when a magnet takes hold of something, and when it comes away again */
  private note(a: string, b: string, g: number, F: number, how: 'pulls' | 'pushes' | 'holds') {
    const k = `${a}|${b}`;
    const on = g <= 0.05 && how !== 'pushes';
    if (on === this.stuck.has(k)) return;
    if (on) {
      this.stuck.add(k);
      console.info(`[magnets] ${a} took hold of ${b} at ${(this.steps * this.dt).toFixed(2)} s: ${F.toFixed(2)} N`);
      if (!this.told.has(k)) {
        this.told.add(k);
        this.log(`${a} took hold of ${b} (${F.toFixed(1)} N to pull it off)`);
      }
    } else {
      this.stuck.delete(k);
      console.info(`[magnets] ${b} came away from ${a} at ${(this.steps * this.dt).toFixed(2)} s (gap ${g.toFixed(2)} cm)`);
    }
  }
}
