import * as THREE from 'three';
import { ActiveGpsTarget } from './housePool';
import { STEP_UP_HEIGHT } from './physics';
import { WorldColliders } from './types';

const MAX_GPS_DASHES = 520;
const DASH_SPACING_METERS = 0.60;
const START_OFFSET_METERS = 1.15;
const END_OFFSET_METERS = 0.95;
const GROUND_Y_OFFSET = 0.03;
const DEVIATION_REPATH_METERS = 3.2;
const REPATH_INTERVAL_SEC = 1.8;

const ROUTE_CELL_SIZE = 1.5;

const _dashDummy = new THREE.Object3D();

const CARDINAL_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

class OrthoStreetRouter {
  private readonly minX: number;
  private readonly minZ: number;
  private readonly cellSize: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly cellCost: Float32Array; // 0 = blocked, >0 = traversal cost
  private readonly gScore: Float32Array;
  private readonly fScore: Float32Array;
  private readonly cameFrom: Int32Array;
  private readonly enteredDir: Int8Array;
  private readonly closed: Uint8Array;
  private readonly openHeap: Int32Array;

  constructor(world: WorldColliders) {
    this.cellSize = ROUTE_CELL_SIZE;
    this.minX = world.worldBounds.minX;
    this.minZ = world.worldBounds.minZ;
    this.cols = Math.max(8, Math.ceil((world.worldBounds.maxX - world.worldBounds.minX) / this.cellSize));
    this.rows = Math.max(8, Math.ceil((world.worldBounds.maxZ - world.worldBounds.minZ) / this.cellSize));

    const total = this.cols * this.rows;
    this.cellCost = new Float32Array(total);
    this.gScore = new Float32Array(total);
    this.fScore = new Float32Array(total);
    this.cameFrom = new Int32Array(total);
    this.enteredDir = new Int8Array(total);
    this.closed = new Uint8Array(total);
    this.openHeap = new Int32Array(total);

    const grid = world.spatialGrid;
    for (let gz = 0; gz < this.rows; gz++) {
      const wz = this.minZ + (gz + 0.5) * this.cellSize;
      for (let gx = 0; gx < this.cols; gx++) {
        const wx = this.minX + (gx + 0.5) * this.cellSize;
        const idx = gz * this.cols + gx;

        if (!grid) {
          this.cellCost[idx] = 2.0;
          continue;
        }

        // Sample 3x3 fine grid cells inside this 1.5m routing cell
        const fx0 = Math.max(0, Math.floor((wx - this.cellSize * 0.4 - grid.minX) / grid.cellSize));
        const fx1 = Math.min(grid.cols - 1, Math.floor((wx + this.cellSize * 0.4 - grid.minX) / grid.cellSize));
        const fz0 = Math.max(0, Math.floor((wz - this.cellSize * 0.4 - grid.minZ) / grid.cellSize));
        const fz1 = Math.min(grid.rows - 1, Math.floor((wz + this.cellSize * 0.4 - grid.minZ) / grid.cellSize));

        let blocked = false;
        let streetHits = 0;
        let sidewalkHits = 0;
        let samples = 0;

        for (let fz = fz0; fz <= fz1 && !blocked; fz++) {
          for (let fx = fx0; fx <= fx1; fx++) {
            const cid = fz * grid.cols + fx;
            samples++;
            if (grid.carGrid?.[cid]) {
              blocked = true;
              break;
            }
            if (grid.blocked[cid]) {
              const topY = grid.obstacleTopY ? grid.obstacleTopY[cid] : grid.maxHeight[cid];
              if (topY < -100 || topY - grid.groundY[cid] > STEP_UP_HEIGHT) {
                blocked = true;
                break;
              }
            }
            const curb = grid.curbGrid ? grid.curbGrid[cid] : 0;
            if (curb === 1) streetHits++;
            else if (curb === 2) sidewalkHits++;
          }
        }

        if (blocked || samples === 0) {
          this.cellCost[idx] = 0;
        } else if (streetHits >= samples * 0.45) {
          this.cellCost[idx] = 1.0; // Asphalt street strongly preferred
        } else if (sidewalkHits > 0) {
          this.cellCost[idx] = 5.5; // Sidewalk allowed for origin/destination approach
        } else {
          this.cellCost[idx] = 10.5; // Grass/park discouraged unless necessary
        }
      }
    }
  }

