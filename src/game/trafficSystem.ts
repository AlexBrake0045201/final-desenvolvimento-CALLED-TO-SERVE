import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ResourceTracker } from './core/ResourceTracker';
import { getCachedContactShadowMaterial } from './materials/pbrCache';
import { SpatialWorldGrid, WorldColliders } from './types';

interface LaneSegment {
  axis: 'x' | 'z';
  dir: 1 | -1;
  fixedCoord: number; // z if axis==='x', x if axis==='z'
  minRange: number;
  maxRange: number;
}

interface TrafficCar {
  laneIdx: number;
  along: number;
  speed: number;
  maxSpeed: number;
  y: number;
  widthHalf: number;
  lenHalf: number;
  active: boolean;
}

const _carDummy = new THREE.Object3D();

function isRoadCellClear(grid: SpatialWorldGrid, wx: number, wz: number): boolean {
  const gx = Math.floor((wx - grid.minX) / grid.cellSize);
  const gz = Math.floor((wz - grid.minZ) / grid.cellSize);
  if (gx < 2 || gx >= grid.cols - 2 || gz < 2 || gz >= grid.rows - 2) return false;
  const cid = gz * grid.cols + gx;
  if (grid.curbGrid?.[cid] !== 1) return false;
  if (grid.blocked[cid] !== 0) return false;
  if (grid.carGrid?.[cid] === 1) return false;
  return true;
}

function isLaneFootprintClear(
  grid: SpatialWorldGrid,
  cx: number,
  cz: number,
  axis: 'x' | 'z'
): boolean {
  // Check center + 1.35m lateral buffer so car never brushes curbs or parked cars
  if (!isRoadCellClear(grid, cx, cz)) return false;
  if (axis === 'x') {
    return (
      isRoadCellClear(grid, cx, cz - 1.35) &&
      isRoadCellClear(grid, cx, cz + 1.35)
    );
  }
  return (
    isRoadCellClear(grid, cx - 1.35, cz) &&
    isRoadCellClear(grid, cx + 1.35, cz)
  );
}

function scanClearLanes(grid: SpatialWorldGrid | undefined): LaneSegment[] {
  if (!grid || !grid.curbGrid) return [];
  const rawSegments: LaneSegment[] = [];

  // Scan East-West street lanes every 3.5m in Z
  for (let z = -140; z <= 140; z += 3.5) {
    let runStart: number | null = null;
    for (let x = -152; x <= 152; x += 2.0) {
      const ok = isLaneFootprintClear(grid, x, z, 'x');
      if (ok && runStart === null) {
        runStart = x;
      } else if (!ok && runStart !== null) {
        if (x - 2.0 - runStart >= 36) {
          rawSegments.push({
            axis: 'x',
            dir: z >= 0 ? 1 : -1,
            fixedCoord: z,
            minRange: runStart + 2.5,
            maxRange: x - 4.5,
          });
        }
        runStart = null;
      }
    }
    if (runStart !== null && 152 - runStart >= 36) {
      rawSegments.push({
        axis: 'x',
        dir: z >= 0 ? 1 : -1,
        fixedCoord: z,
        minRange: runStart + 2.5,
        maxRange: 148,
      });
    }
  }

  // Scan North-South street lanes every 3.5m in X
  for (let x = -140; x <= 140; x += 3.5) {
    let runStart: number | null = null;
    for (let z = -152; z <= 152; z += 2.0) {
      const ok = isLaneFootprintClear(grid, x, z, 'z');
      if (ok && runStart === null) {
        runStart = z;
      } else if (!ok && runStart !== null) {
        if (z - 2.0 - runStart >= 36) {
          rawSegments.push({
            axis: 'z',
            dir: x >= 0 ? -1 : 1,
            fixedCoord: x,
            minRange: runStart + 2.5,
            maxRange: z - 4.5,
          });
        }
        runStart = null;
      }
    }
    if (runStart !== null && 152 - runStart >= 36) {
      rawSegments.push({
        axis: 'z',
        dir: x >= 0 ? -1 : 1,
        fixedCoord: x,
        minRange: runStart + 2.5,
        maxRange: 148,
      });
    }
  }

  // Deduplicate adjacent parallel tracks closer than 5.5m so cars don't crowd the same asphalt band
  const picked: LaneSegment[] = [];
  rawSegments.sort((a, b) => (b.maxRange - b.minRange) - (a.maxRange - a.minRange));
  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i];
    let tooClose = false;
    for (let j = 0; j < picked.length; j++) {
      const ex = picked[j];
      if (ex.axis === seg.axis && Math.abs(ex.fixedCoord - seg.fixedCoord) < 5.5) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) {
      picked.push(seg);
      if (picked.length >= 12) break;
    }
  }

  return picked;
}

