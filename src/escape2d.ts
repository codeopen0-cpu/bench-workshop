// A pendulum clock's escapement as real shapes: the escape wheel's teeth and the anchor's two pallets,
// in the wheel's plane, and where they touch. (No three.js here: the part builds its look and its
// colliders from these same outlines, and elastic.ts pushes the wheel and the pendulum apart wherever
// a tooth meets a pallet, so locking, the push, the drop and the recoil all come from the shapes.)
//
// The plane: x across, z up (the part's own x and z); a wheel point at polar angle psi (from +z
// towards +x) and radius r is (r sin psi, r cos psi). Turning a body by a about +y adds a to psi.
//
// The teeth are thin spikes; each pallet is a bar pointing at the wheel's centre with a pointed tip,
// the same both sides (so it works whichever way the train turns the wheel). Its sides are the
// locking faces (a tooth resting on one holds the wheel while the pendulum swings on: a deadbeat),
// its sloping tip the impulse faces (the tooth sliding off the tip pushes the pallet out, and with it
// the pendulum). Each pallet's bar moves along the wheel's radius as the anchor rocks: it sits where
// the line from the arbor meets the wheel's radius at right angles.
export type P2 = [number, number];

export interface EscGeom {
  teeth: number;
  /** tip and root radii of the escape wheel, cm */
  Rt: number;
  Rr: number;
  /** the arbor's height above the wheel's centre, cm */
  arbor: number;
  /** a pallet tip's distance from the arbor (how far it moves for each radian the anchor turns) */
  rho: number;
  /** each tooth's outline, in the wheel's frame */
  toothShapes: P2[][];
  /** the two pallets' outlines, in the anchor's frame (its arbor at the origin) */
  pallets: P2[][];
  /** where the pallets sit round the wheel (psi of each pallet, rad) */
  beta: number;
  /** pallet width, cm */
  wp: number;
}

const TAU = Math.PI * 2;
const polar = (r: number, psi: number): P2 => [r * Math.sin(psi), r * Math.cos(psi)];

/** The shapes for an escape wheel of `teeth` teeth (gear module `m`, cm) and a push of `impulseDeg`
 *  either side of the middle. */
export function escGeometry(teeth: number, m: number, impulseDeg: number): EscGeom {
  const N = Math.max(6, Math.round(teeth));
  const p = TAU / N;
  const rw = (m * N) / 2;
  const Rt = rw + m;
  // the pallets about 90 degrees apart, a whole number of teeth and a half (7.5 on a 30-tooth wheel)
  const k = Math.max(1, Math.round(N / 4 - 0.5));
  const beta = ((k + 0.5) * p) / 2;
  const phi = (Math.min(12, Math.max(0.5, impulseDeg)) * Math.PI) / 180;
  // a pallet's tip at the middle of its push, where the line from the arbor meets the wheel's radius
  // at right angles: (P - A) . P = 0, with |P - A| = r0 tan(beta)
  const r0 = Rt / (1 + phi * Math.tan(beta));
  const rho = r0 * Math.tan(beta);
  const arbor = r0 / Math.cos(beta);
  // the swing it has past its push before a pallet's tip reaches the wheel's rim (it banks there)
  const S = (Math.max(4, Math.min(10, 20 - (phi * 180) / Math.PI)) * Math.PI) / 180;
  const ht = rho * (phi + S); // tooth height
  const Rr = Math.max(Rt * 0.55, Rt - ht);
  // pallet: a bar a little over half a pitch wide; its tip (the impulse faces) as tall as the pallet
  // moves over the push either side (2 phi)
  const wp = 0.55 * p * Rt;
  const hi = rho * 2 * phi;
  const side = Rt - Rr + Math.max(0.6 * m, 0.2 * (Rt - Rr)) + hi;
  const pallets: P2[][] = [-1, 1].map((s) => {
    const u: P2 = [s * Math.sin(beta), Math.cos(beta)];
    const t: P2 = [Math.cos(beta), -s * Math.sin(beta)];
    const P: P2 = [u[0] * r0, u[1] * r0];
    const at = (a: number, b: number): P2 => [P[0] + u[0] * a + t[0] * b, P[1] + u[1] * a + t[1] * b - arbor];
    return [at(0, 0), at(hi, wp / 2), at(hi + side, wp / 2), at(hi + side, -wp / 2), at(hi, -wp / 2)];
  });
  // the teeth: thin spikes with a small flat on top; the one by the right pallet rests on its sloping
  // tip at the middle of the push (a clock at rest: the pendulum hanging, a tooth on a pallet)
  const ab = 0.08 * p, at = Math.min(0.02 * p, (0.1 * m) / Rt);
  const psi0 = beta + (wp / 4 + 0.002) / Rt;
  const toothShapes: P2[][] = [];
  for (let i = 0; i < N; i++) {
    const c = psi0 + i * p;
    toothShapes.push([polar(Rr * 0.98, c - ab), polar(Rt, c - at), polar(Rt, c + at), polar(Rr * 0.98, c + ab)]);
  }
  return { teeth: N, Rt, Rr, arbor, rho, toothShapes, pallets, beta, wp };
}

