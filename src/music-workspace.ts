import { uiLanguage } from "./i18n";

export type PlayerViewStyle = "cover" | "2d" | "3d" | "classic";
export type AudioLabTab = "eq" | "details" | "spectrum";
const text = (zh: string, en: string) => uiLanguage() === "en" ? en : zh;

/** Mirror popup depth only when a popup changes. A :has() on the whole stage
 * made Blink invalidate unrelated number reels and ruler marks on every tick. */
export function watchPanelDepth(stage: HTMLElement) {
  const ordinary = ".music-panel-scrim, #music-audio-info, .album-queue-popover, .settings-select-menu";
  const foreground = `:is(${ordinary}):not([hidden])` + (CSS.supports("selector(:popover-open)") ? ", :popover-open" : "");
  const sync = () => stage.toggleAttribute("data-live-popup", !!stage.querySelector(foreground));
  const onToggle = (event: Event) => {
    if (event.target instanceof HTMLElement && event.target.hasAttribute("popover")) sync();
  };
  stage.addEventListener("toggle", onToggle, true);
  // The dialog host replaces its scrim. The remaining custom popups use the
  // hidden attribute, including menus in dynamically mounted settings pages.
  const host = stage.querySelector("#music-panel-root")!;
  const watcher = new MutationObserver(records => {
    if (records.some(record => record.target === host || (record.target as Element).matches(ordinary))) sync();
  });
  watcher.observe(stage, { subtree: true, attributeFilter: ["hidden"] });
  watcher.observe(host, { childList: true });
  sync();
  return () => { watcher.disconnect(); stage.removeEventListener("toggle", onToggle, true); };
}

