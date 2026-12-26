import { Matrix4, Mesh, MeshPhysicalMaterial, NormalBlending, LessEqualDepth, Object3D, Material } from "three";
import type { Frustum, Group, InstancedBufferAttribute, InstancedMesh, WebGLRenderer } from "three";
import { sameCaseOptics } from "./case-materials.ts";
import type { MusicArrayAppearance } from "./music-array-appearance";

const identity = new Matrix4();

function twoDefines(defines: object) {
  let count = 0;
  for (const key in defines) if (Object.hasOwn(defines, key) && ++count > 2) return false;
  return count === 2;
}

function solidPart(object: Mesh): object is Mesh<Mesh["geometry"], MeshPhysicalMaterial> {
  const m = object.material;
  return object.visible && object.userData.caseRhineOptics && object.children.length === 0 &&
    object.onBeforeRender === Object3D.prototype.onBeforeRender && object.onAfterRender === Object3D.prototype.onAfterRender &&
    m instanceof MeshPhysicalMaterial && m.visible && m.opacity === 1 && !m.transparent && m.colorWrite &&
    m.depthTest && m.depthWrite && m.depthFunc === LessEqualDepth && m.blending === NormalBlending &&
    !m.alphaTest && !m.alphaHash && !m.alphaToCoverage && !m.stencilWrite && !m.wireframe &&
    !m.polygonOffset && !m.displacementMap && !m.clippingPlanes?.length && !object.morphTargetInfluences &&
    m.onBeforeRender === Material.prototype.onBeforeRender && m.constructor === MeshPhysicalMaterial &&
    m.defines?.STANDARD === "" && m.defines.PHYSICAL === "" && twoDefines(m.defines);
}

// The native finish comes from the same source mesh. A separate material can
// still be changed in place; never substitute a differently tinted or lit part.
function sameFinish(a: MeshPhysicalMaterial, b: MeshPhysicalMaterial, appearance: MusicArrayAppearance) {
  const rows = appearance.matrixWrapper(a);
  return rows && sameCaseOptics(a, b, rows) &&
    a.side === b.side && a.flatShading === b.flatShading && a.vertexColors === b.vertexColors &&
    a.fog === b.fog && a.toneMapped === b.toneMapped && a.dithering === b.dithering &&
    a.premultipliedAlpha === b.premultipliedAlpha && a.precision === b.precision && a.allowOverride === b.allowOverride &&
    a.color.equals(b.color) && a.metalness === b.metalness &&
    a.roughness === b.roughness && a.transmission === b.transmission && a.thickness === b.thickness &&
    a.ior === b.ior && a.attenuationDistance === b.attenuationDistance && a.attenuationColor.equals(b.attenuationColor) &&
    a.emissive.equals(b.emissive) && a.emissiveIntensity === b.emissiveIntensity &&
    a.clearcoat === b.clearcoat && a.clearcoatRoughness === b.clearcoatRoughness &&
    a.specularIntensity === b.specularIntensity && a.specularColor.equals(b.specularColor) &&
    a.sheen === b.sheen && a.sheenColor.equals(b.sheenColor) && a.sheenRoughness === b.sheenRoughness &&
    a.iridescence === b.iridescence && a.iridescenceIOR === b.iridescenceIOR &&
    a.iridescenceThicknessRange[0] === b.iridescenceThicknessRange[0] &&
    a.iridescenceThicknessRange[1] === b.iridescenceThicknessRange[1] &&
    a.anisotropy === b.anisotropy && a.anisotropyRotation === b.anisotropyRotation && a.dispersion === b.dispersion &&
    a.envMapIntensity === b.envMapIntensity && a.envMapRotation.equals(b.envMapRotation) &&
    a.lightMapIntensity === b.lightMapIntensity && a.aoMapIntensity === b.aoMapIntensity &&
    a.bumpScale === b.bumpScale && a.normalMapType === b.normalMapType && a.normalScale.equals(b.normalScale) &&
    a.clearcoatNormalScale.equals(b.clearcoatNormalScale) &&
    a.map === b.map && a.normalMap === b.normalMap && a.envMap === b.envMap && a.alphaMap === b.alphaMap &&
    a.metalnessMap === b.metalnessMap && a.roughnessMap === b.roughnessMap && a.emissiveMap === b.emissiveMap &&
    a.lightMap === b.lightMap && a.aoMap === b.aoMap && a.bumpMap === b.bumpMap &&
    a.clearcoatMap === b.clearcoatMap && a.clearcoatNormalMap === b.clearcoatNormalMap &&
    a.clearcoatRoughnessMap === b.clearcoatRoughnessMap && a.transmissionMap === b.transmissionMap &&
    a.thicknessMap === b.thicknessMap && a.specularColorMap === b.specularColorMap &&
    a.specularIntensityMap === b.specularIntensityMap && a.anisotropyMap === b.anisotropyMap &&
    a.sheenColorMap === b.sheenColorMap && a.sheenRoughnessMap === b.sheenRoughnessMap &&
    a.iridescenceMap === b.iridescenceMap && a.iridescenceThicknessMap === b.iridescenceThicknessMap;
}

