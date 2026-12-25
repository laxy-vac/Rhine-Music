import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { NativeOutput, outputSettings } from '../scripts/native-output.mjs'

const driver = { id: 3, name: 'USB DAC · ASIO' }
const asio = { backend: 'asio', device: driver.id, asioDriverName: driver.name, channel: 0, dsdMode: 'pcm' }
const windows = { backend: 'wasapi', device: -1, channel: 0, dsdMode: 'pcm', wasapiDevice: 'default' }
const mismatch = { status: 409, message: 'ASIO driver identity changed' }
const root = path.resolve('virtual')
const request = (settings, trackId = 'track-1') => ({
  settings, session: crypto.randomUUID(), clientId: crypto.randomUUID(), trackId, volume: 0.2, position: 12,
})

// Exercise start/control/current and the real session broker, never a decoder,
// child process, audio device, source file or user profile.
function fixture(t) {
  t.mock.method(fs, 'realpath', async name => name)
  t.mock.method(fs, 'stat', async () => ({ isFile: () => true, size: 100, mtimeMs: 1 }))
  const native = new NativeOutput({ store: {
    trackFile: id => ({ path: path.join(root, `${id}.${id === 'dsd' ? 'dsf' : 'flac'}`), allowedRoot: root }),
  } })
  const calls = [], host = { devices: () => ({ devices: [driver] }) }
  const commands = () => calls.map(c => c.cmd)
  native.child = {}
  native.command = async (c, check) => {
    check?.()
    calls.push(c)
    if (host[c.cmd]) return host[c.cmd](c)
    return { session: c.session, position: c.position ?? 12, trackId: c.trackId ?? native.active?.trackId }
  }
  return { native, host, calls, commands }
}

test('optional identities are validated without changing the legacy settings shape', () => {
  const previous = outputSettings(windows)
  assert(!Object.hasOwn(previous, 'asioDriverName'))
  assert(!Object.hasOwn(previous, 'wasapiDefaultId'))
  for (const [key, max, invalid] of [['asioDriverName', 1024, '  '], ['wasapiDefaultId', 2048, 'default']]) {
    for (const value of [null, 2, '', invalid, 'a\0b', 'a\rb', 'a\nb', 'a'.repeat(max + 1)]) {
      assert.throws(() => outputSettings({ ...windows, [key]: value }), { status: 400 })
    }
    const value = 'x'.repeat(max)
    assert.equal(outputSettings({ ...windows, [key]: value })[key], value)
  }
})

test('ASIO rechecks the exact slot after preparation; failed checks preserve the previous session and lease', async t => {
  const { native, host, commands } = fixture(t)
  const current = request(windows)
  await native.start(current)
  const lease = native.lease = { id: 'previous', state: 'processing', readers: 1 }
  const queued = native.queued = { trackId: 'track-next' }
  native.queueTracks.set(queued.trackId, queued)
  native.beforeMusicOutput = async () => {
    host.devices = () => ({ devicesASIO: [{ id: 3, name: 'Other' }, { ...driver, id: 5 }] })
  }
  await assert.rejects(native.start(request(asio)), mismatch)
  native.beforeMusicOutput = undefined
  host.devices = () => ({ devices: [] })
  await assert.rejects(native.start(request(asio)), mismatch)
  assert.deepEqual(commands(), ['open', 'devices', 'devices'])
  assert.equal(native.active.session, current.session)
  assert.equal(native.active.generation, native.generation)
  assert.equal(native.lease, lease)
  assert.equal(lease.readers, 1)
  assert.equal(native.queueTracks.get(queued.trackId), queued)
})

test('legacy ASIO index learns the name; recovery and resume reject a recycled index', async t => {
  const { native, host, commands } = fixture(t)
  const start = request({ ...asio, asioDriverName: undefined })
  await native.start(start)
  const owner = { clientId: start.clientId, session: start.session }
  await native.control({ ...owner, action: 'play' })
  await native.control({ ...owner, action: 'pause' })
  const adopted = await native.current(owner)
  assert.equal(adopted.settings.asioDriverName, driver.name)
  assert.equal(adopted.state.deviceReleased, true)
  host.devices = () => ({ devicesASIO: [{ ...driver, name: 'Other' }] })
  await assert.rejects(native.control({ ...owner, action: 'play' }), mismatch)
  assert.equal(native.active.released, true)
  host.devices = () => ({ devicesASIO: [driver] })
  await native.control({ ...owner, action: 'play' })
  assert.deepEqual(commands(), ['devices', 'open', 'play', 'pause', 'stop', 'devices', 'devices', 'open', 'play'])
})

test('failed or malformed enumeration is not reported as a missing driver', async t => {
  const { native, host, commands } = fixture(t)
  for (const response of [undefined, {}, { available: false, devices: [] }, { devices: 'bad' },
    { devices: [null] }, { devices: [{ id: 3 }] }, { devices: [driver, driver] }, { devicesASIO: null, devices: [driver] }]) {
    host.devices = () => response
    await assert.rejects(native.start(request(asio)), { status: 503, message: /无法确认 ASIO/ })
  }
  host.devices = () => { throw new Error('ASIO driver unavailable (3)') }
  await assert.rejects(native.start(request(asio)), { status: 503, message: /无法确认 ASIO/ })
  assert.equal((await native.status()).available, false)
  assert.ok(commands().every(cmd => cmd === 'devices'))
})

