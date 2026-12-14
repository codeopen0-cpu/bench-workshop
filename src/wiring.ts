// Pins (small markers on parts) and wires (cables between pins), drawn in 3D. Markers ride on their
// part's body, so they move with it. Each wire is a floppy cable (cable.ts) with a plug at each end:
// a plugged end sits on its pin, an unplugged one lies where it was put (or, running, falls).
import * as THREE from 'three';
import type { PinDef, PinKind } from './parts/types';
import type { PinRef, Wire } from './project';
import type { PartView } from './views';
import { Cable, CABLE_R as CABLE_W, gatherObstacles, nearObstacles, pinDirection, PLUG_L, PLUG_PIN, PLUG_W, type Hold, type Obstacle } from './cable';

export const PIN_COLORS: Record<PinKind, number> = {
  gnd: 0x3a3d44, vin: 0xe04848, vout: 0xff7a45, io: 0x4f9cff, in: 0x7fd1ff, out: 0x7fe0a8, motor: 0xe8c547, i2c: 0xc77dff, port: 0xb0b6c2,
};
export const WIRE_COLORS = ['#e04848', '#2b2d33', '#e8c547', '#4f9cff', '#3fbf7f', '#ff9d3a', '#f2f2f2', '#b46bff'];

export function pinDef(v: PartView, pin: string): PinDef | undefined {
  return v.build.pins?.find((p) => p.id === pin);
}

export function pinWorld(views: Map<string, PartView>, ref: PinRef, out = new THREE.Vector3()): THREE.Vector3 | null {
  const v = views.get(ref.uid);
  const d = v && pinDef(v, ref.pin);
  if (!v || !d) return null;
  const body = v.bodies.get(d.body)!;
  body.updateWorldMatrix(true, false);
  return out.set(...d.pos).applyMatrix4(body.matrixWorld);
}

/** The way a pin faces in the world now (out of its part's surface): a plug on it points this way. */
export function pinFacing(views: Map<string, PartView>, ref: PinRef, out = new THREE.Vector3()): THREE.Vector3 | null {
  const v = views.get(ref.uid);
  const d = v && pinDef(v, ref.pin);
  if (!v || !d) return null;
  const body = v.bodies.get(d.body)!;
  body.updateWorldMatrix(true, false);
  const q = new THREE.Quaternion();
  body.matrixWorld.decompose(new THREE.Vector3(), q, new THREE.Vector3());
  return out.copy(pinDirection(v, ref.pin)).applyQuaternion(q);
}

/** (one ball and one material per look, shared by every marker: a full breadboard has 830 pins) */
const markerGeo = new THREE.SphereGeometry(0.11, 12, 8);
const markerMats = new Map<string, THREE.MeshBasicMaterial>();
function markerMat(color: number, faint: boolean) {
  const key = `${color}/${faint}`;
  let m = markerMats.get(key);
  if (!m) markerMats.set(key, (m = new THREE.MeshBasicMaterial({ color, transparent: faint, opacity: 0.35 })));
  return m;
}

/** Pin markers on every part (one small sphere per pin), for picking pins while wiring. */
export function addPinMarkers(v: PartView, highlightKinds?: Set<PinKind>) {
  removePinMarkers(v);
  // (a breadboard's holes: smaller, so they don't hide each other)
  const small = (v.build.pins?.length ?? 0) > 100;
  for (const d of v.build.pins ?? []) {
    const m = new THREE.Mesh(markerGeo, markerMat(PIN_COLORS[d.kind], !!highlightKinds && !highlightKinds.has(d.kind)));
    m.position.set(...d.pos);
    if (small) m.scale.setScalar(0.5);
    m.userData = { pinMarker: true, sharedGeo: true, sharedMat: true, uid: v.inst.uid, pin: d.id, ghost: false };
    m.renderOrder = 10;
    v.bodies.get(d.body)!.add(m);
  }
}
export function removePinMarkers(v: PartView) {
  for (const b of v.bodies.values())
    for (const c of [...b.children])
      if (c.userData.pinMarker) c.removeFromParent(); // (their ball and colour are shared)
}

