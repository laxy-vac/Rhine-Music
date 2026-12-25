import * as THREE from "three";
import type { ArchiveCell } from "./archive-loop";
import { deploymentStep as ease } from "./music-shelf-deployment.ts";
import { musicGeometryPose, MUSIC_MATRIX_GROUND, type GeometryPose, type CanonicalSlot, type LayoutSample } from "./music-layout-transition.ts";
import { MusicLayoutPath, flightTrack, RELEASED, CLEAR, PARKED_HEIGHT, type FlightTrack } from "./music-layout-path.ts";
import { musicLayoutAddresses } from "./music-layout-addresses.ts";
import { musicLayoutRiseSchedule, type MusicLayoutRise } from "./music-layout-rise.ts";
import { MUSIC_ARRAY_VIEW, MUSIC_SHELF_VIEW } from "./music-display-layout.ts";
import type { MusicSceneResourceUpdate } from "./music-scene-resources";

type MotionCell = ArchiveCell & { motionId?: string };
type Source = GeometryPose & { actual: GeometryPose; id: string; cell: ArchiveCell; alpha: number; tint: number };
type Item = { id: string; cell: MotionCell; arrayCell: ArchiveCell; source?: Source; target?: ArchiveCell; targetPose?: GeometryPose;
  resident: boolean; selected: boolean; rise?: MusicLayoutRise; targetAppearance?: { alpha: number; tint: number }; track?: FlightTrack };
type CameraEnd = { camera: THREE.PerspectiveCamera; direction: THREE.Vector3; ndc: THREE.Vector3;
  yaw: number; distance: number; depth: number; tan: number };
type CameraFrame = { camera: THREE.PerspectiveCamera; aim: THREE.Vector3; focus: THREE.Vector3; asinArgument: number };
const same = (a: ArchiveCell, b: ArchiveCell) => a.lane === b.lane && a.row === b.row;
const clonePose = (p: GeometryPose): GeometryPose => ({ position: p.position.clone(), rotation: p.rotation.clone(), scale: p.scale.clone() });
const upAxis = new THREE.Vector3(0, 1, 0);
const ARRAY_RAIL_TOP = MUSIC_SHELF_VIEW.floorDrop + .18; // folded backstop, music-shelf-rail
const parked: GeometryPose = { position: new THREE.Vector3(0, PARKED_HEIGHT, 0),
  rotation: new THREE.Quaternion(), scale: new THREE.Vector3(1, 1, 1) };

/** One camera-led path: ARRAY is always q=0, MATRIX is always q=1. */
export class MusicLayoutTransition {
  readonly duration = 2.8;
  active = false;
  private q = 0;
  private qVelocity = 0;
  private desiredEnd: 0 | 1 = 1;
  private elapsed = 0;
  private alignmentDuration = 0;
  private source: Source[] = [];
  private sourceSelected?: GeometryPose;
  private sourceSelectedActual?: GeometryPose;
  private selectedTarget?: GeometryPose;
  private sourceCell: ArchiveCell = { lane: 0, row: 0 };
  private targetCell: ArchiveCell = { lane: 0, row: 0 };
  private fromShelf = false;
  private sourceRow = 1;
  private targetRow = .62;
  private plan?: MotionCell[];
  private items = new Map<string, Item>();
  private arraySelection: ArchiveCell = { lane: 0, row: 12 };
  private pendingTargets = 0;
  private lastTargetEnd = 0;
  private path?: MusicLayoutPath;
  private pathReady = false;
  private readonly pivot = new THREE.Vector3();
  private readonly orbit = new THREE.Quaternion();
  private readonly pose = clonePose(parked);
  private readonly offset = new THREE.Vector3();
  private readonly rackMatrix = new THREE.Matrix4();
  private readonly rackPoint = new THREE.Vector3();
  private readonly rackSlide = new THREE.Vector3();
  private readonly rackRotation = new THREE.Matrix4();
  private readonly rackOrigin = new THREE.Matrix4();
  private readonly rackShift = new Map<number, number>();
  private alignedRack?: MusicSceneResourceUpdate;
  private release = 0;
  private settle = 0;
  private alignment = 0;
  private amount = 0;
  private catalog: ReadonlyMap<string, CanonicalSlot> = new Map();
  private addresses?: ReturnType<typeof musicLayoutAddresses>;
  private focusRise: MusicLayoutRise = { start: .18, end: .62, edgeDistance: 0, alongDistance: 0 };
  private epoch = 0;
  private sourceCamera = new THREE.PerspectiveCamera();
  private sourceAim = new THREE.Vector3();
  private sourceView?: CameraEnd;
  private targetCamera?: CameraEnd;
  private readonly destination = new THREE.PerspectiveCamera();
  private readonly view: CameraFrame = { camera: new THREE.PerspectiveCamera(), aim: new THREE.Vector3(),
    focus: new THREE.Vector3(), asinArgument: 0 };
  private readonly alignedNdc = new THREE.Vector3();
  private readonly projection = new THREE.Vector3();
  private readonly outward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private caseCenter = new THREE.Vector3(0, 1.85, 0);
  private bounds = new THREE.Box3(new THREE.Vector3(-2.225, .175, -.07), new THREE.Vector3(2.225, 3.525, .07));
  private cameraCache?: CameraFrame;
  private rackFrame?: { matrix: THREE.Matrix4; visible: boolean; outside: boolean; translation: number[]; projected: number[] };

