import * as THREE from 'three';
import { MissionaryActor } from './character';
import { CameraPerspective, WorldColliders } from './types';

const _pivot = new THREE.Vector3();
const _desiredPos = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _eyePos = new THREE.Vector3();

function stepSpringVec3(
  pos: THREE.Vector3,
  vel: THREE.Vector3,
  target: THREE.Vector3,
  omega: number,
  zeta: number,
  dt: number
): void {
  // 2-substep semi-implicit spring-damper (unconditionally smooth & stable)
  const subDt = Math.min(dt, 0.05) * 0.5;
  const k = omega * omega;
  const c = 2 * zeta * omega;
  for (let i = 0; i < 2; i++) {
    const ax = k * (target.x - pos.x) - c * vel.x;
    const ay = k * (target.y - pos.y) - c * vel.y;
    const az = k * (target.z - pos.z) - c * vel.z;
    vel.x += ax * subDt;
    vel.y += ay * subDt;
    vel.z += az * subDt;
    pos.x += vel.x * subDt;
    pos.y += vel.y * subDt;
    pos.z += vel.z * subDt;
  }
}

export class ThirdPersonCamera {
  public yaw = Math.PI; // Facing North (-Z) behind player initially
  public pitch = 0.24;

  private perspective: CameraPerspective = 'ots';
  private focusZoomHeld = false;
  private focusBlend = 0;

  private otsDistance = 2.68;
  private wideDistance = 4.35;
  private currentDistance = 2.68;
  private currentFov = 42;
  private smoothRightOffset = 0.42;
  private smoothRoll = 0;

  private bobPhase = 0;
  private smoothBobX = 0;
  private smoothBobY = 0;

  private springPos = new THREE.Vector3();
  private springPosVel = new THREE.Vector3();
  private springLook = new THREE.Vector3();
  private springLookVel = new THREE.Vector3();

  private initialized = false;
  private transitionTimer = 0;
  private perspectiveBlendTimer = 0;
  private idleOrbitTimer = 0;
  private idleCameraAngle = 0;

  public getPerspective(): CameraPerspective {
    return this.perspective;
  }

  public getEffectiveYaw(): number {
    return this.yaw + this.idleCameraAngle;
  }

  public isIdleOrbitActive(): boolean {
    return this.idleOrbitTimer > 8.0;
  }

  public isFirstPerson(): boolean {
    return this.perspective === 'firstPerson';
  }

  public isFocusZoomActive(): boolean {
    return this.focusZoomHeld;
  }

  public setFocusZoom(active: boolean): void {
    if (this.focusZoomHeld !== active) {
      this.focusZoomHeld = active;
      this.resetIdleOrbit();
    }
  }

  public setPerspective(mode: CameraPerspective): void {
    if (this.perspective === mode) return;
    this.perspective = mode;
    this.resetIdleOrbit();
    this.perspectiveBlendTimer = 0.42;
    if (mode === 'firstPerson') {
      this.pitch = THREE.MathUtils.clamp(this.pitch, -1.05, 1.08);
    } else {
      this.pitch = THREE.MathUtils.clamp(this.pitch, -0.24, 1.05);
    }
  }

  public cyclePerspective(): CameraPerspective {
    const next: CameraPerspective =
      this.perspective === 'ots'
        ? 'wide'
        : this.perspective === 'wide'
          ? 'firstPerson'
          : 'ots';
    this.setPerspective(next);
    return next;
  }

  public resetIdleOrbit(): void {
    if (this.idleCameraAngle !== 0) {
      this.yaw += this.idleCameraAngle;
      this.idleCameraAngle = 0;
    }
    this.idleOrbitTimer = 0;
  }