  private worldToGrid(wx: number, wz: number): [number, number] {
    const gx = Math.max(0, Math.min(this.cols - 1, Math.floor((wx - this.minX) / this.cellSize)));
    const gz = Math.max(0, Math.min(this.rows - 1, Math.floor((wz - this.minZ) / this.cellSize)));
    return [gx, gz];
  }

  private findNearestPassable(gx: number, gz: number): [number, number] {
    if (this.cellCost[gz * this.cols + gx] > 0) return [gx, gz];
    for (let r = 1; r <= 6; r++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
          const nx = gx + dx;
          const nz = gz + dz;
          if (nx < 0 || nx >= this.cols || nz < 0 || nz >= this.rows) continue;
          if (this.cellCost[nz * this.cols + nx] > 0) return [nx, nz];
        }
      }
    }
    return [gx, gz];
  }

  public findOrthogonalRoute(
    startX: number,
    startZ: number,
    endX: number,
    endZ: number,
    out: Array<{ x: number; z: number }>
  ): void {
    out.length = 0;
    const [rawSx, rawSz] = this.worldToGrid(startX, startZ);
    const [rawEx, rawEz] = this.worldToGrid(endX, endZ);
    const [sx, sz] = this.findNearestPassable(rawSx, rawSz);
    const [ex, ez] = this.findNearestPassable(rawEx, rawEz);

    const startIdx = sz * this.cols + sx;
    const endIdx = ez * this.cols + ex;

    if (startIdx === endIdx || this.cellCost[startIdx] === 0 || this.cellCost[endIdx] === 0) {
      out.push({ x: startX, z: startZ });
      if (Math.abs(endX - startX) > 0.4 && Math.abs(endZ - startZ) > 0.4) {
        out.push({ x: endX, z: startZ });
      }
      out.push({ x: endX, z: endZ });
      return;
    }

    this.gScore.fill(Infinity);
    this.fScore.fill(Infinity);
    this.cameFrom.fill(-1);
    this.enteredDir.fill(-1);
    this.closed.fill(0);

    let heapSize = 0;
    const pushHeap = (node: number) => {
      let i = heapSize++;
      this.openHeap[i] = node;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (this.fScore[this.openHeap[p]] <= this.fScore[this.openHeap[i]]) break;
        const tmp = this.openHeap[p];
        this.openHeap[p] = this.openHeap[i];
        this.openHeap[i] = tmp;
        i = p;
      }
    };
    const popHeap = (): number => {
      const top = this.openHeap[0];
      const last = this.openHeap[--heapSize];
      if (heapSize > 0) {
        let i = 0;
        this.openHeap[0] = last;
        while (true) {
          const l = i * 2 + 1;
          const r = l + 1;
          let smallest = i;
          if (l < heapSize && this.fScore[this.openHeap[l]] < this.fScore[this.openHeap[smallest]]) smallest = l;
          if (r < heapSize && this.fScore[this.openHeap[r]] < this.fScore[this.openHeap[smallest]]) smallest = r;
          if (smallest === i) break;
          const tmp = this.openHeap[i];
          this.openHeap[i] = this.openHeap[smallest];
          this.openHeap[smallest] = tmp;
          i = smallest;
        }
      }
      return top;
    };

    this.gScore[startIdx] = 0;
    this.fScore[startIdx] = Math.abs(ex - sx) + Math.abs(ez - sz);
    pushHeap(startIdx);

    let found = false;
    let expanded = 0;
    const maxExpand = 18000;

    while (heapSize > 0 && expanded++ < maxExpand) {
      const cur = popHeap();
      if (this.closed[cur]) continue;
      if (cur === endIdx) {
        found = true;
        break;
      }
      this.closed[cur] = 1;

      const cx = cur % this.cols;
      const cz = Math.floor(cur / this.cols);
      const prevDir = this.enteredDir[cur];

      for (let d = 0; d < 4; d++) {
        const [dx, dz] = CARDINAL_DIRS[d];
        const nx = cx + dx;
        const nz = cz + dz;
        if (nx < 0 || nx >= this.cols || nz < 0 || nz >= this.rows) continue;
        const nIdx = nz * this.cols + nx;
        if (this.closed[nIdx]) continue;
        const nCost = this.cellCost[nIdx];
        if (nCost <= 0) continue;

        // Turn penalty favors crisp straight street axes and minimal 90-degree corners
        const turnPenalty = prevDir >= 0 && prevDir !== d ? 4.2 : 0;
        const tentativeG = this.gScore[cur] + nCost + turnPenalty;
        if (tentativeG < this.gScore[nIdx]) {
          this.cameFrom[nIdx] = cur;
          this.enteredDir[nIdx] = d;
          this.gScore[nIdx] = tentativeG;
          this.fScore[nIdx] = tentativeG + (Math.abs(ex - nx) + Math.abs(ez - nz));
          pushHeap(nIdx);
        }
      }
    }

    if (!found) {
      out.push({ x: startX, z: startZ });
      if (Math.abs(endX - startX) > 0.4 && Math.abs(endZ - startZ) > 0.4) {
        out.push({ x: endX, z: startZ });
      }
      out.push({ x: endX, z: endZ });
      return;
    }

    // Reconstruct raw cardinal grid chain
    const chain: number[] = [];
    let curr = endIdx;
    while (curr !== -1) {
      chain.push(curr);
      if (curr === startIdx) break;
      curr = this.cameFrom[curr];
    }
    chain.reverse();

    // Compress collinear cells into crisp 90-degree orthogonal corner vertices
    out.push({ x: startX, z: startZ });
    let lastDir = -1;
    const corners: Array<{ x: number; z: number }> = [];
    for (let i = 1; i < chain.length; i++) {
      const d = this.enteredDir[chain[i]];
      if (d !== lastDir) {
        if (lastDir !== -1) {
          const prevCell = chain[i - 1];
          const gx = prevCell % this.cols;
          const gz = Math.floor(prevCell / this.cols);
          corners.push({
            x: this.minX + (gx + 0.5) * this.cellSize,
            z: this.minZ + (gz + 0.5) * this.cellSize,
          });
        }
        lastDir = d;
      }
    }

    // Snap first corner orthogonally to startX/startZ and last corner orthogonally to endX/endZ
    if (corners.length > 0) {
      const first = corners[0];
      if (Math.abs(first.x - startX) < Math.abs(first.z - startZ)) {
        first.x = startX;
      } else {
        first.z = startZ;
      }
      const last = corners[corners.length - 1];
      if (Math.abs(endX - last.x) < Math.abs(endZ - last.z)) {
        last.x = endX;
      } else {
        last.z = endZ;
      }
      for (let i = 0; i < corners.length; i++) {
        out.push(corners[i]);
      }
    } else if (Math.abs(endX - startX) > 0.4 && Math.abs(endZ - startZ) > 0.4) {
      out.push({ x: endX, z: startZ });
    }
    out.push({ x: endX, z: endZ });
  }
}

