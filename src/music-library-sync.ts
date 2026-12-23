import type { MusicLibrary } from "./music-types";

type CatalogStatus = Omit<MusicLibrary, "albums" | "genres"> & { unchanged: true; catalogRevision: string };

/** Reuse only the exact arrays the request was based on. Status and progress
 * are live even when neither the local nor the FTP catalog has changed. */
export async function pollLocalLibrary(request: <T>(url: string) => Promise<T>, previous?: MusicLibrary) {
  const revision = previous?.catalogRevision;
  const url = revision ? `/api/library?ifCatalog=${encodeURIComponent(revision)}` : "/api/library";
  const next = await request<MusicLibrary | CatalogStatus>(url);
  if (!("unchanged" in next)) return next;
  if (!previous || !revision || next.catalogRevision !== revision || next.unchanged !== true)
    return request<MusicLibrary>("/api/library");
  const { unchanged, ...status } = next;
  return { ...status, albums: previous.albums, genres: previous.genres };
}
