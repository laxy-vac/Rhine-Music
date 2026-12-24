import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { createMusicServer } from '../scripts/music-server.mjs'
import { AlbumDetails, pollLocalLibrary, PrivateLibraryIndex } from '../src/music-library-sync.ts'

// Use the production HTTP boundary and real indexes, but no external shares,
// credentials, media, tag readers, or devices. Even the source roots are absent.
async function start(t) {
  const parent = path.resolve(import.meta.dirname, '../.tools')
  await fs.mkdir(parent, { recursive: true })
  const dataDir = await fs.mkdtemp(path.join(parent, 'test-private-library-'))
  const kinds = ['local', 'smb', 'webdav']
  const defaultRoots = kinds.map(kind => path.join(dataDir, `未挂载 ${kind}`))
  const reads = [], prepared = []
  const ftpAlbum = { id: 'ftp-album-1', sourceKind: 'ftp', title: 'Same', artist: 'Artist', rawGenres: ['Jazz'],
    folder: 'Music', tracks: [{ id: 'ftp-1', albumId: 'ftp-album-1', title: 'Song', sourceKind: 'ftp',
      audioUrl: '/api/ftp/audio/ftp-1', relativePath: 'Song.flac' }], producers: [], offline: false }
  const ftp = { catalogRevision: 1, status: () => ({ configured: true, scan: { running: false }, albums: 1, tracks: 1 }),
    snapshot: () => [ftpAlbum], albumSnapshot: id => id === ftpAlbum.id ? ftpAlbum : undefined,
    track: id => ftpAlbum.tracks.find(track => track.id === id), ensure(id) { reads.push(id); throw new Error('unexpected FTP') }, close() {} }
  const sony = { prepare(id, settings, options) { assert(options.isCurrent()); prepared.push(id); return { state: 'ready' } }, close() {} }
  const native = { close() {} }
  const { server, store, metadataEditor } = await createMusicServer({ dataDir, defaultRoots, autoScan: false, ftp, sony, native })
  t.after(async () => {
    if (server.listening) {
      const done = once(server, 'close')
      server.close(); server.closeAllConnections(); await done
    }
    if (path.dirname(dataDir) === parent && path.basename(dataDir).startsWith('test-private-library-') && await fs.realpath(dataDir) === dataDir)
      await fs.rm(dataDir, { recursive: true, force: true })
  })
  store.index.roots = defaultRoots.map((root, i) => ({ path: root, status: 'online', sourceKind: kinds[i] }))
  store.index.albums = kinds.map((kind, n) => {
    const id = `album-${n}`, trackId = `track-${n}`
    return { id, title: 'Same', artist: 'Artist', _root: defaultRoots[n], _localGenres: ['Jazz'], folder: 'Music',
      _userInfo: { description: `${kind} cached notes` }, producers: [{ name: 'Composer', role: 'Music', source: 'local' }],
      tracks: [{ id: trackId, albumId: id, title: 'Song', artist: 'Artist', duration: 10, format: 'FLAC', browserPlayable: true,
        audioUrl: `/api/audio/${trackId}`, relativePath: 'Song.flac',
        _path: path.join(defaultRoots[n], 'Song.flac'), _common: { comments: ['internal'] } }] }
  })
  await store.saveIndex()
  for (const name of ['trackFile', 'readTracks', 'parseFile']) t.mock.method(store, name, () => {
    reads.push(name); throw new Error('a catalog operation touched the source')
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  const get = async (route, status = 200) => {
    const response = await fetch(base + route)
    assert.equal(response.status, status, route)
    return response.json()
  }
  const post = async (route, body, status) => {
    const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    assert.equal(response.status, status, route)
    return response.json()
  }
  return { get, post, store, ftp, metadataEditor, reads, prepared, native, base }
}

test('one archive: offline identity, combined genres, conditional polling, lazy detail and strict mixed-batch rejection', async t => {
  const { get, post, store, ftp, metadataEditor, reads } = await start(t)
  const browse = await pollLocalLibrary(get)
  const encoded = await get('/api/library?view=browse&wire=1')
  assert.equal(encoded.browseWire, 1)
  assert(Array.isArray(encoded.albums[1].tracks[0]))
  assert.deepEqual(browse, await get('/api/library?view=browse'))
  const index = new PrivateLibraryIndex()
  index.publish(browse)
  assert.equal(index.trackCount, 4)
  assert.deepEqual(index.editable.map(a => a.id), ['album-0'])
  assert.deepEqual([...index.byId.values()].map(a => a.sourceKind), ['local', 'smb', 'webdav', 'ftp'])
  assert.deepEqual(browse.genres.map(g => [g.id, g.albumCount]), [['jazz', 4]])
  assert(browse.albums.every(a => a.genreId === 'jazz' && a.title === 'Same'))
  assert(!JSON.stringify(browse.albums).includes('cached notes'))
  assert(!JSON.stringify(browse.albums).includes('_path'))
  const full = await get(`/api/library?ifCatalog=${encodeURIComponent(browse.catalogRevision)}`)
  assert.equal(full.albums[0].description, 'local cached notes')
  assert.notEqual(browse.catalogRevision, full.catalogRevision)
  const unchanged = await pollLocalLibrary(get, browse)
  assert.equal(unchanged.albums, browse.albums)
  const details = new AlbumDetails()
  const smb = browse.albums[1]
  assert.equal(details.peek(smb), undefined)
  const first = details.load(smb, browse.catalogRevision, get)
  assert.equal(details.load(smb, browse.catalogRevision, get), first)
  const result = await first
  assert.equal(result.description, 'smb cached notes')
  assert.equal(result.editable, false)
  assert.equal(result.tracks, smb.tracks)
  assert.equal(await details.load(smb, browse.catalogRevision, assert.fail), result)
  assert.equal(details.peek({ ...smb }), undefined)
  assert.equal((await get('/api/library/album?albumId=ftp-album-1')).album.genreId, 'jazz')
  ftp.catalogRevision++
  await get(`/api/library/album?albumId=album-1&ifCatalog=${encodeURIComponent(browse.catalogRevision)}`, 409)
  await get('/api/library/album?albumId=missing', 404)
  assert.equal((await get('/api/album-info/document?albumId=album-0')).album.description, 'local cached notes')
  const writes = []
  for (const [target, methods] of [[metadataEditor, ['document', 'trackDocument', 'search', 'saveTrack', 'saveAlbum']],
    [store, ['updateIntroductions', 'enrich', 'updateRules']]]) {
    for (const method of methods) t.mock.method(target, method, () => { writes.push(method); throw new Error('unexpected editor call') })
  }
  for (const album of browse.albums.slice(1)) {
    const albumId = album.id, trackId = album.tracks[0].id
    await get(`/api/album-info/document?albumId=${albumId}`, 403)
    await get(`/api/track-info/document?trackId=${trackId}`, 403)
    await post('/api/album-info/search', { albumId }, 403)
    await post('/api/album-info/save', { albumId }, 403)
    await post('/api/track-info/save', { trackId }, 403)
    for (const name of ['introductions', 'enrich']) await post(`/api/library/${name}`, { albumIds: ['album-0', albumId] }, 403)
    await post('/api/genre-rules', { ...store.rules, albumOverrides: { [albumId]: 'rock' } }, 403)
    store.rules.albumOverrides[albumId] = 'jazz'
    await post('/api/genre-rules', { ...store.rules, albumOverrides: {} }, 403)
    delete store.rules.albumOverrides[albumId]
  }
  assert.deepEqual(writes, [])
  assert.deepEqual(reads, [])
})

test('disconnect aborts only the pending playback reader, never an acknowledged program', { timeout: 6000 }, async t => {
  const { post, base, native, ftp } = await start(t)
  let acknowledged
  native.start = async (_, signal) => { acknowledged = signal; return { ok: true } }
  await post('/api/native/start', {}, 200)
  for (const route of ['/api/native/queue', '/api/native/control', '/api/sony/prepare', '/api/ftp/audio/ftp-' + '0'.repeat(40)]) {
    const started = Promise.withResolvers(), closed = Promise.withResolvers()
    const wait = async signal => {
      started.resolve()
      await once(signal, 'abort')
      closed.resolve(signal.aborted)
      throw Object.assign(new Error('cancelled'), { status: 409 })
    }
    native.queue = native.control = (_, signal) => wait(signal)
    ftp.ensure = (_, { signal }) => wait(signal)
    const controller = new AbortController()
    const request = fetch(base + route, { signal: controller.signal, ...(route.includes('/audio/') ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackId: 'ftp-1', settings: { dsee: false, dc: 0, vinyl: 0 } }),
    }) })
    await started.promise
    controller.abort()
    await assert.rejects(request, { name: 'AbortError' })
    assert(await closed.promise)
  }
  assert.equal(acknowledged.aborted, false)
})

