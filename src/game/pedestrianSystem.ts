import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { LoadedMissionaryAssets } from './character';
import { collectCyclingBoneRig, CyclingBoneRig } from './cyclingPose';
import { ResourceTracker } from './core/ResourceTracker';
import { applySkinSssAndAoShader } from './materials/characterShaders';
import { getCachedContactShadowMaterial, getSharedUniformPbrPack } from './materials/pbrCache';
import { dampAngle, isPointBlocked } from './physics';
import {
  bakeCompanionEyeTexture,
  bakeCompanionGarmentPbr,
  bakeCompanionSkinPbr,
  bakePedestrianPantsTexture,
  bakePedestrianShirtTexture,
  bakeTintedModularTexture,
} from './textures';
import {
  calculateApproachSuccess,
  generateNPCProfile,
  NPCArchetype,
  NPCProfile,
} from './npcProfile';
import { consumeSpiritForApproach, getSpiritLevel } from './rpgState';
import { SpatialWorldGrid, WorldColliders } from './types';

const WALK_NATIVE_SPEED = 1.675; // matches anim_walk.glb root displacement
const SPAWN_INTERVAL_SEC = 10.0;
const MAX_ACTIVE_PEDESTRIANS = 2;
const DESPAWN_DIST = 60.0;
const HAPPY_DESPAWN_DIST = 52.0;

export type PedestrianNeed = 'Família' | 'Propósito' | 'Paz';
export type PedestrianShirtKey = 'azul' | 'verde' | 'cinza' | 'vermelho' | 'amarelo';
export type PedestrianPantsKey = 'jeans' | 'bege';
export type PedestrianApproachChoice = 'caridade' | 'fe' | 'direta';
export type PedestrianReactionType = 'listening' | 'positive' | 'negative';
export type PedestrianAttemptOutcome = 'accepted' | 'rejected';

export interface PedestrianEncounterSession {
  id: string;
  name: string;
  shirtColor: PedestrianShirtKey;
  pantsColor: PedestrianPantsKey;
  npcProfile: NPCProfile;
  receptividadeInicial: number;
  receptividade: number;
  necessidadeOculta: PedestrianNeed;
  necessidadeDescoberta: boolean;
  turn: 1 | 2 | 3;
  speakerLine: string;
  companionHint: string;
  approachUsed?: PedestrianApproachChoice;
  reaction: PedestrianReactionType;
  savedToAreaBook: boolean;
  attemptOutcome?: PedestrianAttemptOutcome;
  rolledChance?: number;
  casaId?: string | null;
  casaEndereco?: string | null;
}

const SHIRT_PALETTE: Record<PedestrianShirtKey, string> = {
  azul: '#2f65a6',
  verde: '#3a7a52',
  cinza: '#6c7480',
  vermelho: '#b6413b',
  amarelo: '#d4a238',
};

const PANTS_PALETTE: Record<PedestrianPantsKey, { hex: string; isDenim: boolean }> = {
  jeans: { hex: '#2b446e', isDenim: true },
  bege: { hex: '#b9a482', isDenim: false },
};

const SHIRT_KEYS: ReadonlyArray<PedestrianShirtKey> = [
  'azul',
  'verde',
  'cinza',
  'vermelho',
  'amarelo',
];
const PANTS_KEYS: ReadonlyArray<PedestrianPantsKey> = ['jeans', 'bege'];
const NEEDS_POOL: ReadonlyArray<PedestrianNeed> = ['Família', 'Propósito', 'Paz'];

const BRAZILIAN_NAMES: ReadonlyArray<string> = [
  'Lucas Ferreira',
  'Mariana Almeida',
  'Rafael Costa',
  'Camila Rodrigues',
  'Thiago Pereira',
  'Juliana Martins',
  'Bruno Carvalho',
  'Larissa Souza',
  'Mateus Ribeiro',
  'Beatriz Lima',
  'Gustavo Gomes',
  'Fernanda Barbosa',
  'Diego Rocha',
  'Amanda Teixeira',
  'Rodrigo Mendes',
  'Patrícia Duarte',
  'Felipe Nogueira',
  'Vanessa Castro',
  'Henrique Cardoso',
  'Renata Ramos',
  'Eduardo Moreira',
  'Aline Dias',
  'Vitor Azevedo',
  'Natália Cavalcanti',
];

const GREETINGS: ReadonlyArray<string> = [
  'Oi, tudo bem? Estou só resolvendo umas coisas aqui pelo bairro.',
  'Boa tarde! Sempre vejo vocês caminhando por estas ruas.',
  'Olá! Dando uma volta pela calçada para espairecer um pouco.',
  'Oi, rapazes! Que dia movimentado hoje aqui na Vila Mariana, né?',
];

export interface CriarPedestreOptions {
  id: string;
  name?: string;
  shirtColor?: PedestrianShirtKey;
  pantsColor?: PedestrianPantsKey;
  heightScale?: number;
  archetype?: NPCArchetype;
  receptividadeInicial?: number;
  necessidadeOculta?: PedestrianNeed;
  x?: number;
  z?: number;
  yaw?: number;
}

export type PedestrianVehicleProbe = (x: number, z: number, radius: number) => boolean;

export interface SidewalkWaypoint {
  index: number;
  x: number;
  z: number;
  neighbors: number[];
  isCorner: boolean;
}

export interface PedestreInstance {
  id: string;
  name: string;
  shirtColor: PedestrianShirtKey;
  pantsColor: PedestrianPantsKey;
  heightScale: number;
  npcProfile: NPCProfile;
  receptividadeInicial: number;
  receptividade: number;
  necessidadeOculta: PedestrianNeed;
  necessidadeDescoberta: boolean;
  root: THREE.Group;
  model: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  idleAction: THREE.AnimationAction;
  walkAction: THREE.AnimationAction;
  morphMeshes: Array<{ mesh: THREE.Mesh; eyesClosedIdx: number }>;
  rig: CyclingBoneRig;
  contactShadow: THREE.Mesh;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  prevWaypointIdx: number;
  currentWaypointIdx: number;
  targetX: number;
  targetZ: number;
  lateralAvoidOffset: number;
  walkWeight: number;
  blinkTimer: number;
  blinkActive: boolean;
  blinkProgress: number;
  state: 'walking' | 'talking' | 'happy_walk';
  reaction: PedestrianReactionType;
  reactionTimer: number;
  reactionDuration: number;
  dialogueTime: number;
  stepBackActive: boolean;
  stepBackTargetX: number;
  stepBackTargetZ: number;
  engaged: boolean;
  contactSaved: boolean;
  finishedWithoutSave: boolean;
  greeting: string;
  retargetCooldown: number;
}

