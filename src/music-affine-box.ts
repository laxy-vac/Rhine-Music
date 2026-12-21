import { Box3 } from "three";
import type { Matrix4 } from "three";

const originalApplyMatrix4 = Box3.prototype.applyMatrix4;

/** Select affine extrema without changing Three's point-expression order. */
export function applyAffineBounds(box: Box3, matrix: Matrix4): Box3 {
  const e = matrix.elements;
  if (box.isEmpty() || e[3] !== 0 || e[7] !== 0 || e[11] !== 0 || e[15] !== 1)
    return originalApplyMatrix4.call(box, matrix);

  const x0 = box.min.x, y0 = box.min.y, z0 = box.min.z;
  const x1 = box.max.x, y1 = box.max.y, z1 = box.max.z;
  const a = e[0], b = e[4], c = e[8], d = e[1], f = e[5];
  const g = e[9], h = e[2], i = e[6], j = e[10];
  // Each bound is one of the original eight corner components, evaluated in
  // the same order. This also handles shear, reflection and zero scale.
  const loX = a * (a < 0 ? x1 : x0) + b * (b < 0 ? y1 : y0) + c * (c < 0 ? z1 : z0) + e[12];
  const hiX = a * (a < 0 ? x0 : x1) + b * (b < 0 ? y0 : y1) + c * (c < 0 ? z0 : z1) + e[12];
  const loY = d * (d < 0 ? x1 : x0) + f * (f < 0 ? y1 : y0) + g * (g < 0 ? z1 : z0) + e[13];
  const hiY = d * (d < 0 ? x0 : x1) + f * (f < 0 ? y0 : y1) + g * (g < 0 ? z0 : z1) + e[13];
  const loZ = h * (h < 0 ? x1 : x0) + i * (i < 0 ? y1 : y0) + j * (j < 0 ? z1 : z0) + e[14];
  const hiZ = h * (h < 0 ? x0 : x1) + i * (i < 0 ? y0 : y1) + j * (j < 0 ? z0 : z1) + e[14];
  if (!Number.isFinite(loX) || !Number.isFinite(hiX) || !Number.isFinite(loY) ||
    !Number.isFinite(hiY) || !Number.isFinite(loZ) || !Number.isFinite(hiZ))
    return originalApplyMatrix4.call(box, matrix);

  box.min.set(loX, loY, loZ);
  box.max.set(hiX, hiY, hiZ);
  return box;
}

/** The render cullers use affine world transforms; other matrices retain Box3. */
export class MusicAffineBox3 extends Box3 {
  override applyMatrix4(matrix: Matrix4): this {
    applyAffineBounds(this, matrix);
    return this;
  }
}
