import { WorldColliders } from './types';

export interface Waypoint {
  x: number;
  z: number;
}

export class NavGrid2D {
  private readonly minX: number;
  private readonly minZ: number;
  private readonly cellSize: number = 0.5;
  private readonly cols: number;
  private readonly rows: number;
  private readonly blocked: Uint8Array;

  // Reusable typed arrays to keep A* zero-allocation at runtime
  private readonly gScore: Float32Array;
  private readonly fScore: Float32Array;
  private readonly parent: Int32Array;
  private readonly closed: Uint8Array;
  private readonly inOpen: Uint8Array;
  private readonly heap: Int32Array;

  constructor(world: WorldColliders, clearanceRadius: number) {
    if (world.spatialGrid) {
      const g = world.spatialGrid;
      this.minX = g.minX;
      this.minZ = g.minZ;
      this.cellSize = g.cellSize;
      this.cols = g.cols;
      this.rows = g.rows;
    } else {
      this.minX = Math.floor(world.worldBounds.minX);
      this.minZ = Math.floor(world.worldBounds.minZ);
      this.cellSize = 0.5;
      const spanX = Math.ceil(world.worldBounds.maxX) - this.minX;
      const spanZ = Math.ceil(world.worldBounds.maxZ) - this.minZ;
      this.cols = Math.max(16, Math.ceil(spanX / this.cellSize));
      this.rows = Math.max(16, Math.ceil(spanZ / this.cellSize));
    }

    const n = this.cols * this.rows;
    this.blocked = new Uint8Array(n);
    this.gScore = new Float32Array(n);
    this.fScore = new Float32Array(n);
    this.parent = new Int32Array(n);
    this.closed = new Uint8Array(n);
    this.inOpen = new Uint8Array(n);
    this.heap = new Int32Array(n);

    if (world.spatialGrid) {
      const src = world.spatialGrid.blocked;
      const padCells = Math.max(1, Math.ceil(clearanceRadius / this.cellSize));
      for (let gz = 0; gz < this.rows; gz++) {
        const wx = this.minX + 0.5 * this.cellSize;
        const wz = this.minZ + (gz + 0.5) * this.cellSize;
        const outOfBoundsZ =
          wz < world.worldBounds.minZ + clearanceRadius ||
          wz > world.worldBounds.maxZ - clearanceRadius;
        for (let gx = 0; gx < this.cols; gx++) {
          const idx = gz * this.cols + gx;
          if (outOfBoundsZ) {
            this.blocked[idx] = 1;
            continue;
          }
          const cx = wx + gx * this.cellSize;
          if (
            cx < world.worldBounds.minX + clearanceRadius ||
            cx > world.worldBounds.maxX - clearanceRadius
          ) {
            this.blocked[idx] = 1;
            continue;
          }
          if (src[idx]) {
            const z0 = Math.max(0, gz - padCells);
            const z1 = Math.min(this.rows - 1, gz + padCells);
            const x0 = Math.max(0, gx - padCells);
            const x1 = Math.min(this.cols - 1, gx + padCells);
            for (let nz = z0; nz <= z1; nz++) {
              for (let nx = x0; nx <= x1; nx++) {
                this.blocked[nz * this.cols + nx] = 1;
              }
            }
          }
        }
      }
    } else {
      for (let gz = 0; gz < this.rows; gz++) {
        const wz = this.minZ + (gz + 0.5) * this.cellSize;
        for (let gx = 0; gx < this.cols; gx++) {
          const wx = this.minX + (gx + 0.5) * this.cellSize;
          if (this.isPointBlocked(wx, wz, clearanceRadius, world)) {
            this.blocked[gz * this.cols + gx] = 1;
          }
        }
      }
    }
  }