  get bound() { return !!this.plan; }
  get cameraProgress() { return this.q; }
  get settled() { return this.elapsed >= this.alignmentDuration && Math.abs(this.q - this.desiredEnd) < 1e-8 && Math.abs(this.qVelocity) < 1e-8; }
  get progress() { return this.active ? this.desiredEnd === 1 ? this.q : 1 - this.q : 1; }
  get heading() { return THREE.MathUtils.degToRad(10) * Math.sin(Math.PI * ease(this.q)); }
  get rowSpacing() { return THREE.MathUtils.lerp(this.fromShelf ? this.sourceRow : this.targetRow, this.fromShelf ? this.targetRow : this.sourceRow, ease(this.q)); }
  get floorAmount() { return 1 - ease(this.q, .65, .95); }
  get groundY() { return THREE.MathUtils.lerp(MUSIC_MATRIX_GROUND,
    MUSIC_ARRAY_VIEW.floorY + this.bounds.min.y - MUSIC_SHELF_VIEW.floorDrop, this.floorAmount); }
  get extraRise() { return ease(this.q, .18, .96); }
  get rackDeployment() { return this.active ? 1 : Number(this.q === 0); }
  get titleAmount() { return 1 - ease(this.q, .15, .7); }
  private get blend() { return this.fromShelf ? ease(this.q) : 1 - ease(this.q); }
  private get residual() { return this.alignmentDuration ? 1 - ease(this.elapsed, 0, this.alignmentDuration) : 0; }
  private riseFor(item?: Item) {
    const schedule = item?.rise ?? this.focusRise;
    const amount = ease(this.q, schedule.start, schedule.end);
    return { ...schedule, amount, lift: .22 * Math.sin(Math.PI * amount) ** 2 };
  }
  get frame() { return { phase: this.residual > 0 ? "align" : this.progress < .3 ? "depart" : this.progress < .7 ? "orbit" : "arrive",
    q: this.q, qVelocity: this.qVelocity, desiredEnd: this.desiredEnd, heading: this.heading,
    rowSpacing: this.rowSpacing, rackDeployment: this.rackDeployment, geometric: true, path: "camera-orbit", routing: "ordered-rails",
    interactionSettling: this.residual > 0,
    alignmentDuration: this.alignmentDuration, alignmentElapsed: Math.min(this.elapsed, this.alignmentDuration),
    prepared: this.targetsReady && !!this.targetCamera,
    matched: [...this.items.values()].filter(item => item.source && item.target).length,
    retiring: [...this.items.values()].filter(item => item.source && !item.target).length,
    arriving: [...this.items.values()].filter(item => !item.source && item.target).length,
    coreCases: [...this.items.values()].filter(item => item.resident).length,
    residentCases: [...this.items.values()].filter(item => item.resident).length,
    groundY: this.groundY, extraRise: this.extraRise, riseOrigin: { ...this.arraySelection },
    riseMode: "edge-wave", focusRise: this.riseFor(),
    rowOffsets: this.addresses ? Object.fromEntries(this.addresses.rowOffsets) : {},
    rackFlight: this.rackFrame ? { visible: this.rackFrame.visible, outside: this.rackFrame.outside,
      translation: this.rackFrame.translation, projected: this.rackFrame.projected } : null,
    cameraAsinArgument: this.cameraCache?.asinArgument ?? null,
  }; }

