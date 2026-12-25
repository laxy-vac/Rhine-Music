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
function nativePlayer(t, manual = 'short', preferred = {}) {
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
    if (cmd === 'devices') return host.enumerate();
    if (cmd === 'status' && host.nextStatusError) {
      const error = host.nextStatusError;
      delete host.nextStatusError;
      return { ...host, error };
    }
    if (cmd === 'open') {
      host.beforeOpen?.(command);
      Object.assign(host, { session, trackId, backend: command.backend, position: command.position, ended: false, queuedTrackId: '' });
    }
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
  const settings = normalizeOutput({ backend: 'wasapi', processing: { transition: { manual } }, ...preferred });
  const { player, media } = silentPlayer(t, { outputSettings: settings }, async (url, init = {}) => {
    if (url === '/api/native/status') {
      requests.push({ url, method: init.method ?? 'GET' });
      return reply(await native.status());
    }
    const body = JSON.parse(init.body);
    requests.push({ url, ...body, signal: init.signal });
    const method = url.split('/').at(-1);
    assert.ok(['start', 'control', 'queue'].includes(method));
    try { return reply(await native[method](body, init.signal)); }
    catch (error) { return reply({ error: error.message }, false); }
  });
  const poll = async () => { t.mock.timers.tick(250); await flush(); };
  const ids = cmd => commands.filter(command => command.cmd === cmd).map(command => command.trackId);
  return { player, media, host, native, requests, commands, downloads, files, poll, ids, settings };
}

const usbOutput = { wasapiDevice: 'usb-dac', wasapiMode: 'exclusive', wasapiDsdMode: 'dop' };
const asioOutput = { backend: 'asio', device: 3, channel: 2 };
function deviceList(connected) {
  return {
    devicesASIO: [{ id: 3, name: 'USB ASIO' }],
    wasapiDevices: [
      { id: 'other-dac', name: 'USB DAC', isDefault: false },
      { id: 'speakers', name: 'Windows speakers', isDefault: true },
      ...(connected ? [{ id: 'usb-dac', name: 'USB DAC', isDefault: false }] : []),
    ],
  };
}

function assertWindowsFallback(player) {
  const { outputFallback, outputSettings } = player.state;
  assert.equal(outputFallback, true);
  assert.equal(outputSettings.backend, 'wasapi');
  assert.equal(outputSettings.wasapiDevice, 'default');
  assert.equal(outputSettings.wasapiMode, 'shared');
  assert.equal(outputSettings.wasapiDsdMode, 'pcm');
}

test('startup resolves a missing DAC before any play, without overwriting its preferences', async t => {
  const { player, host, commands, settings } = nativePlayer(t, 'none', usbOutput);
  host.enumerate = () => deviceList(false);
  await player.refreshOutputDevices();
  assertWindowsFallback(player);
  assert.deepEqual(player.preferredOutputSettings, settings);
  assert.equal(player.state.transport, 'idle');
  host.enumerate = () => { throw new Error('temporary enumeration failure'); };
  await player.refreshOutputDevices();
  assertWindowsFallback(player);
  await player.setOutputSettings(player.state.outputSettings);
  host.enumerate = () => deviceList(true);
  await player.refreshOutputDevices();
  assert.equal(player.state.outputFallback, false);
  assert.equal(player.preferredOutputSettings.wasapiDevice, 'default');
  assert.ok(commands.every(c => c.cmd === 'devices'));
});

test('ASIO driver identity survives reordering; a recycled index is not the same output', async t => {
  const { player, host, commands } = nativePlayer(t, 'none', asioOutput);
  host.enumerate = () => deviceList(true);
  await player.refreshOutputDevices();
  assert.equal(player.preferredOutputSettings.asioDriverName, 'USB ASIO');
  const other = { id: 3, name: 'Different ASIO' };
  host.enumerate = () => ({ ...deviceList(false), devicesASIO: [other] });
  await player.refreshOutputDevices();
  assertWindowsFallback(player);
  host.enumerate = () => ({ ...deviceList(true), devicesASIO: [other, { id: 1, name: 'USB ASIO' }] });
  await player.play(local.id, tracks);
  assert.deepEqual(commands.filter(c => c.cmd === 'open').map(c => [c.backend, c.device, c.channel]), [['asio', 1, 2]]);
  assert.equal(player.state.outputFallback, false);
});

