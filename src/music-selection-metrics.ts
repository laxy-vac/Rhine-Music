import type { MusicTrack } from "./music-types";

type Extent = [number, number];

function include(range: Extent, value: number | undefined) {
  if (!value || !Number.isFinite(value)) return;
  if (value < range[0]) range[0] = value;
  if (value > range[1]) range[1] = value;
}

function rangeText([lo, hi]: Extent, format: (value: number) => string) {
  return hi < lo ? "" : hi === lo ? format(lo) : `${format(lo)}–${format(hi)}`;
}

const khz = (value: number) => String(Number((value / 1000).toFixed(1)));

/** One scan for the two panels. In particular, do not sort or spread a large
 * box set on a wheel step. No cross-revision cache: tags can change in place. */
export function selectionMetrics(tracks: readonly MusicTrack[]) {
  const formats = new Set<string>();
  const codecs = new Set<string>();
  const bits: Extent = [Infinity, -Infinity], rates: Extent = [Infinity, -Infinity];
  const bitrate: Extent = [Infinity, -Infinity];
  const headerBits: Extent = [Infinity, -Infinity], headerRates: Extent = [Infinity, -Infinity];
  let duration = 0, discs = 1, lossy = tracks.length > 0;
  for (const track of tracks) {
    const format = track.format.trim();
    if (format) formats.add(format);
    codecs.add(track.codec ? `${track.format} / ${track.codec}` : track.format);
    duration += track.duration;
    discs = Math.max(discs, track.discNumber || 1);
    include(bits, track.bitsPerSample);
    include(rates, track.sampleRate);
    include(bitrate, track.bitrate);
    // A reported depth on a lossy stream is not a source resolution.
    if (track.lossless !== false) {
      lossy = false;
      if ((track.bitsPerSample ?? 0) > 0) include(headerBits, track.bitsPerSample);
    }
    if ((track.sampleRate ?? 0) > 0) include(headerRates, track.sampleRate);
  }
  const depth = rangeText(headerBits, String), rate = rangeText(headerRates, khz);
  const resolution = [depth && `${depth} bit`, rate && `${rate} kHz`].filter(Boolean).join(" / ");
  return {
    duration, discs, lossy,
    summary: [Array.from(formats).join(" / "), resolution].filter(Boolean).join(" · "),
    formats: Array.from(codecs).join(" · "),
    depth: rangeText(bits, v => `${v} bit`),
    rate: rangeText(rates, v => `${khz(v)} kHz`),
    bitrate: rangeText(bitrate, v => `${Math.round(v / 1000)} kbps`),
  };
}
