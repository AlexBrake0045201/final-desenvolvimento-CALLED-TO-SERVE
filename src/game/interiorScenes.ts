import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { LoadedMissionaryAssets } from './character';
import { applySeatedPose, collectCyclingBoneRig, CyclingBoneRig } from './cyclingPose';
import { WorldColliders } from './types';

export interface InteriorSceneState {
  group: THREE.Group;
  houseGroup: THREE.Group;
  baptismGroup: THREE.Group;
  houseColliders: WorldColliders;
  baptismColliders: WorldColliders;
  chairSlots: ReadonlyArray<{ x: number; z: number; yaw: number; seatY: number }>;
  researcherLookTarget: THREE.Vector3;
  spawnPos: { x: number; z: number; yaw: number };
  companionSpawnPos: { x: number; z: number; yaw: number };
  baptismPlayerPose: { x: number; z: number; yaw: number };
  baptismCompanionPose: { x: number; z: number; yaw: number };
  setMode: (mode: 'outdoor' | 'house_interior' | 'baptism_room', isBaptismWhite?: boolean) => void;
  setChairsHighlighted: (highlighted: boolean) => void;
  isNearChairs: (x: number, z: number) => boolean;
  update: (dt: number, elapsed: number, mode: 'outdoor' | 'house_interior' | 'baptism_room') => void;
  dispose: () => void;
}

const HOUSE_HALF_W = 3.55;
const HOUSE_HALF_D = 3.05;
const BAPTISM_HALF_W = 4.2;
const BAPTISM_HALF_D = 4.2;

