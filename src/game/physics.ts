import * as THREE from 'three';
import { MissionaryActor } from './character';
import { WorldColliders } from './types';

export const ACTOR_RADIUS = 0.34;
export const GRAVITY = 18.0;
export const STEP_UP_HEIGHT = 0.35;
export const JUMP_VELOCITY = 5.1;

function isCellLowStepObstacle(
  grid: NonNullable<WorldColliders['spatialGrid']>,
  cid: number,
  actorY?: number
): boolean {
  if (actorY === undefined) return false;
  if (grid.carGrid?.[cid]) return false;
  const topY = grid.obstacleTopY ? grid.obstacleTopY[cid] : grid.maxHeight[cid];
  return topY > -100 && topY <= actorY + STEP_UP_HEIGHT;
}

export function isPointBlocked(
  x: number,
  z: number,
  pad: number,
  world: WorldColliders,
  actorY?: number
): boolean {
  if (
    x < world.worldBounds.minX + pad ||
    x > world.worldBounds.maxX - pad ||
    z < world.worldBounds.minZ + pad ||
    z > world.worldBounds.maxZ - pad
  ) {
    return true;
  }

  const grid = world.spatialGrid;
  if (grid) {
    const gx0 = Math.max(0, Math.floor((x - pad - grid.minX) / grid.cellSize));
    const gx1 = Math.min(grid.cols - 1, Math.floor((x + pad - grid.minX) / grid.cellSize));
    const gz0 = Math.max(0, Math.floor((z - pad - grid.minZ) / grid.cellSize));
    const gz1 = Math.min(grid.rows - 1, Math.floor((z + pad - grid.minZ) / grid.cellSize));
    const padSq = pad * pad;

    for (let gz = gz0; gz <= gz1; gz++) {
      const cellMinZ = grid.minZ + gz * grid.cellSize;
      const cellMaxZ = cellMinZ + grid.cellSize;
      const closestZ = Math.max(cellMinZ, Math.min(z, cellMaxZ));
      const dz = z - closestZ;
      for (let gx = gx0; gx <= gx1; gx++) {
        const cid = gz * grid.cols + gx;
        if (!grid.blocked[cid]) continue;
        if (isCellLowStepObstacle(grid, cid, actorY)) continue;
        const cellMinX = grid.minX + gx * grid.cellSize;
        const cellMaxX = cellMinX + grid.cellSize;
        const closestX = Math.max(cellMinX, Math.min(x, cellMaxX));
        const dx = x - closestX;
        if (dx * dx + dz * dz < padSq) {
          return true;
        }
      }
    }
    return false;
  }

  for (let i = 0; i < world.aabbs.length; i++) {
    const b = world.aabbs[i];
    if (actorY !== undefined && b.maxY <= actorY + STEP_UP_HEIGHT) continue;
    if (x >= b.minX - pad && x <= b.maxX + pad && z >= b.minZ - pad && z <= b.maxZ + pad) {
      return true;
    }
  }
  for (let i = 0; i < world.circles.length; i++) {
    const c = world.circles[i];
    if (actorY !== undefined && c.maxY <= actorY + STEP_UP_HEIGHT) continue;
    const r = c.radius + pad;
    const dx = x - c.x;
    const dz = z - c.z;
    if (dx * dx + dz * dz < r * r) return true;
  }
  return false;
}

/**
 * Resolves circle vs AABB/grid and circle vs circle horizontal collisions,
 * keeping characters sliding smoothly along walls, curbs, cars, poles, and trees,
 * while automatically allowing step-up over low curbs/obstacles <= 0.35m.
 */
