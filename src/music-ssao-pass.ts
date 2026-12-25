import { ClampToEdgeWrapping, FrontSide, HalfFloatType, LinearFilter, RedFormat, RGBAFormat, Vector4, VSMShadowMap,
  type Camera, type InstancedMesh, type Matrix4, type PerspectiveCamera, type WebGLRenderer } from "three";
import { SSAOPass } from "three/addons/postprocessing/SSAOPass.js";
import { auxiliaryDepthGap, renderAuxiliaryGeometry } from "./music-auxiliary-geometry.ts";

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

// Spatial, not temporal: every aligned 2x2 footprint visits all entries in Three's
// radially ordered kernel. Each pixel keeps its own depth, normal and coverage,
// including thin edges and the moving ARRAY dissolve. No half-res depth resolve.
const interleavedKernel = /* glsl */ `
  // The ARRAY Bayer mask uses the low bits for its four coverage quartiles.
  // Cross the next bits so even a 25%-visible row visits every phase.
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  ivec2 parity = (pixel ^ (pixel.yx >> 1)) & ivec2(1);
  int phase = parity.x + 2 * parity.y;
  // Project offsets about the current UV. For clip.w = -z, the numerator
  // of deltaUV is linear in the kernel vector, even with a shifted frustum.
  // Transform the three basis vectors once instead of projecting every tap.
  mat3 projectKernel = mat3(
    vec3(0.5 * musicProjection.x, 0.0, 0.0),
    vec3(0.0, 0.5 * musicProjection.y, 0.0),
    vec3(vUv - 0.5 + 0.5 * musicProjection.zw, 1.0)
  ) * (kernelMatrix * kernelRadius);
  vec2 limits = vec2(minDistance, maxDistance) * (cameraFar - cameraNear);
  for (int i = 0; i < KERNEL_SIZE; i += MUSIC_AO_PHASES) {
    vec3 offset = projectKernel * kernel[i + phase];
    float distanceToSample = -viewZ - offset.z;
    vec2 uv = vUv + offset.xy / distanceToSample;
    float delta = distanceToSample + getViewZ(textureLod(tDepth, uv, 0.0).x);
    occlusion += float(delta > limits.x && delta < limits.y);
  }
  occlusion *= float(MUSIC_AO_PHASES) / float(KERNEL_SIZE);
`;

function withInterleavedKernel(shader: string): string {
  const start = shader.indexOf("for ( int i = 0; i < KERNEL_SIZE; i ++ ) {");
  const end = shader.indexOf("gl_FragColor = vec4( vec3( 1.0 - occlusion ), 1.0 );", start);
  if (start < 0 || end < 0 || !shader.includes("mat3 kernelMatrix = mat3( tangent, bitangent, viewNormal );") ||
      !shader.includes("float delta = sampleDepth - realDepth;")) return shader;
  return `uniform vec4 musicProjection;\n${shader.slice(0, start)}
#if MUSIC_AO_PHASES > 1
${interleavedKernel}
#else
${shader.slice(start, end)}
#endif
${shader.slice(end)}`;
}

