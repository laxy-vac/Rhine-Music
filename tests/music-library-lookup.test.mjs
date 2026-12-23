import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMusicServer } from '../scripts/music-server.mjs'
import { pollLocalLibrary } from '../src/music-library-sync.ts'

test('SQLite catalog, conditional refresh, external rules, reorder and restart', async t => {
  const parent = path.resolve(import.meta.dirname, '../.tools')
  await fs.mkdir(parent, { recursive:true })
  const dir = await fs.mkdtemp(path.join(parent,'test-catalog-'))
  const root = path.join(dir,'audio')
  let server
  const close = async () => {
    if (!server?.listening) return
    const closed = once(server,'close')
    server.close(); server.closeAllConnections(); await closed
  }
  t.after(async () => {
    await close()
    if (path.dirname(dir) === parent && path.basename(dir).startsWith('test-catalog-') && await fs.realpath(dir) === dir)
      await fs.rm(dir,{recursive:true,force:true})
  })
  const start = async () => {
    const app = await createMusicServer({dataDir:dir,defaultRoots:[root],autoScan:false})
    server = app.server
    server.listen(0,'127.0.0.1');await once(server,'listening')
    return app
  }
  const get = async url => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`)
    assert.equal(response.status,200);return response.json()
  }
  const {store,ftp} = await start()
  const empty = await pollLocalLibrary(get)
  store.index.albums = ['first','last'].map(id=>({id,title:id,artist:'A',_root:root,rawGenres:[],
    tracks:[{id,albumId:id,_path:path.join(root,id+'.flac')}]}))
  await store.saveIndex()
  assert.equal(store.lookup.source,store.index.albums)
  const full = await pollLocalLibrary(get,empty)
  assert.equal(full.albums.length,2);assert(!('_path' in full.albums[0].tracks[0]))
  store.scanStatus.running=true
  const status = await pollLocalLibrary(get,full)
  assert.equal(status.albums,full.albums);assert.equal(status.scan.running,true)
  store.scanStatus.running=false
  const rules=structuredClone(store.rules);rules.albumOverrides.last='jazz'
  await fs.writeFile(path.join(dir,'genre-rules.json'),JSON.stringify(rules))
  const changed=await pollLocalLibrary(get,status)
  assert.equal(changed.albums[1].genreId,'jazz')
  ftp.index=[{id:'ftp-album-test',tracks:[]}];await ftp.saveIndex()
  const remote=await pollLocalLibrary(get,changed);assert.equal(remote.albums.length,3)
  store.index.albums=store.index.albums.toReversed();await store.saveIndex()
  assert.equal(store.findTrack('last').album,store.index.albums[0])
  assert.equal(store.trackFile('first').path,path.join(root,'first.flac'))
  await store.updateConfig({roots:[]});assert.equal(store.trackFile('first'),null)
  await store.updateConfig({roots:[root]})
  await close()
  const reopened=await start();assert.equal(reopened.store.lookup.source,reopened.store.index.albums)
  assert.equal(reopened.store.findAlbum('first'),reopened.store.index.albums[1])
  assert.notEqual((await pollLocalLibrary(get,remote)).catalogRevision,remote.catalogRevision)
  await close()
  await fs.writeFile(path.join(dir,'library-lookup-v1.sqlite'),'not a database')
  const fallback=await start();assert(fallback.store.lookup.disabled)
  assert.equal(fallback.store.trackFile('first').path,path.join(root,'first.flac'))
  assert.equal(await fs.readFile(path.join(dir,'library-lookup-v1.sqlite'),'utf8'),'not a database')
})
