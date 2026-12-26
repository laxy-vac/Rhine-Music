import { DynamicDrawUsage, InstancedBufferAttribute } from "three";
import type { BufferGeometry, InstancedMesh } from "three";
import type { MusicReturnDraws } from "./music-return-draws";

type InstanceAttribute = InstancedBufferAttribute & {
  array: { [index: number]: number; readonly length: number; readonly byteLength: number; set(source: ArrayLike<number>, offset?: number): void };
};

type GeometryInstanceAttribute = {
  name: string;
  source: InstanceAttribute;
  packed: InstanceAttribute;
};

type GeometryAttributeSignature = [string, unknown, unknown, number | null];

type MeshBuffers = {
  sourceGeometry: BufferGeometry;
  sourceIndex: BufferGeometry["index"];
  sourceIndexVersion: number | null;
  sourceAttributes: GeometryAttributeSignature[];
  sourceMatrix: InstanceAttribute;
  sourceMatrixArray: InstanceAttribute["array"];
  sourceColor: InstanceAttribute | null;
  sourceColorArray: InstanceAttribute["array"] | null;
  sourcePreviousMatrix: InstanceAttribute | null;
  sourcePreviousMatrixArray: InstanceAttribute["array"] | null;
  capacity: number;
  supported: boolean;
  drawGeometry?: BufferGeometry;
  packedMatrix?: InstanceAttribute;
  packedColor?: InstanceAttribute | null;
  packedPreviousMatrix?: InstanceAttribute | null;
  geometryAttributes: GeometryInstanceAttribute[];
  slotSnapshot?: number[];
};

type MeshRestoreState = {
  mesh: InstancedMesh;
  geometry: BufferGeometry | null;
  instanceMatrix: InstanceAttribute | null;
  instanceColor: InstanceAttribute | null;
  previousInstanceMatrix: InstanceAttribute | null;
  count: number;
};

type MeshWithPreviousMatrix = InstancedMesh & {
  previousInstanceMatrix?: InstanceAttribute | null;
  morphTexture?: unknown;
};

const MATRIX_SENTINEL = "__musicInstanceDrawListMatrix";
const COLOR_SENTINEL = "__musicInstanceDrawListColor";
const PREVIOUS_MATRIX_SENTINEL = "__musicInstanceDrawListPreviousMatrix";

// A range override must never modify the logical geometry shared with the
// selected case, its outgoing copies and shadows. Only private copies qualify.
const packedSources = new WeakMap<BufferGeometry, BufferGeometry>();
export function isPackedDraw(geometry: BufferGeometry, source: BufferGeometry): boolean {
  return geometry !== source && packedSources.get(geometry) === source;
}

/** A subrange of matrices and row colours is sufficient only for a shell
 * without atlas offsets, custom rails or other per-occurrence attributes. */
export function hasOnlyPackedRows(geometry: BufferGeometry): boolean {
  const source = packedSources.get(geometry);
  if (!source || !source.userData.caseOwned || source.groups.length || source.morphAttributes.position) return false;
  for (const name in source.attributes) {
    const attribute = source.attributes[name];
    if (name === "instanceMatrix" || name === "instanceColor" || "isInstancedBufferAttribute" in attribute ||
        "isInterleavedBufferAttribute" in attribute) return false;
  }
  return true;
}

function asInstanceAttribute(value: unknown): InstanceAttribute | null {
  if (!value || typeof value !== "object") return null;
  const attribute = value as InstanceAttribute;
  return attribute.isInstancedBufferAttribute === true ? attribute : null;
}

function sourceAttributeSignature(geometry: BufferGeometry): GeometryAttributeSignature[] {
  const signature: GeometryAttributeSignature[] = [];
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    const candidate = attribute as {
      array?: unknown;
      version?: number;
      isInstancedBufferAttribute?: boolean;
      isInterleavedBufferAttribute?: boolean;
      data?: { array?: unknown; version?: number };
    };
    const array = candidate.array ?? candidate.data?.array;
    const version = candidate.isInstancedBufferAttribute
      ? null
      : candidate.isInterleavedBufferAttribute
        ? candidate.data?.version ?? 0
        : candidate.version ?? 0;
    signature.push([name, attribute, array, version]);
  }
  return signature;
}

