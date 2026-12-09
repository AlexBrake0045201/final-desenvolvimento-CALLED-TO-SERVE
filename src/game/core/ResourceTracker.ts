import * as THREE from 'three';

export interface WebGLContextCallbacks {
  onContextLost: () => void;
  onContextRestored: () => void;
}

type DisposableLike = {
  dispose: () => void;
};

/**
 * Central GPU resource manager & shared asset cache for Called to Serve.
 * - Deduplicates reusable geometries, materials, and textures in VRAM.
 * - Tracks scene-owned and cached resources for deterministic disposal on restart/unmount.
 * - Binds safe webglcontextlost / webglcontextrestored handlers on the renderer canvas.
 */
export class ResourceTracker {
  private readonly geometryCache = new Map<string, THREE.BufferGeometry>();
  private readonly materialCache = new Map<string, THREE.Material>();
  private readonly textureCache = new Map<string, THREE.Texture>();

  private readonly ownedGeometries = new Set<THREE.BufferGeometry>();
  private readonly ownedMaterials = new Set<THREE.Material>();
  private readonly ownedTextures = new Set<THREE.Texture>();
  private readonly ownedRenderTargets = new Set<THREE.WebGLRenderTarget>();
  private readonly customCleanups: Array<() => void> = [];
  private readonly contextUnbindFns: Array<() => void> = [];

  private disposed = false;

  public getOrCreateGeometry<T extends THREE.BufferGeometry>(
    key: string,
    factory: () => T
  ): T {
    const existing = this.geometryCache.get(key);
    if (existing) {
      return existing as T;
    }
    const created = factory();
    this.geometryCache.set(key, created);
    return created;
  }

  public getOrCreateMaterial<T extends THREE.Material>(
    key: string,
    factory: () => T
  ): T {
    const existing = this.materialCache.get(key);
    if (existing) {
      return existing as T;
    }
    const created = factory();
    this.materialCache.set(key, created);
    return created;
  }

  public getOrCreateTexture<T extends THREE.Texture>(
    key: string,
    factory: () => T
  ): T {
    const existing = this.textureCache.get(key);
    if (existing) {
      return existing as T;
    }
    const created = factory();
    this.textureCache.set(key, created);
    return created;
  }

  public trackGeometry<T extends THREE.BufferGeometry>(geometry: T): T {
    if (!this.isCachedGeometry(geometry)) {
      this.ownedGeometries.add(geometry);
    }
    return geometry;
  }

  public trackMaterial<T extends THREE.Material>(material: T): T {
    if (!this.isCachedMaterial(material)) {
      this.ownedMaterials.add(material);
    }
    return material;
  }

  public trackTexture<T extends THREE.Texture>(texture: T): T {
    if (!this.isCachedTexture(texture)) {
      this.ownedTextures.add(texture);
    }
    return texture;
  }

  public trackRenderTarget<T extends THREE.WebGLRenderTarget>(target: T): T {
    this.ownedRenderTargets.add(target);
    return target;
  }

  public trackDisposable(resource: DisposableLike | null | undefined): void {
    if (!resource) return;
    this.customCleanups.push(() => resource.dispose());
  }

  public trackCleanup(fn: () => void): void {
    this.customCleanups.push(fn);
  }

