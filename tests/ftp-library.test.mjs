import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { FtpLibrary, ftpConfig } from '../scripts/ftp-library.mjs'
import { AUDIO_METADATA_VERSION } from '../scripts/read-audio-metadata.mjs'

const config = { host:'archive.invalid', user:'fixture-user', password:'fixture-only', port:990, secure:'implicit', root:'/fixture-root' }
const root = config.root, folder = `${root}/合成 专辑`, song = `${folder}/01.flac`
const item = (name,extra = {}) => ({ name, isFile:true, size:4, rawModifiedAt:'stamp-1', ...extra })
const directory = name => ({ name,isDirectory:true })
const hash = (...values) => createHash('sha256').update(values.join('\0')).digest('hex')
const busy = { status:409 }
const gate = () => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  return { entered:entered.promise, release:release.resolve, wait:() => { entered.resolve(); return release.promise } }
}

// No FTP sockets, audio encoders, decoders or user data. The cache contains
// four-byte text markers or synthetic images, the parser returns tag fixtures.
async function fixture(t,setup) {
  const parent = path.resolve(import.meta.dirname,'../.tools')
  await fs.mkdir(parent,{ recursive:true })
  const dataDir = await fs.mkdtemp(path.join(parent,'test-ftp-index-'))
  const opened = [], calls = [], parsed = []
  const origin = {
    tree:new Map([[root,[item('single.mp3'),directory('合成 专辑')]],[folder,[item('12.flac'),item('01.flac')]]]),
    bytes:'text', pictures:new Map(), tags:() => ({ common:{} }),
  }
  setup?.(origin)
  function createClient(timeout,options) {
    assert.equal(timeout,20_000)
    assert.equal(options.allowSeparateTransferHost,false)
    const closed = Promise.withResolvers()
    let cwd
    return {
      async access(connection) {
        calls.push('access'); cwd = connection.root
        await origin.access?.(connection)
      },
      async cd(dir) { cwd = dir },
      async list(dir = cwd) {
        calls.push(`list:${dir}`)
        await origin.list?.(dir)
        if (!origin.tree.has(dir)) throw new Error('unexpected directory')
        return structuredClone(origin.tree.get(dir))
      },
      async size(remote) {
        calls.push(`size:${remote}`)
        return origin.tree.get(path.posix.dirname(remote)).find(file => file.name === path.posix.basename(remote)).size
      },
      async downloadTo(stream,remote) {
        calls.push(`read:${remote}`)
        const bytes = origin.pictures.get(remote) ?? origin.bytes
        await origin.transfer?.(remote,closed.promise)
        await pipeline([Buffer.from(bytes)],stream)
      },
      close() { calls.push('close'); closed.resolve() },
    }
  }
  async function open() {
    const ftp = await new FtpLibrary({ dataDir,createClient,parseFile:async file => {
      const marker = await fs.readFile(file,'utf8')
      parsed.push(marker)
      return origin.tags(marker)
    } }).init()
    opened.push(ftp)
    return ftp
  }
  t.after(async () => {
    for (const ftp of opened) ftp.close()
    assert.equal(path.dirname(dataDir),parent)
    assert.match(path.basename(dataDir),/^test-ftp-index-/)
    assert.equal(await fs.realpath(dataDir),dataDir)
    await fs.rm(dataDir,{ recursive:true,force:true,maxRetries:3,retryDelay:40 })
  })
  const ftp = await open()
  await ftp.configure(config)
  await ftp.scanTask
  assert.equal(ftp.status().tracks,3)
  const album = ftp.snapshot().find(entry => entry.folder === '合成 专辑')
  const id = album.tracks[0].id
  return { ftp,open,origin,calls,parsed,album,id,indexFile:path.join(ftp.dataDir,'index.json') }
}