function pickRandom<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function getOrCreatePedestrianMaterials(
  sourceScene: THREE.Group,
  shirtKey: PedestrianShirtKey,
  pantsKey: PedestrianPantsKey,
  tracker: ResourceTracker,
  maxAnisotropy: number,
  mobileLite = false
): {
  skinHeadMat: THREE.Material;
  skinBodyMat: THREE.Material;
  eyeMat: THREE.Material;
  hairMat: THREE.Material;
  shoeMat: THREE.Material;
  shirtMat: THREE.Material;
  pantsMat: THREE.Material;
} {
  if (mobileLite) {
    let headMap: THREE.Texture | null = null;
    let bodyMap: THREE.Texture | null = null;
    let eyeMap: THREE.Texture | null = null;
    sourceScene.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh || !mesh.material) return;
      const mat = (Array.isArray(mesh.material)
        ? mesh.material[0]
        : mesh.material) as THREE.MeshStandardMaterial;
      if (mesh.name === 'Wolf3D_Head') headMap = mat.map ?? null;
      else if (mesh.name === 'Wolf3D_Body') bodyMap = mat.map ?? null;
      else if ((mesh.name === 'EyeLeft' || mesh.name === 'EyeRight') && !eyeMap) eyeMap = mat.map ?? null;
    });

    const skinHeadMat = tracker.getOrCreateMaterial('ped:lite:skinHead', () =>
      new THREE.MeshLambertMaterial({ map: headMap, color: 0xf4e4d6 })
    );
    const skinBodyMat = tracker.getOrCreateMaterial('ped:lite:skinBody', () =>
      new THREE.MeshLambertMaterial({ map: bodyMap, color: 0xf4e4d6 })
    );
    const eyeMat = tracker.getOrCreateMaterial('ped:lite:eye', () =>
      new THREE.MeshLambertMaterial({ map: eyeMap, color: 0xffffff })
    );
    const hairMat = tracker.getOrCreateMaterial('ped:lite:hair', () =>
      new THREE.MeshLambertMaterial({ color: 0x3b2a20 })
    );
    const shoeMat = tracker.getOrCreateMaterial('ped:lite:shoes', () =>
      new THREE.MeshLambertMaterial({ color: 0x22252b })
    );
    const shirtMat = tracker.getOrCreateMaterial(`ped:lite:shirt:${shirtKey}`, () =>
      new THREE.MeshLambertMaterial({ color: SHIRT_PALETTE[shirtKey] })
    );
    const pantsMat = tracker.getOrCreateMaterial(`ped:lite:pants:${pantsKey}`, () =>
      new THREE.MeshLambertMaterial({ color: PANTS_PALETTE[pantsKey].hex })
    );
    return { skinHeadMat, skinBodyMat, eyeMat, hairMat, shoeMat, shirtMat, pantsMat };
  }
  // Locate source maps once from companionScene template
  let headImg: CanvasImageSource | undefined;
  let headNormImg: CanvasImageSource | undefined;
  let bodyImg: CanvasImageSource | undefined;
  let bodyNormImg: CanvasImageSource | undefined;
  let eyeImg: CanvasImageSource | undefined;
  let hairImg: CanvasImageSource | undefined;
  let hairNorm: THREE.Texture | null = null;
  let topImg: CanvasImageSource | undefined;
  let bottomImg: CanvasImageSource | undefined;
  let shoeImg: CanvasImageSource | undefined;
  let shoeNormImg: CanvasImageSource | undefined;

  sourceScene.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    const mat = (Array.isArray(mesh.material)
      ? mesh.material[0]
      : mesh.material) as THREE.MeshStandardMaterial;
    const img = mat.map?.image as CanvasImageSource | undefined;
    const normImg = mat.normalMap?.image as CanvasImageSource | undefined;
    if (mesh.name === 'Wolf3D_Head') {
      headImg = img;
      headNormImg = normImg;
    } else if (mesh.name === 'Wolf3D_Body') {
      bodyImg = img;
      bodyNormImg = normImg;
    } else if (mesh.name === 'EyeLeft' || mesh.name === 'EyeRight') {
      if (!eyeImg) eyeImg = img;
    } else if (mesh.name === 'Wolf3D_Hair') {
      hairImg = img;
      hairNorm = mat.normalMap ?? null;
    } else if (mesh.name === 'Wolf3D_Outfit_Top') {
      topImg = img;
    } else if (mesh.name === 'Wolf3D_Outfit_Bottom') {
      bottomImg = img;
    } else if (mesh.name === 'Wolf3D_Outfit_Footwear') {
      shoeImg = img;
      shoeNormImg = normImg;
    }
  });

  const uniformPbr = getSharedUniformPbrPack(tracker, maxAnisotropy);

  const skinHeadMat = tracker.getOrCreateMaterial('ped:mat:skinHead', () => {
    const maps = headImg
      ? bakeCompanionSkinPbr(headImg, headNormImg ?? null, maxAnisotropy, true)
      : null;
    if (maps) {
      tracker.trackTexture(maps.map);
      if (maps.normalMap) tracker.trackTexture(maps.normalMap);
      if (maps.roughnessMap) tracker.trackTexture(maps.roughnessMap);
    }
    const mat = new THREE.MeshPhysicalMaterial({
      map: maps?.map ?? null,
      normalMap: maps?.normalMap ?? null,
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughness: maps?.roughnessMap ? 1.0 : 0.68,
      roughnessMap: maps?.roughnessMap ?? null,
      metalness: 0.01,
      sheen: 0.25,
      sheenRoughness: 0.72,
      sheenColor: new THREE.Color(0xffb48a),
      envMapIntensity: 0.64,
    });
    applySkinSssAndAoShader(mat, { isPlayerAtlas: false });
    return mat;
  });

  const skinBodyMat = tracker.getOrCreateMaterial('ped:mat:skinBody', () => {
    const maps = bodyImg
      ? bakeCompanionSkinPbr(bodyImg, bodyNormImg ?? null, maxAnisotropy, false)
      : null;
    if (maps) {
      tracker.trackTexture(maps.map);
      if (maps.normalMap) tracker.trackTexture(maps.normalMap);
      if (maps.roughnessMap) tracker.trackTexture(maps.roughnessMap);
    }
    const mat = new THREE.MeshPhysicalMaterial({
      map: maps?.map ?? null,
      normalMap: maps?.normalMap ?? null,
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughness: maps?.roughnessMap ? 1.0 : 0.68,
      roughnessMap: maps?.roughnessMap ?? null,
      metalness: 0.01,
      sheen: 0.25,
      sheenRoughness: 0.72,
      sheenColor: new THREE.Color(0xffb48a),
      envMapIntensity: 0.64,
    });
    applySkinSssAndAoShader(mat, { isPlayerAtlas: false });
    return mat;
  });

  const eyeMat = tracker.getOrCreateMaterial('ped:mat:eye', () => {
    const eyeTex = eyeImg ? bakeCompanionEyeTexture(eyeImg, maxAnisotropy) : null;
    if (eyeTex) tracker.trackTexture(eyeTex);
    return new THREE.MeshPhysicalMaterial({
      map: eyeTex,
      roughness: 0.08,
      metalness: 0.02,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      envMapIntensity: 1.25,
    });
  });

  const hairMat = tracker.getOrCreateMaterial('ped:mat:hair', () => {
    const hairTex = hairImg
      ? bakeTintedModularTexture(hairImg, 'chestnutHair', maxAnisotropy)
      : null;
    if (hairTex) tracker.trackTexture(hairTex);
    return new THREE.MeshPhysicalMaterial({
      map: hairTex,
      normalMap: hairNorm,
      normalScale: new THREE.Vector2(0.5, 0.5),
      roughness: 0.62,
      metalness: 0.02,
      sheen: 0.3,
      sheenRoughness: 0.65,
      sheenColor: new THREE.Color(0x524236),
      envMapIntensity: 0.55,
    });
  });

  const shoeMat = tracker.getOrCreateMaterial('ped:mat:shoes', () => {
    const shoeMaps = shoeImg
      ? bakeCompanionGarmentPbr(shoeImg, 'dressShoes', maxAnisotropy)
      : null;
    if (shoeMaps) {
      tracker.trackTexture(shoeMaps.map);
      if (shoeMaps.normalMap) tracker.trackTexture(shoeMaps.normalMap);
    }
    return new THREE.MeshPhysicalMaterial({
      map: shoeMaps?.map ?? null,
      normalMap: shoeMaps?.normalMap ?? null,
      normalScale: new THREE.Vector2(0.5, 0.5),
      roughness: 1.0,
      roughnessMap: uniformPbr.leatherRoughness,
      metalness: 0.06,
      envMapIntensity: 0.55,
    });
  });

  const shirtMat = tracker.getOrCreateMaterial(`ped:mat:shirt:${shirtKey}`, () => {
    const hex = SHIRT_PALETTE[shirtKey];
    const tex = topImg ? bakePedestrianShirtTexture(topImg, hex, maxAnisotropy) : null;
    if (tex) tracker.trackTexture(tex);
    return new THREE.MeshStandardMaterial({
      map: tex,
      color: tex ? 0xffffff : hex,
      roughness: 0.88,
      metalness: 0.0,
      envMapIntensity: 0.52,
    });
  });

  const pantsMat = tracker.getOrCreateMaterial(`ped:mat:pants:${pantsKey}`, () => {
    const spec = PANTS_PALETTE[pantsKey];
    const tex = bottomImg
      ? bakePedestrianPantsTexture(bottomImg, spec.hex, spec.isDenim, maxAnisotropy)
      : null;
    if (tex) tracker.trackTexture(tex);
    return new THREE.MeshStandardMaterial({
      map: tex,
      color: tex ? 0xffffff : spec.hex,
      roughness: spec.isDenim ? 0.9 : 0.84,
      roughnessMap: uniformPbr.twillRoughness,
      metalness: 0.0,
      envMapIntensity: 0.48,
    });
  });

  void shoeNormImg;

  return {
    skinHeadMat,
    skinBodyMat,
    eyeMat,
    hairMat,
    shoeMat,
    shirtMat,
    pantsMat,
  };
}

