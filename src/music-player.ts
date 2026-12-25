import { trUi, ui, uiLanguage } from "./i18n.ts";
import { sourceKindOf } from "./music-source.mjs";
import type { MusicTrack } from "./music-types";
import { normalizeSony, sonyEnabled, prepareSonyAudio, type SonySettings, type SonyProcessing, type SonyExecution } from "./sony-audio.ts";
import { NativeAudio, normalizeOutput, isDsd, directDsd, discardNativeSession, hasSpectrumDemand, subscribeSpectrumDemand, type NativeStatus, type OutputSettings, type SongAudio, type NativePlaybackSession, type NativeOutputSnapshot, type SpectrumSnapshot } from "./native-audio.ts";
import { normalizeProcessing, type ProcessingSettings } from "./audio-processing-model.mjs";
import { deviceLost, driverReset, OutputDeviceProbe, pinnedOutput, protectedDefault, renderCallbackFailed, resolveOutput, windowsOutput } from './output-routing.ts';
import { normalizeTrackPlaybackOrder, orderPlaybackTracks, nextPlaybackTrackIndex, previousPlaybackTrackIndex, playbackListId, type AlbumPlaybackOrder, type PlaybackQueueScope, type PlaybackList } from "./music-playback-order.ts";
export type { AlbumPlaybackOrder, PlaybackQueueScope } from "./music-playback-order.ts";

export interface MusicPlayerState {
  transport: "idle" | "loading" | "playing" | "paused" | "error";
  currentTrack: MusicTrack | null;
  queue: readonly MusicTrack[];
  currentIndex: number;
  playbackOrder: PlaybackOrder;
  albumOrder?: AlbumPlaybackOrder;
  playbackScope?: PlaybackQueueScope;
  currentList?: PlaybackList;
  playbackContext?: string;
  canNext?: boolean;
  playing: boolean;
  loading: boolean;
  duration: number;
  currentTime: number;
  volume: number;
  songFadeEnabled: boolean;
  bgmVolume: number;
  bgmEnabled: boolean;
  bgmPlaying: boolean;
  error: string | null;
  bgmError: string | null;
  sonySettings: SonySettings;
  sonyExecution: SonyExecution;
  sonyProcessing: SonyProcessing;
  backend: OutputSettings['backend'];
  outputSettings: OutputSettings;
  outputFallback?: boolean;
  volumeLocked: boolean;
  nativeSessionId?: string;
  nativeOutputStatus?: NativeOutputSnapshot;
  transitionNote?: string;
  processingPending?: boolean;
}

type Listener = (state: MusicPlayerState) => void;
type Transport = MusicPlayerState["transport"];
type Fade = { timer: ReturnType<typeof setTimeout>; finish: () => void };
type ManualTransition = { id: string; queue: readonly MusicTrack[] };
export type PlaybackOrder = "default" | "repeat-queue" | "repeat-track" | "random" | "shuffle-tracks" | "shuffle-albums" | "shuffle-folders";

const PLAYBACK_ORDERS: readonly PlaybackOrder[] = [
  "default",
  "repeat-queue",
  "repeat-track",
  "random",
  "shuffle-tracks",
  "shuffle-albums",
  "shuffle-folders",
];
const isPlaybackOrder = (value: unknown): value is PlaybackOrder =>
  typeof value === "string" && (PLAYBACK_ORDERS as readonly string[]).includes(value);
const SONG_FADE_MS = 450;
const unit = (value: number) => Math.max(0, Math.min(1, value));
const seconds = (value: number) =>
  Number.isFinite(value) && value > 0 ? value : 0;
const trackSource = (track: MusicTrack) => track.audioUrl ||
  `${track.id.startsWith("ftp-") ? "/api/ftp/audio/" : "/api/audio/"}${encodeURIComponent(track.id)}`;
const uniqueTracks = (tracks: readonly MusicTrack[]): MusicTrack[] => {
  const seen = new Set<string>();
  return tracks.filter((track) => {
    if (seen.has(track.id)) return false;
    seen.add(track.id);
    return true;
  });
};

/** Music transport is independent from TerminalAudio and the Three.js scene lifecycle. */
export class MusicPlayer {
  private value: Omit<MusicPlayerState, "transport">;
  private listeners = new Set<Listener>();
  private song?: SongAudio;
  private songTrackId?: string;
  private songGain = 1;
  private songFade?: Fade;
  private readonly bgm: HTMLAudioElement;
  private transport: Transport = "idle";
  private operation = 0;
  private preferredOutput: OutputSettings;
  private readonly deviceProbe = new OutputDeviceProbe();
  private preflight?: number;
  private asioRetryAt = 0;
  private lastAsioReset = -Infinity;
  private interrupted?: { operation: number; until: number; position: number; endpoint?: string };
  private retryTimer?: ReturnType<typeof setTimeout>;
  private stalledSince?: number;
  private nativePauseWait?: { audio: NativeAudio; operation: number; task: Promise<void> };
  private bgmOperation = 0;
  private bgmTarget = 0;
  private bgmTask: Promise<void> = Promise.resolve();
  private fade?: Fade;
  private gestureReceived = false;
  private disposed = false;
  private pendingSeek: number | null = null;
  private sonyAbort?: AbortController;
  private songSettingsKey = "";
  private songSonyStartPosition = 0;
  private preparationPaused = false;
  private queuedSignature = "";
  private preloadTargetId?: string;
  private manualTransition?: ManualTransition;
  private originalQueue?: MusicTrack[];
  private archiveTracks?: MusicTrack[];
  private archiveTrackIds = new Set<string>();
  private archiveAlbumIds = new Set<string>();
  private archiveListIds?: ReadonlyMap<string, string>;
  private archiveListTitles = new Map<string, string>();
  private listSnapshotSource?: readonly MusicTrack[];
  private listSnapshot?: PlaybackList;
  private queueSnapshotSource?: readonly MusicTrack[];
  private queueSnapshot: readonly MusicTrack[] = Object.freeze([]);
  private processingOperation = 0;
  private processingRetryable = false;
  private retryingProcessing = false;
  private browserSpectrum?: { audio: HTMLAudioElement; context: AudioContext; source: MediaElementAudioSourceNode; analyser?: AnalyserNode; bins: Float32Array<ArrayBuffer>; waveform?: Float32Array<ArrayBuffer> };
  private browserSpectrumError = "";
  private unsubscribeSpectrumDemand: () => void = () => {};

  constructor(
    options: {
      volume?: number;
      songFadeEnabled?: boolean;
      bgmVolume?: number;
      bgmEnabled?: boolean;
      sonySettings?: SonySettings;
      sonyExecution?: SonyExecution;
      outputSettings?: OutputSettings;
    } = {},
  ) {
    this.preferredOutput = normalizeOutput(options.outputSettings);
    this.value = {
      currentTrack: null,
      queue: [],
      currentIndex: -1,
      playbackOrder: "default",
      albumOrder: "sequential",
      playbackScope: "album",
      playing: false,
      loading: false,
      duration: 0,
      currentTime: 0,
      volume: Number.isFinite(options.volume) ? unit(options.volume!) : 0.7,
      songFadeEnabled: options.songFadeEnabled ?? true,
      bgmVolume: Number.isFinite(options.bgmVolume)
        ? unit(options.bgmVolume!)
        : 0.18,
      bgmEnabled: options.bgmEnabled ?? true,
      bgmPlaying: false,
      error: null,
      bgmError: null,
      sonySettings: normalizeSony(options.sonySettings),
      sonyExecution: { streaming: options.sonyExecution?.streaming !== false, parallel: options.sonyExecution?.parallel !== false },
      sonyProcessing: { state: "off", progress: 0 },
      backend: this.preferredOutput.backend,
      outputSettings: this.preferredOutput,
      outputFallback: false,
      volumeLocked: false,
    };
    this.bgm = new Audio("/audio/atmosphere.ogg");
    this.bgm.loop = true;
    this.bgm.preload = "none";
    this.bgm.volume = 0;
    this.bgm.addEventListener("error", this.onBgmError);
    document.addEventListener("pointerdown", this.onGesture, { capture: true });
    document.addEventListener("keydown", this.onGesture, { capture: true });
    this.unsubscribeSpectrumDemand = subscribeSpectrumDemand(active => this.syncBrowserSpectrumDemand(active));
    // Intentionally no visibilitychange handler: music must continue in the background.
  }

  get state(): MusicPlayerState {
    // TRACKS can contain the whole visible archive. Copy a read-only snapshot
    // only when the queue changes, rather than on every progress notification.
    if (this.queueSnapshotSource !== this.value.queue) {
      this.queueSnapshotSource = this.value.queue;
      this.queueSnapshot = Object.freeze([...this.value.queue]);
    }
    return { ...this.value, transport: this.transport, queue: this.queueSnapshot,
      currentList: this.currentListSnapshot(),
      canNext: this.value.queue.length > 0 && this.value.currentIndex >= 0 &&
        (this.value.currentIndex < this.value.queue.length - 1 || !!this.archiveTracks?.length || this.queueScope() === "album" || this.value.playbackOrder === "repeat-queue"),
      sonySettings: { ...this.value.sonySettings }, sonyExecution: { ...this.value.sonyExecution }, sonyProcessing: { ...this.value.sonyProcessing },outputSettings:{...this.value.outputSettings},nativeSessionId:this.song instanceof NativeAudio?this.song.sessionId:undefined,
      volumeLocked:this.song instanceof NativeAudio?this.song.volumeLocked:this.value.volumeLocked,
      nativeOutputStatus:this.song instanceof NativeAudio&&this.songTrackId===this.value.currentTrack?.id?this.song.outputStatus:undefined };
  }

