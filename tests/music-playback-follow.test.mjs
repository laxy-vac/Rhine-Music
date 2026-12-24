import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setMusicAlbums } from '../src/data.ts';
import { MusicPlayer } from '../src/music-player.ts';
import { MusicPresentation } from '../src/music-presentation.ts';

// Resolve the renderer's extensionless sibling imports as Vite does. No DOM,
// WebGL context, personal library, native host or audio output is needed.
const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.startsWith(src) && /^\.\/[\w-]+$/.test(name)) name += '.ts';
    return next(name, context);
  },
});
const { musicApplication: app } = await import('../src/music-application-state.ts');
const { focusMusicEntry, getMusicFocusedEntry, getVisiblePlaybackEntry } = await import('../src/music-catalog.ts');
const { MusicPlaybackFollow } = await import('../src/music-playback-follow.ts');
const { musicSpatialSelectionCell, musicSpatialEntry } = await import('../src/music-spatial-layout.ts');
hooks.deregister();

const track = (albumId, id) => ({ albumId, id, title: id, artist: id, format: 'FLAC', browserPlayable: true });
const [a, b, c, d] = [track('one', 'A'), track('one', 'B'), track('two', 'C'), track('two', 'D')];
function album(id, tracks) {
  return { id, tracks, title: id, artist: 'Test', genreId: 'test', rawGenres: [], folder: '' };
}
const albums = [album('one', [a, b]), album('two', [c, d])];
const playing = currentTrack => ({ currentTrack, playing: true, loading: false, transport: 'playing' });
function focus(entry) {
  app.selectAlbum(entry.recordIndex, entry.albumId);
  focusMusicEntry(entry.key);
}
function start(show = 'tracks', layout = 'array') {
  setMusicAlbums(albums);
  app.configureCatalogFilters({});
  app.configureView({ show, layout, group: 'genre', sort: 'az' }, '');
  focus(getVisiblePlaybackEntry('one', 'A'));
  const follow = new MusicPlaybackFollow();
  follow.update(playing(a));
  assert.equal(follow.takeSelection(), undefined);
  return follow;
}

for (const [layout, name] of [['array', 'MATRIX'], ['shelf', 'ARRAY']]) {
  test(`${name}: same-album track changes move the physical cell, not just the badge`, () => {
    const follow = start('tracks', layout);
    const shelf = layout === 'shelf';
    const initial = musicSpatialSelectionCell(0, { lane: 0, row: 12 }, shelf);
    follow.request('B');
    follow.update({ ...playing(b), transport: 'loading', playing: false, loading: true });
    assert.equal(follow.hasPending, false);
    follow.update(playing(b));
    const entry = follow.takeSelection();
    assert.equal(entry.recordIndex, 0);
    focus(entry);
    const next = musicSpatialSelectionCell(0, initial, shelf);
    assert.notEqual(next.row, initial.row);
    assert.equal(musicSpatialEntry(next, shelf).trackId, 'B');
    assert.equal(app.selectedTrackId, 'B');
    follow.update(playing(c));
    assert.equal(follow.takeSelection().recordIndex, 1);
  });
}

test('ALBUMS stays still within an album; SHOW resolves the current track on return', () => {
  const follow = start('albums');
  follow.update(playing(b));
  assert.equal(follow.takeSelection(), undefined);
  app.configureView({ show: 'tracks' });
  follow.viewChanged();
  assert.equal(follow.takeSelection().trackId, 'B');
  app.configureView({ show: 'albums' });
  follow.update(playing(c));
  assert.equal(follow.takeSelection().key, 'two');
});

test('manual browsing wins over delayed playback; locating the current song restores follow', () => {
  const follow = start();
  follow.request('B');
  const other = getVisiblePlaybackEntry('two', 'D');
  focus(other);
  follow.browse(other.key);
  follow.update(playing(b));
  follow.update(playing(c));
  assert.equal(follow.takeSelection(), undefined);
  const located = getVisiblePlaybackEntry('two', 'C');
  focus(located);
  follow.browse(located.key);
  follow.update(playing(d));
  assert.equal(follow.takeSelection().trackId, 'D');
});

