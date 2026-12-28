import { Mesh, type BufferAttribute, type BufferGeometry, type InterleavedBufferAttribute, type Intersection, type Object3D, type Raycaster, type Ray } from 'three';

// Exact raycast acceleration for static meshes.
//
// three.js tests every triangle of a mesh whose bounds the ray crosses. A
// bounding-volume hierarchy over each geometry's triangles, in the geometry's
// own space, finds the few triangles the ray can touch. Those triangles still go
// through three.js's own per-triangle code (`Mesh._computeIntersections`), on a
// view of the mesh whose draw range covers one run of candidates at a time, so
// every intersection (object, point, distance, face, uv, normal, barycoord,
// faceIndex) and its order are exactly what the brute-force loop produces.
// Anything the hierarchy cannot describe exactly (changed or deforming
// geometry, misaligned ranges) falls back to the brute-force loop.

type ComputeIntersections = (this: Mesh, raycaster: Raycaster, intersects: Intersection[], rayLocalSpace: Ray) => void;
type Position = BufferAttribute | InterleavedBufferAttribute;

const bruteForce = (Mesh.prototype as unknown as { _computeIntersections?: ComputeIntersections })._computeIntersections;
/** False when the pinned three.js no longer exposes the per-triangle loop this relies on. */
export const raycastAccelerationSupported = typeof bruteForce === 'function';

// 16 keeps the retained hierarchy near 6 MB for this model (8 would be 9 MB) at
// about 10 microseconds more per raycast.
const LEAF_TRIANGLES = 16;

export type TriangleBvh = {
  readonly triangleCount: number;
  /** Padded min/max per node: minX minY minZ maxX maxY maxZ. */
  readonly bounds: Float32Array;
  /** Internal: left child. Leaf: first slot in `triangles`. */
  readonly first: Int32Array;
  /** Internal: -(right child) - 1. Leaf: triangle count. */
  readonly second: Int32Array;
  readonly triangles: Uint32Array;
  readonly index: BufferAttribute | null;
  readonly indexVersion: number;
  readonly position: Position;
  readonly positionVersion: number;
};

const bvhs = new WeakMap<BufferGeometry, TriangleBvh>();

function version(attribute: Position | BufferAttribute) {
  return 'isInterleavedBufferAttribute' in attribute && attribute.isInterleavedBufferAttribute ? attribute.data.version : (attribute as BufferAttribute).version;
}

/**
 * Builds the hierarchy over every whole triangle of the geometry's index (or
 * positions), yielding now and then so a caller can spread it over idle time.
 */
