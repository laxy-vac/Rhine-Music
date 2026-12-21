import { uiLanguage } from "./i18n";
import { appearanceModeLabel, dayPaletteLabel, futureAppearancePickerMarkup, syncFutureAppearancePicker } from "./future-appearance-picker";

// Only registered designs can be selected, restored or benchmarked.
const musicDesigns = ["rhine"] as const;
export type MusicDesign = typeof musicDesigns[number];
export function isMusicDesign(value: unknown): value is MusicDesign {
  return musicDesigns.some(design => design === value);
}

export type MusicStyle = {
  design: MusicDesign;
  dayPalette: "soft" | "original";
  camera: "player";
  caseStyle: "rhine";
  scheme: "rhine";
  shelf: boolean;
  direction: "left-to-right" | "right-to-left";
  floor: "plain" | "deck" | "real";
  arrayScale: number;
  inspectScale: number;
  textScale: number;
  topTitles: boolean;
  grain: boolean;
};

type PaletteTokenSet = Record<string, string>;
export type StylePalette = PaletteTokenSet & {
  bg: string;
  fg: string;
  muted: string;
  line: string;
  accent: string;
  panel: string;
  surface: string;
  veil: string;
  well: string;
};

export const defaultMusicStyle: MusicStyle = {
  design: "rhine",
  dayPalette: "soft",
  camera: "player",
  caseStyle: "rhine",
  scheme: "rhine",
  shelf: false,
  direction: "left-to-right",
  floor: "plain",
  arrayScale: 1,
  inspectScale: 1,
  textScale: 1,
  topTitles: false,
  grain: false,
};

export type DesignProfile = { style: MusicStyle; mode: "day" | "night" };
export type DesignProfiles = Record<MusicStyle["design"], DesignProfile>;

export function normalizeMusicStyle(value: unknown, profiles?: Partial<DesignProfiles>): MusicStyle {
  const saved = value && typeof value === "object" ? value as Record<string, unknown> : undefined;
  // A retired theme must not bring its own camera, colours or scales into Rhine.
  const source = isMusicDesign(saved?.design) || saved?.design === undefined
    ? saved ?? profiles?.rhine?.style
    : profiles?.rhine?.style;
  return { ...defaultMusicStyle, dayPalette: source?.dayPalette === "original" ? "original" : "soft" };
}

export function normalizeDesignProfiles(active: MusicStyle, mode: "day" | "night"): DesignProfiles {
  return { rhine: { style: normalizeMusicStyle(active), mode } };
}

const LANG = () => (uiLanguage() === "en" ? "en" : "zh-CN");
const t = (zh: string, en: string) => (LANG() === "en" ? en : zh);

const RHINE_PALETTES: Record<"day" | "night", StylePalette> = {
  day: {
    bg: "#e8e5e1",
    fg: "#232722",
    muted: "#74786f",
    line: "rgba(42, 49, 42, 0.18)",
    accent: "#b56834",
    surface: "#efede7",
    panel: "rgba(245, 244, 239, 0.97)",
    veil: "rgba(236, 233, 225, 0.72)",
    well: "#e3e0da",
    "fg-soft": "#555a52",
    "text-muted": "#74786f",
    mark: "#8c9186",
    "line-dim": "rgba(42, 49, 42, 0.18)",
    "line-faint": "rgba(42, 49, 42, 0.18)",
    hair: "rgba(42, 49, 42, 0.18)",
    "panel-hi": "#faf9f5",
    case: "#efede7",
    "case-hi": "#faf9f5",
    "on-accent": "#232722",
  },
  night: {
    bg: "#08121f",
    fg: "#e9eef2",
    muted: "#9caabd",
    line: "rgba(208, 226, 243, 0.2)",
    accent: "#d9ad7d",
    surface: "#162234",
    panel: "rgba(17, 27, 42, 0.97)",
    veil: "rgba(10, 21, 37, 0.75)",
    well: "#101b2b",
    "fg-soft": "#bdcad7",
    "text-muted": "#9caabd",
    mark: "#8294a8",
    "line-dim": "rgba(208, 226, 243, 0.2)",
    "line-faint": "rgba(208, 226, 243, 0.2)",
    hair: "rgba(208, 226, 243, 0.2)",
    "panel-hi": "#1c2b3e",
    case: "#162234",
    "case-hi": "#223249",
    "on-accent": "#08121f",
  },
};

const RHINE_ORIGINAL_DAY_PALETTE: StylePalette = {
  bg: "#e8e5e1",
  fg: "#080a08",
  muted: "#77756d",
  line: "#aaa59a",
  accent: "#9b7247",
  surface: "#edebe4",
  panel: "#edebe4",
  veil: "rgba(232, 229, 225, 0.72)",
  well: "#e7e3d9",
  "fg-soft": "#44443e",
  "text-muted": "#77756d",
  mark: "#928e83",
  "line-dim": "#aaa59a",
  "line-faint": "#aaa59a",
  hair: "#aaa59a",
  "panel-hi": "#f4f1e9",
  case: "#edebe4",
  "case-hi": "#f4f1e9",
  "on-accent": "#fffaf1",
};

export function stylePalette(style: MusicStyle, mode: "day" | "night"): StylePalette {
  if (mode === "day" && style.dayPalette === "original") return { ...RHINE_ORIGINAL_DAY_PALETTE };
  return { ...RHINE_PALETTES[mode] };
}

