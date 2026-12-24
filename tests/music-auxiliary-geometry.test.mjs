import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { caseGeometry } from './music-layout-fixture.mjs';
import { auxiliaryDepthGap, renderAuxiliaryGeometry } from '../src/music-auxiliary-geometry.ts';
import { MusicInstanceDrawList } from '../src/music-instance-draw-list.ts';
import { MusicSSAOPass } from '../src/music-ssao-pass.ts';
const { applyCaseMaterials } = await import('../src/case-materials.ts');
const { defaultCaseSettings } = await import('../src/case-settings.ts');

async function fixture(t, structure) {
  const { model, dispose } = await caseGeometry(structure);
  const appearance = defaultCaseSettings().appearances[structure];
  applyCaseMaterials(model, appearance);
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(3, 16 / 9, 5, 300);
  const view = (yaw, pitch) => {
    camera.position.setFromSphericalCoords(140, T.MathUtils.degToRad(90 - pitch), T.MathUtils.degToRad(yaw));
    camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  };
  view(-59, 25);
  scene.add(model);
  const shells = model.children.map(part => {
    const mesh = new T.InstancedMesh(part.geometry, part.material, 4);
    mesh.userData = { ...part.userData, musicShell: true };
    mesh.frustumCulled = false;
    mesh.castShadow = ['frame', 'back'].includes(part.userData.casePart);
    for (let i = 0; i < 4; ++i) {
      mesh.setMatrixAt(i, new T.Matrix4().makeRotationX(.02 * i).setPosition(0, -3, -i));
      mesh.setColorAt(i, new T.Color(2 - i / 4, 1, 1));
    }
    scene.add(mesh);
    return mesh;
  });
  scene.updateMatrixWorld();
  const pane = shells.find(m => m.userData.casePart === 'cover');
  const run = draw => renderAuxiliaryGeometry(scene, camera, shells, draw);
  t.after(() => { shells.forEach(m => m.dispose()); dispose(); });
  return { model, scene, camera, view, shells, pane, run, appearance };
}

test('live GLB support proof reduces only native relief, never the colour model, frame, glass, plaque or casters', async t => {
  assert.ok(3840 * .4 * .0008 * auxiliaryDepthGap < .13);
  for (const [structure, expected] of [['rhine', 13540], ['punk', 90428], ['minimal', 0]]) {
    const { shells, run, model, view } = await fixture(t, structure);
    const triangles = meshes => meshes.reduce((n, m) => n + m.geometry.index.count / 3, 0);
    for (const [yaw, pitch] of [[-59, 25], [38, 35]]) {
      view(yaw, pitch);
      const saved = run(() => {
        assert.ok(model.children.every(m => m.visible));
        assert.ok(shells.filter(m => m.castShadow || ['cover', 'label', 'clip', 'spine'].includes(m.userData.casePart))
          .every(m => m.visible));
        assert.equal(triangles(shells.filter(m => !m.visible)), expected);
      });
      assert.equal(saved, 4 * expected);
      assert.ok(shells.every(m => m.visible));
    }
    t.diagnostic(`${structure}: ${expected}/${triangles(shells)} auxiliary triangles saved per full shell`);
  }
});

test('packed ordered subsets can reuse a pane; unmatched returning poses or Bayer masks cannot', async t => {
  const { run, shells, pane } = await fixture(t, 'rhine');
  const ink = shells.find(m => m.userData.casePart === 'ink');
  const list = new MusicInstanceDrawList();
  t.after(() => list.dispose());
  const during = visible => () => assert.equal(ink.visible, visible);
  list.render(shells, mesh => mesh === pane ? [0, 2, 3] : [0, 3], () => {
    assert.equal(run(during(false)), 2 * 13540);
    ink.instanceColor.setX(1, 1.1);
    run(during(true));
    ink.instanceColor.setX(1, pane.instanceColor.getX(2));
    ink.instanceMatrix.setX(1, 3);
    run(during(true));
  });
  assert.equal(ink.count, 4);
  assert.throws(() => run(() => { during(false)(); throw Error('aborted'); }), /aborted/);
  assert.ok(shells.every(m => m.visible));
});

