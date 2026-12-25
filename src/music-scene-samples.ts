import type { Matrix4 } from "three";
import { columnStrength, settlingWave, smooth } from "./motion.ts";

/** MATRIX has integral slot centres and shares half-row edges between neighbours.
 * Keep the exact field in Float64, for one frame only. Off-window returns and
 * fractional coordinates always fall back to direct evaluation. */
export class MatrixSamples {
  private firstLane = 0;
  private firstEdge = 0;
  private readonly stride: number;
  private readonly heights: Float64Array;
  private readonly shoulders: Float64Array;
  private readonly strengths: Float64Array;
  readonly radii: Float64Array;
  readonly onset: Float64Array;

  constructor(lanes: number, rows: number) {
    const stride = this.stride = 2 * rows + 1;
    this.heights = new Float64Array(lanes * stride);
    this.shoulders = new Float64Array(stride);
    this.strengths = new Float64Array(lanes);
    this.radii = new Float64Array((lanes + 1) * stride);
    for (let lane = 0; lane <= lanes; lane++) for (let edge = 0; edge < stride; edge++)
      this.radii[lane * stride + edge] = Math.hypot(edge / 2, lane * 2.2);
    this.onset = this.radii.map(distance => smooth(distance / 1.2));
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
}

/** Same half-angle arithmetic as Three's XYZ quaternion + Matrix4.compose.
 * Only the ordinary instanced row pitches around X; hero/returns keep full poses. */
export function setRowMatrix(m: Matrix4, x: number, y: number, z: number, pitch: number, scale: number) {
  const q = Math.sin(pitch / 2), twice = q + q;
  const c = (1 - q * twice) * scale, s = Math.cos(pitch / 2) * twice * scale;
  m.set(scale, 0, 0, x, 0, c, -s, y, 0, s, c, z, 0, 0, 0, 1);
}
