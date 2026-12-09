import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { CineGradePass } from './postprocessing/CineGradePass';
import { createVistaRing, VistaRingHandle } from './world/vistaRing';
import {
  AtmosphericSkyHandle,
  buildDayCycleEnvironmentSet,
  createAtmosphericSky,
  createDustMotesSystem,
  DustMotesHandle,
  HORIZON_FOG_HEX,
  SUN_DIRECTION,
} from './atmosphere';
import { FootstepSurface, ProceduralAudio } from './audio';
import {
  BIKE_COLLISION_RADIUS,
  BicycleActor,
  BicycleInput,
  CyclingTargetsWorld,
} from './bicycle';
import { DayPeriod, subscribeCalendar } from './calendar';
import { ThirdPersonCamera } from './camera';
import { loadMissionaryAssets, MissionaryActor } from './character';
import { CompanionController, DialogueCompanionPose } from './companionAI';
import { ResourceTracker } from './core/ResourceTracker';
import { ThermalGuard } from './core/ThermalGuard';
import { DayCycleController } from './dayCycle';
import { DroneCamera, DroneInput, DroneTelemetry } from './droneCamera';
import { loadExternalSaoPauloMap } from './externalMap';
import {
  DailyMissionProgress,
  DialogueChoiceAction,
  DoorEncounterSession,
  MissionLoopController,
} from './missionLoop';
import {
  ACTOR_RADIUS,
  applyVerticalPhysics,
  dampAngle,
  isPointBlocked,
  resolveActorSeparation,
  resolveHorizontalCollisions,
} from './physics';
import { subscribePlanner } from './planner';
import {
  PedestrianApproachChoice,
  PedestrianEncounterSession,
  PedestrianSpawnerSystem,
} from './pedestrianSystem';
import { ResidentsSystem } from './residentsSystem';
import { TrafficSystem } from './trafficSystem';
import {
  CameraPerspective,
  DayClockSnapshot,
  DayPhaseId,
  DoorTarget,
  MinimapSnapshot,
  WorldColliders,
} from './types';
import { buildNeighborhoodDetachedHouses } from './neighborhoodHouses';
import { buildPlot3PilotHouse } from './pilotHouse';
import { buildUrbanEnhancements, UrbanEnhancementsHandle } from './urbanLife';
import { buildNeighborhoodVegetation, VegetationSystemHandle } from './vegetation';
import { getCachedContactShadowMaterial } from './materials/pbrCache';

export type PlatformMode = 'pc' | 'mobile';
export type InteractionKind = 'bike' | 'house' | 'companion' | 'pedestrian' | null;

export interface BikeUiState {
  nearBike: boolean;
  isRidingBike: boolean;
  eyelidAmount: number;
  isTransitioning: boolean;
  nearInteractable: InteractionKind;
  cameraMode: CameraPerspective;
  focusZoom: boolean;
  reticleTarget: InteractionKind;
  nearDoorAddress: string | null;
  nearDoorIsHome: boolean;
  nearPedestrianName: string | null;
}

export interface PhotoModeUiState {
  active: boolean;
  altitude: number;
  targetSpeed: number;
  currentSpeed: number;
  isBoosting: boolean;
}

export interface PhotoCaptureResult {
  filename: string;
  width: number;
  height: number;
}

export interface EngineCallbacks {
  onLoadProgress: (pct: number) => void;
  onReady: (colliders: WorldColliders) => void;
  onError: (msg: string) => void;
  onPointerLockChange: (locked: boolean) => void;
  onPointerLockUnavailable?: () => void;
  onFrameHud: (snapshot: MinimapSnapshot) => void;
  onBikeUiChange?: (state: BikeUiState) => void;
  onPhotoModeChange?: (state: PhotoModeUiState) => void;
  onDoorEncounter?: (
    session: DoorEncounterSession | null,
    dailyProgress: DailyMissionProgress
  ) => void;
  onPedestrianEncounter?: (session: PedestrianEncounterSession | null) => void;
  onDailyProgressChange?: (progress: DailyMissionProgress) => void;
}

