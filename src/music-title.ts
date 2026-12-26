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
type TitleLayout = { size: number; height: number; glyphs: TitleGlyph[] };

// Count retained glyphs, not albums: a long shelf of short labels shouldn't
// churn the entire cache on each lap. Also bound empty and very long keys.
const LAYOUT_BUDGET = 4096;
const layoutCost = (key: string, layout: TitleLayout) =>
  Math.max(16, layout.glyphs.length, Math.ceil(key.length / 32));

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
  const probe = document.createElement("h1");
  probe.className = "music-title-probe";
  probe.setAttribute("aria-hidden", "true");
  probe.inert = true;
  callout.append(probe);
  const candidates: Candidate[] = [];
  const cache = new Map<string, TitleLayout>();
  let cachedCost = 0;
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
  let range: Range | undefined;
  let badge = -1, probeWidth = -1, measuredWidth = -1, observedWidth = -1;
  let appliedKey = "";
  let appliedViewport = "";
  let appliedLayout: TitleLayout | undefined;

  const ensureCandidate = (index: number) => {
    let candidate = candidates[index];
    if (candidate) return candidate;
    const element = document.createElement("span");
    element.className = "music-title-candidate";
    const main = document.createElement("span");
    main.className = "music-title-main";
    const translation = document.createElement("span");
    translation.className = "music-title-translation";
    element.append(main, translation);
    probe.append(element);
    candidate = { root: element, main, translation, size: 0 };
    candidates.push(candidate);
    return candidate;
  };

  const stageWidth = (width: number) => {
    if (probeWidth === width) return;
    probeWidth = width;
    probe.style.width = `${width}px`;
  };
  const stageCandidate = (index: number, size: number) => {
    const candidate = ensureCandidate(index);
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

  const fits = (candidate: Candidate, budget: number, lineRatio: number) => {
    if (candidate.root.getBoundingClientRect().height > budget + 1) return false;
    candidate.mainRect = candidate.main.getBoundingClientRect();
    return candidate.mainRect.height <= candidate.size * lineRatio * 2 + 1;
  };

  const snapshot = (
    candidate: Candidate,
    budget: number,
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
    return { size: candidate.size, height: Math.min(y, budget), glyphs };
  };

  const measure = (
    width: number,
    budget: number,
    base: number,
    lineRatio: number,
  ) => {
    stageWidth(width);
    const first = stageCandidate(0, base);
    if (fits(first, budget, lineRatio)) return snapshot(first, budget, false);
    const min = Math.min(base, innerWidth <= 700 ? 18 : 20);
    if (base === min) return snapshot(first, budget, true);

    // Native wraps need not be monotone. Keep both original grids in order,
    // writing a small batch before its first read. Fine probes use separate
    // slots so the winning coarse layout survives as the exact last endpoint.
    const coarseBatch = 2;
    const scan = (high: number, low: number, steps: number, batchSize: number, endpoint?: Candidate) => {
      const offset = endpoint ? 1 + coarseBatch : 1;
      const batch: Candidate[] = [];
      let previous = high, last = first;
      for (let start = 0; start < steps; start += batchSize) {
        batch.length = 0;
        for (let i = 0; i < batchSize && start + i < steps; i++) {
          const size = high - ((high - low) * (start + i + 1)) / steps;
          batch.push(endpoint?.size === size ? endpoint : stageCandidate(offset + i, size));
        }
        for (const candidate of batch) {
          if (candidate === endpoint || fits(candidate, budget, lineRatio))
            return { candidate, previous, found: true };
          previous = candidate.size;
          last = candidate;
        }
      }
      return { candidate: last, previous, found: false };
    };
    const coarse = scan(base, min, 8, coarseBatch);
    if (!coarse.found) return snapshot(coarse.candidate, budget, true);
    const fine = scan(coarse.previous, coarse.candidate.size, 16, 4, coarse.candidate);
    return snapshot(fine.candidate, budget, false);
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
      return;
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
        if (element === title || element === probe) return sum;
        const style = getComputedStyle(element);
        if (style.display === "none") return sum;
        return sum + element.getBoundingClientRect().height +
          Number.parseFloat(style.marginTop) + Number.parseFloat(style.marginBottom);
      }, 0);
      budget = Math.max(28, callout.clientHeight - outside -
        Number.parseFloat(calloutStyle.paddingTop) - Number.parseFloat(calloutStyle.paddingBottom) -
        Number.parseFloat(titleStyle.marginTop) - Number.parseFloat(titleStyle.marginBottom));
    }
    const viewport = JSON.stringify([
      width,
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
      fontsVersion,
    ]);
    hints[badge] = { width, base, budget, viewport };
    const key = JSON.stringify([text, budget, viewport]);
    if (key === appliedKey) return;
    let result = cache.get(key);
    if (result) {
      cache.delete(key);
      cache.set(key, result);
    } else {
      result = measure(width, budget, base, lineRatio);
      const cost = layoutCost(key, result);
      if (cost <= LAYOUT_BUDGET) {
        while (cachedCost + cost > LAYOUT_BUDGET) {
          const [oldKey, old] = cache.entries().next().value!;
          cache.delete(oldKey);
          cachedCost -= layoutCost(oldKey, old);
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
  for (const id of ["selection-artist", "selection-meta"])
    resize.observe(root.querySelector<HTMLElement>(`#${id}`)!);
  const changes = new MutationObserver(schedule);
  changes.observe(root, { attributes: true, attributeFilter: ["data-layout", "data-design", "data-style-text-scale", "data-album-panel"] });
  const fontsChanged = () => {
    fontsVersion++;
    cache.clear();
    cachedCost = 0;
    schedule();
  };
  document.fonts.addEventListener("loadingdone", fontsChanged);
  void document.fonts.ready.then(fontsChanged);
  return {
    flushPending: frame.flush,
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
      for (let i = 1; i < candidates.length; i++) {
        if (candidates[i].root.style.display !== "none") candidates[i].root.style.display = "none";
      }
      const hint = hints[badge];
      if (text && hint && !cache.has(JSON.stringify([text, hint.budget, hint.viewport]))) {
        stageWidth(hint.width);
        stageCandidate(0, hint.base);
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
      frame.remove(layout);
      resize.disconnect();
      changes.disconnect();
      document.fonts.removeEventListener("loadingdone", fontsChanged);
      reels.destroy();
      probe.remove();
      cache.clear();
      title.innerHTML = albumTitleMarkup(text);
    },
  };
}