export interface EscContact {
  /** the touching point, in the frame's plane */
  p: P2;
  /** from the wheel into the pallet (the way the pallet has to go to come off) */
  n: P2;
  /** overlap (+) or gap (-), cm */
  depth: number;
  pallet: number;
  /** a tooth's (index) or the wheel's rim (-1) */
  tooth: number;
}

const rot = (q: P2, a: number, o: P2): P2 => [o[0] + q[0] * Math.cos(a) + q[1] * Math.sin(a), o[1] - q[0] * Math.sin(a) + q[1] * Math.cos(a)];
const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];

/** outward normals of a convex outline (whichever way round it goes) */
function normals(poly: P2[]): P2[] {
  const c: P2 = [0, 0];
  for (const v of poly) { c[0] += v[0] / poly.length; c[1] += v[1] / poly.length; }
  return poly.map((a, i) => {
    const b = poly[(i + 1) % poly.length];
    let n: P2 = [b[1] - a[1], a[0] - b[0]];
    const l = Math.hypot(n[0], n[1]) || 1;
    n = [n[0] / l, n[1] / l];
    if (dot(n, [a[0] - c[0], a[1] - c[1]]) < 0) n = [-n[0], -n[1]];
    return n;
  });
}

/** Two convex outlines: the axis they are least overlapped along (separating axis test). The normal
 *  points from `a` (a tooth) into `b` (a pallet); the point is the deepest corner. */
function sat(a: P2[], b: P2[]): { depth: number; n: P2; p: P2 } {
  let best = { sep: -Infinity, n: [0, 1] as P2, p: [0, 0] as P2 };
  const na = normals(a), nb = normals(b);
  for (const e of na) {
    let maxA = -Infinity, minB = Infinity, deep: P2 = b[0];
    for (const v of a) maxA = Math.max(maxA, dot(v, e));
    for (const v of b) { const d = dot(v, e); if (d < minB) { minB = d; deep = v; } }
    const sep = minB - maxA;
    if (sep > best.sep) best = { sep, n: e, p: deep };
  }
  for (const f of nb) {
    let maxB = -Infinity, minA = Infinity, deep: P2 = a[0];
    for (const v of b) maxB = Math.max(maxB, dot(v, f));
    for (const v of a) { const d = dot(v, f); if (d < minA) { minA = d; deep = v; } }
    const sep = minA - maxB;
    if (sep > best.sep) best = { sep, n: [-f[0], -f[1]], p: deep };
  }
  return { depth: -best.sep, n: best.n, p: best.p };
}

/** Where the pallets touch (or nearly: within `margin`) the wheel: the wheel turned by `wa` about
 *  its centre `O`, the anchor by `aa` about its arbor `A` (both in the frame's plane). */
