import * as THREE from "three";
import { trackUnpackState } from "./render-unpack-state";

type PaperStaging = {
  canvas: HTMLCanvasElement;
  texture: THREE.CanvasTexture;
  context: CanvasRenderingContext2D;
  columns: number;
};

/** Batch changed paper tiles without changing atlas texels or layout. */
export class MusicPaperAtlasUploads {
  readonly sourceCanvas = document.createElement("canvas");
  private readonly sourceTexture: THREE.CanvasTexture;
  private readonly context: CanvasRenderingContext2D;
  private readonly dirty: Set<number>[];
  private readonly uploadedVersions: number[];
  private readonly destination = new THREE.Vector2();
  private readonly sourceRegion = new THREE.Box2(new THREE.Vector2(), new THREE.Vector2());
  private readonly staging = new Map<string, PaperStaging>();
  readonly stagingCanvases: HTMLCanvasElement[] = [];

  constructor(
    private readonly canvases: readonly HTMLCanvasElement[],
    private readonly textures: readonly THREE.CanvasTexture[],
    private readonly tileWidth: number,
    private readonly tileHeight: number,
  ) {
    this.sourceCanvas.width = this.sourceCanvas.height = 1;
    this.context = this.sourceCanvas.getContext("2d")!;
    this.sourceTexture = new THREE.CanvasTexture(this.sourceCanvas);
    this.sourceTexture.colorSpace = THREE.SRGBColorSpace;
    this.sourceTexture.flipY = true;
    this.sourceTexture.generateMipmaps = false;
    this.sourceTexture.minFilter = this.sourceTexture.magFilter = THREE.LinearFilter;
    this.dirty = textures.map(() => new Set<number>());
    this.uploadedVersions = textures.map(() => -1);
  }

  mark(page: number, localSlot: number): void {
    this.dirty[page].add(localSlot);
  }

  flush(renderer: THREE.WebGLRenderer): void {
    trackUnpackState(renderer);
    for (let page = 0; page < this.textures.length; page++) {
      const texture = this.textures[page], canvas = this.canvases[page], dirty = this.dirty[page];
      if (!dirty.size && this.uploadedVersions[page] === texture.version) continue;

      const partial = texture.type === THREE.UnsignedByteType && texture.format === THREE.RGBAFormat &&
        texture.colorSpace === THREE.SRGBColorSpace && texture.flipY && !texture.premultiplyAlpha &&
        !texture.generateMipmaps && (texture.minFilter === THREE.LinearFilter || texture.minFilter === THREE.NearestFilter) &&
        canvas.width % this.tileWidth === 0 && canvas.height % this.tileHeight === 0;
      // First upload, metadata refresh, sampler changes and unsupported formats
      // keep Three's original full upload path, including mipmap generation.
      if (this.uploadedVersions[page] !== texture.version || !partial) {
        if (dirty.size) texture.needsUpdate = true;
        renderer.initTexture(texture);
        this.uploadedVersions[page] = texture.version;
        dirty.clear();
        continue;
      }

      const slots = [...dirty].sort((a, b) => a - b), columns = canvas.width / this.tileWidth;
      if (renderer.getRenderTarget() === null) {
        this.flushPacked(renderer, texture, canvas, slots, columns);
        dirty.clear();
        continue;
      }
      // Preserve the original DOM copy path for offscreen callers: Three's
      // framebuffer copy unbinds READ/DRAW targets rather than restoring them.
      for (let i = 0; i < slots.length;) {
        const start = slots[i++]; let end = start;
        while (i < slots.length && slots[i] === end + 1 &&
          Math.floor(slots[i] / columns) === Math.floor(start / columns)) end = slots[i++];
        const x = start % columns * this.tileWidth, y = Math.floor(start / columns) * this.tileHeight;
        const width = (end - start + 1) * this.tileWidth;
        if (this.sourceCanvas.width !== width) this.sourceCanvas.width = width;
        if (this.sourceCanvas.height !== this.tileHeight) this.sourceCanvas.height = this.tileHeight;
        this.context.setTransform(1, 0, 0, 1, 0, 0);
        this.context.clearRect(0, 0, width, this.tileHeight);
        this.context.drawImage(canvas, x, y, width, this.tileHeight, 0, 0, width, this.tileHeight);
        renderer.copyTextureToTexture(this.sourceTexture, texture, null,
          this.destination.set(x, canvas.height - y - this.tileHeight));
      }
      dirty.clear();
    }
  }

  private getStaging(count: number, pageColumns: number): PaperStaging {
    let capacity = 1;
    while (capacity < count) capacity *= 2;
    const columns = Math.min(16, pageColumns, capacity), key = `${columns}:${capacity}`;
    let value = this.staging.get(key);
    if (value) return value;
    const canvas = document.createElement("canvas");
    canvas.width = columns * this.tileWidth;
    canvas.height = Math.ceil(capacity / columns) * this.tileHeight;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.flipY = true;
    texture.generateMipmaps = false;
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    value = { canvas, texture, context: canvas.getContext("2d")!, columns };
    this.staging.set(key, value);
    this.stagingCanvases.push(canvas);
    return value;
  }

  private flushPacked(renderer: THREE.WebGLRenderer, destination: THREE.CanvasTexture,
    page: HTMLCanvasElement, slots: readonly number[], pageColumns: number): void {
    // At most 64 tiles per reusable bucket; power-of-two capacity bounds spare
    // pixels without uploading the gaps between scattered destination rows.
    for (let start = 0; start < slots.length; start += 64) {
      const count = Math.min(64, slots.length - start), source = this.getStaging(count, pageColumns);
      const { canvas, context, texture, columns } = source;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
      for (let index = 0; index < count; index++) {
        const slot = slots[start + index];
        context.drawImage(page, slot % pageColumns * this.tileWidth, Math.floor(slot / pageColumns) * this.tileHeight,
          this.tileWidth, this.tileHeight, index % columns * this.tileWidth,
          Math.floor(index / columns) * this.tileHeight, this.tileWidth, this.tileHeight);
      }
      // One DOM-source transfer, followed by byte-preserving copies between
      // matching sRGB textures. Residency alone does not refresh Canvas pixels.
      texture.needsUpdate = true;
      renderer.initTexture(texture);
      for (let index = 0; index < count;) {
        const slot = slots[start + index], sourceColumn = index % columns, destinationColumn = slot % pageColumns;
        let run = 1;
        while (index + run < count && slots[start + index + run] === slot + run &&
          sourceColumn + run < columns && destinationColumn + run < pageColumns) run++;
        const sourceY = canvas.height - (Math.floor(index / columns) + 1) * this.tileHeight;
        this.sourceRegion.min.set(sourceColumn * this.tileWidth, sourceY);
        this.sourceRegion.max.set((sourceColumn + run) * this.tileWidth, sourceY + this.tileHeight);
        this.destination.set(destinationColumn * this.tileWidth,
          page.height - (Math.floor(slot / pageColumns) + 1) * this.tileHeight);
        renderer.copyTextureToTexture(texture, destination, this.sourceRegion, this.destination);
        index += run;
      }
    }
  }

  dispose(): void {
    for (const dirty of this.dirty) dirty.clear();
    this.sourceTexture.dispose();
    for (const { canvas, texture } of this.staging.values()) {
      texture.dispose();
      canvas.width = canvas.height = 1;
    }
    this.staging.clear();
    this.stagingCanvases.length = 0;
  }
}