  public addLookDelta(dx: number, dy: number): void {
    this.resetIdleOrbit();
    const baseSens = this.perspective === 'firstPerson' ? 0.0022 : 0.0024;
    const zoomScale = THREE.MathUtils.lerp(1.0, 0.42, this.focusBlend);
    const sensitivity = baseSens * zoomScale;
    this.yaw -= dx * sensitivity;
    const minPitch = this.perspective === 'firstPerson' ? -1.12 : -0.26;
    const maxPitch = this.perspective === 'firstPerson' ? 1.15 : 1.05;
    this.pitch = THREE.MathUtils.clamp(this.pitch + dy * sensitivity, minPitch, maxPitch);
  }

  public addZoomDelta(wheelY: number): CameraPerspective {
    this.resetIdleOrbit();
    const step = wheelY * 0.0022;

    if (this.perspective === 'firstPerson') {
      if (wheelY > 8) {
        this.otsDistance = 2.40;
        this.setPerspective('ots');
      }
      return this.perspective;
    }

    if (this.perspective === 'ots') {
      this.otsDistance += step;
      if (this.otsDistance < 1.95) {
        this.otsDistance = 2.30;
        this.setPerspective('firstPerson');
      } else if (this.otsDistance > 3.45) {
        this.wideDistance = 3.90;
        this.setPerspective('wide');
      }
      return this.perspective;
    }

    // Wide 3rd-person
    this.wideDistance += step;
    if (this.wideDistance < 3.35) {
      this.otsDistance = 3.08;
      this.setPerspective('ots');
    } else {
      this.wideDistance = Math.min(this.wideDistance, 6.2);
    }
    return this.perspective;
  }

  private static readonly MIN_SAFE_DISTANCE = 1.35;

  private isSphereObstructed(
    px: number,
    py: number,
    pz: number,
    radius: number,
    world: WorldColliders
  ): boolean {
    // Collide ONLY with large solid world geometry (buildings, walls, terrain, thick trunks).
    // Never collide with characters (player/companion), tree foliage canopies, or thin poles/hydrants.
    const rSq = radius * radius;
    const grid = world.spatialGrid;
    if (grid) {
      const cellSize = grid.cellSize;
      const gx0 = Math.max(0, Math.floor((px - radius - grid.minX) / cellSize));
      const gx1 = Math.min(grid.cols - 1, Math.floor((px + radius - grid.minX) / cellSize));
      const gz0 = Math.max(0, Math.floor((pz - radius - grid.minZ) / cellSize));
      const gz1 = Math.min(grid.rows - 1, Math.floor((pz + radius - grid.minZ) / cellSize));
      for (let gz = gz0; gz <= gz1; gz++) {
        const cellMinZ = grid.minZ + gz * cellSize;
        const cellMaxZ = cellMinZ + cellSize;
        const closestZ = pz < cellMinZ ? cellMinZ : pz > cellMaxZ ? cellMaxZ : pz;
        const dz = pz - closestZ;
        const rowOffset = gz * grid.cols;
        for (let gx = gx0; gx <= gx1; gx++) {
          const mh = grid.maxHeight[rowOffset + gx];
          if (mh <= 0.78 || py > mh + 0.18) continue;
          const cellMinX = grid.minX + gx * cellSize;
          const cellMaxX = cellMinX + cellSize;
          const closestX = px < cellMinX ? cellMinX : px > cellMaxX ? cellMaxX : px;
          const dx = px - closestX;
          if (dx * dx + dz * dz <= rSq) {
            return true;
          }
        }
      }
    }

    for (let i = 0; i < world.aabbs.length; i++) {
      const b = world.aabbs[i];
      // Skip thin/low props (benches, signs, slim posts); keep buildings, walls, and bulky obstacles
      if (b.kind === 'prop') {
        const spanX = b.maxX - b.minX;
        const spanZ = b.maxZ - b.minZ;
        if (b.maxY <= 1.2 || Math.min(spanX, spanZ) < 0.72) continue;
      }
      if (
        py <= b.maxY + 0.18 &&
        px >= b.minX - radius &&
        px <= b.maxX + radius &&
        pz >= b.minZ - radius &&
        pz <= b.maxZ + radius
      ) {
        return true;
      }
    }

    // Ignore all thin poles/hydrants/bins/tables; collide only with thick tree trunks (>= 0.42m)
    for (let i = 0; i < world.circles.length; i++) {
      const c = world.circles[i];
      if (c.kind !== 'tree' || c.radius < 0.42) continue;
      if (py > Math.min(c.maxY, 3.2)) continue;
      const dx = px - c.x;
      const dz = pz - c.z;
      const rr = c.radius + radius;
      if (dx * dx + dz * dz <= rr * rr) {
        return true;
      }
    }

    return false;
  }

