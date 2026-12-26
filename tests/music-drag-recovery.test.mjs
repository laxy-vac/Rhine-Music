import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from 'three';
import ts from 'typescript';
import { fileLocation, setMusicAlbums } from '../src/data.ts';
import { MusicPlacementMotion, MusicPresentation as Camera } from '../src/music-camera.ts';
import { MusicMatrixDrag } from '../src/music-matrix-drag.ts';
import { MusicPresentation } from '../src/music-presentation.ts';
import { MusicPresentedCases } from '../src/music-presented-cases.ts';

// Resolve the scene just as in the other headless Three tests. Only parameter
// properties need transpilation; no canvas renderer, asset loader or audio host.
const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(src) && /^\.\/[\w-]+$/.test(id)) id += '.ts';
    if (id === './asset-url.ts') return { shortCircuit: true, url: 'data:text/javascript,export const assetUrl=path=>path' };
    return next(id, context);
  },
  load(url, context, next) {
    if (!url.startsWith(src) || !/\/(scene|theme-transition|music-lighting|music-paper-atlas-upload|music-frame-submit-queue)\.ts$/.test(url))
      return next(url, context);
    const { source } = next(url, { ...context, format: 'module' });
    return { format: 'module', source: ts.transpileModule(Buffer.from(source).toString(), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText };
  },
});
const { ArchiveScene } = await import('../src/scene.ts');
const { musicApplication } = await import('../src/music-application-state.ts');
const { getMusicCatalogVersion } = await import('../src/music-catalog.ts');
const { visibleCell, poolCell } = await import('../src/archive-loop.ts');
const { musicSpatialCell, musicShelfPoolCell } = await import('../src/music-spatial-layout.ts');
hooks.deregister();

function archive(t, layout = 'array') {
  setMusicAlbums(['a', 'b'].map(id => ({ id, title: id, artist: 'Fixture', genreId: 'g', rawGenres: [], folder: '', tracks: [] })));
  musicApplication.configureView({ layout, show: 'albums', group: 'genre', sort: 'az' });
  const listeners = new Map(), captured = new Set();
  const canvas = {
    clientWidth: 1000, clientHeight: 500, style: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 500 }),
    addEventListener(type, fn) { listeners.set(type, fn); },
    setPointerCapture(id) { captured.add(id); }, hasPointerCapture(id) { return captured.has(id); },
    releasePointerCapture(id) { captured.delete(id); },
  };
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  t.after(() => { delete globalThis.window; delete globalThis.document; });

  const camera = new T.PerspectiveCamera(48, 2, .1, 100);
  camera.position.set(0, 5, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const origin = { lane: 0, row: 0 }, hero = { lane: 0, row: 12, foobarEntryKey: 'a' };
  const other = { lane: 0, row: 13, foobarEntryKey: 'b' };
  const shape = new T.BoxGeometry(1.6, 1.6, .3), boxes = new T.InstancedMesh(shape, new T.MeshBasicMaterial(), 1);
  boxes.setMatrixAt(0, new T.Matrix4().makeTranslation(2.5, 0, 0));
  const proxy = new MusicPresentedCases(shape, 1);
  const publish = () => proxy.capture(camera, boxes, [other], [0], new T.Matrix4(), hero, layout === 'shelf', getMusicCatalogVersion(), origin);
  publish();
  const neighbor = Math.round(500 * new T.Vector3(2.5, 0, 0).project(camera).x);
  const lens = new Camera(); lens.request('archive'); lens.update(0, true, true, true);
  const scene = Object.assign(Object.create(ArchiveScene.prototype), {
    renderer: { domElement: canvas }, camera, raycaster: new T.Raycaster(), cursor: new T.Vector2(), pointer: new T.Vector2(),
    model: new T.Group(), loaded: true, detail: 0, reveal: 1, catalogView: true, musicStyle: { design: 'rhine' },
    container: { dataset: {} }, layoutTransition: { active: false, clear() {} }, displayLayout: { effective: layout, canvas: layout, grid: false },
    musicPresentation: lens, musicPlacement: new MusicPlacementMotion(), rotation: 0, lift: { value: 0, velocity: 0 },
    matrixDrag: new MusicMatrixDrag(), selectedCell: hero, selectedSlot: fileLocation(0).slot,
    coordinateOrigin: origin, caseHitProxy: proxy, columnCamera: { value: 10.4 }, rail: { value: -4.34 },
    instances: [], matrixHover: new Map(), arrayCaseMotion: new Map(), outgoing: [], hiResAlbums: [],
    decryption: { select() {}, enter() {}, leave() {} }, prepareNearbyResources() {}, emitPulse() {},
  });
  const state = { browse: true, opens: 0, selected: [] };
  const presentation = new MusicPresentation({
    archiveReady: () => scene.musicArchiveReady, archiveInteractive: () => scene.musicArchiveInteractive,
    presentationReady: () => scene.musicPresentationReady,
    enterCamera() { lens.request('detail'); }, returnCamera() { lens.request('archive'); },
    hideBrowse(done) { state.browse = false; done(); }, showBrowse() { state.browse = true; },
    select({ index, navigation }) { state.selected.push(index); scene.select(index, navigation); },
    mode() {}, prepareMenu() {}, showMenu() {}, hideMenu(done) { done(); },
  });
  scene.onOpenAlbum = () => { if (presentation.phase === 'archive') { state.opens++; presentation.open(); } };
  scene.onSelect = (index, cell) => { if (presentation.phase === 'archive') presentation.select({ index, navigation: { cell } }); };
  scene.cancelPointer = scene.bindPointer();
  function emit(type, x = 0, options = {}) {
    const event = { target: canvas, pointerId: 1, pointerType: 'mouse', button: 0, isPrimary: true,
      buttons: type === 'pointermove' || type === 'pointerdown' ? 1 : 0, clientX: 500 + x, clientY: 250, ...options };
    if (type === 'lostpointercapture') captured.delete(event.pointerId);
    listeners.get(type)(event);
    if ((type === 'pointerup' || type === 'pointercancel') && captured.has(event.pointerId)) emit('lostpointercapture', x, options);
  }
  const tap = (x = 0, detail = 1) => {
    emit('pointerdown', x); emit('pointerup', x); emit('click', x, { detail });
    if (detail === 2) emit('dblclick', x, { detail });
  };
  const canPick = () => {
    assert.deepEqual(state.selected, [], 'no selection before the next deliberate click');
    tap(neighbor);
    assert.deepEqual({ phase: presentation.phase, ...state }, { phase: 'archive', browse: true, opens: 0, selected: [1] });
    assert.equal(scene.selectedCell.foobarEntryKey, 'b');
  };
  return { scene, state, presentation, canvas, emit, tap, canPick, neighbor, publish };
}

