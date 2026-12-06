// How a liquid looks: one smooth surface wrapped round its drops (fluid.ts), made again each frame.
// Near each point, the drops' average position (weighted by how near each is) and the distance from
// it, less a drop's radius, give how far the point is outside the liquid (Zhu and Bridson 2005); the
// surface is where that is 0, cut into triangles by marching cubes. A flat body of water gets a flat
// top, a lone drop is a small round drop, a stream is a thin rope of water.
//
// Each drop also gives its colour and its glow (a red-hot drop of copper, the white heat of molten
// glass): the surface takes them from the drops nearest each point. One surface for each look (water,
// oil, molten metal, glass...); a solid piece of cast metal is one too, made once (fluidClumps.ts).
import * as THREE from 'three';
import { edgeTable, triTable } from 'three/examples/jsm/objects/MarchingCubes.js';
import type { Look } from './materials';

// the cube's corners (x, y, z offsets) and its 12 edges (corner pairs), in the tables' order
const CORNERS = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
const EDGES = [[0, 1], [1, 2], [3, 2], [0, 3], [4, 5], [5, 6], [7, 6], [4, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
const MAX_NODES = 2_500_000;

/** a material for a look; its glow comes from each point (the "glow" attribute) */
export function lookMaterial(look: Look, solid = false): THREE.Material {
  let mat: THREE.MeshStandardMaterial;
  if (look === 'water') {
    mat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff, emissive: 0x06223f, roughness: 0.06, metalness: 0, transparent: !solid, opacity: solid ? 1 : 0.82,
      clearcoat: 1, clearcoatRoughness: 0.04, specularIntensity: 0.8, ior: 1.33, depthWrite: true,
    });
    if (solid) { mat.transparent = true; mat.opacity = 0.75; mat.roughness = 0.2; }
  } else if (look === 'oil') {
    mat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.08, transparent: true, opacity: 0.78, clearcoat: 1, clearcoatRoughness: 0.05, ior: 1.47 });
  } else if (look === 'honey') {
    mat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.12, transparent: true, opacity: 0.88, clearcoat: 1, clearcoatRoughness: 0.08, ior: 1.5 });
  } else if (look === 'metal') {
    mat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.85, roughness: solid ? 0.38 : 0.22 });
  } else if (look === 'mercury') {
    mat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.05 });
  } else if (look === 'glass') {
    mat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.03, transparent: true, opacity: solid ? 0.38 : 0.6, clearcoat: 1, clearcoatRoughness: 0.02, ior: 1.5, depthWrite: !solid });
  } else {
    mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
  }
  mat.vertexColors = true;
  // (each point's glow, added to whatever light the material gives off)
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 glow;\nvarying vec3 vGlow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = glow;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGlow;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vGlow;');
  };
  mat.customProgramCacheKey = () => `glow-${look}-${solid}`;
  return mat;
}

export class FluidSurface {
  mesh: THREE.Mesh;
  private geo = new THREE.BufferGeometry();
  private pos = new Float32Array(0);
  private nor = new Float32Array(0);
  private colA = new Float32Array(0);
  private gloA = new Float32Array(0);
  /** the grid: weight, weighted position sums, colour and glow sums, the distance field, and which nodes were touched */
  private W = new Float32Array(0);
  private PX = new Float32Array(0);
  private PY = new Float32Array(0);
  private PZ = new Float32Array(0);
  private CL = new Float32Array(0);
  private F = new Float32Array(0);
  private stamp = new Int32Array(0);
  private frame = 0;
  private touched = new Int32Array(0);
  /** drop positions smoothed a little (each towards its neighbours: less lumpy) */
  private sm = new Float64Array(0);
  /** cell size, kernel reach, a drop's radius on the surface */
  private cell: number;
  private R: number;
  private r: number;
  /** triangles in the last surface (for the log) */
  triangles = 0;
  ms = 0;

