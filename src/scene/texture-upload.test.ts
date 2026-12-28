import assert from 'node:assert/strict';
import test from 'node:test';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Texture, type WebGLRenderer } from 'three';
import type { GLTFParser } from 'three/addons/loaders/GLTFLoader.js';
import { trackModelImages } from './texture-upload.ts';

class FakeBitmap {
  closed = false; width: number; height: number;
  constructor(width: number, height: number) { this.width = width; this.height = height; }
  close() { this.closed = true; }
}
const globals = globalThis as unknown as { ImageBitmap: unknown; createImageBitmap: unknown };
globals.ImageBitmap = FakeBitmap;
const decodes: { blob: Blob; options: unknown }[] = [];
globals.createImageBitmap = async (blob: Blob, options: unknown) => { decodes.push({ blob, options }); return new FakeBitmap(4, 4); };

function setup() {
  const atlas = new Texture(new FakeBitmap(4, 4)), lens = new Texture(new FakeBitmap(2, 2));
  // A clone shares its source but needs its own GL texture (another colour space).
  const atlasClone = atlas.clone();
  for (const texture of [atlas, lens]) texture.needsUpdate = true;
  const root = new Group();
  root.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial({ map: atlas })));
  const hidden = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ map: lens, emissiveMap: atlasClone }));
  hidden.visible = false; root.add(hidden);
  const uploaded = new Set<Texture>();
  const lost = { value: false };
  const renderer = {
    properties: { get: (texture: Texture) => uploaded.has(texture) ? { __webglTexture: {}, __version: texture.version } : {} },
    getContext: () => ({ isContextLost: () => lost.value }),
  } as unknown as WebGLRenderer;
  const parser = {
    json: { images: [{ bufferView: 0, mimeType: 'image/webp' }, { bufferView: 1, mimeType: 'image/webp' }] },
    sourceCache: { 0: Promise.resolve(atlas), 1: Promise.resolve(lens) },
    textureLoader: { options: { premultiplyAlpha: 'none' } },
    getDependency: async (_type: string, index: number) => new Uint8Array([index]).buffer,
  } as unknown as GLTFParser;
  return { atlas, lens, atlasClone, root, uploaded, lost, renderer, parser };
}

test('an image is released only when every texture sampling it is resident', async () => {
  const { atlas, lens, atlasClone, root, uploaded, renderer, parser } = setup();
  const images = await trackModelImages(renderer, root, parser);
  const atlasBitmap = atlas.image as FakeBitmap;
  uploaded.add(atlas);
  assert.equal(images.release(), 0, 'the hidden clone has not been uploaded');
  assert.equal(atlasBitmap.closed, false);
  uploaded.add(atlasClone);
  assert.equal(images.release(), 1);
  assert.equal(atlasBitmap.closed, true);
  assert.deepEqual(atlas.image, { width: 4, height: 4, released: true });
  assert.ok(lens.image instanceof FakeBitmap && !lens.image.closed, 'an image not yet uploaded stays decoded');
  assert.equal(images.released, 1);
});

test('a lost context releases nothing, and restore decodes released images with the loader options', async () => {
  const { atlas, atlasClone, root, uploaded, lost, renderer, parser } = setup();
  const images = await trackModelImages(renderer, root, parser);
  uploaded.add(atlas).add(atlasClone);
  lost.value = true;
  assert.equal(images.release(), 0);
  lost.value = false;
  assert.equal(images.release(), 1);
  decodes.length = 0;
  await images.restore();
  assert.equal(decodes.length, 1);
  assert.deepEqual(decodes[0].options, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  assert.deepEqual(new Uint8Array(await decodes[0].blob.arrayBuffer()), new Uint8Array([0]));
  assert.ok(atlas.image instanceof FakeBitmap && !atlas.image.closed);
  assert.equal(images.released, 0);
});
