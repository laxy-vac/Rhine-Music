import type { Camera, Matrix4, PerspectiveCamera } from "three";
import { SSAOPass } from "three/addons/postprocessing/SSAOPass.js";

const sampleProjection = /vec4 samplePointNDC = cameraProjectionMatrix \* vec4\( samplePoint, 1\.0 \);[^\n]*\n\s*samplePointNDC \/= samplePointNDC\.w;/;

/** Include asymmetric frusta, but keep arbitrary camera matrices on Three's path. */
export function supportsSparseSSAOProjection(camera: Camera, projection: Matrix4 = camera.projectionMatrix): boolean {
  const m = projection.elements;
  return (camera as PerspectiveCamera).isPerspectiveCamera === true &&
    m[1] === 0 && m[3] === 0 && m[4] === 0 && m[7] === 0 &&
    m[12] === 0 && m[13] === 0 && m[15] === 0 && m[11] === -1 &&
    Number.isFinite(m[0]) && Number.isFinite(m[5]) &&
    Number.isFinite(m[8]) && Number.isFinite(m[9]);
}

/** Keep Three's SSAO passes and samples; specialize only sample XY projection. */
export class MusicSSAOPass extends SSAOPass {
  private readonly sparseShader: boolean;
  private sparseProjection: boolean | undefined;

  constructor(...args: ConstructorParameters<typeof SSAOPass>) {
    super(...args);
    const original = this.ssaoMaterial.fragmentShader;
    const optimized = original.replace(sampleProjection, matched => `
#if MUSIC_SPARSE_PROJECTION == 1
vec4 samplePointNDC = vec4(
  cameraProjectionMatrix[0][0] * samplePoint.x + cameraProjectionMatrix[2][0] * samplePoint.z,
  cameraProjectionMatrix[1][1] * samplePoint.y + cameraProjectionMatrix[2][1] * samplePoint.z,
  0.0, -samplePoint.z);
samplePointNDC /= samplePointNDC.w;
#else
${matched}
#endif`);
    this.sparseShader = optimized !== original;
    // An upstream shader change must preserve rendering rather than patching a
    // different expression. No sample, depth reconstruction or blur is replaced.
    if (this.sparseShader) this.ssaoMaterial.fragmentShader = optimized;
    this.selectProjection();
  }

  get usesSparseProjection(): boolean { return this.sparseProjection === true; }

  override render(...args: Parameters<SSAOPass["render"]>): void {
    this.selectProjection();
    super.render(...args);
  }

  override dispose(): void {
    super.dispose();
    this.ssaoMaterial.dispose();
    this.noiseTexture.dispose();
  }

  private selectProjection(): void {
    if (!this.sparseShader) return;
    // SSAOPass owns a projection snapshot. Guard the matrix it actually samples,
    // preserving its existing resize/animation semantics on the fallback path.
    const projection = this.ssaoMaterial.uniforms.cameraProjectionMatrix.value as Matrix4;
    const sparse = supportsSparseSSAOProjection(this.camera, projection);
    if (sparse === this.sparseProjection) return;
    this.sparseProjection = sparse;
    this.ssaoMaterial.defines.MUSIC_SPARSE_PROJECTION = sparse ? 1 : 0;
    this.ssaoMaterial.needsUpdate = true;
  }
}
