// Air drag on everything that moves: F = 1/2 rho Cd A v^2, against its motion, at its centre of
// mass. A (cm2) is how much of the piece faces the way it's going: its box (in its own frame, from
// its shapes) seen from that direction. Cd by shape, as measured on real ones and taken onto that
// box's face: a ball 0.47 of its circle (0.37 of the box), a cylinder about 0.85 (side on 1.0,
// end on 0.9 of its circle), anything boxy 1.05. Each piece's box is measured once, again only if
// its shapes change (glue breaking, a cast piece). Turning keeps its old small drag (angular
// damping 0.05 a second, set where the bodies are made).
import type RAPIER_NS from '@dimforge/rapier3d-compat';

type R = typeof RAPIER_NS;
/** air at 20 C, g/cm3 */
export const AIR_RHO = 1.204e-3;

interface Drag {
  /** its shapes when measured (a change: measure again) */
  n: number;
  /** its box's size in its own frame, cm */
  sx: number; sy: number; sz: number;
  /** Cd taken onto the box's face */
  f: number;
  name: string;
}

const CD = { ball: 0.47 * (Math.PI / 4), cylinder: 0.85, box: 1.05, other: 0.8 };

export class AirDrag {
  on = true;
  private info = new Map<number, Drag>();
  private seen = new Set<number>();
  private steps = 0;
  private told = false;
  /** (debug) the most it took off any piece in the last step, g*cm/s, and which */
  lastMost = { impulse: 0, name: '' };

  constructor(private R: R, private world: RAPIER_NS.World, private dt: number, private log: (s: string) => void, private nameOf: (rb: RAPIER_NS.RigidBody) => string) {}

