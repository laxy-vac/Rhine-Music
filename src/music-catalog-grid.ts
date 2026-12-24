import { musicGridMarkup } from "./music-catalog-markup";
import { getMusicCatalogSize, getMusicCatalogVersion, getMusicFocusedEntry } from "./music-catalog";
import { musicApplication } from "./music-application-state";
import { getMusicGridPage, revealMusicGridEntry } from "./music-grid-page";
import type { MusicLayout } from "./music-view-settings";

export function setupMusicCatalogGrid(root: HTMLElement) {
  const host = document.createElement("div");
  host.className = "foobar-grid-host music-catalog-grid-host";
  host.hidden = true;
  root.append(host);
  let contentKey = "";
  let rememberedScroll = 0;
  let pendingReveal = false;
  let lastEntryKey: string | undefined;
  let lastResultsKey: string | undefined;
  let lastPageKey = "";
  let playingTrack: string | undefined;
  const markPlaying = () => {
    host.querySelector('[data-foobar-track][aria-current="true"]')?.removeAttribute("aria-current");
    if (playingTrack) host.querySelector(`[data-foobar-track="${CSS.escape(playingTrack)}"]`)?.setAttribute("aria-current", "true");
  };
  const markSelection = (key?: string) => {
    // A page can show part of the previously selected group but not its card.
    const previous = host.querySelector('.foobar-grid-card[aria-pressed="true"]');
    const next = key ? host.querySelector(`[data-foobar-entry="${CSS.escape(key)}"]`) : null;
    previous?.classList.remove("is-selected");
    previous?.setAttribute("aria-pressed", "false");
    next?.classList.add("is-selected");
    next?.setAttribute("aria-pressed", "true");
    const oldGroup = host.querySelector(".foobar-catalog-group.is-current");
    const nextGroup = next?.closest(".foobar-catalog-group");
    if (oldGroup !== nextGroup) {
      oldGroup?.classList.remove("is-current");
      nextGroup?.classList.add("is-current");
    }
  };
  const visible = () => !host.hidden && host.getClientRects().length > 0;
  const rememberPosition = () => { if (visible()) rememberedScroll = host.scrollTop; };
  const revealSelected = () => {
    const card = host.querySelector<HTMLElement>('.foobar-grid-card[aria-pressed="true"]');
    if (card && visible()) {
      const item = card.getBoundingClientRect(), bounds = host.getBoundingClientRect();
      if (item.top < bounds.top) host.scrollTop -= bounds.top - item.top;
      else if (item.bottom > bounds.bottom) host.scrollTop += item.bottom - bounds.bottom;
      rememberPosition();
    }
  };
  const restorePosition = () => {
    if (!visible()) return;
    host.scrollTop = rememberedScroll;
    if (pendingReveal) { pendingReveal = false;revealSelected(); }
  };
  const scheduleReveal = () => {
    pendingReveal = !visible();
    if (!pendingReveal) revealSelected();
  };
  host.addEventListener("scroll", rememberPosition, { passive: true });

  return {
    rememberPosition,
    restorePosition,
    setPlaying(id?: string) {
      if (id === playingTrack) return;
      playingTrack = id;
      markPlaying();
    },
    update(layout: MusicLayout, index: number, open: boolean, emptyLibrary = false) {
      const wasHidden = !visible();
      rememberPosition();
      host.hidden = open || emptyLibrary || (layout !== "grid" && getMusicCatalogSize() > 0);
      if (host.hidden) return;
      if (wasHidden) restorePosition();
      const entry = getMusicFocusedEntry(index);
      const view = musicApplication.view;
      const resultsKey = `${musicApplication.catalogRevision}:${view.gridPageSize}`;
      const resultsChanged = lastResultsKey !== undefined && resultsKey !== lastResultsKey;
      const selectionChanged = entry?.key !== lastEntryKey;
      if (layout === "grid" && entry && selectionChanged && !resultsChanged) revealMusicGridEntry(entry.key);
      lastResultsKey = resultsKey;
      lastEntryKey = entry?.key;
      const page = getMusicGridPage();
      musicApplication.setGridPage(page.pageIndex);
      const pageKey = `${page.pageIndex}:${page.pageSize}`;
      const pageChanged = pageKey !== lastPageKey;
      const key = `${getMusicCatalogVersion()}:${pageKey}:${layout}`;
      if (key === contentKey) {
        if (selectionChanged) {
          markSelection(entry?.key);
          scheduleReveal();
        }
        return;
      }
      contentKey = key;
      lastPageKey = pageKey;
      const scroll = pageChanged ? 0 : visible() ? host.scrollTop : rememberedScroll;
      if (pageChanged) rememberedScroll = 0;
      const focusedElement = host.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
      const focused = focusedElement?.dataset.foobarEntry;
      const pageDirection = focusedElement?.dataset.musicGridDirection;
      host.innerHTML = musicGridMarkup(index, entry?.key, page);
      markPlaying();
      host.scrollTop = scroll;
      if (focused) Array.from(host.querySelectorAll<HTMLElement>("[data-foobar-entry]"))
        .find(card => card.dataset.foobarEntry === focused)?.focus({ preventScroll: true });
      if (pageDirection) {
        const button = host.querySelector<HTMLButtonElement>(`[data-music-grid-direction="${pageDirection}"]`);
        const nextFocus = button && !button.disabled ? button : host.querySelector<HTMLButtonElement>("[data-music-grid-page]:not([disabled])");
        nextFocus?.focus({ preventScroll: true });
      }
      scheduleReveal();
    },
  };
}
