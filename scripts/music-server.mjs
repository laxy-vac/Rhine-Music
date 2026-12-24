import http from 'node:http'
import { LibraryCatalog } from './library-catalog.mjs'
import { boundedSource, networkTimeout } from './music-source-file.mjs'
import { encodeBrowse } from '../src/music-browse-wire.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promises as fs, createReadStream } from 'node:fs'
import { MusicLibraryStore, safeRootList } from './music-library.mjs'
import { canonicalPath, isWindows } from './platform.mjs'
import { OnlineLibrary, streamRemote } from './online-sources.mjs'
import { SonyWalkman, sonySettings } from './sony-walkman.mjs'
import { FtpLibrary } from './ftp-library.mjs'
import { NativeOutput } from './native-output.mjs'
import { InterfaceAudio } from './interface-audio.mjs'
import { LyricsLibrary } from './lyrics-library.mjs'
import { MusicMetadataEditor } from './music-metadata-editor.mjs'
import { sourcePreviewPaths } from './source-preview-paths.mjs'

// Canonical form so the launcher's health probe matches regardless of drive-letter case or junctions.
const PROJECT_DIR = canonicalPath(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'))
const SOURCE_PREVIEW = sourcePreviewPaths(PROJECT_DIR)
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' }
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
const validMusicBrainzEmail = value => typeof value === 'string' && value.trim().length <= 320 && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(value.trim())
const NATIVE_SETTINGS_BODY_MAX = 1024 * 1024

// Online shelf API (see online-sources.mjs). Remote addresses never reach the browser: audio and covers are proxied.
async function onlineApi(online, request, response, route, url) {
  const get = request.method === 'GET' || request.method === 'HEAD'
  const post = request.method === 'POST'
  const text = (value, name) => {
    if (typeof value !== 'string' || !value || value.length > 300) throw Object.assign(new Error(`${name} 必须是字符串`), { status: 400 })
    return value
  }
  if (route === '/api/online/library' && get) return json(response, 200, await online.snapshot())
  if (route === '/api/online/sources' && get) return json(response, 200, await online.sources())
  if (route === '/api/online/subsonic' && post) return json(response, 200, await online.configureSubsonic(await bodyJson(request)))
  if (route === '/api/online/subsonic/test' && post) return json(response, 200, await online.testSubsonic(await bodyJson(request)))
  if (route === '/api/online/search' && get) {
    const aborter = new AbortController()
    response.once('close', () => aborter.abort())
    const page = Number(url.searchParams.get('page') ?? 1)
    const result = await online.search(url.searchParams.get('source') || 'internetarchive', url.searchParams.get('q') ?? '', { page, collection: url.searchParams.get('collection') || undefined, signal: aborter.signal })
    return json(response, 200, result)
  }
  if (route === '/api/online/albums' && post) {
    const value = await bodyJson(request)
    return json(response, 200, await online.add(text(value.source, 'source'), text(value.ref, 'ref')))
  }
  if (route === '/api/online/albums/remove' && post) return json(response, 200, await online.remove(text((await bodyJson(request)).id, 'id')))
  const audio = /^\/api\/online\/audio\/([a-zA-Z0-9-]+)$/.exec(route)
  const artwork = /^\/api\/online\/artwork\/([a-zA-Z0-9-]+)$/.exec(route)
  if ((audio || artwork) && get) {
    const found = audio ? await online.trackTarget(audio[1]) : await online.coverTarget(artwork[1])
    if (!found) return json(response, 404, { error: '在线专辑架中没有此文件' })
    return await streamRemote(request, response, found.target, { allow: found.allow, kind: audio ? 'audio' : 'image', mime: found.mime, cache: artwork ? 'private, max-age=3600' : 'private, no-cache' })
  }
  return json(response, 404, { error: 'API 不存在或请求方法不支持' })
}

function json(response, status, data) {
  if (response.destroyed) return
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(data))
}

