import { ArchiveScene } from "./scene";
import { setMusicAlbums } from "./data";
import { configureMusicCatalog, focusMusicEntry } from "./music-catalog";
import { getMusicCatalogShelves } from "./music-catalog-shelves";
import { isMusicDesign, normalizeMusicStyle, type MusicStyle } from "./music-style";
import { normalizeCaseSettings, type CaseSettings } from "./case-settings";
import { frameRateLimits, qualityPresets, resolutionSettings, type QualityPreset, type RenderQuality, type ResolutionSettings } from "./render-quality";
import { detectionQuality, detectionTargetFps, isDetectionWave, qualityScenarios, recommendQuality, slowFrameThreshold, QUALITY_DETECTION_MIN_SAMPLES, type QualityDetectionResult, type QualityPresetMetrics, type QualityScenario, type QualityScenarioMetrics } from "./quality-detection";
import type { MusicAlbum, MusicGenre, MusicTrack } from "./music-types";

const PROTOCOL = "personal-music-player-quality-benchmark-v1";
const token = new URLSearchParams(location.search).get("run") ?? "";
const allPresets = Object.keys(qualityPresets) as QualityPreset[];
const scenarioDurationMs = 1_500;
const scenarioMaxDurationMs = 5_000;
const stage = document.querySelector<HTMLElement>("#benchmark-scene")!;

type InitMessage = {
  protocol: string;
  type: "init";
  token: string;
  width: number;
  height: number;
  resolution: unknown;
  maxFps: RenderQuality["maxFps"];
  wave: RenderQuality["wave"];
  style: MusicStyle;
  theme: "day" | "night";
  caseSettings: CaseSettings;
};

type BenchmarkInit = Omit<InitMessage, "protocol" | "type" | "token" | "resolution"> & { resolution: ResolutionSettings };

let init: BenchmarkInit | undefined;
let scene: ArchiveScene | undefined;
let cancelled = false;
let started = false;
let finished = false;
let parentConnected = false;
let nativeDpr = 1;
let lastProgress = -1;

