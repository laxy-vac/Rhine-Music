import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { setMusicAlbums } from '../src/data.ts';
import { columnStrength, settlingWave } from '../src/motion.ts';
import { MUSIC_ARRAY_VIEW as M, MUSIC_SHELF_VIEW as A } from '../src/music-display-layout.ts';
import { arrayLaneAppearance, arrayNeighborLift, ARRAY_SELECTED_EXTRA_LIFT, MusicArrayMotion } from '../src/music-array-motion.ts';
import { musicArchiveOffset } from '../src/music-camera.ts';
import { musicArrayCompositionFrame } from '../src/music-layout-framing.ts';
import { archiveFraming } from '../src/viewport-layout.ts';

// As in the renderer, resolve sibling TypeScript files without extensions.
// Only replace the Vite URL prefix and file transport; use the real adapters,
// GLB geometry, catalog, wrapping and instanced shelf assembly, without a DOM.
const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.startsWith(src) && /^\.\/[\w-]+$/.test(name)) name += '.ts';
    if (name === './asset-url.ts') return { shortCircuit: true, url: 'data:text/javascript,export const assetUrl=path=>path' };
    return next(name, context);
  },
});
const { createCaseModel, disposeCaseModel } = await import('../src/case-model.ts');
const { musicApplication: app } = await import('../src/music-application-state.ts');
const { getMusicCatalogShelves, getMusicLayoutSlots } = await import('../src/music-catalog-shelves.ts');
const { LOOP_COLUMNS, MUSIC_LOOP_ROWS, visibleCell } = await import('../src/archive-loop.ts');
const { musicShelfPoolCell, musicSpatialCell } = await import('../src/music-spatial-layout.ts');
const { MusicLayoutTransition, musicMatrixHeight } = await import('../src/music-layout-transition.ts');
const { MusicSceneResources } = await import('../src/music-scene-resources.ts');
hooks.deregister();

export async function caseGeometry(structure) {
  const original = GLTFLoader.prototype.loadAsync;
  GLTFLoader.prototype.loadAsync = async function (path) {
    assert.match(path, /^assets\/[\w-]+\.glb\?/);
    const bytes = await readFile(new URL(`../public/${path}`, import.meta.url));
    return this.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  };
  try {
    const model = await createCaseModel(structure, 'high');
    const layout = model.userData.caseLayout;
    const box = new T.Box3().setFromObject(model, true);
    // The cover is a separate print mesh; include its full face/insert.
    const c = layout.cover;
    box.expandByPoint(new T.Vector3(c.x - c.width / 2, c.y - c.height / 2, c.z - (layout.insertThickness ?? 0)));
    box.expandByPoint(new T.Vector3(c.x + c.width / 2, c.y + c.height / 2, c.z));
    return { layout, box, model, dispose: () => disposeCaseModel(model) };
  } finally {
    GLTFLoader.prototype.loadAsync = original;
  }
}

function fixtureCatalog(sizes, show) {
  const albums = [];
  for (const [genre, count] of sizes.entries()) {
    const genreId = `genre-${genre}`;
    for (let album = 0; album < (show === 'tracks' ? 1 : count); album++) {
      const id = `${genreId}-${album}`, title = `Test ${album}`;
      const tracks = Array.from({ length: show === 'tracks' ? count : 1 }, (_, i) => ({
        albumId: id, id: `${id}-${i}`, title: `Track ${i}`, trackNumber: i + 1, artist: 'Fixture',
      }));
      albums.push({ id, title, tracks, artist: 'Fixture', genreId, rawGenres: [], folder: '' });
    }
  }
  setMusicAlbums(albums);
  app.configureView({ show, group: 'genre', sort: 'az', layout: 'array' }, '');
  const catalog = layout => {
    const slots = new Map();
    getMusicCatalogShelves(layout).forEach((s, lane) => s.entryKeys.forEach((key, row) =>
      slots.set(key, { lane, row: row + M.firstRow, order: slots.size })));
    const live = getMusicLayoutSlots(layout);
    assert.deepEqual(live, slots);
    return live;
  };
  return { matrix: catalog('array'), array: catalog('shelf') };
}

const same = (a, b) => a.lane === b.lane && a.row === b.row;
const cellKey = cell => `${cell.lane}/${cell.row}/${cell.foobarEntryKey}`;

