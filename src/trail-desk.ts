import type { ArchiveScene } from "./scene";
import type { CaseSettings } from "./case-settings";
import type { RenderQuality } from "./render-quality";
import type { MusicTrack } from "./music-types";
import type { TrailHardware } from "./trail-hardware";
import type { Aperture } from "./trail-projector";
import { getMusicEntryByKey, type MusicCatalogGroup } from "./music-catalog";
import { getMusicGroupPosition } from "./music-catalog-shelves";
import { registerWindow, selectionTravel, type TrailView } from "./trail-layout";
import { TrailArtworkRetry, trailCover } from "./trail-artwork";
import { uiLanguage } from "./i18n";

type Mode = TrailView | "detail";
type Options = {
  settings(): CaseSettings;
  refreshScale(): void;
  quality(): RenderQuality;
  reduced(): boolean;
  enabled(): boolean;
  activate(): void;
  step(delta: number): void;
  lane(delta: number): void;
  select(key: string): void;
  open(): void;
  error(error: unknown): void;
};
const printNumber = (n: number) => String(n).padStart(3, "0");
const t = (zh: string, en: string) => uiLanguage() === "en" ? en : zh;
const headings: Record<Mode, string> = {
  index: "CATALOGUE", vault: "FILM TRANSPORT", observatory: "OBSERVATORY", fusion: "ARCHIVE READER", detail: "INSPECTION",
};
const headingLabels: Record<Mode, string> = {
  index: "档案索引", vault: "机械片库", observatory: "观测站", fusion: "档案检阅", detail: "档案查阅",
};
const isRegister = (mode: Mode) => mode === "index" || mode === "fusion";

/** The desk projects the shared catalog cursor. It does not open a source,
 * create a queue, run a second RAF, or make another WebGL context. */
export class TrailDesk {
  private readonly stage: HTMLElement;
  private readonly scene: ArchiveScene;
  private readonly options: Options;
  private readonly host: HTMLElement;
  private readonly desk = document.createElement("section");
  private readonly rows: HTMLElement;
  private readonly port: HTMLButtonElement;
  private readonly image: HTMLImageElement;
  private readonly meter: HTMLInputElement;
  private readonly finder: HTMLElement;
  private sighted?: string;
  private directSeek = false;
  private readonly cancelInput: () => void;
  private readonly printRetry = new TrailArtworkRetry();
  private readonly reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  private readonly observer: ResizeObserver;
  private readonly abort = new AbortController();
  private readonly controls: HTMLElement;
  private readonly navigation: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly dock: HTMLElement;
  private hardware?: TrailHardware;
  private transitLost = false;
  private settleAfter?: number;
  private loading = false;
  private dirty = true;
  private measuring = true;
  private width = 0;
  private height = 0;
  private rect?: Aperture;
  private resolution = { width: 1, height: 1 };
  private mode: Mode = "index";
  private show: "albums" | "tracks" = "albums";
  private group?: MusicCatalogGroup;
  private cursor = 0;
  private loop = false;
  private pageRows = 8;
  private pageStart = -1;
  private currentTrack?: MusicTrack;
  private rowKeys: string[] = [];
  private fallback = false;
  private dockVisible = false;
  private readonly current = (selector: string) => this.desk.querySelector<HTMLElement>(selector)!;
  private readonly schedule = () => this.invalidate();