  private isProbeBlocked(
    px: number,
    py: number,
    pz: number,
    rightX: number,
    rightZ: number,
    world: WorldColliders
  ): boolean {
    const floorY = world.groundHeightAt(px, pz) + 0.34;
    if (py < floorY) return true;
    if (this.isSphereObstructed(px, py, pz, 0.30, world)) return true;
    if (this.isSphereObstructed(px - rightX * 0.20, py, pz - rightZ * 0.20, 0.18, world)) return true;
    if (this.isSphereObstructed(px + rightX * 0.20, py, pz + rightZ * 0.20, 0.18, world)) return true;
    return false;
  }

  private computeSafeRightOffset(
    targetX: number,
    targetY: number,
    targetZ: number,
    rightX: number,
    rightZ: number,
    desiredOffset: number,
    world: WorldColliders
  ): number {
    const probeDist = desiredOffset + 0.26;
    for (let s = 1; s <= 4; s++) {
      const d = (s / 4) * probeDist;
      const px = targetX + rightX * d;
      const pz = targetZ + rightZ * d;
      if (this.isSphereObstructed(px, targetY, pz, 0.22, world)) {
        return Math.max(0.10, d - 0.26);
      }
    }
    return desiredOffset;
  }

  private computeCollisionDistance(
    pivot: THREE.Vector3,
    dirX: number,
    dirY: number,
    dirZ: number,
    rightX: number,
    rightZ: number,
    maxDist: number,
    world: WorldColliders
  ): number {
    const minSafe = Math.min(maxDist, ThirdPersonCamera.MIN_SAFE_DISTANCE);
    if (maxDist <= minSafe) return minSafe;

    // Start sweep past 0.90m (clear of player torso/backpack) so near-body geometry never clips
    const startDist = Math.min(0.90, minSafe * 0.7);
    const steps = 26;

    for (let s = 1; s <= steps; s++) {
      const d = startDist + ((maxDist - startDist) * s) / steps;
      const px = pivot.x + dirX * d;
      const py = pivot.y + dirY * d;
      const pz = pivot.z + dirZ * d;

      if (this.isProbeBlocked(px, py, pz, rightX, rightZ, world)) {
        // 4-step binary-search refinement eliminates discrete step zoom pops
        let lo = s === 1 ? minSafe : startDist + ((maxDist - startDist) * (s - 1)) / steps;
        let hi = d;
        for (let iter = 0; iter < 4; iter++) {
          const mid = (lo + hi) * 0.5;
          const mx = pivot.x + dirX * mid;
          const my = pivot.y + dirY * mid;
          const mz = pivot.z + dirZ * mid;
          if (this.isProbeBlocked(mx, my, mz, rightX, rightZ, world)) {
            hi = mid;
          } else {
            lo = mid;
          }
        }
        return Math.max(minSafe, lo - 0.06);
      }
    }

    return maxDist;
  }

