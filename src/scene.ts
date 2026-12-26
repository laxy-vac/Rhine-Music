import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createArchiveLighting, type LightingLook } from "./archive-lighting";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { MusicSceneRenderPass } from "./music-scene-render-pass";
import { MusicSSAOPass } from "./music-ssao-pass";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { PlaybackGlassPass } from "./playback-glass";
import { BokehPass } from "three/addons/postprocessing/BokehPass.js";
import { SMAAPass } from "three/addons/postprocessing/SMAAPass.js";
import { contactKernelSize, normalizeQuality, shadowEffects, shadowMapSize, textureFiltering, transmissionScale, type RenderQuality } from "./render-quality";
import { applyTextureQuality, resizeQuality } from "./quality-renderer";
import { CardAppearance } from "./appearance";
import { configureInternalOptics } from "./internal-optics";
import { DecryptionController } from "./decryption";
import { archiveColumns, columnFiles, fileAtSlot, fileLocation, musicLibrary, records, slotStride } from "./data";
import { CoverAtlas, coverRecordForEntry } from "./cover-atlas";
import { MusicSelectionLighting } from "./music-lighting";
import { MusicCameraMotion, MusicPlacementMotion, MusicPresentation, musicArchiveOffset, musicArchiveTracksSettled, musicCinematicPose, musicExtractionAnchor } from "./music-camera";
import { MUSIC_CD_ASSET } from "./music-cd-asset";
import { MUSIC_MODEL, configureMusicGlass, musicAssemblyPart, normalizeMusicGeometry } from "./music-model";
import { isHiResAlbum } from "./hi-res";
import { setHiResGold, shadeHiResGold } from "./hi-res-gold";
import {
  cellKey,
  sameCell,
  selectionCell,
  fileAtCell,
  poolCell,
  visibleCell,
  LOOP_COLUMNS,
  LOOP_ROWS,
  MUSIC_LOOP_ROWS,
  COLUMN_SPACING,
  ROW_SPACING,
  type ArchiveCell,
  type ArchiveNavigation,
} from "./archive-loop";
import { labelMarkSvg } from "./brand";
import { albumDetailWidth, archiveFraming, swipeDirection } from "./viewport-layout";
import { assetUrl as publicAsset } from "./asset-url";
import { ThemeTransition } from "./theme-transition";
import { defaultMusicStyle, normalizeMusicStyle, stylePalette, type MusicStyle } from "./music-style";
import { getMusicCatalogOptions, getMusicCatalogVersion, getMusicCatalogFingerprint, getMusicFocusedEntry, getMusicEntryByKey } from "./music-catalog";
import { getMusicCatalogShelves, getMusicGroupPosition, getMusicLayoutSlots, peekMusicEntryLocation, peekMusicLaneKey } from "./music-catalog-shelves";
import { MUSIC_ARRAY_VIEW, MUSIC_SHELF_VIEW, musicArrayPosition, musicPointerDragThreshold, resolveMusicDisplayLayout } from "./music-display-layout";
import { musicArrayCompositionFrame } from "./music-layout-framing";
import { musicSpatialCell, musicSpatialEntry, musicSpatialSelectionCell, musicShelfPoolCell } from "./music-spatial-layout";
import { musicArraySnapCell, rebindMusicMatrix } from "./music-array-layout";
import { MusicSceneResources, type MusicSceneResourceUpdate, type MusicSceneSlot } from "./music-scene-resources";
import { defaultCaseSettings, normalizeCaseSettings, activeCaseAppearance, type CaseSettings } from "./case-settings";
import { registerShellLighting, setCaseAlbumOcclusion, setCaseGlassFrost } from "./case-materials";
import { createCaseModel, applyCaseAppearance, disposeCaseModel } from "./case-model";
import { getCaseLayout, minimalCaseLayout } from "./case-layout";
import { CaseAlbumInfo } from "./rhine-album-info";
import { paintArchiveLabel } from "./archive-label";
import { createCaseIllumination } from "./case-illumination";
import { qualitySelectionWave, qualityIdleGain, qualityWaveLimit, qualityPulseLimit } from "./quality-motion";
import { MusicArrayMotion, MusicArrayCaseMotion, arrayLaneAppearance, arrayNeighborLift, ARRAY_SELECTED_EXTRA_LIFT, ARRAY_SELECTED_BELL_LIFT } from "./music-array-motion";
import { EMPTY_ROW_ALPHA, FULL_ROW_ALPHA, MusicArrayAppearance } from "./music-array-appearance";
import { MusicArrayFadePass } from "./music-array-fade-pass";
import { MusicLayoutTransition, musicMatrixHeight, shelfEntryFrame, shelfEntryCamera, shelfEntryPose, musicGeometryPose, type LayoutSample, type CanonicalSlot } from "./music-layout-transition";
import { CLEAR as MATRIX_RACK_CLEAR } from "./music-layout-path";
import { shelfAssemblySlot, type ShelfSlotFrame } from "./music-shelf-deployment";
import { MusicMatrixDrag } from "./music-matrix-drag";
import { MusicInstanceDrawList } from "./music-instance-draw-list";
import { MusicReturnDraws } from "./music-return-draws";
import { MusicPartDrawSlots } from "./music-part-draw-slots";
import { MusicAffineBox3, setAffineBounds } from "./music-affine-box";
import { MatrixSamples, setRowMatrix } from "./music-scene-samples";
import { MusicInstanceTransforms } from "./music-instance-transforms";
import { MusicFrameViewport } from "./music-frame-viewport";
import { MusicInstanceShadows } from "./music-instance-shadows";
import { MusicShadowReach } from "./music-shadow-reach";
import { shadingOnly } from "./music-transmission-reuse";
import { MusicSharedDepthBokehPass } from "./music-shared-depth-bokeh";
import { MusicFrameSubmitQueue } from "./music-frame-submit-queue";
import { MusicFramePacer } from "./music-frame-pacer";
import { MusicPresentedCases } from "./music-presented-cases";
import { STATIC_TEXTURE_CACHE_PREFIX } from "./render-texture-cache";
import { hydrateRenderResources, rememberRenderCombination, scheduleRenderPreparation, registerRenderCacheClear } from "./render-resource-cache";
import {
  archiveWave,
  extraction,
  baselineSelectionWave,
  rippleEnvelope,
  settlingWave,
  damp,
  columnStrength,
  idleWave,
  cinematicField,
  INSPECTION_LIFT,
  returnStep,
} from "./motion";