test('legacy connection, album and track IDs; selection and polling stay entirely in memory',async t => {
  const { ftp,album,id,calls,parsed } = await fixture(t)
  assert.equal(ftpConfig({ ...config,password:undefined },config).password,config.password)
  assert.equal(ftpConfig({ ...config,password:undefined,host:'other.invalid' },config).password,'')
  for (const secure of [false,true,'implicit']) assert.equal(ftpConfig({ ...config,secure }).secure,secure)
  for (const overrides of [{ host:'ftp://bad.invalid' },{ root:'/../escape' },{ port:0 },{ secure:'other' }]) {
    assert.throws(() => ftpConfig({ ...config,...overrides }),{ status:400 })
  }
  const source = hash(config.host,String(config.port),config.user,root,String(config.secure))
  assert.equal(album.id,`ftp-album-${hash(source,folder,'').slice(0,32)}`)
  assert.equal(id,`ftp-${hash(source,song).slice(0,40)}`)
  assert.equal(ftp.snapshot()[0].id,`ftp-album-${hash(source,root,'single.mp3').slice(0,32)}`)
  assert.deepEqual(album.tracks.map(track => track.title),['01','12'])
  assert.equal(album.sourceKind,'ftp'); assert.equal(album.tracks[0].sourceKind,'ftp')
  assert.equal(album.genreId,'unclassified'); assert.deepEqual(album.rawGenres,[])
  assert.equal(album.tracks[0].audioUrl,`/api/ftp/audio/${id}`)
  assert.doesNotMatch(JSON.stringify(ftp.snapshot()),/fixture-|archive\.invalid|_remote|_size|_metadata|_unique|_modified/)
  assert.doesNotMatch(JSON.stringify(ftp.status()),/fixture-only/)
  assert.equal(ftp.status().passwordSet,true)
  const before = calls.length, view = ftp.snapshot(), revision = ftp.catalogRevision
  const index = ftp.index
  ftp.index = new Proxy(index,{ get(target,key) {
    assert.equal(key,'length','polling must not traverse the full library')
    return target.length
  } })
  const probes = ['stat','readdir','readFile','writeFile','open','access','mkdir','realpath'].map(name =>
    t.mock.method(fs,name,() => { throw new Error(`selection attempted ${name}`) }))
  try {
    for (let i=0;i<20;i++) {
      assert.equal(ftp.status().tracks,3); assert.equal(ftp.snapshot(),view)
      assert.equal(ftp.track(id).albumId,album.id); assert.equal(ftp.albumSnapshot(album.id),album)
      assert.equal(ftp.trackFile(id).allowedRoot,ftp.cacheDir); assert.equal(ftp.artworkFile(album.id),null)
      assert.equal(ftp.albumSnapshot('absent'),null); assert.equal(ftp.trackFile('absent'),null)
    }
    assert.ok(probes.every(probe => !probe.mock.callCount()))
  } finally { t.mock.restoreAll(); ftp.index = index }
  assert.equal(calls.length,before); assert.equal(parsed.length,0)
  await ftp.scan()
  assert.equal(ftp.catalogRevision,revision); assert.equal(ftp.snapshot(),view)
  assert.throws(() => { view[0].tracks[0].title = 'mutation' },TypeError)
})

test('playback enriches one immutable album, persists tags and reuses cached bytes offline',async t => {
  const { ftp,open,origin,calls,parsed,album,id } = await fixture(t)
  const previous = ftp.snapshot()
  origin.tags = () => ({
    common:{ title:'标签标题',album:'标签专辑',genre:['Jazz; R&B/Soul','Jazz'],year:2017,disk:{ no:2 },
      replaygain_track_gain:'-4 dB',picture:[{format:'image/png',data:Buffer.from('image-placeholder')}] },
    native:{ text:[{id:'ARTIST',value:['主唱 feat. 嘉宾','AC/DC']},{id:'ALBUMARTIST',value:'歌手甲 / 歌手乙'}] },
    format:{ duration:12.25,lossless:true,sampleRate:48000 },
  })
  const [file,twin] = await Promise.all([ftp.ensure(id),ftp.ensure(id)])
  assert.deepEqual(file,twin); assert.equal(calls.filter(call => call === `read:${song}`).length,1)
  const view = ftp.albumSnapshot(album.id), track = view.tracks[0]
  assert.notEqual(ftp.snapshot(),previous); assert.equal(ftp.snapshot()[0],previous[0]); assert.equal(album.title,'合成 专辑')
  assert.equal(view.title,'标签专辑'); assert.equal(track.title,'标签标题')
  assert.deepEqual(view.artists,['歌手甲','歌手乙']); assert.deepEqual(track.artists,['主唱','嘉宾','AC/DC'])
  assert.deepEqual(view.rawGenres,['Jazz','R&B/Soul']); assert.deepEqual(track.rawGenres,view.rawGenres)
  assert.equal(view.year,2017); assert.equal(track.year,2017); assert.equal(view.discCount,2)
  assert.equal(track.replayGain.trackGainDb,-4); assert.equal(track.duration,12.25)
  assert.equal(await fs.readFile(ftp.artworkFile(album.id).path,'utf8'),'image-placeholder')
  assert.match(view.coverUrl,/^\/api\/ftp\/artwork\/ftp-album-[a-f0-9]{32}\?v=[a-f0-9]{64}\.png$/)
  const before = calls.length
  origin.access = () => { throw new Error('offline') }
  assert.deepEqual(await ftp.ensure(id),file)
  const restored = await open()
  assert.deepEqual(restored.snapshot(),ftp.snapshot()); assert.deepEqual(await restored.ensure(id),file)
  assert.equal(calls.length,before); assert.deepEqual(parsed,['text'])
  await restored.clearCache()
  assert.equal(restored.artworkFile(album.id),null); assert.equal(restored.albumSnapshot(album.id).coverUrl,undefined)
  assert.equal(restored.albumSnapshot(album.id).year,2017); assert.equal(calls.length,before)
  assert.deepEqual(await fs.readdir(ftp.cacheDir),[])
})

