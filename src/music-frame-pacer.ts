import type { RenderQuality } from "./render-quality";

// RAF timestamps can be rounded to whole milliseconds. This tolerance only
// affects eligibility, never the period added to the next deadline.
const TIMESTAMP_TOLERANCE_MS = 1;

/** Per-scene display submissions only. Never schedules or advances animation. */
export class MusicFramePacer {
  private limit: RenderQuality["maxFps"] = 0;
  private nextMs: number | undefined;
  private lastMs = 0;

  canSubmit(timestampMs: number, maxFps: RenderQuality["maxFps"]): boolean {
    if (this.limit !== maxFps || timestampMs < this.lastMs) {
      this.limit = maxFps;
      this.nextMs = undefined;
    }
    return this.nextMs === undefined || timestampMs + TIMESTAMP_TOLERANCE_MS >= this.nextMs;
  }

  /** Commit only after a draw. A busy GPU must not consume a display slot. */
  submitted(timestampMs: number): void {
    if (!this.limit) return;
    this.lastMs = timestampMs;
    const period = 1000 / this.limit;
    // Keep fractional phase across non-divisible refresh rates (e.g. 144/60).
    // Rebase after a missed period instead of bursting to repay stale frames.
    if (this.nextMs === undefined || timestampMs + TIMESTAMP_TOLERANCE_MS >= this.nextMs + period) {
      this.nextMs = timestampMs + period;
    } else {
      this.nextMs += period;
    }
  }
}
