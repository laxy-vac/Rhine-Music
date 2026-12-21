import * as THREE from "three";
import { getRenderResource, putRenderResource, registerRenderCacheClear } from "./render-resource-cache";

export const STATIC_TEXTURE_CACHE_PREFIX = `texture:static-v1:${import.meta.url}:`;
type TextureSet = Record<string, THREE.DataTexture>;
type TextureRecord = {
  version: 1;
  maps: Record<string, { data: Uint8Array; width: number; height: number; name: string;
    colorSpace: string; wrapS: THREE.Wrapping; wrapT: THREE.Wrapping;
    minFilter: THREE.MinificationTextureFilter; magFilter: THREE.MagnificationTextureFilter;
    anisotropy: number; generateMipmaps: boolean; flipY: boolean; premultiplyAlpha: boolean;
    repeat: number[]; offset: number[] }>;
};
const templates = new Map<string, TextureSet>();
registerRenderCacheClear(() => {
  for (const set of templates.values()) for (const texture of Object.values(set)) texture.dispose();
  templates.clear();
});

/** Only immutable recipe pixels are shared. Owners retain independent sampler objects. */
export function cachedStaticTextureSet<T extends TextureSet>(recipe: string, generate: () => T): T {
  const key = STATIC_TEXTURE_CACHE_PREFIX + recipe;
  let template = templates.get(key);
  if (!template) {
    const stored = getRenderResource<TextureRecord>(key);
    if (stored?.version === 1 && stored.maps && typeof stored.maps === "object" &&
      Object.keys(stored.maps).length > 0 && Object.values(stored.maps).every(map => map && map.data instanceof Uint8Array &&
      map.width > 0 && map.height > 0 && map.data.length === map.width * map.height * 4 &&
      Array.isArray(map.repeat) && map.repeat.length === 2 && Array.isArray(map.offset) && map.offset.length === 2)) {
      template = {};
      for (const [name, map] of Object.entries(stored.maps)) {
        const texture = new THREE.DataTexture(map.data, map.width, map.height, THREE.RGBAFormat);
        Object.assign(texture, { name: map.name, colorSpace: map.colorSpace, wrapS: map.wrapS, wrapT: map.wrapT,
          minFilter: map.minFilter, magFilter: map.magFilter, anisotropy: map.anisotropy,
          generateMipmaps: map.generateMipmaps, flipY: map.flipY, premultiplyAlpha: map.premultiplyAlpha });
        texture.repeat.fromArray(map.repeat); texture.offset.fromArray(map.offset); texture.needsUpdate = true;
        template[name] = texture;
      }
    } else {
      template = generate();
      const maps: TextureRecord["maps"] = {}; let bytes = 0;
      for (const [name, texture] of Object.entries(template)) {
        const image = texture.image;
        if (!(image.data instanceof Uint8Array)) throw new Error('Static recipe must supply RGBA8 pixels');
        bytes += image.data.byteLength;
        maps[name] = { data: image.data, width: image.width, height: image.height, name: texture.name,
          colorSpace: texture.colorSpace, wrapS: texture.wrapS, wrapT: texture.wrapT,
          minFilter: texture.minFilter, magFilter: texture.magFilter, anisotropy: texture.anisotropy,
          generateMipmaps: texture.generateMipmaps, flipY: texture.flipY, premultiplyAlpha: texture.premultiplyAlpha,
          repeat: texture.repeat.toArray(), offset: texture.offset.toArray() };
      }
      putRenderResource(key, "texture", { version: 1, maps } satisfies TextureRecord, bytes);
    }
    for (const [name, texture] of Object.entries(template)) texture.userData.renderRecipeKey = key + ":" + name;
    templates.set(key, template);
  }
  return Object.fromEntries(Object.entries(template).map(([name, texture]) => [name, texture.clone()])) as T;
}

type GpuEntry = { texture: THREE.Texture; bytes: number; touched: number };
type Registry = { entries: Map<string, GpuEntry> };
const gpuRegistries = new WeakMap<THREE.WebGLRenderer, Registry>();
const gpuRegistryRefs = new Set<WeakRef<Registry>>();
const GPU_BUDGET = 64 * 1024 * 1024;
let clock = 0;
function liveRegistries() {
  const live: Registry[] = [];
  for (const ref of gpuRegistryRefs) {
    const value = ref.deref();
    if (value) live.push(value); else gpuRegistryRefs.delete(ref);
  }
  return live;
}
registerRenderCacheClear(() => {
  for (const registry of liveRegistries()) {
    for (const entry of registry.entries.values()) entry.texture.dispose();
    registry.entries.clear();
  }
});

/** A cache-owned alias keeps immutable recipe storage alive inside this renderer. */
export function retainGeneratedTexture(renderer: THREE.WebGLRenderer, texture: THREE.Texture): void {
  const recipe = texture.userData.renderRecipeKey;
  if (typeof recipe !== "string" || renderer.getContext().isContextLost()) return;
  let registry = gpuRegistries.get(renderer);
  if (!registry) { registry = { entries: new Map() }; gpuRegistries.set(renderer, registry); gpuRegistryRefs.add(new WeakRef(registry)); }
  const key = JSON.stringify([recipe, texture.wrapS, texture.wrapT, texture.minFilter, texture.magFilter,
    texture.anisotropy, texture.format, texture.type, texture.colorSpace, texture.generateMipmaps,
    texture.flipY, texture.premultiplyAlpha, texture.unpackAlignment]);
  const existing = registry.entries.get(key);
  if (existing?.texture.source === texture.source) {
    existing.touched = ++clock; renderer.initTexture(existing.texture); return;
  }
  if (existing) { existing.texture.dispose(); registry.entries.delete(key); }
  const image = texture.image as { data?: { byteLength?: number } } | undefined;
  const bytes = Math.ceil((image?.data?.byteLength ?? 0) * (texture.generateMipmaps ? 4 / 3 : 1));
  if (!bytes || bytes > GPU_BUDGET) return;
  const pin = texture.clone();
  renderer.initTexture(pin);
  registry.entries.set(key, { texture: pin, bytes, touched: ++clock });
  for (;;) {
    const live = liveRegistries(); let total = 0, oldest: { registry: Registry; key: string; entry: GpuEntry } | undefined;
    for (const current of live) for (const [entryKey, entry] of current.entries) {
      total += entry.bytes;
      if (!oldest || entry.touched < oldest.entry.touched) oldest = { registry: current, key: entryKey, entry };
    }
    if (total <= GPU_BUDGET || !oldest) break;
    oldest.entry.texture.dispose(); oldest.registry.entries.delete(oldest.key);
  }
}

export function generatedGpuCacheStats() {
  const registries = liveRegistries(); let textures = 0, estimatedBytes = 0;
  for (const registry of registries) for (const entry of registry.entries.values()) { textures++; estimatedBytes += entry.bytes; }
  return { renderers: registries.length, textures, estimatedBytes, budget: GPU_BUDGET };
}
