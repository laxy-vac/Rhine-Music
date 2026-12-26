import { escapeHtml, containsCjk } from "./html.ts";
import { createTitleReels, type TitleGlyph, writeReelText } from "./music-title-reels.ts";
import { archiveGraphemes, archiveReelFrame } from "./music-archive-reels.ts";

/** Treat a trailing English translation as a subtitle, preserving the tagged title. */
export function albumTitleParts(title: string) {
  const match = title.trim().match(/^(.+?)[（(]([^（）()]+)[）)]\s*$/u);
  if (
    match &&
    /\p{Script=Han}/u.test(match[1]) &&
    /[a-z]/i.test(match[2]) &&
    !/\p{Script=Han}/u.test(match[2])
  ) {
    return { main: match[1].trim(), translation: match[2].trim() };
  }
  return { main: title, translation: "" };
}

export function albumTitleMarkup(title: string) {
  const { main, translation } = albumTitleParts(title);
  return `<span class="music-title-main">${escapeHtml(main)}</span>${translation ? `<span class="music-title-translation">${escapeHtml(translation)}</span>` : ""}`;
}

type Candidate = {
  root: HTMLSpanElement;
  main: HTMLSpanElement;
  translation: HTMLSpanElement;
  size: number;
  mainRect?: DOMRect;
};
type TitleLayout = { size: number; height: number; glyphs: TitleGlyph[]; fit?: Fit };
type Neighbor = { title: string; hiRes: boolean; dsd: boolean };
type Metrics = { base: number; lineRatio: number; budget: number; minimum: number; signature: string };
type Fit = { size: number; overflow: boolean };
type Trial = { offset: number; sizes: number[] };
type Search = Generator<Trial, Fit, number | undefined>;

// Both the immediate and speculative paths use this exact grid and order.
// Native wrapping isn't monotone. Keep the first success, including a coarse
// endpoint reused by the finer pass, rather than estimating from text length.
function* titleSearch(base: number, minimum: number): Search {
  const first = yield { offset: 0, sizes: [base] };
  if (first !== undefined || base === minimum) return { size: base, overflow: first === undefined };
  let high = base, low = minimum;
  for (const offset of [1, 3]) {
    const coarse = offset === 1, count = coarse ? 8 : 16, batch = coarse ? 2 : 4;
    let previous = high, hit: number | undefined;
    for (let start = 0; start < count; start += batch) {
      const sizes = Array.from({ length: batch }, (_, i) => high - ((high - low) * (start + i + 1)) / count);
      hit = yield { offset, sizes };
      if (hit !== undefined) {
        high = sizes[sizes.indexOf(hit) - 1] ?? previous;
        low = hit;
        break;
      }
      previous = sizes.at(-1)!;
    }
    if (hit === undefined) return { size: previous, overflow: coarse };
  }
  return { size: low, overflow: false };
}

const minimumSize = (base: number) => Math.min(base, innerWidth <= 700 ? 18 : 20);
const withinBudget = (height: number, mainHeight: number, size: number, metrics: Metrics) =>
  height <= metrics.budget + 1 && mainHeight <= size * metrics.lineRatio * 2 + 1;

function titleProbe(callout: HTMLElement) {
  const probe = document.createElement("h1");
  probe.className = "music-title-probe";
  probe.setAttribute("aria-hidden", "true");
  probe.inert = true;
  callout.append(probe);
  const candidates: Candidate[] = [];
  const stage = (index: number, size: number, parts: ReturnType<typeof albumTitleParts>) => {
    let candidate = candidates[index];
    if (!candidate) {
      const root = document.createElement("span");
      root.className = "music-title-candidate";
      const main = document.createElement("span");
      main.className = "music-title-main";
      const translation = document.createElement("span");
      translation.className = "music-title-translation";
      root.append(main, translation);
      probe.append(root);
      candidate = candidates[index] = { root, main, translation, size: 0 };
    }
    candidate.mainRect = undefined;
    writeReelText(candidate.main, parts.main);
    writeReelText(candidate.translation, parts.translation);
    if (candidate.translation.hidden !== !parts.translation) candidate.translation.hidden = !parts.translation;
    if (candidate.size !== size) {
      candidate.size = size;
      candidate.root.style.fontSize = `${size}px`;
    }
    if (candidate.root.style.display === "none") candidate.root.style.display = "block";
    return candidate;
  };
  return { probe, candidates, stage };
}

