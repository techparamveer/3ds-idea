import * as THREE from 'three';
import type { GLTFParser } from 'three/addons/loaders/GLTFLoader.js';

/** Uploads every texture the visible model samples, one texture per task, and
 * resolves once all are resident. The first render then has nothing left to
 * upload, and network and decode callbacks run between the uploads instead of
 * waiting behind one long task. Uploading early changes no pixels: it is the
 * same `initTexture` path the first render would take. */
export async function uploadModelTextures(renderer: THREE.WebGLRenderer, root: THREE.Object3D) {
  const textures = new Set<THREE.Texture>();
  root.traverseVisible(object => {
    if (!(object instanceof THREE.Mesh)) return;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (material.visible) for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
    }
  });
  for (const texture of textures) {
    renderer.initTexture(texture);
    await yieldToMain();
  }
}

/** Decoded glTF images, dropped once the GPU holds every texture that samples them. */
export type ModelImages = {
  /** Closes each decoded image whose textures are all resident; returns how many. */
  release: () => number;
  /** Decodes the released images the model still samples. Await it before drawing in a restored context. */
  restore: () => Promise<void>;
  /** Images currently released. */
  readonly released: number;
};

type ParserImages = {
  json: { images?: { bufferView?: number; mimeType?: string }[] };
  sourceCache: Record<string, Promise<THREE.Texture>>;
  textureLoader: { options?: ImageBitmapOptions };
};

/**
 * three keeps each decoded ImageBitmap in `texture.source.data` after upload
 * and reads it again only to upload into a new GL context. The packed model's
 * 30 images decode to ~805 MB of RGBA in the renderer process. Keep only their
 * encoded bytes (~8 MB, in blob storage) so a restored context can decode them
 * again, with GLTFLoader's own ImageBitmap options, before its next frame.
 */
export async function trackModelImages(renderer: THREE.WebGLRenderer, root: THREE.Object3D, parser: GLTFParser): Promise<ModelImages> {
  const { encoded, decodeOptions } = await encodedImages(parser);
  const released = new Set<THREE.Source<unknown>>();
  let restoring: Promise<void> | undefined;
  /** Every model texture by image, including hidden meshes and clones with other sampler settings. */
  const users = () => {
    const bySource = new Map<THREE.Source<unknown>, Set<THREE.Texture>>();
    root.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        for (const value of Object.values(material)) {
          if (!(value instanceof THREE.Texture) || !encoded.has(value.source)) continue;
          const textures = bySource.get(value.source) ?? new Set();
          bySource.set(value.source, textures.add(value));
        }
      }
    });
    return bySource;
  };
  const resident = (texture: THREE.Texture) => {
    const properties = renderer.properties.get(texture) as { __webglTexture?: WebGLTexture; __version?: number };
    return properties.__webglTexture !== undefined && properties.__version === texture.version;
  };
  return {
    get released() { return released.size; },
    release() {
      if (restoring || renderer.getContext().isContextLost()) return 0;
      let count = 0;
      for (const [source, textures] of users()) {
        const image = source.data;
        // A texture not yet drawn needs its own upload, so its image stays decoded.
        if (!(image instanceof ImageBitmap) || ![...textures].every(resident)) continue;
        // An unexpected upload from this placeholder throws rather than drawing black.
        source.data = { width: image.width, height: image.height, released: true };
        image.close();
        released.add(source);
        count++;
      }
      return count;
    },
    restore() {
      restoring ??= Promise.all([...users().keys()].filter(source => released.has(source)).map(async source => {
        source.data = await createImageBitmap(encoded.get(source)!, decodeOptions);
        released.delete(source);
      })).then(() => undefined).finally(() => { restoring = undefined; });
      return restoring;
    },
  };
}

/** A separate scope, so the returned closures cannot keep the parser and its buffers alive. */
async function encodedImages(parser: GLTFParser) {
  const { json, sourceCache, textureLoader } = parser as unknown as ParserImages;
  // GLTFLoader's ImageBitmapLoader adds colorSpaceConversion to every decode.
  const decodeOptions: ImageBitmapOptions = { ...textureLoader.options, colorSpaceConversion: 'none' };
  const encoded = new Map<THREE.Source<unknown>, Blob>();
  await Promise.all(Object.entries(sourceCache).map(async ([index, loaded]) => {
    const definition = json.images?.[Number(index)];
    const texture = await loaded.catch(() => null);
    if (!texture || !(texture.source.data instanceof ImageBitmap) || definition?.bufferView === undefined) return;
    const bytes: ArrayBuffer = await parser.getDependency('bufferView', definition.bufferView);
    encoded.set(texture.source, new Blob([bytes], { type: definition.mimeType }));
  }));
  return { encoded, decodeOptions };
}

// setTimeout(0) is clamped to 4 ms once nested, which adds up over ~30 textures.
function yieldToMain(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (scheduler?.yield) return scheduler.yield();
  return new Promise(resolve => { const channel = new MessageChannel(); channel.port1.onmessage = () => { channel.port1.close(); resolve(); }; channel.port2.postMessage(null); });
}