test('customized GLB pieces, holes, hidden backing, emergence, grazing and non-rigid poses fall back', async t => {
  const { model, pane, shells, run, appearance, view } = await fixture(t, 'punk');
  const emblem = shells.find(m => m.userData.casePart === 'emblem');
  const full = () => assert.equal(run(() => assert.ok(shells.every(m => m.visible))), 0);
  assert.equal(run(() => {}), 4 * 90428);
  pane.material.visible = false; full(); pane.material.visible = true;
  pane.instanceColor.setZ(1, 2); full(); pane.instanceColor.setZ(1, 1);
  view(87, 15); full(); view(180, 0); full(); view(38, 35);
  const index = pane.geometry.index;
  pane.geometry.setIndex([0, 1, 2]); full(); pane.geometry.setIndex(index);
  assert.equal(run(() => {}), 4 * 90428);
  applyCaseMaterials(model, { ...appearance, transforms: { emblem: {
    visible: true, offset: [.5, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
  } } });
  assert.equal(run(() => assert.ok(emblem.visible)), 4 * (90428 - 40364));
  applyCaseMaterials(model, appearance);
  assert.equal(run(() => {}), 4 * 90428);
  pane.setMatrixAt(1, new T.Matrix4().makeScale(1, 1, .5)); full();
});

test('flight yaw uses local viewing angle and rejects mirrored, skewed or back-facing panes', async t => {
  const { shells, run, view } = await fixture(t, 'rhine');
  view(20, 25);
  const orbit = new T.Matrix4().makeRotationY(.17).multiply(new T.Matrix4().makeRotationX(-.022));
  const set = m => { for (const mesh of shells) mesh.setMatrixAt(1, m); };
  set(orbit); assert.equal(run(() => {}), 4 * 13540);
  set(orbit.clone().scale(new T.Vector3(-1, 1, 1))); assert.equal(run(() => {}), 0);
  const skew = orbit.clone(); skew.elements[4] += .001;
  set(skew); assert.equal(run(() => {}), 0);
  set(orbit.clone().multiply(new T.Matrix4().makeRotationY(Math.PI))); assert.equal(run(() => {}), 0);
});

test('the production SSAO pass can disable auxiliary substitution independently of sampling and debug modes', async t => {
  const { camera, scene, shells } = await fixture(t, 'rhine');
  const pass = new MusicSSAOPass(scene, camera, 3840, 2160, 64);
  pass.kernelRadius = .18; pass.minDistance = .001; pass.maxDistance = .035;
  pass.auxiliaryShells = () => shells;
  const read = new T.WebGLRenderTarget(3840, 2160), write = read.clone();
  t.after(() => { pass.dispose(); read.dispose(); write.dispose(); });
  let omitted;
  const renderer = {
    autoClear: true, extensions: { has: () => true }, getClearColor: c => c, getClearAlpha: () => 1,
    setClearAlpha() {}, setClearColor() {}, clear() {}, setRenderTarget() {},
    render(obj) { if (obj === scene && scene.overrideMaterial === pass.normalMaterial) omitted = shells.filter(m => !m.visible); },
  };
  function render(expected) {
    omitted = undefined;
    pass.render(renderer, write, read, 0, false);
    assert.equal(pass.auxiliaryTrianglesSaved, expected);
    assert.equal(omitted.reduce((n, m) => n + m.count * m.geometry.index.count / 3, 0), expected);
    assert.ok(shells.every(m => m.visible));
  }
  render(4 * 13540);
  pass.auxiliaryGeometryEnabled = false; render(0);
  pass.adaptiveSampling = true; render(0);
  pass.auxiliaryGeometryEnabled = true; render(4 * 13540);
  pass.output = MusicSSAOPass.OUTPUT.Normal; render(0);
  pass.output = MusicSSAOPass.OUTPUT.Default; pass.minDistance = .0001; render(0);
});
