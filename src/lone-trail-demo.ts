/** Isolated visual demo. No player, Three scene, service, device or preference writes. */
import "./style.css";
import "./music.css";
import "./music-design-fonts.css";
import "./music-settings-page.css";
import "./settings-select-controls.css";
import "./music-view-controls.css";
import "./music-playback.css";
import "./album-panel.css";
import "./lyrics-page.css";
import "./signal-page.css";
import "./music-theme-switch.css";
import "./header-appearance.css";
import "./lone-trail-demo-structure.css";
import "./lone-trail.css";
import { assetUrl as publicAsset } from "./asset-url";
import { escapeHtml } from "./html";
import { playbackMarkup, playbackTime, setupMusicPlayback } from "./music-playback";
import { setupAlbumQueue } from "./album-queue";
import { musicBrowseControlsMarkup, syncMusicViewControls } from "./music-view-controls";
import { defaultMusicViewSettings, type MusicViewSettings } from "./music-view-settings";
import { processingDefault } from "./audio-processing-model.mjs";
import type { MusicPlayerState } from "./music-player";
import type { MusicAlbum, MusicTrack } from "./music-types";

const stage = document.querySelector<HTMLElement>("#stage")!;
const query = <T extends HTMLElement = HTMLElement>(selector: string) => stage.querySelector<T>(selector)!;
const esc = escapeHtml;
const events = new AbortController();
const covers = ["square.png", "portrait.png", "landscape.png"].map(name => publicAsset(`demo-covers/${name}`));
const tracks: MusicTrack[] = [
  ["星群之间", 252], ["远处的回声", 188], ["穿过静默", 226], ["夜间航线", 204],
  ["归航信号", 279], ["最后一道光", 195],
].map(([title, duration], index) => ({
  id: `lone-trail-demo-track-${index + 1}`, albumId: "lone-trail-demo-album",
  title: String(title), artist: "Aster Audio · 合成演示", duration: Number(duration),
  trackNumber: index + 1, discNumber: 1, format: "DEMO", coverUrl: covers[index % covers.length],
  audioUrl: "", relativePath: "", browserPlayable: false,
}));
const album: MusicAlbum = {
  id: "lone-trail-demo-album", title: "星群之间", artist: "Aster Audio", year: 2026,
  genreId: "ambient", rawGenres: ["氛围音乐"], folder: "", coverUrl: covers[0],
  description: "这是一张用于观察孤星主题字级、动作与阅读层次的合成专辑。所有曲目和时长均为界面示例，不对应音频文件。",
  tracks, producers: [{ name: "Rhine Music Demo", role: "视觉样本", source: "manual" }], offline: false,
};
const state: MusicPlayerState = {
  transport: "paused", currentTrack: tracks[0], queue: tracks, currentIndex: 0,
  playbackOrder: "default", playing: false, loading: false, duration: tracks[0].duration,
  currentTime: 0, volume: .65, volumeLocked: false, songFadeEnabled: false,
  bgmVolume: 0, bgmEnabled: false, bgmPlaying: false, bgmError: null, error: null,
  sonySettings: { dsee: false, dc: 0, vinyl: 0 }, sonyExecution: { streaming: false, parallel: false },
  sonyProcessing: { state: "off", progress: 0 }, backend: "browser",
  outputSettings: { backend: "browser", device: -1, channel: 0, dsdMode: "pcm", wasapiDevice: "default",
    wasapiMode: "shared", wasapiDsdMode: "pcm", processing: structuredClone(processingDefault) },
};
let view: MusicViewSettings = { ...defaultMusicViewSettings };
type Page = "music" | "lyrics" | "signal" | "eq" | "theme" | "settings";
type DetailTab = "tracks" | "about" | "credits";
type Scenario = "ready" | "loading" | "empty" | "error";
let page: Page = "music", detailTab: DetailTab = "tracks", detailsOpen = false;
let theme: "day" | "night" = "night", reduced = false, scenario: Scenario = "ready";
let modalTrigger: HTMLElement | null = null, modalOpen = false;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let lastTick = performance.now();
const lyricLines = ["在无声的边界，留下一个名字", "越过长夜，越过尚未抵达的光", "让回声沿着轨道，慢慢靠近", "我们在星群之间，再次听见彼此", "每一个停顿，都有自己的方向", "天光到来之前，继续向前"];
const nav = [
  ["library", "唱片", "LIBRARY"], ["playback-queue", "队列", "QUEUE"], ["lyrics", "歌词", "LYRICS"],
  ["signal", "信号", "SOUND"], ["eq", "均衡器", "EQ"], ["theme", "外观", "STYLE"],
  ["search", "搜索", "SEARCH"], ["settings", "设置", "SETTINGS"],
] as const;
const icon = (path: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">${path}</svg>`;
const icons = {
  library: icon('<path d="M4 4h5v16H4zM12 4h4v16h-4zM18 5l3 14"/>'),
  queue: icon('<path d="M8 5h13M8 12h13M8 19h9"/><circle cx="3" cy="5" r="1"/><circle cx="3" cy="12" r="1"/><circle cx="3" cy="19" r="1"/>'),
  lyrics: icon('<path d="M5 3h14v18H5zM8 7h8M8 11h8M8 15h5"/>'),
  signal: icon('<path d="M3 15V9M7 19V5M12 21V3M17 18V6M21 15V9"/>'),
};
const pageHeading = (tag: string, title: string, description: string) => `<header class="settings-page-heading"><div><small>${tag}</small><h1 tabindex="-1">${title}</h1><p>${description}</p></div></header>`;
const appearanceControls = () => `<div class="theme-mode-buttons" role="group" aria-label="日夜模式"><button type="button" data-theme="day" aria-pressed="false">日间</button><button type="button" data-theme="night" aria-pressed="true">深夜</button></div>`;

Object.assign(stage.dataset, { design: "lone-trail", demo: "true", page, mode: "archive", theme,
  reducedMotion: "false", musicLayout: view.layout, albumPanel: "true", libraryEmpty: "false", playbackVisible: "true" });
stage.innerHTML = `
  <header class="music-header">
    <button class="music-brand" type="button" data-action="library" aria-label="回到孤星视效Demo主页"><strong>RHINE MUSIC</strong><span>孤星 / LONE TRAIL</span></button>
    <nav class="music-topnav" aria-label="音乐终端导航">${nav.map(([action, label, short]) => `<button type="button" data-action="${action}" aria-label="${label}" aria-pressed="${action === "library"}"><span>${short}</span></button>`).join("")}</nav>
    <div class="header-appearance">${appearanceControls()}</div>
  </header>
  <aside class="demo-banner" aria-label="演示范围"><strong>主题视效 DEMO</strong><span>内存合成数据 · 点击播放只模拟界面，不发声</span><label>示例状态 <select id="demo-scenario"><option value="ready">就绪</option><option value="loading">等待</option><option value="empty">空内容</option><option value="error">异常</option></select></label><label><input type="checkbox" data-demo-reduced> 减少动画</label></aside>
  <div id="demo-main">
    <section id="music-browse" class="music-browse" aria-label="专辑界面示例">
      ${musicBrowseControlsMarkup(view)}
      <div class="demo-identity-and-entries">
        <div class="demo-theme-identity"><img src="${esc(publicAsset("assets/lone-trail/identity-main.png"))}" alt="孤星主题：唱片槽纹、档案脊与观测星轴组成的Rhine Music图形"><small>RHINE MUSIC / LONE TRAIL</small></div>
        <nav class="demo-entry-grid" aria-label="主要功能入口">${[
          ["library", "LIBRARY", "音乐档案", icons.library], ["playback-queue", "QUEUE", "播放队列", icons.queue],
          ["lyrics", "LYRICS", "歌词", icons.lyrics], ["signal", "SOUND", "信号与声音", icons.signal],
        ].map(([action, label, zh, graphic]) => `<button type="button" class="lone-trail-demo-entry" data-action="${action}"><span class="demo-entry-art" aria-hidden="true">${graphic}</span><strong>${label}</strong><span>${zh}</span></button>`).join("")}</nav>
      </div>
      <div class="demo-collection-placeholder" role="note"><small id="demo-layout-label">MATRIX / 唱片选区占位</small><strong>唱片盒与选取动效留待下一阶段</strong><p>本阶段仅观察主题艺术、功能入口和控件。此区域没有初始化三维场景。</p><span id="demo-browse-summary"></span></div>
      <aside class="album-panel" data-panel-state="browse" aria-label="专辑报告示例"><div class="album-panel-scroll">
        <div class="album-callout"><p class="music-eyebrow">ALBUM RECORD / 合成演示专辑</p><div class="selection-rule"><span id="selection-code">ALBUM <span id="selection-code-number">001</span></span><span id="selection-format">DEMO / 无音频</span></div><h1 id="selection-title">星群之间</h1><p id="selection-artist" class="selection-artist">Aster Audio</p><div id="selection-meta" class="selection-meta">6 首合成曲目 · 2026 · 氛围音乐</div><div class="selection-profile"><div class="selection-profile-heading"><span>专辑档案</span><span>ALBUM PROFILE</span></div><dl><div><dt>内容</dt><dd>本地界面示例</dd></div><div><dt>数据</dt><dd>仅保存在当前页面内存</dd></div></dl></div><div class="album-actions" role="group" aria-label="专辑操作"><button type="button" class="browse-play-album" data-action="play-album"><span class="play-album-label">播放专辑</span><span class="play-album-access-label" aria-hidden="true">PLAY</span><span class="play-album-icon" aria-hidden="true">▶</span></button><button type="button" class="open-album" data-action="open"><span class="open-album-label">打开专辑</span><span class="open-album-access-label" aria-hidden="true">OPEN</span><span class="open-album-arrow" aria-hidden="true">↗</span></button></div></div>
        <article id="album-detail-content" hidden><button type="button" class="music-back" data-action="back">← 返回报告 <kbd>ESC</kbd></button><div class="music-tabs" role="tablist" aria-label="专辑详情"><button id="demo-tab-tracks" type="button" role="tab" data-demo-tab="tracks" aria-controls="demo-tab-panel" aria-selected="true">曲目</button><button id="demo-tab-about" type="button" role="tab" data-demo-tab="about" aria-controls="demo-tab-panel" aria-selected="false" tabindex="-1">专辑介绍</button><button id="demo-tab-credits" type="button" role="tab" data-demo-tab="credits" aria-controls="demo-tab-panel" aria-selected="false" tabindex="-1">制作人员</button></div><div id="demo-tab-panel" role="tabpanel" aria-labelledby="demo-tab-tracks" tabindex="0"></div></article>
        <div class="demo-status-message" role="status" hidden></div>
      </div></aside>
    </section>
    <section id="music-lyrics-page" class="music-settings-page music-lyrics-page" hidden>${pageHeading("LYRICS / LISTENING", "歌词", "合成歌词随模拟播放时间变化；点击任一行可定位。")}
      <div id="lyrics-page-content"><div class="lyrics-workspace"><aside class="lyrics-side"><img class="demo-page-cover" src="${esc(covers[0])}" alt="项目演示封面"><h2>星群之间</h2><p>Aster Audio</p><button type="button" data-action="play-pause">播放 / 暂停</button><button type="button" data-action="lyrics-options">歌词选项</button></aside><div class="lyrics-main"><div class="lyrics-source-tabs" role="group" aria-label="演示歌词来源"><button type="button" data-demo-lyric-source="local" aria-pressed="true">合成歌词</button><button type="button" data-demo-lyric-source="translation" aria-pressed="false">译文示例</button></div><div class="lyrics-lines">${lyricLines.map((line, index) => `<button type="button" class="lyric-line" data-demo-lyric="${index}" data-time="${index * 35}"><small>${playbackTime(index * 35)}</small><span>${esc(line)}</span></button>`).join("")}</div></div></div></div>
    </section>
    <section id="music-signal-page" class="music-settings-page music-signal-page" hidden>${pageHeading("SOUND / VISUAL SAMPLE", "信号与声音", "以下为明确标注的合成动画，不是音频采样或设备读数。")}
      <div id="signal-page-content" class="signal-workspace"><div class="signal-toolbar"><div class="signal-ident"><i class="signal-square"></i><strong class="signal-status">模拟 / 未播放</strong></div><div class="signal-models" role="group" aria-label="信号显示模式"><button type="button" data-demo-signal="bars" aria-pressed="true">柱状</button><button type="button" data-demo-signal="wave" aria-pressed="false">波形</button></div></div><div class="signal-viewport"><div class="demo-spectrum" role="img" aria-label="合成信号图形">${Array.from({ length: 32 }, (_, i) => `<i style="--band:${i}" aria-hidden="true"></i>`).join("")}</div><p class="demo-signal-caption">SYNTHETIC SIGNAL · 合成动画</p></div><div class="signal-trace"><label>模拟播放位置 <input type="range" id="demo-signal-seek" min="0" max="252" step="1" value="0"></label><span class="signal-trace-time">0:00 / 4:12</span><button type="button" data-action="play-pause">播放 / 暂停</button></div></div>
    </section>
    <section id="music-eq-page" class="music-settings-page music-eq-page" hidden>${pageHeading("AUDIO / EQUALIZER", "均衡器", "仅用于控件外观与交互评审；不会处理音频。")}
      <div class="demo-eq-controls">${[60, 250, 1000, 4000, 12000].map((frequency, index) => `<label class="eq-band"><strong>${frequency >= 1000 ? `${frequency / 1000} kHz` : `${frequency} Hz`}</strong><input type="range" data-demo-eq="${index}" min="-12" max="12" step=".5" value="0" aria-label="${frequency} Hz增益"><output>0.0 dB</output></label>`).join("")}</div><div class="panel-actions"><button type="button" data-action="eq-reset">恢复平直</button><button type="button" data-action="eq-presets">选择演示预设</button></div>
    </section>
    <section id="music-theme-page" class="music-settings-page music-theme-page" hidden>${pageHeading("STYLE / LONE TRAIL", "孤星主题外观", "本页仅改变Demo显示；不会写入正式播放器偏好。")}
      <div id="theme-page-content"><h2>日夜模式</h2>${appearanceControls()}<label class="demo-setting-row"><span>减少动画</span><input type="checkbox" data-demo-reduced></label><p>主题身份、功能入口、专辑报告与播放台共用一套图形语言。唱片盒体与选择动画本阶段占位。</p><button type="button" data-action="library">返回主题主页</button></div>
    </section>
    <section id="music-settings" class="music-settings-page" hidden>${pageHeading("SYSTEM / DEMO SETTINGS", "演示设置", "所有开关只保存在当前页面内存，刷新即恢复。")}
      <div class="settings-page-content"><label class="demo-setting-row"><span>减少动画</span><input type="checkbox" data-demo-reduced></label><label class="demo-setting-row"><span>合成提示说明</span><input type="checkbox" id="demo-help" checked></label><div class="panel-actions"><button type="button" data-action="demo-reset">重置演示状态</button><button type="button" data-action="about-demo">关于本演示</button></div><p>音乐库目录、在线服务、设备选择与正式主题持久化尚未接入。</p></div>
    </section>
  </div>
  ${playbackMarkup()}
  <div id="music-panel-root"></div><div id="music-toast" role="status" aria-live="polite"></div>
`;

const currentLyric = () => lyricLines[Math.min(lyricLines.length - 1, Math.floor(state.currentTime / 35))];
const playback = setupMusicPlayback(query("#music-playback"), {
  seek: value => { state.currentTime = Math.max(0, Math.min(state.duration, value)); refresh(); },
  volume: value => { state.volume = value; refresh(); },
  cover: track => track.coverUrl,
  order: value => { setOrder(value); notify("已切换演示播放顺序"); },
  currentLyric,
});
const queue = setupAlbumQueue(stage, {
  albumFor: id => id === album.id ? album : undefined,
  play: id => playTrack(id),
  closeOther: () => { closePanel(false); playback.closeMenu(); },
});
const systemReduced = matchMedia("(prefers-reduced-motion: reduce)");
function applyReduced() {
  const active = reduced || systemReduced.matches;
  stage.dataset.reducedMotion = String(active);
  stage.classList.toggle("reduce-motion", active);
  stage.querySelectorAll<HTMLInputElement>("[data-demo-reduced]").forEach(input => { input.checked = reduced; });
}
systemReduced.addEventListener("change", applyReduced, { signal: events.signal });
function notify(message: string) {
  clearTimeout(toastTimer);
  const toast = query("#music-toast"); toast.textContent = message; toast.classList.add("visible");
  toastTimer = setTimeout(() => { toast.classList.remove("visible"); toast.textContent = ""; }, 2600);
}
function trackRows(items: readonly MusicTrack[]) {
  return items.map(track => `<button type="button" class="track-row${track.id === state.currentTrack?.id ? " playing" : ""}" data-demo-track="${track.id}" aria-label="模拟播放 ${esc(track.title)}"><span class="track-number">${String(track.trackNumber).padStart(2, "0")}</span><span class="track-name"><strong>${esc(track.title)}</strong><small>${esc(track.artist)}</small></span><span class="track-format">DEMO</span><span class="track-duration">${playbackTime(track.duration)}</span></button>`).join("");
}
function renderTab() {
  query("#demo-tab-panel").setAttribute("aria-labelledby", `demo-tab-${detailTab}`);
  stage.querySelectorAll<HTMLButtonElement>("[data-demo-tab]").forEach(button => {
    const active = button.dataset.demoTab === detailTab;
    button.setAttribute("aria-selected", String(active)); button.tabIndex = active ? 0 : -1;
  });
  query("#demo-tab-panel").innerHTML = detailTab === "tracks" ? trackRows(tracks)
    : detailTab === "about" ? `<div class="album-about"><h2>专辑介绍</h2><p>${esc(album.description!)}</p><p>此处用于检查长正文、段间距与主题阅读层。唱片选取区和盒体没有在本页初始化。</p><button type="button" data-action="album-menu">更多专辑操作</button></div>`
      : `<div class="producer-section"><h2>制作人员</h2><dl><dt>视觉演示</dt><dd>Rhine Music Demo</dd><dt>音乐内容</dt><dd>没有音频文件；只使用合成元数据。</dd></dl></div>`;
}
function showDetails(open: boolean) {
  detailsOpen = open; stage.dataset.mode = open ? "detail" : "archive";
  query(".album-panel").dataset.panelState = open ? "expanded" : "browse";
  query("#album-detail-content").hidden = !open;
  query(".album-actions").hidden = open;
  if (open) { renderTab(); query<HTMLButtonElement>(`#demo-tab-${detailTab}`).focus({ preventScroll: true }); }
}
function navigate(next: Page) {
  closePanel(false); queue.close(false); playback.closeMenu(); page = next; stage.dataset.page = next;
  query("#music-browse").hidden = next !== "music";
  const ids: Record<Exclude<Page, "music">, string> = { lyrics: "music-lyrics-page", signal: "music-signal-page", eq: "music-eq-page", theme: "music-theme-page", settings: "music-settings" };
  for (const [key, id] of Object.entries(ids)) query(`#${id}`).hidden = key !== next;
  stage.querySelectorAll<HTMLButtonElement>(".music-topnav button").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.action === (next === "music" ? "library" : next)));
  });
  if (next !== "music") query<HTMLElement>(`#${ids[next]} h1`).focus({ preventScroll: true });
  refresh();
}
function setTheme(next: "day" | "night") {
  theme = next; stage.dataset.theme = next;
  stage.querySelectorAll<HTMLButtonElement>("[data-theme]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.theme === next)));
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", next === "night" ? "#111512" : "#f6edd9");
}
function applyView(next: Partial<MusicViewSettings>) {
  view = { ...view, ...next }; stage.dataset.musicLayout = view.layout;
  syncMusicViewControls(stage, view, view.show === "tracks" ? tracks.length : 1);
  const label = view.layout === "shelf" ? "ARRAY" : view.layout === "array" ? "MATRIX" : "GRID";
  query("#demo-layout-label").textContent = `${label} / 唱片选区占位`;
  query("#demo-browse-summary").textContent = `${view.show === "tracks" ? "曲目" : "专辑"} · ${view.group.toUpperCase()} · ${view.sort.toUpperCase()}（仅演示选项状态）`;
}
function playTrack(id: string) {
  const track = tracks.find(item => item.id === id); if (!track) return;
  scenario = "ready"; query<HTMLSelectElement>("#demo-scenario").value = scenario;
  Object.assign(state, { currentTrack: track, currentIndex: state.queue.findIndex(item => item.id === id), duration: track.duration,
    currentTime: 0, transport: "playing", playing: true, loading: false, error: null });
  lastTick = performance.now(); syncScenario(); refresh();
}
function setOrder(value: MusicPlayerState["playbackOrder"]) {
  state.playbackOrder = value;
  const ordered = [...tracks];
  if (value === "shuffle-tracks") {
    for (let index = ordered.length - 1; index > 0; index--) {
      const target = Math.floor(Math.random() * (index + 1));
      [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    }
  }
  // This demo has one album/folder, so shuffling those units keeps their track order.
  state.queue = ordered;
  state.currentIndex = ordered.findIndex(track => track.id === state.currentTrack?.id);
  refresh();
}
function togglePlayback() {
  if (scenario !== "ready") { notify("先将示例状态切回“就绪”即可模拟播放。"); return; }
  if (!state.currentTrack) { playTrack(tracks[0].id); return; }
  state.playing = !state.playing; state.transport = state.playing ? "playing" : "paused";
  lastTick = performance.now(); refresh();
}
function nextTrack(direction: number) {
  let next = state.currentIndex + direction;
  if (state.playbackOrder === "random" && direction > 0)
    next = (state.currentIndex + 1 + Math.floor(Math.random() * (state.queue.length - 1))) % state.queue.length;
  else if (state.playbackOrder === "repeat-queue") next = (next + state.queue.length) % state.queue.length;
  else next = Math.max(0, Math.min(state.queue.length - 1, next));
  const wasPlaying = state.playing; playTrack(state.queue[next].id);
  if (!wasPlaying) { state.playing = false; state.transport = "paused"; refresh(); }
}
function syncScenario() {
  const messages: Record<Scenario, string> = { ready: "", loading: "正在等待合成内容…（等待态示例，无网络请求）", empty: "没有可显示的演示内容。可以恢复示例。", error: "合成异常状态：内容暂不可用。点击重试恢复示例。" };
  const status = query(".demo-status-message"); status.hidden = scenario === "ready";
  status.innerHTML = messages[scenario] ? `<p>${messages[scenario]}</p><button type="button" data-action="demo-retry">${scenario === "error" ? "重试" : "恢复示例"}</button>` : "";
  query<HTMLButtonElement>(".browse-play-album").disabled = scenario !== "ready";
  query<HTMLButtonElement>(".open-album").disabled = scenario !== "ready";
  query(".album-callout").hidden = scenario === "empty";
  stage.dataset.libraryEmpty = String(scenario === "empty"); stage.dataset.demoScenario = scenario;
}
function setScenario(next: Scenario) {
  scenario = next; state.playing = false; state.loading = next === "loading";
  state.error = next === "error" ? "合成异常示例" : null;
  state.transport = next === "loading" ? "loading" : next === "error" ? "error" : "paused";
  showDetails(false); queue.close(); syncScenario(); refresh();
}
function refresh() {
  playback.update(state); queue.update(state);
  query("#playback-state").textContent = scenario === "ready" ? state.playing ? "模拟播放 · 无音频" : "模拟暂停 · 无音频" : `${scenario === "loading" ? "等待" : scenario === "empty" ? "空内容" : "异常"}示例`;
  query<HTMLInputElement>("#playback-progress").disabled = scenario !== "ready";
  query<HTMLButtonElement>("#playback-toggle").disabled = scenario !== "ready";
  query<HTMLButtonElement>('[data-action="track-next"]').disabled = scenario !== "ready" ||
    (state.currentIndex >= state.queue.length - 1 && !["repeat-queue", "random"].includes(state.playbackOrder));
  query<HTMLButtonElement>('[data-action="track-previous"]').disabled = scenario !== "ready";
  stage.querySelectorAll<HTMLButtonElement>(".track-row[data-demo-track]").forEach(row => row.classList.toggle("playing", row.dataset.demoTrack === state.currentTrack?.id));
  const lyric = Math.min(lyricLines.length - 1, Math.floor(state.currentTime / 35));
  stage.querySelectorAll<HTMLElement>("[data-demo-lyric]").forEach((row, index) => { row.classList.toggle("is-current", index === lyric); row.setAttribute("aria-current", String(index === lyric)); });
  query(".signal-status").textContent = state.playing ? "模拟 / 运行中" : "模拟 / 已暂停";
  query(".signal-trace-time").textContent = `${playbackTime(state.currentTime)} / ${playbackTime(state.duration)}`;
  const seek = query<HTMLInputElement>("#demo-signal-seek"); seek.max = String(state.duration); seek.value = String(state.currentTime);
  if (page === "signal") stage.querySelectorAll<HTMLElement>(".demo-spectrum i").forEach((bar, index) => {
    const phase = stage.dataset.reducedMotion === "true" ? 0 : state.currentTime;
    bar.style.height = `${12 + (Math.sin(index * .48 + phase * 1.7) + 1) * 24 + (Math.cos(index * .91 - phase) + 1) * 12}%`;
  });
}
function closePanel(restoreFocus = true) {
  if (!modalOpen) return; modalOpen = false;
  query("#music-panel-root").replaceChildren();
  [query("#demo-main"), query(".music-header"), query(".demo-banner"), query("#music-playback")].forEach(node => { node.inert = false; });
  modalTrigger?.setAttribute("aria-expanded", "false");
  if (restoreFocus && modalTrigger?.isConnected) modalTrigger.focus({ preventScroll: true });
  modalTrigger = null;
}
function openPanel(title: string, html: string, trigger?: HTMLElement, kind = "demo") {
  closePanel(false); queue.close(false); playback.closeMenu();
  modalTrigger = trigger ?? document.activeElement as HTMLElement; modalOpen = true;
  modalTrigger?.setAttribute("aria-expanded", "true");
  query("#music-panel-root").innerHTML = `<div class="music-panel-scrim music-panel-backdrop" data-action="dismiss-panel"><section class="music-panel" data-panel="${kind}" id="${kind === "audio-info" ? "music-audio-info" : "demo-dialog"}" role="dialog" aria-modal="true" aria-labelledby="music-panel-title"><div class="panel-heading"><div><small>LONE TRAIL / DEMO</small><h2 id="music-panel-title">${esc(title)}</h2></div><button type="button" data-action="close-panel" aria-label="关闭弹层">×</button></div><div id="panel-body">${html}</div></section></div>`;
  [query("#demo-main"), query(".music-header"), query(".demo-banner"), query("#music-playback")].forEach(node => { node.inert = true; });
  query<HTMLElement>("#panel-body input, #panel-body button, #music-panel-root button").focus({ preventScroll: true });
}
function searchResults(value: string) {
  const filtered = tracks.filter(track => `${track.title} ${track.artist}`.toLocaleLowerCase().includes(value.trim().toLocaleLowerCase()));
  query("#demo-search-results").innerHTML = filtered.length ? trackRows(filtered) : '<p class="empty-tracks">没有符合条件的合成曲目。</p><button type="button" data-action="clear-search">清除搜索</button>';
}
stage.addEventListener("click", event => {
  const target = (event.target as Element).closest<HTMLElement>("button, [data-action]"); if (!target) return;
  if (target instanceof HTMLButtonElement && target.disabled) return;
  if (target.dataset.theme === "day" || target.dataset.theme === "night") { setTheme(target.dataset.theme); return; }
  if (target.dataset.demoTrack) { closePanel(false); playTrack(target.dataset.demoTrack); return; }
  if (target.dataset.demoTab) { detailTab = target.dataset.demoTab as DetailTab; renderTab(); return; }
  if (target.dataset.musicLayout) { applyView({ layout: target.dataset.musicLayout as MusicViewSettings["layout"] }); return; }
  if (target.dataset.musicBrowseField) { applyView({ [target.dataset.musicBrowseField]: target.dataset.value } as Partial<MusicViewSettings>); return; }
  if (target.dataset.musicGridSize) { applyView({ gridPageSize: Number(target.dataset.musicGridSize) as MusicViewSettings["gridPageSize"] }); return; }
  if (target.dataset.demoLyric !== undefined) { state.currentTime = Number(target.dataset.time); refresh(); return; }
  if (target.dataset.demoLyricSource) { stage.querySelectorAll<HTMLElement>("[data-demo-lyric-source]").forEach(button => button.setAttribute("aria-pressed", String(button === target))); query(".lyrics-lines").dataset.source = target.dataset.demoLyricSource; notify(target.dataset.demoLyricSource === "translation" ? "译文样式示例已开启" : "已回到合成歌词"); return; }
  if (target.dataset.demoSignal) { query(".demo-spectrum").dataset.signalMode = target.dataset.demoSignal; stage.querySelectorAll<HTMLElement>("[data-demo-signal]").forEach(button => button.setAttribute("aria-pressed", String(button === target))); return; }
  const action = target.dataset.action;
  if (action === "library") { navigate("music"); return; }
  if (["lyrics", "signal", "eq", "theme", "settings"].includes(action ?? "")) { navigate(action as Page); return; }
  switch (action) {
    case "open": showDetails(true); break;
    case "back": showDetails(false); query(".open-album").focus({ preventScroll: true }); break;
    case "play-album": playTrack(tracks[0].id); break;
    case "play-pause": togglePlayback(); break;
    case "stop": state.playing = false; state.transport = "paused"; state.currentTime = 0; refresh(); break;
    case "track-next": nextTrack(1); break;
    case "track-previous": nextTrack(-1); break;
    case "locate-playing": navigate("music"); showDetails(true); break;
    case "playback-queue": queue.toggle(target); break;
    case "foobar-shuffle": setOrder("shuffle-tracks"); playTrack(state.queue[0].id); notify("已打乱合成队列，未播放音频。"); break;
    case "search": openPanel("搜索合成曲目", '<label class="demo-search-label">关键词<input type="search" id="demo-search" placeholder="搜索名称或艺术家" autocomplete="off"></label><div id="demo-search-results"></div>', target, "search"); searchResults(""); break;
    case "clear-search": query<HTMLInputElement>("#demo-search").value = ""; searchResults(""); query("#demo-search").focus(); break;
    case "audio-info": openPanel("音频信息 · 界面示例", '<div class="audio-info"><h3>未连接音频设备</h3><p>当前计时、音量和信号均由内存数据模拟。没有解码器、DSP、采样率或设备状态可供报告。</p><dl><dt>数据来源</dt><dd>合成曲目</dd><dt>音频输出</dt><dd>未初始化</dd></dl></div>', target, "audio-info"); break;
    case "lyrics-options": openPanel("歌词选项", '<label class="demo-setting-row"><span>行距示例</span><input id="demo-lyric-spacing" type="range" min="1" max="2" step=".1" value="1.5"></label><p>仅调整当前合成歌词的显示间距。</p>', target); break;
    case "album-menu": openPanel("专辑操作", '<p>这些操作仅作用于内存示例。</p><div class="panel-actions"><button type="button" data-action="play-album">模拟播放专辑</button><button type="button" data-action="demo-note">查看说明</button></div>', target); break;
    case "demo-note": notify("合成专辑没有文件，不执行资料写回。"); break;
    case "eq-reset": stage.querySelectorAll<HTMLInputElement>("[data-demo-eq]").forEach(input => { input.value = "0"; input.nextElementSibling!.textContent = "0.0 dB"; }); break;
    case "eq-presets": openPanel("演示预设", '<div class="panel-actions"><button type="button" data-action="eq-flat">平直</button><button type="button" data-action="eq-warm">暖色</button></div><p>只改变滑块位置，不处理声音。</p>', target); break;
    case "eq-flat": case "eq-warm": stage.querySelectorAll<HTMLInputElement>("[data-demo-eq]").forEach((input, index) => { const value = action === "eq-flat" ? 0 : [3, 2, 0, -1, -2][index]; input.value = String(value); input.nextElementSibling!.textContent = `${value.toFixed(1)} dB`; }); closePanel(); break;
    case "demo-retry": query<HTMLSelectElement>("#demo-scenario").value = "ready"; setScenario("ready"); break;
    case "demo-reset": closePanel(false); state.queue = tracks; state.currentIndex = 0; state.currentTrack = tracks[0]; state.duration = tracks[0].duration; state.currentTime = 0; state.volume = .65; state.playbackOrder = "default"; reduced = false; applyReduced(); setTheme("night"); applyView({ ...defaultMusicViewSettings }); query<HTMLSelectElement>("#demo-scenario").value = "ready"; setScenario("ready"); navigate("music"); notify("演示状态已重置，正式偏好未改变。"); break;
    case "about-demo": openPanel("关于主题视效 Demo", '<p>本入口复用播放器的播放控件、浏览控件与队列模块。所有交互只操作当前页面内存；不初始化Three、音频、真实曲库、设备或API。</p><p>唱片盒体和选择动效暂为空白占位。刷新不会保留本页设置。</p>', target); break;
    case "close-panel": closePanel(); break;
    case "dismiss-panel": if (event.target === target) closePanel(); break;
  }
}, { signal: events.signal });
stage.addEventListener("input", event => {
  const input = event.target as HTMLInputElement;
  if (input.id === "demo-search") searchResults(input.value);
  if (input.dataset.demoEq !== undefined) input.nextElementSibling!.textContent = `${Number(input.value).toFixed(1)} dB`;
  if (input.id === "demo-signal-seek") { state.currentTime = Number(input.value); refresh(); }
  if (input.id === "demo-lyric-spacing") query(".lyrics-lines").style.setProperty("--demo-lyric-spacing", input.value);
}, { signal: events.signal });
stage.addEventListener("change", event => {
  const input = event.target as HTMLInputElement;
  if (input.matches("[data-demo-reduced]")) { reduced = input.checked; applyReduced(); }
  if (input.id === "demo-scenario") setScenario(input.value as Scenario);
  if (input.id === "demo-help") stage.classList.toggle("demo-help-hidden", !input.checked);
}, { signal: events.signal });
document.addEventListener("keydown", event => {
  if (event.defaultPrevented || event.isComposing) return;
  if (modalOpen) {
    if (event.key === "Escape") { event.preventDefault(); closePanel(); return; }
    if (event.key === "Tab") {
      const items = [...query("#music-panel-root").querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select, [tabindex="0"]')];
      const first = items[0], last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    return;
  }
  if (queue.isOpen) return;
  const target = event.target as HTMLElement;
  if (target.matches("[data-demo-tab]") && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
    event.preventDefault(); const names: DetailTab[] = ["tracks", "about", "credits"];
    const index = event.key === "Home" ? 0 : event.key === "End" ? 2 : (names.indexOf(detailTab) + (event.key === "ArrowRight" ? 1 : 2)) % 3;
    detailTab = names[index]; renderTab(); query(`#demo-tab-${detailTab}`).focus(); return;
  }
  if (event.key === "Escape" && detailsOpen) { showDetails(false); query(".open-album").focus(); return; }
  if (event.key === " " && !target.closest("input, textarea, select, button, [contenteditable=true]")) { event.preventDefault(); togglePlayback(); }
}, { signal: events.signal });
document.addEventListener("visibilitychange", () => { lastTick = performance.now(); }, { signal: events.signal });
const clock = setInterval(() => {
  const now = performance.now(); const elapsed = (now - lastTick) / 1000; lastTick = now;
  if (!state.playing || document.hidden || scenario !== "ready") return;
  state.currentTime = Math.min(state.duration, state.currentTime + elapsed);
  if (state.currentTime >= state.duration) {
    if (state.playbackOrder === "repeat-track") state.currentTime = 0;
    else if (state.playbackOrder === "random") { nextTrack(1); return; }
    else if (state.currentIndex < state.queue.length - 1) { playTrack(state.queue[state.currentIndex + 1].id); return; }
    else if (state.playbackOrder === "repeat-queue") { playTrack(state.queue[0].id); return; }
    else { state.playing = false; state.transport = "paused"; }
  }
  refresh();
}, 200);
window.addEventListener("pagehide", () => { clearInterval(clock); clearTimeout(toastTimer); events.abort(); queue.destroy(); playback.destroy(); }, { once: true });
applyReduced(); setTheme(theme); applyView(view); syncScenario(); renderTab(); refresh();