  /**
   * Traverses an Object3D hierarchy and registers geometries, materials, and textures
   * that are not already managed in the shared VRAM cache.
   */
  public trackObject(root: THREE.Object3D): void {
    root.traverse((obj) => {
      const inst = obj as THREE.InstancedMesh;
      if (inst.isInstancedMesh) {
        this.customCleanups.push(() => inst.dispose());
      }

      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) {
        this.trackGeometry(mesh.geometry);
      }
      if (mesh.material) {
        if (Array.isArray(mesh.material)) {
          for (let i = 0; i < mesh.material.length; i++) {
            this.trackMaterialWithTextures(mesh.material[i]);
          }
        } else {
          this.trackMaterialWithTextures(mesh.material);
        }
      }
    });
  }

  private trackMaterialWithTextures(material: THREE.Material): void {
    this.trackMaterial(material);
    const matRecord = material as unknown as Record<string, unknown>;
    const texKeys = [
      'map',
      'normalMap',
      'roughnessMap',
      'metalnessMap',
      'bumpMap',
      'aoMap',
      'emissiveMap',
      'alphaMap',
      'clearcoatMap',
      'sheenColorMap',
    ];
    for (let i = 0; i < texKeys.length; i++) {
      const val = matRecord[texKeys[i]];
      if (val && (val as THREE.Texture).isTexture) {
        this.trackTexture(val as THREE.Texture);
      }
    }
  }

  private isCachedGeometry(geometry: THREE.BufferGeometry): boolean {
    for (const cached of this.geometryCache.values()) {
      if (cached === geometry) return true;
    }
    return false;
  }

  private isCachedMaterial(material: THREE.Material): boolean {
    for (const cached of this.materialCache.values()) {
      if (cached === material) return true;
    }
    return false;
  }

  private isCachedTexture(texture: THREE.Texture): boolean {
    for (const cached of this.textureCache.values()) {
      if (cached === texture) return true;
    }
    return false;
  }

  /**
   * Safely disposes per-instance skeletons, non-shared geometries, non-cached
   * materials, and non-cached textures when an entity (such as a pedestrian) despawns.
   */
  public disposeDetachedObject(
    root: THREE.Object3D,
    sharedGeometries?: ReadonlySet<THREE.BufferGeometry>
  ): void {
    const texKeys = [
      'map',
      'normalMap',
      'roughnessMap',
      'metalnessMap',
      'bumpMap',
      'aoMap',
      'emissiveMap',
      'alphaMap',
      'clearcoatMap',
      'sheenColorMap',
    ];

    root.traverse((obj) => {
      const skMesh = obj as THREE.SkinnedMesh;
      if (skMesh.isSkinnedMesh && skMesh.skeleton) {
        try {
          skMesh.skeleton.dispose();
        } catch {
          // Ignore skeleton disposal fault
        }
      }

      const inst = obj as THREE.InstancedMesh;
      if (inst.isInstancedMesh) {
        try {
          inst.dispose();
        } catch {
          // Ignore instanced mesh disposal fault
        }
      }

      const mesh = obj as THREE.Mesh;
      if (
        mesh.geometry &&
        !this.isCachedGeometry(mesh.geometry) &&
        !(sharedGeometries && sharedGeometries.has(mesh.geometry))
      ) {
        this.ownedGeometries.delete(mesh.geometry);
        try {
          mesh.geometry.dispose();
        } catch {
          // Ignore geometry disposal fault
        }
      }

      if (mesh.material) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (let i = 0; i < mats.length; i++) {
          const mat = mats[i];
          if (!mat || this.isCachedMaterial(mat)) continue;
          const matRecord = mat as unknown as Record<string, unknown>;
          for (let k = 0; k < texKeys.length; k++) {
            const val = matRecord[texKeys[k]];
            if (val && (val as THREE.Texture).isTexture) {
              const tex = val as THREE.Texture;
              if (!this.isCachedTexture(tex)) {
                this.ownedTextures.delete(tex);
                try {
                  tex.dispose();
                } catch {
                  // Ignore texture disposal fault
                }
              }
            }
          }
          this.ownedMaterials.delete(mat);
          try {
            mat.dispose();
          } catch {
            // Ignore material disposal fault
          }
        }
      }
    });
  }

  /**
   * Attaches safe webglcontextlost / webglcontextrestored handlers on the canvas.
   * Ensures preventDefault() is called on loss so restoration can succeed cleanly.
   */
  public bindWebGLContextHandlers(
    canvas: HTMLCanvasElement,
    callbacks: WebGLContextCallbacks
  ): () => void {
    const handleContextLost = (event: Event) => {
      event.preventDefault();
      callbacks.onContextLost();
    };

    const handleContextRestored = () => {
      if (this.disposed) return;
      callbacks.onContextRestored();
    };

    canvas.addEventListener('webglcontextlost', handleContextLost, false);
    canvas.addEventListener('webglcontextrestored', handleContextRestored, false);

    const unbind = () => {
      canvas.removeEventListener('webglcontextlost', handleContextLost, false);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored, false);
    };
    this.contextUnbindFns.push(unbind);
    return unbind;
  }

  /**
   * Releases match-scoped GPU resources while optionally keeping the shared cache warm,
   * or pass includeSharedCache = true (default) to release all VRAM cleanly.
   */
  public disposeMatch(includeSharedCache = true): void {
    while (this.customCleanups.length > 0) {
      const fn = this.customCleanups.pop();
      try {
        fn?.();
      } catch {
        // Ignore individual disposal faults so remaining GPU memory still frees
      }
    }

    this.ownedRenderTargets.forEach((rt) => {
      try {
        rt.dispose();
      } catch {
        // Ignore render target disposal fault
      }
    });
    this.ownedRenderTargets.clear();

    this.ownedGeometries.forEach((geo) => {
      try {
        geo.dispose();
      } catch {
        // Ignore geometry disposal fault
      }
    });
    this.ownedGeometries.clear();

    this.ownedMaterials.forEach((mat) => {
      try {
        mat.dispose();
      } catch {
        // Ignore material disposal fault
      }
    });
    this.ownedMaterials.clear();

    this.ownedTextures.forEach((tex) => {
      try {
        tex.dispose();
      } catch {
        // Ignore texture disposal fault
      }
    });
    this.ownedTextures.clear();

    if (includeSharedCache) {
      this.geometryCache.forEach((geo) => {
        try {
          geo.dispose();
        } catch {
          // Ignore cached geometry disposal fault
        }
      });
      this.geometryCache.clear();

      this.materialCache.forEach((mat) => {
        try {
          mat.dispose();
        } catch {
          // Ignore cached material disposal fault
        }
      });
      this.materialCache.clear();

      this.textureCache.forEach((tex) => {
        try {
          tex.dispose();
        } catch {
          // Ignore cached texture disposal fault
        }
      });
      this.textureCache.clear();
    }
  }

  public disposeAll(): void {
    this.disposed = true;
    while (this.contextUnbindFns.length > 0) {
      const unbind = this.contextUnbindFns.pop();
      try {
        unbind?.();
      } catch {
        // Ignore listener cleanup errors
      }
    }
    this.disposeMatch(true);
  }
}
