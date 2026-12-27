import { trUi } from "./i18n";
import { nearestOccurrence, wrap, type ArchiveNavigation } from "./archive-loop";
import { getMusicRulerItems, type MusicRulerItems } from "./music-catalog-shelves";

type Spring = { value: number; velocity: number };
type RulerSlot = {
  button: HTMLButtonElement;
  mark: HTMLSpanElement;
  ordinal: number;
  x: number;
  offset: Spring;
  presence: Spring;
  height: Spring;
  opacity: Spring;
  revealAt: number;
  rippleAt: number;
  pointer: boolean;
  focused: boolean;
  shown?: boolean;
  markHeight?: number;
  markOpacity?: number;
  alpha?: number;
  position?: number;
  positionText?: string;
  current?: boolean;
  label?: { index: number; title: string; prefix: string | null; step: number };
};

const CAPACITY = 12;
const OVERSCAN = 2;
const POOL_SIZE = CAPACITY + OVERSCAN * 2;
const anchor = (capacity: number) => Math.floor((capacity - 1) / 2);
const RIPPLE_DURATION = 560;
const FREQUENCY = 18;

/** Keep the first and last real entries visible at the ends of a finite shelf.
 * In MATRIX the cursor instead stays anchored over unbounded occurrences. */
export function rulerWindowStart(row: number, length: number, loop: boolean, capacity = CAPACITY) {
  if (length <= capacity) return 0;
  const start = row - anchor(capacity);
  return loop ? start : Math.max(0, Math.min(start, length - capacity));
}

function spring(value: number): Spring {
  return { value, velocity: 0 };
}

/** Exact critically damped integration keeps reversals continuous. */
function approach(state: Spring, target: number, seconds: number, instant: boolean, decay: number) {
  if (state.value === target && state.velocity === 0) return false;
  if (instant || (Math.abs(state.value - target) < 0.001 && Math.abs(state.velocity) < 0.01)) {
    state.value = target;
    state.velocity = 0;
    return false;
  }
  // update() publishes the new targets synchronously; only animate() advances
  // time. Don't round-trip a moving spring through a zero-duration integration.
  if (!seconds) return true;
  const delta = state.value - target;
  const advance = (state.velocity + FREQUENCY * delta) * seconds;
  state.value = target + (delta + advance) * decay;
  state.velocity = (state.velocity - FREQUENCY * advance) * decay;
  return true;
}

