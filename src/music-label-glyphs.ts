import * as THREE from "three";
import { LABEL_HEIGHT, LABEL_NUMBER, LABEL_WIDTH, paintArchiveLabel } from "./archive-label.ts";
import { shadingOnly } from "./music-transmission-reuse.ts";

const CHARACTERS = "0123456789-";
const CELL_HEIGHT = 160;
const BASELINE = 130;

/** Six 4-bit glyph indices per exact Float32 integer, least significant first.
 * The fourth component is the length (0 = fully painted diagnostic map).
 * Never convert a multi-million record index to a single shader float. */
export function packLabelNumber(text: string, result: THREE.Vector4): THREE.Vector4 {
  const start = LABEL_NUMBER.prefix.length;
  const length = text.length - start;
  if (length < 3 || length > 16) return result.set(0xaaa, 0, 0, 3);
  result.set(0, 0, 0, length);
  for (let i = 0; i < length; i++) {
    const word = Math.floor(i / 6);
    const glyph = CHARACTERS.indexOf(text[start + i]);
    if (glyph < 0) return result.set(0xaaa, 0, 0, 3);
    result.setComponent(word, result.getComponent(word) | (glyph << (4 * (i % 6))));
  }
  return result;
}

/** One immutable generation of the print. The eleven R8 layers have independent
 * mip chains: a slanted or distant number can never sample an adjacent glyph. */
