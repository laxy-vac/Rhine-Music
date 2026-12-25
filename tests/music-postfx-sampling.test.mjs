import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { BokehShader } from 'three/addons/shaders/BokehShader.js';
import { MusicSharedDepthBokehPass } from '../src/music-shared-depth-bokeh.ts';
import { MusicSSAOPass } from '../src/music-ssao-pass.ts';
import { foldedBokehShader } from '../src/music-postfx-bokeh.ts';

// Drive Three's real pass graph without opening a context. These checks exercise
// shader selection, uniforms and lifetime; GPU timing and pixels are separate.
function fixture(t, kernel = 64) {
  const camera = new T.PerspectiveCamera(6.15, 16 / 9, 5, 300);
  const scene = new T.Scene();
  const read = new T.WebGLRenderTarget(3840, 2160, { type: T.HalfFloatType });
  const write = read.clone();
  const ao = new MusicSSAOPass(scene, camera, read.width, read.height, kernel);
  const dof = new MusicSharedDepthBokehPass(scene, camera, { focus: 85, aperture: .0003, maxblur: .011 });
  dof.setSize(read.width, read.height);
  dof.setDepthSource(() => ({ target: ao.normalRenderTarget, eligible: ao.enabled }));
  const renderer = {
    autoClear: true, target: null, draws: [], extensions: { has: () => true },
    getClearColor: c => c, getClearAlpha: () => 1, setClearAlpha() {}, setClearColor() {}, clear() {},
    setRenderTarget(target) {
      this.target = target;
      // r183 WebGLTextures sizes a DepthTexture only when it is first bound.
      if (target?.depthTexture) Object.assign(target.depthTexture.image, { width: target.width, height: target.height });
    },
    getRenderTarget() { return this.target; },
    render(object) { this.draws.push({ target: this.target, material: object.material ?? object.overrideMaterial }); },
  };
  t.after(() => { ao.dispose(); dof.dispose(); read.dispose(); write.dispose(); });
  return { ao, dof, camera, scene, read, write, renderer, draw: pass => pass.render(renderer, write, read) };
}

test('AO preserves full-resolution shared depth and all samples across spatial phases', t => {
  for (const [size, phases] of [[64, 4], [32, 4], [16, 1]]) {
    const { ao, draw, renderer, read } = fixture(t, size);
    const depth = ao.normalRenderTarget.depthTexture;
    ao.adaptiveSampling = true;
    draw(ao);
    assert.deepEqual(renderer.draws.map(x => x.target), [ao.normalRenderTarget, ao.ssaoRenderTarget, ao.blurRenderTarget, read]);
    assert.equal(ao.ssaoMaterial.uniforms.tDepth.value, depth);
    assert.equal(ao.normalRenderTarget.depthTexture, depth);
    assert.equal(ao.normalRenderTarget.width, 3840);
    assert.equal(ao.normalRenderTarget.height, 2160);
    assert.equal(ao.ssaoRenderTarget.texture.format, T.RedFormat);
    assert.equal(ao.ssaoMaterial.defines.KERNEL_SIZE, size);
    assert.equal(ao.ssaoMaterial.defines.MUSIC_AO_PHASES, phases);
    assert.equal(ao.blurMaterial.defines.MUSIC_AO_PHASES, phases);
    if (size === 32) assert.equal(size / phases, 8, 'native contact-shadow tap budget');
    const weights = [1, 2, 2, 2, 1];
    function phaseAt(x, y) {
      const a = (x ^ (y >> 1)) & 1, b = (y ^ (x >> 1)) & 1;
      return phases === 4 ? a + 2 * b : (a ^ b) % phases;
    }
    for (let y0 = 0; y0 < 4; y0++) for (let x0 = 0; x0 < 4; x0++) {
      const coverage = new Array(ao.kernel.length).fill(0);
      for (let y = 0; y < 5; ++y) for (let x = 0; x < 5; ++x) {
        const phase = phaseAt(x0 + x, y0 + y);
        for (let i = phase; i < size; i += phases) coverage[i] += weights[x] * weights[y] / 64;
      }
      assert.deepEqual(coverage, Array(size).fill(1 / phases));
      // Every Bayer quartile (fixed low bits) must visit every phase too.
      const quartile = [0, 2].flatMap(y => [0, 2].map(x => phaseAt(x0 + x, y0 + y)));
      assert.equal(new Set(quartile).size, phases);
    }
    const version = ao.ssaoMaterial.version;
    draw(ao);
    assert.equal(ao.ssaoMaterial.version, version, 'no per-frame recompile');
    ao.output = MusicSSAOPass.OUTPUT.Normal;
    draw(ao);
    assert.equal(ao.ssaoMaterial.defines.MUSIC_AO_PHASES, 1);
    assert.equal(ao.copyMaterial.uniforms.musicScalarCopy.value, false);
  }
});

