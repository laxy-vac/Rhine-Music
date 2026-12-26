import type { RenderQuality } from "./render-quality";

type Direction = { x: number; y: number };
type LightSource = { x: number; y: number; strength: number };
type OriginalStyle = { value: string; priority: string };
type ReceiverState = {
  receiverAttribute: string | null;
  styles: Map<string, OriginalStyle>;
};

const RECEIVER_SELECTOR = [
  // Surface receivers carry the broad environment response; small controls
  // receive the directional inset only while active or being used.
  ".music-settings-page :is(.settings-category, .panel-section)",
  ".music-panel",
  // Transparent navigation labels do not have a surface to cast a card shadow.
  ".music-topnav > button:is([aria-pressed=true], :hover, :focus-visible)",
  // Light the glass switch once; its moving selection pill already has its own edge.
  ".music-topnav .theme-switch",
  ".music-style-page button:is([aria-pressed=true], :hover, :focus-visible)",
  ".music-settings-page button:not(.lyrics-line-button):is([aria-pressed=true], [aria-selected=true], [aria-expanded=true], [aria-current]:not([aria-current=false]), :hover, :focus-visible)",
  ".music-settings-page select:is(:hover, :focus-visible, [aria-expanded=true])",
  ".music-settings-page input:is(:checked, [aria-checked=true], :hover, :focus-visible)",
  ".music-settings-page [role=slider]:is(:hover, :focus-visible)",
  "#music-eq-page button:is([aria-pressed=true], [aria-selected=true], [aria-expanded=true], :hover, :focus-visible)",
  "#music-eq-page select:is(:hover, :focus-visible, [aria-expanded=true])",
  "#music-eq-page input:is(:checked, [aria-checked=true], :hover, :focus-visible)",
  "#music-eq-page [role=slider]:is(:hover, :focus-visible)",
  "#music-lyrics-page button:not(.lyrics-line-button):is([aria-pressed=true], [aria-selected=true], [aria-expanded=true], :hover, :focus-visible)",
  "#music-lyrics-page .lyrics-preference-dialog",
  "#music-lyrics-page select:is(:hover, :focus-visible, [aria-expanded=true])",
  "#music-lyrics-page input:is(:checked, [aria-checked=true], :hover, :focus-visible)",
  ".music-panel button:is([aria-pressed=true], [aria-selected=true], [aria-expanded=true], :hover, :focus-visible)",
  ".music-panel select:is(:hover, :focus-visible, [aria-expanded=true])",
  ".music-panel input:is(:checked, [aria-checked=true], :hover, :focus-visible)",
  "#music-signal-page .signal-models button:is([aria-pressed=true], :hover, :focus-visible)",
  "#music-signal-page .signal-trace input[type=range]:is(:hover, :focus-visible)",
  "#playback-toggle:is([aria-pressed=true], :hover, :focus-visible)",
].join(",");

const TERMINAL_SURFACE_SELECTOR = [
  ".music-settings-page :is(.settings-category, .panel-section)",
  ".music-panel",
  ".music-topnav .theme-switch",
  "#music-lyrics-page .lyrics-preference-dialog",
].join(",");

const STATE_SOURCE_SELECTOR = [
  ".music-topnav button[aria-pressed=true]",
  ".theme-cards button[aria-pressed=true]",
  ".music-settings-page [aria-current]:not([aria-current=false])",
  "#music-settings input:checked",
  "#music-eq-page [aria-pressed=true]",
  "#music-eq-page input:checked",
  "#music-lyrics-page .lyrics-line.is-active",
  "#music-lyrics-page [aria-current=true]",
  "#music-lyrics-page [aria-selected=true]",
  "#music-lyrics-page input:checked",
  "#music-signal-page [aria-pressed=true]",
  "#playback-toggle[aria-pressed=true]",
  "#play-pause[aria-pressed=true]",
].join(",");

const HOVER_FOCUS_SOURCE_SELECTOR = [
  "button:hover",
  "select:hover",
  "input:hover",
  "[role=button]:hover",
  "[role=slider]:hover",
  "button:focus",
  "select:focus",
  "input:focus",
  "[role=button]:focus",
  "[role=slider]:focus",
].join(",");

// Keep the enclosing layout regions of the selectors above, not every button
// with ARIA state. Outside these regions only actual hover/focus emits light.
const LIGHT_SCOPE_SELECTOR = [
  ".music-topnav", ".theme-cards", ".music-style-page", ".music-settings-page",
  ".music-panel", ".lyrics-preference-dialog", "#music-settings", "#music-eq-page",
  "#music-lyrics-page", "#music-signal-page", "#playback-toggle", "#play-pause",
  "#three-scene", HOVER_FOCUS_SOURCE_SELECTOR,
].join(",");

