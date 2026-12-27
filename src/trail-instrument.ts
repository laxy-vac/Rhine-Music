import type * as THREE from "three";

/** Entries are real, unique catalog keys. Textures are borrowed from the stage. */
export type TrailSlot = {
  key: string;
  offset: number;
  ordinal: number;
  texture: THREE.Texture | null;
};

/** CSS viewport dimensions, time in seconds and incremental selection travel. */
export type TrailFrame = {
  width: number;
  height: number;
  night: boolean;
  reduced: boolean;
  contact: boolean;
  fusion: boolean;
  time: number;
  dt: number;
  shift: number;
  slots: readonly TrailSlot[];
  total: number;
  /** A pointer sighting is a transient highlight, not the catalog cursor. */
  sighted?: string;
  /** Back print is owned by the desk and sits behind all interactive geometry. */
  plate?: THREE.Texture;
};

export interface TrailInstrument {
  /** Render in the supplied scissor. Request more frames only during motion. */
  render(renderer: THREE.WebGLRenderer, frame: TrailFrame): boolean;
  /** Top-left origin, normalized within the same viewport. Returns a slot offset. */
  pick(x: number, y: number): number | null;
  dispose(): void;
}