test('old cached metadata upgrades locally on playback, never on selection or restart',async t => {
  const { ftp,open,indexFile,origin,calls,parsed,id,album } = await fixture(t)
  const index = JSON.parse(await fs.readFile(indexFile,'utf8'))
  const record = index.albums.find(entry => entry.id === album.id).tracks[0]
  record._metadata = { version:AUDIO_METADATA_VERSION,track:{ title:'legacy',artist:'甲 / 乙' },
    album:'legacy album',albumArtist:'甲 / 乙',cover:{file:`${'a'.repeat(64)}.jpg`,mime:'image/jpeg'} }
  await fs.writeFile(indexFile,JSON.stringify(index))
  const file = ftp.trackFile(id)
  assert.equal(path.basename(file.path),`${hash(index.source,song,'4','stamp-1')}.flac`)
  await fs.mkdir(ftp.cacheDir); await fs.writeFile(file.path,'mock')
  const before = calls.length, reopened = await open()
  assert.equal(reopened.artworkFile(album.id),null); assert.equal(reopened.track(id).title,'legacy')
  assert.deepEqual(reopened.albumSnapshot(album.id).artists,['甲','乙']); assert.deepEqual(parsed,[])
  origin.tags = () => ({ common:{ title:'upgraded',artist:'甲 / 乙',date:'2004-07-25',genre:['Rock'] } })
  await reopened.ensure(id)
  assert.equal(reopened.track(id).year,2004); assert.deepEqual(reopened.albumSnapshot(album.id).rawGenres,['Rock'])
  assert.equal(calls.length,before); assert.deepEqual(parsed,['mock'])
})

test('failed, partial, empty or unpersistable scans keep the last complete catalog and redact replies',async t => {
  const { ftp,open,origin,indexFile } = await fixture(t)
  const before = ftp.snapshot(), revision = ftp.catalogRevision, stored = await fs.readFile(indexFile,'utf8')
  const original = origin.tree.get(root)
  origin.list = dir => { if (dir === folder) throw Object.assign(new Error('fixture-only /private'),{status:503}) }
  await assert.rejects(ftp.scan(),{status:502})
  assert.doesNotMatch(ftp.status().scan.error,/fixture-only|private/)
  assert.equal(ftp.snapshot(),before); assert.equal(ftp.status().scan.running,false)
  origin.list = undefined
  for (const entries of [[],[item('x.mp3'),item('x.mp3')],[item('x.flac',{size:NaN})]]) {
    origin.tree.set(root,entries)
    await assert.rejects(ftp.scan(),{status:502})
    assert.equal(ftp.snapshot(),before)
  }
  origin.tree.set(root,[...original,item('new.wav')])
  t.mock.method(fs,'rename',async () => { throw Object.assign(new Error('fixture-only /private'),{code:'EIO'}) })
  try { await assert.rejects(ftp.scan(),{status:500}) } finally { t.mock.restoreAll() }
  assert.doesNotMatch(ftp.status().scan.error,/fixture-only|private/)
  assert.equal(ftp.catalogRevision,revision); assert.equal(ftp.snapshot(),before)
  assert.equal(await fs.readFile(indexFile,'utf8'),stored); assert.deepEqual((await open()).snapshot(),before)
  assert.ok(!(await fs.readdir(ftp.dataDir)).some(name => name.endsWith('.tmp')))
  await ftp.scan(); assert.equal(ftp.status().tracks,4)
})