/**
 * Reuses the rigged 3D Elder humanoid mesh (`assets.companionScene`) without
 * missionary nametag, tie, or backpack, applying random casual shirt/pants
 * colors and slight height variation.
 */
export function criarPedestre(
  assets: LoadedMissionaryAssets,
  tracker: ResourceTracker,
  maxAnisotropy: number,
  castShadows: boolean,
  options: CriarPedestreOptions,
  mobileLite = false
): PedestreInstance {
  const shirtColor = options.shirtColor ?? pickRandom(SHIRT_KEYS);
  const pantsColor = options.pantsColor ?? pickRandom(PANTS_KEYS);
  const heightScale = options.heightScale ?? 0.94 + Math.random() * 0.12;
  const widthScale = 1 + (heightScale - 1) * 0.42;
  const npcProfile = generateNPCProfile(options.archetype);
  const receptividadeInicial =
    options.receptividadeInicial ?? Math.round(npcProfile.receptividadeBase * 100);
  const necessidadeOculta = options.necessidadeOculta ?? pickRandom(NEEDS_POOL);
  const name = options.name ?? pickRandom(BRAZILIAN_NAMES);

  const mats = getOrCreatePedestrianMaterials(
    assets.companionScene,
    shirtColor,
    pantsColor,
    tracker,
    maxAnisotropy,
    mobileLite
  );

  const root = new THREE.Group();
  root.name = `pedestrian-${options.id}`;
  const x = options.x ?? 0;
  const z = options.z ?? 0;
  const yaw = options.yaw ?? 0;
  root.position.set(x, 0, z);
  root.rotation.y = yaw;

  const model = SkeletonUtils.clone(assets.companionScene);
  model.scale.set(widthScale, heightScale, widthScale);

  const morphMeshes: Array<{ mesh: THREE.Mesh; eyesClosedIdx: number }> = [];
  const toRemove: THREE.Object3D[] = [];

  model.traverse((child) => {
    const lowerName = child.name.toLowerCase();
    if (
      lowerName.includes('tie') ||
      lowerName.includes('gravata') ||
      lowerName.includes('nametag') ||
      lowerName.includes('plaqueta') ||
      lowerName.includes('backpack') ||
      lowerName.includes('mochila')
    ) {
      toRemove.push(child);
      return;
    }

    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;

    const eyesClosedIdx = mesh.morphTargetDictionary?.['eyesClosed'];
    if (typeof eyesClosedIdx === 'number' && mesh.morphTargetInfluences) {
      morphMeshes.push({ mesh, eyesClosedIdx });
    }

    if (mesh.name === 'Wolf3D_Head') mesh.material = mats.skinHeadMat;
    else if (mesh.name === 'Wolf3D_Body') mesh.material = mats.skinBodyMat;
    else if (mesh.name === 'EyeLeft' || mesh.name === 'EyeRight') mesh.material = mats.eyeMat;
    else if (mesh.name === 'Wolf3D_Hair') mesh.material = mats.hairMat;
    else if (mesh.name === 'Wolf3D_Outfit_Top') mesh.material = mats.shirtMat;
    else if (mesh.name === 'Wolf3D_Outfit_Bottom') mesh.material = mats.pantsMat;
    else if (mesh.name === 'Wolf3D_Outfit_Footwear') mesh.material = mats.shoeMat;

    mesh.castShadow = castShadows;
    mesh.receiveShadow = castShadows;
    mesh.frustumCulled = false;
  });

  for (let i = 0; i < toRemove.length; i++) {
    toRemove[i].removeFromParent();
  }

  root.add(model);

  const shadowGeo = tracker.getOrCreateGeometry('shadow:geo:actor-body', () => {
    const g = new THREE.PlaneGeometry(1.02, 1.02);
    g.rotateX(-Math.PI / 2);
    return g;
  });
  const shadowMat = getCachedContactShadowMaterial(
    tracker,
    'shadow:pedestrian-body',
    0.46,
    0x1d232e
  );
  const contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
  contactShadow.position.y = 0.012;
  root.add(contactShadow);

  const mixer = new THREE.AnimationMixer(model);
  const idleAction = mixer.clipAction(assets.clips.idle);
  const walkAction = mixer.clipAction(assets.clips.walk);
  idleAction.time = Math.random() * 2.5;
  walkAction.time = Math.random() * 1.8;
  idleAction.play();
  walkAction.play();
  idleAction.setEffectiveWeight(0);
  walkAction.setEffectiveWeight(1);

  const rig = collectCyclingBoneRig(model);

  return {
    id: options.id,
    name,
    shirtColor,
    pantsColor,
    heightScale,
    npcProfile,
    receptividadeInicial,
    receptividade: receptividadeInicial,
    necessidadeOculta,
    necessidadeDescoberta: false,
    root,
    model,
    mixer,
    idleAction,
    walkAction,
    morphMeshes,
    rig,
    contactShadow,
    x,
    y: 0,
    z,
    yaw,
    speed: 1.30 + Math.random() * 0.22,
    prevWaypointIdx: -1,
    currentWaypointIdx: -1,
    targetX: x,
    targetZ: z,
    lateralAvoidOffset: 0,
    walkWeight: 1,
    blinkTimer: 1.6 + Math.random() * 2.5,
    blinkActive: false,
    blinkProgress: 0,
    state: 'walking',
    reaction: 'listening',
    reactionTimer: 0,
    reactionDuration: 2.5,
    dialogueTime: 0,
    stepBackActive: false,
    stepBackTargetX: x,
    stepBackTargetZ: z,
    engaged: false,
    contactSaved: false,
    finishedWithoutSave: false,
    greeting: pickRandom(GREETINGS),
    retargetCooldown: 0,
  };
}

function queryGridCell(
  grid: SpatialWorldGrid,
  x: number,
  z: number
): { valid: boolean; curb: number; blocked: number; car: number } {
  const gx = Math.floor((x - grid.minX) / grid.cellSize);
  const gz = Math.floor((z - grid.minZ) / grid.cellSize);
  if (gx < 2 || gx >= grid.cols - 2 || gz < 2 || gz >= grid.rows - 2) {
    return { valid: false, curb: 0, blocked: 1, car: 0 };
  }
  const cid = gz * grid.cols + gx;
  return {
    valid: true,
    curb: grid.curbGrid ? grid.curbGrid[cid] : 0,
    blocked: grid.blocked[cid],
    car: grid.carGrid ? grid.carGrid[cid] : 0,
  };
}

function isStrictSidewalkPoint(
  colliders: WorldColliders,
  x: number,
  z: number,
  roadMargin = 0.65
): boolean {
  const grid = colliders.spatialGrid;
  if (grid && grid.curbGrid) {
    const center = queryGridCell(grid, x, z);
    if (!center.valid || center.curb !== 2 || center.blocked !== 0 || center.car === 1) {
      return false;
    }
    if (isPointBlocked(x, z, 0.40, colliders)) return false;

    if (roadMargin > 0.05) {
      for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4;
        const sx = x + Math.cos(ang) * roadMargin;
        const sz = z + Math.sin(ang) * roadMargin;
        const ring = queryGridCell(grid, sx, sz);
        // Never hug the asphalt road (curb===1) or parked cars
        if (!ring.valid || ring.curb === 1 || ring.car === 1) {
          return false;
        }
      }
    }
    return true;
  }

  // Fallback for procedural sidewalk rectangles
  for (let i = 0; i < colliders.sidewalks.length; i++) {
    const sw = colliders.sidewalks[i];
    if (
      x >= sw.minX + 0.45 &&
      x <= sw.maxX - 0.45 &&
      z >= sw.minZ + 0.45 &&
      z <= sw.maxZ - 0.45
    ) {
      return !isPointBlocked(x, z, 0.40, colliders);
    }
  }
  return false;
}

function hasSidewalkSegmentLOS(
  colliders: WorldColliders,
  ax: number,
  az: number,
  bx: number,
  bz: number
): boolean {
  const dist = Math.hypot(bx - ax, bz - az);
  const steps = Math.max(2, Math.ceil(dist / 0.55));
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const sx = ax + (bx - ax) * t;
    const sz = az + (bz - az) * t;
    if (!isStrictSidewalkPoint(colliders, sx, sz, 0.45)) {
      return false;
    }
  }
  return true;
}