test('picking pool follows wraps, catalog changes, fixed shots and the actual flight endpoint', t => {
  const { scene } = archive(t);
  Object.assign(scene, { poolRows: 48, cells: [], positions: [], boundKeys: [], boundCovers: [], boundRecords: [] });
  const check = (lane, row, fixed = false, spacing = { column: -5.2, row: -.62 }) => {
    const shelf = scene.shelfView, center = { lane, row };
    const ordinary = scene.bindDisplayPool(center, spacing, fixed, shelf);
    assert.equal(ordinary.length, shelf ? 180 : 432);
    ordinary.forEach((cell, i) => {
      const address = shelf ? musicShelfPoolCell(i, Math.round(lane), 20) : fixed ? poolCell(i, 48) : visibleCell(i, center, 48);
      assert.deepEqual(cell, musicSpatialCell(address, shelf));
    });
    scene.cells.forEach((cell, i) => {
      assert.equal(scene.boundKeys[i], `${cell.lane}:${cell.row}`);
      assert.equal(scene.boundCovers[i]?.id, cell.foobarEntryKey);
      assert.equal(scene.positions[i].x, (cell.lane - 2) * spacing.column);
      assert.equal(scene.positions[i].z, (cell.row - 15.5) * spacing.row);
    });
    return ordinary;
  };
  const before = check(-.49, 11.2).slice();
  check(.4, 11.9).forEach((c,i) => assert.equal(c, before[i]));
  assert.equal(check(.4, 12).filter((c,i) => c !== before[i]).length, 9);
  check(-.51, -92.7); check(-.5, -92); check(10, 3000.4); check(1, 24.4);
  check(1, 24.4, true); check(1, 24.4); check(1, 24.4, false, {column: 5.2, row: .62});
  musicApplication.configureView({}, 'b');
  check(1, 24.4); assert(scene.cells.every(c => c.foobarEntryKey === 'b'));
  musicApplication.configureView({layout: 'shelf'}, '');
  scene.displayLayout = { canvas: 'shelf', effective: 'shelf', grid: false };
  let plans = 0;
  scene.layoutTransition = { active: true, bindCells: cells => { plans++; return [...cells].reverse(); }, clear() { this.active = false; } };
  const ordinary = check(0, 12);
  assert.deepEqual(scene.cells, [...ordinary].reverse());
  assert.equal(check(.2, 14), ordinary); assert.equal(plans, 1);
  scene.clearLayoutTransition(); check(0, 12);
  assert.deepEqual(scene.cells, ordinary);
});

