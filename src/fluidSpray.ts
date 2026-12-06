// Spray: the fine droplets water throws off where it hits something hard and fast (a stream landing
// in a cup, a wave slapping a wall, a jet on a part). A drop of the water (fluid.ts) that is suddenly
// stopped or turned by more than SPRAY_FROM cm/s throws a few of them off along the push it got
// (back up off a floor, out off a wall), with some of its sliding speed and a little scatter. They fly
// on their own, falling, slowed by the air (a fine droplet's top speed in still air is about 3 m/s),
// and are gone where they land: back in the water, on a part, or off the bench.
//
// They are fine mist, a tiny part of the water's volume each: drawn, not weighed (the water keeps all
// its mass, and nothing is pushed by them).
import * as THREE from 'three';
import { puffTexture } from './fluidGas';

/** below this sudden change of speed (cm/s), a drop throws nothing off */
export const SPRAY_FROM = 45;
/** how much (cm/s more) makes a drop throw off one more droplet, up to SPRAY_MAX */
const SPRAY_PER = 30;
const SPRAY_MAX = 6;
/** air drag on a droplet: a = -K |v| v, K = g / (top speed)^2, top speed 300 cm/s */
const DRAG = 981 / (300 * 300);
const LIFE = 2.5; // s, at most

export class Spray {
  readonly cap: number;
  n = 0;
  private x: Float32Array;
  private v: Float32Array;
  private age: Float32Array;
  readonly points: THREE.Points;
  private geo: THREE.BufferGeometry;
  private pos: THREE.BufferAttribute;
  private seed = 1;
  /** what it did since the last report */
  stat = { made: 0, landed: 0, onParts: 0, aged: 0, full: 0 };

  constructor(dropSize: number, cap = 4000) {
    this.cap = cap;
    this.x = new Float32Array(cap * 3);
    this.v = new Float32Array(cap * 3);
    this.age = new Float32Array(cap);
    this.geo = new THREE.BufferGeometry();
    this.pos = new THREE.BufferAttribute(this.x, 3);
    this.pos.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', this.pos);
    this.geo.setDrawRange(0, 0);
    const mat = new THREE.PointsMaterial({ color: 0xd8efff, size: Math.max(0.1, 0.5 * dropSize), sizeAttenuation: true, transparent: true, opacity: 0.8, depthWrite: false });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.name = 'water spray';
  }

  /** a number from 0 to 1 (its own, so a run sprays the same way each time) */
  private rnd() {
    this.seed = (this.seed * 16807) % 2147483647;
    return (this.seed - 1) / 2147483646;
  }