function sourceAttributeSignatureMatches(geometry: BufferGeometry, signature: GeometryAttributeSignature[]): boolean {
  const attributes = geometry.attributes;
  let index = 0;

  for (const name in attributes) {
    if (!Object.prototype.hasOwnProperty.call(attributes, name)) continue;
    if (index >= signature.length) return false;

    const attribute = attributes[name]!;
    const candidate = attribute as {
      array?: unknown;
      version?: number;
      isInstancedBufferAttribute?: boolean;
      isInterleavedBufferAttribute?: boolean;
      data?: { array?: unknown; version?: number };
    };
    const array = candidate.array ?? candidate.data?.array;
    const version = candidate.isInstancedBufferAttribute
      ? null
      : candidate.isInterleavedBufferAttribute
        ? candidate.data?.version ?? 0
        : candidate.version ?? 0;
    const entry = signature[index++]!;

    if (entry[0] !== name || entry[1] !== attribute || entry[2] !== array || entry[3] !== version)
      return false;
  }

  return index === signature.length;
}

function makePackedAttribute(source: InstanceAttribute, capacity: number): InstanceAttribute | null {
  if (!Number.isInteger(source.meshPerAttribute) || source.meshPerAttribute !== 1) return null;
  if (!Number.isInteger(source.itemSize) || source.itemSize < 1 || source.count < capacity) return null;
  const ArrayType = source.array.constructor as new (length: number) => InstanceAttribute["array"];
  let array: InstanceAttribute["array"];
  try {
    array = new ArrayType(capacity * source.itemSize);
  } catch {
    return null;
  }
  const packed = new InstancedBufferAttribute(array as never, source.itemSize, source.normalized, 1) as InstanceAttribute;
  packed.name = source.name;
  packed.setUsage(DynamicDrawUsage);
  packed.gpuType = source.gpuType;
  return packed;
}

function copyPackedAttribute(
  source: InstanceAttribute,
  packed: InstanceAttribute,
  slots: readonly number[],
): void {
  const itemSize = source.itemSize, src = source.array, dst = packed.array;
  let start = -1, end = 0;
  for (let drawIndex = 0; drawIndex < slots.length; drawIndex += 1) {
    const sourceOffset = slots[drawIndex] * itemSize;
    const destinationOffset = drawIndex * itemSize;
    for (let component = 0; component < itemSize; component += 1) {
      const destination = destinationOffset + component;
      const value = src[sourceOffset + component];
      if (!Object.is(dst[destination], value)) {
        dst[destination] = value;
        if (start === -1) start = destination;
        end = destination + 1;
      }
    }
  }
  if (end) markRange(packed, start, end);
}

function markRange(packed: InstanceAttribute, start: number, end: number) {
  // Attribute updates can outlive a culled draw. Preserve both ends of any
  // pending range, including changes beyond this frame's compact count.
  for (const range of packed.updateRanges) {
    start = Math.min(start, range.start);
    end = Math.max(end, range.start + range.count);
  }
  packed.clearUpdateRanges();
  packed.addUpdateRange(start, end - start);
  packed.needsUpdate = true;
}

function uniqueAttributeName(geometry: BufferGeometry, base: string): string {
  let name = base;
  let suffix = 0;
  while (geometry.getAttribute(name)) name = `${base}${++suffix}`;
  return name;
}

function hasUnsupportedInterleavedInstanceAttribute(geometry: BufferGeometry): boolean {
  return Object.values(geometry.attributes).some((attribute) => {
    const candidate = attribute as { isInterleavedBufferAttribute?: boolean; data?: { isInstancedInterleavedBuffer?: boolean } };
    return candidate.isInterleavedBufferAttribute === true && candidate.data?.isInstancedInterleavedBuffer === true;
  });
}

// Validate and classify together, without per-mesh closures. An arbitrary
// permutation with the same length as the logical pool still needs packing.
function classify(slots: readonly number[], count: number, capacity: number) {
  if (slots.length > capacity) return "invalid";
  let prefix = true;
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (!Number.isInteger(slot) || slot < 0 || !(slot < count)) return "invalid";
    if (slot !== i) prefix = false;
  }
  return prefix ? "prefix" : "pack";
}

