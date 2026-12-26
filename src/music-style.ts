import { uiLanguage } from "./i18n";
import { futureAppearancePickerMarkup, syncFutureAppearancePicker } from "./future-appearance-picker";

// Only registered designs can be selected, restored or benchmarked.
const musicDesigns = ["rhine", "lonetrail"] as const;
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
  return {
    ...defaultMusicStyle,
    design: saved?.design === "lonetrail" ? "lonetrail" : "rhine",
    dayPalette: source?.dayPalette === "original" ? "original" : "soft",
  };
}

export function normalizeDesignProfiles(active: MusicStyle, mode: "day" | "night", saved?: Partial<DesignProfiles>): DesignProfiles {
  function profile(design: MusicDesign, fallback: DesignProfile["mode"]): DesignProfile {
    if (active.design === design) return { style: normalizeMusicStyle(active), mode };
    const other = saved?.[design];
    return {
      style: normalizeMusicStyle({ design, dayPalette: other?.style?.dayPalette }),
      mode: other?.mode === "day" || other?.mode === "night" ? other.mode : fallback,
    };
  }
  return { rhine: profile("rhine", "day"), lonetrail: profile("lonetrail", "night") };
}

const LANG = () => (uiLanguage() === "en" ? "en" : "zh-CN");
const t = (zh: string, en: string) => (LANG() === "en" ? en : zh);

// Renderer inputs only. Changing these would recolour the MATRIX / ARRAY floor,
// trays, lighting and case materials. The UI and window use Access instead.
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
  if (style.design === "lonetrail") return {
    ...RHINE_PALETTES[mode], ...trailPalette[mode],
    accent: mode === "day" ? "#BA5511" : "#E18142",
    surface: mode === "day" ? "#FAF6E8" : "#171516",
    muted: mode === "day" ? "#5F594E" : "#B5AC9D",
  };
  if (mode === "day" && style.dayPalette === "original") return { ...RHINE_ORIGINAL_DAY_PALETTE };
  return { ...RHINE_PALETTES[mode] };
}

// Native title bar and window letterbox must match the CSS canvas, not the scene.
export const accessPalette = {
  day: { bg: "#E8E6E2", fg: "#0D0E0D" },
  night: { bg: "#0B0C0C", fg: "#F5F5F3" },
} as const;

const trailPalette = {
  day: { bg: "#F4EEDB", fg: "#1E191C" },
  night: { bg: "#0A0906", fg: "#F4EEDB" },
} as const;

export function windowPalette(design: MusicDesign, mode: DesignProfile["mode"]) {
  return (design === "lonetrail" ? trailPalette : accessPalette)[mode];
}

export function applyStylePalette(stage: HTMLElement, styleValue: MusicStyle) {
  const style = normalizeMusicStyle(styleValue);
  const root = stage.ownerDocument.documentElement;
  root.dataset.theme = style.design === "lonetrail" ? "lonetrail" : "access";
  root.dataset.mode = stage.dataset.theme === "night" ? "dark" : "light";
  // data-design identifies the existing album-panel / case layout. The visual
  // family can change without moving that DOM, replacing its inputs or focus.
  stage.dataset.design = style.caseStyle;
  stage.dataset.family = style.design;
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

export function musicAppearanceControlsMarkup(style: MusicStyle, mode: "day" | "night") {
  if (style.design === "lonetrail") return `<div class="trail-lights" role="group" aria-label="${t("明暗模式", "Appearance")}">
    <button type="button" data-theme="day" aria-pressed="${mode === "day"}">${t("明", "Light")}</button>
    <button type="button" data-theme="night" aria-pressed="${mode === "night"}">${t("暗", "Dark")}</button>
  </div>`;
  return futureAppearancePickerMarkup(style.dayPalette, mode);
}

function designFamilyMarkup(style: MusicStyle, mode: "day" | "night", followSystemTheme: boolean) {
  const choices = musicDesigns.map(design => {
    const selected = style.design === design;
    const label = design === "lonetrail" ? t("孤星", "Lone Trail") : t("莱茵生命：映像", "Rhine Lab: Reflections");
    return `<button type="button" class="design-family-card${selected ? " is-selected" : ""}" data-style-design="${design}" aria-pressed="${selected}">${escapeHtml(label)}</button>`;
  }).join("");
  return `<header class="design-family-section">
    <div class="design-family-grid" role="group" aria-label="${t("选择主题", "Choose a theme")}">
      ${choices}
    </div>
    <div class="theme-mode-controls">
      ${musicAppearanceControlsMarkup(style, mode)}
      <label class="theme-follow-system"><span>${t("跟随系统", "Follow system")}</span><input type="checkbox" role="switch" data-follow-system-theme aria-label="${t("跟随系统日夜模式", "Follow system light and dark mode")}"${followSystemTheme ? " checked" : ""}></label>
    </div>
  </header>`;
}

export function musicStyleMarkup(styleValue: MusicStyle, mode: "day" | "night", followSystemTheme = false): string {
  return `<section class="music-style-page" aria-label="STYLE">
    ${designFamilyMarkup(normalizeMusicStyle(styleValue), mode, followSystemTheme)}
    <div id="theme-quality-slot" class="style-native-quality"></div>
  </section>`;
}

/** Synchronize live STYLE controls without replacing their DOM or stealing focus. */
export function syncMusicStyleAppearance(
  root: HTMLElement,
  styleValue: MusicStyle,
  mode: "day" | "night",
  followSystemTheme: boolean,
): void {
  const style = normalizeMusicStyle(styleValue);
  root.querySelectorAll<HTMLInputElement>("[data-follow-system-theme]").forEach((control) => {
    control.checked = followSystemTheme;
  });
  if (style.design === "lonetrail") {
    root.querySelectorAll<HTMLButtonElement>(".trail-lights [data-theme]").forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.theme === mode));
    });
  } else syncFutureAppearancePicker(root, style.dayPalette, mode);
}
