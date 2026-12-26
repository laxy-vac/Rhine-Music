import { REEL_DURATION, TitleTrack, writeReelText } from "./music-title-reels.ts";

type Read = () => (() => void) | void;
const frames = new WeakMap<HTMLElement, ReturnType<typeof createFrame>>();

// updateSelection stages the native text and the title probe together. The
// synchronous archive flush and the ordinary RAF must drain the same batch.
export function archiveReelFrame(root: HTMLElement) {
  let frame = frames.get(root);
  if (!frame) frames.set(root, frame = createFrame());
  return frame;
}

function createFrame() {
  const pending = new Set<Read>();
  const beforeReads = new Map<Read, () => void>();
  let frame = 0;
  const flush = () => {
    if (!frame) return;
    cancelAnimationFrame(frame);
    frame = 0;
    const batch = [...pending];
    pending.clear();
    // Wrapped labels need to expose their single-line measurement spans.
    // Stage them together, outside resize delivery and before *any* box read.
    if (beforeReads.size) {
      for (const stage of beforeReads.values()) stage();
      beforeReads.clear();
    }
    const commits = batch.map(read => read());
    TitleTrack.commit(commits);
  };
  return {
    flush,
    schedule(read: Read, stage?: () => void) {
      if (stage) beforeReads.set(read, stage);
      pending.add(read);
      if (!frame) frame = requestAnimationFrame(flush);
    },
    remove(read: Read) {
      beforeReads.delete(read);
      pending.delete(read);
      if (!pending.size && frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    },
  };
}

const segmenter = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : undefined;

/** Iterate lazily: a title clamped to two lines never needs its hidden suffix. */
export function* archiveGraphemes(text: string) {
  // Plain printable ASCII has neither combining characters nor CR/LF pairs.
  if (segmenter && /[^\x20-\x7e]/.test(text)) {
    yield* segmenter.segment(text);
    return;
  }
  let index = 0;
  for (const segment of text) {
    yield { segment, index };
    index += segment.length;
  }
}

type Slot = {
  host: HTMLElement;
  strip: HTMLElement;
  x: TitleTrack;
  roll: TitleTrack;
  faces: string[];
  target: string;
  left: number;
  width?: number;
  height?: number;
};

function makeSlot(visual: HTMLElement, left: number): Slot {
  const host = document.createElement("span");
  host.className = "rn-slot";
  host.dataset.rnWheel = "";
  host.style.cssText = "top:0;height:100%";
  const strip = document.createElement("span");
  strip.className = "rn-reel rn-face";
  // One line box per face, even for a nine-step carry. All rows inherit the
  // same font and line height as the native token; no offscreen digit DOM.
  strip.style.height = "100%";
  host.append(strip);
  visual.append(host);
  const x = TitleTrack.translation(host, v => `translateX(${v}px)`);
  const roll = TitleTrack.translation(strip, v => `translateY(${-100 * v}%)`);
  x.set([left]);
  roll.set([0]);
  return { host, strip, x, roll, faces: [""], target: "", left };
}

function rest(slot: Slot) {
  slot.roll.set([0]);
  slot.faces = [slot.target];
  writeReelText(slot.strip, slot.target);
}

// Direction 0 is a direct text roll. Numbers keep their decimal place as key
// and travel through consecutive digits, including 9 → 0 and reversed wraps.
function turn(slot: Slot, next: string, direction: number, animated: boolean, done?: () => void) {
  slot.target = next;
  if (!animated) {
    rest(slot);
    done?.();
    return;
  }
  const sample = slot.roll.retargetSample();
  const position = Math.max(0, Math.min(slot.faces.length - 1, sample.value[0]));
  const first = Math.floor(position);
  const faces = slot.faces.slice(first, Math.ceil(position) + 1);
  let from = position - first;
  const reverse = direction < 0;
  const edge = reverse ? faces[0] : faces.at(-1)!;
  if (edge !== next) {
    const steps = direction && edge && next
      ? (10 + direction * (Number(next) - Number(edge))) % 10 : 1;
    for (let i = 1; i <= steps; i++) {
      const digit = i === steps ? next : String((Number(edge) + direction * i + 10) % 10);
      if (reverse) { faces.unshift(digit); from++; }
      else faces.push(digit);
    }
  }
  // Reversing within the current pair changes its trajectory, not its ink.
  if (slot.faces.length !== faces.length || faces.some((face, i) => face !== slot.faces[i])) {
    slot.faces = faces;
    writeReelText(slot.strip, faces.map(face => face || "\u00a0").join("\n"));
  }
  const to = reverse ? 0 : faces.length - 1;
  // A reversal keeps the currently visible pair, not the old destination.
  // Bound the initial velocity so the spring cannot run past the strip.
  const sign = Math.sign(to - from);
  sample.value[0] = from;
  sample.velocity[0] = sign * Math.max(0, Math.min(sign * sample.velocity[0], Math.abs(to - from) * 10000 / REEL_DURATION));
  slot.roll.move([to], sample, () => {
    rest(slot);
    done?.();
  });
}

type Glyph = { text: string; x: number; width: number };

/** One selectable native value doubles as the sizing layer. Reuse Rolling
 * Number's bezel, fade and semantic CSS and the title's interruptible spring. */
export function createArchiveReels(host: HTMLElement, numeric: boolean, capacity = numeric ? 256 : 64) {
  const value = document.createElement("span");
  value.className = "rn-value";
  value.style.cssText = "display:block;width:max-content;font-kerning:none;font-variant-ligatures:none";
  const visual = document.createElement("span");
  visual.className = "rn-visual";
  visual.setAttribute("aria-hidden", "true");
  host.classList.add("rn-root");
  const mount = () => host.replaceChildren(value, visual);
  mount();
  const slots = new Map<number, Slot>();
  // Revisit entire measured runs, never isolated advances (digits can be
  // proportional). Permit more short runs within the original 64 × 96 budget.
  const measured = new Map<string, { width: number; height: number; font: string; glyphs: Glyph[] }>();
  let units = 0, range: Range | undefined;
  const invalidate = () => { measured.clear(); units = 0; };
  const measure = (text: string, box: DOMRect, style: CSSStyleDeclaration) => {
    const cacheable = text.length <= 96 && document.fonts.status !== "loading";
    const cached = cacheable && measured.get(text);
    // Equal total widths need not mean equal individual advances.
    const font = cacheable ? [style.fontFamily, style.fontWeight, style.fontSize, style.fontStyle,
      style.fontStretch, style.fontFeatureSettings, style.fontVariationSettings, style.fontVariantNumeric,
      style.letterSpacing, style.wordSpacing, style.textTransform].join("\u001f") : "";
    if (cached && cached.width === box.width && cached.height === box.height && cached.font === font)
      return cached.glyphs;
    // A DOM Range stays live across edits. Retarget one per host rather than
    // leaving a succession of live ranges for the document to update until GC.
    range ??= document.createRange();
    const node = value.firstChild!;
    const glyphs: Glyph[] = [];
    for (const { segment, index } of archiveGraphemes(text)) {
      range.setStart(node, index);
      range.setEnd(node, index + segment.length);
      const rect = range.getBoundingClientRect();
      glyphs.push({ text: segment, x: rect.left - box.left, width: rect.width });
    }
    if (numeric) glyphs.reverse();
    if (cacheable) {
      if (!cached) {
        while (measured.size && (measured.size >= capacity || units + text.length > 64 * 96)) {
          const oldest = measured.keys().next().value!;
          measured.delete(oldest);
          units -= oldest.length;
        }
        units += text.length;
      }
      measured.set(text, { width: box.width, height: box.height, font, glyphs });
    }
    return glyphs;
  };
  let origin = 0;
  // A wrapped neighbor retires the visible wheels, not every previously
  // measured run. The next read still checks its live box and full font key.
  const clearInk = () => {
    if (!slots.size) return;
    for (const slot of slots.values()) {
      slot.x.cancel();
      slot.roll.cancel();
    }
    slots.clear();
    visual.replaceChildren();
    value.style.color = "";
    delete host.dataset.rnReady;
  };
  const clear = () => { invalidate(); clearInk(); };
  return {
    value, clear, clearInk, mount, invalidate,
    read(text: string, box: DOMRect, direction: number) {
      // Like Rolling Number, leave bidirectional/shaped runs intact.
      if (!text || !box.height || /[\r\n\u0590-\u08ff\u200e\u200f\u202a-\u202e\u2066-\u2069\ufb1d-\ufeff]/u.test(text) ||
          typeof host.animate !== "function") return clear;
      const style = getComputedStyle(host);
      if (style.direction === "rtl") return clear;
      const glyphs = measure(text, box, style);
      return (animate: boolean) => {
        const animated = animate && slots.size > 0;
        const dx = origin - box.left;
        origin = box.left;
        if (!slots.size) {
          value.style.color = "transparent";
          host.dataset.rnReady = "";
        }
        glyphs.forEach((glyph, key) => {
          let slot = slots.get(key);
          if (!slot) {
            slot = makeSlot(visual, glyph.x);
            slots.set(key, slot);
          } else if (slot.left !== glyph.x || dx) {
            if (animated) {
              const from = slot.x.retargetSample();
              if (dx) from.value[0] += dx;
              slot.x.move([glyph.x], from);
            } else slot.x.set([glyph.x]);
            slot.left = glyph.x;
          }
          if (slot.width !== glyph.width) {
            slot.width = glyph.width;
            slot.host.style.width = `${glyph.width}px`;
          }
          if (slot.height !== box.height) {
            slot.height = box.height;
            slot.strip.style.lineHeight = `${box.height}px`;
          }
          if (slot.target !== glyph.text) turn(slot, glyph.text, direction, animated);
        });
        for (const [key, slot] of slots) {
          if (key < glyphs.length || !slot.target) continue;
          turn(slot, "", direction, animated, () => {
            slot.x.cancel();
            slot.host.remove();
            slots.delete(key);
          });
        }
      };
    },
    finish() {
      for (const [key, slot] of slots) {
        slot.x.finish();
        if (slot.faces.length > 1) rest(slot);
        if (!slot.target) { slot.host.remove(); slots.delete(key); }
      }
    },
  };
}