export function resolveHorizontalCollisions(
  x: number,
  z: number,
  radius: number,
  world: WorldColliders,
  out?: { x: number; z: number },
  actorY?: number
): { x: number; z: number } {
  let px = THREE.MathUtils.clamp(
    x,
    world.worldBounds.minX + radius,
    world.worldBounds.maxX - radius
  );
  let pz = THREE.MathUtils.clamp(
    z,
    world.worldBounds.minZ + radius,
    world.worldBounds.maxZ - radius
  );

  const grid = world.spatialGrid;
  if (grid) {
    const rSq = radius * radius;
    for (let pass = 0; pass < 3; pass++) {
      const gx0 = Math.max(0, Math.floor((px - radius - grid.minX) / grid.cellSize));
      const gx1 = Math.min(grid.cols - 1, Math.floor((px + radius - grid.minX) / grid.cellSize));
      const gz0 = Math.max(0, Math.floor((pz - radius - grid.minZ) / grid.cellSize));
      const gz1 = Math.min(grid.rows - 1, Math.floor((pz + radius - grid.minZ) / grid.cellSize));

      for (let gz = gz0; gz <= gz1; gz++) {
        const minZ = grid.minZ + gz * grid.cellSize;
        const maxZ = minZ + grid.cellSize;
        for (let gx = gx0; gx <= gx1; gx++) {
          const cid = gz * grid.cols + gx;
          if (!grid.blocked[cid]) continue;
          if (isCellLowStepObstacle(grid, cid, actorY)) continue;

          const minX = grid.minX + gx * grid.cellSize;
          const maxX = minX + grid.cellSize;

          const closestX = Math.max(minX, Math.min(px, maxX));
          const closestZ = Math.max(minZ, Math.min(pz, maxZ));
          const dx = px - closestX;
          const dz = pz - closestZ;
          const distSq = dx * dx + dz * dz;

          if (distSq < rSq) {
            if (distSq > 1e-8) {
              const dist = Math.sqrt(distSq);
              const overlap = radius - dist;
              px += (dx / dist) * overlap;
              pz += (dz / dist) * overlap;
            } else {
              const leftPen = px - minX;
              const rightPen = maxX - px;
              const topPen = pz - minZ;
              const botPen = maxZ - pz;
              const minPen = Math.min(leftPen, rightPen, topPen, botPen);
              if (minPen === leftPen) px = minX - radius;
              else if (minPen === rightPen) px = maxX + radius;
              else if (minPen === topPen) pz = minZ - radius;
              else pz = maxZ + radius;
            }
          }
        }
      }
    }

    const res = out ?? { x: 0, z: 0 };
    res.x = THREE.MathUtils.clamp(px, world.worldBounds.minX + radius, world.worldBounds.maxX - radius);
    res.z = THREE.MathUtils.clamp(pz, world.worldBounds.minZ + radius, world.worldBounds.maxZ - radius);
    return res;
  }

  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < world.aabbs.length; i++) {
      const box = world.aabbs[i];
      if (actorY !== undefined && box.maxY <= actorY + STEP_UP_HEIGHT) continue;

      const closestX = Math.max(box.minX, Math.min(px, box.maxX));
      const closestZ = Math.max(box.minZ, Math.min(pz, box.maxZ));
      const dx = px - closestX;
      const dz = pz - closestZ;
      const distSq = dx * dx + dz * dz;

      if (distSq < radius * radius) {
        if (distSq > 1e-8) {
          const dist = Math.sqrt(distSq);
          const overlap = radius - dist;
          px += (dx / dist) * overlap;
          pz += (dz / dist) * overlap;
        } else {
          const leftPen = px - box.minX;
          const rightPen = box.maxX - px;
          const topPen = pz - box.minZ;
          const botPen = box.maxZ - pz;
          const minPen = Math.min(leftPen, rightPen, topPen, botPen);
          if (minPen === leftPen) px = box.minX - radius;
          else if (minPen === rightPen) px = box.maxX + radius;
          else if (minPen === topPen) pz = box.minZ - radius;
          else pz = box.maxZ + radius;
        }
      }
    }

    for (let i = 0; i < world.circles.length; i++) {
      const c = world.circles[i];
      if (actorY !== undefined && c.maxY <= actorY + STEP_UP_HEIGHT) continue;
      const minD = radius + c.radius;
      const dx = px - c.x;
      const dz = pz - c.z;
      const distSq = dx * dx + dz * dz;
      if (distSq < minD * minD) {
        const dist = Math.sqrt(distSq) || 0.001;
        const overlap = minD - dist;
        px += (dx / dist) * overlap;
        pz += (dz / dist) * overlap;
      }
    }
  }

  const res = out ?? { x: 0, z: 0 };
  res.x = px;
  res.z = pz;
  return res;
}

/**
 * Samples the terrain height including any low steppable ledge/curb/planter <= actorY + STEP_UP_HEIGHT.
 */
export function sampleSteppableGroundY(
  x: number,
  z: number,
  actorY: number,
  world: WorldColliders
): number {
  let gy = world.groundHeightAt(x, z);
  const grid = world.spatialGrid;
  if (grid?.obstacleTopY) {
    const gx = Math.max(0, Math.min(grid.cols - 1, Math.floor((x - grid.minX) / grid.cellSize)));
    const gz = Math.max(0, Math.min(grid.rows - 1, Math.floor((z - grid.minZ) / grid.cellSize)));
    const cid = gz * grid.cols + gx;
    if (!grid.carGrid?.[cid]) {
      const topY = grid.obstacleTopY[cid];
      if (topY > gy && topY <= actorY + STEP_UP_HEIGHT) {
        gy = topY;
      }
    }
  } else if (world.aabbs.length > 0) {
    for (let i = 0; i < world.aabbs.length; i++) {
      const b = world.aabbs[i];
      if (b.maxY > gy && b.maxY <= actorY + STEP_UP_HEIGHT && x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) {
        gy = b.maxY;
      }
    }
  }
  return gy;
}

/**
 * Separates two human actors softly so they walk side-by-side without overlapping.
 */
export function resolveActorSeparation(a: MissionaryActor, b: MissionaryActor): void {
  const minDist = ACTOR_RADIUS * 2.15;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const distSq = dx * dx + dz * dz;
  if (distSq < minDist * minDist) {
    const dist = Math.sqrt(distSq) || 0.01;
    const overlap = (minDist - dist) * 0.5;
    const nx = dx / dist;
    const nz = dz / dist;
    a.x -= nx * overlap * 0.35;
    a.z -= nz * overlap * 0.35;
    b.x += nx * overlap * 0.65;
    b.z += nz * overlap * 0.65;
  }
}

/**
 * Integrates gravity and smooth curb-height terrain step-up grounding.
 */
export function applyVerticalPhysics(
  actor: MissionaryActor,
  world: WorldColliders,
  dt: number
): void {
  const groundY = sampleSteppableGroundY(actor.x, actor.z, actor.y, world);

  if (actor.y > groundY + 0.03 || actor.vy > 0.01) {
    actor.isGrounded = false;
    actor.vy -= GRAVITY * dt;
    actor.y += actor.vy * dt;
    if (actor.y <= groundY) {
      actor.y = groundY;
      actor.vy = 0;
      actor.isGrounded = true;
    }
  } else {
    actor.isGrounded = true;
    actor.vy = 0;
    actor.y = THREE.MathUtils.lerp(actor.y, groundY, Math.min(1, 18 * dt));
  }
}

/**
 * Shortest-angle interpolation in radians.
 */
export function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * (1 - Math.exp(-lambda * dt));
}
