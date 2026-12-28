import * as THREE from 'three';

/** Layer carried only by the LCD display meshes and the lights that shade them. */
export const LCD_ONLY_LAYER = 1;

const IGNORED_KEYS = new Set(['uuid', 'name', 'type', 'id', 'version', 'userData', 'parent', 'children', 'uniforms', 'shadow', 'target', 'defines', 'extensions', 'onBeforeCompile', 'onBeforeRender']);

/**
 * Every input of a console render that can change without the pose moving,
 * captured as a flat list of primitives: each visible object's transform,
 * layers, visibility, geometry versions and material values (numbers, colours,
 * vectors, textures as identity, version and transform), lights and their
 * shadows, the camera, the scene background and environment, and the
 * renderer's size, viewport, tone mapping, colour space, clear colour and
 * shadow-map state. A render target's texture also carries how many times it
 * was rendered to, since rendering into it does not bump its version. The LCD
 * textures are captured without their version: that is the change an
 * LCD-only frame redraws.
 */
function createRenderFingerprint(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, lcdTextures: ReadonlySet<THREE.Texture>, renderTargetRenders: WeakMap<THREE.Texture, number>) {
  const materialKeys = new WeakMap<object, string[]>();
  const keysOf = (source: object) => {
    let keys = materialKeys.get(source);
    if (!keys) { keys = Object.keys(source).filter(key => !IGNORED_KEYS.has(key) && typeof (source as Record<string, unknown>)[key] !== 'function'); materialKeys.set(source, keys); }
    return keys;
  };
  const size = new THREE.Vector2(), viewport = new THREE.Vector4(), color = new THREE.Color();
  function value(out: unknown[], item: unknown) {
    if (item === null || typeof item !== 'object') { out.push(item); return; }
    const object = item as Record<string, unknown> & { isTexture?: boolean; isColor?: boolean; isVector2?: boolean; isVector3?: boolean; isVector4?: boolean; isQuaternion?: boolean; isEuler?: boolean; isMatrix3?: boolean; isMatrix4?: boolean };
    if (object.isTexture) {
      const texture = item as THREE.Texture;
      out.push('texture', texture.id, lcdTextures.has(texture) ? 'lcd' : texture.version, renderTargetRenders.get(texture) ?? 0, texture.offset.x, texture.offset.y, texture.repeat.x, texture.repeat.y, texture.rotation, texture.center.x, texture.center.y, texture.channel, texture.colorSpace);
    } else if (object.isColor) { const c = item as THREE.Color; out.push(c.r, c.g, c.b); }
    else if (object.isVector2) { const v = item as THREE.Vector2; out.push(v.x, v.y); }
    else if (object.isVector3) { const v = item as THREE.Vector3; out.push(v.x, v.y, v.z); }
    else if (object.isVector4 || object.isQuaternion) { const v = item as THREE.Vector4; out.push(v.x, v.y, v.z, v.w); }
    else if (object.isEuler) { const e = item as THREE.Euler; out.push(e.x, e.y, e.z, e.order); }
    else if (object.isMatrix3 || object.isMatrix4) out.push(...(item as THREE.Matrix4).elements);
    else if (Array.isArray(item)) { out.push('array', item.length); for (const entry of item) value(out, entry); }
    else out.push('object', (object as { id?: unknown }).id ?? (object as { uuid?: unknown }).uuid ?? typeof item);
  }
  function properties(out: unknown[], source: object) {
    const record = source as Record<string, unknown>;
    for (const key of keysOf(source)) value(out, record[key]);
  }
  // A material shared by several meshes is captured once per fingerprint.
  const captured = new Set<THREE.Material>();
  function material(out: unknown[], item: THREE.Material) {
    out.push('material', item.uuid, item.version);
    if (captured.has(item)) return;
    captured.add(item);
    properties(out, item);
    const uniforms = (item as THREE.ShaderMaterial).uniforms;
    if (uniforms) for (const name in uniforms) { out.push(name); value(out, uniforms[name].value); }
  }
  function transform(out: unknown[], object: THREE.Object3D) {
    const { position: p, quaternion: q, scale: s } = object;
    out.push(object.id, object.layers.mask, object.renderOrder, p.x, p.y, p.z, q.x, q.y, q.z, q.w, s.x, s.y, s.z, object.matrixAutoUpdate);
    if (!object.matrixAutoUpdate) out.push(...object.matrix.elements);
  }
  return function capture(out: unknown[]) {
    out.length = 0; captured.clear();
    renderer.getDrawingBufferSize(size); renderer.getViewport(viewport);
    out.push(size.x, size.y, renderer.getPixelRatio(), viewport.x, viewport.y, viewport.z, viewport.w, renderer.getScissorTest(), renderer.toneMapping, renderer.toneMappingExposure, renderer.outputColorSpace,
      renderer.getClearColor(color).r, color.g, color.b, renderer.getClearAlpha(), renderer.autoClear, renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil, renderer.sortObjects, renderer.localClippingEnabled, renderer.clippingPlanes.length,
      renderer.shadowMap.enabled, renderer.shadowMap.type, renderer.shadowMap.needsUpdate, renderer.shadowMap.autoUpdate);
    transform(out, camera); out.push(...camera.projectionMatrix.elements);
    value(out, scene.background); value(out, scene.environment); out.push(scene.backgroundIntensity, scene.backgroundBlurriness, scene.environmentIntensity, scene.fog ? 'fog' : null, scene.overrideMaterial?.uuid ?? null);
    if (scene.fog) properties(out, scene.fog);
    scene.traverseVisible(object => {
      transform(out, object);
      const drawable = object as THREE.Mesh;
      if (drawable.geometry) {
        const geometry = drawable.geometry;
        out.push(drawable.castShadow, drawable.receiveShadow, drawable.frustumCulled, geometry.id, geometry.drawRange.start, geometry.drawRange.count, geometry.index?.version ?? null);
        for (const name in geometry.attributes) out.push(name, (geometry.attributes[name] as THREE.BufferAttribute).version);
        if (drawable.morphTargetInfluences) out.push(...drawable.morphTargetInfluences);
        const instanced = object as THREE.InstancedMesh;
        if (instanced.isInstancedMesh) out.push(instanced.count, instanced.instanceMatrix.version, instanced.instanceColor?.version ?? null);
        for (const item of Array.isArray(drawable.material) ? drawable.material : [drawable.material]) material(out, item);
      } else if ((object as THREE.Light).isLight) {
        const light = object as THREE.DirectionalLight;
        out.push('light', light.castShadow); properties(out, light);
        if (light.target) transform(out, light.target);
        if (light.shadow) { const shadow = light.shadow; out.push(shadow.bias, shadow.normalBias, shadow.radius, shadow.blurSamples, shadow.intensity, shadow.mapSize.x, shadow.mapSize.y); transform(out, shadow.camera); out.push(...shadow.camera.projectionMatrix.elements); }
      }
    });
    return out;
  };
}

