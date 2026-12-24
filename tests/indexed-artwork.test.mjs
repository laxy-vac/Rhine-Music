import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import { MusicLibraryStore } from '../scripts/music-library.mjs'
import { MusicMetadataEditor } from '../scripts/music-metadata-editor.mjs'
import { createMusicServer } from '../scripts/music-server.mjs'
import { writeTrackArtworkOverride } from '../scripts/track-artwork-overrides.mjs'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const alternate = Buffer.concat([png, Buffer.from('alternate')])
const dataUrl = bytes => `data:image/png;base64,${bytes.toString('base64')}`

async function fixture(t, kind = 'local') {
  const parent = path.resolve(import.meta.dirname, '../.tools')
  await fs.mkdir(parent, { recursive: true })
  const dir = await fs.mkdtemp(path.join(parent, 'test-indexed-art-'))
  const dataDir = path.join(dir, 'index'), root = path.join(dir, '合成 音乐'), folder = path.join(root, '甲')
  const files = ['01.flac', '02.flac'].map(name => path.join(folder, name))
  const image = path.join(folder, 'cover.png')
  const stores = []
  t.after(async () => {
    t.mock.restoreAll()
    for (const store of stores) store.lookup.close()
    if (path.dirname(dir) === parent && path.basename(dir).startsWith('test-indexed-art-') && await fs.realpath(dir) === dir)
      await fs.rm(dir, { recursive: true, force: true })
  })
  await fs.mkdir(folder, { recursive: true })
  for (const file of files) await fs.writeFile(file, 'synthetic metadata only')
  await fs.writeFile(image, png)
  const calls = { parsed: 0, probed: 0 }
  const open = async () => {
    const store = new MusicLibraryStore({
      dataDir, defaultRoots: [root], musicBrainzContact: '',
      rootKindResolver: async () => { calls.probed++; return kind },
      metadataParser: async file => {
        calls.parsed++
        return { common: { album: '合成专辑', artist: 'Artist', title: path.basename(file) } }
      },
    })
    stores.push(store)
    return store.init()
  }
  return { dataDir, root, image, files, open, calls }
}