  public snapBehind(
    yaw: number,
    targetX: number,
    targetY: number,
    targetZ: number,
    world: WorldColliders,
    isRidingBike: boolean
  ): void {
    this.yaw = yaw;
    this.pitch = isRidingBike ? 0.20 : 0.22;
    this.idleOrbitTimer = 0;
    this.idleCameraAngle = 0;
    this.smoothBobX = 0;
    this.smoothBobY = 0;
    this.smoothRoll = 0;
    this.springPosVel.set(0, 0, 0);
    this.springLookVel.set(0, 0, 0);

    if (this.perspective === 'firstPerson') {
      this.springPos.set(targetX, targetY + (isRidingBike ? 1.52 : 1.66), targetZ);
      const cosPitch = Math.cos(this.pitch);
      this.springLook.set(
        this.springPos.x + Math.sin(this.yaw) * cosPitch * 12,
        this.springPos.y - Math.sin(this.pitch) * 12,
        this.springPos.z + Math.cos(this.yaw) * cosPitch * 12
      );
      this.initialized = true;
      this.transitionTimer = 0;
      return;
    }

    const rightX = -Math.cos(this.yaw);
    const rightZ = Math.sin(this.yaw);
    const pivotHeight = isRidingBike ? 1.50 : 1.48;
    const rightOff = this.computeSafeRightOffset(
      targetX,
      targetY + pivotHeight,
      targetZ,
      rightX,
      rightZ,
      0.42,
      world
    );
    this.smoothRightOffset = rightOff;

    _pivot.set(targetX + rightX * rightOff, targetY + pivotHeight, targetZ + rightZ * rightOff);

    const cosPitch = Math.cos(this.pitch);
    const sinPitch = Math.sin(this.pitch);
    _rayDir.set(-Math.sin(this.yaw) * cosPitch, sinPitch, -Math.cos(this.yaw) * cosPitch);

    const baseDist = this.perspective === 'wide' ? this.wideDistance : this.otsDistance;
    const desiredDist = baseDist + (isRidingBike ? 0.72 : 0);
    const safeDist = this.computeCollisionDistance(
      _pivot,
      _rayDir.x,
      _rayDir.y,
      _rayDir.z,
      rightX,
      rightZ,
      desiredDist,
      world
    );
    this.currentDistance = safeDist;
    this.springLook.copy(_pivot);
    this.springPos.copy(_pivot).addScaledVector(_rayDir, safeDist);
    this.initialized = true;
    this.transitionTimer = 0;
  }

  public updateTitleOrbit(
    camera: THREE.PerspectiveCamera,
    targetX: number,
    targetY: number,
    targetZ: number,
    elapsed: number
  ): void {
    const angle = elapsed * 0.082 + 0.55;
    const radius = 15.5;
    const camX = targetX + Math.sin(angle) * radius;
    const camZ = targetZ + Math.cos(angle) * radius;
    const camY = targetY + 6.9 + Math.sin(elapsed * 0.24) * 0.95;

    const lookX = targetX + Math.sin(angle + 1.15) * 2.2;
    const lookY = targetY + 2.05;
    const lookZ = targetZ + Math.cos(angle + 1.15) * 2.2;

    this.springPos.set(camX, camY, camZ);
    this.springLook.set(lookX, lookY, lookZ);
    this.springPosVel.set(0, 0, 0);
    this.springLookVel.set(0, 0, 0);
    this.initialized = true;

    camera.position.copy(this.springPos);
    camera.lookAt(this.springLook);
    if (Math.abs(camera.fov - 42) > 0.05) {
      camera.fov = 42;
      this.currentFov = 42;
      camera.updateProjectionMatrix();
    }
  }

  public beginTransitionFromCurrent(camera: THREE.PerspectiveCamera): void {
    this.springPos.copy(camera.position);
    this.springPosVel.set(0, 0, 0);
    this.springLookVel.set(0, 0, 0);
    this.currentFov = camera.fov;
    this.initialized = true;
    this.transitionTimer = 1.15;
    this.idleOrbitTimer = 0;
    this.idleCameraAngle = 0;
  }

  public beginDialogueExitTransition(camera: THREE.PerspectiveCamera): void {
    this.springPos.copy(camera.position);
    this.springPosVel.multiplyScalar(0.25);
    this.springLookVel.multiplyScalar(0.25);
    this.currentFov = camera.fov;
    this.initialized = true;
    this.transitionTimer = 0.95;
    this.idleOrbitTimer = 0;
    this.idleCameraAngle = 0;
  }