test('same path, size and date but new FTP unique ID cannot join or overwrite an older transfer',async t => {
  const { ftp,origin,id,parsed } = await fixture(t)
  const hold = gate(), oldPath = ftp.trackFile(id).path
  origin.transfer = hold.wait
  const old = ftp.ensure(id)
  await hold.entered
  try {
    await assert.rejects(ftp.disconnect(),busy); await assert.rejects(ftp.clearCache(),busy)
    await assert.rejects(ftp.configure(config),busy)
    origin.tree.get(folder)[1].uniqueID = 'new-instance'; origin.bytes = 'new!'; origin.transfer = undefined
    await ftp.scan()
    assert.notEqual(ftp.trackFile(id).path,oldPath)
    await ftp.ensure(id)
  } finally { hold.release() }
  await assert.rejects(old,busy)
  assert.equal(ftp.status().connected,true); assert.deepEqual(parsed,['new!'])
  assert.deepEqual(await fs.readdir(ftp.cacheDir),[path.basename(ftp.trackFile(id).path)])
})

test('a late tag read cannot replace newer metadata or a cover; a slow scan keeps concurrent tags',async t => {
  const { ftp,open,origin,album,id } = await fixture(t)
  const parse = gate()
  origin.tags = async marker => {
    if (marker === 'text') await parse.wait()
    return { common:{ title:marker,genre:[marker],picture:[{format:'image/jpeg',data:Buffer.from(marker)}] } }
  }
  const old = ftp.ensure(id)
  await parse.entered
  try {
    origin.tree.get(folder)[1].rawModifiedAt = 'stamp-2'; origin.bytes = 'next'
    await ftp.scan(); await ftp.ensure(id)
  } finally { parse.release() }
  await assert.rejects(old,busy)
  assert.equal(ftp.track(id).title,'next'); assert.deepEqual(ftp.albumSnapshot(album.id).rawGenres,['next'])
  assert.equal(await fs.readFile(ftp.artworkFile(album.id).path,'utf8'),'next')
  const listing = gate()
  origin.tree.get(root).push(directory('later')); origin.tree.set(`${root}/later`,[item('late.mp3')])
  origin.list = dir => dir === `${root}/later` ? listing.wait() : undefined
  const scanning = ftp.scan()
  await listing.entered
  try { origin.bytes = 'more'; await ftp.ensure(album.tracks[1].id) } finally { listing.release() }
  await scanning
  assert.deepEqual(ftp.albumSnapshot(album.id).rawGenres,['next','more'])
  assert.deepEqual((await open()).snapshot(),ftp.snapshot())
})

test('changed remote data, short reads and untrusted transfer errors never become cache hits',async t => {
  const { ftp,origin,id,parsed } = await fixture(t)
  origin.transfer = () => { origin.tree.get(folder)[1].rawModifiedAt = 'stamp-2' }
  await assert.rejects(ftp.ensure(id),busy)
  origin.transfer = undefined; origin.bytes = 'bad'
  await assert.rejects(ftp.ensure(id),{status:502})
  origin.transfer = () => { throw Object.assign(new Error('fixture-only /private'),{status:418}) }
  await assert.rejects(ftp.ensure(id),error => error.status === 502 && !/fixture-only|private/.test(error.message))
  assert.deepEqual(parsed,[]); assert.deepEqual(await fs.readdir(ftp.cacheDir),[])
  assert.equal(ftp.reservedBytes,0); assert.equal(ftp.clients.size,0)
})

test('connection changes are serialized and a different source cannot expose or erase the prior index on failure',async t => {
  const { ftp,origin,id,indexFile } = await fixture(t)
  const switching = gate(), before = ftp.snapshot(), stored = await fs.readFile(indexFile,'utf8')
  origin.access = switching.wait
  const change = ftp.configure({ ...config,host:'other.invalid' })
  await switching.entered
  try {
    await assert.rejects(ftp.configure(config),busy); await assert.rejects(ftp.scan(),busy)
    await assert.rejects(ftp.ensure(id),busy); await assert.rejects(ftp.disconnect(),busy)
    assert.equal(ftp.snapshot(),before)
    origin.list = dir => { if (dir === folder) throw new Error('fixture-only /private') }
  } finally { switching.release() }
  await change; await assert.rejects(ftp.scanTask,{status:502})
  assert.deepEqual(ftp.snapshot(),[]); assert.equal(ftp.trackFile(id),null)
  assert.equal(await fs.readFile(indexFile,'utf8'),stored)
  origin.access = undefined; origin.list = undefined
  await ftp.configure(config); await ftp.scanTask; assert.deepEqual(ftp.snapshot(),before)
  await ftp.disconnect(); assert.equal(ftp.status().configured,false); assert.deepEqual(ftp.snapshot(),[])
})

