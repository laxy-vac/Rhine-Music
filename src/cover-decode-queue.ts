/** Full-size sources exist only for the duration of the paint callback. */
export type CoverSource = {
  source: HTMLImageElement | ImageBitmap | HTMLCanvasElement;
  width: number;
  height: number;
  encoded?: Blob;
};

// A prediction is revocable. A separate nearby/selected consumer of the
// same URL upgrades the shared job and must survive that revocation.
const priorityRank = { tile: 0, lookahead: 1, prediction: 2, nearby: 3, selected: 4 };
export type CoverDecodePriority = keyof typeof priorityRank;
type Job<T> = {
  url: string;
  priority: CoverDecodePriority;
  complete: (image: CoverSource | undefined, full: boolean) => T | undefined;
  result: Promise<T | undefined>;
  resolve: (value: T | undefined) => void;
  controller?: AbortController;
  retained?: boolean;
};

const parallel = 6;

async function openSource(url: string, signal: AbortSignal, original?: Blob): Promise<CoverSource> {
  // Let Chromium decode local library bytes asynchronously. Cross-origin,
  // data and non-HTTP sources retain the existing anonymous Image semantics.
  const address = new URL(url, document.baseURI);
  let fallback: Blob | undefined;
  if (typeof createImageBitmap === "function" && address.origin === location.origin &&
      (address.protocol === "http:" || address.protocol === "https:")) {
    let blob = original;
    if (!blob) {
      const response = await fetch(address, { signal, mode: "cors" });
      if (!response.ok) throw new Error(`Artwork HTTP ${response.status}`);
      blob = await response.blob();
    }
    if (!signal.aborted) {
      try {
        const source = await createImageBitmap(blob);
        return { source, width: source.width, height: source.height, encoded: blob };
      } catch {
        // Some formats (notably SVG) are supported only by the image loader.
        fallback = blob;
      }
    }
  }
  signal.throwIfAborted();
  const source = new Image();
  source.crossOrigin = "anonymous";
  const objectUrl = fallback && URL.createObjectURL(fallback);
  const stop = () => { source.src = ""; };
  signal.addEventListener("abort", stop, { once: true });
  try {
    source.src = objectUrl ?? url;
    await source.decode();
    return { source, width: source.naturalWidth, height: source.naturalHeight };
  } finally {
    signal.removeEventListener("abort", stop);
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

/** Coalesce by URL and reserve one decoder for actual selection. Never
 * queue an entire window of full-size artwork in the browser's image cache. */
export class CoverDecodeQueue<T> {
  private readonly jobs = new Map<string, Job<T>>();
  private readonly waiting = { selected: new Set<Job<T>>(), nearby: new Set<Job<T>>(),
    prediction: new Set<Job<T>>(), lookahead: new Set<Job<T>>(), tile: new Set<Job<T>>() };
  private activeLookahead = 0;
  private latestSelection?: Job<T>;
  private active = 0;
  private readonly original?: (url: string) => Blob | undefined;

  constructor(original?: (url: string) => Blob | undefined) { this.original = original; }

  get size() { return this.jobs.size; }
  has(url: string) { return this.jobs.has(url); }

  request(url: string, priority: CoverDecodePriority, complete: Job<T>["complete"], retained = false): Promise<T | undefined> {
    const previous = this.jobs.get(url);
    if (previous) {
      previous.retained ||= retained || priority === "nearby";
      if (priority === "selected" && !previous.controller) this.latestSelection = previous;
      if (priorityRank[priority] > priorityRank[previous.priority]) {
        if (!previous.controller) {
          this.waiting[previous.priority].delete(previous);
          this.waiting[priority].add(previous);
        } else {
          if (previous.priority === "lookahead") this.activeLookahead--;
          if (priority === "lookahead") this.activeLookahead++;
        }
        previous.priority = priority;
        this.pump();
      }
      return previous.result;
    }
    let resolve!: Job<T>["resolve"];
    const result = new Promise<T | undefined>(done => { resolve = done; });
    const job = { url, priority, complete, result, resolve, retained: retained || priority === "nearby" };
    this.jobs.set(url, job);
    this.waiting[priority].add(job);
    if (priority === "selected") this.latestSelection = job;
    this.pump();
    return result;
  }

  cancelTile(url: string): void {
    const job = this.jobs.get(url);
    if (!job || job.priority !== "tile" || job.controller) return;
    this.waiting.tile.delete(job);
    this.jobs.delete(url);
    job.resolve(undefined);
  }

  /** Only a cache clear is a generation boundary. Ordinary reversals can
   * rejoin a demoted decode; a new generation must not inherit its failure. */
  discardUnboundTiles(needed: (url: string) => boolean): void {
    for (const [url, job] of this.jobs) {
      if (job.priority !== "tile" || job.retained || needed(url)) continue;
      this.waiting.tile.delete(job);
      this.jobs.delete(url);
      // The old decoder still owns its slot until run() drains the bitmap.
      job.controller?.abort();
      job.resolve(undefined);
    }
  }

  cancelPrediction(url: string, tileNeeded: boolean): void {
    const job = this.jobs.get(url);
    if (job?.priority !== "prediction") return;
    this.demote(job, tileNeeded);
  }

  cancelLookahead(url: string, tileNeeded: boolean): void {
    const job = this.jobs.get(url);
    if (job?.priority !== "lookahead") return;
    if (job.controller) this.activeLookahead--;
    this.demote(job, tileNeeded);
    // Revoking the final speculative owner restores normal tile throughput.
    this.pump();
  }

  /** A superseded lift no longer needs a dedicated 1024px copy. Leased
   * inspection returns and independent prefetches still own their decodes. */
  releaseSelection(url: string, tileNeeded: boolean): void {
    const job = this.jobs.get(url);
    if (job?.priority !== "selected" || job.retained) return;
    if (this.latestSelection === job) this.latestSelection = undefined;
    this.demote(job, tileNeeded);
  }

  private demote(job: Job<T>, tileNeeded: boolean): void {
    // Never abort an active decoder: the next selection may coalesce with it
    // immediately. Without a new owner it no longer needs a full-size copy.
    const previous = job.priority;
    job.priority = "tile";
    if (job.controller) return;
    this.waiting[previous].delete(job);
    if (tileNeeded) this.waiting.tile.add(job);
    else this.cancelTile(job.url);
  }

  clear(): void {
    for (const job of this.jobs.values()) {
      job.controller?.abort();
      job.resolve(undefined);
    }
    for (const queue of Object.values(this.waiting)) queue.clear();
    this.latestSelection = undefined;
    this.jobs.clear();
  }

  private nextBackground(): Job<T> | undefined {
    if (this.active >= parallel - 1) return;
    const near = this.waiting.nearby.values().next().value ?? this.waiting.prediction.values().next().value;
    if (near) return near;
    // When looking several steps ahead, keep the next non-selection slot
    // free for the immediate neighbour. Ordinary tile-only loads still use five.
    if (this.active >= parallel - 2 && (this.activeLookahead || this.waiting.lookahead.size)) return;
    return this.waiting.lookahead.values().next().value ?? this.waiting.tile.values().next().value;
  }

  private pump(): void {
    while (this.active < parallel) {
      // A rapid reversal can target an already queued URL. Give the next free
      // slot to that request, then drain the older returning covers in order.
      const job = this.latestSelection ?? this.waiting.selected.values().next().value ?? this.nextBackground();
      if (!job) return;
      this.latestSelection = undefined;
      this.waiting[job.priority].delete(job);
      this.active++;
      if (job.priority === "lookahead") this.activeLookahead++;
      void this.run(job);
    }
  }

  private async run(job: Job<T>): Promise<void> {
    const controller = job.controller = new AbortController();
    const image = await openSource(job.url, controller.signal, this.original?.(job.url)).catch(() => undefined);
    let value: T | undefined;
    try {
      if (!controller.signal.aborted) value = job.complete(image, job.priority !== "tile");
    } catch (error) {
      // Rendering a decoded but unsupported image must not strand a pending
      // selection or leave the queue with a permanently occupied worker.
      console.warn("Unable to draw album artwork", error instanceof Error ? error.name : "unknown");
      if (!controller.signal.aborted) job.complete(undefined, false);
    } finally {
      if (image?.source instanceof HTMLImageElement) image.source.src = "";
      else if (image && "close" in image.source) image.source.close();
      if (this.jobs.get(job.url) === job) this.jobs.delete(job.url);
      job.resolve(value);
      this.active--;
      if (job.priority === "lookahead") this.activeLookahead--;
      this.pump();
    }
  }
}
