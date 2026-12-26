export type TitleGlyph = {
  key: string;
  text: string;
  kind: "main" | "translation";
  x: number;
  y: number;
  width: number;
  height: number;
  font: string;
  letterSpacing: string;
};

export const REEL_DURATION = 460;
// Replacing the only child detaches its layout object and wakes every
// child-list observer on the stage. Keep the Text node for ordinary updates;
// retain native empty-element semantics when a face is retired.
export function writeReelText(host: HTMLElement, text: string) {
  const node = host.firstChild;
  if (text && node?.nodeType === 3 && !node.nextSibling) {
    if (node.nodeValue !== text) node.nodeValue = text;
  } else if (host.textContent !== text) host.textContent = text;
}

const DURATION = REEL_DURATION;
const STEPS = 48;
const linearEasing = typeof CSS !== "undefined" && CSS.supports("animation-timing-function", "linear(0, 1)");
// Divide at()'s displacement by the travel distance. A one-axis translation
// can retain the exact 48 segments (including inherited velocity) without
// parsing 49 transform keyframes. Several reels often share an interruption.
const springPoints = Array.from({ length: STEPS + 1 }, (_, i) => {
  const t = i / STEPS, decay = i === STEPS ? 0 : Math.exp(-10 * t);
  return { rest: 1 - (1 + 10 * t) * decay, carry: t * decay };
});
const easings = new Map<number, string>();
function springEasing(slope: number) {
  let easing = easings.get(slope);
  if (!easing) {
    easing = `linear(${springPoints.map(({ rest, carry }) => rest + slope * carry).join(",")})`;
    if (easings.size === 32) easings.delete(easings.keys().next().value!);
    easings.set(slope, easing);
  }
  return easing;
}
const REST_EASING = linearEasing ? springEasing(0) : undefined;
// A few independent changes are cheap to composite. Whole lines can replace
// dozens of effects in a single display frame, long before any have finished.
const SHARED_TRACKS = 24;
const IDLE_SLOTS = 64;
const SCRAMBLE_DURATION = 440;
const SCRAMBLE_GLYPHS = "#%&/\\|=+<>01_-";
type Sample = { value: number[]; velocity: number[] };

/** The archive's direct reel uses the same critically damped 460 ms curve. */
export class TitleTrack {
  private static batch?: { now: number; pending: Set<TitleTrack> };
  private static readonly playing = new Set<TitleTrack>();
  private static frame?: number;

  /** Collect only actual movements after the shared geometry read. Once a
   * dense run starts, keep using the same clock through its last retarget. */
  static commit(commits: readonly (void | (() => void))[]) {
    const now = document.timeline?.currentTime;
    if (typeof now !== "number" || this.batch) {
      for (const commit of commits) commit?.();
      return;
    }
    const pending = new Set<TitleTrack>();
    const continuing = this.playing.size > 0;
    this.batch = { now, pending };
    try {
      for (const commit of commits) commit?.();
    } finally {
      this.batch = undefined;
      if (continuing || pending.size >= SHARED_TRACKS) {
        for (const track of pending) {
          track.started = now;
          track.write(track.start);
          this.playing.add(track);
        }
        // The surrounding scene callback requests its next frame on return.
        // Register after that so its reads precede our writes. The starting
        // pose above is already visible on this frame, not one frame later.
        if (this.frame === undefined && this.playing.size) queueMicrotask(this.requestFrame);
      } else {
        for (const track of pending) track.playNative();
      }
    }
  }

  private static readonly requestFrame = () => {
    if (TitleTrack.playing.size && TitleTrack.frame === undefined)
      TitleTrack.frame = requestAnimationFrame(TitleTrack.tick);
  };
  private static readonly tick = (timestamp: number) => {
    TitleTrack.frame = undefined;
    const current = document.timeline.currentTime;
    const now = typeof current === "number" ? current : timestamp;
    for (const track of TitleTrack.playing) track.draw(now);
    TitleTrack.requestFrame();
  };

  private animation?: Animation;
  private started?: number;
  private completed?: () => void;
  private readonly scratch: Sample = { value: [], velocity: [] };
  private written?: string;
  private readonly start: number[] = [];
  private readonly velocity: number[] = [];
  private target: number[] = [];
  private readonly element: HTMLElement;
  private readonly property: "transform" | "height" | "clip-path";
  private readonly format: (value: number[]) => string;
  private translates = false;