  /** A drop at (px, py, pz), radius `rad`, that went from moving `u` (cm/s, where it was heading) to
   *  `w` in one water step: if that was sudden enough, it throws droplets off along the change. */
  fromImpact(px: number, py: number, pz: number, rad: number, ux: number, uy: number, uz: number, wx: number, wy: number, wz: number) {
    const dx = wx - ux, dy = wy - uy, dz = wz - uz;
    const dv = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dv < SPRAY_FROM) return;
    let k = Math.min(SPRAY_MAX, Math.floor((dv - SPRAY_FROM) / SPRAY_PER + this.rnd()));
    if (k <= 0) return;
    // the push's way (off the surface), and the drop's sliding along that surface
    const nx = dx / dv, ny = dy / dv, nz = dz / dv;
    const un = ux * nx + uy * ny + uz * nz;
    const tx = ux - un * nx, ty = uy - un * ny, tz = uz - un * nz;
    // two ways across the push, for the scatter
    let ax = Math.abs(nx) < 0.9 ? 1 : 0, ay = ax ? 0 : 1, az = 0;
    const ad = ax * nx + ay * ny + az * nz;
    ax -= ad * nx; ay -= ad * ny; az -= ad * nz;
    const al = Math.sqrt(ax * ax + ay * ay + az * az);
    ax /= al; ay /= al; az /= al;
    const bx = ny * az - nz * ay, by = nz * ax - nx * az, bz = nx * ay - ny * ax;
    for (; k > 0; k--) {
      if (this.n >= this.cap) { this.stat.full++; return; }
      // off along the push at 35..80 % of the change, a scatter of up to about 40 degrees, and 60 %
      // of the sliding speed kept
      const s = dv * (0.35 + 0.45 * this.rnd());
      const a = this.rnd() * Math.PI * 2, c = Math.tan(0.7 * this.rnd()) * s;
      const ca = Math.cos(a) * c, sa = Math.sin(a) * c;
      const i3 = this.n * 3;
      this.v[i3] = nx * s + ax * ca + bx * sa + 0.6 * tx;
      this.v[i3 + 1] = ny * s + ay * ca + by * sa + 0.6 * ty;
      this.v[i3 + 2] = nz * s + az * ca + bz * sa + 0.6 * tz;
      this.x[i3] = px + nx * rad * 1.2;
      this.x[i3 + 1] = py + ny * rad * 1.2;
      this.x[i3 + 2] = pz + nz * rad * 1.2;
      this.age[this.n] = 0;
      this.n++;
      this.stat.made++;
    }
  }

  /** The box round all the droplets (for gathering the parts they may hit), or null. */
  bounds(): [number, number, number, number, number, number] | null {
    if (!this.n) return null;
    let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
    const x = this.x;
    for (let i = 0; i < this.n * 3; i += 3) {
      if (x[i] < lx) lx = x[i]; if (x[i] > hx) hx = x[i];
      if (x[i + 1] < ly) ly = x[i + 1]; if (x[i + 1] > hy) hy = x[i + 1];
      if (x[i + 2] < lz) lz = x[i + 2]; if (x[i + 2] > hz) hz = x[i + 2];
    }
    return [lx, ly, lz, hx, hy, hz];
  }

  /** On through `dt`: falling, slowed by the air, in small enough steps not to cross a thin wall in
   *  one (`stepLen` cm); gone where `inWater` or `inPart` says it has landed, or when old. */
  step(dt: number, g: { x: number; y: number; z: number }, stepLen: number, inWater: (x: number, y: number, z: number) => boolean, inPart: (x: number, y: number, z: number) => boolean) {
    const x = this.x, v = this.v;
    for (let i = this.n - 1; i >= 0; i--) {
      const i3 = i * 3;
      this.age[i] += dt;
      let gone = this.age[i] > LIFE ? 1 : 0;
      if (gone) this.stat.aged++;
      const sp = Math.sqrt(v[i3] * v[i3] + v[i3 + 1] * v[i3 + 1] + v[i3 + 2] * v[i3 + 2]);
      const sub = Math.max(1, Math.min(6, Math.ceil((sp * dt) / stepLen)));
      const h = dt / sub;
      for (let s = 0; s < sub && !gone; s++) {
        const spd = Math.sqrt(v[i3] * v[i3] + v[i3 + 1] * v[i3 + 1] + v[i3 + 2] * v[i3 + 2]);
        const f = 1 / (1 + DRAG * spd * h); // (the air's drag, taken implicitly: steady at any speed)
        v[i3] = (v[i3] + g.x * h) * f;
        v[i3 + 1] = (v[i3 + 1] + g.y * h) * f;
        v[i3 + 2] = (v[i3 + 2] + g.z * h) * f;
        x[i3] += v[i3] * h; x[i3 + 1] += v[i3 + 1] * h; x[i3 + 2] += v[i3 + 2] * h;
        if (x[i3 + 1] < -60) gone = 1;
        else if (this.age[i] > 0.02 && inWater(x[i3], x[i3 + 1], x[i3 + 2])) { gone = 1; this.stat.landed++; }
        else if (inPart(x[i3], x[i3 + 1], x[i3 + 2])) { gone = 1; this.stat.onParts++; }
      }
      if (gone) {
        const last = this.n - 1;
        if (i !== last) {
          x[i3] = x[last * 3]; x[i3 + 1] = x[last * 3 + 1]; x[i3 + 2] = x[last * 3 + 2];
          v[i3] = v[last * 3]; v[i3 + 1] = v[last * 3 + 1]; v[i3 + 2] = v[last * 3 + 2];
          this.age[i] = this.age[last];
        }
        this.n--;
      }
    }
  }

  clear() {
    this.n = 0;
    this.sync();
  }

  sync() {
    this.geo.setDrawRange(0, this.n);
    if (this.n) {
      this.pos.clearUpdateRanges?.();
      this.pos.addUpdateRange?.(0, this.n * 3);
      this.pos.needsUpdate = true;
    }
  }

  dispose() {
    this.geo.dispose();
    (this.points.material as THREE.Material).dispose();
    this.points.removeFromParent();
  }
}