test('a superseded ASIO check cannot open or stop the newer route', async t => {
  const { native, host, commands } = fixture(t)
  const entered = Promise.withResolvers(), gate = Promise.withResolvers()
  host.devices = () => { entered.resolve(); return gate.promise }
  const stale = native.start(request(asio))
  await entered.promise
  const fresh = request(windows, 'track-2')
  const next = native.start(fresh)
  gate.resolve({ devices: [driver] })
  assert.deepEqual(await stale, { stale: true })
  await next
  assert.equal(native.active.session, fresh.session)
  assert.deepEqual(commands(), ['devices', 'open'])
})

test('a second ASIO open after progressive PCM publication needs a fresh identity', async t => {
  const { native, host, commands } = fixture(t)
  const job = { id: 'a'.repeat(64), trackId: 'track-1', state: 'processing', output: path.join(root, 'out.wav'),
    stream: { totalBytes: 100, duration: 40, sampleRate: 48000 }, readers: 0 }
  native.sony = { jobs: new Map([[job.id, job]]), cacheDir: root, async growingAudio() {} }
  host.open = () => {
    job.state = 'ready'
    host.devices = () => ({ devices: [] })
    throw new Error('Sony progressive PCM is not available')
  }
  await assert.rejects(native.start({ ...request(asio), position: 0, sonyJobId: job.id }), mismatch)
  assert.deepEqual(commands(), ['devices', 'open', 'devices'])
  assert.equal(job.readers, 0)
  assert.equal(native.lease, undefined)
})

test('ordinary live DSP does not re-enumerate ASIO; a host-side rebuild rechecks identity', async t => {
  const { native, host, commands } = fixture(t)
  const start = request(asio)
  await native.start(start)
  const control = processing => native.control({ session: start.session, clientId: start.clientId, action: 'processing', processing })
  await control({ eq: { enabled: true } })
  host.devices = () => ({ devices: [] })
  await assert.rejects(control({ bufferMs: 100 }), mismatch)
  await assert.rejects(control({ eq: { engine: 'lsp', enabled: true } }), mismatch)
  assert.deepEqual(commands(), ['devices', 'open', 'processing', 'devices', 'devices'])
})

test('verified default protects direct output including resume, never overrides shared PCM or explicit endpoints', async t => {
  const { native, calls } = fixture(t)
  for (const [options, track, expected, mode] of [
    [{ wasapiMode: 'exclusive' }, 'pcm', 'verified', 'pcm'],
    [{ wasapiMode: 'exclusive', wasapiDsdMode: 'dop' }, 'dsd', 'verified', 'dop'],
    [{ processing: { bitPerfect: true } }, 'pcm', 'verified', 'pcm'],
    [{ wasapiDsdMode: 'dop' }, 'pcm', 'verified', 'pcm'],
    [{}, 'pcm', 'default', 'pcm'],
    [{ wasapiDefaultId: undefined, wasapiMode: 'exclusive' }, 'pcm', 'default', 'pcm'],
    [{ wasapiDevice: 'explicit', wasapiMode: 'exclusive' }, 'pcm', 'explicit', 'pcm'],
  ]) {
    const settings = { ...windows, wasapiDefaultId: 'verified', ...options }
    const start = request(settings, track)
    await native.start(start)
    const owner = { session: start.session, clientId: start.clientId }
    const opened = calls.at(-1)
    assert.equal(opened.wasapiDevice, expected)
    assert.equal(opened.mode, mode)
    await native.control({ ...owner, action: 'pause' })
    await native.control({ ...owner, action: 'play' })
    assert.equal(calls.at(-2).wasapiDevice, expected)
    assert.equal(native.active.settings.wasapiDevice, settings.wasapiDevice)
    assert.equal(native.active.settings.wasapiDefaultId, settings.wasapiDefaultId)
  }
  assert.ok(!calls.some(c => c.cmd === 'devices'))
})

test('a disconnect during cleanup preserves the original error, track and cursor', async t => {
  const { native, host } = fixture(t)
  const start = request(asio)
  await native.start(start)
  const error = 'ASIO device changed or requested reset; select the device again'
  host.status = () => ({ session: start.session, trackId: start.trackId, position: 17.625, error })
  host.stop = () => { native.child = undefined; throw new Error('host exited') }
  const state = await native.control({ session: start.session, clientId: start.clientId, action: 'status' })
  assert.equal(state.error, error)
  assert.equal(state.trackId, start.trackId)
  assert.equal(state.position, 17.625)
  assert.equal(state.deviceReleased, true)
  assert.equal(native.musicOperations, 0)
})

test('a normal stop failure is not swallowed, even on host exit', async t => {
  const { native, host } = fixture(t)
  const start = request(windows)
  await native.start(start)
  host.stop = () => { throw new Error('stop failed') }
  await assert.rejects(native.releaseActiveOutput(native.active, { error: 'an earlier error' }), /stop failed/)
  host.stop = () => { native.child = undefined; throw new Error('host exited') }
  await assert.rejects(native.control({ session: start.session, clientId: start.clientId, action: 'pause' }), /host exited/)
  assert.equal(native.musicOperations, 0)
})
