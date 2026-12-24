import path from 'node:path'
import { promises as fs } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { Writable } from 'node:stream'
import { Client } from 'basic-ftp'
import { readAudioMetadata as parseFile, AUDIO_METADATA_VERSION } from './read-audio-metadata.mjs'
import { normalizeReplayGainTags } from './replaygain-tags.mjs'
import { splitMusicMetadataValues } from '../src/music-metadata-values.mjs'
import { renameWithRetry } from './platform.mjs'
import { checkedImage } from './track-artwork-overrides.mjs'

const AUDIO = new Set(['.mp3','.flac','.m4a','.aac','.alac','.wav','.aiff','.aif','.ogg','.opus','.dsf','.dff'])
const PLAYABLE = new Set(['.mp3','.flac','.m4a','.aac','.wav','.ogg','.opus'])
const CACHE_FILE = /^[a-f0-9]{64}\.(mp3|flac|m4a|aac|alac|wav|aiff|aif|ogg|opus|dsf|dff)$/
const CACHE_COVER = /^[a-f0-9]{64}\.(png|jpg|webp)$/
const CACHE_LIMIT = 4_000_000_000
const COVER_LIMIT = 8*1024*1024, SCAN_COVER_BYTES = 64*1024*1024, SCAN_COVER_COUNT = 128
const COVER_NAME = /^(cover|folder|front)\.(jpe?g|png|webp)$/i
const DOWNLOAD_LIMIT = 2, WAIT_LIMIT = 8
const hash = (...values) => createHash('sha256').update(values.join('\0')).digest('hex')
class LibraryError extends Error {}
class StorageError extends LibraryError {
  constructor(message) { super(message); this.status = 500 }
}
const coverWriteFailed = () => { throw new StorageError('FTP 封面缓存更新失败，请检查磁盘空间和写入权限。') }
const bad = (message, status=400) => Object.assign(new LibraryError(message), { status })
// FTP replies and filesystem errors may contain credentials or private paths.
const safeError = (error, message, status=502) => error instanceof LibraryError ? error : bad(message, status)
const changedTrack = () => bad('FTP 歌曲已变化，请重新扫描曲库。',409)
const cancelled = () => bad('此 FTP 播放请求已取消。',409)
const incomplete = () => bad('FTP 目录列表不完整，未替换已有索引。请检查目录权限后重新扫描。',502)
const text = (value, name, max=1024) => {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw bad(`${name} 无效`)
  return value
}
export function ftpConfig(value, previous = {}) {
  if (!value || typeof value !== 'object') throw bad('FTP 连接配置无效')
  const host = text(value.host, '服务器', 253).trim()
  if (!host || /[\s/\\@?#]/.test(host) || host.includes('://')) throw bad('服务器请填写主机名或 IP，端口和目录分别填写。')
  const port = value.port ?? 21
  if (!Number.isInteger(port) || port<1 || port>65535) throw bad('FTP 端口必须为 1–65535')
  const user = text(value.user ?? 'anonymous','用户名',256) || 'anonymous'
  const secure = value.secure ?? false
  if (![false,true,'implicit'].includes(secure)) throw bad('无效的 FTP 加密方式')
  const rawRoot = text(value.root ?? '/','音乐目录')
  if (!rawRoot.startsWith('/') || rawRoot.includes('\\') || rawRoot.split('/').includes('..')) throw bad('音乐目录须为绝对路径，且不能包含 ..')
  const root = path.posix.normalize(rawRoot)
  const password = value.password === undefined ? (previous.host === host && previous.port === port && previous.user === user ? previous.password : '') : text(value.password, '密码',1024)
  return { host, port, user, password: password ?? '', secure, root }
}

async function writeAtomic(file, bytes) {
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary,bytes,{ mode:0o600,flag:'wx' })
    await renameWithRetry(temporary,file)
  } finally { await fs.rm(temporary,{ force:true }).catch(() => {}) }
}

const clean = value => typeof value === 'string' && value.trim() ? value.trim().slice(0,8192) : undefined
const values = input => [...new Set([].concat(input ?? []).map(clean).filter(Boolean))]
const modified = file => file.modifiedAt?.toISOString() ?? file.rawModifiedAt ?? ''
const validName = name => typeof name === 'string' && name && !['.','..'].includes(name) && !/[\u0000-\u001f\u007f/\\]/.test(name)
const sameStamp = (track,file) => track._size === file.size && track._modified === modified(file)
const sameFile = (track,file) => sameStamp(track,file) && (track._unique ?? null) === (file.uniqueID ?? null)
const coverMime = { '.jpg':'image/jpeg', '.png':'image/png', '.webp':'image/webp' }
const validCover = cover => typeof cover?.file === 'string' && CACHE_COVER.test(cover.file) && cover.mime === coverMime[path.extname(cover.file)]
const folderCover = album => validCover(album?._cover) && /^[a-f0-9]{64}$/.test(album._cover.stamp) ? album._cover : undefined

