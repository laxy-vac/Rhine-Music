import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { isInside, renameWithRetry } from './platform.mjs'
import { checkedImage } from './track-artwork-overrides.mjs'

const extensions = new Map([['image/jpeg', '.jpg'], ['image/png', '.png'], ['image/webp', '.webp']])
const digest = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 24)
const cacheName = /^(?:user-)?[a-f0-9]{24}\.(?:jpg|png|webp)$/
const maxBytes = 30 * 1024 * 1024

// Read only the bounded image we inspected, even if another program grows or
// replaces the file while we are scanning. Never retain open source handles.
async function readImage(root, file, stat) {
  const real = await fs.realpath(file)
  if (!isInside(root, real)) throw new Error('封面已移出音乐目录，未读取。')
  const handle = await fs.open(real, 'r')
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size !== stat.size || before.mtimeMs !== stat.mtimeMs) throw new Error('封面在扫描期间已变化，请重新扫描。')
    const bytes = Buffer.allocUnsafe(before.size)
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) throw new Error('读取封面中断，请重新扫描。')
      offset += bytesRead
    }
    return bytes
  } finally { await handle.close() }
}

/** The index retains the original path for explicit edits. Browsing uses only
 * the content key and local inventory, never an absolute path from the index. */
export class IndexedArtwork {
  constructor(dataDir) {
    this.dataDir = dataDir
    this.directory = path.join(dataDir, 'artwork')
    this.files = new Set()
  }

  async checkDirectory() {
    const stat = await fs.lstat(this.directory)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('封面缓存目录不是普通目录，未读取或写入。')
  }

  async inventory() {
    try {
      await this.checkDirectory()
      const entries = await fs.readdir(this.directory, { withFileTypes: true })
      this.files = new Set(entries.filter(entry => entry.isFile() && cacheName.test(entry.name)).map(entry => entry.name))
    } catch (error) {
      this.files = new Set()
      if (error.code !== 'ENOENT') throw error
    }
  }

  key(cover) {
    if (!cover) return
    const name = cover.embedded === true && typeof cover.path === 'string' ? path.basename(cover.path) : cover.cacheKey
    if (typeof name !== 'string' || !cacheName.test(name) || !name.endsWith(extensions.get(cover.mime)) || !this.files.has(name)) return
    if (cover.embedded === true ? this.version(name) !== cover.version : name.startsWith('user-')) return
    return name
  }

  version(key) { return key.replace(/^user-/, '').slice(0, 24) }

  file(cover) {
    const key = this.key(cover)
    return key ? { path: path.join(this.directory, key), mime: cover.mime, version: this.version(key), embedded: true, allowedRoot: this.dataDir } : null
  }

  async store(data, mime, user = false) {
    const extension = extensions.get(mime)
    if (!extension || !data?.length || data.length > maxBytes) return null
    const version = digest(data)
    const name = `${user ? 'user-' : ''}${version}${extension}`
    const target = path.join(this.directory, name)
    if (!this.files.has(name) || user) {
      await fs.mkdir(this.directory, { recursive: true })
      await this.checkDirectory()
      const existing = await fs.lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error })
      if (existing) {
        if (!existing.isFile() || existing.size !== data.length || !(await fs.readFile(target)).equals(data)) {
          throw Object.assign(new Error('已有封面缓存发生变化，未覆盖。'), { status: 409 })
        }
      } else {
        const temporary = path.join(this.directory, `${randomUUID()}.tmp`)
        try {
          await fs.writeFile(temporary, data, { flag: 'wx', mode: 0o600 })
          await renameWithRetry(temporary, target)
        } finally { await fs.rm(temporary, { force: true }) }
      }
      this.files.add(name)
    }
    return { path: target, mime, version, embedded: true }
  }

  // One per source image, not per track. Reuse unchanged directory images and
  // sidecars without opening their bytes. Equal content shares embedded storage.
  async external(context, source, previous) {
    const { path: file, mime } = source
    const sidecar = source.mode === 'sidecar'
    // Sidecar validation can return a canonical UNC path for a mapped drive.
    if (!isInside(context.root, file)) {
      context.realRoot ??= await context.read(fs.realpath(context.root))
      if (!isInside(context.realRoot, file)) throw new Error('封面已移出音乐目录，未读取。')
    }
    const stat = await context.read(fs.lstat(file))
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('封面必须是普通文件。')
    const stamp = digest(`${file}:${stat.size}:${stat.mtimeMs}`)
    const cover = sidecar ? { mode: 'sidecar', path: file, mime, version: source.version, embedded: false, stamp }
      : { path: file, mime, version: stamp, embedded: false }
    if (previous?.path === file && previous.mime === mime && previous.version === cover.version &&
      (!sidecar || previous.stamp === stamp) && this.key(previous)) return previous
    if (!extensions.has(mime) || !stat.size || stat.size > (sidecar ? 8 * 1024 * 1024 : maxBytes)) return cover
    context.realRoot ??= await context.read(fs.realpath(context.root))
    const bytes = await context.read(readImage(context.realRoot, file, stat))
    // Match the editor's image signatures without imposing the smaller upload
    // limit on existing folder artwork. Invalid artwork is not a scan failure.
    try { checkedImage(bytes.subarray(0, 16), mime) } catch { return cover }
    const cached = await this.store(bytes, mime)
    return { ...cover, cacheKey: path.basename(cached.path) }
  }
}
