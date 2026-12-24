import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs/promises'
import { MusicLibraryStore, safeRootList } from '../scripts/music-library.mjs'
import { MusicMetadataEditor } from '../scripts/music-metadata-editor.mjs'

// All roots, including synthetic drive mappings, are ordinary task-owned
// folders. UNC strings below are used for pure validation only.
async function fixture(t, kinds = ['local', 'smb', 'webdav']) {
  const parent = path.resolve(import.meta.dirname, '../.tools')
  await fs.mkdir(parent, { recursive: true })
  const dir = await fs.mkdtemp(path.join(parent, 'test-library-source-'))
  const roots = kinds.map(kind => path.join(dir, `${kind} 合成目录`))
  const dataDir = path.join(dir, 'data')
  const calls = { probe: [], metadata: [], introductions: [], enrich: [] }
  const files = roots.map(root => path.join(root, '子目录', 'track.flac'))
  for (const file of files) {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, 'synthetic metadata only')
  }
  const store = new MusicLibraryStore({ dataDir, defaultRoots: roots, musicBrainzContact: '',
    rootKindResolver: async (root, previous) => { calls.probe.push([root, previous]); return kinds[roots.indexOf(root)] },
    metadataParser: async file => {
      calls.metadata.push(file)
      return { common: { title: 'Title', artist: 'Artist', album: path.basename(path.dirname(path.dirname(file))),
        genre: ['Jazz'], producer: ['Producer'], comment: ['备注'] } }
    },
    introductionProvider: { lookup: async identity => {
      calls.introductions.push(identity.id)
      return { status: 'matched', description: '说明', automaticSelection: { sourceId: 'synthetic', title: 'Title', artist: 'Artist' } }
    } },
    fetcher: async () => { throw new Error('No remote requests in this fixture') },
  })
  store.musicBrainz = async (_, params) => { calls.enrich.push(params.query); return { releases: [] } }
  t.after(async () => {
    t.mock.restoreAll()
    store.lookup.close()
    if (path.dirname(dir) === parent && path.basename(dir).startsWith('test-library-source-') && await fs.realpath(dir) === dir)
      await fs.rm(dir, { recursive: true, force: true })
  })
  await store.init()
  assert.equal(calls.probe.length, 0)
  await store.scan()
  assert.deepEqual(store.statusSnapshot().roots.map(root => root.status), kinds.map(() => 'online'))
  return { store, calls, kinds, roots, files }
}

test('active projections share one identity and details policy; unknown Windows drives fail closed', async t => {
  const { store, kinds, calls, roots } = await fixture(t)
  const [local, remote] = store.index.albums
  local._userInfo = { description: '手动描述', descriptionSource: { name: '手工' } }
  local.introduction = { status: 'matched' }
  local.automaticSelection = { sourceId: 'synthetic' }
  const full = store.snapshot(), compact = store.snapshot({ compact: true })
  assert.deepEqual(full.roots.map(root => root.sourceKind), kinds)
  assert.deepEqual(full.albums.map(album => album.sourceKind), kinds)
  assert.deepEqual(full.albums.map(album => album.tracks[0].sourceKind), kinds)
  assert.deepEqual(compact.albums.map(album => album.hasDescription), [true, false, false])
  for (const [i, album] of full.albums.entries()) {
    assert.deepEqual(store.albumSnapshot(album.id), album)
    const row = compact.albums[i]
    assert.equal(row.detailsDeferred, true)
    assert.equal(row.genreId, 'jazz')
    assert.deepEqual(row.producers, [])
    for (const field of ['description', 'descriptionSource', 'localNote', 'introduction', 'online', 'automaticSelection']) assert(!Object.hasOwn(row, field))
    assert.deepEqual(row.tracks, album.tracks)
    assert(row.tracks[0].relativePath)
    assert(!Object.keys(row.tracks[0]).some(name => name.startsWith('_')))
    assert.equal(row.editable === false, i !== 0)
    assert.equal(row.tracks[0].editable === false, i !== 0)
  }
  assert.equal(full.albums[0].description, '手动描述')
  assert.equal(full.albums[0].localNote, '备注')
  assert.equal(full.albums[0].producers[0].name, 'Producer')
  assert.equal(store.albumSourceKind({ _root: String.raw`\\host\share\music` }), 'smb')
  assert.equal(store.albumSourceKind({ _root: String.raw`\\host@SSL\DavWWWRoot\music` }), 'webdav')
  assert.throws(() => safeRootList([String.raw`\\host\share\..\escape`]))
  assert(!store.statusSnapshot().roots.some(root => root.needsRescan))
  if (process.platform === 'win32') {
    delete store.index.roots[0].sourceKind
    assert.equal(store.statusSnapshot().roots[0].needsRescan, true)
    assert.equal(store.albumSnapshot(local.id).editable, false)
    assert.equal(store.canEditAlbum(local), false)
  }
  await store.updateConfig({ roots: [roots[0]] })
  assert.equal(store.albumSnapshot(remote.id), undefined)
  assert.equal(calls.probe.length, 3)
})