function coverCandidate(entry) {
  const { name,size,uniqueID } = entry
  if (!entry.isFile || entry.isDirectory || entry.isSymbolicLink || entry.link || !validName(name) ||
      !Number.isSafeInteger(size) || size < 12 || size > COVER_LIMIT) return
  const match = COVER_NAME.exec(name.toLowerCase())
  if (!match || (entry.modifiedAt != null && (!(entry.modifiedAt instanceof Date) || !Number.isFinite(entry.modifiedAt.getTime())))) return
  const date = modified(entry)
  if (typeof date !== 'string' || !date.trim() || (uniqueID != null && typeof uniqueID !== 'string')) return
  const rank = ['cover','folder','front'].indexOf(match[1])*4 + ['jpg','jpeg','png','webp'].indexOf(match[2])
  const extension = match[2] === 'jpeg' ? '.jpg' : `.${match[2]}`
  return { name,size,rank,mime:coverMime[extension],stamp:hash(name,size,date,uniqueID ?? '') }
}

// The original directory listing selects the exact path. A second listing only
// after a transfer guards against replacement during the scan, not on display.
async function readFolderCover(client,directory,candidate) {
  const { name,size,mime,stamp } = candidate
  const data = Buffer.allocUnsafe(size)
  let used = 0
  const stream = new Writable({ write(chunk,encoding,done) {
    if (chunk.length > size-used) return done(incomplete())
    used += chunk.copy(data,used)
    done()
  } })
  await client.downloadTo(stream,path.posix.join(directory,name))
  if (used !== size) throw incomplete()
  const { extension } = checkedImage(data.subarray(0,16),mime)
  const matches = (await client.list(directory)).filter(entry => entry.name === name)
  if (matches.length !== 1 || coverCandidate(matches[0])?.stamp !== stamp) throw incomplete()
  return { data,cover:{ file:createHash('sha256').update(data).digest('hex')+extension,mime,stamp } }
}

function metadataFields({ common = {}, format = {}, native = {} }) {
  const tags = Object.values(native).flat()
  const credits = (pattern, fallback) => {
    const raw = values(tags.filter(tag => pattern.test(tag.id)).flatMap(tag => tag.value))
    return raw.length ? raw : values(fallback)
  }
  const performers = credits(/^(?:ARTIST|TPE1|©ART)$/i,common.artists?.length ? common.artists : common.artist)
  const albumCredits = credits(/^(?:ALBUMARTIST|ALBUM ARTIST|TPE2|aART)$/i,common.albumartist)
  const artist = performers.join(' / ') || albumCredits.join(' / ') || undefined
  const year = [common.year,common.date,common.originalyear,common.originaldate]
    .map(value => Number(/^(\d{4})(?:-|$)/.exec(String(value))?.[1])).find(value => value > 0)
  const track = {
    title:clean(common.title), artist, artists:splitMusicMetadataValues('ARTIST',performers.length ? performers : albumCredits),
    year,
    rawGenres:splitMusicMetadataValues('GENRE',values(common.genre)), codec:clean(format.codec),
    replayGain:normalizeReplayGainTags(common), lossless:typeof format.lossless === 'boolean' ? format.lossless : undefined,
  }
  for (const [key,value] of Object.entries({ trackNumber:common.track?.no, discNumber:common.disk?.no, duration:format.duration,
    sampleRate:format.sampleRate, bitsPerSample:format.bitsPerSample, bitrate:format.bitrate, numberOfChannels:format.numberOfChannels })) {
    if (Number.isFinite(value) && value > 0) track[key] = value
  }
  return { version:AUDIO_METADATA_VERSION, album:clean(common.album), albumArtist:albumCredits.join(' / '),
    albumArtists:splitMusicMetadataValues('ALBUMARTIST',albumCredits),
    track:Object.fromEntries(Object.entries(track).filter(([,value]) => value !== undefined)) }
}