  constructor(size: number, readonly look: Look = 'water', solid = false) {
    this.cell = size * 0.62;
    this.R = size * 1.75;
    this.r = size * 0.55;
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('normal', new THREE.BufferAttribute(this.nor, 3));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.colA, 3));
    this.geo.setAttribute('glow', new THREE.BufferAttribute(this.gloA, 3));
    this.mesh = new THREE.Mesh(this.geo, lookMaterial(look, solid));
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = solid && look !== 'glass' && look !== 'water';
    this.mesh.receiveShadow = true;
    this.mesh.name = look;
    // (the hand and the mouse look past the liquid to the parts under it)
    if (!solid) this.mesh.raycast = () => {};
  }

  /** Make the surface round the drops `ids` (count of them; null: the first `count`) at `x`, each with
   *  its colour and glow (r, g, b, by drop index); their neighbour lists, to smooth them, if given
   *  (`same` says which neighbours belong to this surface). */
  update(x: Float64Array | Float32Array, ids: Int32Array | null, count: number, col: Float32Array, glo: Float32Array,
    nb?: Int32Array, nc?: Int32Array, maxn = 0, same?: (j: number) => boolean) {
    const t0 = performance.now();
    const n = count;
    if (!n) {
      this.geo.setDrawRange(0, 0);
      this.triangles = 0;
      return;
    }
    const id = (q: number) => (ids ? ids[q] : q);
    // 1. each drop a little towards its neighbours' middle
    if (this.sm.length < n * 3) this.sm = new Float64Array(n * 3 * 2);
    const sm = this.sm;
    for (let q = 0; q < n; q++) {
      const i = id(q), i3 = i * 3, o = q * 3;
      const cnt = nc && nb ? nc[i] : 0;
      let ax = 0, ay = 0, az = 0, k = 0;
      for (let s = 0; s < cnt; s++) {
        const j = nb![i * maxn + s];
        if (same && !same(j)) continue;
        ax += x[j * 3]; ay += x[j * 3 + 1]; az += x[j * 3 + 2]; k++;
      }
      const f = k ? 0.3 : 0;
      sm[o] = x[i3] * (1 - f) + (k ? (ax / k) * f : 0);
      sm[o + 1] = x[i3 + 1] * (1 - f) + (k ? (ay / k) * f : 0);
      sm[o + 2] = x[i3 + 2] * (1 - f) + (k ? (az / k) * f : 0);
    }
    // 2. the grid over the liquid (coarser if it is spread over a big area)
    let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
    for (let q = 0; q < n; q++) {
      const a = sm[q * 3], b = sm[q * 3 + 1], c = sm[q * 3 + 2];
      if (a < lx) lx = a; if (a > hx) hx = a;
      if (b < ly) ly = b; if (b > hy) hy = b;
      if (c < lz) lz = c; if (c > hz) hz = c;
    }
    const R = this.R;
    // (finer while there is little: a lone drop is round, not cut into facets)
    let cs = n < 1500 ? this.cell * 0.8 : this.cell;
    const span = (lo: number, hi: number, c: number) => Math.ceil((hi - lo + 2 * R) / c) + 2;
    while (span(lx, hx, cs) * span(ly, hy, cs) * span(lz, hz, cs) > MAX_NODES) cs *= 1.25;
    const ox = lx - R - cs, oy = ly - R - cs, oz = lz - R - cs;
    const NX = span(lx, hx, cs), NY = span(ly, hy, cs), NZ = span(lz, hz, cs);
    const total = NX * NY * NZ;
    if (this.W.length < total) {
      const sz = Math.min(MAX_NODES + 1, Math.ceil(total * 1.5));
      this.W = new Float32Array(sz); this.PX = new Float32Array(sz); this.PY = new Float32Array(sz); this.PZ = new Float32Array(sz);
      this.CL = new Float32Array(sz * 6);
      this.F = new Float32Array(sz); this.stamp = new Int32Array(sz); this.touched = new Int32Array(sz);
      this.frame = 0;
    }
    const W = this.W, PX = this.PX, PY = this.PY, PZ = this.PZ, CL = this.CL, F = this.F, stamp = this.stamp, touched = this.touched;
    const fr = ++this.frame;
    let nt = 0;
    const R2 = R * R, reach = Math.ceil(R / cs);
    const sxy = NX * NY;
    // 3. every drop adds itself (and its colour and glow) to the nodes near it
    for (let q = 0; q < n; q++) {
      const i = id(q);
      const px = sm[q * 3], py = sm[q * 3 + 1], pz = sm[q * 3 + 2];
      const cr = col[i * 3], cg = col[i * 3 + 1], cb = col[i * 3 + 2], gr = glo[i * 3], gg = glo[i * 3 + 1], gb = glo[i * 3 + 2];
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
            const qq = 1 - d2 / R2, w = qq * qq * qq;
            const nid = row + ii, c6 = nid * 6;
            if (stamp[nid] !== fr) {
              stamp[nid] = fr;
              touched[nt++] = nid;
              W[nid] = w; PX[nid] = w * px; PY[nid] = w * py; PZ[nid] = w * pz;
              CL[c6] = w * cr; CL[c6 + 1] = w * cg; CL[c6 + 2] = w * cb; CL[c6 + 3] = w * gr; CL[c6 + 4] = w * gg; CL[c6 + 5] = w * gb;
            } else {
              W[nid] += w; PX[nid] += w * px; PY[nid] += w * py; PZ[nid] += w * pz;
              CL[c6] += w * cr; CL[c6 + 1] += w * cg; CL[c6 + 2] += w * cb; CL[c6 + 3] += w * gr; CL[c6 + 4] += w * gg; CL[c6 + 5] += w * gb;
            }
          }
        }
      }
    }
    // 4. how far each node is outside the liquid
    const r = this.r;
    for (let t = 0; t < nt; t++) {
      const nid = touched[t];
      const k = Math.floor(nid / sxy), rem = nid - k * sxy, j = Math.floor(rem / NX), ii = rem - j * NX;
      const w = W[nid];
      const ax = PX[nid] / w - (ox + ii * cs), ay = PY[nid] / w - (oy + j * cs), az = PZ[nid] / w - (oz + k * cs);
      F[nid] = Math.sqrt(ax * ax + ay * ay + az * az) - r;
    }
    const far = R;
    const val = (nid: number) => (stamp[nid] === fr ? F[nid] : far);
    // 5. marching cubes over the cells next to touched nodes
    let tri = 0;
    let cap = this.pos.length / 9;
    const cv = new Float64Array(8);
    const cid = new Int32Array(8);
    const ex = new Float64Array(36), en = new Float64Array(36), ec = new Float64Array(72);
    for (let t = 0; t < nt; t++) {
      const nid0 = touched[t];
      const k = Math.floor(nid0 / sxy), rem = nid0 - k * sxy, j = Math.floor(rem / NX), ii = rem - j * NX;
      if (ii >= NX - 2 || j >= NY - 2 || k >= NZ - 2 || ii < 1 || j < 1 || k < 1) continue;
      let bits = 0;
      for (let c = 0; c < 8; c++) {
        const o = CORNERS[c];
        const nid = nid0 + o[0] + o[1] * NX + o[2] * sxy;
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
        // its colour and glow: the drops' near the nearer corner that drops reached
        const ia = cid[a], ib = cid[b];
        const ta = stamp[ia] === fr, tb = stamp[ib] === fr;
        const pick = ta && (!tb || s < 0.5) ? ia : tb ? ib : ia;
        const wv = W[pick] || 1, c6 = pick * 6;
        for (let c = 0; c < 6; c++) ec[e * 6 + c] = stamp[pick] === fr ? CL[c6 + c] / wv : 0;
      }
      const tb = bits * 16;
      for (let q = 0; triTable[tb + q] !== -1; q += 3) {
        if (tri >= cap) {
          cap = Math.max(4096, cap * 2);
          const np = new Float32Array(cap * 9), nn = new Float32Array(cap * 9), nc2 = new Float32Array(cap * 9), ng = new Float32Array(cap * 9);
          np.set(this.pos.subarray(0, tri * 9)); nn.set(this.nor.subarray(0, tri * 9));
          nc2.set(this.colA.subarray(0, tri * 9)); ng.set(this.gloA.subarray(0, tri * 9));
          this.pos = np; this.nor = nn; this.colA = nc2; this.gloA = ng;
        }
        const o = tri * 9;
        // (wound so the front faces outwards)
        const e0 = triTable[tb + q], e1 = triTable[tb + q + 1], e2 = triTable[tb + q + 2];
        for (let v = 0; v < 3; v++) {
          const e = v === 0 ? e0 : v === 1 ? e1 : e2, m = o + v * 3;
          this.pos[m] = ex[e * 3]; this.pos[m + 1] = ex[e * 3 + 1]; this.pos[m + 2] = ex[e * 3 + 2];
          this.nor[m] = en[e * 3]; this.nor[m + 1] = en[e * 3 + 1]; this.nor[m + 2] = en[e * 3 + 2];
          this.colA[m] = ec[e * 6]; this.colA[m + 1] = ec[e * 6 + 1]; this.colA[m + 2] = ec[e * 6 + 2];
          this.gloA[m] = ec[e * 6 + 3]; this.gloA[m + 1] = ec[e * 6 + 4]; this.gloA[m + 2] = ec[e * 6 + 5];
        }
        tri++;
      }
    }
    const pa = this.geo.getAttribute('position') as THREE.BufferAttribute;
    if (pa.array !== this.pos) {
      this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
      this.geo.setAttribute('normal', new THREE.BufferAttribute(this.nor, 3).setUsage(THREE.DynamicDrawUsage));
      this.geo.setAttribute('color', new THREE.BufferAttribute(this.colA, 3).setUsage(THREE.DynamicDrawUsage));
      this.geo.setAttribute('glow', new THREE.BufferAttribute(this.gloA, 3).setUsage(THREE.DynamicDrawUsage));
    } else {
      for (const a of ['position', 'normal', 'color', 'glow']) (this.geo.getAttribute(a) as THREE.BufferAttribute).needsUpdate = true;
    }
    this.geo.setDrawRange(0, tri * 3);
    this.triangles = tri;
    this.ms = performance.now() - t0;
  }

  /** Change only the colours and glow of the surface as made (a solid piece cooling): each point's
   *  from the nearest of `count` points at `x` (its own frame). */
  recolour(x: Float32Array, count: number, col: Float32Array, glo: Float32Array) {
    const tri = this.triangles;
    if (!tri || !count) return;
    // (which point is nearest each corner: found once for the surface as made)
    if (this.near.length !== tri * 3 || this.nearCount !== count) {
      this.near = new Int32Array(tri * 3);
      this.nearCount = count;
      for (let v = 0; v < tri * 3; v++) {
        const px = this.pos[v * 3], py = this.pos[v * 3 + 1], pz = this.pos[v * 3 + 2];
        let best = 0, bd = Infinity;
        for (let i = 0; i < count; i++) {
          const dx = x[i * 3] - px, dy = x[i * 3 + 1] - py, dz = x[i * 3 + 2] - pz, d = dx * dx + dy * dy + dz * dz;
          if (d < bd) { bd = d; best = i; }
        }
        this.near[v] = best;
      }
    }
    for (let v = 0; v < tri * 3; v++) {
      const best = this.near[v];
      for (let c = 0; c < 3; c++) { this.colA[v * 3 + c] = col[best * 3 + c]; this.gloA[v * 3 + c] = glo[best * 3 + c]; }
    }
    (this.geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('glow') as THREE.BufferAttribute).needsUpdate = true;
  }

  private near = new Int32Array(0);
  private nearCount = 0;
  private g3 = [0, 0, 0];
  private grad(nid: number, val: (nid: number) => number, NX: number, sxy: number) {
    const g = this.g3;
    g[0] = val(nid + 1) - val(nid - 1);
    g[1] = val(nid + NX) - val(nid - NX);
    g[2] = val(nid + sxy) - val(nid - sxy);
    return g;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.geo.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