test('network edits are denied before tag or provider access, including forced batches and automatic jobs', async t => {
  const { store, calls } = await fixture(t)
  const [local, ...others] = store.index.albums
  const before = structuredClone(others)
  let unexpected = 0
  const denied = () => { unexpected++; throw new Error('unexpected editor I/O') }
  const editor = new MusicMetadataEditor({ store, tagReader: denied, tagWriter: denied, sources: { search: denied, lookup: denied } })
  const probes = t.mock.method(fs, 'realpath', denied)
  for (const album of others) {
    const albumId = album.id, trackId = album.tracks[0].id
    assert.throws(() => editor.document(albumId), { status: 403 })
    await assert.rejects(editor.search({ albumId }), { status: 403 })
    await assert.rejects(editor.saveAlbum({ albumId }), { status: 403 })
    await assert.rejects(editor.trackDocument(trackId), { status: 403 })
    await assert.rejects(editor.saveTrack({ trackId }), { status: 403 })
    await assert.rejects(store.refreshEditedTrack(trackId), { status: 403 })
    assert.equal(await store.enrichAlbum(album), false)
  }
  probes.mock.restore()
  assert.equal(unexpected, 0)
  const ids = store.index.albums.map(album => album.id)
  await store.enrich({ albumIds: ids, force: true })
  assert.equal(store.enrichStatus.total, 1)
  assert.equal(calls.enrich.length, 1)
  assert.match(calls.enrich[0], /local/)
  store.config.onlineEnabled = true
  await store.scan()
  await store.introductionsPromise
  assert.deepEqual(calls.introductions, [local.id])
  await store.updateIntroductions({ albumIds: ids, force: true, overwriteManual: true })
  assert.equal(store.introductionsStatus.total, 1)
  assert.deepEqual(calls.introductions, [local.id, local.id])
  assert.deepEqual(store.index.albums.slice(1), before)
  assert.equal(store.albumSnapshot(local.id).description, '说明')
  assert.equal(store.snapshot({ compact: true }).albums[0].hasDescription, true)
})

test('a mapped drive cannot inherit an earlier local scan at tag read or write time', async t => {
  const { store, files } = await fixture(t, ['local'])
  const trackId = store.index.albums[0].tracks[0].id
  let reads = 0, checks = 0
  const editor = new MusicMetadataEditor({ store, tagReader: async () => { reads++; return { fields: {}, writable: true } }, tagWriter: assert.fail })
  store.rootKindResolver = async (file, previous, options) => {
    assert.equal(previous, 'local')
    assert.equal(file, files[0])
    assert.equal(await options.realpath(file), await fs.realpath(file))
    return ++checks === 1 ? 'local' : 'smb'
  }
  const { revision } = await editor.trackDocument(trackId)
  await assert.rejects(editor.saveTrack({ trackId, revision, fields: {} }), { status: 403 })
  await assert.rejects(editor.trackDocument(trackId), { status: 403 })
  assert.equal(reads, 1)
  store.rootKindResolver = async () => { throw new Error('drive unavailable') }
  const offline = await store.scan()
  assert.equal(offline.albums[0].offline, true)
  if (process.platform === 'win32') assert.equal(offline.albums[0].editable, false)
})