test('animated asymmetric AO uses the current camera, retains stock projection and rejects unsupported matrices', t => {
  const { ao, camera, draw } = fixture(t);
  const snapshot = ao.ssaoMaterial.uniforms.cameraProjectionMatrix.value;
  const original = snapshot.clone();
  ao.adaptiveSampling = true;
  camera.setViewOffset(4096, 2400, 165, 71, 3840, 2160);
  for (const fov of [6.15, 11.4, 31]) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
    draw(ao);
    const [sx, sy, dx, dy] = ao.ssaoMaterial.uniforms.musicProjection.value.toArray();
    assert.equal(ao.ssaoMaterial.defines.MUSIC_AO_PHASES, 4);
    assert.ok(snapshot.equals(original));
    for (const p of [new T.Vector3(-3, 2, -60), new T.Vector3(1, -2, -93)]) {
      const uv = p.clone().applyMatrix4(camera.projectionMatrix).multiplyScalar(.5).addScalar(.5);
      for (const tap of ao.kernel) {
        const offset = tap.clone().multiplyScalar(.18);
        const expected = p.clone().add(offset).applyMatrix4(camera.projectionMatrix).multiplyScalar(.5).addScalar(.5);
        const distance = -p.z - offset.z;
        const u = uv.x + (.5 * sx * offset.x + (uv.x - .5 + .5 * dx) * offset.z) / distance;
        const v = uv.y + (.5 * sy * offset.y + (uv.y - .5 + .5 * dy) * offset.z) / distance;
        assert.ok(Math.abs(u - expected.x) + Math.abs(v - expected.y) < 1e-12);
      }
    }
  }
  camera.projectionMatrix.elements[1] = .02;
  draw(ao);
  assert.equal(ao.ssaoMaterial.defines.MUSIC_AO_PHASES, 1);
  camera.updateProjectionMatrix();
  camera.projectionMatrix.elements[6] = .02;
  draw(ao);
  assert.equal(ao.ssaoMaterial.defines.MUSIC_AO_PHASES, 1);
  camera.updateProjectionMatrix();
  snapshot.elements[3] = .02;
  draw(ao);
  assert.equal(ao.usesSparseProjection, false);
  assert.equal(ao.ssaoMaterial.defines.MUSIC_AO_PHASES, 1);
});

test('AO falls back on incompatible filtering and releases the kernel resources', t => {
  const { ao, draw } = fixture(t);
  ao.ssaoRenderTarget.texture.magFilter = T.NearestFilter;
  ao.adaptiveSampling = true;
  draw(ao);
  assert.equal(ao.ssaoMaterial.defines.MUSIC_AO_PHASES, 1);
  assert.equal(ao.ssaoRenderTarget.texture.format, T.RGBAFormat);
  const released = new Set();
  for (const obj of [ao.ssaoMaterial, ao.noiseTexture, ao.normalRenderTarget, ao.ssaoRenderTarget, ao.blurRenderTarget]) {
    obj.addEventListener('dispose', () => released.add(obj));
  }
  t.after(() => assert.equal(released.size, 5));
});