// The request body can be fully received long before a source is available.
// Cancel only the disconnected reader, never a successfully acknowledged job.
function playbackSignal(response) {
  const controller = new AbortController()
  if (response.destroyed) controller.abort()
  else response.once('close', () => { if (!response.writableFinished) controller.abort() })
  return controller.signal
}

async function bodyJson(request, maxBytes = 128 * 1024) {
  if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) throw Object.assign(new Error('请使用 application/json 请求体'), { status: 415 })
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBytes) throw Object.assign(new Error('请求体过大'), { status: 413 })
    chunks.push(chunk)
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('JSON 请求体必须是对象')
  return value
}

/** Returns null for no Range; false for invalid or unsatisfiable single ranges. */
export function parseRange(header, size) {
  if (header === undefined) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2]) || size === 0) return false
  let start
  let end
  if (!match[1]) {
    const suffix = Number(match[2])
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return false
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] ? Number(match[2]) : size - 1
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return false
    end = Math.min(end, size - 1)
  }
  return { start, end }
}

async function serveFile(request, response, descriptor, { cache = 'no-cache' } = {}) {
  // A cached cover must not be a link back to a source file. Reject replaced
  // directories first, before resolving or opening any path beneath them.
  if (descriptor.embedded && (!(await fs.lstat(path.dirname(descriptor.path))).isDirectory() ||
      !(await fs.lstat(descriptor.path)).isFile())) throw Object.assign(new Error('封面缓存不可用，请刷新索引。'), { status: 404 })
  const timeout = networkTimeout(descriptor)
  const { source: actualPath, stat } = await boundedSource(descriptor, timeout ? { signal: playbackSignal(response) } : undefined)
  if (response.destroyed) return
  const range = parseRange(request.headers.range, stat.size)
  const headers = {
    'Content-Type': descriptor.mime ?? MIME[path.extname(actualPath).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes', 'Cache-Control': cache,
    'Last-Modified': stat.mtime.toUTCString(), 'X-Content-Type-Options': 'nosniff',
  }
  if (range === false) {
    response.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}`, 'Content-Length': 0 })
    response.end()
    return
  }
  if (range) {
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${stat.size}`
    headers['Content-Length'] = range.end - range.start + 1
  } else headers['Content-Length'] = stat.size
  response.writeHead(range ? 206 : 200, headers)
  if (request.method === 'HEAD' || stat.size === 0) return response.end()
  const stream = createReadStream(actualPath, range ?? {})
  if (timeout) {
    // Bound opening the file, not a listener's deliberate pause/backpressure.
    const timer = setTimeout(() => stream.destroy(new Error('网络音频读取超时')), timeout)
    const clear = () => clearTimeout(timer)
    stream.once('data', clear)
    stream.once('close', clear)
  }
  stream.on('error', () => response.destroy())
  response.on('close', () => stream.destroy())
  stream.pipe(response)
}