function sameOrder<T>(a: readonly T[], b: readonly T[]) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Temporarily packs nonzero logical instances into the draw prefix. The source
 * meshes remain the authoritative logical pool after every render callback.
 */
export class MusicInstanceDrawList {
  enabled = true;

  private readonly buffers = new Map<InstancedMesh, MeshBuffers>();
  private sequence: InstancedMesh[] = [];
  private states: MeshRestoreState[] = [];
  private rendering = false;

  render(
    meshes: readonly InstancedMesh[],
    slots: readonly number[] | ((mesh: InstancedMesh) => readonly number[]),
    render: () => void,
    returns?: MusicReturnDraws,
    override?: { mesh: InstancedMesh; slots: readonly number[] },
    keepResidentPrefix = false,
  ): void {
    if (this.rendering) {
      render();
      return;
    }

    // The caller rebuilds the array each frame. Keep its ordered identities,
    // not the array reference: a mutable input can also change in place.
    if (!sameOrder(this.sequence, meshes)) {
      const sequence = Array.from(meshes), unique = new Set(sequence);
      this.prune(unique);
      this.sequence = sequence;
      this.states = Array.from(unique, mesh => ({ mesh, geometry: null, instanceMatrix: null,
        instanceColor: null, previousInstanceMatrix: null, count: 0 }));
    }
    if (!this.enabled) {
      render();
      return;
    }
    // Match by source identity AND ordered slot sequence, never by count alone.
    // Normal camera and shadow pools each have a single logical matrix source.
    let first: MeshBuffers | undefined, others: Map<InstanceAttribute, MeshBuffers> | undefined;
    this.rendering = true;
    try {
      for (const state of this.states) {
        const mesh = state.mesh;
        if (!mesh.visible) continue;
        // A single proven subset does not require a callback or copying the
        // common list for every other shell, cover and label on the rack.
        const meshSlots = mesh === override?.mesh ? override.slots : typeof slots === "function" ? slots(mesh) : slots;
        const logicalCount = mesh.count;
        const kind = classify(meshSlots, logicalCount, mesh.instanceMatrix.count);
        if (kind === "invalid") continue;

        // At a rack end the same visible run can happen to start at zero.
        // Switching back to the logical geometry for just that frame creates
        // a second set of VAOs and rebuilds the normal-pass hulls. Repack
        // current values into the existing draw set, never allocate on a prefix.
        const resident = kind === "prefix" && keepResidentPrefix && !returns && meshSlots.length &&
          !mesh.morphTexture && !mesh.geometry.groups.length && !mesh.geometry.morphAttributes.position
          ? this.getBuffers(mesh, true) : null;
        if (kind === "prefix" && !resident && meshSlots.length === logicalCount) continue;

        const geometry = mesh.geometry;
        state.instanceMatrix = mesh.instanceMatrix as InstanceAttribute;
        state.instanceColor = mesh.instanceColor as InstanceAttribute | null;
        state.previousInstanceMatrix = asInstanceAttribute((mesh as MeshWithPreviousMatrix).previousInstanceMatrix);
        state.count = mesh.count;
        state.geometry = geometry; // only fully captured entries need restoring

        if (kind === "prefix" && !resident) {
          mesh.count = meshSlots.length;
          continue;
        }

        const buffers = resident ?? this.getBuffers(mesh);
        if (!buffers?.supported || !buffers.drawGeometry || !buffers.packedMatrix) continue;

        // Tail membership can differ even for parts sharing a slot list. Keep
        // their buffers private and leave unknown per-instance data alone.
        const extend = returns?.has(mesh) && buffers.packedColor && !buffers.packedPreviousMatrix &&
          !buffers.geometryAttributes.length ? returns : undefined;
        const common = extend ? undefined : first?.sourceMatrix === buffers.sourceMatrix ? first : others?.get(buffers.sourceMatrix);
        let matrix = buffers.packedMatrix, color = buffers.packedColor;
        if (common && sameOrder(meshSlots, typeof slots === "function" ? common.slotSnapshot! : slots)) {
          matrix = common.packedMatrix!;
          if (buffers.sourceColor === common.sourceColor) color = common.packedColor;
        } else {
          copyPackedAttribute(buffers.sourceMatrix, matrix, meshSlots);
          if (!common && !extend && mesh !== override?.mesh) {
            // A callback may overwrite its scratch list on the very next mesh.
            if (typeof slots === "function") {
              const snapshot = buffers.slotSnapshot ??= [];
              snapshot.length = meshSlots.length;
              for (let i = 0; i < meshSlots.length; i++) snapshot[i] = meshSlots[i];
            }
            if (!first) first = buffers;
            else (others ??= new Map()).set(buffers.sourceMatrix, buffers);
          }
        }
        if (buffers.sourceColor && color && color === buffers.packedColor)
          copyPackedAttribute(buffers.sourceColor, color, meshSlots);
        if (buffers.sourcePreviousMatrix && buffers.packedPreviousMatrix)
          copyPackedAttribute(buffers.sourcePreviousMatrix, buffers.packedPreviousMatrix, meshSlots);
        for (const attribute of buffers.geometryAttributes)
          copyPackedAttribute(attribute.source, attribute.packed, meshSlots);

        mesh.geometry = buffers.drawGeometry;
        mesh.instanceMatrix = matrix;
        mesh.instanceColor = color ?? null;
        const meshWithPrevious = mesh as MeshWithPreviousMatrix;
        if (buffers.packedPreviousMatrix) meshWithPrevious.previousInstanceMatrix = buffers.packedPreviousMatrix;
        mesh.count = meshSlots.length;
        if (extend && color) {
          const count = extend.append(mesh, mesh.count, matrix, color);
          if (count) {
            markRange(matrix, mesh.count * matrix.itemSize, (mesh.count + count) * matrix.itemSize);
            markRange(color, mesh.count * color.itemSize, (mesh.count + count) * color.itemSize);
            mesh.count += count;
          }
        }
      }

      render();
    } finally {
      for (let index = this.states.length - 1; index >= 0; index -= 1) {
        const state = this.states[index];
        if (!state.geometry) continue;
        state.mesh.geometry = state.geometry;
        state.mesh.instanceMatrix = state.instanceMatrix!;
        state.mesh.instanceColor = state.instanceColor;
        const meshWithPrevious = state.mesh as MeshWithPreviousMatrix;
        if (meshWithPrevious.previousInstanceMatrix !== undefined)
          meshWithPrevious.previousInstanceMatrix = state.previousInstanceMatrix;
        state.mesh.count = state.count;
        state.geometry = state.instanceMatrix = state.instanceColor = state.previousInstanceMatrix = null;
      }
      this.rendering = false;
    }
  }

