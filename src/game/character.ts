import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import {
  attachMissionaryBackpack,
  attachMissionaryShirtAndTie,
  MissionaryBackpackRig,
  MissionaryShirtAndTieRig,
} from './accessories';
import { CyclingTargetsWorld } from './bicycle';
import { ResourceTracker } from './core/ResourceTracker';
import {
  applyCyclingPose,
  applySeatedPose,
  collectCyclingBoneRig,
  CyclingBoneRig,
} from './cyclingPose';
import { FootIKSolver, FootSide } from './footIK';
import { applySkinSssAndAoShader } from './materials/characterShaders';
import {
  createContactShadowMaterial,
  getCachedContactShadowMaterial,
  getSharedUniformPbrPack,
} from './materials/pbrCache';
import { MentalPrayerAura } from './mentalPrayerAura';
import {
  bakeCompanionEyeTexture,
  bakeCompanionGarmentPbr,
  bakeCompanionHairPbr,
  bakeCompanionShirtPbr,
  bakeCompanionSkinPbr,
  bakePlayerPbrAtlases,
  MissionaryUniformOptions,
} from './textures';
import { LocomotionState, WorldColliders } from './types';

// Measured directly from Hips root-motion displacement in anim_walk.glb & anim_run.glb
const WALK_NATIVE_SPEED = 1.675; // m/s (4 steps / 1.9167s)
const RUN_NATIVE_SPEED = 5.791; // m/s (2 steps / 0.5833s)

// Module-scoped scratch objects (zero per-frame allocations)
const _upAxis = new THREE.Vector3(0, 1, 0);
const _headWorldPos = new THREE.Vector3();
const _toLookTarget = new THREE.Vector3();
const _actorFwd = new THREE.Vector3();
const _actorRight = new THREE.Vector3();
const _deltaQuat = new THREE.Quaternion();
const _lookEuler = new THREE.Euler();

function smoothPlateau(u: number, ramp = 0.28): number {
  const c = THREE.MathUtils.clamp(u, 0, 1);
  if (c < ramp) return THREE.MathUtils.smoothstep(c / ramp, 0, 1);
  if (c > 1 - ramp) return THREE.MathUtils.smoothstep((1 - c) / ramp, 0, 1);
  return 1;
}

export interface LoadedMissionaryAssets {
  playerScene: THREE.Group;
  companionScene: THREE.Group;
  clips: {
    idle: THREE.AnimationClip;
    idleCalm: THREE.AnimationClip;
    idleShift: THREE.AnimationClip;
    idleVar: THREE.AnimationClip;
    walk: THREE.AnimationClip;
    run: THREE.AnimationClip;
  };
}

function loadGLTF(loader: GLTFLoader, url: string): Promise<any> {
  return new Promise((resolve, reject) => {
    loader.load(url, resolve, undefined, reject);
  });
}

function stripHorizontalRootMotion(clip: THREE.AnimationClip): THREE.AnimationClip {
  const cloned = clip.clone();
  for (const track of cloned.tracks) {
    if (track.name.endsWith('Hips.position')) {
      const vals = track.values;
      for (let i = 0; i < vals.length; i += 3) {
        vals[i] = 0;
        vals[i + 2] = 0;
      }
    }
  }
  cloned.optimize();
  return cloned;
}

export async function loadMissionaryAssets(
  onProgress?: (pct: number) => void
): Promise<LoadedMissionaryAssets> {
  const loader = new GLTFLoader();
  let completed = 0;
  const total = 8;
  const track = <T>(p: Promise<T>): Promise<T> =>
    p.then((res) => {
      completed += 1;
      onProgress?.(Math.round((completed / total) * 100));
      return res;
    });

  const [
    playerGltf,
    companionGltf,
    idleGltf,
    idleCalmGltf,
    idleShiftGltf,
    idleVarGltf,
    walkGltf,
    runGltf,
  ] = await Promise.all([
    track(loadGLTF(loader, '/models/missionary_base.glb')),
    track(loadGLTF(loader, '/models/missionary_companion.glb')),
    track(loadGLTF(loader, '/models/anim_idle.glb')),
    track(loadGLTF(loader, '/models/anim_idle_calm.glb')),
    track(loadGLTF(loader, '/models/anim_idle_shift.glb')),
    track(loadGLTF(loader, '/models/anim_idle_var.glb')),
    track(loadGLTF(loader, '/models/anim_walk.glb')),
    track(loadGLTF(loader, '/models/anim_run.glb')),
  ]);

  return {
    playerScene: playerGltf.scene,
    companionScene: companionGltf.scene,
    clips: {
      idle: stripHorizontalRootMotion(idleGltf.animations[0]),
      idleCalm: stripHorizontalRootMotion(idleCalmGltf.animations[0]),
      idleShift: stripHorizontalRootMotion(idleShiftGltf.animations[0]),
      idleVar: stripHorizontalRootMotion(idleVarGltf.animations[0]),
      walk: stripHorizontalRootMotion(walkGltf.animations[0]),
      run: stripHorizontalRootMotion(runGltf.animations[0]),
    },
  };
}

interface PlayerEyelidsRig {
  leftCap: THREE.Mesh;
  rightCap: THREE.Mesh;
  setBlink: (blink01: number) => void;
  setForceHidden: (hidden: boolean) => void;
  dispose: () => void;
}

function sampleCanvasSkinHex(canvasSource: CanvasImageSource | undefined): number {
  if (!canvasSource || typeof document === 'undefined') return 0xc89578;
  try {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return 0xc89578;
    ctx.drawImage(canvasSource, 0, 0, 512, 512);
    const px = ctx.getImageData(92, 102, 1, 1).data;
    return ((px[0] << 16) | (px[1] << 8) | px[2]) >>> 0;
  } catch {
    return 0xc89578;
  }
}

function attachPlayerEyelids(
  headBone: THREE.Object3D,
  skinColorHex: number
): PlayerEyelidsRig {
  // Upper-eyelid hemisphere cap sized to wrap cleanly over LeftEye/RightEye corneas (Z ~ 0.089..0.109)
  const capGeo = new THREE.SphereGeometry(
    0.0191,
    14,
    10,
    0,
    Math.PI * 2,
    0,
    Math.PI * 0.56
  );
  const lidMat = new THREE.MeshPhysicalMaterial({
    color: skinColorHex,
    roughness: 0.58,
    metalness: 0.0,
    sheen: 0.35,
    sheenRoughness: 0.70,
    sheenColor: new THREE.Color(0xffaa88),
  });
  applySkinSssAndAoShader(lidMat, { isPlayerAtlas: false });

  const leftCap = new THREE.Mesh(capGeo, lidMat);
  leftCap.position.set(0.0304, 0.0873, 0.0830);
  leftCap.scale.set(1.06, 0.96, 1.0);
  leftCap.visible = false;
  headBone.add(leftCap);

  const rightCap = new THREE.Mesh(capGeo, lidMat);
  rightCap.position.set(-0.0299, 0.0872, 0.0830);
  rightCap.scale.set(1.06, 0.96, 1.0);
  rightCap.visible = false;
  headBone.add(rightCap);

  let forceHidden = false;
  let lastBlink = 0;

  return {
    leftCap,
    rightCap,
    setBlink: (blink01: number) => {
      lastBlink = THREE.MathUtils.clamp(blink01, 0, 1);
      const show = !forceHidden && lastBlink > 0.03;
      leftCap.visible = show;
      rightCap.visible = show;
      if (show) {
        // Rotates cleanly down across upper cornea hemisphere without poking brow
        const rx = THREE.MathUtils.lerp(-0.82, 0.34, lastBlink);
        leftCap.rotation.x = rx;
        rightCap.rotation.x = rx;
      }
    },
    setForceHidden: (hidden: boolean) => {
      forceHidden = hidden;
      const show = !forceHidden && lastBlink > 0.03;
      leftCap.visible = show;
      rightCap.visible = show;
    },
    dispose: () => {
      capGeo.dispose();
      lidMat.dispose();
    },
  };
}

