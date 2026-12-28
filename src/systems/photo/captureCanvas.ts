/**
 * captureCanvas.ts — a drawn canvas as an encoded picture: what Photo mode saves (PNG) and what
 * the Workshop puts in a shared river (a small WebP, #658 D).
 *
 * A WebGL canvas without `preserveDrawingBuffer` holds its picture only until the browser
 * composites, so both callers start here in the same task that drew the frame: `toBlob` takes its
 * copy when it is called, and `shrinkCanvas` copies at once.
 */

/** `canvas` encoded, or null when the browser refuses. A type it cannot encode comes back as PNG: check `blob.type`. */
export function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob(resolve, type, quality);
    } catch {
      resolve(null);
    }
  });
}

/** A `width` × `height` copy of the middle of `canvas` (cover, not stretch), over `background`. */
export function shrinkCanvas(canvas: HTMLCanvasElement, width: number, height: number, background: string): HTMLCanvasElement | null {
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = out.getContext('2d');
  if (!ctx || canvas.width === 0 || canvas.height === 0) return null;
  const scale = Math.max(width / canvas.width, height / canvas.height);
  const w = width / scale;
  const h = height / scale;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h, 0, 0, width, height);
  return out;
}

const QUALITIES = [0.8, 0.6, 0.4, 0.2];

/**
 * `canvas` as a WebP data URL of at most `maxBytes`, at the best quality that fits; undefined when
 * none does or the browser cannot write WebP (a river then travels without its picture).
 */
export async function webpUnder(canvas: HTMLCanvasElement, maxBytes: number): Promise<string | undefined> {
  for (const quality of QUALITIES) {
    const blob = await canvasBlob(canvas, 'image/webp', quality);
    if (!blob || blob.type !== 'image/webp') return undefined;
    if (blob.size > maxBytes) continue;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return `data:image/webp;base64,${btoa(bin)}`;
  }
  return undefined;
}