  static translation(element: HTMLElement, format: (position: number, y?: number) => string) {
    const track = new TitleTrack(element, "transform", ([position, y]) => format(position, y));
    track.translates = true;
    return track;
  }

  constructor(
    element: HTMLElement,
    property: "transform" | "height" | "clip-path",
    format: (value: number[]) => string,
  ) {
    this.element = element;
    this.property = property;
    this.format = format;
  }

  /** Borrow only until the next evaluation on this track. move() copies the
   * interrupted position and velocity before the next paint can reuse them. */
  retargetSample() {
    return this.sample(this.scratch);
  }

  sample(out: Sample = { value: [], velocity: [] }): Sample {
    // A newly retargeted viewport may be sampled again while constructing its
    // strip in this same batch. As with WAAPI its local time is still zero.
    if (TitleTrack.batch?.pending.has(this)) return this.at(0, out);
    if (this.started !== undefined) {
      const now = TitleTrack.batch?.now ?? this.element.ownerDocument.timeline.currentTime;
      return this.at(typeof now === "number" ? (now - this.started) / DURATION : 0, out);
    }
    if (!this.animation) return this.at(1, out);
    const time = this.animation.currentTime;
    return this.at(typeof time === "number" ? time / DURATION : 0, out);
  }

  private at(progress: number, out = this.scratch): Sample {
    const { value, velocity } = out;
    const axes = this.target.length;
    if (value.length !== axes) value.length = velocity.length = axes;
    if (progress >= 1) {
      for (let i = 0; i < axes; i++) { value[i] = this.target[i]; velocity[i] = 0; }
      return out;
    }
    const t = Math.max(0, progress);
    const decay = Math.exp(-10 * t);
    const seconds = DURATION / 1000;
    for (let index = 0; index < axes; index++) {
      const target = this.target[index];
      const delta = this.start[index] - target;
      const advance = this.velocity[index] * seconds + 10 * delta;
      value[index] = target + (delta + advance * t) * decay;
      velocity[index] = ((advance - 10 * (delta + advance * t)) * decay) / seconds;
    }
    return out;
  }

  private write(value: number[]) {
    const text = this.format(value);
    if (text !== this.written) {
      this.element.style.setProperty(this.property, text);
      this.written = text;
    }
  }

  private draw(now: number) {
    const elapsed = now - this.started!;
    if (elapsed <= 0) return;
    if (elapsed >= DURATION) {
      this.end();
      return;
    }
    // Native display is linear between 49 spring samples, NOT the continuous
    // function used by sample() for interruption. Interpolate the same two
    // basis coefficients for every axis (including simultaneous X/Y motion).
    const step = elapsed / DURATION * STEPS;
    const i = Math.min(STEPS - 1, Math.floor(step)), fraction = step - i;
    const a = springPoints[i], b = springPoints[i + 1];
    const rest = a.rest + (b.rest - a.rest) * fraction;
    const carry = (a.carry + (b.carry - a.carry) * fraction) * (DURATION / 1000);
    for (let axis = 0; axis < this.target.length; axis++) {
      const start = this.start[axis];
      this.scratch.value[axis] = start + (this.target[axis] - start) * rest + this.velocity[axis] * carry;
    }
    this.write(this.scratch.value);
  }

  set(value: number[]) {
    this.stop();
    this.target = value;
    if (value.length) this.write(value);
  }

  move(target: number[], from = this.retargetSample(), completed?: () => void) {
    this.stop();
    const origin = from.value.length ? from.value : target;
    if (this.start.length !== target.length) this.start.length = this.velocity.length = target.length;
    let settled = true;
    for (let i = 0; i < target.length; i++) {
      this.start[i] = origin[i];
      const distance = Math.abs(origin[i] - target[i]);
      const limit = (Math.max(distance, 1) * 12) / (DURATION / 1000);
      this.velocity[i] = Math.max(-limit, Math.min(limit, from.velocity[i] || 0));
      settled &&= distance < 0.001 && Math.abs(this.velocity[i]) < 0.001;
    }
    this.target = target;
    if (settled) {
      this.write(target);
      completed?.();
      return;
    }
    this.completed = completed;
    if (TitleTrack.batch) TitleTrack.batch.pending.add(this);
    else this.playNative();
  }

