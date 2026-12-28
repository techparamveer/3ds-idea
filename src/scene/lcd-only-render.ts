import * as THREE from 'three';

/** Layer carried only by the LCD display meshes and the lights that shade them. */
export const LCD_ONLY_LAYER = 1;

/**
 * Redraws only the two LCD display meshes over the presented frame, for frames
 * where the render schedule reports that nothing but the LCD textures changed.
 *
 * Exact, not approximate: the renderer preserves its drawing buffer, so colour
 * (every MSAA sample) and depth still hold the last full render. The displays
 * are drawn with the same program, uniforms and depth test, without a clear,
 * so each sample they won before they win again, with the new texel, and each
 * sample something nearer covers keeps it. The lights also carry the layer, so
 * the light setup and program are the same as in a full render.
 *
 * What a full render draws after the displays is the transparent floor. Where a
 * display sits below the floor plane the floor covers it, so those frames, and
 * a model with any other transparent or transmissive mesh, render in full.
 */
export function createLcdOnlyRender(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, displays: readonly THREE.Mesh[], floor: THREE.Object3D) {
  for (const display of displays) display.layers.enable(LCD_ONLY_LAYER);
  const layered: THREE.Object3D[] = [];
  const blended: THREE.Mesh[] = [];
  scene.traverse(object => {
    if (object instanceof THREE.Light) { object.layers.enable(LCD_ONLY_LAYER); layered.push(object); }
    if (object instanceof THREE.Mesh && object !== floor && !displays.includes(object)) {
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        if (material.transparent || (material as THREE.MeshPhysicalMaterial).transmission > 0) { blended.push(object); break; }
      }
    }
  });
  const box = new THREE.Box3(), floorY = new THREE.Vector3(), eye = new THREE.Vector3();
  /** True when an LCD-only redraw gives the same pixels as a full render of the current pose. Call after updating world matrices. */
  function exact() {
    if (blended.length) return false;
    const floorHeight = floor.getWorldPosition(floorY).y;
    if (camera.getWorldPosition(eye).y <= floorHeight) return false;
    for (const display of displays) if (display.visible && box.setFromObject(display).min.y <= floorHeight) return false;
    return true;
  }
  /** Draws the displays over the presented frame: no clear, depth kept, only their layer. */
  function draw() {
    const autoClear = renderer.autoClear, mask = camera.layers.mask;
    renderer.autoClear = false; camera.layers.set(LCD_ONLY_LAYER);
    try { renderer.render(scene, camera); } finally { renderer.autoClear = autoClear; camera.layers.mask = mask; }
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
  return { exact, draw, screenRect, blended: blended.map(mesh => mesh.name) };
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