/** Steam (and a metal's fume): puffs off a boiling liquid, rising, spreading and fading as they go.
 *  Only to see: the vapour itself isn't followed (it is gone from the liquid, and its heat with it). */
export class Steam {
  readonly cap: number;
  n = 0;
  private x: Float32Array;
  private v: Float32Array;
  private age: Float32Array;
  private col: Float32Array;
  readonly points: THREE.Points;
  private geo: THREE.BufferGeometry;
  private pos: THREE.BufferAttribute;
  private cAttr: THREE.BufferAttribute;
  private seed = 7;
  made = 0;

  constructor(size: number, cap = 1500) {
    this.cap = cap;
    this.x = new Float32Array(cap * 3);
    this.v = new Float32Array(cap * 3);
    this.age = new Float32Array(cap);
    this.col = new Float32Array(cap * 3);
    this.geo = new THREE.BufferGeometry();
    this.pos = new THREE.BufferAttribute(this.x, 3).setUsage(THREE.DynamicDrawUsage);
    this.cAttr = new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', this.pos);
    this.geo.setAttribute('color', this.cAttr);
    this.geo.setDrawRange(0, 0);
    const mat = new THREE.PointsMaterial({ size: Math.max(0.6, 2.2 * size), sizeAttenuation: true, transparent: true, opacity: 0.3, depthWrite: false, vertexColors: true, map: puffTexture(), alphaTest: 0.01 });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.name = 'steam';
  }

  private rnd() {
    this.seed = (this.seed * 16807) % 2147483647;
    return (this.seed - 1) / 2147483646;
  }

  /** a puff from (x, y, z), going up at about `up` cm/s, of colour (r, g, b) */
  puff(px: number, py: number, pz: number, up: number, r: number, g: number, b: number) {
    if (this.n >= this.cap) return;
    const i = this.n++, i3 = i * 3;
    this.x[i3] = px; this.x[i3 + 1] = py; this.x[i3 + 2] = pz;
    this.v[i3] = (this.rnd() - 0.5) * 8; this.v[i3 + 1] = up * (0.6 + 0.8 * this.rnd()); this.v[i3 + 2] = (this.rnd() - 0.5) * 8;
    this.col[i3] = r; this.col[i3 + 1] = g; this.col[i3 + 2] = b;
    this.age[i] = 0;
    this.made++;
  }

  step(dt: number) {
    const x = this.x, v = this.v;
    for (let i = this.n - 1; i >= 0; i--) {
      const i3 = i * 3;
      this.age[i] += dt;
      if (this.age[i] > 2.2) {
        const last = --this.n;
        if (i !== last) {
          for (let c = 0; c < 3; c++) { x[i3 + c] = x[last * 3 + c]; v[i3 + c] = v[last * 3 + c]; this.col[i3 + c] = this.col[last * 3 + c]; }
          this.age[i] = this.age[last];
        }
        continue;
      }
      // (rising, slowing as it mixes into the air, and drifting)
      v[i3] *= 0.98; v[i3 + 1] *= 0.985; v[i3 + 2] *= 0.98;
      x[i3] += v[i3] * dt; x[i3 + 1] += v[i3 + 1] * dt; x[i3 + 2] += v[i3 + 2] * dt;
    }
  }

  clear() { this.n = 0; this.sync(); }

  sync() {
    this.geo.setDrawRange(0, this.n);
    if (this.n) { this.pos.needsUpdate = true; this.cAttr.needsUpdate = true; }
  }

  dispose() {
    this.geo.dispose();
    (this.points.material as THREE.Material).dispose();
    this.points.removeFromParent();
  }
}