function send(message: Record<string, unknown>) {
  if (!token || !parentConnected) return;
  parent.postMessage({ protocol: PROTOCOL, token, ...message }, location.origin);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isInitMessage(value: unknown): value is InitMessage {
  if (!isRecord(value)) return false;
  return value.protocol === PROTOCOL && value.type === "init" && value.token === token &&
    Number.isInteger(value.width) && Number.isInteger(value.height) &&
    Number(value.width) >= 640 && Number(value.width) <= 8192 &&
    Number(value.height) >= 360 && Number(value.height) <= 8192 &&
    isRecord(value.resolution) && frameRateLimits.some(limit => limit === value.maxFps) && isDetectionWave(value.wave) &&
    isRecord(value.style) && isMusicDesign(value.style.design) &&
    (value.theme === "day" || value.theme === "night") && isRecord(value.caseSettings);
}

function progress(preset: QualityPreset, scenario: QualityScenario, phase: "loading" | "warmup" | "measuring", percent: number) {
  const safePercent = Math.max(0, Math.min(100, percent));
  if (Math.abs(safePercent - lastProgress) < 1 && phase === "measuring") return;
  lastProgress = safePercent;
  send({ type: "progress", preset, scenario, phase, progress: safePercent });
}

function makeSyntheticLibrary() {
  const genres: MusicGenre[] = Array.from({ length: 6 }, (_, index) => ({
    id: `benchmark-genre-${index + 1}`,
    name: `Fixture Group ${String(index + 1).padStart(2, "0")}`,
  }));
  const albums: MusicAlbum[] = Array.from({ length: 80 }, (_, index) => {
    const genre = genres[index % genres.length];
    const albumId = `quality-fixture-album-${String(index + 1).padStart(3, "0")}`;
    const tracks: MusicTrack[] = Array.from({ length: 2 }, (_, trackIndex) => ({
      id: `${albumId}-track-${trackIndex + 1}`,
      albumId,
      title: `Fixture Track ${trackIndex + 1}`,
      artist: `Fixture Artist ${index % 12 + 1}`,
      trackNumber: trackIndex + 1,
      discNumber: 1,
      duration: 180 + trackIndex * 20,
      format: "PCM",
      browserPlayable: false,
      audioUrl: "",
      relativePath: "",
    }));
    return {
      id: albumId,
      title: `Synthetic Album ${String(index + 1).padStart(3, "0")}`,
      artist: `Fixture Artist ${index % 12 + 1}`,
      year: 1980 + index % 42,
      genreId: genre.id,
      rawGenres: [genre.name],
      folder: `synthetic-fixture/${albumId}`,
      tracks,
      producers: [],
      offline: true,
    };
  });
  if (albums.length !== 80 || albums.some(album => !album.offline || album.coverUrl || album.tracks.length !== 2 ||
      album.tracks.some(track => track.browserPlayable || track.audioUrl)))
    throw new Error("合成曲库未通过离线数据检查。");
  return { albums, genres };
}

function assertViewport() {
  if (cancelled) throw new Error("__CANCELLED__");
  if (document.hidden) throw new Error("__HIDDEN__");
  if (!init || Math.round(innerWidth) !== init.width || Math.round(innerHeight) !== init.height || devicePixelRatio !== nativeDpr)
    throw new Error("__RESIZED__");
  return init;
}

async function idleTargetFps(maxFps: RenderQuality["maxFps"]) {
  const intervals: number[] = [];
  let previous: number | undefined;
  for (let i = 0; i < 32; i++) {
    const now = await new Promise<number>(resolve => requestAnimationFrame(resolve));
    assertViewport();
    if (previous !== undefined) intervals.push(now - previous);
    previous = now;
  }
  return detectionTargetFps(intervals, maxFps);
}

function assertCurrentEnvironment(scenario: QualityScenario) {
  const { width, height } = assertViewport();
  if (!scene || scene.musicDisplayLayout.effective !== (scenario === "matrix" ? "array" : "shelf"))
    throw new Error("检测场景布局无效，未提供画质建议。");
  if (stage.dataset.renderBackend !== "three-webgl")
    throw new Error("检测场景没有使用 Three.js WebGL 渲染，未提供画质建议。");
  const rect = stage.getBoundingClientRect();
  if (stage.clientWidth !== width || stage.clientHeight !== height ||
      scene.renderer.domElement.clientWidth !== width || scene.renderer.domElement.clientHeight !== height ||
      Math.abs(rect.width - width) > 0.5 || Math.abs(rect.height - height) > 0.5)
    throw new Error("检测画布尺寸与播放器舞台不一致，未提供画质建议。");
}

function metrics(scenario: QualityScenario, intervals: number[], targetFps: number): QualityScenarioMetrics {
  const slowFrameMs = slowFrameThreshold(targetFps);
  const sorted = [...intervals].sort((a, b) => a - b);
  const total = intervals.reduce((sum, value) => sum + value, 0);
  const p95 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] : 0;
  return {
    scenario,
    fps: total > 0 ? intervals.length * 1000 / total : 0,
    p95FrameMs: p95,
    slowFramePercent: intervals.length ? intervals.filter(value => value > slowFrameMs).length * 100 / intervals.length : 100,
    samples: intervals.length,
  };
}

function measureFrames(
  scenario: QualityScenario,
  presetIndex: number,
  targetFps: number,
  onFrame?: (elapsedMs: number) => void,
): Promise<QualityScenarioMetrics> {
  const intervals: number[] = [];
  const progressSpan = 100 / (allPresets.length * qualityScenarios.length);
  const progressBase = (presetIndex * qualityScenarios.length + qualityScenarios.indexOf(scenario)) * progressSpan;
  let firstInput: number | undefined;
  let firstCompletion: number | undefined;
  let previousCompletion: number | undefined;
  let frameCount = 0;
  let rafId = 0;

  return new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      if (rafId) cancelAnimationFrame(rafId);
      if (error) reject(error);
      else resolve(metrics(scenario, intervals, targetFps));
    };
    const tick = (frameTime: number) => {
      try {
        assertCurrentEnvironment(scenario);
        firstInput ??= frameTime;
        onFrame?.(frameTime - firstInput);
        const frame = scene!.renderer.info.render.frame;
        scene!.update(frameTime / 1000);
        const gl = scene!.renderer.getContext();
        if (gl.isContextLost()) throw new Error("WebGL 设备已中断，未提供画质建议。");
        if (frame === scene!.renderer.info.render.frame) throw new Error("检测帧未绘制，未提供画质建议。");
        gl.finish();
        const completed = performance.now();
        if (firstCompletion === undefined) firstCompletion = completed;
        if (previousCompletion !== undefined) intervals.push(completed - previousCompletion);
        previousCompletion = completed;
        frameCount++;
        if (frameCount % 12 === 0) {
          const elapsed = completed - firstCompletion;
          const fraction = Math.min(0.95, elapsed / scenarioDurationMs, intervals.length / QUALITY_DETECTION_MIN_SAMPLES);
          progress(allPresets[presetIndex], scenario, "measuring", progressBase + progressSpan * fraction);
        }
        const elapsed = completed - firstCompletion;
        if (elapsed >= scenarioDurationMs &&
            (intervals.length >= QUALITY_DETECTION_MIN_SAMPLES || elapsed >= scenarioMaxDurationMs)) {
          progress(allPresets[presetIndex], scenario, "measuring", progressBase + progressSpan);
          finish();
        } else rafId = requestAnimationFrame(tick);
      } catch (error) {
        finish(error as Error);
      }
    };
    rafId = requestAnimationFrame(tick);
  });
}