  /** Actual current-song frequency data; native DSD carriers are never analysed as PCM. */
  readSpectrum(): SpectrumSnapshot {
    if (!hasSpectrumDemand()) return { available: false, bands: [], reason: trUi("频谱采样未启用。") };
    if (!this.song || !this.value.currentTrack || !this.value.playing) return { available: false, bands: [], reason: this.transport === "paused" ? trUi("已暂停") : this.transport === "loading" ? trUi("缓冲中") : trUi("等待播放") };
    if (this.song instanceof NativeAudio) {
      const spectrum = this.song.outputStatus?.spectrum;
      if (!spectrum) return { available: false, bands: [], reason: trUi("正在等待原生频谱数据。") };
      const reason = spectrum.available ? undefined : /DSD|DoP/.test(spectrum.reason ?? "") ? trUi("DSD 直出暂不提供 PCM 频谱。") : /paused/.test(spectrum.reason ?? "") ? trUi("已暂停。") : /buffering/.test(spectrum.reason ?? "") ? trUi("正在等待音乐数据。") : /waiting/.test(spectrum.reason ?? "") ? trUi("频谱正在采样…") : trUi("当前播放路线暂无频谱。");
      return { ...spectrum, reason, stage: trUi("处理后 · 音量前") };
    }
    if (typeof HTMLAudioElement === "undefined" || !(this.song instanceof HTMLAudioElement) || typeof AudioContext === "undefined") return { available: false, bands: [], reason: trUi("当前播放环境不提供频谱采样。") };
    if (this.browserSpectrum?.audio !== this.song) this.attachBrowserSpectrum(this.song);
    else if (!this.browserSpectrum.analyser) this.syncBrowserSpectrumDemand(true);
    const session = this.browserSpectrum;
    if (!session?.analyser || session.context.state !== "running") return { available: false, bands: [], reason: this.browserSpectrumError || trUi("点击播放后启用频谱采样。") };
    session.analyser.getFloatFrequencyData(session.bins);
    const rate = session.context.sampleRate, maximum = Math.min(20000, rate / 2), fftSize = session.analyser.fftSize;
    const binHz = rate / fftSize;
    const binCount = Math.min(session.bins.length, Math.floor(maximum / binHz) + 1);
    const binsDb = Array.from({ length: binCount }, (_, bin) => {
      const value = session.bins[bin];
      return Number.isFinite(value) ? Math.max(-240, Math.min(24.0824, value)) : -240;
    });
    const bands = Array.from({ length: 32 }, (_, index) => {
      const low = 20 * (maximum / 20) ** (index / 32), high = 20 * (maximum / 20) ** ((index + 1) / 32);
      const first = Math.max(1, Math.floor(low / binHz)), last = Math.min(binCount - 1, Math.ceil(high / binHz));
      let peakDb = -240; for (let bin = first; bin <= last; bin++) peakDb = Math.max(peakDb, binsDb[bin]);
      return Math.max(0, Math.min(1, (peakDb + 72) / 72));
    });
    if (session.waveform?.length !== fftSize) session.waveform = new Float32Array(fftSize);
    session.analyser.getFloatTimeDomainData(session.waveform);
    let peak = 0, power = 0;
    for (const sample of session.waveform) { peak = Math.max(peak, Math.abs(sample)); power += sample * sample; }
    const peakDb = 20 * Math.log10(Math.max(1e-12, peak));
    const rmsDb = 20 * Math.log10(Math.max(1e-12, Math.sqrt(power / session.waveform.length)));
    return { available: true, bands, sampleRate: rate, fftSize, binHz, binsDb, peakDb, rmsDb, updatedAt: Date.now(), stage: trUi("浏览器歌曲采样") };
  }

  private attachBrowserSpectrum(audio: HTMLAudioElement): void {
    if (this.browserSpectrum?.audio === audio) return;
    let context: AudioContext | undefined, source: MediaElementAudioSourceNode | undefined;
    try {
      context = new AudioContext();
      source = context.createMediaElementSource(audio);
      // Audio always has its own direct route. The analyser is a removable tap.
      source.connect(context.destination);
      this.browserSpectrum = { audio, context, source, bins: new Float32Array(0) };
      this.browserSpectrumError = "";
      this.syncBrowserSpectrumDemand(hasSpectrumDemand());
      void context.resume().catch(() => { this.browserSpectrumError = trUi("点击播放后启用频谱采样。"); });
    } catch {
      this.browserSpectrumError = trUi("浏览器频谱采样暂不可用。");
      if (context && source) {
        source.disconnect(); source.connect(context.destination);
        this.browserSpectrum = { audio, context, source, bins: new Float32Array(0) };
        void context.resume().catch(() => {});
      } else if (context) void context.close().catch(() => {});
    }
  }

  private syncBrowserSpectrumDemand(active: boolean): void {
    const session = this.browserSpectrum;
    if (!session) return;
    if (!active) {
      if (session.analyser) {
        session.source.disconnect(session.analyser);
        session.analyser.disconnect();
        session.analyser = undefined;
        session.bins = new Float32Array(0);
        session.waveform = undefined;
      }
      return;
    }
    if (session.analyser) return;
    try {
      const analyser = session.context.createAnalyser();
      analyser.fftSize = 8192; analyser.minDecibels = -240; analyser.maxDecibels = 0; analyser.smoothingTimeConstant = 0;
      session.source.connect(analyser);
      session.analyser = analyser;
      session.bins = new Float32Array(analyser.frequencyBinCount);
      this.browserSpectrumError = "";
    } catch { this.browserSpectrumError = trUi("浏览器频谱采样暂不可用。"); }
  }