/** A frame-local extension of the camera's compact draws. Covers, paper, labels,
 * picking and the springs still belong to the individual returning groups. */
export class MusicReturnDraws {
  private readonly parts = new Map<InstancedMesh, Mesh[]>();
  private readonly appended: Mesh[] = [];

  constructor(shells: readonly InstancedMesh[], returns: readonly { group: Group }[], frustum: Frustum,
    appearance: MusicArrayAppearance) {
    const byGeometry = new Map<InstancedMesh["geometry"], InstancedMesh>();
    for (const mesh of shells) byGeometry.set(mesh.geometry, mesh);
    for (const { group } of returns) {
      if (!group.visible || group.renderOrder !== 0) continue;
      for (const part of group.children) {
        if (!(part instanceof Mesh) || !part.userData.casePart || !part.matrix.equals(identity)) continue;
        const mesh = byGeometry.get(part.geometry);
        if (!mesh || mesh.userData.hiResRail || !solidPart(mesh) || !solidPart(part) ||
            mesh.userData.surface !== part.userData.surface || mesh.receiveShadow !== part.receiveShadow ||
            mesh.renderOrder !== part.renderOrder || mesh.layers.mask !== part.layers.mask ||
            mesh.userData.casePart !== part.userData.casePart || !sameFinish(mesh.material, part.material, appearance) ||
            mesh.userData.caseAlbumPresent !== part.userData.caseAlbumPresent ||
            mesh.userData.caseAlbumDepthOffset !== part.userData.caseAlbumDepthOffset ||
            (part.frustumCulled && !frustum.intersectsObject(part))) continue;
        let parts = this.parts.get(mesh);
        if (!parts) this.parts.set(mesh, parts = []);
        parts.push(part);
      }
    }
  }

  has(mesh: InstancedMesh) { return this.parts.has(mesh); }

  /** Only called on private packed buffers, never on a logical or borrowed array. */
  append(mesh: InstancedMesh, start: number, matrix: InstancedBufferAttribute, color: InstancedBufferAttribute) {
    const parts = this.parts.get(mesh);
    if (!parts || matrix.itemSize !== 16 || color.itemSize !== 3 ||
        start + parts.length > Math.min(matrix.count, color.count)) return 0;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      part.matrixWorld.toArray(matrix.array, (start + i) * 16);
      color.setXYZ(start + i, 2, 1, 1); // fully visible, no rack tint or submersion
      this.appended.push(part);
    }
    return parts.length;
  }

  render(renderer: WebGLRenderer, draw: () => void) {
    const borrowed = this.appended;
    if (!borrowed.length) return draw();
    // The camera lists are collected before Three renders shadows. Restore
    // the original casters there, including parts that only cast when lifted.
    const shadows = renderer.shadowMap, render = shadows.render;
    const show = (visible: boolean) => { for (const part of borrowed) part.visible = visible; };
    show(false);
    shadows.render = function (lights, scene, camera) {
      show(true);
      try { return render.call(this, lights, scene, camera); }
      finally { show(false); }
    };
    try { draw(); }
    finally { shadows.render = render; show(true); }
  }
}
