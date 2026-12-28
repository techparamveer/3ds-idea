import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { accelerateMesh, raycastAccelerationSupported, scheduleRaycastAcceleration } from './raycast-acceleration.ts';
import { createConsoleFraming } from './framing.ts';
import { resolveModelLayout } from './model-layout.ts';
import { MAX_LID_DEGREES, REST_YAW } from './motion.ts';

// Every field three.js reports, with object identity, in reported order.
function describe(hits: THREE.Intersection[]) {
  return hits.map(hit => ({ object: hit.object, distance: hit.distance, point: hit.point.toArray(), faceIndex: hit.faceIndex,
    face: hit.face && { a: hit.face.a, b: hit.face.b, c: hit.face.c, normal: hit.face.normal.toArray(), materialIndex: hit.face.materialIndex },
    uv: hit.uv?.toArray(), uv1: hit.uv1?.toArray(), normal: hit.normal?.toArray(), barycoord: hit.barycoord?.toArray() }));
}
function bruteForce(mesh: THREE.Mesh) { Reflect.deleteProperty(mesh, '_computeIntersections'); }
function compareAll(root: THREE.Object3D, rays: THREE.Ray[], meshes: THREE.Mesh[]) {
  const raycaster = new THREE.Raycaster();
  const run = () => rays.map(ray => { raycaster.ray.copy(ray); return describe(raycaster.intersectObject(root, true)); });
  meshes.forEach(bruteForce);
  const expected = run();
  for (const mesh of meshes) assert.equal(accelerateMesh(mesh), true, mesh.name);
  const actual = run();
  for (let i = 0; i < rays.length; i++) assert.deepStrictEqual(actual[i], expected[i], `ray ${i}`);
  return expected;
}
function seeded(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; }

test('the pinned three.js exposes the per-triangle loop the acceleration reuses', () => {
  assert.equal(raycastAccelerationSupported, true, 'Mesh.prototype._computeIntersections is missing: raycasts stay brute force; update raycast-acceleration.ts for this three.js');
});

test('accelerated raycasts equal brute force on varied synthetic meshes', () => {
  const random = seeded(7), root = new THREE.Group(), meshes: THREE.Mesh[] = [];
  const sides = [THREE.FrontSide, THREE.BackSide, THREE.DoubleSide];
  for (let m = 0; m < 12; m++) {
    const triangles = 40 + Math.floor(random() * 400), positions: number[] = [];
    for (let t = 0; t < triangles; t++) {
      const cx = random() * 2 - 1, cy = random() * 2 - 1, cz = random() * 2 - 1, s = .05 + random() * .3;
      for (let v = 0; v < 3; v++) positions.push(cx + (random() - .5) * s, cy + (random() - .5) * s, cz + (random() - .5) * s);
    }
    let geometry = new THREE.BufferGeometry();
    if (m % 4 === 3) {
      // Interleaved positions take the accessor path.
      const data = new Float32Array(positions.length / 3 * 4);
      for (let v = 0; v < positions.length / 3; v++) data.set(positions.slice(3 * v, 3 * v + 3), 4 * v);
      geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(data, 4), 3, 0));
    } else geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(positions.slice(0, positions.length / 3 * 2), 2));
    if (m % 2 === 0) {
      // Indexed, with shared vertices and a reversed order.
      const index: number[] = [];
      for (let t = triangles - 1; t >= 0; t--) index.push(3 * t, 3 * t + 1, 3 * t + 2);
      geometry.setIndex(index);
    }
    geometry.computeVertexNormals();
    let material: THREE.Material | THREE.Material[] = new THREE.MeshBasicMaterial({ side: sides[m % 3] });
    if (m % 3 === 1) {
      const third = 3 * Math.floor(triangles / 3);
      geometry.addGroup(0, third, 0); geometry.addGroup(third, 3 * triangles - third, 1); geometry.addGroup(third - 6, 12, 2);
      material = sides.map(side => new THREE.MeshBasicMaterial({ side }));
    }
    if (m === 5) geometry.setDrawRange(6, 3 * Math.floor(triangles / 2));
    if (m === 8) geometry = geometry.toNonIndexed();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `mesh-${m}`; mesh.position.set(random() - .5, random() - .5, random() - .5); mesh.rotation.set(random() * 3, random() * 3, random() * 3);
    mesh.scale.set(.5 + random(), .5 + random(), .5 + random());
    if (m === 9) mesh.visible = false;
    root.add(mesh); meshes.push(mesh);
  }
  root.updateMatrixWorld(true);
  const rays: THREE.Ray[] = [];
  for (let i = 0; i < 1500; i++) {
    const origin = new THREE.Vector3(random() - .5, random() - .5, random() - .5).normalize().multiplyScalar(4);
    const target = new THREE.Vector3(random() - .5, random() - .5, random() - .5).multiplyScalar(1.5);
    rays.push(new THREE.Ray(origin, target.sub(origin).normalize()));
  }
  // Axis-parallel rays exercise infinite inverse directions.
  for (let i = 0; i < 100; i++) rays.push(new THREE.Ray(new THREE.Vector3(random() - .5, random() - .5, 5), new THREE.Vector3(0, 0, -1)));
  const hits = compareAll(root, rays, meshes);
  assert.ok(hits.filter(list => list.length).length > 500, 'the rays must hit something');
});

