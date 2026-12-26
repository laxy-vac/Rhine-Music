import type { ArchiveNavigation } from "./archive-loop";
import { containsCjk } from "./html.ts";
import { archiveReelFrame, createArchiveReels } from "./music-archive-reels.ts";
import { REEL_DURATION, writeReelText } from "./music-title-reels.ts";

type SelectionText = {
  number: number;
  total: number;
  code: number;
  genreIndex: number;
  genresTotal: number;
  genre: string;
  genreName: string;
  genreNames: readonly string[];
  format: string;
  artist: string;
  meta: string;
};

/** Keep the original archive's per-glyph reels alive across selection changes. */
export function setupMusicTextMotion(root: HTMLElement) {
  const frame = archiveReelFrame(root);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let enabled = false;
  let disposed = false;
  const observers = new Map<Element, (box: DOMRectReadOnly) => void>();
  const resize = new ResizeObserver(entries => {
    for (const entry of entries) observers.get(entry.target)?.(entry.contentRect);
  });
  const observe = (element: Element, resized: (box: DOMRectReadOnly) => void) => {
    observers.set(element, resized);
    resize.observe(element);
  };

  function label(id: string, kind: "number" | "text" | "format" | "wrap" | "bounded") {
    const element = root.querySelector<HTMLElement>(`#${id}`)!;
    const numeric = kind === "number";
    const bounded = kind === "bounded";
    const framed = kind === "format";
    const wrap = kind === "wrap" || bounded;
    const reel = wrap || framed ? document.createElement("span") : element;
    if (wrap) reel.className = "music-inline-reel";
    if (framed) reel.className = "selection-format-reel";
    reel.classList.add(numeric ? "music-rolling-number" : "music-rolling-text");
    const controller = createArchiveReels(reel, numeric, kind === "wrap" ? 256 : undefined);
    const plain = document.createElement("span");
    plain.className = "music-inline-plain";
    plain.style.cssText = "display:none;white-space:normal;overflow-wrap:anywhere";
    if (wrap) element.replaceChildren(reel, plain);
    if (framed) element.replaceChildren(reel);
    let text: string | undefined;
    let items: readonly string[] | undefined;
    let animate = false;
    let direction = 0;
    let lastWidth = 0, lastHeight = 0, available = 0, padding = 0, boundedHeight = 0;
    let usingReel = true;
    const minWidth = element.style.getPropertyValue("min-width");
    const priority = element.style.getPropertyPriority("min-width");
    let heldWidth = 0, release = 0;
    const restoreWidth = () => {
      if (!framed || !release) return;
      clearTimeout(release);
      release = 0;
      if (minWidth) element.style.setProperty("min-width", minWidth, priority);
      else element.style.removeProperty("min-width");
    };
    const fitBoundedPlain = (base: number) => {
      plain.style.removeProperty("font-size");
      if (!(base > 0) || !plain.clientWidth || !plain.clientHeight) return;
      const fits = () => plain.scrollHeight <= plain.clientHeight && plain.scrollWidth <= plain.clientWidth;
      const minimum = base * 0.85;
      for (let size = base; !fits() && size > minimum;) {
        size = Math.max(minimum, size - 0.5);
        plain.style.fontSize = `${size}px`;
      }
      // Never split an artist/genre name at embedded punctuation.
      const names = items ?? [text!];
      for (let count = names.length; !fits() && count > 0;)
        plain.textContent = names.slice(0, --count).join("  ·  ");
    };
    const read = () => {
      if (disposed || text === undefined || !element.contains(controller.value)) return;
      const box = controller.value.getBoundingClientRect();
      lastWidth = box.width;
      lastHeight = box.height;
      if (framed && box.width) heldWidth = Number.parseFloat(getComputedStyle(element).width) || box.width;
      if (wrap) {
        const style = getComputedStyle(element);
        padding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
        available = element.clientWidth - padding;
        if (bounded) boundedHeight = element.clientHeight;
        if (!(available > 0) || !box.height || Math.round(box.width) > available || /[\r\n]/.test(text)) {
          const base = bounded ? Number.parseFloat(style.fontSize) : 0;
          return () => {
            animate = false;
            usingReel = false;
            controller.clearInk();
            reel.style.display = "none";
            writeReelText(plain, text!);
            plain.style.display = bounded ? "block" : "inline";
            if (bounded && available > 0) fitBoundedPlain(base);
          };
        }
      }
      const commit = controller.read(text, box, direction);
      return () => {
        commit(animate && enabled && usingReel && !reduced.matches && !document.hidden);
        usingReel = true;
        animate = false;
      };
    };
    const stageReel = () => {
      if (!element.contains(controller.value)) return;
      reel.style.display = "inline-block";
      plain.style.display = "none";
    };
    const schedule = () => {
      if (disposed || text === undefined || !element.contains(controller.value)) return;
      // A scrollbar can change the measured width while ResizeObserver is
      // delivering the previous line count. Do not collapse those lines here.
      frame.schedule(read, usingReel ? undefined : stageReel);
    };
    observe(controller.value, box => {
      if (usingReel && (Math.abs(box.width - lastWidth) > 0.01 || Math.abs(box.height - lastHeight) > 0.01)) schedule();
    });
    if (framed) observe(element, box => {
      // Also pick up the natural label width after a shrinking marker releases.
      if (box.width && !release) heldWidth = box.width;
    });
    if (wrap) observe(element, box => {
      if (Math.round(box.width + padding) !== available + padding ||
          (bounded && Math.round(box.height) !== boundedHeight)) schedule();
    });
    return {
      update(next: string, trend = 0, names?: readonly string[]) {
        // Empty results temporarily replace counter/button children in music-app.
        const detached = !element.contains(controller.value);
        if (!detached && next === text && names?.length === items?.length &&
            !names?.some((name, i) => name !== items?.[i])) return;
        if (detached) {
          controller.clear();
          controller.mount();
          if (wrap) element.replaceChildren(reel, plain);
          if (framed) element.replaceChildren(reel);
        }
        animate = !detached && enabled && text !== undefined && text !== next;
        if (framed) {
          // Hold the old frame and marker until its outgoing columns settle.
          if (animate && heldWidth && next && !reduced.matches && !document.hidden) {
            clearTimeout(release);
            const width = `${heldWidth}px`;
            if (element.style.minWidth !== width) element.style.minWidth = width;
            release = window.setTimeout(restoreWidth, REEL_DURATION + 40);
          } else restoreWidth();
        }
        text = next;
        items = names;
        direction = trend;
        if (!numeric) {
          const script = String(containsCjk(next));
          if (element.dataset.cjk !== script) element.dataset.cjk = script;
        }
        if (wrap) element.title = next;
        if (bounded) element.setAttribute("aria-label", next);
        writeReelText(controller.value, next);
        schedule();
      },
      refresh() {
        controller.invalidate();
        schedule();
      },
      finish() {
        animate = false;
        restoreWidth();
        controller.finish();
      },
      destroy() {
        frame.remove(read);
        restoreWidth();
        controller.clear();
        if (element.contains(controller.value)) element.textContent = text ?? "";
      },
    };
  }
  // All five counters use the same ungrouped en-US format. Reuse its native
  // formatter per precision without normalizing options on every wheel step.
  const integerFormats: Intl.NumberFormat[] = [];
  function number(id: string) {
    const counter = label(id, "number");
    let previous = 1, minimum = 0, text = "";
    return {
      ...counter,
      update(next: number, trend = 0, digits = 2) {
        if (next !== previous || digits !== minimum) {
          const format = integerFormats[digits] ??= new Intl.NumberFormat("en-US", { minimumIntegerDigits: digits, useGrouping: false });
          text = format.format(next);
          minimum = digits;
        }
        counter.update(text, trend || Math.sign(next - previous));
        previous = next;
      },
    };
  }
  const current = number("selection-number"), total = number("selection-total"), code = number("selection-code-number");
  const genreIndex = number("genre-index"), genresTotal = number("genre-total");
  const genre = label("selection-genre", "text"), genreName = label("genre-name", "bounded");
  const format = label("selection-format", "format"), artist = label("selection-artist", "wrap"), meta = label("selection-meta", "wrap");
  const labels = [current, total, code, genreIndex, genresTotal, genre, genreName, format, artist, meta];
  const refresh = () => labels.forEach(item => item.refresh());
  const changes = new MutationObserver(refresh);
  changes.observe(root, { attributes: true, attributeFilter: ["data-design", "data-family", "data-layout", "data-style-text-scale"] });
  document.fonts.addEventListener("loadingdone", refresh);
  void document.fonts.ready.then(refresh);
  window.addEventListener("resize", refresh);
  const finish = () => labels.forEach(item => item.finish());
  const onReduced = () => { if (reduced.matches || document.hidden) finish(); };
  reduced.addEventListener("change", onReduced);
  document.addEventListener("visibilitychange", onReduced);
  const setEnabled = (next: boolean) => {
    if (enabled === next) return;
    enabled = next;
    if (!enabled) finish();
  };
  return {
    setEnabled,
    flushPending: frame.flush,
    refresh,
    update(value: SelectionText, animated: boolean, navigation?: ArchiveNavigation) {
      setEnabled(animated);
      const step = navigation && "axis" in navigation ? navigation : undefined;
      const trend = Math.sign(step?.direction ?? 0);
      current.update(value.number, step?.axis === "row" ? trend : 0);
      total.update(value.total, step?.axis === "lane" ? trend : 0);
      code.update(value.code, trend, root.dataset.design === "archive" ? 4 : 3);
      genreIndex.update(value.genreIndex, step?.axis === "lane" ? trend : 0);
      genresTotal.update(value.genresTotal);
      genre.update(value.genre);
      genreName.update(value.genreName, 0, value.genreNames);
      format.update(value.format);
      artist.update(value.artist);
      meta.update(value.meta);
    },
    finish() { setEnabled(false); },
    destroy() {
      disposed = true;
      changes.disconnect();
      resize.disconnect();
      reduced.removeEventListener("change", onReduced);
      document.removeEventListener("visibilitychange", onReduced);
      document.fonts.removeEventListener("loadingdone", refresh);
      window.removeEventListener("resize", refresh);
      labels.forEach(item => item.destroy());
    },
  };
}