/**
 * Partitions a single-mesh player SkinnedMesh geometry into two material draw groups:
 * group 0 = torso/arms/hands/trousers/shoes (visible in 1st & 3rd person)
 * group 1 = head/hair/eyes/jaw (hidden in 1st person so camera sits cleanly at eye height)
 */
function splitPlayerHeadDrawGroup(skMesh: THREE.SkinnedMesh): boolean {
  const skeleton = skMesh.skeleton;
  const srcGeo = skMesh.geometry;
  if (!skeleton || !srcGeo) return false;

  const headBoneSet = new Set<number>();
  skeleton.bones.forEach((b, idx) => {
    if (b.name === 'Head' || b.name === 'LeftEye' || b.name === 'RightEye') {
      headBoneSet.add(idx);
    }
  });
  if (headBoneSet.size === 0) return false;

  const skinIndex = srcGeo.getAttribute('skinIndex') as THREE.BufferAttribute | undefined;
  const skinWeight = srcGeo.getAttribute('skinWeight') as THREE.BufferAttribute | undefined;
  const indexAttr = srcGeo.getIndex();
  if (!skinIndex || !skinWeight || !indexAttr) return false;

  const geo = srcGeo.clone();
  const bodyIndices: number[] = [];
  const headIndices: number[] = [];

  const isHeadVertex = (v: number): boolean => {
    let hw = 0;
    for (let k = 0; k < 4; k++) {
      const bi = skinIndex.getComponent(v, k);
      if (headBoneSet.has(bi)) {
        hw += skinWeight.getComponent(v, k);
      }
    }
    return hw > 0.35;
  };

  for (let i = 0; i < indexAttr.count; i += 3) {
    const a = indexAttr.getX(i);
    const b = indexAttr.getX(i + 1);
    const c = indexAttr.getX(i + 2);
    if (isHeadVertex(a) || isHeadVertex(b) || isHeadVertex(c)) {
      headIndices.push(a, b, c);
    } else {
      bodyIndices.push(a, b, c);
    }
  }

  if (headIndices.length === 0) {
    geo.dispose();
    return false;
  }

  const merged = new Uint32Array(bodyIndices.length + headIndices.length);
  merged.set(bodyIndices, 0);
  merged.set(headIndices, bodyIndices.length);
  geo.setIndex(new THREE.BufferAttribute(merged, 1));
  geo.clearGroups();
  geo.addGroup(0, bodyIndices.length, 0);
  geo.addGroup(bodyIndices.length, headIndices.length, 1);

  skMesh.geometry = geo;
  return true;
}

export interface MissionaryActorConfig extends MissionaryUniformOptions {
  variant: 'player' | 'companion';
  initialX: number;
  initialZ: number;
  initialYaw: number;
  useIdleVariation?: boolean;
  mobileLite?: boolean;
  onFootstep?: (isRunning: boolean, foot: FootSide, worldX: number, worldZ: number) => void;
}

export class MissionaryActor {
  public readonly root: THREE.Group;
  public readonly model: THREE.Object3D;
  public readonly mixer: THREE.AnimationMixer;
  public readonly contactShadow: THREE.Mesh;
  public readonly leftFootShadow: THREE.Mesh;
  public readonly rightFootShadow: THREE.Mesh;
  private readonly leftFootShadowMat: THREE.ShaderMaterial;
  private readonly rightFootShadowMat: THREE.ShaderMaterial;

  public x: number;
  public y: number;
  public z: number;
  public vx = 0;
  public vz = 0;
  public vy = 0;
  public yaw: number;
  public speed = 0;
  public isGrounded = true;
  public locomotionState: LocomotionState = 'idle';
  public isRidingBike = false;
  public isSeated = false;
  public cyclingTargets: CyclingTargetsWorld | null = null;
  private seatHeight = 0.46;
  private jumpCooldown = 0;

  private prevYaw: number;
  private prevSpeed = 0;
  private smoothedAccel = 0;
  private smoothedYawRate = 0;
  private leanAngle = 0;
  private torsoForwardPitch = 0;
  private torsoLeadYaw = 0;
  private currentGaitPhase = 0;
  private readonly actorVariant: 'player' | 'companion';
  private idleHeadYaw = 0;
  private idleHeadPitch = 0;

  // Subtle procedural head-only idle look cadence (asynchronous between Elder 1 & Elder 2)
  private idleHeadScanTimer: number;
  private idleHeadScanActive = false;
  private idleHeadScanElapsed = 0;
  private idleHeadScanDuration = 2.8;
  private idleHeadScanTargetYaw = 0;
  private idleHeadScanTargetPitch = 0;
  private idleHeadScanSign = 1;

  private lookYaw = 0;
  private lookPitch = 0;
  private firstPersonActive = false;
  private footIK = new FootIKSolver();

  // Automatic blinking state (independent async cadence per missionary)
  private blinkTimer: number;
  private blinkActive = false;
  private blinkProgress = 0;
  private playerEyelids: PlayerEyelidsRig | null = null;
  private playerHeadMat: THREE.MeshPhysicalMaterial | THREE.MeshLambertMaterial | null = null;
  private headBone: THREE.Object3D | null = null;
  private companionMorphMeshes: Array<{ mesh: THREE.Mesh; eyesClosedIdx: number }> = [];

  private leftEyeBone: THREE.Object3D | null = null;
  private rightEyeBone: THREE.Object3D | null = null;
  private shirtAndTieRig: MissionaryShirtAndTieRig | null = null;
  private backpackRig: MissionaryBackpackRig | null = null;
  private prayerAura: MentalPrayerAura | null = null;

  private onFootstep?: (isRunning: boolean, foot: FootSide, worldX: number, worldZ: number) => void;
  private idleActions: THREE.AnimationAction[] = [];
  private activeIdleIdx = 0;
  private idleCycleTimer = 5.0;
  private idleCrossfadeTimer = 0;
  private walkAction!: THREE.AnimationAction;
  private runAction!: THREE.AnimationAction;
  private weights: Record<LocomotionState, number> = { idle: 1, walk: 0, run: 0 };
  private cyclingRig: CyclingBoneRig;
  private hipsRestPos: THREE.Vector3;
  private disposables: Array<() => void> = [];

  constructor(
    assets: LoadedMissionaryAssets,
    config: MissionaryActorConfig,
    contactShadowTex: THREE.Texture,
    maxAnisotropy: number,
    resourceTracker?: ResourceTracker
  ) {
    void contactShadowTex;
    this.actorVariant = config.variant;
    this.x = config.initialX;
    this.y = 0;
    this.z = config.initialZ;
    this.yaw = config.initialYaw;
    this.prevYaw = config.initialYaw;
    this.onFootstep = config.onFootstep;
    this.blinkTimer = config.variant === 'player' ? 2.1 : 3.4;
    this.idleHeadScanTimer =
      config.variant === 'player' ? 3.8 + Math.random() * 2.2 : 5.4 + Math.random() * 2.8;
    this.activeIdleIdx = config.variant === 'player' ? 0 : config.useIdleVariation ? 1 : 2;
    this.idleCycleTimer =
      config.variant === 'player' ? 4.8 + Math.random() * 2.4 : 2.6 + Math.random() * 2.4;

    this.root = new THREE.Group();
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.y = this.yaw;

    const sourceScene =
      config.variant === 'player' ? assets.playerScene : assets.companionScene;
    this.model = SkeletonUtils.clone(sourceScene);

    let spine2Bone: THREE.Object3D | null = null;
    let headBone: THREE.Object3D | null = null;

    const mobileLite = Boolean(config.mobileLite);

    if (config.variant === 'player') {
      if (mobileLite) {
        let origDiffuseMap: THREE.Texture | null = null;
        this.model.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh && mesh.material && !origDiffuseMap) {
            const mat = (Array.isArray(mesh.material)
              ? mesh.material[0]
              : mesh.material) as THREE.MeshStandardMaterial;
            if (mat.map) origDiffuseMap = mat.map;
          }
        });

