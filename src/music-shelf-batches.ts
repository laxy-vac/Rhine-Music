import { DynamicDrawUsage, InstancedBufferAttribute, type BufferGeometry, type InstancedMesh } from "three";
import { hasOnlyPackedRows } from "./music-instance-draw-list.ts";

type Rows = { matrix: InstancedBufferAttribute; color: InstancedBufferAttribute; count: number };
type Storage = { solid: Rows; tail: Rows };

function storage(geometry: BufferGeometry, capacity: number): Storage {
  const create = (key: string) => {
    const matrix = new InstancedBufferAttribute(new Float32Array(capacity * 16), 16).setUsage(DynamicDrawUsage);
    const color = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3).setUsage(DynamicDrawUsage);
    // r183 uploads the private draw geometry before any of its materials
    // render. These attributes follow that geometry's disposal, just like
    // the main packer's instance attributes. Never attach them to the model.
    geometry.setAttribute(`__shelf${key}Matrix`, matrix);
    geometry.setAttribute(`__shelf${key}Color`, color);
    return { matrix, color, count: 0 };
  };
  return { solid: create("Solid"), tail: create("Tail") };
}

function copy(target: InstancedBufferAttribute, source: InstancedBufferAttribute, first: number, count: number) {
  const offset = first * target.itemSize, size = count * target.itemSize;
  target.array.set(source.array.subarray(offset, offset + size));
  // No stale tail is ever read: every admitted draw rewrites its entire prefix.
  target.clearUpdateRanges();
  target.addUpdateRange(0, size);
  target.needsUpdate = true;
}

/** ARRAY has at most two fading ends. Preserve their original order around
 * the central solid run; do not sort in depth or move work across refraction. */
export class MusicShelfBatches {
  private readonly buffers = new WeakMap<BufferGeometry, Storage>();
  private original?: Rows;
  private bank?: Storage;
  private first = 0;

  clear() { this.original = this.bank = undefined; }

  prepare(owner: InstancedMesh, threshold: number): boolean {
    this.clear();
    const { instanceMatrix: matrix, instanceColor: color, count, geometry } = owner;
    if (count < 24 || !color || !hasOnlyPackedRows(geometry) || !owner.visible || owner.frustumCulled ||
        ("previousInstanceMatrix" in owner && owner.previousInstanceMatrix) ||
        matrix.itemSize !== 16 || color.itemSize !== 3 || matrix.count < count || color.count < count ||
        matrix.meshPerAttribute !== 1 || color.meshPerAttribute !== 1 || matrix.normalized || color.normalized ||
        !(matrix.array instanceof Float32Array) || !(color.array instanceof Float32Array)) return false;
    let first = 0, end = count;
    const values = color.array;
    while (first < count && values[3 * first] < threshold) first++;
    while (end > first && values[3 * (end - 1)] < threshold) end--;
    if (end - first < 24 || end - first === count) return false;
    for (let i = first; i < end; i++) {
      const alpha = values[3 * i];
      if (!(alpha >= threshold && alpha <= 2) || values[3 * i + 2] !== 1) return false;
    }
    let bank = this.buffers.get(geometry);
    if (!bank) {
      bank = storage(geometry, matrix.count);
      this.buffers.set(geometry, bank);
    }
    if (bank.solid.matrix.count < count) return false;
    this.bank = bank;
    this.first = first;
    this.original = { matrix, color, count };
    bank.solid.count = end - first;
    bank.tail.count = count - end;
    if (first) {
      copy(bank.solid.matrix, matrix, first, end - first);
      copy(bank.solid.color, color, first, end - first);
    }
    if (end < count) {
      copy(bank.tail.matrix, matrix, end, count - end);
      copy(bank.tail.color, color, end, count - end);
    }
    return true;
  }

  render(mesh: InstancedMesh, draw: (solid: boolean) => void): boolean {
    const rows = this.original, bank = this.bank;
    if (!rows || !bank || rows.count !== mesh.count || rows.matrix !== mesh.instanceMatrix ||
        ("previousInstanceMatrix" in mesh && mesh.previousInstanceMatrix) ||
        rows.color !== mesh.instanceColor || !hasOnlyPackedRows(mesh.geometry)) return false;
    try {
      if (this.first) {
        mesh.count = this.first;
        draw(false);
        mesh.instanceMatrix = bank.solid.matrix;
        mesh.instanceColor = bank.solid.color;
      }
      mesh.count = bank.solid.count;
      draw(true);
      if (bank.tail.count) {
        mesh.instanceMatrix = bank.tail.matrix;
        mesh.instanceColor = bank.tail.color;
        mesh.count = bank.tail.count;
        draw(false);
      }
      return true;
    } finally {
      mesh.instanceMatrix = rows.matrix;
      mesh.instanceColor = rows.color;
      mesh.count = rows.count;
    }
  }
}
