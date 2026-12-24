import content from "../content/archives.json" with { type: "json" };
import type { MusicAlbum, MusicGenre } from "./music-types";
import { leadMusicArtist, musicArtistKey, orderMusicAlbums, type MusicSortMode } from "./music-order.ts";
export { orderMusicAlbums, type MusicSortMode } from "./music-order.ts";

export interface ArchiveRecord {
  id: string;
  title: string;
  en: string;
  department: string;
  category: string;
  date: string;
  lead: string;
  clearance: string;
  abstract: string;
  findings: string[];
  source: string;
  album?: MusicAlbum;
}

export let records: ArchiveRecord[] = content.records;
export let categories = ["全部档案", ...content.categories];
export let archiveColumns = content.columns;
export let musicLibrary = false;
export let slotStride = 32;
let filesByColumn = archiveColumns.map((name) => records.flatMap((record, index) => record.category === name ? [index] : []));
let slotByRecord: number[] = [];

/** Replace the view model atomically; audio files and their metadata stay intact. */
export function setMusicAlbums(albums: MusicAlbum[], genres: MusicGenre[] = [], sortMode: MusicSortMode = "genre") {
  musicLibrary = true;
  const ordered = orderMusicAlbums(albums, sortMode);
  const usedGenres = new Set(ordered.map((album) => album.genreId));
  const names = new Map(genres.map((genre) => [genre.id, genre.name]));
  const genreIds = [...new Set([...genres.map(genre => genre.id).filter(id => usedGenres.has(id)), ...usedGenres])];
  const genreNames = genreIds.map((id) => names.get(id) ?? id ?? "未分类");
  categories = ["全部专辑", ...genreNames];
  records = ordered.map((album) => ({
    id: album.id, title: album.title, en: album.artist, department: album.artist,
    category: names.get(album.genreId) ?? album.genreId ?? "未分类",
    date: album.year ? String(album.year) : "年份未知", lead: album.artist,
    clearance: album.offline ? "音乐库离线" : `${album.tracks.length} 首歌曲`,
    abstract: album.folder, findings: album.rawGenres,
    source: album.online?.sourceUrl ?? "本地音乐库", album,
  }));
  if (sortMode === "artist") {
    const artists = new Map<string, { name: string; files: number[] }>();
    ordered.forEach((album, index) => {
      const key = musicArtistKey(album);
      let group = artists.get(key);
      if (!group) {
        group = { name: leadMusicArtist(album.artist, album.artists).replace(/\s+/g, " ") || "未知歌手", files: [] };
        artists.set(key, group);
      }
      group.files.push(index);
    });
    archiveColumns = [...artists.values()].map((group) => group.name);
    filesByColumn = [...artists.values()].map((group) => group.files);
  } else if (sortMode === "album") {
    archiveColumns = [];
    filesByColumn = [];
    for (let start = 0; start < ordered.length; start += 12) {
      const end = Math.min(start + 12, ordered.length);
      archiveColumns.push(`${String(start + 1).padStart(2, "0")}–${String(end).padStart(2, "0")}`);
      filesByColumn.push(Array.from({ length: end - start }, (_, offset) => start + offset));
    }
  } else {
    archiveColumns = genreNames;
    // Use stable genre IDs even when custom genres share a display name.
    const columns = new Map(genreIds.map(id => [id, [] as number[]]));
    ordered.forEach((album, index) => columns.get(album.genreId)!.push(index));
    filesByColumn = [...columns.values()];
  }
  slotStride = filesByColumn.reduce((stride, files) => Math.max(stride, files.length + 12), 32);
  slotByRecord = new Array(ordered.length);
  filesByColumn.forEach((files, lane) => files.forEach((index, offset) => {
    slotByRecord[index] = lane * slotStride + 12 + offset;
  }));
  return ordered;
}

export function columnFiles(lane: number) {
  return filesByColumn[lane] ?? [];
}
export function fileLocation(index: number) {
  const slot = slotByRecord[index];
  if (slot !== undefined) return { lane: Math.floor(slot / slotStride), row: slot % slotStride, slot };
  const lane = Math.max(0, filesByColumn.findIndex((files) => files.includes(index)));
  const row = 12 + Math.max(0, columnFiles(lane).indexOf(index));
  return { lane, row, slot: lane * slotStride + row };
}
export function fileAtSlot(slot: number) {
  const files = columnFiles(Math.floor(slot / slotStride));
  return files[Math.max(0, Math.min(files.length - 1, (slot % slotStride) - 12))] ?? -1;
}
