import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { MusicArrayAppearance } from "./music-array-appearance";
import type { ArchiveCell } from "./archive-loop";
import { applyAffineBounds } from "./music-affine-box.ts";
import type { MusicStyle, StylePalette } from "./music-style";
import { MusicShelf, musicShelfFinish } from "./music-shelf";
import { createMusicShelfRailGeometry, MUSIC_SHELF_TRAY_THICKNESS } from "./music-shelf-rail";
import { MUSIC_ARRAY_VIEW, MUSIC_SHELF_VIEW } from "./music-display-layout";
import { shelfDeployment, shelfAssemblySlot, type ShelfSlotFrame } from "./music-shelf-deployment";
import { createMusicSurfaceTextures, disposeMusicSurfaceTextures, musicLabFloorColor } from "./music-surface-textures";

export type MusicSceneSlot = {
  x: number;
  y: number;
  z: number;
  visible: boolean;
  row: number;
  lane: number;
  alpha?: number;
  tint?: number;
  assembly?: ShelfSlotFrame;
};

export type MusicSceneResourceUpdate = {
  shelf: boolean;
  deployment?: number;
  slots: readonly MusicSceneSlot[];
  width: number;
  depth: number;
  rowSpacing: number;
  floorY: number;
  environment?: THREE.Texture | null;
  environmentIntensity?: number;
  guideOriginX?: number;
  guideOriginZ?: number;
};

type Lane = { x: number; minZ: number; maxZ: number; minRow: number; maxRow: number; alpha: number; tint: number;
  assembly?: ShelfSlotFrame };
type DeploymentTransform = {
  anchorX: number; anchorY: number; anchorZ: number;
  x: number; y: number; z: number;
};
type SlotFrame = { alpha: number; tint: number; finite: boolean; valid: boolean; moveOnly: boolean; repaint: boolean };
type RowLabel = {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  material: THREE.MeshBasicMaterial;
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  lane: number | null;
  painted?: { lane: number | null; color: string; width: number; height: number;
    fontRevision: number; fontCount: number; fontsReady: boolean };
};