test('latest play cancels obsolete transfers without cancelling a shared consumer or opening a third client',async t => {
  const { ftp,origin,id,album,calls,parsed } = await fixture(t)
  const second = album.tracks[1].id, latest = ftp.snapshot()[0].tracks[0].id
  const a = new AbortController(), b = new AbortController(), both = Promise.withResolvers()
  let current = true, inFlight = 0, peak = 0
  const jobs = [], readJob = ftp.readJob.bind(ftp)
  t.mock.method(ftp,'readJob',(...args) => { const task = readJob(...args); jobs.push(task); return task })
  origin.transfer = async (remote,closed) => {
    peak = Math.max(peak,++inFlight)
    if (inFlight === 2) both.resolve()
    try {
      if (remote.endsWith('single.mp3')) return
      await closed
      throw new Error('simulated socket closed')
    } finally { inFlight-- }
  }
  const first = assert.rejects(ftp.ensure(id,{signal:a.signal}),busy)
  const shared = assert.rejects(ftp.ensure(id,{isCurrent:() => current}),busy)
  const other = assert.rejects(ftp.ensure(second,{signal:b.signal}),busy)
  await both.promise
  a.abort(); await first
  assert.equal(ftp.clients.size,2,'preload still has an interested subscriber')
  current = false
  const play = ftp.ensure(latest,{isCurrent:() => true})
  b.abort()
  await Promise.all([shared,other,play,...jobs])
  assert.equal(peak,2); assert.equal(calls.filter(call => call === `read:${song}`).length,1)
  assert.deepEqual(parsed,['text']); assert.equal(ftp.status().connected,true)
  assert.equal(ftp.activeReads,0); assert.equal(ftp.downloads,0); assert.equal(ftp.reservedBytes,0)
  assert.deepEqual(await fs.readdir(ftp.cacheDir),[path.basename(ftp.trackFile(latest).path)])
  const before = calls.length
  await assert.rejects(ftp.ensure(id,{signal:a.signal}),busy)
  await assert.rejects(ftp.ensure(id,{isCurrent:() => false}),busy)
  assert.equal(calls.length,before)
})

test('bounded FIFO waits behind two unlabelled transfers, coalesces duplicate requests and rechecks after a rescan',async t => {
  const { ftp,origin,album,calls } = await fixture(t)
  const added = Array.from({length:9},(_,i) => item(`added-${i}.mp3`))
  origin.tree.get(root).push(...added)
  await ftp.scan()
  const ids = ftp.snapshot().filter(entry => entry.folder === '/').map(entry => entry.tracks[0].id)
  const hold = gate(), full = Promise.withResolvers(), download = ftp.download.bind(ftp)
  t.mock.method(ftp,'download',(...args) => {
    const task = download(...args)
    if (ftp.waiting.size === 8) full.resolve()
    return task
  })
  let count = 0
  const entered = Promise.withResolvers()
  origin.transfer = async remote => {
    if (path.posix.dirname(remote) !== folder) return
    if (++count === 2) entered.resolve()
    await hold.wait()
    if (remote === song) throw new Error('first transfer failed')
  }
  const first = assert.rejects(ftp.ensure(album.tracks[0].id),{status:502})
  const second = ftp.ensure(album.tracks[1].id)
  await entered.promise
  const aborter = new AbortController()
  const cancelled = assert.rejects(ftp.ensure(ids[0],{signal:aborter.signal}),busy)
  const stale = assert.rejects(ftp.ensure(ids[1]),busy)
  const waiting = ids.slice(2,8).map(id => ftp.ensure(id))
  const duplicate = ftp.ensure(ids[2])
  await full.promise
  try {
    assert.equal(ftp.downloads,2); assert.equal(ftp.clients.size,2)
    await assert.rejects(ftp.ensure(ids[8]),{status:429})
    aborter.abort(); await cancelled
    assert.equal(ftp.waiting.size,7)
    waiting.push(ftp.ensure(ids[9]))
    added[0].rawModifiedAt = 'changed'
    await ftp.scan()
    await assert.rejects(ftp.disconnect(),busy)
  } finally { hold.release() }
  await Promise.all([first,second,stale,duplicate,...waiting])
  assert.equal(calls.filter(call => call === `read:${root}/added-1.mp3`).length,1)
  assert.ok(!calls.includes(`read:${root}/added-0.mp3`)); assert.ok(!calls.includes(`read:${root}/single.mp3`))
  assert.equal(ftp.waiting.size,0); assert.equal(ftp.activeReads,0); assert.equal(ftp.downloads,0)
  assert.equal(ftp.clients.size,0); assert.equal(ftp.reservedBytes,0)
})

