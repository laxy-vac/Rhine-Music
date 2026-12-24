import { REVISION } from "three";

// Fold r183's 41 bilinear samples *at the same pixel's depth*. Unlike blurring
// a reduced colour image this preserves the sharp cover and thin glass edges.
// Explicit LOD is important inside non-uniform branches of a fragment shader.
const foldedKernel = /* glsl */ `
vec4 musicColor(vec2 uv) { return textureLod(tColor, uv, 0.0); }

vec3 musicQuarterTurns(vec2 texel, vec2 p) {
  vec2 a = texel * p;
  vec2 b = texel * vec2(-p.y, p.x);
  return musicColor(vUv + a).rgb + musicColor(vUv - a).rgb
       + musicColor(vUv + b).rgb + musicColor(vUv - b).rgb;
}

vec3 musicSmallDisk(vec2 texel, float r) {
  // x,y are absolute offsets normalized to the .4 outer radius. For r <= 1,
  // the 3x3 footprint depends only on E[x] and E[xy] by rotational symmetry.
  // Choose one point per quadrant: a+b=2E[x], ab=E[xy].
  if (r <= 1.0) {
    return 0.25 * musicQuarterTurns(texel, r * vec2(0.6787588744, 0.3051435646));
  }

  // For 1 < r <= 2 each axis distributes to offsets 0,1,2 with weights
  // [1-t+h, t-2h, h], t=r*x, h=max(0,t-1). Only six abscissae can cross
  // the first texel. Sum their hinge, mixed and joint moments analytically.
  float x = 20.17 * r;
  float xy = 8.491875 * r * r;
  vec2 axial = max(vec2(1.0, 0.7) * r - 1.0, 0.0);
  vec4 h = max(vec4(0.925, 0.8325, 0.725, 0.5075) * r - 1.0, 0.0);
  float hx = 2.0 * (axial.x + axial.y) + 4.0 * dot(h, vec4(1.0));
  float hxy = 4.0 * r * dot(h, vec4(0.375, 0.3375, 0.725, 0.5075));
  float hh = 4.0 * dot(h.zw, h.zw);

  // Each of the four quadrants needs three adjacent pairs, plus one shared
  // centre. Sample each pair at its weighted centroid (13 linear reads).
  float center = 41.0 - 2.0*x + xy + 2.0*(hx - hxy) + hh;
  float w20 = 0.5 * (hx - hxy + hh);
  float w12 = 0.25 * (hxy - 2.0*hh);
  float w22 = 0.25 * hh;
  vec3 weights = vec3(0.5 * (x - xy - hx + 2.0*hxy - hh),
                      0.25 * (xy - 3.0*hxy + 2.0*hh), w12 + w22);
  vec3 p = 1.0 + vec3(w20, w12, w22) / max(weights, vec3(1e-6));
  return (center * musicColor(vUv).rgb
        + weights.x * musicQuarterTurns(texel, vec2(p.x, 0.0))
        + weights.y * musicQuarterTurns(texel, vec2(p.y, 1.0))
        + weights.z * musicQuarterTurns(texel, vec2(p.z, 2.0))) / 41.0;
}
`;

export function foldedBokehShader(source: string): string {
  const lookup = "texture2D( tColor,";
  const main = "void main() {";
  const rings = "vec2 dofblur9 = dofblur * 0.9;";
  if (REVISION !== "183" || !source.includes(main) || !source.includes(rings) ||
      source.split(lookup).length !== 42 || !source.includes("gl_FragColor = col / 41.0;")) return source;
  return source.replaceAll(lookup, "musicColor(")
    .replace(main, `${foldedKernel}\n${main}`)
    .replace(rings, /* glsl */ `
      vec2 size = vec2(textureSize(tColor, 0));
      float radius = 0.4 * abs(dofblur.x) * size.x;
      if (radius <= 2.0) {
        gl_FragColor = vec4(musicSmallDisk(1.0 / size, radius), 1.0);
        return;
      }
      ${rings}`);
}