test('loss between enumeration and open is retried without publishing a playback error', async t => {
  const { player, host, commands } = nativePlayer(t, 'none', usbOutput);
  const errors = [];
  player.subscribe(s => { if (s.error) errors.push(s.error); });
  host.enumerate = () => deviceList(true);
  host.beforeOpen = c => {
    if (c.wasapiDevice === usbOutput.wasapiDevice) throw new Error('WASAPI音频客户端创建失败 (HRESULT 0x88890004)');
  };
  await player.play(local.id, tracks, { position: 16, paused: false });
  assertWindowsFallback(player);
  assert.deepEqual(commands.filter(c => c.cmd === 'open').map(c => [c.wasapiDevice, c.position]), [['usb-dac', 16], ['default', 16]]);
  assert.deepEqual(errors, []);
});

test('adopting a temporary default stream preserves its session and the stored USB choice', async t => {
  const { player, host, native, ids } = nativePlayer(t, 'none', usbOutput);
  const session = crypto.randomUUID();
  host.enumerate = () => deviceList(false);
  Object.assign(host, { session, trackId: local.id, playing: true, position: 19, deviceId: 'speakers' });
  native.active = { session, generation: 0, trackId: local.id, settings: normalizeOutput({ backend: 'wasapi' }), desiredPlaying: true };
  assert.ok(player.restoreNativePlayback(await native.current(nativeFrontendIdentity()), tracks));
  await player.refreshOutputDevices();
  assertWindowsFallback(player);
  assert.equal(player.preferredOutputSettings.wasapiDevice, 'usb-dac');
  assert.equal(player.state.nativeSessionId, session);
  assert.equal(player.state.currentTime, 19);
  assert.deepEqual(ids('open'), []);
});

test('following the Windows default needs no extra device enumeration on play', async t => {
  const { player, requests, ids } = nativePlayer(t);
  await player.play(local.id, tracks);
  assert.equal(player.state.transport, 'playing');
  assert.equal(player.state.outputFallback, false);
  assert.deepEqual(ids('open'), [local.id]);
  assert.ok(!requests.some(r => r.url === '/api/native/status'));
});

test('WASAPI preflights the saved endpoint by ID, falls back before open and restores it when idle', async t => {
  const { player, host, commands, requests } = nativePlayer(t, 'none', usbOutput);
  let connected = true;
  host.enumerate = () => deviceList(connected);
  const opens = () => commands.filter(c => c.cmd === 'open').map(c => [c.wasapiDevice, c.wasapiMode]);
  await player.play(local.id, tracks);
  assert.deepEqual(requests[0], { url: '/api/native/status', method: 'GET' });
  assert.deepEqual(opens(), [['usb-dac', 'exclusive']]);
  assert.equal(player.state.transport, 'playing');
  assert.equal(player.state.outputFallback, false);
  player.stop();
  connected = false;
  await player.play(local.id);
  assertWindowsFallback(player);
  assert.equal(player.state.transport, 'playing');
  assert.deepEqual(opens(), [['usb-dac', 'exclusive'], ['default', 'shared']]);
  player.stop();
  connected = true;
  await player.refreshOutputDevices();
  assert.equal(player.state.transport, 'idle');
  assert.equal(player.state.outputFallback, false);
  assert.equal(player.state.outputSettings.wasapiDevice, 'usb-dac');
  assert.equal(player.state.outputSettings.wasapiMode, 'exclusive');
  assert.equal(player.state.outputSettings.wasapiDsdMode, 'dop');
  assert.equal(opens().length, 2);
});

for (const defaultFails of [false, true]) {
  test(`listed ASIO driver unavailable: retry Windows default once (${defaultFails ? 'also unavailable' : 'success'})`, async t => {
    const { player, host, commands, requests } = nativePlayer(t, 'none', asioOutput);
    host.enumerate = () => deviceList(false);
    let attempts = 0;
    host.beforeOpen = command => {
      if (++attempts > 2) throw new Error('unexpected additional open');
      if (command.backend === 'asio') throw new Error('ASIO driver unavailable (3)');
      if (defaultFails) throw new Error('WASAPI默认播放设备不可用');
    };
    await player.play(local.id, tracks);
    assert.deepEqual(requests[0], { url: '/api/native/status', method: 'GET' });
    const opens = commands.filter(c => c.cmd === 'open');
    assert.deepEqual(opens.map(c => [c.backend, c.trackId]), [['asio', local.id], ['wasapi', local.id]]);
    assert.equal(opens[0].device, 3);
    assert.equal(opens[1].wasapiDevice, 'default');
    assert.equal(opens[1].wasapiMode, 'shared');
    if (defaultFails) {
      assert.equal(player.state.transport, 'error');
      assert.ok(player.state.error);
    } else {
      assertWindowsFallback(player);
      assert.equal(player.state.transport, 'playing');
      assert.equal(player.state.error, null);
    }
  });
}

