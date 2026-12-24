import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readAudioMetadata as parseFile, AUDIO_METADATA_VERSION } from './read-audio-metadata.mjs'
import { normalizeReplayGainTags } from './replaygain-tags.mjs'
import { AlbumIntroductionProvider } from './album-introductions.mjs'
import { readTrackArtworkOverride } from './track-artwork-overrides.mjs'
import { IndexedArtwork } from './indexed-artwork.mjs'
import { MusicLibraryLookup } from './music-library-lookup.mjs'
import { resolveRootKind } from './network-root.mjs'
import { isEditableAlbum, normalizeNetworkRoot, rootSourceKind, sourceKindOf } from '../src/music-source.mjs'
import { splitMusicMetadataValues } from '../src/music-metadata-values.mjs'
import { validateGenreRules as validateRules } from '../src/music-genre-rules.mjs'
export { validateRules }
import { cleanRootInput, isFullyQualified, isIgnoredDirectory, isIgnoredFile, isInside, renameWithRetry, samePath } from './platform.mjs'

const AUDIO_EXTENSIONS = new Set(['.flac', '.wav', '.m4a', '.mp4', '.alac', '.dsf', '.dff', '.mp3', '.aac', '.aiff', '.aif', '.ogg', '.opus'])
const BROWSER_EXTENSIONS = new Set(['.flac', '.wav', '.m4a', '.mp4', '.mp3', '.aac', '.ogg', '.opus'])
const MBID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const unique = (items) => [...new Set(items.filter(Boolean))]
const hash = (value) => createHash('sha256').update(value).digest('hex').slice(0, 24)
const text = (value) => typeof value === 'string' ? value.trim() : ''
const normalized = (value) => text(value).normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')
const exists = async (file) => { try { await fs.access(file); return true } catch { return false } }
const timestamp = () => new Date().toISOString()
const validMusicBrainzEmail = (value) => typeof value === 'string' && value.trim().length <= 320 && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(value.trim())
const hasAttributedDescription = (album) => !!text(album?.description) && (
  !!album?.descriptionSource?.url ||
  (album?.descriptionSource?.selection === 'auto' && typeof album.descriptionSource.sourceId === 'string' && !!album.descriptionSource.sourceId) ||
  (typeof album?.automaticSelection?.sourceId === 'string' && !!album.automaticSelection.sourceId)
)
const hasManualInformation = (album) => Object.hasOwn(album?._userInfo ?? {}, 'description') || Object.hasOwn(album?._userInfo ?? {}, 'sourceOverride')
const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right)
const trackCover = (override, embedded) => override?.mode === 'sidecar' ? override : override?.mode === 'embedded' ? embedded : undefined
const sourceReadError = error => /^E[A-Z0-9]+$/.test(error?.code) || ['TimeoutError', 'AbortError'].includes(error?.name)

// Node cannot cancel every filesystem call on a disconnected Windows share.
// Race individual reads only: late completions never publish a scan or edit.
async function boundedRead(operation, timeoutMs) {
  let timer
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('读取音乐目录超时，请检查连接后重新扫描。'), { code: 'ETIMEDOUT' })), timeoutMs)
    })])
  } finally { clearTimeout(timer) }
}
const METADATA_VERSION = AUDIO_METADATA_VERSION
const nativeArtists = (metadata, album = false) => {
  const pattern = album ? /^(?:ALBUMARTIST|ALBUM ARTIST|TPE2|aART)$/i : /^(?:ARTIST|TPE1|©ART)$/i
  const raw = Object.values(metadata.native ?? {}).flat().filter(tag => pattern.test(tag.id)).flatMap(tag => Array.isArray(tag.value) ? tag.value : [tag.value]).map(text).filter(Boolean)
  return unique(raw.length ? raw : album ? [metadata.common?.albumartist].map(text) : (metadata.common?.artists ?? [metadata.common?.artist ?? metadata.common?.albumartist]).map(text))
}

export const DEFAULT_RULES = {
  version: 1,
  genres: [
    { id: 'mandopop', name: '华语流行', aliases: ['Mandopop', '国语流行音乐', '华语流行音乐', '华语流行', '国语流行', 'Chinese Pop'] },
    { id: 'pop', name: '流行', aliases: ['Pop', '流行音乐'] },
    { id: 'rock', name: '摇滚', aliases: ['Rock', '摇滚音乐'] },
    { id: 'jazz', name: '爵士', aliases: ['Jazz', '爵士乐'] },
    { id: 'classical', name: '古典', aliases: ['Classical', '古典音乐'] },
    { id: 'electronic', name: '电子', aliases: ['Electronic', 'Electronica', '电子音乐'] },
    { id: 'ambient', name: '氛围', aliases: ['Ambient', '氛围音乐'] },
    { id: 'soundtrack', name: '原声', aliases: ['Soundtrack', 'OST', '原声音乐', '电影原声'] },
    { id: 'unclassified', name: '未分类', aliases: [] },
  ],
  albumOverrides: {},
}

export async function writeJsonAtomic(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
    await renameWithRetry(temporary, file)
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return structuredClone(fallback); throw new Error(`无法读取 ${file}: ${error.message}`) }
}

export function genreAliases(rules) {
  const aliases = new Map()
  for (const genre of rules.genres) for (const alias of [genre.name, genre.id, ...(genre.aliases ?? [])]) {
    const key = normalized(alias)
    if (!aliases.has(key)) aliases.set(key, genre.id)
  }
  return aliases
}

export function resolveGenre(album, rules, aliases = genreAliases(rules)) {
  const override = Object.hasOwn(rules.albumOverrides, album.id) ? rules.albumOverrides[album.id] : undefined
  if (override && rules.genres.some((genre) => genre.id === override)) return override
  const inputs = unique([...(album._onlineGenres ?? []), ...(album._localGenres ?? album.rawGenres ?? [])])
  for (const input of inputs) {
    const match = aliases.get(normalized(input))
    if (match !== undefined) return match
  }
  return inputs.length ? `source-${hash(normalized(inputs[0]))}` : 'unclassified'
}

function validateNetworkPath(root) {
  const kind = rootSourceKind(root)
  if (kind !== 'local') normalizeNetworkRoot(kind, root)
}

export function safeRootList(input, { existing = false } = {}) {
  const roots = Array.isArray(input) ? input.map(cleanRootInput) : input
  if (!Array.isArray(roots) || roots.length > 64 || roots.some((root) => typeof root !== 'string' || !isFullyQualified(root))) throw new Error('音乐目录必须是绝对路径数组（最多 64 个）')
  // Windows paths are case-insensitive: D:\Music and d:\music are the same root.
  const distinct = []
  for (const raw of roots) {
    let root = raw
    try {
      // Validate before resolve() folds traversal segments. A legacy root may
      // still show its saved index, but never contact it if validation fails.
      validateNetworkPath(raw)
      root = path.resolve(raw)
    } catch (error) { if (!existing) throw error }
    if (!distinct.some((seen) => samePath(seen, root))) distinct.push(root)
  }
  // Nested roots would scan the same album twice; keep the highest selected root.
  return distinct.filter((root) => !distinct.some((parent) => parent !== root && isInside(parent, root)))
}