/** Why a frame cannot be an LCD-only redraw, or null when it can. */
export type LcdOnlyBlock = 'blended' | 'floor' | 'no-reference' | 'changed';

/**
 * Redraws only the two LCD display meshes over the presented frame, for frames
 * where nothing but the LCD textures changed since the last full render.
 *
 * Exact, not approximate: the renderer preserves its drawing buffer, so colour
 * (every MSAA sample) and depth still hold the last full render. The displays
 * are drawn with the same program, uniforms and depth test, without a clear,
 * so each sample they won before they win again, with the new texel, and each
 * sample something nearer covers keeps it. The lights also carry the layer, so
 * the light setup and program are the same as in a full render.
 *
 * Fail-safe, not caller-trusting: every full render of the console scene to the
 * canvas records a fingerprint of all its other inputs (see
 * createRenderFingerprint). An LCD-only redraw is allowed only while the
 * current fingerprint equals that record. Anything else that touches the canvas
 * (another render or clear to it, a resize, a pixel-ratio change, context loss)
 * drops the record, so the next frame renders in full. A change the caller
 * forgot to invalidate therefore still renders in full.
 *
 * What a full render draws after the displays is the transparent floor. Where a
 * display sits below the floor plane the floor covers it, so those frames, and
 * a model with any other transparent or transmissive mesh, render in full.
 */
