import assert from 'node:assert/strict'
import test from 'node:test'
import { encodeBrowse, decodeBrowse } from '../src/music-browse-wire.mjs'
import { browseLibraryUrl, pollLocalLibrary, PrivateLibraryIndex } from '../src/music-library-sync.ts'

const json = value => JSON.parse(JSON.stringify(value))
const wireUrl = '/api/library?view=browse&wire=1'

function fixture() {
  const albums = ['local', 'smb', 'webdav', 'ftp'].map((sourceKind, n) => {
    const ftp = sourceKind === 'ftp'
    const id = ftp ? 'ftp-album-3' : `album-${n}`
    const tracks = Array.from({ length: 3 }, (_, i) => {
      const tid = ftp ? `ftp-${i}` : `track-${n}-${i}`
      return { id: tid, albumId: id, sourceKind, title: `曲目 ${i}`, artist: 'A / B', artists: ['A', 'B'],
        duration: i * 123.456, format: 'FLAC', browserPlayable: i !== 0, relativePath: `同名/${i}.flac`,
        audioUrl: `/api/${ftp ? 'ftp/' : ''}audio/${tid}`, trackNumber: i + 1, discNumber: 1,
        codec: 'FLAC', bitsPerSample: 24, sampleRate: 48000, bitrate: 960000, numberOfChannels: 2,
        lossless: true, coverUrl: i ? undefined : '/api/track-info/cover/' + tid,
        ...(ftp ? { year: 2020, rawGenres: ['Jazz'] } : n ? { editable: false } : {}),
        ...(i === 1 ? { replayGain: { trackGainDb: -2.5, albumPeak: 0 } } : {}) }
    })
    return { id, sourceKind, title: '同名', artist: 'A', genreId: 'jazz', tracks, extraAlbum: { a: 1 },
      ...(n ? { editable: false } : {}) }
  })
  return { version: 1, catalogRevision: 'edition:A+B', albums, genres: [{ id: 'jazz' }], scan: { running: false } }
}

test('browse v1 round-trips same-title mixed sources, order, optional tags and readonly identity', () => {
  const library = fixture(), expected = json(library)
  const packed = json(encodeBrowse(library))
  assert.equal(packed.browseWire, 1)
  assert(packed.albums.every(a => a.tracks.every(Array.isArray)))
  assert(Buffer.byteLength(JSON.stringify(packed)) < Buffer.byteLength(JSON.stringify(expected)))
  const restored = decodeBrowse(packed)
  assert.deepEqual(restored, expected)
  assert.deepEqual(json(library), expected)
  assert(Array.isArray(packed.albums[0].tracks[0]))
  const index = new PrivateLibraryIndex()
  index.publish(restored)
  assert.deepEqual([...index.byId.keys()], expected.albums.map(a => a.id))
  assert.deepEqual(index.editable.map(a => a.id), ['album-0'])
  assert.equal(index.trackCount, 12)
})

test('noncanonical, null, missing and extended fields survive without repairing ownership or rewriting URLs', () => {
  const library = fixture(), [first] = library.albums
  const original = first.tracks[0]
  first.tracks.push(...[
    { audioUrl: '/api/ftp/audio/ftp-other' }, { sourceKind: 'ftp' }, { albumId: 'other' }, { duration: undefined },
    { editable: null }, { year: NaN }, { title: '', artists: [] }, { extra: { tag: false } },
    { sourceKind: undefined }, { audioUrl: undefined }, { albumId: undefined },
  ].map(change => ({ ...original, ...change })))
  assert.deepEqual(decodeBrowse(json(encodeBrowse(library))), json(library))
  assert.equal(decodeBrowse(library), library)
  const packed = json(encodeBrowse(library))
  assert.throws(() => decodeBrowse({ ...packed, browseWire: 2 }), /version/)
  packed.albums[0].tracks[0].pop()
  assert.throws(() => decodeBrowse(packed), /row/)
})

test('only polling opts in, supports legacy responses, reuses status arrays and decodes a stale-poll retry', async () => {
  assert.equal(browseLibraryUrl, '/api/library?view=browse')
  const old = json(fixture()), status = { unchanged: true, catalogRevision: old.catalogRevision, scan: { running: true } }
  assert.equal(encodeBrowse(status), status)
  const fresh = { ...old, catalogRevision: 'B' }
  const responses = [old, status, { ...status, catalogRevision: 'stale' }, json(encodeBrowse(fresh)), json(encodeBrowse(old))]
  const urls = []
  const request = async url => { urls.push(url); return responses.shift() }
  const library = await pollLocalLibrary(request)
  assert.equal(library, old)
  const reused = await pollLocalLibrary(request, library)
  assert.equal(reused.albums, old.albums)
  assert.equal(reused.genres, old.genres)
  assert.equal(reused.scan.running, true)
  assert.deepEqual(await pollLocalLibrary(request, reused), fresh)
  assert.deepEqual(await pollLocalLibrary(request), old)
  const conditional = wireUrl + '&ifCatalog=edition%3AA%2BB'
  assert.deepEqual(urls, [wireUrl, conditional, conditional, wireUrl, wireUrl])
})