/**
 * 3D Thin Orthogonal Street-Aligned Ground GPS Trail + Glowing Destination Door Ring.
 * Renders crisp 0.08m × 0.34m luminous dashes along 90-degree street axes, dynamically
 * consuming passed dashes behind the Elders and syncing the exact polyline to the 2D minimap.
 */
export class GpsGuide3D {
  public readonly group: THREE.Group;

  private readonly dashGeo: THREE.PlaneGeometry;
  private readonly dashMat: THREE.MeshBasicMaterial;
  private readonly dashInstanced: THREE.InstancedMesh;

  private readonly ringGroup: THREE.Group;
  private readonly outerRingGeo: THREE.RingGeometry;
  private readonly innerRingGeo: THREE.RingGeometry;
  private readonly outerRingMat: THREE.MeshBasicMaterial;
  private readonly innerRingMat: THREE.MeshBasicMaterial;
  private readonly outerRingMesh: THREE.Mesh;
  private readonly innerRingMesh: THREE.Mesh;

  private router: OrthoStreetRouter | null = null;
  private lastWorldRef: WorldColliders | null = null;

  private lastTargetKey = '';
  private lastPathStartX = 0;
  private lastPathStartZ = 0;
  private repathTimer = 0;
  private animTime = 0;
  private baptismRouteActive = false;

