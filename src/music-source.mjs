// Pure shared policy. Classification also covers old indexes and native realpath
// results; it deliberately does NOT imply a path is safe to register or open.
export function rootSourceKind(path) {
  if (typeof path !== 'string') return 'local'
  if (/^smb:\/\//i.test(path)) return 'smb'
  if (/^https?:\/\//i.test(path)) return 'webdav'
  const unc = path.replaceAll('/', '\\').replace(/^\\\\[?.]\\UNC\\/i, '\\\\')
  if (!unc.startsWith('\\\\') || /^\\\\\?\\[a-z]:\\/i.test(unc)) return 'local'
  const [server, share] = unc.slice(2).split('\\', 2)
  return /@(?:ssl(?:@\d+)?|\d+)$/i.test(server) || /^davwwwroot$/i.test(share) ? 'webdav' : 'smb'
}

const unsafeText = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u
const deviceName = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i

function validateHost(host) {
  // Allow LAN names and private IPv4, but not userinfo, local aliases, IPv6
  // literal aliases, or alternate spellings of an IPv4 address (e.g. 127.1).
  const invalid = () => { throw new TypeError('请输入有效的网络主机名或 IPv4 地址，不要包含账号或密码。') }
  if (!host || host.length > 253 || deviceName.test(host) || /^(?:loopback|ip6-localhost|ip6-loopback|globalroot)$/i.test(host)
    || /(?:^|\.)(?:localhost|localhost\.localdomain|ipv6-literal\.net)$/i.test(host)
    || host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) invalid()
  const address = `https://${host}`
  if (!URL.canParse(address) || new URL(address).hostname !== host.toLowerCase()) invalid()
  if (/^\d+(?:\.\d+){3}$/.test(host) && /^(?:0\.|127\.|169\.254\.|22[4-9]\.|2[3-5]\d\.)/.test(host)) invalid()
}

function directoryName(raw, isUrl) {
  // Split first, then decode once: URL/path normalizers otherwise remove '..'
  // before validation. Never pass through a second encoded separator or ADS.
  let name = raw
  if (isUrl) {
    try { name = decodeURIComponent(raw) } catch { throw new TypeError('网络目录的 URL 编码无效。') }
  }
  if (!name || name.length > 255 || unsafeText.test(name) || /[<>:"/\\|?*#%]|[. ]$/.test(name) || deviceName.test(name)) {
    throw new TypeError('网络目录含空路径段、保留名称或不安全字符，请检查目录名和编码。')
  }
  return name
}

export function normalizeNetworkRoot(kind, input) {
  if (kind !== 'smb' && kind !== 'webdav') throw new TypeError('只支持 SMB 或 WebDAV 网络目录。')
  if (typeof input !== 'string' || !input || unsafeText.test(input) || input.length > 32767) throw new TypeError('网络目录无效。')
  const dav = kind === 'webdav'
  const scheme = dav ? /^https:\/\//i : /^smb:\/\//i
  const isUrl = scheme.test(input)
  if (isUrl ? input.includes('\\') : !/^[\\/]{2}/.test(input)) {
    throw new TypeError(dav ? '请输入 HTTPS 地址或带 @SSL 的 WebDAV UNC 路径。' : '请输入 smb:// 地址或 SMB UNC 共享路径。')
  }
  const path = isUrl ? input.replace(scheme, '') : input.slice(2).replaceAll('\\', '/')
  const [server, ...parts] = path.split('/')
  if (parts.at(-1) === '') parts.pop()
  const authority = isUrl ? /^([^:@]+)(?::([1-9]\d{0,4}))?$/ : dav ? /^([^@]+)@ssl(?:@([1-9]\d{0,4}))?$/i : /^([^@]+)$/
  const match = authority.exec(server)
  if (!match) throw new TypeError(dav ? 'WebDAV 仅支持 HTTPS 或 @SSL 路径，不可附带凭据。' : 'SMB 主机格式无效，不可附带凭据。')
  const [, host, port] = match
  validateHost(host)
  const directories = parts.map(part => directoryName(part, isUrl))
  if (dav) {
    if (Number(port) > 65535) throw new TypeError('WebDAV 端口必须在 1–65535 之间。')
    // DavWWWRoot is the redirector's virtual share, not a URL path segment.
    if (!isUrl && /^davwwwroot$/i.test(directories[0])) directories.shift()
    directories.unshift('DavWWWRoot')
  } else {
    const share = directories[0]
    if (port && port !== '445') throw new TypeError('SMB UNC 路径不支持自定义端口。')
    if (!share || share.length > 80 || /[+,;=\[\]]/.test(share) || /^(?:davwwwroot|ipc\$|admin\$|[a-z]\$|pipe|mailslot)$/i.test(share)) {
      throw new TypeError('请输入普通 SMB 文件共享名，不能使用设备、管理共享或 WebDAV 路径。')
    }
  }
  const suffix = dav ? `@SSL${port && port !== '443' ? `@${port}` : ''}` : ''
  const root = `\\\\${host}${suffix}\\${directories.join('\\')}`
  if (root.length > 32767) throw new TypeError('网络目录路径过长。')
  return root
}

export function sourceKindOf(entry) {
  const { id, audioUrl, sourceKind } = entry ?? {}
  // Legacy ids (including onlinetrack-) override stale or conflicting fields.
  if (/^ftp-/i.test(id)) return 'ftp'
  if (/^online(?:track)?-/i.test(id)) return 'online'
  if (/^smb-/i.test(id)) return 'smb'
  if (/^webdav-/i.test(id)) return 'webdav'
  if (/^(?:\/api\/ftp\/|ftps?:\/\/)/i.test(audioUrl)) return 'ftp'
  if (/^\/api\/online\//i.test(audioUrl)) return 'online'
  if (sourceKind === 'smb' || sourceKind === 'webdav' || sourceKind === 'ftp' || sourceKind === 'online') return sourceKind
  if (sourceKind !== undefined && sourceKind !== 'local') return 'online'
  if (audioUrl && !/^\/api\/audio\/[a-z0-9-]+$/i.test(audioUrl)) return 'online'
  return 'local'
}

// A failed scan is not proof that a network drive is still unavailable.
// An explicit play may retry the indexed path. Automatic programs continue
// skipping offline albums; an unverified drive or a demo is never a retry.
export function canRequestPlayback(album) {
  if (!album?.tracks?.length) return false
  if (!album.offline) return true
  const kind = sourceKindOf(album)
  return kind === 'smb' || kind === 'webdav'
}

function editableEntry(entry) {
  return typeof entry?.id === 'string' && entry.editable !== false && /^[a-z0-9-]+$/i.test(entry.id) && !/^demo-/i.test(entry.id)
    && sourceKindOf(entry) === 'local' && rootSourceKind(entry._root) === 'local'
    && rootSourceKind(entry._path) === 'local' && rootSourceKind(entry.folder) === 'local'
}

export function isEditableAlbum(album) {
  if (!editableEntry(album) || !Array.isArray(album.tracks) || !album.tracks.length) return false
  for (const track of album.tracks) {
    if (!editableEntry(track) || (track.albumId !== undefined && track.albumId !== album.id)
      || track.audioUrl !== `/api/audio/${track.id}`) return false
  }
  return true
}