export class TrafficSystem {
  public readonly group = new THREE.Group();
  private readonly lanes: LaneSegment[];
  private readonly cars: TrafficCar[] = [];
  private readonly colliders: WorldColliders;

  private readonly carModels: THREE.Object3D[] = [];
  private shadowInst: THREE.InstancedMesh | null = null;
  private disposed = false;

  constructor(
    colliders: WorldColliders,
    tracker: ResourceTracker,
    castShadows: boolean,
    mobileLite = false
  ) {
    this.group.name = 'living-neighborhood-traffic';
    this.colliders = colliders;
    this.lanes = scanClearLanes(colliders.spatialGrid);

    const maxCars = Math.min(mobileLite ? 2 : 10, this.lanes.length);
    if (maxCars === 0) return;

    for (let i = 0; i < maxCars; i++) {
      const lane = this.lanes[i % this.lanes.length];
      const span = Math.max(10, lane.maxRange - lane.minRange);
      const frac = ((i * 0.37) % 0.8) + 0.1;
      const along = lane.minRange + span * frac;
      const wx = lane.axis === 'x' ? along : lane.fixedCoord;
      const wz = lane.axis === 'x' ? lane.fixedCoord : along;

      this.cars.push({
        laneIdx: i % this.lanes.length,
        along,
        speed: 4.8,
        maxSpeed: 5.0 + (i % 3) * 0.65,
        y: colliders.groundHeightAt(wx, wz),
        widthHalf: 0.96,
        lenHalf: 2.18,
        active: true,
      });
    }

    const shadowGeo = tracker.getOrCreateGeometry('traffic:car-contact-shadow-geo', () => {
      const g = new THREE.PlaneGeometry(2.28, 4.55);
      g.rotateX(-Math.PI / 2);
      g.translate(0, 0.018, 0);
      return g;
    });
    const shadowMat = getCachedContactShadowMaterial(
      tracker,
      'shadow:traffic-car',
      0.64,
      0x141922
    );

    this.shadowInst = new THREE.InstancedMesh(shadowGeo, shadowMat, maxCars);
    this.shadowInst.castShadow = false;
    this.shadowInst.receiveShadow = false;
    this.shadowInst.name = 'traffic-cars-contact-shadows';
    this.group.add(this.shadowInst);
    tracker.trackObject(this.group);
    tracker.trackCleanup(() => {
      this.disposed = true;
    });

    this.syncInstances(0);
    void this.loadSedanModel(tracker, castShadows, maxCars, mobileLite);
  }