export function* triangleBvhSteps(geometry: BufferGeometry): Generator<void, TriangleBvh | undefined> {
  const position = geometry.getAttribute('position') as Position | undefined, index = geometry.index;
  if (!position) return undefined;
  const elements = index ? index.count : position.count;
  if (elements % 3 !== 0) return undefined;
  const triangleCount = elements / 3;
  // Each step stays short even before the code is optimized (first mesh, slow CPU).
  const triBounds = new Float32Array(triangleCount * 6);
  yield;
  const centroid = new Float32Array(triangleCount * 3);
  yield;
  // Plain float positions and indices are read straight from their arrays;
  // anything else (interleaved, normalized) goes through the attribute accessors.
  const raw = !('isInterleavedBufferAttribute' in position && position.isInterleavedBufferAttribute) && !position.normalized && position.itemSize >= 3 ? position.array : undefined;
  const stride = position.itemSize, indices = index?.array;
  for (let t = 0; t < triangleCount; t++) {
    if ((t & 511) === 511) yield;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let k = 0; k < 3; k++) {
      const v = indices ? indices[3 * t + k] : 3 * t + k;
      let x: number, y: number, z: number;
      if (raw) { const o = v * stride; x = raw[o]; y = raw[o + 1]; z = raw[o + 2]; }
      else { x = position.getX(v); y = position.getY(v); z = position.getZ(v); }
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    // A NaN vertex can never be bounded; leave that geometry to the brute-force loop.
    if (!(minX <= maxX && minY <= maxY && minZ <= maxZ)) return undefined;
    const o = 6 * t;
    triBounds[o] = minX; triBounds[o + 1] = minY; triBounds[o + 2] = minZ; triBounds[o + 3] = maxX; triBounds[o + 4] = maxY; triBounds[o + 5] = maxZ;
    centroid[3 * t] = (minX + maxX) / 2; centroid[3 * t + 1] = (minY + maxY) / 2; centroid[3 * t + 2] = (minZ + maxZ) / 2;
  }
  yield;
  const triangles = new Uint32Array(triangleCount);
  for (let t = 0; t < triangleCount; t++) triangles[t] = t;
  yield;
  let first = new Int32Array(Math.max(1, 4 * Math.ceil(triangleCount / LEAF_TRIANGLES))), second = new Int32Array(first.length), nodes = 0;
  const node = () => {
    if (nodes === first.length) {
      const f = new Int32Array(first.length * 2); f.set(first); first = f;
      const s = new Int32Array(second.length * 2); s.set(second); second = s;
    }
    return nodes++;
  };
  // Top-down: split each range at the middle of its centroids' longest axis.
  const ranges: number[] = triangleCount ? [node(), 0, triangleCount] : [];
  let work = 0;
  while (ranges.length) {
    const end = ranges.pop()!, start = ranges.pop()!, current = ranges.pop()!, count = end - start;
    if ((work += count) > 4096) { work = 0; yield; }
    let split = -1;
    if (count > LEAF_TRIANGLES) {
      let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = start; i < end; i++) {
        // Ranges near the root span most of the mesh; keep each step short.
        if (((i - start) & 4095) === 4095) yield;
        const o = 3 * triangles[i], x = centroid[o], y = centroid[o + 1], z = centroid[o + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      const sx = maxX - minX, sy = maxY - minY, sz = maxZ - minZ;
      const axis = sx >= sy && sx >= sz ? 0 : sy >= sz ? 1 : 2, span = axis === 0 ? sx : axis === 1 ? sy : sz;
      if (span > 0) {
        const middle = (axis === 0 ? minX : axis === 1 ? minY : minZ) + span / 2;
        let i = start, j = end - 1, steps = 0;
        while (i <= j) {
          if ((++steps & 4095) === 0) yield;
          if (centroid[3 * triangles[i] + axis] < middle) i++;
          else { const swap = triangles[i]; triangles[i] = triangles[j]; triangles[j] = swap; j--; }
        }
        split = i > start && i < end ? i : start + (count >> 1);
      }
    }
    if (split < 0) { first[current] = start; second[current] = count; continue; }
    const left = node(), right = node();
    first[current] = left; second[current] = -right - 1;
    ranges.push(left, start, split, right, split, end);
  }
  // Bottom-up: children always follow their parent, so a reverse sweep has
  // every child's box before its parent needs it.
  const bounds = new Float64Array(nodes * 6);
  for (let n = nodes - 1; n >= 0; n--) {
    if ((n & 1023) === 0) yield;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const s = second[n];
    if (s >= 0) {
      for (let i = first[n], end = i + s; i < end; i++) {
        const o = 6 * triangles[i];
        if (triBounds[o] < minX) minX = triBounds[o]; if (triBounds[o + 1] < minY) minY = triBounds[o + 1]; if (triBounds[o + 2] < minZ) minZ = triBounds[o + 2];
        if (triBounds[o + 3] > maxX) maxX = triBounds[o + 3]; if (triBounds[o + 4] > maxY) maxY = triBounds[o + 4]; if (triBounds[o + 5] > maxZ) maxZ = triBounds[o + 5];
      }
    } else {
      for (let c = 0; c < 2; c++) {
        const o = 6 * (c === 0 ? first[n] : -s - 1);
        if (bounds[o] < minX) minX = bounds[o]; if (bounds[o + 1] < minY) minY = bounds[o + 1]; if (bounds[o + 2] < minZ) minZ = bounds[o + 2];
        if (bounds[o + 3] > maxX) maxX = bounds[o + 3]; if (bounds[o + 4] > maxY) maxY = bounds[o + 4]; if (bounds[o + 5] > maxZ) maxZ = bounds[o + 5];
      }
    }
    const o = 6 * n;
    bounds[o] = minX; bounds[o + 1] = minY; bounds[o + 2] = minZ; bounds[o + 3] = maxX; bounds[o + 4] = maxY; bounds[o + 5] = maxZ;
  }
  // Padding keeps the boxes conservative against rounding in the ray-box and
  // ray-triangle arithmetic; it only admits a few extra candidates. Boxes are
  // padded after the sweep so a parent is the union of its unpadded children.
  let extent = 1e-12;
  for (let k = 0; k < 6 && nodes; k++) extent = Math.max(extent, Math.abs(bounds[k]));
  if (nodes) extent = Math.max(extent, bounds[3] - bounds[0], bounds[4] - bounds[1], bounds[5] - bounds[2]);
  // Stored as float32: |coordinate| <= extent, so rounding moves a padded
  // bound by at most 6e-8 * extent, far less than the 1e-6 * extent pad.
  const pad = extent * 1e-6, stored = new Float32Array(bounds.length);
  for (let k = 0; k < bounds.length; k++) { if ((k & 8191) === 8191) yield; stored[k] = bounds[k] + (k % 6 < 3 ? -pad : pad); }
  return { triangleCount, bounds: stored, first: first.slice(0, nodes), second: second.slice(0, nodes), triangles,
    index, indexVersion: index ? index.version : 0, position, positionVersion: version(position) };
}

/** Builds the whole hierarchy now. */
export function buildTriangleBvh(geometry: BufferGeometry): TriangleBvh | undefined {
  const steps = triangleBvhSteps(geometry);
  for (;;) { const step = steps.next(); if (step.done) return step.value; }
}

function crossesBox(bounds: Float32Array, o: number, ox: number, oy: number, oz: number, ix: number, iy: number, iz: number) {
  // Slab test over the ray's forward half-line, written so that a zero
  // direction component (infinite inverse) never produces NaN.
  let near = 0, far = Infinity;
  for (let a = 0; a < 3; a++) {
    const origin = a === 0 ? ox : a === 1 ? oy : oz, inverse = a === 0 ? ix : a === 1 ? iy : iz;
    const min = bounds[o + a], max = bounds[o + 3 + a];
    if (!Number.isFinite(inverse)) { if (origin < min || origin > max) return false; continue; }
    let t0 = (min - origin) * inverse, t1 = (max - origin) * inverse;
    if (t0 > t1) { const swap = t0; t0 = t1; t1 = swap; }
    if (t0 > near) near = t0;
    if (t1 < far) far = t1;
    if (near > far) return false;
  }
  return true;
}

/** Ascending, unique triangle numbers whose padded boxes the local-space ray crosses. */
export function candidateTriangles(bvh: TriangleBvh, ray: Ray, out: number[] = []) {
  out.length = 0;
  if (!bvh.triangleCount) return out;
  const { bounds, first, second, triangles } = bvh;
  const ox = ray.origin.x, oy = ray.origin.y, oz = ray.origin.z;
  const ix = 1 / ray.direction.x, iy = 1 / ray.direction.y, iz = 1 / ray.direction.z;
  const stack = [0];
  while (stack.length) {
    const node = stack.pop()!;
    if (!crossesBox(bounds, 6 * node, ox, oy, oz, ix, iy, iz)) continue;
    const s = second[node];
    if (s >= 0) { for (let i = first[node], end = i + s; i < end; i++) out.push(triangles[i]); }
    else { stack.push(-s - 1, first[node]); }
  }
  // Leaves partition the triangles, so the list is already unique.
  return out.sort((a, b) => a - b);
}

function current(bvh: TriangleBvh, mesh: Mesh) {
  const geometry = mesh.geometry;
  if (geometry.index !== bvh.index || geometry.getAttribute('position') !== bvh.position) return false;
  if ((bvh.index ? bvh.index.version : 0) !== bvh.indexVersion || version(bvh.position) !== bvh.positionVersion) return false;
  // Vertex positions must be the stored ones: no active morph, no skinning.
  if (geometry.morphAttributes.position?.length && mesh.morphTargetInfluences?.some(value => value !== 0)) return false;
  if (mesh.getVertexPosition !== Mesh.prototype.getVertexPosition) return false;
  const drawStart = geometry.drawRange.start;
  if (drawStart % 3 !== 0) return false;
  if (Array.isArray(mesh.material)) for (const group of geometry.groups) if (group.start % 3 !== 0) return false;
  return true;
}

const scratch: number[] = [];

function acceleratedComputeIntersections(this: Mesh, raycaster: Raycaster, intersects: Intersection[], rayLocalSpace: Ray) {
  const bvh = bvhs.get(this.geometry);
  if (!bvh || !current(bvh, this)) { bruteForce!.call(this, raycaster, intersects, rayLocalSpace); return; }
  const candidates = candidateTriangles(bvh, rayLocalSpace, scratch);
  if (!candidates.length) return;
  const geometry = this.geometry, drawStart = geometry.drawRange.start, drawEnd = drawStart + geometry.drawRange.count;
  // The brute-force loop visits groups in order, then triangles in order. Keep
  // that order (it decides ties in the stable distance sort) by running each
  // group over each ascending run of candidates.
  const groups = Array.isArray(this.material) ? geometry.groups.map(group => [group]) : [undefined];
  for (const group of groups) {
    for (let i = 0; i < candidates.length;) {
      let j = i + 1;
      while (j < candidates.length && candidates[j] === candidates[j - 1] + 1) j++;
      const start = Math.max(3 * candidates[i], drawStart), end = Math.min(3 * (candidates[j - 1] + 1), drawEnd);
      i = j;
      if (end <= start) continue;
      const view = Object.create(geometry, { drawRange: { value: { start, count: end - start } }, ...(group ? { groups: { value: group } } : {}) }) as BufferGeometry;
      const mesh = Object.create(this, { geometry: { value: view } }) as Mesh;
      const before = intersects.length;
      bruteForce!.call(mesh, raycaster, intersects, rayLocalSpace);
      for (let k = before; k < intersects.length; k++) intersects[k].object = this;
    }
  }
}

function plainMesh(object: Object3D): object is Mesh {
  const mesh = object as Mesh & { isSkinnedMesh?: boolean; isInstancedMesh?: boolean; isBatchedMesh?: boolean };
  return mesh.isMesh === true && !mesh.isSkinnedMesh && !mesh.isInstancedMesh && !mesh.isBatchedMesh;
}

function install(mesh: Mesh) {
  (mesh as unknown as { _computeIntersections: ComputeIntersections })._computeIntersections = acceleratedComputeIntersections;
}

function acceleratable(mesh: Mesh) {
  return raycastAccelerationSupported && plainMesh(mesh) && !mesh.geometry.morphAttributes.position?.length;
}

/** Accelerates one mesh now. Returns false when it keeps the brute-force loop. */
export function accelerateMesh(mesh: Mesh): boolean {
  if (!acceleratable(mesh)) return false;
  let bvh = bvhs.get(mesh.geometry);
  if (!bvh || !current(bvh, mesh)) {
    bvh = buildTriangleBvh(mesh.geometry);
    if (!bvh) return false;
    bvhs.set(mesh.geometry, bvh);
  }
  install(mesh);
  return true;
}

export type RaycastAccelerationStats = { meshes: number; triangles: number; buildMs: number; longestSliceMs: number; slices: number };
export type RaycastAccelerationSchedule = {
  /**
   * Spends up to `budgetMs` building now. Hover calls this while it still pays
   * for brute-force raycasts: those can leave no idle time at all on a slow
   * device, and the build must not wait behind the very cost it removes.
   * Returns true once every mesh is accelerated.
   */
  advance: (budgetMs: number) => boolean;
  cancel: () => void;
  readonly done: Promise<RaycastAccelerationStats>;
};

const SLICE_MS = 4;
const triangleTotal = (mesh: Mesh) => (mesh.geometry.index ?? mesh.geometry.getAttribute('position'))?.count ?? 0;

/**
 * Accelerates every plain mesh under `root` in idle time, a few milliseconds
 * at a time, so the build never holds a frame. Each mesh keeps the
 * brute-force loop until its own hierarchy is complete; the largest meshes,
 * which cost brute force the most, go first.
 */
export function scheduleRaycastAcceleration(root: Object3D): RaycastAccelerationSchedule {
  const meshes: Mesh[] = [];
  root.traverse(object => { if (plainMesh(object) && acceleratable(object)) meshes.push(object); });
  meshes.sort((a, b) => triangleTotal(b) - triangleTotal(a));
  const idle = typeof window !== 'undefined' && window.requestIdleCallback ? window.requestIdleCallback.bind(window) : undefined;
  const cancelIdle = typeof window !== 'undefined' && window.cancelIdleCallback ? window.cancelIdleCallback.bind(window) : undefined;
  const stats: RaycastAccelerationStats = { meshes: 0, triangles: 0, buildMs: 0, longestSliceMs: 0, slices: 0 };
  let cancelled = false, complete = false, handle: number | undefined, finish: () => void = () => undefined;
  let building: { mesh: Mesh; steps: Generator<void, TriangleBvh | undefined> } | undefined;
  const later = (slice: (deadline?: IdleDeadline) => void) => idle ? idle(slice, { timeout: 1000 }) : setTimeout(slice, 16) as unknown as number;
  const work = (budget: number) => {
    if (cancelled || complete) return complete;
    const t0 = performance.now();
    do {
      if (!building) {
        const mesh = meshes.shift();
        if (!mesh) break;
        const existing = bvhs.get(mesh.geometry);
        if (existing && current(existing, mesh)) { install(mesh); stats.meshes++; continue; }
        building = { mesh, steps: triangleBvhSteps(mesh.geometry) };
      }
      const step = building.steps.next();
      if (step.done) {
        if (step.value && current(step.value, building.mesh)) { bvhs.set(building.mesh.geometry, step.value); install(building.mesh); stats.meshes++; stats.triangles += step.value.triangleCount; }
        building = undefined;
      }
    } while (performance.now() - t0 < budget);
    const ms = performance.now() - t0;
    stats.buildMs += ms; stats.slices++; stats.longestSliceMs = Math.max(stats.longestSliceMs, ms);
    if (!building && !meshes.length) {
      complete = true;
      if (handle !== undefined) { if (idle) cancelIdle?.(handle); else clearTimeout(handle); handle = undefined; }
      finish();
    }
    return complete;
  };
  const done = new Promise<RaycastAccelerationStats>(resolve => {
    finish = () => resolve(stats);
    const slice = (deadline?: IdleDeadline) => {
      handle = undefined;
      // A timed-out idle callback reports no idle time; still make a little progress.
      if (!work(deadline && !deadline.didTimeout ? Math.min(SLICE_MS, deadline.timeRemaining() - 1) : SLICE_MS) && !cancelled) handle = later(slice);
    };
    if (!meshes.length) { complete = true; finish(); } else handle = later(slice);
  });
  return { done, advance: work, cancel() {
    cancelled = true;
    if (handle !== undefined) { if (idle) cancelIdle?.(handle); else clearTimeout(handle); handle = undefined; }
    finish();
  } };
}