for (const error of ['FFmpeg decode failed', 'ASIO output format is unsupported (6)']) {
  test(`non-device failure does not switch output: ${error}`, async t => {
    const { player, host, commands } = nativePlayer(t, 'none', asioOutput);
    host.enumerate = () => deviceList(true);
    host.beforeOpen = () => { throw new Error(error); };
    await player.play(local.id, tracks);
    assert.deepEqual(commands.filter(c => c.cmd === 'open').map(c => c.backend), ['asio']);
    assert.equal(player.state.outputFallback, false);
    assert.equal(player.state.outputSettings.backend, 'asio');
    assert.equal(player.state.transport, 'error');
    assert.ok(player.state.error);
  });
}

for (const manual of ['none', 'short']) test(`live unplug resumes on Windows at the same position; reconnect waits for the next start (${manual})`, async t => {
  const { player, host, poll, commands, ids } = nativePlayer(t, manual, usbOutput);
  let connected = true;
  host.enumerate = () => deviceList(connected);
  host.beforeOpen = ({ wasapiDevice }) => { host.deviceId = wasapiDevice === 'default' ? 'speakers' : wasapiDevice; };
  const opens = () => commands.filter(c => c.cmd === 'open').map(c => [c.trackId, c.wasapiDevice, c.position]);
  await player.play(local.id, tracks);
  host.position = 28.75;
  await poll();
  connected = false;
  await player.refreshOutputDevices();
  assertWindowsFallback(player);
  assert.equal(player.state.transport, 'playing');
  assert.equal(player.state.currentTime, 28.75);
  assert.deepEqual(opens(), [[local.id, 'usb-dac', 0], [local.id, 'default', 28.75]]);
  const fallbackSession = player.state.nativeSessionId;
  host.position = 31;
  await poll();
  connected = true;
  await player.refreshOutputDevices();
  assertWindowsFallback(player);
  assert.equal(player.state.nativeSessionId, fallbackSession);
  assert.equal(player.state.transport, 'playing');
  assert.equal(player.state.currentTime, 31);
  assert.equal(opens().length, 2);
  assert.equal(ids('play').length, 2);
  await player.play(smb.id);
  assert.equal(player.state.outputFallback, false);
  assert.equal(player.state.transport, 'playing');
  assert.deepEqual(opens().slice(2), [[smb.id, 'usb-dac', 0]]);
});

for (const connected of [true, false]) {
  test(`WASAPI callback failure rechecks the live endpoint; USB ${connected ? 'present' : 'absent'}`, async t => {
    const { player, host, poll, commands, ids } = nativePlayer(t, 'none', usbOutput);
    host.enumerate = () => deviceList(true);
    await player.play(local.id, tracks);
    host.position = 42.25;
    await poll();
    const before = ids('devices').length;
    host.enumerate = () => deviceList(connected);
    host.nextStatusError = 'WASAPI PCM render callback failed';
    await poll();
    assert.ok(ids('devices').length > before, 'callback has no HRESULT; re-enumerate before deciding');
    const opens = commands.filter(c => c.cmd === 'open').map(c => [c.wasapiDevice, c.position]);
    if (connected) {
      assert.deepEqual(opens, [['usb-dac', 0]]);
      assert.equal(player.state.outputFallback, false);
      assert.equal(player.state.transport, 'error');
      assert.ok(player.state.error);
    } else {
      assert.deepEqual(opens, [['usb-dac', 0], ['default', 42.25]]);
      assertWindowsFallback(player);
      assert.equal(player.state.transport, 'playing');
      assert.equal(player.state.currentTrack.id, local.id);
      assert.equal(player.state.currentTime, 42.25);
      assert.equal(player.state.error, null);
    }
  });
}

test('bit-perfect USB loss restores the user gain instead of sending full scale to Windows', async t => {
  const { player, host, commands } = nativePlayer(t, 'none', { ...usbOutput, processing: { bitPerfect: true } });
  host.enumerate = () => deviceList(true);
  player.setVolume(0.23);
  await player.play(local.id, tracks);
  assert.equal(player.state.volumeLocked, true);
  host.enumerate = () => deviceList(false);
  await player.refreshOutputDevices();
  assertWindowsFallback(player);
  assert.equal(player.state.transport, 'playing');
  assert.equal(player.state.volumeLocked, false);
  assert.equal(player.state.volume, 0.23);
  assert.equal(player.state.outputSettings.processing.bitPerfect, false);
  assert.equal(player.preferredOutputSettings.processing.bitPerfect, true);
  assert.deepEqual(commands.filter(c => c.cmd === 'open').map(c => [c.wasapiDevice, c.wasapiMode, c.processing.bitPerfect, c.volume]),
    [['usb-dac', 'exclusive', true, 1], ['default', 'shared', false, 0.23]]);
});

