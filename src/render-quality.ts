import { trUi } from "./i18n.ts";
import type { WaveQuality } from "./quality-motion";

/** Zero keeps the original display-driven submission policy. */
export const frameRateLimits = [0, 30, 60, 90, 120] as const;

// Explicit sizes are physical pixels. DPI applies only to automatic output.
export const resolutions = ["1280x720", "1600x900", "1920x1080", "2560x1440", "3200x1800", "3840x2160"] as const;
type Resolution = "auto" | (typeof resolutions)[number];
export type ResolutionSettings = Pick<RenderQuality, "renderResolution" | "displayResolution">;
const automatic = { renderResolution: "auto", displayResolution: "auto" } as const;

export function resolutionSettings(value: unknown): ResolutionSettings {
  const v = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const read = (id: unknown): Resolution => resolutions.find(size => size === id) ?? "auto";
  // Old scale and pixelRatio were relative to the previous viewport. Do not
  // silently convert them to a permanent fixed size or multiply a new choice.
  return { renderResolution: read(v.renderResolution), displayResolution: read(v.displayResolution) };
}

/** Rendering budgets and motion tiers; chosen structures and finishes stay separate. */
export type RenderQuality = {
  maxFps: (typeof frameRateLimits)[number];
  wave: WaveQuality;
  modelDetail: "low" | "medium" | "high";
  lighting: "basic" | "high" | "full";
  terminalLight: "off" | "local" | "full";
  renderResolution: Resolution;
  displayResolution: Resolution;
  antialias: "off" | "smaa";
  shadows: number;
  aoSamples: number;
  aoResolution: number;
  depthOfField: number;
  transmission: number;
  anisotropy: number;
};

export const qualityPresets = {
  performance: {
    maxFps: 0,
    wave: "basic",
    modelDetail: "low",
    lighting: "basic",
    terminalLight: "off",
    ...automatic,
    antialias: "off",
    shadows: 1024,
    aoSamples: 0,
    aoResolution: 0.5,
    depthOfField: 0,
    transmission: 0.5,
    anisotropy: 4,
  },
  original: {
    maxFps: 0,
    wave: "reduced",
    modelDetail: "medium",
    lighting: "high",
    terminalLight: "local",
    ...automatic,
    antialias: "off",
    shadows: 2048,
    aoSamples: 32,
    aoResolution: 1,
    depthOfField: 100,
    transmission: 1,
    anisotropy: 16,
  },
  high: {
    maxFps: 0,
    wave: "full",
    modelDetail: "high",
    lighting: "high",
    terminalLight: "full",
    ...automatic,
    antialias: "smaa",
    shadows: 4096,
    aoSamples: 32,
    aoResolution: 1,
    depthOfField: 100,
    transmission: 1,
    anisotropy: 16,
  },
  ultra: {
    maxFps: 0,
    wave: "full",
    modelDetail: "high",
    lighting: "full",
    terminalLight: "full",
    ...automatic,
    antialias: "smaa",
    shadows: 4096,
    aoSamples: 64,
    aoResolution: 1,
    depthOfField: 100,
    transmission: 1,
    anisotropy: 16,
  },
} as const satisfies Record<string, RenderQuality>;
export type QualityPreset = keyof typeof qualityPresets;
export const presetLabels: Record<QualityPreset, string> = {
  performance: trUi("流畅"),
  original: trUi("均衡"),
  high: trUi("高画质"),
  ultra: trUi("极致"),
};

const member = <T>(value: unknown, choices: readonly T[], fallback: T): T =>
  choices.includes(value as T) ? (value as T) : fallback;
const range = (
  value: unknown,
  min: number,
  max: number,
  step: number,
  fallback: number,
) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value / step) * step))
    : fallback;

