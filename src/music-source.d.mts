export type NetworkRootKind = 'smb' | 'webdav'
export type LibraryRootKind = 'local' | NetworkRootKind
export type MusicSourceKind = LibraryRootKind | 'ftp' | 'online'

interface SourceEntry {
  sourceKind?: MusicSourceKind
  editable?: boolean
  id?: string
  audioUrl?: string
  folder?: string
  _root?: string
  _path?: string
}

export declare function rootSourceKind(path: string): LibraryRootKind
export declare function normalizeNetworkRoot(kind: NetworkRootKind, input: string): string
export declare function sourceKindOf(entry: SourceEntry): MusicSourceKind
export declare function canRequestPlayback(album: (SourceEntry & { tracks: readonly unknown[]; offline?: boolean }) | undefined | null): boolean
export declare function isEditableAlbum(album: (SourceEntry & {
  tracks: readonly (SourceEntry & { albumId?: string })[]
}) | null | undefined): boolean
