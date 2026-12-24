import assert from 'node:assert/strict';
import test from 'node:test';
import { MusicPresentation } from '../src/music-presentation.ts';
import { MusicPresentation as Camera } from '../src/music-camera.ts';

function archive() {
  const camera = new Camera();
  camera.request('archive');
  camera.update(0, true, true, true);
  const state = { visible: true, interactive: true, selected: [] };
  const presentation = new MusicPresentation({
    archiveReady: () => camera.phase === 'archive',
    archiveInteractive: () => state.interactive && ['archive', 'returning-array'].includes(camera.phase),
    presentationReady: () => camera.phase === 'presented',
    enterCamera: () => camera.request('detail'),
    returnCamera: () => camera.request('archive'),
    select({ index }) { state.selected.push(index); camera.selectionChanged(); },
    hideBrowse(done) { state.visible = false; done(); },
    showBrowse() { state.visible = true; },
    mode() {}, prepareMenu() {}, showMenu() {}, hideMenu(done) { done(); },
  });
  return { presentation, camera, state };
}

test('ArrowDown → Enter → Escape restores 3D picking before the rail settles', () => {
  const { presentation, camera, state } = archive();
  presentation.select({ index: 1 });
  presentation.open();
  assert.equal(presentation.phase, 'selecting');
  assert.equal(state.visible, false);
  presentation.back();
  presentation.update();
  assert.equal(camera.phase, 'returning-array');
  assert.equal(presentation.phase, 'archive'); // scene.onSelect accepts hits only here
  assert.equal(state.visible, true);
  presentation.select({ index: 2 });
  assert.deepEqual(state.selected, [1, 2]);
});

test('a browse-only retarget waits for interactivity, then commits exactly once', () => {
  const { presentation, state } = archive();
  presentation.select({ index: 1 }, true);
  state.interactive = false;
  presentation.select({ index: 2, route: 'archive' }, false);
  presentation.update();
  assert.deepEqual(state.selected, [1]);
  assert.equal(state.visible, false);
  state.interactive = true;
  presentation.update();
  presentation.update();
  assert.deepEqual(state.selected, [1, 2]);
  assert.equal(state.visible, true);
  assert.equal(presentation.phase, 'archive');
});

test('an uncancelled open still needs the fully settled preview', () => {
  const { presentation, camera, state } = archive();
  presentation.select({ index: 1 }, true);
  presentation.update();
  assert.equal(presentation.phase, 'selecting');
  assert.equal(state.visible, false);
  camera.update(.1, true, true, false);
  presentation.update();
  assert.equal(presentation.phase, 'opening');
  assert.equal(camera.phase, 'placing');
});
