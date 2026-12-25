import { Box3 } from "three";
import type { Matrix4 } from "three";

const originalApplyMatrix4 = Box3.prototype.applyMatrix4;

/** Select affine extrema without changing Three's point-expression order. */
export function applyAffineBounds(box: Box3, matrix: Matrix4): Box3 {
  if (!box.isEmpty() && setAffineBounds(box, box, matrix.elements, 0)) return box;
  return originalApplyMatrix4.call(box, matrix);
}

/** Also accept a live column-major instance buffer. Leave the destination
 * untouched when the usual Box3 / full-matrix fallback is required. */
export function setAffineBounds(target: Box3, box: Box3, e: ArrayLike<number>, offset: number): boolean {
  if (e[offset+3] !== 0 || e[offset+7] !== 0 || e[offset+11] !== 0 || e[offset+15] !== 1) return false;
  const x0 = box.min.x, y0 = box.min.y, z0 = box.min.z;
  const x1 = box.max.x, y1 = box.max.y, z1 = box.max.z;
  const a = e[offset], b = e[offset+4], c = e[offset+8], d = e[offset+1], f = e[offset+5];
  const g = e[offset+9], h = e[offset+2], i = e[offset+6], j = e[offset+10];
  const x = e[offset+12], y = e[offset+13], z = e[offset+14];
  // Each bound is one of the original eight corner components, evaluated in
  // the same order. This also handles shear, reflection and zero scale.
  const loX = a * (a < 0 ? x1 : x0) + b * (b < 0 ? y1 : y0) + c * (c < 0 ? z1 : z0) + x;
  const hiX = a * (a < 0 ? x0 : x1) + b * (b < 0 ? y0 : y1) + c * (c < 0 ? z0 : z1) + x;
  const loY = d * (d < 0 ? x1 : x0) + f * (f < 0 ? y1 : y0) + g * (g < 0 ? z1 : z0) + y;
  const hiY = d * (d < 0 ? x0 : x1) + f * (f < 0 ? y0 : y1) + g * (g < 0 ? z0 : z1) + y;
  const loZ = h * (h < 0 ? x1 : x0) + i * (i < 0 ? y1 : y0) + j * (j < 0 ? z1 : z0) + z;
  const hiZ = h * (h < 0 ? x0 : x1) + i * (i < 0 ? y0 : y1) + j * (j < 0 ? z0 : z1) + z;
  if (!Number.isFinite(loX) || !Number.isFinite(hiX) || !Number.isFinite(loY) ||
    !Number.isFinite(hiY) || !Number.isFinite(loZ) || !Number.isFinite(hiZ)) return false;

  target.min.set(loX, loY, loZ);
  target.max.set(hiX, hiY, hiZ);
  return true;
}

/** The render cullers use affine world transforms; other matrices retain Box3. */
export class MusicAffineBox3 extends Box3 {
  override applyMatrix4(matrix: Matrix4): this {
    applyAffineBounds(this, matrix);
    return this;
  }
}
