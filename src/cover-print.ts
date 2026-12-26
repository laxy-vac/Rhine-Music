import { COVER_PAINT_SIZE } from "./cover-print-layout.ts";

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_ORIGINALS = 256;
const MAX_PENDING = 5;
// Compressed bytes alone do not bound a decode. The dimensions were already
// observed while drawing the tile. Budget ~64 MiB of speculative RGBA inputs.
const MAX_PENDING_PIXELS = 16 * 1024 * 1024;
// Same-origin indexed covers carry a content version. Never cache arbitrary
// paths, the online proxy, unversioned artwork or private signed URLs here.
const indexed = /^\/api\/(?:artwork|track-info\/cover)\/[\w-]+\?v=[a-f0-9]{24}$/;
export function isIndexedArtwork(url: string) { return indexed.test(url); }

type Ticket = { id: number; pixels: number; resolve: () => void; done: Promise<void> };

/** Purely speculative: no fetch, no GPU work and no wait on a real selection. */
export class ShelfCoverPrints {
  private readonly originals = new Map<string, { blob: Blob; pixels: number }>();
  private bytes = 0;
  private readonly pending = new Map<string, Ticket>();
  private serial = 0;
  private worker?: Worker;
  private disabled = false;
  private idle?: ReturnType<typeof setTimeout>;
  private readonly deliver: (url: string, canvas: HTMLCanvasElement) => void;
  private readonly retire?: (url: string) => HTMLCanvasElement | undefined;

  constructor(deliver: (url: string, canvas: HTMLCanvasElement) => void,
    retire?: (url: string) => HTMLCanvasElement | undefined) {
    this.deliver = deliver;
    this.retire = retire;
  }

  remember(url: string, blob: Blob, width: number, height: number) {
    if (!isIndexedArtwork(url) || this.originals.has(url) || !blob.size || blob.size > 8 * 1024 * 1024 ||
        !/^image\/(?:jpeg|png|webp)$/.test(blob.type)) return;
    this.originals.set(url, { blob, pixels: width * height });
    this.bytes += blob.size;
    while (this.bytes > MAX_BYTES || this.originals.size > MAX_ORIGINALS) {
      const key = this.originals.keys().next().value!;
      this.bytes -= this.originals.get(key)!.blob.size;
      this.originals.delete(key);
    }
  }

  original(url: string) {
    const entry = this.originals.get(url);
    if (entry) { this.originals.delete(url); this.originals.set(url, entry); }
    return entry?.blob;
  }

  preparing(url: string) { return this.pending.get(url)?.done; }

  hasOriginal(url: string) { return this.originals.has(url); }

  /** A small JPEG can be substantially more expensive than a larger encoded
   * file. Read observed dimensions without refreshing the compressed LRU. */
  originalPixels(url: string) { return this.originals.get(url)?.pixels ?? 0; }

  prepare(url: string) {
    if (this.disabled || this.pending.size >= MAX_PENDING || this.pending.has(url)) return;
    const entry = this.originals.get(url);
    if (!entry || typeof Worker !== "function" || typeof OffscreenCanvas !== "function") return;
    const { pixels, blob } = entry;
    let budget = MAX_PENDING_PIXELS;
    for (const job of this.pending.values()) budget -= job.pixels;
    if (!Number.isSafeInteger(pixels) || pixels < 1 || pixels > budget) return;
    this.original(url);
    try {
      if (!this.worker) {
        const worker = this.worker = new Worker(new URL("./cover-print.worker.ts", import.meta.url), { type: "module" });
        worker.onerror = worker.onmessageerror = () => { if (this.worker === worker) this.stop(true); };
        worker.onmessage = ({ data }: MessageEvent<{ id: number; image?: ImageBitmap }>) => {
          const { id, image } = data;
          const match = this.worker === worker && Array.from(this.pending).find(([, job]) => job.id === id);
          if (!match) { image?.close(); return; }
          const [key, ticket] = match;
          this.pending.delete(key);
          try {
            if (!image || image.width !== COVER_PAINT_SIZE || image.height !== COVER_PAINT_SIZE) return;
            // Transfer replaces the complete bitmap. Keep the bitmaprenderer
            // and canvas alive only when their old owner has retired them.
            const canvas = this.retire?.(key) ?? document.createElement("canvas");
            if (canvas.width !== COVER_PAINT_SIZE || canvas.height !== COVER_PAINT_SIZE)
              canvas.width = canvas.height = COVER_PAINT_SIZE;
            const context = canvas.getContext("bitmaprenderer");
            if (!context) { this.stop(true); return; }
            context.transferFromImageBitmap(image);
            this.deliver(key, canvas);
          } catch {
            // A failed bitmap handoff must not strand queued predictions or
            // affect a foreground decode already in progress.
            this.stop(true);
          } finally { image?.close(); ticket.resolve(); }
        };
      }
      const id = ++this.serial;
      let resolve!: () => void;
      const done = new Promise<void>(finish => { resolve = finish; });
      this.pending.set(url, { id, pixels, resolve, done });
      this.worker.postMessage({ id, blob });
      clearTimeout(this.idle);
      this.idle = setTimeout(() => this.stop(), 15_000);
    } catch { this.stop(true); }
  }

  private stop(disable = false) {
    this.disabled ||= disable;
    clearTimeout(this.idle);
    this.worker?.terminate();
    this.worker = undefined;
    for (const job of this.pending.values()) job.resolve();
    this.pending.clear();
  }

  clear() {
    this.stop();
    this.originals.clear();
    this.bytes = 0;
  }
}
