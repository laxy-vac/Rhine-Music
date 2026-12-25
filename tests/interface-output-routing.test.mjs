import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import test from 'node:test'
import { InterfaceAudio } from '../scripts/interface-audio.mjs'
import { NativeOutput } from '../scripts/native-output.mjs'

const driver = { id: 2, name: 'Synthetic ASIO' }
const asio = { backend: 'asio', device: 2, channel: 0, wasapiDevice: 'default', asioDriverName: driver.name }
const shared = { ...asio, backend: 'wasapi' }
const flush = () => new Promise(resolve => setImmediate(resolve))
// One silent PCM16 stereo frame for the production cue validator.
const wav = Buffer.from('524946462800000057415645666d7420100000000100020080bb000000ee020004001000646174610400000000000000', 'hex').toString('base64')

function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const native = new NativeOutput(), ui = new InterfaceAudio({ native, dataDir: 'virtual' })
  const host = { devices: () => ({ devices: [driver] }) }, calls = []
  native.command = async (command, check) => {
    check?.()
    calls.push(command)
    return host[command.cmd]?.(command) ?? { playing: true }
  }
  // The stream and its writer stay in memory; never create files or a host.
  ui.cache = async () => {}
  t.mock.method(fs, 'mkdir', async () => {})
  t.mock.method(fs, 'realpath', async name => name)
  t.mock.method(fs, 'open', async () => ({
    stat: async () => ({ dev: 1, ino: 1 }), close: async () => {},
    write: async (_, offset, length) => ({ bytesWritten: length }),
  }))
  t.mock.method(fs, 'stat', async () => ({ dev: 1, ino: 1 }))
  t.mock.method(fs, 'unlink', async () => {})
  const owner = { clientId: crypto.randomUUID(), clientStartedAt: 1 }
  let revision = 0, sequence = 0
  const configure = output => ui.configure({ ...owner, revision: ++revision, design: 'rhine', enabled: true, musicBusy: false, output })
  const next = () => ({ ...owner, revision, sequence: ++sequence })
  const play = () => ui.play({ ...next(), sound: 'tick', volume: 0.1, wav })
  const stop = () => ui.stop(next())
  const commands = () => calls.map(c => c.cmd)
  return { ui, host, configure, play, stop, commands, calls }
}

test('configure accepts legacy settings and rejects invalid ASIO identities; only a new ASIO stream enumerates', async t => {
  const { ui, configure, play, commands } = fixture(t)
  for (const name of [null, 1, '', '  ', 'a\0b', 'a\rb', 'a\nb', 'a'.repeat(1025)]) {
    assert.throws(() => configure({ ...asio, asioDriverName: name }), { status: 400 })
  }
  const { asioDriverName, ...legacy } = asio
  configure(legacy)
  assert.deepEqual(commands(), [])
  assert.equal((await play()).played, true)
  assert.equal(ui.config.output.asioDriverName, driver.name)
  assert.equal((await play()).played, true)
  ui.pollStatus(ui.voice, ui.voice.lastStatusAt + 61)
  await flush()
  configure(shared)
  assert.equal((await play()).played, true)
  assert.deepEqual(commands(), ['devices', 'open', 'play', 'status', 'stop', 'open', 'play'])
  await ui.close()
})

test('a recycled ASIO slot never receives an open; a current failure remains visible', async t => {
  const { ui, host, configure, play, commands } = fixture(t)
  configure(asio)
  host.devices = () => ({ devices: [{ id: 2, name: 'Other' }, { ...driver, id: 4 }] })
  await assert.rejects(play(), { status: 409, message: 'ASIO driver identity changed' })
  assert.deepEqual(commands(), ['devices'])
  assert.equal(ui.voice, undefined)
  host.devices = () => ({ devices: [driver] })
  host.play = () => { throw new Error('current device failed') }
  await assert.rejects(play(), /current device failed/)
  delete host.play
  assert.equal((await play()).played, true)
  await ui.close()
})

for (const action of ['devices', 'open', 'play', 'stop']) {
  test(`a late ${action} failure is stale after reconfiguration and cannot affect the new session`, async t => {
    const { ui, configure, host, play, stop, calls } = fixture(t)
    configure(asio)
    if (action === 'stop') await play()
    const gate = Promise.withResolvers(), entered = Promise.withResolvers()
    host[action] = () => { entered.resolve(); return gate.promise }
    const previous = action === 'stop' ? stop() : play()
    await entered.promise
    delete host[action]
    configure(shared)
    const fresh = play()
    gate.reject(new Error('ASIO driver identity changed'))
    assert.deepEqual(await previous, action === 'stop' ? { stale: true } : { played: false, reason: 'stale' })
    assert.deepEqual(await fresh, { played: true })
    assert.equal(ui.lastError, undefined)
    const opens = calls.filter(c => c.cmd === 'open')
    assert.equal(opens.length, action === 'devices' ? 1 : 2)
    assert.equal(opens.at(-1).backend, 'wasapi')
    assert.equal(ui.voice.session, opens.at(-1).session)
    assert.ok(!calls.some(c => c.cmd === 'stop' && c.session === ui.voice.session))
    await ui.close()
  })
}

test('neither a latched status failure nor a previous route’s drain error leaks into a new cue', async t => {
  const { ui, configure, host, play } = fixture(t)
  configure(asio)
  await play()
  host.status = () => { throw new Error('old route') }
  ui.pollStatus(ui.voice, ui.voice.lastStatusAt + 61)
  await flush()
  assert.equal(ui.lastError?.message, 'old route')
  configure(shared)
  assert.equal((await play()).played, true)
  host.stop = () => { throw new Error('old stop failed') }
  configure(asio)
  assert.equal((await play()).played, true)
  assert.equal(ui.lastError, undefined)
  delete host.stop
  await ui.close()
})

test('an in-flight pump rejection cannot stop the replacement route or poison its next cue', async t => {
  const { ui, configure, play, commands } = fixture(t)
  configure(asio)
  await play()
  const gate = Promise.withResolvers(), entered = Promise.withResolvers()
  t.mock.method(ui, 'pump', () => { entered.resolve(); return gate.promise })
  t.mock.timers.tick(20)
  await entered.promise
  configure(shared)
  const fresh = play()
  gate.reject(new Error('old writer failed'))
  assert.equal((await fresh).played, true)
  assert.equal((await play()).played, true)
  assert.deepEqual(commands(), ['devices', 'open', 'play', 'stop', 'open', 'play'])
  await ui.close()
})
