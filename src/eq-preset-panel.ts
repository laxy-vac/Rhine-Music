import { escapeHtml } from "./html";
import { trUi, uiLanguage } from "./i18n";
import { standardEqPresetMarkup } from "./standard-eq-presets";
import "./eq-preset-panel.css";

export function eqPresetPanelMarkup(name: string, standard: boolean) {
  const en = uiLanguage() === "en";
  return `<button class="eq-preset-trigger" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="eq-preset-panel">
    <span>${en ? "Preset" : "预设"}</span><strong id="eq-preset-summary">${escapeHtml(name)}</strong>
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 6 5 5 5-5"/></svg>
  </button>
  <section id="eq-preset-panel" popover="manual" role="dialog" aria-labelledby="eq-preset-title">
    <header><h2 id="eq-preset-title">${trUi("预设与保存")}</h2>
      <button type="button" data-eq-preset-close aria-label="${en ? "Close presets" : "关闭预设"}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 3.5 9 9m-9 0 9-9"/></svg></button>
    </header>
    <div data-standard-eq-presets-slot ${standard ? "" : "hidden"}>${standardEqPresetMarkup()}</div>
    <div data-processing-presets-slot ${standard ? "hidden" : ""}></div>
  </section>`;
}

/** The enhanced select menus are independent top-layer siblings, not children
 * of this non-modal panel. Let their window-capture Escape handler go first. */
export function setupEqPresetPanel(content: HTMLElement, closeSelect: () => void) {
  const doc = content.ownerDocument;
  const win = doc.defaultView!;
  const trigger = content.querySelector<HTMLButtonElement>(".eq-preset-trigger")!;
  const panel = content.querySelector<HTMLElement>("#eq-preset-panel")!;
  const dismiss = panel.querySelector<HTMLButtonElement>("[data-eq-preset-close]")!;
  const events = new AbortController();
  const { signal } = events;
  const visible = () => panel.matches(":popover-open");
  function close(restoreFocus = false) {
    if (!visible()) return;
    closeSelect();
    panel.hidePopover();
    trigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }
  function position() {
    if (!visible()) return;
    const anchor = trigger.getBoundingClientRect();
    const viewport = content.getBoundingClientRect();
    if (anchor.bottom <= viewport.top || anchor.top >= viewport.bottom) return close();
    const left = Math.max(12, Math.min(anchor.left, win.innerWidth - panel.offsetWidth - 12));
    const above = anchor.top - 20, below = win.innerHeight - anchor.bottom - 20;
    const upwards = above > below && below < panel.scrollHeight + 2;
    panel.style.maxHeight = `${Math.max(upwards ? above : below, 0)}px`;
    panel.style.left = `${left}px`;
    panel.style.top = `${upwards ? anchor.top - panel.offsetHeight - 8 : anchor.bottom + 8}px`;
  }
  function outside(event: Event) {
    if (!visible()) return;
    const path = event.composedPath();
    if (path.includes(panel) || path.includes(trigger)) return;
    const menu = (event.target as Element).closest?.(".settings-select-menu");
    if (menu && panel.querySelector(`[aria-controls="${CSS.escape(menu.id)}"]`)) return;
    close();
  }
  trigger.addEventListener("click", () => {
    if (visible()) return close(true);
    closeSelect();
    panel.showPopover();
    trigger.setAttribute("aria-expanded", "true");
    position();
    dismiss.focus({ preventScroll: true });
  }, { signal });
  dismiss.addEventListener("click", () => close(true), { signal });
  doc.addEventListener("pointerdown", outside, { capture: true, signal });
  doc.addEventListener("focusin", outside, { signal });
  doc.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || !visible()) return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  }, { capture: true, signal });
  content.addEventListener("scroll", position, { passive: true, signal });
  win.addEventListener("resize", position, { signal });
  const resize = new ResizeObserver(position);
  resize.observe(trigger);
  resize.observe(panel);
  return { destroy() { close(); resize.disconnect(); events.abort(); } };
}
