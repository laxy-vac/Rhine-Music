import type { EqBand, EqMode } from "./audio-processing-model.mjs";

export const limits = {
  frequency: { min: 10, max: 96000, digits: 2 },
  gain: { min: -36, max: 36, digits: 2 },
  q: { min: 0.001, max: 36, digits: 6 },
};
export type BandField = keyof typeof limits;

export function selectedBand(bands: EqBand[], previous?: number) {
  if (!bands.length) return -1;
  if (previous !== undefined && Number.isInteger(previous) && previous >= 0)
    return Math.min(previous, bands.length - 1);
  // Start near the middle of the audible range, without moving or sorting any band.
  const distance = (band: EqBand) => Math.abs(Math.log2(band.frequency / 1000));
  return bands.reduce((best, band, i) => distance(band) < distance(bands[best]) ? i : best, 0);
}

// Graphic bands run left to right, parametric bands top to bottom. Keep the
// other arrow pair usable as well, including when the bank is off screen.
export function bandDestination(mode: EqMode, index: number, count: number, key: string) {
  if (!count) return;
  const forward = mode === "parametric" ? 1 : -1;
  const last = count - 1;
  let step: number;
  switch (key) {
    case "Home": return 0;
    case "End": return last;
    case "ArrowLeft": step = -1; break;
    case "ArrowRight": step = 1; break;
    case "ArrowDown": step = forward; break;
    case "ArrowUp": step = -forward; break;
    case "PageDown": step = forward * 10; break;
    case "PageUp": step = -forward * 10; break;
    default: return;
  }
  return Math.max(0, Math.min(last, index + step));
}

// Index marks under the three readouts follow the same scales as scrubbing.
export function fieldPosition(field: BandField, value: number) {
  const { min, max } = limits[field];
  const boundedValue = Math.max(min, Math.min(max, value));
  return field === "gain" ? (boundedValue - min) / (max - min) : Math.log(boundedValue / min) / Math.log(max / min);
}

function bounded(field: BandField, value: number) {
  const { min, max, digits } = limits[field];
  return Number(Math.min(max, Math.max(min, value)).toFixed(digits));
}

export function nudge(field: BandField, value: number, steps: number) {
  return bounded(field, field === "gain" ? value + steps / 10 : Math.max(limits[field].min, value) * 2 ** (steps / 48));
}

export function scrub(field: BandField, value: number, pixels: number) {
  const { min, max } = limits[field];
  return bounded(field, field === "gain" ? value + pixels / 10 : Math.max(min, value) * (max / min) ** (pixels / 240));
}

export function dbScale(peak: number) {
  return peak > 48 ? 72 : peak > 24 ? 48 : peak > 10 ? 24 : 12;
}

export function plotBounds(width: number, height: number, bands: EqBand[], preamp: number) {
  const peak = bands.reduce((max, band) => Math.max(max, Math.abs(preamp + (band.type >= 2 ? band.gain : 0))), Math.abs(preamp));
  return {
    width, height, left: 38, right: width - 33, top: 26, bottom: height - 26,
    minHz: bands.some(band => band.frequency < 20) ? 10 : 20,
    maxHz: bands.some(band => band.frequency > 20000) ? 96000 : 20000,
    db: dbScale(peak),
  };
}
export type Plot = ReturnType<typeof plotBounds>;

export function hzX(plot: Plot, hz: number) {
  return plot.left + Math.log(hz / plot.minHz) / Math.log(plot.maxHz / plot.minHz) * (plot.right - plot.left);
}

export function dbY(plot: Plot, db: number) {
  return plot.top + (1 - Math.max(-1, Math.min(1, db / plot.db))) / 2 * (plot.bottom - plot.top);
}

// Relative to the original grab, not the edge of the hit target. A vertical drag
// must preserve a typed frequency exactly (and vice versa), even with preamp.
export function dragNode(plot: Plot, band: EqBand, mode: EqMode, dx: number, dy: number) {
  const patch: Partial<EqBand> = {};
  if (band.locked) return patch;
  if (mode === "parametric" && dx) {
    const frequency = band.frequency * (plot.maxHz / plot.minHz) ** (dx / (plot.right - plot.left));
    patch.frequency = bounded("frequency", Math.max(plot.minHz, Math.min(plot.maxHz, frequency)));
  }
  if (band.type >= 2 && dy) patch.gain = bounded("gain", band.gain - dy * 2 * plot.db / (plot.bottom - plot.top));
  return patch;
}