function makeTrack(root, albumId, id, remote, position, fingerprint, metadata) {
  const relativePath = path.posix.relative(root,remote)
  const extension = path.posix.extname(remote).toLowerCase()
  const artist = path.posix.basename(path.posix.dirname(path.posix.dirname(relativePath)))
  const fallback = artist && artist !== '.' ? artist : '未知艺术家'
  const fields = metadata?.track
  return { title:path.posix.parse(remote).name, artist:fallback, trackNumber:position, duration:0, ...fields, id, albumId,
    format:extension.slice(1).toUpperCase(), browserPlayable:PLAYABLE.has(extension), audioUrl:`/api/ftp/audio/${id}`,
    relativePath, _remote:remote, ...fingerprint, _metadata:metadata,
    artists:fields?.artists?.length ? fields.artists : splitMusicMetadataValues('ARTIST',fields?.artist || fallback),
    rawGenres:fields?.rawGenres ?? [] }
}

function makeAlbum(id, folder, tracks, externalCover) {
  const single = folder === '/'
  const tagged = tracks.map(track => track._metadata).filter(Boolean)
  const credit = !single && tagged.find(item => item.albumArtist)
  const artistTrack = tracks.find(track => track._metadata?.track.artist) ?? tracks[0]
  const artist = credit?.albumArtist || artistTrack.artist
  const artists = credit ? (credit.albumArtists?.length ? credit.albumArtists : splitMusicMetadataValues('ALBUMARTIST',artist)) : artistTrack.artists
  return { id, folder, tracks, _singleFile:single,
    title:single ? tracks[0].title : tagged.find(item => item.album)?.album || path.posix.basename(folder),
    artist, artists, year:tracks.find(track => track.year)?.year,
    discCount:tracks.reduce((count,track) => Math.max(count,track.discNumber ?? 1),1),
    genreId:'unclassified', rawGenres:[...new Set(tracks.flatMap(track => track.rawGenres))],
    _cover:externalCover ?? tagged.find(item => validCover(item.cover))?.cover, producers:[], offline:false }
}

function publicTrack(track) {
  const { id, albumId, title, artist, artists, year, rawGenres, trackNumber, discNumber, duration, format, codec,
    bitsPerSample, sampleRate, bitrate, numberOfChannels, lossless, replayGain, browserPlayable, audioUrl, relativePath } = track
  return Object.freeze({ id, albumId, title, artist, sourceKind:'ftp', artists:Object.freeze([...(artists ?? [])]), year,
    rawGenres:Object.freeze([...(rawGenres ?? [])]), trackNumber, discNumber, duration, format, codec,
    bitsPerSample, sampleRate, bitrate, numberOfChannels, lossless, replayGain:replayGain && Object.freeze({ ...replayGain }),
    browserPlayable, audioUrl, relativePath })
}

