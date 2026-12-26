import { COVER_PAINT_SIZE, coverRasterSize, drawCoverPrint } from "./cover-print-layout.ts";

// Never fetch here. Each ticket carries just the bytes already used to draw
// a shelf tile, not its URL or any library metadata.
function drawingContext(canvas: OffscreenCanvas) {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Cover rasterization unavailable");
  return context;
}
const sheet = new OffscreenCanvas(COVER_PAINT_SIZE, COVER_PAINT_SIZE);
const output = drawingContext(sheet);
const scaled = new OffscreenCanvas(1, 1);
const raster = drawingContext(scaled);

self.onmessage = async ({ data: { id, blob } }: MessageEvent<{ id: number; blob: Blob }>) => {
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(blob);
    const { width, height } = bitmap;
    const size = coverRasterSize(width, height);
    // The two draws are synchronous. Decodes can overlap but no job yields
    // while either reusable canvas contains unfinished artwork.
    if (scaled.width !== size.width || scaled.height !== size.height) {
      scaled.width = size.width;
      scaled.height = size.height;
    } else raster.clearRect(0, 0, size.width, size.height);
    raster.drawImage(bitmap, 0, 0, size.width, size.height);
    drawCoverPrint(output, scaled, width, height);
    // Transfer also replaces the canvas backing store with transparent black.
    const image = sheet.transferToImageBitmap();
    self.postMessage({ id, image }, { transfer: [image] });
  } catch {
    try { output.clearRect(0, 0, sheet.width, sheet.height); }
    finally { self.postMessage({ id }); }
  } finally { bitmap?.close(); }
};