const LIGHT_STYLE_PROPERTIES = [
  "--terminal-light-level",
  "--terminal-light-edge",
  "--terminal-light-highlight",
  "--terminal-light-shadow",
  "--terminal-light-halo",
  "--terminal-light-control-halo",
  "--terminal-light-spread",
  "--terminal-light-x",
  "--terminal-light-y",
] as const;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));
const finite = (value: number) => Number.isFinite(value);

function visibleCenter(element: HTMLElement): Direction | null {
  if (!element.isConnected || element.closest("[hidden], [inert]"))
    return null;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const style = getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden") return null;
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/**
 * Adds restrained screen-space light response to existing Future controls.
 * This is a UI approximation of nearby lights, not real-time ray tracing.
 */
export function setupTerminalLighting(stage: HTMLElement): {
  setQuality(q: RenderQuality): void;
  setDirection(direction: Direction): void;
  refresh(): void;
  destroy(): void;
} {
  const root = stage.closest<HTMLElement>(".music-app") ?? stage;
  const initialRootQuality = root.getAttribute("data-terminal-lighting");
  const originalStyles = new Map<HTMLElement, ReceiverState>();
  const activeReceivers = new Set<HTMLElement>();
  let lightPaths = new WeakSet<Element>();
  let mode: RenderQuality["terminalLight"] = "off";
  let direction: Direction = { x: -0.8, y: 0.3 };
  let frame: number | null = null;
  let destroyed = false;

  const schedule = () => {
    if (destroyed || frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      update();
    });
  };

  function rememberReceiver(element: HTMLElement) {
    if (originalStyles.has(element)) return;
    const styles = new Map<string, OriginalStyle>();
    for (const property of LIGHT_STYLE_PROPERTIES) {
      styles.set(property, {
        value: element.style.getPropertyValue(property),
        priority: element.style.getPropertyPriority(property),
      });
    }
    originalStyles.set(element, {
      receiverAttribute: element.getAttribute("data-terminal-receiver"),
      styles,
    });
    element.setAttribute(
      "data-terminal-receiver",
      element.matches(TERMINAL_SURFACE_SELECTOR) ? "surface" : "control",
    );
  }

  function restoreReceiver(element: HTMLElement) {
    const original = originalStyles.get(element);
    if (!original) return;
    for (const [property, saved] of original.styles) {
      if (saved.value)
        element.style.setProperty(property, saved.value, saved.priority);
      else element.style.removeProperty(property);
    }
    if (original.receiverAttribute === null)
      element.removeAttribute("data-terminal-receiver");
    else
      element.setAttribute(
        "data-terminal-receiver",
        original.receiverAttribute,
      );
    originalStyles.delete(element);
    activeReceivers.delete(element);
  }

  function clearReceivers() {
    for (const element of [...originalStyles.keys()]) restoreReceiver(element);
    activeReceivers.clear();
  }

  function candidateStrength(element: HTMLElement, baseline: number): number {
    if (element.matches(":hover")) return Math.max(baseline, 0.94);
    if (element.matches(":focus")) return Math.max(baseline, 0.86);
    if (element.matches(".lyrics-line.is-active"))
      return Math.max(baseline, 0.9);
    if (element.matches("[aria-current]:not([aria-current=false])"))
      return Math.max(baseline, 0.76);
    if (element.matches(":checked")) return Math.max(baseline, 0.62);
    return Math.max(baseline, 0.72);
  }

  function collectSources(
    bounds: DOMRect,
    limits: { sourceCount: number },
    measure: typeof visibleCenter,
    dialog?: HTMLElement,
  ) {
    const candidates = new Map<HTMLElement, LightSource>();
    function collect(selector: string, baseline: number) {
      for (const element of root.querySelectorAll<HTMLElement>(selector)) {
        if (dialog && !dialog.contains(element)) continue;
        const center = measure(element);
        if (!center) continue;
        const strength = Math.max(candidates.get(element)?.strength ?? 0, candidateStrength(element, baseline));
        candidates.set(element, { ...center, strength });
      }
    }
    collect(STATE_SOURCE_SELECTOR, 0.68);
    collect(HOVER_FOCUS_SOURCE_SELECTOR, 0.82);

    const sources = [...candidates.values()]
      .sort((a, b) => b.strength - a.strength)
      .slice(0, limits.sourceCount);

    // The selected record is a virtual source at its projected screen bearing.
    // It adds no DOM object or decorative backdrop.
    const scene = root.querySelector<HTMLElement>("#three-scene");
    if (!dialog && scene && measure(scene)) {
      const magnitude = Math.hypot(direction.x, direction.y) || 1;
      sources.unshift({
        x:
          bounds.left + bounds.width * (0.5 + (direction.x / magnitude) * 0.33),
        y:
          bounds.top + bounds.height * (0.5 + (direction.y / magnitude) * 0.33),
        strength: 0.76,
      });
    }
    return sources;
  }

  function lightValues(
    center: Direction,
    sources: LightSource[],
    limits: { radius: number; falloff: number; gain: number },
    bounds: DOMRect,
  ) {
    const diagonal = Math.max(1, Math.hypot(bounds.width, bounds.height));
    // The archive studio direction remains the common environment source even
    // while the music canvas is hidden on EQ/lyrics/settings pages.
    let energy = .16;
    let vectorX = direction.x * .16;
    let vectorY = direction.y * .16;
    for (const source of sources) {
      const dx = source.x - center.x;
      const dy = source.y - center.y;
      const length = Math.hypot(dx, dy);
      const distance = length / diagonal;
      if (distance > limits.radius) continue;
      const contribution =
        source.strength * Math.exp(-distance * limits.falloff);
      energy += contribution;
      vectorX += (dx / (length || 1)) * contribution;
      vectorY += (dy / (length || 1)) * contribution;
    }
    const level = clamp(energy * limits.gain, 0, 0.78);
    if (level < 0.025) return null;
    const vectorLength = Math.hypot(vectorX, vectorY) || 1;
    return {
      level,
      x: clamp(vectorX / vectorLength, -1, 1),
      y: clamp(vectorY / vectorLength, -1, 1),
    };
  }

  function setLightStyle(
    element: HTMLElement,
    level: number,
    x: number,
    y: number,
  ) {
    rememberReceiver(element);
    activeReceivers.add(element);
    const set = (
      property: (typeof LIGHT_STYLE_PROPERTIES)[number],
      value: string,
    ) => {
      if (element.style.getPropertyValue(property) !== value)
        element.style.setProperty(property, value);
    };
    set("--terminal-light-level", level.toFixed(3));
    set("--terminal-light-edge", `${(7 + level * 19).toFixed(1)}%`);
    set("--terminal-light-highlight", `${(10 + level * 32).toFixed(1)}%`);
    set("--terminal-light-shadow", `${(3 + level * 8).toFixed(1)}%`);
    set("--terminal-light-halo", `${(3 + level * 13).toFixed(1)}%`);
    set("--terminal-light-control-halo", `${(1 + level * 2.6).toFixed(1)}%`);
    set("--terminal-light-spread", `${(7 + level * 15).toFixed(1)}px`);
    set("--terminal-light-x", `${(-x * (0.5 + level * 1.8)).toFixed(2)}px`);
    set("--terminal-light-y", `${(-y * (0.5 + level * 1.8)).toFixed(2)}px`);
  }

  function update() {
    if (destroyed) return;
    lightPaths = new WeakSet();
    if (root.getAttribute("data-terminal-lighting") !== mode)
      root.setAttribute("data-terminal-lighting", mode);
    if (mode === "off" || root.dataset.design !== "rhine" || root.dataset.family === "lonetrail") {
      clearReceivers();
      return;
    }

    const bounds = root.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) {
      clearReceivers();
      return;
    }
    const limits =
      mode === "local"
        ? {
            sourceCount: 2,
            receiverCount: 18,
            radius: 0.34,
            falloff: 8,
            gain: 0.62,
          }
        : {
            sourceCount: 9,
            receiverCount: 64,
            radius: 0.76,
            falloff: 4.6,
            gain: 0.86,
          };
    // A control can be a dialog, a source and a receiver in the same pass.
    // Never carry measured geometry across frames, scrolls or transitions.
    const centers = new Map<HTMLElement, Direction | null>();
    const measure = (element: HTMLElement) => {
      const cached = centers.get(element);
      if (cached !== undefined) return cached;
      const center = visibleCenter(element);
      centers.set(element, center);
      if (center) {
        // After removal or a class/role change, matching the new DOM alone
        // cannot identify a former source or one of its enclosing wrappers.
        for (let node: Element | null = element; node && node !== root && !lightPaths.has(node); node = node.parentElement)
          lightPaths.add(node);
      }
      return center;
    };
    const dialog = [
      root.querySelector<HTMLElement>("#music-lyrics-page .lyrics-preference-dialog"),
      root.querySelector<HTMLElement>(".music-panel"),
    ].find((candidate): candidate is HTMLElement => !!candidate && !!measure(candidate));
    const sources = collectSources(bounds, limits, measure, dialog);

    const ranked = [...root.querySelectorAll<HTMLElement>(RECEIVER_SELECTOR)]
      .filter((element) => {
        // Ranges draw their own rounded hover/press surface. Lighting the
        // rectangular native hit area would add a second, square surface.
        if (element.matches('input[type="range"]')
          && element.closest("#music-settings, #music-theme-page, #music-eq-page, .music-panel")) return false;
        if (element.matches('[role="slider"]') && element.closest("#music-eq-page")) return false;
        if (element.matches(":disabled")) return false;
        // The modal is one glass surface. Its inner controls receive only
        // interaction highlights, instead of each casting an ambient halo.
        if (!dialog || element === dialog) return true;
        return dialog.contains(element) && element.matches(
          ":hover, :focus-visible, [aria-selected=true], [aria-pressed=true], [aria-expanded=true], [aria-current]:not([aria-current=false]), :checked, [aria-checked=true]",
        );
      })
      .map((element) => {
        const center = measure(element);
        return { element, light: center && lightValues(center, sources, limits, bounds) };
      })
      .filter(
        (
          entry,
        ): entry is {
          element: HTMLElement;
          light: NonNullable<typeof entry.light>;
        } => entry.light !== null,
      )
      .sort((a, b) => b.light.level - a.light.level)
      .slice(0, limits.receiverCount);
    const nextReceivers = new Set(ranked.map(({ element }) => element));
    for (const element of [...activeReceivers]) {
      if (!nextReceivers.has(element)) restoreReceiver(element);
    }
    for (const { element, light } of ranked)
      setLightStyle(element, light.level, light.x, light.y);
  }

  const onActivity: EventListener = () => schedule();
  for (const type of [
    "pointerover",
    "pointerout",
    "focusin",
    "focusout",
    "click",
    "input",
    "change",
  ]) {
    root.addEventListener(type, onActivity, { passive: true });
  }
  root.addEventListener("scroll", onActivity, { passive: true, capture: true });

  const hasScopeBelow = (node: Element) => !!node.firstElementChild && !!node.querySelector(LIGHT_SCOPE_SELECTOR);
  function affectsLighting(record: MutationRecord) {
    const target = record.target;
    if (!(target instanceof Element)) return false;
    if (record.type === "attributes") {
      if (target.getAttribute(record.attributeName!) === record.oldValue) return false;
      if (target === root || lightPaths.has(target)) return true;
      if (target.parentElement?.closest("[hidden], [inert]")) return false;
      return !!target.closest(LIGHT_SCOPE_SELECTOR) || hasScopeBelow(target);
    }
    // Text reels and counters churn outside the lit regions. Inspect only
    // changed branches; never search the mutation target's whole subtree.
    let checkedTarget = false;
    for (const nodes of [record.addedNodes, record.removedNodes]) {
      for (const node of nodes) {
        if (!(node instanceof Element)) continue;
        if (lightPaths.has(node)) return true;
        if (!checkedTarget) {
          if (target.closest("[hidden], [inert]")) return false;
          if (target.closest(LIGHT_SCOPE_SELECTOR)) return true;
          checkedTarget = true;
        }
        if (node.matches(LIGHT_SCOPE_SELECTOR) || hasScopeBelow(node)) return true;
      }
    }
    return false;
  }
  const observer = new MutationObserver(records => {
    if (frame === null && mode !== "off" && records.some(affectsLighting)) schedule();
  });
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: [
      "data-family",
      "aria-pressed",
      "aria-expanded",
      "aria-current",
      "aria-selected",
      "aria-checked",
      "checked",
      "selected",
      "disabled",
      "open",
      "role",
      "type",
      "id",
      "class",
      "hidden",
      "inert",
      "data-page",
      "data-design",
      "data-theme",
    ],
  });

  const resizeObserver =
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver(schedule);
  resizeObserver?.observe(root);

  return {
    setQuality(q) {
      const next = q?.terminalLight;
      const normalized =
        next === "off" || next === "local" || next === "full" ? next : "off";
      if (mode === normalized) return;
      mode = normalized;
      schedule();
    },
    setDirection(next) {
      if (!finite(next.x) || !finite(next.y)) return;
      const x = clamp(next.x, -1, 1);
      const y = clamp(next.y, -1, 1);
      if (
        Math.abs(direction.x - x) < 0.002 &&
        Math.abs(direction.y - y) < 0.002
      )
        return;
      direction = { x, y };
      schedule();
    },
    refresh() {
      schedule();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (frame !== null) cancelAnimationFrame(frame);
      observer.disconnect();
      resizeObserver?.disconnect();
      for (const type of [
        "pointerover",
        "pointerout",
        "focusin",
        "focusout",
        "click",
        "input",
        "change",
      ])
        root.removeEventListener(type, onActivity);
      root.removeEventListener("scroll", onActivity, true);
      clearReceivers();
      if (initialRootQuality === null)
        root.removeAttribute("data-terminal-lighting");
      else root.setAttribute("data-terminal-lighting", initialRootQuality);
    },
  };
}