test('resting work waits for the settled camera and cannot survive gestures, flight or a changed catalog', t => {
  const previousQuery=musicApplication.query;
  t.after(()=>musicApplication.configureView({},previousQuery));
  const {scene}=archive(t,'shelf');
  const records=Array.from({length:42},(_,i)=>({id:`i${String(i).padStart(2,'0')}`,title:`N${String(i).padStart(2,'0')}`,
    artist:'Fixture',genreId:'g',rawGenres:[],folder:'',tracks:[]}));
  setMusicAlbums(records);
  const pending=[];
  Object.assign(scene,{displayCatalogVersion:getMusicCatalogVersion(),selectedCell:{lane:0,row:12,foobarEntryKey:records[0].id},
    covers:{parkNeighbor(r){pending.push(r.id)},cancelParkedNeighbors(){pending.length=0}}});
  const initial=musicApplication.catalogFocus;
  scene.musicPresentation.selectionChanged();
  assert(scene.musicArchiveInteractive);assert(!scene.archiveAtRest);
  scene.prepareRestingCovers();assert.equal(pending.length,0);
  scene.musicPresentation.update(.09,true,true,false);
  assert(scene.archiveAtRest);scene.prepareRestingCovers();
  assert.deepEqual(pending,['i20','i40']);assert.deepEqual(musicApplication.catalogFocus,initial);
  scene.cancelRestingCovers();assert.equal(pending.length,0);
  scene.approachingLayout=true;assert(!scene.archiveAtRest);scene.approachingLayout=false;
  scene.layoutTransition.active=true;assert(!scene.archiveAtRest);scene.layoutTransition.active=false;
  scene.matrixDrag={active:true};assert(!scene.archiveAtRest);scene.matrixDrag={active:false};
  musicApplication.configureView({},'i00');assert(!scene.archiveAtRest);
  scene.prepareRestingCovers();assert.equal(pending.length,0);
});

test('direct MATRIX picks warm the opposite seam without changing focus or wrapping finite ARRAY', t => {
  const {scene}=archive(t);
  setMusicAlbums(['a','b','c'].map(id=>({id,title:id,artist:'Fixture',genreId:'g',rawGenres:[],folder:'',tracks:[]})));
  const predictions=[];
  Object.assign(scene,{scene:{uuid:'seam-test'},resourcePreparationEpoch:0,resourcePreparationCancels:[],
    covers:{prepareRoutePrints(ahead){predictions.push(ahead?.map(x=>x.id))}}});
  delete scene.prepareNearbyResources;
  const initial=musicApplication.catalogFocus;
  try {
    for(const [index,id] of ['a','b','c'].entries()){
      scene.selectedCell={lane:0,row:index+12,foobarEntryKey:id};
      scene.prepareNearbyResources(index,{cell:scene.selectedCell});
    }
    musicApplication.configureView({layout:'shelf'});
    scene.displayLayout={canvas:'shelf',effective:'shelf',grid:false};
    scene.prepareNearbyResources(2,{cell:scene.selectedCell});
    assert.deepEqual(predictions,[['c'],undefined,['a'],undefined]);
    assert.deepEqual(musicApplication.catalogFocus,initial);
  } finally {for(const cancel of scene.resourcePreparationCancels)cancel()}
});

test('two nearby independent clicks are not a native double-click', t => {
  const { tap, canPick } = archive(t);
  tap(); tap(16); canPick();
});

test('a native double-click on the current case still opens it once', t => {
  const { state, presentation, tap } = archive(t);
  tap(); tap(0, 2);
  assert.equal(state.opens, 1);
  assert.equal(state.browse, false);
  assert.equal(presentation.phase, 'opening');
});