// Follow scene.ts's orbit, responsive shelf window, floor and per-lane rail
// conventions. The synthetic library is entirely in-memory, including TRACKS.
export function flightFixture(geometry, { sizes, index = 0, fromShelf = true, show = 'albums', laneCycle = 0, rowCycle = 0,
  width = 1920, height = 1080, pan = 0, entryZ = 0, yaw = 0, level = 'full', history = [], windowOffset = 0 }) {
  const { layout } = geometry;
  const catalog = fixtureCatalog(sizes, show), key = [...catalog.matrix.keys()][index];
  assert.ok(key);
  const { min, max } = layout.bounds, center = new T.Vector3().copy(layout.center);
  const base = .025 + .04 * Math.max(Math.abs(min[2]), Math.abs(max[2])) + .001 * Math.max(Math.abs(min[1]), Math.abs(max[1]));
  const deck = M.floorY + min[1], count = LOOP_COLUMNS * MUSIC_LOOP_ROWS;
  function endpoint(shelf) {
    const slots = shelf ? catalog.array : catalog.matrix;
    const { lane, row } = slots.get(key), groups = getMusicCatalogShelves(shelf ? 'shelf' : 'array');
    const selected = musicSpatialCell(shelf ? { lane, row } : {
      lane: lane + laneCycle * groups.length, row: row + rowCycle * groups[lane].entryKeys.length,
    }, shelf);
    assert.equal(selected.foobarEntryKey, key);
    const spacing = shelf ? { column: -Math.max(A.columnSpacing, layout.width + .5), row: -Math.max(A.rowSpacing, layout.depth + .2) }
      : { column: -M.columnSpacing, row: -M.rowSpacing };
    const composition = musicArrayCompositionFrame(width, height, width, 1, spacing.row, layout.bounds, center, width < 1100);
    const rails = new MusicArrayMotion(M.firstRow);
    const ids = groups.map(s => s.id);
    for (const [lane, slot] of history) rails.bind(ids, lane, M.firstRow + slot, true, composition.visibleSlots);
    rails.bind(ids, lane, row, true, composition.visibleSlots);
    const field = (r, l) => {
      if (shelf) return base + (l === lane ? arrayNeighborLift(r - row, level) : 0);
      const value = settlingWave(r - selected.row, 26.56) * columnStrength(l, selected.lane);
      return musicMatrixHeight(value, layout.bounds);
    };
    const pose = (cell, hero = false) => {
      const { lane: l, row: r } = cell;
      const pitch = shelf || hero ? 0 : -.024 * (field(r + .5, l) - field(r - .5, l));
      const lift = hero ? shelf ? ARRAY_SELECTED_EXTRA_LIFT : .9 : 0;
      return new T.Matrix4().makeRotationX(pitch).setPosition((l - selected.lane) * spacing.column,
        M.floorY + field(r, l) + lift, M.inspectionZ + (r - (shelf ? rails.row(l) : selected.row)) * spacing.row);
    };
    const cells = Array.from({ length: count }, (_, i) => musicSpatialCell(shelf ?
      i < LOOP_COLUMNS * A.slots ? musicShelfPoolCell(i, lane, A.slots) : { lane: -1, row: M.firstRow }
      : visibleCell(i, { lane: selected.lane, row: selected.row + (fromShelf ? 0 : windowOffset) }, MUSIC_LOOP_ROWS), shelf));
    const appearance = cell => shelf ? arrayLaneAppearance(cell.lane, lane) : { alpha: 1, tint: 0 };
    const present = cell => !!cell.foobarEntryKey && appearance(cell).alpha >= .0001;
    const yaw = T.MathUtils.degToRad(shelf ? -38 : M.yaw), elevation = T.MathUtils.degToRad(shelf ? 35 : M.elevation);
    const view = new T.Vector3(-Math.sin(yaw) * Math.cos(elevation), Math.sin(elevation), Math.cos(yaw) * Math.cos(elevation));
    const right = new T.Vector3(view.z, 0, -view.x).normalize(), up = new T.Vector3().crossVectors(view, right);
    const framing = archiveFraming(width, height, shelf ? 10.5 : M.span, 0, width < 1100);
    const span = shelf ? composition.effectiveSpan : framing.span, offset = musicArchiveOffset(width, height);
    const aim = framing.portrait ? new T.Vector3(0, M.floorY + field(selected.row, selected.lane) + .4 + 1.85, M.inspectionZ)
      .addScaledVector(up, (framing.previewY - .5) * span) : shelf ? new T.Vector3(center.x, deck, M.inspectionZ + center.z)
      .addScaledVector(right, width * (.5 - A.originX) * span / height).addScaledVector(up, (.5 - A.bottomInset / height) * span)
      : new T.Vector3().copy(M.aim).addScaledVector(right, offset.x * span * width / height).addScaledVector(up, offset.y * span);
    const camera = new T.PerspectiveCamera(T.MathUtils.radToDeg(2 * Math.atan(span / (2 * M.distance))), width / height, .1, 500);
    camera.position.copy(aim).addScaledVector(view, M.distance); camera.lookAt(aim); camera.updateMatrixWorld();
    return { shelf, slots, cells, selected, pose, spacing, present, appearance, aim, camera, span, groups };
  }
  const array = endpoint(true), matrix = endpoint(false);
  const [a, b] = fromShelf ? [array, matrix] : [matrix, array];
  const samples = a.cells.filter(a.present).map(cell => {
    const restMatrix = a.pose(cell, same(cell, a.selected)), matrix = restMatrix.clone();
    if (pan) {
      matrix.elements[12] += pan;
      if (!fromShelf || cell.lane === a.selected.lane) matrix.elements[14] += pan * .6;
      matrix.elements[13] += .5 * Math.exp(-((cell.row - a.selected.row - 1) ** 2));
    }
    matrix.elements[14] += entryZ;
    if (!fromShelf) matrix.elements[14] -= windowOffset * a.spacing.row;
    if (yaw && same(cell, a.selected)) {
      matrix.multiply(new T.Matrix4().makeRotationY(yaw));
      matrix.elements[13] += 2.7;
    }
    return { cell, matrix, restMatrix, ...a.appearance(cell) };
  });
  const selected = samples.find(s => same(s.cell, a.selected));
  function begin() {
    const flight = new MusicLayoutTransition();
    flight.begin(samples, a.selected, selected.matrix, a.camera, a.aim, a.spacing, !fromShelf, layout.width,
      M.floorY, Number(fromShelf), a.slots, center, selected.restMatrix, layout.bounds);
    return flight;
  }
  const flight = begin();
  const cells = flight.bindCells(b.cells, b.selected, b.spacing.row, b.present, b.slots).filter(c => c.foobarEntryKey);
  const bodies = cells.map(cell => ({ cell, id: flight.occurrenceId(cell), hero: flight.isSelected(cell),
    route: flight.routeFor(cell), matrix: new T.Matrix4(), bounds: new T.Box3() }));
  const hero = bodies.find(c => c.hero);
  assert.equal(bodies.filter(c => c.hero).length, 1);
  assert.ok(bodies.length <= 729);
  for (const body of bodies) flight.primeTarget(body.cell, b.pose(body.cell));
  flight.primeTarget(b.selected, b.pose(b.selected, true), true);
  const resources = new MusicSceneResources(count);
  resources.setStyle({ design: 'rhine', floor: 'plain' }, false,
    { bg: '#e8e5e1', surface: '#efede7', accent: '#b56834', line: '#afb4b9' });
  const slots = array.cells.map(cell => {
    const p = new T.Vector3().setFromMatrixPosition(array.pose(cell)).add(center);
    if (fromShelf) { p.x += pan; p.z += entryZ; if (cell.lane === array.selected.lane) p.z += pan * .6; }
    const row = cell.row - M.firstRow, spacing = Math.abs(array.spacing.row), appearance = array.appearance(cell);
    return { x: p.x, y: deck, z: p.z, ...appearance, row, lane: cell.lane,
      visible: cell.lane >= 0 && cell.lane < array.groups.length && appearance.alpha > .0001,
      assembly: { laneX: p.x, frontZ: p.z + spacing * (row + 1.5), floorY: deck, rowRatio: (row + 1.5) / (A.slots + 2) } };
  });
  const shelfFrame = { slots, shelf: true, width: layout.width, depth: layout.depth, rowSpacing: -array.spacing.row, floorY: deck };
  resources.update(shelfFrame);
  const rack = resources.group.getObjectByName('Rigid music rack flight');
  const camera = a.camera.clone(), aim = a.aim.clone(), bounds = resources.flightBounds;
  function frame(dt = 0) {
    flight.advance(dt);
    for (const body of bodies) {
      const app = flight.appearance(body.cell, b.appearance(body.cell));
      body.alpha = app.alpha;
      flight.apply(body.matrix, body.hero ? b.selected : body.cell, body.hero);
    }
    flight.applyCamera(camera, aim, b.camera.position, b.aim, b.span);
    camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    const snapshot = flight.shelfFrame(shelfFrame);
    resources.update(snapshot);
    const rig = flight.rackTransform(resources.flightBounds, deck - A.floorDrop);
    return { ...flight.frame, rig, slots: snapshot.slots };
  }
  function verifyEnd(frame) {
    const end = flight.frame.desiredEnd ? matrix : array;
    assert.deepEqual(flight.endpointSelection, end.selected);
    const owners = new Set();
    for (const { cell, matrix, hero } of bodies) {
      const owner = flight.endpointCell(cell);
      if (!owner) continue;
      owners.add(cellKey(owner));
      assert.equal(owner.foobarEntryKey, cell.foobarEntryKey);
      const expected = end.pose(owner, hero);
      assert.ok(matrix.elements.every((v, i) => Math.abs(v - expected.elements[i]) < 1e-6), cellKey(owner));
    }
    assert.deepEqual(owners, new Set(end.cells.filter(end.present).map(cellKey)));
    if (end.shelf) for (const slot of frame.slots) {
      if (!slot.visible) continue;
      const p = new T.Vector3(slot.x, slot.y, slot.z).applyMatrix4(frame.rig.matrix);
      const rest = new T.Vector3().setFromMatrixPosition(array.pose({ lane: slot.lane, row: M.firstRow + slot.row })).add(center);
      assert.ok(Math.abs(p.x - rest.x) < 1e-5 && Math.abs(p.z - rest.z) < 1e-5, `rack landed off slot ${slot.lane}:${slot.row}`);
    }
  }
  return { flight, begin, bodies, hero, rack, bounds, camera, aim, samples, array, matrix, frame, verifyEnd,
    dispose: () => resources.dispose() };
}