test('unplugging while paused keeps the cursor and waits for resume before playing on the default', async t => {
  const { player, host, poll, ids, commands } = nativePlayer(t, 'none', usbOutput);
  host.enumerate = () => deviceList(true);
  await player.play(local.id, tracks);
  host.position = 37.5;
  await poll();
  await player.toggle();
  await flush();
  assert.equal(player.state.transport, 'paused');
  assert.equal(player.state.currentTime, 37.5);
  host.enumerate = () => deviceList(false);
  await player.refreshOutputDevices();
  assert.equal(player.state.transport, 'paused');
  assert.equal(player.state.playing, false);
  assert.equal(player.state.currentTime, 37.5);
  assert.equal(ids('play').length, 1);
  await player.toggle();
  assertWindowsFallback(player);
  assert.equal(player.state.transport, 'playing');
  assert.equal(player.state.currentTrack.id, local.id);
  assert.equal(player.state.currentTime, 37.5);
  const opens = commands.filter(c => c.cmd === 'open');
  assert.deepEqual(opens.map(c => [c.wasapiDevice, c.position]), [['usb-dac', 0], ['default', 37.5]]);
  assert.equal(ids('play').length, 2);
});

test('resume preflights the saved DAC even if no device-change notification arrived', async t => {
  const { player, host, commands } = nativePlayer(t, 'none', usbOutput);
  host.enumerate = () => deviceList(true);
  await player.play(local.id, tracks);
  host.position = 21;
  await player.toggle();
  await flush();
  host.enumerate = () => deviceList(false);
  const beforeResume = commands.length;
  await player.toggle();
  const resume = commands.slice(beforeResume).filter(c => c.cmd === 'devices' || c.cmd === 'open');
  assert.equal(resume[0]?.cmd, 'devices');
  assert.deepEqual(resume.filter(c => c.cmd === 'open').map(c => [c.wasapiDevice, c.position]), [['default', 21]]);
  assertWindowsFallback(player);
  assert.equal(player.state.transport, 'playing');
});

test('a late device refresh cannot override a newer explicit output selection', async t => {
  const { player, host, ids } = nativePlayer(t, 'none', usbOutput);
  const gate = Promise.withResolvers();
  host.enumerate = () => gate.promise;
  const pending = player.refreshOutputDevices();
  await flush();
  assert.equal(ids('devices').length, 1);
  host.enumerate = () => deviceList(true);
  const selected = player.setOutputSettings(normalizeOutput({ backend: 'wasapi', wasapiDevice: 'other-dac' }));
  await flush();
  gate.resolve({ wasapiDevices: deviceList(false).wasapiDevices.filter(device => device.isDefault) });
  await Promise.all([pending, selected]);
  assert.equal(player.state.outputSettings.wasapiDevice, 'other-dac');
  assert.equal(player.state.outputFallback, false);
  assert.deepEqual(ids('open'), []);
});

test('stop during device preflight prevents a late fallback from opening the song', async t => {
  const { player, host, ids, files } = nativePlayer(t, 'none', usbOutput);
  const gate = Promise.withResolvers();
  host.enumerate = () => gate.promise;
  const pending = player.play(local.id, tracks);
  await flush();
  assert.equal(ids('devices').length, 1);
  player.stop();
  gate.resolve(deviceList(false));
  await pending;
  assert.equal(player.state.transport, 'idle');
  assert.equal(player.state.outputFallback, false);
  assert.equal(player.state.outputSettings.wasapiDevice, 'usb-dac');
  assert.deepEqual(files, []);
  assert.deepEqual(ids('open'), []);
});

test('routing: a supplied snapshot supersedes pending preflight without dropping play', async t => {
  const { player, host, commands } = nativePlayer(t, 'none', usbOutput);
  const old = Promise.withResolvers();
  host.enumerate = () => old.promise;
  const starting = player.play(local.id, tracks);
  await flush();
  await player.refreshOutputDevices({ available: true, devices: [], wasapiAvailable: true, wasapiDevices: deviceList(false).wasapiDevices });
  old.resolve(deviceList(true));
  await starting;
  assert.equal(player.state.transport, 'playing');
  assertWindowsFallback(player);
  assert.deepEqual(commands.filter(c => c.cmd === 'open').map(c => c.wasapiDevice), ['default']);
});