test('legacy index without unique accepts stable MLSD identifiers but never a changed stamp or mid-transfer replacement',async t => {
  const { ftp,origin,open,indexFile,id,album,calls,parsed } = await fixture(t)
  const index = JSON.parse(await fs.readFile(indexFile,'utf8'))
  const stored = index.albums.find(entry => entry.id === album.id).tracks[0]
  assert.equal(stored._unique,null)
  delete stored._unique
  stored._metadata = {version:AUDIO_METADATA_VERSION,track:{ title:'old',rawGenres:['old'] }}
  await fs.writeFile(indexFile,JSON.stringify(index))
  const legacy = await open(), entry = origin.tree.get(folder)[1]
  entry.uniqueID = 'object-1'; entry.rawModifiedAt = 'changed'
  await assert.rejects(legacy.ensure(id),busy)
  assert.ok(!calls.includes(`read:${song}`))
  entry.rawModifiedAt = 'stamp-1'
  origin.transfer = () => { entry.uniqueID = 'object-2' }
  await assert.rejects(legacy.ensure(id),busy)
  assert.deepEqual(await fs.readdir(ftp.cacheDir),[]); assert.deepEqual(parsed,[])
  origin.transfer = undefined
  origin.tags = () => ({common:{title:'fresh'}})
  const cached = await legacy.ensure(id), before = calls.length
  assert.equal(legacy.track(id).title,'fresh')
  assert.deepEqual(await legacy.ensure(id),cached); assert.equal(calls.length,before)
  await legacy.scan()
  assert.notEqual(legacy.trackFile(id).path,cached.path)
  entry.uniqueID = 'object-3'
  await assert.rejects(legacy.ensure(id),busy)
  delete entry.uniqueID
  await assert.rejects(legacy.ensure(id),busy)
  await legacy.scan()
  assert.notEqual(legacy.trackFile(id).path,cached.path,'losing an established UID must not revive the legacy key')
})

test('a complete cache hit can play offline even when optional tag or cover migration cannot be saved',async t => {
  const { ftp,open,origin,calls,id,album,indexFile } = await fixture(t)
  const index = JSON.parse(await fs.readFile(indexFile,'utf8'))
  index.albums.find(entry => entry.id === album.id).tracks[0]._metadata = {
    version:AUDIO_METADATA_VERSION,track:{title:'legacy'}
  }
  const bytes = JSON.stringify(index)
  await fs.writeFile(indexFile,bytes)
  const file = ftp.trackFile(id)
  await fs.mkdir(ftp.cacheDir); await fs.writeFile(file.path,'mock')
  const offline = await open(), view = offline.snapshot(), before = calls.length
  origin.access = () => { throw new Error('offline') }
  origin.tags = () => ({common:{ title:'new title',genre:['Jazz'],picture:[{format:'image/png',data:Buffer.from('image')}] }})
  const rename = fs.rename
  for (const destination of ['.png','index.json']) {
    t.mock.method(fs,'rename',async (from,to) => {
      if (to.endsWith(destination)) throw Object.assign(new Error('fixture-only'),{code:'ENOSPC'})
      return rename(from,to)
    })
    try { assert.deepEqual(await offline.ensure(id),file) } finally { t.mock.restoreAll() }
    assert.match(offline.status().metadataWarning,/写入权限/)
    assert.doesNotMatch(offline.status().metadataWarning,/fixture-only/)
    assert.equal(offline.snapshot(),view); assert.equal(offline.track(id).title,'legacy')
    assert.equal(await fs.readFile(indexFile,'utf8'),bytes)
  }
  assert.deepEqual(await offline.ensure(id),file)
  assert.equal(offline.status().metadataWarning,undefined); assert.equal(offline.track(id).title,'new title')
  assert.equal(calls.length,before); assert.equal(offline.reservedBytes,0)
})

