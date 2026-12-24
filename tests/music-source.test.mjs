import assert from 'node:assert/strict'
import test from 'node:test'
import { isEditableAlbum, normalizeNetworkRoot, rootSourceKind, sourceKindOf } from '../src/music-source.mjs'
import { resolveRootKind } from '../scripts/network-root.mjs'

const unc = String.raw

test('classification recognizes native UNC, redirector aliases and extended realpath output', () => {
  for (const path of ['D:/Music', '/srv/Music', unc`\\?\D:\Music`]) assert.equal(rootSourceKind(path), 'local')
  for (const path of [unc`\\nas\share`, '//nas/share/DavWWWRoot', unc`\\?\UNC\nas\share`]) {
    assert.equal(rootSourceKind(path), 'smb')
  }
  for (const path of [unc`\\nas@SSL\Music`, '//nas@SSL@8443/davWWWroot', unc`\\nas\DavWWWRoot\Music`,
    unc`\\nas@8080\Music`, unc`\\?\UNC\nas@ssl@443\DavWWWRoot`, '//./UNC/nas@ssl/Music']) {
    assert.equal(rootSourceKind(path), 'webdav', path)
  }
})

test('network paths round-trip without changing share, Unicode, case or custom HTTPS port', () => {
  for (const [kind, raw, expected] of [
    ['smb', unc`\\NAS\唱片 架\原声`, unc`\\NAS\唱片 架\原声`],
    ['smb', '//nas/share/', unc`\\nas\share`],
    ['smb', 'smb://192.168.1.10:445/Music%20Share/%E6%9B%B2%E5%BA%93/🎧', unc`\\192.168.1.10\Music Share\曲库\🎧`],
    ['webdav', 'https://nas.local:443/', unc`\\nas.local@SSL\DavWWWRoot`],
    ['webdav', 'https://music.example:8443/dav/原声%20集/', unc`\\music.example@SSL@8443\DavWWWRoot\dav\原声 集`],
    ['webdav', unc`\\nas@ssl@443\davwwwroot\Music`, unc`\\nas@SSL\DavWWWRoot\Music`],
    ['webdav', '//nas@SSL@8443/Music', unc`\\nas@SSL@8443\DavWWWRoot\Music`],
    ['webdav', 'https://nas/DavWWWRoot/a', unc`\\nas@SSL\DavWWWRoot\DavWWWRoot\a`],
  ]) {
    assert.equal(normalizeNetworkRoot(kind, raw), expected)
    assert.equal(normalizeNetworkRoot(kind, expected), expected)
    assert.equal(rootSourceKind(expected), kind)
  }
})

test('registration rejects protocols, credentials, devices, special shares and ambiguous authorities', () => {
  assert.throws(() => normalizeNetworkRoot('ftp', 'smb://nas/Music'), TypeError)
  for (const raw of ['smb://nas', 'smb://nas:1445/Music', '//nas@ssl/Music', '//nas/DavWWWRoot', '//nas/IPC$',
    '//nas/admin$', '//nas/C$/Music', '//nas/PIPE/share', '//nas/invalid+share', `//nas/${'a'.repeat(81)}`,
    unc`\\?\UNC\nas\Music`, unc`\\.\GLOBALROOT\Device`, unc`\\?\D:\Music`, 'https://nas/Music']) {
    assert.throws(() => normalizeNetworkRoot('smb', raw), TypeError, raw)
  }
  for (const raw of ['http://nas/dav', 'smb://nas/Music', '//nas@80/DavWWWRoot', '//nas/DavWWWRoot',
    '//nas@ssl@0/dav', '//nas@SSL@65536/Music', 'https://nas:0', 'https://nas:65536', 'https://nas:/dav']) {
    assert.throws(() => normalizeNetworkRoot('webdav', raw), TypeError, raw)
  }
  for (const [kind, scheme] of [['smb', 'smb'], ['webdav', 'https']]) {
    for (const host of ['', '.', 'bad_name', 'nas..local', '-nas', 'nas-', 'nas.', 'localhost', 'sub.localhost',
      '127.0.0.1', '127.1', '0177.0.0.1', '0x7f000001', '2130706433', '0.0.0.0', '169.254.169.254',
      '255.255.255.255', '[::1]', '0-0-0-0-0-0-0-1.ipv6-literal.net', 'nas%2eexample', '@nas', 'guest@nas', 'guest:secret@nas']) {
      assert.throws(() => normalizeNetworkRoot(kind, `${scheme}://${host}/Music`),
        error => error instanceof TypeError && !error.message.includes('secret'), host)
    }
  }
})