test('4K AO fuses the existing 5x5 filter and softened multiply without touching shared depth', t => {
  const { ao, draw, renderer, read, write } = fixture(t, 32);
  read.depthBuffer = write.depthBuffer = false;
  ao.adaptiveSampling = true;
  const soft = 'gl_FragColor = vec4(mix(vec3(1.0), texel.rgb, 0.22), texel.a);';
  ao.copyMaterial.fragmentShader = ao.copyMaterial.fragmentShader.replace('gl_FragColor = opacity * texel;', soft);
  const depth = ao.normalRenderTarget.depthTexture;
  const check = expected => {
    renderer.draws.length = 0;
    draw(ao);
    assert.equal(ao.usedFusedContactBlur, expected);
    assert.deepEqual(renderer.draws.map(x => x.target), expected
      ? [ao.normalRenderTarget, ao.ssaoRenderTarget, read]
      : [ao.normalRenderTarget, ao.ssaoRenderTarget, ao.blurRenderTarget, read]);
    assert.equal(ao.ssaoMaterial.defines.KERNEL_SIZE, 32);
    assert.equal(ao.ssaoMaterial.defines.MUSIC_AO_PHASES, 4);
    assert.equal(ao.normalRenderTarget.depthTexture, depth);
    return renderer.draws.at(-1).material;
  };
  const merged = check(true);
  assert.equal(merged.uniforms.tDiffuse.value, ao.ssaoRenderTarget.texture);
  assert.equal(merged.blending, T.CustomBlending);
  for (const field of ['blendSrc', 'blendDst', 'blendEquation', 'blendSrcAlpha', 'blendDstAlpha', 'blendEquationAlpha',
    'transparent', 'depthTest', 'depthWrite']) assert.equal(merged[field], ao.copyMaterial[field]);
  assert.equal(merged.defines.MUSIC_AO_PHASES, 4);
  assert.ok(merged.fragmentShader.includes(soft));
  assert.match(merged.fragmentShader, /unpackHalf2x16\(packHalf2x16\(vec2\(musicFilteredAO\(\)/);
  const kernel = /float musicFilteredAO\(\) \{[\s\S]*?\n\}/;
  const filter = merged.fragmentShader.match(kernel)[0];
  assert.equal(filter, ao.blurMaterial.fragmentShader.match(kernel)[0]);
  assert.equal((merged.fragmentShader.replace(filter, '').match(/texture2D\(/g) ?? []).length, 0);
  assert.equal(check(true), merged);
  ao.fuseContactBlur = false;
  assert.equal(check(false), ao.copyMaterial);
  assert.equal(ao.copyMaterial.uniforms.tDiffuse.value, ao.blurRenderTarget.texture);
  ao.fuseContactBlur = true;
  read.viewport.z--; check(false); read.viewport.z++;
  read.setSize(2133, 1199); check(false);
  ao.setSize(2133, 1199);
  assert.equal(check(true), merged);
  assert.deepEqual(merged.uniforms.resolution.value.toArray(), [2133, 1199]);
  ao.copyMaterial.fragmentShader += '\n// changed externally';
  check(false);
  let released = 0;
  merged.addEventListener('dispose', () => ++released);
  t.after(() => assert.equal(released, 1));
});

test('AO fusion falls back on unsupported output and restores temporary visibility after failures', t => {
  const { ao, scene, renderer, read, write, draw } = fixture(t, 32);
  read.depthBuffer = false;
  ao.adaptiveSampling = true;
  const line = new T.Line();
  scene.add(line);
  t.after(() => { line.geometry.dispose(); line.material.dispose(); });
  ao.render(renderer, write, read, 0, true);
  assert.equal(ao.usedFusedContactBlur, false);
  ao.output = MusicSSAOPass.OUTPUT.Blur;
  draw(ao);
  assert.equal(ao.usedFusedContactBlur, false);
  ao.output = MusicSSAOPass.OUTPUT.Default;
  renderer.render = object => {
    assert.equal(object, scene);
    assert.equal(line.visible, false);
    throw Error('synthetic normal failure');
  };
  assert.throws(() => draw(ao), /synthetic normal failure/);
  assert.equal(line.visible, true);
  assert.equal(scene.overrideMaterial, null);
  assert.equal(renderer.autoClear, true);
  assert.equal(ao.usedFusedContactBlur, false);
});

test('Bokeh requires matching native depth and linear HDR; disabling it restores the exact original source', t => {
  const { ao, dof, draw, renderer, read } = fixture(t);
  const original = dof.materialBokeh.fragmentShader;
  const packed = dof.uniforms.tDepth.value;
  draw(dof);
  assert.equal(dof.materialBokeh.defines.DEPTH_PACKING, 1, 'uninitialized depth must fall back');
  assert.equal(dof.materialBokeh.fragmentShader, original);
  draw(ao);
  dof.adaptiveSampling = true;
  draw(dof);
  assert.equal(dof.materialBokeh.defines.DEPTH_PACKING, 0);
  assert.match(dof.materialBokeh.fragmentShader, /musicSmallDisk/);
  assert.equal(dof.uniforms.tDepth.value, packed);
  read.texture.minFilter = T.NearestFilter;
  draw(dof);
  assert.equal(dof.materialBokeh.fragmentShader, original);
  read.texture.minFilter = T.LinearFilter;
  draw(dof);
  dof.adaptiveSampling = false;
  draw(dof);
  assert.equal(dof.materialBokeh.fragmentShader, original);
  dof.adaptiveSampling = true;
  ao.setSize(1920, 1080);
  draw(dof);
  assert.equal(dof.materialBokeh.defines.DEPTH_PACKING, 1);
  assert.equal(dof.materialBokeh.fragmentShader, original);
  assert.equal(renderer.autoClear, true);
  const incompatible = original.replace('vec2 dofblur9', 'vec2 changedRing');
  assert.equal(foldedBokehShader(incompatible), incompatible);
});

test('Bokeh restores the packed depth binding even on a failed draw', t => {
  const { dof, draw, renderer, ao } = fixture(t);
  const packed = dof.uniforms.tDepth.value;
  draw(ao);
  dof.adaptiveSampling = true;
  renderer.render = () => {
    assert.equal(dof.uniforms.tDepth.value, ao.normalRenderTarget.depthTexture);
    throw Error('synthetic draw failure');
  };
  assert.throws(() => draw(dof), /synthetic draw failure/);
  assert.equal(dof.uniforms.tDepth.value, packed);
});

test('shared Bokeh avoids duplicate clears but handles manual and partial auto-clear policies', t => {
  const { dof, draw, renderer, ao, write } = fixture(t, 32);
  draw(ao);
  let explicitClears = 0;
  renderer.clear = () => explicitClears++;
  renderer.autoClearColor = true;
  renderer.autoClearDepth = false;
  write.depthBuffer = false;
  draw(dof);
  assert.equal(explicitClears, 0);
  write.depthBuffer = true;
  draw(dof);
  assert.equal(explicitClears, 1);
  renderer.autoClearDepth = true;
  draw(dof);
  assert.equal(explicitClears, 1);
  renderer.autoClearColor = false;
  draw(dof);
  assert.equal(explicitClears, 2);
  renderer.autoClearColor = true;
  renderer.autoClear = false;
  draw(dof);
  assert.equal(explicitClears, 3);
});

function footprint(samples) {
  const out = new Float64Array(25);
  for (const [x, y, w] of samples) {
    for (let j = -2; j <= 2; ++j) for (let i = -2; i <= 2; ++i) {
      out[(j + 2) * 5 + i + 2] += w * Math.max(0, 1 - Math.abs(i - x)) * Math.max(0, 1 - Math.abs(j - y));
    }
  }
  return out;
}

function foldedFootprint(r) {
  const turns = (a, b, w) => [[a, b, w], [-b, a, w], [-a, -b, w], [b, -a, w]];
  if (r <= 1) return footprint(turns(.6787588744 * r, .3051435646 * r, .25));
  const [a, b, c, d, e, f] = [1, .7, .925, .8325, .725, .5075].map(x => Math.max(0, r * x - 1));
  const x = 20.17 * r, xy = 8.491875 * r * r;
  const h = 2 * (a + b) + 4 * (c + d + e + f);
  const j = 4 * r * (.375 * c + .3375 * d + .725 * e + .5075 * f);
  const k = 4 * (e * e + f * f);
  const center = 41 - 2 * x + xy + 2 * (h - j) + k;
  const left = [.5 * (x - xy - 2 * h + 3 * j - 2 * k), .25 * (xy - 4 * j + 4 * k), .25 * (j - 2 * k)];
  const right = [.5 * (h - j + k), .25 * (j - 2 * k), .25 * k];
  return footprint([[0, 0, center / 41], ...left.flatMap((w, i) => {
    const total = w + right[i];
    return turns(1 + right[i] / Math.max(total, 1e-6), i, total / 41);
  })]);
}

test('4/13 reads reproduce all 25 impulse coefficients of Three’s live 41-tap lens across both branch boundaries', () => {
  const pattern = /vec2\(\s*([-\d.]+),\s*([-\d.]+)\s*\) \* aspectcorrect \) \* dofblur(\d?)/g;
  const taps = [...BokehShader.fragmentShader.matchAll(pattern)].map(([, x, y, scale]) => {
    const gain = (scale ? Number(scale) / 10 : 1) / .4;
    return [Number(x) * gain, Number(y) * gain];
  });
  taps.push([0, 0]);
  assert.equal(taps.length, 41);
  for (let i = 0; i <= 512; ++i) {
    const radius = i / 256;
    const stock = footprint(taps.map(([x, y]) => [x * radius, y * radius, 1 / 41]));
    const folded = foldedFootprint(radius);
    for (let j = 0; j < stock.length; ++j) assert.ok(Math.abs(stock[j] - folded[j]) < 1e-9, `r=${radius}, tap=${j}`);
  }
});