// Signature fixtures, not encoded music or a decoder/renderer acceptance test.
const jpeg = Buffer.from('ffd8ffe000104a464946000101000001','hex')
const png = Buffer.from('89504e470d0a1a0a0000000d49484452','hex')
const webp = Buffer.from('RIFF\x08\0\0\0WEBPVP8L','latin1')
function addPicture(origin,directory,name,bytes,extra) {
  const picture = item(name,{size:bytes.length,...extra})
  origin.tree.get(directory).push(picture)
  origin.pictures.set(`${directory}/${name}`,bytes)
  return picture
}

test('import fetches just the preferred folder picture; restart, browsing, unchanged scan and playback reuse it',async t => {
  const coverPath = `${folder}/COVER.JPEG`
  const { ftp,open,origin,calls,parsed,id,album } = await fixture(t,source => {
    addPicture(source,root,'cover.png',png)
    addPicture(source,root,'single.png',png)
    addPicture(source,folder,'front.webp',webp)
    addPicture(source,folder,'COVER.JPEG',jpeg,{uniqueID:'first'})
  })
  const transfers = () => calls.filter(call => call.startsWith('read:'))
  assert.deepEqual(transfers(),[`read:${coverPath}`]); assert.deepEqual(parsed,[])
  assert.equal(ftp.snapshot()[0].coverUrl,undefined)
  assert.match(album.coverUrl,/\.jpg$/); assert.equal(ftp.artworkFile(album.id).mime,'image/jpeg')
  assert.doesNotMatch(JSON.stringify(album),/fixture-root|COVER.JPEG|stamp|first/)
  assert.deepEqual(await fs.readFile(ftp.artworkFile(album.id).path),jpeg)
  const before = calls.length, restored = await open(), view = restored.snapshot()
  const probes = ['lstat','stat','readdir','readFile','writeFile','open','mkdir','realpath'].map(name =>
    t.mock.method(fs,name,() => { throw new Error(`browsing attempted ${name}`) }))
  try {
    assert.deepEqual(restored.albumSnapshot(album.id),album)
    assert.deepEqual(restored.artworkFile(album.id),ftp.artworkFile(album.id))
    assert.equal(restored.snapshot(),view); assert.equal(restored.track(id).albumId,album.id)
    assert.ok(probes.every(probe => !probe.mock.callCount()))
  } finally { t.mock.restoreAll() }
  assert.equal(calls.length,before)
  await restored.scan(); assert.equal(restored.snapshot(),view)
  assert.deepEqual(transfers(),[`read:${coverPath}`])
  origin.tags = () => ({ common:{title:'Tagged',picture:[{format:'image/png',data:png}]} })
  await restored.ensure(id)
  assert.equal(restored.albumSnapshot(album.id).coverUrl,album.coverUrl)
  assert.equal(restored.track(id).title,'Tagged')
  const changed = Buffer.from(jpeg); changed[15]++
  origin.pictures.set(coverPath,changed); origin.tree.get(folder).at(-1).uniqueID = 'second'
  await restored.scan()
  assert.notEqual(restored.albumSnapshot(album.id).coverUrl,album.coverUrl)
  assert.deepEqual(await fs.readFile(restored.artworkFile(album.id).path),changed)
  origin.tree.get(folder).splice(2)
  await restored.scan(); assert.equal(restored.artworkFile(album.id).mime,'image/png','fall back to the embedded cover')
  addPicture(origin,folder,'folder.webp',webp)
  await restored.scan(); assert.equal(restored.artworkFile(album.id).mime,'image/webp')
  await restored.clearCache()
  assert.equal(restored.artworkFile(album.id),null); assert.deepEqual(await fs.readdir(restored.cacheDir),[])
  const empty = await open(); assert.equal(empty.albumSnapshot(album.id).coverUrl,undefined)
  await empty.scan(); assert.equal(empty.artworkFile(album.id).mime,'image/webp')
  assert.deepEqual(transfers(),[`read:${coverPath}`,`read:${song}`,`read:${coverPath}`,`read:${folder}/folder.webp`,`read:${folder}/folder.webp`])
})

