import * as THREE from 'three';
import { WorldTextureSet } from './textures';
import {
  AABBCollider,
  CircleCollider,
  RoadRect,
  SidewalkRect,
  TreePoint,
  WorldColliders,
} from './types';

interface BuildingSpec {
  id: string;
  cx: number;
  cz: number;
  w: number;
  d: number;
  h: number;
  wallColor: number;
  trimColor?: number;
  roofStyle: 'gable' | 'hip' | 'flat';
  useBrick?: boolean;
  isShop?: boolean;
  shopColor?: number;
  hasBalcony?: boolean;
  facingDir: 'N' | 'S' | 'E' | 'W';
}

interface WallSpec {
  id: string;
  cx: number;
  cz: number;
  w: number;
  d: number;
  h: number;
  color: number;
  useBrick?: boolean;
}

export interface BuiltWorld {
  group: THREE.Group;
  colliders: WorldColliders;
  dispose: () => void;
}

export function buildSaoPauloWorld(textures: WorldTextureSet): BuiltWorld {
  const group = new THREE.Group();
  const aabbs: AABBCollider[] = [];
  const circles: CircleCollider[] = [];
  const trees: TreePoint[] = [];
  const disposables: Array<{ dispose: () => void }> = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };

  // Road definitions (asphalt at y = 0)
  const roads: RoadRect[] = [
    // Main North-South Avenue (Rua Domingos de Morais)
    { minX: -5.5, maxX: 5.5, minZ: -50, maxZ: 50 },
    // Main East-West Street (Rua Vergueiro)
    { minX: -50, maxX: 50, minZ: -5.5, maxZ: 5.5 },
    // Outer loop streets
    { minX: -49, maxX: -39, minZ: -49, maxZ: 49 },
    { minX: 39, maxX: 49, minZ: -49, maxZ: 49 },
    { minX: -49, maxX: 49, minZ: -49, maxZ: -39 },
    { minX: -49, maxX: 49, minZ: 39, maxZ: 49 },
  ];

  const sidewalks: SidewalkRect[] = [
    { minX: -39, maxX: -5.5, minZ: -39, maxZ: -5.5, kind: 'sidewalk' },
    { minX: 5.5, maxX: 39, minZ: -39, maxZ: -5.5, kind: 'sidewalk' },
    { minX: -39, maxX: -5.5, minZ: 5.5, maxZ: 39, kind: 'sidewalk' },
    { minX: 5.5, maxX: 39, minZ: 5.5, maxZ: 39, kind: 'sidewalk' },
    // NE Pocket Plaza (Praça da Vila)
    { minX: 5.5, maxX: 23.5, minZ: -23.5, maxZ: -5.5, kind: 'plaza' },
  ];

  const SIDEWALK_Y = 0.14;

  const isOnRoad = (x: number, z: number): boolean => {
    for (let i = 0; i < roads.length; i++) {
      const r = roads[i];
      if (x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ) return true;
    }
    return false;
  };

  const groundHeightAt = (x: number, z: number): number => {
    if (isOnRoad(x, z)) return 0;
    return SIDEWALK_Y;
  };

  // 1. Extended Asphalt Roadbed & Sculpted FBM Relief Terrain Surrounding Neighborhood
  const asphaltMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.asphalt,
      roughness: 0.88,
      metalness: 0.02,
    })
  );
  const roadbedMesh = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(102, 102)), asphaltMat);
  roadbedMesh.rotation.x = -Math.PI / 2;
  roadbedMesh.position.y = 0;
  roadbedMesh.receiveShadow = true;
  group.add(roadbedMesh);

  const terrainNoise2D = (x: number, z: number, seed: number): number => {
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const fx = x - ix;
    const fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx);
    const uz = fz * fz * (3 - 2 * fz);
    const h = (gx: number, gz: number) => {
      let n = (Math.imul(gx | 0, 374761393) + Math.imul(gz | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
      n = Math.imul(n ^ (n >>> 13), 1274126177);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    };
    const a = h(ix, iz);
    const b = h(ix + 1, iz);
    const c = h(ix, iz + 1);
    const d = h(ix + 1, iz + 1);
    return (a * (1 - ux) + b * ux) * (1 - uz) + (c * (1 - ux) + d * ux) * uz;
  };
  const terrainFbm = (x: number, z: number, octaves: number, seed: number): number => {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    let px = x;
    let pz = z;
    for (let o = 0; o < octaves; o++) {
      sum += amp * terrainNoise2D(px, pz, seed + o * 29);
      norm += amp;
      const rx = px * 1.62 - pz * 1.18 + 5.1;
      const rz = px * 1.18 + pz * 1.62 - 3.7;
      px = rx;
      pz = rz;
      amp *= 0.5;
    }
    return sum / norm;
  };
  const sampleSurroundingTerrainY = (wx: number, wz: number): number => {
    const edgeDist = Math.max(Math.abs(wx) - 51.2, Math.abs(wz) - 51.2);
    if (edgeDist <= 0) return -0.02;
    const blend = THREE.MathUtils.smoothstep(edgeDist, 0, 36);
    const hill = (terrainFbm(wx * 0.015, wz * 0.015, 4, 401) - 0.38) * 18.0;
    const detail = (terrainFbm(wx * 0.048, wz * 0.048, 2, 439) - 0.5) * 2.2;
    return -0.02 + (2.6 + hill + detail) * blend;
  };

  const terrainGeo = trackGeo(new THREE.PlaneGeometry(380, 380, 128, 128));
  terrainGeo.rotateX(-Math.PI / 2);
  const tPos = terrainGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < tPos.count; i++) {
    const vx = tPos.getX(i);
    const vz = tPos.getZ(i);
    tPos.setY(i, sampleSurroundingTerrainY(vx, vz));
  }
  terrainGeo.computeVertexNormals();

  const tNorm = terrainGeo.attributes.normal as THREE.BufferAttribute;
  const tCols = new Float32Array(tPos.count * 3);
  const cGrassA = new THREE.Color(0x4b6834);
  const cGrassB = new THREE.Color(0x6d7d42);
  const cEarth = new THREE.Color(0x7c6045);
  const cMud = new THREE.Color(0x5e422e);
  const cRock = new THREE.Color(0x6e6a64);
  const cMix = new THREE.Color();
  for (let i = 0; i < tPos.count; i++) {
    const vx = tPos.getX(i);
    const vy = tPos.getY(i);
    const vz = tPos.getZ(i);
    const slope = 1.0 - THREE.MathUtils.clamp(tNorm.getY(i), 0, 1);
    const moisture = terrainFbm(vx * 0.02, vz * 0.02, 3, 503);
    const soilPatch = terrainFbm(vx * 0.036, vz * 0.036, 3, 541);

    cMix.copy(cGrassA).lerp(cGrassB, THREE.MathUtils.clamp(moisture * 1.15, 0, 1));
    cMix.lerp(cEarth, THREE.MathUtils.smoothstep(soilPatch, 0.54, 0.78) * 0.65);
    cMix.lerp(
      cMud,
      (1.0 - THREE.MathUtils.smoothstep(vy, 0.2, 4.0)) * THREE.MathUtils.smoothstep(moisture, 0.45, 0.74) * 0.55
    );
    cMix.lerp(cRock, THREE.MathUtils.smoothstep(slope, 0.11, 0.28) * 0.88);
    tCols[i * 3] = cMix.r;
    tCols[i * 3 + 1] = cMix.g;
    tCols[i * 3 + 2] = cMix.b;
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(tCols, 3));

  const outerTerrainMat = trackMat(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.95,
      metalness: 0.0,
    })
  );
  const terrainMesh = new THREE.Mesh(terrainGeo, outerTerrainMat);
  terrainMesh.receiveShadow = true;
  group.add(terrainMesh);

  // 2. Raised Sidewalk Blocks & Calçada Paulista Plaza
  const concreteSidewalkMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.concreteTile,
      roughness: 0.86,
      metalness: 0.02,
    })
  );
  const calcadaMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.calcadaPaulista,
      roughness: 0.82,
      metalness: 0.03,
    })
  );
  const curbMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xc9c6be,
      roughness: 0.85,
      metalness: 0.02,
    })
  );
  const grassMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.grass,
      roughness: 0.92,
      metalness: 0.0,
    })
  );

  // 4 Quadrant Sidewalk Slabs ([5.5..39] = 33.5m x 33.5m)
  const blockCenters = [
    { cx: -22.25, cz: -22.25, plaza: false },
    { cx: 22.25, cz: -22.25, plaza: true },
    { cx: -22.25, cz: 22.25, plaza: false },
    { cx: 22.25, cz: 22.25, plaza: false },
  ];

  for (const bc of blockCenters) {
    const slab = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(33.5, SIDEWALK_Y, 33.5)),
      concreteSidewalkMat
    );
    slab.position.set(bc.cx, SIDEWALK_Y * 0.5, bc.cz);
    slab.receiveShadow = true;
    group.add(slab);

    // Subtle curbstone trim rim around each block
    const curbRim = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(33.54, 0.03, 33.54)),
      curbMat
    );
    curbRim.position.set(bc.cx, SIDEWALK_Y - 0.015, bc.cz);
    curbRim.receiveShadow = true;
    group.add(curbRim);
  }

  // Calçada Paulista mosaic strips along main avenues & NE Praça
  const mosaicStrips = [
    { x: -7.15, z: -22.25, w: 3.3, d: 33.5 },
    { x: -7.15, z: 22.25, w: 3.3, d: 33.5 },
    { x: 7.15, z: 22.25, w: 3.3, d: 33.5 },
    { x: -22.25, z: -7.15, w: 33.5, d: 3.3 },
    { x: -22.25, z: 7.15, w: 33.5, d: 3.3 },
    { x: 22.25, z: 7.15, w: 33.5, d: 3.3 },
    // Full NE corner Praça Paulista
    { x: 14.5, z: -14.5, w: 18.0, d: 18.0 },
  ];
  for (const ms of mosaicStrips) {
    const m = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(ms.w, ms.d)), calcadaMat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(ms.x, SIDEWALK_Y + 0.008, ms.z);
    m.receiveShadow = true;
    group.add(m);
  }

  // Lawn beds inside NE Praça da Vila
  const lawnBeds = [
    { x: 13.5, z: -12.0, w: 5.5, d: 4.5 },
    { x: 13.5, z: -18.5, w: 5.5, d: 4.2 },
    { x: 20.0, z: -15.2, w: 3.6, d: 9.0 },
  ];
  for (const lb of lawnBeds) {
    const bedBorder = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(lb.w + 0.28, 0.1, lb.d + 0.28)),
      curbMat
    );
    bedBorder.position.set(lb.x, SIDEWALK_Y + 0.05, lb.z);
    bedBorder.receiveShadow = true;
    bedBorder.castShadow = true;
    group.add(bedBorder);

    const lawn = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(lb.w, 0.12, lb.d)),
      grassMat
    );
    lawn.position.set(lb.x, SIDEWALK_Y + 0.06, lb.z);
    lawn.receiveShadow = true;
    group.add(lawn);
  }

  // 3. Road Lane Markings & Crosswalks (with polygonOffset to prevent Z-fighting)
  const yellowLineMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xe3b336,
      roughness: 0.72,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    })
  );
  const whiteLineMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xedeae1,
      roughness: 0.75,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    })
  );

  // Dashed yellow center lines on N-S & E-W main streets
  for (let d = -37; d <= 37; d += 4.2) {
    if (Math.abs(d) < 9.8) continue; // Keep intersection clear
    const dashNS = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.18, 2.1)), yellowLineMat);
    dashNS.rotation.x = -Math.PI / 2;
    dashNS.position.set(0, 0.02, d);
    dashNS.receiveShadow = true;
    group.add(dashNS);

    const dashEW = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(2.1, 0.18)), yellowLineMat);
    dashEW.rotation.x = -Math.PI / 2;
    dashEW.position.set(d, 0.02, 0);
    dashEW.receiveShadow = true;
    group.add(dashEW);
  }

  // Pedestrian Crosswalks (Faixas de Pedestres) around central intersection
  for (let i = -4.0; i <= 4.0; i += 1.0) {
    for (const side of [-7.4, 7.4]) {
      const cwNS = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.48, 2.4)), whiteLineMat);
      cwNS.rotation.x = -Math.PI / 2;
      cwNS.position.set(i, 0.022, side);
      cwNS.receiveShadow = true;
      group.add(cwNS);

      const cwEW = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(2.4, 0.48)), whiteLineMat);
      cwEW.rotation.x = -Math.PI / 2;
      cwEW.position.set(side, 0.022, i);
      cwEW.receiveShadow = true;
      group.add(cwEW);
    }
  }

  // 4. Shared Architectural Materials
  const roofMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.roofTile,
      roughness: 0.84,
      metalness: 0.03,
    })
  );
  const brickMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.brick,
      roughness: 0.88,
      metalness: 0.02,
    })
  );
  const shutterMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.metalShutter,
      roughness: 0.48,
      metalness: 0.55,
    })
  );
  const windowGlassMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x223344,
      roughness: 0.15,
      metalness: 0.65,
      envMapIntensity: 1.2,
    })
  );
  const darkMetalMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x26292e,
      roughness: 0.42,
      metalness: 0.65,
    })
  );
  const woodMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x6b442a,
      roughness: 0.78,
      metalness: 0.02,
    })
  );

  // Helper to build a detailed multi-part Brazilian Sobrado / House / Shop
  const addBuilding = (spec: BuildingSpec) => {
    const bGroup = new THREE.Group();
    bGroup.position.set(spec.cx, SIDEWALK_Y, spec.cz);

    const wallMat = spec.useBrick
      ? brickMat
      : trackMat(
          new THREE.MeshStandardMaterial({
            map: textures.stuccoWarm,
            color: spec.wallColor,
            roughness: 0.88,
            metalness: 0.02,
          })
        );
    const trimMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: spec.trimColor ?? 0xf0ece3,
        roughness: 0.8,
        metalness: 0.02,
      })
    );

    // Base plinth
    const plinth = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(spec.w + 0.12, 0.35, spec.d + 0.12)),
      darkMetalMat
    );
    plinth.position.y = 0.175;
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    bGroup.add(plinth);

    // Main structure body
    const body = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(spec.w, spec.h, spec.d)),
      wallMat
    );
    body.position.y = spec.h * 0.5;
    body.castShadow = true;
    body.receiveShadow = true;
    bGroup.add(body);

    // Roof overhang / cornice
    const cornice = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(spec.w + 0.45, 0.18, spec.d + 0.45)),
      trimMat
    );
    cornice.position.y = spec.h + 0.08;
    cornice.castShadow = true;
    cornice.receiveShadow = true;
    bGroup.add(cornice);

    // Colonial tiled roof
    if (spec.roofStyle === 'hip') {
      const roofGeo = trackGeo(new THREE.ConeGeometry(Math.max(spec.w, spec.d) * 0.76, 1.85, 4));
      const roof = new THREE.Mesh(roofGeo, roofMat);
      roof.position.y = spec.h + 1.05;
      roof.rotation.y = Math.PI / 4;
      roof.scale.set(spec.w / Math.max(spec.w, spec.d), 1, spec.d / Math.max(spec.w, spec.d));
      roof.castShadow = true;
      roof.receiveShadow = true;
      bGroup.add(roof);
    } else if (spec.roofStyle === 'gable') {
      const roofH = 1.65;
      const roofGeo = trackGeo(new THREE.CylinderGeometry(0, 1, 1, 4, 1));
      const roof = new THREE.Mesh(roofGeo, roofMat);
      roof.position.y = spec.h + roofH * 0.5 + 0.14;
      roof.rotation.y = Math.PI / 4;
      roof.scale.set((spec.w + 0.6) * 0.72, roofH, (spec.d + 0.6) * 0.72);
      roof.castShadow = true;
      roof.receiveShadow = true;
      bGroup.add(roof);
    } else {
      // Flat concrete slab parapet + classic blue residential water tank (Caixa d'Água!)
      const parapet = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(spec.w + 0.14, 0.45, spec.d + 0.14)),
        trimMat
      );
      parapet.position.y = spec.h + 0.35;
      parapet.castShadow = true;
      bGroup.add(parapet);

      const tankMat = trackMat(
        new THREE.MeshStandardMaterial({ color: 0x266294, roughness: 0.45, metalness: 0.1 })
      );
      const tank = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.62, 0.52, 0.95, 14)), tankMat);
      tank.position.set(spec.w * 0.22, spec.h + 0.9, -spec.d * 0.22);
      tank.castShadow = true;
      bGroup.add(tank);
    }

    // Facade Details oriented along facingDir
    const dirAngle =
      spec.facingDir === 'S'
        ? 0
        : spec.facingDir === 'N'
          ? Math.PI
          : spec.facingDir === 'E'
            ? Math.PI / 2
            : -Math.PI / 2;
    const facadeW = spec.facingDir === 'S' || spec.facingDir === 'N' ? spec.w : spec.d;
    const facadeD = spec.facingDir === 'S' || spec.facingDir === 'N' ? spec.d : spec.w;

    const facadeGroup = new THREE.Group();
    facadeGroup.rotation.y = dirAngle;
    const frontZ = facadeD * 0.5;

    if (spec.isShop) {
      // Brazilian corner Padaria / Mercadinho shutter & awning
      const shutter = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(facadeW * 0.54, 2.45, 0.12)),
        shutterMat
      );
      shutter.position.set(-facadeW * 0.12, 1.25, frontZ + 0.04);
      facadeGroup.add(shutter);

      const door = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(1.1, 2.25, 0.12)),
        windowGlassMat
      );
      door.position.set(facadeW * 0.3, 1.15, frontZ + 0.04);
      facadeGroup.add(door);

      // Colorful shop fascia signboard + painted lettering + angled awning
      const signTexture =
        spec.id === 'nw-padaria' ? textures.padariaSign : textures.mercadinhoSign;
      const signFaceMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: signTexture,
          roughness: 0.48,
          metalness: 0.08,
        })
      );
      const signMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: spec.shopColor ?? 0x1e5638,
          roughness: 0.55,
          metalness: 0.1,
        })
      );
      const sign = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(facadeW * 0.9, 0.78, 0.18)),
        [signMat, signMat, signMat, signMat, signFaceMat, signMat]
      );
      sign.position.set(0, 3.08, frontZ + 0.08);
      sign.castShadow = true;
      facadeGroup.add(sign);

      const awning = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(facadeW * 0.9, 0.12, 1.1)),
        signMat
      );
      awning.position.set(0, 2.58, frontZ + 0.5);
      awning.rotation.x = 0.24;
      awning.castShadow = true;
      facadeGroup.add(awning);
    } else {
      // Wooden front door + step + frame
      const doorStep = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(1.45, 0.14, 0.42)),
        curbMat
      );
      doorStep.position.set(-facadeW * 0.24, 0.07, frontZ + 0.18);
      doorStep.receiveShadow = true;
      facadeGroup.add(doorStep);

      const doorFrame = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(1.2, 2.3, 0.12)),
        trimMat
      );
      doorFrame.position.set(-facadeW * 0.24, 1.16, frontZ + 0.04);
      facadeGroup.add(doorFrame);

      const door = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.96, 2.14, 0.14)),
        woodMat
      );
      door.position.set(-facadeW * 0.24, 1.12, frontZ + 0.06);
      facadeGroup.add(door);

      // Ground floor window with recessed sill & iron security bars (grade)
      const winFrame = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(1.68, 1.28, 0.12)),
        trimMat
      );
      winFrame.position.set(facadeW * 0.2, 1.56, frontZ + 0.04);
      facadeGroup.add(winFrame);

      const winSill = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(1.82, 0.1, 0.24)),
        curbMat
      );
      winSill.position.set(facadeW * 0.2, 0.92, frontZ + 0.08);
      facadeGroup.add(winSill);

      const winGlass = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(1.42, 1.05, 0.13)),
        windowGlassMat
      );
      winGlass.position.set(facadeW * 0.2, 1.56, frontZ + 0.05);
      facadeGroup.add(winGlass);

      for (let gx = -0.52; gx <= 0.52; gx += 0.26) {
        const bar = new THREE.Mesh(
          trackGeo(new THREE.CylinderGeometry(0.016, 0.016, 1.06, 6)),
          darkMetalMat
        );
        bar.position.set(facadeW * 0.2 + gx, 1.56, frontZ + 0.13);
        facadeGroup.add(bar);
      }

      // External electric meter box (Caixa de Luz) near front facade corner
      const meterBox = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.36, 0.48, 0.14)),
        curbMat
      );
      meterBox.position.set(-facadeW * 0.43, 1.38, frontZ + 0.06);
      facadeGroup.add(meterBox);
    }

    // Rain downspout pipe (Calha) on facade corner
    const downspout = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.045, 0.045, spec.h, 8)),
      trimMat
    );
    downspout.position.set(facadeW * 0.48, spec.h * 0.5, frontZ + 0.04);
    facadeGroup.add(downspout);

    // Second-story windows & optional balcony for 2-story Sobrados (h >= 5.5)
    if (spec.h >= 5.5) {
      for (const wx of [-facadeW * 0.25, facadeW * 0.25]) {
        const upFrame = new THREE.Mesh(
          trackGeo(new THREE.BoxGeometry(1.52, 1.38, 0.12)),
          trimMat
        );
        upFrame.position.set(wx, 4.35, frontZ + 0.04);
        facadeGroup.add(upFrame);

        const upSill = new THREE.Mesh(
          trackGeo(new THREE.BoxGeometry(1.66, 0.1, 0.22)),
          curbMat
        );
        upSill.position.set(wx, 3.66, frontZ + 0.07);
        facadeGroup.add(upSill);

        const upGlass = new THREE.Mesh(
          trackGeo(new THREE.BoxGeometry(1.28, 1.15, 0.13)),
          windowGlassMat
        );
        upGlass.position.set(wx, 4.35, frontZ + 0.05);
        facadeGroup.add(upGlass);
      }

      if (spec.hasBalcony) {
        const balcSlab = new THREE.Mesh(
          trackGeo(new THREE.BoxGeometry(facadeW * 0.68, 0.16, 1.15)),
          trimMat
        );
        balcSlab.position.set(0, 3.35, frontZ + 0.52);
        balcSlab.castShadow = true;
        facadeGroup.add(balcSlab);

        const railFront = new THREE.Mesh(
          trackGeo(new THREE.BoxGeometry(facadeW * 0.68, 0.85, 0.06)),
          darkMetalMat
        );
        railFront.position.set(0, 3.85, frontZ + 1.06);
        facadeGroup.add(railFront);
      }
    }

    bGroup.add(facadeGroup);
    group.add(bGroup);

    aabbs.push({
      id: spec.id,
      minX: spec.cx - spec.w * 0.5,
      maxX: spec.cx + spec.w * 0.5,
      minZ: spec.cz - spec.d * 0.5,
      maxZ: spec.cz + spec.d * 0.5,
      maxY: SIDEWALK_Y + spec.h + 1.4,
      kind: 'building',
      color: '#' + spec.wallColor.toString(16).padStart(6, '0'),
    });
  };

  // Helper to build Brazilian Muros (yard walls with concrete coping cap)
  const addWall = (spec: WallSpec) => {
    const mat = spec.useBrick
      ? brickMat
      : trackMat(
          new THREE.MeshStandardMaterial({
            map: textures.stuccoWarm,
            color: spec.color,
            roughness: 0.9,
            metalness: 0.02,
          })
        );
    const wall = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(spec.w, spec.h, spec.d)),
      mat
    );
    wall.position.set(spec.cx, SIDEWALK_Y + spec.h * 0.5, spec.cz);
    wall.castShadow = true;
    wall.receiveShadow = true;
    group.add(wall);

    const cap = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(spec.w + 0.08, 0.09, spec.d + 0.08)),
      curbMat
    );
    cap.position.set(spec.cx, SIDEWALK_Y + spec.h + 0.04, spec.cz);
    cap.castShadow = true;
    group.add(cap);

    aabbs.push({
      id: spec.id,
      minX: spec.cx - spec.w * 0.5,
      maxX: spec.cx + spec.w * 0.5,
      minZ: spec.cz - spec.d * 0.5,
      maxZ: spec.cz + spec.d * 0.5,
      maxY: SIDEWALK_Y + spec.h,
      kind: 'wall',
    });
  };

  // 5. Place São Paulo Neighborhood Houses, Shops & Muros across the 4 Blocks
  const buildings: BuildingSpec[] = [
    // NW Block: Padaria Paulista + 2 Colorful Sobrados
    {
      id: 'nw-padaria',
      cx: -14.5,
      cz: -14.2,
      w: 10.2,
      d: 8.6,
      h: 6.4,
      wallColor: 0xe6dcc8,
      roofStyle: 'flat',
      isShop: true,
      shopColor: 0x1e573b,
      facingDir: 'S',
    },
    {
      id: 'nw-sobrado-1',
      cx: -29.0,
      cz: -14.8,
      w: 9.6,
      d: 8.4,
      h: 6.2,
      wallColor: 0xd49657,
      roofStyle: 'hip',
      hasBalcony: true,
      facingDir: 'S',
    },
    {
      id: 'nw-sobrado-2',
      cx: -15.2,
      cz: -29.2,
      w: 9.4,
      d: 8.8,
      h: 6.0,
      wallColor: 0xc26e53,
      roofStyle: 'gable',
      facingDir: 'E',
    },
    {
      id: 'nw-casa-3',
      cx: -29.2,
      cz: -29.2,
      w: 9.8,
      d: 9.0,
      h: 4.1,
      wallColor: 0xdad4c8,
      useBrick: true,
      roofStyle: 'hip',
      facingDir: 'S',
    },

    // NE Block: Residential Villas behind the Praça
    {
      id: 'ne-sobrado-1',
      cx: 30.2,
      cz: -14.5,
      w: 9.2,
      d: 8.6,
      h: 6.4,
      wallColor: 0xdbe0e4,
      roofStyle: 'flat',
      hasBalcony: true,
      facingDir: 'W',
    },
    {
      id: 'ne-casa-2',
      cx: 16.0,
      cz: -30.0,
      w: 10.6,
      d: 8.4,
      h: 4.3,
      wallColor: 0xd9c7a8,
      roofStyle: 'hip',
      facingDir: 'S',
    },
    {
      id: 'ne-sobrado-3',
      cx: 30.2,
      cz: -29.5,
      w: 9.4,
      d: 8.8,
      h: 6.1,
      wallColor: 0x8ea398,
      roofStyle: 'gable',
      facingDir: 'W',
    },

    // SW Block: Mercadinho da Vila + Houses
    {
      id: 'sw-mercadinho',
      cx: -14.5,
      cz: 14.5,
      w: 9.8,
      d: 8.8,
      h: 4.6,
      wallColor: 0xe3d6c1,
      roofStyle: 'flat',
      isShop: true,
      shopColor: 0x244c7a,
      facingDir: 'N',
    },
    {
      id: 'sw-sobrado-1',
      cx: -29.5,
      cz: 14.8,
      w: 9.6,
      d: 8.4,
      h: 6.2,
      wallColor: 0xc97b5c,
      roofStyle: 'hip',
      hasBalcony: true,
      facingDir: 'N',
    },
    {
      id: 'sw-casa-2',
      cx: -15.2,
      cz: 29.8,
      w: 9.5,
      d: 8.6,
      h: 4.2,
      wallColor: 0xdccbb2,
      roofStyle: 'gable',
      facingDir: 'E',
    },
    {
      id: 'sw-sobrado-3',
      cx: -29.8,
      cz: 29.8,
      w: 9.6,
      d: 8.8,
      h: 6.3,
      wallColor: 0xc8ccd0,
      roofStyle: 'flat',
      facingDir: 'N',
    },

    // SE Block: Brick Villa + Sobrados
    {
      id: 'se-sobrado-1',
      cx: 14.8,
      cz: 14.8,
      w: 9.8,
      d: 8.8,
      h: 6.4,
      wallColor: 0x9aa890,
      roofStyle: 'hip',
      hasBalcony: true,
      facingDir: 'W',
    },
    {
      id: 'se-casa-2',
      cx: 29.8,
      cz: 14.8,
      w: 9.4,
      d: 8.6,
      h: 4.3,
      wallColor: 0x9e563c,
      useBrick: true,
      roofStyle: 'gable',
      facingDir: 'N',
    },
    {
      id: 'se-sobrado-3',
      cx: 15.2,
      cz: 29.8,
      w: 9.6,
      d: 8.8,
      h: 6.1,
      wallColor: 0xd6c1a3,
      roofStyle: 'flat',
      facingDir: 'W',
    },
    {
      id: 'se-casa-4',
      cx: 29.8,
      cz: 29.8,
      w: 9.4,
      d: 8.8,
      h: 4.4,
      wallColor: 0xd49657,
      roofStyle: 'hip',
      facingDir: 'N',
    },
  ];
  buildings.forEach(addBuilding);

  // Typical Brazilian front/divider yard Muros (leaving pedestrian openings!)
  const walls: WallSpec[] = [
    // NW lot dividers & courtyard walls
    { id: 'w-nw-1', cx: -22.2, cz: -14.8, w: 0.35, d: 11.5, h: 1.9, color: 0xddd6c9 },
    { id: 'w-nw-2', cx: -22.2, cz: -29.2, w: 0.35, d: 11.5, h: 1.9, color: 0xc87d63, useBrick: true },
    // NE residential walls behind Praça
    { id: 'w-ne-1', cx: 24.8, cz: -14.5, w: 0.35, d: 10.5, h: 1.85, color: 0xdfe3e6 },
    { id: 'w-ne-2', cx: 16.0, cz: -24.5, w: 12.0, d: 0.35, h: 1.85, color: 0xd9cbb3 },
    // SW courtyard walls
    { id: 'w-sw-1', cx: -22.5, cz: 14.8, w: 0.35, d: 11.2, h: 1.9, color: 0xd2b595 },
    { id: 'w-sw-2', cx: -22.5, cz: 29.8, w: 0.35, d: 11.2, h: 1.9, color: 0x9e563c, useBrick: true },
    // SE courtyard walls
    { id: 'w-se-1', cx: 22.4, cz: 14.8, w: 0.35, d: 11.4, h: 1.9, color: 0x9aa890 },
    { id: 'w-se-2', cx: 22.4, cz: 29.8, w: 0.35, d: 11.4, h: 1.9, color: 0xd6c1a3 },
    // Outer neighborhood perimeter Muros (outside the 49m loop road at +-51.5m)
    { id: 'perim-n', cx: 0, cz: -51.5, w: 103.5, d: 0.6, h: 2.3, color: 0xcbc4b8 },
    { id: 'perim-s', cx: 0, cz: 51.5, w: 103.5, d: 0.6, h: 2.3, color: 0xcbc4b8 },
    { id: 'perim-w', cx: -51.5, cz: 0, w: 0.6, d: 103.5, h: 2.3, color: 0xcbc4b8 },
    { id: 'perim-e', cx: 51.5, cz: 0, w: 0.6, d: 103.5, h: 2.3, color: 0xcbc4b8 },
  ];
  walls.forEach(addWall);

  // See-through Iron-Bar Yard Gates (Portões de Grade) for authentic Brazilian front yards
  const addIronGate = (id: string, cx: number, cz: number, length: number, alongZ: boolean) => {
    const gg = new THREE.Group();
    gg.position.set(cx, SIDEWALK_Y, cz);
    if (alongZ) gg.rotation.y = Math.PI / 2;

    const gateH = 1.85;
    // Left & right stucco pillars
    for (const px of [-length * 0.5, length * 0.5]) {
      const pillar = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.42, gateH + 0.15, 0.42)),
        curbMat
      );
      pillar.position.set(px, (gateH + 0.15) * 0.5, 0);
      pillar.castShadow = true;
      pillar.receiveShadow = true;
      gg.add(pillar);
    }

    // Horizontal top & bottom rails
    for (const ry of [0.22, gateH - 0.18]) {
      const rail = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(length - 0.3, 0.06, 0.06)),
        darkMetalMat
      );
      rail.position.set(0, ry, 0);
      gg.add(rail);
    }

    // Vertical iron pickets
    const count = Math.max(4, Math.floor(length / 0.24));
    for (let i = 1; i < count; i++) {
      const bx = -length * 0.5 + (i / count) * length;
      const bar = new THREE.Mesh(
        trackGeo(new THREE.CylinderGeometry(0.018, 0.018, gateH - 0.12, 6)),
        darkMetalMat
      );
      bar.position.set(bx, gateH * 0.5, 0);
      bar.castShadow = true;
      gg.add(bar);
    }

    group.add(gg);
    const hw = alongZ ? 0.24 : length * 0.5 + 0.2;
    const hd = alongZ ? length * 0.5 + 0.2 : 0.24;
    aabbs.push({
      id,
      minX: cx - hw,
      maxX: cx + hw,
      minZ: cz - hd,
      maxZ: cz + hd,
      maxY: SIDEWALK_Y + gateH,
      kind: 'wall',
    });
  };

  addIronGate('gate-nw-1', -29.0, -9.2, 6.2, false);
  addIronGate('gate-sw-1', -29.5, 9.2, 6.2, false);
  addIronGate('gate-se-1', 9.2, 14.8, 5.4, true);

  // Corner Banca de Jornal (São Paulo green newsstand kiosk) at SW corner
  const bancaGroup = new THREE.Group();
  bancaGroup.position.set(-7.3, SIDEWALK_Y, 10.8);
  const bancaGreenMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x1d4d35, roughness: 0.55, metalness: 0.35 })
  );
  const bancaBody = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(2.1, 2.35, 3.2)),
    bancaGreenMat
  );
  bancaBody.position.y = 1.18;
  bancaBody.castShadow = true;
  bancaBody.receiveShadow = true;
  bancaGroup.add(bancaBody);
  const bancaRoof = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(2.55, 0.22, 3.6)),
    bancaGreenMat
  );
  bancaRoof.position.y = 2.42;
  bancaRoof.castShadow = true;
  bancaGroup.add(bancaRoof);
  const magazineRack = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.18, 1.3, 2.4)),
    shutterMat
  );
  magazineRack.position.set(1.08, 1.15, 0);
  bancaGroup.add(magazineRack);
  group.add(bancaGroup);
  aabbs.push({
    id: 'banca-jornal',
    minX: -8.4,
    maxX: -6.15,
    minZ: 9.2,
    maxZ: 12.4,
    maxY: SIDEWALK_Y + 2.55,
    kind: 'prop',
    color: '#1d4d35',
  });

  // Padaria Paulista Outdoor Café Tables & Umbrella on NW Sidewalk
  const umbrellaMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x1d5b3e, roughness: 0.78, metalness: 0.05 })
  );
  for (const tx of [-12.0, -14.6]) {
    const cg = new THREE.Group();
    cg.position.set(tx, SIDEWALK_Y, -8.5);
    const pole = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.03, 0.04, 0.74, 8)), darkMetalMat);
    pole.position.y = 0.37;
    cg.add(pole);
    const top = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.46, 0.46, 0.05, 14)), woodMat);
    top.position.y = 0.75;
    top.castShadow = true;
    cg.add(top);
    if (tx === -12.0) {
      const uPole = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.025, 0.025, 2.25, 8)), darkMetalMat);
      uPole.position.y = 1.15;
      cg.add(uPole);
      const canopy = new THREE.Mesh(trackGeo(new THREE.ConeGeometry(1.15, 0.45, 8)), umbrellaMat);
      canopy.position.y = 2.25;
      canopy.castShadow = true;
      cg.add(canopy);
    }
    group.add(cg);
    circles.push({
      id: `cafe-table-${tx}`,
      x: tx,
      z: -8.5,
      radius: 0.48,
      maxY: SIDEWALK_Y + 2.4,
      kind: 'pole',
    });
  }

  // Iconic Brazilian Orelhão (Curved Dome Public Payphone) near NW corner
  const orelhaoGroup = new THREE.Group();
  orelhaoGroup.position.set(-6.9, SIDEWALK_Y, -7.8);
  const orelhaoOrangeMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xd96126, roughness: 0.38, metalness: 0.12 })
  );
  const orelhaoPost = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.05, 0.06, 1.65, 10)),
    darkMetalMat
  );
  orelhaoPost.position.y = 0.825;
  orelhaoPost.castShadow = true;
  orelhaoGroup.add(orelhaoPost);
  const orelhaoShell = new THREE.Mesh(
    trackGeo(new THREE.SphereGeometry(0.46, 14, 12, 0, Math.PI * 2, 0, Math.PI * 0.62)),
    orelhaoOrangeMat
  );
  orelhaoShell.position.y = 1.68;
  orelhaoShell.rotation.x = 0.22;
  orelhaoShell.castShadow = true;
  orelhaoGroup.add(orelhaoShell);
  group.add(orelhaoGroup);
  circles.push({
    id: 'orelhao-nw',
    x: -6.9,
    z: -7.8,
    radius: 0.32,
    maxY: SIDEWALK_Y + 2.15,
    kind: 'pole',
  });

  // Classic Blue São Paulo Street Signs (Placas de Rua) at Intersection
  const signPostCoords = [
    { x: 6.2, z: -6.2, rotY: -Math.PI / 4 },
    { x: -6.2, z: 6.2, rotY: (Math.PI * 3) / 4 },
  ];
  const signBlueMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x0e3468, roughness: 0.45, metalness: 0.2 })
  );
  const signFaceNSMat = trackMat(
    new THREE.MeshStandardMaterial({ map: textures.streetSignNS, roughness: 0.4, metalness: 0.1 })
  );
  const signFaceEWMat = trackMat(
    new THREE.MeshStandardMaterial({ map: textures.streetSignEW, roughness: 0.4, metalness: 0.1 })
  );
  signPostCoords.forEach((sp, idx) => {
    const sg = new THREE.Group();
    sg.position.set(sp.x, SIDEWALK_Y, sp.z);
    const pole = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.035, 0.04, 2.75, 8)),
      darkMetalMat
    );
    pole.position.y = 1.375;
    pole.castShadow = true;
    sg.add(pole);

    const bladeNS = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.76, 0.26, 0.04)),
      [signBlueMat, signBlueMat, signBlueMat, signBlueMat, signFaceNSMat, signFaceNSMat]
    );
    bladeNS.position.set(0.32, 2.55, 0);
    sg.add(bladeNS);

    const bladeEW = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.04, 0.26, 0.72)),
      [signFaceEWMat, signFaceEWMat, signBlueMat, signBlueMat, signBlueMat, signBlueMat]
    );
    bladeEW.position.set(0, 2.26, 0.3);
    sg.add(bladeEW);

    group.add(sg);
    circles.push({
      id: `street-sign-${idx}`,
      x: sp.x,
      z: sp.z,
      radius: 0.16,
      maxY: SIDEWALK_Y + 2.8,
      kind: 'pole',
    });
  });

  // Sidewalk Trash Bins (Lixeiras) & Red Fire Hydrant (Hidrante)
  const binCoords = [
    { x: 6.15, z: 7.4 },
    { x: -6.15, z: -18.5 },
    { x: 11.8, z: -6.15 },
  ];
  const binMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x30363f, roughness: 0.5, metalness: 0.5 })
  );
  binCoords.forEach((bc, idx) => {
    const bg = new THREE.Group();
    bg.position.set(bc.x, SIDEWALK_Y, bc.z);
    const post = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.03, 0.03, 1.0, 8)), darkMetalMat);
    post.position.y = 0.5;
    bg.add(post);
    const basket = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.22, 0.18, 0.52, 10)), binMat);
    basket.position.y = 0.85;
    basket.castShadow = true;
    bg.add(basket);
    group.add(bg);
    circles.push({
      id: `trash-bin-${idx}`,
      x: bc.x,
      z: bc.z,
      radius: 0.24,
      maxY: SIDEWALK_Y + 1.15,
      kind: 'pole',
    });
  });

  // Red Fire Hydrant at SE Corner
  const hydrantGroup = new THREE.Group();
  hydrantGroup.position.set(6.2, SIDEWALK_Y, 8.2);
  const hydrantMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xb82924, roughness: 0.38, metalness: 0.35 })
  );
  const hBody = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.14, 0.17, 0.72, 10)), hydrantMat);
  hBody.position.y = 0.36;
  hBody.castShadow = true;
  hydrantGroup.add(hBody);
  const hCap = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.15, 10, 8)), hydrantMat);
  hCap.position.y = 0.73;
  hydrantGroup.add(hCap);
  group.add(hydrantGroup);
  circles.push({
    id: 'hydrant-se',
    x: 6.2,
    z: 8.2,
    radius: 0.22,
    maxY: SIDEWALK_Y + 0.9,
    kind: 'pole',
  });

  // Asphalt Gutter Storm Drains (Bueiros) & Speed Bump (Lombada)
  const drainCoords = [
    { x: -5.05, z: -15.0, rotY: 0 },
    { x: 5.05, z: 15.0, rotY: 0 },
    { x: 15.0, z: -5.05, rotY: Math.PI / 2 },
    { x: -15.0, z: 5.05, rotY: Math.PI / 2 },
  ];
  for (const dc of drainCoords) {
    const drain = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.58, 0.025, 1.05)),
      darkMetalMat
    );
    drain.position.set(dc.x, 0.013, dc.z);
    drain.rotation.y = dc.rotY;
    drain.receiveShadow = true;
    group.add(drain);
  }

  // Yellow/Black Speed Bump (Lombada) on West Street
  const lombadaMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xdca822, roughness: 0.7, metalness: 0.05 })
  );
  const lombada = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.12, 0.12, 10.2, 10, 1, false, 0, Math.PI)),
    lombadaMat
  );
  lombada.rotation.z = Math.PI / 2;
  lombada.rotation.y = Math.PI / 2;
  lombada.scale.set(1, 1, 2.2);
  lombada.position.set(-22.0, 0.0, 0);
  lombada.receiveShadow = true;
  group.add(lombada);

  // Park Benches in NE Praça da Vila
  const benchPositions = [
    { x: 10.2, z: -12.0, rotY: Math.PI / 2 },
    { x: 10.2, z: -18.5, rotY: Math.PI / 2 },
    { x: 16.8, z: -9.8, rotY: 0 },
  ];
  benchPositions.forEach((bp, idx) => {
    const bg = new THREE.Group();
    bg.position.set(bp.x, SIDEWALK_Y, bp.z);
    bg.rotation.y = bp.rotY;

    const seat = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.75, 0.08, 0.52)), woodMat);
    seat.position.y = 0.46;
    seat.castShadow = true;
    bg.add(seat);
    const back = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.75, 0.42, 0.07)), woodMat);
    back.position.set(0, 0.74, -0.22);
    back.rotation.x = -0.15;
    back.castShadow = true;
    bg.add(back);
    for (const lx of [-0.72, 0.72]) {
      const leg = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.08, 0.46, 0.48)), darkMetalMat);
      leg.position.set(lx, 0.23, 0);
      leg.castShadow = true;
      bg.add(leg);
    }
    group.add(bg);
    const hw = bp.rotY === 0 ? 0.9 : 0.3;
    const hd = bp.rotY === 0 ? 0.3 : 0.9;
    aabbs.push({
      id: `bench-${idx}`,
      minX: bp.x - hw,
      maxX: bp.x + hw,
      minZ: bp.z - hd,
      maxZ: bp.z + hd,
      maxY: SIDEWALK_Y + 0.95,
      kind: 'prop',
    });
  });

  // 6. Concrete Utility Poles (Postes de Concreto) + Overhead Powerlines
  const poleMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xa5a39c, roughness: 0.9, metalness: 0.05 })
  );
  const lampGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xfff1cc,
      emissive: 0xffd27d,
      emissiveIntensity: 0.55,
      roughness: 0.2,
    })
  );
  const wireMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x1c1e22, roughness: 0.6, metalness: 0.4 })
  );

  const poleCoords = [
    // Along N-S street (east & west curbs)
    { x: -6.1, z: -34.0, armDir: 1, transformer: false },
    { x: -6.1, z: -11.0, armDir: 1, transformer: true },
    { x: -6.1, z: 11.0, armDir: 1, transformer: false },
    { x: -6.1, z: 34.0, armDir: 1, transformer: false },
    { x: 6.1, z: -34.0, armDir: -1, transformer: false },
    { x: 6.1, z: -11.0, armDir: -1, transformer: false },
    { x: 6.1, z: 11.0, armDir: -1, transformer: true },
    { x: 6.1, z: 34.0, armDir: -1, transformer: false },
    // Along E-W street
    { x: -34.0, z: -6.1, armDir: 1, rotEW: true, transformer: false },
    { x: -13.0, z: -6.1, armDir: 1, rotEW: true, transformer: false },
    { x: 13.0, z: 6.1, armDir: -1, rotEW: true, transformer: false },
    { x: 34.0, z: 6.1, armDir: -1, rotEW: true, transformer: false },
  ];

  const poleTopPointsNSWest: THREE.Vector3[] = [];
  const poleTopPointsNSEast: THREE.Vector3[] = [];

  poleCoords.forEach((p, idx) => {
    const pg = new THREE.Group();
    pg.position.set(p.x, SIDEWALK_Y, p.z);
    if (p.rotEW) pg.rotation.y = Math.PI / 2;

    const poleH = 8.4;
    const shaft = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.11, 0.17, poleH, 10)),
      poleMat
    );
    shaft.position.y = poleH * 0.5;
    shaft.castShadow = true;
    shaft.receiveShadow = true;
    pg.add(shaft);

    // Upper crossarm
    const crossarm = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.14, 0.14, 1.5)),
      poleMat
    );
    crossarm.position.y = poleH - 0.35;
    crossarm.castShadow = true;
    pg.add(crossarm);

    // Streetlight arm extending toward roadway
    const arm = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.035, 0.045, 1.85, 8)),
      darkMetalMat
    );
    arm.rotation.z = -p.armDir * 1.18;
    arm.position.set(p.armDir * 0.78, poleH - 1.05, 0);
    pg.add(arm);

    const lampHousing = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.55, 0.12, 0.26)),
      darkMetalMat
    );
    lampHousing.position.set(p.armDir * 1.55, poleH - 0.72, 0);
    pg.add(lampHousing);

    const bulb = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.38, 0.05, 0.18)),
      lampGlowMat
    );
    bulb.position.set(p.armDir * 1.55, poleH - 0.78, 0);
    pg.add(bulb);

    if (p.transformer) {
      const xfmr = new THREE.Mesh(
        trackGeo(new THREE.CylinderGeometry(0.28, 0.28, 0.85, 12)),
        poleMat
      );
      xfmr.position.set(-p.armDir * 0.34, 5.4, 0);
      xfmr.castShadow = true;
      pg.add(xfmr);
    }

    group.add(pg);
    circles.push({
      id: `pole-${idx}`,
      x: p.x,
      z: p.z,
      radius: 0.24,
      maxY: SIDEWALK_Y + poleH,
      kind: 'pole',
    });

    if (!p.rotEW && p.x < 0) poleTopPointsNSWest.push(new THREE.Vector3(p.x, SIDEWALK_Y + poleH - 0.35, p.z));
    if (!p.rotEW && p.x > 0) poleTopPointsNSEast.push(new THREE.Vector3(p.x, SIDEWALK_Y + poleH - 0.35, p.z));
  });

  // Sagging Overhead Powerlines between N-S poles
  for (const linePts of [poleTopPointsNSWest, poleTopPointsNSEast]) {
    for (let i = 0; i < linePts.length - 1; i++) {
      const a = linePts[i];
      const b = linePts[i + 1];
      for (const zOff of [-0.55, 0.55]) {
        const p1 = new THREE.Vector3(a.x + zOff, a.y, a.z);
        const p2 = new THREE.Vector3(b.x + zOff, b.y, b.z);
        const mid = p1.clone().lerp(p2, 0.5);
        mid.y -= 0.72;
        const curve = new THREE.CatmullRomCurve3([p1, mid, p2]);
        const tube = new THREE.Mesh(
          trackGeo(new THREE.TubeGeometry(curve, 10, 0.018, 4, false)),
          wireMat
        );
        group.add(tube);
      }
    }
  }

  // 7. Urban Brazilian Trees (Multi-part trunks + InstancedMesh foliage canopies)
  const treeSpecs = [
    // Sidewalk trees along avenues
    { x: -6.7, z: -22.5, kind: 'green' as const },
    { x: -6.7, z: 22.5, kind: 'ipeYellow' as const },
    { x: 6.7, z: 22.5, kind: 'green' as const },
    { x: -22.5, z: -6.7, kind: 'ipePink' as const },
    { x: -22.5, z: 6.7, kind: 'green' as const },
    { x: 22.5, z: 6.7, kind: 'ipeYellow' as const },
    // NE Praça da Vila trees
    { x: 13.5, z: -12.0, kind: 'ipeYellow' as const },
    { x: 13.5, z: -18.5, kind: 'ipePink' as const },
    { x: 20.0, z: -13.2, kind: 'green' as const },
    { x: 20.0, z: -17.6, kind: 'green' as const },
    // Yard trees inside blocks
    { x: -21.0, z: -21.5, kind: 'green' as const },
    { x: 21.5, z: 22.0, kind: 'ipePink' as const },
    { x: -21.5, z: 22.5, kind: 'green' as const },
  ];

  const trunkMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.bark,
      roughness: 0.92,
      metalness: 0.0,
    })
  );
  const soilMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x3f3327, roughness: 0.96 })
  );

  // Build InstancedMesh for foliage clusters (4 clusters per tree = 52 instances)
  const clusterGeo = trackGeo(new THREE.IcosahedronGeometry(1.35, 1));
  const foliageMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.84,
      metalness: 0.02,
    })
  );
  const clusterCount = treeSpecs.length * 4;
  const foliageInst = new THREE.InstancedMesh(clusterGeo, foliageMat, clusterCount);
  foliageInst.castShadow = true;
  foliageInst.receiveShadow = true;

  const dummy = new THREE.Object3D();
  const colorTmp = new THREE.Color();
  let instIdx = 0;

  const treeShadowMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: textures.contactShadow,
      transparent: true,
      depthWrite: false,
      opacity: 0.42,
    })
  );
  const treeShadowGeo = trackGeo(new THREE.PlaneGeometry(4.4, 4.4));

  treeSpecs.forEach((ts, idx) => {
    const tg = new THREE.Group();
    tg.position.set(ts.x, SIDEWALK_Y, ts.z);

    // Tree canopy ambient occlusion disc
    const canopyAo = new THREE.Mesh(treeShadowGeo, treeShadowMat);
    canopyAo.rotation.x = -Math.PI / 2;
    canopyAo.position.y = 0.012;
    tg.add(canopyAo);

    // Tree pit border
    const pit = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.65, 0.7, 0.06, 8)), soilMat);
    pit.position.y = 0.03;
    tg.add(pit);

    // Main trunk + 2 angled primary branches
    const trunkH = 2.9 + (idx % 3) * 0.25;
    const trunk = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.16, 0.27, trunkH, 9)),
      trunkMat
    );
    trunk.position.y = trunkH * 0.5;
    trunk.castShadow = true;
    trunk.receiveShadow = true;
    tg.add(trunk);

    const b1 = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.08, 0.13, 1.4, 7)), trunkMat);
    b1.position.set(0.35, trunkH - 0.15, 0.15);
    b1.rotation.z = -0.58;
    b1.castShadow = true;
    tg.add(b1);

    const b2 = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.08, 0.13, 1.35, 7)), trunkMat);
    b2.position.set(-0.32, trunkH - 0.2, -0.18);
    b2.rotation.z = 0.55;
    b2.rotation.x = -0.25;
    b2.castShadow = true;
    tg.add(b2);

    group.add(tg);

    const offsets = [
      { ox: 0, oy: trunkH + 1.15, oz: 0, s: 1.15 },
      { ox: 0.78, oy: trunkH + 0.55, oz: 0.42, s: 0.88 },
      { ox: -0.72, oy: trunkH + 0.65, oz: -0.38, s: 0.92 },
      { ox: 0.15, oy: trunkH + 0.5, oz: -0.78, s: 0.82 },
    ];

    for (let k = 0; k < offsets.length; k++) {
      const o = offsets[k];
      dummy.position.set(ts.x + o.ox, SIDEWALK_Y + o.oy, ts.z + o.oz);
      dummy.rotation.set(k * 0.6, idx * 0.9 + k, k * 0.4);
      const jitter = 0.9 + ((idx * 7 + k * 3) % 5) * 0.05;
      dummy.scale.set(o.s * jitter, o.s * 0.78 * jitter, o.s * jitter);
      dummy.updateMatrix();
      foliageInst.setMatrixAt(instIdx, dummy.matrix);

      if (ts.kind === 'ipeYellow') {
        colorTmp.setHex(k % 2 === 0 ? 0xeab824 : 0xdba018);
      } else if (ts.kind === 'ipePink') {
        colorTmp.setHex(k % 2 === 0 ? 0xd96b98 : 0xc25180);
      } else {
        colorTmp.setHex(k % 2 === 0 ? 0x3b6e38 : 0x4b7f42);
      }
      foliageInst.setColorAt(instIdx, colorTmp);
      instIdx++;
    }

    circles.push({
      id: `tree-${idx}`,
      x: ts.x,
      z: ts.z,
      radius: 0.34,
      maxY: SIDEWALK_Y + 5.0,
      kind: 'tree',
    });
    trees.push({ x: ts.x, z: ts.z, radius: 1.8 });
  });

  foliageInst.instanceMatrix.needsUpdate = true;
  if (foliageInst.instanceColor) foliageInst.instanceColor.needsUpdate = true;
  foliageInst.computeBoundingSphere();
  group.add(foliageInst);

  // 8. Distant São Paulo City Skyline Silhouettes (beyond ±58m)
  const skylineGeo = trackGeo(new THREE.BoxGeometry(1, 1, 1));
  const skylineMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.9,
      metalness: 0.05,
    })
  );
  const skylinePlacements: Array<{ x: number; z: number; w: number; h: number; d: number; c: number }> = [];
  const towerColors = [0xc2bbb0, 0xb2aba2, 0x9fa6ad, 0xc7b9a6, 0xaba39a];

  for (let i = -3; i <= 3; i++) {
    const offset = i * 24;
    const h1 = 16 + ((Math.abs(i) * 7 + 3) % 14);
    const h2 = 14 + ((Math.abs(i) * 5 + 9) % 16);
    skylinePlacements.push(
      { x: offset, z: -76 - (Math.abs(i) % 2) * 14, w: 13, h: h1, d: 12, c: towerColors[Math.abs(i) % 5] },
      { x: offset, z: 76 + (Math.abs(i) % 2) * 14, w: 13, h: h2, d: 12, c: towerColors[(Math.abs(i) + 2) % 5] },
      { x: -76 - (Math.abs(i) % 2) * 14, z: offset, w: 12, h: h2, d: 13, c: towerColors[(Math.abs(i) + 1) % 5] },
      { x: 76 + (Math.abs(i) % 2) * 14, z: offset, w: 12, h: h1, d: 13, c: towerColors[(Math.abs(i) + 3) % 5] }
    );
  }
  const skylineInst = new THREE.InstancedMesh(skylineGeo, skylineMat, skylinePlacements.length);
  skylineInst.receiveShadow = false;
  skylineInst.castShadow = false;
  skylinePlacements.forEach((sp, i) => {
    const baseY = sampleSurroundingTerrainY(sp.x, sp.z);
    dummy.position.set(sp.x, baseY + sp.h * 0.5 - 0.5, sp.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(sp.w, sp.h, sp.d);
    dummy.updateMatrix();
    skylineInst.setMatrixAt(i, dummy.matrix);
    colorTmp.setHex(sp.c);
    skylineInst.setColorAt(i, colorTmp);
  });
  skylineInst.instanceMatrix.needsUpdate = true;
  if (skylineInst.instanceColor) skylineInst.instanceColor.needsUpdate = true;
  skylineInst.computeBoundingSphere();
  group.add(skylineInst);

  return {
    group,
    colliders: {
      aabbs,
      circles,
      roads,
      sidewalks,
      trees,
      worldBounds: {
        minX: -50.8,
        maxX: 50.8,
        minZ: -50.8,
        maxZ: 50.8,
      },
      groundHeightAt,
    },
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}