  public updateDialogue(
    camera: THREE.PerspectiveCamera,
    elderPos: { x: number; y: number; z: number },
    pedPos: { x: number; y: number; z: number; heightScale: number },
    world: WorldColliders,
    dt: number
  ): 1 | -1 {
    this.idleOrbitTimer = 0;
    this.idleCameraAngle = 0;
    const dx = pedPos.x - elderPos.x;
    const dz = pedPos.z - elderPos.z;
    const dist = Math.hypot(dx, dz) || 1;
    const fwdX = dx / dist;
    const fwdZ = dz / dist;
    const rightX = -fwdZ;
    const rightZ = fwdX;

    // Default side = -1: camera behind/left of Elder 1, framing Pedestrian center-left and Elders on right foreground
    const camHeight = elderPos.y + 1.48;
    const leftCamX = elderPos.x - fwdX * 1.12 - rightX * 1.08;
    const leftCamZ = elderPos.z - fwdZ * 1.12 - rightZ * 1.08;
    const rightCamX = elderPos.x - fwdX * 1.12 + rightX * 1.08;
    const rightCamZ = elderPos.z - fwdZ * 1.12 + rightZ * 1.08;

    const leftBlocked = this.isSphereObstructed(leftCamX, camHeight, leftCamZ, 0.34, world);
    const rightBlocked = this.isSphereObstructed(rightCamX, camHeight, rightCamZ, 0.34, world);
    const side: 1 | -1 = leftBlocked && !rightBlocked ? 1 : -1;

    // Look slightly right of pedestrian (when side = -1) so pedestrian sits clearly in center-left of frame
    const lookSideShift = -side * 0.24;
    const lookY = pedPos.y + 1.18 * pedPos.heightScale;
    _pivot.set(
      pedPos.x + rightX * lookSideShift,
      lookY,
      pedPos.z + rightZ * lookSideShift
    );

    const rawCamX = elderPos.x - fwdX * 1.12 + rightX * (side * 1.08);
    const rawCamZ = elderPos.z - fwdZ * 1.12 + rightZ * (side * 1.08);
    const floorSafeY = Math.max(
      camHeight,
      world.groundHeightAt(rawCamX, rawCamZ) + 0.52
    );

    const toCamX = rawCamX - _pivot.x;
    const toCamY = floorSafeY - _pivot.y;
    const toCamZ = rawCamZ - _pivot.z;
    const rawDist = Math.hypot(toCamX, toCamY, toCamZ) || 1;
    _rayDir.set(toCamX / rawDist, toCamY / rawDist, toCamZ / rawDist);

    const clippedDist = this.computeCollisionDistance(
      _pivot,
      _rayDir.x,
      _rayDir.y,
      _rayDir.z,
      rightX,
      rightZ,
      rawDist,
      world
    );
    _desiredPos.copy(_pivot).addScaledVector(_rayDir, clippedDist);

    if (!this.initialized) {
      this.springPos.copy(_desiredPos);
      this.springLook.copy(_pivot);
      this.springPosVel.set(0, 0, 0);
      this.springLookVel.set(0, 0, 0);
      this.initialized = true;
    } else {
      stepSpringVec3(this.springPos, this.springPosVel, _desiredPos, 7.6, 0.92, dt);
      stepSpringVec3(this.springLook, this.springLookVel, _pivot, 8.8, 0.94, dt);
    }

    camera.position.copy(this.springPos);
    camera.lookAt(this.springLook);

    this.smoothRoll = THREE.MathUtils.damp(this.smoothRoll, 0, 10, dt);
    if (Math.abs(this.smoothRoll) > 0.0004) {
      camera.rotateZ(this.smoothRoll);
    }

    const nextFov = THREE.MathUtils.damp(this.currentFov, 38, 6.5, dt);
    if (Math.abs(nextFov - camera.fov) > 0.02) {
      this.currentFov = nextFov;
      camera.fov = nextFov;
      camera.updateProjectionMatrix();
    }

    return side;
  }