// The 5x5 box filter is separable. At +/-1.5 texels a linear lookup averages
// the two adjacent taps. The outer product of [2,1,2] retains all 25 weights,
// including the repeated edge texels under CLAMP_TO_EDGE.
const pairedBlur = /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec2 resolution;
varying vec2 vUv;
void main() {
  #if MUSIC_AO_PHASES > 1
    // [1,2,2,2,1]/8 gives the odd and even phases equal mass. A plain
    // 5-wide box overweights the centre phase and leaves a moving grid.
    vec2 h = vec2(4.0 / 3.0) / resolution;
  #else
    vec2 h = vec2(1.5) / resolution;
  #endif
  vec2 d = vec2(h.x, -h.y);
  float corners = texture2D(tDiffuse, vUv - h).r + texture2D(tDiffuse, vUv + h).r
                + texture2D(tDiffuse, vUv - d).r + texture2D(tDiffuse, vUv + d).r;
  float edges = texture2D(tDiffuse, vUv - vec2(h.x, 0.0)).r + texture2D(tDiffuse, vUv + vec2(h.x, 0.0)).r
              + texture2D(tDiffuse, vUv - vec2(0.0, h.y)).r + texture2D(tDiffuse, vUv + vec2(0.0, h.y)).r;
  #if MUSIC_AO_PHASES > 1
    float ao = (9.0 * corners + 6.0 * edges + 4.0 * texture2D(tDiffuse, vUv).r) / 64.0;
  #else
    float ao = (4.0 * corners + 2.0 * edges + texture2D(tDiffuse, vUv).r) / 25.0;
  #endif
  gl_FragColor = vec4(vec3(ao), 1.0);
}`;

/** Keep Three's depth reconstruction, sample kernel and output blending. */
export class MusicSSAOPass extends SSAOPass {
  adaptiveSampling = false;
  auxiliaryShells?: () => readonly InstancedMesh[];
  auxiliaryGeometryEnabled = true;
  auxiliaryTrianglesSaved = 0;
  private readonly sparseShader: boolean;
  private readonly interleavedShader: boolean;
  private readonly projection = new Vector4();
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
    const interleaved = this.sparseShader ? withInterleavedKernel(optimized) : optimized;
    this.interleavedShader = interleaved !== optimized;
    if (this.interleavedShader) this.ssaoMaterial.uniforms.musicProjection = { value: this.projection };
    if (this.sparseShader) this.ssaoMaterial.fragmentShader = interleaved;
    this.selectProjection();
  }

  get usesSparseProjection(): boolean { return this.sparseProjection === true; }

  override render(...args: Parameters<SSAOPass["render"]>): void {
    if (!this.intermediatesReady) this.prepareIntermediates(args[0]);
    this.scalarCopy.value = this.output !== SSAOPass.OUTPUT.Normal;
    this.selectProjection();
    this.selectSampling();
    this.auxiliaryTrianglesSaved = 0;
    const camera = this.camera as PerspectiveCamera;
    if (this.auxiliaryGeometryEnabled && this.auxiliaryShells && this.output === SSAOPass.OUTPUT.Default &&
        this.kernelRadius + auxiliaryDepthGap < this.minDistance * (camera.far - camera.near) &&
        args[0].shadowMap?.type !== VSMShadowMap &&
        !args[4] && !args[0].clippingPlanes?.length && !args[0].xr?.isPresenting && this.normalMaterial.side === FrontSide &&
        this.normalMaterial.depthWrite && this.normalMaterial.depthTest && !this.normalMaterial.clippingPlanes?.length) {
      this.auxiliaryTrianglesSaved = renderAuxiliaryGeometry(this.scene, this.camera, this.auxiliaryShells(), () => super.render(...args));
    } else super.render(...args);
  }

  private selectSampling(): void {
    if (!this.interleavedShader) return;
    const material = this.ssaoMaterial;
    const camera = this.camera as PerspectiveCamera;
    const m = camera.projectionMatrix.elements;
    const size = material.defines.KERNEL_SIZE;
    let phases = 1;
    if (this.adaptiveSampling && this.usesSparseProjection && this.output === SSAOPass.OUTPUT.Default &&
        this.blurMaterial.fragmentShader === pairedBlur && (size === 64 || size === 32) &&
        material.defines.PERSPECTIVE_CAMERA === 1 && camera.near === material.uniforms.cameraNear.value &&
        camera.far === material.uniforms.cameraFar.value && supportsSparseSSAOProjection(camera) &&
        m[2] === 0 && m[6] === 0 && Number.isFinite(camera.far)) {
      // The camera animates after SSAOPass.setSize's projection snapshot.
      // Keep the snapshot intact for the stock and diagnostic paths.
      this.projection.set(m[0], m[5], m[8], m[9]);
      // Eight taps per native pixel cover the whole 32-point kernel after
      // reconstruction. Keep the same pattern for 64-point comparison runs.
      phases = 4;
    }
    if (material.defines.MUSIC_AO_PHASES === phases) return;
    for (const pass of [material, this.blurMaterial]) {
      pass.defines.MUSIC_AO_PHASES = phases;
      pass.needsUpdate = true;
    }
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
    blur.defines.MUSIC_AO_PHASES = 1;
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
