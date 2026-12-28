/**
 * Decides, after each LCD paint, which of the two LCD canvases must be
 * uploaded again. A canvas is skipped only when its pixels are byte-identical
 * to the content of its last upload, so the texture already holds exactly what
 * the canvas holds: skipping can never change what the display meshes show.
 *
 * Idle stock screens repaint identical frames on the LCD cadence. Without this
 * each repaint re-uploads 1.07 MB, regenerates two mip chains and redraws the
 * whole console scene.
 *
 * The comparison is a pixel readback, which costs main-thread time. It only
 * pays off when both screens are unchanged (then the scene render is skipped),
 * so the lower screen is read only when the upper one matched, and a pair that
 * keeps changing (HOME, animated portfolio screens) is compared ever less often
 * (exponential backoff). An uncompared paint is uploaded, as before.
 */
export type LcdUploadDecision = Readonly<{ upper: boolean; lower: boolean }>;
export type LcdPixels = ArrayLike<number> & { readonly length: number };

/** Default: after repeated changes compare at most every 32 paints (1.6 s at 20 Hz). */
export const LCD_GATE_MAX_BACKOFF = 32;

export function samePixels(a: LcdPixels, b: LcdPixels): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
  return true;
}

/** Pure policy. `readUpper`/`readLower` return the canvas's current pixels; the
 * gate keeps the returned arrays as the reference for the next comparison. */
export function createLcdUploadGate(readUpper: () => LcdPixels, readLower: () => LcdPixels, maxBackoff = LCD_GATE_MAX_BACKOFF) {
  let upper: LcdPixels | null = null, lower: LcdPixels | null = null;
  let streak = 0, skip = 0;
  const stats = { paints: 0, reads: 0, upperSkipped: 0, lowerSkipped: 0 };
  function uploadBoth(): LcdUploadDecision { upper = lower = null; return { upper: true, lower: true }; }
  function changed(): void {
    streak++;
    skip = Math.min(maxBackoff, 2 ** (streak - 1) - 1);
  }
  return {
    /** Call after each paint of both canvases. True means that canvas must be uploaded.
     * Without `compare` both are uploaded unread (input paints keep their latency). */
    decide(compare = true): LcdUploadDecision {
      stats.paints++;
      if (!compare) return uploadBoth();
      if (skip > 0) { skip--; return uploadBoth(); }
      const previousUpper = upper;
      upper = readUpper(); stats.reads++;
      if (!previousUpper || !samePixels(upper, previousUpper)) {
        // A first reference read is not evidence of change.
        if (previousUpper) changed();
        lower = null; return { upper: true, lower: true };
      }
      const previousLower = lower;
      lower = readLower(); stats.reads++;
      stats.upperSkipped++;
      if (!previousLower || !samePixels(lower, previousLower)) {
        if (previousLower) changed();
        return { upper: false, lower: true };
      }
      streak = 0; stats.lowerSkipped++;
      return { upper: false, lower: false };
    },
    /** The textures may no longer hold the references (context loss, external upload). */
    reset() { upper = lower = null; streak = 0; skip = 0; },
    stats: () => ({ ...stats }),
  };
}

/** Exact pixel reader for an accelerated LCD canvas. The canvas is copied into a
 * private CPU-backed canvas first, so the LCD canvas itself is never the target of
 * getImageData and keeps its raster backend. */
export function createCanvasPixelReader(source: HTMLCanvasElement): () => Uint32Array {
  const copy = document.createElement('canvas');
  copy.width = source.width; copy.height = source.height;
  const context = copy.getContext('2d', { willReadFrequently: true, alpha: true })!;
  return () => {
    if (copy.width !== source.width || copy.height !== source.height) { copy.width = source.width; copy.height = source.height; }
    context.globalCompositeOperation = 'copy';
    context.imageSmoothingEnabled = false;
    context.drawImage(source, 0, 0);
    return new Uint32Array(context.getImageData(0, 0, copy.width, copy.height).data.buffer);
  };
}