for (const layout of ['array', 'shelf']) test(`${layout}: the first click can select the double-clicked case`, t => {
  const { state, tap, neighbor, scene, presentation } = archive(t, layout);
  tap(neighbor);
  assert.deepEqual(state, { browse: true, opens: 0, selected: [1] });
  tap(neighbor, 2);
  assert.deepEqual(state, { browse: false, opens: 1, selected: [1] });
  assert.equal(presentation.phase, 'selecting');
  scene.musicPresentation.update(.1, true, true, false);
  presentation.update();
  assert.equal(presentation.phase, 'opening');
});

test('native double-click across different cases is only a selection', t => {
  const { state, tap, neighbor } = archive(t);
  tap(); tap(neighbor, 2);
  assert.deepEqual(state, { browse: true, opens: 0, selected: [1] });
});

for (const distance of [8, 100]) test(`reversing a ${distance}px excursion cannot complete a double-click`, t => {
  const { emit, tap, canPick } = archive(t);
  tap(); emit('pointerdown'); emit('pointermove', distance); emit('pointermove'); emit('pointerup');
  emit('click', 0, { detail: 2 }); emit('dblclick', 0, { detail: 2 }); canPick();
});

test('a coalesced out-and-back movement cannot masquerade as a click', t => {
  const { emit, tap, canPick } = archive(t);
  tap(); emit('pointerdown');
  emit('pointermove', 0, { getCoalescedEvents: () => [{ clientX: 540, clientY: 250 }, { clientX: 500, clientY: 250 }] });
  emit('pointerup'); emit('click', 0, { detail: 2 }); emit('dblclick', 0, { detail: 2 });
  canPick();
});

for (const path of ['first coalesced', 'second reversal', 'release only']) test(`ARRAY rejects 8px double-click excursion: ${path}`, t => {
  const { emit, tap, canPick } = archive(t, 'shelf');
  if (path === 'first coalesced') {
    emit('pointerdown');
    emit('pointermove', 0, { getCoalescedEvents: () => [{ clientX: 508, clientY: 250 }, { clientX: 500, clientY: 250 }] });
    emit('pointerup'); emit('click', 0, { detail: 1 }); tap(0, 2);
  } else {
    tap(); emit('pointerdown');
    if (path === 'second reversal') { emit('pointermove', 8); emit('pointermove'); }
    const x = path === 'release only' ? 8 : 0;
    emit('pointerup', x); emit('click', x, { detail: 2 }); emit('dblclick', x, { detail: 2 });
  }
  canPick();
});

test('ARRAY still opens once on a double-click within 6px', t => {
  const { emit, tap, state } = archive(t, 'shelf');
  tap(); emit('pointerdown'); emit('pointermove', 6); emit('pointerup');
  emit('click', 0, { detail: 2 }); emit('dblclick', 0, { detail: 2 });
  assert.deepEqual(state, { browse: false, opens: 1, selected: [] });
});

for (const pointerType of ['mouse', 'touch']) test(`ARRAY keeps 12px for a ${pointerType} single pick`, t => {
  const { emit, neighbor, state } = archive(t, 'shelf');
  emit('pointerdown', neighbor, { pointerType }); emit('pointermove', neighbor + 12, { pointerType });
  emit('pointerup', neighbor + 8, { pointerType });
  assert.deepEqual(state, { browse: true, opens: 0, selected: [1] });
});

for (const reason of ['pointercancel', 'lostpointercapture', 'blur']) test(`${reason} breaks the click chain`, t => {
  const { emit, tap, canPick } = archive(t);
  tap(); emit('pointerdown');
  if (reason === 'blur') window.dispatchEvent(new Event('blur')); else emit(reason);
  tap(0, 2); canPick();
});

test('blur with a missing touch release cannot lock out subsequent mouse picks', t => {
  const { emit, canPick } = archive(t);
  emit('pointerdown', 0, { pointerType: 'touch', pointerId: 4 });
  window.dispatchEvent(new Event('blur'));
  canPick();
});

test('capture failure does not leave a press or approve its release', t => {
  const { canvas, emit, neighbor, canPick } = archive(t);
  const capture = canvas.setPointerCapture;
  canvas.setPointerCapture = () => { throw new DOMException('Pointer gone', 'NotFoundError'); };
  emit('pointerdown', neighbor); emit('pointerup', neighbor);
  canvas.setPointerCapture = capture;
  canPick();
});

test('an independent selection mid-drag cannot convert a returning release into a pick', t => {
  const { scene, emit, neighbor, canPick } = archive(t);
  emit('pointerdown', neighbor); emit('pointermove', -100);
  scene.select(0); emit('pointermove', neighbor); emit('pointerup', neighbor);
  canPick();
});