type FitHint = Fit & { width: number; signature: string };
const badgeFor = (item: Neighbor) => Number(item.hiRes) + 2 * Number(item.dsd);
const hintKey = (text: string, badge: number) => `${badge}:${text}`;

/** Only predict a font size. Never touch the active probe, the layout LRU or
 * the reels. Read exclusively from post-layout ResizeObserver deliveries; the
 * next pair is staged in a later frame, never inside the observer loop. */
function prepareTitleSizes(callout: HTMLElement, cached: (item: Neighbor, signature: string) => boolean) {
  const ready = new Map<string, FitHint>();
  let metrics: Metrics | undefined;
  let targets: Neighbor[] = [];
  let bank: ReturnType<typeof titleProbe> | undefined;
  let frame = 0;
  let selectedAt: CSSNumberish | null | undefined;
  let current: { key: string; cancel(): void } | undefined;

  const cancel = () => {
    current?.cancel();
    if (targets.length) targets.length = 0;
  };

  function pump() {
    if (!targets.length || !metrics || current || document.hidden || document.fonts.status !== "loaded") return;
    const profile = metrics;
    const item = targets.find(target => !ready.has(hintKey(target.title, badgeFor(target))) && !cached(target, profile.signature));
    if (!item) return;
    const key = hintKey(item.title, badgeFor(item));
    const parts = albumTitleParts(item.title);
    const search = titleSearch(profile.base, profile.minimum);
    let trial = search.next();
    let width = 0, cursor = 0;
    let batch: Candidate[] = [];
    const stop = () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      current = undefined;
    };
    const stage = () => {
      if (current?.cancel !== stop) return;
      frame = 0;
      if (trial.done || document.hidden || document.fonts.status !== "loaded") return stop();
      // An input in this frame has first claim on the layout budget.
      if (typeof selectedAt === "number" && selectedAt === document.timeline.currentTime) {
        frame = requestAnimationFrame(stage);
        return;
      }
      bank ??= titleProbe(callout);
      if (!width) {
        bank.probe.dataset.cjk = String(containsCjk(item.title));
        // The panel has zero inline padding. Use the source-badge variables
        // from hi-res.css even for a badge not yet seen at this viewport.
        bank.probe.style.width = !item.hiRes ? "100%" : item.dsd
          ? "calc(100% - var(--hi-res-title-size) - var(--dsd-title-width) - 10px - var(--hi-res-title-gap))"
          : "calc(100% - var(--hi-res-title-size) - var(--hi-res-title-gap))";
      }
      batch = trial.value.sizes.slice(cursor, cursor + 2).map((size, i) => bank!.stage(i, size, parts));
      if (batch.length === 1 && bank.candidates[1]) bank.candidates[1].root.style.display = "none";
      cursor += batch.length;
      for (const candidate of batch) {
        observer.observe(candidate.root);
        observer.observe(candidate.main);
      }
    };
    const observer = new ResizeObserver(entries => {
      if (current?.cancel !== stop || trial.done) return;
      observer.disconnect();
      if (document.hidden || document.fonts.status !== "loaded") return stop();
      let hit: number | undefined;
      for (const { root, main, size } of batch) {
        const box = entries.find(e => e.target === root)?.contentRect;
        const line = entries.find(e => e.target === main)?.contentRect;
        if (!box || !line || !(box.width > 0 && line.height > 0) || (width && box.width !== width)) return stop();
        width = box.width;
        if (withinBudget(box.height, line.height, size, profile)) { hit = size; break; }
      }
      if (hit !== undefined || cursor === trial.value.sizes.length) {
        trial = search.next(hit);
        cursor = 0;
      }
      if (!trial.done) {
        frame = requestAnimationFrame(stage);
        return;
      }
      if (ready.size === 8) ready.delete(ready.keys().next().value!);
      ready.set(key, { ...trial.value, width, signature: profile.signature });
      stop();
      pump();
    });
    current = { key, cancel: stop };
    // Register after the scene has requested its frame, so its label reads
    // aren't forced to resolve speculative writes on a newly arriving input.
    queueMicrotask(() => { if (current?.cancel === stop) frame = requestAnimationFrame(stage); });
  }
  return {
    cancel,
    prepare(neighbors: readonly Neighbor[]) {
      if (!neighbors.length) return cancel();
      targets = neighbors.slice(0, 4).filter(n => n.title.length <= 256 && n.title.trim());
      // Preserve finished neighbors across overlapping requests. Evicting a
      // still-requested size to admit the next one would restart its search.
      for (const item of targets) {
        const key = hintKey(item.title, badgeFor(item)), fit = ready.get(key);
        if (fit) { ready.delete(key); ready.set(key, fit); }
      }
      const active = current;
      if (active && !targets.some(n => hintKey(n.title, badgeFor(n)) === active.key)) active.cancel();
      pump();
    },
    widthChanged() {
      current?.cancel();
      ready.clear();
      if (targets.length) pump();
    },
    context(next?: Metrics) {
      if (metrics?.signature !== next?.signature) {
        current?.cancel();
        ready.clear();
        metrics = next;
      }
      pump();
    },
    take(text: string, badge: number) {
      if (!targets.length && !ready.size) return;
      selectedAt = document.timeline?.currentTime;
      if (text.length > 256) return;
      const key = hintKey(text, badge);
      if (current?.key === key) current.cancel();
      if (targets.length) targets = targets.filter(n => hintKey(n.title, badgeFor(n)) !== key);
      const fit = ready.get(key);
      ready.delete(key);
      return fit;
    },
    destroy() {
      cancel();
      ready.clear();
      bank?.probe.remove();
    },
  };
}