function audioMime(file) {
  return ({ '.flac': 'audio/flac', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.mp3': 'audio/mpeg', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.aiff': 'audio/aiff', '.aif': 'audio/aiff' })[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

export function imageMime(file) {
  return ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' })[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

/** Enumerate source folders; these boundaries are only a fallback for missing album tags. */
export async function walkAlbums(root, read = operation => operation) {
  const folders = []
  const visit = async (folder) => {
    // A child listed by its parent but no longer readable is an incomplete
    // enumeration, not a confirmed deletion. The caller retains this root.
    const entries = await read(fs.readdir(folder, { withFileTypes: true }))
    entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
    const files = entries.filter((entry) => entry.isFile() && !isIgnoredFile(entry.name))
    const tracks = files.filter((entry) => AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())).map((entry) => path.join(folder, entry.name))
    if (tracks.length) {
      const hasOverrides = entries.some(entry => entry.isDirectory() && entry.name.toLowerCase() === '.rhine-artwork')
      const images = files.filter((entry) => /\.(png|jpe?g|webp)$/i.test(entry.name))
      const preferred = ['cover', 'folder', 'front']
      images.sort((a, b) => {
        const rank = (entry) => { const value = preferred.indexOf(path.parse(entry.name).name.toLowerCase()); return value < 0 ? 99 : value }
        return rank(a) - rank(b) || a.name.localeCompare(b.name)
      })
      if (folder === root) {
        const stem = file => path.parse(file).name.normalize('NFC').toLocaleLowerCase()
        const byStem = new Map()
        for (const image of images) {
          const name = stem(image.name)
          if (!byStem.has(name)) byStem.set(name, image)
        }
        for (const file of tracks) {
          const image = byStem.get(stem(file))
          folders.push({ folder, tracks: [file], singleFile: file, cover: image ? path.join(folder, image.name) : undefined, hasOverrides })
        }
      } else {
        folders.push({ folder, tracks, cover: images[0] ? path.join(folder, images[0].name) : undefined, hasOverrides })
      }
    }
    for (const entry of entries) if (entry.isDirectory() && !isIgnoredDirectory(entry.name)) await visit(path.join(folder, entry.name))
  }
  await visit(root)
  return folders
}

const albumEntryId = (entry) => `album-${hash(entry.singleFile ?? entry.folder)}`
const firstString = (value) => Array.isArray(value) ? text(value[0]) : text(value)
const numberOrUndefined = (value) => Number.isFinite(value) && value > 0 ? value : undefined
const albumTagKey = (value) => text(value).normalize('NFKC').toLocaleLowerCase().replace(/\s+/gu, ' ')

function groupAlbumTracks(root, batches, previous) {
  const groups = new Map()
  const previousByFile = new Map(previous.flatMap((album) => album.tracks.map((track) => [track._path, album])))
  const previousByKey = new Map(previous.filter((album) => album._groupKey).map((album) => [album._groupKey, album]))
  for (const { entry, tracks } of batches) for (const track of tracks) {
    const album = text(track._common.album)
    const artist = text(track._common.albumartist) || (track._common.compilation ? 'Various Artists' : track.artists?.[0] || track.artist)
    const releaseId = MBID.test(track._common.releaseId) ? track._common.releaseId.toLowerCase() : ''
    const unknownArtistFolder = artist === '未知艺术家' && !releaseId ? entry.folder : null
    const key = album
      ? JSON.stringify(['tags', root, albumTagKey(album), albumTagKey(artist), releaseId, unknownArtistFolder])
      : JSON.stringify(['path', entry.singleFile ?? entry.folder])
    let group = groups.get(key)
    if (!group) {
      group = { key, entry: { ...entry, ...(album ? { album, albumartist: artist, singleFile: undefined } : {}) }, tracks: [], owners: new Set() }
      groups.set(key, group)
    }
    group.tracks.push(track)
    const owner = previousByFile.get(track._path)
    if (owner) group.owners.add(owner)
  }
  const ownerGroups = new Map()
  for (const group of groups.values()) for (const owner of group.owners) ownerGroups.set(owner, (ownerGroups.get(owner) ?? 0) + 1)
  for (const group of groups.values()) {
    const unchangedGroup = previousByKey.get(group.key)
    // Preserve legacy IDs only when the old album maps unambiguously to one
    // new album. Splits/merges must not give multiple albums the same ID.
    const soleOwner = group.owners.size === 1 ? [...group.owners][0] : undefined
    group.splitOwners = new Set([...group.owners].filter((owner) => ownerGroups.get(owner) > 1))
    group.previous = unchangedGroup ?? (soleOwner && ownerGroups.get(soleOwner) === 1 ? soleOwner : undefined)
    group.entry.id = group.previous?.id ?? (group.entry.album ? `album-${hash(group.key)}` : albumEntryId(group.entry))
  }
  const reservedIds = new Set([...groups.values()].filter((group) => group.previous).map((group) => group.entry.id))
  const assignedIds = new Set()
  for (const group of groups.values()) {
    if (assignedIds.has(group.entry.id) || (!group.previous && reservedIds.has(group.entry.id))) group.entry.id = `album-${hash(group.key)}`
    assignedIds.add(group.entry.id)
  }
  return [...groups.values()]
}

function albumFromTracks(root, entry, sourceTracks, previous) {
  const id = entry.id ?? albumEntryId(entry)
  // Cached tracks can belong to a different album after regrouping. Keep the
  // path-based track ID and audio URL, but update the owning album ID.
  const tracks = sourceTracks.map((track) => ({ ...track, albumId: id }))
  tracks.sort((a, b) => (a.discNumber ?? 1) - (b.discNumber ?? 1) || (a.trackNumber ?? 9999) - (b.trackNumber ?? 9999) || a.relativePath.localeCompare(b.relativePath, 'zh-CN', { numeric: true }))
  const first = tracks[0]
  const localGenres = unique(tracks.flatMap((track) => track._common.genres))
  const releaseId = tracks.map((track) => track._common.releaseId).find((value) => MBID.test(value))
  const releaseGroupId = tracks.map((track) => track._common.releaseGroupId).find((value) => MBID.test(value))
  const title = entry.album || (entry.singleFile ? first?.title || path.parse(entry.singleFile).name : first?._common.album || path.basename(entry.folder))
  const artist = entry.albumartist || (entry.singleFile ? first?.artist : first?._common.albumartist || first?.artist) || '未知艺术家'
  const unchangedIdentity = previous && title === previous.title && artist === previous.artist && first?._common.year === previous.year && tracks.length === previous.tracks.length && (!releaseId || releaseId === previous.online?.releaseId)
  return {
    id, title, artist, artists: first?._common.albumArtists?.length ? first._common.albumArtists : first?._common.compilation && artist === 'Various Artists' ? ['Various Artists'] : first?.artists, year: first?._common.year,
    ...(previous?._userInfo ? { _userInfo: structuredClone(previous._userInfo) } : {}),
    ...(previous?._defaultCover ? { _defaultCover: previous._defaultCover } : {}),
    discCount: Math.max(1, ...tracks.map((track) => track._common.discTotal ?? track.discNumber ?? 1)),
    localNote: unique(tracks.flatMap((track) => track._common.comments ?? [])).join('\n') || undefined,
    description: unchangedIdentity && hasAttributedDescription(previous) ? previous.description : undefined,
    descriptionSource: unchangedIdentity && hasAttributedDescription(previous) ? previous.descriptionSource : undefined,
    automaticSelection: unchangedIdentity && previous.automaticSelection ? structuredClone(previous.automaticSelection) : undefined,
    introduction: unchangedIdentity ? previous.introduction : undefined,
    genreId: 'unclassified', rawGenres: localGenres,
    folder: entry.folder, tracks, offline: false,
    producers: uniqueProducers([
      ...tracks.flatMap((track) => track._common.producers.map((name) => ({ name, role: 'producer', source: 'local', trackTitle: track.title }))),
      ...(unchangedIdentity ? (previous.producers ?? []).filter((person) => person.source !== 'local') : []),
    ]),
    online: unchangedIdentity ? previous.online : { status: 'unqueried', releaseId, releaseGroupId },
    _root: root, _cover: tracks.find((track) => track._artwork)?._artwork, _localGenres: localGenres,
    _onlineGenres: unchangedIdentity ? previous._onlineGenres ?? [] : [],
  }
}

export class MusicLibraryStore {
  constructor({ dataDir, defaultRoots = [], metadataParser = parseFile, rootKindResolver = resolveRootKind, sourceTimeoutMs = 30_000,
    fetcher = globalThis.fetch, musicBrainzContact = process.env.MUSICBRAINZ_CONTACT, introductionProvider, onChange = () => {} }) {
    this.dataDir = path.resolve(dataDir)
    this.lookup = new MusicLibraryLookup(this.dataDir)
    this.artwork = new IndexedArtwork(this.dataDir)
    this.rootKindResolver = rootKindResolver
    this.sourceTimeoutMs = sourceTimeoutMs
    this.catalogRevision = 0
    this.defaultRoots = defaultRoots
    this.parseFile = metadataParser
    this.fetcher = fetcher
    this.musicBrainzContact = musicBrainzContact
    this.environmentContact = musicBrainzContact
    this.onChange = onChange
    this.config = { version: 1, roots: [], onlineEnabled: false, foobarBaseUrl: null }
    this.index = { version: 1, albums: [], roots: [], scannedAt: null }
    this.rules = structuredClone(DEFAULT_RULES)
    this.scanStatus = { running: false }
    this.enrichStatus = { running: false, completed: 0, total: 0 }
    this.introductionsStatus = { running: false, completed: 0, total: 0, updated: 0, notFound: 0, failed: 0 }
    this.introductionProvider = introductionProvider ?? new AlbumIntroductionProvider({ fetcher, contact: () => this.musicBrainzContact })
    this.lastMusicBrainzRequest = 0
    this.musicBrainzRequestChain = Promise.resolve()
    this.saveChain = Promise.resolve()
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true })
    this.config = await readJson(path.join(this.dataDir, 'config.json'), { ...this.config, roots: safeRootList(this.defaultRoots) })
    this.musicBrainzContact = this.config.musicBrainzContact || this.environmentContact
    this.config.roots = safeRootList(this.config.roots, { existing: true })
    this.index = await readJson(path.join(this.dataDir, 'library-index.json'), this.index)
    if (this.index.version !== 1 || !Array.isArray(this.index.albums)) throw new Error('曲库索引版本或格式不受支持，已保留原文件')
    this.index.roots ??= []
    // Only the local cache is enumerated at startup. An unavailable cache must
    // not prevent opening an otherwise valid catalog.
    try { await this.artwork.inventory() } catch (error) { this.scanStatus.error = error.message }
    this.rules = validateRules(await readJson(path.join(this.dataDir, 'genre-rules.json'), DEFAULT_RULES))
    if (!(await exists(path.join(this.dataDir, 'genre-rules.json')))) await writeJsonAtomic(path.join(this.dataDir, 'genre-rules.json'), this.rules)
    if (!(await exists(path.join(this.dataDir, 'config.json')))) await writeJsonAtomic(path.join(this.dataDir, 'config.json'), this.config)
    this.lookup.bind(this.index.albums)
    return this
  }

  saveIndex() {
    this.catalogRevision++
    this.lookup.bind(this.index.albums)
    // Serialize snapshots so an enrichment finishing during a scan cannot leave
    // an older snapshot on disk after a newer one has been written.
    const snapshot = structuredClone(this.index)
    this.saveChain = this.saveChain.catch(() => {}).then(async () => {
      // A failed publish must be retried even if the next walk is unchanged.
      this.indexWriteFailed = true
      await writeJsonAtomic(path.join(this.dataDir, 'library-index.json'), snapshot)
      this.indexWriteFailed = false
    })
    return this.saveChain
  }

  async reloadRules() {
    const rules = validateRules(await readJson(path.join(this.dataDir, 'genre-rules.json'), DEFAULT_RULES))
    if (!sameJson(rules, this.rules)) this.catalogRevision++
    this.rules = rules
  }

  async updateRules(value) {
    const rules = validateRules(value)
    const file = path.join(this.dataDir, 'genre-rules.json')
    if (await exists(file)) await fs.copyFile(file, `${file}.backup`)
    await writeJsonAtomic(file, rules)
    this.rules = rules
    this.catalogRevision++
    this.onChange()
    return rules
  }

  async updateConfig(value) {
    const next = { ...this.config }
    if (value.roots !== undefined) next.roots = safeRootList(value.roots)
    if (value.onlineEnabled !== undefined) {
      if (typeof value.onlineEnabled !== 'boolean') throw new Error('onlineEnabled 必须为布尔值')
      next.onlineEnabled = value.onlineEnabled
    }
    if (value.musicBrainzContact !== undefined) {
      if (typeof value.musicBrainzContact !== 'string' || value.musicBrainzContact.length > 500 || /[\r\n]/.test(value.musicBrainzContact)) throw new Error('MusicBrainz 联系方式必须是邮箱或项目网址')
      const contact = value.musicBrainzContact.trim()
      if (contact && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact) && !/^https?:\/\/\S+$/.test(contact)) throw new Error('请输入有效的联系邮箱或 http(s) 项目网址')
      next.musicBrainzContact = contact
    }
    if (value.foobarBaseUrl !== undefined) {
      if (!value.foobarBaseUrl) next.foobarBaseUrl = null
      else {
        const url = new URL(value.foobarBaseUrl)
        if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash) throw new Error('foobar 仅允许本机 HTTP 地址，例如 http://127.0.0.1:8880')
        next.foobarBaseUrl = url.origin
      }
    }
    if (sameJson(this.config, next)) return this.config
    await writeJsonAtomic(path.join(this.dataDir, 'config.json'), next)
    if (!sameJson(this.config.roots, next.roots)) this.catalogRevision++
    this.config = next
    this.musicBrainzContact = next.musicBrainzContact || this.environmentContact
    return next
  }

  indexedRootKind(root, record = this.index.roots.find(entry => entry.path === root)) {
    const direct = rootSourceKind(root)
    return direct === 'local' ? record?.sourceKind ?? direct : direct
  }

  albumSourceKind(album) {
    if (!album) return
    const kind = this.indexedRootKind(album._root)
    return kind === 'local' ? sourceKindOf(album) : kind
  }

  canEditAlbum(album) {
    if (!album || !this.config.roots.includes(album._root) || this.albumSourceKind(album) !== 'local') return false
    // Legacy drive-letter roots may really be network mappings. Do not resolve
    // them while browsing, and never grant writes before a successful probe.
    if (/^[a-z]:[\\/]/i.test(album._root) && !this.index.roots.some(entry => entry.path === album._root && entry.sourceKind === 'local' && entry.status === 'online')) return false
    return isEditableAlbum(album)
  }

  currentEditableAlbum(identity) {
    const album = this.findAlbum(identity.id)
    return album && album.title === identity.title && album.artist === identity.artist && album.year === identity.year && this.canEditAlbum(album) ? album : undefined
  }

  projectAlbum(album, genreId, compact) {
    const sourceKind = this.albumSourceKind(album)
    const access = this.canEditAlbum(album) ? {} : { editable: false }
    const manual = Object.hasOwn(album._userInfo ?? {}, 'description')
    const attributed = !manual && hasAttributedDescription(album)
    const description = manual ? album._userInfo.description : attributed ? album.description : undefined
    const cover = this.artwork.key(album._userInfo?.cover ?? album._defaultCover ?? album._cover)
    const coverVersion = cover && this.artwork.version(cover)
    return {
      id: album.id, title: album.title, artist: album.artist, artists: album.artists, year: album.year, discCount: album.discCount,
      sourceKind, ...access,
      ...(compact ? { hasDescription: !!text(description), detailsDeferred: true, producers: [] } : {
        description, descriptionSource: manual ? album._userInfo.descriptionSource : attributed ? album.descriptionSource : undefined,
        automaticSelection: album.automaticSelection, localNote: album.localNote, introduction: album.introduction,
        producers: album.producers ?? [], online: album.online ?? { status: 'unqueried' },
      }),
      genreId, rawGenres: unique([...(album._onlineGenres ?? []), ...(album._localGenres ?? [])]),
      folder: album.folder, coverUrl: coverVersion ? `/api/artwork/${album.id}?v=${coverVersion}` : undefined,
      tracks: album.tracks.map(({ _path, _fingerprint, _common, _embeddedCover, _artwork, _metadataVersion, _coverOverride, coverUrl, ...track }) => {
        const key = this.artwork.key(trackCover(_coverOverride, _embeddedCover))
        const version = key && this.artwork.version(key)
        return { ...track, sourceKind, ...access, ...(version && version !== coverVersion ? { coverUrl: `/api/track-info/cover/${track.id}?v=${version}` } : {}) }
      }),
      offline: !!album.offline,
    }
  }

  albumSnapshot(id) {
    const album = this.findAlbum(id)
    return album && this.projectAlbum(album, resolveGenre(album, this.rules), false)
  }

  snapshot({ compact = false } = {}) {
    const counts = new Map()
    const generated = new Map()
    const aliases = genreAliases(this.rules)
    const albums = this.index.albums.filter((album) => this.config.roots.includes(album._root)).map((album) => {
      const genreId = resolveGenre(album, this.rules, aliases)
      counts.set(genreId, (counts.get(genreId) ?? 0) + 1)
      if (genreId.startsWith('source-')) generated.set(genreId, { id: genreId, name: album._onlineGenres?.[0] ?? album._localGenres?.[0] ?? album.rawGenres[0] })
      return this.projectAlbum(album, genreId, compact)
    })
    const genres = [...this.rules.genres, ...generated.values()].filter((genre) => counts.has(genre.id)).map((genre) => ({ ...genre, albumCount: counts.get(genre.id) ?? 0 }))
    return { ...this.statusSnapshot(), albums, genres }
  }

  statusSnapshot() {
    return {
      version: 1,
      roots: this.config.roots.map(root => {
        const record = this.index.roots.find(entry => entry.path === root)
        return { path: root, status: 'unscanned', ...record, sourceKind: this.indexedRootKind(root, record),
          ...(record?.status === 'online' && !record.sourceKind ? { needsRescan: true } : {}) }
      }),
      scan: { ...this.scanStatus }, onlineEnabled: !!this.config.onlineEnabled, enrich: { ...this.enrichStatus },
      introductions: { ...this.introductionsStatus },
    }
  }

  async scan({ roots } = {}) {
    if (this.metadataWrites) throw new Error('正在写入歌曲标签，请保存完成后再扫描音乐库。')
    if (this.scanPromise) return this.scanPromise
    this.scanStatus = { running: true, startedAt: timestamp(), removedTracks: 0 }
    this.scanPromise = (async () => {
      try {
        if (roots !== undefined) await this.updateConfig({ roots })
        await this.reloadRules()
        const priorFiles = this.artwork.files
        await this.artwork.inventory()
        const nextAlbums = []
        const nextRoots = []
        const driveTypes = new Map()
        let migratedRules = false
        for (const root of this.config.roots) {
          const previous = this.index.albums.filter((album) => album._root === root)
          const record = this.index.roots.find(entry => entry.path === root)
          let sourceKind = rootSourceKind(root) === 'local' ? record?.sourceKind : rootSourceKind(root)
          const read = operation => boundedRead(operation, this.sourceTimeoutMs)
          try {
            validateNetworkPath(root)
            sourceKind = await read(this.rootKindResolver(root, sourceKind, { driveTypes }))
            const context = { read, root, reclassify: !record?.sourceKind }
            // Finish enumeration before replacing anything: partial permission
            // failures must never masquerade as deletions.
            const folders = await walkAlbums(root, read)
            const cachedTracks = new Map(previous.flatMap((album) => album.tracks.map((track) => [track._path, track])))
            const batches = []
            let changed = previous.some(album => album.offline || !album._groupKey)
            for (const entry of folders) {
              const tracks = await this.readTracks(root, entry, cachedTracks, context)
              for (const track of tracks) {
                if (cachedTracks.get(track._path) !== track) changed = true
                cachedTracks.delete(track._path)
              }
              batches.push({ entry, tracks })
            }
            // Only a successful complete walk can confirm a path disappeared.
            const rootAlbums = !changed && !cachedTracks.size ? previous : groupAlbumTracks(root, batches, previous).map((group) => {
              const album = albumFromTracks(root, group.entry, group.tracks, group.previous)
              album._groupKey = group.key
              if (album._defaultCover && !album._defaultCover.embedded && !this.artwork.key(album._defaultCover)) {
                const match = album.tracks.find(track => track._artwork?.path === album._defaultCover.path)
                if (match) album._defaultCover = match._artwork
              }
              const overrides = unique([...group.owners].map((owner) => this.rules.albumOverrides[owner.id]))
              const ambiguousSplit = [...group.splitOwners].some((owner) => Object.hasOwn(this.rules.albumOverrides, owner.id))
              if (!Object.hasOwn(this.rules.albumOverrides, album.id)) {
                if (ambiguousSplit || overrides.length > 1) {
                  this.scanStatus.warnings ??= []
                  this.scanStatus.warnings.push(`专辑「${album.title}」的旧手动流派与新归组存在歧义，原设置已保留，请重新选择此专辑的流派。`)
                } else if (overrides.length === 1) {
                  this.rules.albumOverrides[album.id] = overrides[0]
                  migratedRules = true
                }
              }
              return album
            })
            this.scanStatus.removedTracks += cachedTracks.size
            nextAlbums.push(...rootAlbums)
            nextRoots.push({ path: root, status: 'online', sourceKind })
          } catch (error) {
            nextRoots.push({ path: root, status: 'offline', sourceKind, error: error.message })
            nextAlbums.push(...previous.map(album => album.offline ? album : { ...album, offline: true }))
          }
        }
        // A concurrent online request may have updated the prior objects.
        const byId = new Map()
        for (const entry of this.index.albums) if (!byId.has(entry.id)) byId.set(entry.id, entry)
        for (const album of nextAlbums) {
          const current = byId.get(album.id)
          if (current === album) continue
          if (current && current.title === album.title && current.artist === album.artist && current.year === album.year && current._userInfo) {
            // Preserve a user edit that completed while this scan was rebuilding its snapshot.
            album._userInfo = structuredClone(current._userInfo)
            if (Object.hasOwn(current._userInfo, 'description')) {
              album.description = current.description
              album.descriptionSource = current.descriptionSource
            }
          }
          if (current?.online?.checkedAt && (!album.online?.checkedAt || current.online.checkedAt > album.online.checkedAt)) {
            album.online = current.online
            album._onlineGenres = current._onlineGenres
            album.description = current.description
            album.descriptionSource = current.descriptionSource
            album.automaticSelection = current.automaticSelection
            album.producers = uniqueProducers([...(album.producers ?? []).filter((person) => person.source !== 'MusicBrainz'), ...current.producers.filter((person) => person.source === 'MusicBrainz')])
          }
          if (current?.introduction?.checkedAt && current.title === album.title && current.artist === album.artist && current.year === album.year && (!album.introduction?.checkedAt || current.introduction.checkedAt > album.introduction.checkedAt)) {
            album.introduction = current.introduction
            album.description = current.description
            album.descriptionSource = current.descriptionSource
            album.automaticSelection = current.automaticSelection
          }
        }
        if (migratedRules) await writeJsonAtomic(path.join(this.dataDir, 'genre-rules.json'), this.rules)
        const sameAlbums = nextAlbums.length === this.index.albums.length && nextAlbums.every((album, i) => album === this.index.albums[i])
        if (!sameAlbums || !sameJson(this.index.roots, nextRoots) || migratedRules || this.indexWriteFailed) {
          this.index = { version: 1, albums: sameAlbums ? this.index.albums : nextAlbums, roots: nextRoots, scannedAt: timestamp() }
          await this.saveIndex()
        } else if (priorFiles.size !== this.artwork.files.size || [...priorFiles].some(key => !this.artwork.files.has(key))) {
          // A manually removed/restored cache entry changes the public URLs,
          // but not the authoritative JSON index or its SQLite layout.
          this.catalogRevision++
        }
      } catch (error) {
        this.scanStatus.error = error.message
      } finally {
        this.scanStatus.finishedAt = timestamp()
        this.scanStatus.running = false
        this.scanPromise = null
        this.onChange()
      }
      if (this.config.onlineEnabled) {
        const activeIntroductions = this.introductionsPromise
        void (async () => {
          if (activeIntroductions) await activeIntroductions.catch(() => {})
          if (this.config.onlineEnabled) await this.updateIntroductions()
        })().catch(() => {})
      }
      return this.snapshot()
    })()
    return this.scanPromise
  }

  async readTracks(root, entry, cachedTracks = new Map(), context = { read: operation => operation, root }) {
    const { read } = context
    const id = albumEntryId(entry)
    let fileCover
    const artworkFor = async embedded => {
      if (entry.singleFile && embedded) return embedded
      if (entry.cover && !fileCover) {
        const previousFile = entry.tracks.find(file => cachedTracks.get(file)?._artwork?.path === entry.cover)
        const previous = cachedTracks.get(previousFile)?._artwork
        fileCover = await this.artwork.external(context, { path: entry.cover, mime: imageMime(entry.cover) }, previous)
      }
      return fileCover ?? embedded
    }
    // Each track needs its own artwork: a physical folder can contain several
    // tagged albums. Never let the first album's picture suppress later ones.
    const folderHasCover = !entry.singleFile && !!entry.cover
    const tracks = []
    for (const file of entry.tracks) {
      const stat = await read(fs.lstat(file))
      if (!stat.isFile()) throw new Error('歌曲在扫描期间已移走或变为链接，请重新扫描。')
      const fingerprint = `${stat.size}:${stat.mtimeMs}`
      const old = cachedTracks.get(file)
      let coverOverride = Object.hasOwn(entry, 'coverOverride') ? entry.coverOverride
        : entry.hasOverrides === false ? undefined : await read(readTrackArtworkOverride(file))
      if (!coverOverride && old?._coverOverride && entry.hasOverrides) {
        // The tolerant reader treats invalid/inaccessible manifests like a
        // missing one. Only discard a known override on confirmed removal.
        const manifest = path.join(path.dirname(file), '.rhine-artwork', `track-${hash(path.basename(file))}.json`)
        const manifestStat = await read(fs.lstat(manifest)).catch(error => { if (error.code !== 'ENOENT') throw error })
        if (manifestStat) throw new Error('曲目封面关联无法读取，已保留原索引，请检查后重试。')
      }
      if (coverOverride?.mode === 'sidecar') {
        const images = context.sidecars ??= new Map()
        const key = `${coverOverride.path}:${coverOverride.mime}`
        if (!images.has(key)) images.set(key, await this.artwork.external(context, coverOverride, old?._coverOverride))
        coverOverride = images.get(key)
      }
      // A directory image can replace default artwork, but must not suppress
      // a user's per-song embedded cover when its tag cache is rebuilt.
      const skipCovers = folderHasCover && coverOverride?.mode !== 'embedded'
      if (old?._fingerprint === fingerprint && old._metadataVersion === METADATA_VERSION && typeof old._common?.compilation === 'boolean' &&
        (skipCovers || old._embeddedCover === null || this.artwork.key(old._embeddedCover))) {
        const artwork = await artworkFor(old._embeddedCover)
        if (!context.reclassify && sameJson(old._coverOverride, coverOverride) && (old._artwork === artwork || sameJson(old._artwork, artwork))) {
          tracks.push(old)
        } else {
          tracks.push({ ...old, artists: splitMusicMetadataValues('ARTIST', old.artists?.length ? old.artists : [old.artist]),
            _common: { ...old._common,
              albumArtists: splitMusicMetadataValues('ALBUMARTIST', old._common.albumArtists?.length ? old._common.albumArtists : [old._common.albumartist]),
              genres: splitMusicMetadataValues('GENRE', old._common.genres) }, _coverOverride: coverOverride, _artwork: artwork })
        }
        continue
      }
      let metadata
      let metadataError
      try { metadata = await read(this.parseFile(file, { duration: true, skipCovers })) }
      catch (error) {
        if (sourceReadError(error)) throw error
        metadataError = error.message
        metadata = { common: {}, format: {} }
      }
      const common = metadata.common ?? {}
      const rawArtists = nativeArtists(metadata), rawAlbumArtists = nativeArtists(metadata, true)
      const artists = splitMusicMetadataValues('ARTIST', rawArtists), albumArtists = splitMusicMetadataValues('ALBUMARTIST', rawAlbumArtists)
      let embedded = skipCovers ? undefined : null
      if (!skipCovers) {
        const picture = common.picture?.find((image) => /front/i.test(image.type ?? '')) ?? common.picture?.[0]
        if (picture?.data?.length && picture.data.length < 30 * 1024 * 1024) {
          const mime = picture.format === 'image/jpg' ? 'image/jpeg' : picture.format
          embedded = await this.artwork.store(picture.data, mime)
        }
      }
      const extension = path.extname(file).toLowerCase()
      const trackId = `track-${hash(file)}`
      const discPrefix = path.basename(file).match(/^(\d{1,2})[-_](\d{1,3})(?:[\s._-]|$)/)
      const discNumber = numberOrUndefined(common.disk?.no) ?? (discPrefix ? numberOrUndefined(Number(discPrefix[1])) : undefined)
      const trackNumber = numberOrUndefined(common.track?.no) ?? (discPrefix ? numberOrUndefined(Number(discPrefix[2])) : undefined)
      tracks.push({
        id: trackId, albumId: id, title: text(common.title) || path.parse(file).name,
        artist: rawArtists.join(' / ') || text(common.artist) || text(common.albumartist) || '未知艺术家',
        artists,
        trackNumber, discNumber,
        duration: Number.isFinite(metadata.format?.duration) ? metadata.format.duration : 0,
        format: extension.slice(1).toUpperCase(), codec: metadata.format?.codec,
        bitsPerSample: numberOrUndefined(metadata.format?.bitsPerSample), sampleRate: numberOrUndefined(metadata.format?.sampleRate),
        bitrate: numberOrUndefined(metadata.format?.bitrate), numberOfChannels: numberOrUndefined(metadata.format?.numberOfChannels),
        lossless: typeof metadata.format?.lossless === 'boolean' ? metadata.format.lossless : undefined,
        replayGain: normalizeReplayGainTags(common),
        browserPlayable: BROWSER_EXTENSIONS.has(extension), audioUrl: `/api/audio/${trackId}`,
        relativePath: path.relative(root, file),
        _path: file, _fingerprint: fingerprint, _metadataVersion: METADATA_VERSION,
        _common: {
          album: text(common.album), albumartist: rawAlbumArtists.join(' / ') || text(common.albumartist), albumArtists, compilation: !!common.compilation, year: numberOrUndefined(common.year),
          genres: splitMusicMetadataValues('GENRE', common.genre), producers: unique((common.producer ?? []).map(text)),
          releaseId: firstString(common.musicbrainz_albumid), releaseGroupId: firstString(common.musicbrainz_releasegroupid),
          discTotal: numberOrUndefined(common.disk?.of), discNumberSource: common.disk?.no ? 'tag' : discPrefix ? 'filename' : undefined,
          comments: (common.comment ?? []).map((comment) => typeof comment === 'string' ? comment : text(comment.text)).filter(Boolean),
          ...(metadataError ? { metadataError } : {}),
        },
        _embeddedCover: embedded,
        _coverOverride: coverOverride,
        _artwork: await artworkFor(embedded),
      })
    }
    return tracks
  }

  findAlbum(id) {
    const album = this.lookup.find(this.index.albums, id, false)?.album
    if (album) return this.config.roots.includes(album._root) ? album : undefined
    return this.index.albums.find(entry => entry.id === id && this.config.roots.includes(entry._root))
  }

  findTrack(id, activeOnly = true) {
    const hit = this.lookup.find(this.index.albums, id, true)
    if (hit) return !activeOnly || this.config.roots.includes(hit.album._root) ? hit : undefined
    for (const album of this.index.albums) if (!activeOnly || this.config.roots.includes(album._root)) {
      const track = album.tracks.find(entry => entry.id === id)
      if (track) return { album, track }
    }
  }

  trackFile(id) {
    const hit = this.findTrack(id)
    if (!hit || !isInside(hit.album._root, hit.track._path)) return null
    try { validateNetworkPath(hit.album._root) } catch { return null }
    return { path: hit.track._path, mime: audioMime(hit.track._path), allowedRoot: hit.album._root,
      sourceKind: this.albumSourceKind(hit.album), sourceTimeoutMs: this.sourceTimeoutMs }
  }

  artworkFile(id) {
    const album = this.findAlbum(id)
    return this.artwork.file(album?._userInfo?.cover ?? album?._defaultCover ?? album?._cover)
  }

  trackArtworkFile(id) {
    const hit = this.findTrack(id)
    if (!hit) return null
    const { album, track } = hit
    const cover = trackCover(track._coverOverride, track._embeddedCover)
    return cover ? this.artwork.file(cover) : this.artworkFile(album.id)
  }

  /** Refresh and regroup cached entries after one explicit tag edit. No directory scan. */
  async refreshEditedTrack(id, { coverOverride, freezeCover = false } = {}) {
    const { album: owner, track: old } = this.findTrack(id) ?? {}
    if (!owner) throw new Error('保存后歌曲已移出当前曲库。')
    if (!this.canEditAlbum(owner)) throw Object.assign(new Error('仅允许刷新已确认的本地歌曲标签。'), { status: 403 })
    const context = { root: owner._root, read: operation => boundedRead(operation, this.sourceTimeoutMs) }
    const [fresh] = await this.readTracks(owner._root, {
      folder: path.dirname(old._path), singleFile: old._path, tracks: [old._path], coverOverride,
    }, new Map(), context)
    if (fresh._common.metadataError) throw new Error(fresh._common.metadataError)
    const original = old._artwork
    if (original && !original.embedded && (!this.artwork.key(original) || coverOverride?.mode === 'inherit') && isInside(owner._root, original.path)) {
      fresh._artwork = await this.artwork.external(context, original, original)
      if (owner._defaultCover?.path === original.path) owner._defaultCover = fresh._artwork
    } else fresh._artwork = original ?? fresh._artwork
    if (freezeCover && !owner._defaultCover && owner._cover) {
      owner._defaultCover = owner._cover.path === original?.path ? fresh._artwork : owner._cover
    }
    const previous = this.index.albums.filter(album => album._root === owner._root)
    const batches = previous.map(album => {
      let key
      try { key = JSON.parse(album._groupKey) } catch { /* Legacy indexes have no cached grouping key. */ }
      const singleFile = key?.[0] === 'path' && key[1] !== album.folder ? key[1]
        : !key && album.tracks.length === 1 && samePath(album.folder, album._root) ? album.tracks[0]._path : undefined
      return { entry: { folder: album.folder, ...(singleFile ? { singleFile } : {}) }, tracks: album.tracks.map(track => track.id === id ? fresh : track) }
    })
    const rebuilt = groupAlbumTracks(owner._root, batches, previous).map(group => {
      const album = albumFromTracks(owner._root, group.entry, group.tracks, group.previous)
      album._groupKey = group.key
      return album
    })
    this.index.albums = [...this.index.albums.filter(album => album._root !== owner._root), ...rebuilt]
    await this.saveIndex()
    this.onChange()
  }

  async musicBrainz(endpoint, params = {}) {
    const url = new URL(`https://musicbrainz.org/ws/2/${endpoint}`)
    for (const [key, value] of Object.entries({ ...params, fmt: 'json' })) url.searchParams.set(key, value)
    return this.onlineJson(url)
  }

  async onlineJson(url, { signal, headers = {}, parseResponse } = {}) {
    const job = this.musicBrainzRequestChain.catch(() => {}).then(async () => {
      const contact = typeof this.musicBrainzContact === 'string' ? this.musicBrainzContact.trim() : ''
      if (!validMusicBrainzEmail(contact)) throw new Error('MusicBrainz 资料读取需要有效的联系邮箱')
      signal?.throwIfAborted()
      const wait = Math.max(0, this.lastMusicBrainzRequest + 1100 - Date.now())
      if (wait) await delay(wait, undefined, { signal })
      signal?.throwIfAborted()
      this.lastMusicBrainzRequest = Date.now()
      const response = await this.fetcher(url, {
        headers: { 'User-Agent': `RhineLocalMusic/0.1 (${contact})`, Accept: 'application/json', ...headers },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000), redirect: 'error',
      })
      if (!response.ok) throw new Error(`${url.hostname} HTTP ${response.status}，保留本地资料，可稍后重试`)
      return parseResponse ? parseResponse(response) : response.json()
    })
    this.musicBrainzRequestChain = job
    return job
  }

  async albumIntroduction(group) {
    // Only follow links already attached to the confidently matched album group;
    // title-only encyclopedia searches can silently pick an unrelated work.
    const relations = group?.relations ?? []
    let language
    let title
    const wikidata = relations.find((relation) => relation.type === 'wikidata')?.url?.resource
    const qid = wikidata?.match(/^https?:\/\/(?:www\.)?wikidata\.org\/wiki\/(Q\d+)\/?$/)?.[1]
    if (qid) {
      const entity = await this.onlineJson(new URL(`https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`))
      const links = entity.entities?.[qid]?.sitelinks
      if (links?.zhwiki?.title) { language = 'zh'; title = links.zhwiki.title }
      else if (links?.enwiki?.title) { language = 'en'; title = links.enwiki.title }
    }
    if (!title) {
      const candidates = relations.map((relation) => relation.url?.resource).filter(Boolean).map((resource) => {
        try {
          const url = new URL(resource)
          const match = /^(zh|en)\.wikipedia\.org$/.exec(url.hostname)
          return match && url.pathname.startsWith('/wiki/') ? { language: match[1], title: decodeURIComponent(url.pathname.slice(6)).replaceAll('_', ' ') } : null
        } catch { return null }
      }).filter(Boolean).sort((a, b) => (a.language === 'zh' ? -1 : 1) - (b.language === 'zh' ? -1 : 1))
      if (candidates[0]) ({ language, title } = candidates[0])
    }
    if (!title) return null
    const api = new URL(`https://${language}.wikipedia.org/w/api.php`)
    const params = { action: 'query', format: 'json', formatversion: '2', prop: 'extracts|info|pageprops', inprop: 'url', ppprop: 'disambiguation', exintro: '1', explaintext: '1', exchars: '800', redirects: '1', titles: title }
    for (const [key, value] of Object.entries(params)) api.searchParams.set(key, value)
    const data = await this.onlineJson(api)
    const page = data.query?.pages?.find((entry) => !entry.missing && !Object.hasOwn(entry.pageprops ?? {}, 'disambiguation') && text(entry.extract))
    if (!page) return null
    return {
      description: text(page.extract),
      descriptionSource: { name: language === 'zh' ? '维基百科' : 'Wikipedia', url: `https://${language}.wikipedia.org/wiki/${encodeURIComponent(page.title.replaceAll(' ', '_'))}`, checkedAt: timestamp(), license: 'CC BY-SA（以来源页为准）' },
    }
  }

  async enrich({ albumIds, force = false } = {}) {
    if (this.enrichPromise) return this.enrichPromise
    if (albumIds !== undefined && (!Array.isArray(albumIds) || albumIds.some((id) => typeof id !== 'string'))) throw new Error('albumIds 必须是专辑 ID 数组')
    const requested = albumIds && new Set(albumIds)
    const selected = this.index.albums.filter(album => !album.offline && (!requested || requested.has(album.id)) && (force || !album.online?.checkedAt) && this.canEditAlbum(album))
    this.enrichStatus = { running: true, completed: 0, total: selected.length }
    this.enrichPromise = (async () => {
      // Yield once even for an empty queue so finally clears the assigned promise.
      await Promise.resolve()
      try {
        for (const album of selected) {
          const updated = await this.enrichAlbum(album)
          this.enrichStatus.completed += 1
          if (updated) await this.saveIndex()
          this.onChange()
        }
      } catch (error) { this.enrichStatus.error = error.message }
      finally { this.enrichStatus.running = false; this.enrichPromise = null }
      return this.snapshot()
    })()
    return this.enrichPromise
  }

  async updateIntroductions({ albumIds, force = false, overwriteManual = false } = {}) {
    if (this.introductionsPromise) return this.introductionsPromise
    if (this.globalApplyPreparing) throw Object.assign(new Error('正在应用全局专辑资料来源，请稍后重试。'), { status: 409 })
    if (albumIds !== undefined && (!Array.isArray(albumIds) || albumIds.length > 10000 || albumIds.some((id) => typeof id !== 'string'))) throw new Error('albumIds 必须是专辑 ID 数组')
    if (typeof force !== 'boolean') throw new Error('force 必须为布尔值')
    if (typeof overwriteManual !== 'boolean') throw new Error('overwriteManual 必须为布尔值')
    const requested = albumIds && new Set(albumIds)
    const selected = this.index.albums.filter((album) => {
      if ((requested && !requested.has(album.id)) || !this.canEditAlbum(album)) return false
      if (!overwriteManual && hasManualInformation(album)) return false
      if (force) return true
      if (hasAttributedDescription(album)) return false
      const cached = album.introduction
      return !cached || cached.status === 'error' || !cached.checkedAt || Date.now() - Date.parse(cached.checkedAt) > 7 * 86400_000
    }).map((album) => ({
      identity: { id: album.id, title: album.title, artist: album.artist, year: album.year },
      revision: album._userInfo?.revision,
      manual: {
        hasDescription: Object.hasOwn(album._userInfo ?? {}, 'description'),
        description: album._userInfo?.description,
        descriptionSource: album._userInfo?.descriptionSource,
        hasSourceOverride: Object.hasOwn(album._userInfo ?? {}, 'sourceOverride'),
        sourceOverride: album._userInfo?.sourceOverride,
      },
    }))
    this.introductionsStatus = { running: true, completed: 0, total: selected.length, updated: 0, notFound: 0, failed: 0 }
    this.introductionsPromise = (async () => {
      await Promise.resolve()
      let consecutiveFailures = 0
      try {
        for (const album of selected) {
          this.introductionsStatus.currentAlbum = album.identity.title
          this.onChange()
          let result
          try {
            if (!this.currentEditableAlbum(album.identity)) {
              this.introductionsStatus.completed += 1
              continue
            }
            const sources = this.albumInfoSources
            result = sources
              ? await sources.lookup(album.identity)
              : await this.introductionProvider.lookup(album.identity)
          }
          catch (error) { result = { status: 'error', checkedAt: timestamp(), error: error.message } }
          if (!['matched', 'not-found', 'uncertain', 'error'].includes(result?.status)) result = { status: 'error', checkedAt: timestamp(), error: '专辑介绍来源返回无效状态' }
          const current = this.currentEditableAlbum(album.identity)
          const currentManual = current ? {
            hasDescription: Object.hasOwn(current._userInfo ?? {}, 'description'),
            description: current._userInfo?.description,
            descriptionSource: current._userInfo?.descriptionSource,
            hasSourceOverride: Object.hasOwn(current._userInfo ?? {}, 'sourceOverride'),
            sourceOverride: current._userInfo?.sourceOverride,
          } : undefined
          if (current && current._userInfo?.revision === album.revision && sameJson(currentManual, album.manual) &&
            (overwriteManual || !hasManualInformation(current))) {
            current.introduction = { status: result.status, checkedAt: result.checkedAt ?? timestamp(), ...(result.error ? { error: result.error } : {}), ...(result.candidateUrl ? { candidateUrl: result.candidateUrl } : {}) }
            const automaticSelection = result.automaticSelection && typeof result.automaticSelection.sourceId === 'string'
              ? structuredClone(result.automaticSelection)
              : undefined
            if (result.status === 'matched' && text(result.description) && (result.descriptionSource?.url || automaticSelection?.sourceId)) {
              if (overwriteManual) {
                const userInfo = { ...current._userInfo }
                delete userInfo.description
                delete userInfo.descriptionSource
                delete userInfo.sourceOverride
                current._userInfo = Object.keys(userInfo).length ? userInfo : undefined
              }
              current.description = result.description
              current.descriptionSource = {
                ...result.descriptionSource,
                kind: result.descriptionSource?.kind ?? 'online',
                ...(automaticSelection?.sourceId ? { sourceId: automaticSelection.sourceId } : {}),
                selection: 'auto',
              }
              if (automaticSelection) current.automaticSelection = automaticSelection
              else delete current.automaticSelection
              this.introductionsStatus.updated += 1
            } else if (result.status === 'error' || result.status === 'matched') {
              current.introduction.status = 'error'
              current.introduction.error ||= '来源未提供可用的专辑介绍'
              this.introductionsStatus.failed += 1
            } else this.introductionsStatus.notFound += 1
            await this.saveIndex()
          }
          this.introductionsStatus.completed += 1
          if (result.status === 'error') {
            consecutiveFailures += 1
            this.introductionsStatus.error = result.error
          } else consecutiveFailures = 0
          this.onChange()
          if (consecutiveFailures >= 3 && this.introductionsStatus.completed < selected.length) {
            this.introductionsStatus.error = `资料来源连续 3 次访问失败，已暂停剩余 ${selected.length - this.introductionsStatus.completed} 张，避免重复超时。${result.error ?? ''}`
            break
          }
        }
      } catch (error) { this.introductionsStatus.error = `更新未完成：${error.message}` }
      finally {
        this.introductionsStatus.running = false
        delete this.introductionsStatus.currentAlbum
        this.introductionsPromise = null
        this.onChange()
      }
      return this.snapshot()
    })()
    return this.introductionsPromise
  }

  async enrichAlbum(album) {
    if (!this.currentEditableAlbum(album)) return false
    const checkedAt = timestamp()
    try {
      let releaseId = album.online?.releaseId
      if (!releaseId) {
        const escape = (value) => value.replace(/[+\-&|!(){}\[\]^"~*?:\\/]/g, '\\$&')
        const found = await this.musicBrainz('release', { query: `release:"${escape(album.title)}" AND artist:"${escape(album.artist)}"`, limit: '5' })
        const candidates = (found.releases ?? []).filter((candidate) =>
          normalized(candidate.title) === normalized(album.title) &&
          normalized((candidate['artist-credit'] ?? []).map((credit) => credit.name ?? credit.artist?.name ?? '').join('')) === normalized(album.artist) &&
          Number(candidate['track-count']) === album.tracks.length &&
          (!album.year || !candidate.date || candidate.date.startsWith(String(album.year))) && Number(candidate.score ?? 0) >= 95)
        // Multiple pressings are not interchangeable for production credits.
        if (candidates.length !== 1) {
          const current = this.currentEditableAlbum(album)
          if (!current) return false
          current.online = { ...current.online, status: found.releases?.length ? 'uncertain' : 'not-found', checkedAt }
          return true
        }
        releaseId = candidates[0].id
      }
      if (!MBID.test(releaseId)) throw new Error('无效的 MusicBrainz Release ID')
      const release = await this.musicBrainz(`release/${releaseId}`, { inc: 'artist-credits+recordings+recording-level-rels+artist-rels+release-groups+genres' })
      const releaseGroupId = release['release-group']?.id ?? album.online?.releaseGroupId
      const group = releaseGroupId && MBID.test(releaseGroupId) ? await this.musicBrainz(`release-group/${releaseGroupId}`, { inc: 'genres+artist-rels+url-rels' }) : null
      const genres = [...(release.genres ?? []), ...(group?.genres ?? [])].sort((a, b) => (b.count ?? 0) - (a.count ?? 0)).map((genre) => text(genre.name))
      const producers = []
      const collect = (relations = [], trackTitle) => {
        for (const relation of relations) if (/producer/i.test(relation.type ?? '') && relation.artist?.name) {
          producers.push({ name: relation.artist.name, role: relation.type, source: 'MusicBrainz', trackTitle, url: `https://musicbrainz.org/artist/${relation.artist.id}` })
        }
      }
      collect(release.relations)
      collect(group?.relations)
      for (const medium of release.media ?? []) for (const track of medium.tracks ?? []) collect(track.recording?.relations, track.title ?? track.recording?.title)
      const online = { status: 'matched', releaseId, releaseGroupId, checkedAt, sourceUrl: `https://musicbrainz.org/release/${releaseId}` }
      let introduction
      if (!this.albumInfoSources) {
        try {
          introduction = await this.albumIntroduction(group)
          online.descriptionStatus = introduction ? 'available' : 'not-found'
        } catch (error) {
          online.descriptionStatus = 'error'
          online.descriptionError = error.message
        }
      }
      // Commit after all awaited requests, to the current record after any scan.
      const current = this.currentEditableAlbum(album)
      if (!current) return false
      current._onlineGenres = unique(genres)
      current.producers = uniqueProducers([...(current.producers ?? []).filter((person) => person.source !== 'MusicBrainz'), ...producers])
      current.online = online
      if (introduction && !hasManualInformation(current)) Object.assign(current, introduction)
      return true
    } catch (error) {
      const current = this.currentEditableAlbum(album)
      if (!current) return false
      current.online = { ...current.online, status: 'error', checkedAt, error: error.message }
      this.enrichStatus.error = error.message
      return true
    }
  }
}

function uniqueProducers(producers) {
  const seen = new Set()
  return producers.filter((producer) => {
    const key = `${producer.name}:${producer.role}:${producer.trackTitle ?? ''}:${producer.source}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
