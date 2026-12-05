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
 *  either side of the middle. A pendulum's anchor takes the defaults; a balance's lever (lever: true)
 *  banks a little past its push, so its teeth are shorter, undercut (the tip leads: it rests on the
 *  pallet's locking face, not its corner on the tooth's side) and its pallets lean (draw). */
/** A Swiss lever's lift (the pallets' push) and banking angles, degrees: the asked impulse, but on a
 *  wheel of many teeth no more than a quarter of a tooth's angle, so the pallets (about a wheel's
 *  radius from the lever's arbor) travel at most about 0.7 of a tooth gap between the banking pins;
 *  more, and a pallet still on one tooth reaches the next before the other lets go. */
export function leverAngles(teeth: number, impulseDeg: number) {
  const pDeg = 360 / Math.max(6, Math.round(teeth));
  const ph = Math.min(12, Math.max(0.5, impulseDeg), 0.25 * pDeg);
  return { ph, bank: ph + Math.max(0.4 * ph, Math.min(1, 0.1 * pDeg)) };
}

export function escGeometry(teeth: number, m: number, impulseDeg: number, lever = false): EscGeom {
  const o = lever
    ? { draw: 3, undercut: 0, past: 0, wpFrac: 0.3, bank: 0 }
    : { draw: 0, undercut: 0, past: 0, wpFrac: 0.55, bank: 0 };
  if (lever) {
    const la = leverAngles(teeth, impulseDeg);
    o.bank = (la.bank * Math.PI) / 180; // (as leverGeometry's banking pins)
    o.past = la.bank + 1.5; // (its banking angle, and a little more)
    o.undercut = 2 + o.draw;
  }
  const N = Math.max(6, Math.round(teeth));
  const p = TAU / N;
  const rw = (m * N) / 2;
  const Rt = rw + m;
  // the pallets about 90 degrees apart, a whole number of teeth and a half (7.5 on a 30-tooth wheel)
  const k = Math.max(1, Math.round(N / 4 - 0.5));
  const beta = ((k + 0.5) * p) / 2;
  const phi = ((lever ? leverAngles(N, impulseDeg).ph : Math.min(12, Math.max(0.5, impulseDeg))) * Math.PI) / 180;
  // a pallet's tip at the middle of its push, where the line from the arbor meets the wheel's radius
  // at right angles: (P - A) . P = 0, with |P - A| = r0 tan(beta)
  const r0 = Rt / (1 + phi * Math.tan(beta));
  const rho = r0 * Math.tan(beta);
  const arbor = r0 / Math.cos(beta);
  // the swing it has past its push before a pallet's tip reaches the wheel's rim (it banks there)
  const S = ((o.past || Math.max(4, Math.min(10, 20 - (phi * 180) / Math.PI))) * Math.PI) / 180;
  const ht = rho * (phi + S); // tooth height
  const Rr = Math.max(Rt * 0.55, Rt - ht);
  // pallet: a bar a little over half a pitch wide; its tip (the impulse faces) as tall as the pallet
  // moves over the push either side (2 phi)
  const wp = o.wpFrac * p * Rt;
  const hi = rho * 2 * phi;
  const side = Rt - Rr + Math.max(0.6 * m, 0.2 * (Rt - Rr)) + hi;
  const pallets: P2[][] = [-1, 1].map((s) => {
    const u: P2 = [s * Math.sin(beta), Math.cos(beta)];
    const t: P2 = [Math.cos(beta), -s * Math.sin(beta)];
    const P: P2 = [u[0] * r0, u[1] * r0];
    const at = (a: number, b: number): P2 => [P[0] + u[0] * a + t[0] * b, P[1] + u[1] * a + t[1] * b - arbor];
    // (draw: a lever's locking faces lean, the pallet narrower at its back, so a tooth resting on one
    //  pulls the pallet further in and holds the lever against its banking pin; a pendulum's anchor
    //  has none: its faces are arcs round its arbor, a deadbeat)
    const nb = Math.max(0.12 * wp, wp / 2 - side * Math.tan((o.draw * Math.PI) / 180));
    const pal: P2[] = [at(0, 0), at(hi, wp / 2), at(hi + side, nb), at(hi + side, -nb), at(hi, -wp / 2)];
    // (a lever's pallet does its locking with the lever on a banking pin, turned `bank` one way, and
    //  with a tooth's tip on it, away from where the line from the lever's arbor meets the wheel's
    //  radius square: set turned back about its tip by twice the banking angle, its locking face then
    //  draws by 1.6 to 3.5 degrees on either pallet, whichever way the wheel is driven (measured with
    //  zz_test/draw_check.mjs: turned back by the banking angle alone, one of them drew by hardly any))
    const tip = pal[0];
    return o.bank ? pal.map((v) => rot([v[0] - tip[0], v[1] - tip[1]], -2 * s * o.bank, tip)) : pal;
  });
  // the teeth: thin spikes with a small flat on top; the one by the right pallet rests on its sloping
  // tip at the middle of the push (a clock at rest: the pendulum hanging, a tooth on a pallet)
  let ab = 0.08 * p, at = Math.min(0.02 * p, (0.1 * m) / Rt);
  if (o.undercut) {
    // (undercut: narrower at the root than at the tip, its sides leaning back by more than the pallet's
    //  draw and the way the wheel's radii close in on a straight pallet)
    const lean = Math.tan(((o.undercut + ((wp / 2 / Rt) * 180) / Math.PI) * Math.PI) / 180) * (Rt - Rr * 0.98);
    const root = Math.max(0.004, 0.15 * lean);
    at = (root + lean) / Rt;
    ab = root / (Rr * 0.98);
  }
  const psi0 = beta + (wp / 4 + (o.undercut ? at * Rt : 0) + 0.002) / Rt;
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
function sat(a: P2[], b: P2[], preferB = 0): { depth: number; n: P2; p: P2 } {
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
    if (sep > best.sep - preferB) best = { sep, n: [-f[0], -f[1]], p: deep };
  }
  return { depth: -best.sep, n: best.n, p: best.p };
}

