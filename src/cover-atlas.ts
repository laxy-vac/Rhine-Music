import * as THREE from "three";
import type { MusicSelectionLighting } from "./music-lighting";
import type { ArchiveRecord } from "./data";
import type { MusicDisplayEntry } from "./music-catalog";
import type { CaseRect } from "./case-layout.ts";
import { MUSIC_COVER, createAlbumPrintMaterial } from "./music-model.ts";
import { albumInsertGeometry, createAlbumInsert } from "./album-insert.ts";
import { CoverContentCache } from "./cover-content-cache.ts";
import { CoverDecodeQueue, type CoverDecodePriority, type CoverSource } from "./cover-decode-queue.ts";
import { isIndexedArtwork, ShelfCoverPrints } from "./cover-print.ts";
import { COVER_PAINT_SIZE, COVER_PAINT_MARGIN, coverRasterSize, drawCoverPrint } from "./cover-print-layout.ts";
export { COVER_INSET, containCover } from "./cover-print-layout.ts";
import { CoverSnapshotCache, type CoverSnapshotLease } from "./cover-snapshot-cache.ts";
import { trackUnpackState } from "./render-unpack-state.ts";
import { MUSIC_SHELF_VIEW } from "./music-display-layout.ts";

// Default print layout. Rhine/Punk shells retarget it to a card inside the glass.
export const COVER_SIZE = MUSIC_COVER;
type CoverImage = { source: HTMLCanvasElement; width: number; height: number; printed?: true };
type SnapshotCover = { canvas: HTMLCanvasElement; texture: THREE.CanvasTexture; imageReady: boolean;
  decodedImage?: CoverImage; interruptedUpload?: boolean };
type CoverKeys = { url?: string; title: string; image?: string; pending: string; fallback: string };
type CoverImageFailure = { retryAt: number; attempts: number };
type ResidentPrint = { __webglTexture?: WebGLTexture; __version?: number };
type SelectedUpload = { cover: SnapshotCover; version: number; row: number; storage?: WebGLTexture };
type CoverPrediction = {
  record: ArchiveRecord;
  keys: CoverKeys;
  valid: () => boolean;
  parked?: boolean;
  ready: boolean;
  lease?: CoverSnapshotLease<SnapshotCover>;
  storage?: WebGLTexture;
  version?: number;
  row: number;
};
const STRIPES_PER_FRAME = 2;
const STRIPE = COVER_PAINT_SIZE / (4 * STRIPES_PER_FRAME);
// A complete shelf plus the two possible neighbours. The six extra RGBA8
// mip chains cost at most 32 MiB. Keep the independent decode window intact:
// a long reversal can revisit expensive originals well outside a single shelf.
const COVER_SNAPSHOT_CACHE_CAPACITY = MUSIC_SHELF_VIEW.slots + 2;
// Retain a burst of small CPU upload sources, not one canvas per pool slot.
// At 256² RGBA this caps additional staging at 6 MiB, allocated on demand.
const MAX_STAGED_TILES = 24;
const LOADING_TILE = '["loading"]';
const COVER_IMAGE_RETRY_DELAY_MS = 2_000;
const COVER_IMAGE_MAX_RETRY_DELAY_MS = 60_000;
const COVER_IMAGE_FAILURE_CACHE_CAPACITY = 48;
const MAX_DECODED_COVERS = 48;
const EXPENSIVE_DECODE_PIXELS = 4 * COVER_PAINT_SIZE * COVER_PAINT_SIZE;
const EXPENSIVE_DECODE_SLOTS = 8;

// Only the native print layout, with no resizing, custom mip chain or update
// hook. Unusual samplers and other renderers keep the original upload path.
function isNativePrint(renderer: THREE.WebGLRenderer, texture: THREE.CanvasTexture) {
  return THREE.REVISION === "183" && renderer.capabilities?.maxTextureSize >= COVER_PAINT_SIZE &&
    texture.image.width === COVER_PAINT_SIZE && texture.image.height === COVER_PAINT_SIZE &&
    texture.flipY && !texture.premultiplyAlpha && texture.colorSpace === THREE.SRGBColorSpace &&
    texture.type === THREE.UnsignedByteType && texture.format === THREE.RGBAFormat &&
    texture.generateMipmaps && !texture.mipmaps.length && !texture.onUpdate && texture.source.dataReady;
}

const trackCovers = new WeakMap<MusicDisplayEntry, ArchiveRecord>();

/** Project only a track-specific cover. Album navigation, labels, and missing
 * artwork keep the canonical record; never mutate the shared album in TRACKS. */
export function coverRecordForEntry(entry: MusicDisplayEntry | undefined, fallback: ArchiveRecord | undefined) {
  const coverUrl = entry?.track?.coverUrl;
  if (!entry || !fallback?.album || entry.albumId !== fallback.id || !coverUrl || coverUrl === fallback.album.coverUrl)
    return fallback;
  const cached = trackCovers.get(entry);
  if (cached?.album?.coverUrl === coverUrl && cached.title === entry.record.title) return cached;
  const record = { ...entry.record, album: { ...fallback.album, coverUrl } };
  trackCovers.set(entry, record);
  return record;
}

function paintCover(
  canvas: HTMLCanvasElement,
  record: ArchiveRecord | undefined,
  image?: CoverSource | CoverImage,
  loading = false,
) {
  // A finished worker sheet is immutable and already has the correct inset.
  if (image?.source === canvas) return;
  // These canvases feed WebGL uploads and crop/copy operations. Keeping their
  // pixels on the CPU avoids a GPU readback of the large atlas for every tile.
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  // Paint in one logical coordinate space, including fallback art and labels.
  // Ownership can move between atlas/selection/snapshot without rescaling art.
  const width = COVER_PAINT_SIZE,
    height = COVER_PAINT_SIZE,
    margin = COVER_PAINT_MARGIN;
  context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
  context.clearRect(0, 0, width, height);
  if (image) {
    if ("printed" in image && image.printed) context.drawImage(image.source, 0, 0);
    else drawCoverPrint(context, image.source, image.width, image.height);
    return;
  }
  // A missing cover is explicit and never substituted with another album's art.
  const size = height - margin * 2,
    left = (width - size) / 2;
  context.fillStyle = "#c9c9c4";
  context.fillRect(left, margin, size, size);
  context.strokeStyle = "#f8f7f1";
  context.lineWidth = Math.max(1, height / 180);
  context.beginPath();
  context.arc(width / 2, height * 0.43, height * 0.2, 0, Math.PI * 2);
  context.stroke();
  context.beginPath();
  context.arc(width / 2, height * 0.43, height * 0.04, 0, Math.PI * 2);
  context.stroke();
  if (loading) return;
  context.fillStyle = "#3f4849";
  context.textAlign = "center";
  context.font = `500 ${Math.max(12, height * 0.045)}px sans-serif`;
  context.fillText(
    record?.title ?? "暂无专辑封面",
    width / 2,
    height * 0.8,
    height * 0.83,
  );
  context.font = `${Math.max(9, height * 0.025)}px sans-serif`;
  context.fillText(
    "LOCAL COLLECTION / NO COVER",
    width / 2,
    height * 0.87,
    height * 0.83,
  );
}

