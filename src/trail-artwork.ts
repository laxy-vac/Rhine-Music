import { SRGBColorSpace, Texture } from "three";
import type { MusicDisplayEntry } from "./music-catalog";

export function trailCover(entry: MusicDisplayEntry | undefined) {
  return entry?.track?.coverUrl || entry?.album?.coverUrl || entry?.record.album?.coverUrl || "";
}

type ImageSlot = {
  image: HTMLImageElement;
  texture?: Texture;
  retry?: TrailArtworkRetry;
};

/** A static desk has no redraw loop. Wake it once on a transient failure;
 * subsequent failures wait for fresh user demand, not a background poll. */
export class TrailArtworkRetry {
  private timer?: ReturnType<typeof setTimeout>;
  private after = Infinity;
  private failures = 0;
  ready() { return performance.now() >= this.after; }
  begin() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.after = Infinity;
  }
  fail(wake: () => void) {
    this.after = performance.now() + Math.min(60_000, 2000 * 2 ** this.failures);
    this.failures = Math.min(this.failures + 1, 6);
    if (this.failures === 1) this.timer = setTimeout(() => {
      this.timer = undefined;
      this.after = 0;
      wake();
    }, 2000);
  }
  reset() {
    this.begin();
    this.failures = 0;
  }
}

/** One lease per distinct visible URL. Changing projection releases the
 * outgoing window, not the album's actual cover cache or its source file. */
export class TrailArtwork {
  private readonly active = new Map<string, ImageSlot>();
  private readonly invalidate: () => void;
  private readonly anisotropy: number;

  constructor(invalidate: () => void, anisotropy: number) {
    this.invalidate = invalidate;
    this.anisotropy = anisotropy;
  }

  retain(urls: ReadonlySet<string>) {
    for (const [url, slot] of this.active) {
      if (urls.has(url)) continue;
      this.active.delete(url);
      slot.retry?.reset();
      slot.image.onload = slot.image.onerror = null;
      slot.image.removeAttribute("src");
      slot.texture?.dispose();
    }
  }

  read(url: string, primary: boolean, demand = true) {
    if (!url) return null;
    const existing = this.active.get(url);
    if (existing && (!demand || !existing.retry?.ready())) {
      if (primary && !existing.texture) existing.image.fetchPriority = "high";
      return existing.texture ?? null;
    }
    const image = new Image();
    const slot: ImageSlot = { image, retry: existing?.retry };
    if (existing) existing.image.onload = existing.image.onerror = null;
    slot.retry?.begin();
    this.active.set(url, slot);
    image.fetchPriority = primary ? "high" : "low";
    image.decoding = "async";
    image.onerror = () => {
      if (this.active.get(url) !== slot) return;
      (slot.retry ??= new TrailArtworkRetry()).fail(() => {
        if (this.active.get(url) !== slot) return;
        this.read(url, primary);
      });
    };
    image.onload = () => {
      if (this.active.get(url) !== slot || !image.naturalWidth || !image.naturalHeight) return;
      slot.retry?.reset(); slot.retry = undefined;
      image.onload = image.onerror = null;
      // Limit residency, not framing: panoramic and portrait artwork keep the
      // entire source rectangle. No tint, crop, printed title or matte over it.
      const scale = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
      let source: HTMLImageElement | HTMLCanvasElement = image;
      if (scale < 1) {
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
          source = canvas;
          image.removeAttribute("src");
        }
      }
      const texture = new Texture(source);
      texture.colorSpace = SRGBColorSpace;
      texture.anisotropy = this.anisotropy;
      texture.needsUpdate = true;
      slot.texture = texture;
      this.invalidate();
    };
    image.src = url;
    return null;
  }

  clear() { this.retain(new Set()); }

  /** Release only renderer-owned bindings while its context is still lost.
   * Decoded photographs and outstanding requests remain valid for the desk. */
  releaseDevice() {
    for (const { texture } of this.active.values()) {
      if (!texture) continue;
      texture.dispose();
      texture.needsUpdate = true;
    }
  }
}