/** a plug being carried by the mouse: that end of the cable is held at `at` */
export interface PlugDrag {
  wireId: string;
  end: 'a' | 'b';
  at: THREE.Vector3;
}

/** A bend point's place in the world now (it may ride on a part). */
export function bendWorld(views: Map<string, PartView>, b: NonNullable<Wire['bends']>[number], out = new THREE.Vector3()) {
  out.set(...b.p);
  if (b.uid) {
    const v = views.get(b.uid);
    const body = v?.bodies.get(v.mountBody);
    if (body) {
      body.updateWorldMatrix(true, false);
      out.applyMatrix4(body.matrixWorld);
    }
  }
  return out;
}

/** How far a wire has to go now: end to end (pins, or where a loose plug lies) through its bend
 *  points, cm; null if an end's part is gone. A wire shorter than this can't reach. */
export function wireReach(views: Map<string, PartView>, w: Wire): number | null {
  const pts: THREE.Vector3[] = [];
  for (const e of ['a', 'b'] as const) {
    const l = w.loose?.[e];
    const p = l ? new THREE.Vector3(...l) : pinWorld(views, w[e]);
    if (!p) return null;
    pts.push(p);
  }
  const all = [pts[0], ...(w.bends ?? []).map((b) => bendWorld(views, b)), pts[1]];
  let s = 0;
  for (let i = 1; i < all.length; i++) s += all[i].distanceTo(all[i - 1]);
  return s;
}
/** a ready-made jumper too short for where it goes: how much more it would need (cm), else 0 */
export function jumperShort(views: Map<string, PartView>, w: Wire): number {
  if (!w.jumper) return 0;
  const reach = wireReach(views, w);
  return reach !== null && reach > (w.length ?? w.jumper) + 0.05 ? reach - (w.length ?? w.jumper) : 0;
}

/** The cables. Call sync() every frame: each cable moves a step (and sleeps once it has settled). */
export class WireLayer {
  group = new THREE.Group();
  cables = new Map<string, Cable>();
  /** a plug held by the mouse, if any */
  drag: PlugDrag | null = null;
  /** running: an unplugged end falls where it likes, rather than staying where it was put */
  freeEnds = false;
  private mats = new Map<string, THREE.MeshStandardMaterial>();
  private plugMat = new THREE.MeshStandardMaterial({ color: 0x1d1f24, roughness: 0.55 });
  private plugGeo = new THREE.BoxGeometry(PLUG_W, PLUG_L, PLUG_W);
  private tipMat = new THREE.MeshStandardMaterial({ color: 0xd4d7dd, metalness: 0.85, roughness: 0.3 });
  private tipGeo = new THREE.CylinderGeometry(0.035, 0.035, PLUG_PIN, 6);
  private handleGeo = new THREE.SphereGeometry(0.16, 12, 8);
  private handleMat = new THREE.MeshBasicMaterial({ color: 0x4f9cff, depthTest: false, transparent: true, opacity: 0.9 });
  handles: THREE.Mesh[] = [];
  private obstacles: Obstacle[] = [];
  private sig = new Map<string, number>();
  private shortTold = new Set<string>();
  private shakeTold = new Set<string>();
  /** (for the debug log: how many cables moved last frame) */
  awakeCount = 0;

