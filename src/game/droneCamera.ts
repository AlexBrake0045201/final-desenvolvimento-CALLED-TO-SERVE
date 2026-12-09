import * as THREE from 'three';
import { WorldColliders } from './types';

export interface DroneInput {
  forward: number;   // +1 W, -1 S
  strafe: number;    // +1 D, -1 A
  vertical: number;  // +1 Space, -1 Ctrl
  boost: boolean;    // Shift
}

export interface DroneTelemetry {
  altitude: number;
  targetSpeed: number;
  currentSpeed: number;
  isBoosting: boolean;
}

const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _moveDir = new THREE.Vector3();
const _targetVel = new THREE.Vector3();

const MIN_PITCH = -Math.PI * 0.485;
const MAX_PITCH = Math.PI * 0.485;
const MIN_BASE_SPEED = 2;
const MAX_BASE_SPEED = 90;
const DEFAULT_BASE_SPEED = 14;
const BOOST_MULTIPLIER = 2.4;
const MIN_ALTITUDE_OFFSET = 0.35;
const MAX_WORLD_Y = 280;
const HORIZONTAL_LIMIT = 320;

export class DroneCamera {
  public position = new THREE.Vector3();
  public velocity = new THREE.Vector3();
  public yaw = 0;
  public pitch = 0;
  public baseSpeed = DEFAULT_BASE_SPEED;
  private currentFov = 56;
  private baseFov = 56;

  public enterFromCamera(camera: THREE.PerspectiveCamera): void {
    this.position.copy(camera.position);
    _euler.setFromQuaternion(camera.quaternion, 'YXZ');
    this.pitch = THREE.MathUtils.clamp(_euler.x, MIN_PITCH, MAX_PITCH);
    this.yaw = _euler.y;
    this.velocity.set(0, 0, 0);
    this.currentFov = camera.fov || 55;
    this.baseFov = 56;
  }

  public addLookDelta(dx: number, dy: number): void {
    const sensitivity = 0.0023;
    this.yaw -= dx * sensitivity;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * sensitivity, MIN_PITCH, MAX_PITCH);
  }

  public addSpeedDelta(wheelY: number): void {
    if (!Number.isFinite(wheelY) || wheelY === 0) return;
    // Scroll up (negative deltaY) increases speed; scroll down decreases speed
    const clampedDelta = THREE.MathUtils.clamp(wheelY, -240, 240);
    const factor = Math.exp(-clampedDelta * 0.0014);
    this.baseSpeed = THREE.MathUtils.clamp(
      Math.round(this.baseSpeed * factor * 10) / 10,
      MIN_BASE_SPEED,
      MAX_BASE_SPEED
    );
  }

  public setBaseSpeed(speed: number): void {
    this.baseSpeed = THREE.MathUtils.clamp(speed, MIN_BASE_SPEED, MAX_BASE_SPEED);
  }

  public getGroundReference(x: number, z: number, world: WorldColliders): number {
    const raw = world.groundHeightAt(x, z);
    return Number.isFinite(raw) && raw > -100 ? raw : 0;
  }

  public update(
    camera: THREE.PerspectiveCamera,
    input: DroneInput,
    world: WorldColliders,
    dt: number
  ): DroneTelemetry {
    _euler.set(this.pitch, this.yaw, 0, 'YXZ');

    // True 3D camera forward vector (follows look pitch & yaw)
    _forward.set(0, 0, -1).applyEuler(_euler).normalize();
    // Horizontal right vector relative to camera yaw
    _right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw)).normalize();

    _moveDir.set(0, 0, 0);
    _moveDir.addScaledVector(_forward, input.forward);
    _moveDir.addScaledVector(_right, input.strafe);

    if (_moveDir.lengthSq() > 1) {
      _moveDir.normalize();
    }

    _moveDir.y += input.vertical;
    if (_moveDir.lengthSq() > 1) {
      _moveDir.normalize();
    }

    const effectiveTargetSpeed = this.baseSpeed * (input.boost ? BOOST_MULTIPLIER : 1);
    const hasMoveInput = _moveDir.lengthSq() > 0.0001;

    if (hasMoveInput) {
      _targetVel.copy(_moveDir).multiplyScalar(effectiveTargetSpeed);
    } else {
      _targetVel.set(0, 0, 0);
    }

    const dampLambda = hasMoveInput ? 11 : 8.5;
    this.velocity.x = THREE.MathUtils.damp(this.velocity.x, _targetVel.x, dampLambda, dt);
    this.velocity.y = THREE.MathUtils.damp(this.velocity.y, _targetVel.y, dampLambda, dt);
    this.velocity.z = THREE.MathUtils.damp(this.velocity.z, _targetVel.z, dampLambda, dt);

    this.position.addScaledVector(this.velocity, dt);

    // Generous horizontal exploration bounds well beyond the 360x360 m tiles
    this.position.x = THREE.MathUtils.clamp(this.position.x, -HORIZONTAL_LIMIT, HORIZONTAL_LIMIT);
    this.position.z = THREE.MathUtils.clamp(this.position.z, -HORIZONTAL_LIMIT, HORIZONTAL_LIMIT);

    // Only enforce a soft ground floor (no building or horizontal collision blocking)
    const groundY = this.getGroundReference(this.position.x, this.position.z, world);
    const minY = groundY + MIN_ALTITUDE_OFFSET;
    if (this.position.y < minY) {
      this.position.y = minY;
      if (this.velocity.y < 0) this.velocity.y = 0;
    } else if (this.position.y > MAX_WORLD_Y) {
      this.position.y = MAX_WORLD_Y;
      if (this.velocity.y > 0) this.velocity.y = 0;
    }

    camera.position.copy(this.position);
    camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');

    const targetFov = input.boost && hasMoveInput ? this.baseFov + 3.5 : this.baseFov;
    const nextFov = THREE.MathUtils.damp(this.currentFov, targetFov, 7, dt);
    if (Math.abs(nextFov - camera.fov) > 0.02 || Math.abs(nextFov - this.currentFov) > 0.02) {
      this.currentFov = nextFov;
      camera.fov = nextFov;
      camera.updateProjectionMatrix();
    }

    return {
      altitude: Math.max(0, this.position.y - groundY),
      targetSpeed: effectiveTargetSpeed,
      currentSpeed: this.velocity.length(),
      isBoosting: input.boost,
    };
  }
}