  subscribe(listener: Listener): () => void {
    if (this.disposed) return () => {};
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  /** The application supplies the archive's visible order, never filesystem order. */
  configureArchivePlayback(tracks: readonly MusicTrack[], scope: PlaybackQueueScope, lists?: readonly PlaybackList[]): void {
    if (this.disposed) return;
    const source = uniqueTracks(tracks);
    const sourceIds = new Set(source.map(track => track.id));
    const listIds = new Map<string, string>();
    const titles = new Map<string, string>();
    for (const list of lists ?? []) {
      titles.set(list.id, list.title);
      for (const track of list.tracks) if (sourceIds.has(track.id) && !listIds.has(track.id)) listIds.set(track.id, list.id);
    }
    for (const track of source) if (!listIds.has(track.id)) listIds.set(track.id, scope === "album" ? track.albumId : "archive-tracks");
    const context = JSON.stringify([scope, source.map(track => [track.id, listIds.get(track.id)])]);
    const changed = this.value.playbackContext !== context;
    const currentId = this.value.currentTrack?.id;
    // An excluded song finishes in its original category without stopping its audio.
    if (currentId && !sourceIds.has(currentId)) {
      const previousId = this.archiveListIds?.get(currentId);
      if (previousId) {
        listIds.set(currentId, previousId);
        if (!titles.has(previousId)) titles.set(previousId, this.archiveListTitles.get(previousId) ?? previousId);
      }
    }
    const titlesChanged = titles.size !== this.archiveListTitles.size || [...titles].some(([id, title]) => this.archiveListTitles.get(id) !== title);
    this.archiveTracks = source;
    this.archiveTrackIds = sourceIds;
    this.archiveAlbumIds = new Set(source.map(track => track.albumId));
    this.archiveListIds = listIds;
    this.archiveListTitles = titles;
    this.value.playbackScope = scope;
    this.value.playbackContext = context;
    if (titlesChanged || changed) this.listSnapshotSource = undefined;
    if (!changed) {
      if (titlesChanged) this.emit();
      return;
    }
    const id = this.value.currentTrack?.id;
    if (id) this.reorderQueue(this.sourceQueueFor(id, this.originalQueue ?? this.value.queue), id);
    this.programChanged(sourceIds);
    this.emit();
  }

  setAlbumOrder(order: AlbumPlaybackOrder): void {
    if (this.disposed || !["sequential", "random"].includes(order) || order === this.value.albumOrder) return;
    this.value.albumOrder = order;
    this.reorderQueue(this.originalQueue ?? this.value.queue, this.value.currentTrack?.id);
    this.programChanged();
    this.emit();
  }

  private sourceQueueFor(id: string, fallback: readonly MusicTrack[]): MusicTrack[] {
    if (!this.archiveTracks) return uniqueTracks(fallback);
    if (this.archiveTrackIds.has(id)) return [...this.archiveTracks];
    const current = fallback.find(track => track.id === id) ?? (this.value.currentTrack?.id === id ? this.value.currentTrack : undefined);
    if (!current) return uniqueTracks(fallback);
    // A filter or view change must not cut off the song already in progress.
    const retained = this.value.playbackScope === "archive-tracks"
      ? [current]
      : fallback.filter(track => track.albumId === current.albumId);
    if (this.value.playbackScope === "archive-tracks") {
      const category = this.archiveListIds?.get(id);
      const categoryStart = category === undefined ? -1 : this.archiveTracks.findIndex(track => this.archiveListIds?.get(track.id) === category);
      return categoryStart < 0
        ? uniqueTracks([current, ...this.archiveTracks])
        : uniqueTracks([...this.archiveTracks.slice(0, categoryStart), current, ...this.archiveTracks.slice(categoryStart)]);
    }
    return uniqueTracks([...this.archiveTracks, ...(retained.length ? retained : [current])]);
  }

  private reorderQueue(source: readonly MusicTrack[], id: string | undefined): void {
    this.originalQueue = uniqueTracks(source);
    this.value.queue = this.orderTracks(this.originalQueue, id);
    this.value.currentIndex = this.value.queue.findIndex(track => track.id === id);
    if (this.value.currentIndex >= 0) this.value.currentTrack = this.value.queue[this.value.currentIndex];
  }

  private queueScope(): PlaybackQueueScope {
    // Standalone/empty-archive queues retain their ordinary finite-list behavior.
    return this.archiveTracks?.length ? this.value.playbackScope ?? "album" : "archive-tracks";
  }

  private orderTracks(source: readonly MusicTrack[], id: string | undefined): MusicTrack[] {
    return orderPlaybackTracks(source, id, normalizeTrackPlaybackOrder(this.value.playbackOrder),
      this.value.playbackScope ?? "album", this.value.albumOrder ?? "sequential", this.archiveListIds);
  }

  private currentListSnapshot(): PlaybackList | undefined {
    const current = this.value.currentTrack;
    if (!current) return undefined;
    const scope = this.value.playbackScope ?? "album";
    const id = playbackListId(current, scope, this.archiveListIds);
    if (this.listSnapshotSource !== this.value.queue || this.listSnapshot?.id !== id) {
      this.listSnapshotSource = this.value.queue;
      this.listSnapshot = Object.freeze({ id,
        title: this.archiveListTitles.get(id) ?? (scope === "album" ? current.albumId : trUi("当前曲目列表")),
        tracks: Object.freeze(this.value.queue.filter(track => playbackListId(track, scope, this.archiveListIds) === id)),
      });
    }
    return this.listSnapshot;
  }

  private retainVisibleProgramFor(id: string, queue: readonly MusicTrack[]): readonly MusicTrack[] {
    if (!this.archiveTracks?.length || !this.archiveTrackIds.has(id)) return queue;
    const included = this.value.playbackScope === "archive-tracks"
      ? (track: MusicTrack) => this.archiveTrackIds.has(track.id)
      : (track: MusicTrack) => this.archiveAlbumIds.has(track.albumId);
    if (queue.every(included)) return queue;
    if (this.originalQueue) this.originalQueue = this.originalQueue.filter(included);
    return queue.filter(included);
  }

  setQueue(tracks: readonly MusicTrack[]): void {
    if (this.disposed) return;
    const sourceQueue = uniqueTracks(tracks);
    const current = this.value.currentTrack, id = current?.id;
    if (current && (this.expectsSong() || this.transport === "paused") && !sourceQueue.some(track => track.id === id)) {
      sourceQueue.unshift(current);
    }
    this.originalQueue = [...sourceQueue];
    const queue = this.orderTracks(sourceQueue, id);
    const index = queue.findIndex((track) => track.id === id);
    this.value.queue = queue;
    if (id && index === -1) {
      this.stop();
      this.value.currentTrack = null;
      this.value.duration = 0;
    } else if (index !== -1) {
      this.value.currentTrack = queue[index];
    }
    this.value.currentIndex = index;
    this.programChanged();
    this.emit();
  }

  setPlaybackOrder(order: PlaybackOrder): void {
    if (this.disposed || !isPlaybackOrder(order)) return;
    const normalized = normalizeTrackPlaybackOrder(order);
    if (normalized === this.value.playbackOrder) return;
    const currentTrackId = this.value.currentTrack?.id;
    const sourceQueue = this.originalQueue ?? [...this.value.queue];
    this.value.playbackOrder = normalized;
    this.reorderQueue(sourceQueue, currentTrackId);
    this.programChanged();
    this.emit();
  }

  updateTrackMetadata(tracks: readonly MusicTrack[]): void {
    if (this.disposed || (!this.value.queue.length && !this.manualTransition && !this.value.currentTrack && !this.originalQueue?.length)) return;
    const byId = new Map<string, MusicTrack>();
    for (const track of tracks) byId.set(track.id, track);
    const refresh = (track: MusicTrack) => byId.get(track.id) ?? track;
    // The pending object is also the completion token. Refresh its list in
    // place so a delayed crossfade cannot roll back newer catalog metadata.
    const refreshed = this.value.queue.map(refresh);
    const queue = refreshed.every((track, i) => track === this.value.queue[i]) ? this.value.queue : refreshed;
    if (this.manualTransition) {
      this.manualTransition.queue = this.manualTransition.queue === this.value.queue ? queue : this.manualTransition.queue.map(refresh);
    }
    if (this.originalQueue) this.originalQueue = this.originalQueue.map(refresh);
    const current = this.value.currentTrack && refresh(this.value.currentTrack);
    if (current === this.value.currentTrack && queue === this.value.queue) return;
    this.value.queue = queue;
    this.listSnapshotSource = undefined;
    this.value.currentTrack = current;
    this.emit();
  }

  restoreNativePlayback(session: NativePlaybackSession, tracks: readonly MusicTrack[], options: { preserveQueue?: boolean } = {}): boolean {
    if(this.disposed||this.operation!==0||this.value.currentTrack)return false;
    const restoredQueue=uniqueTracks(tracks),sourceQueue=this.sourceQueueFor(session.trackId,restoredQueue);
    const restoredIds=new Set(restoredQueue.map(track=>track.id));
    const rebuildQueue=options.preserveQueue===false||sourceQueue.some(track=>!restoredIds.has(track.id));
    const queue=rebuildQueue
      ? this.orderTracks(sourceQueue, session.trackId)
      : restoredQueue;
    const index=queue.findIndex(track=>track.id===session.trackId);
    if(index<0)return false;
    this.originalQueue=sourceQueue;
    const track=queue[index],output=normalizeOutput(session.settings);
    // A frontend reload may adopt an already running fallback. The session
    // describes the live sink; it must not replace a saved USB preference.
    this.value.outputFallback = (pinnedOutput(this.preferredOutput) || protectedDefault(this.preferredOutput)) &&
      output.backend === 'wasapi' && output.wasapiDevice === 'default' && !protectedDefault(output);
    if (!this.value.outputFallback) {
      if (output.backend === 'asio') output.asioDriverName ??= this.preferredOutput.asioDriverName;
      if (protectedDefault(output)) output.wasapiDefaultId ??= session.state.deviceId;
      this.preferredOutput = output;
    }
    ++this.operation;this.value.queue=queue;this.value.currentIndex=index;this.value.currentTrack=track;
    this.value.outputSettings=output;this.value.backend=output.backend;this.value.sonySettings=normalizeSony(session.sonySettings);
    this.value.sonyProcessing=session.sonyProcessing;this.value.volumeLocked=directDsd(track,output);
    this.value.volume=Number.isFinite(session.volume)?unit(session.volume):this.value.volume;
    this.value.currentTime=seconds(session.state.position??0);this.value.duration=seconds(session.state.duration??0)||seconds(track.duration);
    this.value.playing=session.state.playing===true&&!session.state.ended;this.value.loading=session.state.buffering===true;this.value.error=null;
    this.transport=session.state.ended?'idle':this.value.playing?'playing':'paused';
    this.songSonyStartPosition=session.state.sourceStart??0;
    if (session.state.deviceReleased && session.state.error && (deviceLost(session.state.error, output.backend) ||
        renderCallbackFailed(session.state.error) || driverReset(session.state.error))) {
      this.transport = 'paused';
      this.value.loading = this.value.playing = false;
      if ((pinnedOutput(output) || protectedDefault(output)) && deviceLost(session.state.error, output.backend)) this.useWindowsFallback();
      // No adapter will take ownership of this released session or its lease.
      void discardNativeSession(session.session).catch(() => {});
    } else this.createSong(track,session.sonyJobId?`/api/sony/audio/${session.sonyJobId}`:trackSource(track),session.state.sourceStart??0,session);
    if(rebuildQueue)this.cancelQueuedNativeTracks();
    else this.preloadTargetId=queue[this.nextPlaybackIndex(true)]?.id;
    this.emit();void this.reconcileBgm();return true;
  }

  async play(id: string, tracks?: readonly MusicTrack[], restore?: { position: number; paused: boolean }): Promise<void> {
    return this.playOnOutput(id, tracks, restore, false);
  }

  private async playOnOutput(id: string, tracks: readonly MusicTrack[] | undefined,
    restore: { position: number; paused: boolean } | undefined, routeChecked: boolean): Promise<void> {
    if (this.disposed) return;
    const sourceQueue = tracks ? this.sourceQueueFor(id, tracks) : this.retainVisibleProgramFor(id, this.value.queue);
    let queue = tracks
      ? this.orderTracks(sourceQueue, id)
      : sourceQueue;
    let index = queue.findIndex((track) => track.id === id);
    if (index === -1) {
      this.value.error = trUi("这首歌曲已不在播放队列中，请重新选择。");
      this.emit();
      return;
    }
    // One operation owns both the native transition and its serial fallback.
    // Neither a delayed rejection nor a delayed clear may start a new operation.
    const request = ++this.operation;
    this.interrupted = undefined;
    clearTimeout(this.retryTimer);
    this.value.transitionNote = undefined;
    if (tracks) this.originalQueue = [...sourceQueue];
    if (tracks || this.manualTransition || this.queuedSignature) this.cancelQueuedNativeTracks();
    const native = this.song;
    if (!restore && !this.preferredDeviceReturned && native instanceof NativeAudio && !native.paused && !native.ended && !native.volumeLocked &&
        !isDsd(queue[index]) && !sonyEnabled(this.value.sonySettings) && id !== this.songTrackId &&
        native.outputStatus?.capabilities?.manualAdvance === true && this.value.outputSettings.processing.transition.manual !== 'none') {
      const pending = this.manualTransition = { id, queue };
      if (await this.tryNativeTransition(native, queue[index], pending, request)) return;
      if (this.disposed || request !== this.operation || this.manualTransition !== pending) return;
      this.manualTransition = undefined;
      // Catalog changes during queue/advance/clear can move or retag this ID.
      // Reuse the existing round, just as a successful foreground handoff does.
      queue = this.retainVisibleProgramFor(id, pending.queue);
      index = queue.findIndex(track => track.id === id);
      if (index === -1) return;
    }
    const track = queue[index];
    // Updating the queue in a play request keeps cross-album switches in the same fade.
    this.value.queue = queue;
    this.nativePauseWait = undefined;
    this.preparationPaused = restore?.paused === true;
    this.sonyAbort?.abort();
    this.cancelSongFade();
    let resume =
      this.songTrackId === id && this.song && !this.song.ended && this.songSettingsKey === JSON.stringify(this.value.sonySettings)
        && (!restore || !(this.song instanceof NativeAudio) || restore.position+1e-6>=this.song.sourceStartTime)
        ? this.song
        : undefined;
    this.value.currentTrack = track;
    this.value.volumeLocked = directDsd(track,this.value.outputSettings);
    this.value.currentIndex = index;
    this.preloadTargetId = queue[this.nextPlaybackIndex(true)]?.id;
    this.value.error = null;
    this.value.loading = true;
    this.transport = "loading";
    this.value.playing = !!resume && !resume.paused;
    this.value.currentTime = resume
      ? this.pendingSeek ?? seconds(resume.currentTime)
      : seconds(restore?.position??0);
    this.value.duration =
      (resume ? seconds(resume.duration) : 0) || seconds(track.duration);
    if (!resume) this.pendingSeek = null;
    const unsupported = !sonyEnabled(this.value.sonySettings) && this.value.backend==='browser' && !isDsd(track) ? this.unsupported(track) : null;
    if (unsupported) {
      this.fail(unsupported);
      return;
    }
    this.emit();
    if (request !== this.operation || this.disposed) return;

    // Silence the atmosphere while Sony prepares, including a long first-time job.
    void this.reconcileBgm();

    // Check before choosing the DSD/Sony path, including resume after a pause
    // released the native handle. Newer transport intents own their own route.
    if (!routeChecked && (pinnedOutput(this.preferredOutput) || protectedDefault(this.preferredOutput)) &&
        performance.now() >= this.asioRetryAt) {
      this.preflight = request;
      // A supplied device notification can supersede the in-flight scan
      // without superseding this playback request.
      const status = (await this.deviceProbe.read()) ?? this.outputDevices;
      if (this.preflight === request) this.preflight = undefined;
      if (this.disposed || request !== this.operation) return;
      if (!status) return;
      if (!this.value.outputFallback && !status.available && this.preferredOutput.backend === 'asio' && !this.preferredOutput.asioDriverName) {
        this.fail(status.error || trUi('无法读取输出设备，请刷新设备列表。'));
        return;
      }
      if (this.resolveDevices(status, false)) {
        if (resume) restore = { position: this.pendingSeek ?? this.value.currentTime, paused: !!restore?.paused };
        resume = undefined;
      }
      if (protectedDefault(this.value.outputSettings) && !this.value.outputSettings.wasapiDefaultId) {
        this.fail(status.wasapiError || status.error || trUi('无法读取输出设备，请刷新设备列表。'));
        return;
      }
      this.emit();
      if (this.disposed || request !== this.operation) return;
    }

    let source = trackSource(track);
    const direct = directDsd(track,this.value.outputSettings);
    const bitPerfectPcm = this.value.backend !== 'browser' && !direct && this.value.outputSettings.processing.bitPerfect;
    if (bitPerfectPcm && isDsd(track)) { this.fail(trUi('PCM 比特一致性用于整数 PCM 音源；播放 DSD 请关闭此模式并选择 DSD 播放路线。')); return; }
    const effects = !direct && !bitPerfectPcm && sonyEnabled(this.value.sonySettings);
    const startPosition=resume?this.songSonyStartPosition:(this.value.backend!=='browser'&&this.value.sonyExecution.streaming?Math.floor((restore?.position??0)*1000)/1000:0);
    let sourceStart=effects||isDsd(track)&&!direct?startPosition:0;
    if (effects || (isDsd(track)&&!direct)) {
      // Release the old native reader immediately so its ARM task cannot keep
      // a new setting or track queued behind the rest of an old song.
      if(!resume&&this.song instanceof NativeAudio)this.releaseSong();
      const aborter = this.sonyAbort = new AbortController();
      try {
        source = await prepareSonyAudio(track.id, effects?this.value.sonySettings:{dsee:false,dc:0,vinyl:0}, aborter.signal, (state) => {
          if (request !== this.operation || this.disposed) return;
          if(Number.isFinite(state.positionOffset))sourceStart=state.positionOffset!;
          this.value.sonyProcessing = effects?state:{...state,state:state.state==='active'?'off':state.state,message:state.state==='preparing'?trUi('正在将 DSD 转换为 PCM…'):state.message};
          if (state.state === "error") { this.fail(state.message || trUi("Sony 原版处理失败。")); return; }
          this.emit();
        }, {...this.value.sonyExecution,dsdToPcm:isDsd(track),startPosition});
      } catch (error) {
        if (request !== this.operation || this.disposed || aborter.signal.aborted) return;
        this.value.sonyProcessing = { state: "error", progress: 0, message: (error as Error).message };
        this.fail((error as Error).message);
        return;
      }
    } else if (!resume) this.value.sonyProcessing = { state: "off", progress: 0 };
    if (request !== this.operation || this.disposed) return;

    if (!resume) {
      const outgoing = this.song;
      if (
        outgoing &&
        !outgoing.paused &&
        !outgoing.ended &&
        this.value.songFadeEnabled && !(outgoing instanceof NativeAudio)
      ) {
        await this.fadeSong(outgoing, 0);
        if (request !== this.operation || this.disposed) return;
      }
      // Release the outgoing source before the next one can start: songs never overlap.
      this.releaseSong();
    }
    const audio = this.song ?? this.createSong(track, source,sourceStart);
    if(!resume)this.songSonyStartPosition=startPosition;
    if (restore) this.seek(restore.position);
    if (request !== this.operation || this.disposed || this.song !== audio) return;

    if (restore?.paused) {
      this.transport = "paused";
      this.value.playing = this.value.loading = false;
      this.emit();
      return;
    }

    // A shared transition promise keeps rapid BGM toggles from bypassing this silence gate.
    await this.reconcileBgm();
    if (request !== this.operation || this.disposed || this.song !== audio)
      return;
    try {
      await audio.play();
      if (request !== this.operation || this.disposed || this.song !== audio) {
        if (this.song !== audio || !this.expectsSong()) audio.pause();
        return;
      }
      if (!audio.paused) {
        this.transport = "playing";
        this.value.playing = true;
        this.value.loading = false;
        this.emit();
        if (request !== this.operation || this.disposed || this.song !== audio)
          return;
        if (this.value.songFadeEnabled && !this.value.volumeLocked && !(audio instanceof NativeAudio)) await this.fadeSong(audio, 1);
        else this.setSongGain(1);
      }
    } catch (error) {
      if (request !== this.operation || this.disposed || this.song !== audio)
        return;
      const message = this.playbackError(track, error);
      if (audio instanceof NativeAudio) await this.handleOutputError(audio, message);
      else this.fail(message);
    }
  }

  async toggle(): Promise<void> {
    if (this.disposed) return;
    if (this.transport === "loading" || this.transport === "playing") {
      const operation = ++this.operation;
      this.manualTransition = undefined;
      this.sonyAbort?.abort();
      this.cancelSongFade();
      const audio = this.song;
      this.transport = "paused";
      audio?.pause();
      if (this.songTrackId !== this.value.currentTrack?.id || this.songSettingsKey !== JSON.stringify(this.value.sonySettings)) this.releaseSong();
      else this.setSongGain(1);
      if (this.value.sonyProcessing.state === "preparing") this.value.sonyProcessing = { state: "off", progress: 0 };
      this.value.playing = false;
      this.value.loading = false;
      this.emit();
      if (audio instanceof NativeAudio && this.song === audio) {
        const task = audio.whenPaused().then(() => {
          if (this.disposed || operation !== this.operation || this.transport !== "paused" || this.song !== audio) return;
          const position = this.pendingSeek ?? audio.currentTime;
          this.value.currentTime = seconds(position);
          this.queuedSignature = "";
          this.emit();
        }).catch((error) => {
          if (operation === this.operation && this.song === audio)
            return this.handleOutputError(audio, (error as Error).message || trUi("原生输出失败。"));
        });
        this.nativePauseWait = { audio, operation, task };
        void task.finally(() => { if (this.nativePauseWait?.task === task) this.nativePauseWait = undefined; });
      }
      await this.reconcileBgm();
      return;
    }
    if (this.transport === "paused") {
      const operation = ++this.operation;
      const pending = this.nativePauseWait;
      if (pending) {
        await pending.task;
        if (this.disposed || operation !== this.operation || this.transport !== "paused") return;
        if (this.song === pending.audio) {
          const position = this.pendingSeek ?? pending.audio.currentTime;
          this.value.currentTime = seconds(position);
          this.queuedSignature = "";
          this.emit();
        }
        if (this.nativePauseWait?.task === pending.task) this.nativePauseWait = undefined;
      }
      if (this.disposed || operation !== this.operation || this.transport !== "paused") return;
      const track = this.value.currentTrack ?? this.value.queue[0];
      if (track) {
        const audio = this.song;
        if (audio && this.songTrackId === track.id && !audio.ended) await this.play(track.id);
        else await this.play(track.id, undefined, { position: this.pendingSeek ?? this.value.currentTime, paused: false });
      }
      return;
    }
    const track = this.value.currentTrack ?? this.value.queue[0];
    if (track) await this.play(track.id);
  }

  /** Report only a real skip request, after applying the queue's own order.
   * The playing notification (including native trackchange) confirms it. */
  async next(onSkip?: (id: string) => void): Promise<void> {
    if (this.disposed) return;
    const pending = this.manualTransition;
    const queue = pending?.queue ?? this.value.queue;
    const index = pending ? queue.findIndex(track => track.id === pending.id) : this.value.currentIndex;
    const track = queue[this.nextPlaybackIndex(false, queue, index)];
    if (!track) {
      this.stop();
      return;
    }
    if (track.id === this.value.currentTrack?.id && this.songTrackId === track.id && this.song && !this.song.ended) {
      this.seek(0);
      return;
    }
    if (track.id !== this.value.currentTrack?.id) onSkip?.(track.id);
    await this.play(track.id, queue === this.value.queue ? undefined : queue);
  }

  async previous(onSkip?: (id: string) => void): Promise<void> {
    if (this.disposed) return;
    if (this.value.currentTime > 3 && this.song) {
      this.seek(0);
      return;
    }
    const track = this.value.queue[previousPlaybackTrackIndex(this.value.queue, this.value.currentIndex, normalizeTrackPlaybackOrder(this.value.playbackOrder), this.queueScope(), this.archiveTracks?.length ? this.archiveListIds : undefined)];
    if (track) {
      if (track.id === this.value.currentTrack?.id) this.seek(0);
      else onSkip?.(track.id);
      await this.play(track.id);
    }
  }

  seek(position: number): void {
    const audio = this.song;
    const currentTrack = this.value.currentTrack;
    const releasedPaused = !audio && this.transport === "paused" && !!currentTrack;
    if (
      this.disposed ||
      (!releasedPaused && (!audio || this.songTrackId !== currentTrack?.id)) ||
      !Number.isFinite(position)
    )
      return;
    const duration = (audio ? seconds(audio.duration) : 0) || this.value.duration;
    const target = Math.max(
      0,
      duration > 0 ? Math.min(duration, position) : position,
    );
    if(audio instanceof NativeAudio&&target+1e-6<audio.sourceStartTime){
      const track=currentTrack;
      if(track)void this.play(track.id,undefined,{position:target,paused:this.pausedForRestore()});
      return;
    }
    if (audio instanceof NativeAudio) {
      this.manualTransition = undefined;
      this.queuedSignature = "";
    }
    this.pendingSeek = target;
    if (audio && (audio instanceof NativeAudio || audio.readyState >= 1)) this.applySeek(audio);
    this.value.currentTime = target;
    this.emit();
  }

  stop(): void {
    if (this.disposed) return;
    ++this.operation;
    this.interrupted = undefined;
    clearTimeout(this.retryTimer);
    this.nativePauseWait = undefined;
    this.sonyAbort?.abort();
    this.transport = "idle";
    this.releaseSong();
    this.value.playing = false;
    this.value.loading = false;
    this.value.currentTime = 0;
    this.value.error = null;
    this.value.transitionNote = undefined;
    this.value.sonyProcessing = { state: "off", progress: 0 };
    this.value.volumeLocked = false;
    this.emit();
    void this.reconcileBgm();
  }

  setVolume(volume: number): void {
    if (this.disposed || !Number.isFinite(volume) || this.value.volumeLocked || this.song instanceof NativeAudio&&this.song.volumeLocked) return;
    this.value.volume = unit(volume);
    if(this.song instanceof NativeAudio)this.song.preferredVolume=this.value.volume;
    this.setSongGain(this.songGain);
    this.emit();
  }

  async setSonySettings(settings: SonySettings): Promise<void> {
    if (this.disposed) return;
    const next = normalizeSony(settings);
    if (JSON.stringify(next) === JSON.stringify(this.value.sonySettings)) return;
    const restore = { position: this.pendingSeek ?? this.value.currentTime, paused: this.pausedForRestore() };
    this.value.sonySettings = next;
    this.value.sonyProcessing = { state: "off", progress: 0 };
    this.emit();
    if (this.value.currentTrack && this.transport !== "idle") await this.play(this.value.currentTrack.id, undefined, restore);
  }

  setSonyExecution(execution: SonyExecution): void {
    if (this.disposed) return;
    this.value.sonyExecution = { streaming: execution.streaming !== false, parallel: execution.parallel !== false };
    this.emit();
  }
  get outputDevices() { return this.deviceProbe.current; }
  get preferredOutputSettings() { return { ...this.preferredOutput }; }
  get checkingInterruptedOutput() {
    return this.interrupted?.operation === this.operation && performance.now() < this.interrupted.until;
  }

  /** Fence a pending playback check immediately, before UI hotplug debounce. */
  outputDeviceChanged() {
    this.asioRetryAt = 0;
    return this.deviceProbe.invalidate();
  }

  /** Interface cues use the same sink, but must never restart a music session. */
  reportInterfaceDeviceLoss(message: string) {
    const output = this.value.outputSettings;
    if (this.disposed || this.expectsSong() || this.value.outputFallback ||
        !pinnedOutput(output) || !deviceLost(message, output.backend)) return false;
    this.useWindowsFallback();
    void this.reopenOutput();
    return true;
  }
  private get preferredDeviceReturned() {
    return this.value.outputFallback && !this.asioRetryAt && this.outputDevices &&
      resolveOutput(this.preferredOutput, this.outputDevices)?.fallback === false;
  }

  private useWindowsFallback() {
    // ASIO enumerates installed drivers even when the USB hardware is absent.
    // A real device notification or explicit selection can retry immediately.
    if (this.preferredOutput.backend === 'asio') this.asioRetryAt = performance.now() + 300_000;
    this.useOutput(windowsOutput(this.preferredOutput), true);
  }

  private useOutput(output: OutputSettings, fallback: boolean) {
    this.value.outputFallback = fallback;
    this.value.outputSettings = output;
    this.value.backend = output.backend;
    this.value.volumeLocked = !!this.value.currentTrack && directDsd(this.value.currentTrack, output);
    this.songSettingsKey = '';
  }

  private resolveDevices(status: NativeStatus | undefined, background: boolean, failedEndpoint?: string) {
    if (!status?.available || this.preferredOutput.backend === 'browser') return false;
    const result = resolveOutput(this.preferredOutput, status);
    if (!result) return false;
    this.preferredOutput = result.preferred;
    if (result.fallback || (!background && performance.now() >= this.asioRetryAt)) this.asioRetryAt = 0;
    if (this.asioRetryAt) result.fallback = true;
    const current = this.value.outputSettings;
    // Reconnecting a DAC should not redirect an audible song mid-phrase.
    // If Windows itself lost the live default, reopen the sentinel instead.
    const opened = this.song instanceof NativeAudio ? this.song.outputStatus : undefined;
    const endpoint = failedEndpoint ?? (!opened?.deviceReleased ? opened?.deviceId : undefined);
    const lostDefault = current.backend === 'wasapi' && current.wasapiDevice === 'default' && endpoint &&
      !status.wasapiError && status.wasapiAvailable && status.wasapiDevices?.some(d => d.isDefault) &&
      !status.wasapiDevices.some(d => d.id === endpoint);
    if (background && this.expectsSong() && !lostDefault && this.value.outputFallback) {
      // Drop only an automatic preload. A committed crossfade or explicit skip
      // belongs to the current stream; do not cut it off on reconnect.
      if (!result.fallback && !this.manualTransition && this.queuedSignature) this.cancelQueuedNativeTracks();
      return false;
    }
    if (background && this.expectsSong() && protectedDefault(current) && endpoint && !lostDefault && !failedEndpoint) return false;
    const next = result.fallback ? windowsOutput(result.preferred) : result.preferred;
    if (!lostDefault && result.fallback === this.value.outputFallback && next.backend === current.backend &&
        next.device === current.device && next.wasapiDevice === current.wasapiDevice &&
        next.wasapiDefaultId === current.wasapiDefaultId && next.asioDriverName === current.asioDriverName) return false;
    this.useOutput(next, result.fallback);
    return true;
  }

  /** Non-destructive enumeration. Unlike /refresh, this never stops a healthy stream. */
  async refreshOutputDevices(supplied?: NativeStatus, changed = true) {
    if (this.disposed) return;
    if (changed) this.asioRetryAt = 0;
    const operation = this.operation;
    const status = await this.deviceProbe.read(changed, supplied);
    if (!status || this.disposed || this.operation !== operation || this.outputDevices !== status) return;
    // The awaiting play resolves this same snapshot before preparing its source.
    if (this.preflight === operation) return status;
    const retry = this.checkingInterruptedOutput ? this.interrupted : undefined;
    // A reconnected preference alone isn't proof that a callback failed
    // because the currently audible Windows endpoint went away.
    if (retry && (!retry.endpoint || !status.available || status.wasapiError || !status.wasapiAvailable ||
        !status.wasapiDevices?.some(d => d.isDefault) || status.wasapiDevices.some(d => d.id === retry.endpoint))) return status;
    if (this.resolveDevices(status, true, retry?.endpoint)) {
      if (retry && this.value.currentTrack && this.transport === 'error') {
        await this.playOnOutput(this.value.currentTrack.id, undefined, { position: retry.position, paused: false }, true);
      } else await this.reopenOutput();
    }
    return status;
  }

  private async handleOutputError(audio: NativeAudio, message: string) {
    if (this.disposed || this.song !== audio) return;
    const output = this.value.outputSettings;
    const operation = this.operation;
    const endpoint = audio.outputStatus?.deviceId;
    this.value.currentTime = this.pendingSeek ?? seconds(audio.currentTime);
    if (!this.value.outputFallback && (pinnedOutput(output) || protectedDefault(output)) && deviceLost(message, output.backend)) {
      // The DAC may disappear after enumeration, or its ASIO driver can
      // remain installed without the hardware. Only retry once per open.
      this.useWindowsFallback();
      return this.reopenOutput();
    }
    const reset = output.backend === 'asio' && driverReset(message);
    const callback = output.backend === 'wasapi' && (renderCallbackFailed(message) || (endpoint && deviceLost(message, output.backend)));
    if (reset || callback) {
      const status = await this.deviceProbe.read(true);
      if (this.disposed || this.operation !== operation || this.song !== audio) return;
      if (this.resolveDevices(status, true, endpoint)) return this.reopenOutput();
      // A sample-rate/reset notification is not evidence of a missing DAC.
      if (reset && status?.available && performance.now() - this.lastAsioReset > 5000) {
        this.lastAsioReset = performance.now();
        return this.reopenOutput();
      }
      if (callback && this.expectsSong() && !this.manualTransition && (endpoint || pinnedOutput(output))) {
        // Windows may report the callback failure before its endpoint removal.
        // Only a short-lived, confirmed removal can resume this exact intent.
        this.interrupted = { operation: operation + 1, until: performance.now() + 1500, position: this.value.currentTime,
          endpoint: endpoint ?? output.wasapiDevice };
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => {
          if (this.checkingInterruptedOutput) void this.refreshOutputDevices(undefined, false);
        }, 220);
      }
    }
    this.fail(message);
  }