function detectSoftwareGl(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 8, 64, 64, 60);
  grad.addColorStop(0, 'rgba(0,0,0,0.48)');
  grad.addColorStop(0.55, 'rgba(0,0,0,0.22)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const OPENNESS_COS = [1, Math.SQRT1_2, 0, -Math.SQRT1_2, -1, -Math.SQRT1_2, 0, Math.SQRT1_2];
const OPENNESS_SIN = [0, Math.SQRT1_2, 1, Math.SQRT1_2, 0, -Math.SQRT1_2, -1, -Math.SQRT1_2];

export class CalledToServeEngine {
  private container: HTMLElement;
  private callbacks: EngineCallbacks;
  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private thirdPersonCam = new ThirdPersonCamera();
  private droneCam = new DroneCamera();
  private companionAI = new CompanionController();
  private audio = new ProceduralAudio();

  private player: MissionaryActor | null = null;
  private companion: MissionaryActor | null = null;
  private bicycle: BicycleActor | null = null;
  private worldColliders: WorldColliders | null = null;
  private atmosphericSky: AtmosphericSkyHandle | null = null;
  private dustMotes: DustMotesHandle | null = null;
  private vistaRing: VistaRingHandle | null = null;
  private vegetation: VegetationSystemHandle | null = null;
  private urbanEnhancements: UrbanEnhancementsHandle | null = null;
  private sunLight!: THREE.DirectionalLight;
  private hemiLight!: THREE.HemisphereLight;
  private skyFillLight!: THREE.DirectionalLight;
  private composer: EffectComposer | null = null;
  private cineGradePass: CineGradePass | null = null;
  private dayCycle: DayCycleController | null = null;
  private missionLoop = new MissionLoopController();
  private trafficSystem: TrafficSystem | null = null;
  private residentsSystem: ResidentsSystem | null = null;
  private pedestrianSystem: PedestrianSpawnerSystem | null = null;
  private playerSpawnPos = { x: -2.0, z: 46.5, yaw: 0.35 };
  private companionSpawnPos = { x: -3.35, z: 45.95, yaw: 0.35 };
  private unsubscribePlanner: (() => void) | null = null;
  private unsubscribeCalendar: (() => void) | null = null;

  private photoModeActive = false;
  private dialogueFocusActive = false;
  private photoHudThrottle = 0;
  private currentShadowHalf = 32;
  private readonly baseFogDensity = 0.0031;

  private isRidingBike = false;
  private nearBike = false;
  private nearInteractable: InteractionKind = null;
  private reticleTarget: InteractionKind = null;
  private activeNearDoor: DoorTarget | null = null;
  private nearDoorAddress: string | null = null;
  private nearDoorIsHome = false;
  private activeNearPedestrianId: string | null = null;
  private nearPedestrianName: string | null = null;
  private doorTargets: DoorTarget[] = [];
  private titleActive = true;
  private platformMode: PlatformMode = 'pc';
  private touchMoveX = 0;
  private touchMoveY = 0;
  private touchSprint = false;
  private touchBrake = false;
  private touchDroneVertical = 0;
  private mouseFocusZoom = false;
  private touchFocusZoom = false;
  private elapsedTime = 0;
  private readonly playerLookTarget = new THREE.Vector3();
  private readonly companionLookTarget = new THREE.Vector3();
  private readonly dialogueCompanionPose: DialogueCompanionPose = {
    slotX: 0,
    slotZ: 0,
    faceYaw: 0,
    lookTarget: new THREE.Vector3(),
  };
  private dialogueSide: 1 | -1 = -1;
  private readonly pedestrianVehicleProbe = (x: number, z: number, pad: number): boolean =>
    this.trafficSystem?.isPointNearVehicle(x, z, pad) ?? false;
  private readonly rayOrigin = new THREE.Vector3();
  private readonly rayDir = new THREE.Vector3();
  private readonly rayTmp = new THREE.Vector3();
  private readonly tmpSunDirVec = new THREE.Vector3();
  private cyclingTargets: CyclingTargetsWorld = {
    saddlePos: new THREE.Vector3(),
    leftAnklePos: new THREE.Vector3(),
    rightAnklePos: new THREE.Vector3(),
    leftGripPos: new THREE.Vector3(),
    rightGripPos: new THREE.Vector3(),
    leftGripQuat: new THREE.Quaternion(),
    rightGripQuat: new THREE.Quaternion(),
    crankAngle: 0,
    steerAngle: 0,
    leanAngle: 0,
    speed: 0,
    isPedaling: false,
    isSprinting: false,
    isBraking: false,
  };
  private bikeTransition: {
    phase: 'idle' | 'closing' | 'holding' | 'opening';
    timer: number;
    targetMount: boolean;
    swapped: boolean;
    eyelidAmount: number;
  } = {
    phase: 'idle',
    timer: 0,
    targetMount: false,
    swapped: false,
    eyelidAmount: 0,
  };
  private lastEmittedBikeUi: BikeUiState = {
    nearBike: false,
    isRidingBike: false,
    eyelidAmount: 0,
    isTransitioning: false,
    nearInteractable: null,
    cameraMode: 'ots',
    focusZoom: false,
    reticleTarget: null,
    nearDoorAddress: null,
    nearDoorIsHome: false,
    nearPedestrianName: null,
  };

  private keys = new Set<string>();
  private inputPaused = false;
  private isDragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private isPointerLocked = false;
  private pointerLockUnavailable = false;
  private isSoftwareGl = false;
  private disposed = false;
  private contextLost = false;
  private frameId = 0;
  private hudThrottle = 0;

  private resourceTracker = new ResourceTracker();
  private thermalGuard = new ThermalGuard({
    onVisibilityChange: (hidden) => {
      if (hidden) {
        this.keys.clear();
        this.isDragging = false;
        this.clearFocusZoom();
        this.resetTouchInputs();
      } else if (!this.disposed && !this.contextLost) {
        this.thermalGuard.resetClock(performance.now());
      }
    },
  });

  // Pre-allocated scratch objects for zero-allocation 60 FPS loop
  private readonly droneInputScratch: DroneInput = {
    forward: 0,
    strafe: 0,
    vertical: 0,
    boost: false,
  };
  private readonly bikeInputScratch: BicycleInput = {
    throttle: 0,
    steer: 0,
    sprint: false,
    brake: false,
  };
  private readonly parkedBikeInput: BicycleInput = {
    throttle: 0,
    steer: 0,
    sprint: false,
    brake: true,
  };
  private readonly collisionScratch = { x: 0, z: 0 };

  constructor(container: HTMLElement, callbacks: EngineCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.platformMode = this.thermalGuard.isMobileDevice ? 'mobile' : 'pc';
  }

  public async start(): Promise<void> {
    this.disposed = false;
    this.contextLost = false;
    this.isSoftwareGl = detectSoftwareGl();
    this.thermalGuard.setSoftwareGl(this.isSoftwareGl);

    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;

    const rendererParams = this.thermalGuard.getRendererParameters(this.isSoftwareGl);
    this.renderer = new THREE.WebGLRenderer(rendererParams);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.88;
    this.renderer.setPixelRatio(this.thermalGuard.getTargetPixelRatio(this.platformMode));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const canvas = this.renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    this.container.appendChild(canvas);

    // Scene, Golden Hour Aerial Perspective Fog & Distant Horizon
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(HORIZON_FOG_HEX);
    this.scene.fog = new THREE.FogExp2(HORIZON_FOG_HEX, this.baseFogDensity);

    this.camera = new THREE.PerspectiveCamera(42, width / height, 0.15, 980);

    // Pre-baked Multi-Phase Outdoor Sky/Sun/Ground IBL Reflection Maps (Morning, Noon, Golden, Night)
    const dayEnvSet = buildDayCycleEnvironmentSet(this.renderer, this.resourceTracker);
    this.scene.environment = dayEnvSet.morning.texture;
    this.scene.environmentIntensity = 0.65;

    // Procedural Full-Day Sky Dome with Soft Clouds, Stars & Moon
    this.atmosphericSky = createAtmosphericSky(SUN_DIRECTION);
    this.scene.add(this.atmosphericSky.mesh);
    this.resourceTracker.trackCleanup(() => this.atmosphericSky?.dispose());

    // Floating Golden Hour dust/pollen motes (ThermalGuard-budgeted)
    const dustCount = this.isSoftwareGl ? 0 : this.platformMode === 'mobile' ? 90 : 220;
    this.dustMotes = createDustMotesSystem(dustCount, this.resourceTracker);
    if (this.dustMotes) {
      this.scene.add(this.dustMotes.points);
    }

    // Subtle cool-sky vs warm-earth HemisphereLight (preserves folds on white shirts & concrete)
    this.hemiLight = new THREE.HemisphereLight(0x7695b8, 0x3b2f23, 0.44);
    this.scene.add(this.hemiLight);

    const shadowHalf = 26;
    const initialShadowRes = this.thermalGuard.getShadowMapResolution(this.platformMode);
    this.sunLight = new THREE.DirectionalLight(0xffe4bd, 2.55);
    this.sunLight.position.copy(SUN_DIRECTION).multiplyScalar(78);
    this.sunLight.castShadow = !this.isSoftwareGl;
    this.sunLight.shadow.mapSize.set(initialShadowRes, initialShadowRes);
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 160;
    this.sunLight.shadow.camera.left = -shadowHalf;
    this.sunLight.shadow.camera.right = shadowHalf;
    this.sunLight.shadow.camera.top = shadowHalf;
    this.sunLight.shadow.camera.bottom = -shadowHalf;
    this.sunLight.shadow.radius = 2.2;
    this.sunLight.shadow.bias = -0.00025;
    this.sunLight.shadow.normalBias = 0.025;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.skyFillLight = new THREE.DirectionalLight(0x7a9ec7, 0.14);
    this.skyFillLight.position.set(-SUN_DIRECTION.x * 38, 22, -SUN_DIRECTION.z * 38);
    this.scene.add(this.skyFillLight);

    // Single-Pass Cinematic Post-Processing (GPU hardware path): RenderPass -> CineGradePass
    if (!this.isSoftwareGl) {
      const pr = this.renderer.getPixelRatio();
      const composer = new EffectComposer(this.renderer);
      composer.setPixelRatio(pr);
      composer.setSize(width, height);

      const renderPass = new RenderPass(this.scene, this.camera);
      composer.addPass(renderPass);

      const cinePass = new CineGradePass({
        exposure: 0.88,
        bloomIntensity: this.platformMode === 'mobile' ? 0.12 : 0.16,
        vignetteStrength: 0.17,
      });
      cinePass.setPixelSize(width, height, pr);
      composer.addPass(cinePass);

      this.composer = composer;
      this.cineGradePass = cinePass;
      this.resourceTracker.trackCleanup(() => {
        this.cineGradePass?.dispose();
        this.composer?.dispose();
        this.cineGradePass = null;
        this.composer = null;
      });
    }

    this.dayCycle = new DayCycleController({
      scene: this.scene,
      sunLight: this.sunLight,
      hemiLight: this.hemiLight,
      skyFillLight: this.skyFillLight,
      sky: this.atmosphericSky,
      envSet: dayEnvSet,
      cineGradePass: this.cineGradePass,
      tracker: this.resourceTracker,
      isMobile: this.platformMode === 'mobile',
    });

    // Load External São Paulo Neighborhood GLB Directly via GLTFLoader
    const rawMaxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const maxAniso = this.thermalGuard.getMaxAnisotropyCeiling(rawMaxAniso, this.platformMode);
    const pbrTexSize = this.thermalGuard.getPbrTextureSize(this.platformMode);
    const contactShadowTex = this.resourceTracker.getOrCreateTexture(
      'engine:contact-shadow-tex',
      createContactShadowTexture
    );

    let loadedMap;
    try {
      loadedMap = await loadExternalSaoPauloMap(
        maxAniso,
        (pct) => {
          this.callbacks.onLoadProgress(Math.round(pct * 0.65));
        },
        this.resourceTracker,
        pbrTexSize
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.callbacks.onError(msg);
      throw err;
    }
    if (this.disposed) {
      loadedMap.dispose();
      return;
    }

    this.worldColliders = loadedMap.colliders;
    this.companionAI.initWorld(this.worldColliders);
    this.scene.add(loadedMap.group);
    this.resourceTracker.trackCleanup(() => loadedMap.dispose());

    // 3-Layer False Infinity Vista Ring (distant blocks -> forested hills -> Serra skyline)
    this.vistaRing = createVistaRing(this.resourceTracker, maxAniso);
    this.scene.add(this.vistaRing.group);
    this.resourceTracker.trackCleanup(() => this.vistaRing?.dispose());

    // Single InstancedMesh multiplicative contact shadows under parked neighborhood cars
    if (loadedMap.parkedCarShadows.length > 0) {
      const carShadowGeo = this.resourceTracker.getOrCreateGeometry('engine:unit-quad-xz', () => {
        const g = new THREE.PlaneGeometry(1, 1);
        g.rotateX(-Math.PI / 2);
        return g;
      });
      const carShadowMat = getCachedContactShadowMaterial(
        this.resourceTracker,
        'shadow:parked-car',
        0.62,
        0x161b24
      );
      const carShadowInst = new THREE.InstancedMesh(
        carShadowGeo,
        carShadowMat,
        loadedMap.parkedCarShadows.length
      );
      carShadowInst.name = 'parked-car-contact-shadows';
      carShadowInst.castShadow = false;
      carShadowInst.receiveShadow = false;
      carShadowInst.frustumCulled = false;

      const dummy = new THREE.Object3D();
      for (let i = 0; i < loadedMap.parkedCarShadows.length; i++) {
        const slot = loadedMap.parkedCarShadows[i];
        dummy.position.set(slot.x, slot.y + 0.015, slot.z);
        dummy.rotation.set(0, slot.yaw, 0);
        dummy.scale.set(slot.width, 1, slot.length);
        dummy.updateMatrix();
        carShadowInst.setMatrixAt(i, dummy.matrix);
      }
      carShadowInst.instanceMatrix.needsUpdate = true;
      this.scene.add(carShadowInst);
      this.resourceTracker.trackObject(carShadowInst);
    }

    // Build instanced organic Brazilian trees & safe lawn shrubs on extracted GLB anchors
    this.vegetation = buildNeighborhoodVegetation({
      anchors: loadedMap.treeAnchors,
      colliders: loadedMap.colliders,
      surfaceGrid: loadedMap.surfaceGrid,
      playerSpawn: loadedMap.playerSpawn,
      companionSpawn: loadedMap.companionSpawn,
      maxAnisotropy: maxAniso,
      castShadows: !this.isSoftwareGl,
      resourceTracker: this.resourceTracker,
    });
    this.scene.add(this.vegetation.group);
    this.resourceTracker.trackCleanup(() => this.vegetation?.dispose());

    // Casa-Piloto do Plot_3 (Casa 1) em estilo residencial brasileiro contemporâneo
    const pilotHouse = buildPlot3PilotHouse(maxAniso, !this.isSoftwareGl, this.resourceTracker);
    this.scene.add(pilotHouse.group);
    this.resourceTracker.trackCleanup(() => pilotHouse.dispose());

    // Demais casas isoladas do bairro em estilo residencial brasileiro contemporâneo
    const neighborhoodHouses = buildNeighborhoodDetachedHouses(
      loadedMap.detachedHouseSlots,
      maxAniso,
      !this.isSoftwareGl,
      loadedMap.colliders.spatialGrid,
      this.resourceTracker
    );
    this.scene.add(neighborhoodHouses.group);
    this.resourceTracker.trackCleanup(() => neighborhoodHouses.dispose());

    this.doorTargets = [pilotHouse.doorTarget, ...neighborhoodHouses.doorTargets];

    // Vida urbana: bosques nos quarteirões, Praça Central e Quadra da Escola (Plot_3)
    this.urbanEnhancements = buildUrbanEnhancements({
      colliders: loadedMap.colliders,
      detachedHouseSlots: loadedMap.detachedHouseSlots,
      playerSpawn: loadedMap.playerSpawn,
      companionSpawn: loadedMap.companionSpawn,
      maxAnisotropy: maxAniso,
      castShadows: !this.isSoftwareGl,
      resourceTracker: this.resourceTracker,
    });
    this.scene.add(this.urbanEnhancements.group);
    this.resourceTracker.trackCleanup(() => this.urbanEnhancements?.dispose());

    // Register night lights, glowing house windows, and live mission loop
    if (this.dayCycle) {
      this.dayCycle.registerNightMaterials({
        glassMats: [
          ...loadedMap.nightMaterials.glassMats,
          ...pilotHouse.nightMaterials.glassMats,
          ...neighborhoodHouses.nightMaterials.glassMats,
        ],
        curtainMats: [
          ...pilotHouse.nightMaterials.curtainMats,
          ...neighborhoodHouses.nightMaterials.curtainMats,
        ],
        sconceMats: [
          ...pilotHouse.nightMaterials.sconceMats,
          ...neighborhoodHouses.nightMaterials.sconceMats,
        ],
        streetLensMats: [
          ...loadedMap.nightMaterials.streetLensMats,
          this.urbanEnhancements.lampGlowMat,
        ],
      });
      this.dayCycle.registerLampPositions([
        ...this.urbanEnhancements.lampPositions,
        ...loadedMap.streetLampPositions,
      ]);
    }

    this.missionLoop.initDoors(this.doorTargets);
    this.callbacks.onDailyProgressChange?.(this.missionLoop.getDailyProgress());
    this.unsubscribePlanner = subscribePlanner(() => {
      this.missionLoop.rebuildMapMarkers();
    });
    this.unsubscribeCalendar = subscribeCalendar(() => {
      this.missionLoop.syncDateWithCalendar();
      this.callbacks.onDailyProgressChange?.(this.missionLoop.getDailyProgress());
    });

    // Living Neighborhood: calm instanced street traffic & day-active residents
    this.trafficSystem = new TrafficSystem(
      loadedMap.colliders,
      this.resourceTracker,
      !this.isSoftwareGl
    );
    this.scene.add(this.trafficSystem.group);

    this.residentsSystem = new ResidentsSystem(
      loadedMap.colliders,
      this.doorTargets,
      this.resourceTracker,
      !this.isSoftwareGl
    );
    this.scene.add(this.residentsSystem.group);

    // Load Real Rigged Humanoid GLB Models & Skeletal Animations
    let assets;
    try {
      assets = await loadMissionaryAssets((pct) => {
        this.callbacks.onLoadProgress(65 + Math.round(pct * 0.35));
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? `Falha ao carregar os modelos dos missionários: ${err.message}`
          : String(err);
      this.callbacks.onError(msg);
      throw err;
    }
    if (this.disposed) return;

    // Spawn Player Missionary (Élder Oliveira) & Companion (Élder Santos) at validated clear terrain coords
    const { playerSpawn, companionSpawn } = loadedMap;
    this.playerSpawnPos = { ...playerSpawn };
    this.companionSpawnPos = { ...companionSpawn };
    this.player = new MissionaryActor(
      assets,
      {
        surname: 'Oliveira',
        tieColor: '#172b52',
        tieStripeColor: '#91acd4',
        variant: 'player',
        initialX: playerSpawn.x,
        initialZ: playerSpawn.z,
        initialYaw: playerSpawn.yaw,
        onFootstep: (isRunning, foot, wx, wz) => {
          if (!this.worldColliders) return;
          const surface = this.getSurfaceAt(wx, wz);
          this.audio.playFootstep(surface, isRunning, false, foot, wx, wz);
        },
      },
      contactShadowTex,
      maxAniso,
      this.resourceTracker
    );
    this.player.y = this.worldColliders.groundHeightAt(playerSpawn.x, playerSpawn.z);
    this.player.syncTransform();
    this.scene.add(this.player.root);

    this.companion = new MissionaryActor(
      assets,
      {
        surname: 'Santos',
        tieColor: '#5e1625',
        tieStripeColor: '#cfa0aa',
        variant: 'companion',
        initialX: companionSpawn.x,
        initialZ: companionSpawn.z,
        initialYaw: companionSpawn.yaw,
        useIdleVariation: true,
        onFootstep: (isRunning, foot, wx, wz) => {
          if (!this.worldColliders) return;
          const surface = this.getSurfaceAt(wx, wz);
          this.audio.playFootstep(surface, isRunning, true, foot, wx, wz);
        },
      },
      contactShadowTex,
      maxAniso,
      this.resourceTracker
    );
    this.companion.y = this.worldColliders.groundHeightAt(companionSpawn.x, companionSpawn.z);
    this.companion.syncTransform();
    this.scene.add(this.companion.root);

    // Spawn ONE realistic urban bicycle parked safely near the starting sidewalk/curb
    const bikeSpawn = this.findClearBikeSpawn(
      playerSpawn.x,
      playerSpawn.z,
      playerSpawn.yaw,
      companionSpawn.x,
      companionSpawn.z,
      this.worldColliders
    );
    this.bicycle = new BicycleActor(
      bikeSpawn.x,
      bikeSpawn.z,
      bikeSpawn.yaw,
      contactShadowTex,
      maxAniso,
      this.resourceTracker
    );
    this.bicycle.snapToGround(this.worldColliders);
    this.scene.add(this.bicycle.root);

    // Street Pedestrian Spawner ("Amigos da Igreja") reusing Elder humanoid mesh
    this.pedestrianSystem = new PedestrianSpawnerSystem(
      assets,
      this.worldColliders,
      this.resourceTracker,
      maxAniso,
      !this.isSoftwareGl
    );
    this.scene.add(this.pedestrianSystem.group);

    this.resourceTracker.trackCleanup(() => {
      this.player?.dispose();
      this.companion?.dispose();
      this.bicycle?.dispose();
      this.pedestrianSystem?.dispose();
      this.player = null;
      this.companion = null;
      this.bicycle = null;
      this.pedestrianSystem = null;
    });

    // Initial Title Screen slow orbital camera around the Golden Hour São Paulo block
    this.thirdPersonCam.yaw = playerSpawn.yaw;
    this.thirdPersonCam.pitch = 0.24;
    this.thirdPersonCam.updateTitleOrbit(
      this.camera,
      this.player.x,
      this.player.y,
      this.player.z,
      0
    );

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.bindEvents(canvas);
    this.callbacks.onReady(this.worldColliders);

    this.thermalGuard.resetClock(performance.now());
    this.scheduleNextTick();
  }

  /**
   * Deterministic match restart: explicitly disposes all GPU geometries, materials,
   * textures, and render targets via ResourceTracker before reinitializing cleanly.
   */
  public async restartMatch(): Promise<void> {
    this.dispose(true);
    this.resourceTracker = new ResourceTracker();
    this.isRidingBike = false;
    this.nearBike = false;
    this.nearInteractable = null;
    this.reticleTarget = null;
    this.activeNearDoor = null;
    this.nearDoorAddress = null;
    this.nearDoorIsHome = false;
    this.activeNearPedestrianId = null;
    this.nearPedestrianName = null;
    this.dialogueFocusActive = false;
    this.elapsedTime = 0;
    this.photoModeActive = false;
    this.bikeTransition.phase = 'idle';
    this.bikeTransition.timer = 0;
    this.bikeTransition.eyelidAmount = 0;
    this.titleActive = true;
    await this.start();
  }

  public requestPointerLock(): void {
    const canvas = this.renderer?.domElement;
    if (
      !canvas ||
      !canvas.isConnected ||
      this.disposed ||
      typeof canvas.requestPointerLock !== 'function'
    ) {
      return;
    }
    try {
      const result = canvas.requestPointerLock() as Promise<void> | undefined;
      if (result && typeof result.catch === 'function') {
        result.catch(() => {
          this.isPointerLocked = false;
          this.pointerLockUnavailable = true;
          this.callbacks.onPointerLockChange(false);
          this.callbacks.onPointerLockUnavailable?.();
        });
      }
    } catch {
      this.isPointerLocked = false;
      this.pointerLockUnavailable = true;
      this.callbacks.onPointerLockChange(false);
      this.callbacks.onPointerLockUnavailable?.();
    }
  }

  public toggleMute(): boolean {
    this.audio.unlock();
    const next = !this.audio.isMuted();
    this.audio.setMuted(next);
    return next;
  }

  public isMuted(): boolean {
    return this.audio.isMuted();
  }

  private resetTouchInputs(): void {
    this.touchMoveX = 0;
    this.touchMoveY = 0;
    this.touchSprint = false;
    this.touchBrake = false;
    this.touchDroneVertical = 0;
    this.touchFocusZoom = false;
  }

  private clearFocusZoom(): void {
    this.mouseFocusZoom = false;
    this.touchFocusZoom = false;
    this.thirdPersonCam.setFocusZoom(false);
  }

  private getTargetPixelRatio(mode: PlatformMode): number {
    return this.thermalGuard.getTargetPixelRatio(mode);
  }

  public getPlatformMode(): PlatformMode {
    return this.platformMode;
  }

  public setPlatformMode(mode: PlatformMode): void {
    this.platformMode = mode;
    this.thermalGuard.setPlatformMode(mode);
    this.clearFocusZoom();
    if (mode === 'mobile') {
      this.isDragging = false;
      if (document.pointerLockElement === this.renderer?.domElement) {
        try {
          document.exitPointerLock?.();
        } catch {
          // Ignore pointer lock exit errors
        }
      }
    } else {
      this.resetTouchInputs();
    }

    if (!this.renderer || this.disposed) return;

    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    const pr = this.getTargetPixelRatio(mode);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h);

    if (this.composer) {
      this.composer.setPixelRatio(pr);
      this.composer.setSize(w, h);
    }
    if (this.cineGradePass) {
      this.cineGradePass.setPixelSize(w, h, pr);
      this.cineGradePass.uniforms.uBloomIntensity.value = mode === 'mobile' ? 0.18 : 0.24;
    }

    if (this.sunLight && !this.isSoftwareGl) {
      const targetShadowRes = this.thermalGuard.getShadowMapResolution(mode);
      if (this.sunLight.shadow.mapSize.x !== targetShadowRes) {
        this.sunLight.shadow.mapSize.set(targetShadowRes, targetShadowRes);
        this.sunLight.shadow.map?.dispose();
        this.sunLight.shadow.map = null;
      }
      this.sunLight.shadow.radius = mode === 'mobile' ? 1.6 : 2.4;
    }
  }

  public startGameplay(mode: PlatformMode): void {
    this.audio.unlock();
    this.setPlatformMode(mode);
    if (this.titleActive) {
      if (this.player) {
        this.thirdPersonCam.yaw = this.player.yaw;
        this.thirdPersonCam.pitch = this.isRidingBike ? 0.22 : 0.24;
      }
      this.thirdPersonCam.beginTransitionFromCurrent(this.camera);
      this.titleActive = false;
    }
    this.inputPaused = false;
    if (mode === 'pc' && !this.pointerLockUnavailable) {
      this.requestPointerLock();
    }
  }

  public returnToTitleScreen(): void {
    if (this.photoModeActive) {
      this.setPhotoMode(false);
    }
    this.titleActive = true;
    this.keys.clear();
    this.isDragging = false;
    this.clearFocusZoom();
    this.resetTouchInputs();
    this.player?.setFirstPersonMode(false);
    if (document.pointerLockElement === this.renderer?.domElement) {
      try {
        document.exitPointerLock?.();
      } catch {
        // Ignore pointer lock exit errors
      }
    }
  }

  public cycleCameraPerspective(): CameraPerspective {
    if (this.titleActive || this.photoModeActive) {
      return this.thirdPersonCam.getPerspective();
    }
    const next = this.thirdPersonCam.cyclePerspective();
    this.player?.setFirstPersonMode(next === 'firstPerson');
    this.emitBikeUiIfNeeded();
    return next;
  }

  public getCameraPerspective(): CameraPerspective {
    return this.thirdPersonCam.getPerspective();
  }

  public setTouchFocusZoom(active: boolean): void {
    if (this.titleActive || this.inputPaused || this.photoModeActive) {
      this.touchFocusZoom = false;
      this.thirdPersonCam.setFocusZoom(this.mouseFocusZoom);
      return;
    }
    this.touchFocusZoom = active;
    this.thirdPersonCam.setFocusZoom(this.mouseFocusZoom || this.touchFocusZoom);
    this.emitBikeUiIfNeeded();
  }

  public isFocusZoomActive(): boolean {
    return this.thirdPersonCam.isFocusZoomActive();
  }

  public setTouchMove(x: number, y: number): void {
    this.touchMoveX = THREE.MathUtils.clamp(x, -1, 1);
    this.touchMoveY = THREE.MathUtils.clamp(y, -1, 1);
  }

  public setTouchSprint(active: boolean): void {
    this.touchSprint = active;
  }

  public setTouchBrake(active: boolean): void {
    this.touchBrake = active;
  }

  public setTouchDroneVertical(v: number): void {
    this.touchDroneVertical = THREE.MathUtils.clamp(v, -1, 1);
  }

  public addTouchCameraDelta(dx: number, dy: number): void {
    if (this.titleActive || this.inputPaused || this.disposed) return;
    this.audio.unlock();
    if (this.photoModeActive) {
      this.droneCam.addLookDelta(dx, dy);
    } else {
      this.thirdPersonCam.addLookDelta(dx, dy);
    }
  }

  public triggerBikeToggle(): void {
    if (this.titleActive || this.inputPaused || this.photoModeActive) return;
    this.audio.unlock();
    this.tryToggleBicycle();
  }

  private isDialogueActive(): boolean {
    return Boolean(
      this.pedestrianSystem?.getActiveSession() || this.missionLoop.getActiveSession()
    );
  }

  public triggerContextInteraction(): InteractionKind {
    if (
      this.titleActive ||
      this.inputPaused ||
      this.photoModeActive ||
      this.isDialogueActive()
    ) {
      return null;
    }
    this.audio.unlock();
    if (this.isRidingBike) {
      this.tryToggleBicycle();
      return 'bike';
    }

    // Live proximity check (3.6m radius) so fast presses of E or touch button never miss
    const livePed = this.player
      ? this.pedestrianSystem?.findNearestInteractable(this.player.x, this.player.z, 3.6) ?? null
      : null;
    if (livePed) {
      this.activeNearPedestrianId = livePed.id;
      this.nearPedestrianName = livePed.name;
    }

    if (this.nearBike && this.nearInteractable === 'bike') {
      this.tryToggleBicycle();
      return 'bike';
    }
    if (livePed && (this.nearInteractable === 'pedestrian' || !this.activeNearDoor)) {
      this.openActivePedestrianEncounter();
      return 'pedestrian';
    }
    if (this.activeNearDoor) {
      this.openActiveDoorEncounter();
      return 'house';
    }
    if (livePed) {
      this.openActivePedestrianEncounter();
      return 'pedestrian';
    }
    if (this.nearBike) {
      this.tryToggleBicycle();
      return 'bike';
    }
    return this.nearInteractable ?? this.reticleTarget;
  }

  public openActivePedestrianEncounter(): boolean {
    if (
      !this.activeNearPedestrianId ||
      !this.pedestrianSystem ||
      !this.player ||
      this.titleActive ||
      this.photoModeActive
    ) {
      return false;
    }
    this.audio.unlock();
    this.audio.playDoorInteractionSound('chime');
    const session = this.pedestrianSystem.openEncounter(
      this.activeNearPedestrianId,
      this.player.x,
      this.player.z
    );
    if (!session) return false;

    this.keys.clear();
    this.isDragging = false;
    this.clearFocusZoom();
    this.resetTouchInputs();
    this.player.setFirstPersonMode(false);
    this.dialogueFocusActive = true;
    this.callbacks.onPedestrianEncounter?.(session);
    return true;
  }

  public selectPedestrianApproach(choice: PedestrianApproachChoice): void {
    if (!this.pedestrianSystem) return;
    this.audio.unlock();
    this.audio.playDoorInteractionSound('chime');
    const updated = this.pedestrianSystem.applyApproach(choice);
    this.callbacks.onPedestrianEncounter?.(updated);
  }

  public confirmPedestrianVisit(): PedestrianEncounterSession | null {
    if (!this.pedestrianSystem) return null;
    this.audio.unlock();
    const completed = this.pedestrianSystem.confirmLesson1Visit();
    if (completed) {
      this.audio.playDoorInteractionSound('complete');
      this.dialogueFocusActive = false;
      this.player?.setFirstPersonMode(this.thirdPersonCam.isFirstPerson());
      this.thirdPersonCam.beginDialogueExitTransition(this.camera);
      this.callbacks.onPedestrianEncounter?.(null);
    }
    return completed;
  }

  public closePedestrianEncounter(): void {
    const wasActive = Boolean(this.pedestrianSystem?.getActiveSession());
    this.pedestrianSystem?.closeEncounter();
    this.dialogueFocusActive = false;
    if (wasActive) {
      this.player?.setFirstPersonMode(this.thirdPersonCam.isFirstPerson());
      this.thirdPersonCam.beginDialogueExitTransition(this.camera);
    }
    this.callbacks.onPedestrianEncounter?.(null);
  }

  public openActiveDoorEncounter(): boolean {
    if (!this.activeNearDoor || this.titleActive || this.photoModeActive) return false;
    this.audio.unlock();
    const isBell =
      this.activeNearDoor.isMissionaryHome ||
      this.activeNearDoor.id.endsWith('0') ||
      this.activeNearDoor.id.endsWith('2') ||
      this.activeNearDoor.id.endsWith('4') ||
      this.activeNearDoor.id.endsWith('6') ||
      this.activeNearDoor.id.endsWith('8');
    this.audio.playDoorInteractionSound(isBell ? 'bell' : 'knock');
    const nightFactor = this.dayCycle?.getNightFactor() ?? 0;
    const session = this.missionLoop.openDoorEncounter(this.activeNearDoor, nightFactor);
    this.keys.clear();
    this.isDragging = false;
    this.clearFocusZoom();
    this.resetTouchInputs();
    this.player?.setFirstPersonMode(false);
    this.dialogueFocusActive = true;
    this.callbacks.onDoorEncounter?.(session, this.missionLoop.getDailyProgress());
    return true;
  }

  public selectDialogueChoice(choiceId: DialogueChoiceAction): void {
    this.audio.unlock();
    const session = this.missionLoop.applyChoice(choiceId);
    this.audio.playDoorInteractionSound('chime');
    const daily = this.missionLoop.getDailyProgress();
    this.callbacks.onDailyProgressChange?.(daily);
    this.callbacks.onDoorEncounter?.(session, daily);
  }

  public scheduleReturnVisit(dayOffset: 0 | 1, period: DayPeriod): void {
    this.audio.unlock();
    this.missionLoop.scheduleReturnVisitForActive(dayOffset, period);
    this.audio.playDoorInteractionSound('chime');
    const daily = this.missionLoop.getDailyProgress();
    this.callbacks.onDailyProgressChange?.(daily);
    this.callbacks.onDoorEncounter?.(this.missionLoop.getActiveSession(), daily);
  }

  public closeDoorEncounter(): void {
    this.missionLoop.closeSession();
    this.dialogueFocusActive = false;
    this.player?.setFirstPersonMode(this.thirdPersonCam.isFirstPerson());
    this.callbacks.onDoorEncounter?.(null, this.missionLoop.getDailyProgress());
  }

  public finishDayAtHomeAndRest(): void {
    this.audio.unlock();
    this.audio.playDoorInteractionSound('complete');
    this.missionLoop.finishDayAtHome();
    this.dayCycle?.advanceToNextMorning();
    this.missionLoop.syncDateWithCalendar();
    this.dialogueFocusActive = false;
    this.player?.setFirstPersonMode(this.thirdPersonCam.isFirstPerson());

    if (this.player && this.companion && this.worldColliders) {
      this.player.x = this.playerSpawnPos.x;
      this.player.z = this.playerSpawnPos.z;
      this.player.yaw = this.playerSpawnPos.yaw;
      this.player.y = this.worldColliders.groundHeightAt(this.player.x, this.player.z);
      this.player.vx = 0;
      this.player.vz = 0;
      this.player.syncTransform();

      this.companion.x = this.companionSpawnPos.x;
      this.companion.z = this.companionSpawnPos.z;
      this.companion.yaw = this.companionSpawnPos.yaw;
      this.companion.y = this.worldColliders.groundHeightAt(this.companion.x, this.companion.z);
      this.companion.vx = 0;
      this.companion.vz = 0;
      this.companion.syncTransform();

      if (this.bicycle && !this.isRidingBike) {
        const bikeSpawn = this.findClearBikeSpawn(
          this.player.x,
          this.player.z,
          this.player.yaw,
          this.companion.x,
          this.companion.z,
          this.worldColliders
        );
        this.bicycle.x = bikeSpawn.x;
        this.bicycle.z = bikeSpawn.z;
        this.bicycle.yaw = bikeSpawn.yaw;
        this.bicycle.speed = 0;
        this.bicycle.snapToGround(this.worldColliders);
      }

      this.thirdPersonCam.snapBehind(
        this.player.yaw,
        this.player.x,
        this.player.y,
        this.player.z,
        this.worldColliders,
        this.isRidingBike
      );
    }

    const daily = this.missionLoop.getDailyProgress();
    this.callbacks.onDailyProgressChange?.(daily);
    this.callbacks.onDoorEncounter?.(null, daily);
  }

  public setDaySpeedMultiplier(mult: number): void {
    this.dayCycle?.setSpeedMultiplier(mult);
  }

  public jumpToDayPhase(phase: DayPhaseId): void {
    this.dayCycle?.jumpToPhase(phase);
  }

  public getDayClockSnapshot(): DayClockSnapshot | null {
    return this.dayCycle?.getSnapshot() ?? null;
  }

  public setDialogueFocusActive(active: boolean): void {
    this.dialogueFocusActive = active;
  }

  public setInputPaused(paused: boolean): void {
    this.inputPaused = paused;
    // Engage ThermalGuard Eco Mode (~28 FPS) whenever gameplay menus/modals are open
    this.thermalGuard.setEcoMode(paused && !this.titleActive);
    if (paused) {
      this.keys.clear();
      this.isDragging = false;
      this.clearFocusZoom();
      this.resetTouchInputs();
      if (document.pointerLockElement === this.renderer?.domElement) {
        try {
          document.exitPointerLock?.();
        } catch {
          // Ignore pointer lock exit errors
        }
      }
    }
  }

  public playNotebookAudio(kind: 'open' | 'close' | 'flip' | 'write'): void {
    this.audio.unlock();
    this.audio.playNotebookSound(kind);
  }

  public isPhotoModeActive(): boolean {
    return this.photoModeActive;
  }

  private emitPhotoUi(telemetry: DroneTelemetry, active: boolean): void {
    this.callbacks.onPhotoModeChange?.({
      active,
      altitude: telemetry.altitude,
      targetSpeed: telemetry.targetSpeed,
      currentSpeed: telemetry.currentSpeed,
      isBoosting: telemetry.isBoosting,
    });
  }

  private updateShadowFrustum(targetX: number, targetZ: number, shadowHalf: number): void {
    if (!this.sunLight) return;
    if (Math.abs(shadowHalf - this.currentShadowHalf) > 0.5) {
      this.currentShadowHalf = shadowHalf;
      this.sunLight.shadow.camera.left = -shadowHalf;
      this.sunLight.shadow.camera.right = shadowHalf;
      this.sunLight.shadow.camera.top = shadowHalf;
      this.sunLight.shadow.camera.bottom = -shadowHalf;
      this.sunLight.shadow.camera.updateProjectionMatrix();
    }
    const mapRes = this.sunLight.shadow.mapSize.x || 2048;
    const shadowTexel = (this.currentShadowHalf * 2) / mapRes;
    const sx = Math.round(targetX / shadowTexel) * shadowTexel;
    const sz = Math.round(targetZ / shadowTexel) * shadowTexel;
    this.sunLight.target.position.set(sx, 0, sz);
    this.sunLight.target.updateMatrixWorld();
  }

  public setPhotoMode(active: boolean): void {
    if (!this.player || !this.worldColliders || !this.camera || this.disposed) return;
    if (this.photoModeActive === active) return;

    if (active) {
      if (this.bikeTransition.phase !== 'idle') return;
      this.photoModeActive = true;
      this.keys.clear();
      this.isDragging = false;
      this.clearFocusZoom();
      this.player.setFirstPersonMode(false);
      this.photoHudThrottle = 0;

      this.droneCam.enterFromCamera(this.camera);
      this.camera.far = 980;
      this.camera.updateProjectionMatrix();

      const groundY = this.droneCam.getGroundReference(
        this.droneCam.position.x,
        this.droneCam.position.z,
        this.worldColliders
      );
      this.emitPhotoUi(
        {
          altitude: Math.max(0, this.droneCam.position.y - groundY),
          targetSpeed: this.droneCam.baseSpeed,
          currentSpeed: 0,
          isBoosting: false,
        },
        true
      );
    } else {
      this.photoModeActive = false;
      this.keys.clear();
      this.isDragging = false;

      if (this.scene.fog instanceof THREE.FogExp2) {
        this.scene.fog.density = this.baseFogDensity;
      }
      this.updateShadowFrustum(this.player.x, this.player.z, 32);
      this.thirdPersonCam.restoreToCamera(this.camera);
      this.atmosphericSky?.update(
        this.elapsedTime,
        this.camera.position.x,
        this.camera.position.z,
        this.camera.position.y
      );

      this.emitPhotoUi(
        {
          altitude: 0,
          targetSpeed: this.droneCam.baseSpeed,
          currentSpeed: 0,
          isBoosting: false,
        },
        false
      );
    }
  }

  public togglePhotoMode(): boolean {
    this.setPhotoMode(!this.photoModeActive);
    return this.photoModeActive;
  }

  public setDroneBaseSpeed(speed: number): void {
    this.droneCam.setBaseSpeed(speed);
    if (this.photoModeActive && this.worldColliders) {
      const groundY = this.droneCam.getGroundReference(
        this.droneCam.position.x,
        this.droneCam.position.z,
        this.worldColliders
      );
      this.emitPhotoUi(
        {
          altitude: Math.max(0, this.droneCam.position.y - groundY),
          targetSpeed: this.droneCam.baseSpeed,
          currentSpeed: this.droneCam.velocity.length(),
          isBoosting: this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'),
        },
        true
      );
    }
  }

  public capturePhotoPng(): PhotoCaptureResult | null {
    if (!this.renderer || !this.scene || !this.camera || this.contextLost || this.disposed) {
      return null;
    }

    // Render synchronously right before reading the WebGL drawing buffer so the PNG is never blank
    this.atmosphericSky?.update(
      this.elapsedTime,
      this.camera.position.x,
      this.camera.position.z,
      this.camera.position.y
    );
    this.renderSceneFrame();

    const canvas = this.renderer.domElement;
    const dataUrl = canvas.toDataURL('image/png');
    if (!dataUrl || !dataUrl.startsWith('data:image/png')) {
      return null;
    }

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(
      now.getHours()
    )}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
    const filename = `called-to-serve-${timestamp}.png`;

    const commaIdx = dataUrl.indexOf(',');
    const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: 'image/png' });
    const objectUrl = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);

    this.audio.unlock();
    this.audio.playShutterSound();

    return {
      filename,
      width: canvas.width,
      height: canvas.height,
    };
  }

  private findClearBikeSpawn(
    px: number,
    pz: number,
    pyaw: number,
    cx: number,
    cz: number,
    world: WorldColliders
  ): { x: number; z: number; yaw: number } {
    const fwdX = Math.sin(pyaw);
    const fwdZ = Math.cos(pyaw);
    const rightX = -Math.cos(pyaw);
    const rightZ = Math.sin(pyaw);

    const candidates: Array<[number, number, number]> = [
      [px + rightX * 1.9 + fwdX * 1.1, pz + rightZ * 1.9 + fwdZ * 1.1, pyaw + 0.15],
      [px + rightX * 1.7 - fwdX * 0.4, pz + rightZ * 1.7 - fwdZ * 0.4, pyaw],
      [px - rightX * 1.9 + fwdX * 1.2, pz - rightZ * 1.9 + fwdZ * 1.2, pyaw - 0.15],
      [px + fwdX * 2.2, pz + fwdZ * 2.2, pyaw + Math.PI * 0.45],
      [px - fwdX * 2.4, pz - fwdZ * 2.4, pyaw],
    ];

    for (const [bx, bz, byaw] of candidates) {
      const bFwdX = Math.sin(byaw);
      const bFwdZ = Math.cos(byaw);
      const blocked =
        isPointBlocked(bx, bz, BIKE_COLLISION_RADIUS + 0.14, world) ||
        isPointBlocked(bx + bFwdX * 0.46, bz + bFwdZ * 0.46, 0.3, world) ||
        isPointBlocked(bx - bFwdX * 0.46, bz - bFwdZ * 0.46, 0.3, world);
      if (
        !blocked &&
        Math.hypot(bx - px, bz - pz) >= 1.2 &&
        Math.hypot(bx - cx, bz - cz) >= 1.2
      ) {
        return { x: bx, z: bz, yaw: byaw };
      }
    }

    return {
      x: px + rightX * 1.65 + fwdX * 0.9,
      z: pz + rightZ * 1.65 + fwdZ * 0.9,
      yaw: pyaw,
    };
  }

  private tryToggleBicycle(): void {
    if (!this.player || !this.bicycle || !this.worldColliders) return;
    if (this.bikeTransition.phase !== 'idle') return;

    if (this.isRidingBike) {
      this.bikeTransition = {
        phase: 'closing',
        timer: 0,
        targetMount: false,
        swapped: false,
        eyelidAmount: 0,
      };
      return;
    }

    const dist = Math.hypot(this.player.x - this.bicycle.x, this.player.z - this.bicycle.z);
    if (dist <= 2.35) {
      this.bikeTransition = {
        phase: 'closing',
        timer: 0,
        targetMount: true,
        swapped: false,
        eyelidAmount: 0,
      };
    }
  }

  private performBikeTransitionSwap(): void {
    if (!this.player || !this.bicycle || !this.worldColliders) return;
    const player = this.player;
    const bike = this.bicycle;
    const world = this.worldColliders;

    if (this.bikeTransition.targetMount) {
      this.isRidingBike = true;
      player.vx = 0;
      player.vz = 0;
      player.vy = 0;

      bike.speed = 0;
      bike.steerAngle = 0;
      bike.leanAngle = 0;
      bike.isRiding = true;
      bike.isPedaling = false;
      bike.isBraking = false;
      bike.snapToGround(world);

      player.isRidingBike = true;
      player.x = bike.x;
      player.y = bike.y;
      player.z = bike.z;
      player.yaw = bike.yaw;

      bike.leanGroup.getWorldPosition(player.root.position);
      bike.leanGroup.getWorldQuaternion(player.root.quaternion);

      bike.fillCyclingTargets(this.cyclingTargets);
      player.cyclingTargets = this.cyclingTargets;
      player.updateAnimation(0, 0, false, this.elapsedTime);

      this.thirdPersonCam.snapBehind(bike.yaw, bike.x, bike.y, bike.z, world, true);
    } else {
      this.isRidingBike = false;
      bike.speed = 0;
      bike.isRiding = false;
      bike.isPedaling = false;
      bike.isBraking = false;
      bike.leanAngle = -0.075;
      bike.syncVisualTransforms();

      const dismount = bike.findSafeDismountPoint(world);
      player.x = dismount.x;
      player.z = dismount.z;
      player.yaw = dismount.yaw;
      player.y = world.groundHeightAt(dismount.x, dismount.z);
      player.vx = 0;
      player.vz = 0;
      player.vy = 0;
      player.exitBikePose();
      player.syncTransform();

      this.thirdPersonCam.snapBehind(player.yaw, player.x, player.y, player.z, world, false);
    }
  }

  private updateBikeTransition(dt: number): void {
    const tr = this.bikeTransition;
    if (tr.phase === 'idle') return;

    const closeDur = 0.28;
    const holdDur = 0.16;
    const openDur = 0.34;
    tr.timer += dt;

    if (tr.phase === 'closing') {
      const t = Math.min(1, tr.timer / closeDur);
      tr.eyelidAmount = t * t * (3 - 2 * t);
      if (t >= 1) {
        tr.eyelidAmount = 1;
        tr.phase = 'holding';
        tr.timer = 0;
        if (!tr.swapped) {
          tr.swapped = true;
          this.performBikeTransitionSwap();
        }
      }
    } else if (tr.phase === 'holding') {
      tr.eyelidAmount = 1;
      if (tr.timer >= holdDur) {
        tr.phase = 'opening';
        tr.timer = 0;
      }
    } else if (tr.phase === 'opening') {
      const t = Math.min(1, tr.timer / openDur);
      const eased = t * t * (3 - 2 * t);
      tr.eyelidAmount = 1 - eased;
      if (t >= 1) {
        tr.eyelidAmount = 0;
        tr.phase = 'idle';
        tr.timer = 0;
      }
    }
  }

  private getSurfaceAt(x: number, z: number): FootstepSurface {
    const world = this.worldColliders;
    if (!world) return 'sidewalk';
    const grid = world.spatialGrid;
    if (grid?.surfaceGrid) {
      const gx = Math.floor((x - grid.minX) / grid.cellSize);
      const gz = Math.floor((z - grid.minZ) / grid.cellSize);
      if (gx >= 0 && gx < grid.cols && gz >= 0 && gz < grid.rows) {
        const code = grid.surfaceGrid[gz * grid.cols + gx];
        if (code === 5 || code === 7) return 'grass';
        if (code === 1 || code === 2 || code === 3) return 'asphalt';
        if (code === 4 || code === 6) return 'sidewalk';
      }
    }
    return world.groundHeightAt(x, z) > 0.05 ? 'sidewalk' : 'asphalt';
  }

  private sampleEnvironmentOpenness(x: number, z: number): number {
    const grid = this.worldColliders?.spatialGrid;
    if (!grid) return 0.7;
    let clearHits = 0;
    const totalProbes = 24;
    for (let d = 0; d < 8; d++) {
      const cos = OPENNESS_COS[d];
      const sin = OPENNESS_SIN[d];
      for (let r = 0; r < 3; r++) {
        const dist = r === 0 ? 4.5 : r === 1 ? 10.5 : 18.0;
        const px = x + cos * dist;
        const pz = z + sin * dist;
        const gx = Math.floor((px - grid.minX) / grid.cellSize);
        const gz = Math.floor((pz - grid.minZ) / grid.cellSize);
        if (gx < 0 || gx >= grid.cols || gz < 0 || gz >= grid.rows) {
          clearHits++;
        } else if (grid.maxHeight[gz * grid.cols + gx] <= 1.8) {
          clearHits++;
        }
      }
    }
    return clearHits / totalProbes;
  }

  private computeNearInteractable(): InteractionKind {
    this.activeNearDoor = null;
    this.nearDoorAddress = null;
    this.nearDoorIsHome = false;
    this.activeNearPedestrianId = null;
    this.nearPedestrianName = null;

    if (!this.player || !this.worldColliders || this.isRidingBike) {
      return null;
    }

    const px = this.player.x;
    const pz = this.player.z;

    const nearPed = this.pedestrianSystem?.findNearestInteractable(px, pz, 3.6) ?? null;
    if (nearPed) {
      this.activeNearPedestrianId = nearPed.id;
      this.nearPedestrianName = nearPed.name;
    }

    let closestDoor: DoorTarget | null = null;
    let closestDoorDistSq = 2.45 * 2.45;
    for (let i = 0; i < this.doorTargets.length; i++) {
      const door = this.doorTargets[i];
      const dx = px - door.x;
      const dz = pz - door.z;
      const dSq = dx * dx + dz * dz;
      if (dSq <= closestDoorDistSq) {
        closestDoorDistSq = dSq;
        closestDoor = door;
      }
    }

    if (closestDoor) {
      this.activeNearDoor = closestDoor;
      this.nearDoorAddress = closestDoor.address;
      this.nearDoorIsHome = Boolean(closestDoor.isMissionaryHome);
    }

    const bikeDistSq =
      this.nearBike && this.bicycle
        ? (px - this.bicycle.x) ** 2 + (pz - this.bicycle.z) ** 2
        : Infinity;

    if (nearPed && nearPed.distSq <= closestDoorDistSq && nearPed.distSq <= bikeDistSq) {
      return 'pedestrian';
    }
    if (closestDoor && closestDoorDistSq <= bikeDistSq) {
      return 'house';
    }
    if (this.nearBike) {
      return 'bike';
    }

    if (this.companion) {
      const distComp = Math.hypot(px - this.companion.x, pz - this.companion.z);
      if (distComp <= 2.65) {
        return 'companion';
      }
    }

    return null;
  }

  private emitBikeUiIfNeeded(): void {
    if (!this.callbacks.onBikeUiChange) return;
    const isTransitioning = this.bikeTransition.phase !== 'idle';
    const eyelidAmount = this.bikeTransition.eyelidAmount;
    const cameraMode = this.thirdPersonCam.getPerspective();
    const focusZoom = this.thirdPersonCam.isFocusZoomActive();
    const prev = this.lastEmittedBikeUi;

    if (
      prev.nearBike === this.nearBike &&
      prev.isRidingBike === this.isRidingBike &&
      prev.isTransitioning === isTransitioning &&
      prev.nearInteractable === this.nearInteractable &&
      prev.cameraMode === cameraMode &&
      prev.focusZoom === focusZoom &&
      prev.reticleTarget === this.reticleTarget &&
      prev.nearDoorAddress === this.nearDoorAddress &&
      prev.nearDoorIsHome === this.nearDoorIsHome &&
      prev.nearPedestrianName === this.nearPedestrianName &&
      Math.abs(prev.eyelidAmount - eyelidAmount) <= 0.005 &&
      (prev.eyelidAmount === 0 || eyelidAmount !== 0)
    ) {
      return;
    }

    const next: BikeUiState = {
      nearBike: this.nearBike,
      isRidingBike: this.isRidingBike,
      eyelidAmount,
      isTransitioning,
      nearInteractable: this.nearInteractable,
      cameraMode,
      focusZoom,
      reticleTarget: this.reticleTarget,
      nearDoorAddress: this.nearDoorAddress,
      nearDoorIsHome: this.nearDoorIsHome,
      nearPedestrianName: this.nearPedestrianName,
    };
    this.lastEmittedBikeUi = next;
    this.callbacks.onBikeUiChange(next);
  }

  private bindEvents(canvas: HTMLCanvasElement): void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (this.titleActive || this.inputPaused || this.isDialogueActive()) return;
      this.audio.unlock();
      if (this.photoModeActive) {
        if (
          e.code === 'Space' ||
          e.code === 'ControlLeft' ||
          e.code === 'ControlRight' ||
          e.code === 'ArrowUp' ||
          e.code === 'ArrowDown' ||
          e.code === 'ArrowLeft' ||
          e.code === 'ArrowRight' ||
          (e.ctrlKey &&
            (e.code === 'KeyW' ||
              e.code === 'KeyA' ||
              e.code === 'KeyS' ||
              e.code === 'KeyD'))
        ) {
          e.preventDefault();
        }
      } else if (e.code === 'KeyE' && !e.repeat) {
        this.triggerContextInteraction();
      } else if (e.code === 'KeyV' && !e.repeat) {
        this.cycleCameraPerspective();
      }
      this.keys.add(e.code);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      this.keys.delete(e.code);
    };
    const onBlur = () => {
      this.keys.clear();
      this.isDragging = false;
      this.clearFocusZoom();
      this.resetTouchInputs();
    };

    const onPointerLockChange = () => {
      this.isPointerLocked = document.pointerLockElement === canvas;
      if (this.isPointerLocked) {
        this.pointerLockUnavailable = false;
      }
      this.callbacks.onPointerLockChange(this.isPointerLocked);
    };

    const onPointerLockError = () => {
      this.isPointerLocked = false;
      this.pointerLockUnavailable = true;
      this.callbacks.onPointerLockChange(false);
      this.callbacks.onPointerLockUnavailable?.();
    };

    const onMouseMove = (e: MouseEvent) => {
      if (this.titleActive || this.inputPaused || this.isDialogueActive()) return;
      if (this.isPointerLocked) {
        if (this.photoModeActive) {
          this.droneCam.addLookDelta(e.movementX, e.movementY);
        } else {
          this.thirdPersonCam.addLookDelta(e.movementX, e.movementY);
        }
      } else if ((this.isDragging || this.mouseFocusZoom) && this.platformMode === 'pc') {
        const dx = e.clientX - this.lastPointerX;
        const dy = e.clientY - this.lastPointerY;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
        if (this.photoModeActive) {
          this.droneCam.addLookDelta(dx * 1.4, dy * 1.4);
        } else {
          this.thirdPersonCam.addLookDelta(dx * 1.4, dy * 1.4);
        }
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      if (
        this.titleActive ||
        this.inputPaused ||
        this.isDialogueActive() ||
        this.platformMode === 'mobile' ||
        e.target !== canvas
      ) {
        return;
      }
      this.audio.unlock();
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;

      if (e.button === 2) {
        if (!this.photoModeActive) {
          this.mouseFocusZoom = true;
          this.thirdPersonCam.setFocusZoom(true);
        }
        return;
      }

      if (e.button === 0) {
        this.isDragging = true;
        if (!this.isPointerLocked && !this.pointerLockUnavailable) {
          this.requestPointerLock();
        }
      }
    };

    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 2) {
        this.mouseFocusZoom = false;
        this.thirdPersonCam.setFocusZoom(this.touchFocusZoom);
      } else if (e.button === 0) {
        this.isDragging = false;
      } else {
        this.isDragging = false;
        this.mouseFocusZoom = false;
        this.thirdPersonCam.setFocusZoom(this.touchFocusZoom);
      }
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const onWheel = (e: WheelEvent) => {
      if (this.titleActive || this.inputPaused || this.isDialogueActive()) return;
      if (this.photoModeActive) {
        this.droneCam.addSpeedDelta(e.deltaY);
      } else {
        this.thirdPersonCam.addZoomDelta(e.deltaY);
        this.player?.setFirstPersonMode(this.thirdPersonCam.isFirstPerson());
        this.emitBikeUiIfNeeded();
      }
    };

    const onResize = () => {
      if (this.disposed) return;
      const w = this.container.clientWidth || window.innerWidth;
      const h = this.container.clientHeight || window.innerHeight;
      const pr = this.getTargetPixelRatio(this.platformMode);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setPixelRatio(pr);
      this.renderer.setSize(w, h);
      if (this.composer) {
        this.composer.setPixelRatio(pr);
        this.composer.setSize(w, h);
      }
      if (this.cineGradePass) {
        this.cineGradePass.setPixelSize(w, h, pr);
      }
    };

    this.resourceTracker.bindWebGLContextHandlers(canvas, {
      onContextLost: () => {
        this.contextLost = true;
        cancelAnimationFrame(this.frameId);
        clearTimeout(this.frameId);
        this.keys.clear();
        this.isDragging = false;
        this.clearFocusZoom();
        this.resetTouchInputs();
      },
      onContextRestored: () => {
        if (this.disposed) return;
        this.contextLost = false;
        this.thermalGuard.resetClock(performance.now());
        onResize();
        this.scheduleNextTick();
      },
    });

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    document.addEventListener('pointerlockchange', onPointerLockChange);
    document.addEventListener('pointerlockerror', onPointerLockError);
    window.addEventListener('mousemove', onMouseMove);
    canvas.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    canvas.addEventListener('contextmenu', onContextMenu);
    canvas.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('resize', onResize);

    this.resourceTracker.trackCleanup(() => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      document.removeEventListener('pointerlockerror', onPointerLockError);
      window.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('wheel', onWheel);
      window.removeEventListener('resize', onResize);
    });
  }

  private raySphereDistSq(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    maxDist: number
  ): number {
    const ocX = cx - origin.x;
    const ocY = cy - origin.y;
    const ocZ = cz - origin.z;
    const proj = ocX * dir.x + ocY * dir.y + ocZ * dir.z;
    if (proj < 0.25 || proj > maxDist + radius) return Infinity;
    const distSq = ocX * ocX + ocY * ocY + ocZ * ocZ - proj * proj;
    if (distSq > radius * radius) return Infinity;
    const thc = Math.sqrt(radius * radius - distSq);
    const t = Math.max(0.25, proj - thc);
    return t <= maxDist ? t : Infinity;
  }

  private updateCenterGazeRaycast(): void {
    const player = this.player;
    const world = this.worldColliders;
    if (!player || !world) {
      this.reticleTarget = null;
      return;
    }

    this.camera.getWorldPosition(this.rayOrigin);
    this.camera.getWorldDirection(this.rayDir);

    const isZoomed = this.thirdPersonCam.isFocusZoomActive();
    const maxInteractDist = isZoomed ? 14.0 : 8.5;
    const maxLookDist = 30.0;

    // Lightweight world occluder march using spatialGrid (walls/trees/ground)
    let occluderDist = maxLookDist;
    const grid = world.spatialGrid;
    if (grid) {
      const step = 0.65;
      for (let t = 1.6; t <= maxLookDist; t += step) {
        const px = this.rayOrigin.x + this.rayDir.x * t;
        const py = this.rayOrigin.y + this.rayDir.y * t;
        const pz = this.rayOrigin.z + this.rayDir.z * t;
        const gx = Math.floor((px - grid.minX) / grid.cellSize);
        const gz = Math.floor((pz - grid.minZ) / grid.cellSize);
        if (gx >= 0 && gx < grid.cols && gz >= 0 && gz < grid.rows) {
          const idx = gz * grid.cols + gx;
          const mh = grid.maxHeight[idx];
          const gy = grid.groundY[idx];
          if (py <= gy + 0.04 || (mh > 0.7 && py <= mh + 0.15)) {
            occluderDist = t;
            break;
          }
        }
      }
    }

    let bestKind: InteractionKind = null;
    let bestDist = Math.min(maxInteractDist, occluderDist + 0.85);

    if (!this.isRidingBike && this.bicycle) {
      const tBike = this.raySphereDistSq(
        this.rayOrigin,
        this.rayDir,
        this.bicycle.x,
        this.bicycle.y + 0.62,
        this.bicycle.z,
        0.85,
        bestDist
      );
      if (tBike < bestDist) {
        bestDist = tBike;
        bestKind = 'bike';
      }
    }

    if (this.companion) {
      const tComp = this.raySphereDistSq(
        this.rayOrigin,
        this.rayDir,
        this.companion.x,
        this.companion.y + 1.25,
        this.companion.z,
        0.65,
        bestDist
      );
      if (tComp < bestDist) {
        bestDist = tComp;
        bestKind = 'companion';
      }
    }

    for (let i = 0; i < this.doorTargets.length; i++) {
      const door = this.doorTargets[i];
      const dx = door.x - this.rayOrigin.x;
      const dz = door.z - this.rayOrigin.z;
      if (dx * dx + dz * dz > 260) continue;
      const tDoor = this.raySphereDistSq(
        this.rayOrigin,
        this.rayDir,
        door.x,
        door.y,
        door.z,
        door.radius,
        bestDist
      );
      if (tDoor < bestDist) {
        bestDist = tDoor;
        bestKind = 'house';
      }
    }

    this.reticleTarget = bestKind;

    // Update Head Look-At target along center gaze ray (with subtle companion glance when idle)
    const lookDist = Math.min(occluderDist, 18.0);
    this.rayTmp.copy(this.rayOrigin).addScaledVector(this.rayDir, lookDist);

    const comp = this.companion;
    const distToComp = comp ? Math.hypot(comp.x - player.x, comp.z - player.z) : 99;
    if (
      !this.thirdPersonCam.isFirstPerson() &&
      bestKind === null &&
      comp &&
      player.speed < 0.7 &&
      distToComp < 3.6 &&
      Math.sin(this.elapsedTime * 0.45) > 0.25
    ) {
      this.playerLookTarget.set(comp.x, comp.y + 1.71, comp.z);
    } else if (this.thirdPersonCam.isIdleOrbitActive()) {
      // Keep natural resting gaze along character's facing direction while idle camera orbits
      this.playerLookTarget.set(
        player.x + Math.sin(player.yaw) * 10,
        player.y + 1.66,
        player.z + Math.cos(player.yaw) * 10
      );
    } else {
      this.playerLookTarget.copy(this.rayTmp);
    }
  }

  private updatePlayer(dt: number): boolean {
    const player = this.player!;
    const world = this.worldColliders!;

    let kbForward = 0;
    let kbStrafe = 0;

    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) kbForward += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) kbForward -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) kbStrafe += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) kbStrafe -= 1;

    const hasKeyboardMove = kbForward !== 0 || kbStrafe !== 0;
    const touchMag = Math.hypot(this.touchMoveX, this.touchMoveY);
    const hasTouchMove = touchMag > 0.08;

    let forwardInput = kbForward + (hasTouchMove ? this.touchMoveY : 0);
    let strafeInput = kbStrafe + (hasTouchMove ? this.touchMoveX : 0);
    const rawMag = Math.hypot(forwardInput, strafeInput);
    if (rawMag > 1) {
      forwardInput /= rawMag;
      strafeInput /= rawMag;
    }

    const activeMag = hasKeyboardMove ? 1 : Math.min(1, touchMag);
    const kbSprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    // Strict Walk Default (~1.55 m/s) on WASD & full analog stick; Sprint (~5.6 m/s) ONLY on Shift or Sprint button
    const isSprinting = (kbSprint || this.touchSprint) && (hasKeyboardMove || hasTouchMove);

    let turnIntentYaw: number | undefined;

    // 78 kg Human Momentum Physics: snappy ~0.35s sprint launch, body-aligned curved turns (zero strafe slide), natural deceleration
    const curSpeed = Math.hypot(player.vx, player.vz);
    if (hasKeyboardMove || hasTouchMove) {
      this.thirdPersonCam.resetIdleOrbit();
      const camFwdX = Math.sin(this.thirdPersonCam.yaw);
      const camFwdZ = Math.cos(this.thirdPersonCam.yaw);
      const camRightX = -Math.cos(this.thirdPersonCam.yaw);
      const camRightZ = Math.sin(this.thirdPersonCam.yaw);

      let moveX = camFwdX * forwardInput + camRightX * strafeInput;
      let moveZ = camFwdZ * forwardInput + camRightZ * strafeInput;
      const mag = Math.hypot(moveX, moveZ) || 1;
      moveX /= mag;
      moveZ /= mag;

      const desiredYaw = Math.atan2(moveX, moveZ);
      turnIntentYaw = desiredYaw;

      let yawDiff = ((desiredYaw - player.yaw + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (yawDiff < -Math.PI) yawDiff += Math.PI * 2;

      if (curSpeed < 0.22) {
        // From standstill, pivot rapidly toward intended direction before accelerating
        player.yaw = dampAngle(player.yaw, desiredYaw, 14.0, dt);
      } else {
        // Smooth athletic turning arc; slightly wider radius at full 5.6 m/s sprint
        const turnLambda = THREE.MathUtils.lerp(
          11.0,
          7.2,
          THREE.MathUtils.clamp(curSpeed / 5.6, 0, 1)
        );
        player.yaw = dampAngle(player.yaw, desiredYaw, turnLambda, dt);
      }

      let maxSpeed: number;
      if (isSprinting) {
        maxSpeed = hasKeyboardMove ? 5.60 : 5.60 * Math.max(0.75, activeMag);
      } else {
        const walkBlend = hasKeyboardMove
          ? 1
          : THREE.MathUtils.clamp((activeMag - 0.08) / 0.92, 0, 1);
        maxSpeed = THREE.MathUtils.lerp(0.55, 1.55, walkBlend);
      }

      // Gentle speed modulation on tight >55° turns so running curves feel grounded without sliding
      const alignDot = Math.max(0, Math.cos(yawDiff));
      const cornerSpeedFactor = THREE.MathUtils.lerp(0.68, 1.0, Math.pow(alignDot, 0.7));
      const targetSpeed = maxSpeed * cornerSpeedFactor;

      // lambda = 8.0 reaches ~94% of 5.6 m/s in ~0.35s
      const accelLambda = isSprinting ? 8.0 : 5.0;
      const nextSpeed = THREE.MathUtils.damp(curSpeed, targetSpeed, accelLambda, dt);

      // Drive velocity along body's real forward orientation (zero sideways strafe slide)
      player.vx = Math.sin(player.yaw) * nextSpeed;
      player.vz = Math.cos(player.yaw) * nextSpeed;
    } else {
      const decelLambda = 4.8;
      player.vx = THREE.MathUtils.damp(player.vx, 0, decelLambda, dt);
      player.vz = THREE.MathUtils.damp(player.vz, 0, decelLambda, dt);
      if (Math.hypot(player.vx, player.vz) < 0.025) {
        player.vx = 0;
        player.vz = 0;
      }
    }

    const prevX = player.x;
    const prevZ = player.z;

    const resolved = resolveHorizontalCollisions(
      player.x + player.vx * dt,
      player.z + player.vz * dt,
      ACTOR_RADIUS,
      world,
      this.collisionScratch
    );
    player.x = resolved.x;
    player.z = resolved.z;

    applyVerticalPhysics(player, world, dt);

    const actualVx = (player.x - prevX) / Math.max(dt, 0.0001);
    const actualVz = (player.z - prevZ) / Math.max(dt, 0.0001);
    const actualSpeed = Math.hypot(actualVx, actualVz);

    if (actualSpeed > 0.15) {
      this.thirdPersonCam.resetIdleOrbit();
    }

    // If wall collision deflected trajectory, smoothly align heading with slide path; otherwise keep body heading
    if (actualSpeed > 0.25) {
      const bodyFwdX = Math.sin(player.yaw);
      const bodyFwdZ = Math.cos(player.yaw);
      const slideDot = (actualVx * bodyFwdX + actualVz * bodyFwdZ) / actualSpeed;
      if (slideDot < 0.94) {
        const slideYaw = Math.atan2(actualVx, actualVz);
        player.yaw = dampAngle(player.yaw, slideYaw, 9.0, dt);
      }
    } else if (!hasKeyboardMove && !hasTouchMove && this.thirdPersonCam.isFirstPerson()) {
      let diff = ((this.thirdPersonCam.yaw - player.yaw + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (diff < -Math.PI) diff += Math.PI * 2;
      if (Math.abs(diff) > 0.55) {
        turnIntentYaw = this.thirdPersonCam.yaw;
        player.yaw = dampAngle(player.yaw, this.thirdPersonCam.yaw, 3.6, dt);
      }
    }

    player.updateAnimation(
      dt,
      actualSpeed,
      isSprinting && actualSpeed > 2.2,
      this.elapsedTime,
      this.playerLookTarget,
      world,
      turnIntentYaw,
      hasKeyboardMove || hasTouchMove
    );
    player.syncTransform();

    return isSprinting;
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private scheduleNextTick(): void {
    if (this.disposed || this.contextLost) return;
    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  }

  private updateRidingBicycle(dt: number, freezeInput: boolean): boolean {
    const player = this.player!;
    const bike = this.bicycle!;
    const world = this.worldColliders!;

    const input = this.bikeInputScratch;
    input.throttle = 0;
    input.steer = 0;
    input.sprint = false;
    input.brake = freezeInput;

    if (!freezeInput) {
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) input.throttle += 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) input.throttle -= 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) input.steer += 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) input.steer -= 1;
      if (Math.abs(this.touchMoveY) > 0.08) {
        input.throttle = THREE.MathUtils.clamp(input.throttle + this.touchMoveY, -1, 1);
      }
      if (Math.abs(this.touchMoveX) > 0.08) {
        input.steer = THREE.MathUtils.clamp(input.steer - this.touchMoveX, -1, 1);
      }
      input.sprint =
        this.keys.has('ShiftLeft') ||
        this.keys.has('ShiftRight') ||
        this.touchSprint;
      input.brake = this.keys.has('Space') || this.touchBrake;
      if (Math.abs(input.throttle) > 0.05 || Math.abs(input.steer) > 0.05) {
        this.thirdPersonCam.resetIdleOrbit();
      }
    }

    bike.update(dt, input, world, true);

    player.x = bike.x;
    player.y = bike.y;
    player.z = bike.z;
    player.yaw = bike.yaw;
    player.isGrounded = true;

    bike.leanGroup.getWorldPosition(player.root.position);
    bike.leanGroup.getWorldQuaternion(player.root.quaternion);

    bike.fillCyclingTargets(this.cyclingTargets);
    player.cyclingTargets = this.cyclingTargets;
    const absSpeed = Math.abs(bike.speed);
    const isSprinting = input.sprint && absSpeed > 8.6;
    player.updateAnimation(dt, absSpeed, isSprinting, this.elapsedTime);

    return isSprinting;
  }

  private resolveActorBikeSeparation(actor: MissionaryActor, bike: BicycleActor): void {
    const minDist = ACTOR_RADIUS + BIKE_COLLISION_RADIUS;
    const dx = actor.x - bike.x;
    const dz = actor.z - bike.z;
    const distSq = dx * dx + dz * dz;
    if (distSq < minDist * minDist) {
      const dist = Math.sqrt(distSq) || 0.01;
      const push = minDist - dist;
      actor.x += (dx / dist) * push;
      actor.z += (dz / dist) * push;
    }
  }

  private renderSceneFrame(): void {
    const bypassPostFx =
      this.isSoftwareGl ||
      !this.composer ||
      (this.platformMode === 'mobile' && this.thermalGuard.isEcoModeActive());
    if (bypassPostFx) {
      this.renderer.render(this.scene, this.camera);
    } else {
      this.composer!.render();
    }
  }

  private tick = (): void => {
    if (this.disposed || this.contextLost) return;

    const now = performance.now();
    if (!this.isSoftwareGl && !this.thermalGuard.shouldProcessFrame(now)) {
      this.scheduleNextTick();
      return;
    }

    const dt = this.thermalGuard.consumeDeltaSeconds(now);
    this.elapsedTime += dt;

    if (this.player && this.companion && this.worldColliders) {
      if (this.titleActive) {
        this.player.setFirstPersonMode(false);
        this.reticleTarget = null;
        // Live Golden Hour São Paulo neighborhood with slow cinematic orbital camera
        this.playerLookTarget.set(
          this.companion.x,
          this.companion.y + 1.71,
          this.companion.z
        );
        this.companionLookTarget.set(
          this.player.x,
          this.player.y + 1.71,
          this.player.z
        );
        this.player.updateAnimation(
          dt,
          0,
          false,
          this.elapsedTime,
          this.playerLookTarget,
          this.worldColliders
        );
        this.companion.updateAnimation(
          dt,
          0,
          false,
          this.elapsedTime,
          this.companionLookTarget,
          this.worldColliders
        );
        this.player.syncTransform();
        this.companion.syncTransform();

        this.thirdPersonCam.updateTitleOrbit(
          this.camera,
          this.player.x,
          this.player.y,
          this.player.z,
          this.elapsedTime
        );
        this.audio.updateListenerAndEnvironment(
          this.camera.position.x,
          this.camera.position.z,
          -Math.cos(this.thirdPersonCam.yaw),
          Math.sin(this.thirdPersonCam.yaw),
          Math.max(
            0,
            this.camera.position.y -
              this.worldColliders.groundHeightAt(this.camera.position.x, this.camera.position.z)
          ),
          this.sampleEnvironmentOpenness(this.camera.position.x, this.camera.position.z),
          1.2,
          this.elapsedTime
        );
        this.atmosphericSky?.update(
          this.elapsedTime,
          this.camera.position.x,
          this.camera.position.z,
          0
        );
        this.vegetation?.update(this.elapsedTime);
        this.urbanEnhancements?.update(this.elapsedTime);
        this.updateShadowFrustum(this.player.x, this.player.z, 38);
        const clockSnap = this.dayCycle?.update(dt, this.player.x, this.player.z, true);
        const nf = clockSnap?.nightFactor ?? 0;
        this.bicycle?.setHeadlightIntensity(nf);
        this.trafficSystem?.update(
          dt,
          this.player.x,
          this.player.z,
          this.companion.x,
          this.companion.z,
          this.bicycle?.x ?? 999,
          this.bicycle?.z ?? 999,
          nf
        );
        this.residentsSystem?.update(
          dt,
          this.elapsedTime,
          nf,
          this.player.x,
          this.player.z,
          this.companion.x,
          this.companion.z
        );

        this.cineGradePass?.updateContextualDof(dt, false, false);
        this.renderSceneFrame();
      } else if (this.photoModeActive) {
        this.player.setFirstPersonMode(false);
        this.reticleTarget = null;
        // Freeze player, companion, and bicycle completely while flying the free camera
        const droneInput = this.droneInputScratch;
        if (this.inputPaused) {
          droneInput.forward = 0;
          droneInput.strafe = 0;
          droneInput.vertical = 0;
          droneInput.boost = false;
        } else {
          droneInput.forward = THREE.MathUtils.clamp(
            (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) -
              (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0) +
              this.touchMoveY,
            -1,
            1
          );
          droneInput.strafe = THREE.MathUtils.clamp(
            (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
              (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0) +
              this.touchMoveX,
            -1,
            1
          );
          droneInput.vertical = THREE.MathUtils.clamp(
            (this.keys.has('Space') ? 1 : 0) -
              (this.keys.has('ControlLeft') ||
              this.keys.has('ControlRight') ||
              this.keys.has('KeyC')
                ? 1
                : 0) +
              this.touchDroneVertical,
            -1,
            1
          );
          droneInput.boost =
            this.keys.has('ShiftLeft') ||
            this.keys.has('ShiftRight') ||
            this.touchSprint;
        }

        const telemetry = this.droneCam.update(this.camera, droneInput, this.worldColliders, dt);

        const focusLead = Math.min(telemetry.altitude * 0.65, 36);
        const focusX = THREE.MathUtils.clamp(
          this.camera.position.x - Math.sin(this.droneCam.yaw) * focusLead,
          -180,
          180
        );
        const focusZ = THREE.MathUtils.clamp(
          this.camera.position.z - Math.cos(this.droneCam.yaw) * focusLead,
          -180,
          180
        );
        const shadowHalf = Math.round(
          THREE.MathUtils.lerp(32, 115, THREE.MathUtils.clamp((telemetry.altitude - 8) / 110, 0, 1))
        );
        this.updateShadowFrustum(focusX, focusZ, shadowHalf);
        const clockSnap = this.dayCycle?.update(dt, focusX, focusZ, this.inputPaused);
        if (this.scene.fog instanceof THREE.FogExp2 && clockSnap) {
          const altFactor = THREE.MathUtils.clamp((telemetry.altitude - 15) / 145, 0, 1);
          this.scene.fog.density = THREE.MathUtils.lerp(this.scene.fog.density, 0.001, altFactor);
        }
        const nf = clockSnap?.nightFactor ?? 0;
        this.bicycle?.setHeadlightIntensity(nf);

        this.audio.updateListenerAndEnvironment(
          this.camera.position.x,
          this.camera.position.z,
          -Math.cos(this.droneCam.yaw),
          Math.sin(this.droneCam.yaw),
          telemetry.altitude,
          this.sampleEnvironmentOpenness(this.camera.position.x, this.camera.position.z),
          telemetry.currentSpeed,
          this.elapsedTime
        );
        this.atmosphericSky?.update(
          this.elapsedTime,
          this.camera.position.x,
          this.camera.position.z,
          this.camera.position.y
        );
        if (this.dustMotes && this.dayCycle) {
          this.dustMotes.update(
            this.elapsedTime,
            this.camera.position.x,
            this.camera.position.y,
            this.camera.position.z,
            this.dayCycle.getSunDirection(this.tmpSunDirVec),
            this.dayCycle.getSunColorHex(),
            nf
          );
        }
        this.vegetation?.update(this.elapsedTime);
        this.urbanEnhancements?.update(this.elapsedTime);

        this.cineGradePass?.updateContextualDof(dt, false, false);
        this.renderSceneFrame();

        this.photoHudThrottle += dt;
        if (this.photoHudThrottle >= 0.045) {
          this.photoHudThrottle = 0;
          this.emitPhotoUi(telemetry, true);
        }
      } else {
        this.updateBikeTransition(dt);
        const isTransitioning = this.bikeTransition.phase !== 'idle';
        const activePedPose = this.pedestrianSystem?.getActivePedestrianPose() ?? null;
        const freezeControls = isTransitioning || this.inputPaused || activePedPose !== null;

        this.player.setFirstPersonMode(
          activePedPose !== null ? false : this.thirdPersonCam.isFirstPerson()
        );
        this.updateCenterGazeRaycast();

        let isSprinting = false;
        if (this.isRidingBike && this.bicycle) {
          isSprinting = this.updateRidingBicycle(dt, freezeControls);
          if (Math.abs(this.bicycle.speed) > 0.25) {
            this.thirdPersonCam.resetIdleOrbit();
          }
        } else {
          if (freezeControls) {
            this.player.vx = 0;
            this.player.vz = 0;
            if (activePedPose) {
              const pedDx = activePedPose.x - this.player.x;
              const pedDz = activePedPose.z - this.player.z;
              const pedDist = Math.hypot(pedDx, pedDz);
              if (pedDist > 0.05) {
                const facePedYaw = Math.atan2(pedDx, pedDz);
                this.player.yaw = dampAngle(this.player.yaw, facePedYaw, 9.5, dt);
                // Keep comfortable ~1.62m conversational spacing so characters never overlap
                if (pedDist < 1.52) {
                  const pushBack = Math.min(1.52 - pedDist, 2.2 * dt);
                  const nx = this.player.x - (pedDx / pedDist) * pushBack;
                  const nz = this.player.z - (pedDz / pedDist) * pushBack;
                  const sep = resolveHorizontalCollisions(
                    nx,
                    nz,
                    ACTOR_RADIUS,
                    this.worldColliders,
                    this.collisionScratch
                  );
                  this.player.x = sep.x;
                  this.player.z = sep.z;
                }
              }
              this.playerLookTarget.set(
                activePedPose.x,
                activePedPose.y + 1.60 * activePedPose.heightScale,
                activePedPose.z
              );
            } else {
              this.playerLookTarget.set(
                this.companion.x,
                this.companion.y + 1.71,
                this.companion.z
              );
            }
            this.player.updateAnimation(
              dt,
              0,
              false,
              this.elapsedTime,
              this.playerLookTarget,
              this.worldColliders,
              undefined,
              activePedPose !== null || this.dialogueFocusActive
            );
            this.player.syncTransform();
          } else {
            isSprinting = this.updatePlayer(dt);
          }

          if (this.bicycle) {
            this.bicycle.update(
              dt,
              this.parkedBikeInput,
              this.worldColliders,
              false
            );
            this.resolveActorBikeSeparation(this.player, this.bicycle);
          }
        }

        // Companion looks naturally toward player when close or stands shoulder-to-shoulder during dialogue
        let activeDialogueCompanionPose: DialogueCompanionPose | null = null;
        if (activePedPose) {
          const dDx = activePedPose.x - this.player.x;
          const dDz = activePedPose.z - this.player.z;
          const dDist = Math.hypot(dDx, dDz) || 1;
          const fwdX = dDx / dDist;
          const fwdZ = dDz / dDist;
          const rightX = -fwdZ;
          const rightZ = fwdX;
          const compSide = -this.dialogueSide; // stand on the side opposite the OTS camera
          let slotX = this.player.x + rightX * (compSide * 0.86) - fwdX * 0.14;
          let slotZ = this.player.z + rightZ * (compSide * 0.86) - fwdZ * 0.14;
          if (isPointBlocked(slotX, slotZ, ACTOR_RADIUS + 0.12, this.worldColliders)) {
            slotX = this.player.x + rightX * (compSide * 0.65) - fwdX * 0.45;
            slotZ = this.player.z + rightZ * (compSide * 0.65) - fwdZ * 0.45;
          }
          this.dialogueCompanionPose.slotX = slotX;
          this.dialogueCompanionPose.slotZ = slotZ;
          this.dialogueCompanionPose.faceYaw = Math.atan2(
            activePedPose.x - this.companion.x,
            activePedPose.z - this.companion.z
          );
          this.dialogueCompanionPose.lookTarget.set(
            activePedPose.x,
            activePedPose.y + 1.60 * activePedPose.heightScale,
            activePedPose.z
          );
          activeDialogueCompanionPose = this.dialogueCompanionPose;
        } else {
          const compDist = Math.hypot(
            this.player.x - this.companion.x,
            this.player.z - this.companion.z
          );
          if (
            this.companion.speed > 0.25 &&
            compDist < 4.5 &&
            Math.cos(this.elapsedTime * 0.38) > 0.1
          ) {
            this.companionLookTarget.set(this.player.x, this.player.y + 1.71, this.player.z);
          } else {
            const scanYaw = this.companion.yaw + Math.sin(this.elapsedTime * 0.34) * 0.12;
            this.companionLookTarget.set(
              this.companion.x + Math.sin(scanYaw) * 8,
              this.companion.y + 1.68,
              this.companion.z + Math.cos(scanYaw) * 8
            );
          }
        }

        this.companionAI.update(
          this.companion,
          this.player,
          this.worldColliders,
          dt,
          this.elapsedTime,
          this.companionLookTarget,
          activeDialogueCompanionPose
        );

        if (!this.isRidingBike) {
          resolveActorSeparation(this.player, this.companion);
          if (this.bicycle) {
            this.resolveActorBikeSeparation(this.player, this.bicycle);
            this.resolveActorBikeSeparation(this.companion, this.bicycle);
          }
          if (this.trafficSystem) {
            this.collisionScratch.x = this.player.x;
            this.collisionScratch.z = this.player.z;
            this.trafficSystem.resolveActorVehicleSeparation(this.collisionScratch, ACTOR_RADIUS);
            this.player.x = this.collisionScratch.x;
            this.player.z = this.collisionScratch.z;
          }
          const pRes = resolveHorizontalCollisions(
            this.player.x,
            this.player.z,
            ACTOR_RADIUS,
            this.worldColliders,
            this.collisionScratch
          );
          this.player.x = pRes.x;
          this.player.z = pRes.z;
          this.player.syncTransform();
        } else if (this.bicycle) {
          // Keep companion clear of the moving bicycle frame
          this.resolveActorBikeSeparation(this.companion, this.bicycle);
        }

        if (this.trafficSystem) {
          this.collisionScratch.x = this.companion.x;
          this.collisionScratch.z = this.companion.z;
          this.trafficSystem.resolveActorVehicleSeparation(this.collisionScratch, ACTOR_RADIUS);
          this.companion.x = this.collisionScratch.x;
          this.companion.z = this.collisionScratch.z;
        }
        const cRes = resolveHorizontalCollisions(
          this.companion.x,
          this.companion.z,
          ACTOR_RADIUS,
          this.worldColliders,
          this.collisionScratch
        );
        this.companion.x = cRes.x;
        this.companion.z = cRes.z;
        this.companion.syncTransform();

        if (this.bicycle) {
          const distToBike = Math.hypot(
            this.player.x - this.bicycle.x,
            this.player.z - this.bicycle.z
          );
          this.nearBike = !this.isRidingBike && distToBike <= 2.35;
        } else {
          this.nearBike = false;
        }
        this.nearInteractable = this.computeNearInteractable();
        this.emitBikeUiIfNeeded();

        // Update Camera: GTA cinematic dialogue framing when conversing, else normal spring-damper camera
        if (activePedPose) {
          this.dialogueSide = this.thirdPersonCam.updateDialogue(
            this.camera,
            this.player,
            activePedPose,
            this.worldColliders,
            dt
          );
        } else {
          this.thirdPersonCam.update(
            this.camera,
            this.player,
            this.worldColliders,
            isSprinting,
            dt,
            this.isRidingBike,
            this.bicycle?.leanAngle ?? 0
          );
        }

        const effectiveCamYaw = this.thirdPersonCam.getEffectiveYaw();
        this.audio.updateListenerAndEnvironment(
          this.camera.position.x,
          this.camera.position.z,
          -Math.cos(effectiveCamYaw),
          Math.sin(effectiveCamYaw),
          Math.max(
            0,
            this.camera.position.y -
              this.worldColliders.groundHeightAt(this.camera.position.x, this.camera.position.z)
          ),
          this.sampleEnvironmentOpenness(this.player.x, this.player.z),
          this.player.speed,
          this.elapsedTime
        );

        // Update drifting clouds sky dome & breeze-swaying vegetation
        this.atmosphericSky?.update(
          this.elapsedTime,
          this.camera.position.x,
          this.camera.position.z,
          0
        );
        this.vegetation?.update(this.elapsedTime);
        this.urbanEnhancements?.update(this.elapsedTime);

        // Texel-snapped directional sun shadow frustum + full day-night cycle + living neighborhood
        this.updateShadowFrustum(this.player.x, this.player.z, this.isRidingBike ? 32 : 26);
        const clockSnap = this.dayCycle?.update(dt, this.player.x, this.player.z, this.inputPaused);
        const nf = clockSnap?.nightFactor ?? 0;
        if (this.dustMotes && this.dayCycle) {
          this.dustMotes.update(
            this.elapsedTime,
            this.camera.position.x,
            this.camera.position.y,
            this.camera.position.z,
            this.dayCycle.getSunDirection(this.tmpSunDirVec),
            this.dayCycle.getSunColorHex(),
            nf
          );
        }
        this.bicycle?.setHeadlightIntensity(nf);
        if (!this.inputPaused) {
          this.trafficSystem?.update(
            dt,
            this.player.x,
            this.player.z,
            this.companion.x,
            this.companion.z,
            this.bicycle?.x ?? 999,
            this.bicycle?.z ?? 999,
            nf
          );
          this.residentsSystem?.update(
            dt,
            this.elapsedTime,
            nf,
            this.player.x,
            this.player.z,
            this.companion.x,
            this.companion.z
          );
        }
        this.pedestrianSystem?.update(
          dt,
          this.player.x,
          this.player.z,
          this.companion.x,
          this.companion.z,
          !this.inputPaused && !this.photoModeActive,
          this.bicycle?.x ?? 9999,
          this.bicycle?.z ?? 9999,
          this.pedestrianVehicleProbe
        );

        this.cineGradePass?.updateContextualDof(
          dt,
          this.thirdPersonCam.isFocusZoomActive(),
          this.dialogueFocusActive
        );
        this.renderSceneFrame();

        this.hudThrottle += dt;
        if (this.hudThrottle >= 0.032) {
          this.hudThrottle = 0;
          this.callbacks.onFrameHud({
            playerX: this.player.x,
            playerZ: this.player.z,
            playerYaw: this.player.yaw,
            companionX: this.companion.x,
            companionZ: this.companion.z,
            companionYaw: this.companion.yaw,
            cameraYaw: effectiveCamYaw,
            speed: this.player.speed,
            isRunning: this.player.locomotionState === 'run',
            bikeX: this.bicycle?.x,
            bikeZ: this.bicycle?.z,
            bikeYaw: this.bicycle?.yaw,
            isRidingBike: this.isRidingBike,
            dayClock: clockSnap,
            missionMarkers: this.missionLoop.getMapMarkers(),
          });
        }
      }
    }

    this.scheduleNextTick();
  };

  public dispose(keepThermalGuard = false): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    this.unsubscribePlanner?.();
    this.unsubscribePlanner = null;
    this.unsubscribeCalendar?.();
    this.unsubscribeCalendar = null;
    if (document.pointerLockElement === this.renderer?.domElement) {
      try {
        document.exitPointerLock?.();
      } catch {
        // Ignore if document is no longer eligible for pointer lock
      }
    }
    this.resourceTracker.disposeAll();
    if (!keepThermalGuard) {
      this.thermalGuard.dispose();
      this.audio.dispose();
    }
    this.atmosphericSky = null;
    this.vistaRing = null;
    this.vegetation = null;
    this.urbanEnhancements = null;
    this.dayCycle = null;
    this.trafficSystem = null;
    this.residentsSystem = null;
    this.pedestrianSystem = null;
    this.worldColliders = null;
    this.doorTargets = [];
    this.activeNearDoor = null;
    this.activeNearPedestrianId = null;
    this.nearPedestrianName = null;
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.domElement.remove();
    }
  }
}