async function settleFrames(scenario: QualityScenario, count: number) {
  let remaining = count;
  await new Promise<void>((resolve, reject) => {
    const tick = (time: number) => {
      try {
        assertCurrentEnvironment(scenario);
        scene!.update(time / 1000);
        const gl = scene!.renderer.getContext();
        if (gl.isContextLost()) throw new Error("WebGL 设备已中断。");
        gl.finish();
        remaining--;
        if (remaining <= 0) resolve();
        else requestAnimationFrame(tick);
      } catch (error) { reject(error); }
    };
    requestAnimationFrame(tick);
  });
}

async function browse(scene: ArchiveScene, style: MusicStyle, scenario: "matrix" | "shelf", presetIndex: number, targetFps: number) {
  // Public MATRIX uses the looping array; ARRAY uses a finite shelf. Snap only
  // the layout handoff, never the navigation inputs being timed.
  const layout = scenario === "matrix" ? "array" : "shelf";
  scene.setReduced(true);
  configureMusicCatalog({ layout });
  scene.setMusicStyle(style);
  const keys = getMusicCatalogShelves(layout)[0]?.entryKeys;
  if (!keys || keys.length < 2) throw new Error("合成货架没有足够的检测目标。");
  const anchor = focusMusicEntry(keys[0])!;
  scene.select(anchor.recordIndex);
  scene.showMusicArchiveImmediately(performance.now() / 1000);
  scene.setReduced(false);
  await settleFrames(scenario, 12);
  if (!scene.musicArchiveInteractive) throw new Error("检测布局尚未就绪，未提供画质建议。");

  let nextInput = 90, slot = 0, direction = 1;
  return measureFrames(scenario, presetIndex, targetFps, elapsed => {
    // Follow adjacent entries in catalog order, not raw alternating genres.
    // Reverse at finite ARRAY edges; MATRIX continues through its loop.
    if (elapsed < nextInput) return;
    nextInput += 180;
    if (scenario === "shelf" && (slot + direction < 0 || slot + direction === keys.length)) direction *= -1;
    slot = (slot + direction) % keys.length;
    const entry = focusMusicEntry(keys[slot])!;
    scene.select(entry.recordIndex, { axis: "row", direction });
  });
}

