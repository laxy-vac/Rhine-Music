import type { ArchiveScene } from "./scene";
import { shadowEffects, textureFiltering, type RenderQuality } from "./render-quality";
import type { CaseSettings } from "./case-settings";
import { registerRenderCacheClear } from "./render-resource-cache";
import { createTrailInspector } from "./trail-inspector";
import { createTrailVault } from "./trail-vault";
import { createObservatory } from "./trail-observatory";
import { TrailProjector, type Aperture } from "./trail-projector";
import { TrailPress } from "./trail-press";
import { TrailArtwork, trailCover } from "./trail-artwork";
import { getMusicEntryByKey } from "./music-catalog";
import { instrumentWindow, type TrailView } from "./trail-layout";
import type { TrailInstrument, TrailSlot } from "./trail-instrument";

export type InstrumentMode = Exclude<TrailView, "index"> | "detail";
type InstrumentOptions = {
  settings(): CaseSettings;
  quality(): RenderQuality;
  invalidate(): void;
  error(error: unknown): void;
};

/** Loaded on the first instrument request. Neither the Access frame nor the
 * print-only register creates additional GL resources. */
export class TrailHardware {
  private readonly scene: ArchiveScene;
  private readonly options: InstrumentOptions;
  private projector?: TrailProjector;
  private readonly press: TrailPress;
  private readonly art: TrailArtwork;
  private readonly unregister: () => void;
  private instrument?: TrailInstrument;
  private inspector?: ReturnType<typeof createTrailInspector>;
  private lastTime = 0;
  private mode?: InstrumentMode;
  private submitted: TrailSlot[] = [];
  private entries: (Omit<TrailSlot, "texture"> & { url: string })[] = [];
  private total = 0;
  private travel = 0;

  constructor(scene: ArchiveScene, options: InstrumentOptions) {
    this.scene = scene;
    this.options = options;
    this.press = new TrailPress(options.invalidate);
    this.art = new TrailArtwork(options.invalidate, textureFiltering(scene.renderer.capabilities.getMaxAnisotropy()));
    this.unregister = registerRenderCacheClear(() => { this.art.clear(); options.invalidate(); });
  }

  sync(mode: InstrumentMode, keys: readonly string[], cursor: number, loop: boolean, shift: number) {
    this.projector ??= new TrailProjector(this.scene.instrumentSamples);
    if (this.mode !== mode) {
      this.instrument?.dispose();
      this.inspector = undefined;
      this.mode = mode;
      this.instrument = mode === "detail" ? this.inspector = createTrailInspector(this.options)
        : mode === "observatory" ? createObservatory() : createTrailVault();
      this.lastTime = this.travel = 0;
      this.submitted = [];
    } else this.travel += shift;
    this.total = keys.length;
    const window = mode === "detail" ? [{ key: keys[cursor], ordinal: cursor + 1, offset: 0 }]
      : instrumentWindow(keys, cursor, loop);
    this.entries = window.map(item => ({ ...item, url: trailCover(getMusicEntryByKey(item.key)) }));
    this.art.retain(new Set(this.entries.map(item => item.url)));
    const primary = this.entries.find(item => item.offset === 0);
    if (primary) this.art.read(primary.url, true);
  }

  draw(ms: number, width: number, height: number, rect: Aperture, resolution: {width: number; height: number}, night: boolean, reduced: boolean, sighted?: string) {
    let animated = false;
    const quality = this.options.quality();
    const drew = this.scene.drawInstrument(ms, renderer => {
      const slots = this.entries.map(({ key, ordinal, offset, url }) => ({
        key, ordinal, offset, texture: this.art.read(url, !offset, false),
      }));
      animated = this.projector!.render(renderer, this.instrument!, {
        width, height, night, reduced, contact: shadowEffects(quality.shadowStyle).contact,
        fusion: this.mode === "fusion", time: ms / 1000,
        dt: this.lastTime ? Math.min(.05, (ms - this.lastTime) / 1000) : 0,
        slots, total: this.total, shift: this.travel, sighted,
        plate: this.press.get(this.mode!, Math.max(1, Math.round(rect.w * resolution.width)),
          Math.max(1, Math.round(rect.h * resolution.height)), night),
      }, rect, resolution, quality, !!this.inspector);
      this.lastTime = ms;
      this.submitted = slots;
      this.travel = 0;
    }, quality.maxFps);
    return { drew, animated };
  }

  pick(x: number, y: number) {
    const offset = this.instrument?.pick(x, y);
    // Picking follows the visible pose even when GPU pressure deferred a draw.
    return this.submitted.find(slot => slot.offset === offset)?.key;
  }

  rotate(dx: number, dy: number) { this.inspector?.rotate(dx, dy); }
  reset() { this.inspector?.reset(); }

  releaseTransitDevice() {
    if (this.mode !== "observatory") return;
    this.instrument?.dispose();
    this.instrument = undefined;
    this.mode = undefined;
    this.submitted = [];
    this.projector?.dispose();
    this.projector = undefined;
    this.press.releaseDevice();
    this.art.releaseDevice();
  }

  dispose() {
    this.unregister();
    this.instrument?.dispose();
    this.art.clear();
    this.press.dispose();
    this.projector?.dispose();
  }
}
