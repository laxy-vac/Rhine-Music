import type { Matrix4 } from "three";
import { columnStrength, settlingWave, smooth } from "./motion.ts";
import { fullWaveAtAge, qualityPulseLimit, qualitySelectionWave, type WaveQuality } from "./quality-motion.ts";

type Pulse = { lane: number; row: number; time: number };
const MAX_PULSES = qualityPulseLimit("full");

/** MATRIX has integral slot centres and shares half-row edges between neighbours.
 * Keep the exact field in Float64, for one frame only. Off-window returns can
 * still share pulse radii but never alias the visible height samples. */
export class MatrixSamples {
  private firstLane = 0;
  private firstEdge = 0;
  private readonly stride: number;
  private readonly heights: Float64Array;
  private readonly shoulders: Float64Array;
  private readonly strengths: Float64Array;
  readonly radii: Float64Array;
  readonly onset: Float64Array;
  private readonly radialStride: number;
  private readonly contributions: Float64Array;
  private readonly mirrored: Float64Array;
  private readonly hoverValues: Float64Array;
  private readonly outsideHover: number[] = [];
  private pulses: readonly Pulse[] = [];
  private readonly waves: ReturnType<typeof fullWaveAtAge>[] = [];
  private time = 0;
  private quality: WaveQuality = "off";
  private sharedLane = NaN;

  constructor(lanes: number, rows: number, pulseRows = rows) {
    const stride = this.stride = 2 * rows + 1;
    this.heights = new Float64Array(lanes * stride);
    this.shoulders = new Float64Array(stride);
    this.strengths = new Float64Array(lanes);
    // Selection leads the damped camera. Bound the radius cache separately
    // from the 48-row display, without adding a single rendered occurrence.
    const radial = this.radialStride = 2 * pulseRows + 1;
    this.radii = new Float64Array((lanes + 1) * radial);
    for (let lane = 0; lane <= lanes; lane++) for (let edge = 0; edge < radial; edge++)
      this.radii[lane * radial + edge] = Math.hypot(edge / 2, lane * 2.2);
    this.onset = this.radii.map(distance => smooth(distance / 1.2));
    this.contributions = new Float64Array(MAX_PULSES * this.radii.length);
    this.mirrored = new Float64Array((lanes + 1) * stride);
    this.hoverValues = new Float64Array(this.heights.length);
  }

  begin(lane: number, row: number, shoulder: number, focus: number) {
    this.firstLane = Math.floor(lane + this.strengths.length / 2) - this.strengths.length + 1;
    this.firstEdge = 2 * Math.floor(row) - (this.stride - 1) / 2 + 1;
    for (let i = 0; i < this.strengths.length; i++) this.strengths[i] = columnStrength(this.firstLane + i, focus);
    for (let i = 0; i < this.stride; i++) this.shoulders[i] = settlingWave((this.firstEdge + i) / 2 - shoulder, 26.56);
    this.heights.fill(NaN);
  }

  index(row: number, lane: number): number {
    const col = lane - this.firstLane, edge = row * 2 - this.firstEdge;
    return col >= 0 && col < this.strengths.length && edge >= 0 && edge < this.stride &&
      Number.isInteger(col) && Number.isInteger(edge) ? col * this.stride + edge : -1;
  }

  get(index: number) { return this.heights[index]; }
  set(index: number, height: number) { this.heights[index] = height; }
  rest(index: number) { return this.shoulders[index % this.stride] * this.strengths[Math.floor(index / this.stride)]; }

  prepareField(pulses: readonly Pulse[], time: number, quality: WaveQuality, hover: ReadonlyMap<string, number>) {
    this.pulses = pulses; this.time = time; this.quality = quality;
    this.sharedLane = pulses[0]?.lane ?? NaN;
    this.contributions.fill(NaN, 0, pulses.length * this.radii.length);
    for (let i = 0; i < pulses.length; i++) {
      if (quality === "full" && i < MAX_PULSES) this.waves[i] = fullWaveAtAge(time - pulses[i].time);
      if (pulses[i].lane !== this.sharedLane) this.sharedLane = NaN;
    }
    if (Number.isInteger(this.sharedLane)) this.mirrored.fill(NaN);
    else this.sharedLane = NaN;

    // Decode the few hovered cells once, not a string per sample. A fading
    // hover can leave the window while its returning case is still moving.
    this.outsideHover.length = 0;
    this.hoverValues.fill(0);
    for (const [key, value] of hover) {
      const colon = key.indexOf(":"), lane = Number(key.slice(0, colon)), row = Number(key.slice(colon + 1));
      if (key !== `${lane}:${row}`) continue;
      const index = this.index(row, lane);
      if (index >= 0) this.hoverValues[index] = value;
      else this.outsideHover.push(row, lane, value);
    }
  }

  hover(row: number, lane: number, index: number) {
    if (index >= 0) return this.hoverValues[index];
    const extra = this.outsideHover;
    for (let i = 0; i < extra.length; i += 3) if (extra[i] === row && extra[i + 1] === lane) return extra[i + 2];
    return 0;
  }

  ripple(row: number, lane: number, index: number) {
    // A run of row selections shares an axis of symmetry. Cache the sum only
    // on that axis; mixed-lane pulses still accumulate in chronological order.
    let mirror = -1;
    const offset = Math.abs(lane - this.sharedLane);
    if (index >= 0 && Number.isInteger(offset) && offset <= this.strengths.length) {
      mirror = offset * this.stride + index % this.stride;
      const cached = this.mirrored[mirror];
      if (!Number.isNaN(cached)) return cached;
    }
    let sum = 0;
    for (let i = 0; i < this.pulses.length; i++) {
      const pulse = this.pulses[i], dy = row - pulse.row, dx = lane - pulse.lane;
      const edge = Math.abs(dy * 2), col = Math.abs(dx);
      if (i < MAX_PULSES && Number.isInteger(edge) && edge < this.radialStride &&
          Number.isInteger(col) && col <= this.strengths.length) {
        const radial = col * this.radialStride + edge, key = i * this.radii.length + radial;
        let value = this.contributions[key];
        if (Number.isNaN(value)) {
          const distance = this.radii[radial];
          value = (this.quality === "full" ? this.waves[i](distance) :
            qualitySelectionWave(this.quality, distance, this.time - pulse.time)) * this.onset[radial];
          this.contributions[key] = value;
        }
        sum += value;
      } else {
        const distance = Math.hypot(dy, dx * 2.2);
        sum += qualitySelectionWave(this.quality, distance, this.time - pulse.time) * smooth(distance / 1.2);
      }
    }
    if (mirror >= 0) this.mirrored[mirror] = sum;
    return sum;
  }
}

/** Same half-angle arithmetic as Three's XYZ quaternion + Matrix4.compose.
 * Only the ordinary instanced row pitches around X; hero/returns keep full poses. */
export function setRowMatrix(m: Matrix4, x: number, y: number, z: number, pitch: number, scale: number) {
  const q = Math.sin(pitch / 2), twice = q + q;
  const c = (1 - q * twice) * scale, s = Math.cos(pitch / 2) * twice * scale;
  m.set(scale, 0, 0, x, 0, c, -s, y, 0, s, c, z, 0, 0, 0, 1);
}
