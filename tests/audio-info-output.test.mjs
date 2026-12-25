import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// i18n reads the locale once at import. Isolate each locale and never read real storage.
async function loadInfo(locale) {
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => locale } });
  const hooks = registerHooks({ resolve(name, context, next) {
    if (context.parentURL?.includes('/src/audio-info.ts?')) {
      if (name === './i18n') name = `./i18n.ts?${locale}`;
      if (name === './native-audio') name += '.ts';
    }
    return next(name, context);
  } });
  try {
    return await import(`../src/audio-info.ts?${locale}`);
  } finally {
    hooks.deregister();
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
    else delete globalThis.localStorage;
  }
}

const zh = await loadInfo('zh-CN');
const en = await loadInfo('en');
const speakers = { id: 'built-in', name: 'Speakers', isDefault: true };
const devices = { available: true, devices: [], wasapiAvailable: true, wasapiDevices: [speakers] };
const session = { backend: 'wasapi', wasapiMode: 'shared', deviceId: speakers.id, deviceName: speakers.name, mode: 'pcm' };
const state = {
  backend: 'wasapi', transport: 'playing', playing: true, volume: 0.5, currentTrack: { format: 'FLAC' },
  sonySettings: {}, sonyProcessing: { state: 'off' }, outputFallback: true, nativeOutputStatus: session,
  outputSettings: { backend: 'wasapi', wasapiDevice: 'default', wasapiMode: 'shared', processing: {}, asioDriverName: 'USB DAC' },
};

function views(info, player, status) {
  const summary = info.audioSignalSummary(player, status);
  const chain = info.audioChainNodes(player, status);
  return [summary, Object.fromEntries(chain.map(node => [node.id, node]))];
}

test('temporary Windows default is explicit in both views; normal default is not a fallback', () => {
  for (const [info, label] of [[zh, /Windows 默认设备（临时）/], [en, /Windows default \(temporary\)/]]) {
    for (const view of views(info, state, devices)) {
      assert.match(view.device.value, /Speakers/);
      assert.match(`${view.device.value} ${view.device.detail}`, label);
      assert.doesNotMatch(JSON.stringify(view.device), /USB DAC/);
    }
    for (const view of views(info, { ...state, outputFallback: false }, devices)) {
      assert.doesNotMatch(JSON.stringify(view.device), label);
    }
  }
});

test('paused and released sessions do not name a stale endpoint or report live default changes', () => {
  for (const [transport, deviceReleased, label] of [['paused', false, /已暂停/], ['paused', true, /设备已释放/], ['playing', true, /设备已释放/]]) {
    const player = { ...state, transport, playing: transport === 'playing', nativeOutputStatus: { ...session, deviceReleased, deviceId: 'old', deviceName: 'Old DAC' } };
    for (const view of views(zh, player, devices)) {
      assert.match(view.device.value, label);
      assert.match(view.output.value, label);
      assert.doesNotMatch(JSON.stringify([view.device, view.output]), /Old DAC|仍使用|已变化|当前以 WASAPI/);
    }
  }
});

test('list failure, no devices, no default and missing live identity are distinct', () => {
  const player = { ...state, nativeOutputStatus: { backend: 'wasapi' } };
  for (const [status, label] of [
    [{ ...devices, wasapiDevices: [], wasapiError: 'failed' }, /设备名称未读取/],
    [{ ...devices, wasapiDevices: [] }, /无可用播放设备/],
    [{ ...devices, wasapiDevices: [{ ...speakers, isDefault: false }] }, /无默认播放设备/],
    [devices, /设备名称未读取/],
  ]) {
    for (const view of views(zh, player, status)) {
      assert.match(view.device.value, label);
      assert.doesNotMatch(view.device.value, /Speakers|USB DAC/);
    }
  }
});

test('ASIO driver identity beats a reused index; host name beats saved selection', () => {
  const player = { ...state, backend: 'asio', outputFallback: false, outputSettings: { ...state.outputSettings, backend: 'asio', device: 2 }, nativeOutputStatus: { backend: 'asio' } };
  const status = { available: true, devices: [{ id: 2, name: 'Other driver' }, { id: 4, name: 'USB DAC' }] };
  for (const view of views(zh, player, status)) {
    assert.match(view.device.value, /已选择 USB DAC/);
    assert.doesNotMatch(view.device.value, /Other driver/);
  }
  for (const view of views(zh, { ...player, nativeOutputStatus: { backend: 'asio', deviceName: 'Host driver' } }, status)) {
    assert.equal(view.device.value, 'Host driver');
  }
});