  dispose(): void {
    if (this.rendering) throw new Error("Cannot dispose the instance draw list during rendering.");
    for (const buffers of this.buffers.values()) this.disposeBuffers(buffers);
    this.buffers.clear();
    this.sequence.length = this.states.length = 0;
  }

  private prune(active: ReadonlySet<InstancedMesh>): void {
    for (const [mesh, buffers] of this.buffers) {
      if (!active.has(mesh)) {
        this.disposeBuffers(buffers);
        this.buffers.delete(mesh);
      }
    }
  }

  private getBuffers(mesh: InstancedMesh, residentOnly = false): MeshBuffers | null {
    const geometry = mesh.geometry;
    const matrix = mesh.instanceMatrix as InstanceAttribute;
    const color = mesh.instanceColor as InstanceAttribute | null;
    const previousMatrix = asInstanceAttribute((mesh as MeshWithPreviousMatrix).previousInstanceMatrix);
    const capacity = matrix.count;
    const indexVersion = geometry.index?.version ?? null;
    let buffers = this.buffers.get(mesh);
    if (residentOnly && (!buffers?.drawGeometry ||
        buffers.drawGeometry.drawRange.start !== geometry.drawRange.start ||
        buffers.drawGeometry.drawRange.count !== geometry.drawRange.count)) return null;

    if (buffers && (
      buffers.sourceGeometry !== geometry ||
      buffers.sourceIndex !== geometry.index ||
      buffers.sourceIndexVersion !== indexVersion ||
      buffers.sourceMatrix !== matrix ||
      buffers.sourceMatrixArray !== matrix.array ||
      buffers.sourceColor !== color ||
      buffers.sourceColorArray !== (color?.array ?? null) ||
      buffers.sourcePreviousMatrix !== previousMatrix ||
      buffers.sourcePreviousMatrixArray !== (previousMatrix?.array ?? null) ||
      buffers.capacity !== capacity ||
      !sourceAttributeSignatureMatches(geometry, buffers.sourceAttributes)
    )) {
      if (residentOnly) return null;
      this.disposeBuffers(buffers);
      this.buffers.delete(mesh);
      buffers = undefined;
    }

    if (buffers) return buffers.supported ? buffers : null;

    const signature = sourceAttributeSignature(geometry);
    const next = this.createBuffers(mesh, signature);
    this.buffers.set(mesh, next);
    return next.supported ? next : null;
  }

