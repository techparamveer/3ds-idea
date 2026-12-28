/** Tracks whether the next console frame can differ from the last presented one.
 *
 * The WebGL canvas keeps showing its last frame when nothing is drawn, so an
 * unchanged pose with unchanged LCD textures and materials needs no render.
 * Geometry motion (hinge, pose, zoom, pressed controls) is sampled as numbers;
 * texture, material and drawing-buffer changes invalidate explicitly.
 * Only geometry motion invalidates the shadow map: LCD content casts no shadow.
 *
 * A frame where only the LCD textures changed is `lcdOnly`: the drawing buffer
 * is preserved, so redrawing just the two display meshes over the presented
 * frame gives the same pixels as a full render. Anything else that changes the
 * picture without moving the pose must call `invalidate()`, never
 * `invalidateLcd()`, or it would not reach the canvas until the pose moves.
 */
export function createRenderSchedule(epsilon = 1e-6) {
  let presented: number[] | null = null;
  let invalidated = true;
  let lcdInvalidated = false;
  function moved(sample: readonly number[]) {
    if (!presented || presented.length !== sample.length) return true;
    for (let index = 0; index < sample.length; index++) {
      const previous = presented[index], next = sample[index];
      if (previous === next) continue;
      if (!(Math.abs(previous - next) <= epsilon)) return true;
    }
    return false;
  }
  return {
    /** A texture, material or drawing-buffer change must reach the canvas. */
    invalidate() { invalidated = true; },
    /** Only the LCD display textures changed. */
    invalidateLcd() { lcdInvalidated = true; },
    /** Returns whether to render, whether only the displays need redrawing, and whether the shadow map needs recomputing. */
    plan(sample: readonly number[]) {
      const geometry = moved(sample);
      return { render: geometry || invalidated || lcdInvalidated, lcdOnly: !geometry && !invalidated && lcdInvalidated, shadows: geometry };
    },
    /** Record the frame that was drawn. */
    presented(sample: readonly number[]) { presented = [...sample]; invalidated = false; lcdInvalidated = false; },
  };
}