test('routing: a device change during preflight invalidates the snapshot before opening a source', async t => {
  const { player, host, ids, commands } = nativePlayer(t, 'none', usbOutput);
  const old = Promise.withResolvers();
  host.enumerate = () => old.promise;
  const play = player.play(local.id, tracks, { position: 13.75, paused: false });
  await flush();
  assert.equal(ids('devices').length, 1);
  host.enumerate = () => deviceList(false);
  const changed = player.refreshOutputDevices();
  old.resolve(deviceList(true));
  await Promise.all([play, changed]);
  await flush();
  assert.ok(ids('devices').length >= 2, 'the unplug notification needs a post-change snapshot');
  assert.deepEqual(commands.filter(c => c.cmd === 'open').map(c => [c.trackId, c.wasapiDevice, c.position]),
    [[local.id, 'default', 13.75]]);
  assert.equal(ids('play').length, 1);
  assertWindowsFallback(player);
  assert.equal(player.state.transport, 'playing');
  assert.equal(player.preferredOutputSettings.wasapiDevice, 'usb-dac');
});

for (const stop of [false, true]) {
  test(`routing: delayed device change and rapid retarget respect the latest ${stop ? 'stop' : 'track'}`, async t => {
    const { player, host, commands, ids, downloads } = nativePlayer(t, 'none', usbOutput);
    const old = Promise.withResolvers(), fresh = Promise.withResolvers();
    host.enumerate = () => old.promise;
    const first = player.play(ftp.id, tracks);
    await flush();
    assert.equal(ids('devices').length, 1);
    host.enumerate = () => fresh.promise;
    const changed = player.refreshOutputDevices();
    const second = player.play(smb.id);
    await flush();
    if (stop) player.stop();
    fresh.resolve(deviceList(false));
    await flush();
    old.resolve(deviceList(true));
    await Promise.all([first, changed, second]);
    await flush();
    assert.deepEqual(downloads, []);
    assert.deepEqual(commands.filter(c => c.cmd === 'open').map(c => [c.trackId, c.wasapiDevice]),
      stop ? [] : [[smb.id, 'default']]);
    assert.equal(ids('play').length, stop ? 0 : 1);
    assert.equal(player.state.transport, stop ? 'idle' : 'playing');
    assert.equal(player.preferredOutputSettings.wasapiDevice, 'usb-dac');
    if (!stop) {
      assert.equal(player.state.currentTrack.id, smb.id);
      assertWindowsFallback(player);
    }
  });
}

test('routing: an installed but offline ASIO driver is not retried on each natural end', async t => {
  const { player, host, commands, poll, ids } = nativePlayer(t, 'none', asioOutput);
  let online = false;
  host.enumerate = () => deviceList(online);
  host.beforeOpen = command => {
    if (command.backend === 'asio' && !online) throw new Error('ASIO driver unavailable (3)');
    host.deviceId = command.backend === 'asio' ? '3' : 'speakers';
  };
  const opens = () => commands.filter(c => c.cmd === 'open').map(c => [c.backend, c.trackId, c.volume]);
  player.setVolume(0.19);
  await player.play(local.id, [local, smb, dav]);
  assertWindowsFallback(player);
  for (const next of [smb, dav]) {
    host.ended = true;
    await poll();
    assert.equal(player.state.currentTrack.id, next.id);
    assert.equal(player.state.transport, 'playing');
    assertWindowsFallback(player);
  }
  assert.deepEqual(opens(), [['asio', local.id, 0.19], ['wasapi', local.id, 0.19],
    ['wasapi', smb.id, 0.19], ['wasapi', dav.id, 0.19]]);
  assert.equal(ids('play').length, 3);
  assert.equal(player.preferredOutputSettings.asioDriverName, 'USB ASIO');
  online = true;
  await player.refreshOutputDevices();
  assert.equal(opens().length, 4, 'reconnect must not interrupt the audible track');
  await player.play(local.id);
  assert.deepEqual(opens().slice(4), [['asio', local.id, 0.19]]);
  assert.equal(player.state.outputFallback, false);
  assert.equal(player.state.transport, 'playing');
});

for (const callback of [false, true]) {
  test(`routing: the active Windows default disappears during ${callback ? 'render' : 'device refresh'}`, async t => {
    const { player, host, commands, poll, ids } = nativePlayer(t, 'none');
    let endpoint = 'usb-dac';
    host.beforeOpen = () => { host.deviceId = endpoint; };
    host.enumerate = () => deviceList(false);
    player.setVolume(0.31);
    await player.play(local.id, tracks);
    host.position = 32.5;
    await poll();
    assert.equal(player.state.nativeOutputStatus.deviceId, 'usb-dac');
    endpoint = 'speakers';
    if (callback) {
      host.nextStatusError = 'WASAPI PCM render callback failed';
      await poll();
    } else await player.refreshOutputDevices();
    assert.equal(player.state.nativeOutputStatus?.deviceId, 'speakers');
    assert.equal(player.state.outputFallback, false);
    assert.equal(player.preferredOutputSettings.wasapiDevice, 'default');
    assert.equal(player.state.transport, 'playing');
    assert.equal(player.state.currentTime, 32.5);
    await player.refreshOutputDevices();
    assert.deepEqual(commands.filter(c => c.cmd === 'open').map(c => [c.wasapiDevice, c.position, c.volume]),
      [['default', 0, 0.31], ['default', 32.5, 0.31]]);
    assert.equal(ids('play').length, 2);
  });
}