test('changed or deforming geometry falls back to the exact brute-force loop', () => {
  const mesh = new THREE.Mesh(new THREE.TorusKnotGeometry(1, .3, 64, 8), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.updateMatrixWorld(true);
  assert.equal(accelerateMesh(mesh), true);
  const position = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < position.count; i++) position.setX(i, position.getX(i) * 1.5);
  position.needsUpdate = true;
  mesh.geometry.computeBoundingSphere(); mesh.geometry.computeBoundingBox();
  const raycaster = new THREE.Raycaster(), run = () => {
    const hits = [];
    for (let x = -2.4; x <= 2.4; x += .1) { raycaster.ray.set(new THREE.Vector3(x, .05, 5), new THREE.Vector3(0, 0, -1)); hits.push(describe(raycaster.intersectObject(mesh))); }
    return hits;
  };
  const accelerated = run();
  bruteForce(mesh);
  const expected = run();
  assert.deepStrictEqual(accelerated, expected);
  // Some hits lie on the stretched surface, outside the stale hierarchy's boxes.
  assert.ok(expected.some((hits, i) => hits.length && Math.abs(-2.4 + .1 * i) > 1.75));
  // Accelerating again rebuilds for the new positions, still exact.
  assert.equal(accelerateMesh(mesh), true);
  assert.deepStrictEqual(run(), expected);
  // Morph targets deform vertices at raycast time: never accelerated.
  const morphed = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  morphed.geometry.morphAttributes.position = [morphed.geometry.getAttribute('position').clone()];
  morphed.updateMorphTargets();
  assert.equal(accelerateMesh(morphed), false);
  assert.equal(accelerateMesh(new THREE.SkinnedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())), false);
});

test('the scheduled build finishes through advance() alone and stays exact', async () => {
  const root = new THREE.Group(), meshes = [new THREE.TorusKnotGeometry(1, .3, 200, 16), new THREE.SphereGeometry(1, 64, 32), new THREE.BoxGeometry()].map((geometry, i) => {
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })); mesh.position.x = 3 * i - 3; root.add(mesh); return mesh;
  });
  root.updateMatrixWorld(true);
  const raycaster = new THREE.Raycaster(), run = () => { const hits = []; for (let x = -5; x <= 5; x += .05) { raycaster.ray.set(new THREE.Vector3(x, .1, 5), new THREE.Vector3(0, 0, -1)); hits.push(describe(raycaster.intersectObject(root, true))); } return hits; };
  const expected = run();
  const schedule = scheduleRaycastAcceleration(root);
  let rounds = 0;
  while (!schedule.advance(1)) { rounds++; assert.deepStrictEqual(run(), expected, `round ${rounds}`); }
  assert.ok(rounds > 1, 'the build is spread over several advances');
  for (const mesh of meshes) assert.ok(Object.hasOwn(mesh, '_computeIntersections'), mesh.geometry.type);
  assert.equal((await schedule.done).meshes, 3);
  assert.deepStrictEqual(run(), expected);
});

// The delivered console model, with its textures removed (Node cannot decode
// images; raycasts read only geometry, transforms and material sides).
const MODEL = new URL('../../public/models/candidates/joshua-xl.b20054a33657.packed.glb', import.meta.url);
function geometryOnlyGlb(bytes: Buffer) {
  const length = bytes.readUInt32LE(12), json = JSON.parse(bytes.subarray(20, 20 + length).toString());
  const strip = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key.endsWith('Texture') && child && typeof (child as { index?: unknown }).index === 'number') delete (value as Record<string, unknown>)[key];
      else strip(child);
    }
  };
  strip(json.materials); delete json.images; delete json.textures; delete json.samplers;
  json.extensionsUsed = json.extensionsUsed?.filter((name: string) => name !== 'EXT_texture_webp');
  if (json.extensionsRequired) json.extensionsRequired = json.extensionsRequired.filter((name: string) => name !== 'EXT_texture_webp');
  let text = Buffer.from(JSON.stringify(json));
  text = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 0x20)]);
  const header = Buffer.alloc(20); header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(text.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
  const glb = Buffer.concat([header, text, bytes.subarray(20 + length)]); glb.writeUInt32LE(glb.length, 8);
  return glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);
}
const modelBytes = existsSync(MODEL) ? readFileSync(MODEL) : undefined;
const realModel = modelBytes && modelBytes.readUInt32LE(0) === 0x46546c67;

