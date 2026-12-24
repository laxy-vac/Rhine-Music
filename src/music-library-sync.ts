import type { MusicAlbum, MusicLibrary } from "./music-types";
import { decodeBrowse, type BrowseWire } from "./music-browse-wire.mjs";
import { isEditableAlbum, sourceKindOf } from "./music-source.mjs";

type CatalogStatus = Omit<MusicLibrary, "albums" | "genres"> & { unchanged: true; catalogRevision: string };

export const browseLibraryUrl = "/api/library?view=browse";
const wireLibraryUrl = `${browseLibraryUrl}&wire=1`;

/** Reuse only the exact arrays the request was based on. Status and progress
 * are live even when none of the private sources have changed. */
export async function pollLocalLibrary(request: <T>(url: string) => Promise<T>, previous?: MusicLibrary) {
  const revision = previous?.catalogRevision;
  const url = revision ? `${wireLibraryUrl}&ifCatalog=${encodeURIComponent(revision)}` : wireLibraryUrl;
  const next = await request<MusicLibrary | BrowseWire | CatalogStatus>(url);
  if (!("unchanged" in next)) return decodeBrowse(next);
  if (!previous || !revision || next.catalogRevision !== revision || next.unchanged !== true)
    return decodeBrowse(await request<MusicLibrary | BrowseWire>(wireLibraryUrl));
  const { unchanged, ...status } = next;
  return { ...status, albums: previous.albums, genres: previous.genres };
}

/** Covers, playback and the editor share an ID lookup, never a title lookup.
 * The online shelf may be open while the private program keeps playing. */
export class PrivateLibraryIndex {
  snapshot: MusicLibrary | undefined;
  readonly byId = new Map<string, MusicAlbum>();
  editable: MusicAlbum[] = [];
  trackCount = 0;
  hasRemote = false;

  publish(next: MusicLibrary) {
    if (next.albums !== this.snapshot?.albums) {
      this.byId.clear();
      this.trackCount = 0;
      this.hasRemote = false;
      this.editable = [];
      for (const album of next.albums) {
        this.byId.set(album.id, album);
        this.trackCount += album.tracks.length;
        this.hasRemote ||= sourceKindOf(album) !== "local";
        if (isEditableAlbum(album)) this.editable.push(album);
      }
    }
    this.snapshot = next;
  }
}

/** Fetch cold fields only on an explicit open. The key is the immutable
 * summary object, not just its ID: a new scan cannot inherit stale credits. */
export class AlbumDetails {
  private readonly recent = new Map<MusicAlbum, MusicAlbum>();
  private readonly pending = new WeakMap<MusicAlbum, Promise<MusicAlbum>>();

  peek(album: MusicAlbum) {
    return album.detailsDeferred ? this.recent.get(album) : album;
  }

  load(summary: MusicAlbum, revision: string | undefined, request: <T>(url: string) => Promise<T>) {
    const cached = this.peek(summary);
    if (cached) return Promise.resolve(cached);
    const pending = this.pending.get(summary);
    if (pending) return pending;
    const params = new URLSearchParams({ albumId: summary.id });
    if (revision) params.set("ifCatalog", revision);
    const read = request<{ album: MusicAlbum; catalogRevision?: string }>(`/api/library/album?${params}`)
      .then(({ album, catalogRevision }) => {
        if (album.id !== summary.id || sourceKindOf(album) !== sourceKindOf(summary) ||
            (revision && catalogRevision !== revision)) throw new Error("Catalog changed");
        // Detail must never swap the active track list or grant write access.
        const detail: MusicAlbum = { ...summary, detailsDeferred: false, description: album.description,
          descriptionSource: album.descriptionSource, localNote: album.localNote, producers: album.producers,
          introduction: album.introduction, online: album.online, automaticSelection: album.automaticSelection };
        if (this.recent.size >= 16) this.recent.delete(this.recent.keys().next().value!);
        this.recent.set(summary, detail);
        return detail;
      }).finally(() => this.pending.delete(summary));
    this.pending.set(summary, read);
    return read;
  }
}