test('a pending metadata request cannot write after a drive is identified as remote', async t => {
  const { store, kinds, calls } = await fixture(t, ['local'])
  const [album] = store.index.albums
  const start = Promise.withResolvers(), release = Promise.withResolvers()
  store.introductionProvider.lookup = async () => { start.resolve(); return release.promise }
  const pending = store.updateIntroductions({ force: true })
  await start.promise
  kinds[0] = 'smb'
  const scanned = await store.scan()
  assert.equal(scanned.albums[0].id, album.id)
  assert.equal(scanned.albums[0].sourceKind, 'smb')
  assert.equal(calls.metadata.length, 1)
  assert.equal(calls.probe[1][1], 'local')
  const revision = store.catalogRevision
  release.resolve({ status: 'matched', description: 'must not apply', descriptionSource: { url: 'https://example.invalid' } })
  await pending
  assert.equal(store.catalogRevision, revision)
  assert.equal(store.albumSnapshot(album.id).description, undefined)
})

test('unreadable children, offline roots and timeouts preserve data; successful enumeration confirms removals', async t => {
  const { store, roots, files, calls } = await fixture(t, ['smb', 'local'])
  const [remote, local] = store.index.albums
  const readdir = fs.readdir
  let failure = 'EACCES', failedDirectory = path.dirname(files[0])
  const stub = t.mock.method(fs, 'readdir', async (file, ...args) => {
    if (file === failedDirectory) throw Object.assign(new Error(`simulated ${failure}`), { code: failure })
    return readdir(file, ...args)
  })
  await fs.appendFile(files[1], ' changed')
  const first = await store.scan()
  assert.equal(first.albums[0].offline, true)
  assert.equal(store.index.albums[0].tracks, remote.tracks)
  assert.notEqual(store.index.albums[1].tracks, local.tracks)
  assert.equal(first.roots[0].sourceKind, 'smb')
  assert.equal(first.roots[1].status, 'online')
  assert.equal(first.scan.removedTracks, 0)
  const revision = store.catalogRevision
  await store.scan()
  assert.equal(store.catalogRevision, revision)
  for (failure of ['EPERM', 'ENOENT', 'ENOTDIR', 'ETIMEDOUT']) {
    const result = await store.scan()
    assert.equal(result.roots[0].status, 'offline')
    assert.equal(result.albums[0].id, remote.id)
    assert.equal(result.scan.removedTracks, 0)
  }
  failedDirectory = roots[0]
  assert.equal((await store.scan()).albums[0].offline, true)
  stub.mock.restore()
  const resolver = store.rootKindResolver
  store.sourceTimeoutMs = 250
  store.rootKindResolver = async (root, previous) => root === roots[0] ? new Promise(() => {}) : resolver(root, previous)
  const timedOut = await store.scan()
  assert.match(timedOut.roots[0].error, /超时/)
  assert.equal(timedOut.albums[0].id, remote.id)
  assert.equal(timedOut.scan.running, false)
  store.rootKindResolver = resolver
  const recovered = await store.scan()
  assert.equal(recovered.albums[0].offline, false)
  assert.equal(calls.metadata.length, 3)
  assert.equal(await fs.realpath(files[0]), files[0])
  await fs.unlink(files[0])
  const removed = await store.scan()
  assert.equal(removed.scan.removedTracks, 1)
  assert.equal(store.findAlbum(remote.id), undefined)
  assert.equal(removed.albums[0].id, local.id)
  assert.equal((await store.scan()).scan.removedTracks, 0)
})

test('filesystem errors do not erase cached metadata, malformed tags affect only that file', async t => {
  const { store, files } = await fixture(t, ['local'])
  await fs.appendFile(files[0], ' changed')
  store.parseFile = async () => { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }) }
  const failed = await store.scan()
  assert(failed.albums[0].offline)
  assert.equal(failed.albums[0].tracks[0].title, 'Title')
  store.parseFile = async () => { throw new Error('unsupported metadata') }
  const recovered = await store.scan()
  assert.equal(recovered.roots[0].status, 'online')
  assert.equal(recovered.albums[0].tracks[0].title, 'track')
  assert.equal(store.index.albums[0].tracks[0]._common.metadataError, 'unsupported metadata')
})