  public update(
    camera: THREE.PerspectiveCamera,
    player: MissionaryActor,
    world: WorldColliders,
    isSprinting: boolean,
    dt: number,
    isRidingBike = false,
    bikeLeanAngle = 0
  ): void {
    const absSpeed = Math.abs(player.speed);

    // Smoothly blend Hold-to-Zoom cinematic focus (42° -> 28°)
    this.focusBlend = THREE.MathUtils.damp(this.focusBlend, this.focusZoomHeld ? 1 : 0, 11, dt);

    // Slow idle orbit after 8 seconds stationary in 3rd-person (decoupled from character yaw)
    if (
      absSpeed < 0.12 &&
      !this.focusZoomHeld &&
      this.perspective !== 'firstPerson' &&
      this.transitionTimer <= 0
    ) {
      this.idleOrbitTimer += dt;
      if (this.idleOrbitTimer > 8.0) {
        const orbitRamp = Math.min(1, (this.idleOrbitTimer - 8.0) / 2.2);
        this.idleCameraAngle += dt * 0.14 * orbitRamp;
      }
    } else {
      this.resetIdleOrbit();
    }

    // Discreet, step-synced camera head-bob matching physical footsteps or bicycle crank cadence
    let targetBobX = 0;
    let targetBobY = 0;
    const isFp = this.perspective === 'firstPerson';
    const focusBobDampen = THREE.MathUtils.lerp(1.0, 0.35, this.focusBlend);

    if (isRidingBike && absSpeed > 0.6) {
      const cadence = THREE.MathUtils.clamp(absSpeed * 1.35, 4.5, 13.5);
      this.bobPhase += dt * cadence;
      const amp = THREE.MathUtils.clamp(absSpeed / 12.6, 0.25, 1.0) * focusBobDampen;
      targetBobY = Math.sin(this.bobPhase) * (isFp ? 0.011 : 0.008) * amp;
      targetBobX = Math.cos(this.bobPhase * 0.5) * (isFp ? 0.006 : 0.005) * amp;
    } else if (!isRidingBike && absSpeed > 0.18 && player.isGrounded) {
      const gaitPhase = player.getGaitPhase();
      this.bobPhase = gaitPhase;
      const isRunBob = isSprinting && absSpeed > 2.2;
      const amp =
        THREE.MathUtils.clamp(absSpeed / (isRunBob ? 5.6 : 1.55), 0.15, 1.0) * focusBobDampen;
      const ampY = isRunBob ? (isFp ? 0.025 : 0.020) : isFp ? 0.013 : 0.009;
      const ampX = isRunBob ? (isFp ? 0.012 : 0.010) : isFp ? 0.006 : 0.005;
      // Vertical dip peaks twice per stride cycle (synced with foot strikes)
      targetBobY = Math.cos(gaitPhase * 2) * ampY * amp;
      targetBobX = Math.sin(gaitPhase) * ampX * amp;
    }
    this.smoothBobX = THREE.MathUtils.damp(this.smoothBobX, targetBobX, 12, dt);
    this.smoothBobY = THREE.MathUtils.damp(this.smoothBobY, targetBobY, 12, dt);

    const viewYaw = this.yaw + this.idleCameraAngle;
    const rightX = -Math.cos(viewYaw);
    const rightZ = Math.sin(viewYaw);
    const cosPitch = Math.cos(this.pitch);
    const sinPitch = Math.sin(this.pitch);

    if (this.perspectiveBlendTimer > 0) {
      this.perspectiveBlendTimer = Math.max(0, this.perspectiveBlendTimer - dt);
    }

    if (isFp) {
      // REAL FIRST-PERSON CAMERA anchored at Head bone eye level
      if (!player.getEyeWorldPosition(_eyePos)) {
        _eyePos.set(player.x, player.y + (isRidingBike ? 1.52 : 1.66), player.z);
      }
      const fwdX = Math.sin(viewYaw);
      const fwdZ = Math.cos(viewYaw);
      _desiredPos.set(
        _eyePos.x + fwdX * 0.035 + rightX * this.smoothBobX * 0.75,
        _eyePos.y + this.smoothBobY * 0.85,
        _eyePos.z + fwdZ * 0.035 + rightZ * this.smoothBobX * 0.75
      );
      _pivot.set(
        _desiredPos.x + fwdX * cosPitch * 14,
        _desiredPos.y - sinPitch * 14,
        _desiredPos.z + fwdZ * cosPitch * 14
      );

      if (!this.initialized) {
        this.springPos.copy(_desiredPos);
        this.springLook.copy(_pivot);
        this.initialized = true;
      } else if (this.perspectiveBlendTimer > 0) {
        stepSpringVec3(this.springPos, this.springPosVel, _desiredPos, 24, 0.92, dt);
        stepSpringVec3(this.springLook, this.springLookVel, _pivot, 26, 0.94, dt);
      } else {
        this.springPos.copy(_desiredPos);
        this.springPosVel.set(0, 0, 0);
        this.springLook.copy(_pivot);
        this.springLookVel.set(0, 0, 0);
      }
    } else {
      // OVER-THE-SHOULDER (0.42m off-center, FOV 42°) / WIDE 3RD-PERSON DOUBLE SPRING-DAMPER
      const desiredShoulder = THREE.MathUtils.lerp(0.42, 0.48, this.focusBlend);
      const pivotHeight = isRidingBike ? 1.50 : 1.48;
      const targetRightOff = this.computeSafeRightOffset(
        player.x,
        player.y + pivotHeight,
        player.z,
        rightX,
        rightZ,
        desiredShoulder,
        world
      );
      this.smoothRightOffset = THREE.MathUtils.damp(this.smoothRightOffset, targetRightOff, 14, dt);

      _pivot.set(
        player.x + rightX * this.smoothRightOffset,
        player.y + pivotHeight,
        player.z + rightZ * this.smoothRightOffset
      );

      _rayDir.set(
        -Math.sin(viewYaw) * cosPitch,
        sinPitch,
        -Math.cos(viewYaw) * cosPitch
      );

      const baseModeDist = this.perspective === 'wide' ? this.wideDistance : this.otsDistance;
      const bikeExtraDist = isRidingBike
        ? (this.perspective === 'wide' ? 0.85 : 0.65) +
          THREE.MathUtils.clamp(absSpeed / 12.6, 0, 1) * 0.48
        : isSprinting && absSpeed > 2.2
          ? 0.36
          : 0;
      const focusDistScale = THREE.MathUtils.lerp(1.0, 0.64, this.focusBlend);
      const dynamicTargetDist = Math.max(
        ThirdPersonCamera.MIN_SAFE_DISTANCE,
        (baseModeDist + bikeExtraDist) * focusDistScale
      );

      const clippedDist = this.computeCollisionDistance(
        _pivot,
        _rayDir.x,
        _rayDir.y,
        _rayDir.z,
        rightX,
        rightZ,
        dynamicTargetDist,
        world
      );

      // Exponential smoothing: fast pull-in on solid obstacle (lambda 16), gentle recovery outward (lambda 4.8)
      const distLambda = clippedDist < this.currentDistance ? 16.0 : 4.8;
      this.currentDistance = THREE.MathUtils.damp(this.currentDistance, clippedDist, distLambda, dt);
      this.currentDistance = Math.max(ThirdPersonCamera.MIN_SAFE_DISTANCE, this.currentDistance);

      _desiredPos.copy(_pivot).addScaledVector(_rayDir, this.currentDistance);

      if (!this.initialized) {
        this.springPos.copy(_desiredPos);
        this.springLook.copy(_pivot);
        this.springPosVel.set(0, 0, 0);
        this.springLookVel.set(0, 0, 0);
        this.initialized = true;
      } else {
        // Double Spring-Damper: natural RDR2 follow weight (position spring + aim pivot spring)
        let omegaPos = isRidingBike ? 18.5 : 14.5;
        let zetaPos = 0.86;
        let omegaLook = 20.5;
        const zetaLook = 0.93;

        if (this.transitionTimer > 0) {
          this.transitionTimer = Math.max(0, this.transitionTimer - dt);
          const blend = 1 - this.transitionTimer / 1.15;
          const ease = blend * blend;
          omegaPos = THREE.MathUtils.lerp(5.0, omegaPos, ease);
          omegaLook = THREE.MathUtils.lerp(6.0, omegaLook, ease);
          zetaPos = 0.94;
        }

        stepSpringVec3(this.springPos, this.springPosVel, _desiredPos, omegaPos, zetaPos, dt);
        stepSpringVec3(this.springLook, this.springLookVel, _pivot, omegaLook, zetaLook, dt);

        // Soft solid-wall safeguard without abrupt teleport snap (never closer than 1.35m)
        if (clippedDist < dynamicTargetDist - 0.14) {
          const curCamDist = this.springPos.distanceTo(_pivot);
          const clampDist = Math.max(ThirdPersonCamera.MIN_SAFE_DISTANCE, clippedDist);
          if (curCamDist > clampDist + 0.14) {
            const smoothedClamp = THREE.MathUtils.damp(curCamDist, clampDist, 22, dt);
            this.springPos.copy(_pivot).addScaledVector(_rayDir, smoothedClamp);
            this.springPosVel.multiplyScalar(0.5);
          }
        }
      }
    }

    if (isFp) {
      camera.position.copy(this.springPos);
      camera.lookAt(this.springLook);
    } else {
      camera.position.set(
        this.springPos.x + rightX * this.smoothBobX,
        this.springPos.y + this.smoothBobY,
        this.springPos.z + rightZ * this.smoothBobX
      );
      _pivot.set(
        this.springLook.x + rightX * this.smoothBobX * 0.35,
        this.springLook.y + this.smoothBobY * 0.35,
        this.springLook.z + rightZ * this.smoothBobX * 0.35
      );
      camera.lookAt(_pivot);
    }

    // Horizon banking roll (up to 3.5 deg = 0.061 rad) on bicycle turns
    const targetRoll = isRidingBike
      ? THREE.MathUtils.clamp(-bikeLeanAngle * 0.22, -0.061, 0.061)
      : 0;
    this.smoothRoll = THREE.MathUtils.damp(this.smoothRoll, targetRoll, 9, dt);
    if (Math.abs(this.smoothRoll) > 0.0004) {
      camera.rotateZ(this.smoothRoll);
    }

    // Cinematic 42° OTS lens + subtle sprint/bike breathe + Hold-to-Zoom (28° focus)
    let baseFov: number;
    if (isFp) {
      baseFov = isRidingBike
        ? THREE.MathUtils.lerp(59, 63, THREE.MathUtils.clamp(absSpeed / 12.6, 0, 1))
        : isSprinting && absSpeed > 2.2
          ? 61
          : 58;
    } else if (this.perspective === 'wide') {
      baseFov = isRidingBike
        ? THREE.MathUtils.lerp(51, 55, THREE.MathUtils.clamp(absSpeed / 12.6, 0, 1))
        : isSprinting && absSpeed > 2.2
          ? 52
          : 50;
    } else {
      baseFov = isRidingBike
        ? THREE.MathUtils.lerp(43, 46, THREE.MathUtils.clamp(absSpeed / 12.6, 0, 1))
        : isSprinting && absSpeed > 2.2
          ? 43.5
          : 42;
    }

    const targetFov = THREE.MathUtils.lerp(baseFov, 28, this.focusBlend);
    const nextFov = THREE.MathUtils.damp(this.currentFov, targetFov, 10, dt);
    if (Math.abs(nextFov - camera.fov) > 0.02) {
      this.currentFov = nextFov;
      camera.fov = nextFov;
      camera.updateProjectionMatrix();
    }
  }

  public restoreToCamera(camera: THREE.PerspectiveCamera): void {
    camera.rotation.order = 'XYZ';
    camera.position.copy(this.springPos);
    camera.lookAt(this.springLook);
    camera.fov = this.currentFov;
    camera.far = 980;
    camera.updateProjectionMatrix();
  }
}