test('raw and encoded path segments are checked before traversal can be normalized away', () => {
  for (const [kind, base, share] of [['smb', 'smb://nas/Music/', '//nas/Music/'], ['webdav', 'https://nas/Music/', '//nas@SSL/DavWWWRoot/']]) {
    for (const tail of ['.', '..', 'a/../b', 'a//b', '/b', '.. /b', 'name.', 'name ', 'file:stream', 'file::$DATA',
      'a*b', 'a?token=secret', 'a#fragment', 'nul.txt', 'LPT¹', 'COM1 .txt', 'conout$', 'a\0', 'b\n', '\u202eabc',
      '%2e.', '%2E%2E/b', 'a%2Fb', 'a%5Cb', 'a%3Ab', 'a%00b', '%252e%252e', '%255c', '%3Fkey', '%23tag', '%c0%af', '%zz', 'x'.repeat(256)]) {
      for (const prefix of [base, share]) assert.throws(() => normalizeNetworkRoot(kind, prefix + tail), TypeError, tail)
    }
    assert.throws(() => normalizeNetworkRoot(kind, base + 'a\\b'), TypeError)
  }
})

test('legacy remote ids and proxy paths override local labels; normal local URLs keep explicit network identity', () => {
  for (const [id, kind] of [['ftp-album-1', 'ftp'], ['ftp-1', 'ftp'], ['online-1', 'online'], ['onlinetrack-1', 'online']]) {
    assert.equal(sourceKindOf({ id, sourceKind: 'local', audioUrl: `/api/audio/${id}` }), kind)
  }
  for (const kind of ['ftp', 'online']) assert.equal(sourceKindOf({ audioUrl: `/api/${kind}/audio/id`, sourceKind: 'local' }), kind)
  for (const kind of ['local', 'smb', 'webdav']) assert.equal(sourceKindOf({ sourceKind: kind, audioUrl: '/api/audio/track-1' }), kind)
  assert.equal(sourceKindOf({ id: 'album-1' }), 'local')
})

test('editing requires a nonempty album and every track bound to the exact local service route', () => {
  const track = { id: 'track-1', albumId: 'album-1', audioUrl: '/api/audio/track-1' }
  const album = { id: 'album-1', tracks: [track] }
  assert.equal(isEditableAlbum(album), true)
  assert.equal(isEditableAlbum({ ...album, sourceKind: 'local' }), true)
  for (const sourceKind of ['smb', 'webdav', 'online', 'ftp', 'unknown']) {
    assert.equal(isEditableAlbum({ ...album, sourceKind }), false)
    assert.equal(isEditableAlbum({ ...album, tracks: [track, { ...track, sourceKind }] }), false)
  }
  for (const bad of [null, {}, { ...album, tracks: [] }, { ...album, tracks: Array(1) }, { ...album, _root: '//nas/Music' },
    { ...album, folder: unc`\\nas@SSL\DavWWWRoot` }, { id: 'demo-album-1', tracks: [{ ...track, albumId: 'demo-album-1' }] },
    { id: 'ftp-album-1', sourceKind: 'local', tracks: [{ ...track, albumId: 'ftp-album-1' }] }]) assert.equal(isEditableAlbum(bad), false)
  for (const id of ['demo-track-1', 'ftp-1', 'onlinetrack-1', 'online-1', 'track/../x']) {
    assert.equal(isEditableAlbum({ ...album, tracks: [{ ...track, id, audioUrl: `/api/audio/${id}` }] }), false)
  }
  for (const audioUrl of ['', 'https://nas/audio', '//nas/audio', '/api/ftp/audio/track-1', '/api/audio/track-2', '/api/audio/track-1?x']) {
    assert.equal(isEditableAlbum({ ...album, tracks: [track, { ...track, audioUrl }] }), false)
  }
  for (const change of [{ _path: unc`\\nas\share\song` }, { albumId: 'album-2' }]) {
    assert.equal(isEditableAlbum({ ...album, tracks: [{ ...track, ...change }] }), false)
  }
})

test('snapshot editable flag can veto but never grant edits on its own', () => {
  const track = { id: 'track-1', audioUrl: '/api/audio/track-1' }
  const album = { id: 'album-1', sourceKind: 'local', tracks: [track] }
  assert.equal(isEditableAlbum({ ...album, editable: false }), false)
  assert.equal(isEditableAlbum({ ...album, editable: true, tracks: [{ ...track, editable: false }] }), false)
  assert.equal(isEditableAlbum({ ...album, editable: true, sourceKind: 'smb' }), false)
  assert.equal(isEditableAlbum({ ...album, editable: true }), true)
})