export function normalizeQuality(
  value: unknown,
  legacyHigh = true,
): RenderQuality {
  const base = qualityPresets.original;
  const v =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  // Older low quality retained full resolution, shadows and transmission.
  const fallback = legacyHigh
    ? base
    : { ...base, aoSamples: 0, depthOfField: 0 };
  return {
    maxFps: member(v.maxFps, frameRateLimits, 0),
    wave: member(
      v.wave,
      ["off", "basic", "reduced", "full"] as const,
      base.wave,
    ),
    modelDetail: member(
      v.modelDetail,
      ["low", "medium", "high"] as const,
      base.modelDetail,
    ),
    lighting: member(
      v.lighting,
      ["basic", "high", "full"] as const,
      base.lighting,
    ),
    terminalLight: member(
      v.terminalLight,
      ["off", "local", "full"] as const,
      base.terminalLight,
    ),
    ...resolutionSettings(v),
    antialias: member(
      v.antialias,
      ["off", "smaa"] as const,
      fallback.antialias,
    ),
    shadows: member(v.shadows, [0, 1024, 2048, 4096], fallback.shadows),
    aoSamples: member(v.aoSamples, [0, 16, 32, 64], fallback.aoSamples),
    aoResolution: member(v.aoResolution, [0.5, 0.75, 1], fallback.aoResolution),
    depthOfField: range(v.depthOfField, 0, 100, 5, fallback.depthOfField),
    transmission: member(
      v.transmission,
      [0.25, 0.5, 0.75, 1],
      fallback.transmission,
    ),
    anisotropy: member(v.anisotropy, [1, 2, 4, 8, 16], fallback.anisotropy),
  };
}

export function matchingPreset(
  quality: RenderQuality,
  independentMotion = false,
): QualityPreset | "custom" {
  return (
    (Object.keys(qualityPresets) as QualityPreset[]).find((key) =>
      Object.entries(qualityPresets[key]).every(
        ([field, value]) => field === "maxFps" || field === "renderResolution" || field === "displayResolution" ||
          (independentMotion && field === "wave") ||
          quality[field as keyof RenderQuality] === value,
      ),
    ) ?? "custom"
  );
}

/** Parse the control by schema, retaining string-valued quality tiers. */
export function withQualityField(current: RenderQuality, key: string, value: string): RenderQuality {
  if (!Object.hasOwn(qualityPresets.original, key)) return normalizeQuality(current);
  const field = key as keyof RenderQuality;
  return normalizeQuality({ ...current, [field]: typeof qualityPresets.original[field] === "number" ? Number(value) : value });
}

/** Keep the camera's framing. A wide or portrait stage fits inside the
 * selected pixel bounds without cropping, stretching or exceeding UHD. */
export function renderDimensions(
  quality: ResolutionSettings,
  width: number,
  height: number,
  stageScale: number,
  deviceRatio: number,
  maxTextureSize: number,
) {
  const positive = (n: number) => Number.isFinite(n) && n > 0 ? n : 1;
  width = positive(width);
  height = positive(height);
  const max = Math.max(1, Math.floor(positive(maxTextureSize)));
  const fit = (size: Resolution) => {
    const [w, h] = (size === "auto" ? "3840x2160" : size).split("x").map(Number);
    const [boundW, boundH] = width >= height ? [w, h] : [h, w];
    // A 16:9 window rounded to whole CSS pixels (e.g. 1366×768) should
    // still select the exact named raster rather than losing a pixel.
    if (size !== "auto" && max >= w && Math.abs(width * boundH - height * boundW) <= Math.max(w, h) / 2)
      return { width: boundW, height: boundH, limited: false };
    const bounds = Math.min(boundW / width, boundH / height);
    const requested = size === "auto" ? positive(stageScale) * positive(deviceRatio) : bounds;
    const ratio = Math.min(requested, bounds, max / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)),
      limited: ratio < requested - .0001 };
  };
  const { renderResolution, displayResolution } = resolutionSettings(quality);
  const display = fit(displayResolution);
  const render = renderResolution === "auto" ? display : fit(renderResolution);
  return {
    ...render, displayWidth: display.width, displayHeight: display.height,
    limited: display.limited || render.limited,
  };
}

/** Small inline previews draw directly to a canvas, not the full stage. */
export function previewDimensions(quality: ResolutionSettings, width: number, height: number, dpr: number, maxSize: number) {
  const size = renderDimensions(quality, width, height, 1, dpr, maxSize);
  const native = renderDimensions(automatic, width, height, 1, dpr, maxSize);
  return { width: Math.min(size.width, native.width), height: Math.min(size.height, native.height) };
}