async function serveGrowingSony(request,response,job) {
  const total = job.stream.totalBytes
  const range = parseRange(request.headers.range,total)
  const headers = { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
  if (range === false) { response.writeHead(416,{ ...headers,'Content-Range': `bytes */${total}` }); response.end(); return }
  const start = range?.start ?? 0, end = range?.end ?? total-1
  headers['Content-Length'] = end-start+1
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${total}`
  const open = async (candidate) => {
    const [actual,root] = await Promise.all([fs.realpath(candidate),fs.realpath(path.dirname(job.output))])
    const relative = path.relative(root,actual)
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw Object.assign(new Error('Sony 输出已移出缓存目录'),{ status:403 })
    const handle = await fs.open(actual,'r')
    if (!(await handle.stat()).isFile()) { await handle.close(); throw new Error('Sony 音频输出不是文件') }
    return handle
  }
  // Completion can rename the growing file between the state check and open.
  const file = await open(`${job.output}.partial`).catch(async (error) => {
    if (error.code !== 'ENOENT') throw error
    return open(job.output)
  })
  let closed = response.destroyed
  job.readers = (job.readers ?? 0)+1
  response.once('close',() => { closed = true })
  try {
    response.writeHead(range ? 206 : 200,headers)
    if (request.method === 'HEAD') return response.end()
    let position = start
    while (position<=end && !closed) {
      const available = Math.min(end+1,(await file.stat()).size)
      if (position<available) {
        const buffer = Buffer.allocUnsafe(Math.min(65536,available-position))
        const { bytesRead } = await file.read(buffer,0,buffer.length,position)
        if (bytesRead) {
          position += bytesRead
          if (!response.write(buffer.subarray(0,bytesRead))) await new Promise((resolve) => {
            const done = () => { response.off('drain',done); response.off('close',done); resolve() }
            response.once('drain',done); response.once('close',done)
          })
          continue
        }
      }
      if (job.state === 'error' || job.state === 'ready') {
        response.destroy(new Error(job.error || 'Sony 音频输出不完整')); return
      }
      await new Promise((resolve) => setTimeout(resolve,50))
    }
    if (!closed) response.end()
  } finally { job.readers--; await file.close() }
}

export async function createMusicServer({
  dataDir = process.env.MUSIC_DATA_DIR ?? SOURCE_PREVIEW.dataDir,
  distDir = path.join(PROJECT_DIR, 'dist'),
  defaultRoots = process.env.MUSIC_ROOTS ? process.env.MUSIC_ROOTS.split(path.delimiter).filter(Boolean) : [],
  store: providedStore,
  online: providedOnline,
  sony: providedSony,
  ftp: providedFtp,
  native: providedNative,
  lspUserDataDir = path.join(dataDir === SOURCE_PREVIEW.dataDir ? SOURCE_PREVIEW.preview : dataDir, 'lsp'),
  lspStorageRoot = dataDir === SOURCE_PREVIEW.dataDir ? SOURCE_PREVIEW.preview : dataDir,
  autoScan = true,
} = {}) {
  const store = providedStore ?? await new MusicLibraryStore({ dataDir, defaultRoots }).init()
  const metadataEditor = await new MusicMetadataEditor({ store, dataDir: store.dataDir ?? dataDir }).init()
  // The scan and library introduction jobs share the editor's source policy.
  // A failed source configuration remains an error on this instance; it never
  // falls back to the legacy Wikipedia-only provider.
  store.albumInfoSources = metadataEditor.sources
  // Nothing is read or fetched until the online shelf is first used.
  const online = providedOnline ?? new OnlineLibrary({ dataDir: store.dataDir ?? dataDir })
  const ftp = providedFtp ?? await new FtpLibrary({ dataDir: store.dataDir ?? dataDir }).init()
  const sonyStore = { trackFile: (id) => store.trackFile(id) ?? ftp.trackFile(id) }
  const sony = providedSony ?? new SonyWalkman({ dataDir: store.dataDir ?? dataDir, store: sonyStore })
  const native = providedNative ?? new NativeOutput({ store,ftp,sony,lspUserDataDir,lspStorageRoot })
  const interfaceAudio = new InterfaceAudio({ native, dataDir: store.dataDir ?? dataDir })
  const beforeMusicOutput = native.beforeMusicOutput
  native.beforeMusicOutput = async () => { await interfaceAudio.cancel(); await beforeMusicOutput?.call(native) }
  const catalog = new LibraryCatalog(store, ftp)
  let sonyRequest = 0
  const lyrics = new LyricsLibrary({ dataDir: store.dataDir ?? dataDir, resolveTrack: async id => {
    const indexed = catalog.track(id)
    if (indexed) return indexed
    if (!id?.startsWith('onlinetrack-')) return null
    const savedOnline = await online.snapshot();
    for (const album of savedOnline.albums ?? []) {
      const track = album.tracks.find(track => track.id === id);
      if (track) return { track, album };
    }
    return null;
  } });
  const server = http.createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'same-origin')
    try {
      const host = new URL(`http://${request.headers.host ?? ''}`)
      if (!LOOPBACK.has(host.hostname)) return json(response, 403, { error: '本服务仅接受 localhost 请求' })
      const url = new URL(request.url, host)
      if (request.headers.origin && request.headers.origin !== host.origin) return json(response, 403, { error: '不接受跨站点访问本地曲库' })
      const route = decodeURIComponent(url.pathname)
      // On Windows ':' would address NTFS alternate data streams (/index.html::$DATA) or other drives.
      if (route.includes('\0') || route.includes('\\') || (isWindows && route.includes(':'))) return json(response, 400, { error: '无效路径' })
      const get = request.method === 'GET' || request.method === 'HEAD'
      const compact = url.searchParams.get('view') === 'browse'
      if (route === '/api/interface-audio/configure' && request.method === 'POST') return json(response,200,interfaceAudio.configure(await bodyJson(request)))
      if (route === '/api/interface-audio/play' && request.method === 'POST') return json(response,200,await interfaceAudio.play(await bodyJson(request,NATIVE_SETTINGS_BODY_MAX)))
      if (route === '/api/interface-audio/stop' && request.method === 'POST') return json(response,200,await interfaceAudio.stop(await bodyJson(request)))
      if (route === '/api/native/status' && get) return json(response,200,await native.status())
      if (route === '/api/native/eq-preview' && request.method === 'POST') return json(response,200,await native.previewEq(await bodyJson(request)))
      if (route === '/api/native/eq-editor' && request.method === 'GET') {
        const rawRevision = url.searchParams.get('revision')
        const ifRevision = rawRevision === null ? undefined : /^(0|[1-9]\d*)$/.test(rawRevision) ? Number(rawRevision) : Number.NaN
        return json(response,200,await native.eqEditor({ action: 'state', ...(rawRevision === null ? {} : { ifRevision }) }))
      }
      if (route === '/api/native/eq-editor' && request.method === 'POST') return json(response,200,await native.eqEditor(await bodyJson(request,NATIVE_SETTINGS_BODY_MAX)))
      if (route === '/api/native/current' && request.method === 'POST') return json(response,200,await native.current(await bodyJson(request)))
      if (route === '/api/native/refresh' && request.method === 'POST') { await bodyJson(request); return json(response,200,await native.refresh()) }
      if (route === '/api/native/start' && request.method === 'POST') return json(response,200,await native.start(await bodyJson(request,NATIVE_SETTINGS_BODY_MAX), playbackSignal(response)))
      if (route === '/api/native/queue' && request.method === 'POST') return json(response,200,await native.queue(await bodyJson(request,NATIVE_SETTINGS_BODY_MAX), playbackSignal(response)))
      if (route === '/api/native/control' && request.method === 'POST') return json(response,200,await native.control(await bodyJson(request,NATIVE_SETTINGS_BODY_MAX), playbackSignal(response)))
      if (route === '/api/sony/status' && get) return json(response, 200, await sony.status())
      if (route === '/api/sony/cache/clear' && request.method === 'POST') { await bodyJson(request); ++sonyRequest; await native.stopCurrent(); return json(response,200,await sony.clearCache()) }
      if (route === '/api/sony/prepare' && request.method === 'POST') {
        const value = await bodyJson(request)
        sonySettings(value.settings)
        const intent = ++sonyRequest
        const isCurrent = () => intent === sonyRequest && !response.destroyed
        const signal = playbackSignal(response)
        if (typeof value.trackId === 'string' && value.trackId.startsWith('ftp-'))
          await ftp.ensure(value.trackId, { signal, isCurrent })
        if (!isCurrent()) return json(response, 409, { error: '此播放请求已被取消。' })
        return json(response, 202, await sony.prepare(value.trackId, value.settings, { streaming: value.streaming ?? true, parallel: value.parallel ?? true, dsdToPcm: value.dsdToPcm ?? false, startPosition:value.startPosition??0, isCurrent, signal }))
      }
      const sonyJob = /^\/api\/sony\/jobs\/([a-f0-9]{64})$/.exec(route)
      if (sonyJob && get) return json(response, 200, sony.job(sonyJob[1]))
      const sonyCancel = /^\/api\/sony\/jobs\/([a-f0-9]{64})\/cancel$/.exec(route)
      if (sonyCancel && request.method === 'POST') { await bodyJson(request); return json(response,200,sony.cancel(sonyCancel[1])) }
      const sonyAudio = /^\/api\/sony\/audio\/([a-f0-9]{64})$/.exec(route)
      if (sonyAudio && get) {
        if (sony.job(sonyAudio[1]).state === 'ready') return await serveFile(request,response,await sony.audio(sonyAudio[1]),{ cache: 'private, no-cache' })
        return await serveGrowingSony(request,response,await sony.growingAudio(sonyAudio[1]))
      }
      if (route === '/api/ftp/status' && get) return json(response,200,ftp.status())
      if (route === '/api/ftp/test' && request.method === 'POST') return json(response,200,await ftp.test(await bodyJson(request)))
      if (route === '/api/ftp/config' && request.method === 'POST') return json(response,200,await ftp.configure(await bodyJson(request)))
      if (route === '/api/ftp/disconnect' && request.method === 'POST') return json(response,200,await ftp.disconnect())
      if (route === '/api/ftp/cache/clear' && request.method === 'POST') { await native.stopCurrent(); return json(response,200,await ftp.clearCache()) }
      if (route === '/api/ftp/scan' && request.method === 'POST') { void ftp.scan().catch(() => {}); return json(response,202,ftp.status()) }
      const ftpAudio = /^\/api\/ftp\/audio\/(ftp-[a-f0-9]{40})$/.exec(route)
      if (ftpAudio && get) return await serveFile(request,response,await ftp.ensure(ftpAudio[1], { signal: playbackSignal(response) }),{ cache: 'private, no-cache' })
      const ftpArtwork = /^\/api\/ftp\/artwork\/(ftp-album-[a-f0-9]{32})$/.exec(route)
      if(ftpArtwork&&get){const file=ftp.artworkFile(ftpArtwork[1]);if(!file)return json(response,404,{error:'FTP 专辑没有缓存封面'});return await serveFile(request,response,file,{cache:'private, max-age=3600'})}
      if (route === '/api/health' && get) return json(response, 200, { service: 'rhine-local-music', projectDir: PROJECT_DIR, pid: process.pid })
      if (route === '/api/library' && get) {
        // A user or Codex can edit genre-rules.json while the player is running.
        await store.reloadRules()
        const snapshot = catalog.snapshot(compact, url.searchParams.get('ifCatalog'))
        return json(response, 200, compact && url.searchParams.get('wire') === '1' ? encodeBrowse(snapshot) : snapshot)
      }
      if (route === '/api/library/album' && get)
        return json(response, 200, catalog.detail(url.searchParams.get('albumId'), url.searchParams.get('ifCatalog')))
      if (route === '/api/library/scan' && request.method === 'POST') {
        const value = await bodyJson(request)
        if (store.metadataWrites) return json(response, 409, { error: '正在写入歌曲标签，请保存完成后再扫描。' })
        if (store.scanPromise && value.roots !== undefined) return json(response, 409, { error: '扫描进行中，目录修改尚未应用。' })
        if (store.scanPromise) return json(response, 202, catalog.snapshot(compact))
        const roots = value.roots === undefined ? undefined : safeRootList(value.roots)
        void store.scan({ roots }).catch(() => {})
        return json(response, 202, catalog.snapshot(compact))
      }
      if (route === '/api/genre-rules' && get) {
        await store.reloadRules()
        return json(response, 200, store.rules)
      }
      if (route === '/api/genre-rules' && request.method === 'POST') {
        const rules = await bodyJson(request)
        const before = store.rules.albumOverrides, after = rules.albumOverrides ?? {}
        // Removing or renaming an existing network override is a change too.
        const ids = new Set([...Object.keys(before), ...Object.keys(after)])
        catalog.assertLocal([...ids].filter(id => before[id] !== after[id]))
        return json(response, 200, await store.updateRules(rules))
      }
      if (['/api/config', '/api/library/config'].includes(route)) {
        if (get) return json(response, 200, { ...store.config, musicBrainzConfigured: !!store.musicBrainzContact })
        if (request.method === 'POST') {
          const value = await bodyJson(request)
          if (value.roots !== undefined && store.scanPromise) return json(response, 409, { error: '正在扫描，请完成后再更改根目录' })
          if (value.roots !== undefined && store.metadataWrites) return json(response, 409, { error: '正在写入歌曲标签，请保存完成后再更改根目录。' })
          return json(response, 200, { ...await store.updateConfig(value), musicBrainzConfigured: !!store.musicBrainzContact })
        }
      }
      if (route === '/api/library/enrich' && request.method === 'POST') {
        const value = await bodyJson(request)
        if (value.albumIds !== undefined && (!Array.isArray(value.albumIds) || value.albumIds.length > 10000 || value.albumIds.some((id) => typeof id !== 'string'))) return json(response, 400, { error: 'albumIds 必须是专辑 ID 数组' })
        if (value.albumIds) catalog.assertLocal(value.albumIds)
        if (!validMusicBrainzEmail(store.musicBrainzContact)) return json(response, 400, { error: 'MusicBrainz 资料读取需要有效的联系邮箱。音乐仍可本地播放。' })
        const sourceSettings = await metadataEditor.requireSources().settings()
        if (!sourceSettings.sources.some(source => source.id === 'musicbrainz' && source.enabled)) return json(response, 400, { error: 'MusicBrainz 来源已关闭，请在全局专辑资料来源中启用后再读取制作信息。' })
        void store.enrich({ albumIds: value.albumIds, force: true }).catch(() => {})
        return json(response, 202, catalog.snapshot(compact))
      }
      if (route === '/api/library/introductions' && request.method === 'POST') {
        const value = await bodyJson(request)
        if (value.albumIds !== undefined && (!Array.isArray(value.albumIds) || value.albumIds.length > 10000 || value.albumIds.some((id) => typeof id !== 'string'))) return json(response, 400, { error: 'albumIds 必须是专辑 ID 数组' })
        if (value.albumIds) catalog.assertLocal(value.albumIds)
        if (value.force !== undefined && typeof value.force !== 'boolean') return json(response, 400, { error: 'force 必须为布尔值' })
        if (store.globalApplyPreparing) return json(response, 409, { error: '正在应用全局专辑资料来源，请稍后重试。' })
        void store.updateIntroductions({ albumIds: value.albumIds, force: value.force ?? false }).catch(() => {})
        return json(response, 202, catalog.snapshot(compact))
      }
      if (route.startsWith('/api/album-info/')) {
        if (route === '/api/album-info/document' && get) {
          const id = url.searchParams.get('albumId')
          catalog.assertLocal([id])
          return json(response, 200, metadataEditor.document(id))
        }
        if (route === '/api/album-info/sources' && get) return json(response, 200, await metadataEditor.requireSources().settings())
        if (route === '/api/album-info/sources' && request.method === 'POST') return json(response, 200, await metadataEditor.requireSources().saveSettings(await bodyJson(request)))
        if (route === '/api/album-info/apply-global' && request.method === 'POST') {
          const value = await bodyJson(request)
          if (!value.settings || typeof value.settings !== 'object' || Array.isArray(value.settings)) return json(response, 400, { error: 'settings 必须是来源设置对象。' })
          if (typeof value.overwriteManual !== 'boolean') return json(response, 400, { error: 'overwriteManual 必须为布尔值。' })
          if (store.introductionsPromise || store.introductionsStatus?.running || store.globalApplyPreparing) return json(response, 409, { error: '专辑资料任务正在运行，请完成后再应用全局来源。' })
          store.globalApplyPreparing = true
          try {
            await metadataEditor.requireSources().saveSettings(value.settings)
            store.globalApplyPreparing = false
            void store.updateIntroductions({ force: true, overwriteManual: value.overwriteManual }).catch(() => {})
            return json(response, 202, catalog.snapshot(compact))
          } finally {
            store.globalApplyPreparing = false
          }
        }
        const cover = /^\/api\/album-info\/cover\/([a-zA-Z0-9_-]+)$/.exec(route)
        if (cover && get) {
          const aborter = new AbortController()
          response.once('close', () => aborter.abort())
          const image = await metadataEditor.requireSources().cover(cover[1], aborter.signal)
          response.writeHead(200, { 'Content-Type': image.mime, 'Content-Length': image.data.length, 'Cache-Control': 'private, max-age=60' })
          return response.end(request.method === 'HEAD' ? undefined : image.data)
        }
        if (request.method === 'POST') {
          const value = await bodyJson(request, route === '/api/album-info/save' ? 12 * 1024 * 1024 : 128 * 1024)
          if (route === '/api/album-info/search' || route === '/api/album-info/save') catalog.assertLocal([value.albumId])
          const aborter = new AbortController()
          response.once('close', () => aborter.abort())
          if (route === '/api/album-info/search') return json(response, 200, await metadataEditor.search(value, aborter.signal))
          if (route === '/api/album-info/candidate') return json(response, 200, await metadataEditor.candidate(value.candidateId, aborter.signal))
          if (route === '/api/album-info/save') { await metadataEditor.saveAlbum(value); return json(response, 200, catalog.snapshot(compact)) }
        }
        return json(response, 404, { error: '专辑资料操作不存在。' })
      }
      if (route.startsWith('/api/track-info/')) {
        if (route === '/api/track-info/document' && get) {
          const id = url.searchParams.get('trackId')
          catalog.assertLocal([id], true)
          return json(response, 200, await metadataEditor.trackDocument(id))
        }
        if (route === '/api/track-info/save' && request.method === 'POST') {
          const value = await bodyJson(request, 20 * 1024 * 1024)
          catalog.assertLocal([value.trackId], true)
          await metadataEditor.saveTrack(value)
          return json(response, 200, catalog.snapshot(compact))
        }
        const cover = /^\/api\/track-info\/cover\/([a-zA-Z0-9-]+)$/.exec(route)
        if (cover && get) {
          const file = store.trackArtworkFile(cover[1])
          if (!file) return json(response, 404, { error: '曲目没有可用封面。' })
          return await serveFile(request, response, file, { cache: 'private, max-age=3600' })
        }
        return json(response, 404, { error: '歌曲信息操作不存在。' })
      }
      if (route.startsWith('/api/lyrics/')) {
        if (route === '/api/lyrics/settings' && get) return json(response, 200, await lyrics.settings());
        if (route === '/api/lyrics/settings' && request.method === 'POST') return json(response, 200, await lyrics.saveSettings(await bodyJson(request)));
        if (route === '/api/lyrics/preferences' && get) return json(response, 200, await lyrics.preferences(url.searchParams.get('trackId')));
        if (route === '/api/lyrics/preferences' && request.method === 'POST') return json(response, 200, await lyrics.savePreferences(await bodyJson(request)));
        if (route === '/api/lyrics/sources' && get) return json(response, 200, await lyrics.sources());
        if (route === '/api/lyrics/sources' && request.method === 'POST') return json(response, 200, await lyrics.saveSources(await bodyJson(request)));
        if (route === '/api/lyrics/track' && get) return json(response, 200, await lyrics.load(url.searchParams.get('trackId'), url.searchParams.get('kind') || undefined));
        if (request.method === 'POST') {
          const value = await bodyJson(request), aborter = new AbortController();
          response.once('close', () => aborter.abort());
          if (route === '/api/lyrics/resolve') return json(response, 200, await lyrics.resolve(value, aborter.signal));
          if (route === '/api/lyrics/search') return json(response, 200, await lyrics.search(value, aborter.signal));
          if (route === '/api/lyrics/variant') return json(response, 200, await lyrics.activate(value, aborter.signal));
          if (route === '/api/lyrics/select') return json(response, 200, await lyrics.select(value, aborter.signal));
          if (route === '/api/lyrics/import') return json(response, 200, await lyrics.import(value, aborter.signal));
          if (route === '/api/lyrics/offset') return json(response, 200, await lyrics.offset(value));
        }
        return json(response, 404, { error: '歌词功能不存在或请求方法不支持。' });
      }
      if (route.startsWith('/api/online/')) return await onlineApi(online, request, response, route, url)
      const audio = /^\/api\/audio\/([a-zA-Z0-9-]+)$/.exec(route)
      const artwork = /^\/api\/artwork\/([a-zA-Z0-9-]+)$/.exec(route)
      if ((audio || artwork) && get) {
        const file = audio ? store.trackFile(audio[1]) : store.artworkFile(artwork[1])
        if (!file) return json(response, 404, { error: '索引中没有此文件' })
        return await serveFile(request, response, file, { cache: artwork ? 'private, max-age=3600' : 'private, no-cache' })
      }
      if (route === '/api/foobar/status' && get) return json(response, 200, { configured: !!store.config.foobarBaseUrl, baseUrl: store.config.foobarBaseUrl, connected: false, note: 'configured 仅代表已保存地址；连接状态需读取 /api/foobar/player 实际响应。' })
      if (route.startsWith('/api/foobar/')) {
        if (!store.config.foobarBaseUrl) return json(response, 503, { error: 'foobar2000 / Beefweb 尚未配置连接' })
        const suffix = route.slice('/api/foobar/'.length)
        if (!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(suffix) || !['GET', 'POST'].includes(request.method)) return json(response, 400, { error: '不支持的 Beefweb 请求' })
        const target = new URL(`/api/${suffix}`, store.config.foobarBaseUrl)
        target.search = url.search
        const payload = request.method === 'POST' ? JSON.stringify(await bodyJson(request)) : undefined
        const upstream = await fetch(target, { method: request.method, body: payload, headers: payload ? { 'Content-Type': 'application/json' } : {}, signal: AbortSignal.timeout(5000), redirect: 'error' })
        response.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json', 'Cache-Control': 'no-store' })
        response.end(Buffer.from(await upstream.arrayBuffer()))
        return
      }
      if (route.startsWith('/api/')) return json(response, 404, { error: 'API 不存在或请求方法不支持' })
      if (!get) return json(response, 405, { error: '只接受 GET/HEAD' })
      const asset = path.resolve(distDir, `.${route === '/' ? '/index.html' : route}`)
      return await serveFile(request, response, { path: asset, allowedRoot: distDir }, { cache: route.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' })
    } catch (error) {
      if (!response.headersSent) json(response, error.status ?? (['ENOENT', 'ENOTDIR'].includes(error.code) ? 404 : 400), { error: error.message })
      else response.destroy()
    }
  })
  server.requestTimeout = 30_000
  server.once('close', () => {
    ++sonyRequest
    if (!providedStore) store.lookup.close()
    sony.close(); ftp.close(); void interfaceAudio.close().finally(() => native.close()).catch(() => {})
  })
  if (autoScan) server.once('listening', () => { void store.scan().catch(() => {}) })
  return { server, store, online, sony, ftp, native, interfaceAudio, lyrics, metadataEditor }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const portFlag = process.argv.indexOf('--port')
  const port = Number(portFlag >= 0 ? process.argv[portFlag + 1] : process.env.PORT ?? 5173)
  const { server, store } = await createMusicServer()
  server.on('error', (error) => { console.error(error.message); process.exitCode = 1 })
  server.listen(port, '127.0.0.1', () => {
    console.log(`Rhine Local Music  http://127.0.0.1:${port}/`)
    console.log(`音乐索引：${store.dataDir}`)
    console.log(`音乐目录：${store.config.roots.join('、') || '尚未配置，在界面添加目录'}`)
  })
  const close = () => { server.close(() => process.exit()); server.closeAllConnections() }
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
  // Ctrl+Break and console close on Windows; SIGTERM is not delivered there.
  if (isWindows) process.once('SIGBREAK', close)
}
