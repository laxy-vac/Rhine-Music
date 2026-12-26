import { InstancedMesh } from "three";
import type { Light, Object3D, Scene, WebGLRenderer } from "three";
import { MusicInstanceDrawList } from "./music-instance-draw-list.ts";

type InstanceAttribute = InstancedMesh["instanceMatrix"];
type CopyEntry = {
  source: InstancedMesh;
  copy: InstancedMesh;
  logicalMatrix: InstanceAttribute;
  logicalColor: InstanceAttribute | null;
  logicalPrevious: InstanceAttribute | null;
  capacity: number;
};
type ShadowState = {
  source: InstancedMesh;
  parent: Object3D;
  wasVisible: boolean;
  copy: InstancedMesh;
  matrix: InstanceAttribute;
};

type InstancedMeshWithShadowExtras = InstancedMesh & {
  previousInstanceMatrix?: InstanceAttribute | null;
  morphTexture?: unknown;
};

function effectivelyVisible(object: Object3D): boolean {
  for (let current: Object3D | null = object; current; current = current.parent) {
    if (!current.visible) return false;
  }
  return true;
}

function placeAfter(parent: NonNullable<InstancedMesh["parent"]>, source: InstancedMesh, copy: InstancedMesh): void {
  parent.add(copy);
  const sourceIndex = parent.children.indexOf(source);
  const copyIndex = parent.children.indexOf(copy);
  if (sourceIndex < 0 || copyIndex < 0) return;
  parent.children.splice(copyIndex, 1);
  parent.children.splice(parent.children.indexOf(source) + 1, 0, copy);
}

/**
 * Renders shadow-casting instance pools from a separate compact buffer while
 * leaving the main-camera instances available to the composer's other passes.
 */
export class MusicInstanceShadows {
  private readonly entries = new Map<InstancedMesh, CopyEntry>();
  private drawList = new MusicInstanceDrawList();
  private rendering = false;

  render(
    renderer: WebGLRenderer,
    scene: Scene,
    originals: readonly InstancedMesh[],
    shadowSlots: readonly number[] | ((lights: readonly Light[]) => readonly number[]),
    render: () => void,
    keepResidentPrefix = false,
  ): void {
    if (this.rendering) {
      render();
      return;
    }

    const uniqueOriginals = [...new Set(originals)];
    this.prune(uniqueOriginals);
    const shadowMap = renderer.shadowMap;
    if (!shadowMap.enabled || (!shadowMap.autoUpdate && !shadowMap.needsUpdate)) {
      render();
      return;
    }

    const active: CopyEntry[] = [];
    for (const source of uniqueOriginals) {
      const sourceWithExtras = source as InstancedMeshWithShadowExtras;
      if (!source.castShadow || sourceWithExtras.morphTexture) continue;
      const isVisible = effectivelyVisible(source);
      if (!isVisible && !this.entries.has(source)) continue;
      const entry = this.ensureCopy(source);
      if (!entry) continue;
      this.syncCopy(entry);
      entry.copy.visible = isVisible;
      if (isVisible) active.push(entry);
    }
    if (active.length === 0) {
      render();
      return;
    }

    const allCopies = [...this.entries.values()]
      .filter((entry) => entry.source.castShadow && !(entry.source as InstancedMeshWithShadowExtras).morphTexture)
      .map((entry) => entry.copy);
    const originalShadowRender = shadowMap.render;
    const owner = this;
    this.rendering = true;

    const wrappedShadowRender = function (this: typeof shadowMap, lights: Parameters<typeof originalShadowRender>[0],
      shadowScene: Parameters<typeof originalShadowRender>[1], camera: Parameters<typeof originalShadowRender>[2]) {
      if (!shadowMap.enabled || (!shadowMap.autoUpdate && !shadowMap.needsUpdate) || lights.length === 0)
        return originalShadowRender.call(this, lights, shadowScene, camera);

      const eligible = active.filter((entry) => entry.source.castShadow && effectivelyVisible(entry.source));
      if (eligible.length === 0) return originalShadowRender.call(this, lights, shadowScene, camera);

      const states: ShadowState[] = [];
      try {
        for (const entry of eligible) {
          const source = entry.source;
          const copy = entry.copy;
          const parent = source.parent ?? shadowScene;
          states.push({ source, copy, parent, wasVisible: source.visible, matrix: copy.instanceMatrix });
          source.visible = false;
          copy.visible = true;
          // The camera may have packed and reordered every instance attribute.
          // Borrow the logical pools captured before that swap, never its list.
          copy.instanceMatrix = entry.logicalMatrix;
          copy.instanceColor = entry.logicalColor;
          (copy as InstancedMeshWithShadowExtras).previousInstanceMatrix = entry.logicalPrevious;
          copy.matrixWorld.copy(source.matrixWorld);
          copy.matrixWorldNeedsUpdate = false;
          placeAfter(parent, source, copy);
        }

        const slots = typeof shadowSlots === "function" ? shadowSlots(lights) : shadowSlots;
        return owner.drawList.render(allCopies, slots, () =>
          originalShadowRender.call(this, lights, shadowScene, camera), undefined, undefined, keepResidentPrefix);
      } finally {
        for (let index = states.length - 1; index >= 0; index -= 1) {
          const state = states[index];
          state.copy.instanceMatrix = state.matrix;
          // Shadow copies own only their constructor matrix. In particular,
          // disposing one must never free the live pool's GPU attributes.
          state.copy.instanceColor = null;
          (state.copy as InstancedMeshWithShadowExtras).previousInstanceMatrix = null;
          state.parent.remove(state.copy);
          state.source.visible = state.wasVisible;
        }
      }
    };

    try {
      shadowMap.render = wrappedShadowRender;
      render();
    } finally {
      shadowMap.render = originalShadowRender;
      this.rendering = false;
    }
  }

