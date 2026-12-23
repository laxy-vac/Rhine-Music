import { createHash } from 'node:crypto'
import path from 'node:path'

// The JSON catalog is still authoritative. SQLite stores only IDs and offsets,
// never filenames, audio, credentials or a second editable copy of the metadata.
const APP_ID = 0x52484d31 // RHM1

export class MusicLibraryLookup {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'library-lookup-v1.sqlite')
  }

  bind(albums) {
    if (this.disabled || this.source === albums) return
    this.source = undefined
    try {
      if (!this.db) {
        if (!albums.length) return
        const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
        const db = this.db = new DatabaseSync(this.file, { allowExtension: false })
        db.exec('PRAGMA trusted_schema=OFF')
        const { application_id: id } = db.prepare('PRAGMA application_id').get()
        if (id !== APP_ID) {
          if (id || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) throw new Error('Unknown lookup database')
          db.exec(`BEGIN IMMEDIATE;
            CREATE TABLE catalog (singleton INTEGER PRIMARY KEY CHECK(singleton=1), layout TEXT NOT NULL);
            CREATE TABLE albums (id TEXT PRIMARY KEY, album_slot INTEGER NOT NULL) WITHOUT ROWID;
            CREATE TABLE tracks (id TEXT PRIMARY KEY, album_slot INTEGER NOT NULL, track_slot INTEGER NOT NULL) WITHOUT ROWID;
            PRAGMA application_id=${APP_ID}; COMMIT`)
        }
        this.albumQuery = db.prepare('SELECT album_slot FROM albums WHERE id=?')
        this.trackQuery = db.prepare('SELECT album_slot,track_slot FROM tracks WHERE id=?')
      }
      // Reuse the index across launches, metadata edits and rescans which do
      // not move any slots. A changed order is published in one transaction.
      const data = JSON.stringify(albums.map(a => [a.id, a.tracks.map(t => t.id)]))
      const layout = createHash('sha256').update(data).digest('hex')
      const db = this.db
      if (db.prepare('SELECT layout FROM catalog WHERE singleton=1').get()?.layout !== layout) {
        db.exec('BEGIN IMMEDIATE; DELETE FROM tracks; DELETE FROM albums')
        db.prepare(`INSERT INTO albums SELECT value ->> 0, key FROM json_each(?)`).run(data)
        db.prepare(`INSERT INTO tracks SELECT t.value, a.key, t.key
          FROM json_each(?) AS a, json_each(a.value, '$[1]') AS t`).run(data)
        db.prepare('INSERT OR REPLACE INTO catalog VALUES (1, ?)').run(layout)
        db.exec('COMMIT')
      }
      this.source = albums
    } catch (error) {
      this.fallback(error)
    }
  }

  // Validate every hit against the live source. On a miss or a stale/corrupt
  // index the caller can always use its original in-memory search.
  find(albums, id, track) {
    if (this.source !== albums || typeof id !== 'string') return
    try {
      const hit = (track ? this.trackQuery : this.albumQuery).get(id)
      if (!hit) return
      const album = albums[hit.album_slot]
      const item = track ? album?.tracks[hit.track_slot] : album
      if (item?.id === id) return { album, track: track ? item : undefined }
    } catch (error) {
      this.fallback(error)
    }
  }

  fallback(error) {
    // Closing an uncommitted SQLite transaction rolls it back. Never delete or
    // replace an unrecognized/corrupted database as part of recovery.
    console.warn('SQLite 曲库索引不可用，已回退到内存查找：', error.code ?? error.name)
    this.close()
  }

  close() {
    this.disabled = true
    this.source = undefined
    this.db?.close()
    this.db = undefined
  }
}
