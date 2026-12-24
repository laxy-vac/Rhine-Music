import { trUi, ui, uiLanguage } from "./i18n";
import type { MusicPlayerState } from "./music-player";
import type { MusicTrack } from "./music-types";
import "./playback-select.css";

type PlaybackOrderMode = "default" | "repeat-queue" | "repeat-track" | "random";
type AlbumOrderMode = "sequential" | "random";
type PlaybackScope = "album" | "archive-tracks";

const playbackOrderText = (chinese: string, english: string) =>
  uiLanguage() === "en" ? english : trUi(chinese);

const playbackOrderLabels: Record<PlaybackOrderMode, { chinese: string; english: string }> = {
  default: { chinese: "顺序播放", english: "Play in order" },
  "repeat-queue": { chinese: "列表循环", english: "Repeat queue" },
  "repeat-track": { chinese: "单曲循环", english: "Repeat track" },
  random: { chinese: "随机播放", english: "Play randomly" },
};

const albumOrderLabels: Record<AlbumOrderMode, { chinese: string; english: string }> = {
  sequential: { chinese: "顺序播放", english: "Play in order" },
  random: { chinese: "随机播放", english: "Play randomly" },
};

function supportedPlaybackOrder(value: MusicPlayerState["playbackOrder"]): PlaybackOrderMode {
  return value === "repeat-queue" || value === "repeat-track" || value === "random"
    ? value
    : value === "default" ? "default" : "random";
}