export function createInteriorScenes(
  assets: LoadedMissionaryAssets,
  mobileLite: boolean
): InteriorSceneState {
  const root = new THREE.Group();
  root.name = 'cts-interior-scenes';
  root.visible = false;

  const houseGroup = new THREE.Group();
  houseGroup.name = 'house-living-room';
  houseGroup.visible = false;
  root.add(houseGroup);

  const baptismGroup = new THREE.Group();
  baptismGroup.name = 'chapel-baptism-room';
  baptismGroup.visible = false;
  root.add(baptismGroup);

  const disposables: Array<() => void> = [];
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(() => g.dispose());
    return g;
  };
  const makeMat = (opts: {
    color: number;
    roughness?: number;
    emissive?: number;
    emissiveIntensity?: number;
    transparent?: boolean;
    opacity?: number;
    side?: THREE.Side;
  }) => {
    const m = mobileLite
      ? new THREE.MeshLambertMaterial({
          color: opts.color,
          emissive: opts.emissive ?? 0x000000,
          emissiveIntensity: opts.emissiveIntensity ?? 0,
          transparent: Boolean(opts.transparent),
          opacity: opts.opacity ?? 1,
          side: opts.side ?? THREE.FrontSide,
        })
      : new THREE.MeshStandardMaterial({
          color: opts.color,
          roughness: opts.roughness ?? 0.78,
          metalness: 0.04,
          emissive: opts.emissive ?? 0x000000,
          emissiveIntensity: opts.emissiveIntensity ?? 0,
          transparent: Boolean(opts.transparent),
          opacity: opts.opacity ?? 1,
          side: opts.side ?? THREE.FrontSide,
        });
    disposables.push(() => m.dispose());
    return m;
  };

  // =========================================================================
  // 1. COZY HOUSE LIVING ROOM (house_interior)
  // =========================================================================
  const wallCreamMat = makeMat({ color: 0xefe7d8, roughness: 0.88 });
  const trimWhiteMat = makeMat({ color: 0xf7f3ec, roughness: 0.68 });
  const woodFloorMat = makeMat({ color: 0x9c6e46, roughness: 0.64 });
  const darkWoodMat = makeMat({ color: 0x5c3c24, roughness: 0.58 });
  const rugMat = makeMat({ color: 0xc9b597, roughness: 0.92 });
  const rugBorderMat = makeMat({ color: 0x8d5b42, roughness: 0.9 });
  const sofaFabricMat = makeMat({ color: 0x546978, roughness: 0.85 });
  const cushionMat = makeMat({ color: 0xd9a86c, roughness: 0.82 });
  const chairFabricMat = makeMat({ color: 0x738273, roughness: 0.84 });
  const windowGlowMat = makeMat({
    color: 0xdff2ff,
    emissive: 0xffe4b8,
    emissiveIntensity: 0.65,
  });
  const doorWoodMat = makeMat({ color: 0x6f472a, roughness: 0.6 });
  const bookMat = makeMat({ color: 0x1e3a6d, roughness: 0.5 });
  const chairGlowMat = new THREE.MeshBasicMaterial({
    color: 0xf5b942,
    transparent: true,
    opacity: 0.55,
    side: THREE.DoubleSide,
  });
  disposables.push(() => chairGlowMat.dispose());

  // Floor & ceiling
  const hFloor = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(HOUSE_HALF_W * 2, 0.12, HOUSE_HALF_D * 2)),
    woodFloorMat
  );
  hFloor.position.set(0, -0.06, 0);
  hFloor.receiveShadow = !mobileLite;
  houseGroup.add(hFloor);

  const hCeiling = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(HOUSE_HALF_W * 2, 0.1, HOUSE_HALF_D * 2)),
    trimWhiteMat
  );
  hCeiling.position.set(0, 3.05, 0);
  houseGroup.add(hCeiling);

  // Walls (N, S, E, W)
  const wallH = 3.0;
  const backWall = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(HOUSE_HALF_W * 2, wallH, 0.14)),
    wallCreamMat
  );
  backWall.position.set(0, wallH * 0.5, -HOUSE_HALF_D);
  houseGroup.add(backWall);

  const frontWall = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(HOUSE_HALF_W * 2, wallH, 0.14)),
    wallCreamMat
  );
  frontWall.position.set(0, wallH * 0.5, HOUSE_HALF_D);
  houseGroup.add(frontWall);

  const leftWall = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.14, wallH, HOUSE_HALF_D * 2)),
    wallCreamMat
  );
  leftWall.position.set(-HOUSE_HALF_W, wallH * 0.5, 0);
  houseGroup.add(leftWall);

  const rightWall = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.14, wallH, HOUSE_HALF_D * 2)),
    wallCreamMat
  );
  rightWall.position.set(HOUSE_HALF_W, wallH * 0.5, 0);
  houseGroup.add(rightWall);

  // Sunlit window on left wall
  const winFrame = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.12, 1.35, 1.8)), trimWhiteMat);
  winFrame.position.set(-HOUSE_HALF_W + 0.08, 1.68, -0.4);
  houseGroup.add(winFrame);

  const winGlass = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.06, 1.15, 1.56)), windowGlowMat);
  winGlass.position.set(-HOUSE_HALF_W + 0.12, 1.68, -0.4);
  houseGroup.add(winGlass);

  // Interior entrance door on front wall (+Z)
  const entryDoor = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.98, 2.18, 0.1)), doorWoodMat);
  entryDoor.position.set(0, 1.09, HOUSE_HALF_D - 0.08);
  houseGroup.add(entryDoor);

  const welcomeMat = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.1, 0.02, 0.6)), rugBorderMat);
  welcomeMat.position.set(0, 0.01, HOUSE_HALF_D - 0.52);
  houseGroup.add(welcomeMat);

  // Central woven living-room rug
  const rugBorder = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.8, 0.016, 2.9)), rugBorderMat);
  rugBorder.position.set(0, 0.008, -0.45);
  houseGroup.add(rugBorder);
  const rugInner = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.45, 0.02, 2.55)), rugMat);
  rugInner.position.set(0, 0.012, -0.45);
  houseGroup.add(rugInner);

  // Central Sofa at Z = -1.68 facing +Z
  const sofaBase = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.25, 0.34, 0.86)), sofaFabricMat);
  sofaBase.position.set(0, 0.25, -1.68);
  houseGroup.add(sofaBase);

  const sofaBack = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.25, 0.62, 0.22)), sofaFabricMat);
  sofaBack.position.set(0, 0.62, -2.02);
  houseGroup.add(sofaBack);

  for (const sx of [-1.02, 1.02]) {
    const arm = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.22, 0.52, 0.86)), sofaFabricMat);
    arm.position.set(sx, 0.4, -1.68);
    houseGroup.add(arm);
  }
  const throwPillowL = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.32, 0.28, 0.14)), cushionMat);
  throwPillowL.position.set(-0.72, 0.54, -1.82);
  throwPillowL.rotation.z = 0.18;
  houseGroup.add(throwPillowL);

  // Low wooden coffee table between sofa and chairs
  const tableTop = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.12, 0.06, 0.56)), darkWoodMat);
  tableTop.position.set(0, 0.42, -0.52);
  houseGroup.add(tableTop);
  for (const lx of [-0.46, 0.46]) {
    for (const lz of [-0.72, -0.32]) {
      const leg = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.06, 0.4, 0.06)), darkWoodMat);
      leg.position.set(lx, 0.2, lz);
      houseGroup.add(leg);
    }
  }
  // Book of Mormon prop on coffee table
  const bomProp = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.22, 0.04, 0.16)), bookMat);
  bomProp.position.set(0.05, 0.47, -0.52);
  bomProp.rotation.y = 0.22;
  houseGroup.add(bomProp);

  // Two chairs facing the sofa (Z = +0.58)
  const chairSlots: ReadonlyArray<{ x: number; z: number; yaw: number; seatY: number }> = [
    { x: -0.78, z: 0.58, yaw: Math.PI - 0.15, seatY: 0.46 },
    { x: 0.78, z: 0.58, yaw: Math.PI + 0.15, seatY: 0.46 },
  ];
  const chairGlowRings: THREE.Mesh[] = [];

  for (const slot of chairSlots) {
    const chairGroup = new THREE.Group();
    chairGroup.position.set(slot.x, 0, slot.z);
    chairGroup.rotation.y = slot.yaw;

    const seat = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.56, 0.08, 0.54)), chairFabricMat);
    seat.position.set(0, 0.44, 0);
    chairGroup.add(seat);

    const backrest = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.56, 0.5, 0.08)), chairFabricMat);
    backrest.position.set(0, 0.72, -0.23);
    chairGroup.add(backrest);

    for (const lx of [-0.23, 0.23]) {
      for (const lz of [-0.22, 0.22]) {
        const leg = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.05, 0.42, 0.05)), darkWoodMat);
        leg.position.set(lx, 0.21, lz);
        chairGroup.add(leg);
      }
    }
    houseGroup.add(chairGroup);

    const glowRing = new THREE.Mesh(trackGeo(new THREE.RingGeometry(0.36, 0.48, 24)), chairGlowMat);
    glowRing.rotation.x = -Math.PI / 2;
    glowRing.position.set(slot.x, 0.03, slot.z);
    houseGroup.add(glowRing);
    chairGlowRings.push(glowRing);
  }

  // Framed wall art above sofa
  const frameOuter = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.1, 0.78, 0.06)), darkWoodMat);
  frameOuter.position.set(0, 1.78, -HOUSE_HALF_D + 0.1);
  houseGroup.add(frameOuter);
  const frameInner = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.92, 0.6, 0.07)), cushionMat);
  frameInner.position.set(0, 1.78, -HOUSE_HALF_D + 0.105);
  houseGroup.add(frameInner);

  // Side bookshelf on right wall
  const shelf = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.38, 1.55, 1.25)), darkWoodMat);
  shelf.position.set(HOUSE_HALF_W - 0.28, 0.78, -1.65);
  houseGroup.add(shelf);

  // Seated Researcher NPC on the central sofa
  const researcherRoot = new THREE.Group();
  researcherRoot.position.set(0, 0, -1.52);
  researcherRoot.rotation.y = 0;
  const researcherModel = SkeletonUtils.clone(assets.companionScene);
  researcherModel.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = false;
    mesh.receiveShadow = !mobileLite;
    mesh.frustumCulled = false;
    if (mobileLite) {
      const orig = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
      const lm = new THREE.MeshLambertMaterial({
        map: orig?.map ?? null,
        color: 0xe9dfd5,
      });
      disposables.push(() => lm.dispose());
      mesh.material = lm;
    }
  });
  researcherRoot.add(researcherModel);
  houseGroup.add(researcherRoot);

  const researcherMixer = new THREE.AnimationMixer(researcherModel);
  const researcherIdle = researcherMixer.clipAction(assets.clips.idleCalm);
  researcherIdle.play();
  const researcherRig: CyclingBoneRig = collectCyclingBoneRig(researcherModel);
  disposables.push(() => researcherMixer.stopAllAction());

  // =========================================================================
  // 2. CHAPEL BAPTISMAL FONT ROOM (baptism_room)
  // =========================================================================
  const bapFloorMat = makeMat({ color: 0x456075, roughness: 0.88 });
  const bapWallMat = makeMat({ color: 0xf4efe6, roughness: 0.84 });
  const marbleTileMat = makeMat({ color: 0xe6dfd3, roughness: 0.42 });
  const oakWoodMat = makeMat({ color: 0x6f4a2e, roughness: 0.62 });
  const waterMat = makeMat({
    color: 0x5cc4ec,
    roughness: 0.16,
    emissive: 0x267fa8,
    emissiveIntensity: 0.35,
    transparent: true,
    opacity: 0.78,
    side: THREE.DoubleSide,
  });
  const goldTrimMat = makeMat({
    color: 0xe8bd66,
    roughness: 0.35,
    emissive: 0xc28a24,
    emissiveIntensity: 0.35,
  });

  const bFloor = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(BAPTISM_HALF_W * 2, 0.12, BAPTISM_HALF_D * 2)),
    bapFloorMat
  );
  bFloor.position.set(0, -0.06, 0);
  baptismGroup.add(bFloor);

  const bCeiling = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(BAPTISM_HALF_W * 2, 0.1, BAPTISM_HALF_D * 2)),
    trimWhiteMat
  );
  bCeiling.position.set(0, 3.45, 0);
  baptismGroup.add(bCeiling);

  const bWallH = 3.4;
  const bBack = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(BAPTISM_HALF_W * 2, bWallH, 0.14)), bapWallMat);
  bBack.position.set(0, bWallH * 0.5, -BAPTISM_HALF_D);
  baptismGroup.add(bBack);

  const bFront = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(BAPTISM_HALF_W * 2, bWallH, 0.14)), bapWallMat);
  bFront.position.set(0, bWallH * 0.5, BAPTISM_HALF_D);
  baptismGroup.add(bFront);

  const bLeft = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.14, bWallH, BAPTISM_HALF_D * 2)), bapWallMat);
  bLeft.position.set(-BAPTISM_HALF_W, bWallH * 0.5, 0);
  baptismGroup.add(bLeft);

  const bRight = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.14, bWallH, BAPTISM_HALF_D * 2)), bapWallMat);
  bRight.position.set(BAPTISM_HALF_W, bWallH * 0.5, 0);
  baptismGroup.add(bRight);

  // Raised marble baptismal font surround centered at Z = -1.25
  const fontDeck = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.4, 0.42, 2.5)), marbleTileMat);
  fontDeck.position.set(0, 0.21, -1.25);
  baptismGroup.add(fontDeck);

  // Font basin rim walls around translucent blue water
  const rimFront = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.6, 0.34, 0.18)), marbleTileMat);
  rimFront.position.set(0, 0.58, -0.24);
  baptismGroup.add(rimFront);
  const rimBack = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.6, 0.34, 0.18)), marbleTileMat);
  rimBack.position.set(0, 0.58, -2.26);
  baptismGroup.add(rimBack);
  const rimLeft = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.18, 0.34, 2.1)), marbleTileMat);
  rimLeft.position.set(-1.21, 0.58, -1.25);
  baptismGroup.add(rimLeft);
  const rimRight = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.18, 0.34, 2.1)), marbleTileMat);
  rimRight.position.set(1.21, 0.58, -1.25);
  baptismGroup.add(rimRight);

  // Translucent blue water plane inside font
  const waterSurface = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(2.24, 1.84)), waterMat);
  waterSurface.rotation.x = -Math.PI / 2;
  waterSurface.position.set(0, 0.62, -1.25);
  baptismGroup.add(waterSurface);

  // Steps leading up to font platform
  const step1 = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.2, 0.2, 0.45)), marbleTileMat);
  step1.position.set(0, 0.1, 0.2);
  baptismGroup.add(step1);

  // Guest chapel pews / bench
  const guestBench = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.1, 0.46, 0.55)), oakWoodMat);
  guestBench.position.set(0, 0.23, 2.05);
  baptismGroup.add(guestBench);
  const guestBack = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.1, 0.5, 0.1)), oakWoodMat);
  guestBack.position.set(0, 0.66, 2.28);
  baptismGroup.add(guestBack);

  // Back wall golden Christus symbol / framed artwork
  const altarFrame = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.4, 1.85, 0.08)), goldTrimMat);
  altarFrame.position.set(0, 2.05, -BAPTISM_HALF_D + 0.1);
  baptismGroup.add(altarFrame);
  const altarCanvas = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.22, 1.66, 0.09)), windowGlowMat);
  altarCanvas.position.set(0, 2.05, -BAPTISM_HALF_D + 0.11);
  baptismGroup.add(altarCanvas);

  // Candidate figure standing joyfully in white baptismal robe near font
  const candidateRoot = new THREE.Group();
  candidateRoot.position.set(0.32, 0.22, -1.25);
  candidateRoot.rotation.y = 0.25;
  const candidateModel = SkeletonUtils.clone(assets.companionScene);
  const whiteRobeMat = makeMat({ color: 0xf7f8fa, roughness: 0.72 });
  candidateModel.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    // Tint outfit clean white while preserving head/skin if separate
    if (mesh.name.toLowerCase().includes('body') || mesh.name.toLowerCase().includes('shirt') || mesh.name.toLowerCase().includes('suit') || mesh.name.toLowerCase().includes('pant')) {
      mesh.material = whiteRobeMat;
    } else if (mobileLite) {
      const orig = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
      const lm = new THREE.MeshLambertMaterial({ map: orig?.map ?? null, color: 0xf8f9fc });
      disposables.push(() => lm.dispose());
      mesh.material = lm;
    }
  });
  candidateRoot.add(candidateModel);
  baptismGroup.add(candidateRoot);

  const candidateMixer = new THREE.AnimationMixer(candidateModel);
  candidateMixer.clipAction(assets.clips.idleCalm).play();
  disposables.push(() => candidateMixer.stopAllAction());

  // Lightweight indoor WorldColliders
  const houseColliders: WorldColliders = {
    aabbs: [
      // Sofa
      { id: 'int_sofa', minX: -1.25, maxX: 1.25, minZ: -2.18, maxZ: -1.16, maxY: 1.0, kind: 'prop' },
      // Coffee table
      { id: 'int_table', minX: -0.62, maxX: 0.62, minZ: -0.84, maxZ: -0.2, maxY: 0.6, kind: 'prop' },
      // Bookshelf
      { id: 'int_shelf', minX: 2.95, maxX: 3.55, minZ: -2.35, maxZ: -0.95, maxY: 1.6, kind: 'prop' },
    ],
    circles: [],
    roads: [],
    sidewalks: [],
    trees: [],
    worldBounds: {
      minX: -HOUSE_HALF_W + 0.35,
      maxX: HOUSE_HALF_W - 0.35,
      minZ: -HOUSE_HALF_D + 0.35,
      maxZ: HOUSE_HALF_D - 0.35,
    },
    groundHeightAt: () => 0,
  };

  const baptismColliders: WorldColliders = {
    aabbs: [
      { id: 'bap_font', minX: -1.75, maxX: 1.75, minZ: -2.5, maxZ: -0.05, maxY: 0.9, kind: 'prop' },
      { id: 'bap_bench', minX: -1.65, maxX: 1.65, minZ: 1.72, maxZ: 2.4, maxY: 1.0, kind: 'prop' },
    ],
    circles: [],
    roads: [],
    sidewalks: [],
    trees: [],
    worldBounds: {
      minX: -BAPTISM_HALF_W + 0.4,
      maxX: BAPTISM_HALF_W - 0.4,
      minZ: -BAPTISM_HALF_D + 0.4,
      maxZ: BAPTISM_HALF_D - 0.4,
    },
    groundHeightAt: () => 0,
  };

  return {
    group: root,
    houseGroup,
    baptismGroup,
    houseColliders,
    baptismColliders,
    chairSlots,
    researcherLookTarget: new THREE.Vector3(0, 1.15, -1.52),
    spawnPos: { x: -0.48, z: 2.15, yaw: Math.PI },
    companionSpawnPos: { x: 0.48, z: 2.15, yaw: Math.PI },
    baptismPlayerPose: { x: -1.68, z: 0.65, yaw: Math.PI * 0.72 },
    baptismCompanionPose: { x: 1.68, z: 0.65, yaw: -Math.PI * 0.72 },
    setMode: (mode) => {
      if (mode === 'outdoor') {
        root.visible = false;
        houseGroup.visible = false;
        baptismGroup.visible = false;
      } else if (mode === 'house_interior') {
        root.visible = true;
        houseGroup.visible = true;
        baptismGroup.visible = false;
      } else {
        root.visible = true;
        houseGroup.visible = false;
        baptismGroup.visible = true;
      }
    },
    setChairsHighlighted: (highlighted) => {
      for (let i = 0; i < chairGlowRings.length; i++) {
        chairGlowRings[i].visible = highlighted;
      }
    },
    isNearChairs: (x, z) => z <= 1.32 && z >= -0.2 && Math.abs(x) <= 1.72,
    update: (dt, elapsed, mode) => {
      if (mode === 'house_interior') {
        researcherMixer.update(dt);
        applySeatedPose(researcherRig, researcherRoot, 0.42, elapsed);
        const pulse = 0.35 + Math.sin(elapsed * 3.4) * 0.22;
        chairGlowMat.opacity = pulse;
      } else if (mode === 'baptism_room') {
        candidateMixer.update(dt);
        waterSurface.position.y = 0.62 + Math.sin(elapsed * 2.1) * 0.014;
      }
    },
    dispose: () => {
      root.removeFromParent();
      for (const d of disposables) d();
    },
  };
}