test('scan resolves only drive paths; ambiguous or failed resolution never unlocks a known mapping', async t => {
  const drive = 'Z:/Music'
  const offline = Object.assign(new Error('unavailable'), { code: 'ENOENT' })
  let target = drive
  const lookup = t.mock.fn(async root => {
    assert.equal(root, drive)
    if (target === null) throw offline
    return target
  })
  const run = t.mock.fn(async () => ({ stdout: '3\r\n', stderr: '' }))
  const options = { platform: 'win32', realpath: lookup, run, systemRoot: 'C:\\Windows' }
  const resolve = (root, previous) => resolveRootKind(root, previous, options)
  assert.equal(await resolve('//nas/share'), 'smb')
  assert.equal(await resolve('//nas@SSL/DavWWWRoot'), 'webdav')
  assert.equal(await resolveRootKind('/srv/Music', undefined, { ...options, platform: 'linux' }), 'local')
  assert.equal(await resolveRootKind(drive, undefined, { ...options, platform: 'darwin' }), 'local')
  assert.equal(lookup.mock.callCount(), 0)
  assert.equal(await resolve(drive), 'local')
  assert.equal(await resolve(drive, 'smb'), 'smb')
  assert.equal(await resolve(drive, 'webdav'), 'webdav')
  target = unc`\\?\UNC\nas\share\Music`
  assert.equal(await resolve(drive, 'local'), 'smb')
  target = unc`\\nas@SSL@8443\DavWWWRoot\Music`
  assert.equal(await resolve(drive), 'webdav')
  target = null
  assert.equal(await resolve(drive, 'webdav'), 'webdav')
  await assert.rejects(resolve(drive), { code: 'ENOENT' })
  await assert.rejects(resolve(drive, 'local'), { code: 'ENOENT' })
  assert.equal(run.mock.callCount(), 1)
})

test('drive probe isolates the letter, recognizes unchanged mappings and only reuses results in one operation', async t => {
  let type = '4'
  const run = t.mock.fn(async () => ({ stdout: type + '\r\n', stderr: '' }))
  const options = { run, platform: 'win32', systemRoot: 'C:\\Windows', realpath: async path => path, driveTypes: new Map() }
  const kinds = await Promise.all(["z:/曲库 'folder';$x", 'Z:/More'].map(path => resolveRootKind(path, 'local', options)))
  assert.deepEqual(kinds, ['smb', 'smb'])
  assert.equal(run.mock.callCount(), 1)
  const [exe, args, config] = run.mock.calls[0].arguments
  assert.equal(exe, unc`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`)
  assert.deepEqual(args, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', "[int]([System.IO.DriveInfo]::new('Z:\\').DriveType)"])
  assert.ok(config.windowsHide && config.timeout > 0 && config.timeout <= 5000 && !config.shell)
  for (type of ['2', '3', '5', '6']) {
    assert.equal(await resolveRootKind('Z:/Music', undefined, { ...options, driveTypes: new Map() }), 'local')
  }
  assert.equal(run.mock.callCount(), 5)
})

test('drive probe checks a second resolved drive and fails closed on unknown type, timeout or invalid configuration', async () => {
  const options = { platform: 'win32', systemRoot: 'C:\\Windows', realpath: async () => unc`\\?\Z:\Music` }
  const commands = []
  const run = async (_, args) => {
    commands.push(args.at(-1))
    return { stdout: commands.length === 1 ? '3' : '4', stderr: '' }
  }
  assert.equal(await resolveRootKind('D:/Music', 'local', { ...options, run }), 'smb')
  assert.equal(commands.length, 2)
  assert.ok(commands[0].includes('D:\\') && commands[1].includes('Z:\\'))
  const fail = { code: 'ERR_MUSIC_DRIVE_TYPE', status: 403 }
  for (const stdout of ['0', '1', '7', '', '3\n4', 'Fixed']) {
    const probe = async () => ({ stdout, stderr: '' })
    await assert.rejects(resolveRootKind('Z:/Music', 'local', { ...options, run: probe }), fail)
  }
  const timeout = async () => { throw new Error('synthetic timeout') }
  await assert.rejects(resolveRootKind('Z:/Music', undefined, { ...options, run: timeout }), fail)
  await assert.rejects(resolveRootKind('Z:/Music', undefined, { ...options, run, systemRoot: '//invalid' }), fail)
  await assert.rejects(resolveRootKind('Z:/Music', undefined, { ...options, run, realpath: async () => '' }), fail)
  assert.equal(commands.length, 2)
})
