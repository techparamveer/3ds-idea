import * as THREE from 'three';
import type { GLTF, GLTFParser } from 'three/addons/loaders/GLTFLoader.js';

/** Uploads every texture the visible model samples, one texture per task, and
 * resolves once all are resident. The first render then has nothing left to
 * upload, and network and decode callbacks run between the uploads instead of
 * waiting behind one long task. Uploading early changes no pixels: it is the
 * same `initTexture` path the first render would take. Returns the textures
 * it uploaded. */
export async function uploadModelTextures(renderer: THREE.WebGLRenderer, root: THREE.Object3D): Promise<ReadonlySet<THREE.Texture>> {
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
  return textures;
}

/** Decoded glTF images, dropped once the GPU holds every texture that samples them. */
export type ModelImages = {
  /** Closes each decoded image whose every model texture is in `uploaded`; returns how many. */
  release: (uploaded: ReadonlySet<THREE.Texture>) => number;
  /** Reloads the model and puts its freshly decoded images back. Await it before drawing in a restored context. */
  restore: () => Promise<void>;
  /** Images currently released. */
  readonly released: number;
};

/**
 * three keeps each decoded ImageBitmap in `texture.source.data` after upload
 * and reads it again only to upload into a new GL context. The packed model's
 * 30 images decode to ~805 MB of RGBA in the renderer process. Release them
 * once uploaded. A restored context gets them back from `reload`, which loads
 * the same (immutable, HTTP-cached) model again; images are matched by glTF
 * texture index through the public `parser.associations`.
 */
export function trackModelImages(renderer: THREE.WebGLRenderer, root: THREE.Object3D, parser: GLTFParser, reload: () => Promise<GLTF>): ModelImages {
  const indexBySource = textureIndexBySource(parser);
  const released = new Set<THREE.Source<unknown>>();
  let restoring: Promise<void> | undefined;
  /** Every model texture by decoded image, including hidden meshes and clones with other settings. */
  const users = () => {
    const bySource = new Map<THREE.Source<unknown>, Set<THREE.Texture>>();
    root.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        for (const value of Object.values(material)) {
          if (!(value instanceof THREE.Texture) || !indexBySource.has(value.source)) continue;
          const textures = bySource.get(value.source) ?? new Set();
          bySource.set(value.source, textures.add(value));
        }
      }
    });
    return bySource;
  };
  return {
    get released() { return released.size; },
    release(uploaded) {
      if (restoring || renderer.getContext().isContextLost()) return 0;
      let count = 0;
      for (const [source, textures] of users()) {
        const image = source.data;
        // A texture that was never uploaded (a hidden mesh) needs the image later.
        if (!(image instanceof ImageBitmap) || ![...textures].every(texture => uploaded.has(texture))) continue;
        // An unexpected upload from this placeholder throws rather than drawing black.
        source.data = { width: image.width, height: image.height, released: true };
        image.close();
        released.add(source);
        count++;
      }
      return count;
    },
    restore() {
      restoring ??= reload().then(gltf => {
        const fresh = new Map<number, ImageBitmap>();
        for (const [source, index] of textureIndexBySource(gltf.parser)) if (source.data instanceof ImageBitmap) fresh.set(index, source.data);
        const needed = [...users().keys()].filter(source => released.has(source));
        const missing = needed.filter(source => !fresh.has(indexBySource.get(source)!));
        if (missing.length) {
          for (const image of fresh.values()) image.close();
          throw new Error(`The reloaded model lacks ${missing.length} of its released images.`);
        }
        const used = new Set<ImageBitmap>();
        for (const source of needed) {
          const image = fresh.get(indexBySource.get(source)!)!;
          source.data = image; used.add(image); released.delete(source);
        }
        for (const image of fresh.values()) if (!used.has(image)) image.close();
      }).finally(() => { restoring = undefined; });
      return restoring;
    },
  };
}

/** glTF texture index for each decoded image, from the parser's public associations. A separate scope, so nothing keeps the parser alive. */
function textureIndexBySource(parser: GLTFParser) {
  const indexBySource = new Map<THREE.Source<unknown>, number>();
  for (const [object, reference] of parser.associations) {
    if (object instanceof THREE.Texture && reference.textures !== undefined && object.source.data instanceof ImageBitmap && !indexBySource.has(object.source)) indexBySource.set(object.source, reference.textures);
  }
  return indexBySource;
}

// setTimeout(0) is clamped to 4 ms once nested, which adds up over ~30 textures.
function yieldToMain(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (scheduler?.yield) return scheduler.yield();
  return new Promise(resolve => { const channel = new MessageChannel(); channel.port1.onmessage = () => { channel.port1.close(); resolve(); }; channel.port2.postMessage(null); });
}