test('hotplug: ten rapid plays share one unresolved device list and open only the last ID', async t => {
  const { player, host, files, ids } = nativePlayer(t, 'none', usbOutput);
  const gate = Promise.withResolvers();
  host.enumerate = () => gate.promise;
  const burst = Array.from({ length: 10 }, (_, n) => ({ ...local, id: `track-${n}` }));
  player.setQueue(burst);
  const pending = burst.map(track => player.play(track.id));
  await flush();
  assert.deepEqual(files, []);
  gate.resolve(deviceList(true));
  await Promise.all(pending);
  assert.deepEqual(ids('open'), ['track-9']);
  assert.equal(ids('play').length, 1);
  assert.equal(player.state.currentTrack.id, 'track-9');
  assert.equal(ids('devices').length, 1);
});

test('hotplug: a new Windows default never inherits an unplugged DAC’s full-scale route', async t => {
  const { player, host, commands, poll } = nativePlayer(t, 'none', {
    wasapiMode: 'exclusive', wasapiDsdMode: 'dop', processing: { bitPerfect: true },
  });
  let attached = true, endpoint = 'usb-dac';
  host.enumerate = () => ({ wasapiDevices: deviceList(attached).wasapiDevices.map(d => ({ ...d, isDefault: d.id === endpoint })) });
  host.beforeOpen = () => { host.deviceId = endpoint; };
  const routes = () => commands.filter(c => c.cmd === 'open').map(c => [c.wasapiMode, c.processing.bitPerfect, c.volume]);
  player.setVolume(0.17);
  await player.play(local.id, tracks);
  host.position = 17;
  await poll();
  assert.equal(player.state.nativeOutputStatus.deviceId, 'usb-dac');
  attached = false;
  endpoint = 'speakers';
  await player.refreshOutputDevices();
  assert.deepEqual(routes(), [['exclusive', true, 1], ['shared', false, 0.17]]);
  assert.equal(player.state.currentTime, 17);
  assert.equal(player.state.volumeLocked, false);
  assert.equal(player.state.outputSettings.wasapiDsdMode, 'pcm');
  assert.equal(player.preferredOutputSettings.processing.bitPerfect, true);
  await player.refreshOutputDevices();
  attached = true; // Connected but NOT the default: speakers must stay protected.
  await player.refreshOutputDevices();
  assert.equal(routes().length, 2);
  await player.play(smb.id);
  assert.deepEqual(routes().slice(2), [['shared', false, 0.17]]);
  player.stop();
  endpoint = 'usb-dac';
  await player.refreshOutputDevices();
  await player.play(dav.id);
  assert.deepEqual(routes().slice(3), [['exclusive', true, 1]]);
  assert.equal(player.state.nativeOutputStatus.deviceId, 'usb-dac');
});

const asioReset = 'ASIO device changed or requested reset; select the device again';
for (const persistent of [false, true]) {
  test(`hotplug: a ${persistent ? 'persistent' : 'transient'} ASIO reset retries the existing driver first`, async t => {
    const { player, host, poll, commands } = nativePlayer(t, 'none', asioOutput);
    host.enumerate = () => deviceList(true);
    await player.play(local.id, tracks);
    host.position = 15.5;
    await poll();
    for (let count = 0; count < (persistent ? 5 : 1); count++) {
      if (player.state.transport !== 'playing' || player.state.outputSettings.backend !== 'asio') break;
      host.nextStatusError = asioReset;
      await poll();
    }
    const opens = commands.filter(c => c.cmd === 'open');
    assert.deepEqual(opens.slice(0, 2).map(c => [c.backend, c.device, c.channel, c.position]),
      [['asio', 3, 2, 0], ['asio', 3, 2, 15.5]]);
    if (!persistent) {
      assert.equal(opens.length, 2);
      assert.equal(player.state.outputFallback, false);
      assert.equal(player.state.transport, 'playing');
      assert.equal(player.state.error, null);
    } else {
      assert.ok(opens.length < 6, 'immediate consecutive resets must not keep reopening the same driver');
      assert.ok(player.state.transport === 'error' || (player.state.transport === 'playing' && player.state.outputFallback));
    }
  });
}