test('directory and shared sidecar are read once, then served locally after restart with no source probes', async t => {
  const { dataDir, root, image, files, open, calls } = await fixture(t, 'webdav')
  for (const file of files) await writeTrackArtworkOverride(file, 'sidecar', { data: alternate, mime: 'image/png' })
  const originalOpen = fs.open, opened = []
  const sourceOpen = t.mock.method(fs, 'open', (file, ...args) => {
    if (file.startsWith(root) && file.endsWith('.png')) opened.push(file)
    return originalOpen(file, ...args)
  })
  const store = await open()
  const { albums: [album] } = await store.scan()
  assert.equal(album.sourceKind, 'webdav')
  assert.equal(album.tracks.length, 2)
  assert.deepEqual(album.tracks.map(track => track.sourceKind), ['webdav', 'webdav'])
  const original = store.findAlbum(album.id)
  assert.equal(original._cover.path, image)
  assert.equal(original._cover.embedded, false)
  assert.deepEqual(opened.sort(), [image, original.tracks[0]._coverOverride.path].sort())
  assert.equal((await fs.readdir(path.join(dataDir, 'artwork'))).length, 2)
  assert.equal(store.artworkFile(album.id).allowedRoot, dataDir)
  const pathFor = track => store.trackArtworkFile(track.id).path
  assert.equal(pathFor(album.tracks[0]), pathFor(album.tracks[1]))
  assert.equal(path.dirname(pathFor(album.tracks[0])), path.join(dataDir, 'artwork'))
  assert(!JSON.stringify(album).includes('cacheKey'))
  const before = store.index, revision = store.catalogRevision
  const index = path.join(dataDir, 'library-index.json')
  const mtime = (await fs.stat(index, { bigint: true })).mtimeNs
  const next = await store.scan()
  assert.deepEqual(next.albums, [album])
  assert.equal(store.index, before)
  assert.equal(store.lookup.source, before.albums)
  assert.equal(store.catalogRevision, revision)
  assert.equal((await fs.stat(index, { bigint: true })).mtimeNs, mtime)
  assert.equal(next.scan.running, false)
  assert(next.scan.finishedAt)
  assert.equal(opened.length, 2)
  assert.equal(calls.parsed, 2)
  store.lookup.close()
  sourceOpen.mock.restore()

  const sourceReads = []
  for (const op of ['readdir', 'readFile', 'open', 'lstat', 'stat', 'realpath', 'access']) {
    const original = fs[op]
    t.mock.method(fs, op, (file, ...args) => {
      if (typeof file === 'string' && file.startsWith(root)) sourceReads.push([op, file])
      return original(file, ...args)
    })
  }
  const reopened = await open()
  assert.deepEqual(JSON.parse(JSON.stringify(reopened.albumSnapshot(album.id))), JSON.parse(JSON.stringify(album)))
  assert.equal(reopened.statusSnapshot().roots[0].sourceKind, 'webdav')
  const { server } = await createMusicServer({ store: reopened, dataDir, defaultRoots: [], autoScan: false })
  try {
    server.listen(0, '127.0.0.1'); await once(server, 'listening')
    for (const [url, bytes] of [[album.coverUrl, png], [album.tracks[0].coverUrl, alternate]]) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`)
      assert.equal(response.status, 200)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
    }
  } finally {
    const closed = once(server, 'close'); server.close(); server.closeAllConnections(); await closed
  }
  assert.deepEqual(sourceReads, [])
  assert.deepEqual(calls, { parsed: 2, probed: 2 })
})

test('uncached legacy covers and invalid keys stay placeholders; a scan repairs only confirmed in-root files', async t => {
  const { dataDir, image, files, open } = await fixture(t)
  await writeTrackArtworkOverride(files[0], 'sidecar', { data: alternate, mime: 'image/png' })
  const store = await open()
  await store.scan()
  const [album] = store.index.albums, [track] = album.tracks
  const original = store.artworkFile(album.id)
  delete album._cover.cacheKey
  delete track._coverOverride.cacheKey
  assert.equal(store.artworkFile(album.id), null)
  assert.equal(store.trackArtworkFile(track.id), null)
  assert.equal(store.albumSnapshot(album.id).coverUrl, undefined)
  assert.equal(store.albumSnapshot(album.id).tracks[0].coverUrl, undefined)
  album._cover.cacheKey = `../${path.basename(original.path)}`
  assert.equal(store.artworkFile(album.id), null)
  const realpath = fs.realpath
  const redirect = t.mock.method(fs, 'realpath', (file, ...args) => file === image ? Promise.resolve(path.join(dataDir, 'outside.png')) : realpath(file, ...args))
  const failed = await store.scan()
  assert.equal(failed.roots[0].status, 'offline')
  assert.match(failed.roots[0].error, /移出/)
  assert.equal(store.artworkFile(album.id), null)
  redirect.mock.restore()
  const repaired = await store.scan()
  assert.equal(repaired.albums[0].offline, false)
  assert.equal(store.artworkFile(album.id).path, original.path)
  assert.equal(store.trackArtworkFile(track.id).allowedRoot, dataDir)
  await fs.writeFile(image, alternate)
  const changed = await store.scan()
  assert.notEqual(changed.albums[0].coverUrl, repaired.albums[0].coverUrl)
  assert.equal(store.artworkFile(album.id).path, store.trackArtworkFile(track.id).path)
  assert.equal(changed.albums[0].tracks[0].coverUrl, undefined)
})

test('explicit local edits keep the sidecar beside the track and use the original image for inheritance', async t => {
  const { dataDir, image, files, open } = await fixture(t)
  const store = await open()
  const { albums: [album] } = await store.scan()
  const trackId = album.tracks[0].id
  let canEmbed = false, written
  const fields = { TITLE: ['Fixture'] }
  const editor = new MusicMetadataEditor({ store, sources: {},
    tagReader: async () => ({ fields, canEmbed, writable: true }),
    tagWriter: async (file, { cover }) => {
      assert.equal(path.dirname(file), path.dirname(files[0]))
      assert.notEqual(file, files[0])
      written = cover
      return { coverEmbedded: canEmbed }
    },
  })
  const save = async cover => editor.saveTrack({ trackId, revision: (await editor.trackDocument(trackId)).revision, fields, cover })
  await save({ mode: 'upload', dataUrl: dataUrl(alternate) })
  assert.equal(written.mode, 'keep')
  const override = store.findTrack(trackId).track._coverOverride
  assert.equal(path.dirname(override.path), path.join(path.dirname(files[0]), '.rhine-artwork'))
  assert.deepEqual(await fs.readFile(override.path), alternate)
  assert.equal(store.trackArtworkFile(trackId).allowedRoot, dataDir)
  assert.deepEqual(await fs.readFile(store.trackArtworkFile(trackId).path), alternate)
  assert.deepEqual(await fs.readFile(store.artworkFile(album.id).path), png)
  await fs.writeFile(image, alternate)
  canEmbed = true
  await save({ mode: 'inherit' })
  assert.equal(written.mode, 'replace')
  assert.deepEqual(written.data, alternate)
  assert.deepEqual(await fs.readFile(store.artworkFile(album.id).path), alternate)
  assert.equal(store.findTrack(trackId).track._coverOverride.mode, 'inherit')
  const doc = editor.document(album.id)
  await editor.saveAlbum({ albumId: album.id, revision: doc.revision, description: '手工介绍', cover: { mode: 'upload', dataUrl: dataUrl(png) } })
  const user = store.artworkFile(album.id)
  assert.match(path.basename(user.path), /^user-[a-f0-9]{24}\.png$/)
  assert.equal(store.albumSnapshot(album.id).description, '手工介绍')
  assert.deepEqual(await fs.readFile(user.path), png)
})
