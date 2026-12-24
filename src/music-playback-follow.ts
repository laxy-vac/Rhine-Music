import { musicApplication } from "./music-application-state.ts";
import { getMusicFocusedEntry, getVisiblePlaybackEntry } from "./music-catalog.ts";
import type { MusicPlayerState } from "./music-player";
import type { MusicTrack } from "./music-types";

type Track = Pick<MusicTrack, "id" | "albumId">;

/** Follow a confirmed foreground track, not the queue cursor or native preload.
 * Keep just one identity while the archive is hidden or the camera is busy. */
export class MusicPlaybackFollow {
  private confirmed?: Track;
  private requestedId?: string;
  private following = true;
  private pending?: Track;

  /** Manual play/skip is intent only: loading can fail or be superseded. */
  request = (id: string) => {
    this.requestedId = id;
    this.pending = undefined;
  };

  /** A later browse wins, including while a manual play is still loading. */
  browse(entryKey?: string) {
    this.requestedId = undefined;
    this.pending = undefined;
    const track = this.confirmed;
    this.following = !!track && !!entryKey && getVisiblePlaybackEntry(track.albumId, track.id)?.key === entryKey;
  }

  update(state: Pick<MusicPlayerState, "transport" | "playing" | "loading" | "currentTrack">) {
    const track = state.currentTrack;
    if (!track || state.transport === "idle" || state.transport === "error") {
      this.requestedId = undefined;
      this.pending = undefined;
      this.confirmed = undefined;
      return;
    }
    if (state.transport !== "playing" || !state.playing || state.loading) {
      if (this.pending?.id !== track.id) this.pending = undefined;
      return;
    }
    const requested = this.requestedId === track.id;
    if (!requested && track.id === this.confirmed?.id) return;
    if (requested) this.following = true;
    this.requestedId = undefined;
    this.confirmed = track;
    this.pending = this.following ? track : undefined;
  }

  /** SHOW changes projection, not playback. Resolve with the new key space. */
  viewChanged() {
    if (this.following && !this.requestedId) this.pending = this.confirmed;
  }

  get hasPending() { return !!this.pending; }

  takeSelection() {
    const track = this.pending;
    if (!track) return;
    this.pending = undefined;
    const target = getVisiblePlaybackEntry(track.albumId, track.id);
    if (!target || target.key === getMusicFocusedEntry(musicApplication.selectedIndex)?.key) return;
    return target;
  }
}
