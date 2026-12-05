// How water looks: one smooth surface wrapped round the drops (fluid.ts), made again each frame.
// Near each point, the drops' average position (weighted by how near each is) and the distance from
// it, less a drop's radius, give how far the point is outside the water (Zhu and Bridson 2005); the
// surface is where that is 0, cut into triangles by marching cubes. A flat body of water gets a flat
// top, a lone drop is a small round drop, a stream is a thin rope of water.
import * as THREE from 'three';
import { edgeTable, triTable } from 'three/examples/jsm/objects/MarchingCubes.js';

// the cube's corners (x, y, z offsets) and its 12 edges (corner pairs), in the tables' order
const CORNERS = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
const EDGES = [[0, 1], [1, 2], [3, 2], [0, 3], [4, 5], [5, 6], [7, 6], [4, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
const MAX_NODES = 2_500_000;

export class FluidSurface {
  mesh: THREE.Mesh;
  private geo = new THREE.BufferGeometry();
  private pos = new Float32Array(0);
  private nor = new Float32Array(0);
  /** the grid: weight, weighted position sums, the distance field, and which nodes were touched */
  private W = new Float32Array(0);
  private PX = new Float32Array(0);
  private PY = new Float32Array(0);
  private PZ = new Float32Array(0);
  private F = new Float32Array(0);
  private stamp = new Int32Array(0);
  private frame = 0;
  private touched = new Int32Array(0);
  private nTouched = 0;
  /** drop positions smoothed a little (each towards its neighbours: less lumpy) */
  private sm = new Float64Array(0);
  /** cell size, kernel reach, a drop's radius on the surface */
  private cell: number;
  private R: number;
  private r: number;
  /** triangles in the last surface (for the log) */
  triangles = 0;
  ms = 0;

  constructor(size: number) {
    this.cell = size * 0.62;
    this.R = size * 1.75;
    this.r = size * 0.55;
    const mat = new THREE.MeshPhysicalMaterial({
      color: 0x1d6fc4, emissive: 0x06223f, roughness: 0.06, metalness: 0, transparent: true, opacity: 0.82,
      clearcoat: 1, clearcoatRoughness: 0.04, specularIntensity: 0.8, ior: 1.33, depthWrite: true,
    });
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('normal', new THREE.BufferAttribute(this.nor, 3));
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = true;
    this.mesh.name = 'water';
    // (the hand and the mouse look past the water to the parts under it)
    this.mesh.raycast = () => {};
  }

  /** Make the surface round `n` drops at `x` (their neighbour lists, to smooth them, if given). */
  update(x: Float64Array, n: number, nb?: Int32Array, nc?: Int32Array, maxn = 0) {
    const t0 = performance.now();
    if (!n) {
      this.geo.setDrawRange(0, 0);
      this.triangles = 0;
      return;
    }
    // 1. each drop a little towards its neighbours' middle
    if (this.sm.length < n * 3) this.sm = new Float64Array(n * 3 * 2);
    const sm = this.sm;
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      const cnt = nc && nb ? nc[i] : 0;
      if (!cnt) { sm[i3] = x[i3]; sm[i3 + 1] = x[i3 + 1]; sm[i3 + 2] = x[i3 + 2]; continue; }
      let ax = 0, ay = 0, az = 0, k = 0;
      for (let q = 0; q < cnt; q++) {
        const j = nb![i * maxn + q];
        if (j >= n) continue;
        ax += x[j * 3]; ay += x[j * 3 + 1]; az += x[j * 3 + 2]; k++;
      }
      const f = k ? 0.3 : 0;
      sm[i3] = x[i3] * (1 - f) + (k ? (ax / k) * f : 0);
      sm[i3 + 1] = x[i3 + 1] * (1 - f) + (k ? (ay / k) * f : 0);
      sm[i3 + 2] = x[i3 + 2] * (1 - f) + (k ? (az / k) * f : 0);
    }
    // 2. the grid over the water (coarser if the water is spread over a big area)
    let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
    for (let i = 0; i < n; i++) {
      const a = sm[i * 3], b = sm[i * 3 + 1], c = sm[i * 3 + 2];
      if (a < lx) lx = a; if (a > hx) hx = a;
      if (b < ly) ly = b; if (b > hy) hy = b;
      if (c < lz) lz = c; if (c > hz) hz = c;
    }
    const R = this.R;
    // (finer while there is little water: a lone drop is round, not cut into facets)
    let cs = n < 1500 ? this.cell * 0.8 : this.cell;
    const span = (lo: number, hi: number, c: number) => Math.ceil((hi - lo + 2 * R) / c) + 2;
    while (span(lx, hx, cs) * span(ly, hy, cs) * span(lz, hz, cs) > MAX_NODES) cs *= 1.25;
    const ox = lx - R - cs, oy = ly - R - cs, oz = lz - R - cs;
    const NX = span(lx, hx, cs), NY = span(ly, hy, cs), NZ = span(lz, hz, cs);
    const total = NX * NY * NZ;
    if (this.W.length < total) {
      const sz = Math.min(MAX_NODES + 1, Math.ceil(total * 1.5));
      this.W = new Float32Array(sz); this.PX = new Float32Array(sz); this.PY = new Float32Array(sz); this.PZ = new Float32Array(sz);
      this.F = new Float32Array(sz); this.stamp = new Int32Array(sz); this.touched = new Int32Array(sz);
      this.frame = 0;
    }
    const W = this.W, PX = this.PX, PY = this.PY, PZ = this.PZ, F = this.F, stamp = this.stamp, touched = this.touched;
    const fr = ++this.frame;
    let nt = 0;
    const R2 = R * R, reach = Math.ceil(R / cs);
    const sxy = NX * NY;
    // 3. every drop adds itself to the nodes near it
    for (let i = 0; i < n; i++) {
      const px = sm[i * 3], py = sm[i * 3 + 1], pz = sm[i * 3 + 2];
      const ci = Math.round((px - ox) / cs), cj = Math.round((py - oy) / cs), ck = Math.round((pz - oz) / cs);
      for (let k = ck - reach; k <= ck + reach; k++) {
        const dz = oz + k * cs - pz, dz2 = dz * dz;
        if (dz2 >= R2) continue;
        for (let j = cj - reach; j <= cj + reach; j++) {
          const dy = oy + j * cs - py, dyz2 = dy * dy + dz2;
          if (dyz2 >= R2) continue;
          const row = k * sxy + j * NX;
          for (let ii = ci - reach; ii <= ci + reach; ii++) {
            const dx = ox + ii * cs - px, d2 = dx * dx + dyz2;
            if (d2 >= R2) continue;
            const q = 1 - d2 / R2, w = q * q * q;
            const id = row + ii;
            if (stamp[id] !== fr) {
              stamp[id] = fr;
              touched[nt++] = id;
              W[id] = w; PX[id] = w * px; PY[id] = w * py; PZ[id] = w * pz;
            } else {
              W[id] += w; PX[id] += w * px; PY[id] += w * py; PZ[id] += w * pz;
            }
          }
        }
      }
    }
    // 4. how far each node is outside the water
    const r = this.r;
    for (let t = 0; t < nt; t++) {
      const id = touched[t];
      const k = Math.floor(id / sxy), rem = id - k * sxy, j = Math.floor(rem / NX), ii = rem - j * NX;
      const w = W[id];
      const ax = PX[id] / w - (ox + ii * cs), ay = PY[id] / w - (oy + j * cs), az = PZ[id] / w - (oz + k * cs);
      F[id] = Math.sqrt(ax * ax + ay * ay + az * az) - r;
    }
    this.nTouched = nt;
    const far = R;
    const val = (id: number) => (stamp[id] === fr ? F[id] : far);
    // 5. marching cubes over the cells next to touched nodes
    let tri = 0;
    let cap = this.pos.length / 9;
    const cv = new Float64Array(8);
    const cid = new Int32Array(8);
    const ex = new Float64Array(36), en = new Float64Array(36);
    for (let t = 0; t < nt; t++) {
      const id = touched[t];
      const k = Math.floor(id / sxy), rem = id - k * sxy, j = Math.floor(rem / NX), ii = rem - j * NX;
      if (ii >= NX - 2 || j >= NY - 2 || k >= NZ - 2 || ii < 1 || j < 1 || k < 1) continue;
      let bits = 0;
      for (let c = 0; c < 8; c++) {
        const o = CORNERS[c];
        const nid = id + o[0] + o[1] * NX + o[2] * sxy;
        cid[c] = nid;
        const v = val(nid);
        cv[c] = v;
        if (v > 0) bits |= 1 << c;
      }
      const edges = edgeTable[bits];
      if (!edges) continue;
      for (let e = 0; e < 12; e++) {
        if (!(edges & (1 << e))) continue;
        const [a, b] = EDGES[e];
        const va = cv[a], vb = cv[b];
        const s = va === vb ? 0.5 : va / (va - vb);
        const A = CORNERS[a], B = CORNERS[b];
        ex[e * 3] = ox + (ii + A[0] + (B[0] - A[0]) * s) * cs;
        ex[e * 3 + 1] = oy + (j + A[1] + (B[1] - A[1]) * s) * cs;
        ex[e * 3 + 2] = oz + (k + A[2] + (B[2] - A[2]) * s) * cs;
        // the normal: the field's slope at both corners, between them
        const ga = this.grad(cid[a], val, NX, sxy), gax = ga[0], gay = ga[1], gaz = ga[2];
        const gb = this.grad(cid[b], val, NX, sxy);
        let nx = gax + (gb[0] - gax) * s, ny = gay + (gb[1] - gay) * s, nz = gaz + (gb[2] - gaz) * s;
        const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        nx /= l; ny /= l; nz /= l;
        en[e * 3] = nx; en[e * 3 + 1] = ny; en[e * 3 + 2] = nz;
      }
      const tb = bits * 16;
      for (let q = 0; triTable[tb + q] !== -1; q += 3) {
        if (tri >= cap) {
          cap = Math.max(4096, cap * 2);
          const np = new Float32Array(cap * 9), nn = new Float32Array(cap * 9);
          np.set(this.pos.subarray(0, tri * 9)); nn.set(this.nor.subarray(0, tri * 9));
          this.pos = np; this.nor = nn;
        }
        const o = tri * 9;
        // (wound so the front faces outwards)
        const e0 = triTable[tb + q], e1 = triTable[tb + q + 1], e2 = triTable[tb + q + 2];
        for (let v = 0; v < 3; v++) {
          const e = v === 0 ? e0 : v === 1 ? e1 : e2, m = o + v * 3;
          this.pos[m] = ex[e * 3]; this.pos[m + 1] = ex[e * 3 + 1]; this.pos[m + 2] = ex[e * 3 + 2];
          this.nor[m] = en[e * 3]; this.nor[m + 1] = en[e * 3 + 1]; this.nor[m + 2] = en[e * 3 + 2];
        }
        tri++;
      }
    }
    const pa = this.geo.getAttribute('position') as THREE.BufferAttribute;
    if (pa.array !== this.pos) {
      this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
      this.geo.setAttribute('normal', new THREE.BufferAttribute(this.nor, 3).setUsage(THREE.DynamicDrawUsage));
    } else {
      pa.needsUpdate = true;
      (this.geo.getAttribute('normal') as THREE.BufferAttribute).needsUpdate = true;
    }
    this.geo.setDrawRange(0, tri * 3);
    this.triangles = tri;
    this.ms = performance.now() - t0;
  }

  private g3 = [0, 0, 0];
  private grad(id: number, val: (id: number) => number, NX: number, sxy: number) {
    const g = this.g3;
    g[0] = val(id + 1) - val(id - 1);
    g[1] = val(id + NX) - val(id - NX);
    g[2] = val(id + sxy) - val(id - sxy);
    return g;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.geo.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