        const playerMat = new THREE.MeshLambertMaterial({
          map: origDiffuseMap,
          color: 0xffffff,
        });
        this.disposables.push(() => playerMat.dispose());

        const playerHeadMat = playerMat.clone();
        this.playerHeadMat = playerHeadMat;
        this.disposables.push(() => playerHeadMat.dispose());

        this.model.traverse((child) => {
          if (child.name === 'Spine2') spine2Bone = child;
          if (child.name === 'Head') {
            headBone = child;
            this.headBone = child;
          }
          if (child.name === 'LeftEye') this.leftEyeBone = child;
          if (child.name === 'RightEye') this.rightEyeBone = child;
          const mesh = child as THREE.Mesh;
          if (mesh.isMesh) {
            const skMesh = mesh as THREE.SkinnedMesh;
            if (skMesh.isSkinnedMesh && splitPlayerHeadDrawGroup(skMesh)) {
              this.disposables.push(() => skMesh.geometry.dispose());
              mesh.material = [playerMat, playerHeadMat];
            } else {
              mesh.material = playerMat;
            }
            mesh.castShadow = false;
            mesh.receiveShadow = false;
            mesh.frustumCulled = false;
          }
        });
      } else {
        // Single-atlas model (missionary_base.glb) -> multi-zone MeshPhysicalMaterial (PC)
        let origDiffuseImage: CanvasImageSource | null = null;
        let origNormalImage: CanvasImageSource | null = null;
        let fallbackNormal: THREE.Texture | null = null;

        this.model.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh && mesh.material) {
            const mat = (Array.isArray(mesh.material)
              ? mesh.material[0]
              : mesh.material) as THREE.MeshStandardMaterial;
            if (mat.map?.image) origDiffuseImage = mat.map.image as CanvasImageSource;
            if (mat.normalMap) {
              fallbackNormal = mat.normalMap;
              if (mat.normalMap.image) {
                origNormalImage = mat.normalMap.image as CanvasImageSource;
              }
            }
          }
        });

        const charAtlasSize = maxAnisotropy <= 2 ? 512 : 1024;
        const atlasSet = origDiffuseImage
          ? bakePlayerPbrAtlases(origDiffuseImage, origNormalImage, maxAnisotropy, charAtlasSize)
          : null;
        if (atlasSet) this.disposables.push(() => atlasSet.dispose());

        const playerMat = new THREE.MeshPhysicalMaterial({
          map: atlasSet?.map ?? null,
          normalMap: atlasSet?.normalMap ?? fallbackNormal,
          normalScale: new THREE.Vector2(0.75, 0.75),
          roughness: atlasSet ? 1.0 : 0.88,
          roughnessMap: atlasSet?.roughnessMap ?? null,
          metalness: 0.02,
          clearcoat: atlasSet ? 1.0 : 0.0,
          clearcoatRoughness: 0.07,
          clearcoatMap: atlasSet?.clearcoatMap ?? null,
          sheen: 0.35,
          sheenRoughness: 0.70,
          sheenColor: new THREE.Color(0xe6eaf2),
          sheenColorMap: atlasSet?.sheenColorMap ?? null,
          envMapIntensity: 0.46,
        });
        applySkinSssAndAoShader(playerMat, { isPlayerAtlas: true });
        this.disposables.push(() => playerMat.dispose());

        const playerHeadMat = playerMat.clone();
        applySkinSssAndAoShader(playerHeadMat, { isPlayerAtlas: true });
        this.playerHeadMat = playerHeadMat;
        this.disposables.push(() => playerHeadMat.dispose());

        this.model.traverse((child) => {
          if (child.name === 'Spine2') spine2Bone = child;
          if (child.name === 'Head') {
            headBone = child;
            this.headBone = child;
          }
          if (child.name === 'LeftEye') this.leftEyeBone = child;
          if (child.name === 'RightEye') this.rightEyeBone = child;
          const mesh = child as THREE.Mesh;
          if (mesh.isMesh) {
            const skMesh = mesh as THREE.SkinnedMesh;
            if (skMesh.isSkinnedMesh && splitPlayerHeadDrawGroup(skMesh)) {
              this.disposables.push(() => skMesh.geometry.dispose());
              mesh.material = [playerMat, playerHeadMat];
            } else {
              mesh.material = playerMat;
            }
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            mesh.frustumCulled = false;
          }
        });

        if (headBone) {
          const lidHex = sampleCanvasSkinHex(atlasSet?.map.image as CanvasImageSource | undefined);
          this.playerEyelids = attachPlayerEyelids(headBone, lidHex);
          this.disposables.push(() => this.playerEyelids?.dispose());
        }
      }
    } else if (mobileLite) {
      // Mobile Lite modular companion: lightweight MeshLambertMaterial with original GLB albedo
      this.model.traverse((child) => {
        if (child.name === 'Spine2') spine2Bone = child;
        if (child.name === 'Head') headBone = child;
        if (child.name === 'LeftEye') this.leftEyeBone = child;
        if (child.name === 'RightEye') this.rightEyeBone = child;

        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;

        const eyesClosedIdx = mesh.morphTargetDictionary?.['eyesClosed'];
        if (typeof eyesClosedIdx === 'number' && mesh.morphTargetInfluences) {
          this.companionMorphMeshes.push({ mesh, eyesClosedIdx });
        }

        const origMat = (Array.isArray(mesh.material)
          ? mesh.material[0]
          : mesh.material) as THREE.MeshStandardMaterial;

        const mName = mesh.name;
        const tintColor =
          mName === 'Wolf3D_Outfit_Top'
            ? 0xf4f6f9
            : mName === 'Wolf3D_Outfit_Bottom'
              ? 0x262d3a
              : origMat.color
                ? origMat.color.clone()
                : 0xffffff;
        const newMat = new THREE.MeshLambertMaterial({
          map: origMat.map ?? null,
          color: tintColor,
        });
        this.disposables.push(() => newMat.dispose());
        mesh.material = newMat;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.frustumCulled = false;
      });
    } else {
      // Multi-part modular human model (missionary_companion.glb) -> dedicated PBR materials per part (PC)
      const uniformPbr = getSharedUniformPbrPack(resourceTracker, maxAnisotropy);
      if (!resourceTracker) {
        this.disposables.push(
          () => uniformPbr.twillRoughness.dispose(),
          () => uniformPbr.leatherRoughness.dispose()
        );
      }

      this.model.traverse((child) => {
        if (child.name === 'Spine2') spine2Bone = child;
        if (child.name === 'Head') headBone = child;
        if (child.name === 'LeftEye') this.leftEyeBone = child;
        if (child.name === 'RightEye') this.rightEyeBone = child;

        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;

        // Collect morph target indices for automatic eyelid blinking
        const eyesClosedIdx = mesh.morphTargetDictionary?.['eyesClosed'];
        if (typeof eyesClosedIdx === 'number' && mesh.morphTargetInfluences) {
          this.companionMorphMeshes.push({ mesh, eyesClosedIdx });
        }

        const origMat = (Array.isArray(mesh.material)
          ? mesh.material[0]
          : mesh.material) as THREE.MeshStandardMaterial;
        const mName = mesh.name;
        const origImg = origMat.map?.image as CanvasImageSource | undefined;
        const origNormImg = origMat.normalMap?.image as CanvasImageSource | undefined;

        let newMat: THREE.Material;

        if (mName === 'Wolf3D_Head' || mName === 'Wolf3D_Body') {
          const skinMaps = origImg
            ? bakeCompanionSkinPbr(
                origImg,
                origNormImg ?? null,
                maxAnisotropy,
                mName === 'Wolf3D_Head'
              )
            : null;
          if (skinMaps) this.disposables.push(() => skinMaps.dispose());
          const skinMat = new THREE.MeshPhysicalMaterial({
            map: skinMaps?.map ?? origMat.map ?? null,
            normalMap: skinMaps?.normalMap ?? origMat.normalMap ?? null,
            normalScale: new THREE.Vector2(0.75, 0.75),
            roughness: skinMaps?.roughnessMap ? 1.0 : 0.58,
            roughnessMap: skinMaps?.roughnessMap ?? null,
            metalness: 0.01,
            sheen: 0.35,
            sheenRoughness: 0.70,
            sheenColor: new THREE.Color(0xffaa88),
            envMapIntensity: 0.66,
          });
          applySkinSssAndAoShader(skinMat, { isPlayerAtlas: false });
          newMat = skinMat;
        } else if (mName === 'EyeLeft' || mName === 'EyeRight') {
          const eyeTex = origImg ? bakeCompanionEyeTexture(origImg, maxAnisotropy) : origMat.map;
          if (origImg && eyeTex) this.disposables.push(() => eyeTex.dispose());
          newMat = new THREE.MeshPhysicalMaterial({
            map: eyeTex ?? null,
            roughness: 0.04,
            metalness: 0.02,
            clearcoat: 1.0,
            clearcoatRoughness: 0.04,
            envMapIntensity: 1.45,
          });
        } else if (mName === 'Wolf3D_Outfit_Top') {
          const shirtMaps = origImg
            ? bakeCompanionShirtPbr(origImg, maxAnisotropy, maxAnisotropy <= 2 ? 512 : 1024)
            : null;
          if (shirtMaps) this.disposables.push(() => shirtMaps.dispose());
          newMat = new THREE.MeshPhysicalMaterial({
            map: shirtMaps?.map ?? origMat.map ?? null,
            normalMap: shirtMaps?.normalMap ?? null,
            normalScale: new THREE.Vector2(0.55, 0.55),
            roughness: 0.88,
            metalness: 0.0,
            sheen: 0.25,
            sheenRoughness: 0.75,
            sheenColor: new THREE.Color(0xdde3ec),
            envMapIntensity: 0.44,
          });
        } else if (mName === 'Wolf3D_Outfit_Bottom') {
          const slacksMaps = origImg
            ? bakeCompanionGarmentPbr(origImg, 'darkSlacks', maxAnisotropy)
            : null;
          if (slacksMaps) this.disposables.push(() => slacksMaps.dispose());
          newMat = new THREE.MeshPhysicalMaterial({
            map: slacksMaps?.map ?? origMat.map ?? null,
            normalMap: slacksMaps?.normalMap ?? origMat.normalMap ?? null,
            normalScale: new THREE.Vector2(0.5, 0.5),
            roughness: 1.0,
            roughnessMap: uniformPbr.twillRoughness,
            metalness: 0.0,
            sheen: 0.25,
            sheenRoughness: 0.80,
            sheenColor: new THREE.Color(0x525d73),
            envMapIntensity: 0.45,
          });
        } else if (mName === 'Wolf3D_Outfit_Footwear') {
          const shoeMaps = origImg
            ? bakeCompanionGarmentPbr(origImg, 'dressShoes', maxAnisotropy)
            : null;
          if (shoeMaps) this.disposables.push(() => shoeMaps.dispose());
          newMat = new THREE.MeshPhysicalMaterial({
            map: shoeMaps?.map ?? origMat.map ?? null,
            normalMap: shoeMaps?.normalMap ?? origMat.normalMap ?? null,
            normalScale: new THREE.Vector2(0.55, 0.55),
            roughness: 1.0,
            roughnessMap: uniformPbr.leatherRoughness,
            metalness: 0.08,
            clearcoat: 0.22,
            clearcoatRoughness: 0.36,
            envMapIntensity: 0.72,
          });
        } else if (mName === 'Wolf3D_Hair') {
          const hairMaps = origImg
            ? bakeCompanionHairPbr(origImg, 'chestnutHair', maxAnisotropy)
            : null;
          if (hairMaps) this.disposables.push(() => hairMaps.dispose());
          newMat = new THREE.MeshPhysicalMaterial({
            map: hairMaps?.map ?? origMat.map ?? null,
            normalMap: hairMaps?.normalMap ?? origMat.normalMap ?? null,
            normalScale: new THREE.Vector2(0.75, 0.75),
            roughness: hairMaps?.roughnessMap ? 1.0 : 0.56,
            roughnessMap: hairMaps?.roughnessMap ?? null,
            metalness: 0.04,
            sheen: 0.42,
            sheenRoughness: 0.52,
            sheenColor: new THREE.Color(0x9b7a60),
            envMapIntensity: 0.68,
          });
        } else {
          newMat = new THREE.MeshStandardMaterial({
            map: origMat.map ?? null,
            roughness: 0.34,
            metalness: 0.0,
          });
        }

        this.disposables.push(() => newMat.dispose());
        mesh.material = newMat;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
      });
    }

    // Attach 3D Uniform Details (Collar, Placket + 3D Buttons, Left Pocket, 3D Nametag, 3D Tie)
    // + 3D Dual-Strap Black Canvas Backpack onto Spine2
    if (spine2Bone) {
      this.shirtAndTieRig = attachMissionaryShirtAndTie(
        spine2Bone,
        config,
        maxAnisotropy,
        resourceTracker
      );
      this.disposables.push(() => this.shirtAndTieRig?.dispose());

      this.backpackRig = attachMissionaryBackpack(spine2Bone, maxAnisotropy, resourceTracker);
      this.disposables.push(() => this.backpackRig?.dispose());
    }

    this.root.add(this.model);

    if (config.variant === 'player') {
      this.prayerAura = new MentalPrayerAura();
      this.root.add(this.prayerAura.group);
      this.disposables.push(() => this.prayerAura?.dispose());
    }

    // Grounded Multiplicative Contact Shadows: broad torso shadow + dynamic per-foot patches
    const makeShadowQuad = (key: string, w: number, h: number): THREE.BufferGeometry => {
      if (resourceTracker) {
        return resourceTracker.getOrCreateGeometry(key, () => {
          const g = new THREE.PlaneGeometry(w, h);
          g.rotateX(-Math.PI / 2);
          return g;
        });
      }
      const g = new THREE.PlaneGeometry(w, h);
      g.rotateX(-Math.PI / 2);
      this.disposables.push(() => g.dispose());
      return g;
    };

    const bodyShadowGeo = makeShadowQuad('shadow:geo:actor-body', 1.02, 1.02);
    const bodyShadowMat = getCachedContactShadowMaterial(
      resourceTracker,
      'shadow:actor-body',
      0.50,
      0x1d232e
    );
    if (!resourceTracker) {
      this.disposables.push(() => bodyShadowMat.dispose());
    }
    this.contactShadow = new THREE.Mesh(bodyShadowGeo, bodyShadowMat);
    this.contactShadow.position.y = 0.012;
    this.root.add(this.contactShadow);

    const footShadowGeo = makeShadowQuad('shadow:geo:actor-foot', 0.30, 0.38);
    this.leftFootShadowMat = createContactShadowMaterial(0.46, 0x1a202b);
    this.rightFootShadowMat = createContactShadowMaterial(0.46, 0x1a202b);
    this.disposables.push(
      () => this.leftFootShadowMat.dispose(),
      () => this.rightFootShadowMat.dispose()
    );

    this.leftFootShadow = new THREE.Mesh(footShadowGeo, this.leftFootShadowMat);
    this.leftFootShadow.position.set(0.11, 0.013, 0);
    this.leftFootShadow.visible = false;
    this.root.add(this.leftFootShadow);

    this.rightFootShadow = new THREE.Mesh(footShadowGeo, this.rightFootShadowMat);
    this.rightFootShadow.position.set(-0.11, 0.013, 0);
    this.rightFootShadow.visible = false;
    this.root.add(this.rightFootShadow);

    // Setup AnimationMixer & 4 GLB idle clips + walk/run actions
    this.mixer = new THREE.AnimationMixer(this.model);
    const idleClips = [
      assets.clips.idle,
      assets.clips.idleCalm,
      assets.clips.idleShift,
      assets.clips.idleVar,
    ];
    this.idleActions = idleClips.map((clip, idx) => {
      const action = this.mixer.clipAction(clip);
      if (idx === this.activeIdleIdx) {
        if (config.variant === 'companion') {
          action.time = 1.65;
        }
        action.play();
        action.setEffectiveWeight(1);
      } else {
        action.play();
        action.setEffectiveWeight(0);
      }
      return action;
    });

    this.walkAction = this.mixer.clipAction(assets.clips.walk);
    this.runAction = this.mixer.clipAction(assets.clips.run);
    this.walkAction.play();
    this.runAction.play();
    this.walkAction.setEffectiveWeight(0);
    this.runAction.setEffectiveWeight(0);

    this.cyclingRig = collectCyclingBoneRig(this.model);
    this.hipsRestPos = this.cyclingRig.hips
      ? this.cyclingRig.hips.position.clone()
      : new THREE.Vector3(0, 1.0192, 0.01);
  }

  private updateAutomaticBlinking(dt: number): void {
    let blinkVal = 0;

    if (!this.blinkActive) {
      this.blinkTimer -= dt;
      if (this.blinkTimer <= 0) {
        this.blinkActive = true;
        this.blinkProgress = 0;
      }
    }

    if (this.blinkActive) {
      const totalBlinkDur = 0.17;
      this.blinkProgress += dt / totalBlinkDur;
      if (this.blinkProgress >= 1) {
        this.blinkActive = false;
        this.blinkProgress = 0;
        this.blinkTimer = 2.5 + Math.random() * 3.0;
        blinkVal = 0;
      } else {
        // Fast crisp eyelid closure (0..0.38) followed by natural smooth opening (0.38..1.0)
        const p = this.blinkProgress;
        blinkVal = p < 0.38 ? Math.sin((p / 0.38) * (Math.PI * 0.5)) : Math.cos(((p - 0.38) / 0.62) * (Math.PI * 0.5));
      }
    }

    if (this.playerEyelids) {
      this.playerEyelids.setBlink(blinkVal);
    }
    for (let i = 0; i < this.companionMorphMeshes.length; i++) {
      const entry = this.companionMorphMeshes[i];
      if (entry.mesh.morphTargetInfluences) {
        entry.mesh.morphTargetInfluences[entry.eyesClosedIdx] = blinkVal;
      }
    }
  }

  private applyHeadLookAt(
    dt: number,
    lookTarget: THREE.Vector3 | undefined,
    idleWeight: number,
    turnIntentYaw?: number
  ): void {
    const { neck, head } = this.cyclingRig;
    if (!neck && !head) return;

    let targetYaw = 0;
    let targetPitch = 0;

    if (lookTarget && head) {
      head.getWorldPosition(_headWorldPos);
      _toLookTarget.subVectors(lookTarget, _headWorldPos);
      const horizDist = Math.hypot(_toLookTarget.x, _toLookTarget.z);
      if (horizDist > 0.45 && horizDist < 28) {
        _actorFwd.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
        _actorRight.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
        const fwdDot = (_toLookTarget.x * _actorFwd.x + _toLookTarget.z * _actorFwd.z) / horizDist;
        const rightDot = (_toLookTarget.x * _actorRight.x + _toLookTarget.z * _actorRight.z) / horizDist;

        // Only look naturally toward targets generally ahead (-115 deg .. +115 deg)
        if (fwdDot > -0.35) {
          const rawYaw = Math.atan2(rightDot, Math.max(0.15, fwdDot));
          const rawPitch = Math.atan2(-_toLookTarget.y, horizDist);
          const maxYaw = THREE.MathUtils.lerp(0.38, 0.68, idleWeight);
          targetYaw = THREE.MathUtils.clamp(rawYaw, -maxYaw, maxYaw);
          targetPitch = THREE.MathUtils.clamp(rawPitch, -0.26, 0.24);
        }
      }
    }

    // Add subtle head-first anticipation toward movement steering intent when changing direction
    let turnDiff = 0;
    if (turnIntentYaw !== undefined) {
      turnDiff = ((turnIntentYaw - this.yaw + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (turnDiff < -Math.PI) turnDiff += Math.PI * 2;
      targetYaw = THREE.MathUtils.clamp(targetYaw + turnDiff * 0.35, -0.72, 0.72);
    }

    // Layered turning: 1) Eyes & Head turn fastest (lambda 13), 2) Shoulders/Torso follow (lambda 6.8), 3) Hips/Steps catch up
    this.lookYaw = THREE.MathUtils.damp(this.lookYaw, targetYaw, 13.0, dt);
    this.lookPitch = THREE.MathUtils.damp(this.lookPitch, targetPitch, 12.5, dt);

    const torsoGoal = THREE.MathUtils.clamp(
      this.lookYaw * 0.38 + turnDiff * 0.28,
      -0.30,
      0.30
    );
    this.torsoLeadYaw = THREE.MathUtils.damp(this.torsoLeadYaw, torsoGoal, 6.8, dt);

    const { spine1, spine2 } = this.cyclingRig;
    if (Math.abs(this.torsoLeadYaw) > 0.002) {
      if (spine1) spine1.rotation.y += this.torsoLeadYaw * 0.44;
      if (spine2) spine2.rotation.y += this.torsoLeadYaw * 0.56;
    }

    if (this.firstPersonActive) {
      if (this.leftEyeBone) this.leftEyeBone.rotation.set(0, 0, 0);
      if (this.rightEyeBone) this.rightEyeBone.rotation.set(0, 0, 0);
      return;
    }

    const totalHeadYaw = this.lookYaw + this.idleHeadYaw;
    const totalHeadPitch = this.lookPitch + this.idleHeadPitch;

    if (Math.abs(totalHeadYaw) < 0.002 && Math.abs(totalHeadPitch) < 0.002) {
      if (this.leftEyeBone) this.leftEyeBone.rotation.set(0, 0, 0);
      if (this.rightEyeBone) this.rightEyeBone.rotation.set(0, 0, 0);
      return;
    }

    const residualHeadYaw = totalHeadYaw - this.torsoLeadYaw * 0.68;
    if (neck) {
      _lookEuler.set(totalHeadPitch * 0.36, residualHeadYaw * 0.36 + this.idleHeadYaw * 0.08, 0, 'YXZ');
      _deltaQuat.setFromEuler(_lookEuler);
      neck.quaternion.multiply(_deltaQuat);
    }
    if (head) {
      _lookEuler.set(totalHeadPitch * 0.50, residualHeadYaw * 0.54 + this.idleHeadYaw * 0.14, 0, 'YXZ');
      _deltaQuat.setFromEuler(_lookEuler);
      head.quaternion.multiply(_deltaQuat);
    }
    // Living eye-lead ahead of head turn
    const eyeYaw = THREE.MathUtils.clamp(residualHeadYaw * 0.25, -0.15, 0.15);
    const eyePitch = THREE.MathUtils.clamp(totalHeadPitch * 0.24, -0.11, 0.11);
    if (this.leftEyeBone) this.leftEyeBone.rotation.set(eyePitch, eyeYaw, 0);
    if (this.rightEyeBone) this.rightEyeBone.rotation.set(eyePitch, eyeYaw, 0);
  }

  public setFirstPersonMode(active: boolean): void {
    if (this.firstPersonActive === active) return;
    this.firstPersonActive = active;
    if (this.playerHeadMat) {
      this.playerHeadMat.visible = !active;
    }
    this.playerEyelids?.setForceHidden(active);
    this.prayerAura?.setFirstPersonHidden(active);
  }

  public getEyeWorldPosition(out: THREE.Vector3): boolean {
    if (!this.headBone) return false;
    this.root.updateMatrixWorld(true);
    out.set(0, 0.09, 0.072);
    this.headBone.localToWorld(out);
    return true;
  }

  private updateProceduralIdleHeadOnly(
    dt: number,
    wantsProceduralIdle: boolean,
    partnerPos?: THREE.Vector3
  ): void {
    let targetHeadYaw = 0;
    let targetHeadPitch = 0;

    if (!wantsProceduralIdle) {
      this.idleHeadScanActive = false;
      this.idleHeadScanElapsed = 0;
      this.idleHeadScanTimer = Math.min(this.idleHeadScanTimer, 4.0 + Math.random() * 2.5);
    } else if (!this.idleHeadScanActive) {
      this.idleHeadScanTimer -= dt;
      if (this.idleHeadScanTimer <= 0) {
        this.idleHeadScanActive = true;
        this.idleHeadScanElapsed = 0;
        this.idleHeadScanDuration = 2.6 + Math.random() * 1.3;

        if (this.actorVariant === 'companion' && partnerPos && Math.random() < 0.55) {
          const dx = partnerPos.x - this.x;
          const dz = partnerPos.z - this.z;
          const dist = Math.hypot(dx, dz);
          if (dist > 0.25) {
            const fwdX = Math.sin(this.yaw);
            const fwdZ = Math.cos(this.yaw);
            const rightX = Math.cos(this.yaw);
            const rightZ = -Math.sin(this.yaw);
            const fDot = (dx * fwdX + dz * fwdZ) / dist;
            const rDot = (dx * rightX + dz * rightZ) / dist;
            this.idleHeadScanTargetYaw = THREE.MathUtils.clamp(
              Math.atan2(rDot, Math.max(0.18, fDot)),
              -0.55,
              0.55
            );
            this.idleHeadScanTargetPitch = -0.02;
          }
        } else {
          this.idleHeadScanSign = Math.random() < 0.72 ? -this.idleHeadScanSign : this.idleHeadScanSign;
          this.idleHeadScanTargetYaw = this.idleHeadScanSign * (0.24 + Math.random() * 0.22);
          this.idleHeadScanTargetPitch = -0.03 + Math.random() * 0.05;
        }
      }
    } else {
      this.idleHeadScanElapsed += dt;
      const u = this.idleHeadScanElapsed / this.idleHeadScanDuration;
      if (u >= 1) {
        this.idleHeadScanActive = false;
        this.idleHeadScanTimer =
          this.actorVariant === 'player'
            ? 4.2 + Math.random() * 3.0
            : 5.5 + Math.random() * 3.8;
      } else {
        const env = smoothPlateau(u, 0.30);
        targetHeadYaw = this.idleHeadScanTargetYaw * env;
        targetHeadPitch = this.idleHeadScanTargetPitch * env;
      }
    }

    const headLambda = wantsProceduralIdle ? 4.4 : 11.0;
    this.idleHeadYaw = THREE.MathUtils.damp(this.idleHeadYaw, targetHeadYaw, headLambda, dt);
    this.idleHeadPitch = THREE.MathUtils.damp(this.idleHeadPitch, targetHeadPitch, headLambda, dt);
  }

  public getGaitPhase(): number {
    return this.currentGaitPhase;
  }

  public triggerJump(velocity = 5.1): boolean {
    if (!this.isGrounded || this.isSeated || this.isRidingBike || this.jumpCooldown > 0) {
      return false;
    }
    this.vy = velocity;
    this.isGrounded = false;
    this.jumpCooldown = 0.45;
    return true;
  }

  public exitBikePose(): void {
    this.isRidingBike = false;
    this.cyclingTargets = null;
    this.contactShadow.visible = true;
    this.leftFootShadow.visible = false;
    this.rightFootShadow.visible = false;
    this.model.rotation.z = 0;
    this.leanAngle = 0;
    this.footIK.reset();
    if (this.cyclingRig.hips) {
      this.cyclingRig.hips.position.copy(this.hipsRestPos);
    }
    this.root.quaternion.setFromAxisAngle(_upAxis, this.yaw);
    this.weights = { idle: 1, walk: 0, run: 0 };
    this.idleCrossfadeTimer = 0;
    for (let i = 0; i < this.idleActions.length; i++) {
      this.idleActions[i].setEffectiveWeight(i === this.activeIdleIdx ? 1 : 0);
    }
    this.walkAction.setEffectiveWeight(0);
    this.runAction.setEffectiveWeight(0);
    this.mixer.update(0);
  }

  public setSeatedMode(active: boolean, seatHeight = 0.46): void {
    this.isSeated = active;
    this.seatHeight = seatHeight;
    if (!active) {
      this.contactShadow.visible = true;
      this.footIK.reset();
      if (this.cyclingRig.hips) {
        this.cyclingRig.hips.position.copy(this.hipsRestPos);
      }
      this.model.rotation.z = 0;
      this.weights = { idle: 1, walk: 0, run: 0 };
      for (let i = 0; i < this.idleActions.length; i++) {
        this.idleActions[i].setEffectiveWeight(i === this.activeIdleIdx ? 1 : 0);
      }
      this.walkAction.setEffectiveWeight(0);
      this.runAction.setEffectiveWeight(0);
      this.mixer.update(0);
    } else {
      this.isRidingBike = false;
      this.cyclingTargets = null;
      this.leftFootShadow.visible = false;
      this.rightFootShadow.visible = false;
      this.contactShadow.visible = true;
      this.contactShadow.position.y = 0.012;
      this.model.rotation.z = 0;
    }
  }

  private currentRunningStep = false;
  private readonly handleFootIKStrike = (foot: 'left' | 'right', wx: number, wz: number): void => {
    this.onFootstep?.(this.currentRunningStep, foot, wx, wz);
  };

  public updateAnimation(
    dt: number,
    horizontalSpeed: number,
    isSprinting: boolean,
    elapsed = 0,
    lookTarget?: THREE.Vector3,
    world?: WorldColliders,
    turnIntentYaw?: number,
    suppressIdleGestures = false,
    partnerPos?: THREE.Vector3
  ): void {
    this.speed = horizontalSpeed;
    this.jumpCooldown = Math.max(0, this.jumpCooldown - dt);

    // Update automatic eyelid blinking on every frame (both on foot and on bicycle)
    this.updateAutomaticBlinking(dt);

    // Compute smooth linear acceleration & turn rate for secondary physics (tie + backpack + lean)
    const rawAccel = dt > 0.0001 ? (horizontalSpeed - this.prevSpeed) / dt : 0;
    this.smoothedAccel = THREE.MathUtils.damp(
      this.smoothedAccel,
      THREE.MathUtils.clamp(rawAccel, -12, 12),
      10,
      dt
    );
    this.prevSpeed = horizontalSpeed;

    let dYaw = ((this.yaw - this.prevYaw + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (dYaw < -Math.PI) dYaw += Math.PI * 2;
    this.prevYaw = this.yaw;
    const rawYawRate = dt > 0.0001 ? THREE.MathUtils.clamp(dYaw / dt, -6, 6) : 0;
    this.smoothedYawRate = THREE.MathUtils.damp(this.smoothedYawRate, rawYawRate, 13.5, dt);
    const yawRate = this.smoothedYawRate;

    if (this.isRidingBike && this.cyclingTargets) {
      this.updateProceduralIdleHeadOnly(dt, false, partnerPos);
      this.locomotionState = isSprinting ? 'run' : horizontalSpeed > 0.25 ? 'walk' : 'idle';
      this.contactShadow.visible = false;
      this.leftFootShadow.visible = false;
      this.rightFootShadow.visible = false;
      this.model.rotation.z = 0;
      this.leanAngle = 0;
      this.idleCrossfadeTimer = 0;
      for (let i = 0; i < this.idleActions.length; i++) {
        this.idleActions[i].setEffectiveWeight(i === this.activeIdleIdx ? 1 : 0);
      }
      this.walkAction.setEffectiveWeight(0);
      this.runAction.setEffectiveWeight(0);
      this.mixer.update(dt);
      applyCyclingPose(this.cyclingRig, this.root, this.cyclingTargets, elapsed);
      this.applyHeadLookAt(dt, lookTarget, 0.35, turnIntentYaw);

      const bikeBounce = this.cyclingTargets.crankAngle;
      this.shirtAndTieRig?.updateTieSway(
        dt,
        this.smoothedAccel,
        yawRate,
        bikeBounce,
        horizontalSpeed * 0.45
      );
      this.backpackRig?.updateBackpackSway(
        dt,
        horizontalSpeed * 0.45,
        bikeBounce,
        this.smoothedAccel
      );
      return;
    }

    if (this.isSeated) {
      this.locomotionState = 'idle';
      this.contactShadow.visible = true;
      this.contactShadow.position.y = 0.012;
      this.leftFootShadow.visible = false;
      this.rightFootShadow.visible = false;
      this.model.rotation.z = 0;
      this.leanAngle = 0;
      this.idleCrossfadeTimer = 0;
      for (let i = 0; i < this.idleActions.length; i++) {
        this.idleActions[i].setEffectiveWeight(i === this.activeIdleIdx ? 1 : 0);
      }
      this.walkAction.setEffectiveWeight(0);
      this.runAction.setEffectiveWeight(0);
      this.mixer.update(dt);
      this.syncTransform();
      applySeatedPose(this.cyclingRig, this.root, this.seatHeight, elapsed);
      this.applyHeadLookAt(dt, lookTarget, 0.9, turnIntentYaw);
      this.shirtAndTieRig?.updateTieSway(dt, 0, 0, 0, 0);
      this.backpackRig?.updateBackpackSway(dt, 0, 0, 0);
      return;
    }

    this.contactShadow.visible = true;

    // Continuous smoothstep gait weights tuned for strict Walk (~1.55 m/s) vs explicit Run (~5.6 m/s)
    const walkBlend = THREE.MathUtils.smoothstep(horizontalSpeed, 0.08, 0.85);
    const runBlend = THREE.MathUtils.smoothstep(horizontalSpeed, 1.85, 3.25);
    const targetIdle = 1 - walkBlend;
    const targetWalk = walkBlend * (1 - runBlend);
    const targetRun = isSprinting || horizontalSpeed > 2.25 ? runBlend : 0;

    if (horizontalSpeed < 0.16) {
      this.locomotionState = 'idle';
    } else if (runBlend > 0.45 && (isSprinting || horizontalSpeed > 2.25)) {
      this.locomotionState = 'run';
    } else {
      this.locomotionState = 'walk';
    }

    // ~0.30s smoothstep gait transition time-constant matching snappy ~0.35s sprint launch
    const blendSpeed = 7.6;
    this.weights.idle = THREE.MathUtils.damp(this.weights.idle, targetIdle, blendSpeed, dt);
    this.weights.walk = THREE.MathUtils.damp(this.weights.walk, targetWalk, blendSpeed, dt);
    this.weights.run = THREE.MathUtils.damp(this.weights.run, targetRun, blendSpeed, dt);

    const sum = this.weights.idle + this.weights.walk + this.weights.run || 1;
    const wIdle = this.weights.idle / sum;
    const wWalk = this.weights.walk / sum;
    const wRun = this.weights.run / sum;

    // Asynchronous GLB idle clip cycling via AnimationMixer.crossFadeTo when stationary
    if (wIdle > 0.99 && horizontalSpeed < 0.08) {
      this.walkAction.setEffectiveWeight(0);
      this.runAction.setEffectiveWeight(0);

      if (this.idleCrossfadeTimer > 0) {
        this.idleCrossfadeTimer = Math.max(0, this.idleCrossfadeTimer - dt);
      } else {
        for (let i = 0; i < this.idleActions.length; i++) {
          this.idleActions[i].setEffectiveWeight(i === this.activeIdleIdx ? 1 : 0);
        }
        if (!suppressIdleGestures && !this.firstPersonActive) {
          this.idleCycleTimer -= dt;
          if (this.idleCycleTimer <= 0 && this.idleActions.length > 1) {
            const candidates: number[] = [];
            for (let i = 0; i < this.idleActions.length; i++) {
              if (i !== this.activeIdleIdx) candidates.push(i);
            }
            const nextIdx = candidates[Math.floor(Math.random() * candidates.length)];
            const prevAction = this.idleActions[this.activeIdleIdx];
            const nextAction = this.idleActions[nextIdx];
            nextAction.reset();
            nextAction.enabled = true;
            nextAction.setEffectiveTimeScale(1);
            nextAction.setEffectiveWeight(1);
            nextAction.play();
            prevAction.crossFadeTo(nextAction, 0.85, true);
            this.activeIdleIdx = nextIdx;
            this.idleCrossfadeTimer = 0.95;
            this.idleCycleTimer =
              this.actorVariant === 'player'
                ? 5.0 + Math.random() * 3.5
                : 6.2 + Math.random() * 4.0;
          }
        }
      }
    } else {
      // Preserve active idle relative weights smoothly as walk/run blends in
      this.idleCrossfadeTimer = 0;
      let idleSum = 0;
      for (let i = 0; i < this.idleActions.length; i++) {
        idleSum += this.idleActions[i].getEffectiveWeight();
      }
      if (idleSum > 0.001) {
        const scale = wIdle / idleSum;
        for (let i = 0; i < this.idleActions.length; i++) {
          this.idleActions[i].setEffectiveWeight(this.idleActions[i].getEffectiveWeight() * scale);
        }
      } else {
        for (let i = 0; i < this.idleActions.length; i++) {
          this.idleActions[i].setEffectiveWeight(i === this.activeIdleIdx ? wIdle : 0);
        }
      }
      this.walkAction.setEffectiveWeight(wWalk);
      this.runAction.setEffectiveWeight(wRun);
    }

    // Stride-locked clip timeScale matching measured XZ displacement speed
    const activeLocomotionWeight = wWalk + wRun;
    const strideComp =
      activeLocomotionWeight > 0.15 && activeLocomotionWeight < 0.96
        ? THREE.MathUtils.clamp(1 / Math.max(0.62, activeLocomotionWeight), 1.0, 1.32)
        : 1.0;
    const walkScale = THREE.MathUtils.clamp(
      (horizontalSpeed / WALK_NATIVE_SPEED) * strideComp,
      0.12,
      1.42
    );
    const runScale = THREE.MathUtils.clamp(horizontalSpeed / RUN_NATIVE_SPEED, 0.35, 1.42);
    this.walkAction.setEffectiveTimeScale(walkScale);
    this.runAction.setEffectiveTimeScale(runScale);

    this.mixer.update(dt);

    // Subtle procedural idle head gaze ONLY (torso/arm posture comes cleanly from the 4 GLB idle clips)
    const wantsProceduralHeadIdle =
      !suppressIdleGestures &&
      !this.firstPersonActive &&
      horizontalSpeed < 0.14 &&
      wIdle > 0.65;
    this.updateProceduralIdleHeadOnly(dt, wantsProceduralHeadIdle, partnerPos);

    // Exact gait phase extracted from active animation clip time
    const walkDur = this.walkAction.getClip().duration || 1.9167;
    const runDur = this.runAction.getClip().duration || 0.5833;
    const walkPhase = (this.walkAction.time / walkDur) * Math.PI * 4;
    const runPhase = (this.runAction.time / runDur) * Math.PI * 2;
    const gaitPhase = wRun > wWalk ? runPhase : walkPhase;
    this.currentGaitPhase = gaitPhase;

    // Grounded locomotion dynamics (locomotion hip sink, forward momentum lean, corner banking, idle breathing)
    const { hips, spine, spine1, spine2, neck, head, leftShoulder, rightShoulder } = this.cyclingRig;

    // Subtle organic chest & shoulder breathing cycle when idle
    if (wIdle > 0.25 && !this.firstPersonActive) {
      const breathPhase = elapsed * 1.52 + (this.actorVariant === 'companion' ? 1.4 : 0.0);
      const breathWave = Math.sin(breathPhase);
      const breathLift = Math.sin(breathPhase - 0.35);
      const breathAmp = wIdle * 0.014;
      if (spine1) spine1.rotation.x -= breathWave * breathAmp * 0.65;
      if (spine2) spine2.rotation.x -= breathWave * breathAmp;
      if (neck) neck.rotation.x += breathWave * breathAmp * 0.55;
      if (leftShoulder) leftShoulder.rotation.z += breathLift * breathAmp * 0.65;
      if (rightShoulder) rightShoulder.rotation.z -= breathLift * breathAmp * 0.65;
    }

    if (hips && activeLocomotionWeight > 0.01) {
      const impactSink =
        Math.pow(Math.abs(Math.sin(gaitPhase)), 1.6) * (wWalk * 0.008 + wRun * 0.015);
      hips.position.y -= impactSink;
      hips.rotation.z += Math.cos(gaitPhase) * 0.022 * wWalk;
    }

    const accelFactor = THREE.MathUtils.clamp(this.smoothedAccel / 7.5, -0.45, 1.0);
    const speedPitch = wWalk * 0.055 + wRun * 0.115;
    const accelPitch = accelFactor >= 0 ? accelFactor * 0.052 : accelFactor * 0.064;
    const targetForwardPitch = THREE.MathUtils.clamp(speedPitch + accelPitch, -0.04, 0.165);
    this.torsoForwardPitch = THREE.MathUtils.damp(this.torsoForwardPitch, targetForwardPitch, 7.5, dt);

    if (Math.abs(this.torsoForwardPitch) > 0.001) {
      if (spine) spine.rotation.x += this.torsoForwardPitch * 0.34;
      if (spine1) spine1.rotation.x += this.torsoForwardPitch * 0.34;
      if (spine2) spine2.rotation.x += this.torsoForwardPitch * 0.32;
      if (neck) neck.rotation.x -= this.torsoForwardPitch * 0.44;
      if (head) head.rotation.x -= this.torsoForwardPitch * 0.44;
    }
    if (spine2 && wWalk > 0.01) {
      spine2.rotation.y -= Math.sin(gaitPhase) * 0.032 * wWalk;
    }

    // Speed & angular-velocity proportional corner banking lean (up to ~10 deg = 0.175 rad)
    const runBankWeight = THREE.MathUtils.smoothstep(horizontalSpeed, 1.1, 4.8);
    const maxBank = 0.175;
    const targetLean = THREE.MathUtils.clamp(
      -yawRate * horizontalSpeed * 0.017 * (0.42 + 0.58 * runBankWeight),
      -maxBank,
      maxBank
    );
    this.leanAngle = THREE.MathUtils.damp(this.leanAngle, targetLean, 9.5, dt);
    this.model.rotation.z = this.leanAngle * 0.72;
    if (spine1) spine1.rotation.z += this.leanAngle * 0.15;
    if (spine2) spine2.rotation.z += this.leanAngle * 0.13;
    if (head) head.rotation.z -= this.leanAngle * 0.24;

    // Layered organic turning (Head/Eyes -> Shoulders/Torso -> Hips/Steps)
    this.applyHeadLookAt(dt, lookTarget, wIdle, turnIntentYaw);

    if (!this.isGrounded) {
      const airLift = THREE.MathUtils.clamp(this.vy * 0.055, -0.18, 0.38);
      if (this.cyclingRig.leftUpLeg) this.cyclingRig.leftUpLeg.rotation.x -= 0.24 + airLift * 0.35;
      if (this.cyclingRig.leftLeg) this.cyclingRig.leftLeg.rotation.x += 0.42 + airLift * 0.45;
      if (this.cyclingRig.rightUpLeg) this.cyclingRig.rightUpLeg.rotation.x -= 0.14 + airLift * 0.2;
      if (this.cyclingRig.rightLeg) this.cyclingRig.rightLeg.rotation.x += 0.24 + airLift * 0.3;
    }

    // Sync transform before Foot IK so world floor queries use exact actor XZ & Y
    this.syncTransform();

    // Two-Bone Foot IK + Pelvis curb compensation + exact Foot-Strike audio trigger
    this.currentRunningStep = isSprinting && horizontalSpeed > 2.2;
    this.footIK.solve(
      this.cyclingRig,
      this.root,
      this.y,
      horizontalSpeed,
      this.isGrounded,
      this.currentRunningStep,
      wIdle,
      dt,
      world,
      this.onFootstep ? this.handleFootIKStrike : undefined
    );

    // Project grounded body + per-foot multiplicative contact shadows onto real terrain elevation
    const groundFloorY = world ? world.groundHeightAt(this.x, this.z) : this.y;
    const heightAboveFloor = Math.max(0, this.y - groundFloorY);
    this.contactShadow.position.y = THREE.MathUtils.clamp(groundFloorY - this.y, -1.6, 0.45) + 0.012;
    const airShadowScale = this.isGrounded
      ? 1.0
      : THREE.MathUtils.clamp(1.0 - heightAboveFloor * 0.38, 0.55, 1.0);
    this.contactShadow.scale.setScalar(airShadowScale);

    if (this.footIK.hasValidFootCoords) {
      const cosYaw = Math.cos(this.yaw);
      const sinYaw = Math.sin(this.yaw);

      const dxL = this.footIK.leftFootWorldX - this.x;
      const dzL = this.footIK.leftFootWorldZ - this.z;
      this.leftFootShadow.position.set(
        dxL * cosYaw - dzL * sinYaw,
        THREE.MathUtils.clamp(this.footIK.leftFloorY - this.y, -0.35, 0.35) + 0.013,
        dxL * sinYaw + dzL * cosYaw
      );
      this.leftFootShadowMat.uniforms.uOpacity.value =
        0.50 * (1 - THREE.MathUtils.smoothstep(this.footIK.leftClearance, 0.04, 0.24));
      this.leftFootShadow.visible = true;

      const dxR = this.footIK.rightFootWorldX - this.x;
      const dzR = this.footIK.rightFootWorldZ - this.z;
      this.rightFootShadow.position.set(
        dxR * cosYaw - dzR * sinYaw,
        THREE.MathUtils.clamp(this.footIK.rightFloorY - this.y, -0.35, 0.35) + 0.013,
        dxR * sinYaw + dzR * cosYaw
      );
      this.rightFootShadowMat.uniforms.uOpacity.value =
        0.50 * (1 - THREE.MathUtils.smoothstep(this.footIK.rightClearance, 0.04, 0.24));
      this.rightFootShadow.visible = true;
    }

    // Secondary physics on 3D Tie & Dual-Strap Backpack
    this.shirtAndTieRig?.updateTieSway(
      dt,
      this.smoothedAccel,
      yawRate,
      gaitPhase,
      horizontalSpeed
    );
    this.backpackRig?.updateBackpackSway(dt, horizontalSpeed, gaitPhase, this.smoothedAccel);
  }

  public updatePrayerAura(dt: number, isPraying: boolean): void {
    this.prayerAura?.update(dt, isPraying, this.isRidingBike, this.root, this.headBone);
  }

  public syncTransform(): void {
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.y = this.yaw;
  }

  public dispose(): void {
    this.mixer.stopAllAction();
    this.disposables.forEach((fn) => fn());
    this.disposables = [];
  }
}