  dispose(): void {
    if (this.rendering) throw new Error("Cannot dispose instance shadows during rendering.");
    for (const entry of this.entries.values()) this.disposeCopy(entry.copy);
    this.entries.clear();
    this.drawList.dispose();
  }

  private ensureCopy(source: InstancedMesh): CopyEntry | null {
    const sourceWithExtras = source as InstancedMeshWithShadowExtras;
    if (sourceWithExtras.morphTexture) return null;
    let entry = this.entries.get(source);
    if (entry && entry.capacity !== source.instanceMatrix.count) {
      this.disposeCopy(entry.copy);
      this.entries.delete(source);
      this.resetDrawList();
      entry = undefined;
    }
    if (entry) return entry;

    const copy = new InstancedMesh(source.geometry, source.material, source.instanceMatrix.count);
    copy.name = `${source.name || "Instance"} [shadow]`;
    copy.matrixAutoUpdate = false;
    copy.matrixWorldAutoUpdate = false;
    copy.castShadow = true;
    copy.userData = { ...source.userData, musicInstanceShadowCopy: true };
    entry = {
      source,
      copy,
      logicalMatrix: source.instanceMatrix,
      logicalColor: source.instanceColor,
      logicalPrevious: sourceWithExtras.previousInstanceMatrix ?? null,
      capacity: source.instanceMatrix.count,
    };
    this.entries.set(source, entry);
    return entry;
  }

  private syncCopy(entry: CopyEntry): void {
    const { source, copy } = entry;

    copy.geometry = source.geometry;
    copy.material = source.material;
    copy.count = source.count;
    entry.logicalMatrix = source.instanceMatrix;
    entry.logicalColor = source.instanceColor;
    entry.logicalPrevious = (source as InstancedMeshWithShadowExtras).previousInstanceMatrix ?? null;

    copy.customDepthMaterial = source.customDepthMaterial;
    copy.customDistanceMaterial = source.customDistanceMaterial;
    copy.onBeforeShadow = source.onBeforeShadow;
    copy.onAfterShadow = source.onAfterShadow;
    copy.onBeforeRender = source.onBeforeRender;
    copy.onAfterRender = source.onAfterRender;
    copy.layers.mask = source.layers.mask;
    copy.matrix.copy(source.matrix);
    copy.matrixWorld.copy(source.matrixWorld);
    copy.matrixWorldNeedsUpdate = false;
    copy.renderOrder = source.renderOrder;
    copy.frustumCulled = source.frustumCulled;
    copy.receiveShadow = source.receiveShadow;
    copy.castShadow = true;
    copy.userData = { ...source.userData, musicInstanceShadowCopy: true };
    if (source.boundingBox) copy.boundingBox = source.boundingBox.clone();
    else copy.boundingBox = null;
    if (source.boundingSphere) copy.boundingSphere = source.boundingSphere.clone();
    else copy.boundingSphere = null;
  }

  private prune(originals: readonly InstancedMesh[]): void {
    const active = new Set(originals);
    let pruned = false;
    for (const [source, entry] of this.entries) {
      if (!active.has(source) || !source.castShadow || (source as InstancedMeshWithShadowExtras).morphTexture) {
        this.disposeCopy(entry.copy);
        this.entries.delete(source);
        pruned = true;
      }
    }
    if (pruned) this.resetDrawList();
  }

  private resetDrawList(): void {
    this.drawList.dispose();
    this.drawList = new MusicInstanceDrawList();
  }

  private disposeCopy(copy: InstancedMesh): void {
    copy.removeFromParent();
    copy.dispose();
  }
}