test('a missed mouse release is recognized before the next hover', t => {
  const { scene, emit, canPick } = archive(t);
  emit('pointerdown'); emit('pointermove', 120); emit('pointermove', -120, { buttons: 0 });
  assert.equal(scene.matrixDrag.active, false);
  canPick();
});

test('release keeps MATRIX inertia, a rapid reversed re-grab still permits the next pick', t => {
  const { scene, emit, canPick } = archive(t);
  for (const distance of [110, -155, 73]) {
    emit('pointerdown'); emit('pointermove', distance); emit('pointerup', distance);
    assert.equal(scene.matrixDrag.dragging, false);
    assert.equal(scene.matrixDrag.moving, true);
    scene.matrixDrag.step(1 / 60);
  }
  canPick();
});

for (const reason of ['rebind', 'transition', 'hidden']) test(`${reason} retires the press before a new frame is pickable`, t => {
  const { scene, emit, neighbor, publish, canPick } = archive(t);
  emit('pointerdown', neighbor); emit('pointermove', -100);
  if (reason === 'rebind') {
    scene.syncDisplayCatalog();
    publish();
  } else if (reason === 'transition') {
    scene.setMode('detail'); scene.setMode('archive');
    scene.musicPresentation.returnWhenAligned(true);
    scene.musicPresentation.update(.1, true, true, false);
  } else {
    document.hidden = true; document.dispatchEvent(new Event('visibilitychange'));
    document.hidden = false; document.dispatchEvent(new Event('visibilitychange'));
  }
  emit('pointerup', neighbor);
  assert.equal(scene.matrixDrag.active, false);
  canPick();
});

test('cancelling another pointer does not drop the captured drag; a second contact cancels both', t => {
  const { scene, emit, canPick } = archive(t);
  emit('pointerdown'); emit('pointermove', -60);
  const second = { pointerType: 'touch', pointerId: 2, isPrimary: false };
  emit('pointercancel', 0, second);
  assert.equal(scene.matrixDrag.dragging, true);
  emit('pointerdown', 0, second);
  assert.equal(scene.matrixDrag.active, false);
  emit('pointerup'); emit('pointerup', 0, second);
  canPick();
});

test('touch cannot resume a released mouse drag using the previous origin', t => {
  const { scene, emit } = archive(t);
  emit('pointerdown'); emit('pointermove', 120); emit('pointerup', 120);
  const center = scene.matrixDrag.position;
  const touch = { pointerId: 4, pointerType: 'touch' };
  emit('pointerdown', -50, touch); emit('pointermove', -160, touch);
  assert.equal(scene.matrixDrag.dragging, false);
  assert.deepEqual(scene.matrixDrag.position, center);
});

for (const [pointerType, phase] of [['touch', 'snapping'], ['pen', 'coasting']]) {
  test(`MATRIX ${pointerType} holds the pan during mouse ${phase} and owns its release`, t => {
    const { scene, emit, canvas, neighbor, state } = archive(t);
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    emit('pointerdown'); now += 20; emit('pointermove', 0, { clientY: 262 });
    if (phase === 'snapping') now += 100;
    emit('pointerup', 0, { clientY: 262 });
    const drag = scene.matrixDrag, center = drag.position;
    assert.equal(drag.phase, phase);
    assert.notEqual(Math.round(center.row), scene.selectedCell.row, 'old snap would select another case');
    const contact = { pointerId: 4, pointerType }, navigate = [];
    scene.onNavigate = (...args) => navigate.push(args);
    emit('pointerdown', neighbor, contact);
    // These are the same simulation steps and settlement gate used by the
    // scene before rendering. A settled pan would select and cancel the press.
    for (let i = 0; i < 70; i++) {
      now += 16;
      const pan = drag.step(.016);
      assert.equal(drag.settled, false);
      assert.deepEqual(pan, center);
    }
    assert.equal(canvas.hasPointerCapture(4), true);
    const swipe = pointerType === 'touch';
    const end = swipe ? neighbor - 100 : neighbor;
    emit('pointermove', end, contact); emit('pointerup', end, contact);
    assert.equal(drag.active, false);
    assert.equal(canvas.hasPointerCapture(4), false);
    assert.deepEqual(navigate, swipe ? [['lane', 1]] : []);
    assert.deepEqual(state, { browse: true, opens: 0, selected: swipe ? [] : [1] });
  });
}
