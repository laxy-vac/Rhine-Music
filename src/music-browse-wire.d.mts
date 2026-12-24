import type { MusicAlbum, MusicLibrary, MusicTrack } from './music-types'

type BrowseAlbum = Omit<MusicAlbum, 'tracks'> & { tracks: (MusicTrack | unknown[])[] }
export type BrowseWire = Omit<MusicLibrary, 'albums'> & { browseWire: 1; albums: BrowseAlbum[] }

export declare function encodeBrowse(data: MusicLibrary): BrowseWire
export declare function encodeBrowse<T extends { unchanged: true }>(data: T): T
export declare function decodeBrowse(data: MusicLibrary | BrowseWire): MusicLibrary