  constructor(stage: HTMLElement, scene: ArchiveScene, options: Options) {
    this.stage = stage;
    this.scene = scene;
    this.options = options;
    this.host = stage.querySelector("#three-scene")!;
    this.controls = stage.querySelector(".music-browse-tools")!;
    this.navigation = stage.querySelector(".music-navigation")!;
    this.panel = stage.querySelector(".album-panel")!;
    this.dock = stage.querySelector("#music-playback")!;
    this.desk.className = "trail-desk";
    this.desk.setAttribute("aria-label", t("音乐档案检阅台", "Music archive reader"));
    this.desk.innerHTML = `
      <div class="trail-heading"><strong></strong><em></em><i aria-hidden="true"></i><span></span></div>
      <div class="trail-bay">
        <div class="trail-register">
          <div class="trail-records" role="group" aria-label="${t("当前分类索引", "Category index")}"></div>
          <div class="trail-leaf">
            <button type="button" aria-label="${t("索引上一页", "Previous index page")}">←</button>
            <span></span><button type="button" aria-label="${t("索引下一页", "Next index page")}">→</button>
          </div>
        </div>
        <button type="button" class="trail-port">
          <span class="trail-print" aria-hidden="true">
            <span class="trail-print-name">INDEX</span>
            <span class="trail-cut"></span><span class="trail-lacquer"></span>
            <span class="trail-sleeve"><img alt="" decoding="async" hidden><b></b></span>
          </span>
          <span class="trail-registration" aria-hidden="true"></span>
        </button>
      </div>
      <div class="trail-scale">
        <span></span><input type="range" data-editable-range="false" min="1" step="1" aria-label="${t("分类内定位", "Position in category")}"><b></b>
      </div>`;
    this.host.append(this.desk);
    this.rows = this.current(".trail-records");
    this.port = this.desk.querySelector(".trail-port")!;
    this.image = this.desk.querySelector(".trail-print img")!;
    this.meter = this.desk.querySelector(".trail-scale input")!;
    this.finder = this.current(".trail-heading i");
    this.image.draggable = false;
    this.image.onerror = () => {
      this.image.hidden = true;
      if (this.image.hasAttribute("src")) this.printRetry.fail(() => this.syncPrint());
    };
    this.image.onload = () => { this.printRetry.reset(); this.image.hidden = false; };
    this.observer = new ResizeObserver(() => this.resize());
    for (const node of [this.host, this.port, this.controls, this.navigation, this.panel, this.dock]) this.observer.observe(node);
    const { signal } = this.abort;
    scene.renderer.domElement.addEventListener("webglcontextlost", () => {
      if (this.mode !== "observatory") return;
      // Three replaces its GL resource managers before the restore callback.
      // Retire old handles now, while keeping the printed sky and photo leases.
      this.cancelInput();
      this.transitLost = true;
      this.hardware?.releaseTransitDevice();
      delete this.host.dataset.instrument;
    }, { signal });
    scene.renderer.domElement.addEventListener("webglcontextrestored", () => {
      // Shadow maps and the inspector's PMREM are generated on the GPU. A
      // resize would only repopulate the CPU-backed maps of the old device.
      this.cancelInput();
      this.resize();
      const reuse = this.transitLost;
      this.transitLost = false;
      if (this.mode === "index" || !this.group) return;
      if (!reuse) { this.hardware?.dispose(); this.hardware = undefined; }
      this.fallback = false;
      delete this.host.dataset.instrument;
      this.sync(this.mode, this.group, this.cursor, this.loop, this.show);
    }, { signal });
    this.reduceMotion.addEventListener("change", this.schedule, { signal });
    this.cancelInput = this.bindInputs();
  }

  // The finder reads only the catalogue key of the last *drawn* negative.
  // Previewing a neighbouring title must not open, focus or play its source.
  private sight(key?: string) {
    if (key === this.sighted) return;
    this.sighted = key;
    this.invalidate();
    const entry = key && getMusicEntryByKey(key);
    const position = entry && getMusicGroupPosition(entry.key);
    if (!entry || !position || position.group !== this.group) {
      this.finder.textContent = "";
      this.port.removeAttribute("title");
      delete this.port.dataset.located;
      return;
    }
    const name = entry.track ? entry.record.title : entry.album?.title || entry.record.title;
    const artist = entry.track?.artist || entry.album?.artist;
    const caption = `${printNumber(position.slot + 1)}   /   ${name}${artist ? `  ·  ${artist}` : ""}`;
    this.port.dataset.located = position.slot === this.cursor ? "open" : "select";
    this.finder.textContent = caption;
    this.port.title = caption;
  }