/** Where the pallets touch (or nearly: within `margin`) the wheel: the wheel turned by `wa` about
 *  its centre `O`, the anchor by `aa` about its arbor `A` (both in the frame's plane). */
export function escContacts(g: EscGeom, wa: number, O: P2, aa: number, A: P2, margin: number, preferPallet = 0): EscContact[] {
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
      const s = sat(T, Q, preferPallet);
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

// ------------------------------------------------------------------ a balance wheel's lever escapement

/** A balance wheel's escapement, a Swiss lever: the pallets ride on a lever of their own (its arbor
 *  where a pendulum's anchor would be), held against one of two banking pins between beats (the
 *  locking faces' draw pulls it there). At its far end a fork; the balance's roller carries an
 *  impulse pin that swings into the fork's slot each time the balance passes its middle: it knocks
 *  the lever off its banking pin (unlocking the wheel), the tooth sliding off the pallet's tip drives
 *  the lever on, and the fork pushes the pin (the balance's impulse); the pin leaves the slot as the
 *  lever lands on its other banking pin, and the balance swings on free, only its hairspring on it,
 *  until it comes back. In the lever's frame: its arbor at the origin, the escape wheel's centre at
 *  (0, -arbor), the fork along +z; the balance's axis at (0, D). */
export interface LeverGeom {
  /** the lever's arm (from its arbor to the slot's bottom) and the fork's two prongs */
  arm: P2[];
  prongs: P2[][];
  /** the slot's middle from the arbor (where the pin sits as the balance passes its middle), and
   *  the prongs' tips, cm */
  Lp: number;
  Lt: number;
  /** the balance's axis from the lever's arbor, cm */
  D: number;
  /** the impulse pin: its distance from the balance's axis, its radius, its outline about its centre */
  rr: number;
  rp: number;
  pin: P2[];
  /** the banking pins (fixed to the frame; where they are in the lever's frame at rest), their radius */
  banks: P2[];
  rbank: number;
  /** the lever's angle on either banking pin, and the balance's swing while its pin is in the fork
   *  (either side), degrees */
  bankDeg: number;
  liftDeg: number;
}

const disc = (r: number, n: number): P2[] => Array.from({ length: n }, (_, i) => polar(r, (i / n) * TAU));

/** The lever, fork, impulse pin and banking pins for the escape wheel `g` (made with some draw). */
export function leverGeometry(g: EscGeom, impulseDeg: number): LeverGeom {
  const bank = (leverAngles(g.teeth, impulseDeg).bank * Math.PI) / 180;
  // The pin's circle cuts into the fork: seen from the lever's arbor, the pin crosses the line of the
  // banked lever's slot (at the bank angle) just at the slot's mouth, `sx` either side of the
  // balance's middle (its lift: about 25 degrees, as in a watch), and dips a little deeper between.
  // So the pin comes in along the slot while the lever still rests on its banking pin, knocks it off
  // and carries it across, and leaves by the mouth as it lands on the other one.
  const sx = (25 * Math.PI) / 180;
  // (the roller: 0.3 of the wheel's radius, smaller where a small banking angle would make the lever
  //  long: it reaches no further than 1.5 times the wheel's distance from the lever's arbor)
  const rr = Math.max(0.1, Math.min(0.3 * g.Rt, (1.5 * g.arbor) / (Math.cos(sx) + Math.sin(sx) / Math.tan(bank))));
  const D = rr * Math.cos(sx) + (rr * Math.sin(sx)) / Math.tan(bank);
  const atMouth = (rr * Math.sin(sx)) / Math.sin(bank); // (the pin's centre from the arbor there)
  const Lp = D - rr; // (and at the balance's middle: its deepest)
  const rp = Math.max(0.004, 0.5 * (atMouth - Lp));
  const Lt = atMouth - 0.2 * rp; // (the prongs' tips)
  const hs = rp * 1.2; // (the slot, with a little play)
  const zb = Lp - rp * 1.6; // (its bottom)
  const wf = Math.max(2.5 * rp, 0.03);
  const hw = hs + wf;
  // (the prongs' tips sloped down into the slot, their whole width: horns. A pin coming back to a
  //  lever that stopped a little short of its banking pin lands on one, pushes the lever over and
  //  slides in)
  const c = 0.8 * rp;
  const arm: P2[] = [[-hw, -hw], [hw, -hw], [hw, zb], [-hw, zb]];
  const prongs: P2[][] = [-1, 1].map((s) => [[s * hs, zb], [s * (hs + wf), zb], [s * (hs + wf), Lt], [s * (hs + c), Lt], [s * hs, Lt - c]]);
  const rbank = Math.max(0.02, 0.6 * wf);
  const Lb = 0.55 * Lp;
  const banks: P2[] = [-1, 1].map((s) => rot([s * (hw + rbank), Lb], s * bank, [0, 0]));
  return { arm, prongs, Lp, Lt, D, rr, rp, pin: disc(rp, 10), banks, rbank, bankDeg: (bank * 180) / Math.PI, liftDeg: (sx * 180) / Math.PI };
}

/** a touch between two of a few turning bodies (by index): n points from body `a` into body `b` */
export interface Touch {
  a: number;
  b: number;
  p: P2;
  n: P2;
  depth: number;
  what: 'tooth' | 'fork' | 'bank';
  pallet?: number;
  tooth?: number;
  /** its friction, if not solveSpins' own */
  mu?: number;
}

/** Where the balance's impulse pin meets the lever's fork (balance -> lever), and the lever meets
 *  its banking pins (frame -> lever): the lever turned by `aa` about its arbor `A`, the balance by
 *  `ab` about its axis `B`. Body indices: frame, lever, balance. */
export function leverContacts(L: LeverGeom, aa: number, A: P2, ab: number, B: P2, margin: number, FRAME: number, LEVER: number, BAL: number): Touch[] {
  const out: Touch[] = [];
  const pc = rot([0, -L.rr], ab, B);
  if (Math.hypot(pc[0] - A[0], pc[1] - A[1]) < L.Lt + 2 * L.rp + margin) {
    const pin = L.pin.map((v): P2 => [pc[0] + v[0], pc[1] + v[1]]);
    for (const part of [L.arm, ...L.prongs]) {
      const s = sat(pin, part.map((v) => rot(v, aa, A)));
      if (s.depth > -margin) out.push({ a: BAL, b: LEVER, p: s.p, n: s.n, depth: s.depth, what: 'fork' });
    }
  }
  const arm = L.arm.map((v) => rot(v, aa, A));
  for (const b of L.banks) {
    const s = sat(disc(L.rbank, 8).map((v): P2 => [A[0] + b[0] + v[0], A[1] + b[1] + v[1]]), arm);
    if (s.depth > -margin) out.push({ a: FRAME, b: LEVER, p: s.p, n: s.n, depth: s.depth, what: 'bank' });
  }
  return out;
}

/** a body turning about a fixed point: where, how fast (about +y, rad/s), 1 / its inertia there */
export interface Spin {
  c: P2;
  w: number;
  inv: number;
}

/** escSolve for any number of turning bodies: their spins after, the twists given, the pushes. */
export function solveSpins(bodies: Spin[], cs: Touch[], dt: number, bias = 0.3, mu = 0.1, iters = 10) {
  const w = bodies.map((b) => b.w);
  const arm = (k: number, p: P2, d: P2) => {
    const c = bodies[k].c;
    return (p[1] - c[1]) * d[0] - (p[0] - c[0]) * d[1];
  };
  const rows = cs.map((c) => {
    const t: P2 = [-c.n[1], c.n[0]];
    const ja = arm(c.a, c.p, c.n), jb = arm(c.b, c.p, c.n), ta = arm(c.a, c.p, t), tb = arm(c.b, c.p, t);
    const ia = bodies[c.a].inv, ib = bodies[c.b].inv;
    const k = ia * ja * ja + ib * jb * jb, kt = ia * ta * ta + ib * tb * tb;
    const target = c.depth < 0 ? c.depth / dt : (bias * Math.max(0, c.depth - 0.0005)) / dt;
    return { c, ja, jb, ta, tb, ia, ib, k, kt, target, P: 0, F: 0 };
  });
  for (let it = 0; it < iters; it++) {
    for (const r of rows) {
      if (r.k <= 0) continue;
      const vs = w[r.c.b] * r.jb - w[r.c.a] * r.ja;
      const P = Math.max(0, r.P + (r.target - vs) / r.k);
      const dP = P - r.P;
      r.P = P;
      w[r.c.b] += r.ib * dP * r.jb;
      w[r.c.a] -= r.ia * dP * r.ja;
      const m = r.c.mu ?? mu;
      if (m > 0 && r.kt > 0) {
        const vt = w[r.c.b] * r.tb - w[r.c.a] * r.ta;
        const F = Math.max(-m * r.P, Math.min(m * r.P, r.F - vt / r.kt));
        const dF = F - r.F;
        r.F = F;
        w[r.c.b] += r.ib * dF * r.tb;
        w[r.c.a] -= r.ia * dF * r.ta;
      }
    }
  }
  return { w, twist: bodies.map((b, i) => (b.inv > 0 ? (w[i] - b.w) / b.inv : 0)), pushes: rows.map((r) => r.P) };
}

/** The lever escapement's wheel, lever and balance meeting over one step of `dt`, in as many smaller
 *  steps as it takes for nothing to move more than a fraction of the impulse pin's size in one (at a
 *  big swing the pin crosses its own width in less than a physics step, and would jump the fork's
 *  walls). `ang` and `w` (wheel, lever, balance: turned and spin about +y) are taken where they are
 *  now and changed in place to where and how fast they are at the step's end; inv: 1 / their inertia
 *  about their pivots. Gives the touches that pushed (for the beat) and how many smaller steps. */
/** an oiled steel tooth on a ruby pallet stone: less than the draw's slope at a lock (at least 1.6
 *  degrees: tan 0.028), so a locked tooth really pulls the lever onto its banking pin, as draw must */
const PALLET_MU = 0.02;

export function leverStep(g: EscGeom, L: LeverGeom, O: P2, A: P2, B: P2, ang: number[], w: number[], inv: number[], dt: number, preferPallet = 0.002) {
  const FRAME = 0, WHEEL = 1, LEVER = 2, BAL = 3;
  const reach = (Math.abs(w[0]) * g.Rt + Math.abs(w[1]) * (g.arbor + g.Rt) + Math.abs(w[2]) * L.rr) * dt;
  const n = Math.max(1, Math.min(32, Math.ceil(reach / (0.4 * L.rp))));
  const h = dt / n;
  const pushed: Touch[] = [];
  let deepest = 0;
  for (let k = 0; k < n; k++) {
    const cs: Touch[] = escContacts(g, ang[0], O, ang[1], A, 0.01, preferPallet).map((c) => ({ a: WHEEL, b: LEVER, p: c.p, n: c.n, depth: c.depth, what: 'tooth' as const, pallet: c.pallet, tooth: c.tooth, mu: PALLET_MU }));
    cs.push(...leverContacts(L, ang[1], A, ang[2], B, 0.005, FRAME, LEVER, BAL));
    if (cs.length) {
      const bodies: Spin[] = [{ c: [0, 0], w: 0, inv: 0 }, { c: O, w: w[0], inv: inv[0] }, { c: A, w: w[1], inv: inv[1] }, { c: B, w: w[2], inv: inv[2] }];
      // (many passes: the lever between them is light, the balance and the wheel with its train heavy)
      const r = solveSpins(bodies, cs, h, 0, 0.1, 40);
      w[0] = r.w[1]; w[1] = r.w[2]; w[2] = r.w[3];
      cs.forEach((c, i) => {
        deepest = Math.max(deepest, c.depth);
        if (r.pushes[i] > 0) pushed.push(c);
      });
      // overlapping: turned back apart, shared by how easily each turns; the shapes only touching
      // (or about to) hold too, so the light lever isn't pushed out of a tooth into the pin or a
      // banking pin: the heavier wheel and balance give way then
      if (cs.some((c) => c.depth > 0.0005)) {
        const fix = solveSpins(bodies.map((b) => ({ ...b, w: 0 })), cs, 1, 0.9, 0, 40);
        ang[0] += fix.w[1]; ang[1] += fix.w[2]; ang[2] += fix.w[3];
      }
    }
    ang[0] += w[0] * h; ang[1] += w[1] * h; ang[2] += w[2] * h;
  }
  return { pushed, substeps: n, deepest };
}