export function createLcdOnlyRender(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, displays: readonly THREE.Mesh[], floor: THREE.Object3D) {
  for (const display of displays) display.layers.enable(LCD_ONLY_LAYER);
  const blended: THREE.Mesh[] = [];
  scene.traverse(object => {
    if (object instanceof THREE.Light) object.layers.enable(LCD_ONLY_LAYER);
    if (object instanceof THREE.Mesh && object !== floor && !displays.includes(object)) {
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        if (material.transparent || (material as THREE.MeshPhysicalMaterial).transmission > 0) { blended.push(object); break; }
      }
    }
  });
  // The LCD textures are the textures of the display materials.
  const lcdTextures = new Set<THREE.Texture>();
  for (const display of displays) for (const item of Array.isArray(display.material) ? display.material : [display.material])
    for (const entry of Object.values(item)) if ((entry as THREE.Texture | null)?.isTexture) lcdTextures.add(entry as THREE.Texture);
  const renderTargetRenders = new WeakMap<THREE.Texture, number>();
  const capture = createRenderFingerprint(renderer, scene, camera, lcdTextures, renderTargetRenders);
  let reference: unknown[] | null = null, scratch: unknown[] = [];
  let rendering = 0, drawingLcdOnly = false;
  // While the pose moves, the next frame cannot be LCD-only, so a full render
  // need not record a fingerprint: the frame after motion stops renders in
  // full once more and records it.
  const control = { record: true };
  const timing = { captures: 0, totalMs: 0, maxMs: 0, values: 0 };
  const timedCapture = (out: unknown[]) => {
    const started = performance.now(); capture(out);
    const ms = performance.now() - started; timing.captures++; timing.totalMs += ms; timing.maxMs = Math.max(timing.maxMs, ms); timing.values = out.length;
    return out;
  };
  // Watch everything that writes the canvas. Rendering into a target counts
  // towards its textures instead, since that does not bump their version.
  const render = renderer.render.bind(renderer), clear = renderer.clear.bind(renderer);
  renderer.render = (target: THREE.Object3D, view: THREE.Camera) => {
    const renderTarget = renderer.getRenderTarget(), lcdOnly = drawingLcdOnly;
    if (!renderTarget && !lcdOnly) reference = null;
    rendering++;
    try { render(target, view); } finally { rendering--; }
    if (renderTarget) { for (const texture of renderTarget.textures) renderTargetRenders.set(texture, (renderTargetRenders.get(texture) ?? 0) + 1); return; }
    if (!lcdOnly && target === scene && view === camera) {
      if (!control.record) { reference = null; return; }
      const recorded = timedCapture(scratch); scratch = reference ?? []; reference = recorded;
    }
  };
  renderer.clear = (color?: boolean, depth?: boolean, stencil?: boolean) => { if (!rendering && !renderer.getRenderTarget()) reference = null; clear(color, depth, stencil); };
  for (const name of ['setSize', 'setPixelRatio', 'setDrawingBufferSize'] as const) {
    const original = (renderer[name] as (...args: unknown[]) => void).bind(renderer);
    (renderer as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => { reference = null; original(...args); };
  }
  for (const type of ['webglcontextlost', 'webglcontextrestored']) renderer.domElement.addEventListener(type, () => { reference = null; });
  const box = new THREE.Box3(), floorY = new THREE.Vector3(), eye = new THREE.Vector3();
  /** Why the current frame must render in full, or null when an LCD-only redraw gives the same pixels. Call after updating world matrices. */
  function blocked(): LcdOnlyBlock | null {
    if (blended.length) return 'blended';
    const floorHeight = floor.getWorldPosition(floorY).y;
    if (camera.getWorldPosition(eye).y <= floorHeight) return 'floor';
    for (const display of displays) if (display.visible && box.setFromObject(display).min.y <= floorHeight) return 'floor';
    if (!reference) return 'no-reference';
    const current = timedCapture(scratch);
    if (current.length !== reference.length) return 'changed';
    for (let index = 0; index < current.length; index++) if (!Object.is(current[index], reference[index])) return 'changed';
    return null;
  }
  /** Draws the displays over the presented frame: no clear, depth kept, only their layer. */
  function draw() {
    const autoClear = renderer.autoClear, mask = camera.layers.mask;
    renderer.autoClear = false; camera.layers.set(LCD_ONLY_LAYER); drawingLcdOnly = true;
    try { renderer.render(scene, camera); } finally { drawingLcdOnly = false; renderer.autoClear = autoClear; camera.layers.mask = mask; }
  }
  const corner = new THREE.Vector3(), size = new THREE.Vector2();
  /** The visible displays' bounds in drawing-buffer pixels (origin bottom left), or null when none is on screen. */
  function screenRect() {
    renderer.getDrawingBufferSize(size);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const display of displays) {
      if (!display.visible) continue;
      box.setFromObject(display);
      for (let index = 0; index < 8; index++) {
        corner.set(index & 1 ? box.max.x : box.min.x, index & 2 ? box.max.y : box.min.y, index & 4 ? box.max.z : box.min.z).project(camera);
        minX = Math.min(minX, corner.x); maxX = Math.max(maxX, corner.x); minY = Math.min(minY, corner.y); maxY = Math.max(maxY, corner.y);
      }
    }
    const x = Math.max(0, Math.floor((minX + 1) / 2 * size.x) - 2), y = Math.max(0, Math.floor((minY + 1) / 2 * size.y) - 2);
    const width = Math.min(size.x, Math.ceil((maxX + 1) / 2 * size.x) + 2) - x, height = Math.min(size.y, Math.ceil((maxY + 1) / 2 * size.y) + 2) - y;
    return width > 0 && height > 0 ? { x, y, width, height } : null;
  }
  return {
    blocked, draw, screenRect, timing, blended: blended.map(mesh => mesh.name),
    /** Whether the next full renders record a fingerprint; false while the pose moves. */
    set record(value: boolean) { control.record = value; },
  };
}

/**
 * Redraws the displays over the presented frame, reads the canvas (or `rect`),
 * then renders the frame in full and reads it again. Leaves the full render in
 * the drawing buffer. Equal when the LCD-only path is exact for this frame.
 */
export function compareLcdOnlyRender(renderer: THREE.WebGLRenderer, drawLcdOnly: () => void, drawFull: () => void, rect?: { x: number; y: number; width: number; height: number }) {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const { x = 0, y = 0, width = gl.drawingBufferWidth, height = gl.drawingBufferHeight } = rect ?? {};
  const read = () => {
    const readFramebuffer = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), packBuffer = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(x, y, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFramebuffer); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, packBuffer);
    return pixels;
  };
  const started = performance.now();
  drawLcdOnly(); const lcdOnly = read();
  drawFull(); const full = read();
  let differing = 0, maxDelta = 0;
  for (let index = 0; index < full.length; index += 4) {
    let delta = 0;
    for (let channel = 0; channel < 4; channel++) delta = Math.max(delta, Math.abs(full[index + channel] - lcdOnly[index + channel]));
    if (delta) { differing++; if (delta > maxDelta) maxDelta = delta; }
  }
  return { x, y, width, height, differing, maxDelta, ms: +(performance.now() - started).toFixed(1) };
}
