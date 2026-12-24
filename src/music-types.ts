import type { LibraryRootKind, MusicSourceKind } from "./music-source.mjs";

/** Missing on older snapshots; clients still recognize legacy IDs and URLs. */
interface MusicOrigin {
  sourceKind?: MusicSourceKind;
  editable?: boolean;
}

/** JSON contract shared by the local music service and the visual interface. */
export interface MusicTrack extends MusicOrigin {
  id: string;
  albumId: string;
  title: string;
  artist: string;
  /** Ordered performers; the first value is the lead performer for grouping. */
  artists?: string[];
  coverUrl?: string;
  trackNumber?: number;
  discNumber?: number;
  duration: number;
  format: string;
  codec?: string;
  bitsPerSample?: number;
  sampleRate?: number;
  bitrate?: number;
  numberOfChannels?: number;
  lossless?: boolean;
  replayGain?: {
    trackGainDb?: number;
    albumGainDb?: number;
    trackPeak?: number;
    albumPeak?: number;
  };
  browserPlayable: boolean;
  audioUrl: string;
  relativePath: string;
}

export interface MusicProducer {
  name: string;
  role: string;
  source: "local" | "MusicBrainz" | "manual";
  trackTitle?: string;
  url?: string;
}

export interface MusicAlbum extends MusicOrigin {
  id: string;
  detailsDeferred?: boolean;
  hasDescription?: boolean;
  title: string;
  artist: string;
  artists?: string[];
  year?: number;
  discCount?: number;
  description?: string;
  descriptionSource?: {
    name: string;
    url?: string;
    kind?: "manual" | "online";
    sourceId?: string;
    selection?: "auto" | "manual";
    checkedAt?: string;
    license?: string;
  };
  automaticSelection?: { sourceId: string; title: string; artist: string; url?: string };
  localNote?: string;
  introduction?: {
    status: "unqueried" | "matched" | "not-found" | "uncertain" | "error";
    checkedAt?: string;
    error?: string;
    candidateUrl?: string;
  };
  genreId: string;
  rawGenres: string[];
  folder: string;
  coverUrl?: string;
  tracks: MusicTrack[];
  producers: MusicProducer[];
  offline: boolean;
  online?: {
    status: "unqueried" | "matched" | "uncertain" | "not-found" | "error";
    releaseId?: string;
    releaseGroupId?: string;
    checkedAt?: string;
    sourceUrl?: string;
    error?: string;
    descriptionStatus?: "available" | "not-found" | "error";
    descriptionError?: string;
  };
}

export interface MusicGenre {
  id: string;
  name: string;
  aliases?: string[];
  albumCount?: number;
}

export interface GenreRules {
  version: 1;
  genres: MusicGenre[];
  albumOverrides: Record<string, string>;
}

export interface LibraryRoot {
  path: string;
  sourceKind?: LibraryRootKind;
  needsRescan?: boolean;
  status: "online" | "offline" | "unscanned";
  error?: string;
}

export interface MusicLibrary {
  version: 1;
  /** Server-scoped identity of the combined private catalog and its view. */
  catalogRevision?: string;
  albums: MusicAlbum[];
  genres: MusicGenre[];
  roots: LibraryRoot[];
  scan: {
    running: boolean;
    removedTracks?: number;
    startedAt?: string;
    finishedAt?: string;
    error?: string;
  };
  onlineEnabled: boolean;
  enrich?: {
    running: boolean;
    completed: number;
    total: number;
    error?: string;
  };
  introductions?: {
    running: boolean;
    completed: number;
    total: number;
    updated: number;
    notFound: number;
    failed: number;
    currentAlbum?: string;
    error?: string;
  };
}