  private playNative() {
    const target = this.target;
    this.write(target);
    let easing = this.velocity.every((speed) => speed === 0) && REST_EASING;
    // Changes in proportional advances often move an entire title row along
    // X. A line change or residual Y velocity still needs both sampled axes.
    if (!easing && linearEasing && this.translates && (target.length === 1 ||
        (target.length === 2 && target[1] === this.start[1] && this.velocity[1] === 0))) {
      const travel = target[0] - this.start[0];
      // Coincident endpoints with velocity still need the full excursion.
      if (Math.abs(travel) >= 0.001) easing = springEasing(this.velocity[0] * (DURATION / 1000) / travel);
    }
    const frames = easing
      ? [this.start, target].map(value => ({ [this.property]: this.format(value) }))
      : Array.from({ length: STEPS + 1 }, (_, index) => ({
          [this.property]: this.format(this.at(index / STEPS).value),
        }));
    const animation = this.element.animate(frames, {
      duration: DURATION,
      easing: easing || "linear",
    });
    this.animation = animation;
    // Give all glyphs a common timeline origin, including a newly added line.
    const now = this.element.ownerDocument.timeline.currentTime;
    if (typeof now === "number") animation.startTime = now;
    animation.onfinish = () => {
      if (this.animation !== animation) return;
      this.end();
    };
  }

  private end() {
    const completed = this.completed;
    this.finish();
    completed?.();
  }
  finish() {
    this.set(this.target);
  }
  cancel() {
    this.finish();
  }
  private stop() {
    this.completed = undefined;
    TitleTrack.batch?.pending.delete(this);
    if (this.started !== undefined) {
      this.started = undefined;
      TitleTrack.playing.delete(this);
      if (!TitleTrack.playing.size && TitleTrack.frame !== undefined) {
        cancelAnimationFrame(TitleTrack.frame);
        TitleTrack.frame = undefined;
      }
    }
    if (this.animation) {
      this.animation.onfinish = null;
      this.animation.cancel();
      this.animation = undefined;
    }
  }
}

type Face = {
  text: string;
  font: string;
  letterSpacing: string;
  height: number;
  width: number;
};
type Slot = {
  host: HTMLSpanElement;
  reel: HTMLSpanElement;
  faces: HTMLSpanElement[];
  faceStyles: { font?: string; spacing?: string; height?: number; y?: number }[];
  values: Face[];
  offsets: number[];
  roll: TitleTrack;
  viewport: TitleTrack;
  position: TitleTrack;
  glyph: TitleGlyph;
  active: boolean;
  width?: number;
  height?: number;
};
type ScrambleEntry = { slot: Slot; glyph: TitleGlyph };
type ScrambleState = {
  target: string;
  startedAt: number;
  seed: number;
  entries: ScrambleEntry[];
  generation: number;
};
const blankFace: Face = {
  text: "",
  font: "",
  letterSpacing: "",
  height: 0,
  width: 0,
};