test('a delayed source open cannot supersede a newer processing request', async t => {
  const { post, ftp, prepared } = await start(t)
  const waiting = Promise.withResolvers(), release = Promise.withResolvers()
  ftp.ensure = () => { waiting.resolve(); return release.promise }
  const settings = { dsee: false, dc: 0, vinyl: 0 }
  const stale = post('/api/sony/prepare', { trackId: 'ftp-1', settings }, 409)
  await waiting.promise
  try { await post('/api/sony/prepare', { trackId: 'track-0', settings }, 202) }
  finally { release.resolve() }
  await stale
  assert.deepEqual(prepared, ['track-0'])
})

test('missing private files return safe, actionable errors without invalidating the offline catalog', async t => {
  const { store, get, base, reads } = await start(t)
  const browse = await pollLocalLibrary(get)
  store.trackFile.mock.restore()
  for (const [id, protocol] of [['track-1', 'SMB'], ['track-2', 'WebDAV']]) {
    const descriptor = store.trackFile(id)
    assert.equal(descriptor.sourceTimeoutMs, 30000)
    assert.equal(descriptor.sourceKind, protocol.toLowerCase())
    const error = await get(`/api/audio/${id}`, 404)
    assert(error.error.includes(protocol))
    assert(!error.error.includes(store.dataDir) && !error.error.includes('Song.flac'))
  }
  const artwork = await fetch(base + '/api/artwork/album-1')
  assert.equal(artwork.status, 404)
  await artwork.arrayBuffer()
  const next = await pollLocalLibrary(get, browse)
  assert.equal(next.albums, browse.albums)
  assert.deepEqual(reads, [])
})

test('stale or mismatched detail responses are never published; retries can recover', async () => {
  const details = new AlbumDetails()
  const item = { id: 'album-1', sourceKind: 'webdav', detailsDeferred: true, editable: false, tracks: [] }
  const load = (album, catalogRevision) => details.load(item, 'A', async () => ({ album, catalogRevision }))
  await assert.rejects(load(item, 'B'))
  await assert.rejects(load({ ...item, id: 'album-2' }, 'A'))
  await assert.rejects(load({ ...item, sourceKind: 'local' }, 'A'))
  const current = await load({ ...item, description: 'Current', editable: true, tracks: [{}], producers: [] }, 'A')
  assert.equal(current.description, 'Current')
  assert.equal(current.editable, false)
  assert.equal(current.tracks, item.tracks)
})
