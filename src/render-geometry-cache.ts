import * as THREE from "three";
import { getRenderResource, getRenderCacheStats, putRenderResource } from "./render-resource-cache";

type GeometryRecord = {
  version: 2;
  json: ReturnType<THREE.BufferGeometry["toJSON"]>;
  drawRange: { start: number; count: number };
  bounds?: { min: number[]; max: number[] };
  attributes: Record<string, { name: string; usage: THREE.Usage; gpuType?: number }>;
};

function storageBytes(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "string") return value.length * 2;
  if (typeof value !== "object") return 8;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (Array.isArray(value) && (!value.length || typeof value[0] === "number")) return value.length * 8;
  return Object.values(value).reduce<number>((sum, child) => sum + storageBytes(child), 64);
}

function binaryGeometryJSON(geometry: THREE.BufferGeometry): ReturnType<THREE.BufferGeometry["toJSON"]> {
  const allAttributes = [...Object.values(geometry.attributes), ...Object.values(geometry.morphAttributes).flat()];
  // Keep Three's serializer for interleaved/instanced layouts. The common case
  // can supply the same loader schema directly without temporary number arrays.
  if (allAttributes.some(attribute => attribute instanceof THREE.InterleavedBufferAttribute ||
    (attribute as THREE.InstancedBufferAttribute).isInstancedBufferAttribute)) return geometry.toJSON();
  const pack = (attribute: THREE.BufferAttribute) => ({ itemSize: attribute.itemSize,
    type: attribute.array.constructor.name, array: attribute.array.slice(), normalized: attribute.normalized,
    name: attribute.name, usage: attribute.usage });
  const data: Record<string, unknown> = { attributes: Object.fromEntries(
    Object.entries(geometry.attributes).map(([name, attribute]) => [name, pack(attribute as THREE.BufferAttribute)])) };
  if (geometry.index) data.index = pack(geometry.index);
  if (geometry.groups.length) data.groups = geometry.groups.map(group => ({ ...group }));
  if (geometry.boundingSphere) data.boundingSphere = geometry.boundingSphere.toJSON();
  if (Object.keys(geometry.morphAttributes).length) {
    data.morphAttributes = Object.fromEntries(Object.entries(geometry.morphAttributes)
      .map(([name, attributes]) => [name, attributes?.map(attribute => pack(attribute as THREE.BufferAttribute))]));
    data.morphTargetsRelative = geometry.morphTargetsRelative;
  }
  return { metadata: { version: 4.7, type: "BufferGeometry", generator: "BufferGeometry.toJSON" },
    uuid: geometry.uuid, type: "BufferGeometry", name: geometry.name,
    userData: structuredClone(geometry.userData), data } as ReturnType<THREE.BufferGeometry["toJSON"]>;
}

/** Cache immutable pre-appearance geometry data; every owner gets fresh buffers. */
export function cachedRenderGeometry(key: string, generate: () => THREE.BufferGeometry, generation = getRenderCacheStats().generation): THREE.BufferGeometry {
  const cached = getRenderResource<GeometryRecord>(key);
  if (cached?.version === 2 && cached.json?.data) {
    try {
      const geometry = new THREE.BufferGeometryLoader().parse(cached.json);
      geometry.userData = structuredClone(geometry.userData);
      geometry.setDrawRange(cached.drawRange.start, cached.drawRange.count);
      if (cached.bounds) geometry.boundingBox = new THREE.Box3(
        new THREE.Vector3().fromArray(cached.bounds.min), new THREE.Vector3().fromArray(cached.bounds.max));
      for (const [name, metadata] of Object.entries(cached.attributes)) {
        const attribute = geometry.getAttribute(name);
        if (!attribute) continue;
        attribute.name = metadata.name;
        if (attribute instanceof THREE.InterleavedBufferAttribute) attribute.data.setUsage(metadata.usage);
        else {
          attribute.setUsage(metadata.usage);
          if (metadata.gpuType !== undefined) attribute.gpuType = metadata.gpuType as THREE.AttributeGPUType;
        }
      }
      return geometry;
    } catch { /* A stale or unsupported cache entry follows the original generator. */ }
  }

  const geometry = generate();
  // Half-float BufferAttribute identity is not represented by Three's JSON
  // loader. Keep its original path rather than changing vertex interpretation.
  if (Object.values(geometry.attributes).some(attribute => (attribute as { isFloat16BufferAttribute?: boolean }).isFloat16BufferAttribute)) return geometry;
  try {
    const json = binaryGeometryJSON(geometry);
    if (!json.data) return geometry;
    // Three's loader accepts typed arrays as well as JSON number arrays. Keep
    // the structured-clone payload binary to avoid expanding every float into
    // a JS number and converting it back on each combination revisit.
    const data = json.data as any;
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
      if (!(attribute instanceof THREE.InterleavedBufferAttribute) && !ArrayBuffer.isView(data.attributes[name].array))
        data.attributes[name].array = attribute.array.slice();
    }
    if (geometry.index && data.index && !ArrayBuffer.isView(data.index.array)) data.index.array = geometry.index.array.slice();
    for (const [name, attributes] of Object.entries(geometry.morphAttributes))
      attributes?.forEach((attribute, index) => {
        if (!(attribute instanceof THREE.InterleavedBufferAttribute) && !ArrayBuffer.isView(data.morphAttributes[name][index].array))
          data.morphAttributes[name][index].array = attribute.array.slice();
      });
    if (data.arrayBuffers) for (const key of Object.keys(data.arrayBuffers))
      data.arrayBuffers[key] = new Uint32Array(data.arrayBuffers[key]);
    if (json.userData) json.userData = structuredClone(json.userData);
    const attributes: GeometryRecord["attributes"] = {};
    for (const [name, attribute] of Object.entries(geometry.attributes)) attributes[name] = {
      name: attribute.name,
      usage: attribute instanceof THREE.InterleavedBufferAttribute ? attribute.data.usage : attribute.usage,
      gpuType: attribute instanceof THREE.InterleavedBufferAttribute ? undefined : attribute.gpuType,
    };
    const record: GeometryRecord = { version: 2, json, drawRange: { ...geometry.drawRange }, attributes,
      bounds: geometry.boundingBox ? { min: geometry.boundingBox.min.toArray(), max: geometry.boundingBox.max.toArray() } : undefined };
    if (generation === getRenderCacheStats().generation) putRenderResource(key, "geometry", record, storageBytes(record));
  } catch { /* Cache availability must never prevent rendering. */ }
  return geometry;
}
