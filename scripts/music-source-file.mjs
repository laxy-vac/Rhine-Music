import { promises as fs } from 'node:fs'
import path from 'node:path'

const failure = (status, message) => Object.assign(new Error(message), { status })

export function networkTimeout(descriptor) {
  if (descriptor.sourceKind !== 'smb' && descriptor.sourceKind !== 'webdav') return 0
  const ms = descriptor.sourceTimeoutMs
  return Number.isSafeInteger(ms) && ms > 0 && ms <= 2_147_483_647 ? ms : 30_000
}

// Windows redirector operations may outlive an aborted JS reader. Race one
// operation at a time: a late realpath cannot start a stat or a decoder.
export async function readSource(descriptor, operation, { signal, isCurrent } = {}) {
  const cancelled = () => signal?.aborted || (isCurrent && !isCurrent())
  const superseded = () => failure(409, '此播放请求已取消。')
  if (cancelled()) throw superseded()
  const timeout = networkTimeout(descriptor)
  if (!timeout) return operation()
  const label = descriptor.sourceKind === 'webdav' ? 'WebDAV' : 'SMB'
  let timer, abort
  try {
    const interrupt = new Promise((_, reject) => {
      abort = () => reject(superseded())
      signal?.addEventListener('abort', abort, { once: true })
      timer = setTimeout(() => reject(failure(504, `${label} 读取超时，请检查网络和共享目录后重试。`)), timeout)
    })
    const result = await Promise.race([operation(), interrupt])
    if (cancelled()) throw superseded()
    return result
  } catch (error) {
    if (cancelled()) throw superseded()
    if (error.status === 504) throw error
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR')
      throw failure(404, `${label} 中找不到这首歌。请确认目录已连接；如果文件已移动，请重新扫描。`)
    if (error.code === 'EACCES' || error.code === 'EPERM')
      throw failure(403, `无法读取 ${label} 文件，请检查 Windows 共享访问权限。`)
    throw failure(503, `${label} 音乐目录暂时不可用，请检查连接后重试。`)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

/** The storage boundary shared by browser, native and prepared playback.
 * Only the playback route calls this; catalog projections are index-only. */
export async function boundedSource(descriptor, intent) {
  const [source, root] = await readSource(descriptor, () => Promise.all([
    fs.realpath(descriptor.path), fs.realpath(descriptor.allowedRoot),
  ]), intent)
  const relative = path.relative(root, source)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
    throw failure(403, '文件已移出配置的音乐目录')
  const stat = await readSource(descriptor, () => fs.stat(source), intent)
  if (!stat.isFile()) throw failure(404, '文件不存在')
  return { source, stat, signature: `${source}:${stat.size}:${stat.mtimeMs}` }
}