test('the console model hits exactly as brute force on a 625-point grid in open, turned and closed poses', { skip: realModel ? false : 'packed console GLB not present (git lfs pull)' }, async () => {
  const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parse(geometryOnlyGlb(modelBytes!), '', resolve, reject));
  // As console-scene.ts assembles it.
  const pivot = new THREE.Group(), model = gltf.scene; model.scale.setScalar(10); pivot.add(model);
  const layout = resolveModelLayout(model);
  model.traverse(o => { if (o instanceof THREE.Mesh && o.userData.console_replace_with_display === true) o.visible = false; });
  for (const [name, placement] of [['Display_Top', layout.screens.top], ['Display_Touch', layout.screens.bottom]] as const) {
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(placement.widthMm, placement.heightMm), new THREE.MeshBasicMaterial());
    screen.name = name; screen.position.copy(placement.position); screen.quaternion.copy(placement.quaternion); placement.parent.add(screen);
  }
  const meshes: THREE.Mesh[] = []; model.traverse(o => { if (o instanceof THREE.Mesh) meshes.push(o); });
  const camera = new THREE.PerspectiveCamera(33, 1440 / 900, .01, 100); camera.position.set(.08, 2.45, 2.65); camera.lookAt(0, .28, -.15);
  const fit = createConsoleFraming(model, camera), raycaster = new THREE.Raycaster(), mouse = new THREE.Vector2();
  const poses = [{ name: 'open', angle: MAX_LID_DEGREES, yaw: REST_YAW, pitch: 0 }, { name: 'turned', angle: 90, yaw: 2.4, pitch: .5 }, { name: 'closed', angle: 0, yaw: 0, pitch: -.4 }];
  const visible = (hits: THREE.Intersection[]) => hits.find(hit => { for (let node: THREE.Object3D | null = hit.object; node; node = node.parent) if (!node.visible) return false; return true; });
  let hitCount = 0;
  for (const pose of poses) {
    layout.hinge.rotation.x = -pose.angle * Math.PI / 180; pivot.rotation.set(pose.pitch, pose.yaw, 0);
    const lcd = pose.angle > 12; for (const name of ['Display_Top', 'Display_Touch']) model.getObjectByName(name)!.visible = lcd;
    pivot.updateMatrixWorld(true); fit({ margin: .88, bottomAnchor: 0 }); camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
    // A 25 x 25 grid over the console's projected bounds, edges included.
    const box = new THREE.Box3().setFromObject(pivot), min = new THREE.Vector2(Infinity, Infinity), max = new THREE.Vector2(-Infinity, -Infinity);
    for (let corner = 0; corner < 8; corner++) {
      const v = new THREE.Vector3(corner & 1 ? box.max.x : box.min.x, corner & 2 ? box.max.y : box.min.y, corner & 4 ? box.max.z : box.min.z).project(camera);
      min.min(new THREE.Vector2(v.x, v.y)); max.max(new THREE.Vector2(v.x, v.y));
    }
    const rays: THREE.Ray[] = [];
    for (let y = 0; y < 25; y++) for (let x = 0; x < 25; x++) {
      mouse.set(min.x + (max.x - min.x) * x / 24, max.y - (max.y - min.y) * y / 24); raycaster.setFromCamera(mouse, camera); rays.push(raycaster.ray.clone());
    }
    const expected = compareAll(pivot, rays, meshes);
    // The scene's own pick (first visible hit) therefore matches too.
    for (const [i, ray] of rays.entries()) {
      raycaster.ray.copy(ray);
      const picked = visible(raycaster.intersectObject(pivot, true)), first = expected[i].find(hit => { for (let node: THREE.Object3D | null = hit.object; node; node = node.parent) if (!node.visible) return false; return true; });
      assert.equal(picked?.object, first?.object, `${pose.name} ${i}`); assert.equal(picked?.distance, first?.distance);
      if (picked) hitCount++;
    }
  }
  assert.ok(hitCount > 450, `grid must cover the console (${hitCount} hits)`);
});