/** Mount existing pages in their new hierarchy; their controllers keep ownership. */
export function installMusicWorkspace(stage: HTMLElement) {
  watchPanelDepth(stage);
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => stage.querySelector<T>(selector)!;
  const nav = get(".music-topnav");
  const labButton = get<HTMLButtonElement>('.music-topnav [data-action="eq"]');
  labButton.dataset.action = "lab";
  labButton.setAttribute("aria-label", text("音频工作台", "Audio lab"));
  labButton.title = text("音频工作台", "Audio lab");
  labButton.querySelector("span:last-child")!.textContent = "AUDIO LAB";
  nav.querySelector('[data-action="lyrics"]')?.remove();
  nav.querySelector('[data-action="signal"]')?.remove();

  const lab = get("#music-eq-page");
  lab.classList.add("music-audio-lab");
  lab.setAttribute("aria-labelledby", "eq-page-title");
  const eqPanel = get("#music-eq-page > .settings-page-layout");
  eqPanel.id = "audio-lab-eq-panel";
  eqPanel.setAttribute("role", "tabpanel");
  eqPanel.setAttribute("aria-labelledby", "audio-lab-tab-eq");
  const heading = get("#music-eq-page > .settings-page-heading");
  heading.classList.add("audio-lab-heading");
  heading.innerHTML = `<div><small>AUDIO WORKSPACE</small><h1 id="eq-page-title" tabindex="-1">AUDIO LAB</h1></div><nav class="audio-lab-tabs" role="tablist" aria-label="${text("音频工作台", "Audio lab")}">${([
    ["eq", "EQ", text("均衡调节", "Equalizer"), "audio-lab-eq-panel"],
    ["details", "DETAILS", text("曲目与链路", "Track and signal path"), "audio-lab-details-panel"],
    ["spectrum", "SPECTRUM", text("频谱分析", "Analyzer"), "music-signal-page"],
  ] as const).map(([id, title, description, panel], i) => `<button type="button" id="audio-lab-tab-${id}" data-action="lab-tab" data-lab-tab="${id}" role="tab" aria-selected="${id === "eq"}" aria-controls="${panel}" tabindex="${id === "eq" ? 0 : -1}"><small>0${i + 1}</small><span>${title}</span><em>${description}</em></button>`).join("")}</nav>`;
  const details = document.createElement("section");
  details.id = "audio-lab-details-panel";
  details.className = "audio-lab-details-panel music-lyrics-page";
  details.setAttribute("role", "tabpanel");
  details.setAttribute("aria-labelledby", "audio-lab-tab-details");
  details.hidden = true;
  details.innerHTML = '<div id="audio-lab-details-content" class="settings-page-content"></div>';
  lab.append(details);
  const spectrum = get("#music-signal-page");
  spectrum.setAttribute("role", "tabpanel");
  spectrum.setAttribute("aria-labelledby", "audio-lab-tab-spectrum");
  get("#signal-page-content").setAttribute("aria-label", text("频谱分析", "Spectrum analysis"));
  spectrum.classList.add("audio-lab-spectrum-panel");
  spectrum.querySelector(".settings-page-heading")?.setAttribute("hidden", "");
  lab.append(spectrum);

  const listening = get("#music-lyrics-page");
  listening.classList.add("music-player-room");
  const listeningHeading = get("#music-lyrics-page > .settings-page-heading");
  listeningHeading.remove();
  listening.removeAttribute("aria-labelledby");
  listening.setAttribute("aria-label", text("播放展示", "Player view"));
  listening.tabIndex = -1;
  const signalDisplay = document.createElement("div");
  signalDisplay.id = "player-signal-content";
  signalDisplay.hidden = true;
  listening.append(signalDisplay);

  const overlayRoot = document.createElement("div");
  overlayRoot.dataset.audioStageOverlayRoot = "";
  stage.append(overlayRoot);
  const picker = document.createElement("section");
  picker.id = "music-player-style-picker";
  picker.className = "music-player-style-picker";
  picker.setAttribute("popover", "auto");
  picker.setAttribute("role", "dialog");
  picker.setAttribute("aria-labelledby", "player-style-picker-title");
  const names: Record<PlayerViewStyle, string> = { cover: text("默认", "Default"), "2d": "2D", "3d": "3D", classic: "CLASSIC" };
  picker.innerHTML = `<header><div><small>DISPLAY / COMPOSITION</small><h2 id="player-style-picker-title">${text("播放展示样式", "Player view style")}</h2></div><button type="button" data-action="player-style-close" aria-label="${text("关闭展示样式", "Close player styles")}">×</button></header><div class="player-style-grid">${(Object.keys(names) as PlayerViewStyle[]).map((style, i) => `<button type="button" class="player-style-card" data-action="player-view" data-player-style="${style}" aria-pressed="${style === "cover"}"><span class="player-style-preview" data-preview="${style}">${style === "cover" ? '<span class="player-cover-preview"><img alt=""><i></i><i></i><i></i><i></i></span>' : `<canvas data-signal-preview="${style}" width="320" height="180" aria-hidden="true"></canvas>`}</span><span class="player-style-caption"><small>0${i + 1}</small><strong>${names[style]}</strong><span class="player-style-check" aria-hidden="true">✓</span></span></button>`).join("")}</div><footer>${text("选择后直接切换", "Select to switch")}<span>ESC / ${text("关闭", "CLOSE")}</span></footer>`;
  overlayRoot.append(picker);
  const styleTrigger = get<HTMLButtonElement>('[data-action="player-style"]');
  styleTrigger.setAttribute("aria-controls", picker.id);
  styleTrigger.setAttribute("aria-expanded", "false");
  // Associate the native invoker so pointer-down on it does not light-dismiss
  // the popup before our click handler gets a chance to toggle it closed.
  styleTrigger.setAttribute("popovertarget", picker.id);
  styleTrigger.setAttribute("popovertargetaction", "toggle");
  let pickerTrigger: HTMLElement | undefined;
  const preview = picker.querySelector<HTMLImageElement>(".player-cover-preview img")!;
  let previewUrl: string | undefined;
  function syncPreview() {
    if (!previewUrl) { preview.removeAttribute("src"); preview.hidden = true; return; }
    if (preview.getAttribute("src") !== previewUrl) preview.src = previewUrl;
    preview.hidden = false;
  }
  function positionPicker() {
    if (!pickerTrigger) return;
    const rect = pickerTrigger.getBoundingClientRect();
    const width = Math.min(720, window.innerWidth - 32);
    picker.style.width = `${width}px`;
    picker.style.left = `${Math.max(16, Math.min(window.innerWidth - width - 16, rect.right - width))}px`;
    picker.style.bottom = `${Math.max(16, window.innerHeight - rect.top + 14)}px`;
  }
  function closePicker(restoreFocus = false) {
    if (picker.matches(":popover-open")) picker.hidePopover();
    pickerTrigger?.setAttribute("aria-expanded", "false");
    if (restoreFocus) pickerTrigger?.focus({ preventScroll: true });
  }
  picker.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closePicker(true); }
  });
  picker.addEventListener("toggle", () => pickerTrigger?.setAttribute("aria-expanded", String(picker.matches(":popover-open"))));
  window.addEventListener("resize", () => { if (picker.matches(":popover-open")) positionPicker(); });
  heading.querySelector(".audio-lab-tabs")!.addEventListener("keydown", event => {
    const e = event as KeyboardEvent;
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const tabs = [...heading.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const current = tabs.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (current + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next].focus();
    tabs[next].click();
  });
  return {
    detailsHost: get("#audio-lab-details-content"),
    listeningHost: get("#lyrics-page-content"),
    signalDisplayHost: signalDisplay,
    spectrumHost: get("#signal-page-content"),
    overlayRoot,
    previewCanvases: Object.fromEntries([...picker.querySelectorAll<HTMLCanvasElement>("canvas[data-signal-preview]")].map(canvas => [canvas.dataset.signalPreview, canvas])) as Record<"2d" | "3d" | "classic", HTMLCanvasElement>,
    selectLab(tab: AudioLabTab) {
      lab.dataset.labTab = tab;
      for (const [panel, active] of [[eqPanel, tab === "eq"], [details, tab === "details"], [spectrum, tab === "spectrum"]] as const) {
        panel.hidden = !active;
        panel.inert = !active;
      }
      heading.querySelectorAll<HTMLButtonElement>("[data-lab-tab]").forEach(button => {
        const selected = button.dataset.labTab === tab;
        button.setAttribute("aria-selected", String(selected));
        button.tabIndex = selected ? 0 : -1;
      });
    },
    setPlayerStyle(style: PlayerViewStyle, coverUrl?: string) {
      if (listening.dataset.playerStyle !== style) {
        listening.dataset.playerStyle = style;
        get("#lyrics-page-content").hidden = style !== "cover";
        signalDisplay.hidden = style === "cover";
        picker.querySelectorAll<HTMLButtonElement>("[data-player-style]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.playerStyle === style)));
      }
      if (previewUrl === coverUrl) return;
      previewUrl = coverUrl;
      if (picker.matches(":popover-open")) syncPreview();
    },
    togglePicker(trigger: HTMLElement) {
      if (picker.matches(":popover-open")) { closePicker(); return false; }
      pickerTrigger = trigger;
      syncPreview();
      positionPicker();
      picker.showPopover();
      trigger.setAttribute("aria-expanded", "true");
      picker.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
      return true;
    },
    closePicker,
    get pickerOpen() { return picker.matches(":popover-open"); },
  };
}