  private bindInputs() {
    const { options, port, rows } = this;
    const { signal } = this.abort;
    const go = (slot: number) => {
      if (!options.enabled()) return;
      const key = this.group?.entryKeys[slot];
      if (key) options.select(key);
    };
    this.meter.addEventListener("input", () => {
      if (!options.enabled()) return;
      // A pointer already defines the interpolation. Do not chase it with a
      // spring or accidentally redisplay a previous slide at the next redraw.
      this.directSeek = true;
      go(this.meter.valueAsNumber - 1);
    });
    this.current(".trail-leaf button").addEventListener("click", () => go(Math.max(0, this.pageStart - this.pageRows)));
    this.current(".trail-leaf button:last-child").addEventListener("click", () => go(this.pageStart + this.pageRows));
    rows.addEventListener("click", event => {
      const button = (event.target as Element).closest<HTMLButtonElement>("button[data-slot]");
      if (!button || !options.enabled()) return;
      const slot = Number(button.dataset.slot);
      if (slot === this.cursor) options.open();
      else go(slot);
    });
    this.desk.addEventListener("focusin", () => options.activate());
    // A new press must see the same catalog identity as the deferred wheel
    // step before it. Releasing outside or losing capture never commits a tap.
    let press: { id: number; x: number; y: number; axis?: "x" | "y"; held: boolean; scale: number; box: DOMRect } | undefined;
    let released: string | undefined, first: string | undefined, pair: string | undefined;
    const clearClicks = () => { released = first = pair = undefined; };
    const cancel = () => {
      const id = press?.id;
      this.sight();
      press = undefined; clearClicks(); delete port.dataset.grab;
      if (id !== undefined && port.hasPointerCapture(id)) port.releasePointerCapture(id);
    };
    window.addEventListener("blur", cancel, { signal });
    document.addEventListener("visibilitychange", cancel, { signal });
    port.addEventListener("pointercancel", cancel);
    port.addEventListener("pointerleave", () => this.sight());
    port.addEventListener("lostpointercapture", e => { if (press?.id === e.pointerId) cancel(); });
    port.addEventListener("pointerdown", e => {
      if (!e.isPrimary || e.button !== 0 || !options.enabled()) return;
      released = undefined;
      this.sight();
      options.activate();
      const box = port.getBoundingClientRect();
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, held: false, scale: Math.max(1, box.width / port.offsetWidth), box };
      port.setPointerCapture(e.pointerId);
    });
    port.addEventListener("pointermove", e => {
      if (!press && !e.buttons && e.pointerType === "mouse" && this.mode === "observatory" && !this.fallback) {
        if (!this.measuring && this.width && this.height && options.enabled()) {
          this.sight(this.hardware?.pick(e.offsetX / this.width, e.offsetY / this.height));
        }
        return;
      }
      if (!press || press.id !== e.pointerId) return;
      if (!options.enabled() || (e.pointerType === "mouse" && !(e.buttons & 1))) { cancel(); return; }
      const dx = e.clientX - press.x, dy = e.clientY - press.y;
      if (!press.held && Math.hypot(dx, dy) < 6 * press.scale) return;
      press.held = true;
      clearClicks();
      port.dataset.grab = "true";
      if (this.mode === "detail") {
        this.hardware?.rotate(dx / press.box.width, dy / press.box.height);
        press.x = e.clientX; press.y = e.clientY;
        this.invalidate();
        return;
      }
      press.axis ??= Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      const horizontal = press.axis === "x";
      const pitch = press.scale * (horizontal ? 72 : 34);
      const steps = Math.trunc((horizontal ? dx : dy) / pitch);
      if (!steps) return;
      if (horizontal) { press.x += steps * pitch; options.lane(steps); }
      else { press.y += steps * pitch; options.step(-steps); }
    });
    port.addEventListener("pointerup", e => {
      if (!press || press.id !== e.pointerId) return;
      const { held, box } = press;
      press = undefined;
      delete port.dataset.grab;
      if (held || !options.enabled()) return clearClicks();
      const x = (e.clientX - box.left) / box.width, y = (e.clientY - box.top) / box.height;
      if (x < 0 || x > 1 || y < 0 || y > 1) return clearClicks();
      const current = this.group?.entryKeys[this.cursor];
      const key = this.mode === "detail" || this.mode === "index" || this.fallback ? current : this.hardware?.pick(x, y);
      if (!key) return clearClicks();
      released = key;
      if (this.mode === "detail") return;
      if (key !== current) options.select(key);
      else if (e.pointerType !== "mouse") options.open();
    });
    const inspect = () => {
      if (!options.enabled()) return;
      if (this.mode === "detail") { this.hardware?.reset(); this.invalidate(); }
      else options.open();
    };
    port.addEventListener("click", event => {
      if (!event.detail) { clearClicks(); inspect(); return; }
      // When film advances beneath a stationary mouse, the second click can
      // legitimately select another image; it must not open that image too.
      pair = event.detail === 2 && first === released ? released : undefined;
      first = event.detail === 1 ? released : undefined;
      released = undefined;
    });
    port.addEventListener("dblclick", () => {
      const picked = pair;
      clearClicks();
      if (picked && picked === this.group?.entryKeys[this.cursor]) inspect();
    });
    return cancel;
  }

  setPlaying(track: MusicTrack | null | undefined) {
    if (track?.id === this.currentTrack?.id && track?.albumId === this.currentTrack?.albumId) return;
    this.currentTrack = track ?? undefined;
    if (this.group && isRegister(this.mode)) this.updateRows();
  }

  private updateRows() {
    if (!this.group || !isRegister(this.mode)) return;
    const keys = this.group.entryKeys;
    const { start, end } = registerWindow(keys.length, this.cursor, this.pageRows);
    const rebuild = this.pageStart !== start || this.rowKeys.length !== end - start;
    const wasFocused = this.rows.contains(document.activeElement);
    if (rebuild) {
      this.pageStart = start;
      this.rowKeys = keys.slice(start, end);
      this.rows.replaceChildren(...this.rowKeys.map((key, i) => {
        const entry = getMusicEntryByKey(key)!;
        const title = entry.track ? entry.record.title : entry.album?.title || entry.record.title;
        const artist = entry.track?.artist || entry.album?.artist || "";
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.slot = String(start + i);
        button.title = artist ? `${title} — ${artist}` : title;
        button.innerHTML = '<b></b><span></span><small></small><i aria-hidden="true"></i>';
        button.children[0].textContent = printNumber(start + i + 1);
        button.children[1].textContent = title;
        button.children[2].textContent = artist;
        return button;
      }));
      this.current(".trail-leaf span").textContent = `${printNumber(start + 1)} — ${printNumber(end)}`;
      (this.current(".trail-leaf button") as HTMLButtonElement).disabled = !start;
      (this.current(".trail-leaf button:last-child") as HTMLButtonElement).disabled = end === keys.length;
    }
    for (let i = 0; i < this.rowKeys.length; i++) {
      const button = this.rows.children[i] as HTMLButtonElement;
      const entry = getMusicEntryByKey(this.rowKeys[i]);
      const selected = i + start === this.cursor;
      const playing = !!this.currentTrack && entry?.albumId === this.currentTrack.albumId &&
        (!entry.trackId || entry.trackId === this.currentTrack.id);
      if (button.getAttribute("aria-pressed") !== String(selected)) button.setAttribute("aria-pressed", String(selected));
      button.tabIndex = selected ? 0 : -1;
      if (wasFocused && selected && document.activeElement !== button) button.focus({ preventScroll: true });
      if (playing) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    }
  }

  sync(mode: Mode, group: MusicCatalogGroup, cursor: number, loop: boolean, show: "albums" | "tracks") {
    const changedMode = mode !== this.mode;
    if (changedMode || group !== this.group || cursor !== this.cursor) this.sight();
    const shift = !changedMode && group === this.group ? selectionTravel(this.cursor, cursor, group.entryKeys.length, loop) : 0;
    if (changedMode || group !== this.group) this.pageStart = -1;
    if (changedMode) {
      this.directSeek = false;
      this.settleAfter = undefined;
      this.cancelInput(); this.resize(); this.fallback = false;
      this.printRetry.reset();
      delete this.host.dataset.instrument;
    }
    this.mode = mode; this.show = show; this.group = group; this.cursor = cursor; this.loop = loop;
    const selected = getMusicEntryByKey(group.entryKeys[cursor]);
    const total = group.entryKeys.length;
    this.desk.dataset.mode = mode;
    this.current(".trail-register").hidden = !isRegister(mode);
    if (changedMode || !this.current(".trail-heading strong").textContent) {
      this.current(".trail-heading strong").textContent = headings[mode];
      this.current(".trail-heading em").textContent = t(headingLabels[mode], "");
      this.current(".trail-print-name").textContent = mode === "index" ? "INDEX" : "PRINT";
    }
    this.current(".trail-heading span").textContent = group.name;
    this.current(".trail-print b").textContent = printNumber(cursor + 1);
    this.port.setAttribute("aria-label", mode === "detail" ? t("拖动旋转，双击回正", "Drag to rotate, double-click to center") :
      `${selected?.record.title ?? ""} · ${t("双击打开专辑", "Double-click to open album")}`);
    this.current(".trail-scale span").textContent = printNumber(1);
    this.current(".trail-scale b").textContent = printNumber(total);
    const rescale = changedMode || this.meter.max !== String(total);
    this.meter.max = String(total);
    if (rescale && mode === "observatory") this.graduations();
    this.meter.disabled = total < 2;
    if (this.meter.valueAsNumber !== cursor + 1) this.meter.value = String(cursor + 1);
    this.meter.setAttribute("aria-valuetext", `${cursor + 1} / ${total}`);
    this.meter.style.setProperty("--trail-progress", `${100 * cursor / Math.max(1, total - 1)}%`);
    this.updateRows();
    if (mode === "index" || this.fallback) {
      this.hardware?.dispose(); this.hardware = undefined;
      this.syncPrint();
    } else if (this.transitLost) {
      // Keep accepting cursor changes. Restoration binds the latest address.
      return;
    } else if (this.hardware) {
      try { this.hardware.sync(mode, group.entryKeys, cursor, loop, shift); }
      catch (error) { this.fail(error); }
    } else if (!this.loading) {
      this.loading = true;
      void import("./trail-hardware").then(({ TrailHardware }) => {
        this.loading = false;
        if (this.abort.signal.aborted || !this.group || this.mode === "index" || this.transitLost) return;
        this.hardware = new TrailHardware(this.scene, { ...this.options, invalidate: this.schedule });
        this.hardware.sync(this.mode, this.group.entryKeys, this.cursor, this.loop, 0);
        this.invalidate();
      }).catch(error => { this.loading = false; if (!this.abort.signal.aborted) this.fail(error); });
    }
    this.invalidate();
  }

  private syncPrint() {
    const key = this.group?.entryKeys[this.cursor];
    const cover = key ? trailCover(getMusicEntryByKey(key)) : "";
    this.desk.dataset.print = "true";
    const changed = (this.image.getAttribute("src") ?? "") !== cover;
    if (changed) this.printRetry.reset();
    if (changed || (cover && this.image.complete && !this.image.naturalWidth && this.printRetry.ready())) {
      this.printRetry.begin();
      this.image.hidden = true;
      if (cover) this.image.src = cover;
      else this.image.removeAttribute("src");
    }
  }

  private fail(error: unknown) {
    this.hardware?.dispose(); this.hardware = undefined;
    delete this.host.dataset.instrument;
    this.fallback = true;
    this.syncPrint();
    this.options.error(error);
  }

  invalidate() { this.dirty = true; }
  resize() { this.sight(); this.measuring = true; this.invalidate(); }

  private graduations() {
    // Retain integral catalogue intervals at all sizes. Dense groups get a
    // minor mark every 2, 5, 10, 20, 50… positions, never arbitrary divisions.
    const intervals = Math.max(1, Number(this.meter.max) - 1);
    const minStep = intervals * 8 / Math.max(1, this.width - 112);
    const power = 10 ** Math.max(0, Math.floor(Math.log10(minStep)));
    const step = [1, 2, 5, 10].find(n => n * power >= minStep) ?? 10;
    this.meter.style.setProperty("--trail-spacing", `${100 * power * step / intervals}%`);
  }

  private measure() {
    const { stage, host, controls, panel, navigation, desk, port } = this;
    const width = host.clientWidth, height = host.clientHeight;
    if (!width || !height) return;
    this.options.refreshScale();
    // Use layout positions, never animated transforms or viewport pixels. The
    // stage may be letterboxed, and the system's DPI is not the renderer DPR.
    const gap = Math.max(9, Math.min(22, width * .012));
    const detail = this.mode === "detail";
    const stacked = panel.offsetLeft <= width * .3;
    const left = controls.offsetLeft || stage.querySelector<HTMLElement>(".music-back")!.offsetLeft || Math.min(48, width * .025);
    const top = detail ? Math.max(90, stage.querySelector<HTMLElement>(".music-header")!.offsetHeight + 32,
      stage.querySelector<HTMLElement>(".music-back")!.offsetTop + 46) : controls.offsetTop + controls.offsetHeight + gap;
    const right = stacked ? width - left : panel.offsetLeft - gap;
    const bottom = detail ? (stacked ? panel.offsetTop : panel.offsetTop + panel.offsetHeight) - gap : navigation.offsetTop - gap;
    desk.style.left = `${left}px`;
    desk.style.top = `${top}px`;
    desk.style.width = `${Math.max(1, right - left)}px`;
    desk.style.height = `${Math.max(1, bottom - top)}px`;
    this.pageRows = Math.min(13, Math.max(1, Math.floor(this.rows.clientHeight / 36)));
    this.updateRows();
    const canvas = host.getBoundingClientRect(), bounds = port.getBoundingClientRect();
    // An Electron surface can be replaced after the first resized WebGL frame
    // has already been drawn. Redeliver the stationary image once when the
    // viewport settles. No second clock, polling, or delay of the first draw.
    if (this.mode === "observatory" && this.width && (this.width !== port.clientWidth || this.height !== port.clientHeight))
      this.settleAfter = Infinity;
    this.width = port.clientWidth;
    this.height = port.clientHeight;
    if (this.mode === "observatory") this.graduations();
    this.rect = {
      x: (bounds.left - canvas.left) / canvas.width, y: (canvas.bottom - bounds.bottom) / canvas.height,
      w: bounds.width / canvas.width, h: bounds.height / canvas.height,
    };
    this.resolution = host.dataset.renderQuality ? JSON.parse(host.dataset.renderQuality) : { width, height };
    this.measuring = false;
  }

  frame(ms: number): boolean {
    // The dock may move a viewport without changing any of the measured widths.
    if (this.dockVisible !== !this.dock.hidden) {
      this.dockVisible = !this.dock.hidden;
      this.resize();
    }
    if (this.settleAfter !== undefined && ms >= this.settleAfter) {
      this.settleAfter = undefined;
      this.invalidate();
    }
    if (!this.dirty) return false;
    if (this.measuring) this.measure();
    if (this.transitLost || !this.hardware || !this.rect || !this.width || !this.height) { this.dirty = false; return false; }
    this.dirty = false;
    try {
      const { drew, animated } = this.hardware.draw(ms, this.width, this.height, this.rect, this.resolution,
        this.stage.dataset.theme === "night", this.directSeek || this.options.reduced() || this.reduceMotion.matches, this.sighted);
      // Reprinting a large plate can take the entire resize interval. Count
      // the quiet period from the actual submission, not its old RAF stamp.
      if (drew && this.settleAfter === Infinity) this.settleAfter = performance.now() + 96;
      if (drew) this.directSeek = false;
      if (drew && this.host.dataset.instrument !== this.mode) {
        delete this.desk.dataset.print;
        this.host.dataset.instrument = this.mode;
        this.image.removeAttribute("src");
      }
      if (!drew || animated) this.invalidate();
      return drew;
    } catch (error) { this.fail(error); return false; }
  }

  destroy() {
    this.cancelInput();
    this.abort.abort();
    this.observer.disconnect();
    this.hardware?.dispose();
    delete this.host.dataset.instrument;
    this.printRetry.reset();
    this.image.onerror = this.image.onload = null;
    this.image.removeAttribute("src");
    this.desk.remove();
  }
}