const glyph = (path: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const icon = (path: string, extra = "") =>
  `<span class="playback-glyph ${extra}" aria-hidden="true">${glyph(path)}</span>`;

export const playbackMarkup = () => ui`
<section id="music-playback" class="music-playback" aria-label="当前歌曲播放控制" hidden>
  <div class="playback-glass" aria-hidden="true"><i class="playback-glint"></i></div>
  <div class="playback-track">
    <button class="playback-cover-toggle" data-action="player-toggle" aria-label="展开歌词与封面" aria-expanded="false" title="展开歌词与封面">
      <span class="playback-cover" aria-hidden="true">${glyph('<path d="M15 5v11a3 3 0 1 1-2-2.83V7l6-1v8a3 3 0 1 1-2-2.83V5"/>')}<img class="playback-cover-image" alt=""><img class="playback-cover-image" alt=""></span>
      <span class="playback-cover-action playback-cover-open-icon" aria-hidden="true">${icon('<path d="M7 17 17 7M8 7h9v9"/>')}</span>
      <span class="playback-cover-action playback-cover-close-icon" aria-hidden="true">${icon('<path d="m5 9 7 7 7-7"/>')}</span>
    </button>
    <div class="playback-track-copy">
      <span class="playback-track-kicker"><span id="playback-state"></span></span>
      <button class="playback-song" data-action="locate-playing" aria-label="定位当前歌曲"><strong id="playback-title"></strong></button>
      <span class="playback-subtitle"><small id="playback-artist"></small></span>
    </div>
    <div class="playback-lyrics-settings-slot" aria-label="歌词设置"></div>
  </div>
  <div class="playback-center">
    <div class="playback-center-controls">
      <div class="playback-order foobar-order">
        <select aria-label="专辑内顺序" data-keep-native-select tabindex="-1" aria-hidden="true">
          <option value="default">顺序播放</option><option value="repeat-queue">列表循环</option><option value="repeat-track">单曲循环</option><option value="random">随机播放</option>
        </select>
        <button type="button" class="playback-order-trigger" aria-label="播放顺序：顺序播放" title="播放顺序：顺序播放" aria-controls="playback-order-menu" aria-expanded="false" aria-haspopup="dialog" popovertarget="playback-order-menu" popovertargetaction="toggle"><span class="playback-order-icon" aria-hidden="true"></span></button>
      </div>
      <div class="playback-buttons" role="group" aria-label="切换与播放">
        <button type="button" data-action="track-previous" aria-label="上一曲或回到开头" title="上一曲／回到开头">${icon('<path d="M4 5v14m15-14L8 12l11 7Z" fill="currentColor" stroke="none"/><path d="M4 5v14"/>')}</button>
        <button type="button" id="playback-toggle" data-action="play-pause" aria-label="播放" aria-pressed="false">
          ${icon('<path d="m8 4.5 12 7.5-12 7.5Z" fill="currentColor" stroke="none"/>', "playback-play")}
          ${icon('<rect x="7" y="5" width="3" height="14" rx=".8" fill="currentColor" stroke="none"/><rect x="14" y="5" width="3" height="14" rx=".8" fill="currentColor" stroke="none"/>', "playback-pause")}
        </button>
        <button type="button" data-action="track-next" aria-label="下一曲" title="下一曲">${icon('<path d="m5 5 11 7-11 7Z" fill="currentColor" stroke="none"/><path d="M20 5v14"/>')}</button>
        <button type="button" id="playback-stop" data-action="stop" aria-label="停止播放" title="停止播放">${icon('<rect x="6" y="6" width="12" height="12" rx=".7" fill="currentColor" stroke="none"/>')}</button>
      </div>
      <button type="button" id="playback-volume-toggle" class="playback-volume-toggle" data-action="volume-toggle" aria-label="打开音量调节" title="音量" aria-controls="playback-volume-panel" aria-expanded="false" aria-haspopup="dialog" popovertarget="playback-volume-panel">${icon('<path d="M11 5 6 9H3v6h3l5 4ZM15 8a5 5 0 0 1 0 8M18 5a9 9 0 0 1 0 14"/>')}</button>
    </div>
    <div class="playback-timeline">
      <output id="playback-elapsed" aria-label="已播放时间">0:00</output>
      <div class="playback-seek"><div class="playback-rail" aria-hidden="true"><i class="playback-buffer"></i><i class="playback-fill"></i><i class="playback-loading"></i></div><input id="playback-progress" type="range" min="0" max="1" value="0" step="0.1" aria-label="播放进度" aria-describedby="playback-state" disabled></div>
      <output id="playback-duration" aria-label="总时长">0:00</output>
      <span class="playback-current-lyric" aria-label="当前歌词"></span>
    </div>
  </div>
  <div class="playback-utilities">
    <button type="button" class="playback-tool playback-stream-placeholder playback-favorite-placeholder" data-stream-placeholder="favorite" aria-label="收藏（预留）" title="收藏功能预留" aria-disabled="true" aria-hidden="true" disabled>${icon('<path d="m12 20-1.4-1.3C5.6 14.1 2.5 11.3 2.5 7.8A4.8 4.8 0 0 1 7.3 3c1.8 0 3.6.8 4.7 2.2A6.2 6.2 0 0 1 16.7 3a4.8 4.8 0 0 1 4.8 4.8c0 3.5-3.1 6.3-8.1 10.9Z"/>')}</button>
    <button type="button" class="playback-tool playback-stream-placeholder playback-quality-placeholder" data-stream-placeholder="quality" aria-label="流媒体音质（预留）" title="流媒体音质功能预留" aria-disabled="true" aria-hidden="true" disabled><span class="playback-quality-mark">HQ</span></button>
    <button type="button" class="playback-tool playback-style-trigger" data-action="player-style" data-view-style="cover" aria-label="${playbackOrderText("播放视图样式：默认", "Player view style: Default")}" title="${playbackOrderText("展示样式：默认", "Display style: Default")}" aria-haspopup="dialog"><span class="playback-tool-glyph">${icon('<path d="M4 5h7v6H4zM14 5h6v9h-6zM4 14h7v5H4zM14 17h6v2h-6z"/>')}</span></button>
    <button type="button" class="playback-tool playback-info-trigger" data-action="audio-info" aria-label="音频信息" title="音频信息与处理链路" aria-expanded="false" aria-controls="music-audio-info">${icon('<path d="M2.5 13h3l2-6 3.5 10 3.5-13 3.5 9h3.5"/>')}</button>
    <button type="button" class="playback-tool playback-desktop-lyrics-placeholder" aria-label="桌面歌词（预留）" title="桌面歌词功能预留" aria-disabled="true" disabled><span class="playback-desktop-lyrics-mark" aria-hidden="true">词</span></button>
    <button type="button" class="playback-tool playback-queue" data-action="playback-queue" aria-label="当前专辑播放队列" title="当前专辑播放队列" aria-expanded="false">${icon('<path d="M4 6h11M4 11h11M4 16h7M19 10v9a2 2 0 1 1-2-2v-7l4-1"/>')}</button>
  </div>
  <section id="playback-volume-panel" class="playback-volume-panel" popover="auto" role="dialog" aria-label="音量" tabindex="-1">
    <div class="playback-volume-slider">
      <span class="playback-volume-rail" aria-hidden="true"><span class="playback-volume-thumb"></span></span>
      <input id="playback-volume" type="range" min="0" max="100" step="1" value="65" aria-label="歌曲音量" aria-orientation="vertical">
    </div>
    <output id="playback-volume-value" aria-live="polite">65%</output>
    <span class="playback-volume-state" data-playback-volume-state hidden>DAC</span>
  </section>
  <section id="playback-order-menu" class="playback-order-menu" popover="auto" role="dialog" aria-label="播放顺序">
    <section class="playback-order-group" data-order-group="track" aria-labelledby="playback-order-track-title">
      <h2 id="playback-order-track-title" data-order-heading="track">专辑内顺序</h2>
      <div class="playback-order-options" role="radiogroup" aria-labelledby="playback-order-track-title">
        <button type="button" class="playback-order-option" data-order-domain="track" data-order-value="default" role="radio" aria-checked="true"><span>顺序播放</span><span class="playback-order-check" aria-hidden="true">✓</span></button>
        <button type="button" class="playback-order-option" data-order-domain="track" data-order-value="repeat-queue" role="radio" aria-checked="false"><span>列表循环</span><span class="playback-order-check" aria-hidden="true">✓</span></button>
        <button type="button" class="playback-order-option" data-order-domain="track" data-order-value="repeat-track" role="radio" aria-checked="false"><span>单曲循环</span><span class="playback-order-check" aria-hidden="true">✓</span></button>
        <button type="button" class="playback-order-option" data-order-domain="track" data-order-value="random" role="radio" aria-checked="false"><span>随机播放</span><span class="playback-order-check" aria-hidden="true">✓</span></button>
      </div>
    </section>
    <section class="playback-order-group" data-order-group="album" aria-labelledby="playback-order-album-title">
      <h2 id="playback-order-album-title" data-order-heading="album">专辑间顺序</h2>
      <div class="playback-order-options" role="radiogroup" aria-labelledby="playback-order-album-title">
        <button type="button" class="playback-order-option" data-order-domain="album" data-order-value="sequential" role="radio" aria-checked="true"><span>顺序播放</span><span class="playback-order-check" aria-hidden="true">✓</span></button>
        <button type="button" class="playback-order-option" data-order-domain="album" data-order-value="random" role="radio" aria-checked="false"><span>随机播放</span><span class="playback-order-check" aria-hidden="true">✓</span></button>
      </div>
      <p class="playback-order-help" data-order-album-help hidden>此播放器版本不支持专辑间顺序</p>
    </section>
  </section>
</section>`;
export function playbackTime(value: number): string {
  const total = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
  const seconds = String(total % 60).padStart(2, "0");
  return total >= 3600
    ? `${Math.floor(total / 3600)}:${String(Math.floor((total / 60) % 60)).padStart(2, "0")}:${seconds}`
    : `${Math.floor(total / 60)}:${seconds}`;
}

/** Preview while dragging; commit one seek when the native range finishes. */
export function setupMusicPlayback(
  host: HTMLElement,
  callbacks: {
    seek: (seconds: number) => void;
    volume: (value: number) => void;
    cover?: (track: MusicTrack) => string | undefined;
    order?: (value: MusicPlayerState["playbackOrder"]) => void;
    albumOrder?: (value: AlbumOrderMode) => void;
    currentLyric?: () => string;
  },
) {
  const query = <T extends HTMLElement = HTMLElement>(selector: string) =>
    host.querySelector<T>(selector)!;
  const progress = query<HTMLInputElement>("#playback-progress");
  const volume = query<HTMLInputElement>("#playback-volume");
  const volumeTrigger = query<HTMLButtonElement>("#playback-volume-toggle");
  const volumePanel = query<HTMLElement>("#playback-volume-panel") as HTMLElement & {
    showPopover?: () => void;
    hidePopover?: () => void;
  };
  const volumeValue = query<HTMLOutputElement>("#playback-volume-value");
  const volumeState = query<HTMLElement>("[data-playback-volume-state]");
  const elapsed = query("#playback-elapsed");
  const duration = query("#playback-duration");
  const toggle = query("#playback-toggle");
  const order = query<HTMLSelectElement>(".playback-order select");
  const orderTrigger = query<HTMLButtonElement>(".playback-order-trigger");
  const orderMenu = query<HTMLElement>("#playback-order-menu") as HTMLElement & {
    showPopover?: () => void;
    hidePopover?: () => void;
  };
  const orderTrackGroup = query<HTMLElement>('[data-order-group="track"]');
  const orderAlbumGroup = query<HTMLElement>('[data-order-group="album"]');
  const orderAlbumHelp = query<HTMLElement>("[data-order-album-help]");
  const orderOptions = [...orderMenu.querySelectorAll<HTMLButtonElement>("[data-order-domain][data-order-value]")];
  const currentLyric = query(".playback-current-lyric");
  const orderListeners = new AbortController();
  const document = host.ownerDocument;
  const window = document.defaultView!;
  let drawnOrder: string | undefined;
  let albumOrder: AlbumOrderMode = "sequential";
  let playbackScope: PlaybackScope = "album";
  let orderMenuOpen = false;
  const orderMenuUsingPopover = typeof orderMenu.showPopover === "function";
  const orderGlyph = orderTrigger.querySelector<HTMLElement>(".playback-order-icon")!;
  const orderLabel = (value: PlaybackOrderMode) => {
    const labels = playbackOrderLabels[value];
    return playbackOrderText(labels.chinese, labels.english);
  };
  const albumLabel = (value: AlbumOrderMode) => {
    const labels = albumOrderLabels[value];
    return playbackOrderText(labels.chinese, labels.english);
  };
  const innerOrderName = () => playbackOrderText(
    playbackScope === "archive-tracks" ? "分类内顺序" : "专辑内顺序",
    playbackScope === "archive-tracks" ? "Order within category" : "Order within album",
  );
  const outerOrderName = () => playbackOrderText(
    playbackScope === "archive-tracks" ? "分类间顺序" : "专辑间顺序",
    playbackScope === "archive-tracks" ? "Order between categories" : "Order between albums",
  );
  const checkedOption = (domain: "track" | "album") =>
    orderOptions.find((option) => option.dataset.orderDomain === domain && option.getAttribute("aria-checked") === "true");
  function syncOrderText() {
    for (const option of orderOptions) {
      const domain = option.dataset.orderDomain;
      const value = option.dataset.orderValue;
      const label = domain === "track"
        ? orderLabel((value ?? "default") as PlaybackOrderMode)
        : albumLabel((value ?? "sequential") as AlbumOrderMode);
      const text = option.querySelector("span");
      if (text) text.textContent = label;
    }
    for (const option of [...order.options]) {
      const value = supportedPlaybackOrder(option.value as MusicPlayerState["playbackOrder"]);
      option.textContent = orderLabel(value);
    }
    query<HTMLElement>('[data-order-heading="track"]').textContent = innerOrderName();
    query<HTMLElement>('[data-order-heading="album"]').textContent = outerOrderName();
    orderTrackGroup.querySelector<HTMLElement>("[role=radiogroup]")?.setAttribute(
      "aria-label",
      innerOrderName(),
    );
    orderAlbumGroup.querySelector<HTMLElement>("[role=radiogroup]")?.setAttribute("aria-label", outerOrderName());
    orderMenu.setAttribute("aria-label", playbackOrderText("播放顺序", "Playback order"));
    order.setAttribute("aria-label", innerOrderName());
    orderAlbumHelp.textContent = playbackOrderText("当前版本不支持专辑间顺序", "Album order is unavailable in this player version");
  }
  function syncOrderIcon() {
    if (drawnOrder === order.value) return;
    drawnOrder = order.value;
    const shuffle = order.value === "random";
    orderGlyph.innerHTML = icon(shuffle
      ? '<path d="M3 6h3c4 0 8 12 12 12h3m-4-4 4 4-4 4M3 18h3c4 0 8-12 12-12h3m-4-4 4 4-4 4"/>'
      : `<path d="M18 5H7a5 5 0 0 0-5 5m16-5-3-3m3 3-3 3M6 19h11a5 5 0 0 0 5-5M6 19l3 3m-3-3 3-3"/>${order.value === "repeat-track" ? '<path d="m10 10 2-1v7m-2 0h4"/>' : ""}`);
  }
  function syncOrderMenu() {
    const trackValue = supportedPlaybackOrder(order.value as MusicPlayerState["playbackOrder"]);
    orderOptions.forEach((option) => {
      const selected = option.dataset.orderDomain === "track"
        ? option.dataset.orderValue === trackValue
        : option.dataset.orderValue === albumOrder;
      option.setAttribute("aria-checked", String(selected));
      option.tabIndex = selected && !option.disabled && !option.closest("[hidden]") ? 0 : -1;
    });
    const albumAvailable = typeof callbacks.albumOrder === "function";
    orderAlbumGroup.setAttribute("aria-disabled", String(!albumAvailable));
    orderAlbumGroup.querySelectorAll<HTMLButtonElement>("[data-order-domain=album]").forEach((option) => {
      option.disabled = !albumAvailable;
      option.tabIndex = albumAvailable && option.dataset.orderValue === albumOrder ? 0 : -1;
    });
    orderAlbumHelp.hidden = albumAvailable;
    syncOrderIcon();
    const trackLabel = orderLabel(trackValue);
    const labelColon = uiLanguage() === "en" ? ": " : "：";
    const labelJoin = uiLanguage() === "en" ? " · " : "；";
    const label = `${innerOrderName()}${labelColon}${trackLabel}${labelJoin}${outerOrderName()}${labelColon}${albumLabel(albumOrder)}`;
    orderTrigger.setAttribute("aria-label", label);
    orderTrigger.title = label;
  }
  function isOrderMenuOpen() {
    try { return orderMenu.matches(":popover-open"); }
    catch { return orderMenuOpen; }
  }
  function syncOrderMenuOpen() {
    orderMenuOpen = isOrderMenuOpen();
    orderTrigger.setAttribute("aria-expanded", String(orderMenuOpen));
    if (orderMenuOpen) positionOrderMenu();
  }
  function positionOrderMenu() {
    if (!orderMenuOpen) return;
    const anchor = orderTrigger.getBoundingClientRect();
    const viewportWidth = window?.innerWidth ?? document.documentElement.clientWidth;
    const viewportHeight = window?.innerHeight ?? document.documentElement.clientHeight;
    const edge = 10;
    const gap = 8;
    const width = Math.min(264, Math.max(0, viewportWidth - edge * 2));
    orderMenu.style.width = `${width}px`;
    const above = Math.max(0, anchor.top - edge - gap);
    const below = Math.max(0, viewportHeight - anchor.bottom - edge - gap);
    const naturalHeight = orderMenu.scrollHeight || 236;
    const openAbove = above >= Math.min(naturalHeight, 140) || above >= below;
    const available = Math.min(Math.max(72, openAbove ? above : below), Math.max(72, viewportHeight - edge * 2));
    orderMenu.style.maxHeight = `${Math.min(320, available)}px`;
    const height = Math.min(orderMenu.getBoundingClientRect().height || naturalHeight, available);
    const preferredTop = openAbove ? anchor.top - height - gap : anchor.bottom + gap;
    const top = Math.max(edge, Math.min(viewportHeight - height - edge, preferredTop));
    const left = Math.max(edge, Math.min(anchor.left + (anchor.width - width) / 2, viewportWidth - width - edge));
    orderMenu.style.left = `${left}px`;
    orderMenu.style.top = `${top}px`;
  }
  function enabledOrderOptions() {
    return orderOptions.filter((option) => !option.disabled && !option.closest("[hidden]") && !option.closest("[inert]"));
  }
  function focusOrderOption(option?: HTMLButtonElement) {
    const next = option && enabledOrderOptions().includes(option)
      ? option
      : checkedOption("track") ?? enabledOrderOptions()[0];
    next?.focus({ preventScroll: true });
  }
  function moveOrderFocus(current: Element | null, direction: 1 | -1) {
    const enabled = enabledOrderOptions();
    if (!enabled.length) return;
    const index = enabled.indexOf(current as HTMLButtonElement);
    const next = enabled[(index + direction + enabled.length) % enabled.length];
    focusOrderOption(next);
  }
  function setOrderMenuOpen(open: boolean, restoreFocus = false, focusSelection = false) {
    if (open === orderMenuOpen) {
      if (open && focusSelection) focusOrderOption();
      if (!open && restoreFocus) orderTrigger.focus({ preventScroll: true });
      return;
    }
    if (open) {
      setVolumePanelOpen(false);
      orderMenuOpen = true;
      if (orderMenuUsingPopover) {
        try { orderMenu.showPopover?.(); }
        catch { orderMenuOpen = false; }
      } else {
        orderMenu.style.display = "block";
      }
      syncOrderMenuOpen();
      if (!orderMenuOpen && !orderMenuUsingPopover) orderMenuOpen = true;
      if (orderMenuOpen) {
        orderTrigger.setAttribute("aria-expanded", "true");
        positionOrderMenu();
        if (focusSelection) focusOrderOption();
      }
      return;
    }
    orderMenuOpen = false;
    if (orderMenuUsingPopover) {
      try { orderMenu.hidePopover?.(); }
      catch { /* It may already have been dismissed by the browser. */ }
    } else {
      orderMenu.style.display = "none";
    }
    orderTrigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) orderTrigger.focus({ preventScroll: true });
  }
  function chooseOrderOption(option: HTMLButtonElement) {
    if (option.disabled) return;
    const value = option.dataset.orderValue;
    if (option.dataset.orderDomain === "track") {
      if (!value || !["default", "repeat-queue", "repeat-track", "random"].includes(value)) return;
      const changed = order.value !== value;
      order.value = value;
      syncOrderMenu();
      if (changed) {
        const EventConstructor = window?.Event;
        order.dispatchEvent(EventConstructor
          ? new EventConstructor("change", { bubbles: true })
          : new Event("change", { bubbles: true }));
      }
    } else if (option.dataset.orderDomain === "album" && (value === "sequential" || value === "random")) {
      albumOrder = value;
      syncOrderMenu();
      callbacks.albumOrder?.(value);
    } else return;
    setOrderMenuOpen(false, true);
  }
  function onOrderTriggerClick(event: MouseEvent) {
    event.preventDefault();
    if (orderMenuOpen) setOrderMenuOpen(false);
    else setOrderMenuOpen(true, false, true);
  }
  function onOrderTriggerKeydown(event: KeyboardEvent) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!orderMenuOpen) setOrderMenuOpen(true);
      const selected = checkedOption("track") ?? enabledOrderOptions()[0];
      moveOrderFocus(selected ?? null, event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      if (!orderMenuOpen) setOrderMenuOpen(true);
      const enabled = enabledOrderOptions();
      focusOrderOption(event.key === "Home" ? enabled[0] : enabled[enabled.length - 1]);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (orderMenuOpen) setOrderMenuOpen(false, true);
      else setOrderMenuOpen(true, false, true);
    } else if (event.key === "Escape" && orderMenuOpen) {
      event.preventDefault();
      event.stopPropagation();
      setOrderMenuOpen(false, true);
    }
  }
  function onOrderMenuClick(event: MouseEvent) {
    const target = (event.target as Element | null)?.closest<HTMLButtonElement>(".playback-order-option");
    if (target && orderMenu.contains(target)) chooseOrderOption(target);
  }
  function onOrderMenuKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOrderMenuOpen(false, true);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveOrderFocus(document.activeElement, event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const enabled = enabledOrderOptions();
      focusOrderOption(event.key === "Home" ? enabled[0] : enabled[enabled.length - 1]);
    } else if ((event.key === "Enter" || event.key === " ") && document.activeElement instanceof HTMLButtonElement) {
      event.preventDefault();
      chooseOrderOption(document.activeElement);
    }
  }
  function onOrderMenuFocusout(event: FocusEvent) {
    const next = event.relatedTarget;
    if (orderMenuOpen && (!(next instanceof Node) || (!orderMenu.contains(next) && !orderTrigger.contains(next)))) {
      setOrderMenuOpen(false);
    }
  }
  function onOrderDocumentPointerdown(event: PointerEvent) {
    if (!orderMenuOpen) return;
    const path = event.composedPath();
    if (path.includes(orderMenu) || path.includes(orderTrigger)) return;
    setOrderMenuOpen(false);
  }
  function onOrderMenuToggle() {
    syncOrderMenuOpen();
  }
  function onPlaybackViewportChange() {
    if (orderMenuOpen) positionOrderMenu();
    if (volumePanelOpen) placeVolumePanel();
  }
  function onOrderScroll(event: Event) {
    if (!orderMenuOpen) return;
    const anchor = orderTrigger.getBoundingClientRect();
    const viewportHeight = window?.innerHeight ?? document.documentElement.clientHeight;
    if (anchor.bottom <= 0 || anchor.top >= viewportHeight) setOrderMenuOpen(false);
    else if (!orderMenu.contains(event.target as Node)) positionOrderMenu();
  }
  syncOrderText();
  syncOrderMenu();
  syncOrderIcon();
  const coverImages = [
    ...host.querySelectorAll<HTMLImageElement>(".playback-cover-image"),
  ];
  let latest: MusicPlayerState | undefined,
    scrubbing = false;
  let pointer: number | null = null,
    trackId: string | undefined;
  let coverUrl: string | undefined,
    coverGeneration = 0,
    activeCover = 0;
  let textAnimation: Animation | undefined;
  let volumePanelOpen = false;
  const reduced = () =>
    host.closest(".reduce-motion") ||
    matchMedia("(prefers-reduced-motion: reduce)").matches;

  function placeVolumePanel() {
    const anchor = volumeTrigger.getBoundingClientRect();
    const { width, height } = volumePanel.getBoundingClientRect();
    const margin = 8;
    const left = Math.max(
      margin,
      Math.min(window.innerWidth - width - margin, anchor.left + (anchor.width - width) / 2),
    );
    let top = anchor.top - height - 10;
    if (top < margin)
      top = Math.min(window.innerHeight - height - margin, anchor.bottom + 10);
    volumePanel.style.left = `${left}px`;
    volumePanel.style.top = `${Math.max(margin, top)}px`;
  }

  function syncVolumePanelState() {
    try {
      volumePanelOpen = volumePanel.matches(":popover-open");
    } catch {
      volumePanelOpen = false;
    }
    volumeTrigger.setAttribute("aria-expanded", String(volumePanelOpen));
    if (volumePanelOpen) placeVolumePanel();
  }

  function setVolumePanelOpen(open: boolean) {
    if (open === volumePanelOpen) return;
    try {
      if (open) {
        volumePanel.showPopover?.();
      } else {
        volumePanel.hidePopover?.();
      }
    } catch {
      volumePanelOpen = false;
      volumeTrigger.setAttribute("aria-expanded", "false");
      return;
    }
    syncVolumePanelState();
  }

  function syncVolume(state: MusicPlayerState) {
    const percent = Math.round(state.volume * 100);
    volume.disabled = state.volumeLocked;
    volume.value = String(state.volumeLocked ? 100 : percent);
    volumeValue.textContent = state.volumeLocked ? "DAC" : `${percent}%`;
    volume.title = state.volumeLocked
      ? playbackOrderText("DSD 数字直出：请在 DAC 上调节音量", "DSD direct output: adjust volume on the DAC")
      : trUi("歌曲音量");
    volume.setAttribute(
      "aria-valuetext",
      state.volumeLocked ? volume.title : `${percent}%`,
    );
    volumeState.hidden = !state.volumeLocked;
    volumeState.title = volume.title;
    volumePanel.setAttribute("aria-label", state.volumeLocked ? volume.title : trUi("音量"));
    volumeTrigger.setAttribute(
      "aria-label",
      state.volumeLocked
        ? volume.title
        : playbackOrderText(`打开音量调节，当前 ${percent}%`, `Adjust volume, currently ${percent}%`),
    );
    volumeTrigger.title = state.volumeLocked ? volume.title : `${percent}%`;
    volumePanel.style.setProperty("--playback-volume-percent", `${volume.value}%`);
  }

  function draw(position: number, total: number) {
    const value = Math.max(
      0,
      Math.min(total, Number.isFinite(position) ? position : 0),
    );
    progress.value = String(value);
    host.style.setProperty(
      "--playback-progress",
      String(total > 0 ? value / total : 0),
    );
    elapsed.textContent = playbackTime(value);
    progress.setAttribute(
      "aria-valuetext",
      `${playbackTime(value)} / ${playbackTime(total)}`,
    );
  }
  function cancel() {
    scrubbing = false;
    pointer = null;
    delete host.dataset.scrubbing;
    if (latest)
      draw(
        latest.currentTime,
        Math.max(0, latest.duration || latest.currentTrack?.duration || 0),
      );
  }
  function refreshLyric() {
    const text = latest?.currentTrack ? callbacks.currentLyric?.() ?? "" : "";
    if (currentLyric.textContent !== text) currentLyric.textContent = text;
    if (currentLyric.title !== text) currentLyric.title = text;
    currentLyric.setAttribute("aria-hidden", String(!text));
  }
  function updateCover(url: string | undefined) {
    if (url === coverUrl) return;
    coverUrl = url;
    const generation = ++coverGeneration;
    if (!url) {
      coverImages.forEach((image) => image.classList.remove("visible"));
      return;
    }
    const next = 1 - activeCover,
      image = coverImages[next];
    image.onload = () => {
      if (generation !== coverGeneration) return;
      coverImages[activeCover].classList.remove("visible");
      image.classList.add("visible");
      activeCover = next;
    };
    image.onerror = () => {
      if (generation === coverGeneration)
        coverImages.forEach((item) => item.classList.remove("visible"));
    };
    image.src = url;
  }
  progress.addEventListener("pointerdown", (event) => {
    if (progress.disabled) return;
    scrubbing = true;
    pointer = event.pointerId;
    host.dataset.scrubbing = "true";
  });
  progress.addEventListener("input", () => {
    scrubbing = true;
    host.dataset.scrubbing = "true";
    draw(Number(progress.value), Number(progress.max));
  });
  progress.addEventListener("change", () => {
    const value = Number(progress.value),
      id = trackId;
    scrubbing = false;
    delete host.dataset.scrubbing;
    if (!progress.disabled && id === latest?.currentTrack?.id)
      callbacks.seek(value);
    if (latest)
      draw(
        latest.currentTime,
        Math.max(0, latest.duration || latest.currentTrack?.duration || 0),
      );
  });
  // Native range change follows the pointerup default action. Touch cancellation never seeks.
  progress.addEventListener("pointercancel", cancel);
  window.addEventListener("pointerup", (event) => {
    if (pointer === event.pointerId) {
      pointer = null;
      setTimeout(() => {
        if (scrubbing) cancel();
      }, 0);
    }
  });
  progress.addEventListener("blur", cancel);
  volume.addEventListener("input", () => {
    if (volume.disabled) return;
    volumePanel.style.setProperty("--playback-volume-percent", `${volume.value}%`);
    callbacks.volume(Number(volume.value) / 100);
  });
  const onVolumeAction = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const trigger = target.closest('[data-action="volume-toggle"]');
    if (trigger !== volumeTrigger) return;
    event.preventDefault();
    event.stopPropagation();
    setVolumePanelOpen(!volumePanelOpen);
    if (volumePanelOpen && event.detail === 0)
      (volume.disabled ? volumePanel : volume).focus({ preventScroll: true });
  };
  const onVolumePanelKeydown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !volumePanelOpen) return;
    if (event.target instanceof HTMLInputElement && event.target.matches("#playback-volume-panel .editable-range-number")) return;
    event.preventDefault();
    event.stopPropagation();
    setVolumePanelOpen(false);
    volumeTrigger.focus({ preventScroll: true });
  };
  host.addEventListener("click", onVolumeAction, true);
  volumePanel.addEventListener("toggle", syncVolumePanelState);
  document.addEventListener("keydown", onVolumePanelKeydown, true);
  const onLegacyOrderChange = () => {
    syncOrderIcon();
    syncOrderMenu();
    callbacks.order?.(order.value as MusicPlayerState["playbackOrder"]);
  };
  order.addEventListener("change", onLegacyOrderChange, { signal: orderListeners.signal });
  orderTrigger.addEventListener("click", onOrderTriggerClick, { signal: orderListeners.signal });
  orderTrigger.addEventListener("keydown", onOrderTriggerKeydown, { signal: orderListeners.signal });
  orderMenu.addEventListener("click", onOrderMenuClick, { signal: orderListeners.signal });
  orderMenu.addEventListener("keydown", onOrderMenuKeydown, { signal: orderListeners.signal });
  orderMenu.addEventListener("focusout", onOrderMenuFocusout, { signal: orderListeners.signal });
  orderMenu.addEventListener("toggle", onOrderMenuToggle, { signal: orderListeners.signal });
  document.addEventListener("pointerdown", onOrderDocumentPointerdown, { capture: true, signal: orderListeners.signal });
  document.addEventListener("scroll", onOrderScroll, { capture: true, passive: true, signal: orderListeners.signal });
  window.addEventListener("resize", onPlaybackViewportChange, { passive: true, signal: orderListeners.signal });
  const resize = new ResizeObserver(() => {
    (host.closest<HTMLElement>(".music-app") ?? host.parentElement)?.style.setProperty(
      "--playback-height",
      `${Math.ceil(host.getBoundingClientRect().height)}px`,
    );
  });
  resize.observe(host);

  return {
    refreshLyric,
    closeMenu: () => {
      setOrderMenuOpen(false);
      setVolumePanelOpen(false);
    },
    setExpanded(expanded: boolean) {
      const coverToggle = query<HTMLButtonElement>(".playback-cover-toggle");
      host.dataset.expanded = String(expanded);
      coverToggle.setAttribute("aria-expanded", String(expanded));
      const label = expanded ? playbackOrderText("收起播放视图", "Collapse player view")
        : playbackOrderText("展开歌词与封面", "Expand lyrics and cover");
      coverToggle.setAttribute("aria-label", label);
      coverToggle.title = label;
      coverToggle.classList.toggle("expanded", expanded);
    },
    setViewStyle(style: "cover" | "2d" | "3d" | "classic") {
      const labels = {
        cover: playbackOrderText("默认", "Default"),
        "2d": "2D",
        "3d": "3D",
        classic: "CLASSIC",
      } as const;
      const trigger = query<HTMLButtonElement>(".playback-style-trigger");
      const colon = uiLanguage() === "en" ? ": " : "：";
      trigger.dataset.viewStyle = style;
      trigger.setAttribute("aria-label", `${playbackOrderText("播放视图样式", "Player view style")}${colon}${labels[style]}`);
      trigger.title = `${playbackOrderText("展示样式", "Display style")}${colon}${labels[style]}`;
    },
    setStreamingPlaceholdersVisible(visible: boolean) {
      host.dataset.streamingPlaceholdersVisible = String(visible);
      host.querySelectorAll<HTMLElement>(".playback-stream-placeholder").forEach((placeholder) => {
        placeholder.setAttribute("aria-hidden", String(!visible));
      });
    },
    destroy: () => {
      setOrderMenuOpen(false);
      setVolumePanelOpen(false);
      host.removeEventListener("click", onVolumeAction, true);
      volumePanel.removeEventListener("toggle", syncVolumePanelState);
      document.removeEventListener("keydown", onVolumePanelKeydown, true);
      orderListeners.abort();
      resize.disconnect();
      textAnimation?.cancel();
    },
    update(state: MusicPlayerState) {
      const changed = trackId !== state.currentTrack?.id;
      const canSeek =
        !!state.currentTrack &&
        ["playing", "paused"].includes(state.transport) &&
        state.duration > 0;
      latest = state;
      query<HTMLButtonElement>("#playback-stop").disabled = !state.currentTrack;
      order.value = supportedPlaybackOrder(state.playbackOrder);
      albumOrder = state.albumOrder === "random" ? "random" : "sequential";
      playbackScope = state.playbackScope === "archive-tracks" ? "archive-tracks" : "album";
      const queueLabel = trUi(playbackScope === "archive-tracks"
        ? state.currentList ? "当前分类播放队列" : "当前 ARCHIVE 的曲目队列"
        : "当前专辑播放队列");
      query<HTMLButtonElement>(".playback-queue").setAttribute("aria-label", queueLabel);
      query<HTMLButtonElement>(".playback-queue").title = queueLabel;
      syncOrderText();
      syncOrderMenu();
      syncVolume(state);
      refreshLyric();
      if (changed || !canSeek) cancel();
      trackId = state.currentTrack?.id;
      const app = host.closest<HTMLElement>(".music-app") ?? host.parentElement!;
      const archive = app.dataset.design === "archive";
      const coverActive = !!state.currentTrack && ["loading", "playing", "paused"].includes(state.transport);
      host.dataset.coverActive = String(coverActive);
      if (archive) {
        query(".playback-song").removeAttribute("title");
        query(".playback-song").setAttribute("aria-label", trUi(coverActive ? "查看正在播放的专辑" : "查看所选专辑"));
      } else query(".playback-song").setAttribute("aria-label", trUi("定位当前歌曲"));
      host.hidden = !state.currentTrack && app.dataset.design !== "archive";
      if (host.hidden) {
        setOrderMenuOpen(false);
        setVolumePanelOpen(false);
      }
      app.dataset.playbackVisible = String(!host.hidden);
      if (!state.currentTrack) {
        if (app.dataset.design === "archive") {
          query("#playback-title").textContent = "";
          query("#playback-artist").textContent = "";
          query("#playback-state").textContent = "";
          coverImages.forEach(image => image.classList.remove("visible"));
          progress.disabled = true; progress.max = "1"; progress.value = "0";
          draw(0, 0);
          host.dataset.playing = "false";
          toggle.setAttribute("aria-pressed", "false");
        }
        return;
      }
      const track = state.currentTrack!;
      const total = Math.max(0, state.duration || track.duration || 0);
      query("#playback-title").textContent = track.title;
      if (!archive) query(".playback-song").title = ui`定位：${track.title}`;
      query("#playback-artist").textContent = track.artist;
      query("#playback-state").textContent = state.error
        ? trUi("播放出错")
        : state.transport === "loading"
          ? trUi("准备音频")
          : state.loading
            ? trUi("缓冲中")
            : state.playing
              ? trUi("正在播放")
              : state.transport === "paused"
                ? trUi("已暂停")
                : trUi("已停止");
      host.dataset.playing = String(state.playing);
      host.dataset.buffering = String(
        state.loading || state.transport === "loading",
      );
      updateCover(callbacks.cover?.(track));
      if (changed) {
        textAnimation?.cancel();
        if (!reduced())
          textAnimation = query(".playback-track-copy").animate(
            [
              { opacity: 0, transform: "translateY(5px)" },
              { opacity: 1, transform: "translateY(0)" },
            ],
            { duration: 260, easing: "linear" },
          );
      }
      progress.disabled = !canSeek;
      progress.max = String(total || 1);
      duration.textContent = playbackTime(total);
      if (!scrubbing) draw(state.currentTime, total);
      toggle.setAttribute(
        "aria-label",
        state.playing || state.transport === "loading" ? trUi("暂停") : trUi("播放"),
      );
      toggle.setAttribute(
        "aria-pressed",
        String(state.playing || state.transport === "loading"),
      );
      query<HTMLButtonElement>('[data-action="track-previous"]').disabled =
        !state.queue.length;
      query<HTMLButtonElement>('[data-action="track-next"]').disabled =
        state.canNext === undefined ? state.currentIndex < 0 || state.currentIndex >= state.queue.length - 1 : !state.canNext;
      const processing = state.sonyProcessing;
      const offset = Math.max(0, processing.positionOffset ?? 0);
      const buffered = Math.max(0, processing.bufferedSeconds ?? 0);
      host.style.setProperty(
        "--playback-buffer-start",
        `${total > 0 ? Math.min(1, offset / total) * 100 : 0}%`,
      );
      host.style.setProperty(
        "--playback-buffer-size",
        `${total > 0 && processing.streaming ? (Math.max(0, Math.min(total - offset, buffered)) / total) * 100 : 0}%`,
      );
    },
  };
}