/** Shared Three.js tray, shelf frame and local floor details for music layouts. */
export class MusicSceneResources {
  readonly group = new THREE.Group();
  private readonly capacity: number;
  private readonly trays: MusicShelf;
  private readonly appearance: MusicArrayAppearance;
  private readonly ownsAppearance: boolean;
  private readonly appearanceBackground = new THREE.Color("#e8e5e1");
  private readonly box = new THREE.BoxGeometry(1, 1, 1);
  private readonly roundedBox = new RoundedBoxGeometry(1, 1, 1, 1, .025);
  private readonly railSection = createMusicShelfRailGeometry();
  private readonly backstopSection = createMusicShelfRailGeometry(true);
  private readonly footGeometry = new THREE.SphereGeometry(.5, 10, 6);
  private readonly underframeGeometry = new THREE.CylinderGeometry(.5, .5, 1, 20, 1, false).rotateX(Math.PI / 2);
  private readonly plane = new THREE.PlaneGeometry(1, 1);
  private readonly wood = createWoodTexture();
  private readonly surfaceTextures = createMusicSurfaceTextures();
  private readonly frameMaterial = new THREE.MeshStandardMaterial({ color: "#b9beb8", roughness: .52, metalness: .08 });
  private readonly supportPlateMaterial = new THREE.MeshStandardMaterial({ roughness: .34, metalness: .8 });
  private readonly edgeMaterial = new THREE.MeshPhysicalMaterial({
    color: "#d4d9d4", roughness: .32, metalness: .04, transmission: .12,
    thickness: .025, ior: 1.46, clearcoat: .2, envMapIntensity: .35,
  });
  private readonly plateMaterial = new THREE.MeshStandardMaterial({ color: "#b9beb8", roughness: .42, metalness: .18 });
  private readonly accentMaterial = new THREE.MeshStandardMaterial({ color: "#b56834", roughness: .48, metalness: .18 });
  private readonly railTopMaterial = new THREE.MeshStandardMaterial({ roughness: .27, metalness: .55 });
  private readonly backstopTopMaterial = new THREE.MeshStandardMaterial({ roughness: .48, metalness: .32 });
  private readonly channelMaterial = new THREE.MeshStandardMaterial({ roughness: .8, metalness: .15 });
  private readonly hazardMaterial = new THREE.MeshStandardMaterial({ roughness: .64, metalness: .12 });
  private readonly endPlatformMaterial = new THREE.MeshStandardMaterial({ roughness: .9, metalness: .12 });
  private readonly contactShadowMaterial = new THREE.MeshBasicMaterial({
    color: 0x000000, transparent: true, opacity: .28, depthWrite: false,
    toneMapped: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  private readonly floorMaterial = new THREE.MeshStandardMaterial({
    color: "#71766e", roughness: .86, metalness: .06, map: null,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  private readonly floorLineMaterial = new THREE.MeshStandardMaterial({
    color: "#d2d5cd", roughness: .82, metalness: .04, transparent: true,
    opacity: .14, depthWrite: false,
  });
  private readonly floorGuideMaterial = new THREE.MeshBasicMaterial({
    color: "#ff7a01", transparent: true, opacity: .72, depthWrite: false,
    fog: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  private readonly floorGuide: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly labFogColor = { value: new THREE.Color("#c0c3c6") };
  private readonly labFogEnabled = { value: 0 };
  private readonly groundHooks = new Map<THREE.MeshStandardMaterial, {
    previousCompile: THREE.Material["onBeforeCompile"]; previousKey: THREE.Material["customProgramCacheKey"];
    compile: THREE.Material["onBeforeCompile"]; key: THREE.Material["customProgramCacheKey"];
  }>();
  private night = false;
  private readonly laneBase: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>;
  private readonly laneLeftGuide: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material[]>;
  private readonly laneRightGuide: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material[]>;
  private readonly laneAccentLines: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>;
  private readonly laneEndCaps: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>;
  private readonly laneHazards: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.Material>;
  private readonly laneFeet: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>;
  private readonly laneUnderframe: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>;
  private readonly laneFootPins: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>;
  private readonly laneContactShadows: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.Material>;
  private readonly laneEndPlatforms: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material[]>;
  private readonly lanePlates: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>;
  private readonly plateMarks: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>;
  private readonly floorPanels: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.Material>;
  private readonly floorTicks: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>;
  private readonly rowLabels: RowLabel[] = [];
  private readonly matrix = new THREE.Matrix4();
  private readonly deploymentScale = new THREE.Matrix4();
  private readonly deploymentFromAnchor = new THREE.Matrix4();
  private readonly deploymentToAnchor = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly identity = new THREE.Quaternion();
  private readonly reverseRail = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI, 0));
  private readonly horizontal = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
  private style: MusicStyle | null = null;
  private rowLabelColor = "#283b48";
  private rowLabelFontVersion = 0;
  private readonly rowLabelFonts = typeof document === "undefined" ? undefined : document.fonts;
  private readonly rowLabelFontsLoaded = () => {
    this.rowLabelFontVersion++;
    // A stationary shelf need not rebuild its transforms to refresh the type.
    for (const label of this.rowLabels) if (label.lane !== null) this.drawRowLabel(label, label.lane, this.rowLabelColor);
  };
  private silverEnvironmentFactor = 1;
  private plateEnvironmentFactor = 1;
  private visibleDeployment = 0;
  private lastShelfFrame?: Omit<MusicSceneResourceUpdate, "deployment">;
  private readonly browseBanks: [MusicSceneSlot[], MusicSceneSlot[]] = [[], []];
  private readonly slotFrames: SlotFrame[] = [];
  private shelfReady = false;
  private readonly flightRig = new THREE.Group();
  private readonly cachedFlightBounds = new THREE.Box3();

  constructor(count: number, appearance?: MusicArrayAppearance) {
    this.capacity = Math.max(1, Math.floor(count));
    this.ownsAppearance = !appearance;
    this.appearance = appearance ?? new MusicArrayAppearance(this.appearanceBackground);
    this.trays = new MusicShelf(this.capacity, this.appearance);
    for (const material of [this.frameMaterial, this.supportPlateMaterial, this.edgeMaterial, this.railTopMaterial, this.backstopTopMaterial]) {
      material.roughnessMap = this.trays.textures.roughness;
      material.normalMap = this.trays.textures.normal;
      material.normalScale.set(.12, .12);
    }
    this.hazardMaterial.map = this.trays.textures.hazard;
    this.endPlatformMaterial.map = this.trays.textures.endBed;
    this.endPlatformMaterial.roughnessMap = this.trays.textures.roughness;
    this.endPlatformMaterial.normalMap = this.trays.textures.normal;
    this.endPlatformMaterial.normalScale.set(.16, .16);
    this.contactShadowMaterial.map = this.trays.textures.contactShadow;
    this.trays.textures.hazard.repeat.x = 5;
    const makeBoxes = <M extends THREE.Material | THREE.Material[]>(name: string, material: M,
      amount = this.capacity, geometry: THREE.BufferGeometry = this.box) => {
      const mesh = new THREE.InstancedMesh<THREE.BufferGeometry, M>(geometry, material, amount);
      mesh.name = name;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      this.group.add(mesh);
      return mesh;
    };
    this.laneBase = makeBoxes("Music shelf base", this.supportPlateMaterial, this.capacity, this.roundedBox);
    const guideMaterials = [this.supportPlateMaterial, this.supportPlateMaterial, this.channelMaterial];
    this.laneLeftGuide = makeBoxes("Music shelf left guide", [this.edgeMaterial, this.backstopTopMaterial, this.channelMaterial], this.capacity, this.backstopSection);
    this.laneRightGuide = makeBoxes("Music shelf right guide", guideMaterials, this.capacity, this.railSection);
    const guides = new THREE.Group();
    guides.name = "Music shelf side rails";
    guides.add(this.laneLeftGuide, this.laneRightGuide);
    this.group.add(guides);
    this.laneAccentLines = makeBoxes("Music shelf continuous edge lines", this.accentMaterial, this.capacity * 2);
    this.laneEndCaps = makeBoxes("Music shelf end caps", this.supportPlateMaterial, this.capacity * 2);
    this.laneFeet = makeBoxes("Music shelf support feet", this.frameMaterial, this.capacity * 4);
    this.laneUnderframe = makeBoxes("Music shelf underframe", this.frameMaterial, this.capacity * 2, this.underframeGeometry);
    this.laneBase.castShadow = this.laneBase.receiveShadow = true;
    this.laneFeet.castShadow = this.laneFeet.receiveShadow = true;
    this.laneUnderframe.castShadow = this.laneUnderframe.receiveShadow = true;
    this.laneFootPins = makeBoxes("Music shelf foot pins", this.railTopMaterial, this.capacity * 4, this.footGeometry);
    this.laneContactShadows = new THREE.InstancedMesh(this.plane, this.contactShadowMaterial, this.capacity * 4);
    this.laneContactShadows.name = "Music shelf contact shadows";
    this.laneContactShadows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.laneContactShadows.frustumCulled = false;
    this.group.add(this.laneContactShadows);
    this.laneEndPlatforms = makeBoxes("Music shelf end platforms", [this.endPlatformMaterial, this.channelMaterial], this.capacity * 2);
    this.laneHazards = new THREE.InstancedMesh(this.plane, this.hazardMaterial, this.capacity);
    this.laneHazards.name = "Music shelf end safety stripes";
    this.laneHazards.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.laneHazards.frustumCulled = false;
    this.group.add(this.laneHazards);
    this.lanePlates = makeBoxes("Music shelf front number plates", this.plateMaterial, this.capacity, this.roundedBox);
    this.plateMarks = makeBoxes("Music shelf plate markers", this.channelMaterial, this.capacity, this.roundedBox);
    this.floorPanels = new THREE.InstancedMesh(this.plane, this.floorMaterial, this.capacity);
    this.floorPanels.name = "Local music floor finish";
    this.floorPanels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.floorPanels.frustumCulled = false;
    this.floorPanels.castShadow = false;
    this.floorPanels.receiveShadow = false;
    this.group.add(this.floorPanels);
    this.floorTicks = makeBoxes("Music floor seams and locator marks", this.floorLineMaterial);
    this.floorGuideMaterial.map = this.surfaceTextures.guide;
    this.floorGuide = new THREE.Mesh(this.plane, this.floorGuideMaterial);
    this.floorGuide.name = "Music lab floor orange guide";
    this.floorGuide.matrixAutoUpdate = false;
    this.floorGuide.quaternion.copy(this.horizontal);
    this.floorGuide.frustumCulled = false;
    this.floorGuide.visible = false;
    this.group.add(this.floorGuide);
    this.createRowLabels();
    this.rowLabelFonts?.addEventListener("loadingdone", this.rowLabelFontsLoaded);
    this.group.add(this.trays.group);
    // The ground's guide, floor panels and ticks remain fixed in world space.
    // Only the rack, its labels and contact shadows join the rigid flight.
    const fixed = new Set<THREE.Object3D>([this.floorGuide, this.floorPanels, this.floorTicks]);
    for (const child of [...this.group.children]) if (!fixed.has(child)) this.flightRig.add(child);
    this.flightRig.name = "Rigid music rack flight";
    this.flightRig.matrixAutoUpdate = false;
    this.group.add(this.flightRig);
    this.group.name = "Music shelf and floor resources";
    this.group.visible = false;
  }

  get deployment() { return this.group.visible ? this.visibleDeployment : 0; }

  get flightBounds() {
    if (!this.cachedFlightBounds.isEmpty()) return this.cachedFlightBounds;
    // One scratch transform and box cover every tray, tick and foot. Keep
    // the hierarchy transform local to the recursion, not the instances.
    const matrix = new THREE.Matrix4(), world = new THREE.Box3(), identity = new THREE.Matrix4();
    const visit = (object: THREE.Object3D, parent: THREE.Matrix4) => {
      if (!object.visible) return;
      if (object.matrixAutoUpdate) object.updateMatrix();
      const transform = parent.clone().multiply(object.matrix);
      if (object instanceof THREE.Mesh) {
        if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
        const box = object.geometry.boundingBox;
        if (box && object instanceof THREE.InstancedMesh) {
          for (let index = 0; index < object.count; index++) {
            object.getMatrixAt(index, matrix); matrix.premultiply(transform);
            if (Math.abs(matrix.determinant()) > 1e-12) this.cachedFlightBounds.union(applyAffineBounds(world.copy(box), matrix));
          }
        } else if (box) this.cachedFlightBounds.union(applyAffineBounds(world.copy(box), transform));
      }
      for (const child of object.children) visit(child, transform);
    };
    for (const child of this.flightRig.children) visit(child, identity);
    return this.cachedFlightBounds;
  }
  setFlightTransform(matrix: THREE.Matrix4, visible: boolean) {
    this.flightRig.matrix.copy(matrix); this.flightRig.visible = visible; this.flightRig.matrixWorldNeedsUpdate = true;
  }
  resetFlightTransform() {
    this.flightRig.matrix.identity(); this.flightRig.visible = true; this.flightRig.matrixWorldNeedsUpdate = true;
  }

  captureShelfFrame(): MusicSceneResourceUpdate | undefined {
    const frame = this.lastShelfFrame;
    return frame ? { ...frame, slots: frame.slots.map(slot => ({ ...slot,
      ...(slot.assembly ? { assembly: { ...slot.assembly } } : {}) })) } : undefined;
  }

  setStyle(style: MusicStyle, night: boolean, palette: StylePalette): void {
    this.shelfReady = false;
    this.style = { ...style };
    this.night = night;
    this.labFogEnabled.value = style.floor === "deck" ? 1 : 0;
    this.labFogColor.value.set(night ? "#050607" : "#c0c3c6");
    if (this.ownsAppearance) {
      this.appearanceBackground.set(palette.bg);
      this.appearance.setBackground(this.appearanceBackground);
    }
    this.trays.setMode(night, palette.accent, style.design, palette);
    const finish = musicShelfFinish(night, style.design, palette);
    this.frameMaterial.color.copy(finish.base);
    this.frameMaterial.metalness = .24;
    this.frameMaterial.roughness = .55;
    this.supportPlateMaterial.color.copy(finish.supportPlate);
    this.plateEnvironmentFactor = finish.plateEnvironment;
    this.edgeMaterial.color.copy(finish.wall);
    this.edgeMaterial.metalness = .28;
    this.edgeMaterial.roughness = .48;
    this.edgeMaterial.transmission = 0;
    this.edgeMaterial.clearcoat = .24;
    this.railTopMaterial.color.copy(finish.rail);
    this.backstopTopMaterial.color.copy(finish.backstop);
    this.backstopTopMaterial.metalness = .55;
    this.backstopTopMaterial.roughness = .27;
    this.silverEnvironmentFactor = finish.railEnvironment;
    this.channelMaterial.color.copy(finish.channel);
    this.channelMaterial.roughness = finish.channelRoughness;
    this.channelMaterial.metalness = finish.channelMetalness;
    this.hazardMaterial.color.set(palette.accent);
    this.endPlatformMaterial.color.copy(finish.bed);
    this.plateMaterial.color.copy(finish.plate);
    this.plateMaterial.metalness = .12;
    this.plateMaterial.roughness = .78;
    this.accentMaterial.color.set(palette.accent);
    this.accentMaterial.emissive.set(palette.accent).multiplyScalar(night ? .18 : .065);
    this.rowLabelColor = "#1b1c18";
    for (const label of this.rowLabels) this.drawRowLabel(label, label.lane, this.rowLabelColor);

    this.floorMaterial.map = style.floor === "real" ? this.wood : null;
    this.floorMaterial.color.set(style.floor === "real" ? "#ffffff" : style.floor === "deck" ? palette.well : palette.bg);
    this.floorMaterial.metalness = .035;
    this.floorMaterial.roughness = .78;
    this.floorMaterial.needsUpdate = true;
    this.floorLineMaterial.color.set(style.floor === "deck" ? (night ? "#3f444a" : "#afb4b9") : palette.line);
    this.floorLineMaterial.opacity = .14;
    this.floorGuideMaterial.opacity = night ? .58 : .72;
  }

  /** Apply the selected finish to the large, stationary scene floor. */
  applyGroundFinish(material: THREE.MeshStandardMaterial): void {
    const floor = this.style?.floor ?? "plain";
    this.patchGroundFog(material);
    material.map = floor === "real" ? null : floor === "deck"
      ? this.surfaceTextures.deckColor : this.surfaceTextures.plainColor;
    material.roughnessMap = floor === "real" ? null : this.surfaceTextures.roughness;
    material.normalMap = floor === "real" ? null : this.surfaceTextures.normal;
    if (floor === "real") {
      material.normalScale.set(0, 0);
      material.roughness = .95;
      material.metalness = 0;
    } else if (floor === "deck") {
      material.color.set(musicLabFloorColor(this.night));
      material.normalScale.set(.055, .055);
      material.roughness = .86;
      material.metalness = .03;
    } else {
      material.normalScale.set(.1, .1);
      material.roughness = .94;
      material.metalness = .025;
    }
    material.needsUpdate = true;
  }

  /** Retain depth fading without tinting the fixed lab surface with UI paper. */
  private patchGroundFog(material: THREE.MeshStandardMaterial) {
    if (this.groundHooks.has(material)) return;
    const previousCompile = material.onBeforeCompile, previousKey = material.customProgramCacheKey;
    const compile: THREE.Material["onBeforeCompile"] = (shader, renderer) => {
      previousCompile.call(material, shader, renderer);
      shader.uniforms.musicLabFogColor = this.labFogColor;
      shader.uniforms.musicLabFogEnabled = this.labFogEnabled;
      shader.fragmentShader = "uniform vec3 musicLabFogColor;\nuniform float musicLabFogEnabled;\n" +
        shader.fragmentShader.replace("#include <fog_fragment>", THREE.ShaderChunk.fog_fragment.replace(
          /\bfogColor\b/g, "mix(fogColor, musicLabFogColor, musicLabFogEnabled)"));
      material.userData.musicGroundFogUniforms = { enabled: this.labFogEnabled, color: this.labFogColor };
    };
    const key = () => previousKey.call(material) + ":music-lab-fixed-fog-v1";
    this.groundHooks.set(material, { previousCompile, previousKey, compile, key });
    material.onBeforeCompile = compile;
    material.customProgramCacheKey = key;
  }

  /** The first four row plates are normally hidden at startup in MATRIX. Warm
   * the real text canvas and its shader with the trays, not a blank texture.
   * Progressive loads still rebind the labels by lane and font revision. */
  prepareShelf(width: number, depth: number, rowSpacing: number) {
    this.prepareShelfGeometry(width, depth, rowSpacing);
    const warm: THREE.Object3D[] = [this.trays.group];
    for (let i = 0; i < Math.min(4, this.rowLabels.length); i++) {
      const label = this.rowLabels[i];
      if (!this.lastShelfFrame && label.lane === null) this.drawRowLabel(label, i, this.rowLabelColor);
      if (label.lane !== null) warm.push(label.mesh);
    }
    return warm;
  }

  private prepareShelfGeometry(width: number, depth: number, rowSpacing: number) {
    this.trays.setDimensions(width, depth, rowSpacing);
    this.laneEndPlatforms.geometry = this.trays.bedGeometry;
  }

  /** Ordinary ARRAY only. Fill the bank not retained by update(), even if an
   * identical submitted frame was skipped. Flights take independent snapshots
   * through captureShelfFrame; the returned working array is not a snapshot. */
  browseSlots(cells: readonly ArchiveCell[], spacing: { column: number; row: number }, trackX: number,
    center: { x: number; z: number }, entryZ: number, floorY: number, shelfCount: number,
    appearance: (lane: number) => { alpha: number; tint: number }, railAt: (lane: number) => number) {
    const previous = this.lastShelfFrame?.slots;
    const slots = previous === this.browseBanks[0] ? this.browseBanks[1] : this.browseBanks[0];
    const pitch = Math.abs(spacing.row);
    let lane = NaN, x = 0, rail = 0, alpha = 0, tint = 0, visible = false;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i], row = cell.row - MUSIC_ARRAY_VIEW.firstRow;
      if (lane !== cell.lane) {
        lane = cell.lane;
        x = (lane - MUSIC_ARRAY_VIEW.centerLane) * spacing.column - trackX + center.x;
        rail = railAt(lane);
        ({ alpha, tint } = appearance(lane));
        visible = lane >= 0 && lane < shelfCount && alpha >= .0001;
      }
      const z = (cell.row - MUSIC_ARRAY_VIEW.centerRow) * spacing.row + entryZ + rail + center.z;
      let slot = slots[i];
      // An intervening non-browse frame may have shared unchanged entries.
      if (!slot || slot === previous?.[i]) slots[i] = slot = { x, y: floorY, z, alpha, tint, visible, row, lane };
      else {
        slot.x = x; slot.y = floorY; slot.z = z; slot.alpha = alpha; slot.tint = tint;
        slot.visible = visible; slot.row = row; slot.lane = lane;
      }
      if (lane < 0) { slot.assembly = undefined; continue; }
      const frontZ = z + (row + 1.5) * pitch, rowRatio = (row + 1.5) / (MUSIC_SHELF_VIEW.slots + 2);
      const assembly = slot.assembly;
      if (!assembly || assembly === previous?.[i]?.assembly) slot.assembly = { laneX: x, frontZ, floorY, rowRatio };
      else {
        assembly.laneX = x; assembly.frontZ = frontZ;
        assembly.floorY = floorY; assembly.rowRatio = rowRatio;
      }
    }
    slots.length = cells.length;
    return slots;
  }

  update(options: MusicSceneResourceUpdate): void {
    const style = this.style;
    const requestedDeployment = options.deployment;
    const deployment = requestedDeployment === undefined || !Number.isFinite(requestedDeployment)
      ? 1 : clamp01(requestedDeployment);
    if (!style || !options.shelf) {
      this.shelfReady = false;
      this.group.visible = false;
      this.trays.group.visible = false;
      this.floorGuide.visible = false;
      this.visibleDeployment = 0;
      return;
    }

    // Browsing and hovering can animate the cases without moving the rack.
    // Compare actual immutable inputs rather than inferring rest from a timer.
    const previous = this.shelfReady && this.group.visible && deployment === 1 && this.lastShelfFrame &&
      sameShelfConfiguration(this.lastShelfFrame, options) ? this.lastShelfFrame.slots : undefined;
    if (previous && sameShelfSlots(previous, options.slots)) return;
    // Slot identities can stay unchanged when the shell width, rack finish or
    // deployment changes. Invalidate at the actual geometry update instead.
    this.cachedFlightBounds.makeEmpty();
    this.shelfReady = false;
    this.group.visible = true;
    this.visibleDeployment = deployment;
    // The caller owns a fresh, immutable frame; snapshots copy slots only when requested.
    const shelfFrame: MusicSceneResourceUpdate = { ...options };
    delete shelfFrame.deployment;
    this.lastShelfFrame = shelfFrame;
    // Use the scene environment rather than overriding it per material.
    const environment = null;
    const environmentIntensity = Number.isFinite(options.environmentIntensity) ? Math.max(0, options.environmentIntensity!) : 1;
    const silverIntensity = environmentIntensity * this.silverEnvironmentFactor;
    const plateIntensity = environmentIntensity * this.plateEnvironmentFactor;
    if (this.railTopMaterial.envMap !== environment) {
      this.railTopMaterial.envMap = environment;
      this.railTopMaterial.needsUpdate = true;
    }
    this.railTopMaterial.envMapIntensity = silverIntensity;
    this.trays.setRailEnvironment(environment, silverIntensity);
    if (this.supportPlateMaterial.envMap !== environment) {
      this.supportPlateMaterial.envMap = environment;
      this.supportPlateMaterial.needsUpdate = true;
    }
    this.supportPlateMaterial.envMapIntensity = plateIntensity;
    this.trays.setPlateEnvironment(environment, plateIntensity);
    const rackVisible = style.design === "rhine" || style.shelf;
    this.trays.group.visible = rackVisible;
    const width = positive(options.width, 4.45);
    const depth = positive(options.depth, .14);
    const rowSpacing = Math.max(positive(options.rowSpacing, .62), depth + .2);
    const floorY = Number.isFinite(options.floorY) ? options.floorY : -4.6;
    const groundY = floorY - MUSIC_SHELF_VIEW.floorDrop;
    const deploymentShape = shelfDeployment(deployment);
    const deckY = shelfAssemblySlot(deployment, { laneX: 0, frontZ: 0, floorY, rowRatio: 0 }).deckY;
    // Like the original fixed floor plate, this is one world-space line. It
    // never travels with a column's remembered slot position or row alpha.
    this.floorGuide.visible = false;
    this.floorGuide.position.set((options.guideOriginX ?? 0) + width / 2 + .8, groundY + .001,
      (options.guideOriginZ ?? 0) + MUSIC_ARRAY_VIEW.inspectionZ - 22 * rowSpacing);
    this.floorGuide.scale.set(.10, 51 * rowSpacing, 1);
    this.floorGuide.updateMatrix();
    this.applyDeployment(this.floorGuide.matrix, options.guideOriginX ?? 0, groundY,
      this.floorGuide.position.z + this.floorGuide.scale.y / 2,
      deploymentShape.width, 1, deploymentShape.length);
    this.floorGuide.matrixWorldNeedsUpdate = true;
    this.prepareShelfGeometry(width, depth, rowSpacing);

    const lanes = new Map<number, Lane>();
    let activeSlots = 0;
    for (let index = 0; index < Math.min(this.capacity, options.slots.length); index++) {
      const slot = options.slots[index];
      const alpha = Number.isFinite(slot?.alpha) ? clamp01(slot!.alpha!) : 1;
      const tint = Number.isFinite(slot?.tint) ? clamp01(slot!.tint!) : 0;
      const finite = Boolean(slot && finiteSlot(slot));
      const valid = Boolean(slot?.visible && finite && alpha > 0);
      // Only the previously submitted prefix has initialized matrices. A hole
      // becoming visible, a new tick row or a different deck needs a full pose.
      const frame = this.slotFrames[index] ??= { alpha, tint, finite, valid, moveOnly: false, repaint: false };
      const old = previous && index < this.floorTicks.count ? previous[index] : undefined;
      frame.moveOnly = !!old && frame.finite && finite && frame.valid === valid && old.row === slot.row &&
        old.assembly?.floorY === slot.assembly?.floorY;
      frame.repaint = frame.alpha !== alpha || frame.tint !== tint;
      frame.alpha = alpha; frame.tint = tint; frame.finite = finite; frame.valid = valid;
      if (!valid) continue;
      activeSlots = index + 1;
      const lane = lanes.get(slot!.lane);
      if (lane) {
        lane.minZ = Math.min(lane.minZ, slot!.z);
        lane.maxZ = Math.max(lane.maxZ, slot!.z);
        lane.minRow = Math.min(lane.minRow, slot!.row);
        lane.maxRow = Math.max(lane.maxRow, slot!.row);
      } else {
        lanes.set(slot!.lane, { x: slot!.assembly?.laneX ?? slot!.x, minZ: slot!.z, maxZ: slot!.z,
          minRow: slot!.row, maxRow: slot!.row, alpha, tint, assembly: slot!.assembly });
      }
    }
    const laneList = [...lanes.entries()].sort(([a], [b]) => a - b).slice(0, this.capacity);
    this.floorTicks.count = activeSlots;
    for (let index = 0; index < activeSlots; index++) {
      const frame = this.slotFrames[index]!;
      const slot = options.slots[index];
      if (frame.moveOnly) {
        if (slot === previous?.[index]) continue;
        const alpha = frame.valid ? frame.alpha : 0;
        this.trays.moveSlot(index, slot.x, slot.z, frame.repaint ? alpha : undefined, frame.tint);
        const ticks = this.floorTicks.instanceMatrix.array;
        ticks[index * 16 + 12] = slot.x;
        ticks[index * 16 + 14] = slot.z;
        if (frame.repaint) this.appearance.write(this.floorTicks, index, alpha, frame.tint);
        continue;
      }
      const lane = frame.valid && slot ? lanes.get(slot.lane) : undefined;
      const front = lane ? lane.assembly?.frontZ ?? lane.maxZ + rowSpacing * 1.5 : frame.finite ? slot!.z : 0;
      const span = lane ? Math.max(rowSpacing, lane.maxZ - lane.minZ + rowSpacing * 3) : rowSpacing;
      const rowRatio = lane && slot ? clamp01((front - slot.z) / span) : 0;
      const x = frame.finite ? slot!.x : 0;
      const z = frame.finite ? slot!.z : 0;
      const assembly = slot?.assembly ?? { laneX: lane?.x ?? x, frontZ: front, floorY, rowRatio };
      this.trays.setSlot(index, x, assembly.floorY, z, frame.valid && rackVisible,
        frame.valid ? frame.alpha : 0, frame.tint);
      if (lane && deployment < 1) this.trays.setSlotAssembly(index, deployment, assembly);

      const tickVisible = frame.valid && slot!.row % 5 === 0;
      const tickTransform: DeploymentTransform | undefined = lane ? {
        anchorX: assembly.laneX, anchorY: groundY, anchorZ: assembly.frontZ,
        x: deploymentShape.width, y: 1, z: deploymentShape.length,
      } : undefined;
      this.writeBox(this.floorTicks, index, slot?.x ?? 0, groundY + .0005, slot?.z ?? 0,
        [.12, .001, .006], tickVisible, this.identity, tickTransform);
      this.appearance.write(this.floorTicks, index, frame.valid ? frame.alpha : 0, frame.tint);
    }
    const laneCount = laneList.length;
    this.laneBase.count = laneCount;
    this.laneLeftGuide.count = laneCount;
    this.laneRightGuide.count = laneCount;
    this.laneAccentLines.count = laneCount * 2;
    this.laneEndCaps.count = laneCount * 2;
    this.laneHazards.count = laneCount;
    this.laneFeet.count = laneCount * 4;
    this.laneUnderframe.count = laneCount * 2;
    this.laneFootPins.count = laneCount * 4;
    this.laneContactShadows.count = laneCount * 4;
    this.laneEndPlatforms.count = laneCount * 2;
    this.lanePlates.count = laneCount;
    this.plateMarks.count = laneCount;
    const floorHasPanel = style.floor === "real";
    this.floorPanels.visible = floorHasPanel;
    this.floorPanels.count = floorHasPanel ? laneCount : 0;
    const panelFloor = groundY + .0002;

    laneList.forEach(([, lane], laneIndex) => {
      // The source places front at slot -1 and back at slot 20, in addition
      // to its twenty regular slots. Both ends have a full empty landing.
      const span = Math.max(rowSpacing, lane.maxZ - lane.minZ + rowSpacing * 3);
      const centerZ = (lane.minZ + lane.maxZ) / 2;
      const front = lane.assembly?.frontZ ?? lane.maxZ + rowSpacing * 1.5;
      const anchor = (factors: { x: number; y: number; z: number }, anchorY = deckY): DeploymentTransform => ({
        anchorX: lane.x, anchorY, anchorZ: front,
        x: factors.x, y: factors.y, z: factors.z,
      });
      const baseTransform = anchor({ x: deploymentShape.width, y: 1, z: deploymentShape.length });
      const railTransform = anchor({ x: deploymentShape.width, y: deploymentShape.rails, z: deploymentShape.rails });
      const supportTransform = baseTransform;
      const floorTransform = anchor({ x: deploymentShape.width, y: 1, z: deploymentShape.length }, groundY);
      this.writeBox(this.laneBase, laneIndex, lane.x, deckY - .1475, centerZ,
        [width + .22, .135, span + .08], rackVisible, this.identity, baseTransform);
      this.appearance.write(this.laneBase, laneIndex, lane.alpha, lane.tint);
      const sideX = width / 2 + .10;
      for (let side = 0; side < 2; side++) {
        const direction = side ? 1 : -1;
        const index = laneIndex * 2 + side;
        const guide = side ? this.laneRightGuide : this.laneLeftGuide;
        this.writeBox(guide, laneIndex, lane.x + direction * sideX, deckY, centerZ,
          [1, 1, span + .07], rackVisible, side ? this.identity : this.reverseRail, railTransform);
        this.appearance.write(guide, laneIndex, lane.alpha, lane.tint);
        this.writeBox(this.laneAccentLines, index, lane.x + direction * (sideX + .101), deckY - (side ? .16 : .09), centerZ,
          [.006, .014, span], rackVisible, this.identity, railTransform);
        const endZ = centerZ + direction * (span / 2 + .018);
        this.writeBox(this.laneEndCaps, index, lane.x, deckY - .1475, endZ,
          [width + .38, .135, .072], rackVisible, this.identity, baseTransform);
        this.writeBox(this.laneEndPlatforms, index, lane.x, deckY - .08 + MUSIC_SHELF_TRAY_THICKNESS / 2,
          side ? lane.maxZ + rowSpacing : lane.minZ - rowSpacing,
          [Math.max(.1, width - .09), MUSIC_SHELF_TRAY_THICKNESS, rowSpacing * .99], rackVisible, this.identity, baseTransform);
        // Two round longitudinal rods sit under the tray, just inboard of
        // the bare square posts. They must not form ribs on the record deck.
        this.writeBox(this.laneUnderframe, index, lane.x + direction * (width * .38 - .08),
          deckY - .275, centerZ, [.14, .14, span + .04], rackVisible, this.identity, supportTransform);
        for (const mesh of [this.laneAccentLines,
          this.laneEndCaps, this.laneEndPlatforms, this.laneUnderframe]) this.appearance.write(mesh, index, lane.alpha, lane.tint);
        for (let foot = 0; foot < 2; foot++) {
          const footIndex = laneIndex * 4 + side * 2 + foot;
          const legTop = deckY - .16;
          const legZ = endZ - direction * .02;
          this.writeBox(this.laneFeet, footIndex, lane.x + (foot ? 1 : -1) * width * .38,
            (legTop + groundY) / 2, legZ, [.15, Math.max(0, legTop - groundY), .14], rackVisible, this.identity, supportTransform);
          this.writeBox(this.laneFootPins, footIndex, lane.x + (foot ? 1 : -1) * width * .38,
            deckY - .32, legZ + direction * .073, [.055, .055, .018], rackVisible, this.identity, supportTransform);
          this.appearance.write(this.laneFeet, footIndex, lane.alpha, lane.tint);
          this.appearance.write(this.laneFootPins, footIndex, lane.alpha, lane.tint);
          // A bounded contact-AO approximation complements the actual shadow
          // map, like the original floor's separate shade layer. Fade its alpha
          // toward the ground; do not tint a rectangular patch of that ground.
          this.writePlane(this.laneContactShadows, footIndex, lane.x + (foot ? 1 : -1) * width * .38,
            groundY + .0006, legZ, [.42, .34], rackVisible, false, floorTransform);
          this.appearance.write(this.laneContactShadows, footIndex, lane.alpha * (1 - lane.tint), 0);
        }
      }

      const frontZ = front + .063;
      const plateY = deckY - .1475;
      const labelTransform: DeploymentTransform = { anchorX: lane.x + width * .32, anchorY: plateY, anchorZ: frontZ,
        x: deploymentShape.labels, y: deploymentShape.labels, z: deploymentShape.labels };
      const hazardTransform = { ...labelTransform, anchorX: lane.x - width * .16, anchorZ: frontZ + .0065 };
      this.writePlane(this.laneHazards, laneIndex, lane.x - width * .16, plateY, frontZ + .0065,
        [width * .68, .10], rackVisible, true, hazardTransform);
      this.appearance.write(this.laneHazards, laneIndex, lane.alpha, lane.tint);
      this.writeBox(this.lanePlates, laneIndex, lane.x + width * .32, plateY, frontZ, [.82, .105, .012], rackVisible,
        this.identity, labelTransform);
      this.appearance.write(this.lanePlates, laneIndex, lane.alpha, lane.tint);
      this.writeBox(this.plateMarks, laneIndex, lane.x + width * .32 - .35, plateY + .047, frontZ + .007,
        [.04, .008, .003], rackVisible, this.identity, labelTransform);
      this.appearance.write(this.plateMarks, laneIndex, lane.alpha, lane.tint);
      this.writePlane(this.floorPanels, laneIndex, lane.x, panelFloor, centerZ,
        [width + .48, span + .18], options.shelf && floorHasPanel, false, floorTransform);
      this.appearance.write(this.floorPanels, laneIndex, lane.alpha, lane.tint);
    });

    const labelLanes = [...laneList].sort(([, a], [, b]) => Math.abs(a.x) - Math.abs(b.x)).slice(0, this.rowLabels.length);
    this.reuseRowImages(labelLanes);
    for (let index = 0; index < this.rowLabels.length; index++) {
      const label = this.rowLabels[index]!;
      const entry = labelLanes[index];
      if (!entry) {
        label.mesh.visible = false;
        label.lane = null;
        continue;
      }
      const [laneNumber, lane] = entry;
      if (label.lane !== laneNumber) this.drawRowLabel(label, laneNumber, this.rowLabelColor);
      const plateY = deckY - .1475;
      const plateFront = (lane.assembly?.frontZ ?? lane.maxZ + rowSpacing * 1.5) + .070;
      label.mesh.position.set(lane.x + width * .32, plateY, plateFront);
      label.mesh.scale.set(.72, .09, 1);
      label.mesh.updateMatrix();
      this.applyDeployment(label.mesh.matrix, lane.x + width * .32, plateY, plateFront - .007,
        deploymentShape.labels, deploymentShape.labels, deploymentShape.labels);
      label.mesh.matrixWorldNeedsUpdate = true;
      label.material.opacity = lane.alpha * (1 - lane.tint);
      label.mesh.visible = rackVisible && lane.alpha > 0;
    }

    this.trays.finish(activeSlots);
    this.markUpdated(this.laneBase, this.laneLeftGuide, this.laneRightGuide, this.laneAccentLines,
      this.laneEndCaps, this.laneHazards, this.laneFeet, this.laneUnderframe, this.laneFootPins, this.laneContactShadows, this.laneEndPlatforms,
      this.lanePlates, this.plateMarks, this.floorPanels, this.floorTicks);
    this.shelfReady = deployment === 1;
  }

  dispose(): void {
    this.rowLabelFonts?.removeEventListener("loadingdone", this.rowLabelFontsLoaded);
    this.trays.dispose();
    if (this.ownsAppearance) this.appearance.dispose();
    for (const mesh of [this.laneBase, this.laneLeftGuide, this.laneRightGuide, this.laneAccentLines,
      this.laneEndCaps, this.laneHazards, this.laneFeet, this.laneUnderframe, this.laneFootPins, this.laneContactShadows, this.laneEndPlatforms,
      this.lanePlates, this.plateMarks, this.floorPanels, this.floorTicks]) mesh.dispose();
    this.box.dispose();
    this.roundedBox.dispose();
    this.railSection.dispose();
    this.backstopSection.dispose();
    this.footGeometry.dispose();
    this.underframeGeometry.dispose();
    this.plane.dispose();
    this.wood.dispose();
    disposeMusicSurfaceTextures(this.surfaceTextures);
    for (const label of this.rowLabels) {
      label.mesh.removeFromParent();
      label.material.dispose();
      label.texture.dispose();
    }
    this.frameMaterial.dispose();
    this.supportPlateMaterial.dispose();
    this.edgeMaterial.dispose();
    this.plateMaterial.dispose();
    this.accentMaterial.dispose();
    this.railTopMaterial.dispose();
    this.backstopTopMaterial.dispose();
    this.channelMaterial.dispose();
    this.hazardMaterial.dispose();
    this.endPlatformMaterial.dispose();
    this.contactShadowMaterial.dispose();
    this.floorMaterial.dispose();
    this.floorLineMaterial.dispose();
    this.floorGuideMaterial.dispose();
    for (const [material, hooks] of this.groundHooks) {
      if (material.onBeforeCompile === hooks.compile) material.onBeforeCompile = hooks.previousCompile;
      if (material.customProgramCacheKey === hooks.key) material.customProgramCacheKey = hooks.previousKey;
      delete material.userData.musicGroundFogUniforms;
      material.needsUpdate = true;
    }
    this.groundHooks.clear();
    this.group.clear();
  }

  private createRowLabels() {
    if (typeof document === "undefined") return;
    for (let index = 0; index < 9; index++) {
      const canvas = document.createElement("canvas");
      canvas.width = 512;
      canvas.height = 96;
      const context = canvas.getContext("2d");
      if (!context) continue;
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      const material = new THREE.MeshBasicMaterial({
        map: texture, transparent: true, depthWrite: false, toneMapped: false,
      });
      const mesh = new THREE.Mesh(this.plane, material);
      mesh.name = `Music shelf row label ${index + 1}`;
      mesh.matrixAutoUpdate = false;
      mesh.visible = false;
      this.group.add(mesh);
      this.rowLabels.push({ canvas, context, texture, material, mesh, lane: null });
    }
  }

  /** Distance sorting changes plate ownership, not the text on a given lane.
   * Match all existing pixels before painting newcomers in either direction.
   * Keep mesh, material and draw order fixed; the nine images stay one-to-one. */
  private reuseRowImages(lanes: [number, Lane][]) {
    if (this.rowLabelFonts?.status === "loading") return;
    for (let index = 0; index < lanes.length; index++) {
      const lane = lanes[index][0], label = this.rowLabels[index];
      if (label.painted?.lane === lane) continue;
      const source = this.rowLabels.find(other => other.painted?.lane === lane &&
        other.canvas.width === label.canvas.width && other.canvas.height === label.canvas.height);
      if (!source) continue;
      [label.canvas, source.canvas] = [source.canvas, label.canvas];
      [label.context, source.context] = [source.context, label.context];
      [label.texture, source.texture] = [source.texture, label.texture];
      [label.painted, source.painted] = [source.painted, label.painted];
      label.material.map = label.texture;
      source.material.map = source.texture;
      // Revalidate font, size and color in drawRowLabel, including stale pixels
      // from a plate which was offscreen when a font finished loading.
      label.lane = source.lane = null;
    }
  }

  private drawRowLabel(label: RowLabel, lane: number | null, color: string) {
    const fontCount = this.rowLabelFonts?.size ?? 0;
    const fontsReady = this.rowLabelFonts?.status !== "loading";
    const painted = label.painted;
    if (fontsReady && painted?.fontsReady && painted.lane === lane && painted.color === color &&
      painted.width === label.canvas.width && painted.height === label.canvas.height &&
      painted.fontRevision === this.rowLabelFontVersion && painted.fontCount === fontCount) {
      label.lane = lane;
      return;
    }

    label.context.clearRect(0, 0, label.canvas.width, label.canvas.height);
    if (lane !== null) {
      label.context.fillStyle = color;
      label.context.font = "600 68px 'Archive Mono', 'Geist Mono', monospace";
      label.context.textAlign = "left";
      label.context.textBaseline = "middle";
      label.context.fillText(`ROW ${String(lane + 1).padStart(2, "0")}`, 12, 48, 492);
    }
    label.lane = lane;
    label.painted = { lane, color, width: label.canvas.width, height: label.canvas.height,
      fontRevision: this.rowLabelFontVersion, fontCount, fontsReady };
    label.texture.needsUpdate = true;
  }

  private writeBox(mesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material | THREE.Material[]>, index: number,
    x: number, y: number, z: number, dimensions: readonly [number, number, number], visible: boolean,
    rotation = this.identity, deployment?: DeploymentTransform) {
    this.position.set(x, y, z);
    this.scale.set(dimensions[0], dimensions[1] === 0 && dimensions[0] > 0 && dimensions[2] > 0 ? 1e-5 : dimensions[1], dimensions[2]);
    if (!visible) this.scale.set(0, 0, 0);
    this.matrix.compose(this.position, rotation, this.scale);
    if (deployment) this.applyDeployment(this.matrix, deployment.anchorX, deployment.anchorY, deployment.anchorZ,
      deployment.x, deployment.y, deployment.z);
    mesh.setMatrixAt(index, this.matrix);
  }

  private writePlane(mesh: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.Material>, index: number,
    x: number, y: number, z: number, dimensions: readonly [number, number], visible: boolean, vertical = false,
    deployment?: DeploymentTransform) {
    this.position.set(x, y, z);
    this.scale.set(dimensions[0], dimensions[1], 1);
    if (!visible) this.scale.set(0, 0, 0);
    this.matrix.compose(this.position, vertical ? this.identity : this.horizontal, this.scale);
    if (deployment) this.applyDeployment(this.matrix, deployment.anchorX, deployment.anchorY, deployment.anchorZ,
      deployment.x, deployment.y, deployment.z);
    mesh.setMatrixAt(index, this.matrix);
  }

  private applyDeployment(matrix: THREE.Matrix4, anchorX: number, anchorY: number, anchorZ: number,
    scaleX: number, scaleY: number, scaleZ: number) {
    if (scaleX >= 1 && scaleY >= 1 && scaleZ >= 1) return;
    // A collapsed single axis can leave visible faces with singular normals.
    // Keep only those area-bearing sheets invertible; fully stowed lines and
    // points retain their exact zero dimensions.
    if (scaleX > 0 && scaleY > 0) scaleZ = Math.max(1e-5, scaleZ);
    if (scaleX > 0 && scaleZ > 0) scaleY = Math.max(1e-5, scaleY);
    if (scaleY > 0 && scaleZ > 0) scaleX = Math.max(1e-5, scaleX);
    this.deploymentFromAnchor.makeTranslation(-anchorX, -anchorY, -anchorZ);
    this.deploymentScale.makeScale(scaleX, scaleY, scaleZ);
    this.deploymentToAnchor.makeTranslation(anchorX, anchorY, anchorZ);
    // Pre-multiply the instance transform so yawed/local geometry receives the
    // shelf's world-axis deformation without decomposing or scaling the wrong axis.
    matrix.premultiply(this.deploymentFromAnchor);
    matrix.premultiply(this.deploymentScale);
    matrix.premultiply(this.deploymentToAnchor);
  }

  private markUpdated(...meshes: THREE.InstancedMesh[]) {
    for (const mesh of meshes) this.appearance.finishRack(mesh);
  }
}

function sameShelfConfiguration(a: MusicSceneResourceUpdate, b: MusicSceneResourceUpdate): boolean {
  return a.width === b.width && a.depth === b.depth && a.floorY === b.floorY && a.rowSpacing === b.rowSpacing &&
    a.guideOriginX === b.guideOriginX && a.guideOriginZ === b.guideOriginZ && a.environment === b.environment &&
    a.environmentIntensity === b.environmentIntensity && a.slots.length === b.slots.length;
}

function sameShelfSlots(a: readonly MusicSceneSlot[], b: readonly MusicSceneSlot[]): boolean {
  if (a === b) return true;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x === y) continue;
    if (!x || !y || x.visible !== y.visible || x.x !== y.x || x.y !== y.y || x.z !== y.z ||
        x.row !== y.row || x.lane !== y.lane || x.alpha !== y.alpha || x.tint !== y.tint) return false;
    const p = x.assembly, q = y.assembly;
    if (p !== q && (!p || !q || p.laneX !== q.laneX || p.frontZ !== q.frontZ ||
        p.floorY !== q.floorY || p.rowRatio !== q.rowRatio)) return false;
  }
  return true;
}

function finiteSlot(slot: MusicSceneSlot): boolean {
  return Number.isFinite(slot.x) && Number.isFinite(slot.y) && Number.isFinite(slot.z) &&
    Number.isFinite(slot.row) && Number.isFinite(slot.lane);
}

function positive(value: number, fallback: number) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function clamp01(value: number) {
  return THREE.MathUtils.clamp(value, 0, 1);
}

function createWoodTexture() {
  const width = 256;
  const height = 64;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const seam = y % 32 < 1 ? -20 : 0;
    for (let x = 0; x < width; x++) {
      const grain = Math.sin(y * .31 + Math.sin(x * .045) * 1.7) * 6 + Math.sin(y * .9 + x * .012) * 2;
      const fleck = ((x * 17 + y * 31) % 13 === 0 ? -5 : 0) + seam;
      const offset = (y * width + x) * 4;
      data[offset] = clampByte(126 + grain + fleck);
      data[offset + 1] = clampByte(82 + grain * .72 + fleck * .66);
      data[offset + 2] = clampByte(49 + grain * .45 + fleck * .38);
      data[offset + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function clampByte(value: number) { return Math.max(0, Math.min(255, Math.round(value))); }