/** A bounded pool of actual character reels, with no glyph DOM measurements. */
export function createTitleReels(visual: HTMLElement, spacer: HTMLElement) {
  const slots = new Map<string, Slot>();
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const height = new TitleTrack(
    spacer,
    "height",
    ([value]) => `${value || 0}px`,
  );
  let heightTarget = 0;
  let cleanup: ReturnType<typeof setTimeout> | undefined;
  let scrambleFrame = 0;
  let scrambleGeneration = 0;
  let scramble: ScrambleState | undefined;
  let renderedText: string | undefined;
  let resizePending = false;
  let resizeClearFrame = 0;
  let resizeClearFrame2 = 0;

  const cancelScramble = () => {
    if (scrambleFrame) cancelAnimationFrame(scrambleFrame);
    scrambleFrame = 0;
    scramble = undefined;
    scrambleGeneration++;
  };

  const sizeSlot = (slot: Slot) => {
    let { width, height } = slot.glyph;
    for (const value of slot.values) {
      width = Math.max(width, value.width);
      height = Math.max(height, value.height);
    }
    if (slot.height !== height) slot.host.style.height = `${height}px`;
    if (slot.width !== width) slot.host.style.width = `${width + 0.3}px`;
    slot.width = width;
    slot.height = height;
  };
  const writeFaces = (slot: Slot, values: Face[]) => {
    // Usually the visible pair plus one target. A simultaneous font-size change
    // can expose a third smaller face; retain it instead of discarding pixels.
    while (slot.faces.length < values.length) {
      const face = document.createElement("span");
      face.className = "music-title-face";
      slot.faces.push(face);
      slot.faceStyles.push({});
      slot.reel.append(face);
    }
    slot.values = values.map((value) =>
      value.height ? value : { ...value, height: slot.glyph.height },
    );
    slot.offsets = [];
    let y = 0;
    slot.values.forEach((value, index) => {
      slot.offsets.push(y);
      const face = slot.faces[index];
      writeReelText(face, value.text);
      // A retired face loses its ink, not its CSS. Cache the applied values
      // on the pooled face, including the inherited font of a blank row.
      const old = slot.faceStyles[index];
      const font = value.font || slot.glyph.font;
      const spacing = value.letterSpacing || slot.glyph.letterSpacing;
      if (old.font !== font) face.style.font = font;
      if (old.spacing !== spacing) face.style.letterSpacing = spacing;
      // Setting the font shorthand also resets line-height.
      if (old.height !== value.height || old.font !== font) face.style.lineHeight = `${value.height}px`;
      if (old.height !== value.height) face.style.height = `${value.height}px`;
      if (old.y !== y) face.style.transform = `translateY(${y}px)`;
      old.font = font;
      old.spacing = spacing;
      old.height = value.height;
      old.y = y;
      y += value.height;
    });
    for (let index = values.length; index < slot.faces.length; index++)
      if (slot.faces[index].firstChild) slot.faces[index].textContent = "";
    sizeSlot(slot);
  };

  const create = (glyph: TitleGlyph) => {
    const host = document.createElement("span");
    host.className = `music-title-slot music-title-slot-${glyph.kind}`;
    const reel = document.createElement("span");
    reel.className = "music-title-wheel";
    host.append(reel);
    visual.append(host);
    const slot: Slot = {
      host,
      reel,
      faces: [],
      faceStyles: [],
      values: [{ ...blankFace, height: glyph.height }],
      offsets: [0],
      glyph,
      active: false,
      roll: TitleTrack.translation(reel, value => `translateY(${-(value || 0)}px)`),
      viewport: new TitleTrack(
        host,
        "clip-path",
        ([value]) => `inset(0 0 calc(100% - ${value || 0}px) 0)`,
      ),
      // Both axes are in the panel plane. A 3D transform promotes every
      // masked character to its own compositor surface during a fast scroll.
      position: TitleTrack.translation(host, (x, y) => `translate(${x || 0}px, ${y || 0}px)`),
    };
    slot.roll.set([0]);
    slot.viewport.set([glyph.height]);
    slot.position.set([glyph.x, glyph.y]);
    slots.set(glyph.key, slot);
    return slot;
  };

  const show = (slot: Slot, glyph: TitleGlyph) => {
    // Reversing a selection during its exit reuses a still-visible slot.
    if (slot.host.hidden) {
      slot.host.hidden = false;
      slot.host.style.visibility = "";
    }
    if (!slot.faces.length || slot.glyph.font !== glyph.font)
      slot.host.style.fontSize = glyph.font.match(/([\d.]+)px/)?.[0] || "inherit";
    slot.glyph = glyph;
  };

  const rollTo = (slot: Slot, face: Face, animated: boolean) => {
    if (!animated) {
      writeFaces(slot, [face]);
      slot.roll.set([0]);
      return;
    }
    const sample = slot.roll.retargetSample();
    const position = Math.max(0, sample.value[0] || 0);
    let first = 0;
    while (
      first + 1 < slot.offsets.length &&
      slot.offsets[first + 1] <= position
    )
      first++;
    const offset = Math.max(0, position - slot.offsets[first]);
    // Keep only faces intersecting the current viewport, then the newest target.
    // DOM depends on the viewport/face-height ratio, never on input history.
    const values = [slot.values[first] || blankFace];
    const viewport = slot.viewport.retargetSample().value[0] || slot.glyph.height;
    for (let index = first + 1; index < slot.values.length; index++) {
      if (slot.offsets[index] >= position + viewport - 0.001) break;
      values.push(slot.values[index]);
    }
    if (
      values.at(-1)?.text !== face.text ||
      values.at(-1)?.font !== face.font ||
      values.at(-1)?.letterSpacing !== face.letterSpacing ||
      values.at(-1)?.height !== face.height
    )
      values.push(face);
    writeFaces(slot, values);
    const target = slot.offsets.at(-1)!;
    const from = Math.min(offset, target);
    sample.value[0] = from;
    sample.velocity[0] = Math.max(0, Math.min(sample.velocity[0] || 0, ((target - from) * 10000) / DURATION));
    slot.roll.move(
      [target], sample,
      () => {
        // Remove this reel's retired ink as soon as it finishes. Other reels
        // may still be moving, or later input may postpone the pool cleanup.
        // Capture the target: render() has not yet set active on a sync finish.
        writeFaces(slot, [face]);
        slot.roll.set([0]);
      },
    );
  };

  const applyScrambleFrame = (state: ScrambleState, now: number) => {
    if (state.generation !== scrambleGeneration || scramble !== state) return;
    scrambleFrame = 0;
    const progress = Math.min(
      1,
      Math.max(0, (now - state.startedAt) / SCRAMBLE_DURATION),
    );
    if (progress >= 1) {
      state.entries.forEach(({ slot, glyph }) => {
        const face = slot.faces[0];
        if (face) writeReelText(face, glyph.text);
      });
      settle();
      return;
    }

    // Match Audio Archive's Scramble(): resolve the eased prefix from left to
    // right and refresh the remaining terminal glyphs in 50 ms time slices.
    const resolved = Math.floor(
      (1 - Math.pow(2, -10 * progress)) * state.entries.length,
    );
    let random = state.seed + Math.floor(now / 50);
    state.entries.forEach(({ slot, glyph }, index) => {
      const face = slot.faces[0];
      if (!face) return;
      if (index < resolved || glyph.text === " ") {
        writeReelText(face, glyph.text);
        return;
      }
      random = (random * 1103515245 + 12345) & 0x7fffffff;
      const character = SCRAMBLE_GLYPHS[random % SCRAMBLE_GLYPHS.length];
      writeReelText(face, character);
    });
    scrambleFrame = requestAnimationFrame((timestamp) =>
      applyScrambleFrame(state, timestamp),
    );
  };

  const renderScramble = (
    glyphs: TitleGlyph[],
    nextHeight: number,
    animated: boolean,
    targetText: string,
    textChanged: boolean,
  ) => {
    const continueScramble =
      animated && scramble?.target === targetText;
    if (!continueScramble) {
      clearTimeout(cleanup);
      cleanup = undefined;
      cancelScramble();
    }

    const entries: ScrambleEntry[] = [];
    const active = new Set(glyphs.map((glyph) => glyph.key));
    glyphs.forEach((glyph) => {
      const slot = slots.get(glyph.key) || create(glyph);
      const currentText = continueScramble
        ? slot.faces[0]?.textContent ?? glyph.text
        : glyph.text;
      show(slot, glyph);
      slot.active = true;
      slot.position.set([glyph.x, glyph.y]);
      slot.viewport.set([glyph.height]);
      slot.roll.set([0]);
      writeFaces(slot, [{ ...glyph, text: currentText, width: glyph.width }]);
      entries.push({ slot, glyph });
    });
    slots.forEach((slot, key) => {
      if (!slot.active || active.has(key)) return;
      slot.active = false;
      slot.roll.set([0]);
      writeFaces(slot, [blankFace]);
      slot.host.style.visibility = "hidden";
      slot.host.hidden = true;
    });

    if (heightTarget !== nextHeight) {
      heightTarget = nextHeight;
      height.set([nextHeight]);
    }

    if (continueScramble) {
      scramble!.entries = entries;
      return;
    }

    if (animated && textChanged && entries.length) {
      const startedAt = performance.now();
      const state: ScrambleState = {
        target: targetText,
        startedAt,
        seed: targetText.length * 31 + 7,
        entries,
        generation: scrambleGeneration,
      };
      scramble = state;
      cleanup = setTimeout(settle, SCRAMBLE_DURATION + 40);
      applyScrambleFrame(state, startedAt);
    } else settle();
  };

  const settle = () => {
    clearTimeout(cleanup);
    cleanup = undefined;
    cancelScramble();
    const idle: string[] = [];
    slots.forEach((slot, key) => {
      slot.roll.finish();
      slot.position.finish();
      slot.viewport.finish();
      const face = slot.active ? slot.glyph : blankFace;
      if (slot.values.length !== 1 || slot.faces[0]?.textContent !== face.text || slot.values[0].width !== face.width)
        writeFaces(slot, [face]);
      slot.roll.set([0]);
      if (!slot.active) {
        if (!slot.host.hidden) {
          slot.host.style.visibility = "hidden";
          slot.host.hidden = true;
        }
        idle.push(key);
      }
    });
    height.finish();
    // Short/long title changes reuse their slots; extreme libraries cannot
    // retain an unbounded history of unused subtitle glyphs.
    for (const key of idle.slice(0, Math.max(0, idle.length - IDLE_SLOTS))) {
      slots.get(key)!.host.remove();
      slots.delete(key);
    }
  };
  const onReduced = () => {
    if (!reduced.matches) return;
    clearTimeout(cleanup);
    settle();
  };
  const onResize = () => {
    if (!scramble) return;
    resizePending = true;
    if (resizeClearFrame) cancelAnimationFrame(resizeClearFrame);
    if (resizeClearFrame2) cancelAnimationFrame(resizeClearFrame2);
    resizeClearFrame = requestAnimationFrame(() => {
      resizeClearFrame = 0;
      resizeClearFrame2 = requestAnimationFrame(() => {
        resizeClearFrame2 = 0;
        resizePending = false;
      });
    });
    settle();
  };
  reduced.addEventListener("change", onReduced);
  window.addEventListener("resize", onResize);

  return {
    get moving() {
      return cleanup !== undefined;
    },
    render(
      glyphs: TitleGlyph[],
      nextHeight: number,
      animated: boolean,
      transition: "roll" | "scramble" = "roll",
    ) {
      animated = animated && !reduced.matches && !document.hidden;
      const targetText = glyphs.map((glyph) => glyph.text).join("");
      const textChanged = renderedText !== targetText;
      renderedText = targetText;
      const resized = resizePending;
      resizePending = false;
      if (transition === "scramble" && resized) animated = false;
      if (transition === "scramble") {
        renderScramble(glyphs, nextHeight, animated, targetText, textChanged);
        return;
      }

      clearTimeout(cleanup);
      cleanup = undefined;
      if (scramble) settle();
      const active = new Set(glyphs.map((glyph) => glyph.key));
      glyphs.forEach((glyph) => {
        const slot = slots.get(glyph.key) || create(glyph);
        const old = slot.glyph;
        const changed =
          !slot.active ||
          old.text !== glyph.text ||
          old.font !== glyph.font ||
          old.letterSpacing !== glyph.letterSpacing ||
          old.height !== glyph.height;
        show(slot, glyph);
        if (!changed && old.width !== glyph.width) sizeSlot(slot);
        if (old.x !== glyph.x || old.y !== glyph.y) {
          if (animated) slot.position.move([glyph.x, glyph.y]);
          else slot.position.set([glyph.x, glyph.y]);
        }
        if (old.height !== glyph.height) {
          if (animated) slot.viewport.move([glyph.height]);
          else slot.viewport.set([glyph.height]);
        }
        if (changed) rollTo(slot, glyph, animated);
        else if (!animated) slot.roll.finish();
        slot.active = true;
      });
      slots.forEach((slot, key) => {
        if (!slot.active || active.has(key)) return;
        slot.active = false;
        rollTo(slot, blankFace, animated);
      });
      if (heightTarget !== nextHeight) {
        heightTarget = nextHeight;
        if (animated) height.move([nextHeight]);
        else height.set([nextHeight]);
      }
      if (animated) cleanup = setTimeout(settle, DURATION + 40);
      else settle();
    },
    finish() {
      if (cleanup !== undefined || scramble) settle();
    },
    destroy() {
      clearTimeout(cleanup);
      cleanup = undefined;
      cancelScramble();
      if (resizeClearFrame) cancelAnimationFrame(resizeClearFrame);
      if (resizeClearFrame2) cancelAnimationFrame(resizeClearFrame2);
      reduced.removeEventListener("change", onReduced);
      window.removeEventListener("resize", onResize);
      height.cancel();
      slots.forEach((slot) => {
        slot.roll.cancel();
        slot.position.cancel();
        slot.viewport.cancel();
      });
      slots.clear();
      visual.replaceChildren();
    },
  };
}
