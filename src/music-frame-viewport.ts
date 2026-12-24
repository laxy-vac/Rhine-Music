type Viewport = { width: number; height: number; compact: boolean };

/** Camera framing uses the CSS size of the last renderer resize, not the
 * layout of the currently animating text above it. Never cache a hidden box. */
export class MusicFrameViewport {
  enabled = true;
  private current?: Viewport;
  private owner?: HTMLElement;

  resize(container: HTMLElement, width: number, height: number, compact: boolean): void {
    this.owner = container;
    this.current = width > 0 && height > 0 ? { width, height, compact } : undefined;
  }

  read(container: HTMLElement): Viewport {
    if (this.enabled && this.current && this.owner === container) return this.current;
    return { width: container.clientWidth, height: container.clientHeight,
      compact: container.closest<HTMLElement>("[data-layout]")?.dataset.layout === "compact" };
  }
}