  sync(wires: Wire[], views: Map<string, PartView>, selected: string | null, dt = 1 / 60) {
    const keep = new Set(wires.map((w) => w.id));
    for (const [id, c] of this.cables)
      if (!keep.has(id)) {
        c.dispose();
        this.cables.delete(id);
        this.mats.get(id)?.dispose();
        this.mats.delete(id);
        this.sig.delete(id);
      }
    gatherObstacles(views.values(), this.obstacles);
    this.awakeCount = 0;
    const tmp = new THREE.Vector3();
    for (const w of wires) {
      const ends = (['a', 'b'] as const).map((e) => this.endHold(w, e, views));
      if ((!ends[0] && !this.freeEnds) || (!ends[1] && !this.freeEnds)) continue; // (a pin that isn't there)
      const bends = (w.bends ?? []).map((b) => bendWorld(views, b));
      let c = this.cables.get(w.id);
      let mat = this.mats.get(w.id);
      if (!mat) {
        mat = new THREE.MeshStandardMaterial({ color: w.color, roughness: 0.45 });
        this.mats.set(w.id, mat);
      }
      mat.color.set(w.color);
      // (a ready-made jumper too short to reach glows red, pulsing; selected glows blue)
      const short = w.jumper ? jumperShort(views, w) : 0;
      mat.emissive.set(short ? 0xff2a1a : w.id === selected ? 0x4f9cff : 0x000000);
      mat.emissiveIntensity = short ? 0.45 + 0.35 * Math.sin(performance.now() / 180) : w.id === selected ? 0.6 : 0;
      if (short && !this.shortTold.has(w.id)) {
        this.shortTold.add(w.id);
        console.info(`[wire] ${w.id}: its ${w.jumper} cm jumper is ${short.toFixed(1)} cm too short to reach; drawn red`);
      } else if (!short) this.shortTold.delete(w.id);
      // the cable between the plugs' backs (a wire's length is pin to pin: the run's rope holds that;
      // drawn, it gets the housings' length back as slack, since it leaves its pins upwards)
      const len = Math.max(1, w.length ?? 10);
      const key = `${len}|${bends.length}`;
      const startOf = (i: 0 | 1) => ends[i]?.at ?? (c ? c.at(i ? c.n - 1 : 0) : bendWorld(views, { p: (i ? w.loose?.b : w.loose?.a) ?? [0, 1, 0] }));
      if (!c) {
        c = new Cable(w.id, mat, this.plugMat, this.plugGeo, this.tipMat, this.tipGeo);
        this.cables.set(w.id, c);
        this.group.add(c.mesh, ...c.plugs, ...c.tips);
      }
      if (c.key !== key) {
        c.key = key;
        c.reset(len, [startOf(0).clone(), ...bends, startOf(1).clone()]);
      }
      // what holds the chain: the ends (unless free) and the bends
      c.held.clear();
      // (out of a plug on a pin the cable leaves straight for a bit, the way the plug faces)
      const seg = c.seg;
      if (ends[0]) {
        c.held.set(0, ends[0]);
        if (ends[0].dir) c.held.set(1, { at: ends[0].at.clone().addScaledVector(ends[0].dir, seg) });
      }
      if (ends[1]) {
        c.held.set(c.n - 1, ends[1]);
        if (ends[1].dir) c.held.set(c.n - 2, { at: ends[1].at.clone().addScaledVector(ends[1].dir, seg) });
      }
      bends.forEach((p, i) => c!.held.set(Math.max(2, Math.min(c!.n - 3, c!.holdAt[i + 1])), { at: p }));
      // pulled far past its length (a part dragged off, or put somewhere else): lay it out again
      if (c.stretch() > c.length * 0.6 + 4) c.reset(len, [startOf(0).clone(), ...bends, startOf(1).clone()]);
      // asleep until something it hangs from or lies on moves
      nearObstacles(c, this.obstacles);
      let s = 0;
      for (const h of c.held.values()) s += h.at.x * 1.3 + h.at.y * 1.7 + h.at.z * 1.1;
      for (const o of c.near) s += o.m.elements[12] * 0.7 + o.m.elements[13] * 0.9 + o.m.elements[14] * 1.9 + o.m.elements[0] + o.m.elements[5];
      if (Math.abs(s - (this.sig.get(w.id) ?? NaN)) > 1e-5 || !(Math.abs(s) >= 0)) {
        c.awake = Math.max(c.awake, 40);
        c.busy = 0;
        c.restartWindow();
      }
      this.sig.set(w.id, s);
      if (c.awake > 0) {
        this.awakeCount++;
        const moved = c.step(dt);
        // (settled once it barely moves; after a few seconds of creeping, less than a swing)
        c.busy++;
        c.awake = moved > (c.busy > 240 ? 0.03 : 0.004) ? Math.max(c.awake, 20) : c.awake - 1;
        // (or still moving, but only shaking where it is: then it's still too)
        if (c.awake > 0 && c.shaking()) {
          if (moved > 0.01 && !this.shakeTold.has(w.id)) console.info(`[wire] ${w.id}: was shaking in place (${moved.toFixed(3)} cm a frame, ${c.busy} frames), laid still`);
          this.shakeTold.add(w.id);
          c.awake = 0;
        }
        c.draw(ends as [Hold | null, Hold | null]);
      }
      if (w.ribbon) this.ribbonEnds.set(w.id, ends as [Hold | null, Hold | null]);
    }
    this.ribbons(wires);
    // the selected wire's bend points, as handles to drag
    const sel = selected ? wires.find((w) => w.id === selected) : undefined;
    const bends = sel?.bends ?? [];
    while (this.handles.length < bends.length) {
      const h = new THREE.Mesh(this.handleGeo, this.handleMat);
      h.renderOrder = 11;
      this.group.add(h);
      this.handles.push(h);
    }
    this.handles.forEach((h, i) => {
      h.visible = i < bends.length;
      if (!h.visible) return;
      bendWorld(views, bends[i], tmp);
      h.position.copy(tmp);
      h.userData = { wireId: sel!.id, bend: i };
    });
  }