  private async reopenOutput() {
    const track = this.value.currentTrack;
    const position = this.pendingSeek ?? this.value.currentTime;
    const paused = this.pausedForRestore();
    const pending = this.manualTransition;
    this.nativePauseWait = undefined;
    this.releaseSong();
    if (track && this.transport !== 'idle' && this.transport !== 'error') {
      if (pending) await this.playOnOutput(pending.id, pending.queue, { position: 0, paused }, true);
      else if (!paused) await this.playOnOutput(track.id, undefined, { position, paused }, true);
      else {
        ++this.operation;
        this.sonyAbort?.abort();
        this.transport = 'paused';
        this.value.playing = this.value.loading = false;
        this.value.currentTime = position;
        this.emit();
      }
    } else this.emit();
  }

  async setOutputSettings(settings: OutputSettings): Promise<void> {
    ++this.processingOperation;
    const next=normalizeOutput(settings);if(this.disposed||(!this.value.outputFallback && JSON.stringify(next)===JSON.stringify(this.value.outputSettings)))return;
    this.deviceProbe.reset();
    this.interrupted = undefined;
    clearTimeout(this.retryTimer);
    this.asioRetryAt = 0;
    this.lastAsioReset = -Infinity;
    this.preferredOutput = next;
    if (this.value.outputFallback && JSON.stringify(next) === JSON.stringify(this.value.outputSettings)) {
      // Making the already audible shared route permanent needs no re-open.
      this.value.outputFallback = false;
      this.emit();
      return;
    }
    const track=this.value.currentTrack,restore={position:this.pendingSeek??this.value.currentTime,paused:this.pausedForRestore()};
    // Detach the old stream before publishing a different sink. A late error
    // from that stream must not reroute the new selection of the same track.
    this.releaseSong();
    this.useOutput(next, false);
    this.value.sonyProcessing={state:'off',progress:0};this.emit();void this.reconcileBgm();
    if(track&&this.transport!=='idle')await this.play(track.id,undefined,restore);
    else if (pinnedOutput(next) || protectedDefault(next)) await this.refreshOutputDevices(undefined, false);
  }

