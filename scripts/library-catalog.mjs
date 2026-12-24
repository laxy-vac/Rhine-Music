import { randomUUID } from 'node:crypto'
import { DEFAULT_RULES, genreAliases, resolveGenre } from './music-library.mjs'
import { sourceKindOf } from '../src/music-source.mjs'

const unavailable = (message, status) => Object.assign(new Error(message), { status })

/** A read projection of private indexes. Neither browsing nor detail lookup
 * resolves an audio path, stats a source, or opens a remote connection. */
export class LibraryCatalog {
  constructor(store, ftp) {
    this.store = store
    this.ftp = ftp
    this.epoch = randomUUID()
  }

  revision(compact) {
    const { store, ftp } = this
    if (!Number.isSafeInteger(store.catalogRevision) || !Number.isSafeInteger(ftp.catalogRevision) || !store.statusSnapshot) return
    // A conditional response may reuse only the same view in this process.
    return `${this.epoch}:${store.catalogRevision}:${ftp.catalogRevision}:${compact ? 'browse' : 'full'}`
  }

  ftpAlbum(album, rules, aliases) {
    // Use the same genre dictionary, not a synthetic shelf for each transport.
    return { ...album, sourceKind: 'ftp', editable: false, genreId: resolveGenre(album, rules, aliases) }
  }

  snapshot(compact = false, previous) {
    const catalogRevision = this.revision(compact)
    const status = this.ftp.status()
    const ftp = compact ? { configured: status.configured, scan: status.scan, albums: status.albums, tracks: status.tracks } : status
    if (catalogRevision && previous === catalogRevision)
      return { ...this.store.statusSnapshot(), ftp, catalogRevision, unchanged: true }
    const local = this.store.snapshot({ compact })
    const remote = this.ftp.snapshot()
    if (!remote.length) return { ...local, ftp, catalogRevision }
    const rules = this.store.rules ?? DEFAULT_RULES
    const aliases = genreAliases(rules)
    const genres = new Map(local.genres.map(genre => [genre.id, { ...genre }]))
    const definitions = new Map(rules.genres.map(genre => [genre.id, genre]))
    const albums = [...local.albums]
    for (const source of remote) {
      const album = this.ftpAlbum(source, rules, aliases)
      const id = album.genreId
      const genre = genres.get(id) ?? { ...(definitions.get(id) ?? { id, name: album.rawGenres?.[0] ?? id }), albumCount: 0 }
      genre.albumCount = (genre.albumCount ?? 0) + 1
      genres.set(id, genre)
      albums.push(album)
    }
    return { ...local, albums, genres: [...genres.values()], ftp, catalogRevision }
  }

  album(id) {
    if (typeof id !== 'string' || !id) return
    if (id.startsWith('ftp-')) {
      const source = this.ftp.albumSnapshot ? this.ftp.albumSnapshot(id) : this.ftp.snapshot().find(a => a.id === id)
      if (source) return this.ftpAlbum(source, this.store.rules ?? DEFAULT_RULES)
      return
    }
    return this.store.albumSnapshot ? this.store.albumSnapshot(id) : this.store.snapshot().albums.find(a => a.id === id)
  }

  detail(id, expected) {
    const catalogRevision = this.revision(true)
    if (expected && expected !== catalogRevision) throw unavailable('曲库已更新，请刷新后重新打开专辑。', 409)
    const album = this.album(id)
    if (!album) throw unavailable('此专辑已不在当前曲库中，请刷新索引。', 404)
    return { album, catalogRevision }
  }

  track(id) {
    const albumId = id?.startsWith('ftp-') ? this.ftp.track?.(id)?.albumId : this.store.findTrack?.(id)?.album.id
    const album = this.album(albumId)
    const track = album?.tracks.find(item => item.id === id)
    return track ? { album, track } : null
  }

  // Validate the complete explicit selection before scheduling any local job.
  // Implicit “all” jobs additionally filter at the store's execution boundary.
  assertLocal(ids, tracks = false) {
    for (const id of ids) {
      if (sourceKindOf({ id }) !== 'local') throw unavailable('网络曲库只读，不能编辑或写回。', 403)
      const album = tracks ? this.store.findTrack(id)?.album : this.store.findAlbum(id)
      if (!album) throw unavailable('该条目已不在当前曲库中，请重新扫描。', 404)
      if (!this.store.canEditAlbum(album)) throw unavailable('网络或来源尚未确认的条目只读。', 403)
    }
  }
}
