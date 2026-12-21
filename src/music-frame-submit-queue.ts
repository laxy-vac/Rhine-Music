export type MusicFrameSubmitQueueStats = {
  pending: number;
  submitted: number;
  deferred: number;
  failures: number;
  limit: number;
  enabled: boolean;
  lost: boolean;
};

/**
 * Non-blocking bound on outstanding WebGL command fences. The caller should
 * check canSubmit() before a frame and call submitted() only after a complete
 * render has been issued.
 */
export class MusicFrameSubmitQueue {
  private readonly syncs: WebGLSync[] = [];
  private limit: number;
  private enabled = true;
  private lost = false;
  private disposed = false;
  private submittedCount = 0;
  private deferredCount = 0;
  private failureCount = 0;

  private readonly onContextLost = (): void => {
    this.lost = true;
    this.clearSyncs();
  };

  private readonly onContextRestored = (): void => {
    if (this.disposed) return;
    this.clearSyncs();
    this.lost = false;
    this.enabled = this.hasSyncApi();
    if (!this.enabled) this.failureCount += 1;
  };

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly canvas: HTMLCanvasElement,
    maxPending = 2,
  ) {
    const requestedLimit = Number.isFinite(maxPending) && maxPending >= 1 ? Math.floor(maxPending) : 2;
    this.limit = Math.min(3, Math.max(1, requestedLimit));
    this.enabled = this.hasSyncApi();
    if (!this.enabled) this.failureCount += 1;

    this.canvas.addEventListener("webglcontextlost", this.onContextLost);
    this.canvas.addEventListener("webglcontextrestored", this.onContextRestored);
  }

  canSubmit(): boolean {
    if (this.disposed || this.lost) return false;
    if (!this.enabled) return true;

    while (this.syncs.length > 0) {
      const sync = this.syncs[0]!;
      let status: number;
      try {
        // A zero timeout and zero flags poll only; never flush or wait on the CPU.
        status = this.gl.clientWaitSync(sync, 0, 0);
      } catch {
        this.disableAndClear();
        return true;
      }

      if (status === this.gl.ALREADY_SIGNALED || status === this.gl.CONDITION_SATISFIED) {
        try {
          this.gl.deleteSync(sync);
        } catch {
          this.disableAndClear();
          return true;
        }
        this.syncs.shift();
        continue;
      }

      if (status === this.gl.TIMEOUT_EXPIRED) break;

      // WAIT_FAILED or an unknown status disables gating until context restore.
      this.disableAndClear();
      return true;
    }

    if (this.syncs.length >= this.limit) {
      this.deferredCount += 1;
      return false;
    }
    return true;
  }

  setLimit(maxPending: number): void {
    if (this.disposed || !Number.isFinite(maxPending)) return;
    // Lowering the limit never drops outstanding work; it drains normally.
    this.limit = Math.min(3, Math.max(1, Math.floor(maxPending)));
  }

  isIdle(): boolean {
    if (this.disposed || this.lost || !this.enabled) return false;
    return this.canSubmit() && this.enabled && this.syncs.length === 0;
  }

  submitted(): void {
    if (this.disposed || this.lost || !this.enabled) return;

    if (this.syncs.length >= this.limit) {
      // Keep the existing fence handles for stats/cleanup; stop gating instead
      // of silently dropping one or blocking the renderer.
      this.enabled = false;
      this.failureCount += 1;
      return;
    }

    try {
      const sync = this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) {
        this.disableAndClear();
        return;
      }
      this.syncs.push(sync);
      this.submittedCount += 1;
    } catch {
      this.disableAndClear();
    }
  }

  getStats(): MusicFrameSubmitQueueStats {
    return {
      pending: this.syncs.length,
      submitted: this.submittedCount,
      deferred: this.deferredCount,
      failures: this.failureCount,
      limit: this.limit,
      enabled: this.enabled,
      lost: this.lost,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
    this.clearSyncs();
    this.enabled = false;
  }

  private hasSyncApi(): boolean {
    return typeof this.gl.fenceSync === "function" &&
      typeof this.gl.clientWaitSync === "function" &&
      typeof this.gl.deleteSync === "function";
  }

  private disableAndClear(): void {
    this.failureCount += 1;
    this.enabled = false;
    this.clearSyncs();
  }

  private clearSyncs(): void {
    for (const sync of this.syncs) {
      try { this.gl.deleteSync(sync); }
      catch { /* Context loss can invalidate sync handles before its event arrives. */ }
    }
    this.syncs.length = 0;
  }
}