  async setProcessingSettings(settings: ProcessingSettings): Promise<void> {
    if (this.disposed) return;
    const requested=normalizeProcessing(settings,{clamp:false});
    this.preferredOutput = { ...this.preferredOutput, processing: requested };
    const processing=this.value.outputFallback ? { ...requested, bitPerfect: false } : requested;
    const before=this.value.outputSettings.processing;
    if(JSON.stringify(before)===JSON.stringify(processing)&&(!(this.song instanceof NativeAudio)||this.song.processingSignature===JSON.stringify(processing)))return;
    const reopenKey=(value:ProcessingSettings)=>JSON.stringify([value.resampling,value.outputFormat,value.dither,value.bufferMs,value.bitPerfect]);
    if(reopenKey(before)!==reopenKey(processing)){
      if (this.value.outputFallback) {
        this.useOutput(windowsOutput(this.preferredOutput), true);
        await this.reopenOutput();
      } else await this.setOutputSettings(this.preferredOutput);
      return;
    }
    const operation=++this.processingOperation,audio=this.song;
    this.value.outputSettings={...this.value.outputSettings,processing};
    this.queuedSignature="";this.value.transitionNote=undefined;this.value.processingPending=false;this.processingRetryable=false;this.emit();
    if(audio instanceof NativeAudio&&this.transport!=='idle'&&!audio.ended){
      try{await audio.applyProcessing(processing);if(operation===this.processingOperation){this.value.error=null;this.value.processingPending=false;this.emit()}}
      catch(error){
        if(operation===this.processingOperation){
          const message=(error as Error).message;
          if (deviceLost(message, this.value.backend) || driverReset(message) || renderCallbackFailed(message)) {
            await this.handleOutputError(audio, message);
            return;
          }
          if(/transition|effects.*progress|effects.*active|processor.*update/i.test(message)){
            this.processingRetryable=true;this.value.processingPending=true;this.emit();return;
          }
          this.value.error=message;this.emit();
        }
        throw error;
      }
    }
  }