  private isPointBlocked(
    x: number,
    z: number,
    pad: number,
    world: WorldColliders
  ): boolean {
    if (
      x < world.worldBounds.minX + pad ||
      x > world.worldBounds.maxX - pad ||
      z < world.worldBounds.minZ + pad ||
      z > world.worldBounds.maxZ - pad
    ) {
      return true;
    }
    for (let i = 0; i < world.aabbs.length; i++) {
      const b = world.aabbs[i];
      if (x >= b.minX - pad && x <= b.maxX + pad && z >= b.minZ - pad && z <= b.maxZ + pad) {
        return true;
      }
    }
    for (let i = 0; i < world.circles.length; i++) {
      const c = world.circles[i];
      const r = c.radius + pad;
      const dx = x - c.x;
      const dz = z - c.z;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  }

  private worldToCell(x: number, z: number): { gx: number; gz: number } {
    const gx = Math.max(
      0,
      Math.min(this.cols - 1, Math.floor((x - this.minX) / this.cellSize))
    );
    const gz = Math.max(
      0,
      Math.min(this.rows - 1, Math.floor((z - this.minZ) / this.cellSize))
    );
    return { gx, gz };
  }

  private cellToWorld(gx: number, gz: number): Waypoint {
    return {
      x: this.minX + (gx + 0.5) * this.cellSize,
      z: this.minZ + (gz + 0.5) * this.cellSize,
    };
  }

  private findNearestWalkable(gx: number, gz: number): { gx: number; gz: number } {
    if (!this.blocked[gz * this.cols + gx]) return { gx, gz };
    for (let r = 1; r <= 6; r++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          const nx = gx + dx;
          const nz = gz + dz;
          if (
            nx >= 0 &&
            nx < this.cols &&
            nz >= 0 &&
            nz < this.rows &&
            !this.blocked[nz * this.cols + nx]
          ) {
            return { gx: nx, gz: nz };
          }
        }
      }
    }
    return { gx, gz };
  }

  public hasLineOfSight(x0: number, z0: number, x1: number, z1: number): boolean {
    const dist = Math.hypot(x1 - x0, z1 - z0);
    const steps = Math.max(2, Math.ceil(dist / 0.45));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const px = x0 + (x1 - x0) * t;
      const pz = z0 + (z1 - z0) * t;
      const { gx, gz } = this.worldToCell(px, pz);
      if (this.blocked[gz * this.cols + gx]) return false;
    }
    return true;
  }

  public findPath(startX: number, startZ: number, goalX: number, goalZ: number): Waypoint[] {
    if (this.hasLineOfSight(startX, startZ, goalX, goalZ)) {
      return [{ x: goalX, z: goalZ }];
    }

    const sRaw = this.worldToCell(startX, startZ);
    const gRaw = this.worldToCell(goalX, goalZ);
    const start = this.findNearestWalkable(sRaw.gx, sRaw.gz);
    const goal = this.findNearestWalkable(gRaw.gx, gRaw.gz);

    const startIdx = start.gz * this.cols + start.gx;
    const goalIdx = goal.gz * this.cols + goal.gx;
    if (startIdx === goalIdx) return [{ x: goalX, z: goalZ }];

    this.gScore.fill(1e9);
    this.fScore.fill(1e9);
    this.parent.fill(-1);
    this.closed.fill(0);
    this.inOpen.fill(0);

    let heapLen = 0;
    const pushHeap = (idx: number) => {
      let i = heapLen++;
      this.heap[i] = idx;
      this.inOpen[idx] = 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (this.fScore[this.heap[p]] <= this.fScore[this.heap[i]]) break;
        const tmp = this.heap[p];
        this.heap[p] = this.heap[i];
        this.heap[i] = tmp;
        i = p;
      }
    };

    const popHeap = (): number => {
      const top = this.heap[0];
      this.inOpen[top] = 0;
      const last = this.heap[--heapLen];
      if (heapLen > 0) {
        this.heap[0] = last;
        let i = 0;
        while (true) {
          const l = (i << 1) + 1;
          const r = l + 1;
          let smallest = i;
          if (l < heapLen && this.fScore[this.heap[l]] < this.fScore[this.heap[smallest]]) {
            smallest = l;
          }
          if (r < heapLen && this.fScore[this.heap[r]] < this.fScore[this.heap[smallest]]) {
            smallest = r;
          }
          if (smallest === i) break;
          const tmp = this.heap[i];
          this.heap[i] = this.heap[smallest];
          this.heap[smallest] = tmp;
          i = smallest;
        }
      }
      return top;
    };

    const octile = (ax: number, az: number, bx: number, bz: number) => {
      const dx = Math.abs(ax - bx);
      const dz = Math.abs(az - bz);
      return Math.max(dx, dz) + 0.41421356 * Math.min(dx, dz);
    };

    this.gScore[startIdx] = 0;
    this.fScore[startIdx] = octile(start.gx, start.gz, goal.gx, goal.gz);
    pushHeap(startIdx);

    const dirs = [
      [1, 0, 1],
      [-1, 0, 1],
      [0, 1, 1],
      [0, -1, 1],
      [1, 1, 1.41421356],
      [1, -1, 1.41421356],
      [-1, 1, 1.41421356],
      [-1, -1, 1.41421356],
    ];

    let found = false;
    let expansions = 0;
    const maxExpansions = 10000;

    while (heapLen > 0 && expansions < maxExpansions) {
      const cur = popHeap();
      if (cur === goalIdx) {
        found = true;
        break;
      }
      this.closed[cur] = 1;
      expansions++;

      const cx = cur % this.cols;
      const cz = (cur - cx) / this.cols;

      for (let d = 0; d < 8; d++) {
        const dx = dirs[d][0];
        const dz = dirs[d][1];
        const cost = dirs[d][2];
        const nx = cx + dx;
        const nz = cz + dz;
        if (nx < 0 || nx >= this.cols || nz < 0 || nz >= this.rows) continue;
        const nIdx = nz * this.cols + nx;
        if (this.closed[nIdx] || this.blocked[nIdx]) continue;

        // Guard diagonal corner-cutting against adjacent walls
        if (dx !== 0 && dz !== 0) {
          if (
            this.blocked[cz * this.cols + nx] ||
            this.blocked[nz * this.cols + cx]
          ) {
            continue;
          }
        }

        const tentativeG = this.gScore[cur] + cost;
        if (tentativeG < this.gScore[nIdx]) {
          this.parent[nIdx] = cur;
          this.gScore[nIdx] = tentativeG;
          this.fScore[nIdx] = tentativeG + octile(nx, nz, goal.gx, goal.gz);
          if (!this.inOpen[nIdx]) {
            pushHeap(nIdx);
          }
        }
      }
    }

    if (!found) {
      return [{ x: goalX, z: goalZ }];
    }

    // Reconstruct raw path
    const raw: Waypoint[] = [];
    let cur = goalIdx;
    while (cur !== -1 && cur !== startIdx) {
      const gx = cur % this.cols;
      const gz = (cur - gx) / this.cols;
      raw.push(this.cellToWorld(gx, gz));
      cur = this.parent[cur];
    }
    raw.reverse();
    if (raw.length > 0) {
      raw[raw.length - 1] = { x: goalX, z: goalZ };
    }

    // Smooth string-pulling to remove unnecessary grid corners
    const smoothed: Waypoint[] = [];
    let anchorX = startX;
    let anchorZ = startZ;
    let i = 0;
    while (i < raw.length) {
      let farthest = i;
      for (let j = raw.length - 1; j > i; j--) {
        if (this.hasLineOfSight(anchorX, anchorZ, raw[j].x, raw[j].z)) {
          farthest = j;
          break;
        }
      }
      smoothed.push(raw[farthest]);
      anchorX = raw[farthest].x;
      anchorZ = raw[farthest].z;
      i = farthest + 1;
    }

    return smoothed;
  }
}