  // Full orthogonal route polyline + dynamically trimmed remaining route for minimap sync
  private readonly routeVertices: Array<{ x: number; z: number }> = [];
  private readonly remainingVertices: Array<{ x: number; z: number }> = [];

  // Pre-allocated dash buffers (zero per-frame heap allocations)
  private dashCount = 0;
  private readonly dashX = new Float32Array(MAX_GPS_DASHES);
  private readonly dashY = new Float32Array(MAX_GPS_DASHES);
  private readonly dashZ = new Float32Array(MAX_GPS_DASHES);
  private readonly dashYaw = new Float32Array(MAX_GPS_DASHES);
  private readonly dashDist = new Float32Array(MAX_GPS_DASHES);

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'gps-guide-3d';
    this.group.visible = false;

    this.dashGeo = new THREE.PlaneGeometry(0.08, 0.34);
    this.dashGeo.rotateX(-Math.PI / 2);

    this.dashMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });

    this.dashInstanced = new THREE.InstancedMesh(this.dashGeo, this.dashMat, MAX_GPS_DASHES);
    this.dashInstanced.name = 'gps-ground-dashes';
    this.dashInstanced.count = 0;
    this.dashInstanced.castShadow = false;
    this.dashInstanced.receiveShadow = false;
    this.dashInstanced.frustumCulled = false;
    this.group.add(this.dashInstanced);

    // Glowing Door Threshold Ring
    this.ringGroup = new THREE.Group();
    this.ringGroup.name = 'gps-destination-ring';
    this.outerRingGeo = new THREE.RingGeometry(0.68, 0.86, 36);
    this.outerRingGeo.rotateX(-Math.PI / 2);
    this.innerRingGeo = new THREE.RingGeometry(0.36, 0.48, 32);
    this.innerRingGeo.rotateX(-Math.PI / 2);

    this.outerRingMat = new THREE.MeshBasicMaterial({
      color: 0xffc64b,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });

    this.innerRingMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });

    this.outerRingMesh = new THREE.Mesh(this.outerRingGeo, this.outerRingMat);
    this.outerRingMesh.castShadow = false;
    this.outerRingMesh.receiveShadow = false;

    this.innerRingMesh = new THREE.Mesh(this.innerRingGeo, this.innerRingMat);
    this.innerRingMesh.position.y = 0.005;
    this.innerRingMesh.castShadow = false;
    this.innerRingMesh.receiveShadow = false;

    this.ringGroup.add(this.outerRingMesh);
    this.ringGroup.add(this.innerRingMesh);
    this.group.add(this.ringGroup);
  }

  public getRoutePoints(): ReadonlyArray<{ x: number; z: number }> {
    return this.remainingVertices;
  }

  public isBaptismTarget(): boolean {
    return this.baptismRouteActive;
  }

  private ensureRouter(world: WorldColliders): OrthoStreetRouter {
    if (!this.router || this.lastWorldRef !== world) {
      this.lastWorldRef = world;
      this.router = new OrthoStreetRouter(world);
    }
    return this.router;
  }

  private rebuildDashes(
    startX: number,
    startZ: number,
    target: ActiveGpsTarget,
    world: WorldColliders
  ): void {
    const router = this.ensureRouter(world);
    router.findOrthogonalRoute(startX, startZ, target.x, target.z, this.routeVertices);

    let totalLen = 0;
    for (let i = 1; i < this.routeVertices.length; i++) {
      const a = this.routeVertices[i - 1];
      const b = this.routeVertices[i];
      totalLen += Math.hypot(b.x - a.x, b.z - a.z);
    }

    let count = 0;
    if (totalLen > START_OFFSET_METERS + END_OFFSET_METERS) {
      const usableEnd = totalLen - END_OFFSET_METERS;
      let nextSampleDist = 0.35;
      let accumDist = 0;

      for (let i = 1; i < this.routeVertices.length && count < MAX_GPS_DASHES; i++) {
        const a = this.routeVertices[i - 1];
        const b = this.routeVertices[i];
        const segDx = b.x - a.x;
        const segDz = b.z - a.z;
        const segLen = Math.hypot(segDx, segDz);

        if (segLen > 0.05) {
          const segYaw = Math.atan2(segDx, segDz);
          const segStartDist = accumDist;
          const segEndDist = accumDist + segLen;

          while (nextSampleDist <= segEndDist && nextSampleDist <= usableEnd && count < MAX_GPS_DASHES) {
            const t = (nextSampleDist - segStartDist) / segLen;
            const px = a.x + segDx * t;
            const pz = a.z + segDz * t;
            this.dashX[count] = px;
            this.dashY[count] = world.groundHeightAt(px, pz) + GROUND_Y_OFFSET;
            this.dashZ[count] = pz;
            this.dashYaw[count] = segYaw;
            this.dashDist[count] = nextSampleDist;
            count++;
            nextSampleDist += DASH_SPACING_METERS;
          }
          accumDist = segEndDist;
        }
      }
    }

    this.dashCount = count;
  }

  private computeProjectionAlongRoute(
    px: number,
    pz: number
  ): { progressDist: number; minDistToPolyline: number; bestSegIdx: number; bestSegX: number; bestSegZ: number } {
    let bestDistSq = Infinity;
    let progressDist = 0;
    let accum = 0;
    let bestSegIdx = 1;
    let bestSegX = px;
    let bestSegZ = pz;

    for (let i = 1; i < this.routeVertices.length; i++) {
      const a = this.routeVertices[i - 1];
      const b = this.routeVertices[i];
      const vx = b.x - a.x;
      const vz = b.z - a.z;
      const lenSq = vx * vx + vz * vz;
      const len = Math.sqrt(lenSq);
      let t = lenSq > 1e-6 ? ((px - a.x) * vx + (pz - a.z) * vz) / lenSq : 0;
      t = Math.max(0, Math.min(1, t));
      const projX = a.x + vx * t;
      const projZ = a.z + vz * t;
      const dSq = (px - projX) * (px - projX) + (pz - projZ) * (pz - projZ);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        progressDist = accum + len * t;
        bestSegIdx = i;
        bestSegX = projX;
        bestSegZ = projZ;
      }
      accum += len;
    }

    return {
      progressDist,
      minDistToPolyline: Math.sqrt(bestDistSq),
      bestSegIdx,
      bestSegX,
      bestSegZ,
    };
  }

  public update(
    dt: number,
    playerX: number,
    playerZ: number,
    world: WorldColliders | null,
    target: ActiveGpsTarget | null
  ): void {
    if (!target || !world) {
      this.group.visible = false;
      this.dashInstanced.count = 0;
      this.lastTargetKey = '';
      this.routeVertices.length = 0;
      this.remainingVertices.length = 0;
      this.baptismRouteActive = false;
      return;
    }

    this.group.visible = true;
    const safeDt = Math.min(0.05, Math.max(0, dt));
    this.animTime += safeDt;
    this.repathTimer += safeDt;

    const isBaptism =
      target.houseId === 'chapel_vila_mariana' ||
      target.appointmentId === 'chapel_baptism_route' ||
      target.personName.toLowerCase().includes('batismo');
    this.baptismRouteActive = isBaptism;

    if (isBaptism) {
      this.dashMat.color.setHex(0xfbbf24);
      this.innerRingMat.color.setHex(0xfbbf24);
    } else {
      this.dashMat.color.setHex(0x38bdf8);
      this.innerRingMat.color.setHex(0x38bdf8);
    }

    const targetKey = `${target.houseId}:${target.x.toFixed(2)}:${target.z.toFixed(2)}`;
    const proj =
      this.routeVertices.length >= 2
        ? this.computeProjectionAlongRoute(playerX, playerZ)
        : null;

    const deviated = !proj || proj.minDistToPolyline > DEVIATION_REPATH_METERS;
    const movedSinceBuildSq =
      (playerX - this.lastPathStartX) * (playerX - this.lastPathStartX) +
      (playerZ - this.lastPathStartZ) * (playerZ - this.lastPathStartZ);

    if (
      targetKey !== this.lastTargetKey ||
      (deviated && (this.repathTimer >= 0.45 || movedSinceBuildSq > 1.5)) ||
      (this.repathTimer >= REPATH_INTERVAL_SEC && proj && proj.minDistToPolyline > 2.2)
    ) {
      this.lastTargetKey = targetKey;
      this.lastPathStartX = playerX;
      this.lastPathStartZ = playerZ;
      this.repathTimer = 0;
      this.rebuildDashes(playerX, playerZ, target, world);
    }

    const activeProj =
      this.routeVertices.length >= 2
        ? this.computeProjectionAlongRoute(playerX, playerZ)
        : { progressDist: 0, minDistToPolyline: 0, bestSegIdx: 1, bestSegX: playerX, bestSegZ: playerZ };

    // Update trimmed remainingVertices for 2D Minimap & Phone Map
    this.remainingVertices.length = 0;
    if (this.routeVertices.length >= 2) {
      this.remainingVertices.push({ x: activeProj.bestSegX, z: activeProj.bestSegZ });
      for (let i = activeProj.bestSegIdx; i < this.routeVertices.length; i++) {
        this.remainingVertices.push(this.routeVertices[i]);
      }
    }

    // Consume passed dashes smoothly behind Elders and animate luminous forward flow
    const minVisibleDist = activeProj.progressDist + START_OFFSET_METERS;
    let visibleCount = 0;
    for (let i = 0; i < this.dashCount; i++) {
      if (this.dashDist[i] < minVisibleDist) continue;
      const pulse = 0.88 + 0.16 * Math.sin(this.animTime * 5.2 - this.dashDist[i] * 1.4);
      _dashDummy.position.set(this.dashX[i], this.dashY[i], this.dashZ[i]);
      _dashDummy.rotation.set(0, this.dashYaw[i], 0);
      _dashDummy.scale.set(1, 1, pulse);
      _dashDummy.updateMatrix();
      this.dashInstanced.setMatrixAt(visibleCount++, _dashDummy.matrix);
    }
    this.dashInstanced.count = visibleCount;
    this.dashInstanced.instanceMatrix.needsUpdate = true;
    this.dashMat.opacity = 0.78 + 0.12 * Math.sin(this.animTime * 2.8);

    // Position and pulse destination glowing ring on the porch threshold
    const ringY = world.groundHeightAt(target.x, target.z) + GROUND_Y_OFFSET + 0.02;
    this.ringGroup.position.set(target.x, ringY, target.z);
    const pulse = 1 + 0.08 * Math.sin(this.animTime * 3.2);
    this.outerRingMesh.scale.set(pulse, 1, pulse);
    const innerPulse = 1 + 0.11 * Math.cos(this.animTime * 3.8);
    this.innerRingMesh.scale.set(innerPulse, 1, innerPulse);
    this.outerRingMat.opacity = 0.72 + 0.22 * Math.sin(this.animTime * 3.2);
    this.innerRingMat.opacity = 0.65 + 0.2 * Math.cos(this.animTime * 3.8);
  }

  public dispose(): void {
    this.dashGeo.dispose();
    this.dashMat.dispose();
    this.outerRingGeo.dispose();
    this.innerRingGeo.dispose();
    this.outerRingMat.dispose();
    this.innerRingMat.dispose();
    this.dashInstanced.dispose();
    this.group.clear();
    this.group.removeFromParent();
    this.router = null;
    this.lastWorldRef = null;
    this.routeVertices.length = 0;
    this.remainingVertices.length = 0;
  }
}