  /** A piece's box in its own frame, from its shapes (each turned into that frame). */
  private measure(rb: RAPIER_NS.RigidBody): Drag {
    const R = this.R;
    const bp = rb.translation(), bq = rb.rotation();
    // the body's turn, undone: q* = (-x, -y, -z, w)
    const iq = { x: -bq.x, y: -bq.y, z: -bq.z, w: bq.w };
    const turn = (q: { x: number; y: number; z: number; w: number }, x: number, y: number, z: number) => {
      // v' = q v q*
      const ix = q.w * x + q.y * z - q.z * y, iy = q.w * y + q.z * x - q.x * z, iz = q.w * z + q.x * y - q.y * x, iw = -q.x * x - q.y * y - q.z * z;
      return [ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y, iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z, iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x];
    };
    const mul = (a: typeof iq, b: typeof iq) => ({
      x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
      z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w, w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    });
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let fSum = 0, vSum = 0, n = 0;
    for (let i = 0; i < rb.numColliders(); i++) {
      const c = rb.collider(i);
      if (c.isSensor()) continue;
      n++;
      const t = c.shapeType();
      const cp = c.translation(), cq = c.rotation();
      const off = turn(iq, cp.x - bp.x, cp.y - bp.y, cp.z - bp.z);
      const lq = mul(iq, cq);
      // its own corners (a ball's and a cylinder's: their boxes), or an imported piece's points
      let pts: number[] = [];
      let vol = 0, f = CD.other;
      if (t === R.ShapeType.Cuboid) {
        const e = c.halfExtents()!;
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) pts.push(sx * e.x, sy * e.y, sz * e.z);
        vol = 8 * e.x * e.y * e.z; f = CD.box;
      } else if (t === R.ShapeType.Cylinder) {
        const h = c.halfHeight(), r = c.radius();
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) pts.push(sx * r, sy * h, sz * r);
        vol = Math.PI * r * r * 2 * h; f = CD.cylinder;
      } else if (t === R.ShapeType.Ball) {
        const r = c.radius();
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) pts.push(sx * r, sy * r, sz * r);
        vol = (4 / 3) * Math.PI * r ** 3; f = CD.ball;
      } else {
        const verts = (c.shape as any).vertices as Float32Array | undefined;
        if (verts && verts.length) pts = Array.from(verts);
        else { const r = 1; for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) pts.push(sx * r, sy * r, sz * r); }
        let a = [Infinity, Infinity, Infinity], b = [-Infinity, -Infinity, -Infinity];
        for (let k = 0; k < pts.length; k += 3) for (let j = 0; j < 3; j++) { a[j] = Math.min(a[j], pts[k + j]); b[j] = Math.max(b[j], pts[k + j]); }
        vol = Math.max(1e-6, (b[0] - a[0]) * (b[1] - a[1]) * (b[2] - a[2]) * 0.5);
      }
      for (let k = 0; k < pts.length; k += 3) {
        const p = turn(lq, pts[k], pts[k + 1], pts[k + 2]);
        for (let j = 0; j < 3; j++) {
          lo[j] = Math.min(lo[j], p[j] + off[j]);
          hi[j] = Math.max(hi[j], p[j] + off[j]);
        }
      }
      fSum += f * vol;
      vSum += vol;
    }
    const size = (j: number) => (hi[j] > lo[j] ? hi[j] - lo[j] : 0);
    return { n: rb.numColliders(), sx: size(0), sy: size(1), sz: size(2), f: vSum > 0 ? fSum / vSum : CD.other, name: this.nameOf(rb) };
  }

  /** Before the engine's step: each moving piece slowed by the air it pushes through. */
  step() {
    if (!this.on) return;
    this.steps++;
    this.lastMost.impulse = 0;
    const prune = this.steps % 240 === 0;
    if (prune) this.seen.clear();
    this.world.bodies.forEach((rb) => {
      if (!rb.isDynamic() || rb.numColliders() === 0) return;
      let d = this.info.get(rb.handle);
      if (!d || d.n !== rb.numColliders()) {
        d = this.measure(rb);
        this.info.set(rb.handle, d);
      }
      if (prune) this.seen.add(rb.handle);
      const v = rb.linvel();
      const s = Math.hypot(v.x, v.y, v.z);
      if (s < 0.5) return; // (half a cm a second: nothing to speak of)
      // which way it's going in its own frame, and its face that way
      const q = rb.rotation();
      const iq = { x: -q.x, y: -q.y, z: -q.z, w: q.w };
      const ix = iq.w * v.x + iq.y * v.z - iq.z * v.y, iy = iq.w * v.y + iq.z * v.x - iq.x * v.z, iz = iq.w * v.z + iq.x * v.y - iq.y * v.x, iw = -iq.x * v.x - iq.y * v.y - iq.z * v.z;
      const ux = ix * q.w + iw * q.x + iy * q.z - iz * q.y, uy = iy * q.w + iw * q.y + iz * q.x - ix * q.z, uz = iz * q.w + iw * q.z + ix * q.y - iy * q.x;
      const area = (Math.abs(ux) * d.sy * d.sz + Math.abs(uy) * d.sx * d.sz + Math.abs(uz) * d.sx * d.sy) / s;
      // F = 1/2 rho Cd A v^2 (g*cm/s^2); over one step, never more than half its speed (a light
      // wide thing at speed would otherwise be thrown backwards in one step)
      let j = 0.5 * AIR_RHO * d.f * area * s * s * this.dt;
      j = Math.min(j, 0.5 * rb.mass() * s);
      if (!(j > 0)) return;
      rb.applyImpulse({ x: (-v.x / s) * j, y: (-v.y / s) * j, z: (-v.z / s) * j }, true);
      if (j > this.lastMost.impulse) { this.lastMost.impulse = j; this.lastMost.name = d.name; }
    });
    if (prune) for (const h of [...this.info.keys()]) if (!this.seen.has(h)) this.info.delete(h);
    if (!this.told && this.steps > 1) {
      this.told = true;
      const list = [...this.info.values()];
      if (list.length) {
        const say = list.slice(0, 6).map((d) => `${d.name} ${d.sx.toFixed(1)}x${d.sy.toFixed(1)}x${d.sz.toFixed(1)} cm, Cd ${d.f.toFixed(2)}`).join('; ');
        this.log(`[air] drag on ${list.length} moving piece${list.length > 1 ? 's' : ''}: ${say}${list.length > 6 ? '; ...' : ''}`);
      }
    }
  }

  /** (debug) each moving piece's box and Cd, and its speed falling through still air at the end */
  table(g = 981) {
    const out: string[] = [];
    this.world.bodies.forEach((rb) => {
      const d = this.info.get(rb.handle);
      if (!d) return;
      const down = d.sx * d.sz; // (falling as it sits now: its underside)
      const vt = Math.sqrt((2 * rb.mass() * g) / (AIR_RHO * d.f * Math.max(down, 1e-6)));
      out.push(`${d.name}: ${rb.mass().toFixed(1)} g, box ${d.sx.toFixed(1)}x${d.sy.toFixed(1)}x${d.sz.toFixed(1)} cm, Cd ${d.f.toFixed(2)}, falls at most ${(vt / 100).toFixed(1)} m/s`);
    });
    return out;
  }
}