// Count retained glyphs, not albums: a long shelf of short labels shouldn't
// churn the entire cache on each lap. Also bound empty and very long keys.
const LAYOUT_BUDGET = 4096;
const layoutCost = (key: string, layout: TitleLayout) =>
  Math.max(16, layout.glyphs.length, Math.ceil(key.length / 32));

// A long traversal can evict a fitted title just before a reversal. Keep only
// its search result, never glyphs or DOM, and bound both key length and count.
const FIT_CAPACITY = 128;
const FIT_KEY_LIMIT = 1024;
const layoutKey = (text: string, budget: number, viewport: string) => JSON.stringify([text, budget, viewport]);

function sameLayout(a: TitleLayout | undefined, b: TitleLayout) {
  return (
    !!a &&
    a.size === b.size &&
    a.height === b.height &&
    a.glyphs.length === b.glyphs.length &&
    a.glyphs.every((glyph, index) => {
      const next = b.glyphs[index];
      return (
        glyph.key === next.key &&
        glyph.text === next.text &&
        glyph.x === next.x &&
        glyph.y === next.y &&
        glyph.width === next.width &&
        glyph.height === next.height &&
        glyph.font === next.font &&
        glyph.letterSpacing === next.letterSpacing
      );
    })
  );
}

/** Native wrapping is measured in isolation; the visible glyph pool is write-only. */
export function setupMusicTitleLayout(root: HTMLElement) {
  const frame = archiveReelFrame(root);
  const title = root.querySelector<HTMLElement>("#selection-title")!;
  const callout = root.querySelector<HTMLElement>(".album-callout")!;
  const navigation = root.querySelector<HTMLElement>(".music-navigation")!;
  const spacer = document.createElement("span");
  spacer.className = "music-title-layout";
  spacer.setAttribute("aria-hidden", "true");
  const visual = document.createElement("span");
  visual.className = "music-title-rolling";
  visual.setAttribute("aria-hidden", "true");
  title.replaceChildren(spacer, visual);
  const reels = createTitleReels(visual, spacer);
  // An h1 sibling shares every responsive title rule, but never inherits the
  // fitted --album-title-size of the visible title or contributes to flex flow.
  const { probe, candidates, stage } = titleProbe(callout);
  const cache = new Map<string, TitleLayout>();
  const evictedFits = new Map<string, Fit>();
  let cachedCost = 0;
  let activeCandidates = 0;
  const canvas = document.createElement("canvas").getContext("2d")!;
  let text = "",
    displayed = "",
    enabled = false,
    animateNext = false;
  let destroyed = false,
    bottomGap = -1,
    fontsVersion = 0;
  let parts = albumTitleParts(text);
  // Plain, Hi-Res and DSD titles alternate between a few stable widths. These
  // are staging hints only; the live width still determines every cache key.
  const hints: { width: number; base: number; budget: number; viewport: string }[] = [];
  const preparation = prepareTitleSizes(callout, (item, signature) => {
    if (item.title === text && badgeFor(item) === badge) return true;
    const hint = hints[badgeFor(item)];
    if (!hint || hint.viewport !== `${hint.width}:${signature}`) return false;
    const key = layoutKey(item.title, hint.budget, hint.viewport);
    return cache.has(key) || evictedFits.has(key);
  });
  let prepared: FitHint | undefined;
  let range: Range | undefined;
  let badge = -1, probeWidth = -1, measuredWidth = -1, observedWidth = -1;
  let panelWidth = 0;
  // A changed stage aspect or scrollbar can narrow every badge without a
  // viewport event. Never use a different badge's old width as proof of a hit.
  // The full layout LRU is still keyed by actual width and remains reusable.
  const invalidateWidths = () => {
    hints.length = 0;
    preparation.widthChanged();
  };
  const observePanelWidth = (width: number) => {
    if (!(width > 0) || width === panelWidth) return;
    if (panelWidth) invalidateWidths();
    panelWidth = width;
  };
  let appliedKey = "";
  let appliedViewport = "";
  let appliedLayout: TitleLayout | undefined;

  const stageWidth = (width: number) => {
    if (probeWidth === width) return;
    probeWidth = width;
    probe.style.width = `${width}px`;
  };
  const stageCandidate = (index: number, size: number) => {
    activeCandidates = Math.max(activeCandidates, index + 1);
    return stage(index, size, parts);
  };

  const fits = (candidate: Candidate, metrics: Metrics) => {
    const height = candidate.root.getBoundingClientRect().height;
    if (height > metrics.budget + 1) return false;
    candidate.mainRect = candidate.main.getBoundingClientRect();
    return withinBudget(height, candidate.mainRect.height, candidate.size, metrics);
  };

  const snapshot = (
    candidate: Candidate,
    metrics: Metrics,
    overflow: boolean,
  ): TitleLayout => {
    const glyphs: TitleGlyph[] = [];
    let y = 0;
    for (const kind of ["main", "translation"] as const) {
      const element = candidate[kind];
      if (element.hidden || !element.firstChild?.textContent) continue;
      const style = getComputedStyle(element);
      const lineHeight = Number.parseFloat(style.lineHeight);
      const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const letterSpacing = style.letterSpacing;
      const elementRect = kind === "main" && candidate.mainRect || element.getBoundingClientRect();
      const node = element.firstChild;
      const source = node.textContent!;
      range ??= document.createRange();
      const lines: TitleGlyph[][] = [];
      let firstTop: number | undefined;
      // One read pass over native grapheme boxes; the reel renderer consumes
      // these positions directly and never measures another glyph subtree.
      for (const { segment, index } of archiveGraphemes(source)) {
        range.setStart(node, index);
        range.setEnd(node, index + segment.length);
        const rect = range.getBoundingClientRect();
        firstTop ??= rect.top;
        const line = Math.max(
          0,
          Math.round((rect.top - firstTop) / lineHeight),
        );
        const row = (lines[line] ||= []);
        if (overflow && line >= 2) break;
        if (!rect.width) continue;
        row.push({
          key: `${kind}:${line}:${row.length}`,
          text: segment,
          kind,
          x: rect.left - elementRect.left,
          y: 0,
          width: rect.width,
          height: lineHeight,
          font,
          letterSpacing,
        });
      }
      const visible = overflow ? lines.slice(0, 2) : lines;
      if (kind === "translation") y += Number.parseFloat(style.marginTop) || 0;
      visible.forEach((row, line) => {
        // A clamped tag retains native wrapping, replacing only the last face
        // that would overflow with an ellipsis. The full name stays accessible.
        if (lines.length > visible.length && line === visible.length - 1) {
          canvas.font = font;
          const spacing = Number.parseFloat(letterSpacing) || 0;
          const width = canvas.measureText("…").width + spacing;
          while (
            row.length &&
            row.at(-1)!.x + row.at(-1)!.width + width > elementRect.width
          )
            row.pop();
          const x = row.length ? row.at(-1)!.x + row.at(-1)!.width : 0;
          row.push({
            key: `${kind}:${line}:${row.length}`,
            text: "…",
            kind,
            x,
            y: 0,
            width,
            height: lineHeight,
            font,
            letterSpacing,
          });
        }
        for (const glyph of row) {
          glyph.y = y + line * lineHeight;
          glyphs.push(glyph);
        }
      });
      y += visible.length * lineHeight;
    }
    const size = candidate.size;
    return { size, height: Math.min(y, metrics.budget), glyphs,
      fit: size === metrics.base ? undefined : { size, overflow } };
  };

  const measure = (width: number, metrics: Metrics, remembered?: Fit) => {
    const { base, minimum, signature } = metrics;
    stageWidth(width);
    // A remembered fit has the exact live layout key. As with an idle hint,
    // still validate it and read native glyph boxes on this selection frame.
    const hint = remembered ?? (prepared?.width === width && prepared.signature === signature ? prepared : undefined);
    if (hint && document.fonts.status === "loaded") {
      const candidate = stageCandidate(0, hint.size);
      if (fits(candidate, metrics) === !hint.overflow) return snapshot(candidate, metrics, hint.overflow);
    }
    const search = titleSearch(base, minimum);
    let trial = search.next(), endpoint: Candidate | undefined;
    while (!trial.done) {
      const { offset, sizes } = trial.value;
      const batch = sizes.map((size, i) => endpoint?.size === size ? endpoint : stageCandidate(offset + i, size));
      const hit = batch.find(candidate => candidate === endpoint || fits(candidate, metrics));
      if (offset === 1) endpoint = hit;
      trial = search.next(hit?.size);
      if (trial.done) return snapshot(hit ?? batch.at(-1)!, metrics, trial.value.overflow);
    }
    throw new Error("Missing initial title candidate");
  };

  const layout = () => {
    if (destroyed) return;
    if (!text) return () => {
      reels.render([], 0, enabled && animateNext);
      displayed = "";
      appliedKey = "";
      appliedViewport = "";
      appliedLayout = undefined;
      animateNext = false;
      return;
    };
    const archive = root.dataset.design === "archive";
    const panel = root.dataset.albumPanel === "true";
    let titlePadding = 0;
    if (archive) {
      const style = getComputedStyle(title);
      titlePadding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
    }
    const width = title.getBoundingClientRect().width - titlePadding;
    measuredWidth = panel && !archive ? width : -1;
    if (!(width > 0)) {
      // A hide/show cycle can end at the last observed width without ever
      // reporting its intermediate zero. The newly selected text still needs layout.
      observedWidth = 0;
      preparation.context();
      return;
    }
    if (panel && !archive) {
      // A synchronous selection may beat the observer delivery. The unbadged
      // title fills the panel; other badge widths only compare like with like.
      if (!(badge & 1)) observePanelWidth(width);
      else if (hints[badge] && hints[badge].width !== width) {
        invalidateWidths();
        panelWidth = 0; // rebase when the panel's own width arrives
      }
    }
    if (!panel || root.dataset.layout === "portrait") {
      const nextBottomGap = root.getBoundingClientRect().bottom - navigation.getBoundingClientRect().top + 28;
      if (bottomGap !== nextBottomGap) {
        bottomGap = nextBottomGap;
        root.style.setProperty("--callout-bottom", `${bottomGap}px`);
      }
    }
    const style = getComputedStyle(probe);
    const base = Number.parseFloat(style.fontSize);
    const lineRatio = Number.parseFloat(style.lineHeight) / base;
    // The archive information pane scrolls independently on short windows.
    // Its natural content height must not feed back into the title's budget.
    let budget = base * lineRatio * 3.4;
    if (!archive && !panel) {
      const titleStyle = getComputedStyle(title);
      const calloutStyle = getComputedStyle(callout);
      const outside = [...callout.children].reduce((sum, element) => {
        if (element === title || element.className === "music-title-probe") return sum;
        const style = getComputedStyle(element);
        if (style.display === "none") return sum;
        return sum + element.getBoundingClientRect().height +
          Number.parseFloat(style.marginTop) + Number.parseFloat(style.marginBottom);
      }, 0);
      budget = Math.max(28, callout.clientHeight - outside -
        Number.parseFloat(calloutStyle.paddingTop) - Number.parseFloat(calloutStyle.paddingBottom) -
        Number.parseFloat(titleStyle.marginTop) - Number.parseFloat(titleStyle.marginBottom));
    }
    const signature = JSON.stringify([
      base,
      lineRatio,
      style.fontFamily,
      style.fontWeight,
      style.fontStyle,
      style.letterSpacing,
      innerWidth,
      innerHeight,
      root.dataset.layout,
      root.dataset.design,
      document.documentElement?.dataset.theme,
      root.dataset.albumPanel,
      root.dataset.styleTextScale,
      fontsVersion,
    ]);
    const viewport = `${width}:${signature}`;
    const metrics = { base, budget, lineRatio, minimum: minimumSize(base), signature };
    hints[badge] = { width, base, budget, viewport };
    preparation.context(panel && root.dataset.design === "rhine" ? metrics : undefined);
    const key = layoutKey(text, budget, viewport);
    if (key === appliedKey) return;
    let result = cache.get(key);
    if (result) {
      cache.delete(key);
      cache.set(key, result);
    } else {
      const remembered = evictedFits.get(key);
      if (remembered) evictedFits.delete(key);
      result = measure(width, metrics, remembered);
      const cost = layoutCost(key, result);
      if (cost <= LAYOUT_BUDGET) {
        while (cachedCost + cost > LAYOUT_BUDGET) {
          const [oldKey, old] = cache.entries().next().value!;
          cache.delete(oldKey);
          cachedCost -= layoutCost(oldKey, old);
          if (old.fit && oldKey.length <= FIT_KEY_LIMIT) {
            if (evictedFits.size === FIT_CAPACITY) evictedFits.delete(evictedFits.keys().next().value!);
            evictedFits.set(oldKey, old.fit);
          }
        }
        cache.set(key, result);
        cachedCost += cost;
      }
    }
    const badgeTop = archive ? title.offsetTop : 0;
    // Metadata may finish wrapping one frame after selection. If its revised
    // budget yields identical glyph geometry, keep the current reel animation.
    if (displayed === text && sameLayout(appliedLayout, result)) {
      appliedKey = key;
      appliedViewport = viewport;
      animateNext = false;
      return;
    }
    // Resizes/font loads reposition existing text without replaying a title;
    // actual selection changes keep the original per-character roll.
    const animated =
      enabled &&
      ((animateNext && displayed !== text) ||
        (displayed === text && viewport === appliedViewport && reels.moving));
    return () => {
      if (archive) {
        const textWidth = Math.max(0, ...result.glyphs.map(glyph => glyph.x + glyph.width));
        title.style.setProperty("--foobar-title-width", `${Math.min(width, textWidth) + titlePadding}px`);
        callout.style.setProperty("--foobar-badge-top", `${badgeTop}px`);
      }
      if (appliedLayout?.size !== result.size)
        title.style.setProperty("--album-title-size", `${result.size}px`);
      reels.render(result.glyphs, result.height, animated, archive ? "scramble" : "roll");
      displayed = text;
      animateNext = false;
      appliedKey = key;
      appliedLayout = result;
      appliedViewport = viewport;
    };
  };
  const schedule = () => {
    if (!destroyed) frame.schedule(layout);
  };
  const resize = new ResizeObserver((entries) => {
    let changed = false;
    for (const entry of entries) {
      if (entry.target === callout) {
        if (root.dataset.albumPanel === "true" && root.dataset.design === "rhine")
          observePanelWidth(entry.contentRect.width);
        continue;
      }
      // The panel has an independent height budget. Animated spacer heights
      // and wrapping below it cannot change that budget or title typography.
      if (entry.target === title) {
        if (entry.contentRect.width === observedWidth) continue;
        observedWidth = entry.contentRect.width;
        // Badge changes were already measured synchronously with selection.
        // A new scrollbar, on the other hand, changes the actual content width.
        if (observedWidth === measuredWidth) continue;
      } else if (root.dataset.albumPanel === "true" && entry.target !== root && entry.target !== navigation) continue;
      changed = true;
    }
    if (changed) schedule();
  });
  resize.observe(root);
  resize.observe(navigation);
  resize.observe(title);
  resize.observe(callout);
  for (const id of ["selection-artist", "selection-meta"])
    resize.observe(root.querySelector<HTMLElement>(`#${id}`)!);
  const changes = new MutationObserver(schedule);
  changes.observe(root, { attributes: true, attributeFilter: ["data-layout", "data-design", "data-style-text-scale", "data-album-panel"] });
  // Both panel skins can share the same design and width but style their
  // child spans differently, independently of the h1's computed font.
  if (document.documentElement)
    changes.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  const fontsChanged = () => {
    if (destroyed) return;
    preparation.context();
    fontsVersion++;
    cache.clear();
    evictedFits.clear();
    cachedCost = 0;
    schedule();
  };
  document.fonts.addEventListener("loadingdone", fontsChanged);
  void document.fonts.ready.then(fontsChanged);
  return {
    flushPending: frame.flush,
    cancelPreparation: preparation.cancel,
    prepare(neighbors: readonly Neighbor[]) {
      if (!destroyed) preparation.prepare(neighbors);
    },
    update(next: string, animated: boolean) {
      enabled = animated;
      const nextBadge = Number(title.dataset.hiRes === "true") + 2 * Number(title.dataset.dsd === "true");
      if (next === text) {
        if (!enabled) reels.finish();
        if (nextBadge === badge) return;
      } else {
        text = next;
        parts = albumTitleParts(text);
        const script = String(containsCjk(next));
        if (title.dataset.cjk !== script) title.dataset.cjk = script;
        if (probe.dataset.cjk !== script) probe.dataset.cjk = script;
        animateNext = animated && !!displayed;
        title.title = next;
        title.setAttribute("aria-label", next);
      }
      badge = nextBadge;
      prepared = preparation.take(text, badge);
      const hint = hints[badge];
      const key = hint && text ? layoutKey(text, hint.budget, hint.viewport) : "";
      const staging = !!text && (!!prepared || (!!key && !cache.has(key)));
      // Don't leave the previous (possibly huge) tag laid out on a cache
      // hit. A stale width hint can still restage it synchronously in measure.
      while (activeCandidates > (staging ? 1 : 0)) candidates[--activeCandidates].root.style.display = "none";
      if (staging) {
        stageWidth(prepared?.width ?? hint.width);
        stageCandidate(0, prepared?.size ?? evictedFits.get(key)?.size ?? hint.base);
      }
      schedule();
    },
    finish() {
      enabled = false;
      animateNext = false;
      reels.finish();
    },
    destroy() {
      destroyed = true;
      preparation.destroy();
      frame.remove(layout);
      resize.disconnect();
      changes.disconnect();
      document.fonts.removeEventListener("loadingdone", fontsChanged);
      reels.destroy();
      probe.remove();
      cache.clear();
      evictedFits.clear();
      title.innerHTML = albumTitleMarkup(text);
    },
  };
}