test('hotplug: the failed WASAPI status has a more recent cursor than the previous poll', async t => {
  const { player, host, poll, commands } = nativePlayer(t, 'none', usbOutput);
  host.enumerate = () => deviceList(true);
  await player.play(local.id, tracks);
  host.position = 42;
  await poll();
  assert.equal(player.state.currentTime, 42);
  host.position = 42.1875;
  host.enumerate = () => deviceList(false);
  host.nextStatusError = 'WASAPI PCM render callback failed';
  await poll();
  assertWindowsFallback(player);
  assert.deepEqual(commands.filter(c => c.cmd === 'open').map(c => [c.wasapiDevice, c.position]),
    [['usb-dac', 0], ['default', 42.1875]]);
  assert.equal(player.state.currentTime, 42.1875);
});

test('hotplug: a delayed device diagnosis for A cannot hijack a manual selection of B', async t => {
  const { player, host, poll, commands, ids } = nativePlayer(t, 'none', usbOutput);
  host.enumerate = () => deviceList(true);
  await player.play(local.id, tracks);
  const diagnosis = Promise.withResolvers();
  host.enumerate = () => diagnosis.promise;
  host.nextStatusError = 'WASAPI PCM render callback failed';
  await poll();
  assert.ok(ids('devices').length >= 2);
  host.enumerate = () => deviceList(false);
  const selected = player.play(smb.id);
  diagnosis.resolve(deviceList(false));
  await selected;
  await flush();
  assert.deepEqual(commands.filter(c => c.cmd === 'open').map(c => [c.trackId, c.wasapiDevice]),
    [[local.id, 'usb-dac'], [smb.id, 'default']]);
  assert.equal(player.state.currentTrack.id, smb.id);
  assert.equal(player.state.transport, 'playing');
  assert.equal(player.state.error, null);
});

for (const action of ['recover', 'stop', 'retarget', 'still present']) {
  test(`recovery: Windows reports endpoint removal after the render fault (${action})`, async t => {
    const { player, host, commands, ids, poll } = nativePlayer(t, 'none', usbOutput);
    host.enumerate = () => deviceList(true);
    await player.play(local.id, tracks);
    host.position = 18.375;
    host.nextStatusError = 'WASAPI PCM render callback failed';
    await poll(); // The first diagnosis still sees the DAC.
    const initialProbes = ids('devices').length;
    assert.ok(initialProbes >= 2);
    t.mock.timers.tick(110);
    host.enumerate = () => deviceList(action === 'still present');
    if (action === 'stop') player.stop();
    if (action === 'retarget') await player.play(smb.id);
    t.mock.timers.tick(110);
    await flush();
    const opens = () => commands.filter(c => c.cmd === 'open').map(c => [c.trackId, c.wasapiDevice, c.position]);
    const expected = [[local.id, 'usb-dac', 0]];
    if (action === 'recover' || action === 'retarget') {
      const target = action === 'recover' ? local.id : smb.id;
      const position = action === 'recover' ? 18.375 : 0;
      expected.push([target, 'default', position]);
      assertWindowsFallback(player);
      assert.equal(player.state.currentTrack.id, target);
      assert.equal(player.state.currentTime, position);
      assert.equal(player.state.transport, 'playing');
      assert.equal(player.state.error, null);
    } else assert.equal(player.state.transport, action === 'stop' ? 'idle' : 'error');
    assert.deepEqual(opens(), expected);
    // No recurring retry loop, delayed duplicate open, or revival of the old ID.
    t.mock.timers.tick(2000);
    await flush();
    if (action === 'recover' || action === 'still present') assert.equal(ids('devices').length, initialProbes + 1);
    assert.deepEqual(opens(), expected);
    assert.equal(ids('play').length, expected.length);
  });
}

test('recovery: returning USB does not mask an unrelated error on a still-present default', async t => {
  const { player, host, poll, ids } = nativePlayer(t, 'none', usbOutput);
  host.enumerate = () => deviceList(false);
  host.deviceId = 'speakers';
  await player.play(local.id, tracks);
  assertWindowsFallback(player);
  host.nextStatusError = 'WASAPI PCM render callback failed';
  await poll();
  assert.equal(player.checkingInterruptedOutput, true);
  host.enumerate = () => deviceList(true);
  await player.refreshOutputDevices();
  assert.equal(player.state.transport, 'error');
  assert.equal(ids('play').length, 1);
  const now = performance.now();
  t.mock.method(performance, 'now', () => now + 1600);
  assert.equal(player.checkingInterruptedOutput, false);
});

test('recovery: a routine device refresh does not unblock an offline but listed ASIO driver', async t => {
  const { player, host, commands } = nativePlayer(t, 'none', asioOutput);
  host.enumerate = () => deviceList(false);
  host.beforeOpen = c => { if (c.backend === 'asio') throw new Error('ASIO driver unavailable (3)'); };
  await player.play(local.id, tracks);
  assertWindowsFallback(player);
  await player.refreshOutputDevices(undefined, false);
  await player.play(dav.id);
  assertWindowsFallback(player);
  assert.equal(player.preferredOutputSettings.asioDriverName, 'USB ASIO');
  assert.equal(player.state.transport, 'playing');
  assert.deepEqual(commands.filter(c => c.cmd === 'open').map(c => [c.trackId, c.backend]),
    [[local.id, 'asio'], [local.id, 'wasapi'], [dav.id, 'wasapi']]);
});

