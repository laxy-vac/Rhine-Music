import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import { rootSourceKind } from '../src/music-source.mjs'

const execute = promisify(execFile)
const driveLetter = path => /^(?:\\\\\?\\)?([a-z]):[\\/]/i.exec(path)?.[1].toUpperCase()
const unknownDrive = () => Object.assign(new Error('无法确认盘符是否为本地存储。请检查驱动器连接和 Windows PowerShell 可用性后重新扫描。'), {
  code: 'ERR_MUSIC_DRIVE_TYPE', status: 403,
})

// Node 24's statfs.type describes the filesystem, not Windows DriveType. Only
// send the validated ASCII letter, never paths, to a bounded, no-profile probe.
async function networkDrive(letter, { run = execute, systemRoot = process.env.SystemRoot || process.env.windir }) {
  if (!/^[a-z]:[\\/]/i.test(systemRoot)) throw unknownDrive()
  const executable = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const command = `[int]([System.IO.DriveInfo]::new('${letter}:\\').DriveType)`
  let result
  try {
    result = await run(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true, timeout: 5000, maxBuffer: 4096, encoding: 'utf8',
    })
  } catch {
    throw unknownDrive()
  }
  // DriveType.Network = 4. Unknown (0), NoRootDirectory (1) and unexpected
  // output cannot establish a local drive, even after a previous local scan.
  const type = result.stdout.trim()
  if (result.stderr.trim() || !/^[23456]$/.test(type)) throw unknownDrive()
  return type === '4'
}

// A caller may share a Map within ONE scan or write check, never across them:
// a drive may have been remapped since the last successful scan.
function isMapped(letter, options) {
  const cache = options.driveTypes
  if (!cache) return networkDrive(letter, options)
  if (!cache.has(letter)) cache.set(letter, networkDrive(letter, options))
  return cache.get(letter)
}

export async function resolveRootKind(root, previousKind, options = {}) {
  const direct = rootSourceKind(root)
  if (direct !== 'local') return direct
  const previousRemote = previousKind === 'smb' || previousKind === 'webdav'
  const original = driveLetter(root)
  if (!original || (options.platform ?? process.platform) !== 'win32') return previousRemote ? previousKind : 'local'
  let target
  try { target = await (options.realpath ?? fs.realpath)(root) } catch (error) {
    // With no trustworthy identity the scan must fail, not grant local edits.
    if (previousRemote) return previousKind
    throw error
  }
  const resolved = rootSourceKind(target)
  if (resolved !== 'local') return resolved
  if (previousRemote) return previousKind
  const final = driveLetter(target)
  if (!final) throw unknownDrive()
  // A junction or substituted drive may change the volume. Either side
  // being mapped is sufficient to forbid edits. Without a UNC or a prior
  // DAV identity the generic network-drive fallback is the read-only SMB kind.
  if (await isMapped(original, options)) return 'smb'
  if (final !== original && await isMapped(final, options)) return 'smb'
  return 'local'
}