export function createLabelGlyphs(height: number, maxSize: number, anisotropy: number, mark?: HTMLImageElement) {
  const basic = THREE.ShaderLib.basic;
  if (maxSize < Math.max(LABEL_WIDTH, height) || !basic.vertexShader.includes("#include <uv_vertex>") ||
      !basic.fragmentShader.includes("#include <map_fragment>")) return;

  // Read only the small, text-only canvas, once at startup and once after the
  // fonts settle. A restricted canvas falls back to the original paper atlas.
  const strip = document.createElement("canvas");
  const context = strip.getContext("2d", { willReadFrequently: true });
  if (!context?.measureText || !context.getImageData) return;
  context.font = LABEL_NUMBER.font;
  const left = LABEL_NUMBER.x + context.measureText(LABEL_NUMBER.prefix).width;
  const cell = Math.ceil(Math.max(...Array.from(CHARACTERS, char => context.measureText(char).width)));
  if (!(cell > 0 && cell <= 256 && left > LABEL_NUMBER.x && left < LABEL_NUMBER.right)) return;
  strip.width = cell;
  strip.height = CELL_HEIGHT * CHARACTERS.length;
  context.font = LABEL_NUMBER.font;
  context.textAlign = "center";
  for (let i = 0; i < CHARACTERS.length; i++)
    context.fillText(CHARACTERS[i], cell / 2, BASELINE + i * CELL_HEIGHT);
  let pixels: Uint8ClampedArray;
  try { pixels = context.getImageData(0, 0, cell, strip.height).data; }
  catch { return; }
  const alpha = new Uint8Array(cell * strip.height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = pixels[4 * i + 3];
  if (!alpha.some(Boolean)) return;

  const canvas = document.createElement("canvas");
  canvas.width = LABEL_WIDTH;
  canvas.height = height;
  paintArchiveLabel(canvas, undefined, mark, { fit: "contain", prefixOnly: true });
  const paper = new THREE.CanvasTexture(canvas);
  paper.colorSpace = THREE.SRGBColorSpace;
  const digits = new THREE.DataArrayTexture(alpha, cell, CELL_HEIGHT, CHARACTERS.length);
  digits.format = THREE.RedFormat;
  digits.needsUpdate = true;
  for (const texture of [paper, digits]) {
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.anisotropy = anisotropy;
  }

  // Same centered contain transform as the canvas, including tall Punk plates.
  const scale = Math.min(1, height / LABEL_HEIGHT);
  const frame = new THREE.Vector4(
    (1 - scale) / 2 + left * scale / LABEL_WIDTH,
    ((height - LABEL_HEIGHT * scale) / 2 + (LABEL_NUMBER.baseline - BASELINE) * scale) / height,
    cell * scale / LABEL_WIDTH, CELL_HEIGHT * scale / height,
  );
  const width = (LABEL_NUMBER.right - left) * scale / LABEL_WIDTH;
  let references = 1;
  function release() {
    if (--references === 0) { paper.dispose(); digits.dispose(); }
  }
  return {
    paper, digits, frame, width, release,
    retain() {
      references++;
      let held = true;
      return () => { if (held) { held = false; release(); } };
    },
    syncSampling() {
      if (digits.anisotropy === paper.anisotropy) return;
      digits.anisotropy = paper.anisotropy;
      digits.needsUpdate = true;
    },
  };
}

export type MusicLabelGlyphs = NonNullable<ReturnType<typeof createLabelGlyphs>>;

/** Keep the stock basic material's depth, clipping, row tint and output stages.
 * Live materials follow the font generation; a returning label captures its own. */
export function attachLabelGlyphs(material: THREE.MeshBasicMaterial, current: () => MusicLabelGlyphs, number?: THREE.Vector4) {
  const compile = material.onBeforeCompile;
  material.customProgramCacheKey = () => `rhine-label-glyphs-v1-${number ? "single" : "pool"}`;
  material.onBeforeCompile = shadingOnly((shader, renderer) => {
    compile.call(material, shader, renderer);
    shader.uniforms.uRhineDigits = { get value() { return current().digits; } };
    shader.uniforms.uRhineFrame = { get value() { return current().frame; } };
    shader.uniforms.uRhineRunWidth = { get value() { return current().width; } };
    shader.uniforms.uRhineInk = { value: new THREE.Color(LABEL_NUMBER.ink) };
    if (number) shader.uniforms.rhineNumber = { value: number };
    shader.vertexShader = `
      ${number ? "uniform" : "attribute"} highp vec4 rhineNumber;
      uniform highp vec4 uRhineFrame;
      uniform highp float uRhineRunWidth;
      flat out highp uvec4 vRhineCode;
      out highp vec2 vRhineCell;
    ` + shader.vertexShader.replace("#include <uv_vertex>", `#include <uv_vertex>
      vRhineCode = uvec4(rhineNumber);
      float advance = min(uRhineFrame.z, uRhineRunWidth / max(1.0, rhineNumber.w));
      vRhineCell = (vec2(uv.x, 1.0 - uv.y) - uRhineFrame.xy) / vec2(advance, uRhineFrame.w);
    `);
    shader.fragmentShader = `
      uniform highp sampler2DArray uRhineDigits;
      uniform vec3 uRhineInk;
      flat in highp uvec4 vRhineCode;
      in highp vec2 vRhineCell;
    ` + shader.fragmentShader.replace("#include <map_fragment>", `
      #ifdef USE_MAP
        vec4 rhinePrint = texture2D(map, vMapUv);
        // Derivatives before fract/branch avoid coarse seam mips between digits.
        vec2 dx = dFdx(vRhineCell), dy = dFdy(vRhineCell);
        if (vRhineCell.x >= 0.0 && vRhineCell.x < float(vRhineCode.w) &&
            vRhineCell.y >= 0.0 && vRhineCell.y < 1.0) {
          uint column = uint(vRhineCell.x);
          uint word = vRhineCode[column / 6u];
          float layer = float((word >> ((column % 6u) * 4u)) & 15u);
          float ink = textureGrad(uRhineDigits, vec3(fract(vRhineCell.x), vRhineCell.y, layer), dx, dy).r;
          rhinePrint.rgb = mix(rhinePrint.rgb, uRhineInk, ink);
        }
        diffuseColor *= rhinePrint;
      #endif
    `);
  }, compile);
}