/** One fixed-size atlas for the visible pool, regardless of total library size. */
export class CoverAtlas {
  readonly array: THREE.InstancedMesh;
  readonly selected: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshLambertMaterial>;
  readonly arrayInsert: THREE.InstancedMesh<THREE.BoxGeometry, THREE.MeshLambertMaterial>;
  readonly selectedInsert: THREE.Mesh<THREE.BoxGeometry, THREE.MeshLambertMaterial>;
  private readonly atlasCanvas = document.createElement("canvas");
  private readonly selectedCanvas = document.createElement("canvas");
  private readonly scratchTile: THREE.CanvasTexture;
  private readonly stagedTiles: THREE.CanvasTexture[] = [];
  private stagedCount = 0;
  private readonly dirtySlots = new Map<number, THREE.CanvasTexture>();
  private readonly tilePosition = new THREE.Vector2();
  private readonly contentTiles: CoverContentCache;
  private readonly snapshotTextures: CoverSnapshotCache<SnapshotCover>;
  private spareSnapshot?: SnapshotCover;
  private prediction?: CoverPrediction;
  private readonly parked: { record: ArchiveRecord; keys: CoverKeys; started: boolean }[] = [];
  /** Diagnostic A/B switch: false retains Three's ordinary whole-image upload. */
  streamSelected = true;
  private selectedUpload?: SelectedUpload;
  // Source-only DOM view. Never initialize it on the renderer: r183 switches
  // a registered source to a framebuffer copy instead of reading its canvas.
  private readonly selectedStripe = new THREE.CanvasTexture<HTMLCanvasElement | null>(null);
  private readonly selectedRegion = new THREE.Box2(new THREE.Vector2(), new THREE.Vector2(COVER_PAINT_SIZE, STRIPE));
  private stripe?: THREE.CanvasTexture;
  private readonly stripePosition = new THREE.Vector2();
  private atlasVersion = -1;
  private readonly atlas: THREE.CanvasTexture;
  private readonly selectedTexture: THREE.CanvasTexture;
  private loadingTexture?: THREE.CanvasTexture;
  private readonly prints = new ShelfCoverPrints((url, source) => {
    if (this.disposed || this.decodedImages.has(url)) return;
    const image: CoverImage = { source, width: source.width, height: source.height, printed: true };
    this.cacheImage(url, image);
    this.upgradeSelectedCover(url, image);
  }, url => this.retirePrint(url));
  private readonly pendingImages = new CoverDecodeQueue<CoverImage>(url => this.prints.original(url));
  private matrixLookahead?: Set<string>;
  private readonly waitingSlots = new Map<string, Set<number>>();
  private readonly waitingUrls: (string | undefined)[] = [];
  private readonly decodedImages = new Map<string, CoverImage>();
  private readonly failedImages = new Map<string, CoverImageFailure>();
  private readonly slotKeys: (string | undefined)[];
  private slotExtent = 0;
  private readonly recordKeys = new WeakMap<ArchiveRecord, CoverKeys>();
  private readonly emptyKeys: CoverKeys = { title: "暂无专辑封面", pending: "", fallback: '["fallback",null,"暂无专辑封面"]' };
  private readonly tileOffsets: Float32Array;
  private layout: CaseRect = { ...COVER_SIZE };
  private insertThickness = 0;
  private selectedRecord?: ArchiveRecord;
  private selectedKeys = this.emptyKeys;
  private selectedKey?: string;
  private selectedImageReady = false;
  private selectedSnapshotLease?: CoverSnapshotLease<SnapshotCover>;
  private generation = 0;
  private cacheGeneration = 0;
  private disposed = false;
  private readonly columns: number;
  private readonly rows: number;
  private readonly tileWidth: number;
  private readonly tileHeight: number;

