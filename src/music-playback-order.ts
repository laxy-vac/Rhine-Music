import type { MusicTrack } from "./music-types";

export type TrackPlaybackOrder = "default" | "repeat-queue" | "repeat-track" | "random";
export type AlbumPlaybackOrder = "sequential" | "random";
export type PlaybackQueueScope = "album" | "archive-tracks";

/** One real playback list: an album, or a complete TRACKS catalog category. */
export interface PlaybackList {
  readonly id: string;
  readonly title: string;
  readonly tracks: readonly MusicTrack[];
}

export function playbackListId(
  track: MusicTrack,
  scope: PlaybackQueueScope,
  listIds?: ReadonlyMap<string, string>,
): string {
  return scope === "album" ? track.albumId : listIds?.get(track.id) ?? "archive-tracks";
}

export function normalizeTrackPlaybackOrder(value: unknown): TrackPlaybackOrder {
  switch (value) {
    case "default":
    case "repeat-queue":
    case "repeat-track":
    case "random":
      return value;
    case "shuffle-tracks":
    case "shuffle-albums":
    case "shuffle-folders":
      return "random";
    default:
      return "default";
  }
}

export function shufflePlaybackItems<T>(values: readonly T[]): T[] {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const next = Math.floor(Math.random() * (index + 1));
    [result[index], result[next]] = [result[next], result[index]];
  }
  return result;
}

function uniqueTracks(tracks: readonly MusicTrack[]): MusicTrack[] {
  const seenIds = new Set<string>();
  const result: MusicTrack[] = [];
  for (const track of tracks) {
    if (seenIds.has(track.id)) continue;
    seenIds.add(track.id);
    result.push(track);
  }
  return result;
}

function shuffleWithCurrentFirst(
  tracks: readonly MusicTrack[],
  currentTrackId: string | undefined,
): MusicTrack[] {
  const current = currentTrackId === undefined
    ? undefined
    : tracks.find((track) => track.id === currentTrackId);
  if (!current) return shufflePlaybackItems(tracks);
  return [current, ...shufflePlaybackItems(tracks.filter((track) => track.id !== current.id))];
}

export function orderPlaybackTracks(
  tracks: readonly MusicTrack[],
  currentTrackId: string | undefined,
  trackOrder: TrackPlaybackOrder,
  scope: PlaybackQueueScope = "album",
  albumOrder: AlbumPlaybackOrder = "sequential",
  listIds?: ReadonlyMap<string, string>,
): MusicTrack[] {
  const source = uniqueTracks(tracks);
  if (scope === "archive-tracks" && !listIds) {
    return trackOrder === "random"
      ? shuffleWithCurrentFirst(source, currentTrackId)
      : source;
  }

  const lists = new Map<string, MusicTrack[]>();
  for (const track of source) {
    const id = playbackListId(track, scope, listIds);
    const list = lists.get(id);
    if (list) list.push(track);
    else lists.set(id, [track]);
  }

  const current = currentTrackId === undefined
    ? undefined
    : source.find((track) => track.id === currentTrackId);
  let units: [string, MusicTrack[]][] = [...lists.entries()];
  if (albumOrder === "random") {
    const currentListId = current && playbackListId(current, scope, listIds);
    const currentList = currentListId === undefined ? undefined : lists.get(currentListId);
    const remaining = units.filter(([id]) => id !== currentListId);
    units = currentListId !== undefined && currentList !== undefined
      ? [[currentListId, currentList], ...shufflePlaybackItems(remaining)]
      : shufflePlaybackItems(units);
  }

  const result: MusicTrack[] = [];
  for (const [, tracksInList] of units) {
    result.push(...(
      trackOrder === "random"
        ? shuffleWithCurrentFirst(tracksInList, currentTrackId)
        : tracksInList
    ));
  }
  return result;
}

function isValidIndex(queue: readonly MusicTrack[], index: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < queue.length;
}

export function nextPlaybackTrackIndex(
  queue: readonly MusicTrack[],
  currentIndex: number,
  order: TrackPlaybackOrder,
  scope: PlaybackQueueScope,
  naturalEnd: boolean,
  listIds?: ReadonlyMap<string, string>,
): number {
  if (queue.length === 0) return -1;
  const hasCurrent = isValidIndex(queue, currentIndex);
  if (naturalEnd && order === "repeat-track" && hasCurrent) return currentIndex;

  if (!hasCurrent) return 0;
  if ((scope === "album" || listIds) && order === "repeat-queue") {
    const id = playbackListId(queue[currentIndex], scope, listIds);
    if (currentIndex + 1 < queue.length && playbackListId(queue[currentIndex + 1], scope, listIds) === id) return currentIndex + 1;
    let start = currentIndex;
    while (start > 0 && playbackListId(queue[start - 1], scope, listIds) === id) start -= 1;
    return start;
  }

  const nextIndex = currentIndex + 1;
  if (nextIndex < queue.length) return nextIndex;
  if (scope === "album" || listIds || order === "repeat-queue") return 0;
  return -1;
}

export function previousPlaybackTrackIndex(
  queue: readonly MusicTrack[],
  currentIndex: number,
  order: TrackPlaybackOrder,
  scope: PlaybackQueueScope,
  listIds?: ReadonlyMap<string, string>,
): number {
  if (queue.length === 0) return -1;
  const index = isValidIndex(queue, currentIndex)
    ? currentIndex
    : currentIndex >= queue.length
      ? queue.length - 1
      : 0;
  if (index === 0) return 0;
  const previousIndex = index - 1;
  if (
    (scope === "album" || listIds)
    && order === "repeat-queue"
    && playbackListId(queue[previousIndex], scope, listIds) !== playbackListId(queue[index], scope, listIds)
  ) return index;
  return previousIndex;
}