test('recovery: reload discards a released lost-device session and waits for explicit resume', async t => {
  const { player, host, native, settings, commands, requests, ids } = nativePlayer(t, 'none', usbOutput);
  const session = crypto.randomUUID();
  host.enumerate = () => deviceList(false);
  native.active = { session, generation: 0, trackId: smb.id, settings, released: true, targetVolume: 0.24,
    releasedState: { session, trackId: smb.id, position: 36.25, duration: 100, deviceId: 'usb-dac',
      error: 'WASAPI音频客户端创建失败 (HRESULT 0x88890004)' } };
  const recovered = await native.current(nativeFrontendIdentity());
  assert.equal(recovered.state.deviceReleased, true);
  assert.ok(player.restoreNativePlayback(recovered, tracks));
  await flush();
  assert.deepEqual(requests.filter(r => r.action === 'stop').map(r => r.session), [session]);
  assert.equal(native.active, undefined);
  assert.equal(player.state.nativeSessionId, undefined);
  assert.equal(player.state.transport, 'paused');
  assert.equal(player.state.currentTrack.id, smb.id);
  assert.equal(player.state.currentTime, 36.25);
  assert.deepEqual(ids('open'), []);
  assert.deepEqual(ids('play'), []);
  await player.toggle();
  assertWindowsFallback(player);
  assert.equal(player.state.transport, 'playing');
  assert.notEqual(player.state.nativeSessionId, session);
  assert.deepEqual(commands.filter(c => c.cmd === 'open').map(c => [c.trackId, c.position, c.volume]), [[smb.id, 36.25, 0.24]]);
});

test('recovery: a status reporting both automatic handoff and device loss resumes the new foreground', async t => {
  const { player, host, commands, poll, ids } = nativePlayer(t, 'none', usbOutput);
  host.enumerate = () => deviceList(true);
  await player.play(local.id, [local, smb, dav]);
  host.position = 99;
  await poll();
  assert.deepEqual(ids('queue'), [smb.id]);
  assert.equal(player.state.currentTrack.id, local.id);
  host.enumerate = () => deviceList(false);
  Object.assign(host, { trackId: smb.id, queuedTrackId: '', transitionSerial: 1, position: 0.375,
    nextStatusError: 'WASAPI PCM render callback failed' });
  await poll();
  assertWindowsFallback(player);
  assert.equal(player.state.transport, 'playing');
  assert.equal(player.state.currentTrack.id, smb.id);
  assert.equal(player.state.currentIndex, 1);
  assert.equal(player.state.currentTime, 0.375);
  assert.deepEqual(commands.filter(c => c.cmd === 'open').map(c => [c.trackId, c.wasapiDevice, c.position]),
    [[local.id, 'usb-dac', 0], [smb.id, 'default', 0.375]]);
});

test('recovery: interface cue device loss while paused cannot start music or lose the cursor', async t => {
  const { player, host, commands, ids } = nativePlayer(t, 'none', asioOutput);
  host.enumerate = () => deviceList(true);
  await player.play(local.id, tracks);
  host.position = 12.75;
  await player.toggle();
  await flush();
  assert.equal(player.state.currentTime, 12.75);
  player.reportInterfaceDeviceLoss('ASIO driver unavailable (3)');
  await flush();
  assertWindowsFallback(player);
  assert.equal(player.state.transport, 'paused');
  assert.equal(player.state.currentTime, 12.75);
  assert.equal(ids('play').length, 1);
  assert.deepEqual(ids('open'), [local.id]);
  await player.toggle();
  assert.equal(player.state.transport, 'playing');
  assert.equal(player.state.currentTrack.id, local.id);
  assert.equal(player.state.currentTime, 12.75);
  assert.deepEqual(commands.filter(c => c.cmd === 'open').map(c => [c.backend, c.position]), [['asio', 0], ['wasapi', 12.75]]);
});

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
  const cachedPath = path.join(library.cacheDir, path.basename(descriptor(ftp.id).path));
  t.mock.method(fs, 'lstat', async name => {
    if (name === library.cacheDir) return { isDirectory: () => true };
    assert.equal(name, cachedPath);
    return { isFile: () => true, size: 100 };
  });
  t.mock.method(fs, 'mkdir', () => assert.fail('unexpected cache directory creation'));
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