  private async loadSedanModel(
    tracker: ResourceTracker,
    castShadows: boolean,
    maxCars: number,
    mobileLite = false
  ): Promise<void> {
    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath('/draco/');
    const gltfLoader = new GLTFLoader();
    gltfLoader.setDRACOLoader(dracoLoader);

    try {
      const gltf = await gltfLoader.loadAsync('/models/car_sedan.glb');
      if (this.disposed) return;

      const rawModel = gltf.scene;
      rawModel.updateMatrixWorld(true);

      // Measure raw bounding box to normalize length (~4.3m), orient forward along +Z, and ground wheels at y=0
      const rawBox = new THREE.Box3().setFromObject(rawModel);
      const rawSize = rawBox.getSize(new THREE.Vector3());
      const wrapper = new THREE.Group();
      wrapper.add(rawModel);

      // If model's longest horizontal axis is X instead of Z, rotate 90 deg so forward aligns with +Z
      if (rawSize.x > rawSize.z * 1.08) {
        rawModel.rotation.y = Math.PI * 0.5;
      }
      wrapper.updateMatrixWorld(true);

      const orientedBox = new THREE.Box3().setFromObject(wrapper);
      const orientedSize = orientedBox.getSize(new THREE.Vector3());
      const targetLength = 4.3;
      const scale = orientedSize.z > 0.01 ? targetLength / orientedSize.z : 1.0;
      wrapper.scale.setScalar(scale);
      wrapper.updateMatrixWorld(true);

      const scaledBox = new THREE.Box3().setFromObject(wrapper);
      const center = scaledBox.getCenter(new THREE.Vector3());
      // Shift inner model so wheel base rests at exact y = 0 and footprint is centered in XZ
      wrapper.position.set(-center.x, -scaledBox.min.y, -center.z);

      const normalizedRoot = new THREE.Group();
      normalizedRoot.add(wrapper);

      normalizedRoot.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.castShadow = castShadows;
        mesh.receiveShadow = !mobileLite;
        mesh.frustumCulled = true;
        if (mobileLite) {
          const convertMat = (m: THREE.Material): THREE.Material => {
            const std = m as THREE.MeshStandardMaterial;
            std.normalMap?.dispose();
            std.roughnessMap?.dispose();
            std.aoMap?.dispose();
            std.metalnessMap?.dispose();
            const lambert = new THREE.MeshLambertMaterial({
              color: std.color ? std.color.clone() : 0xcccccc,
              map: std.map ?? null,
              transparent: std.transparent,
              opacity: std.opacity,
            });
            std.dispose();
            return lambert;
          };
          mesh.material = Array.isArray(mesh.material)
            ? mesh.material.map(convertMat)
            : convertMat(mesh.material);
        } else {
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) {
            if (m && (m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
              const std = m as THREE.MeshStandardMaterial;
              std.envMapIntensity = Math.max(std.envMapIntensity ?? 1.0, 1.15);
              std.needsUpdate = true;
            }
          }
        }
      });

      for (let i = 0; i < maxCars; i++) {
        const clone = i === 0 ? normalizedRoot : normalizedRoot.clone(true);
        clone.name = `traffic-car-sedan-${i}`;
        this.carModels.push(clone);
        this.group.add(clone);
      }