function measureLocalSidewalkSpan(
  colliders: WorldColliders,
  x: number,
  z: number,
  axis: 'x' | 'z'
): { min: number; max: number } {
  let minOff = 0;
  let maxOff = 0;
  for (let d = 0.4; d <= 3.6; d += 0.4) {
    const px = axis === 'x' ? x + d : x;
    const pz = axis === 'z' ? z + d : z;
    if (isStrictSidewalkPoint(colliders, px, pz, 0.42)) {
      maxOff = d;
    } else {
      break;
    }
  }
  for (let d = 0.4; d <= 3.6; d += 0.4) {
    const px = axis === 'x' ? x - d : x;
    const pz = axis === 'z' ? z - d : z;
    if (isStrictSidewalkPoint(colliders, px, pz, 0.42)) {
      minOff = -d;
    } else {
      break;
    }
  }
  return { min: minOff, max: maxOff };
}

function buildSidewalkWaypointGraph(colliders: WorldColliders): SidewalkWaypoint[] {
  const rawNodes: Array<{ x: number; z: number }> = [];
  const grid = colliders.spatialGrid;

  if (grid && grid.curbGrid) {
    for (let z = -80; z <= 80; z += 3.0) {
      for (let x = -86; x <= 86; x += 3.0) {
        if (!isStrictSidewalkPoint(colliders, x, z, 0.62)) continue;

        // Center waypoint inside the sidewalk corridor so pedestrians walk down the middle
        const spanX = measureLocalSidewalkSpan(colliders, x, z, 'x');
        const spanZ = measureLocalSidewalkSpan(colliders, x, z, 'z');
        const widthX = spanX.max - spanX.min;
        const widthZ = spanZ.max - spanZ.min;

        let cx = x;
        let cz = z;
        if (widthZ <= 4.4 && widthX > widthZ + 1.6) {
          cz = z + (spanZ.min + spanZ.max) * 0.5;
        } else if (widthX <= 4.4 && widthZ > widthX + 1.6) {
          cx = x + (spanX.min + spanX.max) * 0.5;
        }

        if (!isStrictSidewalkPoint(colliders, cx, cz, 0.55)) {
          cx = x;
          cz = z;
        }

        let tooClose = false;
        for (let i = 0; i < rawNodes.length; i++) {
          if (Math.hypot(cx - rawNodes[i].x, cz - rawNodes[i].z) < 3.35) {
            tooClose = true;
            break;
          }
        }
        if (!tooClose) {
          rawNodes.push({ x: cx, z: cz });
        }
      }
    }
  } else {
    for (let i = 0; i < colliders.sidewalks.length; i++) {
      const sw = colliders.sidewalks[i];
      const step = 4.2;
      for (let x = sw.minX + 1.0; x <= sw.maxX - 1.0; x += step) {
        for (let z = sw.minZ + 1.0; z <= sw.maxZ - 1.0; z += step) {
          if (!isStrictSidewalkPoint(colliders, x, z, 0.45)) continue;
          let tooClose = false;
          for (let j = 0; j < rawNodes.length; j++) {
            if (Math.hypot(x - rawNodes[j].x, z - rawNodes[j].z) < 3.2) {
              tooClose = true;
              break;
            }
          }
          if (!tooClose) rawNodes.push({ x, z });
        }
      }
    }
  }

  const adj: Set<number>[] = rawNodes.map(() => new Set<number>());

  for (let i = 0; i < rawNodes.length; i++) {
    for (let j = i + 1; j < rawNodes.length; j++) {
      const d = Math.hypot(rawNodes[j].x - rawNodes[i].x, rawNodes[j].z - rawNodes[i].z);
      if (d < 2.2 || d > 7.6) continue;
      if (hasSidewalkSegmentLOS(colliders, rawNodes[i].x, rawNodes[i].z, rawNodes[j].x, rawNodes[j].z)) {
        adj[i].add(j);
        adj[j].add(i);
      }
    }
  }

  // Prune redundant bypass edges (if A -> C -> B exists cleanly, remove A -> B) for crisp paths
  for (let i = 0; i < rawNodes.length; i++) {
    const nbrs = Array.from(adj[i]);
    for (let a = 0; a < nbrs.length; a++) {
      const j = nbrs[a];
      if (j <= i || !adj[i].has(j)) continue;
      const dIJ = Math.hypot(rawNodes[j].x - rawNodes[i].x, rawNodes[j].z - rawNodes[i].z);
      for (let b = 0; b < nbrs.length; b++) {
        const k = nbrs[b];
        if (k === j || !adj[j].has(k)) continue;
        const dIK = Math.hypot(rawNodes[k].x - rawNodes[i].x, rawNodes[k].z - rawNodes[i].z);
        const dKJ = Math.hypot(rawNodes[j].x - rawNodes[k].x, rawNodes[j].z - rawNodes[k].z);
        if (dIK + dKJ <= dIJ * 1.12) {
          adj[i].delete(j);
          adj[j].delete(i);
          break;
        }
      }
    }
  }

  // Keep only connected components with >= 4 waypoints so isolated islands aren't used
  const visited = new Uint8Array(rawNodes.length);
  const validIndices: number[] = [];
  for (let i = 0; i < rawNodes.length; i++) {
    if (visited[i] || adj[i].size === 0) continue;
    const comp: number[] = [];
    const queue: number[] = [i];
    visited[i] = 1;
    while (queue.length > 0) {
      const curr = queue.shift()!;
      comp.push(curr);
      for (const nxt of adj[curr]) {
        if (!visited[nxt]) {
          visited[nxt] = 1;
          queue.push(nxt);
        }
      }
    }
    if (comp.length >= 4) {
      for (let c = 0; c < comp.length; c++) {
        validIndices.push(comp[c]);
      }
    }
  }

  validIndices.sort((a, b) => a - b);
  const remap = new Map<number, number>();
  validIndices.forEach((oldIdx, newIdx) => remap.set(oldIdx, newIdx));

  return validIndices.map((oldIdx, newIdx) => {
    const node = rawNodes[oldIdx];
    const neighbors = Array.from(adj[oldIdx])
      .map((n) => remap.get(n)!)
      .filter((n) => n !== undefined);

    let isCorner = neighbors.length >= 3;
    if (!isCorner && neighbors.length === 2) {
      const a = rawNodes[validIndices[neighbors[0]]];
      const b = rawNodes[validIndices[neighbors[1]]];
      const dax = a.x - node.x;
      const daz = a.z - node.z;
      const dbx = b.x - node.x;
      const dbz = b.z - node.z;
      const la = Math.hypot(dax, daz) || 1;
      const lb = Math.hypot(dbx, dbz) || 1;
      const dot = (dax * dbx + daz * dbz) / (la * lb);
      // Angle around 90 degrees -> corner waypoint
      if (Math.abs(dot) < 0.65) {
        isCorner = true;
      }
    }

    return {
      index: newIdx,
      x: node.x,
      z: node.z,
      neighbors,
      isCorner,
    };
  });
}

export class PedestrianSpawnerSystem {
  public readonly group = new THREE.Group();
  private readonly pedestrians: PedestreInstance[] = [];
  private readonly waypoints: SidewalkWaypoint[];
  private readonly assets: LoadedMissionaryAssets;
  private readonly colliders: WorldColliders;
  private readonly tracker: ResourceTracker;
  private readonly maxAnisotropy: number;
  private readonly castShadows: boolean;
  private readonly mobileLite: boolean;
  private readonly sharedTemplateGeometries = new Set<THREE.BufferGeometry>();

  private spawnTimer = 7.5; // First street spawn occurs ~2.5s into play, then every 10s
  private idCounter = 1;
  private activeSession: PedestrianEncounterSession | null = null;
  private activePedId: string | null = null;