  begin(samples: LayoutSample[], selected: ArchiveCell, matrix: THREE.Matrix4, camera: THREE.PerspectiveCamera,
    aim: THREE.Vector3, spacing: { column: number; row: number }, toShelf: boolean, width: number,
    _baseY: number, _rackDeployment: number, catalog: ReadonlyMap<string, CanonicalSlot> = new Map(), center = new THREE.Vector3(0, 1.85, 0),
    restSelected?: THREE.Matrix4, bounds?: { min: readonly number[]; max: readonly number[] }) {
    this.fromShelf = !toShelf;
    this.q = this.fromShelf ? 0 : 1; this.desiredEnd = toShelf ? 0 : 1; this.qVelocity = this.elapsed = 0;
    this.sourceCell = { ...selected }; this.sourceRow = Math.abs(spacing.row);
    this.sourceSelected = musicGeometryPose(restSelected ?? matrix); this.sourceSelectedActual = musicGeometryPose(matrix);
    this.caseCenter.copy(center); this.catalog = catalog; this.addresses = undefined; this.epoch++;
    this.bounds = bounds ? new THREE.Box3(new THREE.Vector3().fromArray(bounds.min), new THREE.Vector3().fromArray(bounds.max))
      : new THREE.Box3(new THREE.Vector3(-width / 2, center.y - 1.675, center.z - .07), new THREE.Vector3(width / 2, center.y + 1.675, center.z + .07));
    this.source = [];
    let index = 0;
    for (const sample of samples) {
      const cell = sample.cell as MotionCell;
      if (!cell.foobarEntryKey) continue;
      // IDs are indexed before visibility filtering, including empty rows.
      const ordinal = index++;
      if (!(sample.alpha > .001)) continue;
      const actual = musicGeometryPose(sample.matrix);
      if (!(actual.scale.x * actual.scale.y * actual.scale.z > 1e-9)) continue;
      const rest = sample.restMatrix ? musicGeometryPose(sample.restMatrix) : actual;
      this.source.push({ position: rest.position, rotation: rest.rotation, scale: rest.scale, actual,
        id: cell.motionId ?? `${this.epoch}:${cell.foobarEntryKey}:${cell.lane}:${cell.row}:${ordinal}`,
        cell: { ...cell }, alpha: sample.alpha, tint: sample.tint });
    }
    const displaced = (rest: GeometryPose, actual: GeometryPose) => rest.position.distanceToSquared(actual.position) > 1e-8 || rest.rotation.angleTo(actual.rotation) > 1e-4;
    // Finish a pre-existing hover/selection gesture before starting the shared
    // path. Once q moves, every pose is solely a function of q in both directions.
    this.alignmentDuration = displaced(this.sourceSelected, this.sourceSelectedActual) || this.source.some(item => displaced(item, item.actual)) ? .18 : 0;
    this.rackShift.clear(); this.alignedRack = undefined;
    if (this.fromShelf && this.alignmentDuration) for (const item of this.source) {
      const dz = item.position.z - item.actual.position.z;
      if (Math.abs(dz) > 1e-4) this.rackShift.set(item.cell.lane, dz);
    }
    this.sourceCamera.copy(camera, false); this.sourceCamera.updateMatrixWorld(); this.sourceAim.copy(aim);
    this.view.camera.copy(camera, false); this.sourceView = undefined;
    this.plan = undefined; this.items.clear(); this.selectedTarget = undefined; this.path = undefined;
    this.pendingTargets = this.lastTargetEnd = 0;
    this.targetCamera = undefined; this.rackFrame = undefined;
    this.active = true; this.invalidate();
  }
  private invalidate() { this.cameraCache = undefined; this.pathReady = false; }
  retarget(toShelf: boolean) {
    if (!this.active) return false;
    this.desiredEnd = toShelf ? 0 : 1;
    // Two clicks before the first RAF must not bind A's cells as B's target.
    if (!this.plan && this.q === this.desiredEnd) this.alignmentDuration = 0;
    return true;
  }
  advance(dt: number) {
    if (!this.active) return;
    this.elapsed += Math.max(0, dt);
    const accelerationLimit = 2.2, speedLimit = .44, omega = 14;
    const flightTime = Math.min(Math.max(0, dt), Math.max(0, this.elapsed - this.alignmentDuration));
    for (let remaining = Math.min(.5, flightTime); remaining > 0;) {
      const step = Math.min(1 / 180, remaining); remaining -= step;
      let acceleration = THREE.MathUtils.clamp(omega * omega * (this.desiredEnd - this.q) - 2 * omega * this.qVelocity, -accelerationLimit, accelerationLimit);
      const room = this.qVelocity > 0 ? 1 - this.q : this.q;
      if (Math.abs(this.qVelocity) > 1e-6 && this.qVelocity ** 2 / (2 * accelerationLimit) + Math.abs(this.qVelocity) * step > .72 * room)
        acceleration = -Math.sign(this.qVelocity) * accelerationLimit;
      const velocity = THREE.MathUtils.clamp(this.qVelocity + acceleration * step, -speedLimit, speedLimit);
      this.q += (this.qVelocity + velocity) * .5 * step; this.qVelocity = velocity;
      if (Math.abs(this.q - this.desiredEnd) < 1e-5 && Math.abs(this.qVelocity) < 1e-4) { this.q = this.desiredEnd; this.qVelocity = 0; break; }
    }
    this.invalidate();
  }
  clear() {
    this.active = false; this.q = this.desiredEnd; this.qVelocity = 0;
    this.plan = undefined; this.source = []; this.items.clear(); this.cameraCache = undefined; this.addresses = undefined;
    this.catalog = new Map();
    this.path = undefined; this.pendingTargets = this.lastTargetEnd = 0; this.rackShift.clear(); this.alignedRack = undefined;
  }