const ease = (t: number) => {
  t = THREE.MathUtils.clamp(t, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
};
// Music browsing exposes a little more artwork; original archives and the
// reference animation keep their 0.4 preview height and existing camera path.
export const MUSIC_PREVIEW_LIFT = 0.9;
// Equal-height boxes clear the shelf after one box height plus a small gap.
// Keep the original archive/reference film's inspection height independent.
export const MUSIC_INSPECTION_LIFT = MUSIC_MODEL.height + 0.12;
const MUSIC_DETAIL_ELEVATION = THREE.MathUtils.degToRad(20);
const MUSIC_ALBUM_SWITCH_RATE = 9;

/** Three r183 writes vec4(edges, 0, 0) and samples only R/G. Keep half-float
 * filtering, the four-channel weight target and the final HDR blend unchanged. */
function configureEdgeBuffer(pass: SMAAPass, renderer: THREE.WebGLRenderer) {
  if (THREE.REVISION !== "183" || !renderer.extensions.has("EXT_color_buffer_float")) return;
  const { _edgesRT, _materialEdges, _materialWeights } = pass as SMAAPass & {
    _edgesRT?: THREE.WebGLRenderTarget;
    _materialEdges?: THREE.ShaderMaterial;
    _materialWeights?: THREE.ShaderMaterial;
  };
  const texture = _edgesRT?.texture;
  if (texture?.format === THREE.RGBAFormat && texture.type === THREE.HalfFloatType &&
      _materialEdges?.fragmentShader.includes("return vec4( edges, 0.0, 0.0 );") &&
      _materialWeights?.uniforms.tDiffuse?.value === texture &&
      _materialWeights.fragmentShader.includes("vec2 e = texture2D( edgesTex, texcoord ).rg;"))
    texture.format = THREE.RGFormat;
}

export class ArchiveScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  // The reference uses a long lens 72–140 units from the cassette. A 0.1 near
  // plane quantizes adjacent optical layers to the same depth (visible shimmer).
  // All visible foreground geometry is beyond 5; retain the framing and lens.
  readonly camera = new THREE.PerspectiveCamera(34, 16 / 9, 5, 300);
  private composer: EffectComposer;
  private scenePass: MusicSceneRenderPass;
  private playbackGlass?: PlaybackGlassPass;
  private arrayFade?: MusicArrayFadePass;
  private ao: MusicSSAOPass;
  private bokeh: MusicSharedDepthBokehPass;
  private readonly instanceDrawList = new MusicInstanceDrawList();
  private readonly partDrawSlots = new MusicPartDrawSlots();
  private readonly instanceTransforms = new MusicInstanceTransforms();
  private readonly frameViewport = new MusicFrameViewport();
  private readonly instanceShadows = new MusicInstanceShadows();
  private readonly shadowReach = new MusicShadowReach();
  private readonly drawSlots: number[] = [];
  private readonly visibleDrawSlots: number[] = [];
  private readonly shadowDrawSlots: number[] = [];
  private readonly drawBounds = new THREE.Box3();
  private readonly worldDrawBounds = new MusicAffineBox3();
  private readonly drawMatrix = new THREE.Matrix4();
  private readonly drawProjection = new THREE.Matrix4();
  private readonly drawFrustum = new THREE.Frustum();
  private readonly identityDrawMatrix = new THREE.Matrix4();
  private lastDrawCount = 0;
  private lastShadowDrawCount = 0;
  private instances: THREE.InstancedMesh[] = [];
  private caseHitProxy?: MusicPresentedCases;
  private caseIllumination = createCaseIllumination(this.scene);
  private hiResAlbums: boolean[] = [];
  private model = new THREE.Group();
  private appearance = new CardAppearance();
  private decryption = new DecryptionController();
  private cursor = new THREE.Vector2();
  private raycaster = new THREE.Raycaster();
  private readonly rowMatrix = new THREE.Matrix4();
  private readonly rowScale = new THREE.Vector3();
  private readonly returningPosition = new THREE.Vector3();
  private positions: THREE.Vector3[] = [];
  private poolRows = LOOP_ROWS;
  private get normalPoolCount() { return LOOP_COLUMNS * this.poolRows; }
  private get instanceCapacity() { return musicLibrary ? 729 : this.normalPoolCount; }
  private cells: ArchiveCell[] = [];
  private boundShelves?: ReturnType<typeof getMusicCatalogShelves>;
  private readonly boundKeys: string[] = [];
  private boundWindow?: { lane: number; row: number; columnSpacing: number; rowSpacing: number; count: number;
    flightOrigin?: ArchiveCell[] };
  private readonly boundRecords: number[] = [];
  private readonly boundCovers: (typeof records[number] | undefined)[] = [];
  private selectedCell: ArchiveCell = { lane: 2, row: 12 };
  private looping = false;
  private coordinateOrigin: ArchiveCell = { lane: 0, row: 0 };
  private lift = { value: 0, velocity: 0 };
  private rail = { value: 0, velocity: 0 };
  private arrayMotion = new MusicArrayMotion(MUSIC_ARRAY_VIEW.firstRow);
  private arrayCaseMotion = new MusicArrayCaseMotion();
  private arrayAppearance = new MusicArrayAppearance(new THREE.Color("#eae5e1"));
  private arrayInspectionRail = { value: 0, velocity: 0 };
  private arraySlotsInView = 6;
  private arrayFrameCache?: { key: string; span: number; effectiveSpan: number; availableWidth: number; visibleSlots: number };
  private hoveredEntryKey: string | undefined;
  private matrixHoverCell: ArchiveCell | undefined;
  private matrixHover = new Map<string, number>();
  private matrixDrag = new MusicMatrixDrag();
  private layoutTransition = new MusicLayoutTransition();
  private matrixPhysicalSelection?: { cell: ArchiveCell; fingerprint: string; version: number };
  private layoutWarmFrame = false;
  private approachingLayout = false;
  private layoutRackFrame?: MusicSceneResourceUpdate;
  private rackSlots: MusicSceneSlot[] = [];
  private motionGeometrySamples: { id?: string; cell: string; offset: number[]; entry?: string; position: number[]; scale: number[]; worldCenter: number[] }[] = [];
  private renderedCanonical: ReadonlyMap<string, CanonicalSlot> = new Map();
  private renderedSelection?: { cell: ArchiveCell; matrix: THREE.Matrix4 };
  private layoutCatalogFingerprint = "";
  private layoutFocusBounds?: { minX: number; maxX: number; minY: number; maxY: number };
  private shelfEntryPhase: string | undefined;
  private shelfEntryDeployment = 1;
  private shelfEntryVisibleHeight: number | undefined;
  private shelfEntryDeckY: number | undefined;
  private shoulder = { value: 12, velocity: 0 };
  private laneFocus = { value: 2, velocity: 0 };
  private columnCamera = { value: 0, velocity: 0 };
  private returnY: number | null = null;
  private canInspect = false;
  private clearance = 0;
  private pulseGain = 1;
  private idleGain = 0;
  private lastInteraction = 0;
  private scanTime = 29.1;
  private scanBlend = 0;
  private cameraAim = new THREE.Vector3();
  private musicCamera = new MusicCameraMotion();
  private musicPresentation = new MusicPresentation();
  private musicPlacement = new MusicPlacementMotion();
  // A detail-to-detail selection owns its lift independently of placement.
  // Keep that ownership through an interrupted return to avoid a height jump.
  private musicNavigationLift = false;
  private outgoing: {
    group: THREE.Group;
    instanced: boolean;
    slot: number;
    cell: ArchiveCell;
    lift: { value: number; velocity: number };
    returnY: number | null;
    clarity: number;
  }[] = [];
  // null reserves a cell for the separate hero/detail mesh. A transform moves
  // the entire existing instanced row, including its shadow, cover and badge.
  private readonly returnRows = new Map<string, THREE.Group | null>();
  private pulses: { row: number; lane: number; time: number }[] = [];
  // Rapid selections and their returns can lead or trail the visible pool by several screens.
  private readonly matrixSamples = new MatrixSamples(LOOP_COLUMNS, MUSIC_LOOP_ROWS, 3 * MUSIC_LOOP_ROWS);
  private pendingPulse: ArchiveCell | null = null;
  private selectedSlot = 76;
  private detail = 0;
  private targetDetail = 0;
  private reveal = 0;
  private targetReveal = 0;
  private last = 0;
  private pointer = new THREE.Vector2();
  private readonly cancelPointer: () => void;
  private dragging = false;
  private rotation = 0;
  private targetRotation = 0;
  private light: THREE.DirectionalLight;
  private floor: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private stars?: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private covers?: CoverAtlas;
  private rhineInfo?: CaseAlbumInfo;
  private selectionLighting?: MusicSelectionLighting;
  private readonly windowLightAnchor = new THREE.Vector3();
  private readonly focusPoint = new THREE.Vector3();
  private theme: "day" | "night" | "dusk" = "day";
  private themeWarmth = { value: 1 };
  private themeTransition?: ThemeTransition;
  private clock = 0;
  private loaded = false;
  private musicStyle: MusicStyle = { ...defaultMusicStyle };
  private sceneResources?: MusicSceneResources;
  private catalogView = false;
  private displayLayout = resolveMusicDisplayLayout("array", ["array"]);
  private displayCatalogVersion = -1;
  private arrayDetailWidthRatio = .65;
  onStyleError?: (message: string) => void;
  private labelCanvas = document.createElement("canvas");
  private labelTexture?: THREE.CanvasTexture;
  private labelMark = new Image();
  private reduced = false;
  private quality = normalizeQuality(undefined);
  private renderCombinationRevision = 0;
  private recordedRenderCombination = -1;
  private resourcePreparationEpoch = 0;
  private resourcePreparationCancels: (() => void)[] = [];
  private rowStep?: { epoch: number; time: number; direction: number; group: string; shelf: boolean };
  private readonly frameSubmitQueue: MusicFrameSubmitQueue;
  private readonly framePacer = new MusicFramePacer();
  // Direct deterministic renders draw unconditionally. Display frames leave
  // this undecided until the pose is ready and the GPU is about to be used.
  private archiveDrawingEnabled: boolean | undefined = true;
  private appliedQuality = "";
  private caseSettings = defaultCaseSettings();
  private caseGeometryKey = "";
  private caseRevision = 0;
  private caseLayout = structuredClone(minimalCaseLayout);
  private get inspectionLift() {
    return this.caseLayout.height + (this.shelfView ? MUSIC_SHELF_VIEW.inspectionGap : .12);
  }
  private smaa = new SMAAPass();
  private displayHeight = 0;
  private layoutKind = "";
  onSelect?: (index: number, cell?: ArchiveCell) => void;
  onOpenAlbum?: (index: number) => void;
  onHover?: (index: number | null) => void;
  onNavigate?: (axis: "row" | "lane", direction: number) => void;
  constructor(
    private container: HTMLElement,
    private readonly selectionPulse = baselineSelectionWave,
    private readonly deferSelectionPulse = false,
    private readonly lightingLook: LightingLook = "baseline",
  ) {
    this.renderer = new THREE.WebGLRenderer({
      // Fullscreen output has no geometric edges; MSAA is applied offscreen.
      antialias: false,
      alpha: false,
      // Only fullscreen output reaches the default framebuffer.
      depth: false,
      powerPreference: "high-performance",
    });
    this.frameSubmitQueue = new MusicFrameSubmitQueue(this.renderer.getContext() as WebGL2RenderingContext, this.renderer.domElement);
    // Avoid allocating a supersampled canvas before the saved sizes arrive.
    // resizeQuality owns both physical grids, with a renderer DPR of one.
    this.renderer.setSize(1, 1, false);
    this.renderer.info.autoReset = false;
    this.renderer.shadowMap.enabled = true;
    // r183 replaces deprecated PCFSoft with PCF on the first shadow draw.
    // Use the actual filter from the start so precompiled keys still match.
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.domElement.setAttribute(
      "aria-label",
      "三维研究档案阵列，可点击选择档案",
    );
    container.appendChild(this.renderer.domElement);
    this.scene.background = new THREE.Color("#eae5e1");
    this.scene.fog = new THREE.Fog("#eae5e1", 22, 47);
    this.light = createArchiveLighting(this.renderer, this.scene, lightingLook, musicLibrary);
    this.light.castShadow = true;
    Object.assign(this.light.shadow.camera, {
      left: -16,
      right: 16,
      top: 15,
      bottom: -15,
      near: 0.1,
      far: 45,
    });
    const shadowSize = Math.min(shadowMapSize, this.renderer.capabilities.maxTextureSize);
    this.light.shadow.mapSize.set(shadowSize, shadowSize);
    this.light.shadow.normalBias = lightingLook === "refined" ? 0.018 : 0.035;
    this.light.shadow.bias = lightingLook === "refined" ? -0.00012 : -0.0003;
    // PCF offsets are in texels. Match the previous 4 / 4096 penumbra
    // without quadrupling its width when the map is smaller.
    this.light.shadow.radius = shadowSize / 1024;
    const floor = this.floor = new THREE.Mesh(
      new THREE.PlaneGeometry(200, 200),
      new THREE.MeshStandardMaterial({ color: "#d8c9b9", roughness: 0.95 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -4.63;
    floor.receiveShadow = true;
    this.scene.add(floor);
    const starPositions: number[] = [];
    let seed = 417;
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < 140; i++) starPositions.push(random() * 2 - 1, random() * 2 - 1, 0);
    const starGeometry = new THREE.BufferGeometry();
    starGeometry.setAttribute("position", new THREE.Float32BufferAttribute(starPositions, 3));
    this.stars = new THREE.Points(starGeometry, new THREE.PointsMaterial({ color: "#dbeaff", size: 1.5, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, fog: false }));
    this.stars.visible = false;
    this.stars.frustumCulled = false;
    this.scene.add(this.stars);
    this.camera.position.set(-62.26, 35.98, 43.28);
    this.cameraAim.set(-0.5, 1.1, 0.4);
    this.camera.fov = 6.15;
    this.camera.lookAt(this.cameraAim);
    this.composer = new EffectComposer(this.renderer);
    this.scenePass = new MusicSceneRenderPass(this.renderer, this.scene, this.camera, musicLibrary);
    this.composer.addPass(this.scenePass);
    this.ao = new MusicSSAOPass(
      this.scene,
      this.camera,
      container.clientWidth,
      container.clientHeight,
      contactKernelSize,
    );
    this.ao.adaptiveSampling = musicLibrary;
    if (musicLibrary) this.ao.auxiliaryShells = () => this.instances;
    this.ao.kernelRadius = lightingLook === "refined" ? 0.44 : 0.38;
    this.ao.minDistance = 0.001;
    this.ao.maxDistance = 0.09;
    this.composer.addPass(this.ao);
    this.bokeh = new MusicSharedDepthBokehPass(this.scene, this.camera, {
      focus: 25,
      aperture: 0.0018,
      maxblur: 0.011,
    });
    this.bokeh.adaptiveSampling = musicLibrary;
    // AO and bokeh see the same posed scene/camera, also during transitions.
    // The pass validates full-resolution depth and falls back when AO is off
    // or reduced in size; packed-depth rounding and line/point coverage stay intact.
    this.bokeh.setDepthSource(() => ({ target: this.ao.normalRenderTarget,
      eligible: musicLibrary && this.ao.enabled }));
    this.composer.addPass(this.bokeh);
    if (musicLibrary) configureEdgeBuffer(this.smaa, this.renderer);
    this.smaa.enabled = false;
    this.composer.addPass(this.smaa);
    this.composer.addPass(musicLibrary ? this.playbackGlass = new PlaybackGlassPass() : new OutputPass());
    if (musicLibrary) {
      this.arrayFade = new MusicArrayFadePass(this.scene, this.camera, this.arrayAppearance, this.scenePass.scalarMask);
      this.scenePass.arrayFade = this.arrayFade;
      this.composer.addPass(this.arrayFade);
    }
    const weakScene = new WeakRef(this);
    let removeCacheListener = () => {};
    removeCacheListener = registerRenderCacheClear(() => {
      const scene = weakScene.deref();
      if (!scene) { removeCacheListener(); return; }
      scene.resourcePreparationEpoch++;
      scene.boundShelves = undefined;
      for (const cancel of scene.resourcePreparationCancels) cancel();
      scene.resourcePreparationCancels = [];
      scene.rhineInfo?.clearPreparedSelections();
      scene.covers?.clearPreparedSelections();
      scene.renderCombinationRevision++;
    });
    this.cancelPointer = this.bindPointer();
  }
  attachPlaybackGlass(host: HTMLElement) {
    this.playbackGlass?.attach(host, this.renderer.domElement);
  }
  async load(assetUrl = publicAsset(musicLibrary ? MUSIC_CD_ASSET : "assets/archive-cassette.glb")) {
    await hydrateRenderResources(STATIC_TEXTURE_CACHE_PREFIX);
    if (!musicLibrary) {
      this.labelMark.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(labelMarkSvg)}`;
      await this.labelMark.decode();
    }
    const gltf = await new GLTFLoader().loadAsync(
      assetUrl,
    );
    gltf.scene.updateMatrixWorld(true);
    const meshes: THREE.Mesh[] = [];
    gltf.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) meshes.push(o);
    });
    this.poolRows = musicLibrary ? MUSIC_LOOP_ROWS : LOOP_ROWS;
    const count = this.instanceCapacity;
    if (musicLibrary) {
      const geometry = new THREE.BoxGeometry(MUSIC_MODEL.width, MUSIC_MODEL.height, .26);
      geometry.translate(0, MUSIC_MODEL.center.y, -.04);
      this.caseHitProxy = new MusicPresentedCases(geometry, count);
    }
    for (let index = 0; index < this.normalPoolCount; index++) {
      const cell = poolCell(index, this.poolRows);
      this.cells.push(cell);
      this.positions.push(this.cellPosition(cell));
    }
    for (const mesh of meshes) {
      const geom = mesh.geometry
        .clone()
        .applyMatrix4(mesh.matrixWorld)
        .scale(1, 1, 1);
      if (musicLibrary) normalizeMusicGeometry(geom);
      const source = mesh.material as THREE.MeshStandardMaterial;
      const name = source.name.replace(/\.\d+$/, "");
      const mat = musicLibrary
        ? new THREE.MeshPhysicalMaterial({ name: source.name, side: source.side })
        : source.clone() as THREE.MeshPhysicalMaterial;
      mat.envMapIntensity = 0.6;
      if (name === "Frosted_Polymer") {
        mat.color.set("#fffdfa");
        mat.transmission = 0.9;
        mat.thickness = 0.12;
        mat.roughness = 0.21;
        mat.ior = 1.46;
        mat.attenuationColor = new THREE.Color("#eee6df");
        mat.attenuationDistance = 2;
      }
      if (name === "Internal_Ceramic") {
        mat.color.set(this.lightingLook === "refined" ? "#c4baae" : "#c7beb6");
        mat.roughness = 0.6;
      }
      if (name === "Printed_Label") mat.color.set("#eae5dc");
      if (name === "Ivory_Edges") {
        mat.color.set("#f0e7df");
        mat.roughness = 0.31;
        mat.transmission = 0.65;
        mat.thickness = 0.04;
      }
      if (name === "Optical_Diffuser") {
        mat.color.set("#e2dad4");
        mat.transmission = 0;
        mat.roughness = 0.7;
      }
      if (name === "Subsurface_Optics") {
        mat.color.set(this.lightingLook === "refined" ? "#b9a796" : "#b9aba1");
        mat.roughness = 0.48;
        mat.metalness = 0.05;
      }
      if (name === "Optical_Edges") {
        // Internal refractive shoulders must be in the opaque capture: WebGL's
        // screen-space transmission cannot recursively sample another glass mesh.
        mat.transmission = 0;
        mat.color.set(this.lightingLook === "refined" ? "#d8c7b5" : "#d4c7be");
        mat.roughness = 0.26;
        mat.metalness = 0.08;
      }
      if (musicLibrary) configureMusicGlass(name, mat);
      configureInternalOptics(name, mat);
      if (name === "Carbon_Ink") continue;
      const selectedMesh = new THREE.Mesh(geom, mat);
      selectedMesh.userData.surface = name;
      selectedMesh.userData.musicShell = musicLibrary;
      selectedMesh.castShadow = name === "Optical_Diffuser";
      selectedMesh.receiveShadow = true;
      this.model.add(selectedMesh);
      // Only the shell, edge and fasteners remain visible within tightly packed rows.
      // Keep sub-millimetre optical/typographic geometry on the extracted cassette.
      if (
        ![
          "Frosted_Polymer",
          "Ivory_Edges",
          "Titanium_Fasteners",
          "Index_Inlay",
          "Optical_Diffuser",
        ].includes(name)
      ) {
        this.appearance.register(name, mat);
        continue;
      }
      const arrayMat = mat.clone();
      if (name === "Frosted_Polymer") {
        arrayMat.transmission = 0.78;
        if (this.lightingLook === "refined") {
          // Longer oblique paths pick up the warm body tint, while the thin
          // edges and the extracted clear cover retain a brighter response.
          arrayMat.thickness = 0.28;
          arrayMat.attenuationColor.set("#d4c7b4");
          arrayMat.attenuationDistance = 1.2;
        }
        arrayMat.transparent = false;
        arrayMat.color.set("#fff7ed");
        arrayMat.onBeforeCompile = (shader) => {
          shader.uniforms.archiveWarmth = this.themeWarmth;
          shader.vertexShader =
            "varying float vPanelHeight;\n" + shader.vertexShader;
          shader.vertexShader = shader.vertexShader.replace(
            "#include <begin_vertex>",
            "#include <begin_vertex>\nvPanelHeight = position.y / 3.7;",
          );
          shader.fragmentShader =
            "varying float vPanelHeight;\nuniform float archiveWarmth;\n" + shader.fragmentShader;
          if (!musicLibrary) shader.fragmentShader = shader.fragmentShader.replace(
            "#include <color_fragment>",
            "#include <color_fragment>\ndiffuseColor.rgb *= mix(mix(vec3(0.68, 0.76, 0.86), vec3(1.0), smoothstep(0.1, 1.0, vPanelHeight)), mix(vec3(0.40, 0.30, 0.20), vec3(1.0, 0.98, 0.94), smoothstep(0.1, 1.0, vPanelHeight)), archiveWarmth);",
          );
        };
        arrayMat.roughness = 0.28;
        arrayMat.clearcoat = 0.3;
        arrayMat.clearcoatRoughness = 0.25;
      }
      if (name === "Optical_Diffuser") arrayMat.color.set(musicLibrary ? "#cbb69c" : "#806447");
      if (name === "Ivory_Edges") {
        arrayMat.transmission = 0;
        arrayMat.color.set(
          this.lightingLook === "refined" ? "#dcc9b0" : "#fff5e9",
        );
        arrayMat.roughness = 0.38;
      }
      if (name === "Index_Inlay") {
        arrayMat.color.set("#e4d6c5");
        arrayMat.metalness = 0.05;
      }
      if (musicLibrary) {
        configureMusicGlass(name, arrayMat);
        const baseCompile = arrayMat.onBeforeCompile;
        arrayMat.onBeforeCompile = (shader, renderer) => {
          baseCompile.call(arrayMat, shader, renderer);
          this.selectionLighting?.shade(shader, name);
          if (name === "Ivory_Edges") shadeHiResGold(shader);
        };
        arrayMat.customProgramCacheKey = () => `music-guided-glass-${name}-hires-gold-v1`;
      }
      this.appearance.register(name, mat, arrayMat);
      const inst = new THREE.InstancedMesh(geom, arrayMat, count);
      if (musicLibrary && name === "Ivory_Edges") {
        geom.setAttribute("hiResAlbum", new THREE.InstancedBufferAttribute(new Float32Array(count), 1).setUsage(THREE.DynamicDrawUsage));
        inst.userData.hiResRail = true;
      }
      inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      inst.castShadow = name === "Optical_Diffuser";
      inst.receiveShadow = true;
      inst.frustumCulled = false;
      this.instances.push(inst);
      this.scene.add(inst);
    }
    const filtering = textureFiltering(this.renderer.capabilities.getMaxAnisotropy());
    this.covers = new CoverAtlas(count, this.renderer.capabilities.maxTextureSize, filtering, this.selectionLighting);
    this.scene.add(this.covers.array);
    this.scene.add(this.covers.arrayInsert);
    this.model.add(this.covers.selected);
    this.model.add(this.covers.selectedInsert);
    if (!musicLibrary) {
      this.labelCanvas.width = 1024;
      this.labelCanvas.height = 440;
      this.labelTexture = new THREE.CanvasTexture(this.labelCanvas);
      this.labelTexture.colorSpace = THREE.SRGBColorSpace;
      this.labelTexture.anisotropy = filtering;
      const label = new THREE.Mesh(
        new THREE.PlaneGeometry(0.99, 0.46),
        new THREE.MeshBasicMaterial({
          map: this.labelTexture,
          toneMapped: false,
          transparent: true,
          depthWrite: false,
        }),
      );
      label.position.set(-1.36, 3.04, 0.255);
      label.userData.printedLabel = true;
      this.model.add(label);
    }
    this.appearance.prepare(this.model);
    this.appearance.apply(this.model, 0);
    if (!musicLibrary) this.drawLabel(0);
    this.scene.add(this.model);
    // Logical slots retain their own stride; they are not display-pool indices.
    this.model.position.copy(this.cellPosition(this.selectedCell));
    this.loaded = true;
    if (musicLibrary) await this.refreshLibrary();
    this.setTheme(this.theme);
    if (musicLibrary) this.setMusicStyle(this.musicStyle);
  }

  /** Call after setMusicAlbums; reuse the allocated display pool and cover atlas. */
  async refreshLibrary(selectedIndex = 0, { waitForCover = true } = {}) {
    if (!this.loaded || !this.covers) return;
    this.boundShelves = undefined;
    this.cancelPointer();
    if (this.caseHitProxy) this.caseHitProxy.count = 0;
    this.musicPresentation.request("hidden");
    this.musicCamera = new MusicCameraMotion();
    this.musicPlacement = new MusicPlacementMotion();
    this.musicNavigationLift = false;
    this.targetDetail = this.detail = 0;
    for (const old of this.outgoing) { this.scene.remove(old.group); this.appearance.dispose(old.group); }
    this.outgoing = [];
    this.resourcePreparationEpoch++;
    this.covers.reset();
    const hasAlbums = musicLibrary && records.length > 0;
    this.covers.setVisibility(hasAlbums, hasAlbums);
    this.model.visible = records.length > 0;
    for (const inst of this.instances) inst.visible = records.length > 0;
    for (const child of this.model.children) {
      // Music uses only the shared thin shell and its independent surface print.
      if (child.userData.surface) child.visible = !musicLibrary || child.userData.surface !== "Printed_Label";
      if (child.userData.printedLabel) child.visible = !musicLibrary;
    }
    this.syncCaseAlbumOcclusion();
    const index = Math.max(0, Math.min(records.length - 1, selectedIndex));
    const location = fileLocation(index);
    this.selectedSlot = location.slot;
    this.selectedCell = this.catalogView
      ? musicSpatialSelectionCell(index, { lane: 2, row: 12 }, this.shelfView)
      : { lane: location.lane, row: location.row };
    this.coordinateOrigin = { lane: 0, row: 0 };
    this.lift = { value: 0, velocity: 0 };
    this.rotation = this.targetRotation = 0;
    this.returnY = null;
    this.pulses = [];
    this.pendingPulse = null;
    this.shoulder = { value: this.selectedCell.row, velocity: 0 };
    this.laneFocus = { value: this.selectedCell.lane, velocity: 0 };
    this.columnCamera = { value: this.cellPosition(this.selectedCell).x, velocity: 0 };
    this.refreshHiRes();
    // The atlas installs a placeholder synchronously and guards late decodes
    // by generation. Only startup needs a painted cover before warmup.
    const cover = this.covers.select(this.selectedCell.foobarTrackId && this.selectedCell.foobarEntryKey
      ? coverRecordForEntry(getMusicEntryByKey(this.selectedCell.foobarEntryKey), records[index]) : records[index]);
    if (waitForCover) await cover;
    else void cover.catch(error => this.onStyleError?.((error as Error).message));
  }

  /** Metadata-only changes update finishes without moving the camera or cover. */
  refreshHiRes() {
    this.hiResAlbums = records.map(record => isHiResAlbum(record.album));
    setHiResGold(this.model, this.hiResAlbums[fileAtSlot(this.selectedSlot)] ?? false);
    for (const old of this.outgoing) setHiResGold(old.group, this.hiResAlbums[fileAtSlot(old.slot)] ?? false);
    this.rhineInfo?.refresh();
    this.syncRhineAlbumInfo();
  }

  enableSelectionLighting() {
    this.selectionLighting ??= new MusicSelectionLighting(this.scene);
    this.appearance.musicLighting = this.selectionLighting;
    this.softenMusicContactShadows();
    this.setTheme(this.theme);
  }

  private softenMusicContactShadows() {
    this.light.shadow.intensity = 0.32;
    this.ao.kernelRadius = 0.18;
    this.ao.maxDistance = 0.035;
    // SSAO assumes opaque solids. Thin transmitting cases need only a soft
    // contact cue: bound the darkest AO multiplier to 0.78, not solid black.
    this.ao.copyMaterial.fragmentShader = this.ao.copyMaterial.fragmentShader.replace(
      "gl_FragColor = opacity * texel;",
      "gl_FragColor = vec4(mix(vec3(1.0), texel.rgb, 0.22), texel.a);",
    );
    this.ao.copyMaterial.needsUpdate = true;
  }

  setTheme(theme: "day" | "night" | "dusk", animate = false) {
    this.renderCombinationRevision++;
    this.theme = theme;
    // A new request samples the currently rendered colors/intensities. It
    // replaces the previous targets without finishing the previous transition.
    const targets = new ThemeTransition();
    targets.number(this.themeWarmth, "value", theme === "day" ? 1 : 0);
    const background = theme === "night" ? "#07111f" : theme === "dusk" ? "#b9c7cc" : "#eae5e1";
    targets.color(this.scene.background as THREE.Color, background);
    targets.color((this.scene.fog as THREE.Fog).color, background);
    targets.color(this.floor.material.color, theme === "night" ? "#0b1828" : theme === "dusk" ? "#a6b8c0" : "#d8c9b9");
    targets.number(this.renderer, "toneMappingExposure", theme === "night" ? 1.08 : 1.05);
    targets.number(this.scene, "environmentIntensity", theme === "night" ? .68 : .48);
    targets.color(this.light.color, theme === "night" ? "#e5f0ff" : theme === "dusk" ? "#eff8ff" : "#fff7ed");
    targets.number(this.light, "intensity", theme === "night" ? 1.7 : 1.4);
    for (const child of this.scene.children) if (child instanceof THREE.HemisphereLight) {
      targets.color(child.color, theme === "night" ? "#e2eeff" : "#fffaf5");
      targets.color(child.groundColor, theme === "night" ? "#56708c" : theme === "dusk" ? "#718898" : "#b4a18c");
      targets.number(child, "intensity", theme === "night" ? .9 : .65);
    }
    if (this.stars) targets.number(this.stars.material, "opacity", theme === "night" ? .6 : 0);
    this.appearance.setTheme(theme, targets);
    this.selectionLighting?.setTheme(theme, this.light, targets, this.musicStyle.caseStyle);
    this.sceneResources?.setStyle(this.musicStyle, theme === "night", stylePalette(this.musicStyle, theme === "night" ? "night" : "day"));
    this.sceneResources?.applyGroundFinish(this.floor.material);
    applyTextureQuality(this.floor, this.renderer);
    this.themeTransition = animate && !this.reduced && musicLibrary ? targets : undefined;
    if (!this.themeTransition) targets.finish();
    this.syncThemeStars();
  }

  private syncThemeStars() {
    if (this.stars) this.stars.visible = this.stars.material.opacity > 0;
  }

  private get shelfView() { return musicLibrary && this.displayLayout.canvas === "shelf"; }
  /** A fixed front lip anchors all new racks; selection scrolls only its own rack. */
  private arrayComposition(shelfRowSpacing = this.spatialSpacing.row) {
    const viewport = this.frameViewport.read(this.container);
    const width = Math.max(1, viewport.width), height = Math.max(1, viewport.height);
    const availableWidth = width;
    const bounds = this.caseLayout.bounds;
    const compact = viewport.compact;
    const key = `${width}|${height}|${availableWidth}|${this.musicStyle.arrayScale}|${bounds.min}|${bounds.max}|${shelfRowSpacing}|${compact}`;
    if (this.arrayFrameCache?.key === key) return this.arrayFrameCache;
    return this.arrayFrameCache = { key, ...musicArrayCompositionFrame(width, height, availableWidth,
      this.musicStyle.arrayScale, shelfRowSpacing, bounds, this.caseLayout.center, compact) };
  }
  private get spatialSpacing() {
    return this.shelfView
      ? { column: -Math.max(MUSIC_SHELF_VIEW.columnSpacing, this.caseLayout.width + .5), row: -Math.max(MUSIC_SHELF_VIEW.rowSpacing, this.caseLayout.depth + .2) }
      : musicLibrary && !this.displayLayout.grid
        ? { column: -COLUMN_SPACING, row: -ROW_SPACING }
        : { column: COLUMN_SPACING, row: ROW_SPACING };
  }
  get musicDisplayLayout() { return { ...this.displayLayout }; }

  /** A long jump or free pan can leave the selected occurrence outside the
   * live window. Keep populating the ordinary scrolling pool until it can
   * supply BOTH the selection and neighbours to the fixed flight plan. */
  get layoutHandoffReady() {
    if (!this.musicArchiveInteractive || this.reduced || this.displayLayout.grid || !this.model.visible) return true;
    // GRID and a rebuilt catalog can still have the previous pool's matrices
    // after their camera springs have been rebound. Only the regular draw
    // publishes a picking pool; an in-flight reversal bypasses this gate above.
    if (this.matrixDrag.moving || !this.caseHitProxy?.count || this.displayCatalogVersion !== getMusicCatalogVersion()) return false;
    const target = this.cellPosition(this.selectedCell), spacing = this.spatialSpacing;
    // The 48-row pool has two dozen rows of headroom on each side. Let
    // normal continuous selection finish its few remaining steps in the
    // alignment phase itself. A true jump must first refill the near window.
    const approachRows = Math.min(6, Math.floor(this.poolRows / 8));
    return Math.abs(target.x - this.columnCamera.value) <= Math.abs(spacing.column) * .75 &&
      (this.shelfView || Math.abs(target.z + this.rail.value - MUSIC_ARRAY_VIEW.inspectionZ) <= Math.abs(spacing.row) * approachRows);
  }

  setLayoutApproach(active: boolean) { this.approachingLayout = active; }

  private syncViewCanvases() {
    this.renderer.domElement.style.opacity = "1";
    this.renderer.domElement.style.pointerEvents = "";
    this.playbackGlass?.setSceneComposite(this.musicStyle.design === "rhine");
  }

  private recordAtCell(cell: ArchiveCell) {
    if (this.layoutTransition.active && cell.foobarEntryKey)
      return getMusicEntryByKey(cell.foobarEntryKey)?.recordIndex ?? -1;
    return this.catalogView ? musicSpatialEntry(cell, this.shelfView)?.recordIndex ?? -1 : fileAtCell(cell);
  }

  /** Rebind display coordinates without rebuilding the album's information panel. */
  private syncDisplayCatalog() {
    this.displayCatalogVersion = getMusicCatalogVersion();
    this.boundShelves = undefined;
    this.covers?.cancelParkedNeighbors();
    this.covers?.prepareRoutePrints();
    if (this.caseHitProxy) this.caseHitProxy.count = 0;
    this.resourcePreparationEpoch++;
    const index = fileAtSlot(this.selectedSlot);
    const matrixReference = !this.shelfView && !this.displayLayout.grid &&
      this.matrixPhysicalSelection?.fingerprint === this.catalogMotionFingerprint()
      ? this.matrixPhysicalSelection.cell : this.selectedCell;
    this.selectedCell = this.catalogView
      ? musicSpatialSelectionCell(index, matrixReference, this.shelfView)
      : { lane: fileLocation(index).lane, row: fileLocation(index).row };
    this.coordinateOrigin = { lane: 0, row: 0 };
    for (const old of this.outgoing) { this.scene.remove(old.group); this.appearance.dispose(old.group); }
    this.outgoing = [];
    this.pulses = [];
    this.pendingPulse = null;
    this.hoveredEntryKey = undefined;
    this.matrixHoverCell = undefined;
    this.matrixHover.clear();
    this.cancelPointer();
    this.arrayCaseMotion.clear();
    const chosen = this.cellPosition(this.selectedCell);
    this.shoulder = { value: this.selectedCell.row, velocity: 0 };
    this.laneFocus = { value: this.selectedCell.lane, velocity: 0 };
    this.columnCamera = { value: chosen.x, velocity: 0 };
    this.rail = { value: -2.17 - chosen.z, velocity: 0 };
    if (this.shelfView) {
      this.arraySlotsInView = this.arrayComposition().visibleSlots;
      this.arrayMotion.bind(getMusicCatalogShelves().map(shelf => shelf.id), this.selectedCell.lane, this.selectedCell.row, true, this.arraySlotsInView);
      if (!this.musicPresentation.holdsDetail) this.rail.value = this.arrayMotion.rail(this.selectedCell.lane,
        this.spatialSpacing.row, MUSIC_ARRAY_VIEW.centerRow, MUSIC_ARRAY_VIEW.inspectionZ);
      this.arrayInspectionRail = { ...this.rail };
    }
    const visible = records.length > 0 && (!this.catalogView || getMusicCatalogShelves().length > 0);
    this.model.visible = visible;
    for (const inst of this.instances) inst.visible = visible;
    this.covers?.setVisibility(visible, visible);
    this.rhineInfo?.setVisibility(visible);
    if (visible && this.covers) {
      const entry = this.selectedCell.foobarEntryKey ? getMusicEntryByKey(this.selectedCell.foobarEntryKey) : undefined;
      void this.covers.select(coverRecordForEntry(entry, records[index]));
    }
  }

  /** Catalog layout is independent of the selected theme. */
  setMusicStyle(value: MusicStyle, _animate = false) {
    this.renderCombinationRevision++;
    if (this.layoutTransition.active && this.catalogMotionFingerprint() !== this.layoutCatalogFingerprint) this.clearLayoutTransition();
    const previousView = this.catalogView;
    const previousCanvas = this.displayLayout.canvas;
    const previousGrid = this.displayLayout.grid;
    const previousDesign = this.musicStyle.design;
    const previousScheme = this.musicStyle.scheme;
    const previousFloor = this.musicStyle.floor;
    const nextLayout = resolveMusicDisplayLayout(getMusicCatalogOptions().layout, ["shelf", "array", "grid"]);
    const morph = this.loaded && this.catalogView && !this.reduced && this.reveal > .8 &&
      !this.musicPresentation.holdsDetail && this.detail < .01 && previousDesign === value.design &&
      previousCanvas !== nextLayout.canvas && !this.displayLayout.grid && !nextLayout.grid;
    if (morph) {
      if (!this.layoutTransition.retarget(nextLayout.canvas === "shelf")) this.beginLayoutTransition(nextLayout.canvas === "shelf");
      else if (this.layoutTransition.settled) this.clearLayoutTransition();
    }
    else if (nextLayout.grid || previousDesign !== value.design) this.clearLayoutTransition();
    this.musicStyle = normalizeMusicStyle(value);
    this.displayLayout = nextLayout;
    // All music layouts resolve public entry identities; only the array wraps.
    this.catalogView = musicLibrary;
    if (musicLibrary && this.loaded && !this.sceneResources) {
      this.sceneResources = new MusicSceneResources(this.positions.length, this.arrayAppearance);
      this.scene.add(this.sceneResources.group);
    }
    this.sceneResources?.setStyle(this.musicStyle, this.theme === "night", stylePalette(this.musicStyle, this.theme === "night" ? "night" : "day"));
    this.sceneResources?.applyGroundFinish(this.floor.material);
    applyTextureQuality(this.floor, this.renderer);
    if (this.sceneResources) applyTextureQuality(this.sceneResources.group, this.renderer);
    this.syncViewCanvases();
    if (previousView !== this.catalogView || previousCanvas !== this.displayLayout.canvas || previousGrid !== this.displayLayout.grid)
      this.syncDisplayCatalog();
    if (morph) {
      // The captured origin already includes any unfinished entrance offset.
      // Pin the target to the resting rail, also after the flight is released.
      this.reveal = this.targetReveal = 1;
      this.lift = { value: this.shelfView ? ARRAY_SELECTED_EXTRA_LIFT : MUSIC_PREVIEW_LIFT, velocity: 0 };
      this.scanBlend = this.idleGain = 0;
    }
    if (previousView !== this.catalogView || previousDesign !== this.musicStyle.design || previousScheme !== this.musicStyle.scheme ||
      previousFloor !== this.musicStyle.floor)
      this.setTheme(this.theme, _animate);
  }

  private beginLayoutTransition(toShelf: boolean) {
    const samples: LayoutSample[] = [];
    const selected = this.selectedCell, spacing = this.spatialSpacing;
    const selectedPosition = this.cellPosition(selected);
    const slotPosition = new THREE.Vector3();
    const floor = MUSIC_ARRAY_VIEW.floorY;
    const arrayBase = .025 + .04 * Math.max(Math.abs(this.caseLayout.bounds.min[2]), Math.abs(this.caseLayout.bounds.max[2])) +
      .001 * Math.max(Math.abs(this.caseLayout.bounds.min[1]), Math.abs(this.caseLayout.bounds.max[1]));
    const restField = (row: number, lane: number) => this.shelfView
      ? arrayBase + (lane === selected.lane ? arrayNeighborLift(row - selected.row, this.quality.wave) : 0)
      : musicMatrixHeight(settlingWave(row - selected.row, 26.56) * columnStrength(lane, selected.lane), this.caseLayout.bounds);
    const restMatrix = (cell: ArchiveCell, hero = false) => {
      const position = this.cellPosition(cell, slotPosition, spacing);
      const rail = this.shelfView ? cell.lane === selected.lane
        ? MUSIC_ARRAY_VIEW.inspectionZ - (this.arrayMotion.targetRow(selected.row, this.arraySlotsInView) - MUSIC_ARRAY_VIEW.centerRow) * spacing.row
        : this.arrayMotion.rail(cell.lane, spacing.row, MUSIC_ARRAY_VIEW.centerRow, MUSIC_ARRAY_VIEW.inspectionZ)
        : MUSIC_ARRAY_VIEW.inspectionZ - selectedPosition.z;
      const height = restField(cell.row, cell.lane) + (hero ? this.shelfView ? ARRAY_SELECTED_EXTRA_LIFT : MUSIC_PREVIEW_LIFT : 0);
      const slope = this.shelfView || hero ? 0 :
        (restField(cell.row + .5, cell.lane) - restField(cell.row - .5, cell.lane)) * .024 * Math.sign(spacing.row);
      const matrix = new THREE.Matrix4();
      setRowMatrix(matrix, position.x - selectedPosition.x, floor + height, position.z + rail, slope, 1);
      return matrix;
    };
    // Only inspection groups own separate geometry. A browsing return already
    // has the correct pose AND row fade in its instance, even on a receding lane.
    const visibleReturning = this.outgoing.filter(old => !old.instanced && old.group.visible);
    const returning = new Map<string, THREE.Matrix4>(visibleReturning.map(old => {
      old.group.updateMatrix();
      return [`${cellKey(old.cell)}|${old.cell.foobarEntryKey ?? ""}`, old.group.matrix.clone()] as const;
    }));
    for (let i = 0; i < this.cells.length; i++) {
      if (!this.cells[i].foobarEntryKey || !this.instances[0]) continue;
      const matrix = new THREE.Matrix4(); this.instances[0].getMatrixAt(i, matrix);
      const color = this.instances[0].instanceColor;
      const oldHero = this.renderedSelection && sameCell(this.cells[i], this.renderedSelection.cell) &&
        this.cells[i].foobarEntryKey === this.renderedSelection.cell.foobarEntryKey;
      const returningCase = returning.size ? returning.get(`${cellKey(this.cells[i])}|${this.cells[i].foobarEntryKey}`) : undefined;
      if (oldHero) matrix.copy(this.renderedSelection!.matrix);
      else if (returningCase) matrix.copy(returningCase);
      samples.push({ cell: this.cells[i], matrix, restMatrix: restMatrix(this.cells[i],
        sameCell(this.cells[i], selected) && this.cells[i].foobarEntryKey === selected.foobarEntryKey),
        alpha: oldHero || returningCase ? 1 : color ? color.getX(i) - 1 : 1, tint: oldHero || returningCase ? 0 : color ? color.getY(i) - 1 : 0 });
    }
    const captured = new Set(returning.size ? samples.map(sample => `${cellKey(sample.cell)}|${sample.cell.foobarEntryKey ?? ""}`) : []);
    for (const old of visibleReturning) {
      const id = `${cellKey(old.cell)}|${old.cell.foobarEntryKey ?? ""}`;
      if (!old.cell.foobarEntryKey || captured.has(id)) continue;
      samples.push({ cell: { ...old.cell }, matrix: returning.get(id)!.clone(), restMatrix: restMatrix(old.cell), alpha: 1, tint: 0 });
      captured.add(id);
    }
    this.model.updateMatrix();
    const selectedSample = samples.find(sample => sameCell(sample.cell, selected) && sample.cell.foobarEntryKey === selected.foobarEntryKey);
    const actualSelected = selectedSample?.matrix ?? this.model.matrix;
    this.layoutTransition.begin(samples, this.selectedCell, actualSelected, this.camera, this.cameraAim,
      this.spatialSpacing, toShelf, this.caseLayout.width, this.model.position.y - this.lift.value,
      this.sceneResources?.deployment ?? Number(this.shelfView), this.renderedCanonical,
      new THREE.Vector3(this.caseLayout.center.x, this.caseLayout.center.y, this.caseLayout.center.z), restMatrix(selected, true), this.caseLayout.bounds);
    this.layoutCatalogFingerprint = this.catalogMotionFingerprint();
    const stage = this.container.closest<HTMLElement>(".music-app"), frame = this.container.getBoundingClientRect();
    const info = stage?.querySelector<HTMLElement>(".album-callout")?.getBoundingClientRect();
    const tools = stage?.querySelector<HTMLElement>(".music-browse-tools")?.getBoundingClientRect();
    const navigation = stage?.querySelector<HTMLElement>(".music-navigation")?.getBoundingClientRect();
    const left = 24, right = Math.min(frame.width - 24, info && info.width > 0 ? info.left - frame.left - 16 : frame.width - 24);
    const top = tools && tools.height > 0 ? tools.bottom - frame.top + 12 : 72;
    const bottom = navigation && navigation.height > 0 ? navigation.top - frame.top - 10 : frame.height - 90;
    this.layoutFocusBounds = { minX: 2 * left / frame.width - 1, maxX: 2 * right / frame.width - 1,
      minY: 1 - 2 * Math.max(top + 100, bottom) / frame.height, maxY: 1 - 2 * top / frame.height };
    this.layoutRackFrame = this.shelfView ? this.sceneResources?.captureShelfFrame() : undefined;
    // A management page pauses scene frames. Its elapsed time must not consume
    // a fresh layout gesture on the first frame after returning to the archive.
    this.last = this.lastInteraction = performance.now() / 1000;
    this.musicCamera = new MusicCameraMotion();
    this.layoutWarmFrame = true;
    this.container.dataset.layoutTransition = "true";
  }

  private catalogMotionFingerprint() {
    return getMusicCatalogFingerprint();
  }

  private clearLayoutTransition() {
    this.layoutTransition.clear();
    this.boundWindow = undefined;
    this.layoutWarmFrame = false;
    this.layoutRackFrame = undefined;
    this.layoutCatalogFingerprint = "";
    this.layoutFocusBounds = undefined;
    delete this.container.dataset.layoutTransition;
  }

  /** Swap only the reusable shell; album state, hit targets and cover atlas survive. */
  async setCaseSettings(value: CaseSettings) {
    this.renderCombinationRevision++;
    const settings = normalizeCaseSettings(value, this.musicStyle.caseStyle);
    this.caseSettings = settings;
    const revision = ++this.caseRevision;
    if (!musicLibrary || !this.loaded) return;
    const detail = settings.structure === "minimal" ? "low" : this.quality.modelDetail;
    const key = `${settings.structure}:${detail}`;
    if (this.caseGeometryKey !== key) {
      const source = await createCaseModel(settings.structure, detail);
      if (revision !== this.caseRevision) { disposeCaseModel(source); return; }
      for (const old of this.outgoing) { this.scene.remove(old.group); this.appearance.dispose(old.group); }
      this.outgoing = [];
      this.rhineInfo?.dispose();
      this.rhineInfo = undefined;
      this.caseLayout = getCaseLayout(source);
      this.covers?.setLayout(this.caseLayout.cover, this.caseLayout.insertThickness ?? 0);
      this.model.userData.caseLayout = this.caseLayout;
      this.model.userData.caseStructure = settings.structure;
      const oldGeometry = new Set<THREE.BufferGeometry>();
      const oldMaterials = new Set<THREE.Material>();
      for (const inst of this.instances) { this.scene.remove(inst); this.arrayAppearance.release(inst);
        oldGeometry.add(inst.geometry); oldMaterials.add(inst.material as THREE.Material); inst.dispose(); }
      this.instances = [];
      for (const child of [...this.model.children]) if (child instanceof THREE.Mesh && child.userData.surface) {
        this.model.remove(child); oldGeometry.add(child.geometry); oldMaterials.add(child.material as THREE.Material);
      }
      this.appearance.disposeTemplates();
      for (const material of oldMaterials) material.dispose();
      for (const geometry of oldGeometry) geometry.dispose();
      const count = this.instanceCapacity;
      for (const child of [...source.children]) {
        if (!(child instanceof THREE.Mesh)) continue;
        source.remove(child);
        child.userData.musicShell = true;
        child.userData.hiResGold = this.hiResAlbums[fileAtSlot(this.selectedSlot)] ?? false;
        this.model.add(child);
        const material = (child.material as THREE.MeshPhysicalMaterial).clone();
        const inst = new THREE.InstancedMesh(child.geometry, material, count);
        inst.userData = { ...child.userData };
        const gold = child.userData.surface === "Ivory_Edges" && !child.userData.preserveCaseFinish;
        if (gold) {
          child.geometry.setAttribute("hiResAlbum", new THREE.InstancedBufferAttribute(new Float32Array(count), 1).setUsage(THREE.DynamicDrawUsage));
          inst.userData.hiResRail = true;
        }
        material.onBeforeCompile = shadingOnly(shader => {
          this.selectionLighting?.shade(shader, child.userData.surface, material);
          if (gold) shadeHiResGold(shader);
        });
        material.customProgramCacheKey = () =>
          `editable-case-${this.selectionLighting?.surfaceProgram(child.userData.surface) ?? "standard"}-array-v3-${gold}`;
        if (child.userData.caseRhineOptics && !gold && this.selectionLighting)
          registerShellLighting(material, this.selectionLighting, child.userData.surface);
        inst.castShadow = child.userData.casePart === "back" || child.userData.casePart === "frame";
        inst.receiveShadow = true; inst.frustumCulled = false;
        inst.visible = records.length > 0;
        inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.instances.push(inst); this.scene.add(inst);
      }
      // prepare clones materials for the selected shell and all returning copies.
      const beforePrepare = this.model.children.filter(c => c.userData.casePart).map(c => (c as THREE.Mesh).material as THREE.Material);
      this.appearance.prepare(this.model);
      for (const material of beforePrepare) material.dispose();
      this.caseGeometryKey = key;
      this.refreshHiRes();
    }
    this.applyEditableCaseMaterials();
    this.syncRhineAlbumInfo();
    this.syncViewCanvases();
  }

  private syncRhineAlbumInfo() {
    const structure = this.caseSettings.structure;
    const enabled = musicLibrary && this.loaded && structure !== "minimal" && this.caseGeometryKey.startsWith(`${structure}:`);
    if (!enabled) { this.rhineInfo?.setVisibility(false); return; }
    if (!this.rhineInfo) {
      this.rhineInfo = new CaseAlbumInfo(this.instanceCapacity, this.caseLayout,
        this.renderer.capabilities.maxTextureSize, textureFiltering(this.renderer.capabilities.getMaxAnisotropy()), structure as "rhine" | "punk");
      this.model.add(this.rhineInfo.selectedLabel, this.rhineInfo.selectedBadge);
      this.scene.add(this.rhineInfo.arrayLabel, this.rhineInfo.arrayBadge);
    }
    this.rhineInfo.setVisibility(records.length > 0 && (!this.catalogView || getMusicCatalogShelves().length > 0));
    const index = fileAtSlot(this.selectedSlot);
    this.rhineInfo.select(records[index], index >= 0 ? index : undefined);
    this.rhineInfo.applyAppearance(activeCaseAppearance(this.caseSettings), this.model);
    this.rhineInfo.setMotion(undefined, this.reduced);
  }

  private applyEditableCaseMaterials() {
    if (!this.caseGeometryKey) return;
    const appearance = activeCaseAppearance(this.caseSettings);
    this.caseIllumination.apply(appearance, this.quality);
    // Let editable optics update their own existing uniforms before restoring row fading.
    for (const inst of this.instances) for (const material of Array.isArray(inst.material) ? inst.material : [inst.material])
      this.arrayAppearance.unpatch(material);
    applyCaseAppearance(this.model, appearance, this.quality);
    for (const inst of this.instances) applyCaseAppearance(inst, appearance, this.quality);
    // The opaque diffuser hides most of the inserts further down a row.
    // Let it establish depth before their textured draws, never before glass
    // if a custom finish made it transparent or moved the part.
    for (const inst of this.instances) if (inst.userData.surface === "Optical_Diffuser" && !Array.isArray(inst.material)) {
      const material = inst.material as THREE.MeshPhysicalMaterial;
      inst.renderOrder = !material.transparent && !material.transmission && material.depthWrite && material.depthTest &&
        !appearance.transforms?.back ? -120 : 0;
    }
    for (const old of this.outgoing) applyCaseAppearance(old.group, appearance, this.quality);
    this.syncCaseAlbumOcclusion();
    // Pick the transformed complete shell, including its narrow spine and clip.
    const bounds = new THREE.Box3();
    this.model.traverse(child => {
      if (!(child instanceof THREE.Mesh) || !child.userData.casePart) return;
      if (!(Array.isArray(child.material) ? child.material : [child.material]).some(material => material.visible)) return;
      bounds.union(child.geometry.boundingBox!);
    });
    if (!bounds.isEmpty() && this.caseHitProxy) {
      const size = bounds.getSize(new THREE.Vector3()), center = bounds.getCenter(new THREE.Vector3());
      this.caseHitProxy.geometry.dispose();
      this.caseHitProxy.geometry = new THREE.BoxGeometry(size.x, size.y, Math.max(.08, size.z));
      this.caseHitProxy.geometry.translate(center.x, center.y, center.z);
      this.caseLayout = { ...this.caseLayout, width: size.x, height: size.y, depth: size.z, center: { x: center.x, y: center.y, z: center.z }, bounds: { min: bounds.min.toArray() as [number,number,number], max: bounds.max.toArray() as [number,number,number] } };
      this.model.userData.caseLayout = this.caseLayout;
    }
    applyTextureQuality(this.model, this.renderer);
  }

  private syncCaseAlbumOcclusion() {
    setCaseAlbumOcclusion(
      this.model,
      this.model.visible && this.covers?.selectedInsert.visible === true,
    );
    const arrayHasInsert = this.covers?.arrayInsert.visible === true;
    for (const inst of this.instances)
      setCaseAlbumOcclusion(inst, arrayHasInsert && inst.visible);
    for (const old of this.outgoing) {
      let hasVisibleInsert = false;
      old.group.traverse((child) => {
        if (child.userData.albumInsert && child.visible) hasVisibleInsert = true;
      });
      setCaseAlbumOcclusion(old.group, old.group.visible && hasVisibleInsert);
    }
  }

  /** Project the actual archive source direction into the front-facing terminal. */
  terminalLightDirection() {
    const direction = this.selectionLighting
      ? new THREE.Vector3(-6, -2.2, 4.5)
      : this.light.position.clone().sub(this.light.target.position).applyQuaternion(this.camera.quaternion.clone().invert());
    const length = Math.max(.001, Math.hypot(direction.x, direction.y));
    return { x: direction.x / length, y: -direction.y / length };
  }

  private assemblyTemplate?: Promise<THREE.Group>;
  private musicAssemblyTemplate?: Promise<THREE.Group>;
  private async createMusicAssemblyModel() {
    if (this.caseGeometryKey) {
      const model = await createCaseModel(this.caseSettings.structure, this.quality.modelDetail);
      applyCaseAppearance(model, activeCaseAppearance(this.caseSettings), this.quality);
      model.traverse(child => {
        if (!child.userData.casePart) return;
        const part = child.userData.casePart as string;
        if (this.caseSettings.structure === "punk") {
          if (["cover", "emblem", "optics", "accent", "label", "ink", "ruler", "vents"].includes(part))
            child.userData.assemblyPart = "cover";
          else if (["back", "spine"].includes(part))
            child.userData.assemblyPart = "substrate";
          else if (["frame", "clip", "fasteners"].includes(part))
            child.userData.assemblyPart = "carrier";
          else child.userData.assemblyPart ??= "carrier";
          return;
        }
        child.userData.assemblyPart ??= part === "cover"
          ? "cover"
          : part === "back" ? "substrate" : "carrier";
      });
      model.userData.musicShell = true;
      const info = this.caseSettings.structure !== "minimal" ? new CaseAlbumInfo(0, getCaseLayout(model),
        this.renderer.capabilities.maxTextureSize, textureFiltering(this.renderer.capabilities.getMaxAnisotropy()), this.caseSettings.structure) : undefined;
      if (info) {
        const index = fileAtSlot(this.selectedSlot);
        info.setVisibility(true);
        info.select(records[index], index >= 0 ? index : undefined);
        info.applyAppearance(activeCaseAppearance(this.caseSettings), model);
        info.setMotion(undefined, this.reduced);
        model.add(info.selectedLabel, info.selectedBadge);
        await info.ready;
      }
      return { model, updateAlbumInfo: (album?: import("./music-types").MusicAlbum) => {
        const index = records.findIndex(record => record.album?.id === album?.id);
        info?.select(index >= 0 ? records[index] : album ? { id: album.id, album } : undefined, index >= 0 ? index : undefined);
      }, setClarity: (value: number) => {
        if (this.caseSettings.structure === "punk" || this.caseSettings.structure === "rhine") {
          setCaseGlassFrost(model, 1 - value);
          return;
        }
        const cover = activeCaseAppearance(this.caseSettings).surfaces.cover;
        if (cover.preserveSource || (cover.finish !== "glass" && cover.finish !== "frost")) return;
        model.traverse(child => {
          if (!(child instanceof THREE.Mesh) || child.userData.casePart !== "cover") return;
          const materials = Array.isArray(child.material) ? child.material : [child.material];
          for (const material of materials)
            if (material instanceof THREE.MeshPhysicalMaterial)
              material.roughness = THREE.MathUtils.lerp(cover.roughness, .025, value);
        });
      }, dispose: () => { info?.dispose(); disposeCaseModel(model); } };
    }
    this.musicAssemblyTemplate ??= new GLTFLoader()
      .loadAsync(publicAsset(MUSIC_CD_ASSET))
      .then((gltf) => {
        gltf.scene.updateMatrixWorld(true);
        return gltf.scene;
      })
      .catch((error) => {
        this.musicAssemblyTemplate = undefined;
        throw error;
      });
    const template = await this.musicAssemblyTemplate;
    const model = new THREE.Group();
    const meshes: THREE.Mesh[] = [];
    template.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const surface = (object.material as THREE.Material).name.replace(/\.\d+$/, "");
      const geometry = normalizeMusicGeometry(object.geometry.clone().applyMatrix4(object.matrixWorld));
      const mesh = new THREE.Mesh(geometry, object.material);
      mesh.userData.surface = surface;
      mesh.userData.musicShell = true;
      mesh.userData.assemblyPart = musicAssemblyPart(surface);
      model.add(mesh);
      meshes.push(mesh);
    });
    this.appearance.prepare(model);
    this.appearance.apply(model, 1);
    this.appearance.setClarity(model, 1);
    setHiResGold(model, this.hiResAlbums[fileAtSlot(this.selectedSlot)] ?? false);
    model.userData.musicShell = true;
    return {
      model,
      setClarity: (value: number) => this.appearance.setClarity(model, value),
      dispose: () => {
        for (const mesh of meshes) {
          mesh.geometry.dispose();
          (mesh.material as THREE.Material).dispose();
        }
      },
    };
  }

  async createAssemblyModel() {
    if (musicLibrary) return this.createMusicAssemblyModel();
    this.assemblyTemplate ??= new GLTFLoader()
      .loadAsync(publicAsset("assets/archive-assembly.glb"))
      .then((gltf) => {
        gltf.scene.updateMatrixWorld(true);
        return gltf.scene;
      })
      .catch((error) => {
        this.assemblyTemplate = undefined;
        throw error;
      });
    const template = await this.assemblyTemplate;
    const model = new THREE.Group();
    const meshes: THREE.Mesh[] = [];
    template.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const name = (object.material as THREE.Material).name.replace(
        /\.\d+$/,
        "",
      );
      const mesh = new THREE.Mesh(
        object.geometry.clone().applyMatrix4(object.matrixWorld),
        object.material,
      );
      mesh.userData.surface = name;
      mesh.userData.assemblyPart = object.userData.assemblyPart;
      model.add(mesh);
      meshes.push(mesh);
    });
    this.appearance.prepare(model);
    this.appearance.apply(model, 1);
    this.appearance.setClarity(model, this.decryption.clarity);
    const canvas = document.createElement("canvas");
    canvas.width = this.labelCanvas.width;
    canvas.height = this.labelCanvas.height;
    canvas.getContext("2d")!.drawImage(this.labelCanvas, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = textureFiltering(this.renderer.capabilities.getMaxAnisotropy());
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(0.99, 0.46),
      new THREE.MeshBasicMaterial({
        map: texture,
        toneMapped: false,
        transparent: true,
        depthWrite: false,
      }),
    );
    label.position.set(-1.36, 3.04, 0.255);
    label.userData.assemblyPart = "cover";
    label.userData.printedLabel = true;
    model.add(label);
    meshes.push(label);
    return {
      model,
      setClarity: (value: number) => this.appearance.setClarity(model, value),
      dispose: () => {
        for (const mesh of meshes) {
          mesh.geometry.dispose();
          (mesh.material as THREE.Material).dispose();
        }
        texture.dispose();
      },
    };
  }
  setMode(mode: "hidden" | "archive" | "detail") {
    this.cancelPointer();
    if (mode !== "archive") this.covers?.cancelParkedNeighbors();
    if (mode !== "archive") { this.clearLayoutTransition(); this.matrixHoverCell = undefined; }
    if (musicLibrary) this.musicPresentation.request(mode);
    if (musicLibrary && mode === "hidden") {
      this.musicCamera = new MusicCameraMotion();
      this.musicPlacement = new MusicPlacementMotion();
      this.musicNavigationLift = false;
    }
    if (mode === "detail") this.decryption.enter(this.scanBlend > .9 && this.decryption.clarity > .999);
    else this.decryption.leave();
    if (mode === "hidden") this.decryption.select();
    if (mode !== "archive") { this.pendingPulse = null; this.hoveredEntryKey = undefined; }
    this.looping = mode !== "hidden";
    if (!this.looping) {
      const canonical = fileLocation(fileAtSlot(this.selectedSlot));
      this.selectedCell = this.catalogView
        ? musicSpatialSelectionCell(fileAtSlot(this.selectedSlot), this.selectedCell, this.shelfView)
        : { lane: canonical.lane, row: canonical.row };
      this.coordinateOrigin = { lane: 0, row: 0 };
      for (const old of this.outgoing) {
        this.scene.remove(old.group);
        this.appearance.dispose(old.group);
      }
      this.outgoing = [];
    }
    this.lastInteraction = this.clock;
    this.targetReveal = mode === "hidden" ? 0 : 1;
    this.targetDetail = musicLibrary
      ? Number(this.musicPresentation.holdsDetail)
      : mode === "detail" ? 1 : 0;
    this.dragging = false;
    if (mode !== "detail") {
      this.targetRotation = 0;
      if (this.rotation !== 0) this.returnY = this.model.position.y;
    } else this.returnY = null;
  }
  setReduced(value: boolean) {
    this.reduced = value;
    if (value) { this.clearLayoutTransition(); this.cancelPointer(); }
    this.rhineInfo?.setMotion(undefined, value);
    if (value && this.themeTransition) {
      this.themeTransition.finish();
      this.themeTransition = undefined;
      this.syncThemeStars();
    }
  }
  /** The intro has already rendered the archive pose; hand over its same state. */
  finishMusicIntro(nowSeconds: number) {
    if (!musicLibrary || !this.loaded) return;
    this.musicNavigationLift = false;
    this.clock = this.last = this.lastInteraction = nowSeconds;
    this.setMode("archive");
    this.reveal = this.targetReveal = 1;
    this.detail = this.targetDetail = 0;
    this.rotation = this.targetRotation = 0;
    this.returnY = null;
    this.dragging = this.canInspect = false;
    this.scanTime = 29.1;
    this.scanBlend = this.idleGain = 0;
    this.pulses = [];
    this.pendingPulse = null;
    this.pointer.set(0, 0);
    // The final preview hold is at rest. Discard finite-difference velocity
    // from the film and seed browsing with the rendered position/FOV intact.
    this.musicCamera = new MusicCameraMotion();
    this.musicCamera.observe(this.camera, this.cameraAim, 0);
    this.musicPresentation.update(0, true, true, true);
  }
  showMusicArchiveImmediately(nowSeconds: number) {
    if (!musicLibrary || !this.loaded) return;
    this.clearLayoutTransition();
    this.musicPresentation = new MusicPresentation();
    this.musicCamera = new MusicCameraMotion();
    this.musicPlacement = new MusicPlacementMotion();
    this.musicNavigationLift = false;
    this.clock = this.last = this.lastInteraction = nowSeconds;
    this.setMode("archive");
    this.reveal = this.targetReveal = 1;
    this.detail = this.targetDetail = 0;
    this.rotation = this.targetRotation = 0;
    this.returnY = null;
    this.dragging = this.canInspect = false;
    this.pointer.set(0, 0);
    this.lift = { value: this.shelfView ? ARRAY_SELECTED_EXTRA_LIFT : MUSIC_PREVIEW_LIFT, velocity: 0 };
    const chosen = this.cellPosition(this.selectedCell);
    this.rail = { value: -2.17 - chosen.z, velocity: 0 };
    this.columnCamera = { value: chosen.x, velocity: 0 };
    this.shoulder = { value: this.selectedCell.row, velocity: 0 };
    this.laneFocus = { value: this.selectedCell.lane, velocity: 0 };
    this.scanTime = 29.1;
    this.scanBlend = this.idleGain = 0;
    this.pulseGain = 1;
    this.pulses = [];
    this.pendingPulse = null;
    for (const old of this.outgoing) {
      this.scene.remove(old.group);
      this.appearance.dispose(old.group);
    }
    this.outgoing = [];
    this.decryption.select();
    const reduced = this.reduced;
    try {
      // Snap and render the existing archive targets before the first visible
      // frame; subsequent updates resume the user's normal motion preference.
      this.reduced = true;
      this.update(nowSeconds);
    } finally {
      this.reduced = reduced;
    }
  }
  setQuality(value: RenderQuality | boolean) {
    this.renderCombinationRevision++;
    const quality =
      typeof value === "boolean"
        ? normalizeQuality(undefined, value)
        : normalizeQuality(value);
    const key = JSON.stringify(quality);
    if (this.appliedQuality === key) return;
    const updateShell = !this.appliedQuality || this.quality.lighting !== quality.lighting ||
      (this.caseSettings.structure !== "minimal" && this.quality.modelDetail !== quality.modelDetail);
    this.appliedQuality = key;
    this.quality = quality;
    this.selectionLighting?.setQuality(quality.lighting);
    if (updateShell && musicLibrary && this.loaded) void this.setCaseSettings(this.caseSettings).catch(error => this.onStyleError?.((error as Error).message));
    const shadows = shadowEffects(quality.shadowStyle);
    this.ao.enabled = shadows.contact;
    this.bokeh.enabled = quality.depthOfField > 0;
    this.scenePass.setAntialias(quality.antialias !== "off", transmissionScale(quality));
    this.smaa.enabled = quality.antialias === "smaa" || (quality.antialias === "msaa" && !this.scenePass.samples);
    this.arrayFade?.setSamples(this.scenePass.samples);
    // Geometry has its own multisample depth attachment. These ping-pong
    // buffers carry only colour through fullscreen passes; AA-off fallback
    // still renders geometry here and therefore retains depth testing.
    const composerDepth = this.scenePass.samples === 0;
    for (const target of [this.composer.renderTarget1, this.composer.renderTarget2]) {
      if (target.depthBuffer === composerDepth) continue;
      target.dispose();
      target.depthBuffer = composerDepth;
    }
    // Changing the shadow-casting light count also invalidates the shader
    // variants of receivers that survive a preset change (notably the floor).
    this.light.castShadow = shadows.cast;
    this.renderer.shadowMap.enabled = shadows.cast;
    this.light.shadow.needsUpdate = true;
    if (updateShell) applyTextureQuality(this.scene, this.renderer);
    this.resize();
  }
  private cellPosition(cell: ArchiveCell, target = new THREE.Vector3(), spacing = this.spatialSpacing) {
    if (musicLibrary) {
      return target.set((cell.lane - MUSIC_ARRAY_VIEW.centerLane) * spacing.column, MUSIC_ARRAY_VIEW.floorY,
        (cell.row - MUSIC_ARRAY_VIEW.centerRow) * spacing.row);
    }
    const position = musicArrayPosition(cell);
    return target.set(position.x, position.y, position.z);
  }
  /** Only the integer window owns addresses. Camera, lifts, motion and live
   * atlas completions still run each frame. A flight has a fixed union of
   * endpoints, distinct from the ordinary grid used by the shelf springs. */
  private bindDisplayPool(center: ArchiveCell, spacing: { column: number; row: number }, fixed: boolean, localArray: boolean) {
    const flight = this.layoutTransition, shelf = this.shelfView;
    const count = shelf ? LOOP_COLUMNS * MUSIC_SHELF_VIEW.slots : this.normalPoolCount;
    const shelves = this.catalogView ? getMusicCatalogShelves(shelf ? "shelf" : "array") : undefined;
    const previous = this.boundWindow;
    const lane = Math.round(center.lane), row = shelf ? 0 : Math.floor(center.row);
    const reusable = shelves && shelves === this.boundShelves && previous?.count === count &&
      !!previous.flightOrigin === flight.active && !fixed &&
      previous.columnSpacing === spacing.column && previous.rowSpacing === spacing.row;
    if (reusable && previous.lane === lane && previous.row === row)
      return previous.flightOrigin ?? this.cells;

    this.boundShelves = undefined;
    this.boundWindow = undefined;
    if (this.catalogView) this.renderedCanonical = getMusicLayoutSlots(this.displayLayout.canvas);
    const bind = (i: number, cell: ArchiveCell) => {
      this.cells[i] = cell;
      this.cellPosition(cell, this.positions[i] ??= new THREE.Vector3(), spacing);
      if (!shelves) return;
      const entry = cell.foobarEntryKey ? getMusicEntryByKey(cell.foobarEntryKey) : undefined;
      const index = entry?.recordIndex ?? (flight.active && !cell.foobarEntryKey ? this.recordAtCell(cell) : -1);
      this.boundRecords[i] = index;
      this.boundCovers[i] = coverRecordForEntry(entry, records[index]);
      this.boundKeys[i] = cellKey(cell);
    };
    const ordinary = flight.active ? new Array<ArchiveCell>(count) : this.cells;
    ordinary.length = count;
    if (reusable && !shelf && !this.displayLayout.grid && !flight.active) {
      rebindMusicMatrix(ordinary, center, this.poolRows, bind);
    } else for (let i = 0; i < count; i++) {
      const cell = shelf ? musicShelfPoolCell(i, lane, MUSIC_SHELF_VIEW.slots)
        : fixed ? poolCell(i, this.poolRows) : visibleCell(i, center, this.poolRows);
      if (reusable && !flight.active && sameCell(cell, ordinary[i])) continue;
      const resolved = this.catalogView ? musicSpatialCell(cell, shelf) : cell;
      if (flight.active) ordinary[i] = resolved;
      else bind(i, resolved);
    }
    let live = ordinary;
    if (flight.active) {
      const plan = flight.bindCells(ordinary, this.selectedCell, spacing.row,
        cell => !localArray || arrayLaneAppearance(cell.lane, center.lane).alpha >= .0001, this.renderedCanonical);
      if (plan.length <= this.instanceCapacity) live = plan;
      else {
        // Too many interrupted returns: adopt a complete normal endpoint.
        console.warn("Archive flight reserve exceeded; adopting the complete requested layout", plan.length);
        this.clearLayoutTransition();
      }
    }
    this.positions.length = this.cells.length = live.length;
    // Copy rather than alias the plan: the last frame relabels the published pool.
    if (live !== this.cells) for (let i = 0; i < live.length; i++) bind(i, live[i]);
    if (shelves && !fixed) this.boundWindow = { lane, row, count, columnSpacing: spacing.column, rowSpacing: spacing.row,
      flightOrigin: flight.active ? ordinary : undefined };
    this.boundShelves = shelves;
    return ordinary;
  }
  private readonly loopPeriods = new WeakMap<ReturnType<typeof getMusicCatalogShelves>, { lanePeriod: number; rowPeriod: number }>();
  private loopPeriod() {
    const shelves = this.catalogView ? getMusicCatalogShelves("array") : undefined;
    const cached = shelves && this.loopPeriods.get(shelves);
    if (cached) return cached;
    const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a;
    const laneCount = Math.max(1, shelves?.length ?? archiveColumns.length);
    const lanePeriod = shelves ? laneCount / gcd(laneCount, LOOP_COLUMNS) * LOOP_COLUMNS : laneCount;
    let rowPeriod = shelves ? this.poolRows : 1;
    for (let i = 0; i < (shelves?.length ?? archiveColumns.length); i++) {
      const count = (shelves ? shelves[i].entryKeys.length : columnFiles(i).length) || 1;
      rowPeriod = rowPeriod / gcd(rowPeriod, count) * count;
      if (rowPeriod > 1e6) { rowPeriod = Infinity; break; }
    }
    const period = { lanePeriod, rowPeriod };
    if (shelves) this.loopPeriods.set(shelves, period);
    return period;
  }
  private rebaseCoordinates() {
    // Periodically reduce the logical coordinates while preserving every
    // relative position, spring velocity, ripple and idle phase.
    if (Math.abs(this.selectedCell.lane) <= 2048 && Math.abs(this.selectedCell.row) <= 2048) return;
    // If a period exceeds the safety threshold we may stay past row 2048 for
    // the entire session. Compute it once per projection, not on every frame.
    const { lanePeriod, rowPeriod } = this.loopPeriod();
    const shift = {
      lane:
        Math.abs(this.selectedCell.lane) > 2048
          ? Math.round((this.selectedCell.lane - 2) / lanePeriod) * lanePeriod
          : 0,
      row:
        Math.abs(this.selectedCell.row) > Math.max(2048, rowPeriod * 2)
          ? Math.floor((this.selectedCell.row - 12) / rowPeriod) * rowPeriod
          : 0,
    };
    if (!shift.lane && !shift.row) return;
    this.selectedCell.lane -= shift.lane;
    this.selectedCell.row -= shift.row;
    this.coordinateOrigin.lane += shift.lane;
    this.coordinateOrigin.row += shift.row;
    this.laneFocus.value -= shift.lane;
    this.shoulder.value -= shift.row;
    const spacing = this.spatialSpacing;
    this.columnCamera.value -= shift.lane * spacing.column;
    this.rail.value += shift.row * spacing.row;
    for (const old of this.outgoing) {
      old.cell.lane -= shift.lane;
      old.cell.row -= shift.row;
    }
    for (const pulse of this.pulses) {
      pulse.lane -= shift.lane;
      pulse.row -= shift.row;
    }
    if (this.pendingPulse) {
      this.pendingPulse.lane -= shift.lane;
      this.pendingPulse.row -= shift.row;
    }
  }
  /** Retarget the detail rail without replaying the archive/inspection move. */
  switchMusicAlbum(index: number, navigation?: ArchiveNavigation) {
    if (!musicLibrary || !this.loaded || !records[index] || !this.musicPresentation.placed) return;
    this.musicNavigationLift = true;
    this.dragging = this.canInspect = false;
    this.select(index, navigation);
    this.decryption.enter(this.decryption.clarity > .999);
    this.pendingPulse = null;
  }
  /** Resolve cheap physical addresses on each input, even when the scene and
   * the DOM commit just once. A neighbouring lane may use a different period. */
  selectionAddress(index: number, navigation: ArchiveNavigation, from = this.selectedCell) {
    return musicSpatialSelectionCell(index, from, this.shelfView, navigation);
  }
  select(index: number, navigation?: ArchiveNavigation, address?: ArchiveCell) {
    if (!records[index]) return;
    this.cancelPointer();
    // Browsing can resume before the return camera is fully settled. A new
    // browsing selection must not inherit the previous detail box's lift mode.
    if (musicLibrary && !this.musicPresentation.placed) this.musicNavigationLift = false;
    this.lastInteraction = this.clock;
    const canonical = fileLocation(index);
    const cell = this.catalogView ? musicSpatialSelectionCell(index, this.selectedCell, this.shelfView,
      address ? { cell: address } : navigation) : this.looping
      ? selectionCell(index, this.selectedCell, navigation)
      : { lane: canonical.lane, row: canonical.row };
    const changed = !sameCell(cell, this.selectedCell) || (this.catalogView && cell.foobarEntryKey !== this.selectedCell.foobarEntryKey);
    if (changed && this.layoutTransition.active) this.clearLayoutTransition();
    if (musicLibrary && changed) this.musicPresentation.selectionChanged();
    if (this.looping && changed && this.loaded && this.lift.value > 0.0001) {
      // Browsing changes pose, not the identity of the print or shell in the
      // physical slot. Keep the spring, not a second set of materials per key
      // press. Inspection can have its own yaw and glass reveal, so it retains
      // the independent mesh and its high-resolution texture leases.
      const instanced = this.catalogView && !!this.selectedCell.foobarEntryKey && this.musicArchiveInteractive &&
        !this.displayLayout.grid && !this.targetDetail && !this.musicNavigationLift && this.detail === 0 &&
        this.rotation === 0 && this.returnY === null && this.decryption.clarity === 0 && !!this.caseGeometryKey;
      const group = instanced ? new THREE.Group() : this.model.clone(true);
      if (instanced) {
        group.position.copy(this.model.position);
        group.quaternion.copy(this.model.quaternion);
      } else {
        this.rhineInfo?.snapshot(group);
        this.appearance.prepare(group);
        if (this.caseGeometryKey) applyCaseAppearance(group, activeCaseAppearance(this.caseSettings), this.quality);
        const cover = group.children.find((child) => child.userData.albumCover) as THREE.Mesh | undefined;
        if (cover) this.covers?.snapshot(cover);
        const label = group.children.find((child) => child.userData.printedLabel) as THREE.Mesh | undefined;
        if (label) {
          const canvas = document.createElement("canvas");
          canvas.width = 1024;
          canvas.height = 440;
          canvas.getContext("2d")!.drawImage(this.labelCanvas, 0, 0);
          const map = new THREE.CanvasTexture(canvas);
          map.colorSpace = THREE.SRGBColorSpace;
          label.material = new THREE.MeshBasicMaterial({ map, toneMapped: false, transparent: true, depthWrite: false });
        }
        this.appearance.apply(group, ease(this.lift.value / 0.4));
        this.appearance.setClarity(group, this.decryption.clarity);
        this.scene.add(group);
      }
      this.outgoing.push({
        group, instanced,
        slot: this.selectedSlot,
        cell: { ...this.selectedCell },
        lift: { ...this.lift },
        returnY: group.rotation.y !== 0 ? group.position.y : null,
        clarity: this.decryption.clarity,
      });
      if (!instanced) this.syncCaseAlbumOcclusion();
      this.lift.value = 0;
      this.lift.velocity = 0;
    }
    this.selectedSlot = canonical.slot;
    this.selectedCell = cell;
    if (changed) {
      this.decryption.select();
      this.rotation = 0;
      this.returnY = null;
    }
    const returning = this.outgoing.findIndex((o) => sameCell(o.cell, cell));
    if (returning >= 0) {
      const o = this.outgoing[returning];
      this.lift = { ...o.lift };
      this.rotation = o.group.rotation.y;
      this.returnY = o.returnY;
      this.decryption.select(o.clarity);
      this.scene.remove(o.group);
      this.appearance.dispose(o.group);
      this.outgoing.splice(returning, 1);
    }
    if (this.shelfView || (musicLibrary && this.musicNavigationLift && this.musicPresentation.placed)) {
      // Physical ARRAY owns persistent per-case springs; detail navigation
      // also keeps the separate MATRIX pulse out of its inspection camera.
      this.pendingPulse = null;
    } else if (this.deferSelectionPulse) {
      this.pendingPulse = this.looping ? { ...cell } : null;
    } else this.emitPulse(cell);
    this.targetRotation = 0;
    if (!musicLibrary) this.drawLabel(index);
    if (musicLibrary) void this.covers?.select(coverRecordForEntry(
      cell.foobarEntryKey ? getMusicEntryByKey(cell.foobarEntryKey) : undefined, records[index]));
    if (musicLibrary) setHiResGold(this.model, this.hiResAlbums[index] ?? false);
    this.rhineInfo?.select(records[index], index);
    this.prepareNearbyResources(index, navigation);
  }

  get archiveAtRest() {
    return this.musicArchiveReady && !this.layoutTransition.active && !this.approachingLayout &&
      !this.displayLayout.grid && !this.matrixDrag.active && this.displayCatalogVersion === getMusicCatalogVersion();
  }

  cancelRestingCovers() { this.covers?.cancelParkedNeighbors(); }

  /** Only after the user pauses. Use the real remembered destinations, not
   * the currently visible physical slots or a second traversal of the library. */
  prepareRestingCovers() {
    if (!this.covers || !this.archiveAtRest) return;
    const item = this.selectedCell.foobarEntryKey;
    const here = item && peekMusicEntryLocation(item);
    if (!here) return;
    const count = Math.min(LOOP_COLUMNS, getMusicCatalogShelves().length - 1);
    for (let i = 1; i <= count; i++) {
      for (const direction of [i, -i]) {
        const key = peekMusicLaneKey(here.shelf, direction);
        const entry = key && getMusicEntryByKey(key);
        if (entry) this.covers.parkNeighbor(coverRecordForEntry(entry, records[entry.recordIndex]));
      }
    }
  }

  private prepareNearbyResources(index: number, navigation?: ArchiveNavigation) {
    const epoch = ++this.resourcePreparationEpoch;
    for (const cancel of this.resourcePreparationCancels) cancel();
    this.resourcePreparationCancels = [];
    const valid = () => epoch === this.resourcePreparationEpoch && this.loaded;
    const step = navigation && "axis" in navigation ? navigation : undefined;
    const direction = step?.axis === "row" ? Math.sign(step.direction) : 0;
    if (direction && this.covers && this.musicArchiveInteractive && !this.displayLayout.grid) {
      // Predict in catalog order, including across continuation racks. These
      // lookups must not change the navigator's remembered slot on any shelf.
      const key = this.selectedCell.foobarEntryKey;
      const position = key && getMusicGroupPosition(key);
      if (!position) { this.covers.prepareRoutePrints(); return; }
      const keys = position.group.entryKeys, next = position.slot + direction;
      const candidate = keys[this.shelfView ? next : (next + keys.length) % keys.length];
      const entry = candidate && candidate !== key ? getMusicEntryByKey(candidate) : undefined;
      if (entry) this.covers.predict(coverRecordForEntry(entry, records[entry.recordIndex]), valid);
      if (entry) {
        const previous = this.rowStep, time = performance.now(), group = position.group.key, shelf = this.shelfView;
        this.rowStep = { epoch, time, direction, group, shelf };
        // Large cached JPEGs can take several 8 ms wheel steps to decode.
        // Only a continuous run in one direction earns the extra CPU lookahead.
        if (previous?.epoch === epoch - 1 && previous.direction === direction && previous.group === group &&
            previous.shelf === shelf && time - previous.time < 100) {
          if (!shelf) {
            const ahead = [];
            for (let distance = 1; distance <= 6 && distance < keys.length; distance++) {
              const item = getMusicEntryByKey(keys[(position.slot + direction * distance + keys.length) % keys.length]);
              ahead.push(item && coverRecordForEntry(item, records[item.recordIndex]));
            }
            this.covers.prepareRoutePrints(ahead);
            return;
          }
          for (let distance = 2; distance <= 6; distance++) {
            const ahead = keys[position.slot + direction * distance];
            if (!ahead) break;
            const item = getMusicEntryByKey(ahead);
            if (item) this.covers.prepareShelfPrint(coverRecordForEntry(item, records[item.recordIndex]));
          }
        }
      }
      this.covers.prepareRoutePrints();
      return;
    }
    if (step?.axis === "lane" && step.direction && this.covers && this.musicArchiveInteractive && !this.displayLayout.grid) {
      const lane = this.selectedCell.lane, dir = Math.sign(step.direction);
      const ahead = [];
      for (let distance = 1; distance <= 2; distance++) {
        const key = peekMusicLaneKey(lane, dir * distance);
        if (!key || key === this.selectedCell.foobarEntryKey) break;
        const item = getMusicEntryByKey(key);
        ahead.push(item && coverRecordForEntry(item, records[item.recordIndex]));
      }
      this.covers.prepareRoutePrints(ahead);
    } else if (!step && !this.shelfView && this.covers && this.musicArchiveInteractive && !this.displayLayout.grid) {
      // The idle shelf plan below only sees in-bounds slots. After a direct
      // MATRIX pick at either end, the other end is one step away as well.
      // Offer its resident bytes only, never an extra URL or a GPU upload.
      const key = this.selectedCell.foobarEntryKey;
      const position = key ? getMusicGroupPosition(key) : undefined;
      const keys = position?.group.entryKeys;
      const wrap = keys && keys.length > 2 && position &&
        (position.slot === 0 ? keys.at(-1) : position.slot === keys.length - 1 ? keys[0] : undefined);
      const neighbor = wrap && getMusicEntryByKey(wrap);
      this.covers.prepareRoutePrints(neighbor ? [coverRecordForEntry(neighbor, records[neighbor.recordIndex])] : undefined);
    } else this.covers?.prepareRoutePrints();
    this.resourcePreparationCancels.push(scheduleRenderPreparation(`nearby-plan:${this.scene.uuid}`, () => {
      if (!valid()) return;
      const focused = getMusicFocusedEntry(index);
      if (!focused) return;
      const location = peekMusicEntryLocation(focused.key);
      if (!location) return;
      const { shelf: lane, slot } = location, shelves = getMusicCatalogShelves();
      const keys = new Set<string>(), shelf = shelves[lane];
      for (const next of [slot - 1, slot + 1]) if (shelf.entryKeys[next]) keys.add(shelf.entryKeys[next]);
      for (const next of [lane - 1, lane + 1]) {
        const neighbor = shelves[next];
        if (!neighbor) continue;
        keys.add(neighbor.entryKeys[0]);
        keys.add(neighbor.entryKeys[Math.min(slot, neighbor.entryKeys.length - 1)]);
      }
      keys.delete(focused.key);
      for (const key of keys) this.resourcePreparationCancels.push(scheduleRenderPreparation(`nearby:${this.scene.uuid}:${key}`, () => {
        if (!valid()) return;
        const entry = getMusicEntryByKey(key);
        if (!entry) return;
        // CPU idleness is not GPU headroom; canvas raster/upload preparation
        // must not compete with interactive frames already waiting for the GPU.
        if (this.frameSubmitQueue.isIdle()) this.rhineInfo?.prepareSelection(entry.recordIndex, this.renderer);
        const artwork = coverRecordForEntry(entry, records[entry.recordIndex]);
        void this.covers?.prepareSelection(artwork).then(() => {
          if (!valid()) return;
          this.resourcePreparationCancels.push(scheduleRenderPreparation(`nearby-cover:${this.scene.uuid}:${key}`, () => {
            if (valid() && this.frameSubmitQueue.isIdle()) this.covers?.prepareSelectionTexture(artwork, this.renderer);
          }));
        }).catch(() => {});
      }));
    }));
  }
  private emitPulse(cell: ArchiveCell) {
    if (this.shelfView) return;
    const count = musicLibrary ? qualityPulseLimit(this.quality.wave) : 6;
    if (!count || this.reduced) return;
    this.pulses.push({ ...cell, time: this.clock });
    this.pulses = this.pulses.slice(-count);
  }
  private drawLabel(index: number) {
    if (!this.labelTexture) return;
    paintArchiveLabel(this.labelCanvas, index, this.labelMark);
    this.labelTexture.needsUpdate = true;
  }
  resize() {
    // Frozen flight endpoints belong to one viewport. A resize/quality change
    // adopts the requested normal layout instead of flying with a stale frustum.
    if (this.layoutTransition.active) this.clearLayoutTransition();
    const w = this.container.clientWidth,
      h = this.container.clientHeight;
    const kind = this.container.closest<HTMLElement>("[data-layout]")?.dataset.layout ?? "";
    this.frameViewport.resize(this.container, w, h, kind === "compact");
    const displayHeight = this.container.getBoundingClientRect().height;
    if (this.layoutKind === "cinematic" && kind !== "cinematic" && this.displayHeight > 0) {
      // Removing letterboxing starts from the same apparent model size. The
      // existing camera interpolation then carries it to the responsive anchor.
      this.camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(
        Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * displayHeight / this.displayHeight,
      ));
    }
    this.displayHeight = displayHeight;
    this.layoutKind = kind;
    // The composer sizes the AO pass too. Native depth can then be reused by
    // bokeh instead of drawing every case again for a separate depth buffer.
    resizeQuality(this.renderer, this.composer, this.container, this.quality);
    this.container.dataset.renderQuality = JSON.stringify({
      ...JSON.parse(this.container.dataset.renderQuality!),
      aoSamples: this.ao.enabled ? contactKernelSize : 0,
      aoWidth: this.ao.width,
      aoHeight: this.ao.height,
      shadows: this.renderer.shadowMap.enabled
        ? this.light.shadow.mapSize.x
        : 0,
      depthOfField: this.bokeh.enabled ? this.quality.depthOfField : 0,
    });
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
  private bindPointer() {
    const canvas = this.renderer.domElement;
    const doubleClickSlop = 6;
    type Hit = { index: number; cell: ArchiveCell };
    type AlbumClick = Hit & { design: MusicStyle["design"]; detail: number };
    let press: {
      id: number; x: number; y: number; previousX: number; started: number;
      matrix: boolean; travel: number; threshold: number;
    } | undefined;
    let released: Hit | undefined, clicked: AlbumClick | undefined;
    const clearClicks = () => { released = clicked = undefined; };
    const cancelPointer = () => {
      const id = press?.id;
      press = undefined;
      clearClicks();
      this.dragging = false;
      if (this.matrixDrag.dragging) canvas.style.cursor = "grab";
      this.matrixDrag.clear();
      if (id !== undefined && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    };
    const hitAt = (clientX: number, clientY: number): Hit | null => {
      if (this.layoutTransition.active) return null;
      if (!this.model.visible || (this.catalogView && !getMusicCatalogShelves().length)) return null;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      this.cursor.set(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        (-(clientY - rect.top) / rect.height) * 2 + 1,
      );
      if (this.caseHitProxy) {
        const cell = this.caseHitProxy.hit(this.raycaster, this.cursor, getMusicCatalogVersion(), this.coordinateOrigin);
        if (!cell) return null;
        const index = cell.foobarEntryKey ? getMusicEntryByKey(cell.foobarEntryKey)?.recordIndex ?? -1 : this.recordAtCell(cell);
        return index >= 0 ? { index, cell } : null;
      }
      this.raycaster.setFromCamera(this.cursor, this.camera);
      const hit = this.raycaster.intersectObjects([this.instances[0], this.model], true)[0];
      if (!hit) return null;
      if (hit.instanceId !== undefined) {
        const cell = { ...this.cells[hit.instanceId] };
        if (this.shelfView && cell.lane !== this.selectedCell.lane) return null;
        const index = this.recordAtCell(cell);
        return index >= 0 ? { index, cell } : null;
      }
      return { index: fileAtSlot(this.selectedSlot), cell: { ...this.selectedCell } };
    };
    const isCurrentHit = ({ index, cell }: Hit) => index === fileAtSlot(this.selectedSlot) &&
      sameCell(cell, this.selectedCell) && (!musicLibrary || !cell.foobarEntryKey || cell.foobarEntryKey === getMusicFocusedEntry(index)?.key);
    // A first click starts a new browsing lift. The presentation controller
    // already waits for it to settle before entering the detail camera.
    const albumOpenInputReady = () =>
      musicLibrary && this.musicArchiveInteractive && !this.displayLayout.grid &&
      this.detail <= 0.2 &&
      this.reveal >= 0.8 &&
      records.length > 0 &&
      !this.dragging &&
      !this.matrixDrag.moving &&
      !press;
    canvas.addEventListener("pointerdown", (e) => {
      // An overlapping contact cancels the gesture. Do not keep a set of
      // unowned pointer IDs: after a window switch their ups may never arrive.
      if (press) {
        const overlap = press.id !== e.pointerId;
        cancelPointer();
        if (overlap) return;
      }
      if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0) || !this.loaded ||
        (musicLibrary && !this.canInspect && (!this.musicArchiveInteractive || this.displayLayout.grid))) {
        clearClicks();
        return;
      }
      released = undefined;
      if (e.pointerType !== "mouse") {
        this.hoveredEntryKey = undefined;
        clicked = undefined;
      }
      // A native drag or window switch can retire the pointer before capture.
      try { canvas.setPointerCapture(e.pointerId); }
      catch (error) {
        clearClicks();
        if (error instanceof DOMException) return;
        throw error;
      }
      if (!canvas.hasPointerCapture(e.pointerId)) { clearClicks(); return; }
      // A pen or touch taking over a coast/snap holds its current center via
      // begin/end too. Only a mouse may pan it; the new contact owns the swipe.
      const matrix = (e.pointerType === "mouse" || this.matrixDrag.moving) && this.musicArchiveInteractive &&
        !this.shelfView && !this.displayLayout.grid && !this.targetDetail && this.detail < .01;
      press = {
        id: e.pointerId, x: e.clientX, y: e.clientY, previousX: e.clientX, started: performance.now(),
        matrix, travel: 0, threshold: musicLibrary ? musicPointerDragThreshold(this.displayLayout.effective) : 6,
      };
      if (matrix) {
        const spacing = this.spatialSpacing;
        const origin = this.model.position.clone();
        const project = (point: THREE.Vector3) => {
          point.project(this.camera);
          return { x: point.x * canvas.clientWidth / 2, y: -point.y * canvas.clientHeight / 2 };
        };
        const p = project(origin.clone()), lane = project(origin.clone().add(new THREE.Vector3(spacing.column, 0, 0))),
          row = project(origin.clone().add(new THREE.Vector3(0, 0, spacing.row)));
        this.matrixDrag.begin(e.clientX, e.clientY,
          { lane: this.columnCamera.value / spacing.column + MUSIC_ARRAY_VIEW.centerLane,
            row: (-this.rail.value - 2.17) / spacing.row + MUSIC_ARRAY_VIEW.centerRow },
          { lane: { x: lane.x - p.x, y: lane.y - p.y }, row: { x: row.x - p.x, y: row.y - p.y } }, performance.now());
      }
      this.dragging = this.canInspect;
    });
    canvas.addEventListener("pointermove", (e) => {
      const current = press;
      if (current && e.pointerId !== current.id) return;
      if (current && e.pointerType === "mouse" && !(e.buttons & 1)) { cancelPointer(); return; }
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) { cancelPointer(); return; }
      if (e.pointerType === "mouse") this.pointer.set(
        (e.clientX - r.left) / r.width - 0.5,
        (e.clientY - r.top) / r.height - 0.5,
      );
      // ARRAY tolerates a wider single pick, but neither half of a double-click
      // may leave the smaller radius, even on a reversal within one frame.
      if (current && current.travel <= current.threshold) {
        const distance = (p: PointerEvent) => Math.hypot(p.clientX - current.x, p.clientY - current.y);
        current.travel = Math.max(current.travel, distance(e));
        if (current.travel <= current.threshold && e.getCoalescedEvents) {
          for (const sample of e.getCoalescedEvents()) current.travel = Math.max(current.travel, distance(sample));
        }
        if (current.travel > doubleClickSlop) clearClicks();
      }
      if (current?.matrix && e.pointerType === "mouse" && this.matrixDrag.move(e.clientX, e.clientY, performance.now())) {
        this.hoveredEntryKey = undefined; this.matrixHoverCell = undefined;
        this.lastInteraction = this.clock;
        canvas.style.cursor = "grabbing";
        this.onHover?.(null);
        return;
      }
      if (current && this.dragging) {
        if (!this.canInspect) {
          this.dragging = false;
          return;
        }
        this.targetRotation = THREE.MathUtils.clamp(
          this.targetRotation + (e.clientX - current.previousX) * 0.004,
          -0.8,
          0.8,
        );
        current.previousX = e.clientX;
        return;
      }
      if (e.pointerType !== "mouse") return;
      if (this.reveal < 0.8 || this.detail > 0.2 || !this.loaded || !records.length) {
        this.hoveredEntryKey = undefined;
        return;
      }
      const hit = hitAt(e.clientX, e.clientY);
      this.hoveredEntryKey = this.shelfView ? hit?.cell.foobarEntryKey : undefined;
      this.matrixHoverCell = !this.shelfView ? hit?.cell : undefined;
      canvas.style.cursor = hit ? "pointer" : this.shelfView ? "default" : "grab";
      this.onHover?.(hit?.index ?? null);
    });
    canvas.addEventListener("pointerup", (e) => {
      if (!press || e.pointerId !== press.id) return;
      const current = press;
      press = undefined;
      this.dragging = false;
      if (current.matrix && this.matrixDrag.end(performance.now())) {
        clearClicks(); canvas.style.cursor = "grab"; return;
      }
      const dx = e.clientX - current.x, dy = e.clientY - current.y;
      if (e.pointerType !== "mouse" && this.detail < 0.2 && this.reveal >= 0.8 && this.loaded) {
        const swipe = swipeDirection(dx, dy, performance.now() - current.started);
        if (swipe) { this.onNavigate?.(swipe.axis, swipe.direction); return; }
      }
      const travel = Math.max(current.travel, Math.hypot(dx, dy));
      if (travel > current.threshold || (e.pointerType === "mouse" && e.button !== 0) ||
        this.detail > 0.2 || this.reveal < 0.8 || !this.loaded || !records.length) {
        clearClicks(); return;
      }
      const hit = hitAt(e.clientX, e.clientY);
      if (!hit) { clearClicks(); return; }
      if (!isCurrentHit(hit)) {
        clearClicks();
        this.onSelect?.(hit.index, hit.cell);
        // The first click may itself select the case. A deferred or rejected
        // selection cannot start a double-click on whatever replaces it.
        if (!isCurrentHit(hit)) return;
      }
      if (e.pointerType === "mouse" && travel <= doubleClickSlop && albumOpenInputReady()) released = hit;
      else clearClicks();
    });
    // Let the platform decide what constitutes a double-click. Two nearby
    // pointerups also occur during a re-grab and need not be a double-click.
    const sameHit = (a: Hit, b: Hit) => a.index === b.index && sameCell(a.cell, b.cell) &&
      a.cell.foobarEntryKey === b.cell.foobarEntryKey;
    canvas.addEventListener("click", (e) => {
      const hit = released, previous = clicked;
      clearClicks();
      if (!hit || !albumOpenInputReady() || ("pointerType" in e && e.pointerType && e.pointerType !== "mouse")) return;
      if (e.detail === 1 || (e.detail === 2 && previous?.detail === 1 &&
        previous.design === this.musicStyle.design && sameHit(previous, hit))) {
        clicked = { ...hit, design: this.musicStyle.design, detail: e.detail };
      }
    });
    canvas.addEventListener("dblclick", (e) => {
      const target = clicked;
      clearClicks();
      if (e.detail !== 2 || target?.detail !== 2 || !albumOpenInputReady() || target.design !== this.musicStyle.design) return;
      const hit = hitAt(e.clientX, e.clientY);
      if (hit && sameHit(hit, target) && isCurrentHit(hit))
        this.onOpenAlbum?.(hit.index);
    });
    const clearHover = () => {
      this.pointer.set(0, 0);
      this.hoveredEntryKey = undefined;
      this.matrixHoverCell = undefined;
      this.onHover?.(null);
    };
    const interrupt = () => { cancelPointer(); clearHover(); };
    // Normal pointerup also releases capture, before click. Only an unexpected
    // loss while still pressed should suppress the click or discard inertia.
    const lost = (e: PointerEvent) => { if (press?.id === e.pointerId) interrupt(); };
    canvas.addEventListener("pointercancel", lost);
    canvas.addEventListener("lostpointercapture", lost);
    canvas.addEventListener("pointerleave", clearHover);
    window.addEventListener("blur", interrupt);
    document.addEventListener("visibilitychange", () => { if (document.hidden) interrupt(); });
    return cancelPointer;
  }
  /** Color and depth attachments must support the same sample count. */
  get instrumentSamples() { return this.scenePass.supportedSamples; }

  /** A different archive instrument owns the canvas for this frame. Use the
   * same pacing clock and GPU fences; never run the record rack behind it. */
  drawInstrument(timestamp: number, draw: (renderer: THREE.WebGLRenderer) => void, maxFps: RenderQuality["maxFps"]): boolean {
    if (!this.loaded || !this.framePacer.canSubmit(timestamp, maxFps) || !this.prepareFrameSubmission()) return false;
    this.renderer.info.reset();
    draw(this.renderer);
    this.frameSubmitQueue.submitted();
    this.framePacer.submitted(timestamp);
    return true;
  }

  /** Keep input/animation updates current without queuing obsolete GPU frames. */
  updateForDisplay(time: number, cinematic?: Parameters<ArchiveScene["update"]>[1],
    renderAllowed?: boolean, maxFps = this.quality.maxFps): boolean {
    const before = this.renderer.info.render.frame;
    const previous = this.archiveDrawingEnabled;
    const timestamp = time * 1000;
    this.archiveDrawingEnabled = this.framePacer.canSubmit(timestamp, maxFps) ? renderAllowed : false;
    try { this.update(time, cinematic); }
    finally {
      this.archiveDrawingEnabled = previous;
      if (this.renderer.info.render.frame !== before) {
        this.frameSubmitQueue.submitted();
        this.framePacer.submitted(timestamp);
      }
    }
    return this.renderer.info.render.frame !== before;
  }
  private prepareFrameSubmission(): boolean {
    this.frameSubmitQueue.setLimit(2);
    return this.frameSubmitQueue.canSubmit();
  }
  private setAuxiliaryCoverage(fullCoverage: boolean) {
    this.arrayAppearance.setShadowCoverage(fullCoverage);
    this.arrayAppearance.patchAuxiliary(this.ao.normalMaterial, fullCoverage);
    // Three r183 uses an underscored field; the type definitions expose the older name.
    const depth = (this.bokeh as BokehPass & { _materialDepth?: THREE.MeshDepthMaterial })._materialDepth ?? this.bokeh.materialDepth;
    if (depth) this.arrayAppearance.patchAuxiliary(depth, fullCoverage);
  }
  update(
    time: number,
    cinematic?: { reveal: number; lift: number; zoom: number; time: number; musicIntro?: boolean; entryLayout?: "shelf" | "array" },
  ) {
    const elapsed = Math.max(0, time - this.last || 0.016);
    const dt = Math.min(elapsed, 0.05);
    this.last = time;
    this.clock = time;
    if (!this.loaded) return;
    const shelfIntroTime = cinematic?.musicIntro && cinematic.entryLayout === "shelf" ? cinematic.time : undefined;
    if (shelfIntroTime !== undefined) { cinematic = undefined; this.reveal = this.targetReveal = 1; }
    // Material/atlas preparation can delay a first frame. Do not catch up that
    // hidden time by skipping the lift and departure geometry in one update.
    if (!this.layoutWarmFrame) this.layoutTransition.advance(dt);
    const matrixPan = !this.shelfView && !cinematic ? this.matrixDrag.step(dt, this.reduced) : undefined;
    if (matrixPan && this.matrixDrag.settled && !this.matrixDrag.dragging) {
      const cell = musicArraySnapCell({ lane: Math.round(matrixPan.lane), row: matrixPan.row });
      this.matrixDrag.clear();
      const index = this.recordAtCell(cell);
      if (index >= 0 && !sameCell(cell, this.selectedCell)) this.onSelect?.(index, cell);
    }
    if (this.catalogView && this.displayCatalogVersion !== getMusicCatalogVersion()) {
      if (this.layoutTransition.active && this.catalogMotionFingerprint() !== this.layoutCatalogFingerprint) this.clearLayoutTransition();
      this.syncDisplayCatalog();
    }
    if (this.themeTransition) {
      if (this.themeTransition.update(time)) this.themeTransition = undefined;
      this.syncThemeStars();
    }
    const localArray = this.shelfView && !cinematic;
    const arrayComposition = localArray ? this.arrayComposition() : undefined;
    if (arrayComposition) this.arraySlotsInView = arrayComposition.visibleSlots;
    this.arrayAppearance.setBackground(this.scene.background as THREE.Color);
    if (this.arrayFade) {
      this.arrayFade.enabled = localArray || this.layoutTransition.active;
      const transforms = activeCaseAppearance(this.caseSettings).transforms;
      if (!this.layoutTransition.active) this.arrayFade.setFrontView(localArray && shelfIntroTime === undefined &&
        !this.targetDetail && this.detail < .001 && this.rotation === 0 && !this.outgoing.some(o => o.returnY !== null) &&
        (!transforms || !Object.keys(transforms).length));
      this.arrayFade.setBackground(this.arrayAppearance.backgroundColor);
    }
    const previewLift = musicLibrary ? localArray ? ARRAY_SELECTED_EXTRA_LIFT : MUSIC_PREVIEW_LIFT : 0.4;
    const blend = 1 - Math.exp(-dt * (this.reduced ? 35 : 2.8));
    this.reveal = cinematic
      ? cinematic.reveal
      : THREE.MathUtils.lerp(this.reveal, this.targetReveal, blend);
    const inspecting = this.targetDetail && (!musicLibrary || this.musicPresentation.placed);
    const aligningSelection = musicLibrary && this.musicNavigationLift && this.returnY !== null;
    this.rotation = this.reduced
      ? inspecting ? this.targetRotation : 0
      : inspecting && !aligningSelection
        ? THREE.MathUtils.lerp(this.rotation, this.targetRotation, blend)
        : returnStep(this.rotation, dt, this.reduced);
    if (musicLibrary && !cinematic) {
      this.musicPresentation.returnWhenAligned(this.rotation === 0);
      this.targetDetail = Number(this.musicPresentation.holdsDetail);
    }
    const presentationProgress = musicLibrary && !cinematic
      ? THREE.MathUtils.clamp(this.musicPlacement.update(this.targetDetail, dt, this.reduced), 0, 1)
      : 0;
    const musicIntro = Boolean(musicLibrary && cinematic?.musicIntro);
    // Music stops before the film's second extraction/inspection shot. The
    // last 400 ms hold the exact interactive pose instead of cutting to it.
    const shot = musicIntro ? Math.min(cinematic!.time, 27.12) : cinematic?.time ?? 29.1;
    const introSettle = musicIntro ? ease((shot - 25.3) / 1.42) : 0;
    if (cinematic) {
      this.scanTime = shot;
      this.scanBlend = 1;
    } else {
      this.scanTime += dt;
      this.scanBlend *= Math.exp(-dt * 3);
    }
    if (this.looping && !cinematic && !this.shelfView) this.rebaseCoordinates();
    const chosen = this.cellPosition(this.selectedCell);
    const selectedRow = this.selectedCell.row;
    const selectedLane = this.selectedCell.lane;
    const spacing = this.spatialSpacing;
    const navigationLift = musicLibrary && !cinematic && this.musicNavigationLift;
    // Independent lift ownership survives an interrupted return; fast motion
    // belongs only to detail navigation, never to the returning/archive phases.
    const detailNavigation = navigationLift && this.musicPresentation.placed;
    damp(this.shoulder, selectedRow, this.reduced ? 35 : detailNavigation ? MUSIC_ALBUM_SWITCH_RATE : 5, dt);
    damp(this.laneFocus, selectedLane, this.reduced ? 35 : detailNavigation ? MUSIC_ALBUM_SWITCH_RATE : 4, dt);
    const travelRate = this.reduced ? 35 : detailNavigation ? MUSIC_ALBUM_SWITCH_RATE : this.approachingLayout ? 12 : 3.7;
    damp(this.columnCamera, chosen.x, travelRate, dt);
    if (localArray && this.reduced) {
      this.shoulder = { value: selectedRow, velocity: 0 };
      this.laneFocus = { value: selectedLane, velocity: 0 };
      this.columnCamera = { value: chosen.x, velocity: 0 };
    }
    if (localArray) {
      this.arrayMotion.step(selectedLane, selectedRow, detailNavigation ? MUSIC_ALBUM_SWITCH_RATE : 9, dt, this.reduced, this.arraySlotsInView);
      const browseRail = this.arrayMotion.rail(selectedLane, spacing.row, MUSIC_ARRAY_VIEW.centerRow, MUSIC_ARRAY_VIEW.inspectionZ);
      if (presentationProgress === 0) this.arrayInspectionRail = { value: browseRail, velocity: -spacing.row * this.arrayMotion.velocity(selectedLane) };
      else if (this.reduced) this.arrayInspectionRail = { value: -2.17 - chosen.z, velocity: 0 };
      else damp(this.arrayInspectionRail, -2.17 - chosen.z, detailNavigation ? MUSIC_ALBUM_SWITCH_RATE : 9, dt);
      this.rail.value = THREE.MathUtils.lerp(browseRail, this.arrayInspectionRail.value, presentationProgress);
      this.rail.velocity = -spacing.row * this.arrayMotion.velocity(selectedLane) * (1 - presentationProgress) +
        this.arrayInspectionRail.velocity * presentationProgress + (this.arrayInspectionRail.value - browseRail) * this.musicPlacement.velocity;
    } else damp(
      this.rail,
      cinematic ? 0 : -2.17 - chosen.z,
      travelRate,
      dt,
    );
    if (matrixPan) {
      this.columnCamera = { value: (matrixPan.lane - MUSIC_ARRAY_VIEW.centerLane) * spacing.column, velocity: 0 };
      this.rail = { value: -2.17 - (matrixPan.row - MUSIC_ARRAY_VIEW.centerRow) * spacing.row, velocity: 0 };
      this.shoulder = { value: matrixPan.row, velocity: 0 };
      this.laneFocus = { value: matrixPan.lane, velocity: 0 };
    }
    if (detailNavigation && this.reduced) {
      this.shoulder = { value: selectedRow, velocity: 0 };
      this.laneFocus = { value: selectedLane, velocity: 0 };
      this.columnCamera = { value: chosen.x, velocity: 0 };
      if (!localArray) this.rail = { value: -2.17 - chosen.z, velocity: 0 };
    }
    if (cinematic) {
      this.rail.value = musicIntro ? -2.17 - chosen.z : 0;
      this.rail.velocity = 0;
      this.lift.value = musicIntro
        ? THREE.MathUtils.lerp(extraction(shot), previewLift, introSettle)
        : extraction(shot);
      this.lift.velocity = 0;
      this.shoulder.value = selectedRow;
      if (musicIntro) this.shoulder.velocity = 0;
      this.laneFocus.value = selectedLane;
      this.laneFocus.velocity = 0;
      this.columnCamera.value = chosen.x;
      this.columnCamera.velocity = 0;
    }
    // Keep the illuminated set near the origin. Lateral navigation is a track
    // movement of the whole array, just like the existing front/back rail.
    const trackX = cinematic && !musicIntro ? 0 : this.columnCamera.value;
    // Cells arrive in rack order. Read each neighbour's remembered spring once
    // per run, not once per record. The active inspection rail stays live.
    let railLane = NaN, laneZ = 0;
    const railAt = (lane: number) => {
      if (!localArray || lane === selectedLane) return this.rail.value;
      if (lane !== railLane) {
        railLane = lane;
        laneZ = this.arrayMotion.rail(lane, spacing.row, MUSIC_ARRAY_VIEW.centerRow, MUSIC_ARRAY_VIEW.inspectionZ);
      }
      return laneZ;
    };
    const center = {
      lane: this.columnCamera.value / spacing.column + 2,
      row: (-this.rail.value - 2.17) / spacing.row + 15.5,
    };
    let paintLane = NaN, paint = { alpha: 1, tint: 0 };
    const laneAppearance = (lane: number) => {
      if (localArray && lane !== paintLane) {
        paintLane = lane;
        paint = arrayLaneAppearance(lane, center.lane);
      }
      return paint;
    };
    const fixed = !musicIntro && (!!cinematic || !this.looping);
    const ordinaryCells = this.bindDisplayPool(center, spacing, fixed, localArray);
    const shelves = this.boundShelves;
    const spatialEntry = cinematic ? ease((shot - 21.9) / .86) : this.reveal;
    const spatialEntranceTime = THREE.MathUtils.clamp((shot - 21.92) / .75, 0, 1);
    const entryZ = cinematic ? -23 * (1 - spatialEntranceTime) ** 2 : -28 * (1 - spatialEntry);
    const entryCaseTop = this.caseLayout.bounds.max[1];
    const shelfBottom = MUSIC_ARRAY_VIEW.floorY + this.caseLayout.bounds.min[1];
    const shelfCount = this.shelfView ? getMusicCatalogShelves().length : 0;
    const slotFrames = shelfIntroTime !== undefined ? new Map<string, ShelfSlotFrame>() : undefined;
    // Never mutate a captured flight frame. Reuse an unchanged rack or share
    // its stationary slots with a new snapshot when only one lane scrolls.
    if (localArray && !this.layoutTransition.active && !slotFrames && this.sceneResources) {
      this.rackSlots = this.sceneResources.browseSlots(ordinaryCells, spacing, trackX, this.caseLayout.center,
        entryZ, shelfBottom, shelfCount, laneAppearance, railAt);
    } else if (this.shelfView && !(this.layoutTransition.active && this.layoutRackFrame)) {
      const previous = this.rackSlots;
      let next = previous.length === ordinaryCells.length ? previous : new Array<MusicSceneSlot>(ordinaryCells.length);
      for (let i = 0; i < ordinaryCells.length; i++) {
        const cell = ordinaryCells[i], lane = cell.lane, row = cell.row - MUSIC_ARRAY_VIEW.firstRow;
        const x = (lane - MUSIC_ARRAY_VIEW.centerLane) * spacing.column - trackX + this.caseLayout.center.x;
        const z = (cell.row - MUSIC_ARRAY_VIEW.centerRow) * spacing.row + entryZ + railAt(lane) + this.caseLayout.center.z;
        const { alpha, tint } = laneAppearance(lane);
        const visible = lane >= 0 && lane < shelfCount && alpha >= .0001;
        const frontZ = z + (row + 1.5) * Math.abs(spacing.row);
        const old = previous[i];
        if (!old || old.lane !== lane || old.row !== row || old.x !== x || old.y !== shelfBottom || old.z !== z ||
            old.alpha !== alpha || old.tint !== tint || old.visible !== visible || (lane >= 0 && old.assembly?.frontZ !== frontZ)) {
          if (next === previous) next = previous.slice();
          const assembly = lane >= 0 ? { laneX: x, frontZ, floorY: shelfBottom, rowRatio: (row + 1.5) / (MUSIC_SHELF_VIEW.slots + 2) } : undefined;
          next[i] = { x, y: shelfBottom, z, alpha, tint, visible, row, lane, assembly };
        } else if (next !== previous) next[i] = old;
        if (slotFrames && next[i].assembly) slotFrames.set(cellKey(cell), next[i].assembly!);
      }
      this.rackSlots = next;
    }
    if (localArray) {
      const hoveredKey = this.musicArchiveInteractive && !this.targetDetail && !this.dragging
        ? this.hoveredEntryKey : undefined;
      this.arrayCaseMotion.stepScene(ordinaryCells, this.selectedCell, this.outgoing,
        this.quality.wave, hoveredKey, dt, this.reduced);
    }
    const hoverKey = !this.shelfView && !cinematic && !this.matrixDrag.moving && !this.targetDetail && !this.layoutTransition.active && this.matrixHoverCell
      ? cellKey(this.matrixHoverCell) : undefined;
    if (hoverKey && !this.matrixHover.has(hoverKey)) this.matrixHover.set(hoverKey, 0);
    for (const [key, value] of this.matrixHover) {
      const next = THREE.MathUtils.lerp(value, key === hoverKey ? .28 : 0, this.reduced ? 1 : 1 - Math.exp(-dt * 14));
      if (next < .0001 && key !== hoverKey) this.matrixHover.delete(key); else this.matrixHover.set(key, next);
    }
    this.pulses = this.pulses.filter((p) => time - p.time < 3.2);
    const aligningCopy = this.outgoing.some((o) => o.returnY !== null);
    const idle =
      !cinematic &&
      shelfIntroTime === undefined &&
      !this.layoutTransition.active &&
      !this.reduced &&
      this.targetReveal > 0 &&
      !this.targetDetail &&
      this.detail < 0.01 &&
      this.returnY === null &&
      !aligningCopy &&
      time - this.lastInteraction > 2.5;
    this.idleGain = cinematic
      ? 0
      : THREE.MathUtils.lerp(
          this.idleGain,
          idle ? musicLibrary ? qualityIdleGain(this.quality.wave) : 1 : 0,
          1 - Math.exp(-dt * (idle ? 0.8 : 4)),
        );
    this.pulseGain = THREE.MathUtils.lerp(
      this.pulseGain,
      this.targetDetail || this.returnY !== null || aligningCopy ? 0 : 1,
      1 - Math.exp(-dt * 8),
    );
    const localArrayBase = .025 + .04 * Math.max(Math.abs(this.caseLayout.bounds.min[2]), Math.abs(this.caseLayout.bounds.max[2])) +
      .001 * Math.max(Math.abs(this.caseLayout.bounds.min[1]), Math.abs(this.caseLayout.bounds.max[1]));
    const samples = musicLibrary && !localArray && !cinematic && !this.deferSelectionPulse && !this.pendingPulse
      ? this.matrixSamples : undefined;
    samples?.begin(center.lane, center.row, this.shoulder.value, this.laneFocus.value);
    samples?.prepareField(this.pulses, time, this.quality.wave, this.matrixHover);
    const rippleLimit = musicLibrary ? qualityWaveLimit(this.quality.wave) : .6;
    const field = (row: number, lane: number) => {
      if (localArray) {
        return localArrayBase + this.arrayCaseMotion.sample(lane, row) * (1 - presentationProgress);
      }
      if (musicIntro) {
        // Recenter the authored wave on whichever album the library selected.
        // The same looping cells, resting shoulders and lane weights are used
        // on both sides of the handoff, so no rows pop or change altitude.
        const opening = cinematicField(row - selectedRow + 12, lane - selectedLane + 2, shot);
        const resting = settlingWave(row - selectedRow, 26.56) * columnStrength(lane, selectedLane);
        return THREE.MathUtils.lerp(opening, musicMatrixHeight(resting, this.caseLayout.bounds), introSettle);
      }
      if (cinematic)
        return cinematicField(
          row,
          lane,
          shot,
          this.shoulder.value,
          this.laneFocus.value,
        );
      const sample = samples ? samples.index(row, lane) : -1;
      if (sample >= 0) {
        const cached = samples!.get(sample);
        if (!Number.isNaN(cached)) return cached;
      }
      const worldRow = row + this.coordinateOrigin.row, worldLane = lane + this.coordinateOrigin.lane;
      let height = (this.scanBlend ? archiveWave(worldRow, worldLane, this.scanTime) * this.scanBlend : 0) +
        (this.idleGain ? idleWave(worldRow, worldLane, time) * this.idleGain : 0);
      if (!cinematic && !this.reduced) {
        let ripple = 0;
        if (samples) {
          if (this.pulses.length) ripple = samples.ripple(row, lane, sample);
        } else for (let i = 0; i < this.pulses.length; i++) {
          const p = this.pulses[i], dy = row - p.row, dx = lane - p.lane;
          const distance = Math.hypot(dy, dx * 2.2), age = time - p.time;
          ripple += (musicLibrary ? qualitySelectionWave(this.quality.wave, distance, age) * ease(distance / 1.2) : this.selectionPulse(distance, age)) *
            (this.deferSelectionPulse ? rippleEnvelope(distance, age) : 1);
        }
        height += THREE.MathUtils.clamp(ripple, -rippleLimit, rippleLimit) * this.pulseGain;
      }
      const restingHeight = height + (sample >= 0 ? samples!.rest(sample) :
        settlingWave(row - this.shoulder.value, 26.56) * columnStrength(lane, this.laneFocus.value));
      if (this.shelfView) return Math.max(localArrayBase, restingHeight);
      const heightWithHover = this.matrixHover.size ? restingHeight +
        (samples ? samples.hover(row, lane, sample) : this.matrixHover.get(`${lane}:${row}`) ?? 0) : restingHeight;
      const result = musicLibrary ? musicMatrixHeight(heightWithHover, this.caseLayout.bounds) : heightWithHover;
      if (sample >= 0) samples!.set(sample, result);
      return result;
    };
    const selectedBase = chosen.y + field(selectedRow, selectedLane);
    if (!cinematic) {
      if (this.returnY !== null && this.rotation !== 0) {
        this.lift.value = this.returnY - selectedBase;
        this.lift.velocity = 0;
      } else {
        this.returnY = null;
        if (navigationLift) {
          // Placement stays at one throughout a detail switch. Giving the new
          // box its own spring lets it rise from its slot while its predecessor
          // returns, and preserves its actual height if Escape interrupts it.
          const aligningNeighbor = this.outgoing.some((o) => o.returnY !== null &&
            o.cell.lane === selectedLane && Math.abs(o.cell.row - selectedRow) < 5);
          const liftTarget = this.musicPresentation.placed
            ? !this.reduced && aligningNeighbor ? 0 : this.inspectionLift
            : previewLift * this.targetReveal;
          if (this.reduced) this.lift = { value: liftTarget, velocity: 0 };
          else damp(this.lift, liftTarget, detailNavigation ? MUSIC_ALBUM_SWITCH_RATE : 4.2, dt);
        } else if (musicLibrary && (presentationProgress > 0 || !this.musicPlacement.settled || this.targetDetail)) {
          // The same progress also controls yaw, elevation, zoom and pan below.
          // Browsing keeps its own lift spring for selection ripples and copies.
          const restingLift = previewLift * this.targetReveal;
          this.lift.value = THREE.MathUtils.lerp(restingLift, this.inspectionLift, presentationProgress);
          this.lift.velocity = this.musicPlacement.value === presentationProgress
            ? (this.inspectionLift - restingLift) * this.musicPlacement.velocity : 0;
        } else if (localArray && this.reduced) {
          this.lift = { value: previewLift * this.targetReveal, velocity: 0 };
        } else damp(
          this.lift,
          this.targetDetail
            ? INSPECTION_LIFT
            : this.outgoing.some(
                  (o) =>
                    o.returnY !== null &&
                    o.cell.lane === selectedLane &&
                    Math.abs(o.cell.row - selectedRow) < 5,
                )
              ? 0
              : previewLift * this.targetReveal,
          this.reduced
            ? 35
            : localArray ? 13 : this.deferSelectionPulse &&
                !this.targetDetail &&
                this.lift.value < 0.4
              ? 7.6
              : 4.2,
          dt,
        );
      }
    }
    const cameraTarget = this.targetDetail
      ? ease((this.lift.value - 0.8) / 2.4)
      : this.returnY !== null
        ? this.detail
        : ease((this.lift.value - previewLift) / (INSPECTION_LIFT - previewLift));
    this.detail = cinematic
      ? musicIntro ? 0 : musicLibrary ? musicCinematicPose(shot).detail : cinematic.zoom
      : musicLibrary ? presentationProgress : THREE.MathUtils.lerp(this.detail, cameraTarget, blend);
    const detail = this.detail;
    this.decryption.update(dt, detail > .78 && this.lift.value > 3.3, this.reduced,
      cinematic ? shot + 5 : undefined);
    this.appearance.apply(this.model, ease(this.lift.value / 0.4));
    this.appearance.setClarity(this.model, this.decryption.clarity);
    // Reference 26.92–27.76: the array travels horizontally into a white field.
    for (let i = this.outgoing.length - 1; i >= 0; i--) {
      const o = this.outgoing[i];
      const p = this.cellPosition(o.cell, this.returningPosition, spacing);
      const baseY = p.y + field(o.cell.row, o.cell.lane);
      o.group.rotation.y = detailNavigation && this.reduced ? 0 : returnStep(o.group.rotation.y, dt, this.reduced);
      if (detailNavigation && this.reduced) {
        o.returnY = null;
        o.lift = { value: 0, velocity: 0 };
      } else if (o.returnY !== null) {
        o.lift.value = o.returnY - baseY;
        o.lift.velocity = 0;
        if (o.group.rotation.y === 0) o.returnY = null;
      } else if (localArray && this.reduced) o.lift = { value: 0, velocity: 0 };
      else damp(o.lift, 0, this.reduced ? 35 : detailNavigation ? MUSIC_ALBUM_SWITCH_RATE : localArray ? o.cell.lane === selectedLane ? 13 : 7 : 4.5, dt);
      o.group.position.set(
        p.x - trackX,
        baseY + o.lift.value,
        p.z + entryZ + railAt(o.cell.lane),
      );
      // Returning copies from a retired foreground lane leave with their shelf.
      o.group.visible = !localArray || o.cell.lane >= selectedLane;
      const quality = ease(o.lift.value / 0.4);
      if (!o.instanced) {
        this.appearance.apply(o.group, quality);
        o.clarity = this.reduced ? 0 : o.clarity * Math.exp(-dt * 9);
        this.appearance.setClarity(o.group, o.clarity);
      }
      const { row, lane } = o.cell;
      o.group.rotation.x = localArray ? 0 :
        (field(row + 0.5, lane) - field(row - 0.5, lane)) *
        0.024 *
        Math.sign(spacing.row) *
        (1 - detail) *
        (1 - quality);
      if (o.lift.value < 0.0001 && Math.abs(o.group.rotation.y) < 0.0001) {
        this.scene.remove(o.group);
        this.appearance.dispose(o.group);
        this.outgoing.splice(i, 1);
      }
    }
    if (
      this.pendingPulse &&
      !cinematic &&
      !this.targetDetail &&
      this.targetReveal
    ) {
      const selectedY = selectedBase + this.lift.value;
      const oldCardsLower = this.outgoing.every(
        (old) =>
          old.cell.lane !== selectedLane ||
          Math.abs(old.cell.row - selectedRow) > 4 ||
          old.group.position.y + 0.015 < selectedY,
      );
      // The new file causes the wave: finish most of its rise and let nearby
      // outgoing files get below it before starting the outward pulse.
      if (this.lift.value >= 0.35 && this.returnY === null && oldCardsLower) {
        if (!this.reduced) this.emitPulse(this.pendingPulse);
        this.pendingPulse = null;
      }
    }
    // Resolve returning copies before restoring their array instances, avoiding
    // a missing file for one frame at the ownership handoff.
    const returnRows = this.returnRows;
    returnRows.clear();
    for (const old of this.outgoing) returnRows.set(cellKey(old.cell), old.instanced ? old.group : null);
    returnRows.set(cellKey(this.selectedCell), null);
    this.motionGeometrySamples = [];
    const matrix = this.rowMatrix;
    if (this.layoutTransition.active && !this.layoutTransition.targetsReady) {
      // Departing-only copies still fly and draw, but have no endpoint pose.
      for (let i = 0, end = this.layoutTransition.targetLimit; i < end; i++) {
        const p = this.positions[i], cell = this.cells[i];
        if (!cell.foobarEntryKey) continue;
        const slope = localArray ? 0 : (field(cell.row + .5, cell.lane) - field(cell.row - .5, cell.lane)) * Math.sign(spacing.row);
        setRowMatrix(matrix, p.x - trackX, p.y + field(cell.row, cell.lane), p.z + entryZ + railAt(cell.lane), slope * .024 * (1 - detail), 1);
        this.layoutTransition.primeTarget(cell, matrix);
      }
      const selectedMatrix = new THREE.Matrix4().compose(new THREE.Vector3(chosen.x - trackX,
        chosen.y + field(selectedRow, selectedLane) + this.lift.value, chosen.z + entryZ + railAt(selectedLane)),
        new THREE.Quaternion(), new THREE.Vector3(1, 1, 1));
      this.layoutTransition.primeTarget(this.selectedCell, selectedMatrix, true);
    }
    let lastRenderable = -1;
    const pools = musicLibrary ? [...this.instances, this.covers?.array, this.covers?.arrayInsert,
      this.rhineInfo?.arrayLabel, this.rhineInfo?.arrayBadge].filter((mesh): mesh is THREE.InstancedMesh => !!mesh) : this.instances;
    const sharedInstanceMatrix = musicLibrary ? this.instanceTransforms.bind(pools) : undefined;
    this.drawSlots.length = 0;
    const shellRows = musicLibrary ? this.arrayAppearance.bindShellRows(pools) : undefined;
    // Resolve buffer ownership once after binding. Diagnostic independent
    // matrices, multiple row pools and Hi-Res rails still get their own writes.
    const matrixWriters = pools.filter((mesh, i) => i === 0 || mesh.instanceMatrix !== sharedInstanceMatrix);
    const rowWriters = pools.filter((mesh, i) => i === 0 || mesh.instanceColor !== shellRows);
    const rails = this.instances.filter(mesh => mesh.userData.hiResRail)
      .map(mesh => mesh.geometry.getAttribute("hiResAlbum") as THREE.InstancedBufferAttribute);
    // Crossing the room doesn't inherently require per-fragment discard.
    // The actual rows decide coverage; moving shelves still carry their tint.
    let fullCoverage = musicLibrary;
    const flightPoses = this.layoutTransition.active && this.layoutTransition.targetsReady;
    for (let i = 0; i < this.positions.length; i++) {
      const p = this.positions[i];
      const { row, lane } = this.cells[i];
      const rowAppearance = this.layoutTransition.active
        ? this.layoutTransition.appearance(this.cells[i], laneAppearance(lane)) : laneAppearance(lane);
      const recordIndex = shelves ? this.boundRecords[i] : this.recordAtCell(this.cells[i]);
      if (recordIndex >= 0) lastRenderable = i;
      const returning = this.layoutTransition.active ? undefined : returnRows.get(shelves ? this.boundKeys[i] : cellKey(this.cells[i]));
      const scale = (!this.layoutTransition.active && rowAppearance.alpha < .0001) ||
          (this.layoutTransition.active ? this.layoutTransition.isSelected(this.cells[i]) : returning === null) ||
          (this.catalogView && recordIndex < 0) ||
          (fixed && i >= (musicLibrary ? 5 * this.poolRows : 160)) ? 0 : 1;
      if (returning) matrix.compose(returning.position, returning.quaternion, this.rowScale.setScalar(scale));
      else if (!flightPoses || !scale || !this.layoutTransition.occurrenceId(this.cells[i])) {
        const slope = localArray ? 0 : (field(row + .5, lane) - field(row - .5, lane)) * Math.sign(spacing.row);
        setRowMatrix(matrix, p.x - trackX, p.y + field(row, lane), p.z + entryZ + railAt(lane), slope * .024 * (1 - detail), scale);
      }
      if (scale) {
        // Keep the logical pose for picking and future transitions, even if
        // this packed row currently passes no sample of the 4x4 Bayer mask.
        if (!localArray || this.layoutTransition.active || rowAppearance.alpha > EMPTY_ROW_ALPHA) {
          fullCoverage &&= rowAppearance.alpha >= FULL_ROW_ALPHA;
          this.drawSlots.push(i);
        }
        if (this.layoutTransition.active) this.layoutTransition.apply(matrix, this.cells[i]);
        const slot = slotFrames?.get(cellKey(this.cells[i]));
        if (shelfIntroTime !== undefined && slot) shelfEntryPose(matrix, shelfIntroTime, slot, entryCaseTop);
        if ((this.layoutTransition.active || shelfIntroTime !== undefined) && this.motionGeometrySamples.length < 8) {
          const { position: p, scale: s } = musicGeometryPose(matrix);
          if (s.x * s.y * s.z > 1e-9 && rowAppearance.alpha > .001) this.motionGeometrySamples.push({
            id: this.layoutTransition.occurrenceId(this.cells[i]), cell: cellKey(this.cells[i]), offset: [lane - selectedLane, row - selectedRow], entry: this.cells[i].foobarEntryKey,
            position: p.toArray(), scale: s.toArray(), worldCenter: new THREE.Vector3(this.caseLayout.center.x,
              this.caseLayout.center.y, this.caseLayout.center.z).applyMatrix4(matrix).toArray() });
        }
      }
      for (const inst of matrixWriters) inst.setMatrixAt(i, matrix);
      for (const inst of rowWriters)
        this.arrayAppearance.write(inst, i, rowAppearance.alpha, rowAppearance.tint);
      for (const flags of rails) {
        const hiRes = this.hiResAlbums[recordIndex] ? 1 : 0;
        if (flags.getX(i) !== hiRes) { flags.setX(i, hiRes); flags.needsUpdate = true; }
      }
      if (musicLibrary && this.covers) {
        this.covers.setSlot(i, shelves ? this.boundCovers[i] : records[recordIndex]);
        this.rhineInfo?.setSlot(i, records[recordIndex], recordIndex >= 0 ? recordIndex : undefined);
      }
    }
    for (const inst of matrixWriters) inst.instanceMatrix.needsUpdate = true;
    for (const inst of pools)
      this.arrayAppearance.finish(inst, fullCoverage, this.shelfView || this.layoutTransition.active || !fullCoverage);
    // Finite shelves submit only their occupied prefix to the GPU. A zero-scale
    // matrix still runs the entire shell's vertex shader, including depth passes.
    const submitted = this.shelfView && !this.layoutTransition.active ? lastRenderable + 1 : this.positions.length;
    for (const inst of pools) inst.count = submitted;
    if (musicLibrary) this.covers?.trimSlots(this.positions.length);
    this.model.position.set(
      chosen.x - trackX,
      chosen.y + field(selectedRow, selectedLane) + this.lift.value,
      chosen.z + entryZ + railAt(selectedLane),
    );
    // Extraction only changes elevation. Reframing belongs to the camera.
    this.model.rotation.set(
      localArray ? 0 : (field(selectedRow + 0.5, selectedLane) -
        field(selectedRow - 0.5, selectedLane)) *
        0.024 *
        Math.sign(spacing.row) *
        (1 - detail) *
        (1 - ease(this.lift.value / 0.4)),
      cinematic ? 0 : this.rotation,
      0,
    );
    this.model.scale.setScalar(1);
    this.model.updateMatrix();
    this.layoutTransition.apply(this.model.matrix, this.selectedCell, true);
    const entryRestingPoint = shelfIntroTime !== undefined ? new THREE.Vector3(this.caseLayout.center.x,
      this.caseLayout.center.y, this.caseLayout.center.z).applyMatrix4(this.model.matrix) : undefined;
    const selectedSlotFrame = slotFrames?.get(cellKey(this.selectedCell));
    if (shelfIntroTime !== undefined && selectedSlotFrame)
      shelfEntryPose(this.model.matrix, shelfIntroTime, selectedSlotFrame, entryCaseTop);
    const modelPose = musicGeometryPose(this.model.matrix);
    this.model.position.copy(modelPose.position); this.model.quaternion.copy(modelPose.rotation); this.model.scale.copy(modelPose.scale);
    let entryVisiblePoint: THREE.Vector3 | undefined;
    this.shelfEntryVisibleHeight = this.shelfEntryDeckY = undefined;
    if (shelfIntroTime !== undefined && selectedSlotFrame) {
      const assembly = shelfAssemblySlot(shelfEntryFrame(shelfIntroTime).deployment, selectedSlotFrame);
      const corners = this.caseCorners(this.model.matrix), bottom = Math.min(...corners.map(point => point.y)), top = Math.max(...corners.map(point => point.y));
      this.shelfEntryDeckY = assembly.deckY;
      this.shelfEntryVisibleHeight = Math.max(0, top - Math.max(bottom, assembly.deckY));
      entryVisiblePoint = new THREE.Vector3(this.caseLayout.center.x, this.caseLayout.center.y,
        this.caseLayout.center.z).applyMatrix4(this.model.matrix);
      entryVisiblePoint.y = (Math.max(assembly.deckY, bottom) + Math.max(assembly.deckY, top)) / 2;
    }
    // Measured from frame 787: X edge (382,-204), adjacent row (78,38).
    // The label vertical edge constrains height; the file base is occluded.
    // Do not calibrate field of view from the visible fragment of a file.
    const orbit = ease((shot - 22.6) / 1.6);
    const settle = ease((shot - 24.25) / 2.25);
    const navigationOrbit = musicLibrary && !cinematic && !localArray
      ? this.musicCamera.navigation(this.columnCamera.velocity / spacing.column,
          this.rail.velocity / spacing.row, detail, dt, this.reduced)
      : { yaw: 0, elevation: 0 };
    const arrayCamera = musicLibrary && !cinematic ? this.shelfView
      ? { ...MUSIC_ARRAY_VIEW, yaw: -38, elevation: 35, span: 10.5, aim: { x: -.7, y: -.6, z: -.3 } }
      : MUSIC_ARRAY_VIEW : undefined;
    const yaw = THREE.MathUtils.degToRad(arrayCamera?.yaw ?? 89 - 22 * orbit - 8 * settle) + navigationOrbit.yaw;
    const elevation = THREE.MathUtils.degToRad(
      arrayCamera?.elevation ?? 3 + 40 * ease((shot - 21.96) / 0.22) - 8 * orbit - 16 * settle +
        (musicIntro ? 6 * introSettle : musicLibrary && !cinematic ? 6 : 0),
    ) + navigationOrbit.elevation;
    const span = arrayCamera?.span ?? THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(10.8, 10.3, orbit),
      7.33,
      settle,
    );
    const distance = THREE.MathUtils.lerp(
      arrayCamera?.distance ?? THREE.MathUtils.lerp(28 + 7 * orbit, 140, settle),
      72,
      detail,
    );
    const arrayAim = new THREE.Vector3(
      arrayCamera?.aim.x ?? -1.091,
      arrayCamera?.aim.y ?? THREE.MathUtils.lerp(-2.55 + 0.4 * orbit, -0.045, settle),
      arrayCamera?.aim.z ?? THREE.MathUtils.lerp(2.48, 0.481, settle),
    );
    const cameraAim = arrayAim.clone();
    const viewDirection = new THREE.Vector3(
      -Math.sin(yaw) * Math.cos(elevation),
      Math.sin(elevation),
      Math.cos(yaw) * Math.cos(elevation),
    );
    if (cinematic) {
      const earlyTurn = ease((shot - 27.3) / 1.3);
      const finalTurn = ease((shot - 28.6) / 5.4);
      const musicPose = musicCinematicPose(shot, THREE.MathUtils.radToDeg(yaw), THREE.MathUtils.radToDeg(elevation));
      const shotYaw = musicLibrary ? THREE.MathUtils.degToRad(musicPose.yaw)
        : yaw - THREE.MathUtils.degToRad(9 * earlyTurn + 32 * finalTurn);
      const shotElevation = musicLibrary ? THREE.MathUtils.degToRad(musicPose.elevation)
        : elevation - THREE.MathUtils.degToRad(1.5 * earlyTurn + 3.7 * finalTurn);
      viewDirection.set(
        -Math.sin(shotYaw) * Math.cos(shotElevation),
        Math.sin(shotElevation),
        Math.cos(shotYaw) * Math.cos(shotElevation),
      );
    } else if (musicLibrary) {
      // The archive rests at 25° above the cover; inspection stays at 20°.
      // Both angles use the extraction progress, with no separate pan phase.
      const detailYaw = THREE.MathUtils.degToRad(8);
      const inspectionYaw = THREE.MathUtils.lerp(yaw, detailYaw, detail);
      const inspectionElevation = THREE.MathUtils.lerp(elevation, MUSIC_DETAIL_ELEVATION, detail);
      viewDirection.set(
        -Math.sin(inspectionYaw) * Math.cos(inspectionElevation),
        Math.sin(inspectionElevation),
        Math.cos(inspectionYaw) * Math.cos(inspectionElevation),
      );
    } else {
      viewDirection
        .lerp(new THREE.Vector3(-0.277, 0.238, 0.931), detail)
        .normalize();
    }
    if (cinematic) {
      const pan = ease((shot - 25.4) / 0.95);
      const right = new THREE.Vector3()
        .crossVectors(new THREE.Vector3(0, 1, 0), viewDirection)
        .normalize();
      cameraAim.addScaledVector(
        right,
        -2.05 * (1 - pan) * ease((shot - 24.2) / 0.8),
      );
    }
    if (cinematic && shot >= 25.05 && shot <= 27.3) {
      // Frames 760–785: the camera carries the same physical column from the
      // right into the selected position while the neighboring crests subside.
      const pan = ease((shot - 25.4) / 1.05);
      const right = new THREE.Vector3()
        .crossVectors(new THREE.Vector3(0, 1, 0), viewDirection)
        .normalize();
      const up = new THREE.Vector3()
        .crossVectors(viewDirection, right)
        .normalize();
      const pixelScale = 1080 / span;
      const anchorAim = this.model.position
        .clone()
        .add(musicLibrary
          ? new THREE.Vector3(this.caseLayout.bounds.min[0], this.caseLayout.bounds.max[1], 0)
          : new THREE.Vector3(-2.5, 3.7, 0));
      anchorAim.addScaledVector(
        right,
        -(THREE.MathUtils.lerp(840, 518, pan) - 960) / pixelScale,
      );
      anchorAim.addScaledVector(
        up,
        -(540 - THREE.MathUtils.lerp(340, 288, pan)) / pixelScale,
      );
      cameraAim.lerp(anchorAim, ease((shot - 25.05) / 0.35));
    }
    if (cinematic && shot > 27.3) {
      const close = ease((shot - 27.3) / 6.7);
      const extractionCamera = ease((shot - 27.3) / 1.25);
      const musicAnchor = musicLibrary ? musicExtractionAnchor(shot) : null;
      const screenX = musicAnchor?.x ?? THREE.MathUtils.lerp(
        518 - 98 * extractionCamera,
        618,
        close,
      );
      const screenY = musicAnchor?.y ?? THREE.MathUtils.lerp(
        296 + 34 * extractionCamera,
        287,
        close,
      );
      const pixelScale = 1080 / THREE.MathUtils.lerp(span, 5.9, detail);
      const right = new THREE.Vector3()
        .crossVectors(new THREE.Vector3(0, 1, 0), viewDirection)
        .normalize();
      const up = new THREE.Vector3()
        .crossVectors(viewDirection, right)
        .normalize();
      const anchorAim = this.model.position
        .clone()
        .add(musicLibrary
          ? new THREE.Vector3(this.caseLayout.bounds.min[0], this.caseLayout.bounds.max[1], 0)
          : new THREE.Vector3(-2.5, 3.7, 0));
      anchorAim.addScaledVector(right, -(screenX - 960) / pixelScale);
      anchorAim.addScaledVector(up, -(540 - screenY) / pixelScale);
      // The preceding shot already holds this corner. Starting again from the
      // array aim caused a visible camera jump at the extraction boundary.
      if (musicLibrary) cameraAim.copy(anchorAim);
      else cameraAim.lerp(anchorAim, ease((shot - 27.3) / 0.5));
      if (musicLibrary) {
        // The film ends face-on at the center. The menu placement is a later,
        // separately gated camera move, after this shot has actually settled.
        const centerAim = this.model.position.clone().add(new THREE.Vector3().copy(this.caseLayout.center));
        cameraAim.lerp(centerAim, musicCinematicPose(shot).centered);
      }
    }
    const { width, height, compact } = this.frameViewport.read(this.container);
    const framing = archiveFraming(width, height, span, detail,
      compact);
    if (localArray && !framing.portrait && (this.musicPresentation.holdsDetail || detail > 0)) {
      const availableWidth = albumDetailWidth(this.container, width, this.arrayDetailWidthRatio * width);
      this.arrayDetailWidthRatio = availableWidth / Math.max(1, width);
    }
    if (this.shelfView) framing.span /= THREE.MathUtils.lerp(this.musicStyle.arrayScale, this.musicStyle.inspectScale, detail);
    if (arrayComposition && !framing.portrait) {
      const inspectSpan = archiveFraming(width, height, span, 1, false).span / this.musicStyle.inspectScale;
      framing.span = THREE.MathUtils.lerp(arrayComposition.span, inspectSpan, detail);
    }
    const right = new THREE.Vector3()
      .crossVectors(new THREE.Vector3(0, 1, 0), viewDirection).normalize();
    const up = new THREE.Vector3().crossVectors(viewDirection, right).normalize();
    const previewShift = new THREE.Vector3();
    if (musicLibrary && !localArray) {
      const offset = musicArchiveOffset(width, height);
      previewShift.addScaledVector(right, offset.x * framing.span * width / Math.max(1, height));
      previewShift.addScaledVector(up, offset.y * framing.span);
    }
    if (musicIntro) {
      // Keep the film's corner tracking early, then release it smoothly to
      // the existing browsing composition, including the portrait endpoint.
      const previewAim = arrayAim.clone();
      if (framing.portrait) {
        previewAim.set(0, -4.6 + settlingWave(0, 26.56) + 0.4 + 1.85, -2.17);
        previewAim.addScaledVector(up, (framing.previewY - 0.5) * framing.span);
      }
      previewAim.add(previewShift);
      cameraAim.lerp(previewAim, introSettle);
    }
    if (!cinematic) {
      const pixelScale = height / framing.span;
      const restHeight = localArray ? localArrayBase + ARRAY_SELECTED_BELL_LIFT : settlingWave(0, 26.56);
      if (this.shelfView && !framing.portrait) {
        const availableWidth = arrayComposition?.availableWidth ?? width;
        cameraAim.set(this.caseLayout.center.x, MUSIC_ARRAY_VIEW.floorY + this.caseLayout.bounds.min[1],
          MUSIC_ARRAY_VIEW.inspectionZ + this.caseLayout.center.z);
        cameraAim.addScaledVector(right, (width / 2 - availableWidth * MUSIC_SHELF_VIEW.originX) / pixelScale);
        cameraAim.addScaledVector(up, (height / 2 - MUSIC_SHELF_VIEW.bottomInset) / pixelScale);
      }
      if (framing.portrait) {
        // Keep the preview camera independent of the live lift, wave and rail.
        // Following model.position here would visually cancel those motions.
        const previewAim = new THREE.Vector3(0, -4.6 + restHeight + 0.4 + 1.85, -2.17);
        previewAim.addScaledVector(up, (framing.previewY - 0.5) * height / pixelScale);
        cameraAim.copy(previewAim);
      }
      cameraAim.add(previewShift);
      // The array rail moves around a fixed inspection slot. Following the new
      // model position here would first chase its adjacent slot, then reverse
      // when that slot reaches the camera; following its lift cancels extraction.
      const detailAim = musicLibrary
        ? new THREE.Vector3(this.shelfView ? this.caseLayout.center.x : 0,
          -4.6 + (localArray ? localArrayBase : restHeight) + this.inspectionLift + this.caseLayout.center.y,
          -2.17 + (this.shelfView ? this.caseLayout.center.z : 0))
        : this.model.position.clone().add(new THREE.Vector3(0, 1.85, 0));
      const detailX = musicLibrary ? framing.portrait ? .5
        : localArray ? this.arrayDetailWidthRatio / 2 : .25 : framing.detailX;
      const detailY = localArray && !framing.portrait ? MUSIC_SHELF_VIEW.detailY : framing.detailY;
      detailAim.addScaledVector(right, (0.5 - detailX) * width / pixelScale);
      detailAim.addScaledVector(up, (detailY - 0.5) * height / pixelScale);
      cameraAim.lerp(detailAim, detail);
    }
    const cameraPosition = cameraAim
      .clone()
      .addScaledVector(viewDirection, distance);
    if (!cinematic && shelfIntroTime === undefined && !this.reduced && (!musicLibrary || !this.musicPresentation.holdsDetail)) {
      cameraPosition.x += this.pointer.x * 0.12;
      cameraPosition.y -= this.pointer.y * 0.12;
    }
    if (musicLibrary && !cinematic) {
      if (shelfIntroTime !== undefined) {
        this.camera.position.copy(cameraPosition); this.cameraAim.copy(cameraAim);
        this.camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(framing.span / (2 * cameraPosition.distanceTo(cameraAim))));
        shelfEntryCamera(this.camera, this.cameraAim, shelfIntroTime, entryRestingPoint && entryVisiblePoint && {
          restingPoint: entryRestingPoint, point: entryVisiblePoint });
        this.musicCamera.observe(this.camera, this.cameraAim, 0);
      } else if (this.layoutTransition.active) {
        this.layoutTransition.applyCamera(this.camera, this.cameraAim, cameraPosition, cameraAim, framing.span,
          new THREE.Vector3(this.caseLayout.center.x, this.caseLayout.center.y, this.caseLayout.center.z).applyMatrix4(this.model.matrix),
          this.layoutFocusBounds && { ...this.layoutFocusBounds, corners: this.caseCorners(this.model.matrix) });
        this.musicCamera.observe(this.camera, this.cameraAim, 0);
      } else {
        this.musicCamera.update(this.camera, this.cameraAim, cameraPosition, cameraAim,
          framing.span, dt, this.reduced);
      }
      const detailTarget = this.musicPresentation.holdsDetail ? 1 : 0;
      const liftTarget = this.musicPresentation.holdsDetail ? this.inspectionLift : previewLift * this.targetReveal;
      const tracksSettled = musicArchiveTracksSettled(
        { rail: this.rail, column: this.columnCamera, shoulder: this.shoulder, lane: this.laneFocus },
        { rail: localArray && !this.musicPresentation.holdsDetail
          ? MUSIC_ARRAY_VIEW.inspectionZ - (this.arrayMotion.targetRow(selectedRow, this.arraySlotsInView) - MUSIC_ARRAY_VIEW.centerRow) * spacing.row
          : -2.17 - chosen.z, column: chosen.x, shoulder: selectedRow, lane: selectedLane });
      this.musicPresentation.update(dt,
        this.musicCamera.isSettled(this.camera, this.cameraAim, cameraPosition, cameraAim, framing.span),
        this.musicPlacement.settled && tracksSettled && Math.abs(this.detail - detailTarget) < 0.001 && Math.abs(this.lift.value - liftTarget) < 0.008 &&
          Math.abs(this.rotation) < 0.001 && Math.abs(this.lift.velocity) < 0.025,
        this.reduced);
      this.targetDetail = Number(this.musicPresentation.holdsDetail);
      if (this.musicPresentation.phase === "archive") this.musicNavigationLift = false;
    } else {
      const cameraBlend = cinematic ? 1 : 1 - Math.exp(-dt * 5);
      this.camera.position.lerp(cameraPosition, cameraBlend);
      this.cameraAim.lerp(cameraAim, cameraBlend);
      this.camera.lookAt(this.cameraAim);
      this.camera.fov = THREE.MathUtils.lerp(
        this.camera.fov,
        THREE.MathUtils.radToDeg(
          2 * Math.atan((cinematic && !musicIntro ? THREE.MathUtils.lerp(span, 5.9, detail) : framing.span) / (2 * distance)),
        ),
        cameraBlend,
      );
      if (musicLibrary) this.musicCamera.observe(this.camera, this.cameraAim, dt);
    }
    const fog = this.scene.fog as THREE.Fog;
    // The camera position is damped after its target distance changes. Anchor
    // fog to the rendered camera, or entry puts the array behind the far plane
    // until the camera catches up (a brief white wash that exit never showed).
    const renderedDistance = this.camera.position.distanceTo(this.cameraAim);
    fog.near = renderedDistance + THREE.MathUtils.lerp(5, -1, detail);
    fog.far = renderedDistance + THREE.MathUtils.lerp(25, 12, detail);
    if (this.stars?.visible) {
      const depth = renderedDistance + 38;
      this.stars.position.copy(this.camera.position).addScaledVector(this.camera.getWorldDirection(new THREE.Vector3()), depth);
      this.stars.quaternion.copy(this.camera.quaternion);
      const halfHeight = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * depth;
      this.stars.scale.set(halfHeight * this.camera.aspect, halfHeight, 1);
    }

    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    let neighborTop = -Infinity;
    const boxTop = musicLibrary ? this.caseLayout.bounds.max[1] : 3.76;
    const boxBottom = musicLibrary ? this.caseLayout.bounds.min[1] : 0;
    const lane = selectedLane,
      row = selectedRow;
    for (let r = row - 5; r <= row + 5; r++) {
      if (r !== row)
        neighborTop = Math.max(neighborTop, -4.6 + field(r, lane) + boxTop);
    }
    for (const o of this.outgoing) {
      if (o.cell.lane === lane && Math.abs(o.cell.row - row) <= 5) {
        neighborTop = Math.max(neighborTop, o.group.position.y + boxTop);
      }
    }
    this.clearance = this.model.position.y + boxBottom - neighborTop;
    this.canInspect =
      !cinematic &&
      (!musicLibrary || this.musicPresentation.phase === "presented") &&
      Boolean(this.targetDetail) &&
      detail > 0.9 &&
      this.pulseGain < 0.01 &&
      this.clearance > (musicLibrary ? 0.05 : 0.3);
    const inspection =
      this.returnY !== null
        ? "aligning"
        : this.canInspect
          ? "ready"
          : this.targetDetail
            ? "lifting"
             : "preview";
    if (this.container.dataset.inspection !== inspection) this.container.dataset.inspection = inspection;
    const windowProgress = this.layoutTransition.active ? this.layoutTransition.cameraProgress : Number(!this.shelfView);
    this.windowLightAnchor.set(0, MUSIC_ARRAY_VIEW.floorY +
        THREE.MathUtils.lerp(localArrayBase + ARRAY_SELECTED_EXTRA_LIFT + ARRAY_SELECTED_BELL_LIFT,
          settlingWave(0, 26.56) + MUSIC_PREVIEW_LIFT, windowProgress),
      MUSIC_ARRAY_VIEW.inspectionZ);
    this.focusPoint.copy(this.model.position).y += 2;
    if (musicLibrary && !cinematic && !this.shelfView) {
      // Browsing holds a fixed sharp plane. Detail/film retains extraction focus.
      const follow = Math.max(detail, this.layoutTransition.active ? 1 - windowProgress : 0);
      this.focusPoint.set(THREE.MathUtils.lerp(0, this.focusPoint.x, follow),
        THREE.MathUtils.lerp(MUSIC_ARRAY_VIEW.floorY + settlingWave(0, 26.56) + MUSIC_PREVIEW_LIFT + 2, this.focusPoint.y, follow),
        THREE.MathUtils.lerp(MUSIC_ARRAY_VIEW.inspectionZ, this.focusPoint.z, follow));
    }
    const inverseView = this.camera.matrixWorldInverse.elements;
    const focalDepth = this.focusPoint.x * inverseView[2] + this.focusPoint.y * inverseView[6] +
      this.focusPoint.z * inverseView[10] + inverseView[14];
    const bokehUniforms = this.bokeh.uniforms as Record<
      string,
      { value: number }
    >;
    bokehUniforms.focus.value = -focalDepth;
    bokehUniforms.aperture.value =
      (THREE.MathUtils.lerp(0.0003, 0.0008, detail) *
        this.quality.depthOfField) /
      100;
    this.selectionLighting?.setWindow(windowProgress, this.windowLightAnchor, this.caseLayout);
    this.selectionLighting?.update(musicLibrary && records.length > 0);
    this.caseIllumination.update(this.model, !musicLibrary && !!this.caseGeometryKey && records.length > 0 && this.model.visible);
    this.floor.position.y = this.shelfView ? shelfBottom - MUSIC_SHELF_VIEW.floorDrop : -4.63;
    if (this.layoutTransition.active) this.floor.position.y = this.layoutTransition.groundY;
    const shelfFrame: MusicSceneResourceUpdate = {
      shelf: this.shelfView, slots: this.shelfView ? this.rackSlots : [],
      width: this.caseLayout.width, depth: this.caseLayout.depth, rowSpacing: Math.abs(spacing.row), floorY: shelfBottom,
      environment: this.scene.environment, environmentIntensity: this.scene.environmentIntensity,
      guideOriginX: this.caseLayout.center.x, guideOriginZ: this.caseLayout.center.z,
      deployment: shelfIntroTime !== undefined ? shelfEntryFrame(shelfIntroTime).deployment
        : this.layoutTransition.active ? this.layoutTransition.rackDeployment : 1,
    };
    if (this.layoutTransition.active && this.shelfView && !this.layoutRackFrame) this.layoutRackFrame = shelfFrame;
    this.sceneResources?.update(this.layoutTransition.active && this.layoutRackFrame
      ? this.layoutTransition.shelfFrame(this.layoutRackFrame) : shelfFrame);
    if (this.sceneResources) {
      if (this.layoutTransition.active && this.layoutRackFrame) {
        const flight = this.layoutTransition.rackTransform(this.sceneResources.flightBounds,
          this.layoutRackFrame.floorY - MUSIC_SHELF_VIEW.floorDrop);
        this.sceneResources.setFlightTransform(flight.matrix, flight.visible);
      } else this.sceneResources.resetFlightTransform();
    }
    if (this.sceneResources) this.sceneResources.group.position.y = 0;
    // The shelf's contact shadows have their own fractional alpha even when
    // the album rows are solid. Only specialize scene-wide passes without it.
    this.setAuxiliaryCoverage(fullCoverage && !this.shelfView && !this.sceneResources?.group.visible);
    const shadowCamera = this.light.shadow.camera;
    const shelfShadowExtent = this.shelfView || (this.layoutTransition.active && this.layoutTransition.rackDeployment > .0001)
      ? Math.ceil(Math.max(24, Math.abs(spacing.row) * (MUSIC_SHELF_VIEW.slots + 3), Math.abs(spacing.column) * 5)) : 16;
    const shadowTop = this.shelfView ? shelfShadowExtent : 15;
    const shadowFar = this.shelfView ? Math.max(45, shelfShadowExtent * 3) : 45;
    if (shadowCamera.right !== shelfShadowExtent || shadowCamera.top !== shadowTop || shadowCamera.far !== shadowFar) {
      Object.assign(shadowCamera, { left: -shelfShadowExtent, right: shelfShadowExtent,
        top: shadowTop, bottom: -shadowTop, far: shadowFar });
      shadowCamera.updateProjectionMatrix();
      this.light.shadow.needsUpdate = true;
    }
    if (this.container.dataset.renderBackend !== "three-webgl") this.container.dataset.renderBackend = "three-webgl";
    // AO normals and bokeh depth render this scene again without moving it.
    // Music frames share the first pass's shadows; the archive reference keeps
    // Three's original automatic updates. Animated casters still update each frame.
    this.renderer.shadowMap.autoUpdate = !musicLibrary;
    if (musicLibrary && this.renderer.shadowMap.enabled)
      this.renderer.shadowMap.needsUpdate = true;
    if (this.musicStyle.design === "rhine") this.playbackGlass?.update(performance.now() / 1000, this.reduced, 1 - this.themeWarmth.value);
    this.shelfEntryPhase = shelfIntroTime !== undefined ? shelfEntryFrame(shelfIntroTime).phase : undefined;
    this.shelfEntryDeployment = shelfIntroTime !== undefined ? shelfEntryFrame(shelfIntroTime).deployment : 1;
    if (!this.gridAtRest) this.renderArchiveFrame(fullCoverage);
    else this.renderer.info.reset();
    if (this.layoutWarmFrame && this.layoutTransition.active) {
      this.layoutWarmFrame = false;
      this.last = performance.now() / 1000;
    }
    if (this.layoutTransition.active && this.layoutTransition.settled) {
      // A reversed plan retains B pool labels while its geometry travels back
      // to A. Publish the actual endpoint owners before another user gesture
      // can snapshot this frame, without waiting for a later pool rebuild.
      const selection = this.layoutTransition.endpointSelection!;
      const dl = selection.lane - this.selectedCell.lane, dr = selection.row - this.selectedCell.row;
      // Preserve the original physical occurrence. A selected lane can wrap
      // at a different row period from its neighbors, so an arbitrary common
      // row relabel would change their entries on the next ordinary frame.
      this.columnCamera.value += dl * this.spatialSpacing.column;
      this.laneFocus.value += dl; this.shoulder.value += dr;
      this.rail.value -= dr * this.spatialSpacing.row;
      this.arrayInspectionRail.value -= dr * this.spatialSpacing.row;
      this.selectedCell = selection;
      for (let i = 0; i < this.cells.length; i++) this.cells[i] = this.layoutTransition.endpointCell(this.cells[i]) ?? { lane: -10000, row: -10000 };
      this.clearLayoutTransition();
    }
    this.renderedSelection = { cell: { ...this.selectedCell }, matrix: this.model.matrix.clone() };
    if (musicLibrary && !this.shelfView && !this.displayLayout.grid && !cinematic && !this.layoutTransition.active &&
      (!this.matrixPhysicalSelection || this.matrixPhysicalSelection.version !== this.displayCatalogVersion ||
        !sameCell(this.matrixPhysicalSelection.cell, this.selectedCell) ||
        this.matrixPhysicalSelection.cell.foobarEntryKey !== this.selectedCell.foobarEntryKey))
      this.matrixPhysicalSelection = { cell: { ...this.selectedCell }, fingerprint: this.catalogMotionFingerprint(), version: this.displayCatalogVersion };
  }
  private renderArchiveFrame(fullCoverage: boolean) {
    // A fence may have completed while updating animation and navigation.
    // Poll once here, before any frame-specific uploads. Never wait or flush.
    if (!(this.archiveDrawingEnabled ?? this.prepareFrameSubmission())) return;
    this.renderer.info.reset();
    this.covers?.flushUploads(this.renderer);
    if (this.rhineInfo?.arrayLabel.visible && this.rhineInfo.arrayLabel.material.visible && this.rhineInfo.arrayLabel.count > 0)
      this.rhineInfo.flushUploads(this.renderer);
    if (!musicLibrary) { this.composer.render(); return; }
    const meshes = [...this.instances, this.covers?.array, this.covers?.arrayInsert,
      this.rhineInfo?.arrayLabel, this.rhineInfo?.arrayBadge].filter((mesh): mesh is THREE.InstancedMesh => !!mesh);
    let slots = this.drawSlots;
    let shadowSlots = this.drawSlots;
    let separateShadows = false;
    // Cull the actual matrices of this frame, including flight/inspection poses.
    // Their conservative bounds do not depend on the animation phase. Keep a
    // separate light-frustum list so off-camera boxes still cast their shadows.
    if (this.instanceDrawList.enabled) {
      this.scene.updateMatrixWorld(true);
      this.camera.updateMatrixWorld(true);
      // Offscreen boxes can still shade visible surfaces along the light ray.
      // All current instance parts share the same world transform and slot pose.
      if (meshes.every(mesh => mesh.matrixWorld.equals(this.identityDrawMatrix))) {
        this.drawBounds.makeEmpty();
        for (const mesh of meshes) if (mesh.visible) {
          if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
          if (mesh.geometry.boundingBox) this.drawBounds.union(mesh.geometry.boundingBox);
        }
        if (!this.drawBounds.isEmpty()) {
          this.drawBounds.expandByScalar(.01); // Conservative raster/edge margin.
          this.drawProjection.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
          this.drawFrustum.setFromProjectionMatrix(this.drawProjection, this.camera.coordinateSystem);
          this.light.shadow.updateMatrices(this.light);
          const shadowFrustum = this.light.shadow.getFrustum();
          const shadows = this.renderer.shadowMap.enabled && this.light.castShadow;
          if (shadows) this.shadowReach.update(this.drawFrustum, this.light.shadow, this.renderer.shadowMap.type);
          this.visibleDrawSlots.length = 0;
          this.shadowDrawSlots.length = 0;
          const pool = this.instances[0];
          const transforms = pool?.getMatrixAt === THREE.InstancedMesh.prototype.getMatrixAt ? pool.instanceMatrix.array : undefined;
          for (const slot of slots) {
            if (!transforms || !setAffineBounds(this.worldDrawBounds, this.drawBounds, transforms, slot * 16)) {
              this.instances[0].getMatrixAt(slot, this.drawMatrix);
              this.worldDrawBounds.copy(this.drawBounds).applyMatrix4(this.drawMatrix);
            }
            const inView = this.drawFrustum.intersectsBox(this.worldDrawBounds);
            if (inView)
              this.visibleDrawSlots.push(slot);
            if (inView || (shadows && shadowFrustum.intersectsBox(this.worldDrawBounds) &&
                this.shadowReach.canReach(this.worldDrawBounds)))
              this.shadowDrawSlots.push(slot);
          }
          slots = this.visibleDrawSlots;
          shadowSlots = this.shadowDrawSlots;
          separateShadows = true;
        }
      }
    }
    this.lastDrawCount = this.instanceDrawList.enabled
      ? slots.filter(slot => slot < (this.instances[0]?.count ?? 0)).length
      : this.instances[0]?.count ?? 0;
    this.lastShadowDrawCount = this.instanceDrawList.enabled ? shadowSlots.length : this.instances[0]?.count ?? 0;
    if (this.layoutTransition.active && this.arrayFade) {
      // A common-yaw flight still looks through the fronts of the cases.
      // Reuse the MSAA tint when proven by THIS camera/pose; a turned case,
      // edited part or near-plane crossing keeps the two-sided mask path.
      const transforms = activeCaseAppearance(this.caseSettings).transforms;
      const eye = this.camera.position;
      const facesEye = (matrix: THREE.Matrix4) => {
        const m = matrix.elements;
        return (eye.x - m[12]) * m[8] + (eye.y - m[13]) * m[9] + (eye.z - m[14]) * m[10] > this.camera.near + this.caseLayout.depth;
      };
      this.arrayFade.setFrontView(separateShadows && (!transforms || !Object.keys(transforms).length) &&
        facesEye(this.model.matrixWorld) && slots.every(i => {
          this.instances[0].getMatrixAt(i, this.drawMatrix);
          return facesEye(this.drawMatrix);
        }));
    }
    // Picking and atlas ownership keep their logical slot numbers. Only the
    // buffers used for these render passes are packed, then restored together.
    // Layout ownership switches before the outgoing MATRIX has moved. Keep
    // its near-first list while the rack is clear. When the common yaw starts,
    // test each potential blocker in its actual, rotated coordinate system.
    const matrixEnd = this.layoutTransition.active && fullCoverage && this.arrayFade?.frontView &&
      this.layoutTransition.cameraProgress >= MATRIX_RACK_CLEAR;
    const cullParts = separateShadows && !this.displayLayout.grid && (!this.shelfView || matrixEnd);
    const inspectShelf = separateShadows && this.shelfView && !this.displayLayout.grid && !this.layoutTransition.active &&
      this.arrayFade?.frontView && this.caseSettings.structure === "rhine" && this.renderer.capabilities.precision === "highp";
    let shelfSubset: ReturnType<MusicPartDrawSlots["shelfLettering"]>;
    let shelfCamera: THREE.PerspectiveCamera | undefined;
    if (cullParts || inspectShelf) {
      const appearance = activeCaseAppearance(this.caseSettings);
      const canOcclude = (this.musicArchiveInteractive || matrixEnd) &&
        !this.targetDetail && this.detail < .001 &&
        !this.renderer.xr.enabled && !this.renderer.clippingPlanes?.length && this.renderer.shadowMap.type !== THREE.VSMShadowMap &&
        appearance.preset !== "custom" && !appearance.transforms;
      if (cullParts) this.partDrawSlots.beginFrame(meshes, slots, this.drawFrustum, this.camera.matrixWorldInverse,
        canOcclude ? this.camera : undefined, this.arrayAppearance,
        matrixEnd && this.layoutTransition.cameraProgress < 1 ? this.layoutTransition.heading : 0);
      else if (canOcclude) {
        shelfCamera = this.camera;
        shelfSubset = this.partDrawSlots.shelfLettering(this.instances, slots, shelfCamera, this.arrayAppearance);
      }
    }
    const returns = cullParts && !this.layoutTransition.active && this.outgoing.some(o => !o.instanced) && this.musicArchiveInteractive && !this.targetDetail &&
      this.detail < .001 && THREE.REVISION === "183" && this.canBatchReturns()
      ? new MusicReturnDraws(this.instances, this.outgoing, this.drawFrustum, this.arrayAppearance) : undefined;
    const draw = () => this.composer.render();
    const primeDepth = (this.shelfView || this.layoutTransition.active) && !fullCoverage && this.scenePass.samples === 4 &&
      this.instanceDrawList.enabled && THREE.REVISION === "183";
    const drawShelf = shelfSubset ? () => this.partDrawSlots.renderShelfDetails(this.renderer, draw) : draw;
    const drawPacked = () => {
      if (returns) return returns.render(this.renderer, draw);
      if (primeDepth) return this.arrayAppearance.renderMixedRows(this.renderer, this.instances, drawShelf, shelfCamera);
      drawShelf();
    };
    // Shorten a detail draw only after the packer has appended all returning
    // poses. This scope excludes both light casters and the logical pick pool.
    const residentShelf = this.shelfView && separateShadows && !this.displayLayout.grid && !this.layoutTransition.active;
    const render = () => this.instanceDrawList.render(meshes, cullParts ? this.partDrawSlots.forMesh : slots,
      cullParts ? () => this.partDrawSlots.renderPacked(drawPacked, this.renderer) : drawPacked, returns, shelfSubset, residentShelf);
    if (separateShadows && this.renderer.shadowMap.enabled)
      this.instanceShadows.render(this.renderer, this.scene, meshes, lights => {
        // The swept volume belongs to the key only. A different or additional
        // shadow light needs its own volume, so use the complete caster pool.
        const casters = lights.length === 1 && lights[0] === this.light ? shadowSlots : this.drawSlots;
        this.lastShadowDrawCount = casters.length;
        return casters;
      }, render, residentShelf);
    else render();
    if (this.covers?.hasParkedNeighbors) {
      // Never advance cold work ahead of a real selection, gesture, or an
      // older in-flight frame. This draw will include any stripes in its fence.
      if (!this.archiveAtRest) this.covers.cancelParkedNeighbors();
      else if (this.frameSubmitQueue.isIdle()) {
        this.covers.startParkedNeighbor();
        if (this.covers.hasPrediction) this.covers.advancePrediction(this.renderer);
      }
    } else if (this.covers?.hasPrediction && !this.layoutTransition.active) this.covers.advancePrediction(this.renderer);
    if (this.caseHitProxy) {
      if (!this.model.visible || this.layoutTransition.active || this.detail > .2 || !this.instances[0]) this.caseHitProxy.count = 0;
      else this.caseHitProxy.capture(this.camera, this.instances[0], this.cells, slots, this.model.matrixWorld,
        this.selectedCell, this.shelfView, getMusicCatalogVersion(), this.coordinateOrigin);
    }
    if (this.recordedRenderCombination !== this.renderCombinationRevision) {
      this.recordedRenderCombination = this.renderCombinationRevision;
      const settings = { structure: this.caseSettings.structure,
        appearance: activeCaseAppearance(this.caseSettings), style: this.musicStyle, theme: this.theme, quality: this.quality,
        layout: getMusicCatalogOptions().layout };
      // Filters/record identities do not duplicate static geometry or textures.
      const key = `combination:v1:${import.meta.url}:${JSON.stringify(settings)}`;
      scheduleRenderPreparation(`combination:${this.scene.uuid}:${key}`, () => rememberRenderCombination(key, settings));
    }
  }
  private canBatchReturns() {
    const appearance = activeCaseAppearance(this.caseSettings);
    return (!appearance.transforms || !Object.keys(appearance.transforms).length) &&
      this.instances.every(mesh => {
        const surface = appearance.surfaces[mesh.userData.casePart as keyof typeof appearance.surfaces];
        return surface?.preserveSource && surface.opacityOverride === undefined && surface.transmissionOverride === undefined;
      });
  }
  projectCard(x: number, y: number) {
    this.model.updateMatrixWorld(true);
    const p = this.model
      .localToWorld(new THREE.Vector3(x, y, 0.255))
      .project(this.camera);
    const { width, height } = this.frameViewport.read(this.container);
    return [(p.x + 1) * width / 2, (1 - p.y) * height / 2];
  }
  get decryptionFrame() { return this.decryption.frame; }
  finishDecryption() { this.decryption.finish(); }
  get detailVisibility() {
    return ease((this.detail - 0.25) / 0.55);
  }
  get musicPresentationReady() { return this.loaded && this.musicPresentation.phase === "presented"; }
  get gridAtRest() { return musicLibrary && this.displayLayout.grid && !this.musicPresentation.holdsDetail && this.detail < .001; }
  get musicArchiveReady() { return this.loaded && this.musicPresentation.phase === "archive"; }
  get musicArchiveInteractive() {
    // A new selection gets a fresh browsing lift. Do not transfer the outgoing
    // album's remaining extraction progress to that newly selected box.
    return this.loaded && !this.layoutTransition.active && (this.musicPresentation.phase === "archive" ||
      (this.musicPresentation.phase === "returning-array" && this.musicPlacement.settled &&
        this.detail === 0 && Math.abs(this.rotation) < 0.02));
  }
  get musicPresentationPhase() { return this.musicPresentation.phase; }
  async warmup() {
    // Build the final tray mesh before compilation instead of warming the
    // placeholder geometry and replacing it on the first MATRIX → ARRAY draw.
    const shelfObjects = this.sceneResources?.prepareShelf(this.caseLayout.width, this.caseLayout.depth,
      Math.max(MUSIC_SHELF_VIEW.rowSpacing, this.caseLayout.depth + .2)) ?? [];
    // Program keys include visible light counts, even for unlit materials.
    // Prepare the lights of the first real frame, restoring their flags before
    // any asynchronous compilation wait or visible rendering can take place.
    const withFrameLights = <T>(action: () => T): T => {
      const visibility: [THREE.Light, boolean][] = [];
      this.scene.traverse(object => {
        if (object instanceof THREE.Light) visibility.push([object, object.visible]);
      });
      this.selectionLighting?.update(musicLibrary && records.length > 0);
      try { return action(); }
      finally { for (const [light, visible] of visibility) light.visible = visible; }
    };
    // Prepare the same attribute/material variants used by the first real frame.
    // Compilation does not draw or depend on visibility/count, so no temporary
    // scene state needs to survive an asynchronous boundary.
    const pools = [...this.instances, this.covers?.array, this.covers?.arrayInsert,
      this.rhineInfo?.arrayLabel, this.rhineInfo?.arrayBadge]
      .filter((mesh): mesh is THREE.InstancedMesh => !!mesh);
    this.instanceTransforms.bind(pools);
    if (musicLibrary) this.arrayAppearance.bindShellRows(pools);
    this.scene.traverse(object => {
      if (object instanceof THREE.InstancedMesh) this.arrayAppearance.prepare(object);
    });
    this.setAuxiliaryCoverage(false);
    const warmTint = musicLibrary && !!this.arrayFade && this.scenePass.samples === 4 && THREE.REVISION === "183";
    await withFrameLights(() => {
      // Geometry only ever renders to a linear target. Queue the solid variants
      // before the first draw asks the driver for linked uniforms, then restore
      // the mixed variant for compileAsync and the first representative slot.
      const target = this.renderer.getRenderTarget(), face = this.renderer.getActiveCubeFace(), mip = this.renderer.getActiveMipmapLevel();
      try {
        this.renderer.setRenderTarget(this.composer.readBuffer);
        if (musicLibrary && this.renderer.extensions.has("KHR_parallel_shader_compile")) {
          try {
            for (const tint of warmTint ? [true, false] : [false]) {
              for (const mesh of pools) this.arrayAppearance.prepare(mesh, true, tint);
              this.renderer.compile(this.scene, this.camera);
            }
          } finally {
            for (const mesh of pools) this.arrayAppearance.prepare(mesh, false);
          }
        }
        return this.renderer.compileAsync(this.scene, this.camera);
      } finally {
        // Do not keep a borrowed target bound across the asynchronous wait.
        this.renderer.setRenderTarget(target, face, mip);
      }
    });

    const groups: THREE.Object3D[] = [this.model];
    if (this.covers) groups.push(this.covers.selected, this.covers.array,
      this.covers.selectedInsert, this.covers.arrayInsert);
    if (this.sceneResources) groups.push(this.sceneResources.group, ...shelfObjects);
    const visible = groups.map(object => object.visible);
    const culled: [THREE.Object3D, boolean][] = [];
    this.model.traverse(object => culled.push([object, object.frustumCulled]));
    const instanceStates: { mesh: THREE.InstancedMesh; count: number; visible: boolean; culled: boolean }[] = [];
    this.scene.traverse(object => {
      if (object instanceof THREE.InstancedMesh) instanceStates.push({ mesh: object,
        count: object.count, visible: object.visible, culled: object.frustumCulled });
    });
    const target = this.renderer.getRenderTarget(), face = this.renderer.getActiveCubeFace(), mip = this.renderer.getActiveMipmapLevel();
    const output = this.composer.renderToScreen, fade = this.arrayFade?.enabled;
    const frontView = this.arrayFade?.frontView;
    const shadowAuto = this.renderer.shadowMap.autoUpdate;
    try {
      groups.forEach(object => { object.visible = true; });
      for (const [object] of culled) object.frustumCulled = false;
      for (const state of instanceStates) {
        state.mesh.count = Math.min(1, state.mesh.instanceMatrix.count);
        state.mesh.visible = true; state.mesh.frustumCulled = false;
      }
      // A non-prefix slot builds the actual packed geometry/attribute buffers.
      // Their capacities stay unchanged; only this hidden draw uses one slot.
      for (const mesh of pools) mesh.count = mesh.instanceMatrix.count;
      const slots = pools.every(mesh => mesh.instanceMatrix.count > 1) ? [1] : [0];
      this.composer.renderToScreen = false;
      if (this.arrayFade) {
        this.arrayFade.setFrontView(false);
        this.arrayFade.enabled = true;
      }
      this.renderer.shadowMap.autoUpdate = false;
      this.covers?.flushUploads(this.renderer);
      if (this.rhineInfo?.arrayLabel.material.visible) this.rhineInfo.flushUploads(this.renderer);
      const draw = () => {
        this.renderer.shadowMap.needsUpdate = true;
        this.light.shadow.needsUpdate = true;
        const compose = () => this.composer.render();
        withFrameLights(() => this.instanceShadows.render(this.renderer, this.scene, pools, slots, () =>
          this.instanceDrawList.render(pools, slots, () => musicLibrary && this.scenePass.samples === 4 && THREE.REVISION === "183"
            ? this.arrayAppearance.renderMixedRows(this.renderer, this.instances, compose) : compose())));
      };
      draw();
      if (musicLibrary) {
        // Warm solid shelf and MATRIX variants, including shadow/normal overrides.
        // This is still a single representative slot and never touches Canvas.
        if (warmTint && this.arrayFade) {
          for (const mesh of pools) this.arrayAppearance.prepare(mesh, true, true);
          this.arrayFade.setFrontView(true);
          draw();
        }
        for (const mesh of pools) this.arrayAppearance.prepare(mesh, true);
        this.setAuxiliaryCoverage(true);
        if (this.arrayFade) this.arrayFade.enabled = false;
        draw();
      }
    } finally {
      this.setAuxiliaryCoverage(false);
      if (musicLibrary) for (const mesh of pools) this.arrayAppearance.prepare(mesh, false);
      this.composer.renderToScreen = output;
      this.renderer.shadowMap.autoUpdate = shadowAuto;
      if (this.arrayFade && fade !== undefined) {
        this.arrayFade.setFrontView(frontView ?? false);
        this.arrayFade.enabled = fade;
      }
      for (const state of instanceStates) {
        state.mesh.count = state.count; state.mesh.visible = state.visible;
        state.mesh.frustumCulled = state.culled;
      }
      groups.forEach((object, index) => { object.visible = visible[index]; });
      culled.forEach(([object, value]) => { object.frustumCulled = value; });
      this.renderer.setRenderTarget(target, face, mip);
      // The next visible draw must replace the representative-slot shadow map.
      this.renderer.shadowMap.needsUpdate = true;
      this.light.shadow.needsUpdate = true;
    }

    // Offscreen output has a different program key. Compile the real screen
    // variants without drawing into the user's canvas.
    const materials = this.composer.passes.filter((pass): pass is OutputPass => pass instanceof OutputPass)
      .map(pass => pass.material as THREE.Material);
    if (this.arrayFade) materials.push(this.arrayFade.outputMaterial);
    if (!materials.length) { this.prepareNearbyResources(fileAtSlot(this.selectedSlot)); return; }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2));
    const quad = new THREE.Mesh(geometry, materials[0]);
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    try {
      for (const material of materials) {
        quad.material = material;
        let pending: Promise<unknown>;
        try {
          this.renderer.setRenderTarget(null);
          pending = this.renderer.compileAsync(quad, camera);
        } finally {
          this.renderer.setRenderTarget(target, face, mip);
        }
        await pending;
      }
    } finally { geometry.dispose(); }
    this.prepareNearbyResources(fileAtSlot(this.selectedSlot));
  }
  private caseCorners(matrix: THREE.Matrix4) {
    const { min, max } = this.caseLayout.bounds, corners: THREE.Vector3[] = [];
    for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]])
      corners.push(new THREE.Vector3(x, y, z).applyMatrix4(matrix));
    return corners;
  }
  getRenderStats() {
    const { calls, triangles } = this.renderer.info.render;
    return { drawCalls: calls, triangles, selectionLight: this.selectionLighting?.state ?? null };
  }
  getStats(includeGeometry = false) {
    this.model.updateMatrixWorld(true);
    const rackParts: { name: string; visible: boolean; position: number[]; scale: number[] }[] = [];
    this.sceneResources?.group.traverse(object => {
      if (!(object instanceof THREE.InstancedMesh) || !object.count || rackParts.length >= 8) return;
      const matrix = new THREE.Matrix4(); object.getMatrixAt(0, matrix);
      const { position, scale } = musicGeometryPose(matrix);
      rackParts.push({ name: object.name, visible: !!this.sceneResources?.group.visible && object.visible,
        position: position.toArray(), scale: scale.toArray() });
    });
    const project = (x: number, y: number, z: number) => {
      const p = this.model
        .localToWorld(new THREE.Vector3(x, y, z))
        .project(this.camera);
      return [Math.round((p.x + 1) * this.container.clientWidth / 2), Math.round((1 - p.y) * this.container.clientHeight / 2)];
    };
    const width = this.container.clientWidth, height = this.container.clientHeight;
    const screen = (point: THREE.Vector3) => {
      const p = point.project(this.camera); return [(p.x + 1) * width / 2, (1 - p.y) * height / 2];
    };
    const geometry = includeGeometry ? this.cells.flatMap((cell, index) => {
      if (!cell.foobarEntryKey || !this.instances[0]) return [];
      const matrix = new THREE.Matrix4(); this.instances[0].getMatrixAt(index, matrix);
      const pose = musicGeometryPose(matrix);
      if (pose.scale.x * pose.scale.y * pose.scale.z < 1e-9) return [];
      return [{ id: this.layoutTransition.occurrenceId(cell), cell: { ...cell }, entry: cell.foobarEntryKey,
        alpha: (this.instances[0].instanceColor?.getX(index) ?? 2) - 1,
        extraClip: (this.instances[0].instanceColor?.getZ(index) ?? 1) > 1.5,
        badgeKind: this.rhineInfo?.arrayBadge.geometry.getAttribute("rhineBadgeType")?.getX(index) ?? 0,
        route: this.layoutTransition.active ? this.layoutTransition.routeFor(cell) : undefined, matrix: matrix.toArray() }];
    }) : undefined;
    return {
      decryption: { ...this.decryption.frame, clarity: this.decryption.clarity },
      topLeft: project(-2.5, 3.7, 0),
      topRight: project(2.5, 3.7, 0),
      projectedCenter: project(0, MUSIC_MODEL.center.y, 0),
      labelTopLeft: project(-1.855, 3.27, 0.255),
      labelBottomLeft: project(-1.855, 2.81, 0.255),
      modelPosition: this.model.position
        .toArray()
        .map((v) => Math.round(v * 10000) / 10000),
      cameraPosition: this.camera.position
        .toArray()
        .map((v) => Math.round(v * 10000) / 10000),
      cameraAim: this.cameraAim.toArray().map((v) => Math.round(v * 10000) / 10000),
      fieldOfView: this.camera.fov,
      loaded: this.loaded,
      frameTime: this.clock,
      ...this.getRenderStats(),
      archiveCount: this.positions.length,
      returningFiles: this.outgoing.length,
      selectionPhase: this.pendingPulse
        ? "lifting"
        : this.pulses.length
          ? "wave"
          : "settled",
      pendingPulse: this.pendingPulse ? { ...this.pendingPulse } : null,
      pulses: this.pulses.map((pulse) => ({ ...pulse })),
      referenceTime: Math.round((this.scanTime + 5) * 100) / 100,
      selectedSlot: this.selectedSlot,
      selectedLane: Math.floor(this.selectedSlot / slotStride),
      selectedAlbumId: records[fileAtSlot(this.selectedSlot)]?.album?.id ?? null,
      hiRes: { selected: !!this.model.userData.hiResGold, albums: this.hiResAlbums.filter(Boolean).length,
        goldSlots: this.instances.filter(inst => inst.userData.hiResRail).reduce((count, inst) => count +
          Array.from((inst.geometry.getAttribute("hiResAlbum") as THREE.InstancedBufferAttribute).array).filter(value => value > 0).length, 0),
        goldLeft: project(-2.1, MUSIC_MODEL.center.y, MUSIC_MODEL.depth / 2),
        goldRight: project(2.2, MUSIC_MODEL.center.y, MUSIC_MODEL.depth / 2) },
      albumCovers: this.covers?.array.visible ?? false,
      theme: this.theme,
      design: this.musicStyle.design,
      archiveView: "future-theme",
      displayLayout: { ...this.displayLayout },
      submittedInstances: musicLibrary ? this.lastDrawCount : this.instances[0]?.count ?? 0,
      logicalInstances: this.instances[0]?.count ?? 0,
      shadowInstances: this.lastShadowDrawCount,
      shelfResources: this.sceneResources?.group.visible ?? false,
      spatialSpacing: this.spatialSpacing,
      caseStructure: this.model.userData.caseStructure ?? null,
      renderPipeline: this.composer.passes.map(pass => ({ type: pass.constructor.name, enabled: pass.enabled })),
      antialias: { sceneSamples: this.scenePass.samples, supportedSamples: this.scenePass.supportedSamples,
        reusedTransmission: this.scenePass.reusedTransmission, maskSamples: this.arrayFade?.samples ?? 0,
        smaa: this.smaa.enabled },
      focus: { point: this.focusPoint.toArray(), distance: (this.bokeh.uniforms as Record<string, { value: number }>).focus.value,
        fixedTo: musicLibrary && !this.shelfView && this.detail === 0 ? "selection-window" : "presentation" },
      selectedCell: { ...this.selectedCell },
      layoutTransition: { active: this.layoutTransition.active, progress: this.layoutTransition.progress,
        ...this.layoutTransition.frame, ...(!this.layoutTransition.active ? {
          q:Number(!this.shelfView), qVelocity:0, desiredEnd:Number(!this.shelfView), heading:0,
          groundY:this.floor.position.y, extraRise:Number(!this.shelfView),
          focusRise:{ start:.18, end:.62, edgeDistance:0, alongDistance:0, amount:Number(!this.shelfView), lift:0 },
          rowSpacing:Math.abs(this.spatialSpacing.row), rackDeployment:Number(this.shelfView),
        } : {}) },
      shelfEntry: { phase: this.shelfEntryPhase, deployment: this.shelfEntryDeployment, caseScaleY: this.model.scale.y,
        visibleCaseHeight: this.shelfEntryVisibleHeight, deckY: this.shelfEntryDeckY,
        fullCaseHeight: this.caseLayout.bounds.max[1] - this.caseLayout.bounds.min[1] },
      motionGeometrySamples: this.motionGeometrySamples,
      motionViewport: { width, height, bounds: this.layoutFocusBounds, selectedCorners: this.caseCorners(this.model.matrix).map(screen),
        neighbors: this.motionGeometrySamples.map(sample => ({ id: sample.id, entry: sample.entry,
          center: screen(new THREE.Vector3(...sample.worldCenter as [number, number, number])) })) },
      ...(geometry ? { motionGeometry: { bounds: this.caseLayout.bounds, selectedMatrix: this.model.matrix.toArray(), instances: geometry } } : {}),
      rackDeployment: this.sceneResources?.deployment ?? 0,
      rackParts,
      matrixDrag: { phase: this.matrixDrag.phase, position: this.matrixDrag.position, moving: this.matrixDrag.moving },
      matrixHover: { cell: this.matrixHoverCell ?? null, height: this.matrixHoverCell ? this.matrixHover.get(cellKey(this.matrixHoverCell)) ?? 0 : 0 },
      coordinateOrigin: { ...this.coordinateOrigin },
      poolBounds: {
        minLane: Math.min(...this.cells.map((c) => c.lane)),
        maxLane: Math.max(...this.cells.map((c) => c.lane)),
        minRow: Math.min(...this.cells.map((c) => c.row)),
        maxRow: Math.max(...this.cells.map((c) => c.row)),
      },
      laneFocus: this.laneFocus.value,
      columnCamera: this.columnCamera.value,
      rotation: this.rotation,
      clearance: this.clearance,
      canInspect: this.canInspect,
      returnPhase: this.returnY !== null ? "aligning" : "lowering",
      extraction: Math.round(this.lift.value * 1000) / 1000,
      previewLift: musicLibrary ? this.shelfView ? ARRAY_SELECTED_EXTRA_LIFT : MUSIC_PREVIEW_LIFT : 0.4,
      appearance: Math.round(ease(this.lift.value / 0.4) * 1000) / 1000,
      cameraDetail: Math.round(this.detail * 1000) / 1000,
      musicPresentationPhase: this.musicPresentationPhase,
      musicPlacement: { progress: this.musicPlacement.value, velocity: this.musicPlacement.velocity,
        settled: this.musicPlacement.settled },
      musicNavigationLift: this.musicNavigationLift,
      musicPresentationReady: this.musicPresentationReady,
      musicArchiveReady: this.musicArchiveReady,
      idleGain: this.idleGain,
      cameraDistance: this.camera.position.distanceTo(this.cameraAim),
      cameraNear: this.camera.near,
      cameraFar: this.camera.far,
      floorY: this.floor.position.y,
      archiveBadge: { visible: this.rhineInfo?.arrayBadge.visible ?? false,
        hiResSlots: geometry?.filter(item => item.badgeKind === 1 || item.badgeKind === 3).length ?? null,
        dsdSlots: geometry?.filter(item => item.badgeKind === 2 || item.badgeKind === 3).length ?? null },
      fogNear: (this.scene.fog as THREE.Fog).near,
      fogFar: (this.scene.fog as THREE.Fog).far,
      returningAppearance: this.outgoing.map((o) => ({
        slot: o.slot,
        cell: { ...o.cell },
        lift: o.lift.value,
        quality: ease(o.lift.value / 0.4),
        rotation: o.group.rotation.y,
        worldY: o.group.position.y,
        phase: o.returnY !== null ? "aligning" : "lowering",
      })),
      rail: Math.round(this.rail.value * 1000) / 1000,
    };
  }
}
