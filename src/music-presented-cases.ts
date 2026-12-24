import { InstancedMesh, Matrix4, MeshBasicMaterial, PerspectiveCamera, Sphere, Vector3 } from "three";
import type { BufferGeometry, Raycaster, Vector2 } from "three";
import type { ArchiveCell } from "./archive-loop";

/** CPU-only picking pool. Simulation can wrap, reorder or select another row
 * between GPU submissions; the ray, pose and identity must be from one frame. */
export class MusicPresentedCases extends InstancedMesh {
  private readonly lens = new PerspectiveCamera();
  private readonly pose = new Matrix4();
  private readonly owners: ArchiveCell[] = [];
  private revision = -1;
  private originLane = 0;
  private originRow = 0;

  constructor(geometry: BufferGeometry, capacity: number) {
    super(geometry, new MeshBasicMaterial(), capacity + 1);
    this.count = 0;
    // Never cache a stale aggregate bound when the row pool moves.
    this.boundingSphere = new Sphere(new Vector3(), Infinity);
  }

  capture(camera: PerspectiveCamera, source: InstancedMesh, cells: readonly ArchiveCell[], slots: readonly number[],
    hero: Matrix4, selected: ArchiveCell, shelf: boolean, revision: number, origin: ArchiveCell) {
    this.lens.matrixWorld.copy(camera.matrixWorld);
    this.lens.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    this.revision = revision;
    this.originLane = origin.lane;
    this.originRow = origin.row;
    this.count = 0;
    for (const slot of slots) {
      const cell = cells[slot];
      if (!cell || (shelf && cell.lane !== selected.lane)) continue;
      source.getMatrixAt(slot, this.pose);
      this.addCase(cell, this.pose.premultiply(source.matrixWorld));
    }
    this.addCase(selected, hero);
  }

  private addCase(cell: ArchiveCell, pose: Matrix4) {
    const i = this.count++;
    this.setMatrixAt(i, pose);
    const owner = this.owners[i] ??= { lane: 0, row: 0 };
    owner.lane = cell.lane;
    owner.row = cell.row;
    owner.foobarEntryKey = cell.foobarEntryKey;
    owner.foobarTrackId = cell.foobarTrackId;
  }

  hit(ray: Raycaster, cursor: Vector2, revision: number, origin: ArchiveCell) {
    if (!this.count || this.revision !== revision) return;
    ray.setFromCamera(cursor, this.lens);
    const slot = ray.intersectObject(this, false)[0]?.instanceId;
    if (slot === undefined) return;
    const cell = this.owners[slot];
    return { ...cell, lane: cell.lane + this.originLane - origin.lane, row: cell.row + this.originRow - origin.row };
  }
}