      tracker.trackObject(this.group);
      this.syncInstances(0);
    } catch (err) {
      console.warn('[TrafficSystem] Falha ao carregar /models/car_sedan.glb:', err);
    } finally {
      dracoLoader.dispose();
    }
  }

  private isHazardAhead(
    wx: number,
    wz: number,
    fx: number,
    fz: number,
    hx: number,
    hz: number,
    minAhead: number,
    halfWidth: number
  ): boolean {
    const dx = hx - wx;
    const dz = hz - wz;
    const projFwd = dx * fx + dz * fz;
    if (projFwd > 0.5 && projFwd < minAhead) {
      return Math.abs(dx * -fz + dz * fx) < halfWidth;
    }
    return false;
  }

  public update(
    dt: number,
    playerX: number,
    playerZ: number,
    companionX: number,
    companionZ: number,
    bikeX: number,
    bikeZ: number,
    nightFactor: number
  ): void {
    if (this.cars.length === 0) return;

    const clampedDt = Math.min(0.05, Math.max(0.001, dt));

    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      const lane = this.lanes[car.laneIdx];
      const wx = lane.axis === 'x' ? car.along : lane.fixedCoord;
      const wz = lane.axis === 'x' ? lane.fixedCoord : car.along;

      // Forward unit vector
      const fx = lane.axis === 'x' ? lane.dir : 0;
      const fz = lane.axis === 'z' ? lane.dir : 0;

      // Check yield clearance ahead: player, companion, bicycle, or another car
      let mustYield =
        this.isHazardAhead(wx, wz, fx, fz, playerX, playerZ, 7.2, 2.2) ||
        this.isHazardAhead(wx, wz, fx, fz, companionX, companionZ, 7.2, 2.2) ||
        this.isHazardAhead(wx, wz, fx, fz, bikeX, bikeZ, 7.2, 2.2);

      if (!mustYield) {
        for (let j = 0; j < this.cars.length; j++) {
          if (i === j) continue;
          const other = this.cars[j];
          const oLane = this.lanes[other.laneIdx];
          const ox = oLane.axis === 'x' ? other.along : oLane.fixedCoord;
          const oz = oLane.axis === 'x' ? oLane.fixedCoord : other.along;
          if (this.isHazardAhead(wx, wz, fx, fz, ox, oz, 8.6, 2.75)) {
            mustYield = true;
            break;
          }
        }
      }

      const targetSpeed = mustYield ? 0 : car.maxSpeed;
      const rate = mustYield ? 5.2 : 2.1;
      car.speed = THREE.MathUtils.damp(car.speed, targetSpeed, rate, clampedDt);
      car.along += lane.dir * car.speed * clampedDt;

      if (lane.dir > 0 && car.along > lane.maxRange) {
        car.along = lane.minRange;
      } else if (lane.dir < 0 && car.along < lane.minRange) {
        car.along = lane.maxRange;
      }

      const nwx = lane.axis === 'x' ? car.along : lane.fixedCoord;
      const nwz = lane.axis === 'x' ? lane.fixedCoord : car.along;
      car.y = this.colliders.groundHeightAt(nwx, nwz);
    }

    this.syncInstances(nightFactor);
  }

  public resolveActorVehicleSeparation(pos: { x: number; z: number }, actorRadius: number): void {
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      const lane = this.lanes[car.laneIdx];
      const cx = lane.axis === 'x' ? car.along : lane.fixedCoord;
      const cz = lane.axis === 'x' ? lane.fixedCoord : car.along;
      const hx = (lane.axis === 'x' ? car.lenHalf : car.widthHalf) + actorRadius;
      const hz = (lane.axis === 'x' ? car.widthHalf : car.lenHalf) + actorRadius;
      const dx = pos.x - cx;
      const dz = pos.z - cz;
      if (Math.abs(dx) < hx && Math.abs(dz) < hz) {
        const penX = hx - Math.abs(dx);
        const penZ = hz - Math.abs(dz);
        if (penX < penZ) {
          pos.x += dx >= 0 ? penX : -penX;
        } else {
          pos.z += dz >= 0 ? penZ : -penZ;
        }
      }
    }
  }

  public isPointNearVehicle(px: number, pz: number, pad: number): boolean {
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      const lane = this.lanes[car.laneIdx];
      const cx = lane.axis === 'x' ? car.along : lane.fixedCoord;
      const cz = lane.axis === 'x' ? lane.fixedCoord : car.along;
      const hx = (lane.axis === 'x' ? car.lenHalf : car.widthHalf) + pad;
      const hz = (lane.axis === 'x' ? car.widthHalf : car.lenHalf) + pad;
      if (Math.abs(px - cx) <= hx && Math.abs(pz - cz) <= hz) {
        return true;
      }
    }
    return false;
  }

  private syncInstances(_nightFactor: number): void {
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      const lane = this.lanes[car.laneIdx];
      const wx = lane.axis === 'x' ? car.along : lane.fixedCoord;
      const wz = lane.axis === 'x' ? lane.fixedCoord : car.along;
      const yaw =
        lane.axis === 'x'
          ? lane.dir > 0
            ? Math.PI * 0.5
            : -Math.PI * 0.5
          : lane.dir > 0
            ? 0
            : Math.PI;

      if (i < this.carModels.length) {
        const model = this.carModels[i];
        model.position.set(wx, car.y, wz);
        model.rotation.set(0, yaw, 0);
      }

      if (this.shadowInst) {
        _carDummy.position.set(wx, car.y, wz);
        _carDummy.rotation.set(0, yaw, 0);
        _carDummy.scale.set(1, 1, 1);
        _carDummy.updateMatrix();
        this.shadowInst.setMatrixAt(i, _carDummy.matrix);
      }
    }

    if (this.shadowInst) {
      this.shadowInst.instanceMatrix.needsUpdate = true;
    }
  }
}