  constructor(
    assets: LoadedMissionaryAssets,
    colliders: WorldColliders,
    tracker: ResourceTracker,
    maxAnisotropy: number,
    castShadows: boolean,
    mobileLite = false
  ) {
    this.group.name = 'street-pedestrians-spawner';
    this.assets = assets;
    this.colliders = colliders;
    this.tracker = tracker;
    this.maxAnisotropy = maxAnisotropy;
    this.castShadows = castShadows;
    this.mobileLite = mobileLite;

    assets.companionScene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh && mesh.geometry) {
        this.sharedTemplateGeometries.add(mesh.geometry);
      }
    });

    this.waypoints = buildSidewalkWaypointGraph(colliders);
    tracker.trackObject(this.group);
    tracker.trackCleanup(() => this.dispose());
  }

  private pickSpawnWaypoint(
    playerX: number,
    playerZ: number,
    companionX: number,
    companionZ: number
  ): SidewalkWaypoint | null {
    if (this.waypoints.length === 0) return null;

    let chosen: SidewalkWaypoint | null = null;
    let matches = 0;

    for (let i = 0; i < this.waypoints.length; i++) {
      const wp = this.waypoints[i];
      if (wp.neighbors.length === 0) continue;
      const dPlayer = Math.hypot(wp.x - playerX, wp.z - playerZ);
      const dComp = Math.hypot(wp.x - companionX, wp.z - companionZ);
      if (dPlayer < 20 || dPlayer > 46 || dComp < 16) continue;

      let tooCloseToOtherPed = false;
      for (let p = 0; p < this.pedestrians.length; p++) {
        const other = this.pedestrians[p];
        if (Math.hypot(wp.x - other.x, wp.z - other.z) < 14) {
          tooCloseToOtherPed = true;
          break;
        }
      }
      if (tooCloseToOtherPed) continue;

      matches++;
      if (Math.random() * matches < 1) {
        chosen = wp;
      }
    }

    if (chosen) return chosen;

    for (let attempt = 0; attempt < 30; attempt++) {
      const wp = this.waypoints[Math.floor(Math.random() * this.waypoints.length)];
      if (
        wp.neighbors.length > 0 &&
        Math.hypot(wp.x - playerX, wp.z - playerZ) >= 16 &&
        Math.hypot(wp.x - companionX, wp.z - companionZ) >= 14
      ) {
        return wp;
      }
    }
    return null;
  }

  private findNearestWaypointIndex(x: number, z: number): number {
    let bestIdx = -1;
    let bestDistSq = Infinity;
    for (let i = 0; i < this.waypoints.length; i++) {
      const wp = this.waypoints[i];
      const dSq = (wp.x - x) ** 2 + (wp.z - z) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private pickNextConnectedWaypoint(
    currentIdx: number,
    prevIdx: number,
    travelDirX: number,
    travelDirZ: number
  ): SidewalkWaypoint | null {
    const curr = this.waypoints[currentIdx];
    if (!curr || curr.neighbors.length === 0) return null;

    const candidates = curr.neighbors.filter((n) => n !== prevIdx);
    const pool = candidates.length > 0 ? candidates : curr.neighbors;

    // Weight continuing straight highest, turning corners medium, avoiding abrupt reversals
    let totalWeight = 0;
    const weights: number[] = [];
    for (let i = 0; i < pool.length; i++) {
      const nxt = this.waypoints[pool[i]];
      const dx = nxt.x - curr.x;
      const dz = nxt.z - curr.z;
      const len = Math.hypot(dx, dz) || 1;
      const dot = (dx / len) * travelDirX + (dz / len) * travelDirZ;
      const w = dot > 0.65 ? 2.5 : dot > -0.25 ? 1.15 : 0.2;
      weights.push(w);
      totalWeight += w;
    }

    let r = Math.random() * totalWeight;
    for (let i = 0; i < pool.length; i++) {
      r -= weights[i];
      if (r <= 0) {
        return this.waypoints[pool[i]];
      }
    }
    return this.waypoints[pool[pool.length - 1]];
  }

  private pickUniqueBrazilianName(): string {
    const activeNames = new Set(this.pedestrians.map((p) => p.name));
    const candidates = BRAZILIAN_NAMES.filter((n) => !activeNames.has(n));
    return pickRandom(candidates.length > 0 ? candidates : BRAZILIAN_NAMES);
  }

  private trySpawnPedestrian(
    playerX: number,
    playerZ: number,
    companionX: number,
    companionZ: number
  ): void {
    const startWp = this.pickSpawnWaypoint(playerX, playerZ, companionX, companionZ);
    if (!startWp || startWp.neighbors.length === 0) return;

    const nextIdx = pickRandom(startWp.neighbors);
    const nextWp = this.waypoints[nextIdx];
    if (!nextWp) return;

    const yaw = Math.atan2(nextWp.x - startWp.x, nextWp.z - startWp.z);
    const id = `ped_${Date.now().toString(36)}_${this.idCounter++}`;

    const ped = criarPedestre(
      this.assets,
      this.tracker,
      this.maxAnisotropy,
      this.castShadows,
      {
        id,
        name: this.pickUniqueBrazilianName(),
        x: startWp.x,
        z: startWp.z,
        yaw,
      },
      this.mobileLite
    );
    ped.prevWaypointIdx = startWp.index;
    ped.currentWaypointIdx = nextWp.index;
    ped.targetX = nextWp.x;
    ped.targetZ = nextWp.z;
    ped.y = this.colliders.groundHeightAt(ped.x, ped.z);
    ped.root.position.set(ped.x, ped.y, ped.z);

    this.group.add(ped.root);
    this.pedestrians.push(ped);
  }

  private disposePedestrianInstance(ped: PedestreInstance): void {
    ped.mixer.stopAllAction();
    ped.mixer.uncacheRoot(ped.model);
    this.tracker.disposeDetachedObject(ped.root, this.sharedTemplateGeometries);
    ped.root.clear();
    ped.root.removeFromParent();
  }

  private removePedestrianAt(index: number): void {
    const ped = this.pedestrians[index];
    if (!ped) return;
    if (ped.id === this.activePedId) return;
    this.disposePedestrianInstance(ped);
    this.pedestrians.splice(index, 1);
  }

  private updatePedestrianBlink(ped: PedestreInstance, dt: number): void {
    let blinkVal = 0;
    if (!ped.blinkActive) {
      ped.blinkTimer -= dt;
      if (ped.blinkTimer <= 0) {
        ped.blinkActive = true;
        ped.blinkProgress = 0;
      }
    }
    if (ped.blinkActive) {
      ped.blinkProgress += dt / 0.17;
      if (ped.blinkProgress >= 1) {
        ped.blinkActive = false;
        ped.blinkProgress = 0;
        ped.blinkTimer = 2.4 + Math.random() * 3.0;
      } else {
        const p = ped.blinkProgress;
        blinkVal =
          p < 0.38
            ? Math.sin((p / 0.38) * (Math.PI * 0.5))
            : Math.cos(((p - 0.38) / 0.62) * (Math.PI * 0.5));
      }
    }
    for (let i = 0; i < ped.morphMeshes.length; i++) {
      const m = ped.morphMeshes[i];
      if (m.mesh.morphTargetInfluences) {
        m.mesh.morphTargetInfluences[m.eyesClosedIdx] = blinkVal;
      }
    }
  }

  private applyPedestrianReactionPose(ped: PedestreInstance, dt: number): void {
    ped.dialogueTime += dt;
    ped.reactionTimer += dt;
    const t = ped.dialogueTime;
    const rt = ped.reactionTimer;
    const {
      neck,
      head,
      spine1,
      spine2,
      leftArm,
      leftForeArm,
      rightArm,
      rightForeArm,
      leftFingers,
      rightFingers,
    } = ped.rig;

    // Gentle relaxed finger curl in idle/conversation
    for (let i = 0; i < leftFingers.length; i++) {
      const seg = i % 3;
      const relax = seg === 0 ? 0.18 : seg === 1 ? 0.24 : 0.16;
      leftFingers[i].rotation.x = Math.max(leftFingers[i].rotation.x, relax);
    }
    for (let i = 0; i < rightFingers.length; i++) {
      const seg = i % 3;
      const relax = seg === 0 ? 0.18 : seg === 1 ? 0.24 : 0.16;
      rightFingers[i].rotation.x = Math.max(rightFingers[i].rotation.x, relax);
    }

    if (ped.reaction === 'positive') {
      // Envelope fades in smoothly (0.22s) and holds welcoming open gesture before settling
      const fadeIn = THREE.MathUtils.clamp(rt / 0.22, 0, 1);
      const fadeOut = THREE.MathUtils.clamp((ped.reactionDuration - rt) / 0.65, 0, 1);
      const env = fadeIn * fadeOut;
      const gestureAmt = fadeIn * THREE.MathUtils.lerp(0.38, 1.0, fadeOut);

      // Affirmative head nod (2.5 smooth nods)
      const nodPhase = Math.min(1, rt / 1.55);
      const nodDecay = Math.sin(nodPhase * Math.PI);
      const nodAngle = Math.sin(nodPhase * Math.PI * 5.0) * 0.21 * nodDecay;
      if (neck) neck.rotateX(nodAngle * 0.35);
      if (head) {
        head.rotateX(nodAngle * 0.72 + Math.sin(t * 1.5) * 0.025);
        head.rotateZ(0.04 * env);
      }

      // Subtle warm chest lift
      if (spine1) spine1.rotateX(-0.045 * gestureAmt);
      if (spine2) spine2.rotateX(-0.03 * gestureAmt);

      // Open welcoming arms gesture
      if (leftArm) {
        leftArm.rotateX(-0.28 * gestureAmt);
        leftArm.rotateZ(0.36 * gestureAmt);
      }
      if (leftForeArm) leftForeArm.rotateZ(0.74 * gestureAmt);
      if (rightArm) {
        rightArm.rotateX(-0.28 * gestureAmt);
        rightArm.rotateZ(-0.36 * gestureAmt);
      }
      if (rightForeArm) rightForeArm.rotateZ(-0.74 * gestureAmt);
      return;
    }

    if (ped.reaction === 'negative') {
      const fadeIn = THREE.MathUtils.clamp(rt / 0.22, 0, 1);
      const holdClosed = fadeIn * THREE.MathUtils.lerp(0.68, 1.0, THREE.MathUtils.clamp((ped.reactionDuration - rt) / 0.6, 0, 1));

      // Head shake in negation (smooth left-right shake during first 1.6s)
      const shakePhase = Math.min(1, rt / 1.65);
      const shakeEnv = Math.sin(shakePhase * Math.PI);
      const shakeYaw = Math.sin(shakePhase * Math.PI * 5.0) * 0.25 * shakeEnv;
      if (neck) neck.rotateY(shakeYaw * 0.32);
      if (head) {
        head.rotateY(shakeYaw * 0.78);
        head.rotateX(0.05 * holdClosed);
      }

      // Slight guarded torso lean back
      if (spine1) spine1.rotateX(0.065 * holdClosed);

      // Crossed arms defensive posture
      if (leftArm) {
        leftArm.rotateZ(0.42 * holdClosed);
        leftArm.rotateX(0.18 * holdClosed);
      }
      if (leftForeArm) {
        leftForeArm.rotateZ(1.16 * holdClosed);
        leftForeArm.rotateY(0.24 * holdClosed);
      }
      if (rightArm) {
        rightArm.rotateZ(-0.42 * holdClosed);
        rightArm.rotateX(0.18 * holdClosed);
      }
      if (rightForeArm) {
        rightForeArm.rotateZ(-1.16 * holdClosed);
        rightForeArm.rotateY(-0.24 * holdClosed);
      }
      return;
    }

    // Listening / Neutral: gentle attentive head sway & relaxed conversational arm motion
    const swayA = Math.sin(t * 1.55);
    const swayB = Math.cos(t * 1.15);
    if (neck) neck.rotateZ(swayB * 0.025);
    if (head) {
      head.rotateZ(swayB * 0.045);
      head.rotateX(Math.sin(t * 2.05) * 0.032 + 0.018);
      head.rotateY(Math.sin(t * 0.85) * 0.035);
    }
    if (leftArm) {
      leftArm.rotateX(-0.045 + swayA * 0.015);
      leftArm.rotateZ(0.035 + swayB * 0.028);
    }
    if (leftForeArm) leftForeArm.rotateZ(0.16 + swayA * 0.045);
    if (rightArm) {
      rightArm.rotateX(-0.045 - swayA * 0.015);
      rightArm.rotateZ(-0.035 - swayB * 0.028);
    }
    if (rightForeArm) rightForeArm.rotateZ(-0.16 - swayA * 0.045);
  }

  private isForwardSensorBlocked(
    ped: PedestreInstance,
    px: number,
    pz: number,
    dirX: number,
    dirZ: number,
    playerX: number,
    playerZ: number,
    companionX: number,
    companionZ: number,
    bikeX: number,
    bikeZ: number,
    isVehicleNear?: PedestrianVehicleProbe
  ): boolean {
    const probes = [0.75, 1.45, 2.1];
    for (let i = 0; i < probes.length; i++) {
      const sx = px + dirX * probes[i];
      const sz = pz + dirZ * probes[i];

      if (Math.hypot(sx - playerX, sz - playerZ) < 0.88) return true;
      if (Math.hypot(sx - companionX, sz - companionZ) < 0.86) return true;
      if (Math.hypot(sx - bikeX, sz - bikeZ) < 0.92) return true;
      if (isVehicleNear && isVehicleNear(sx, sz, 0.58)) return true;
      if (isPointBlocked(sx, sz, 0.36, this.colliders)) return true;

      const grid = this.colliders.spatialGrid;
      if (grid && grid.curbGrid) {
        const cell = queryGridCell(grid, sx, sz);
        if (!cell.valid || cell.curb === 1 || cell.car === 1) {
          return true;
        }
      }

      for (let j = 0; j < this.pedestrians.length; j++) {
        const other = this.pedestrians[j];
        if (other.id === ped.id) continue;
        if (Math.hypot(sx - other.x, sz - other.z) < 0.78) {
          return true;
        }
      }
    }
    return false;
  }

  public update(
    dt: number,
    playerX: number,
    playerZ: number,
    companionX: number,
    companionZ: number,
    isGameplayActive: boolean,
    bikeX = 9999,
    bikeZ = 9999,
    isVehicleNear?: PedestrianVehicleProbe
  ): void {
    const clampedDt = Math.min(0.05, Math.max(0.001, dt));

    if (isGameplayActive) {
      this.spawnTimer += clampedDt;
      if (this.spawnTimer >= SPAWN_INTERVAL_SEC) {
        this.spawnTimer = 0;
        if (this.pedestrians.length < MAX_ACTIVE_PEDESTRIANS) {
          this.trySpawnPedestrian(playerX, playerZ, companionX, companionZ);
        }
      }
    }

    for (let i = this.pedestrians.length - 1; i >= 0; i--) {
      const ped = this.pedestrians[i];
      if (!isGameplayActive && ped.state !== 'talking') {
        continue;
      }
      const distToPlayer = Math.hypot(ped.x - playerX, ped.z - playerZ);

      // Despawn pedestrians that drifted far away without engagement or after finishing happy walk
      if (
        isGameplayActive &&
        ((ped.state === 'walking' && !ped.engaged && distToPlayer > DESPAWN_DIST) ||
          (ped.state === 'happy_walk' && distToPlayer > HAPPY_DESPAWN_DIST))
      ) {
        this.removePedestrianAt(i);
        continue;
      }

      this.updatePedestrianBlink(ped, clampedDt);
      ped.retargetCooldown = Math.max(0, ped.retargetCooldown - clampedDt);

      let movingSpeed = 0;

      if (ped.state === 'talking') {
        const desiredYaw = Math.atan2(playerX - ped.x, playerZ - ped.z);
        ped.yaw = dampAngle(ped.yaw, desiredYaw, 8.8, clampedDt);

        // Execute subtle physical step-back on negative reaction
        if (ped.stepBackActive) {
          const bdx = ped.stepBackTargetX - ped.x;
          const bdz = ped.stepBackTargetZ - ped.z;
          const bDist = Math.hypot(bdx, bdz);
          if (bDist > 0.02) {
            const step = Math.min(bDist, 1.05 * clampedDt);
            const nx = ped.x + (bdx / bDist) * step;
            const nz = ped.z + (bdz / bDist) * step;
            if (
              !isPointBlocked(nx, nz, 0.36, this.colliders) &&
              isStrictSidewalkPoint(this.colliders, nx, nz, 0.25)
            ) {
              ped.x = nx;
              ped.z = nz;
              movingSpeed = 0.85;
            } else {
              ped.stepBackActive = false;
            }
          } else {
            ped.stepBackActive = false;
          }
        }
      } else {
        // Waypoint-based sidewalk navigation with smooth cornering
        const dxWp = ped.targetX - ped.x;
        const dzWp = ped.targetZ - ped.z;
        const distWp = Math.hypot(dxWp, dzWp);

        if (distWp < 0.92 && ped.currentWaypointIdx >= 0 && ped.retargetCooldown <= 0) {
          const travelDirX = distWp > 0.05 ? dxWp / distWp : Math.sin(ped.yaw);
          const travelDirZ = distWp > 0.05 ? dzWp / distWp : Math.cos(ped.yaw);
          const nextWp = this.pickNextConnectedWaypoint(
            ped.currentWaypointIdx,
            ped.prevWaypointIdx,
            travelDirX,
            travelDirZ
          );
          if (nextWp) {
            ped.prevWaypointIdx = ped.currentWaypointIdx;
            ped.currentWaypointIdx = nextWp.index;
            ped.targetX = nextWp.x;
            ped.targetZ = nextWp.z;
            ped.retargetCooldown = 0.25;
          }
        }

        // Compute lane direction toward active waypoint + optional lateral sidestep on sidewalk
        const toX = ped.targetX - ped.x;
        const toZ = ped.targetZ - ped.z;
        const distTarget = Math.hypot(toX, toZ);

        if (distTarget > 0.15) {
          const baseDirX = toX / distTarget;
          const baseDirZ = toZ / distTarget;
          const rightX = -baseDirZ;
          const rightZ = baseDirX;

          // Front obstacle sensor checks cars, Elders, bike, and other pedestrians ahead
          const straightBlocked = this.isForwardSensorBlocked(
            ped,
            ped.x,
            ped.z,
            baseDirX,
            baseDirZ,
            playerX,
            playerZ,
            companionX,
            companionZ,
            bikeX,
            bikeZ,
            isVehicleNear
          );

          let desiredOffset = 0;
          let canAdvance = true;
          let speedScale = 1.0;

          if (straightBlocked) {
            // Try gentle sidestep (+0.72m right or -0.72m left) strictly within the sidewalk
            const trySides: Array<1 | -1> =
              ped.lateralAvoidOffset < -0.1 ? [-1, 1] : [1, -1];
            let foundSidestep = false;

            for (let s = 0; s < trySides.length; s++) {
              const side = trySides[s];
              const off = side * 0.72;
              const testX = ped.x + rightX * off;
              const testZ = ped.z + rightZ * off;
              if (
                isStrictSidewalkPoint(this.colliders, testX, testZ, 0.35) &&
                !this.isForwardSensorBlocked(
                  ped,
                  testX,
                  testZ,
                  baseDirX,
                  baseDirZ,
                  playerX,
                  playerZ,
                  companionX,
                  companionZ,
                  bikeX,
                  bikeZ,
                  isVehicleNear
                )
              ) {
                desiredOffset = off;
                foundSidestep = true;
                speedScale = 0.86;
                break;
              }
            }

            if (!foundSidestep) {
              // Passage is blocked ahead (e.g. stopped car or Elders in front): wait politely
              canAdvance = false;
            }
          }

          ped.lateralAvoidOffset = THREE.MathUtils.damp(
            ped.lateralAvoidOffset,
            desiredOffset,
            desiredOffset !== 0 ? 6.0 : 2.8,
            clampedDt
          );

          const aimX = ped.targetX + rightX * ped.lateralAvoidOffset - ped.x;
          const aimZ = ped.targetZ + rightZ * ped.lateralAvoidOffset - ped.z;
          const aimLen = Math.hypot(aimX, aimZ) || 1;
          const moveDirX = aimX / aimLen;
          const moveDirZ = aimZ / aimLen;

          if (canAdvance) {
            const desiredYaw = Math.atan2(moveDirX, moveDirZ);
            ped.yaw = dampAngle(ped.yaw, desiredYaw, 5.4, clampedDt);

            const baseSpeed = ped.state === 'happy_walk' ? 1.66 : ped.speed;
            const activeSpeed = baseSpeed * speedScale;
            const step = Math.min(distTarget, activeSpeed * clampedDt);
            const nx = ped.x + moveDirX * step;
            const nz = ped.z + moveDirZ * step;

            if (
              !isPointBlocked(nx, nz, 0.34, this.colliders) &&
              isStrictSidewalkPoint(this.colliders, nx, nz, 0.32) &&
              !(isVehicleNear && isVehicleNear(nx, nz, 0.45))
            ) {
              ped.x = nx;
              ped.z = nz;
              movingSpeed = activeSpeed;
            }
          } else {
            // Look calmly forward along the sidewalk while yielding
            const desiredYaw = Math.atan2(baseDirX, baseDirZ);
            ped.yaw = dampAngle(ped.yaw, desiredYaw, 4.5, clampedDt);
          }
        }
      }

      ped.y = this.colliders.groundHeightAt(ped.x, ped.z);
      ped.root.position.set(ped.x, ped.y, ped.z);
      ped.root.rotation.y = ped.yaw;

      const targetWalk = movingSpeed > 0.15 ? 1 : 0;
      ped.walkWeight = THREE.MathUtils.damp(ped.walkWeight, targetWalk, 10.5, clampedDt);
      ped.walkAction.setEffectiveWeight(ped.walkWeight);
      ped.idleAction.setEffectiveWeight(1 - ped.walkWeight);
      ped.walkAction.setEffectiveTimeScale(
        THREE.MathUtils.clamp((movingSpeed || 1.35) / WALK_NATIVE_SPEED, 0.55, 1.35)
      );
      ped.mixer.update(clampedDt);

      if (ped.state === 'talking') {
        this.applyPedestrianReactionPose(ped, clampedDt);
      }
    }
  }

  public findNearestInteractable(
    px: number,
    pz: number,
    maxRadius = 3.6
  ): { id: string; name: string; distSq: number } | null {
    let best: { id: string; name: string; distSq: number } | null = null;
    let bestDistSq = maxRadius * maxRadius;

    for (let i = 0; i < this.pedestrians.length; i++) {
      const ped = this.pedestrians[i];
      if (ped.contactSaved || ped.finishedWithoutSave || ped.state === 'happy_walk') continue;
      const dx = px - ped.x;
      const dz = pz - ped.z;
      const dSq = dx * dx + dz * dz;
      if (dSq <= bestDistSq) {
        bestDistSq = dSq;
        best = { id: ped.id, name: ped.name, distSq: dSq };
      }
    }
    return best;
  }

  public getActivePedestrianPose(): {
    x: number;
    y: number;
    z: number;
    yaw: number;
    heightScale: number;
  } | null {
    if (!this.activePedId) return null;
    const ped = this.pedestrians.find((p) => p.id === this.activePedId);
    if (!ped) return null;
    return {
      x: ped.x,
      y: ped.y,
      z: ped.z,
      yaw: ped.yaw,
      heightScale: ped.heightScale,
    };
  }

  public openEncounter(
    pedId: string,
    _playerX: number,
    _playerZ: number
  ): PedestrianEncounterSession | null {
    const ped = this.pedestrians.find((p) => p.id === pedId);
    if (!ped || ped.contactSaved || ped.finishedWithoutSave) return null;

    ped.state = 'talking';
    ped.engaged = true;
    ped.reaction = 'listening';
    ped.reactionTimer = 0;
    ped.dialogueTime = 0;
    ped.stepBackActive = false;

    const currentChance = Math.round(
      calculateApproachSuccess(ped.npcProfile, getSpiritLevel())
    );
    ped.receptividade = currentChance;

    this.activePedId = ped.id;
    this.activeSession = {
      id: ped.id,
      name: ped.name,
      shirtColor: ped.shirtColor,
      pantsColor: ped.pantsColor,
      npcProfile: { ...ped.npcProfile },
      receptividadeInicial: ped.receptividadeInicial,
      receptividade: currentChance,
      necessidadeOculta: ped.necessidadeOculta,
      necessidadeDescoberta: ped.necessidadeDescoberta,
      turn: 1,
      speakerLine: ped.greeting,
      companionHint:
        'Ouça com Caridade, compartilhe Fé ou entregue um folheto antes de fazer o convite para a Lição 1.',
      reaction: 'listening',
      savedToAreaBook: false,
    };

    return { ...this.activeSession, npcProfile: { ...this.activeSession.npcProfile } };
  }

  public applyApproach(choice: PedestrianApproachChoice): PedestrianEncounterSession | null {
    if (!this.activeSession || !this.activePedId || this.activeSession.turn !== 1) {
      return this.activeSession
        ? { ...this.activeSession, npcProfile: { ...this.activeSession.npcProfile } }
        : null;
    }

    const ped = this.pedestrians.find((p) => p.id === this.activePedId);
    if (!ped) return null;

    let positiveGesture = false;
    let guardedGesture = false;

    if (choice === 'caridade') {
      ped.necessidadeDescoberta = true;
      ped.npcProfile.resistencia = Math.max(0, ped.npcProfile.resistencia - 6);
      ped.npcProfile.testemunhoCristo = Math.min(100, ped.npcProfile.testemunhoCristo + 3);
      positiveGesture = true;

      const needLine =
        ped.necessidadeOculta === 'Família'
          ? 'Obrigado por perguntarem! Na verdade, tenho me preocupado bastante com a harmonia e união da minha família ultimamente.'
          : ped.necessidadeOculta === 'Propósito'
            ? 'Que gentileza ouvir! Tenho sentido falta de um propósito mais claro para as minhas escolhas e o futuro.'
            : 'Sabe, vocês parecem tão tranquilos... Ando precisando muito de mais paz no coração em meio à correria.';

      this.activeSession.speakerLine = needLine;
      this.activeSession.companionHint =
        'Você descobriu a necessidade real e reduziu a resistência. Confira a Sintonia Espiritual para o convite (-10 Espírito).';
    } else if (choice === 'fe') {
      ped.npcProfile.testemunhoCristo = Math.min(100, ped.npcProfile.testemunhoCristo + 6);
      ped.npcProfile.resistencia = Math.max(0, ped.npcProfile.resistencia - 3);
      positiveGesture = true;
      this.activeSession.speakerLine =
        'Bonita mensagem! Acreditar que Deus se importa com cada pessoa traz mesmo um alento diferente para o dia.';
      this.activeSession.companionHint =
        'O testemunho de Cristo tocou o coração! Observe o anel de Sintonia Espiritual antes de confirmar o convite.';
    } else {
      const openEnough = ped.npcProfile.receptividadeBase >= 0.34;
      if (openEnough) {
        ped.npcProfile.testemunhoCristo = Math.min(100, ped.npcProfile.testemunhoCristo + 2);
        positiveGesture = true;
      } else {
        ped.npcProfile.resistencia = Math.min(40, ped.npcProfile.resistencia + 4);
        guardedGesture = true;
      }
      this.activeSession.speakerLine = openEnough
        ? 'Ah, um folheto da Igreja? Posso dar uma olhada sim, obrigado pela atenção!'
        : 'Olha, agradeço, mas normalmente não costumo parar para folhetos na rua. Estou com um pouco de pressa.';
      this.activeSession.companionHint = openEnough
        ? 'A abordagem direta foi aceita. Veja a Sintonia Espiritual e decida se deseja convidar agora.'
        : 'A abordagem direta encontrou resistência. Observe a Sintonia Espiritual antes de arriscar o convite.';
    }

    if (positiveGesture) {
      ped.reaction = 'positive';
      ped.reactionDuration = 2.5;
      ped.stepBackActive = false;
    } else if (guardedGesture) {
      ped.reaction = 'negative';
      ped.reactionDuration = 2.9;
      const stepDist = 0.36;
      const candX = ped.x - Math.sin(ped.yaw) * stepDist;
      const candZ = ped.z - Math.cos(ped.yaw) * stepDist;
      if (!isPointBlocked(candX, candZ, 0.36, this.colliders)) {
        ped.stepBackActive = true;
        ped.stepBackTargetX = candX;
        ped.stepBackTargetZ = candZ;
      } else {
        ped.stepBackActive = false;
      }
    } else {
      ped.reaction = 'listening';
    }
    ped.reactionTimer = 0;

    const updatedChance = Math.round(
      calculateApproachSuccess(ped.npcProfile, getSpiritLevel())
    );
    ped.receptividade = updatedChance;

    this.activeSession.npcProfile = { ...ped.npcProfile };
    this.activeSession.receptividade = updatedChance;
    this.activeSession.necessidadeDescoberta = ped.necessidadeDescoberta;
    this.activeSession.approachUsed = choice;
    this.activeSession.reaction = ped.reaction;
    this.activeSession.turn = 2;

    return { ...this.activeSession, npcProfile: { ...this.activeSession.npcProfile } };
  }

  public confirmLesson1Visit(): PedestrianEncounterSession | null {
    if (!this.activeSession || !this.activePedId || this.activeSession.turn === 3) {
      return null;
    }
    const ped = this.pedestrians.find((p) => p.id === this.activePedId);
    if (!ped) return null;

    const spiritBefore = getSpiritLevel();
    const finalChance = calculateApproachSuccess(ped.npcProfile, spiritBefore);
    consumeSpiritForApproach();

    const accepted = Math.random() * 100 <= finalChance;
    ped.receptividade = Math.round(finalChance);

    if (accepted) {
      ped.contactSaved = true;
      ped.npcProfile.testemunhoCristo = Math.min(100, ped.npcProfile.testemunhoCristo + 15);
      ped.reaction = 'positive';
      ped.reactionDuration = 2.6;
      ped.reactionTimer = 0;
      ped.stepBackActive = false;

      this.activeSession = {
        ...this.activeSession,
        npcProfile: { ...ped.npcProfile },
        receptividade: Math.round(finalChance),
        turn: 3,
        attemptOutcome: 'accepted',
        rolledChance: Math.round(finalChance),
        savedToAreaBook: true,
        reaction: 'positive',
        speakerLine:
          'Combinado, Élderes! Gostei muito da conversa — podem anotar meu contato para a Lição 1.',
        companionHint: `Convite aceito (${Math.round(finalChance)}% de sintonia · -10 Espírito). Contato salvo em Pesquisadores e Planejador.`,
      };
    } else {
      ped.finishedWithoutSave = true;
      ped.reaction = 'negative';
      ped.reactionDuration = 2.9;
      ped.reactionTimer = 0;
      const stepDist = 0.36;
      const candX = ped.x - Math.sin(ped.yaw) * stepDist;
      const candZ = ped.z - Math.cos(ped.yaw) * stepDist;
      if (!isPointBlocked(candX, candZ, 0.36, this.colliders)) {
        ped.stepBackActive = true;
        ped.stepBackTargetX = candX;
        ped.stepBackTargetZ = candZ;
      } else {
        ped.stepBackActive = false;
      }

      this.activeSession = {
        ...this.activeSession,
        npcProfile: { ...ped.npcProfile },
        receptividade: Math.round(finalChance),
        turn: 3,
        attemptOutcome: 'rejected',
        rolledChance: Math.round(finalChance),
        savedToAreaBook: false,
        reaction: 'negative',
        speakerLine:
          'Agradeço muito o convite de vocês, mas prefiro não marcar nenhuma visita agora. Tenham um bom dia!',
        companionHint: `Convite recusado (${Math.round(finalChance)}% de sintonia · -10 Espírito). Use Oração Mental (Q) para renovar o Espírito.`,
      };
    }

    return { ...this.activeSession, npcProfile: { ...this.activeSession.npcProfile } };
  }

  public closeEncounter(): void {
    if (this.activePedId) {
      const ped = this.pedestrians.find((p) => p.id === this.activePedId);
      if (ped) {
        if (ped.contactSaved) {
          ped.state = 'happy_walk';
          const nearestIdx =
            ped.currentWaypointIdx >= 0
              ? ped.currentWaypointIdx
              : this.findNearestWaypointIndex(ped.x, ped.z);
          if (nearestIdx >= 0) {
            const nextWp = this.pickNextConnectedWaypoint(
              nearestIdx,
              ped.prevWaypointIdx,
              Math.sin(ped.yaw),
              Math.cos(ped.yaw)
            );
            if (nextWp) {
              ped.prevWaypointIdx = nearestIdx;
              ped.currentWaypointIdx = nextWp.index;
              ped.targetX = nextWp.x;
              ped.targetZ = nextWp.z;
            }
          }
        } else {
          if (this.activeSession && this.activeSession.turn >= 2) {
            ped.finishedWithoutSave = true;
          }
          ped.state = 'walking';
        }
      }
    }
    this.activeSession = null;
    this.activePedId = null;
  }

  public getActiveSession(): PedestrianEncounterSession | null {
    return this.activeSession
      ? { ...this.activeSession, npcProfile: { ...this.activeSession.npcProfile } }
      : null;
  }

  public dispose(): void {
    for (let i = 0; i < this.pedestrians.length; i++) {
      this.disposePedestrianInstance(this.pedestrians[i]);
    }
    this.pedestrians.length = 0;
    this.activeSession = null;
    this.activePedId = null;
    this.group.clear();
    this.group.removeFromParent();
  }
}
