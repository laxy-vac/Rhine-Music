import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { FtpLibrary } from '../scripts/ftp-library.mjs';
import { MusicPlayer } from '../src/music-player.ts';
import { nativeFrontendIdentity, normalizeOutput } from '../src/native-audio.ts';
import { boundedSource, readSource } from '../scripts/music-source-file.mjs';
import { canRequestPlayback } from '../src/music-source.mjs';

// Exercise the real Sony reservation logic without a decoder or any audio file.
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === './read-audio-metadata.mjs' && context.parentURL?.endsWith('/sony-walkman.mjs')) {
      const stub = 'export async function readAudioMetadata(){return {format:{sampleRate:44100,numberOfChannels:2}}}';
      return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(stub)}` };
    }
    return next(name, context);
  },
});
const { NativeOutput } = await import('../scripts/native-output.mjs');
const { SonyWalkman } = await import('../scripts/sony-walkman.mjs');
hooks.deregister();

const [local, ftp, smb, dav] = ['local', 'ftp', 'smb', 'webdav'].map(sourceKind => ({
  id: sourceKind === 'ftp' ? 'ftp-b' : `track-${sourceKind}`, albumId: 'one', sourceKind,
  title: 'Same name', artist: 'Same artist', duration: 100, browserPlayable: true, format: 'FLAC',
}));
const tracks = [local, ftp, smb, dav];
const flush = () => new Promise(resolve => setImmediate(resolve));
const reply = (data, ok = true) => ({ ok, json: async () => data });
const descriptor = id => ({ path: path.resolve('virtual', `${id}.flac`), allowedRoot: path.resolve('virtual') });

function virtualFiles(t) {
  t.mock.method(fs, 'realpath', async name => name);
  t.mock.method(fs, 'stat', async () => ({ isFile: () => true, size: 100, mtimeMs: 1 }));
}

function silentPlayer(t, options = {}, fetch = () => assert.fail('Unexpected source request')) {
  const media = [], previous = { Audio: globalThis.Audio, document: globalThis.document, fetch: globalThis.fetch };
  globalThis.document = new EventTarget();
  globalThis.fetch = fetch;
  globalThis.Audio = class extends EventTarget {
    paused = true; readyState = 1; currentTime = 0;
    set src(url) { this.url = url; media.push(this); }
    async play() { this.paused = false; this.dispatchEvent(new Event('playing')); }
    pause() { this.paused = true; }
    load() {}
    removeAttribute() {}
  };
  const player = new MusicPlayer({ bgmEnabled: false, songFadeEnabled: false, ...options });
  t.after(() => {
    player.dispose();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  });
  return { player, media };
}

// NativeAudio -> fake HTTP -> NativeOutput -> in-memory host command protocol.
// Delays deliberately ignore fetch cancellation so stale responses can arrive.
function nativePlayer(t, manual = 'short') {
  virtualFiles(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = [], commands = [], downloads = [], files = [];
  const host = { position: 0, duration: 100, backend: 'wasapi', capabilities: { queue: true, manualAdvance: true } };
  const native = new NativeOutput({
    store: { trackFile(id) { files.push(id); return id.startsWith('ftp-') ? null : descriptor(id); } },
    ftp: { trackFile: descriptor, async ensure(id, options) { downloads.push(id); await host.download?.(options); } },
  });
  native.command = async command => {
    const { cmd, trackId, session } = command;
    commands.push(command);
    if (cmd === 'open') Object.assign(host, { session, trackId, position: command.position, ended: false, queuedTrackId: '' });
    if (cmd === 'play') host.playing = true;
    if (cmd === 'pause') host.playing = false;
    if (cmd === 'clearQueue') { await host.clear?.(); host.queuedTrackId = ''; }
    if (cmd === 'queue') {
      if (host.queueError) throw new Error(host.queueError);
      host.queuedTrackId = trackId;
      return { queued: true, trackId, duration: 260, outputRate: 44100 };
    }
    if (cmd === 'advance') {
      assert.ok(host.queuedTrackId);
      host.trackId = host.queuedTrackId; host.queuedTrackId = ''; host.position = 0;
    }
    return { ...host };
  };
  const settings = normalizeOutput({ backend: 'wasapi', processing: { transition: { manual } } });
  const { player, media } = silentPlayer(t, { outputSettings: settings }, async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, ...body, signal: init.signal });
    const method = url.split('/').at(-1);
    assert.ok(['start', 'control', 'queue'].includes(method));
    try { return reply(await native[method](body, init.signal)); }
    catch (error) { return reply({ error: error.message }, false); }
  });
  const poll = async () => { t.mock.timers.tick(250); await flush(); };
  const ids = cmd => commands.filter(command => command.cmd === cmd).map(command => command.trackId);
  return { player, media, host, native, requests, downloads, files, poll, ids, settings };
}

test('queue edits are metadata-only; explicit plays and natural end resolve mixed sources by ID', async t => {
  const { player, media } = silentPlayer(t);
  player.configureArchivePlayback(tracks, 'archive-tracks');
  player.setQueue(tracks);
  player.setAlbumOrder('random');
  player.setPlaybackOrder('repeat-queue');
  assert.equal(media.length, 0);
  await player.play(ftp.id);
  player.seek(37);
  player.setQueue([smb, dav]);
  assert.equal(player.state.currentTrack.id, ftp.id);
  assert.equal(player.state.currentTime, 37);
  assert.deepEqual(media.map(item => item.url), ['/api/ftp/audio/ftp-b']);
  media[0].dispatchEvent(new Event('ended'));
  await flush();
  assert.equal(player.state.currentTrack.id, smb.id);
  assert.equal(media[1].url, '/api/audio/track-smb');
  await player.next();
  assert.equal(media[2].url, '/api/audio/track-webdav');
  media[0].dispatchEvent(new Event('error'));
  assert.equal(player.state.error, null);
});

test('an offline network snapshot can be retried explicitly; failure is informative and does not probe the next source', async t => {
  for (const item of [smb, dav, local]) {
    const album = { id: 'a', sourceKind: item.sourceKind, tracks: [item], offline: true };
    assert.equal(canRequestPlayback(album), item !== local);
    assert.equal(canRequestPlayback({ ...album, tracks: [] }), false);
  }
  const { player, media } = silentPlayer(t);
  player.configureArchivePlayback([local], 'archive-tracks');
  assert.equal(media.length, 0);
  await player.play(dav.id, [dav]);
  assert.equal(media.length, 1);
  media[0].error = { code: 4 };
  media[0].dispatchEvent(new Event('error'));
  assert.match(player.state.error, /WebDAV/);
  assert.equal(player.state.currentTrack.id, dav.id);
  assert.equal(media.length, 1);
});

test('remote path timeout, cancellation and replacement never continue into stat after a delayed lookup', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const file = { ...descriptor(smb.id), sourceKind: 'smb', sourceTimeoutMs: 100 };
  const stat = t.mock.method(fs, 'stat', assert.fail);
  let gate;
  t.mock.method(fs, 'realpath', async name => { await gate.promise; return name; });
  for (const reason of ['timeout', 'aborted', 'replaced']) {
    gate = Promise.withResolvers();
    const controller = new AbortController();
    let current = true;
    const read = boundedSource(file, { signal: controller.signal, isCurrent: () => current });
    const expected = assert.rejects(read, { status: reason === 'timeout' ? 504 : 409 });
    if (reason === 'timeout') t.mock.timers.tick(110);
    else if (reason === 'aborted') controller.abort();
    else { current = false; gate.resolve(); }
    await expected;
    gate.resolve(); await flush();
    assert.equal(stat.mock.callCount(), 0);
  }
});

test('redirector failures are classified without leaking paths, and successful opens still require containment', async t => {
  const file = { ...descriptor(dav.id), sourceKind: 'webdav' };
  for (const [code, status] of [['ENOENT', 404], ['EPERM', 403], ['EIO', 503]]) {
    await assert.rejects(readSource(file, async () => { throw Object.assign(new Error('private-share'), { code }); }),
      error => error.status === status && /WebDAV/.test(error.message) && !error.message.includes('private-share'));
  }
  const real = t.mock.method(fs, 'realpath', async name => name === file.path ? path.resolve('outside') : name);
  const stat = t.mock.method(fs, 'stat', async () => ({ isFile: () => true, size: 10, mtimeMs: 2 }));
  await assert.rejects(boundedSource(file), { status: 403 });
  assert.equal(stat.mock.callCount(), 0);
  real.mock.mockImplementation(async name => name);
  assert.equal((await boundedSource(file)).signature, `${file.path}:10:2`);
});

test('Sony: slow success or failure cannot overwrite a newer play or reopen after stop', async t => {
  const pending = [], settings = { dsee: true, dc: 0, vinyl: 0 };
  const { player, media } = silentPlayer(t, { sonySettings: settings }, async (url, init) => {
    assert.equal(url, '/api/sony/prepare');
    const task = Promise.withResolvers();
    pending.push({ ...task, id: JSON.parse(init.body).trackId, signal: init.signal });
    return task.promise;
  });
  player.setQueue(tracks);
  assert.equal(pending.length, 0);
  const slow = player.play(ftp.id), newest = player.play(smb.id);
  assert.deepEqual(pending.map(task => task.id), [ftp.id, smb.id]);
  const ready = reply({ state: 'ready', audioUrl: `/api/sony/audio/${'a'.repeat(64)}` });
  pending[1].resolve(ready);
  await newest;
  pending[0].reject(new Error('late failure'));
  await slow;
  assert.ok(pending[0].signal.aborted);
  assert.equal(player.state.currentTrack.id, smb.id);
  assert.equal(player.state.error, null);
  const stopped = player.play(dav.id);
  player.stop();
  pending[2].resolve(ready);
  await stopped;
  assert.equal(player.state.transport, 'idle');
  assert.equal(media.length, 1);
  const failed = player.play(ftp.id);
  pending[3].resolve(reply({ error: 'unavailable' }, false));
  await failed;
  assert.equal(player.state.transport, 'error');
  assert.equal(player.state.error, 'unavailable');
});

test('Sony: an obsolete cache lookup cannot cancel the newer job or publish its own job', async t => {
  virtualFiles(t);
  const cache = Promise.withResolvers();
  t.mock.method(fs, 'mkdir', async () => {});
  t.mock.method(fs, 'readFile', async () => cache.promise);
  const newer = { id: 'newer', state: 'processing', readers: 0 };
  const sony = Object.assign(Object.create(SonyWalkman.prototype), {
    store: { trackFile: descriptor }, cacheDir: path.resolve('virtual'), jobs: new Map([[newer.id, newer]]), queue: [],
    status: async () => ({ available: true }), drain: () => assert.fail('unexpected job'),
    cancel: () => assert.fail('newer job must be retained'),
  });
  let current = true;
  const task = sony.prepare(ftp.id, { dsee: true, dc: 0, vinyl: 0 }, { isCurrent: () => current });
  await flush();
  assert.equal(fs.readFile.mock.callCount(), 1);
  current = false;
  cache.resolve('{}');
  await assert.rejects(task, { status: 409 });
  assert.deepEqual([...sony.jobs.values()], [newer]);
});

test('automatic preload ACK is not playback; retargeted queues wait for natural end', async t => {
  const { player, media, host, native, downloads, ids, poll } = nativePlayer(t, 'none');
  player.configureArchivePlayback(tracks, 'archive-tracks');
  player.setQueue(tracks);
  assert.deepEqual(downloads, []);
  assert.deepEqual(ids('open'), []);
  await player.play(local.id);
  host.position = 99;
  await poll();
  assert.deepEqual(ids('queue'), [ftp.id]);
  assert.deepEqual(downloads, [ftp.id]);
  assert.equal(player.state.currentTrack.id, local.id);
  assert.equal(player.state.currentTime, 99);
  assert.equal(native.active.trackId, local.id);
  await poll();
  assert.equal(player.state.duration, 100);
  player.configureArchivePlayback([local, dav, smb], 'archive-tracks');
  await poll();
  assert.deepEqual(ids('queue'), [ftp.id]);
  assert.deepEqual(ids('open'), [local.id]);
  host.ended = true;
  await poll();
  assert.deepEqual(ids('open'), [local.id, dav.id]);
  assert.equal(player.state.currentTrack.id, dav.id);
  host.position = 99;
  await poll();
  assert.deepEqual(ids('queue'), [ftp.id, smb.id]);
  Object.assign(host, { trackId: smb.id, queuedTrackId: '', position: 1 });
  await poll();
  assert.equal(player.state.currentTrack.id, smb.id);
  assert.equal(native.active.trackId, smb.id);
  assert.equal(media.length, 0);
});

test('rapid native skips supersede slow FTP without blocking status or opening the stale source', async t => {
  const { player, host, downloads, files, requests, ids, poll } = nativePlayer(t);
  const gate = Promise.withResolvers();
  host.download = () => gate.promise;
  await player.play(local.id, tracks);
  const first = player.next();
  await flush();
  assert.deepEqual(downloads, [ftp.id]);
  host.position = 38;
  await poll();
  assert.equal(player.state.currentTime, 38);
  const second = player.next();
  await flush();
  assert.ok(requests.find(r => r.trackId === ftp.id).signal.aborted);
  assert.equal(player.state.currentTrack.id, smb.id);
  gate.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(files, [local.id, smb.id]);
  assert.deepEqual(ids('queue'), [smb.id]);
  assert.equal(ids('advance').length, 1);
  assert.equal(player.state.transitionNote, undefined);
});

test('metadata arriving mid-transition survives the foreground handoff without restarting audio', async t => {
  const { player, host, ids } = nativePlayer(t);
  const gate = Promise.withResolvers();
  host.download = () => gate.promise;
  await player.play(local.id, tracks);
  const switching = player.next();
  await flush();
  assert.equal(player.state.currentTrack.id, local.id);
  player.updateTrackMetadata([{ ...ftp, title: 'New tag' }]);
  gate.resolve();
  await switching;
  assert.equal(player.state.currentTrack.id, ftp.id);
  assert.equal(player.state.currentTrack.title, 'New tag');
  assert.equal(player.state.queue[1].title, 'New tag');
  assert.deepEqual(ids('open'), [local.id]);
  assert.deepEqual(ids('queue'), [ftp.id]);
});

test('an explicit slow FTP transition follows a regrouped catalog by ID without reshuffling it', async t => {
  const { player, host, ids, downloads, requests } = nativePlayer(t);
  const gate = Promise.withResolvers();
  host.download = () => gate.promise;
  player.configureArchivePlayback(tracks, 'album');
  await player.play(local.id, tracks);
  const switching = player.play(ftp.id, tracks);
  await flush();
  const tagged = { ...ftp, title: 'New tag' };
  player.updateTrackMetadata([tagged]);
  const program = [dav, smb, tagged, local];
  player.configureArchivePlayback(program, 'archive-tracks', [
    { id: 'one', title: 'First', tracks: [dav] },
    { id: 'two', title: 'New group', tracks: [smb, tagged, local] },
  ]);
  player.setPlaybackOrder('random');
  const reordered = player.state.queue;
  assert.equal(player.state.currentTrack.id, local.id);
  gate.resolve();
  await switching;
  assert.equal(requests.find(r => r.trackId === ftp.id).signal.aborted, false);
  assert.equal(player.state.currentTrack, tagged);
  assert.equal(player.state.queue, reordered);
  assert.equal(player.state.currentIndex, reordered.indexOf(tagged));
  assert.equal(player.state.currentList.title, 'New group');
  assert.deepEqual(downloads, [ftp.id]);
  assert.deepEqual(ids('open'), [local.id]);
  assert.deepEqual(ids('queue'), [ftp.id]);
  assert.equal(ids('advance').length, 1);
});

test('serial fallback uses the latest filtered queue and tags even during delayed clear', async t => {
  const { player, host, ids } = nativePlayer(t);
  const clear = Promise.withResolvers();
  player.configureArchivePlayback(tracks, 'album');
  await player.play(local.id, tracks);
  host.queueError = 'incompatible rate';
  host.clear = () => clear.promise;
  const switching = player.next();
  await flush();
  assert.deepEqual(ids('queue'), [ftp.id]);
  assert.equal(ids('clearQueue').length, 1);
  const tagged = { ...ftp, title: 'Latest title' };
  player.configureArchivePlayback([dav, smb, ftp], 'archive-tracks');
  player.updateTrackMetadata([tagged]);
  clear.resolve();
  await switching;
  assert.equal(player.state.currentTrack, tagged);
  assert.deepEqual(player.state.queue, [dav, smb, tagged]);
  assert.equal(player.state.currentIndex, 2);
  assert.deepEqual(ids('open'), [local.id, ftp.id]);
  assert.equal(ids('advance').length, 0);
});

test('removing a pending target revokes it even when its outgoing album is retained', async t => {
  const { player, host, ids, requests } = nativePlayer(t);
  const gate = Promise.withResolvers();
  host.download = () => gate.promise;
  player.configureArchivePlayback(tracks, 'album');
  await player.play(local.id, tracks);
  const switching = player.next();
  await flush();
  player.configureArchivePlayback([{ ...dav, albumId: 'other' }], 'album');
  gate.resolve();
  await switching;
  assert.ok(requests.find(r => r.trackId === ftp.id).signal.aborted);
  assert.equal(player.state.currentTrack.id, local.id);
  assert.equal(player.state.transport, 'playing');
  assert.deepEqual(ids('open'), [local.id]);
  assert.deepEqual(ids('queue'), []);
  assert.equal(ids('advance').length, 0);
});

test('native transition failure falls back once, but delayed cleanup after stop cannot restart', async t => {
  const { player, host, ids } = nativePlayer(t);
  await player.play(local.id, tracks);
  host.queueError = 'incompatible rate';
  await player.play(smb.id);
  assert.equal(player.state.currentTrack.id, smb.id);
  assert.equal(player.state.transport, 'playing');
  assert.deepEqual(ids('open'), [local.id, smb.id]);
  const clear = Promise.withResolvers();
  host.clear = () => clear.promise;
  const delayed = player.play(dav.id);
  await flush();
  assert.equal(ids('clearQueue').length, 2);
  player.stop();
  clear.resolve();
  await delayed;
  assert.equal(player.state.transport, 'idle');
  assert.deepEqual(ids('open'), [local.id, smb.id]);
});

test('native stop during start and late wire requests never supersede a newer session', async t => {
  const { player, host, native, files, requests, ids, downloads } = nativePlayer(t);
  const slow = Promise.withResolvers();
  host.download = () => slow.promise;
  const opening = player.play(ftp.id, tracks);
  await flush();
  player.stop();
  await player.play(dav.id);
  slow.resolve();
  await opening;
  assert.deepEqual(files, [dav.id]);
  assert.deepEqual(ids('open'), [dav.id]);
  const old = requests.find(request => request.trackId === ftp.id);
  await assert.rejects(native.start({ ...old, session: crypto.randomUUID() }), { status: 409 });
  const identity = { ...nativeFrontendIdentity(), session: player.state.nativeSessionId };
  await native.control({ ...identity, action: 'clearQueue', queueRevision: 3 });
  assert.equal((await native.queue({ ...identity, trackId: ftp.id, queueRevision: 2 })).stale, true);
  assert.deepEqual(downloads, [ftp.id]);
  host.download = async () => { throw new Error('offline'); };
  await assert.rejects(native.start({ ...old, session: crypto.randomUUID(), startSequence: old.startSequence + 2 }), /offline/);
  const recovered = await native.current(identity);
  assert.equal(recovered.trackId, dav.id);
  assert.equal(recovered.session, identity.session);
  assert.equal(recovered.state.playing, true);
});

test('recovery retains live or paused position without opening a source or preloading a rebuilt queue', async t => {
  const { player, host, native, settings, ids, poll } = nativePlayer(t);
  const session = crypto.randomUUID();
  Object.assign(host, { trackId: local.id, session, playing: true, position: 99 });
  native.active = { session, generation: 0, trackId: local.id, settings, desiredPlaying: true };
  const recovered = await native.current(nativeFrontendIdentity());
  player.configureArchivePlayback([local, dav], 'archive-tracks');
  assert.ok(player.restoreNativePlayback(recovered, tracks, { preserveQueue: false }));
  await poll();
  assert.equal(player.state.currentTime, 99);
  assert.equal(player.state.nativeSessionId, session);
  await player.toggle();
  await flush();
  assert.equal(player.state.transport, 'paused');
  assert.equal(player.state.currentTime, 99);
  assert.deepEqual(ids('open'), []);
  assert.deepEqual(ids('queue'), []);
});

test('queue revisions survive pause, released controls and reopen, but not a new frontend or session', async t => {
  const { player, native, downloads, ids, requests } = nativePlayer(t);
  await player.play(local.id, tracks);
  const identity = { ...nativeFrontendIdentity(), session: player.state.nativeSessionId };
  const queue = (queueRevision, track = ftp, owner = identity) => native.queue({ ...owner, trackId: track.id, queueRevision });
  const control = (action, queueRevision) => native.control({ ...identity, action, queueRevision, position: 33 });
  await control('pause', 2);
  assert.equal((await queue(1)).stale, true);
  await control('play');
  assert.equal((await queue(1)).stale, true);
  assert.equal((await queue(2, dav)).stale, true);
  assert.equal((await control('pause', 1)).stale, true);
  await control('pause', 3);
  await control('seek', 4);
  await control('clearQueue', 5);
  assert.equal((await queue(6)).queueCleared, true);
  await control('play');
  assert.equal((await queue(6)).stale, true);
  assert.equal((await queue(4, smb)).stale, true);
  assert.deepEqual(downloads, []);
  assert.deepEqual(ids('queue'), []);
  assert.equal((await queue(7)).queued, true);
  await control('clearQueue', 8);
  const opening = requests.find(request => request.url.endsWith('/start'));
  await native.start({ ...opening, startSequence: opening.startSequence + 1 });
  assert.equal((await queue(7)).stale, true);
  const nextSession = { ...identity, session: crypto.randomUUID() };
  await native.start({ ...opening, ...nextSession, startSequence: opening.startSequence + 2 });
  assert.equal((await queue(1, smb, nextSession)).queued, true);
  await native.control({ ...nextSession, action: 'clearQueue', queueRevision: 2 });
  const adopted = { ...nextSession, clientId: crypto.randomUUID(), clientStartedAt: identity.clientStartedAt + 10 };
  await native.current(adopted);
  assert.equal((await queue(9, ftp, nextSession)).stale, true);
  assert.equal((await queue(1, dav, adopted)).queued, true);
  assert.deepEqual(downloads, [ftp.id]);
  assert.deepEqual(ids('queue'), [ftp.id, smb.id, dav.id]);
});

test('FTP start, queue and resume unsubscribe only the disconnected consumer of shared bytes', async t => {
  const { native, settings, ids } = nativePlayer(t);
  const identity = { ...nativeFrontendIdentity(), session: crypto.randomUUID() };
  const start = { ...identity, trackId: ftp.id, volume: 1, position: 0, settings };
  const library = new FtpLibrary({ dataDir: 'virtual', createClient: () => assert.fail('unexpected network access') });
  native.ftp = library;
  library.track = id => ({ id, _size: 100 });
  library.trackFile = descriptor;
  library.download = () => assert.fail('unexpected download');
  library.readMetadata = async () => {};
  async function disconnect(run) {
    const gate = Promise.withResolvers();
    library.readMetadata = () => gate.promise;
    const shared = library.ensure(ftp.id);
    const job = library.reads.get(descriptor(ftp.id).path);
    const controller = new AbortController();
    const result = run(controller.signal);
    await flush();
    assert.equal(job.users.size, 2);
    const user = [...job.users].find(item => item.signal === controller.signal);
    assert.ok(user?.isCurrent());
    controller.abort();
    assert.equal(user.isCurrent(), false);
    assert.equal(job.users.size, 1);
    assert.equal((await result).stale, true);
    assert.equal(library.reads.get(job.file.path), job);
    gate.resolve();
    assert.deepEqual(await shared, descriptor(ftp.id));
    assert.equal(library.reads.size, 0);
  }
  await disconnect(signal => native.start(start, signal));
  assert.deepEqual(ids('open'), []);
  await native.start({ ...start, trackId: local.id });
  await disconnect(signal => native.queue({ ...identity, trackId: ftp.id, queueRevision: 1 }, signal));
  assert.deepEqual(ids('queue'), []);
  await native.start(start);
  await native.control({ ...identity, action: 'pause', queueRevision: 2 });
  await disconnect(signal => native.control({ ...identity, action: 'play' }, signal));
  assert.equal(native.active.released, true);
  assert.deepEqual(ids('open'), [local.id, ftp.id]);
  assert.deepEqual(ids('play'), []);
  assert.equal(native.musicOperations, 0);
});

test('disconnect while the host commits a queue entry clears only that entry', async t => {
  const { player, native, ids } = nativePlayer(t);
  await player.play(local.id, tracks);
  const identity = { ...nativeFrontendIdentity(), session: player.state.nativeSessionId };
  const command = native.command;
  const aborter = new AbortController();
  native.command = async request => {
    const result = await command(request);
    if (request.cmd === 'queue') aborter.abort();
    return result;
  };
  const result = await native.queue({ ...identity, trackId: ftp.id, queueRevision: 1 }, aborter.signal);
  assert.equal(result.stale, true);
  assert.deepEqual(ids('queue'), [ftp.id]);
  assert.equal(ids('clearQueue').length, 1);
  assert.equal(native.queued, undefined);
  assert.equal(native.active.trackId, local.id);
  assert.equal((await native.queue({ ...identity, trackId: smb.id, queueRevision: 2 })).queued, true);
  assert.equal(native.queued.trackId, smb.id);
  assert.equal(ids('clearQueue').length, 1);
});

test('superseded FTP failure becomes stale without a disconnect; current failures still propagate', async t => {
  const { native, host, settings, ids } = nativePlayer(t);
  const identity = { ...nativeFrontendIdentity(), session: crypto.randomUUID() };
  const start = { ...identity, volume: 1, position: 0, settings };
  const tasks = [];
  host.download = options => {
    const task = Promise.withResolvers();
    tasks.push({ ...task, ...options });
    return task.promise;
  };
  const old = native.start({ ...start, trackId: ftp.id });
  await native.start({ ...start, trackId: local.id });
  assert.equal(tasks[0].isCurrent(), false);
  tasks[0].reject(new Error('late'));
  assert.equal((await old).stale, true);
  const queue = queueRevision => native.queue({ ...identity, trackId: ftp.id, queueRevision });
  const obsolete = queue(1);
  await native.control({ ...identity, action: 'clearQueue', queueRevision: 2 });
  assert.equal(tasks[1].isCurrent(), false);
  tasks[1].reject(new Error('late'));
  assert.equal((await obsolete).stale, true);
  const current = queue(3);
  assert.equal(tasks[2].isCurrent(), true);
  tasks[2].reject(new Error('offline'));
  await assert.rejects(current, /offline/);
  assert.deepEqual(ids('queue'), []);
  assert.deepEqual(ids('open'), [local.id]);
});