test('unsafe, ambiguous, unversioned and oversize pictures never transfer; optional failures cannot truncate the library',async t => {
  const { ftp,origin,calls,album } = await fixture(t)
  const listing = origin.tree.get(folder)
  for (const [name,extra] of [['../cover.png'],['folder.png',{isSymbolicLink:true}],['front.PNG',{link:'../other'}],
    ['cover.png',{size:8*1024*1024+1}],['cover.jpeg',{rawModifiedAt:''}],['front.jpg',{isFile:false}],
    ['cover.webp'],['cover.webp'],['FRONT.webp',{modifiedAt:new Date(NaN)}],['cover.png\r\nextra']]) {
    addPicture(origin,folder,name,png,extra)
  }
  await ftp.scan()
  assert.deepEqual(calls.filter(call => call.startsWith('read:')),[])
  assert.equal(ftp.artworkFile(album.id),null)
  listing.splice(2)
  const entry = addPicture(origin,folder,'front.png',png)
  origin.tree.get(root).push(directory('last')); origin.tree.set(`${root}/last`,[item('last.flac')])
  origin.list = dir => { if (dir === `${root}/last`) throw new Error('fixture-only') }
  await assert.rejects(ftp.scan(),{status:502})
  assert.equal(ftp.status().tracks,3); assert.equal(calls.some(call => call.startsWith('read:')),false)
  origin.list = undefined
  for (const bytes of [jpeg,png.subarray(0,14),Buffer.concat([png,png]),png]) {
    origin.pictures.set(`${folder}/front.png`,bytes)
    if (bytes === png) origin.transfer = () => { entry.uniqueID = 'replaced' }
    const result = await ftp.scan()
    assert.equal(result.scan.coverErrors,1); assert.equal(result.tracks,4)
    assert.equal(ftp.artworkFile(album.id),null); assert.equal(ftp.reservedBytes,0)
  }
  origin.transfer = () => { throw new Error('fixture-only') }
  const failed = await ftp.scan()
  assert.equal(failed.scan.coverErrors,1); assert.doesNotMatch(JSON.stringify(failed),/fixture-only/)
  origin.transfer = undefined
  await ftp.scan(); assert.equal(ftp.artworkFile(album.id).mime,'image/png')
  assert.equal(calls.some(call => call.startsWith('read:') && !call.endsWith('/front.png')),false)
})

test('cover budget counts unsuccessful transfers and measures disk usage only once per scan',async t => {
  const { ftp,origin,calls } = await fixture(t)
  const measure = t.mock.method(ftp,'cacheBytes')
  const entries = []
  for (let i=0;i<129;i++) {
    const name = `set-${i}`, dir = `${root}/${name}`
    origin.tree.get(root).push(directory(name)); origin.tree.set(dir,[item('song.mp3')])
    entries.push(addPicture(origin,dir,'cover.png',png,{size:8*1024*1024}))
  }
  const transfers = () => calls.filter(call => call.startsWith('read:')).length
  origin.transfer = () => { throw new Error('fixture-only') }
  await ftp.scan()
  assert.equal(transfers(),8,'64 MiB scan limit'); assert.equal(measure.mock.callCount(),1)
  assert.equal(ftp.status().scan.coverDeferred,121)
  for (const entry of entries) entry.size = png.length
  await ftp.scan()
  assert.equal(transfers(),8+128,'128 transfer scan limit'); assert.equal(measure.mock.callCount(),2)
  assert.equal(ftp.status().scan.coverDeferred,1)
  assert.equal(ftp.reservedBytes,0); assert.equal(ftp.status().tracks,132)
})

test('concurrent audio and scan artwork share the 4 GB ceiling, without blocking an already running play',async t => {
  const { ftp,origin,id,album,calls } = await fixture(t)
  addPicture(origin,folder,'cover.png',png)
  const hold = gate(), measure = t.mock.method(ftp,'cacheBytes',async () => 4_000_000_000-png.length)
  origin.transfer = remote => remote === song ? hold.wait() : undefined
  const play = ftp.ensure(id)
  await hold.entered
  try {
    await ftp.scan()
    assert.equal(ftp.artworkFile(album.id),null); assert.equal(measure.mock.callCount(),1)
    assert.deepEqual(calls.filter(call => call.startsWith('read:')),[`read:${song}`])
  } finally { hold.release() }
  await play; assert.equal(ftp.reservedBytes,0)
  t.mock.restoreAll(); await ftp.scan()
  assert.equal(ftp.artworkFile(album.id).mime,'image/png')
})
