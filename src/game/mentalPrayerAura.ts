import * as THREE from 'three';

const FALLBACK_HEAD_Y = 1.67;

// Scratch vector (zero per-frame allocation)
const _headWorld = new THREE.Vector3();

/**
 * 3D Warm Amber Geometric Halo centered symmetrically around the Elder's head (eye/temple height).
 * Zero per-frame allocations; smoothly animates scale and emissive intensity when praying.
 */
export class MentalPrayerAura {
  public readonly group: THREE.Group;

  private readonly outerGeo: THREE.TorusGeometry;
  private readonly innerGeo: THREE.TorusGeometry;
  private readonly polyGeo: THREE.RingGeometry;

  private readonly outerMat: THREE.MeshStandardMaterial;
  private readonly innerMat: THREE.MeshStandardMaterial;
  private readonly polyMat: THREE.MeshStandardMaterial;

  private readonly outerMesh: THREE.Mesh;
  private readonly innerMesh: THREE.Mesh;
  private readonly polyMesh: THREE.Mesh;

  private currentScale = 0;
  private pulseTime = 0;
  private firstPersonHidden = false;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'mental-prayer-aura';
    this.group.position.set(0, FALLBACK_HEAD_Y, 0);
    this.group.rotation.set(0, 0, 0);
    this.group.scale.setScalar(0);
    this.group.visible = false;

    // 1. Anel Externo: TorusGeometry(0.15, 0.005, 16, 64) — pouco maior que o diâmetro da cabeça
    this.outerGeo = new THREE.TorusGeometry(0.15, 0.005, 16, 64);
    this.outerMat = new THREE.MeshStandardMaterial({
      color: 0xffb347,
      emissive: 0xe67e00,
      emissiveIntensity: 1.6,
      roughness: 0.24,
      metalness: 0.3,
      toneMapped: true,
    });
    this.outerMesh = new THREE.Mesh(this.outerGeo, this.outerMat);
    this.outerMesh.castShadow = false;
    this.outerMesh.receiveShadow = false;
    this.group.add(this.outerMesh);

    // 2. Anel Interno Entrelaçado: TorusGeometry(0.115, 0.003, 12, 48)
    this.innerGeo = new THREE.TorusGeometry(0.115, 0.003, 12, 48);
    this.innerMat = new THREE.MeshStandardMaterial({
      color: 0xffb347,
      emissive: 0xe67e00,
      emissiveIntensity: 1.45,
      roughness: 0.26,
      metalness: 0.3,
      toneMapped: true,
    });
    this.innerMesh = new THREE.Mesh(this.innerGeo, this.innerMat);
    this.innerMesh.castShadow = false;
    this.innerMesh.receiveShadow = false;
    this.group.add(this.innerMesh);

    // 3. Anel Poligonal Geométrico (wireframe 8 segmentos proporcional ao anel interno/externo)
    this.polyGeo = new THREE.RingGeometry(0.118, 0.145, 8);
    this.polyMat = new THREE.MeshStandardMaterial({
      color: 0xffb347,
      emissive: 0xe67e00,
      emissiveIntensity: 1.5,
      roughness: 0.28,
      metalness: 0.22,
      wireframe: true,
      side: THREE.DoubleSide,
      toneMapped: true,
    });
    this.polyMesh = new THREE.Mesh(this.polyGeo, this.polyMat);
    this.polyMesh.castShadow = false;
    this.polyMesh.receiveShadow = false;
    this.group.add(this.polyMesh);
  }

  public setFirstPersonHidden(hidden: boolean): void {
    this.firstPersonHidden = hidden;
    this.group.visible = !hidden && this.currentScale > 0.01;
  }

  public update(
    dt: number,
    isPraying: boolean,
    _isRidingBike: boolean,
    actorRoot: THREE.Object3D,
    headBone: THREE.Object3D | null
  ): void {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    const targetScale = isPraying ? 1 : 0;

    // Smooth fade-in/out lerp between 0 and 1
    const lerpAlpha = Math.min(1, safeDt * 9.5);
    this.currentScale = THREE.MathUtils.lerp(this.currentScale, targetScale, lerpAlpha);
    if (Math.abs(this.currentScale - targetScale) < 0.004) {
      this.currentScale = targetScale;
    }

    const shouldShow = !this.firstPersonHidden && this.currentScale > 0.01;
    this.group.visible = shouldShow;
    if (!shouldShow) {
      this.pulseTime = 0;
      return;
    }

    this.group.scale.setScalar(this.currentScale);
    this.group.rotation.set(0, 0, 0);

    // Center symmetrically at eye/temple height (z=0 on foot, tracking head bone on bike or motion)
    if (headBone) {
      actorRoot.updateMatrixWorld(true);
      _headWorld.set(0, 0.095, 0);
      headBone.localToWorld(_headWorld);
      actorRoot.worldToLocal(_headWorld);
      this.group.position.set(_headWorld.x, _headWorld.y, _isRidingBike ? _headWorld.z : 0);
    } else {
      this.group.position.set(0, FALLBACK_HEAD_Y, 0);
    }

    // Rotate inner & polygonal geometric rings slowly on Z while active or fading out
    this.pulseTime += safeDt;
    this.polyMesh.rotation.z += safeDt * 0.8;
    this.innerMesh.rotation.z -= safeDt * 0.35;

    // Warm amber sine-wave pulse around 1.6 emissiveIntensity
    const wave = Math.sin(this.pulseTime * 4.2);
    const scaleGlow = THREE.MathUtils.clamp(this.currentScale, 0, 1);
    this.outerMat.emissiveIntensity = (1.6 + wave * 0.24) * scaleGlow;
    this.innerMat.emissiveIntensity = (1.45 + Math.cos(this.pulseTime * 4.2) * 0.22) * scaleGlow;
    this.polyMat.emissiveIntensity = (1.5 + wave * 0.22) * scaleGlow;
  }

  public dispose(): void {
    this.outerGeo.dispose();
    this.innerGeo.dispose();
    this.polyGeo.dispose();
    this.outerMat.dispose();
    this.innerMat.dispose();
    this.polyMat.dispose();
    this.group.clear();
    this.group.removeFromParent();
  }
}