async function runBenchmark(settings: BenchmarkInit): Promise<QualityDetectionResult> {
  init = settings;
  nativeDpr = devicePixelRatio;
  stage.style.width = `${settings.width}px`;
  stage.style.height = `${settings.height}px`;
  // Both themes offer the same reference test. Keep the user's case, mode
  // and resolution, but measure the full MATRIX / ARRAY rack, not a hidden
  // Reflections tray behind the Lone Trail instrument.
  const style = normalizeMusicStyle({ ...settings.style, design: "rhine" });
  stage.dataset.design = style.design;
  stage.dataset.page = "music";
  stage.dataset.layout = "desktop";
  const caseSettings = normalizeCaseSettings(settings.caseSettings, style.caseStyle);
  const { albums, genres } = makeSyntheticLibrary();
  setMusicAlbums(albums, genres, "genre");
  configureMusicCatalog({ layout: "array", show: "albums", group: "genre", sort: "artist" }, "");
  focusMusicEntry(albums[0].id);

  progress("performance", "matrix", "loading", 0);
  const targetFps = await idleTargetFps(settings.maxFps);
  scene = new ArchiveScene(stage);
  scene.enableSelectionLighting();
  await scene.load();
  if (cancelled) throw new Error("__CANCELLED__");
  scene.setTheme(settings.theme);
  scene.setMusicStyle(style);
  await scene.setCaseSettings(caseSettings);
  scene.setReduced(false);

  const measurements: QualityPresetMetrics[] = [];
  for (let presetIndex = 0; presetIndex < allPresets.length; presetIndex++) {
    const preset = allPresets[presetIndex];
    const quality = detectionQuality(preset, settings);
    progress(preset, "matrix", "warmup", (presetIndex / allPresets.length) * 100);
    scene.setQuality(quality);
    await scene.setCaseSettings(caseSettings);
    await scene.warmup();
    const matrix = await browse(scene, style, "matrix", presetIndex, targetFps);
    const shelf = await browse(scene, style, "shelf", presetIndex, targetFps);
    const anchor = focusMusicEntry(getMusicCatalogShelves("shelf")[0].entryKeys[0]);
    if (!anchor) throw new Error("合成货架没有固定开盒目标。");
    scene.select(anchor.recordIndex);
    scene.showMusicArchiveImmediately(performance.now() / 1000);
    await settleFrames("shelf", 8);
    scene.setMode("detail");
    const opening = await measureFrames("opening", presetIndex, targetFps);
    scene.setMode("archive");
    const closing = await measureFrames("closing", presetIndex, targetFps);
    measurements.push({ preset, scenarios: [matrix, shelf, opening, closing] });
    await settleFrames("shelf", 8);
  }

  return {
    targetFps,
    recommendation: recommendQuality(measurements, targetFps),
    effectiveLayout: "shelf",
    renderBackend: "three-webgl",
    measurements,
  };
}

function releaseScene() {
  if (!scene) return;
  try {
    scene.renderer.forceContextLoss();
    scene.renderer.dispose();
  } catch {}
  scene = undefined;
  stage.replaceChildren();
}

function finishCancelled() {
  if (finished) return;
  finished = true;
  releaseScene();
  send({ type: "cancelled" });
}

function finishError(error: unknown) {
  if (finished) return;
  if (cancelled || (error instanceof Error && error.message === "__CANCELLED__")) {
    finishCancelled();
    return;
  }
  finished = true;
  releaseScene();
  const message = error instanceof Error ? error.message : String(error);
  const safeMessage = message === "__HIDDEN__" ? "检测页面切到后台，结果已作废。"
    : message === "__RESIZED__" ? "窗口尺寸或显示比例已改变，结果已作废。"
      : message.slice(0, 240) || "检测失败，未提供画质建议。";
  send({ type: "error", error: safeMessage });
}

async function start(settings: BenchmarkInit) {
  if (started || finished) return;
  started = true;
  parentConnected = true;
  try {
    const result = await runBenchmark(settings);
    if (cancelled) finishCancelled();
    else {
      finished = true;
      releaseScene();
      send({ type: "result", result });
    }
  } catch (error) {
    finishError(error);
  }
}

function onParentMessage(event: MessageEvent) {
  if (!token || event.origin !== location.origin || event.source !== parent || !isRecord(event.data) ||
      event.data.protocol !== PROTOCOL || event.data.token !== token || typeof event.data.type !== "string") return;
  parentConnected = true;
  if (event.data.type === "cancel") {
    cancelled = true;
    if (!started) finishCancelled();
    return;
  }
  if (event.data.type !== "init" || started) return;
  if (!isInitMessage(event.data)) {
    finishError(new Error("检测配置无效，未提供画质建议。"));
    return;
  }
  void start({
    width: Number(event.data.width),
    height: Number(event.data.height),
    resolution: resolutionSettings(event.data.resolution),
    maxFps: event.data.maxFps,
    wave: event.data.wave,
    style: event.data.style,
    theme: event.data.theme,
    caseSettings: event.data.caseSettings,
  });
}

if (token && /^[0-9a-f]{48}$/i.test(token)) {
  window.addEventListener("message", onParentMessage);
  parent.postMessage({ protocol: PROTOCOL, type: "ready", token }, location.origin);
} else {
  document.body.textContent = "该页面仅用于播放器发起的隔离性能检测。";
}
