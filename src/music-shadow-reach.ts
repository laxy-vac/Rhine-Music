import { BasicShadowMap, PCFShadowMap, PCFSoftShadowMap, Vector3 } from "three";
import type { Box3, DirectionalLightShadow, Frustum, ShadowMapType } from "three";

/** Reject an off-camera caster only if sweeping its box along the light ray
 * cannot reach the camera frustum. No assumptions about receiver geometry. */
export class MusicShadowReach {
  private readonly direction = new Vector3();
  private readonly speeds = new Float64Array(6);
  private margin = 0;
  private view?: Frustum;

  update(view: Frustum, shadow: DirectionalLightShadow, type: ShadowMapType) {
    this.view = undefined;
    const camera = shadow.camera;
    if ((type !== PCFShadowMap && type !== PCFSoftShadowMap && type !== BasicShadowMap) ||
        !camera.isOrthographicCamera || camera.view?.enabled || camera.parent ||
        camera.zoom <= 0 || camera.far <= camera.near) return;

    // PCF offsets are in shadow texels. Allow for filtering, rasterization,
    // receiver normal bias and the depth comparison bias, in world units.
    const size = Math.min(shadow.mapSize.x, shadow.mapSize.y);
    const span = Math.max(Math.abs(camera.right - camera.left), Math.abs(camera.top - camera.bottom));
    if (!(size > 0 && span > 0)) return;
    const texel = span / (camera.zoom * size);
    this.margin = Math.SQRT2 * (Math.abs(shadow.radius) + 2) * texel +
      Math.abs(shadow.normalBias) + Math.abs(shadow.bias) * (camera.far - camera.near) + .02;
    const ray = camera.getWorldDirection(this.direction);
    if (!Number.isFinite(this.margin) || !(ray.lengthSq() > 0)) return;
    for (let i = 0; i < 6; i++) this.speeds[i] = view.planes[i].normal.dot(ray);
    this.view = view;
  }

  canReach(box: Box3): boolean {
    if (!this.view) return true;
    const { min, max } = box;
    let enter = 0, exit = Infinity;
    for (let i = 0; i < 6; i++) {
      const plane = this.view.planes[i], n = plane.normal;
      // Each plane uses its most favourable corner: d + t * speed >= 0.
      // A common t is necessary, not sufficient; false positives are safe.
      const d = n.x * (n.x < 0 ? min.x : max.x) + n.y * (n.y < 0 ? min.y : max.y) +
        n.z * (n.z < 0 ? min.z : max.z) + plane.constant + this.margin;
      const speed = this.speeds[i];
      if (d < 0) {
        if (speed <= 0) return false;
        enter = Math.max(enter, -d / speed);
      } else if (speed < 0) exit = Math.min(exit, -d / speed);
      if (exit < enter) return false;
    }
    return true;
  }
}
