import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { applyCaseMaterials, registerShellLighting, setCaseGlassFrost, setCaseAlbumOcclusion } from '../src/case-materials.ts';
import { defaultCaseSettings } from '../src/case-settings.ts';
import { MusicArrayAppearance } from '../src/music-array-appearance.ts';
import { MusicInstanceDrawList } from '../src/music-instance-draw-list.ts';
import { MusicReturnDraws } from '../src/music-return-draws.ts';
import { shadingOnly } from '../src/music-transmission-reuse.ts';

function fixture() {
  const geometry = new T.BoxGeometry(), group = new T.Group();
  const pool = new T.InstancedMesh(geometry, new T.MeshPhysicalMaterial(), 4);
  const part = new T.Mesh(geometry, pool.material.clone());
  const appearance = new MusicArrayAppearance(new T.Color());
  const light = {}, settings = defaultCaseSettings().appearances.rhine;
  const rect = { x: 0, y: 0, width: 1, height: 1, z: 0.1 };
  for (const mesh of [part, pool]) {
    mesh.userData = { caseRhineOptics: true, casePart: 'cover', surface: 'Frosted_Polymer',
      caseGlassWindow: rect, caseRhineAlbumWindow: true, caseAlbumWindow: rect };
    mesh.material.onBeforeCompile = shadingOnly(() => {});
    registerShellLighting(mesh.material, light, mesh.userData.surface);
    applyCaseMaterials(mesh, settings);
    setCaseAlbumOcclusion(mesh, true);
  }
  group.add(part);
  group.updateMatrixWorld(true);
  appearance.prepare(pool, true, false);
  const frustum = new T.Frustum().setFromProjectionMatrix(new T.Matrix4());
  const batch = () => new MusicReturnDraws([pool], [{ group }], frustum, appearance);
  assert.equal(batch().has(pool), true, 'matching native finish must use the fast path');
  return { pool, part, appearance, batch, group };
}

test('recheck PBR values and every texture slot, even without needsUpdate', () => {
  const { pool, part, batch } = fixture();
  const m = part.material;
  for (const key of ['specularIntensity', 'sheen', 'sheenRoughness', 'iridescenceIOR', 'anisotropyRotation',
    'dispersion', 'roughness', 'metalness', 'envMapIntensity', 'clearcoat', 'emissiveIntensity']) {
    const old = m[key];
    m[key] += .125;
    assert.equal(batch().has(pool), false, key);
    m[key] = old;
  }
  for (const key of ['specularColor', 'sheenColor', 'color', 'emissive', 'attenuationColor']) {
    m[key].r += .25;
    assert.equal(batch().has(pool), false, key);
    m[key].copy(pool.material[key]);
  }
  for (const key of Object.keys(m).filter(k => k === 'map' || k.endsWith('Map'))) {
    m[key] = new T.Texture();
    assert.equal(batch().has(pool), false, key);
    m[key] = null;
  }
  assert.equal(batch().has(pool), true);
});

test('compare live optics and keep incompatible parts visible', () => {
  const { pool, part, batch, group } = fixture();
  const list = new MusicInstanceDrawList();
  const check = (merged) => {
    const draws = batch(), original = pool.instanceMatrix;
    const renderer = { shadowMap: { render() { assert.ok(part.visible); } } };
    const shadow = renderer.shadowMap.render;
    assert.throws(() => list.render([pool], [1, 3], () => draws.render(renderer, () => {
      assert.equal(pool.count, merged ? 3 : 2);
      assert.equal(part.visible, !merged);
      renderer.shadowMap.render();
      assert.equal(part.visible, !merged);
      throw new Error('stop draw');
    }), draws), /stop draw/);
    assert.ok(part.visible);
    assert.equal(renderer.shadowMap.render, shadow);
    assert.equal(pool.instanceMatrix, original);
    assert.equal(pool.count, 4);
  };
  const version = part.material.version;
  check(true);
  setCaseGlassFrost(group, 1);
  assert.equal(part.material.version, version);
  check(false);
  setCaseGlassFrost(pool, 1);
  check(true);
  setCaseAlbumOcclusion(group, true, .02);
  check(false);
  list.dispose();
});

test('do not infer equivalent lighting from coverage or a matching program key', () => {
  for (const which of ['pool', 'part']) {
    const f = fixture(), m = f[which].material;
    const key = m.customProgramCacheKey;
    m.customProgramCacheKey = () => key.call(m);
    assert.equal(f.batch().has(f.pool), false);
    m.customProgramCacheKey = key;
    m.onBeforeCompile = shadingOnly(() => {});
    assert.equal(f.batch().has(f.pool), false);
  }
  const { pool, batch, appearance } = fixture();
  appearance.prepare(pool, false);
  assert.equal(batch().has(pool), false);
});
