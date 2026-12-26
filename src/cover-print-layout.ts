// Selected art, worker prints and atlas tiles share a normalized transparent
// inset. Preserve the source aspect ratio even after rounding the raster size.
export const COVER_PAINT_SIZE = 1024;
export const COVER_INSET = 1 / 128;
export const COVER_PAINT_MARGIN = COVER_PAINT_SIZE * COVER_INSET;

export function containCover(width: number, height: number, boxWidth: number, boxHeight: number) {
  const scale = Math.min(boxWidth / Math.max(1, width), boxHeight / Math.max(1, height));
  const drawnWidth = width * scale, drawnHeight = height * scale;
  return { x: (boxWidth - drawnWidth) / 2, y: (boxHeight - drawnHeight) / 2,
    width: drawnWidth, height: drawnHeight };
}

export function coverRasterSize(width: number, height: number) {
  const scale = Math.min(1, COVER_PAINT_SIZE / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function drawCoverPrint(context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  source: CanvasImageSource, width: number, height: number) {
  const side = COVER_PAINT_SIZE - 2 * COVER_PAINT_MARGIN;
  const box = containCover(width, height, side, side);
  context.drawImage(source, box.x + COVER_PAINT_MARGIN, box.y + COVER_PAINT_MARGIN, box.width, box.height);
}