  private createBuffers(mesh: InstancedMesh, signature: GeometryAttributeSignature[]): MeshBuffers {
    const sourceGeometry = mesh.geometry;
    const sourceMatrix = mesh.instanceMatrix as InstanceAttribute;
    const sourceColor = mesh.instanceColor as InstanceAttribute | null;
    const sourcePreviousMatrix = asInstanceAttribute((mesh as MeshWithPreviousMatrix).previousInstanceMatrix);
    const capacity = sourceMatrix.count;
    const base: MeshBuffers = {
      sourceGeometry,
      sourceIndex: sourceGeometry.index,
      sourceIndexVersion: sourceGeometry.index?.version ?? null,
      sourceAttributes: signature,
      sourceMatrix,
      sourceMatrixArray: sourceMatrix.array,
      sourceColor,
      sourceColorArray: sourceColor?.array ?? null,
      sourcePreviousMatrix,
      sourcePreviousMatrixArray: sourcePreviousMatrix?.array ?? null,
      capacity,
      supported: false,
      geometryAttributes: [],
    };

    const meshWithPrevious = mesh as MeshWithPreviousMatrix;
    if (meshWithPrevious.morphTexture) return base;
    if (hasUnsupportedInterleavedInstanceAttribute(sourceGeometry)) return base;

    const packedMatrix = makePackedAttribute(sourceMatrix, capacity);
    if (!packedMatrix) return base;
    const packedColor = sourceColor ? makePackedAttribute(sourceColor, capacity) : null;
    if (sourceColor && !packedColor) return base;
    const packedPreviousMatrix = sourcePreviousMatrix ? makePackedAttribute(sourcePreviousMatrix, capacity) : null;
    if (sourcePreviousMatrix && !packedPreviousMatrix) return base;

    const drawGeometry = sourceGeometry.clone();
    const geometryAttributes: GeometryInstanceAttribute[] = [];
    for (const [name, sourceAttribute] of Object.entries(sourceGeometry.attributes)) {
      const instanceAttribute = asInstanceAttribute(sourceAttribute);
      if (!instanceAttribute) continue;
      const packed = makePackedAttribute(instanceAttribute, capacity);
      if (!packed) {
        drawGeometry.dispose();
        return base;
      }
      geometryAttributes.push({ name, source: instanceAttribute, packed });
      drawGeometry.setAttribute(name, packed);
    }

    drawGeometry.setAttribute(uniqueAttributeName(drawGeometry, MATRIX_SENTINEL), packedMatrix);
    if (packedColor)
      drawGeometry.setAttribute(uniqueAttributeName(drawGeometry, COLOR_SENTINEL), packedColor);
    if (packedPreviousMatrix)
      drawGeometry.setAttribute(uniqueAttributeName(drawGeometry, PREVIOUS_MATRIX_SENTINEL), packedPreviousMatrix);

    packedSources.set(drawGeometry, sourceGeometry);
    return {
      ...base,
      supported: true,
      drawGeometry,
      packedMatrix,
      packedColor,
      packedPreviousMatrix,
      geometryAttributes,
    };
  }

  private disposeBuffers(buffers: MeshBuffers): void {
    if (buffers.drawGeometry) {
      packedSources.delete(buffers.drawGeometry);
      buffers.drawGeometry.dispose();
    }
  }
}