export function applyStylePalette(stage: HTMLElement, styleValue: MusicStyle) {
  const style = normalizeMusicStyle(styleValue);
  stage.dataset.design = style.design;
  stage.dataset.futureDayPalette = style.dayPalette;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

function paletteStyle(palette: StylePalette) {
  return [
    `--mini-bg:${palette.bg}`,
    `--mini-fg:${palette.fg}`,
    `--mini-muted:${palette.muted}`,
    `--mini-line:${palette.line}`,
    `--mini-accent:${palette.accent}`,
    `--mini-panel:${palette.panel}`,
    `--mini-surface:${palette.surface}`,
    `--mini-well:${palette.well}`,
  ].join(";");
}

export function musicAppearanceControlsMarkup(style: MusicStyle, mode: "day" | "night") {
  return futureAppearancePickerMarkup(style.dayPalette, mode);
}

function designFamilyMarkup(style: MusicStyle, mode: "day" | "night", followSystemTheme: boolean) {
  const choices = musicDesigns.map(design => {
    const selected = style.design === design;
    const label = t("莱茵生命：映像", "Rhine Lab: Reflections");
    const palette = stylePalette(style, mode);
    return `<button type="button" class="design-family-card${selected ? " is-selected" : ""}" data-style-design="${design}" aria-pressed="${selected}" aria-label="${label}">
      <span class="theme-choice-preview" data-preview-design="${design}" data-preview-mode="${mode}" style="${escapeHtml(paletteStyle(palette))}" aria-hidden="true"><i class="theme-choice-nav"></i><span class="theme-choice-scene"><i></i><i></i><i></i></span><span class="theme-choice-info"><i></i><i></i><i></i></span><i class="theme-choice-deck"></i></span>
      <span class="theme-choice-copy"><strong>${label}</strong><small>${escapeHtml(t("轻透材质与柔和层次", "TRANSLUCENT · SPATIAL"))}</small></span><i class="theme-choice-check" aria-hidden="true">${selected ? "✓" : ""}</i>
    </button>`;
  }).join("");
  const themeControls = musicAppearanceControlsMarkup(style, mode);
  const modeControls = `<aside class="theme-mode-controls" aria-labelledby="theme-mode-title">
    <div class="theme-mode-heading"><small>APPEARANCE</small><h3 id="theme-mode-title">${escapeHtml(t("日夜模式", "Light and dark mode"))}</h3></div>
    ${themeControls}
    <label class="theme-follow-system"><span>${escapeHtml(t("跟随系统", "Follow system"))}</span><input type="checkbox" role="switch" data-follow-system-theme aria-label="${escapeHtml(t("跟随系统日夜模式", "Follow system light and dark mode"))}"${followSystemTheme ? " checked" : ""}></label>
    <p class="theme-mode-hint">${escapeHtml(t("系统切换时跟随，手动选择仍会保留。", "Follow system changes while keeping manual choices."))}</p>
  </aside>`;
  return `<section class="design-family-section" aria-label="${escapeHtml(t("完整主题", "Complete themes"))}"><div class="style-section-heading"><div><small>COMPLETE THEMES</small><h2>${escapeHtml(t("选择主题", "Choose a theme"))}</h2></div></div><div class="design-family-layout"><div class="design-family-grid">${choices}</div>${modeControls}</div></section>`;
}

export function musicStyleMarkup(styleValue: MusicStyle, mode: "day" | "night", followSystemTheme = false): string {
  const style = normalizeMusicStyle(styleValue);
  const modeName = mode === "day" ? dayPaletteLabel(style.dayPalette) : appearanceModeLabel(mode);
  const heading = `<header class="music-style-heading"><div><small>STYLE&nbsp; / &nbsp;APPEARANCE</small><h1 id="music-style-title">STYLE</h1><p>${escapeHtml(t("调整主题、日夜配色和唱片盒外观。", "Customize the theme, day and night colours, and album cases."))}</p></div><span class="style-mode-indicator"><i></i>${modeName}</span></header>`;
  const themeSelector = designFamilyMarkup(style, mode, followSystemTheme);
  const pageStart = `<section class="music-style-page" aria-labelledby="music-style-title">${heading}${themeSelector}`;
  return `${pageStart}<div id="theme-quality-slot" class="style-native-quality"></div></section>`;
}

/** Synchronize live STYLE controls without replacing their DOM or stealing focus. */
export function syncMusicStyleAppearance(
  root: HTMLElement,
  styleValue: MusicStyle,
  mode: "day" | "night",
  followSystemTheme: boolean,
): void {
  const style = normalizeMusicStyle(styleValue);
  for (const preview of root.querySelectorAll<HTMLElement>(".theme-choice-preview")) {
    const palette = stylePalette(style, mode);
    const properties: Record<string, string> = {
      "--mini-bg": palette.bg,
      "--mini-fg": palette.fg,
      "--mini-muted": palette.muted,
      "--mini-line": palette.line,
      "--mini-accent": palette.accent,
      "--mini-panel": palette.panel,
      "--mini-surface": palette.surface,
      "--mini-well": palette.well,
    };
    for (const [property, value] of Object.entries(properties))
      preview.style.setProperty(property, value);
    preview.dataset.previewMode = mode;
  }
  root.querySelectorAll<HTMLButtonElement>("button[data-theme]").forEach((button) =>
    button.setAttribute("aria-pressed", String(button.dataset.theme === mode)),
  );
  root.querySelectorAll<HTMLInputElement>("[data-follow-system-theme]").forEach((control) => {
    control.checked = followSystemTheme;
  });
  syncFutureAppearancePicker(root, style.dayPalette, mode);
  const indicator = root.querySelector<HTMLElement>(".style-mode-indicator");
  if (indicator?.lastChild?.nodeType === Node.TEXT_NODE) indicator.lastChild.textContent = mode === "day" ? dayPaletteLabel(style.dayPalette) : appearanceModeLabel(mode);
}