export function escContacts(g: EscGeom, wa: number, O: P2, aa: number, A: P2, margin: number): EscContact[] {
  const out: EscContact[] = [];
  const p = TAU / g.teeth;
  g.pallets.forEach((pal, pi) => {
    const Q = pal.map((v) => rot(v, aa, A));
    // the teeth near it: by the angle of its middle round the wheel
    const c: P2 = [0, 0];
    for (const v of Q) { c[0] += v[0] / Q.length; c[1] += v[1] / Q.length; }
    const psi = Math.atan2(c[0] - O[0], c[1] - O[1]) - wa;
    const t0 = g.toothShapes[0];
    const psi0 = Math.atan2(t0[1][0] + t0[2][0], t0[1][1] + t0[2][1]);
    const k = Math.round((psi - psi0) / p);
    for (let d = -3; d <= 3; d++) {
      const ti = (((k + d) % g.teeth) + g.teeth) % g.teeth;
      const T = g.toothShapes[ti].map((v) => rot(v, wa, O));
      const s = sat(T, Q);
      if (s.depth > -margin) out.push({ p: s.p, n: s.n, depth: s.depth, pallet: pi, tooth: ti });
    }
    // the wheel's rim between the teeth (a pallet driven down to it: the anchor banks)
    for (const v of Q) {
      const dx = v[0] - O[0], dz = v[1] - O[1], r = Math.hypot(dx, dz);
      if (r < g.Rr + margin && r > 1e-9) out.push({ p: v, n: [dx / r, dz / r], depth: g.Rr - r, pallet: pi, tooth: -1 });
    }
  });
  return out;
}

/** Push the wheel and the anchor apart where they touch: their spins (about +y, rad/s) after, and
 *  the twists given (about +y). iw, ia: 1 / their inertia about their pivots (the wheel's counting the
 *  whole train it drives). bias: how much of an overlap to put right per step (0..1). mu: the
 *  pallets' friction (oiled steel on brass). */
export function escSolve(cs: EscContact[], O: P2, A: P2, ww: number, wa: number, iw: number, ia: number, dt: number, bias = 0.3, mu = 0.1, iters = 8) {
  const rows = cs.map((c) => {
    const rw: P2 = [c.p[0] - O[0], c.p[1] - O[1]], ra: P2 = [c.p[0] - A[0], c.p[1] - A[1]];
    const t: P2 = [-c.n[1], c.n[0]];
    const jw = rw[1] * c.n[0] - rw[0] * c.n[1], ja = ra[1] * c.n[0] - ra[0] * c.n[1];
    const tw = rw[1] * t[0] - rw[0] * t[1], tj = ra[1] * t[0] - ra[0] * t[1];
    const k = iw * jw * jw + ia * ja * ja, kt = iw * tw * tw + ia * tj * tj;
    // (a gap: they may close it this step, no more; an overlap: part of it put right)
    const target = c.depth < 0 ? c.depth / dt : (bias * Math.max(0, c.depth - 0.0005)) / dt;
    return { jw, ja, tw, tj, k, kt, target, P: 0, F: 0 };
  });
  let w = ww, a = wa;
  const w0 = ww, a0 = wa;
  for (let it = 0; it < iters; it++) {
    for (const r of rows) {
      if (r.k <= 0) continue;
      const vs = a * r.ja - w * r.jw;
      const P = Math.max(0, r.P + (r.target - vs) / r.k);
      const dP = P - r.P;
      r.P = P;
      a += ia * dP * r.ja;
      w -= iw * dP * r.jw;
      if (mu > 0 && r.kt > 0) {
        const vt = a * r.tj - w * r.tw;
        const F = Math.max(-mu * r.P, Math.min(mu * r.P, r.F - vt / r.kt));
        const dF = F - r.F;
        r.F = F;
        a += ia * dF * r.tj;
        w -= iw * dF * r.tw;
      }
    }
  }
  return { ww: w, wa: a, twistW: iw > 0 ? (w - w0) / iw : 0, twistA: ia > 0 ? (a - a0) / ia : 0, pushes: rows.map((r) => r.P) };
}