  bindCells(target: ArchiveCell[], selected: ArchiveCell, rowSpacing: number, present: (cell: ArchiveCell) => boolean,
    catalog: ReadonlyMap<string, CanonicalSlot> = new Map()) {
    if (this.plan) return this.plan;
    this.targetCell = { ...selected }; this.targetRow = Math.abs(rowSpacing);
    // Match by real entry identity: several finite ARRAY continuation shelves
    // become one MATRIX category lane. Visible row copies keep separate cells.
    const arrayOrigin = this.fromShelf ? this.sourceCell : selected;
    const matrixOrigin = this.fromShelf ? selected : this.sourceCell;
    const matrixCells = this.fromShelf ? target : this.source.map(source => source.cell);
    const sourceCatalog = this.catalog.size ? this.catalog : catalog;
    const targetCatalog = catalog.size ? catalog : this.catalog;
    this.addresses = musicLayoutAddresses(this.fromShelf ? sourceCatalog : targetCatalog,
      arrayOrigin, matrixOrigin, matrixCells, this.fromShelf ? targetCatalog : sourceCatalog);
    this.arraySelection = { ...arrayOrigin };
    const key = (cell: ArchiveCell) => `${cell.lane}:${cell.row}:${cell.foobarEntryKey}`;
    const paired = new Map<string, Item>();
    for (const source of this.source) {
      // The source is already a snapshot. Only unmatched ARRAY records need
      // a synthetic MATRIX destination; resolve those once after pairing.
      const address = this.fromShelf ? source.cell : this.addresses.toArray(source.cell);
      const item: Item = { id: source.id, cell: address, arrayCell: address,
        source, resident: this.fromShelf, selected: same(source.cell, this.sourceCell) && source.cell.foobarEntryKey === this.sourceCell.foobarEntryKey };
      paired.set(key(address), item);
    }
    for (const cell of target) if (cell.foobarEntryKey && present(cell)) {
      const owner = { ...cell };
      const address = this.fromShelf ? this.addresses.toArray(cell) : owner, addressKey = key(address);
      let item = paired.get(addressKey);
      if (!item) {
        const id = `${this.epoch}:incoming:${addressKey}`;
        item = { id, cell: owner, arrayCell: address, resident: !this.fromShelf,
          selected: same(cell, selected) && cell.foobarEntryKey === selected.foobarEntryKey };
        paired.set(addressKey, item);
      }
      item.target = owner;
      item.resident ||= !this.fromShelf;
    }
    const kept = [...paired.values()].sort((a, b) => Number(b.selected) - Number(a.selected) ||
      Number(b.resident) - Number(a.resident) || a.arrayCell.lane - b.arrayCell.lane || a.arrayCell.row - b.arrayCell.row);
    const residents: ArchiveCell[] = [];
    for (const item of kept) if (item.resident) residents.push(item.arrayCell);
    const schedule = musicLayoutRiseSchedule(residents, this.arraySelection);
    this.focusRise = schedule(this.arraySelection);
    const plan: MotionCell[] = [];
    for (const item of kept) {
      if (item.target) {
        item.cell = { ...item.target, motionId: item.id };
        this.pendingTargets++;
        this.lastTargetEnd = plan.length + 1;
      } else {
        // Both branches use a fresh address, never the captured owner cell.
        item.cell = this.fromShelf ? this.addresses.toMatrix(item.arrayCell) : item.arrayCell;
        item.cell.motionId = item.id;
      }
      item.rise = schedule(item.arrayCell); this.items.set(item.id, item);
      plan.push(item.cell);
    }
    while (plan.length < target.length) plan.push({ lane: -10000, row: -10000 });
    return this.plan = plan;
  }
  private item(cell: ArchiveCell) { return this.items.get((cell as MotionCell).motionId ?? ""); }
  occurrenceId(cell: ArchiveCell) { return (cell as MotionCell).motionId; }
  routeFor(cell: ArchiveCell) {
    const item = this.item(cell);
    return item ? { segment: item.arrayCell.lane, core: item.resident, resident: item.resident,
      arrayCell: { lane: item.arrayCell.lane, row: item.arrayCell.row },
      hasArray: item.resident, hasMatrix: this.fromShelf ? !!item.target : !!item.source,
      rise: this.riseFor(item) } : undefined;
  }
  isSelected(cell: ArchiveCell) { return this.item(cell)?.selected ?? false; }
  isExtra(cell: ArchiveCell) { const item = this.item(cell); return !!item && !item.resident; }
  matrixCellForArray(cell: ArchiveCell) { return this.addresses?.toMatrix(cell); }
  get endpointSelection(): ArchiveCell | undefined { return this.settled ? { ...(this.desiredEnd === (this.fromShelf ? 0 : 1) ? this.sourceCell : this.targetCell) } : undefined; }
  endpointCell(cell: ArchiveCell): ArchiveCell | undefined {
    if (!this.settled) return undefined;
    const item = this.item(cell), owner = this.desiredEnd === (this.fromShelf ? 0 : 1) ? item?.source?.cell : item?.target;
    return owner ? { ...owner } : undefined;
  }
  appearance(cell: ArchiveCell, target: { alpha: number; tint: number }) {
    const item = this.item(cell);
    if (!item) return target;
    // Repeated occurrences enter on the outer rails with their full finish.
    if (!item.resident) return { alpha: 1, tint: 0 };
    if (item.target && !item.targetAppearance) item.targetAppearance = { ...target };
    const source = item.source ?? item.targetAppearance ?? target;
    const destination = item.targetAppearance ?? source;
    return { alpha: THREE.MathUtils.lerp(source.alpha, destination.alpha, this.blend),
      tint: THREE.MathUtils.lerp(source.tint, destination.tint, this.blend) };
  }
  /** Exclusive upper bound for primeTarget only. A reverse flight keeps the
   * same plan; holes before this limit are valid. Never truncate drawing. */
  get targetLimit() { return this.lastTargetEnd; }
  get targetsReady() { return !!this.selectedTarget && this.pendingTargets === 0; }
  primeTarget(cell: ArchiveCell, matrix: THREE.Matrix4, selected = false) {
    if (selected) this.selectedTarget ??= musicGeometryPose(matrix);
    const item = this.item(cell);
    if (item?.target && !item.targetPose) { item.targetPose = musicGeometryPose(matrix); this.pendingTargets--; }
  }
  private get arrayAnchor() { return this.fromShelf ? this.sourceSelected! : this.selectedTarget!; }
  private get matrixAnchor() { return this.fromShelf ? this.selectedTarget! : this.sourceSelected!; }
  private preparePath() {
    if (this.pathReady) return;
    const a = this.arrayAnchor.position, m = this.matrixAnchor.position;
    if (!this.path) {
      const tracks: FlightTrack[] = [];
      for (const item of this.items.values()) {
        const matrixCell = this.fromShelf ? item.cell : item.source?.cell ?? this.addresses!.toMatrix(item.arrayCell);
        item.track = flightTrack(item.arrayCell, matrixCell,
          item.selected ? this.arrayAnchor : this.fromShelf ? item.source : item.targetPose,
          item.selected ? this.matrixAnchor : this.fromShelf ? item.targetPose : item.source,
          this.fromShelf && item.source ? item.source.actual.position.z - item.source.position.z : 0);
        tracks.push(item.track);
      }
      this.path = new MusicLayoutPath(tracks, a, m, this.fromShelf ? this.targetCell : this.sourceCell, this.bounds);
      const pan = this.offset.subVectors(this.sourceSelectedActual!.position, this.sourceSelected!.position);
      this.path.setCamera(this.fromShelf, this.sourceCamera, pan.x, pan.z);
    }
    this.amount = ease(this.q);
    this.alignment = this.residual;
    this.release = ease(this.q, 0, RELEASED);
    this.settle = 1 - ease(this.q, CLEAR, .985);
    this.pivot.lerpVectors(a, m, this.amount);
    this.orbit.setFromAxisAngle(upAxis, this.heading);
    this.path.sample(this.q);
    this.pathReady = true;
  }
  // One shared scratch pose. The caller consumes it immediately (compose or
  // focusPoint); no per-case vectors, quaternions or sorted candidate lists.
  private baseline(item?: Item, selected = false): GeometryPose {
    if (!this.pathReady) this.preparePath();
    const track = selected ? undefined : item?.track;
    const a = track ? track.array ?? parked : this.arrayAnchor, m = track ? track.matrix ?? parked : this.matrixAnchor;
    const pose = this.pose, amount = this.amount;
    pose.position.copy(this.pivot);
    if (track) this.path!.place(track, pose.position, this.pivot);
    // Clearance is measured from the actual model bottom. Release the cases
    // in their own trays, then let the entire rigid rack pass below them.
    const safeA = MUSIC_ARRAY_VIEW.floorY - MUSIC_SHELF_VIEW.floorDrop + ARRAY_RAIL_TOP + .06;
    const safeM = MUSIC_MATRIX_GROUND + ARRAY_RAIL_TOP + .06 - this.bounds.min.y;
    const yA = a.position.y + this.release * Math.max(0, safeA - a.position.y);
    const yM = m.position.y + this.settle * Math.max(0, safeM - m.position.y);
    const wave = item?.rise ?? this.focusRise;
    pose.position.y = THREE.MathUtils.lerp(yA, yM, amount) + .22 * Math.sin(Math.PI * ease(this.q, wave.start, wave.end)) ** 2;
    pose.position.sub(this.pivot).applyQuaternion(this.orbit).add(this.pivot);
    pose.scale.lerpVectors(a.scale, m.scale, amount);
    const residual = this.alignment;
    if (residual > 0) {
      const source = selected ? this.sourceSelected : item?.source;
      const actual = selected ? this.sourceSelectedActual : item?.source?.actual;
      if (source && actual) {
        pose.position.addScaledVector(this.offset.subVectors(actual.position, source.position), residual);
        // A returning inspection can still be turned across multiple slots.
        // Finish the yaw at its captured height before descending into its row.
        const turning = Math.abs(actual.rotation.y) > 1e-5;
        const half = this.alignmentDuration / 2;
        if (turning) pose.position.y = THREE.MathUtils.lerp(actual.position.y, source.position.y, ease(this.elapsed, half, this.alignmentDuration));
        pose.rotation.slerpQuaternions(source.rotation, actual.rotation, turning ? 1 - ease(this.elapsed, 0, half) : residual);
        return pose; // The captured rotation owns alignment, not the orbit.
      }
      // The captured rail may still be scrolling. Carry its lateral offset
      // through the parked wing as well, otherwise it cuts the outer shelf.
      pose.position.x += (this.sourceSelectedActual!.position.x - this.sourceSelected!.position.x) * residual;
      pose.position.z += (this.fromShelf ? track?.alignmentZ ?? 0
        : this.sourceSelectedActual!.position.z - this.sourceSelected!.position.z) * residual;
    }
    pose.rotation.slerpQuaternions(a.rotation, m.rotation, amount).premultiply(this.orbit);
    return pose;
  }
  private focusPoint(pose: GeometryPose, out: THREE.Vector3) {
    return out.copy(this.caseCenter).multiply(pose.scale).applyQuaternion(pose.rotation).add(pose.position);
  }
  // The two captured projections do not move on retarget. Only the source
  // focus during initial alignment needs to be projected again each frame.
  private describe(camera: THREE.PerspectiveCamera, aim: THREE.Vector3, pose: GeometryPose): CameraEnd {
    const direction = camera.position.clone().sub(aim).normalize();
    camera.lookAt(aim); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    const ndc = this.focusPoint(pose, new THREE.Vector3());
    const depth = this.offset.subVectors(camera.position, ndc).dot(direction);
    return { camera, direction, depth, ndc: ndc.project(camera), yaw: Math.atan2(direction.x, direction.z),
      distance: camera.position.distanceTo(aim), tan: Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) };
  }
  private cameraAt(): CameraFrame {
    if (this.cameraCache) return this.cameraCache;
    const focus = this.focusPoint(this.baseline(undefined, true), this.view.focus);
    const source = this.sourceView ??= this.describe(this.sourceCamera, this.sourceAim, this.sourceSelected!);
    const target = this.targetCamera ?? this.describe(this.destination.copy(this.sourceCamera, false), this.sourceAim, this.selectedTarget!);
    const ca = this.fromShelf ? source : target, cm = this.fromShelf ? target : source, t = this.amount;
    const aligning = this.residual > 0;
    const sourceNdc = aligning ? this.alignedNdc.copy(focus).project(source.camera) : source.ndc;
    const sourceDepth = aligning ? this.offset.subVectors(source.camera.position, focus).dot(source.direction) : source.depth;
    const yawDelta = Math.atan2(Math.sin(cm.yaw - ca.yaw), Math.cos(cm.yaw - ca.yaw));
    const yaw = ca.yaw + yawDelta * t + this.heading * .4;
    const n = this.projection.copy(this.fromShelf ? sourceNdc : ca.ndc).lerp(this.fromShelf ? cm.ndc : sourceNdc, t);
    const depth = THREE.MathUtils.lerp(this.fromShelf ? sourceDepth : ca.depth, this.fromShelf ? cm.depth : sourceDepth, t);
    const tan = THREE.MathUtils.lerp(ca.tan, cm.tan, t);
    const height = THREE.MathUtils.lerp(ca.camera.position.y, cm.camera.position.y, t), b = n.y * tan;
    const argument = (height - focus.y) / (depth * Math.sqrt(1 + b * b));
    if (!Number.isFinite(argument) || Math.abs(argument) > 1 + 1e-7) throw new Error("Archive flight has no feasible camera height");
    const elevation = Math.asin(THREE.MathUtils.clamp(argument, -1, 1)) + Math.atan(b);
    const outward = this.outward.set(Math.sin(yaw) * Math.cos(elevation), Math.sin(elevation), Math.cos(yaw) * Math.cos(elevation));
    const right = this.right.crossVectors(upAxis, outward).normalize();
    const up = this.up.crossVectors(outward, right).normalize();
    const camera = this.view.camera;
    camera.position.copy(focus).addScaledVector(outward, depth).addScaledVector(right, -n.x * depth * tan * camera.aspect).addScaledVector(up, -n.y * depth * tan);
    const aim = this.view.aim.copy(camera.position).addScaledVector(outward, -THREE.MathUtils.lerp(ca.distance, cm.distance, t));
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(tan)); camera.lookAt(aim); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    this.view.asinArgument = argument;
    return this.cameraCache = this.view;
  }
  apply(matrix: THREE.Matrix4, cell: ArchiveCell, selected = false) {
    if (!this.active || !this.sourceSelected) return;
    const item = this.item(cell);
    if (!selected && !item) return;
    if (!this.targetsReady) this.primeTarget(cell, matrix, selected);
    if (!this.targetsReady) return;
    const pose = this.baseline(item, selected);
    matrix.compose(pose.position, pose.rotation, pose.scale);
  }
  applyCamera(camera: THREE.PerspectiveCamera, renderedAim: THREE.Vector3, targetPosition: THREE.Vector3,
    targetAim: THREE.Vector3, targetSpan: number, _focusPoint?: THREE.Vector3,
    _focusBounds?: { minX: number; maxX: number; minY: number; maxY: number; corners: THREE.Vector3[] }) {
    if (!this.active || !this.targetsReady) return;
    if (!this.targetCamera) {
      if (!this.pathReady) this.preparePath();
      const end = this.destination.copy(this.sourceCamera, false); end.position.copy(targetPosition);
      end.fov = THREE.MathUtils.radToDeg(2 * Math.atan(targetSpan / (2 * targetPosition.distanceTo(targetAim))));
      this.targetCamera = this.describe(end, targetAim, this.selectedTarget!);
      this.path!.setCamera(!this.fromShelf, end, 0, 0, true);
      this.cameraCache = undefined;
    }
    const frame = this.cameraAt(); camera.position.copy(frame.camera.position); camera.quaternion.copy(frame.camera.quaternion);
    camera.fov = frame.camera.fov; renderedAim.copy(frame.aim);
  }
  /** Finish a captured scroll together with its records. Each ARRAY lane has
   * its own rail; a single rigid Z correction would move adjacent shelves.
   * Steady flight reuses the same slots and the renderer's cached geometry. */
  shelfFrame(frame: MusicSceneResourceUpdate): MusicSceneResourceUpdate {
    if (!this.rackShift.size || this.residual === 1) return frame;
    if (this.alignedRack) return this.alignedRack;
    const settle = 1 - this.residual;
    const slots = frame.slots.map(slot => {
      const shift = this.rackShift.get(slot.lane);
      if (!shift || !slot.visible) return slot;
      const dz = shift * settle;
      return { ...slot, z: slot.z + dz, assembly: slot.assembly && { ...slot.assembly, frontZ: slot.assembly.frontZ + dz } };
    });
    const aligned = { ...frame, slots };
    if (settle === 1) this.alignedRack = aligned;
    return aligned;
  }
  rackTransform(bounds: THREE.Box3, groundY: number) {
    if (!this.path || bounds.isEmpty() || !Number.isFinite(bounds.min.lengthSq() + bounds.max.lengthSq())) {
      return this.rackFrame = { matrix: new THREE.Matrix4(), visible: false, outside: true, translation: [0, 0, 0], projected: [0, -2, 0, -2] };
    }
    // Keep captured trays under their own lane during alignment. Once clear,
    // slide along the common local Z axis; the feet stay on the moving floor.
    const a = this.arrayAnchor.position, m = this.matrixAnchor.position;
    const dx = this.fromShelf ? this.sourceSelectedActual!.position.x - a.x : 0;
    const distance = Math.max(0, this.path.front + .65 - m.z - (bounds.min.z - a.z));
    const travel = distance * ease(this.q, RELEASED, CLEAR);
    const matrix = this.rackMatrix.makeTranslation(this.pivot.x + dx * this.residual, this.groundY - groundY, this.pivot.z)
      .multiply(this.rackRotation.makeRotationFromQuaternion(this.orbit))
      .multiply(this.rackOrigin.makeTranslation(-a.x - dx, 0, travel - a.z));
    const camera = this.cameraAt().camera;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, inDepth = true;
    for (let corner = 0; corner < 8; corner++) {
      const p = this.rackPoint.set(corner & 1 ? bounds.max.x : bounds.min.x, corner & 2 ? bounds.max.y : bounds.min.y,
        corner & 4 ? bounds.max.z : bounds.min.z).applyMatrix4(matrix).project(camera);
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
      inDepth &&= p.z > -1 && p.z < 1;
    }
    const outside = inDepth && (minX > 1.1 || maxX < -1.1 || minY > 1.1 || maxY < -1.1);
    const slide = this.rackSlide.set(0, this.groundY - groundY, travel).applyQuaternion(this.orbit);
    this.rackFrame = { matrix, visible: !outside, outside, translation: slide.toArray(), projected: [minX, maxY, maxX, minY] };
    return this.rackFrame;
  }
}