  private ribbonEnds = new Map<string, [Hold | null, Hold | null]>();
  private ribbonTold = new Set<string>();
  /** Ribbon cables: each wire's points held beside the same points of the wire next to it (a
   *  cable's width apart), except near the plugs, where a ribbon's wires peel apart to their pins.
   *  They go to sleep and wake together. */
  private ribbons(wires: Wire[]) {
    const groups = new Map<string, Cable[]>();
    for (const w of wires) {
      const c = w.ribbon && this.cables.get(w.id);
      if (!c || !c.n) continue;
      if (!groups.has(w.ribbon!)) groups.set(w.ribbon!, []);
      groups.get(w.ribbon!)!.push(c);
    }
    const p = new THREE.Vector3(), q = new THREE.Vector3(), r = new THREE.Vector3(), t = new THREE.Vector3();
    for (const [id, g] of groups) {
      if (g.length < 2) continue;
      if (!g.some((c) => c.awake > 0)) continue;
      for (const c of g) c.awake = Math.max(c.awake, 2);
      // which way each runs (its a end by the first one's a end, or by its b end), then side by side
      const ref = g[0];
      const r0 = ref.at(0), r1 = ref.at(ref.n - 1);
      const rev = new Map<Cable, boolean>();
      for (const c of g) {
        c.at(0, p); c.at(c.n - 1, q);
        rev.set(c, p.distanceTo(r0) + q.distanceTo(r1) > p.distanceTo(r1) + q.distanceTo(r0));
      }
      const start = (c: Cable, out: THREE.Vector3) => c.at(rev.get(c) ? c.n - 1 : 0, out);
      start(g[0], p);
      let e1 = g[0];
      for (const c of g) if (start(c, q).distanceTo(p) > start(e1, r).distanceTo(p)) e1 = c;
      start(e1, p);
      let e2 = e1;
      for (const c of g) if (start(c, q).distanceTo(p) > start(e2, r).distanceTo(p)) e2 = c;
      start(e2, t).sub(p);
      const order = [...g].sort((a, b) => start(a, q).sub(p).dot(t) - start(b, r).sub(p).dot(t));
      const D = CABLE_W * 2 + 0.005;
      let worst = 0;
      for (let it = 0; it < 3; it++)
        for (let k = 0; k + 1 < order.length; k++) {
          const A = order[k], B = order[k + 1];
          if (A.n !== B.n) continue;
          const flip = rev.get(A) !== rev.get(B);
          for (let i = 3; i <= A.n - 4; i++) {
            const j = flip ? B.n - 1 - i : i;
            const ha = A.held.has(i), hb = B.held.has(j);
            if (ha && hb) continue;
            const ka = i * 3, kb = j * 3;
            const dx = B.x[kb] - A.x[ka], dy = B.x[kb + 1] - A.x[ka + 1], dz = B.x[kb + 2] - A.x[ka + 2];
            const l = Math.hypot(dx, dy, dz);
            if (l < 1e-6) continue;
            if (it === 2) worst = Math.max(worst, Math.abs(l - D));
            const c = (l - D) / l;
            const wa = ha ? 0 : hb ? 1 : 0.5, wb = hb ? 0 : ha ? 1 : 0.5;
            // (moved without a kick: the points' last places move with them)
            for (let e = 0; e < 3; e++) {
              const m = [dx, dy, dz][e] * c;
              A.x[ka + e] += m * wa; A.px[ka + e] += m * wa;
              B.x[kb + e] -= m * wb; B.px[kb + e] -= m * wb;
            }
          }
        }
      for (const c of g) {
        const ends = this.ribbonEnds.get(c.id);
        if (ends) c.draw(ends);
      }
      if (!this.ribbonTold.has(id)) {
        this.ribbonTold.add(id);
        console.info(`[wire] ribbon ${id}: ${g.length} cables held side by side (widest gap off by ${worst.toFixed(2)} cm after the first frame)`);
      }
    }
  }