  private retryProcessing(audio:NativeAudio):void{
    if(!this.processingRetryable||this.retryingProcessing||this.song!==audio||!this.value.playing||audio.outputStatus?.processingStages?.some(stage=>stage.id==='mix'&&stage.active))return;
    this.retryingProcessing=true;
    void this.setProcessingSettings(this.preferredOutput.processing).catch(()=>{}).finally(()=>{this.retryingProcessing=false});
  }

  private async tryNativeTransition(audio: NativeAudio, track: MusicTrack, pending: ManualTransition, operation: number): Promise<boolean> {
    const current = () => operation === this.operation && this.song === audio && this.manualTransition === pending;
    try {
      await audio.queueTrack(track);
      if (!current()) return true;
      await audio.advance();
      // The host may still be fading out. Its foreground trackchange, not the
      // queue ACK, commits the new program and unlocks automatic preloading.
      if (current()) { this.value.transitionNote = undefined; this.emit(); }
      return true;
    } catch (error) {
      if (!current()) return true;
      await audio.clearQueue().catch(() => {});
      if (!current()) return true;
      this.value.transitionNote = (error as Error).message;
      return false;
    }
  }

  private queueNext(audio:NativeAudio):void{
    if (this.transport !== "playing" || !this.value.playing || this.value.loading || audio.paused || audio.ended ||
        this.manualTransition || !this.preloadTargetId || this.value.duration <= 0 || this.value.playbackOrder === "repeat-track" || this.preferredDeviceReturned) return;
    const nextIndex = this.nextPlaybackIndex(true);
    const track=this.value.queue[nextIndex],processing=this.value.outputSettings.processing;
    if(!track||audio.volumeLocked||isDsd(track)||sonyEnabled(this.value.sonySettings)||processing.transition.automatic==='none'||audio.outputStatus?.capabilities?.queue!==true)return;
    if (track.id !== this.preloadTargetId || track.id === this.songTrackId || audio.outputStatus.queueTrackId === track.id) return;
    if(audio.outputStatus.processingStages?.some(stage=>stage.id==='mix'&&stage.active))return;
    const remaining=this.value.duration-this.value.currentTime;
    const window=(processing.transition.preloadMs+(processing.transition.automatic==='crossfade'?processing.transition.crossfadeMs:0))/1000;
    if(remaining>Math.max(2,window))return;
    const signature=JSON.stringify([this.songTrackId,track.id,processing]);
    if(signature===this.queuedSignature)return;this.queuedSignature=signature;
    const operation=this.operation;
    void audio.queueTrack(track).catch(error=>{if(this.song===audio&&operation===this.operation&&this.queuedSignature===signature){
      const message=(error as Error).message;
      if(/transition|effects.*progress|effects.*active|processor.*update/i.test(message))this.queuedSignature="";
      this.value.transitionNote=message;this.emit();
    }});
  }

