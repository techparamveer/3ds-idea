import assert from 'node:assert/strict';
import test from 'node:test';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Texture, type WebGLRenderer } from 'three';
import type { GLTF, GLTFParser } from 'three/addons/loaders/GLTFLoader.js';
import { trackModelImages } from './texture-upload.ts';

class FakeBitmap {
  closed = false; width: number; height: number;
  constructor(width: number, height: number) { this.width = width; this.height = height; }
  close() { this.closed = true; }
}
(globalThis as unknown as { ImageBitmap: unknown }).ImageBitmap = FakeBitmap;

/** Two glTF textures: 0 is an atlas (with a clone on a hidden mesh), 1 a lens map on the hidden mesh only. */
function loaded() {
  const atlas = new Texture(new FakeBitmap(4, 4)), lens = new Texture(new FakeBitmap(2, 2));
  // A clone shares its source but needs its own GL texture (another colour space).
  const atlasClone = atlas.clone();
  const root = new Group();
  root.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial({ map: atlas })));
  const hidden = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ map: lens, emissiveMap: atlasClone }));
  hidden.visible = false; root.add(hidden);
  const parser = { associations: new Map<unknown, unknown>([[atlas, { textures: 0 }], [lens, { textures: 1 }], [root, { nodes: 0 }]]) } as unknown as GLTFParser;
  return { atlas, lens, atlasClone, root, parser };
}
const renderer = (lost = { value: false }) => ({ getContext: () => ({ isContextLost: () => lost.value }) }) as unknown as WebGLRenderer;
function setup() {
  const model = loaded(), lost = { value: false };
  const reloads: ReturnType<typeof loaded>[] = [];
  const reload = async () => { const again = loaded(); reloads.push(again); return { parser: again.parser } as unknown as GLTF; };
  return { ...model, lost, reloads, images: trackModelImages(renderer(lost), model.root, model.parser, reload) };
}

test('an image is released only when every texture sampling it was uploaded', () => {
  const { atlas, lens, atlasClone, images } = setup();
  const atlasBitmap = atlas.image as FakeBitmap;
  assert.equal(images.release(new Set([atlas])), 0, 'the hidden clone has not been uploaded');
  assert.equal(atlasBitmap.closed, false);
  assert.equal(images.release(new Set([atlas, atlasClone])), 1);
  assert.equal(atlasBitmap.closed, true);
  assert.deepEqual(atlas.image, { width: 4, height: 4, released: true });
  assert.ok(lens.image instanceof FakeBitmap && !lens.image.closed, 'an image not yet uploaded stays decoded');
  assert.equal(images.released, 1);
});

test('a lost context releases nothing; restore takes the reloaded image with the same texture index', async () => {
  const { atlas, atlasClone, lost, reloads, images } = setup();
  lost.value = true;
  assert.equal(images.release(new Set([atlas, atlasClone])), 0);
  lost.value = false;
  assert.equal(images.release(new Set([atlas, atlasClone])), 1);
  await images.restore();
  assert.equal(reloads.length, 1);
  assert.equal(atlas.image, reloads[0].atlas.image, 'texture 0 gets the reloaded texture 0 image');
  assert.equal((atlas.image as FakeBitmap).closed, false);
  assert.equal((reloads[0].lens.image as FakeBitmap).closed, true, 'reloaded images not needed are closed');
  assert.equal(images.released, 0);
});

test('a reload missing a released image fails explicitly and keeps the throwing placeholder', async () => {
  const model = loaded();
  const images = trackModelImages(renderer(), model.root, model.parser, async () => ({ parser: { associations: new Map() } }) as unknown as GLTF);
  images.release(new Set([model.atlas, model.atlasClone]));
  await assert.rejects(images.restore(), /lacks 1 of its released images/);
  assert.deepEqual(model.atlas.image, { width: 4, height: 4, released: true });
});
