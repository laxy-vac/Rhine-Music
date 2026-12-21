import { ClampToEdgeWrapping, HalfFloatType, LinearFilter, RedFormat, RGBAFormat,
  type Camera, type Matrix4, type PerspectiveCamera, type WebGLRenderer } from "three";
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

// The 5x5 box filter is separable. At +/-1.5 texels a linear lookup averages
// the two adjacent taps. The outer product of [2,1,2] retains all 25 weights,
// including the repeated edge texels under CLAMP_TO_EDGE.
const pairedBlur = /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec2 resolution;
varying vec2 vUv;
void main() {
  vec2 h = vec2(1.5) / resolution;
  vec2 d = vec2(h.x, -h.y);
  float corners = texture2D(tDiffuse, vUv - h).r + texture2D(tDiffuse, vUv + h).r
                + texture2D(tDiffuse, vUv - d).r + texture2D(tDiffuse, vUv + d).r;
  float edges = texture2D(tDiffuse, vUv - vec2(h.x, 0.0)).r + texture2D(tDiffuse, vUv + vec2(h.x, 0.0)).r
              + texture2D(tDiffuse, vUv - vec2(0.0, h.y)).r + texture2D(tDiffuse, vUv + vec2(0.0, h.y)).r;
  float ao = (4.0 * corners + 2.0 * edges + texture2D(tDiffuse, vUv).r) / 25.0;
  gl_FragColor = vec4(vec3(ao), 1.0);
}`;

/** Keep Three's depth reconstruction, sample kernel and output blending. */
export class MusicSSAOPass extends SSAOPass {
  private readonly sparseShader: boolean;
  private sparseProjection: boolean | undefined;
  private intermediatesReady = false;
  private readonly scalarCopy = { value: true };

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
    // different expression.
    if (this.sparseShader) this.ssaoMaterial.fragmentShader = optimized;
    this.selectProjection();
  }

  get usesSparseProjection(): boolean { return this.sparseProjection === true; }

  override render(...args: Parameters<SSAOPass["render"]>): void {
    if (!this.intermediatesReady) this.prepareIntermediates(args[0]);
    this.scalarCopy.value = this.output !== SSAOPass.OUTPUT.Normal;
    this.selectProjection();
    super.render(...args);
  }

  private prepareIntermediates(renderer: WebGLRenderer): void {
    this.intermediatesReady = true;
    const raw = this.ssaoRenderTarget.texture;
    const blur = this.blurMaterial;
    const copy = this.copyMaterial;
    const source = "vec4 texel = texture2D( tDiffuse, vUv );";
    if (raw.minFilter !== LinearFilter || raw.magFilter !== LinearFilter ||
        raw.wrapS !== ClampToEdgeWrapping || raw.wrapT !== ClampToEdgeWrapping ||
        !blur.fragmentShader.includes("result / ( 5.0 * 5.0 )") ||
        !blur.fragmentShader.includes("texture2D( tDiffuse, vUv + offset ).r")) return;

    blur.fragmentShader = pairedBlur;
    blur.needsUpdate = true;
    // Only these two fullscreen intermediates are scalar. The normal target
    // and its depth texture are still required by the geometry and bokeh passes.
    const targets = [this.ssaoRenderTarget, this.blurRenderTarget];
    const singleChannel = renderer.extensions.has("EXT_color_buffer_float") &&
      targets.every(t => t.texture.type === HalfFloatType && t.texture.format === RGBAFormat) &&
      copy.fragmentShader.includes(source);
    for (const target of targets) {
      target.depthBuffer = false;
      if (singleChannel) target.texture.format = RedFormat;
    }
    this.ssaoMaterial.depthTest = this.ssaoMaterial.depthWrite = false;
    blur.depthTest = blur.depthWrite = false;
    if (singleChannel) {
      // The same CopyShader can also visualize the RGB normal target.
      copy.uniforms.musicScalarCopy = this.scalarCopy;
      copy.fragmentShader = "uniform bool musicScalarCopy;\n" + copy.fragmentShader.replace(
        source, `${source}\nif (musicScalarCopy) texel = texel.rrra;`);
      copy.needsUpdate = true;
    }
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
