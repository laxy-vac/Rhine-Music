import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from 'three';
import ts from 'typescript';
import { MusicArrayAppearance } from '../src/music-array-appearance.ts';
import { shadingOnly } from '../src/music-transmission-reuse.ts';
import { applyCaseMaterials } from '../src/case-materials.ts';
import { defaultCaseSettings } from '../src/case-settings.ts';
import { caseGeometry } from './music-layout-fixture.mjs';

// Node's strip-only loader cannot erase constructor parameter properties.
const sources = new Set(['music-lighting','theme-transition'].map(name => new URL(`../src/${name}.ts`, import.meta.url).href));
const hooks = registerHooks({ load(url, context, next) {
  if (!sources.has(url)) return next(url, context);
  const { source } = next(url, { ...context, format: 'module' });
  return { format: 'module', source: ts.transpileModule(Buffer.from(source).toString(), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText };
} });
const { MusicSelectionLighting } = await import('../src/music-lighting.ts').finally(() => hooks.deregister());

const physical = T.ShaderLib.physical;
const shader = (material, changes = {}) => ({
  shaderID: 'physical', shaderType: material.type, defines: material.defines,
  fragmentShader: physical.fragmentShader, vertexShader: physical.vertexShader, uniforms: {},
  precision: 'highp', shadowMapEnabled: true, shadowMapType: T.PCFShadowMap,
  numDirLightShadows: 1, numPointLightShadows: 0, numSpotLightShadows: 0, ...changes,
});

test('MATRIX and solid/mixed ARRAY keep the entire physical shader except the unlit PCF gate and explicit LOD', async t => {
  const geometry = await caseGeometry('rhine'), rows = new MusicArrayAppearance(new T.Color());
  const light = new MusicSelectionLighting(new T.Scene()), settings = defaultCaseSettings().appearances.rhine;
  t.after(() => { rows.dispose(); geometry.dispose(); });
  for (const part of ['cover', 'frame', 'back']) {
    const object = geometry.model.children.find(o => o.userData.casePart === part);
    const m = object.material.clone(), mesh = new T.InstancedMesh(object.geometry, m, 2);
    mesh.userData = { ...object.userData, musicShell: true };
    m.onBeforeCompile = shadingOnly(s => light.shade(s, object.userData.surface, m));
    applyCaseMaterials(mesh, settings);
    t.after(() => { rows.release(mesh); mesh.dispose(); m.dispose(); });
    for (const [solid, tint] of [[true,false],[true,true],[false,true]]) {
      rows.prepare(mesh, solid, tint);
      const fast = shader(m), ordinary = shader(m, {shadowMapEnabled: false});
      m.onBeforeCompile(fast); m.onBeforeCompile(ordinary);
      assert.equal(fast.vertexShader, ordinary.vertexShader);
      assert.deepEqual(Object.keys(fast.uniforms), Object.keys(ordinary.uniforms));
      const code = fast.fragmentShader;
      assert.match(code, /#define RE_Direct MusicDiffuseDirect/);
      assert.match(code, /vec3 irradiance = saturate\(dot\(geometryNormal, directLight.direction\)\) \* directLight.color;/);
      const gate = /if \( !\( dot\( geometryNormal, directLight\.direction \) < (-[\d.]+) \) \)\s+(?=directLight\.color \*= .*getShadow\( directionalShadowMap)/;
      const epsilon = Number(code.match(gate)?.[1]);
      assert(epsilon < 0 && epsilon > -0.01, 'only strictly negative cosine, keeping a grazing margin');
      const taps = /textureLod\( shadowMap, (vec3\( shadowCoord\.xy \+ vogelDiskSample\( \d, 5, phi \) \* radius, shadowCoord\.z \)), 0\.0 \)/g;
      assert.equal(code.match(taps)?.length, 5);
      // Undo only those two transformations. Includes all colour, alpha, PCF
      // weights, sheen, clearcoat, transmission, row mask and assembly hooks.
      assert.equal(code.replace(gate, '').replace(taps, 'texture( shadowMap, $1 )'), ordinary.fragmentShader
        .replace('#include <lights_fragment_begin>', T.ShaderChunk.lights_fragment_begin)
        .replace('#include <shadowmap_pars_fragment>', T.ShaderChunk.shadowmap_pars_fragment));
    }
  }
});

test('unsupported lighting, nonstandard programs and artwork keep the unmodified Three shadow path', () => {
  const light = new MusicSelectionLighting(new T.Scene()), m = new T.MeshPhysicalMaterial();
  for (const changes of [{precision: 'mediump'}, {shaderType: 'MeshStandardMaterial'}, {shadowMapEnabled: false},
    {shadowMapType: T.VSMShadowMap}, {shadowMapType: T.BasicShadowMap}, {numDirLightShadows: 0},
    {numDirLightShadows: 2}, {numSpotLightShadows: 1}, {numPointLightShadows: 1}, {isRawShaderMaterial: true},
    {defines: {...m.defines, CUSTOM: 1}}, {fragmentShader: '// another hook\n' + physical.fragmentShader},
    {vertexShader: '// another hook\n' + physical.vertexShader}]) {
    const s = shader(m, changes);
    light.shade(s, 'Frosted_Polymer', m);
    assert(s.fragmentShader.includes('#include <lights_fragment_begin>'));
    assert(s.fragmentShader.includes('#include <shadowmap_pars_fragment>'));
  }
  const art = shader(m);
  light.shade(art, 'Album_Print', m);
  assert.equal(art.fragmentShader, physical.fragmentShader);
  m.dispose();
});

test('an unrecognized directional loop or PCF tap disables both transformations together', () => {
  const light = new MusicSelectionLighting(new T.Scene()), m = new T.MeshPhysicalMaterial();
  for (const [name, token] of [['lights_fragment_begin','getShadow( directionalShadowMap'],
    ['shadowmap_pars_fragment','vogelDiskSample( 4, 5, phi )']]) {
    const original = T.ShaderChunk[name];
    try {
      T.ShaderChunk[name] = original.replace(token, 'differentKernel');
      const s = shader(m);
      light.shade(s, 'Ivory_Edges', m);
      assert(s.fragmentShader.includes('#include <lights_fragment_begin>'));
      assert(s.fragmentShader.includes('#include <shadowmap_pars_fragment>'));
    } finally { T.ShaderChunk[name] = original; }
  }
  m.dispose();
});