  constructor(
    count: number,
    maxTextureSize: number,
    anisotropy: number,
    lighting?: MusicSelectionLighting,
    layout: CaseRect = COVER_SIZE,
  ) {
    this.layout = { ...layout };
    // Keep the extended transition pool square. The normal 432-slot atlas was
    // 16×27; a 27×27 reserve retains its tile resolution on smaller GPUs.
    this.columns = count > 432 ? Math.ceil(Math.sqrt(count)) : 16;
    this.rows = Math.ceil(count / this.columns);
    this.tileWidth = Math.min(
      256,
      Math.floor(maxTextureSize / this.columns),
      Math.floor(maxTextureSize / this.rows),
    );
    this.tileHeight = this.tileWidth;
    this.atlasCanvas.width = this.columns * this.tileWidth;
    this.atlasCanvas.height = this.rows * this.tileHeight;
    this.scratchTile = this.createTileSource();
    this.selectedCanvas.width = COVER_PAINT_SIZE;
    this.selectedCanvas.height = COVER_PAINT_SIZE;
    this.contentTiles = new CoverContentCache(count);
    this.snapshotTextures = new CoverSnapshotCache(
      Math.min(count, COVER_SNAPSHOT_CACHE_CAPACITY),
      (value, reason) => {
        // Eviction is synchronous with acquire, and only unleased entries are
        // evicted. Recycle the GPU allocation, never a returning cover's pixels.
        if (reason === "evicted" && !this.spareSnapshot) this.spareSnapshot = value;
        else value.texture.dispose();
      },
    );
    this.slotKeys = Array(count);
    this.atlas = new THREE.CanvasTexture(this.atlasCanvas);
    this.atlas.colorSpace = THREE.SRGBColorSpace;
    // No whole-atlas mip pyramid: independent transparent tile margins prevent bleed.
    this.atlas.generateMipmaps = false;
    this.atlas.minFilter = THREE.LinearFilter;
    this.atlas.anisotropy = Math.min(4, anisotropy);
    this.selectedTexture = new THREE.CanvasTexture(this.selectedCanvas);
    this.selectedTexture.colorSpace = THREE.SRGBColorSpace;
    this.selectedTexture.anisotropy = Math.min(8, anisotropy);
    const tileOffsets = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      tileOffsets.set(
        [
          (i % this.columns) / this.columns,
          1 - (Math.floor(i / this.columns) + 1) / this.rows,
          1 / this.columns,
          1 / this.rows,
        ],
        i * 4,
      );
    }
    this.tileOffsets = tileOffsets;
    // Instances, selected art and snapshots use one matte diffuse material and
    // one moving light field; no ownership-specific brightness/scale switches.
    const makePrint = (texture: THREE.Texture) => {
      const print = createAlbumPrintMaterial(texture);
      const compile = print.onBeforeCompile;
      print.onBeforeCompile = (shader, renderer) => {
        compile.call(print, shader, renderer);
        lighting?.shadePrint(shader);
      };
      print.customProgramCacheKey = () => `album-diffuse-print-${Boolean(lighting)}-v1`;
      return print;
    };
    const material = makePrint(this.atlas);
    const compileAtlas = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      compileAtlas.call(material, shader, renderer);
      shader.vertexShader = "attribute vec4 coverTile;\n" + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace(
        "#include <uv_vertex>",
        "#include <uv_vertex>\nvMapUv = coverTile.xy + uv * coverTile.zw;",
      );
    };
    material.customProgramCacheKey = () => `album-diffuse-atlas-${Boolean(lighting)}-v1`;
    this.array = new THREE.InstancedMesh(
      this.createArrayGeometry(this.layout),
      material,
      count,
    );
    this.array.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.array.frustumCulled = false;
    this.array.visible = false;
    this.array.name = "Album cover atlas";
    this.array.receiveShadow = true;
    this.selected = new THREE.Mesh(
      this.createSelectedGeometry(this.layout),
      makePrint(this.selectedTexture),
    );
    this.selected.userData.albumCover = true;
    this.selected.visible = false;
    this.selected.name = "Selected album cover";
    this.selected.receiveShadow = true;

    this.selectedInsert = createAlbumInsert(this.layout, 0);
    this.selectedInsert.visible = false;
    this.selectedInsert.name = "Selected album paper insert";
    this.arrayInsert = new THREE.InstancedMesh(
      albumInsertGeometry(this.layout, 0),
      this.selectedInsert.material.clone(),
      count,
    );
    this.arrayInsert.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.arrayInsert.frustumCulled = false;
    this.arrayInsert.visible = false;
    this.arrayInsert.name = "Album paper insert atlas";
    this.arrayInsert.userData.albumInsert = true;
    this.arrayInsert.castShadow = true;
    this.arrayInsert.receiveShadow = true;
    this.arrayInsert.renderOrder = this.selectedInsert.renderOrder;
    this.selectedInsert.material.userData.albumInsertTemplate = true;
  }

  private createArrayGeometry(rect: CaseRect) {
    const geometry = new THREE.PlaneGeometry(rect.width, rect.height).translate(
      rect.x,
      rect.y,
      rect.z,
    );
    geometry.setAttribute(
      "coverTile",
      new THREE.InstancedBufferAttribute(this.tileOffsets, 4).setUsage(THREE.DynamicDrawUsage),
    );
    return geometry;
  }

  private createSelectedGeometry(rect: CaseRect) {
    return new THREE.PlaneGeometry(rect.width, rect.height).translate(
      rect.x,
      rect.y,
      rect.z,
    );
  }

  /** Retarget the cover and insert geometry while keeping atlas textures resident. */
  setLayout(rect: CaseRect, thickness = 0) {
    if (this.disposed) return;
    const next = { ...rect };
    const nextThickness = Number.isFinite(thickness) ? Math.max(0, thickness) : 0;
    if (
      this.layout.x === next.x &&
      this.layout.y === next.y &&
      this.layout.z === next.z &&
      this.layout.width === next.width &&
      this.layout.height === next.height &&
      this.insertThickness === nextThickness
    )
      return;

    const oldArrayGeometry = this.array.geometry;
    const oldSelectedGeometry = this.selected.geometry;
    const oldArrayInsertGeometry = this.arrayInsert.geometry;
    const oldSelectedInsertGeometry = this.selectedInsert.geometry;
    this.array.geometry = this.createArrayGeometry(next);
    this.selected.geometry = this.createSelectedGeometry(next);
    this.arrayInsert.geometry = albumInsertGeometry(next, nextThickness);
    this.selectedInsert.geometry = albumInsertGeometry(next, nextThickness);
    this.layout = next;
    this.insertThickness = nextThickness;
    oldArrayGeometry.dispose();
    oldSelectedGeometry.dispose();
    oldArrayInsertGeometry.dispose();
    oldSelectedInsertGeometry.dispose();
    this.syncInsertVisibility();
  }

  setVisibility(arrayVisible: boolean, selectedVisible: boolean) {
    this.array.visible = arrayVisible;
    this.selected.visible = selectedVisible;
    this.syncInsertVisibility();
  }

  private syncInsertVisibility() {
    const hasInsert = this.insertThickness > 0;
    this.arrayInsert.visible = hasInsert && this.array.visible;
    this.selectedInsert.visible = hasInsert && this.selected.visible;
  }

  /** All prints cost at most one sheet, but a large original can take several
   * wheel steps to decode again. Protect at most eight such entries ahead of
   * the ordinary LRU, with no extra surfaces. On an all-large run evict the
   * oldest, not the ninth oldest; eviction of the original also ends priority. */
  private decodedVictim(): string {
    let count = 0;
    for (const url of this.decodedImages.keys()) {
      if (this.prints.originalPixels(url) < EXPENSIVE_DECODE_PIXELS) return url;
      if (++count > EXPENSIVE_DECODE_SLOTS) break;
    }
    return this.decodedImages.keys().next().value!;
  }

  /** Only exchange the exact cache victim on a worker delivery. A snapshot owns
   * its source even when not leased: it may need to restore its GPU texture.
   * Never touch a selected, decoding or returning image, or an atlas tile. */
  private retirePrint(incoming: string) {
    if (this.disposed || this.decodedImages.size < MAX_DECODED_COVERS || this.decodedImages.has(incoming)) return;
    const url = this.decodedVictim();
    const image = this.decodedImages.get(url);
    if (!image?.printed || this.selectedKeys.url === url || this.pendingImages.has(url) ||
        this.snapshotTextures.has(this.imageKey(url)) || this.spareSnapshot?.canvas === image.source ||
        this.selected.material.map?.image === image.source) return;
    this.decodedImages.delete(url);
    return image.source;
  }

  private cacheImage(url: string, image: CoverImage) {
    this.decodedImages.set(url, image);
    if (this.decodedImages.size > MAX_DECODED_COVERS) this.decodedImages.delete(this.decodedVictim());
  }

  private cachedImage(url?: string) {
    if (!url || !this.decodedImages.has(url)) return undefined;
    const image = this.decodedImages.get(url);
    if (!image) return undefined;
    this.decodedImages.delete(url);
    this.decodedImages.set(url, image);
    return image;
  }

  private imageFailureCoolingDown(url: string) {
    const failure = this.failedImages.get(url);
    if (!failure) return false;
    this.failedImages.delete(url);
    this.failedImages.set(url, failure);
    return Date.now() < failure.retryAt;
  }

  private rememberImageFailure(url: string) {
    const attempts = Math.min(6, (this.failedImages.get(url)?.attempts ?? 0) + 1);
    const delay = Math.min(COVER_IMAGE_MAX_RETRY_DELAY_MS, COVER_IMAGE_RETRY_DELAY_MS * 2 ** (attempts - 1));
    this.failedImages.delete(url);
    this.failedImages.set(url, { retryAt: Date.now() + delay, attempts });
    const capacity = Math.max(COVER_IMAGE_FAILURE_CACHE_CAPACITY, this.slotKeys.length + this.snapshotTextures.capacity);
    if (this.failedImages.size > capacity)
      this.failedImages.delete(this.failedImages.keys().next().value!);
  }

  private loadImage(url?: string, priority: CoverDecodePriority = "selected", retained = false) {
    if (this.disposed || !url) return Promise.resolve(undefined);
    if (this.decodedImages.has(url)) return Promise.resolve(this.cachedImage(url));
    if (this.imageFailureCoolingDown(url)) return Promise.resolve(undefined);
    const generation = this.generation, cacheGeneration = this.cacheGeneration;
    return this.pendingImages.request(url, priority, (image, full) => {
      if (this.disposed || generation !== this.generation) return;
      if (!image || !image.width || !image.height) {
        // A cancelled lookahead may finish after a reversal or cache clear.
        // Only a live consumer can turn that miss into a real retry delay.
        if (this.selectedKeys.url === url || this.waitingSlots.has(url) ||
            (cacheGeneration === this.cacheGeneration && priority !== "lookahead")) this.rememberImageFailure(url);
        return;
      }
      this.failedImages.delete(url);
      if (image.encoded && cacheGeneration === this.cacheGeneration)
        this.prints.remember(url, image.encoded, image.width, image.height);
      // Paint straight into an atlas-sized tile. Only navigation needs to
      // retain a separate high-resolution copy once the source is released.
      this.upgradeResidentTiles(url, image, generation);
      if (!full && this.selectedKeys.url !== url) return;
      // A speculative print can win the race with an immediate pick. Keep
      // that exact object in the live snapshot and LRU instead of drawing twice.
      const prepared = this.cachedImage(url);
      if (prepared) return prepared;
      const { width, height } = image;
      const size = coverRasterSize(width, height);
      const source = document.createElement("canvas");
      source.width = size.width;
      source.height = size.height;
      source.getContext("2d", { willReadFrequently: true })!.drawImage(image.source, 0, 0, source.width, source.height);
      const decoded = { source, width, height };
      if (cacheGeneration === this.cacheGeneration) this.cacheImage(url, decoded);
      this.upgradeSelectedCover(url, decoded);
      return decoded;
    }, retained);
  }

  private imageKey(url: string) {
    return JSON.stringify(["image", url]);
  }

  private keysFor(record: ArchiveRecord | undefined): CoverKeys {
    if (!record) return this.emptyKeys;
    const url = record.album?.coverUrl || undefined;
    const title = record.title ?? "暂无专辑封面";
    const previous = this.recordKeys.get(record);
    if (previous && previous.url === url && previous.title === title) return previous;
    const keys = { url, title, image: url ? this.imageKey(url) : undefined,
      pending: JSON.stringify(["pending", url, title]), fallback: JSON.stringify(["fallback", url ?? null, title]) };
    this.recordKeys.set(record, keys);
    return keys;
  }

  private contentKey(record: ArchiveRecord | undefined) {
    const keys = this.keysFor(record);
    const url = keys.url;
    if (!url) return keys.fallback;

    const imageKey = keys.image!;
    if (this.contentTiles.has(imageKey) || this.snapshotTextures.has(imageKey)) return imageKey;
    if (this.cachedImage(url)) return imageKey;
    if (this.imageFailureCoolingDown(url)) return keys.fallback;
    return keys.pending;
  }

  private waitForImage(slot: number, url: string | undefined) {
    const previous = this.waitingUrls[slot];
    if (previous === url) return;
    if (previous) {
      const slots = this.waitingSlots.get(previous);
      slots?.delete(slot);
      if (!slots?.size) {
        this.waitingSlots.delete(previous);
        this.pendingImages.cancelTile(previous);
      }
    }
    this.waitingUrls[slot] = url;
    if (!url) return;
    let slots = this.waitingSlots.get(url);
    if (!slots) this.waitingSlots.set(url, slots = new Set());
    slots.add(slot);
  }

  private syncSnapshotTexture(texture: THREE.CanvasTexture) {
    const source = (this.selected.material.map ?? this.selectedTexture) as THREE.CanvasTexture;
    let changed = false;
    const copy = <K extends "colorSpace" | "flipY" | "premultiplyAlpha" | "unpackAlignment" |
      "wrapS" | "wrapT" | "generateMipmaps" | "minFilter" | "magFilter" | "anisotropy">(key: K) => {
      if (texture[key] === source[key]) return;
      texture[key] = source[key];
      changed = true;
    };
    copy("colorSpace");
    copy("flipY");
    copy("premultiplyAlpha");
    copy("unpackAlignment");
    copy("wrapS");
    copy("wrapT");
    copy("generateMipmaps");
    copy("minFilter");
    copy("magFilter");
    copy("anisotropy");
    if (changed) texture.needsUpdate = true;
  }

  private createSnapshotCover(decodedImage: CoverImage | undefined, imageReady: boolean): SnapshotCover {
    const spare = this.spareSnapshot;
    // Share a fully printed sheet with the decoded cache, never as a paint
    // target. Recycle only unleased storage, and only writable 2D canvases.
    const writable = spare && spare.canvas !== spare.decodedImage?.source ? spare.canvas : undefined;
    let canvas = decodedImage?.printed ? decodedImage.source : writable;
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.width = this.selectedCanvas.width;
      canvas.height = this.selectedCanvas.height;
    }
    if (spare) {
      this.spareSnapshot = undefined;
      spare.canvas = spare.texture.image = canvas;
      spare.decodedImage = decodedImage;
      spare.imageReady = imageReady;
      spare.interruptedUpload = false;
      return spare;
    }
    const texture = new THREE.CanvasTexture(canvas);
    this.syncSnapshotTexture(texture);
    return { canvas, texture, imageReady, decodedImage };
  }

  /** Use the same neutral print as the pool while the local cache is pending.
   * A known tile, a failed lookup and a genuinely missing cover keep their
   * own imagery. Never replace a reusable placeholder with an album's art. */
  private showSelection(lease: CoverSnapshotLease<SnapshotCover>) {
    const { texture, imageReady } = lease.value;
    if (imageReady || lease.entry.key !== this.selectedKeys.pending) {
      this.selected.material.map = texture;
      return;
    }
    if (!this.loadingTexture) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = COVER_PAINT_SIZE;
      paintCover(canvas, undefined, undefined, true);
      this.loadingTexture = new THREE.CanvasTexture(canvas);
    }
    this.syncSnapshotTexture(this.loadingTexture);
    this.selected.material.map = this.loadingTexture;
  }

  private queueSelectedUpload(cover: SnapshotCover, prediction?: CoverPrediction) {
    if (!this.streamSelected || THREE.REVISION !== "183" || this.selected.material.map !== cover.texture) return;
    const version = cover.texture.version;
    if (prediction) {
      // endPrediction marked the complete CPU canvas dirty exactly once. A
      // sampler change or replacement after that invalidates the GPU prefix.
      if (!prediction.storage || prediction.version !== version - 1 || !prediction.valid() ||
          prediction.keys !== this.keysFor(prediction.record)) return;
    }
    this.selectedUpload = { cover, version, row: prediction?.row ?? 0, storage: prediction?.storage };
  }

  private updateSnapshotCover(
    entry: CoverSnapshotLease<SnapshotCover>["entry"],
    url: string,
    image: CoverImage,
  ) {
    const resident = this.snapshotTextures.get(entry.key);
    if (resident !== entry) return;
    if (!entry.value.decodedImage) {
      entry.value.decodedImage = image;
      paintCover(entry.value.canvas, undefined, image);
      entry.value.texture.needsUpdate = true;
      entry.value.imageReady = true;
    }
    // Metadata edits can change record.album.coverUrl during a decode. Promote
    // only the URL captured when this particular lease requested the image.
    const imageKey = this.imageKey(url);
    const existing = this.snapshotTextures.get(imageKey);
    if (existing && existing !== entry) {
      if (!existing.value.decodedImage) {
        existing.value.decodedImage = image;
        paintCover(existing.value.canvas, undefined, image);
        existing.value.texture.needsUpdate = true;
        existing.value.imageReady = true;
      }
      if (this.selectedSnapshotLease?.entry === entry) {
        const replacement = this.snapshotTextures.retain(existing);
        if (replacement) {
          const previous = this.selectedSnapshotLease;
          this.selectedSnapshotLease = replacement;
          this.syncSnapshotTexture(existing.value.texture);
          this.selected.material.map = existing.value.texture;
          this.queueSelectedUpload(existing.value);
          this.selectedKey = imageKey;
          this.selectedImageReady = existing.value.imageReady;
          previous.release();
        }
      }
      return;
    }
    if (this.snapshotTextures.promote(entry, imageKey) && this.selectedSnapshotLease?.entry === entry) {
      this.syncSnapshotTexture(entry.value.texture);
      this.selected.material.map = entry.value.texture;
      this.queueSelectedUpload(entry.value);
      this.selectedKey = imageKey;
      this.selectedImageReady = true;
    }
  }

  private upgradeSelectedCover(url: string, image: CoverImage) {
    if (this.disposed) return;
    const record = this.selectedRecord;
    if (!record || this.selectedKeys.url !== url) return;
    const imageKey = this.imageKey(url);
    if (this.selectedKey === imageKey && this.selectedSnapshotLease?.value.decodedImage) return;
    if (this.selectedSnapshotLease) {
      this.updateSnapshotCover(this.selectedSnapshotLease.entry, url, image);
      return;
    }
    const keys = this.selectedKeys;
    if (this.selected.material.map !== this.selectedTexture ||
      (this.selectedKey !== imageKey && this.selectedKey !== keys.pending && this.selectedKey !== keys.fallback)) return;
    paintCover(this.selectedCanvas, record, image);
    this.selectedTexture.needsUpdate = true;
    this.selectedKey = imageKey;
    this.selectedImageReady = true;
  }

  private finishSnapshotFallback(entry: CoverSnapshotLease<SnapshotCover>["entry"], fallbackKey: string) {
    if (entry.value.imageReady || this.snapshotTextures.get(entry.key) !== entry) return;
    entry.value.imageReady = true;
    const existing = this.snapshotTextures.get(fallbackKey);
    if (existing && existing !== entry) {
      if (this.selectedSnapshotLease?.entry === entry) {
        const replacement = this.snapshotTextures.retain(existing);
        if (replacement) {
          const previous = this.selectedSnapshotLease;
          this.selectedSnapshotLease = replacement;
          this.syncSnapshotTexture(existing.value.texture);
          this.selected.material.map = existing.value.texture;
          this.selectedKey = fallbackKey;
          this.selectedImageReady = existing.value.imageReady;
          previous.release();
        }
      }
      return;
    }
    if (this.snapshotTextures.promote(entry, fallbackKey) && this.selectedSnapshotLease?.entry === entry) {
      this.syncSnapshotTexture(entry.value.texture);
      this.selected.material.map = entry.value.texture;
      this.selectedKey = fallbackKey;
      this.selectedImageReady = true;
    }
  }

  private writeTileOffset(slot: number, atlasSlot: number) {
    this.tileOffsets.set([
      (atlasSlot % this.columns) / this.columns,
      1 - (Math.floor(atlasSlot / this.columns) + 1) / this.rows,
      1 / this.columns,
      1 / this.rows,
    ], slot * 4);
    (this.array.geometry.getAttribute("coverTile") as THREE.InstancedBufferAttribute).needsUpdate = true;
  }

  private createTileSource() {
    const canvas = document.createElement("canvas");
    canvas.width = this.tileWidth;
    canvas.height = this.tileHeight;
    const source = new THREE.CanvasTexture(canvas);
    source.colorSpace = THREE.SRGBColorSpace;
    source.generateMipmaps = false;
    return source;
  }

  private nextTileSource() {
    if (this.atlasVersion !== this.atlas.version || this.stagedCount >= MAX_STAGED_TILES) return this.scratchTile;
    return this.stagedTiles[this.stagedCount] ??= this.createTileSource();
  }

  private clearTileSources() {
    // Pending pixels still exist in the CPU atlas. Keep their upload due on
    // this frame even if the user clears caches between decode and display.
    for (const slot of this.dirtySlots.keys()) this.dirtySlots.set(slot, this.scratchTile);
    for (const source of this.stagedTiles) source.dispose();
    this.stagedTiles.length = 0;
    this.stagedCount = 0;
  }

  private paintAtlasTile(atlasSlot: number, source: THREE.CanvasTexture) {
    const x = (atlasSlot % this.columns) * this.tileWidth;
    const y = Math.floor(atlasSlot / this.columns) * this.tileHeight;
    const context = this.atlasCanvas.getContext("2d", { willReadFrequently: true })!;
    context.clearRect(x, y, this.tileWidth, this.tileHeight);
    context.drawImage(source.image, x, y);
    // A replacement may reuse this slot before a GPU fence admits a frame.
    // Keep only its latest pixels, but do not reuse a staged canvas mid-batch.
    if (source !== this.scratchTile) this.stagedCount++;
    this.dirtySlots.set(atlasSlot, source);
  }

  private upgradeResidentTiles(url: string, image: CoverSource, generation: number) {
    if (this.disposed || generation !== this.generation) return;
    const waiting = this.waitingSlots.get(url);
    if (!waiting) return;
    const imageKey = this.imageKey(url);
    for (const slot of waiting) {
      // Draw before publishing the key. Failed rasterization must leave the
      // old placeholder bound and eligible for the normal retry policy.
      const source = this.contentTiles.has(imageKey) ? undefined : this.nextTileSource();
      if (source) paintCover(source.image, undefined, image);
      const binding = this.contentTiles.bind(slot, imageKey);
      this.slotKeys[slot] = imageKey;
      this.waitingUrls[slot] = undefined;
      if (binding.remapped) this.writeTileOffset(slot, binding.atlasSlot);
      if (source) this.paintAtlasTile(binding.atlasSlot, source);
    }
    this.waitingSlots.delete(url);
  }

  private copyCover(canvas: HTMLCanvasElement, key: string) {
    const selected = this.selectedKey === key && canvas !== this.selectedCanvas;
    const atlasSlot = selected ? -1 : this.contentTiles.atlasSlotFor(key);
    if (!selected && atlasSlot === undefined) return false;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    // Copy the whole painted tile, including its UV inset, exactly once.
    if (selected) context.drawImage((this.selected.material.map?.image ?? this.selectedCanvas) as HTMLCanvasElement, 0, 0, canvas.width, canvas.height);
    else context.drawImage(
      this.atlasCanvas,
      (atlasSlot! % this.columns) * this.tileWidth,
      Math.floor(atlasSlot! / this.columns) * this.tileHeight,
      this.tileWidth, this.tileHeight,
      0, 0, canvas.width, canvas.height,
    );
    return true;
  }

  setSlot(slot: number, record: ArchiveRecord | undefined) {
    if (this.disposed || !Number.isInteger(slot) || slot < 0 || slot >= this.slotKeys.length) return;
    if (slot >= this.slotExtent) this.slotExtent = slot + 1;
    let key = this.contentKey(record);
    if (this.slotKeys[slot] === key) {
      // A suspended view may miss the entire failure cooldown, so its logical
      // key can still be pending when the slot becomes visible again.
      const url = this.waitingUrls[slot];
      if (url && !this.pendingImages.has(url) && !this.imageFailureCoolingDown(url)) void this.loadImage(url, "tile");
      return;
    }
    const keys = this.keysFor(record), url = keys.url;
    const image = url ? this.cachedImage(url) ?? this.snapshotTextures.get(keys.image!)?.value.decodedImage : undefined;
    // A GPU-resident selected texture may still be waiting for its source image.
    // Keep this atlas allocation pending until its pixels are actually available.
    if (url && key === keys.image && !this.contentTiles.has(key) && !image) key = keys.pending;
    if (this.slotKeys[slot] === key) {
      if (url && !this.decodedImages.has(url) && !this.imageFailureCoolingDown(url)) void this.loadImage(url, "tile");
      return;
    }
    // A single neutral loading tile avoids painting and uploading hundreds of
    // temporary titles. Missing/failed artwork still has its own titled fallback.
    const loading = !!url && key === keys.pending;
    const binding = this.contentTiles.bind(slot, loading ? LOADING_TILE : key);
    if (binding.remapped) this.writeTileOffset(slot, binding.atlasSlot);
    this.slotKeys[slot] = key;
    this.waitForImage(slot, key === keys.image ? undefined : url);
    if (binding.needsPaint) {
      const source = this.nextTileSource();
      const selectedCopy = !loading && this.selectedKey === key && this.copyCover(source.image, key);
      if (!selectedCopy) paintCover(source.image, record, image, loading);
      this.paintAtlasTile(binding.atlasSlot, source);
    }
    if (url && !this.decodedImages.has(url) && !this.contentTiles.has(this.imageKey(url)) &&
      !this.imageFailureCoolingDown(url))
      void this.loadImage(url, "tile");
  }

  /** The physical pool can shrink after flight or a MATRIX → ARRAY change.
   * This is its logical extent, not a packed draw count or a visibility mask. */
  trimSlots(count: number): void {
    if (this.disposed || count >= this.slotExtent || !Number.isInteger(count) || count < 0) return;
    for (let slot = count; slot < this.slotExtent; slot++) {
      this.waitForImage(slot, undefined);
      this.slotKeys[slot] = undefined;
      this.contentTiles.unbind(slot);
    }
    this.slotExtent = count;
  }

  /** The full CPU atlas remains authoritative for restoration and overflow.
   * Submit every ready tile in this frame, avoiding the large DOM transfers
   * and extra atlas-to-canvas copies of coalesced 1 MiB+ rows. */
  flushUploads(renderer: THREE.WebGLRenderer) {
    if (this.selectedUpload) this.flushSelectedUpload(renderer);
    if (this.atlasVersion !== this.atlas.version) {
      trackUnpackState(renderer);
      // Account for the allocation made by an empty warmup as well. The first
      // populated frame then needs only its changed tiles, not another full map.
      if (this.dirtySlots.size) this.atlas.needsUpdate = true;
      renderer.initTexture(this.atlas);
      this.atlasVersion = this.atlas.version;
    } else {
      if (!this.dirtySlots.size) return;
      for (const [slot, source] of this.dirtySlots) {
        const x = (slot % this.columns) * this.tileWidth;
        const y = Math.floor(slot / this.columns) * this.tileHeight;
        if (source === this.scratchTile) {
          const context = source.image.getContext("2d", { willReadFrequently: true })!;
          context.setTransform(1, 0, 0, 1, 0, 0);
          context.clearRect(0, 0, this.tileWidth, this.tileHeight);
          context.drawImage(this.atlasCanvas, x, y, this.tileWidth, this.tileHeight, 0, 0, this.tileWidth, this.tileHeight);
        }
        renderer.copyTextureToTexture(source, this.atlas, null,
          this.tilePosition.set(x, this.atlasCanvas.height - y - this.tileHeight));
      }
    }
    this.dirtySlots.clear();
    this.stagedCount = 0;
  }

  /** Decode likely next covers through the existing bounded/in-flight cache. */
  async prepareSelection(record: ArchiveRecord | undefined): Promise<void> {
    const url = record?.album?.coverUrl;
    if (url && !this.snapshotTextures.get(this.imageKey(url))?.value.decodedImage)
      await this.loadImage(url, "nearby");
  }

  private reserveCover(record: ArchiveRecord, keys: CoverKeys) {
    const key = keys.image ?? keys.fallback;
    const resident = this.snapshotTextures.get(key);
    if (resident) {
      // Recheck ownership here: decode readiness and frame admission are
      // asynchronous, and a live selection/return must never be overwritten.
      if (!resident.value.interruptedUpload || resident.references) return;
      this.syncSnapshotTexture(resident.value.texture);
      return this.snapshotTextures.retain(resident);
    }
    const image = this.cachedImage(keys.url);
    if (keys.url && !image) return;
    return this.snapshotTextures.acquire(key, () => {
      const cover = this.createSnapshotCover(image, true);
      try {
        this.syncSnapshotTexture(cover.texture);
        paintCover(cover.canvas, record, image);
        cover.texture.needsUpdate = true;
        return cover;
      } catch (error) {
        cover.texture.dispose();
        throw error;
      }
    });
  }

  /** Direct warm-up is only used when the scene has no waiting GPU work. */
  prepareSelectionTexture(record: ArchiveRecord | undefined, renderer: THREE.WebGLRenderer): void {
    if (this.disposed || !record) return;
    const lease = this.reserveCover(record, this.keysFor(record));
    if (!lease) return;
    try {
      renderer.initTexture(lease.value.texture);
      lease.value.interruptedUpload = false;
    }
    finally { lease.release(); }
  }

  /** Additional ARRAY lookahead is CPU-only and strictly resident. The single
   * immediate neighbour below retains sole ownership of speculative GPU work. */
  prepareShelfPrint(record: ArchiveRecord | undefined) {
    const keys = this.keysFor(record);
    if (!keys.url || this.disposed || this.decodedImages.has(keys.url) || this.pendingImages.has(keys.url) ||
        !this.contentTiles.has(keys.image!) || this.snapshotTextures.has(keys.image!)) return;
    this.prints.prepare(keys.url);
  }

  /** MATRIX can scroll farther ahead than the visible tile pool. Lateral
   * steps in both layouts use just the first two positions (resident only).
   * Only the third and fourth indexed local covers may start new requests. */
  prepareRoutePrints(ahead?: readonly (ArchiveRecord | undefined)[]) {
    if (this.disposed || (!ahead && !this.matrixLookahead)) return;
    let next: Set<string> | undefined;
    if (ahead) for (let i = 0; i < Math.min(6, ahead.length); i++) {
      const keys = this.keysFor(ahead[i]), url = keys.url;
      if (!url || url === this.selectedKeys.url || !isIndexedArtwork(url) || this.decodedImages.has(url) ||
          this.snapshotTextures.peek(keys.image!)?.value.decodedImage || this.imageFailureCoolingDown(url)) continue;
      // A live snapshot can still be a 256px placeholder. A worker completion
      // upgrades it on use, without touching its GPU storage in advance.
      if (this.prints.hasOriginal(url)) {
        if (!this.pendingImages.has(url)) this.prints.prepare(url);
      } else if (i === 2 || i === 3 || (i < 2 && this.matrixLookahead?.has(url) && this.pendingImages.has(url))) {
        (next ??= new Set()).add(url);
      }
    }
    if (this.matrixLookahead) for (const url of this.matrixLookahead)
      if (!next?.has(url)) this.pendingImages.cancelLookahead(url, this.waitingSlots.has(url));
    this.matrixLookahead = next;
    if (next) for (const url of next) void this.loadImage(url, "lookahead");
  }

  /** Predict one neighbour. A complete CPU print remains the source of truth
   * for early selection, context restoration and unsupported renderers. */
  predict(record: ArchiveRecord | undefined, valid: () => boolean) {
    this.endPrediction();
    if (!record || this.disposed || THREE.REVISION !== "183") return;
    const keys = this.keysFor(record);
    const resident = this.snapshotTextures.get(keys.image ?? keys.fallback);
    if (resident && (!resident.value.interruptedUpload || resident.references)) return;
    const job: CoverPrediction = { record, keys, valid, ready: !!resident || !keys.url, row: 0 };
    this.prediction = job;
    if (job.ready) return;
    const load = () => {
      if (this.prediction !== job || !job.valid()) return;
      void this.loadImage(keys.url, "prediction").then(() => { job.ready = true; }, () => {
        if (this.prediction === job) this.endPrediction();
      });
    };
    // A speculative decode may coalesce with the worker. A real click or
    // scroll never waits here: select() can still load the original directly.
    const pending = this.prints.preparing(keys.url!);
    if (pending) void pending.then(load);
    else load();
  }

  get hasPrediction() { return !!this.prediction?.ready; }

  /** Spend unused slots only. This path cannot start a fetch or evict recent
   * selections to guess where a lateral step might land. */
  parkNeighbor(record: ArchiveRecord | undefined) {
    if (!record || this.disposed || this.parked.length >= 10 || THREE.REVISION !== "183" ||
        this.snapshotTextures.size + this.parked.length >= this.snapshotTextures.capacity) return;
    const keys = this.keysFor(record), url = keys.url;
    if (!url || !isIndexedArtwork(url) || this.selectedKeys.url === url || this.snapshotTextures.has(keys.image!) ||
        !this.prints.hasOriginal(url) || this.imageFailureCoolingDown(url) || this.parked.some(p => p.keys.url === url)) return;
    this.parked.push({ record, keys, started: false });
  }

  get hasParkedNeighbors() { return this.prediction ? !!this.prediction.parked : this.parked.length > 0; }

  /** Called at the end of an admitted frame with no older fences. Feed just
   * one resident sheet into the normal, interruptible stripe uploader. */
  startParkedNeighbor() {
    if (this.prediction) return;
    if (this.snapshotTextures.size >= this.snapshotTextures.capacity) this.parked.length = 0;
    const item = this.parked[0];
    if (!item) return;
    const { record, keys } = item, url = keys.url!;
    if (keys === this.keysFor(record) && !this.snapshotTextures.has(keys.image!) && !this.imageFailureCoolingDown(url)) {
      if (this.decodedImages.has(url)) {
        this.prediction = { record, keys, ready: true, row: 0, valid: () => true, parked: true };
      } else if (!this.pendingImages.has(url)) {
        if (!item.started) { this.prints.prepare(url); item.started = true; }
        if (this.prints.preparing(url)) return;
      }
    }
    this.parked.shift();
  }

  cancelParkedNeighbors() {
    this.parked.length = 0;
    if (this.prediction?.parked) this.endPrediction();
  }

  private endPrediction(complete = false) {
    const job = this.prediction;
    if (!job) return;
    this.prediction = undefined;
    if (!job.ready && job.keys.url)
      this.pendingImages.cancelPrediction(job.keys.url, this.waitingSlots.has(job.keys.url));
    const lease = job.lease;
    if (!lease) return;
    // A selection arriving mid-transfer must trigger a whole-image upload
    // before the first draw, never sample a partially replaced recycled map.
    lease.value.interruptedUpload = !complete;
    if (!complete) lease.value.texture.needsUpdate = true;
    lease.release();
  }

  /** Fast wheel input can select a print after only part of its prediction.
   * Finish the remaining rows now, inside the admitted frame and before the
   * first draw. Never publish a partially populated texture on failure. */
  private flushSelectedUpload(renderer: THREE.WebGLRenderer) {
    const upload = this.selectedUpload!;
    this.selectedUpload = undefined;
    const { cover, version, storage } = upload, { texture } = cover;
    if (!this.selected.visible || this.selected.parent?.visible === false ||
        this.selectedSnapshotLease?.value !== cover || this.selected.material.map !== texture ||
        texture.version !== version || !this.canCopyPrintRows(renderer, cover)) return;
    const resident = renderer.properties.get(texture) as ResidentPrint;
    if (resident.__version === version || (storage && (resident.__webglTexture !== storage ||
        resident.__version !== version - 1))) return;
    try {
      this.allocatePrint(renderer, texture);
      if (!resident.__webglTexture || resident.__version !== version ||
          (storage && resident.__webglTexture !== storage)) {
        texture.needsUpdate = true;
        return;
      }
      if (!this.copyPrintRows(renderer, cover, upload.row, COVER_PAINT_SIZE)) texture.needsUpdate = true;
    } catch {
      // initTexture may already have acknowledged the new version. Restore
      // the full-image upload on the first ordinary material bind this frame.
      texture.needsUpdate = true;
    }
  }

  private canCopyPrintRows(renderer: THREE.WebGLRenderer, { texture, canvas }: SnapshotCover) {
    if (!this.streamSelected || this.selectedStripe.image || !renderer.properties?.has(this.atlas) ||
        renderer.properties.has(this.selectedStripe) || !renderer.properties.get || !texture.source.dataReady ||
        canvas !== texture.image || canvas.width !== COVER_PAINT_SIZE || canvas.height !== COVER_PAINT_SIZE) return false;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    return gl.UNPACK_SKIP_ROWS !== undefined && !gl.isContextLost();
  }

  private copyPrintRows(renderer: THREE.WebGLRenderer, cover: SnapshotCover, first: number, end: number,
    job?: CoverPrediction) {
    // r183's DOM copy restores these only on success. A failed prediction must
    // not leave a skip offset on the next real selection or atlas upload.
    const gl = renderer.getContext() as WebGL2RenderingContext, version = cover.texture.version;
    const unpack = [gl.UNPACK_ROW_LENGTH, gl.UNPACK_IMAGE_HEIGHT, gl.UNPACK_SKIP_PIXELS,
      gl.UNPACK_SKIP_ROWS, gl.UNPACK_SKIP_IMAGES];
    const previous = unpack.map(key => gl.getParameter(key));
    try {
      this.selectedStripe.image = cover.canvas;
      for (let row = first; row < end; row += STRIPE) {
        this.uploadStripe(renderer, cover, row, this.selectedRegion);
        if (cover.texture.version !== version || (job && job !== this.prediction)) return false;
      }
      return true;
    } catch (error) {
      for (let i = 0; i < unpack.length; i++) gl.pixelStorei(unpack[i], previous[i]);
      throw error;
    } finally {
      this.selectedStripe.image = null;
    }
  }

  private allocatePrint(renderer: THREE.WebGLRenderer, texture: THREE.CanvasTexture) {
    // r183 computes the storage key and level count with generateMipmaps on.
    // Supplying the base level explicitly then suppresses generateMipmap on
    // empty or recycled pixels. dataReady=false uploads no level; the final
    // stripe still rebuilds the whole chain before it can be sampled.
    const { mipmaps, generateMipmaps, source } = texture;
    const ready = source.dataReady, manualBase = isNativePrint(renderer, texture);
    if (manualBase) texture.mipmaps = [texture.image];
    source.dataReady = false;
    try { renderer.initTexture(texture); }
    finally {
      source.dataReady = ready;
      if (manualBase) {
        texture.mipmaps = mipmaps;
        texture.generateMipmaps = generateMipmaps;
      }
    }
  }

  private uploadStripe(renderer: THREE.WebGLRenderer, { texture, canvas }: SnapshotCover, row: number, region: THREE.Box2 | null = null) {
    const end = row + STRIPE;
    this.stripePosition.y = texture.flipY ? COVER_PAINT_SIZE - end : row;
    let source: THREE.Texture;
    if (region) {
      // Chromium applies UNPACK_SKIP_ROWS in the flipped canvas coordinates.
      // The source and destination offsets must agree for both orientations.
      region.min.y = this.stripePosition.y;
      region.max.y = region.min.y + STRIPE;
      source = this.selectedStripe;
    } else {
      if (!this.stripe) {
        const piece = document.createElement("canvas");
        piece.width = COVER_PAINT_SIZE; piece.height = STRIPE;
        this.stripe = new THREE.CanvasTexture(piece);
        this.stripe.colorSpace = THREE.SRGBColorSpace;
        this.stripe.generateMipmaps = false;
      }
      const ctx = this.stripe.image.getContext("2d", { willReadFrequently: true })!;
      ctx.clearRect(0, 0, COVER_PAINT_SIZE, STRIPE);
      ctx.drawImage(canvas, 0, row, COVER_PAINT_SIZE, STRIPE, 0, 0, COVER_PAINT_SIZE, STRIPE);
      source = this.stripe;
    }
    // No draw can sample the partial chain. Keep the flag during allocation,
    // on a version change and for the last copy, which generates all levels.
    const resident = renderer.properties.get?.(texture) as ResidentPrint | undefined;
    const mipmaps = texture.generateMipmaps;
    if (end < COVER_PAINT_SIZE && resident?.__version === texture.version) texture.generateMipmaps = false;
    try { renderer.copyTextureToTexture(source, texture, region, this.stripePosition); }
    finally { texture.generateMipmaps = mipmaps; }
  }

  /** Two smaller DOM uploads per admitted frame keep the original four-frame
   * budget while avoiding the cost of a single 1 MiB transfer on Chromium. */
  advancePrediction(renderer: THREE.WebGLRenderer) {
    const job = this.prediction;
    if (!job?.ready) return;
    if (!job.valid() || job.keys !== this.keysFor(job.record) || renderer.getContext().isContextLost()) return this.endPrediction();
    try {
      if (!job.lease) {
        if (job.parked && this.snapshotTextures.size >= this.snapshotTextures.capacity) return this.endPrediction();
        job.lease = this.reserveCover(job.record, job.keys);
        if (!job.lease) return this.endPrediction();
        const texture = job.lease.value.texture;
        this.allocatePrint(renderer, texture);
        job.storage = (renderer.properties?.get?.(texture) as ResidentPrint | undefined)?.__webglTexture;
        job.version = texture.version;
        return;
      }
      const cover = job.lease.value;
      if (!renderer.properties.has(cover.texture)) return this.endPrediction();
      // Worker sheets are already complete and immutable. Use the same DOM
      // subregion as a real pick, without blitting each strip to a 2D canvas.
      if (job.storage && cover.decodedImage?.printed && cover.decodedImage.source === cover.canvas &&
          isNativePrint(renderer, cover.texture) && this.canCopyPrintRows(renderer, cover)) {
        const resident = renderer.properties.get(cover.texture) as ResidentPrint;
        if (resident.__webglTexture !== job.storage || resident.__version !== job.version ||
            cover.texture.version !== job.version) return this.endPrediction();
        const end = job.row + STRIPES_PER_FRAME * STRIPE;
        const completed = this.copyPrintRows(renderer, cover, job.row, end, job);
        if (this.prediction !== job) return;
        if (!completed) return this.endPrediction();
        job.row = end;
      } else for (let i = 0; i < STRIPES_PER_FRAME; i++) {
        this.uploadStripe(renderer, cover, job.row);
        if (this.prediction !== job) return;
        job.row += STRIPE;
      }
      if (job.row === COVER_PAINT_SIZE) this.endPrediction(true);
    } catch {
      // Speculation must not prevent presentation of the current record.
      if (this.prediction === job) this.endPrediction();
    }
  }

  clearPreparedSelections(): void {
    this.parked.length = 0;
    this.selectedUpload = undefined;
    this.endPrediction();
    this.prepareRoutePrints();
    this.pendingImages.discardUnboundTiles(url => this.waitingSlots.has(url) || this.selectedKeys.url === url);
    this.prints.clear();
    this.clearTileSources();
    this.cacheGeneration++;
    this.decodedImages.clear();
    this.failedImages.clear();
    this.snapshotTextures.clearUnused();
  }

  async select(record: ArchiveRecord | undefined) {
    if (this.disposed) return;
    this.parked.length = 0;
    const prediction = this.prediction;
    this.endPrediction();
    this.selectedRecord = record;
    const key = this.contentKey(record);
    const previousUrl = this.selectedKeys.url;
    this.selectedKeys = this.keysFor(record);
    const { url, fallback } = this.selectedKeys;
    if (previousUrl && previousUrl !== url && !this.selectedImageReady)
      this.pendingImages.releaseSelection(previousUrl, this.waitingSlots.has(previousUrl));
    if (this.selectedKey === key) {
      // A valid atlas tile can outlive a failed high-resolution decode. Keep
      // displaying that tile while an explicit selection retries the original.
      if (url && this.failedImages.has(url) && !this.imageFailureCoolingDown(url)) await this.loadImage(url);
      return;
    }
    this.selectedUpload = undefined;
    this.selectedSnapshotLease?.release();
    this.selectedSnapshotLease = undefined;
    const cachedEntry = this.snapshotTextures.get(key);
    const cachedLease = cachedEntry && this.snapshotTextures.retain(cachedEntry);
    if (cachedLease) {
      this.selectedSnapshotLease = cachedLease;
      // The first actual draw now owns the normal, full-canvas upload.
      cachedLease.value.interruptedUpload = false;
      this.syncSnapshotTexture(cachedLease.value.texture);
      this.showSelection(cachedLease);
      if (prediction?.lease?.entry === cachedLease.entry) this.queueSelectedUpload(cachedLease.value, prediction);
      this.selectedKey = cachedLease.entry.key;
      this.selectedImageReady = cachedLease.value.imageReady;
      const cachedImage = url ? this.cachedImage(url) : undefined;
      if (url && cachedImage && !cachedLease.value.decodedImage)
        this.updateSnapshotCover(cachedLease.entry, url, cachedImage);
      if (url && !cachedLease.value.decodedImage && !this.decodedImages.has(url) &&
        !this.imageFailureCoolingDown(url)) {
        const generation = this.generation;
        const image = await this.loadImage(url);
        if (image && !this.disposed && generation === this.generation)
          this.updateSnapshotCover(cachedLease.entry, url, image);
        else if (!image && !this.disposed && generation === this.generation && this.imageFailureCoolingDown(url))
          this.finishSnapshotFallback(cachedLease.entry, fallback);
      } else if (url && !cachedLease.value.imageReady && this.imageFailureCoolingDown(url)) {
        this.finishSnapshotFallback(cachedLease.entry, fallback);
      }
      return;
    }

    const generation = this.generation;
    const image = url ? this.cachedImage(url) : undefined;
    this.selectedImageReady = !url || !!image || (url ? this.imageFailureCoolingDown(url) : false);
    const lease = this.snapshotTextures.acquire(key, () => this.createSnapshotCover(image, this.selectedImageReady));
    const canvas = lease?.value.canvas ?? this.selectedCanvas;
    if (image || !this.copyCover(canvas, key)) paintCover(canvas, record, image);
    this.selectedKey = key;
    if (lease) {
      this.selectedSnapshotLease = lease;
      this.syncSnapshotTexture(lease.value.texture);
      lease.value.texture.needsUpdate = true;
      this.showSelection(lease);
      this.queueSelectedUpload(lease.value);
      this.selectedImageReady = lease.value.imageReady;
    } else {
      this.syncSnapshotTexture(this.selectedTexture);
      this.selected.material.map = this.selectedTexture;
      this.selectedTexture.needsUpdate = true;
    }

    if (!url || image) return;
    if (this.imageFailureCoolingDown(url)) {
      if (lease) this.finishSnapshotFallback(lease.entry, fallback);
      else {
        this.selectedKey = fallback;
        this.selectedImageReady = true;
      }
      return;
    }

    const loaded = await this.loadImage(url);
    if (!loaded || this.disposed || generation !== this.generation) {
      if (!loaded && !this.disposed && generation === this.generation &&
        this.selectedKey === key && this.imageFailureCoolingDown(url)) {
        if (lease) this.finishSnapshotFallback(lease.entry, fallback);
        else { this.selectedKey = fallback; this.selectedImageReady = true; }
      }
      return;
    }
    if (lease) this.updateSnapshotCover(lease.entry, url, loaded);
    else if (this.selectedKey === key && this.selected.material.map === this.selectedTexture) {
      paintCover(this.selectedCanvas, record, loaded);
      this.selectedTexture.needsUpdate = true;
      this.selectedKey = this.imageKey(url);
      this.selectedImageReady = true;
    }
  }

  snapshot(mesh: THREE.Mesh) {
    if (this.disposed) return;
    const record = this.selectedRecord;
    const { url, fallback } = this.selectedKeys;
    const lease = this.selectedSnapshotLease
      ? this.snapshotTextures.retain(this.selectedSnapshotLease.entry)
      : undefined;
    mesh.material = this.selected.material.clone();
    mesh.material.onBeforeCompile = this.selected.material.onBeforeCompile;
    mesh.material.customProgramCacheKey = this.selected.material.customProgramCacheKey;
    if (lease) {
      const texture = lease.value.texture;
      this.syncSnapshotTexture(texture);
      (mesh.material as THREE.MeshLambertMaterial).map = texture;
      mesh.userData.releaseCoverTexture = lease.release;
      mesh.userData.coverDisposed = false;
      if (url && !lease.value.imageReady) {
        const cached = this.cachedImage(url);
        if (cached) this.updateSnapshotCover(lease.entry, url, cached);
        else if (this.imageFailureCoolingDown(url)) this.finishSnapshotFallback(lease.entry, fallback);
        else {
          const generation = this.generation;
          void this.loadImage(url, "selected", true).then((image) => {
            if (!image || this.disposed || generation !== this.generation) return;
            this.updateSnapshotCover(lease.entry, url, image);
          });
        }
      }
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.width = this.selectedCanvas.width;
    canvas.height = this.selectedCanvas.height;
    const selectedImage = (this.selected.material as THREE.MeshLambertMaterial).map?.image;
    const source = selectedImage && typeof (selectedImage as HTMLCanvasElement).getContext === "function"
      ? selectedImage as HTMLCanvasElement : this.selectedCanvas;
    canvas.getContext("2d", { willReadFrequently: true })!.drawImage(source, 0, 0, canvas.width, canvas.height);
    const texture = new THREE.CanvasTexture(canvas);
    this.syncSnapshotTexture(texture);
    (mesh.material as THREE.MeshLambertMaterial).map = texture;
    delete mesh.userData.releaseCoverTexture;
    mesh.userData.coverDisposed = false;
    const cached = url && !this.selectedImageReady ? this.cachedImage(url) : undefined;
    if (cached) {
      paintCover(canvas, record, cached);
      texture.needsUpdate = true;
    } else if (url && !this.selectedImageReady && !this.imageFailureCoolingDown(url)) {
      const generation = this.generation;
      void this.loadImage(url, "selected", true).then((image) => {
        if (!image || mesh.userData.coverDisposed || this.disposed || generation !== this.generation) return;
        paintCover(canvas, record, image);
        texture.needsUpdate = true;
      });
    }
  }

  reset() {
    this.parked.length = 0;
    this.selectedUpload = undefined;
    this.matrixLookahead = undefined;
    this.endPrediction();
    this.prints.clear();
    this.generation++;
    this.setVisibility(false, false);
    this.syncSnapshotTexture(this.selectedTexture);
    this.selectedSnapshotLease?.release();
    this.selectedSnapshotLease = undefined;
    this.selected.material.map = this.selectedTexture;
    this.snapshotTextures.clear();
    this.spareSnapshot?.texture.dispose();
    this.spareSnapshot = undefined;
    this.slotKeys.fill(undefined);
    this.slotExtent = 0;
    this.waitingSlots.clear();
    this.waitingUrls.length = 0;
    this.contentTiles.clear();
    this.dirtySlots.clear();
    this.stagedCount = 0;
    this.selectedRecord = undefined;
    this.selectedKeys = this.emptyKeys;
    this.selectedKey = undefined;
    this.selectedImageReady = false;
    this.pendingImages.clear();
    this.decodedImages.clear();
    this.failedImages.clear();
  }
  dispose() {
    this.parked.length = 0;
    this.disposed = true;
    this.matrixLookahead = undefined;
    this.selectedUpload = undefined;
    this.endPrediction();
    this.prints.clear();
    this.stripe?.dispose();
    this.selectedStripe.dispose();
    this.setVisibility(false, false);
    this.selectedSnapshotLease?.release();
    this.selectedSnapshotLease = undefined;
    this.snapshotTextures.clear();
    this.spareSnapshot?.texture.dispose();
    this.spareSnapshot = undefined;
    this.contentTiles.clear();
    this.waitingSlots.clear();
    this.waitingUrls.length = 0;
    this.pendingImages.clear();
    this.decodedImages.clear();
    this.failedImages.clear();
    this.atlas.dispose();
    this.dirtySlots.clear();
    this.clearTileSources();
    this.scratchTile.dispose();
    this.selectedTexture.dispose();
    this.loadingTexture?.dispose();
    this.array.geometry.dispose();
    (this.array.material as THREE.Material).dispose();
    this.selected.geometry.dispose();
    this.selected.material.dispose();
    this.arrayInsert.geometry.dispose();
    this.arrayInsert.material.dispose();
    this.selectedInsert.geometry.dispose();
    this.selectedInsert.material.dispose();
  }
}