/** A bounded, reusable ruler; the selected tick itself grows, with no overlay. */
export function setupMusicRuler(host: HTMLElement) {
  const events = new AbortController();
  const reducedQuery = matchMedia("(prefers-reduced-motion: reduce)");
  let items = getMusicRulerItems();
  let looping = false;
  let selectedIndex = -1;
  let selectedOrdinal = 0;
  let populated = false;
  let reduced = false;
  let disposed = false;
  let frame = 0;
  let lastFrame = 0;
  let tickWidth = 3;
  let capacity = CAPACITY;
  let gap = 8;
  let restHeight = 10;
  let fullHeight = 30;
  let hoverHeight = 22;
  let step = tickWidth + gap;
  const scroll = spring(0);
  const width = spring(0);
  let scrollTarget = 0;
  let renderedWidth: number | undefined;
  let coveredStart: number | undefined;

  host.classList.add("music-ruler");
  host.setAttribute("role", "group");
  host.setAttribute("aria-label", trUi("选择专辑"));

  const slots: RulerSlot[] = Array.from({ length: POOL_SIZE }, (_, ordinal) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "music-ruler-slot";
    button.disabled = true;
    button.tabIndex = -1;
    button.dataset.visible = "false";
    button.setAttribute("aria-hidden", "true");
    const mark = document.createElement("span");
    mark.className = "music-ruler-mark";
    mark.setAttribute("aria-hidden", "true");
    button.appendChild(mark);
    const slot: RulerSlot = {
      button, mark, ordinal, x: ordinal * step,
      offset: spring(0), presence: spring(0), height: spring(restHeight),
      opacity: spring(0.28), revealAt: 0, rippleAt: -Infinity,
      pointer: false, focused: false,
    };
    for (const [name, field, value] of [
      ["pointerenter", "pointer", true], ["pointerleave", "pointer", false],
      ["focus", "focused", true], ["blur", "focused", false],
    ] as const) {
      button.addEventListener(name, () => {
        slot[field] = value;
        schedule();
      }, { signal: events.signal });
    }
    return slot;
  });
  host.replaceChildren(...slots.map((slot) => slot.button));

  const overflowing = () => items.length > capacity;
  const instantMotion = () => reduced || reducedQuery.matches;
  const visibleCount = () => Math.min(capacity, items.length);
  const targetWidth = () => Math.max(0, visibleCount() * step - gap);
  const validOrdinal = (ordinal: number) => items.length > 0 &&
    ((looping && overflowing()) || (ordinal >= 0 && ordinal < items.length));
  const itemAt = (ordinal: number) => validOrdinal(ordinal) ? items.at(wrap(ordinal, items.length)) : undefined;

  function measure() {
    const css = getComputedStyle(host);
    const read = (name: string, fallback: number) => Number.parseFloat(css.getPropertyValue(name)) || fallback;
    const oldStep = step;
    const nextCapacity = Math.min(CAPACITY, Math.max(3, Math.trunc(read("--tick-count", CAPACITY))));
    tickWidth = read("--tick-width", 3);
    gap = read("--tick-gap", 8);
    restHeight = read("--tick-rest", 10);
    fullHeight = read("--tick-height", 30);
    hoverHeight = read("--tick-hover", 22);
    step = tickWidth + gap;
    if (nextCapacity !== capacity) {
      capacity = nextCapacity;
      if (populated && items.length) {
        // A compact sight can become a full, non-wrapping ruler at a resize.
        // Keep the real selection and keyboard target, not an old loop copy.
        const focused = slots.find(slot => slot.button === document.activeElement);
        const focusRow = focused && wrap(focused.ordinal, items.length);
        selectedOrdinal = wrap(selectedOrdinal, items.length);
        const now = performance.now();
        regroup(now, true);
        if (focused) {
          // Swapping the assignment before render avoids even temporarily
          // disabling the focused button. Chromium otherwise blurs it on resize.
          const target = slots.find(slot => slot.ordinal >= scrollTarget && slot.ordinal < scrollTarget + visibleCount()
            && wrap(slot.ordinal, items.length) === focusRow) ?? slots.find(slot => slot.ordinal === selectedOrdinal);
          if (target && target !== focused) [focused.ordinal, target.ordinal] = [target.ordinal, focused.ordinal];
        }
        render(now, 0, true, true);
        return true;
      }
    }
    if (step !== oldStep) {
      const ratio = step / oldStep;
      width.value *= ratio;
      width.velocity *= ratio;
      slots.forEach((slot) => {
        slot.x *= ratio;
        slot.offset.value *= ratio;
        slot.offset.velocity *= ratio;
      });
    }
  }

  function labelSlot(slot: RulerSlot, prefix: string | null) {
    const item = itemAt(slot.ordinal);
    const active = Boolean(item) && slot.ordinal === selectedOrdinal;
    if (slot.current !== active) {
      slot.current = active;
      slot.button.classList.toggle("active", active);
      slot.button.setAttribute("aria-current", String(active));
      slot.button.setAttribute("aria-pressed", String(active));
    }
    const previous = slot.label;
    if (item) {
      // The group key need not change when an editor updates a track title.
      // Compare the actual item and the localized prefix, not just its ordinal.
      if (previous?.index !== item.index) slot.button.dataset.select = String(item.index);
      if (previous?.title !== item.title) slot.button.title = item.title;
      if (previous?.title !== item.title || previous.prefix !== prefix)
        slot.button.setAttribute("aria-label", `${prefix} ${item.title}`);
      // Preserve the particular visible occurrence when a loop edge is clicked.
      const step = slot.ordinal - selectedOrdinal;
      if (previous?.step !== step) slot.button.dataset.rulerStep = String(step);
      if (previous) {
        previous.index = item.index;
        previous.title = item.title;
        previous.prefix = prefix;
        previous.step = step;
      } else slot.label = { index: item.index, title: item.title, prefix, step };
    } else if (previous) {
      slot.label = undefined;
      delete slot.button.dataset.select;
      delete slot.button.dataset.rulerStep;
      slot.button.removeAttribute("aria-label");
      slot.button.removeAttribute("title");
    }
  }

  const present = new Uint8Array(POOL_SIZE);
  const free: RulerSlot[] = [];

  // Only offscreen slots are recycled. Crossing an album/category boundary
  // never replaces the visible window or resets its fractional scroll position.
  function recycle(relabelAll: boolean) {
    if (!overflowing()) return;
    const start = Math.floor(scroll.value) - OVERSCAN;
    if (start === coveredStart) return;
    const end = start + POOL_SIZE;
    present.fill(0);
    let count = 0, next = 0;
    for (const slot of slots) {
      if (slot.ordinal >= start && slot.ordinal < end) {
        present[slot.ordinal - start] = 1;
        continue;
      }
      const x = (slot.ordinal - scroll.value) * step + slot.offset.value;
      // A category transition may still carry a displayed position offset.
      // Retain that physical tick until it has really left the viewport.
      if (slot.presence.value <= 0.025 || x + tickWidth <= 0.5 || x >= width.value - 0.5) free[count++] = slot;
    }
    const prefix = relabelAll ? null : host.getAttribute("aria-label");
    for (let ordinal = start; ordinal < end; ordinal++) {
      if (present[ordinal - start]) continue;
      // A visible outgoing tick may temporarily block a replacement. Retry
      // until the whole interval is covered, including after a reversal.
      if (next === count) { coveredStart = undefined; return; }
      const slot = free[next++];
      slot.ordinal = ordinal;
      slot.offset.value = slot.offset.velocity = 0;
      slot.presence.value = 1;
      slot.presence.velocity = 0;
      slot.height.value = ordinal === selectedOrdinal ? fullHeight : restHeight;
      slot.height.velocity = 0;
      slot.opacity.value = ordinal === selectedOrdinal ? 1 : 0.28;
      slot.opacity.velocity = 0;
      slot.revealAt = 0;
      slot.rippleAt = -Infinity;
      slot.pointer = false;
      if (!relabelAll) labelSlot(slot, prefix);
    }
    coveredStart = start;
  }

  function render(now: number, seconds: number, forceInstant = false, relabelAll = false) {
    const reducedMotion = instantMotion(), instant = forceInstant || reducedMotion;
    const decay = instant || seconds === 0 ? 1 : Math.exp(-FREQUENCY * seconds);
    let moving = approach(scroll, scrollTarget, seconds, instant, decay);
    moving = approach(width, targetWidth(), seconds, instant, decay) || moving;
    recycle(relabelAll);
    // A jump may replace all 16 ordinals synchronously. Publish only the
    // final identities and displacements, before any focus handoff.
    if (relabelAll) {
      const prefix = host.getAttribute("aria-label");
      for (const slot of slots) labelSlot(slot, prefix);
    }
    const overflow = String(looping && overflowing()), reducedState = String(reducedMotion);
    if (host.dataset.overflow !== overflow) host.dataset.overflow = overflow;
    if (host.dataset.reduced !== reducedState) host.dataset.reduced = reducedState;
    if (width.value !== renderedWidth) {
      renderedWidth = width.value;
      host.style.width = `${Math.max(0, width.value).toFixed(3)}px`;
    }
    const focused = document.activeElement;
    let lostFocus = false;
    for (const slot of slots) {
      const valid = validOrdinal(slot.ordinal);
      const active = valid && slot.ordinal === selectedOrdinal;
      if (instant) {
        // A resize callback can finish before a RAF carrying an earlier frame
        // timestamp. An immediate tick has no pending reveal to roll back.
        slot.revealAt = -Infinity;
        slot.rippleAt = -Infinity;
      }
      const revealed = now >= slot.revealAt;
      const presenceTarget = valid ? Number(revealed) : Number(!revealed);
      moving = approach(slot.presence, presenceTarget, seconds, instant, decay) || moving;
      moving = approach(slot.offset, 0, seconds, instant, decay) || moving;
      slot.x = (slot.ordinal - scroll.value) * step + slot.offset.value;
      // Hidden overscan and departing ticks are never focusable or clickable.
      const visible = valid && (instant || revealed) && slot.presence.value > 0.025 &&
        slot.x + tickWidth > 0.5 && slot.x < width.value - 0.5;
      if (slot.shown !== visible) {
        slot.shown = visible;
        slot.button.disabled = !visible;
        slot.button.tabIndex = visible ? 0 : -1;
        slot.button.dataset.visible = String(visible);
        slot.button.setAttribute("aria-hidden", String(!visible));
      }
      if (!visible && slot.button === focused) lostFocus = true;
      const hovering = visible && (slot.pointer || slot.focused);
      const rippleProgress = (now - slot.rippleAt) / RIPPLE_DURATION;
      const rippling = !instant && valid && rippleProgress >= 0 && rippleProgress < 1;
      // Unselected category ripples only contract the resting gray tick.
      const contraction = rippling ? 0.4 * Math.sin(Math.PI * rippleProgress) : 0;
      const heightTarget = active ? fullHeight : hovering ? hoverHeight : restHeight * (1 - contraction);
      const opacityTarget = active || hovering ? 1 : 0.28 - contraction * 0.2;
      moving = approach(slot.height, heightTarget, seconds, instant, decay) || moving;
      moving = approach(slot.opacity, opacityTarget, seconds, instant, decay) || moving;
      moving = moving || (!instant && (!revealed || (valid && now < slot.rippleAt + RIPPLE_DURATION)));
      if (slot.position !== slot.x) {
        slot.position = slot.x;
        const position = slot.x.toFixed(3);
        if (position !== slot.positionText) {
          slot.positionText = position;
          slot.button.style.transform = `translate3d(${position}px, 0, 0)`;
        }
      }
      if (slot.alpha !== slot.presence.value) {
        slot.alpha = slot.presence.value;
        slot.button.style.opacity = String(Math.max(0, Math.min(1, slot.alpha)));
      }
      // Scale the ink inside the fixed hit area, rather than relaying out each
      // tick's height and invalidating inherited custom properties every frame.
      const scale = slot.height.value / fullHeight;
      if (slot.markHeight !== scale) {
        slot.markHeight = scale;
        slot.mark.style.transform = `translateY(-50%) scaleY(${scale})`;
      }
      if (slot.markOpacity !== slot.opacity.value) {
        slot.markOpacity = slot.opacity.value;
        slot.mark.style.opacity = String(Math.max(0, Math.min(1, slot.markOpacity)));
      }
    }
    if (lostFocus) {
      const active = slots.find((slot) => slot.ordinal === selectedOrdinal && !slot.button.disabled);
      (active || slots.find((slot) => !slot.button.disabled))?.button.focus({ preventScroll: true });
    }
    return moving;
  }

  function animate(now: number) {
    frame = 0;
    if (disposed) return;
    const seconds = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;
    if (render(now, seconds) && !frame) frame = requestAnimationFrame(animate);
  }

  function schedule() {
    if (disposed || frame) return;
    lastFrame = performance.now();
    frame = requestAnimationFrame(animate);
  }

  const assigned = new Uint8Array(POOL_SIZE);
  function regroup(now: number, instant: boolean) {
    scrollTarget = rulerWindowStart(selectedOrdinal, items.length, looping, capacity);
    scroll.value = scrollTarget;
    scroll.velocity = 0;
    const start = overflowing() ? Math.floor(scroll.value) - OVERSCAN : 0;
    // Visible destinations first, then overscan, each in ordinal order. A
    // strict comparison keeps DOM order on ties just like the old stable sort.
    assigned.fill(0);
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < POOL_SIZE; i++) {
      const ordinal = start + i;
      const valid = validOrdinal(ordinal);
      const visible = valid && ordinal - scroll.value >= 0 && ordinal - scroll.value < capacity;
      if (visible !== (pass === 0)) continue;
      const x = (ordinal - scroll.value) * step;
      let nearest = -1, distance = Infinity;
      for (let j = 0; j < slots.length; j++) {
        if (assigned[j]) continue;
        const delta = Math.abs(slots[j].x - x);
        if (nearest < 0 || delta < distance) { nearest = j; distance = delta; }
      }
      assigned[nearest] = 1;
      const slot = slots[nearest];
      const wasVisible = slot.presence.value > 0.025 && slot.x + tickWidth > 0.5 && slot.x < width.value - 0.5;
      slot.ordinal = ordinal;
      slot.offset.value = instant || !wasVisible ? 0 : slot.x - x;
      if (instant || !wasVisible) slot.offset.velocity = 0;
      if (!wasVisible) {
        // An invisible pool node has no displayed position to preserve. Place
        // it directly at its new destination before fading it into the ruler.
        slot.presence.value = slot.presence.velocity = 0;
        slot.height.value = restHeight;
        slot.height.velocity = 0;
        slot.opacity.value = 0.28;
        slot.opacity.velocity = 0;
      }
      const order = Math.max(0, Math.min(capacity - 1, ordinal - scroll.value));
      const delay = instant ? 0 : order * 24;
      const changesPresence = valid ? slot.presence.value < 0.025 : slot.presence.value > 0.025;
      slot.revealAt = changesPresence ? now + delay : now;
      slot.rippleAt = instant ? -Infinity : now + delay;
      slot.pointer = false;
    }
    coveredStart = start;
  }

  const onResize = () => { measure(); schedule(); };
  const onReduced = () => {
    if (render(performance.now(), 0)) schedule();
  };
  // Never observe this animated host. A theme with a different pitch can
  // remeasure at its own layout boundary, independently of selection motion.
  window.addEventListener("resize", onResize, { signal: events.signal });
  reducedQuery.addEventListener("change", onReduced);
  measure();

  return {
    refreshMetrics() {
      if (disposed) return;
      const previousWidth = tickWidth, previousGap = gap;
      const repaged = measure();
      if (!repaged && populated && (previousWidth !== tickWidth || previousGap !== gap)) {
        render(performance.now(), 0, true);
      }
    },
    update(nextItems: MusicRulerItems, selected: number, reduceMotion: boolean, navigation?: ArchiveNavigation, knownRow = 0, loop = false) {
      if (disposed) return;
      reduced = reduceMotion;
      const now = performance.now();
      const changedGroup = nextItems.key !== items.key || looping !== loop;
      looping = loop;
      const changedSelection = selected !== selectedIndex;
      const first = !populated;
      const row = Math.max(0, knownRow);
      const rowDirection = navigation && "axis" in navigation && navigation.axis === "row"
        ? navigation.direction : 0;
      items = nextItems;
      selectedIndex = selected;
      if (changedGroup || first) {
        selectedOrdinal = row;
        regroup(now, first || instantMotion());
      } else if (changedSelection || rowDirection) {
        if (looping && overflowing()) {
          if (rowDirection) {
            const candidate = selectedOrdinal + rowDirection;
            if (wrap(candidate, items.length) === row) selectedOrdinal = candidate;
            else {
              const delta = rowDirection > 0
                ? wrap(row - selectedOrdinal, items.length)
                : -wrap(selectedOrdinal - row, items.length);
              selectedOrdinal += delta;
            }
          } else selectedOrdinal = nearestOccurrence(row, scroll.value + anchor(capacity), items.length);
        } else selectedOrdinal = row;
        scrollTarget = rulerWindowStart(selectedOrdinal, items.length, looping, capacity);
      }
      // Metadata refreshes and repeated selection updates do not restart motion.
      populated = populated || items.length > 0;
      if (render(now, 0, first, true)) schedule();
    },
    destroy() {
      disposed = true;
      cancelAnimationFrame(frame);
      events.abort();
      reducedQuery.removeEventListener("change", onReduced);
    },
  };
}
