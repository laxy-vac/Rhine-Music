// Browse v1 only. A row is either a complete JSON track (legacy or extended)
// or a positional array. Never infer a source or URL that wasn't there.
const required = ['id', 'title', 'artist', 'duration', 'format', 'browserPlayable', 'relativePath']
const columns = [
  ...required,
  'artists', 'trackNumber', 'discNumber', 'codec', 'bitsPerSample', 'sampleRate',
  'bitrate', 'numberOfChannels', 'lossless', 'editable', 'replayGain', 'coverUrl', 'year', 'rawGenres',
]
const known = new Set([...columns, 'albumId', 'sourceKind', 'audioUrl'])
const audioUrl = (kind, id) => kind === 'ftp' ? `/api/ftp/audio/${id}` : `/api/audio/${id}`

function pack(track, album) {
  if (typeof track.id !== 'string' || typeof album.id !== 'string' || typeof album.sourceKind !== 'string' ||
      track.albumId !== album.id || track.sourceKind !== album.sourceKind ||
      track.audioUrl !== audioUrl(album.sourceKind, track.id)) return track
  // null in a row means omitted. Keep explicit nulls (including non-finite
  // numbers serialized as null) and unknown fields intact in ordinary objects.
  for (const key in track) {
    const value = track[key]
    if (!known.has(key) || value === null || (typeof value === 'number' && !Number.isFinite(value))) return track
  }
  const row = columns.map(key => track[key] ?? null)
  for (let i = 0; i < required.length; i++) if (row[i] === null) return track
  return row
}

function unpack(row, album) {
  if (!Array.isArray(row)) return row
  if (row.length !== columns.length || typeof row[0] !== 'string' ||
      typeof album.id !== 'string' || typeof album.sourceKind !== 'string') throw new Error('Invalid browse track row')
  // Allocate the common fields together, adding only present optional tags.
  const [id, title, artist, duration, format, browserPlayable, relativePath] = row
  const track = { id, albumId: album.id, sourceKind: album.sourceKind, title, artist, duration,
    format, browserPlayable, relativePath, audioUrl: audioUrl(album.sourceKind, id) }
  for (let i = required.length; i < columns.length; i++) if (row[i] !== null) track[columns[i]] = row[i]
  return track
}

function mapTracks(albums, convert) {
  return albums.map(album => ({ ...album, tracks: album.tracks.map(track => convert(track, album)) }))
}

export function encodeBrowse(data) {
  if (data.unchanged) return data
  return { ...data, browseWire: 1, albums: mapTracks(data.albums, pack) }
}

export function decodeBrowse(data) {
  if (!Object.hasOwn(data, 'browseWire')) return data
  const { browseWire, ...library } = data
  if (browseWire !== 1) throw new Error('Unsupported browse wire version')
  library.albums = mapTracks(library.albums, unpack)
  return library
}