  private nextPlaybackIndex(naturalEnd: boolean, queue = this.value.queue, index = this.value.currentIndex): number {
    return nextPlaybackTrackIndex(queue, index, normalizeTrackPlaybackOrder(this.value.playbackOrder), this.queueScope(), naturalEnd, this.archiveTracks?.length ? this.archiveListIds : undefined);
  }

  private programChanged(visibleIds?: ReadonlySet<string>): void {
    const pending = this.manualTransition;
    if (pending) {
      // An explicit request is not a speculative preload. Keep its token and
      // rebase onto the already ordered program, unless its target was removed.
      // An excluded outgoing album can still be present in the retained queue.
      if (visibleIds ? visibleIds.has(pending.id) : this.value.queue.some(track => track.id === pending.id)) {
        pending.queue = this.value.queue;
      } else this.cancelQueuedNativeTracks();
      return;
    }
    // A catalog edit can revoke a preload, never authorize a different source.
    // The new order still applies at natural end or the next explicit play.
    if (this.preloadTargetId !== this.value.queue[this.nextPlaybackIndex(true)]?.id) {
      this.cancelQueuedNativeTracks();
    }
  }

  private cancelQueuedNativeTracks(): void {
    this.queuedSignature = "";
    this.preloadTargetId = undefined;
    this.manualTransition = undefined;
    if (this.song instanceof NativeAudio) void this.song.clearQueue().catch(() => {});
  }

  setSongFadeEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.value.songFadeEnabled = enabled;
    if (!enabled) {
      this.cancelSongFade();
      // A pending switch will release the old song as soon as its fade resolves.
      if (this.songTrackId === this.value.currentTrack?.id) this.setSongGain(1);
    }
    this.emit();
  }

  setBgmVolume(volume: number): void {
    if (this.disposed || !Number.isFinite(volume)) return;
    this.value.bgmVolume = unit(volume);
    this.emit();
    void this.reconcileBgm();
  }

  setBgmEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.value.bgmEnabled = enabled;
    this.value.bgmError = null;
    this.emit();
    void this.reconcileBgm();
  }

  dispose(): void {
    this.unsubscribeSpectrumDemand();
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.retryTimer);
    this.deviceProbe.reset();
    ++this.operation;
    this.sonyAbort?.abort();
    ++this.bgmOperation;
    this.cancelFade();
    this.releaseSong();
    this.bgm.pause();
    this.bgm.removeEventListener("error", this.onBgmError);
    this.bgm.removeAttribute("src");
    this.bgm.load();
    document.removeEventListener("pointerdown", this.onGesture, {
      capture: true,
    });
    document.removeEventListener("keydown", this.onGesture, { capture: true });
    this.listeners.clear();
  }

  private createSong(track: MusicTrack, source: string,sourceStart=0,recovered?:NativePlaybackSession): SongAudio {
    const audio: SongAudio = this.value.backend==='browser'?new Audio():new NativeAudio(track,this.value.outputSettings,sourceStart,{sonySettings:this.value.sonySettings,targetVolume:this.value.volume,recovered,knownTracks:this.value.queue});
    this.song = audio;
    this.songTrackId = track.id;
    this.songSettingsKey = JSON.stringify(this.value.sonySettings);
    this.songGain = !recovered&&!(audio instanceof NativeAudio)&&this.value.songFadeEnabled && !this.value.volumeLocked ? 0 : 1;
    audio.preload = "metadata";
    this.setSongGain(this.songGain);
    const active = () =>
      !this.disposed &&
      this.song === audio &&
      this.value.currentTrack?.id === this.songTrackId;
    audio.addEventListener("trackchange",event=>{
      if(!active()||!(event instanceof CustomEvent))return;
      const next=event.detail as MusicTrack;
      if (this.manualTransition?.id === next.id) {
        this.value.queue = this.manualTransition.queue;
        this.manualTransition = undefined;
      }
      this.value.queue=this.retainVisibleProgramFor(next.id,this.value.queue);
      let index=this.value.queue.findIndex(item=>item.id===next.id);
      // A committed crossfade can become audible just as its queued item is removed.
      // Keep the real foreground source visible rather than labelling it as the old song.
      if(index<0){
        const previousId=this.value.currentTrack?.id;
        const queue=[...this.value.queue];index=Math.min(Math.max(0,this.value.currentIndex+1),queue.length);queue.splice(index,0,next);this.value.queue=queue;
        if(this.originalQueue&&!this.originalQueue.some(item=>item.id===next.id)){
          const original=[...this.originalQueue],previousIndex=original.findIndex(item=>item.id===previousId);
          original.splice(previousIndex<0?original.length:previousIndex+1,0,next);this.originalQueue=original;
        }
      }
      this.songTrackId=next.id;this.value.currentTrack=this.value.queue[index];this.value.currentIndex=index;
      this.value.currentTime=seconds(audio.currentTime);this.value.duration=seconds(audio.duration)||seconds(next.duration);
      this.preloadTargetId = this.value.queue[this.nextPlaybackIndex(true)]?.id;
      this.queuedSignature="";this.value.transitionNote=undefined;this.emit();
    });
    audio.addEventListener("loadedmetadata", () => {
      if (!active()) return;
      this.value.duration = seconds(audio.duration) || seconds(track.duration);
      this.applySeek(audio);
      this.emit();
    });
    audio.addEventListener("durationchange", () => {
      if (!active()) return;
      this.value.duration = seconds(audio.duration) || seconds(track.duration);
      this.emit();
    });
    audio.addEventListener("timeupdate", () => {
      if (!active() || this.pendingSeek !== null) return;
      if (audio instanceof NativeAudio && this.transport === 'playing' && !this.value.loading &&
          !audio.paused && !audio.ended && audio.currentTime === this.value.currentTime && this.value.backend === 'wasapi') {
        // Some drivers stop signalling without delivering an HRESULT or a
        // devicechange. A stalled cursor warrants a check, never a blind swap.
        const now = performance.now();
        this.stalledSince ??= now;
        if (now - this.stalledSince > 2000) {
          this.stalledSince = now + 8000;
          void this.refreshOutputDevices(undefined, false);
        }
      } else this.stalledSince = undefined;
      this.value.currentTime = seconds(audio.currentTime);
      if (audio instanceof NativeAudio) {
        if (seconds(audio.duration)) this.value.duration = audio.duration;
        this.retryProcessing(audio);
        if (audio.outputStatus?.queueError) this.value.transitionNote = audio.outputStatus.queueError;
        this.queueNext(audio);
      }
      if(audio instanceof NativeAudio&&audio.recovered&&audio.sonyProcessing)this.value.sonyProcessing=audio.sonyProcessing;
      this.emit();
    });
    audio.addEventListener("playing", () => {
      if (!active() || audio.paused) return;
      if (this.transport !== "loading" && this.transport !== "playing") {
        audio.pause();
        return;
      }
      this.transport = "playing";
      this.value.playing = true;
      this.value.loading = false;
      this.emit();
    });
    audio.addEventListener("waiting", () => {
      if (!active() || this.transport !== "playing") return;
      this.value.loading = true;
      this.emit();
    });
    audio.addEventListener("pause", () => {
      if (!active() && this.song === audio && audio.paused) {
        this.cancelSongFade();
        return;
      }
      if (
        !active() ||
        this.transport !== "playing" ||
        audio.ended ||
        !audio.paused
      )
        return;
      ++this.operation;
      this.cancelSongFade();
      this.setSongGain(1);
      this.transport = "paused";
      this.value.playing = false;
      this.value.loading = false;
      this.emit();
    });
    audio.addEventListener("ended", () => {
      if (!active() && this.song === audio && audio.ended) {
        // The outgoing song can finish naturally during its fade-out.
        this.cancelSongFade();
        return;
      }
      if (!active() || this.transport !== "playing") return;
      this.cancelSongFade();
      this.value.playing = false;
      this.value.loading = false;
      this.value.currentTime = this.value.duration;
      // A slow explicit skip takes priority over the outgoing song's natural end.
      const pending = this.manualTransition;
      if (pending) this.value.queue = pending.queue;
      const next = pending ? pending.queue.find(item => item.id === pending.id) : this.value.queue[this.nextPlaybackIndex(true)];
      if (next) {
        // No idle intermediate state, so BGM never appears between songs.
        void this.play(next.id);
      } else {
        ++this.operation;
        this.transport = "idle";
        this.releaseSong(true);
        this.emit();
        void this.reconcileBgm();
      }
    });
    audio.addEventListener("error", () => {
      if (active()) {
        const message = this.playbackError(track, audio.error);
        if (audio instanceof NativeAudio) void this.handleOutputError(audio, message);
        else this.fail(message);
      }
      else if (this.song === audio) this.cancelSongFade();
    });
    audio.src = source;
    if(recovered&&audio instanceof NativeAudio)audio.monitor();
    return audio;
  }

  private applySeek(audio: SongAudio): void {
    if (this.pendingSeek === null || (!(audio instanceof NativeAudio) && audio.readyState < 1)) return;
    const target = Math.max(
      0,
      seconds(audio.duration) > 0
        ? Math.min(audio.duration, this.pendingSeek)
        : this.pendingSeek,
    );
    try {
      audio.currentTime = target;
      this.pendingSeek = null;
      this.value.currentTime = target;
    } catch {
      // Metadata may still be arriving; retain the user's seek until it is available.
    }
  }

  private releaseSong(alreadyPaused = false): void {
    this.stalledSince = undefined;
    this.queuedSignature="";
    this.manualTransition=undefined;
    ++this.processingOperation;
    this.processingRetryable=false;this.value.processingPending=false;
    this.cancelSongFade();
    const old = this.song;
    this.song = undefined;
    this.songTrackId = undefined;
    this.songSonyStartPosition = 0;
    this.songGain = 1;
    this.pendingSeek = null;
    if (!old) return;
    if (!alreadyPaused) old.pause();
    if (this.browserSpectrum?.audio === old) {
      this.browserSpectrum.source.disconnect();
      void this.browserSpectrum.context.close().catch(() => {});
      this.browserSpectrum = undefined;
      this.browserSpectrumError = "";
    }
    old.removeAttribute("src");
    old.load();
  }

  private setSongGain(gain: number): void {
    this.songGain = unit(gain);
    if (this.song) this.song.volume = unit(this.value.volume * this.songGain);
  }

  private songDirect(audio: SongAudio): boolean { return audio instanceof NativeAudio && audio.volumeLocked; }
  private fadeSong(audio: SongAudio, target: number): Promise<void> {
    this.cancelSongFade();
    if (this.song !== audio) return Promise.resolve();
    const start = this.songGain;
    if (audio.paused || audio.ended || Math.abs(start - target) < 0.001) {
      this.setSongGain(target);
      return Promise.resolve();
    }
    const startedAt = performance.now();
    return new Promise((resolve) => {
      const fade: Fade = {
        timer: 0 as unknown as ReturnType<typeof setTimeout>,
        finish: resolve,
      };
      const step = () => {
        if (this.songFade !== fade) return;
        const progress = Math.min(1, (performance.now() - startedAt) / SONG_FADE_MS);
        this.setSongGain(start + (target - start) * progress);
        if (progress < 1) fade.timer = setTimeout(step, 16);
        else {
          this.songFade = undefined;
          resolve();
        }
      };
      this.songFade = fade;
      step();
    });
  }

  private cancelSongFade(): void {
    if (!this.songFade) return;
    const fade = this.songFade;
    this.songFade = undefined;
    clearTimeout(fade.timer);
    fade.finish();
  }

  private expectsSong(): boolean {
    return this.transport === "loading" || this.transport === "playing";
  }

  private pausedForRestore(): boolean {
    // Replacing a preparation keeps the transport intent from before loading.
    return this.transport === "loading" ? this.preparationPaused : !this.expectsSong();
  }

  private unsupported(track: MusicTrack): string | null {
    if (
      /^(DSD|DSF|DFF)$/i.test(track.format) ||
      /\.(dsf|dff)$/i.test(track.relativePath)
    ) {
      return trUi("当前版本暂不支持 DSF / DFF（DSD）播放，请选择浏览器支持的音频文件。");
    }
    if (!track.browserPlayable)
      return ui`${track.format} 无法在当前浏览器中播放，请选择浏览器支持的音频文件。`;
    return null;
  }

  private playbackError(track: MusicTrack, error: unknown): string {
    if(this.song instanceof NativeAudio)return error instanceof Error?error.message:this.song.error?.message||trUi('原生音频输出失败。');
    const name = error instanceof DOMException ? error.name : "";
    if (name === "NotAllowedError")
      return trUi("浏览器暂未允许播放，请点击播放按钮重试。");
    const media = this.song?.error;
    const kind = sourceKindOf(track);
    if ((kind === "smb" || kind === "webdav" || kind === "ftp") && (media?.code === 2 || media?.code === 4 || name === "NotSupportedError")) {
      const source = kind === "webdav" ? "WebDAV" : kind.toUpperCase();
      return uiLanguage() === "en"
        ? `Cannot play this ${source} track. Check connectivity, permissions and format. Rescan if the file moved.`
        : `无法播放这首 ${source} 曲目。请检查连接、访问权限和文件格式；若文件已移动，请重新扫描。`;
    }
    if (media?.code === 2)
      return trUi("音频读取失败：请检查本地服务和音乐文件是否仍然可用。");
    if (name === "AbortError") return trUi("歌曲播放被中断，请点击播放按钮重试。");
    if (/M4A|ALAC/i.test(`${track.format} ${track.codec ?? ""}`)) {
      return trUi("此 M4A / ALAC 文件未能由当前浏览器解码，或文件已不可用。请检查原文件，或尝试支持该编码的浏览器。");
    }
    if (
      media?.code === 3 ||
      media?.code === 4 ||
      name === "NotSupportedError"
    ) {
      return ui`无法播放此 ${track.format} 文件：当前浏览器不支持它的编码，或文件已损坏、不可读取。`;
    }
    return ui`播放失败，请检查 ${track.format} 文件及本地音乐服务后重试。`;
  }

  private fail(message: string): void {
    ++this.operation;
    this.nativePauseWait = undefined;
    this.sonyAbort?.abort();
    this.transport = "error";
    this.releaseSong();
    this.value.playing = false;
    this.value.loading = false;
    this.value.error = message;
    this.emit();
    void this.reconcileBgm();
  }

  private onGesture = (): void => {
    if (this.disposed) return;
    this.gestureReceived = true;
    if (this.browserSpectrum?.context.state === "suspended") void this.browserSpectrum.context.resume().catch(() => {});
    void this.reconcileBgm();
  };

  private onBgmError = (): void => {
    if (this.disposed) return;
    ++this.bgmOperation;
    this.cancelFade();
    this.bgm.pause();
    this.bgm.volume = 0;
    this.bgmTarget = -1;
    this.value.bgmPlaying = false;
    this.value.bgmError = trUi("氛围配乐无法加载，歌曲播放功能仍可使用。");
    this.emit();
  };

  private reconcileBgm(): Promise<void> {
    const idle = this.transport === "idle" || this.transport === "error";
    const target =
      !this.disposed && this.value.backend==='browser' && this.gestureReceived && this.value.bgmEnabled && idle
        ? this.value.bgmVolume
        : 0;
    if (target === this.bgmTarget) return this.bgmTask;
    this.bgmTarget = target;
    const request = ++this.bgmOperation;
    this.cancelFade();
    this.bgmTask = (async () => {
      if (target > 0) {
        try {
          await this.bgm.play();
          if (this.disposed || request !== this.bgmOperation) {
            if (this.disposed || this.bgmTarget <= 0) this.bgm.pause();
            return;
          }
          this.value.bgmError = null;
          this.value.bgmPlaying = true;
          this.emit();
        } catch {
          if (!this.disposed && request === this.bgmOperation) {
            this.bgmTarget = -1;
            this.value.bgmPlaying = false;
            this.value.bgmError =
              trUi("氛围配乐暂未获准播放或无法读取，请再次点击界面重试。");
            this.emit();
          }
          return;
        }
      }
      if (this.disposed || request !== this.bgmOperation) return;
      await this.fadeBgm(target, target > 0 ? 650 : 220);
      if (this.disposed || request !== this.bgmOperation) return;
      if (target === 0) this.bgm.pause();
      this.value.bgmPlaying = target > 0 && !this.bgm.paused;
      this.emit();
    })();
    return this.bgmTask;
  }

  private fadeBgm(target: number, duration: number): Promise<void> {
    this.cancelFade();
    const start = this.bgm.volume;
    if (this.bgm.paused || Math.abs(start - target) < 0.001) {
      this.bgm.volume = target;
      return Promise.resolve();
    }
    const startedAt = performance.now();
    return new Promise((resolve) => {
      const fade: Fade = {
        timer: 0 as unknown as ReturnType<typeof setTimeout>,
        finish: resolve,
      };
      const step = () => {
        if (this.fade !== fade) return;
        const progress = Math.min(
          1,
          (performance.now() - startedAt) / duration,
        );
        this.bgm.volume = unit(start + (target - start) * progress);
        if (progress < 1) fade.timer = setTimeout(step, 24);
        else {
          this.fade = undefined;
          resolve();
        }
      };
      this.fade = fade;
      step();
    });
  }

  private cancelFade(): void {
    if (!this.fade) return;
    const fade = this.fade;
    this.fade = undefined;
    clearTimeout(fade.timer);
    fade.finish();
  }

  private emit(): void {
    if (this.disposed) return;
    for (const listener of this.listeners) {
      try {
        listener(this.state);
      } catch (error) {
        console.error("MusicPlayer state listener failed", error);
      }
    }
  }
}