  /** where an end is held: on its pin (just behind the plug), by the mouse, or where it was put;
   *  null when it is free to fall (or its part is gone) */
  private endHold(w: Wire, e: 'a' | 'b', views: Map<string, PartView>): Hold | null {
    if (this.drag && this.drag.wireId === w.id && this.drag.end === e) return { at: this.drag.at.clone() };
    const loose = w.loose?.[e];
    if (!loose) {
      const pin = pinWorld(views, w[e]);
      const dir = pin && pinFacing(views, w[e]);
      if (!pin || !dir) return null;
      if (dir.y < -0.5) {
        // a pin facing down (a leg's end, meant for a breadboard): the plug goes on from the side,
        // towards where the cable goes, not down into the bench
        const o = e === 'a' ? 'b' : 'a';
        const other = w.loose?.[o] ? new THREE.Vector3(...w.loose[o]!) : pinWorld(views, w[o]);
        dir.set(other ? other.x - pin.x : 1, 0, other ? other.z - pin.z : 0);
        if (dir.lengthSq() < 1e-6) dir.set(1, 0, 0);
        dir.normalize();
      }
      const at = pin.clone().addScaledVector(dir, PLUG_L);
      at.y = Math.max(at.y, PLUG_W / 2); // (a plug lying on the bench, not in it)
      return { at, pin, dir };
    }
    if (this.freeEnds) return null;
    return { at: new THREE.Vector3(...loose) };
  }

  /** where a cable's end (its plug's back) is now */
  endAt(wireId: string, e: 'a' | 'b', out = new THREE.Vector3()): THREE.Vector3 | null {
    const c = this.cables.get(wireId);
    return c && c.n ? c.at(e === 'a' ? 0 : c.n - 1, out) : null;
  }

  /** wake every cable (e.g. after loading, or when the run starts or stops) */
  wakeAll() {
    for (const c of this.cables.values()) c.awake = Math.max(c.awake, 60);
  }

  /** forget every cable's shape, so each is laid out again (a new project) */
  clear() {
    for (const c of this.cables.values()) c.dispose();
    this.cables.clear();
    for (const m of this.mats.values()) m.dispose();
    this.mats.clear();
    this.sig.clear();
  }
}