export class FtpLibrary {
  constructor({ dataDir, createClient = (...args) => new Client(...args), parseFile: readTags = parseFile }) {
    this.dataDir = path.resolve(dataDir, 'ftp-library')
    this.cacheDir = path.join(this.dataDir, 'audio-cache')
    this.createClient = createClient; this.parseFile = readTags
    this.config = null; this.clients = new Set(); this.reads = new Map(); this.downloads = 0
    this.waiting = new Set(); this.activeReads = 0
    this.albumViews = new WeakMap()
    this.trackFiles = new WeakMap()
    this.catalogRevision = 0
    this.installIndex([])
    this.scanStatus = { running: false }; this.connected = false
    this.reservedBytes = 0
    this.indexWrites = Promise.resolve()
  }
  async init() {
    await fs.mkdir(this.dataDir, { recursive: true })
    try {
      this.config = ftpConfig(JSON.parse(await fs.readFile(path.join(this.dataDir,'connection.json'),'utf8')))
      this.installIndex(await this.loadIndex(this.config))
    } catch (error) {
      if (error.code !== 'ENOENT') this.scanStatus.error = 'FTP 配置或索引读取失败，请检查配置并重新扫描。'
    }
    return this
  }
  async loadIndex(config) {
    const source = this.sourceKey(config)
    const index = JSON.parse(await fs.readFile(path.join(this.dataDir,'index.json'),'utf8'))
    if (index.source !== source) return []
    // A missing or temporarily inaccessible cover cache must not hide the library.
    const cached = await fs.lstat(this.cacheDir).then(stat => stat.isDirectory() ? fs.readdir(this.cacheDir,{ withFileTypes:true }) : []).catch(() => [])
    const covers = new Set(cached.filter(entry => entry.isFile() && CACHE_COVER.test(entry.name)).map(entry => entry.name))
    // Rebuild the public fields from the original index as well as newer tag records.
    return index.albums.map(album => {
      const tracks = album.tracks.map((track,i) => {
        const { id, _remote, _size, _modified, _unique, _nonce, _metadata } = track
        const relative = path.posix.relative(config.root,_remote)
        if (path.posix.join(config.root,relative) !== _remote || !relative.split('/').every(validName) || !AUDIO.has(path.posix.extname(_remote).toLowerCase()) ||
          id !== `ftp-${hash(source,_remote).slice(0,40)}`) throw incomplete()
        if (_metadata?.cover && (!validCover(_metadata.cover) || !covers.has(_metadata.cover.file))) {
          delete _metadata.cover; _metadata.needsCover = true
        }
        return makeTrack(config.root,album.id,id,_remote,i+1,{ _size,_modified,_unique,_nonce },_metadata)
      })
      const folder = path.posix.relative(config.root,path.posix.dirname(tracks[0]._remote)) || '/'
      const directory = folder === '/' ? config.root : path.posix.join(config.root,folder)
      const single = folder === '/' ? path.posix.basename(tracks[0]._remote) : ''
      if (album.id !== `ftp-album-${hash(source,directory,single).slice(0,32)}`) throw incomplete()
      const external = folder !== '/' ? folderCover(album) : undefined
      return makeAlbum(album.id,folder,tracks,external && covers.has(external.file) ? external : undefined)
    })
  }
  installIndex(albums) {
    this.index = albums
    this.tracks = new Map(); this.albums = new Map()
    for (const album of albums) {
      this.albums.set(album.id,album)
      for (const track of album.tracks) this.tracks.set(track.id,track)
    }
    this.view = undefined
    this.catalogRevision++
  }
  sourceKey(config = this.config) { return config ? hash(config.host,String(config.port),config.user,config.root,String(config.secure)) : '' }
  status() {
    const { password, ...config } = this.config ?? {}
    return { configured: !!this.config, connected: this.connected, config, passwordSet: !!password, scan: { ...this.scanStatus },
      ...(this.metadataWarning ? { metadataWarning:this.metadataWarning } : {}), albums: this.index.length, tracks: this.tracks.size }
  }
  async client(config = this.config,job) {
    if (!config) throw bad('FTP 尚未配置',503)
    const client = this.createClient(20_000, { maxListingBytes: 8*1024*1024, allowSeparateTransferHost: false })
    this.clients.add(client)
    if (job) job.client = client
    try { await client.access(config); return client }
    catch (error) { this.release(client); throw bad(`FTP 连接失败（${/^\d{3}$/.test(error?.code) ? error.code : '网络或证书错误'}）。`,502) }
  }
  release(client) { if (this.clients.delete(client)) client.close() }
  async test(value) {
    const config = ftpConfig(value,this.config ?? {})
    const client = await this.client(config)
    try { await client.cd(config.root); await client.list(); return { connected: true } }
    catch { throw bad('FTP 音乐目录不可用，请检查路径或读取权限。',502) }
    finally { this.release(client) }
  }
  async exclusive(change) {
    if (this.changing || this.scanTask || this.activeReads) throw bad('FTP 正在扫描、读取或修改连接，请稍后重试。',409)
    this.changing = true
    try { await this.indexWrites.catch(() => {}); await change() }
    catch (error) { throw safeError(error,'FTP 本地配置或缓存更新失败，请检查写入权限。',500) }
    finally { this.changing = false }
  }
  async configure(value) {
    const config = ftpConfig(value,this.config ?? {})
    await this.exclusive(async () => {
      await this.test(config)
      const changed = this.sourceKey(config) !== this.sourceKey()
      const albums = changed ? await this.loadIndex(config).catch(() => []) : this.index
      await writeAtomic(path.join(this.dataDir,'connection.json'),JSON.stringify(config))
      this.config = config; this.connected = true
      if (changed) { this.installIndex(albums); this.metadataWarning = undefined }
    })
    void this.scan().catch(() => {})
    return this.status()
  }
  async disconnect() {
    await this.exclusive(async () => {
      await fs.rm(path.join(this.dataDir,'connection.json'),{ force: true })
      this.config = null; this.installIndex([]); this.connected = false; this.scanStatus = { running: false }; this.metadataWarning = undefined
      await fs.rm(path.join(this.dataDir,'index.json'),{ force: true })
    })
    return this.status()
  }
  async scan() {
    if (this.scanTask) return this.scanTask
    if (this.changing) throw bad('FTP 正在更新，请稍后重试。',409)
    if (!this.config) throw bad('FTP 尚未配置',503)
    const { root } = this.config, source = this.sourceKey()
    this.scanStatus = { running: true, directories: 0, tracks: 0 }
    this.scanTask = (async () => {
      const client = await this.client()
      const queue = [{ directory:root, depth:0 }], groups = []
      let total = 0
      try {
        for (const { directory, depth } of queue) {
          this.scanStatus.directories++
          const list = await client.list(directory)
          if (!Array.isArray(list)) throw incomplete()
          const files = [], names = new Set(), pictures = new Map()
          for (const entry of list) {
            if (validName(entry.name) && COVER_NAME.test(entry.name)) {
              // Duplicate/ambiguous picture entries must not poison a music listing.
              if (directory !== root) pictures.set(entry.name,pictures.has(entry.name) ? undefined : coverCandidate(entry))
              if (!entry.isDirectory) continue
            }
            // Skip symlinks and unsafe names; every path stays under the selected remote directory.
            if (entry.isSymbolicLink || entry.link || !validName(entry.name)) continue
            if (names.has(entry.name)) throw incomplete()
            names.add(entry.name)
            const remotePath = path.posix.join(directory,entry.name)
            if (entry.isDirectory) {
              if (queue.length >= 5000 || depth >= 20) throw bad('FTP 目录数量或深度超过扫描上限。')
              queue.push({ directory:remotePath,depth:depth+1 })
            } else if (AUDIO.has(path.posix.extname(entry.name).toLowerCase())) {
              if (!entry.isFile || !Number.isSafeInteger(entry.size) || entry.size < 0) throw incomplete()
              if (++total > 50000) throw bad('FTP 歌曲超过 50,000 首扫描上限。')
              const file = { name:entry.name, remotePath, id:`ftp-${hash(source,remotePath).slice(0,40)}`,
                size:entry.size, rawModifiedAt:modified(entry), uniqueID:entry.uniqueID }
              if (directory === root) groups.push({ directory,files:[file] })
              else files.push(file)
            }
          }
          if (files.length) {
            const candidate = [...pictures.values()].filter(Boolean).sort((a,b) => a.rank-b.rank || a.name.localeCompare(b.name))[0]
            groups.push({ directory,candidate,files:files.sort((a,b) => a.name.localeCompare(b.name,'zh-Hans-CN',{numeric:true})) })
          }
          this.scanStatus.tracks = total
        }
        if (!total && this.tracks.size) throw incomplete()
        for (const group of groups) group.id = `ftp-album-${hash(source,group.directory,group.directory === root ? group.files[0].name : '').slice(0,32)}`
        // Finish the required listings first. Even a broken optional transfer
        // that closes the FTP connection cannot truncate the music catalog.
        await this.scanFolderCovers(client,groups)
        // Merge against the latest committed metadata, not a copy from scan start.
        await this.saveIndex(() => {
          const albums = groups.map(({ id,directory,files,cover }) => {
            const previous = this.albums.get(id)
            const tracks = files.map((file,i) => {
              const old = this.track(file.id)
              const reusable = old && file.rawModifiedAt && sameFile(old,file)
              if (reusable && previous?.tracks[i] === old) return old
              // LIST without a timestamp cannot distinguish equal-size replacements.
              // null means this scan saw no UID. A missing field identifies a
              // legacy record whose server may in fact support MLSD unique.
              const fingerprint = { _size:file.size, _modified:file.rawModifiedAt, _unique:file.uniqueID ?? null,
                _nonce:reusable ? old._nonce : !file.rawModifiedAt || (old?._unique && !file.uniqueID) ? randomUUID() : undefined }
              return makeTrack(root,id,file.id,file.remotePath,i+1,fingerprint,reusable ? old._metadata : undefined)
            })
            if (previous?.tracks.length === tracks.length && folderCover(previous) === cover && tracks.every((track,i) => previous.tracks[i] === track)) return previous
            return makeAlbum(id,path.posix.relative(root,directory) || '/',tracks,cover)
          })
          if (albums.length === this.index.length && albums.every((album,i) => album === this.index[i])) return null
          return albums
        })
        this.connected = true
        this.scanStatus = { ...this.scanStatus, running: false }
        return this.status()
      } finally { this.release(client) }
    })().catch((error) => {
      const failure = safeError(error,'FTP 扫描失败，请检查连接和目录读取权限。')
      this.connected = false; this.scanStatus = { ...this.scanStatus, running:false,error:failure.message }
      throw failure
    })
      .finally(() => { this.scanTask = undefined; if (!this.activeReads) this.cacheUsage = undefined })
    return this.scanTask
  }
  async scanFolderCovers(client,groups) {
    let budget = SCAN_COVER_BYTES, attempts = SCAN_COVER_COUNT, ready
    for (const group of groups) {
      const { id,directory,candidate } = group
      if (!candidate) continue
      const previous = folderCover(this.albums.get(id))
      let release, written = false
      try {
        ready ??= this.prepareCache()
        await ready
        if (previous?.stamp === candidate.stamp && await this.cachedFile(previous.file,candidate.size)) {
          group.cover = previous
          continue
        }
        if (!this.closed && !client.closed && attempts && candidate.size <= budget)
          release = await this.reserveCache(candidate.size)
        if (!release) {
          this.scanStatus.coverDeferred = (this.scanStatus.coverDeferred ?? 0)+1
          continue
        }
        // Charge failed and malformed transfers too; never retry in this scan.
        budget -= candidate.size; attempts--
        const { data,cover } = await readFolderCover(client,directory,candidate)
        if (!await this.cachedFile(cover.file,data.length)) {
          await writeAtomic(path.join(this.cacheDir,cover.file),data)
          written = true
        }
        group.cover = cover
      } catch {
        this.scanStatus.coverErrors = (this.scanStatus.coverErrors ?? 0)+1
      } finally { release?.(written) }
    }
  }
  albumSnapshot(id) {
    const album = this.albums.get(id)
    if (!album) return null
    if (this.albumViews.has(album)) return this.albumViews.get(album)
    const { title, artist, artists, year, discCount, rawGenres, folder, tracks, _cover } = album
    const view = Object.freeze({ id, title, artist, sourceKind:'ftp', artists:Object.freeze([...(artists ?? [])]), year,
      discCount, genreId:'unclassified', rawGenres:Object.freeze([...(rawGenres ?? [])]), folder,
      ...(validCover(_cover) ? { coverUrl:`/api/ftp/artwork/${id}?v=${_cover.file}` } : {}),
      tracks:Object.freeze(tracks.map(publicTrack)), producers:Object.freeze([]), offline:false })
    this.albumViews.set(album,view)
    return view
  }
  snapshot() {
    return this.view ??= Object.freeze(this.index.map(album => this.albumSnapshot(album.id)))
  }
  // One serialized transaction for scan, cache clearing and playback enrichment.
  // Only publish the new identity/maps after the atomic replacement succeeds.
  saveIndex(update = () => this.index) {
    const write = this.indexWrites.catch(() => {}).then(async () => {
      const albums = update()
      if (!albums) return
      try { await writeAtomic(path.join(this.dataDir,'index.json'),JSON.stringify({source:this.sourceKey(),albums})) }
      catch { throw new StorageError('FTP 索引保存失败，请检查磁盘空间和写入权限。') }
      this.installIndex(albums)
    })
    this.indexWrites = write
    return write
  }
  artworkFile(id) {
    const cover = this.albums.get(id)?._cover
    return this.config && validCover(cover) ? { path:path.join(this.cacheDir,cover.file),allowedRoot:this.cacheDir,mime:cover.mime,embedded:true } : null
  }
  currentTrack(job) {
    this.prune(job)
    if (!job.users.size) throw cancelled()
    const { id,file } = job
    if (this.trackFile(id)?.path !== file.path) throw changedTrack()
    return this.track(id)
  }
  async readMetadata(job) {
    const { id,file } = job
    const previous = this.currentTrack(job)._metadata
    if (!job.refreshTags && previous?.version === AUDIO_METADATA_VERSION && previous.track?.rawGenres && !previous.needsCover) return
    let metadata
    try { metadata = await this.parseFile(file.path,{duration:true}) } catch {
      if (!job.refreshTags) return
      metadata = {}
    }
    this.currentTrack(job)
    const parsed = metadataFields(metadata)
    const pictures = metadata.common?.picture
    const picture = pictures?.find(image => /front/i.test(image.type ?? '')) ?? pictures?.[0]
    const mime = picture?.format === 'image/jpg' ? 'image/jpeg' : picture?.format
    const extension = Object.keys(coverMime).find(key => coverMime[key] === mime)
    if (extension && picture.data?.length && picture.data.length < 30*1024*1024) {
      const name = createHash('sha256').update(picture.data).digest('hex')+extension
      const target = path.join(this.cacheDir,name)
      if (await this.cachedFile(name,picture.data.length).catch(coverWriteFailed)) parsed.cover = { file:name,mime }
      else {
        const release = await this.reserveCache(picture.data.length).catch(coverWriteFailed)
        if (!release) parsed.needsCover = true
        else try {
          this.currentTrack(job)
          await writeAtomic(target,picture.data).catch(coverWriteFailed)
          parsed.cover = { file:name,mime }
        } finally { release(!!parsed.cover) }
      }
    }
    await this.saveIndex(() => {
      const current = this.currentTrack(job)
      const { albumId, _remote, _size, _modified, _unique, _nonce } = current
      const album = this.albums.get(albumId), tracks = album.tracks.slice(), i = tracks.indexOf(current)
      tracks[i] = makeTrack(this.config.root,albumId,id,_remote,i+1,{ _size,_modified,_unique,_nonce },parsed)
      const albums = this.index.slice()
      albums[albums.indexOf(album)] = makeAlbum(albumId,album.folder,tracks,folderCover(album))
      return albums
    })
    this.metadataWarning = undefined
  }
  track(id) { return this.config && this.tracks.get(id) }
  trackFile(id) {
    const track = this.track(id)
    if (!track) return null
    if (this.trackFiles.has(track)) return this.trackFiles.get(track)
    const key = [this.sourceKey(),track._remote,String(track._size),track._modified]
    if (track._unique) key.push(track._unique)
    if (track._nonce) key.push(track._nonce)
    const filename = `${hash(...key)}${path.posix.extname(track._remote).toLowerCase()}`
    const file = Object.freeze({ path:path.join(this.cacheDir,filename),allowedRoot:this.cacheDir })
    this.trackFiles.set(track,file)
    return file
  }
  // A consumer may go stale without invalidating another consumer of the same
  // bytes (for example a queue preload followed by an explicit play).
  prune(job) {
    for (const user of job.users) if (this.closed || user.signal?.aborted || !user.isCurrent()) user.abort()
  }
  async ensure(id,{ signal,isCurrent = () => true } = {}) {
    if (this.closed || signal?.aborted || !isCurrent()) throw cancelled()
    if (this.changing) throw bad('FTP 正在更新，请稍后重试。',409)
    const track = this.track(id), file = this.trackFile(id)
    if (!track || !file) throw bad('FTP 索引中没有此歌曲',404)
    if (!Number.isSafeInteger(track._size) || track._size < 0 || track._size > 1_000_000_000) throw bad('FTP 单曲大小无效或超过 1 GB 读取上限。',413)
    // A path is versioned; the public track ID intentionally survives replacement.
    const existing = this.reads.get(file.path)
    const job = existing ?? { id,file,users:new Set() }
    const user = { ...Promise.withResolvers(),signal,isCurrent }
    user.abort = () => {
      if (!job.users.delete(user)) return
      signal?.removeEventListener('abort',user.abort)
      user.reject(cancelled())
      if (job.users.size) return
      this.reads.delete(file.path)
      if (this.waiting.delete(job)) job.slot.reject(cancelled())
      if (job.client) this.release(job.client)
    }
    job.users.add(user)
    signal?.addEventListener('abort',user.abort,{ once:true })
    // Attach first so that a newer request for the same file inherits its transfer.
    for (const pending of this.reads.values()) this.prune(pending)
    if (!existing) {
      this.reads.set(file.path,job)
      this.activeReads++
      void this.readJob(job,track)
    }
    return user.promise
  }
  async readJob(job,track) {
    const { file } = job
    let failure
    try {
      await this.prepareCache()
      const hit = await this.cachedFile(path.basename(file.path),track._size)
      this.currentTrack(job)
      if (!hit) await this.download(track,job)
      // The complete audio file is usable even if optional tag/cover persistence
      // failed. Never turn an expired identity or cancelled request into success.
      try { await this.readMetadata(job) } catch (error) {
        if (!(error instanceof StorageError)) throw error
        this.currentTrack(job)
        this.metadataWarning = error.message
      }
      this.currentTrack(job)
    } catch (error) { failure = safeError(error,'FTP 缓存读取失败，请检查本地磁盘空间和权限。',500) }
    finally {
      this.activeReads--
      if (!this.activeReads && !this.scanTask) this.cacheUsage = undefined
      if (this.reads.get(file.path) === job) this.reads.delete(file.path)
      for (const user of job.users) {
        user.signal?.removeEventListener('abort',user.abort)
        if (failure) user.reject(failure)
        else user.resolve(file)
      }
    }
  }
  async download(track,job) {
    if (this.downloads < DOWNLOAD_LIMIT) this.downloads++
    else {
      if (this.waiting.size >= WAIT_LIMIT) throw bad('FTP 等候队列已满，请稍后重试。',429)
      job.slot = Promise.withResolvers()
      this.waiting.add(job)
      await job.slot.promise
    }
    const { file } = job
    const partial = `${file.path}.${randomUUID()}.partial`
    let release, written = false
    try {
      this.currentTrack(job)
      release = await this.reserveCache(track._size)
      if (!release) throw bad('FTP 缓存已达 4 GB 上限，请在设置中清理缓存后重试。',413)
      const capacity = await fs.statfs(this.cacheDir)
      if (capacity.bavail*capacity.bsize < track._size+100_000_000) throw bad('本机空间不足，无法缓存 FTP 歌曲。')
      this.currentTrack(job)
      const client = await this.client(this.config,job)
      let target
      try {
        this.currentTrack(job)
        if (await client.size(track._remote) !== track._size) throw changedTrack()
        this.currentTrack(job)
        const listing = async () => {
          const entries = await client.list(path.posix.dirname(track._remote))
          const matches = entries.filter(entry => entry.name === path.posix.basename(track._remote))
          if (matches.length !== 1 || !matches[0].isFile || matches[0].isSymbolicLink) throw changedTrack()
          return matches[0]
        }
        let expected = track
        if (track._unique === undefined && track._modified) {
          const before = await listing()
          if (!sameStamp(track,before)) throw changedTrack()
          this.currentTrack(job)
          expected = { ...track,_unique:before.uniqueID }
          job.refreshTags = !!before.uniqueID
        }
        target = await fs.open(partial,'wx',0o600)
        this.currentTrack(job)
        let bytes = 0
        const stream = new Writable({ write(chunk,encoding,callback) {
          bytes += chunk.length
          if (bytes > track._size || bytes > 1_000_000_000) return callback(bad('FTP 下载大小与索引不一致。'))
          void (async () => {
            let offset = 0
            while (offset < chunk.length) {
              const { bytesWritten } = await target.write(chunk,offset,chunk.length-offset)
              if (!bytesWritten) throw bad('FTP 缓存写入失败。',502)
              offset += bytesWritten
            }
          })().then(() => callback(),callback)
        } })
        await client.downloadTo(stream,track._remote)
        if (bytes !== track._size) throw bad('FTP 歌曲读取不完整。',502)
        await target.close(); target = undefined
        this.currentTrack(job)
        // SIZE alone does not detect same-name, same-size replacements. Only a
        // cache miss verifies the listing again, never browsing or a cache hit.
        if (!sameFile(expected,await listing())) throw changedTrack()
        this.currentTrack(job)
        await renameWithRetry(partial,file.path)
        written = true
        this.currentTrack(job)
        this.connected = true
      } catch (error) {
        if (job.users.size && this.trackFile(track.id)?.path === file.path) this.connected = false
        throw safeError(error,'FTP 歌曲读取失败，请检查连接、读取权限或证书。')
      } finally { this.release(client); await target?.close() }
    } finally {
      release?.(written)
      await fs.rm(partial,{ force:true }).catch(() => {})
      const next = this.waiting.values().next().value
      if (next) { this.waiting.delete(next); next.slot.resolve() }
      else this.downloads--
    }
  }
  async prepareCache() {
    const stat = await fs.lstat(this.cacheDir).catch(async error => {
      if (error.code !== 'ENOENT') throw error
      await fs.mkdir(this.cacheDir,{ recursive:true })
      return fs.lstat(this.cacheDir)
    })
    if (!stat.isDirectory()) throw new StorageError('FTP 缓存目录无效。')
  }
  async cachedFile(name,size) {
    const stat = await fs.lstat(path.join(this.cacheDir,name)).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (stat && !stat.isFile()) throw new StorageError('FTP 缓存文件无效。')
    return stat?.size === size
  }
  // One usage measurement per overlapping scan/playback batch. Pending writes
  // reserve capacity synchronously against the same meter until publication.
  async reserveCache(size) {
    const meter = await (this.cacheUsage ??= this.cacheBytes().then(bytes => ({ bytes })))
    if (meter.bytes+this.reservedBytes+size > CACHE_LIMIT) return null
    this.reservedBytes += size
    return written => {
      this.reservedBytes -= size
      if (written) meter.bytes += size
    }
  }
  async cacheBytes() {
    const names = await fs.readdir(this.cacheDir).catch((error) => { if (error.code === 'ENOENT') return []; throw error })
    let size = 0
    for (const name of names) if (CACHE_FILE.test(name)||CACHE_COVER.test(name)) size += (await fs.lstat(path.join(this.cacheDir,name))).size
    return size
  }
  async clearCache() {
    await this.exclusive(async () => {
      await this.prepareCache()
      const names = await fs.readdir(this.cacheDir)
      if (this.index.some(album => album._cover)) await this.saveIndex(() => this.index.map(album => {
        if (!album._cover) return album
        const tracks = album.tracks.map(track => {
          if (!track._metadata?.cover) return track
          const { cover,...fields } = track._metadata
          return { ...track,_metadata:{ ...fields,needsCover:true } }
        })
        return makeAlbum(album.id,album.folder,tracks)
      }))
      for (const name of names) if (CACHE_FILE.test(name) || CACHE_COVER.test(name)) await fs.rm(path.join(this.cacheDir,name),{ force:true })
    })
    return this.status()
  }
  close() {
    this.closed = true
    for (const job of this.reads.values()) this.prune(job)
    for (const client of this.clients) this.release(client)
  }
}