test('deferred native foreground changes coalesce; a filter never substitutes a sibling', () => {
  const follow = start();
  follow.update(playing(c));
  follow.update(playing(d));
  setMusicAlbums([...albums].reverse());
  app.reconcileAlbums(['two', 'one']);
  const target = follow.takeSelection();
  assert.equal(target.trackId, 'D');
  assert.equal(target.recordIndex, 0);
  assert.equal(follow.takeSelection(), undefined);
  follow.update(playing(b));
  app.configureCatalogFilters({ artists: ['artist:value:a'] });
  assert.equal(getMusicFocusedEntry(1)?.trackId, 'A');
  assert.equal(follow.takeSelection(), undefined);
  assert.deepEqual(app.catalogFilters.artists, ['artist:value:a']);
});

test('loading errors, stops, time updates, pause/resume and repeat do not pull the view', () => {
  const follow = start();
  follow.browse();
  follow.request('B');
  follow.update({ ...playing(b), transport: 'error', playing: false });
  follow.update(playing(b));
  assert.equal(follow.takeSelection(), undefined);
  follow.request('D');
  follow.update(playing(d));
  assert.equal(follow.takeSelection().trackId, 'D');
  follow.update({ ...playing(d), playing: false, transport: 'paused' });
  follow.update(playing(d));
  follow.update(playing({ ...d }));
  assert.equal(follow.hasPending, false);
  follow.update(playing(a));
  follow.update({ ...playing(a), playing: false, transport: 'idle' });
  assert.equal(follow.hasPending, false);
});

test('real transport: skip uses queue order, previous can just seek, and ended respects browsing', async t => {
  let media;
  // Only transport events. Never open a source or allocate an audio device.
  class SilentMedia extends EventTarget {
    paused = true;
    readyState = 1;
    currentTime = 0;
    async play() { media = this; this.paused = false; this.dispatchEvent(new Event('playing')); }
    pause() { this.paused = true; }
    removeAttribute() {}
    load() {}
  }
  globalThis.Audio = SilentMedia;
  globalThis.document = new EventTarget();
  const player = new MusicPlayer({ bgmEnabled: false, songFadeEnabled: false });
  t.after(() => { player.dispose(); delete globalThis.Audio; delete globalThis.document; });
  const follow = start();
  player.subscribe(state => follow.update(state));
  // The catalog orders songs across albums within the same TRACKS category.
  const program = [a, d, b, c];
  player.configureArchivePlayback(program, 'archive-tracks', [{ id: 'test', title: 'Test', tracks: program }]);
  await player.play('A', [a, b]);
  assert.deepEqual(player.state.queue.map(item => item.id), ['A', 'D', 'B', 'C']);
  follow.takeSelection();
  follow.browse();
  await player.next(follow.request);
  assert.equal(player.state.currentTrack.id, 'D');
  assert.equal(follow.takeSelection().trackId, 'D');
  follow.browse();
  player.seek(5);
  await player.previous(follow.request);
  assert.equal(player.state.currentTime, 0);
  media.dispatchEvent(new Event('ended'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(player.state.currentTrack.id, 'B');
  assert.equal(follow.hasPending, false);
  await player.previous(follow.request);
  assert.equal(follow.takeSelection().trackId, 'D');
  await Promise.all([player.next(follow.request), player.next(follow.request)]);
  assert.equal(player.state.currentTrack.id, 'C');
  assert.equal(follow.takeSelection().trackId, 'C');
  assert.equal(follow.takeSelection(), undefined);
  media.dispatchEvent(new CustomEvent('trackchange', { detail: b }));
  assert.equal(player.state.currentTrack.id, 'B');
  assert.equal(follow.takeSelection().trackId, 'B');
});

test('a playback retarget in detail does not leave and reopen the archive', () => {
  const follow = start();
  const presentation = new MusicPresentation({
    archiveReady: () => true, presentationReady: () => true,
    hideBrowse: done => done(), hideMenu: done => done(),
    enterCamera() {}, prepareMenu() {}, showMenu() {}, mode() {},
    returnCamera: () => assert.fail('unexpected exit'),
    switchDetail: ({ entryKey }) => focusMusicEntry(entryKey),
  });
  presentation.open();
  presentation.update();
  follow.update(playing(b));
  const target = follow.takeSelection();
  presentation.select({ index: target.recordIndex, entryKey: target.key, route: 'playback' });
  presentation.update();
  assert.equal(presentation.phase, 'detail');
  assert.equal(app.selectedTrackId, 'B');
});
