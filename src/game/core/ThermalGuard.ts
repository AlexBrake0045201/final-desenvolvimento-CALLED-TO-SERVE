import type * as THREE from 'three';

export type ThermalPlatformMode = 'pc' | 'mobile';

export interface ThermalGuardCallbacks {
  onVisibilityChange?: (hidden: boolean) => void;
  onThermalStateChange?: (ecoActive: boolean, targetFps: number) => void;
}

const ACTIVE_MAX_FPS = 60;
const ECO_MAX_FPS = 28;
const FRAME_JITTER_TOLERANCE_MS = 0.85;

/**
 * Hardware & battery ThermalGuard for mobile and desktop WebGL rendering.
 * - Detects touch/mobile hardware to apply conservative renderer settings (antialias: false, default powerPreference).
 * - Enforces pixel ratio caps (<= 1.5 mobile, <= 2.0 desktop, 1.0 software WebGL).
 * - Runs a deterministic Frame Pacer capped at <= 60 FPS active and ~28 FPS Eco Mode when menus/modals are open or tab is hidden.
 * - Prevents delta-time spikes when returning from background tabs.
 */
export class ThermalGuard {
  public readonly isMobileDevice: boolean;
  private platformMode: ThermalPlatformMode;
  private isSoftwareGl = false;
  private ecoRequestedByModal = false;
  private documentHidden = false;
  private lastTickTimeMs = 0;
  private lastRenderTimeMs = 0;
  private unbindVisibility: (() => void) | null = null;
  private callbacks: ThermalGuardCallbacks;

  constructor(callbacks: ThermalGuardCallbacks = {}) {
    this.callbacks = callbacks;
    this.isMobileDevice = ThermalGuard.detectMobileDevice();
    this.platformMode = this.isMobileDevice ? 'mobile' : 'pc';
    this.documentHidden = typeof document !== 'undefined' ? document.hidden : false;
    this.bindVisibilityListeners();
  }

  public static detectMobileDevice(): boolean {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') {
      return false;
    }
    const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    const touchPoints = navigator.maxTouchPoints ?? 0;
    const uaMobile = /Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(navigator.userAgent || '');
    return coarse || touchPoints > 0 || uaMobile;
  }

  public setSoftwareGl(isSoftwareGl: boolean): void {
    this.isSoftwareGl = isSoftwareGl;
  }

  public setPlatformMode(mode: ThermalPlatformMode): void {
    this.platformMode = mode;
    this.notifyState();
  }

  public getPlatformMode(): ThermalPlatformMode {
    return this.platformMode;
  }

  public setEcoMode(active: boolean): void {
    if (this.ecoRequestedByModal === active) return;
    this.ecoRequestedByModal = active;
    this.notifyState();
  }

  public isEcoModeActive(): boolean {
    return this.ecoRequestedByModal || this.documentHidden;
  }

  public isHidden(): boolean {
    return this.documentHidden;
  }

  public getTargetFps(): number {
    if (this.isSoftwareGl) return 12;
    if (this.documentHidden) return 4;
    if (this.ecoRequestedByModal) return ECO_MAX_FPS;
    return ACTIVE_MAX_FPS;
  }

  public getRendererParameters(isSoftwareGl: boolean): THREE.WebGLRendererParameters {
    this.isSoftwareGl = isSoftwareGl;
    const useMobileSafe = this.isMobileDevice || this.platformMode === 'mobile';
    if (isSoftwareGl || useMobileSafe) {
      return {
        antialias: false,
        powerPreference: 'default',
      };
    }
    return {
      antialias: true,
      powerPreference: 'high-performance',
    };
  }

  public getTargetPixelRatio(mode: ThermalPlatformMode = this.platformMode): number {
    if (this.isSoftwareGl) return 1;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    if (mode === 'mobile' || this.isMobileDevice) {
      return Math.min(dpr, 1.5);
    }
    return Math.min(dpr, 2);
  }

  public getShadowMapResolution(mode: ThermalPlatformMode = this.platformMode): number {
    if (this.isSoftwareGl) return 512;
    return mode === 'mobile' || this.isMobileDevice ? 1024 : 2048;
  }

  public getPbrTextureSize(mode: ThermalPlatformMode = this.platformMode): number {
    if (this.isSoftwareGl) return 256;
    return mode === 'mobile' || this.isMobileDevice ? 512 : 1024;
  }

  public getMaxAnisotropyCeiling(
    rendererMaxAnisotropy: number,
    mode: ThermalPlatformMode = this.platformMode
  ): number {
    if (this.isSoftwareGl) return 1;
    const raw = Math.max(1, rendererMaxAnisotropy || 1);
    return mode === 'mobile' || this.isMobileDevice ? Math.min(raw, 4) : Math.min(raw, 8);
  }

  public resetClock(nowMs: number = performance.now()): void {
    this.lastTickTimeMs = nowMs;
    this.lastRenderTimeMs = 0;
  }

  /**
   * Frame Pacer check: returns true if enough time has elapsed for the current target FPS,
   * and outputs a safely clamped delta time (seconds) free of background-resume spikes.
   */
  public shouldProcessFrame(nowMs: number): boolean {
    if (this.documentHidden) {
      return false;
    }
    if (this.lastRenderTimeMs === 0) {
      this.lastRenderTimeMs = nowMs;
      return true;
    }
    const minIntervalMs = 1000 / this.getTargetFps();
    if (nowMs - this.lastRenderTimeMs + FRAME_JITTER_TOLERANCE_MS < minIntervalMs) {
      return false;
    }
    this.lastRenderTimeMs = nowMs;
    return true;
  }

  /**
   * Computes clamped simulation delta time (max 0.05s) and advances the clock cleanly.
   */
  public consumeDeltaSeconds(nowMs: number): number {
    if (this.lastTickTimeMs === 0) {
      this.lastTickTimeMs = nowMs;
      return 1 / 60;
    }
    const rawDt = (nowMs - this.lastTickTimeMs) / 1000;
    this.lastTickTimeMs = nowMs;
    if (rawDt <= 0) return 1 / 60;
    return rawDt > 0.05 ? 0.05 : rawDt;
  }

  private notifyState(): void {
    this.callbacks.onThermalStateChange?.(this.isEcoModeActive(), this.getTargetFps());
  }

  private bindVisibilityListeners(): void {
    if (typeof document === 'undefined') return;

    const handleVisibility = () => {
      const hidden = document.hidden;
      if (this.documentHidden === hidden) return;
      this.documentHidden = hidden;
      if (!hidden) {
        this.resetClock(performance.now());
      }
      this.callbacks.onVisibilityChange?.(hidden);
      this.notifyState();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    this.unbindVisibility = () => {
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }

  public dispose(): void {
    this.unbindVisibility?.();
    this.unbindVisibility = null;
  }
}
