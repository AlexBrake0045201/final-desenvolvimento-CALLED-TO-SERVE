export type FootstepSurface = 'asphalt' | 'sidewalk' | 'grass';

export class ProceduralAudio {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private masterGain: GainNode | null = null;
  private cityFilter: BiquadFilterNode | null = null;
  private ambientGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private muted = false;
  private unlocked = false;

  // Listener pose updated every frame (zero allocation)
  private listenerX = 0;
  private listenerZ = 0;
  private rightX = 1;
  private rightZ = 0;
  private lastPlayerStepTime = -1;
  private lastCompanionStepTime = -1;

  public unlock(): void {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.65;
      this.masterGain.connect(this.ctx.destination);

      // Shared 1.5-second white noise buffer for footsteps and urban breeze
      const sr = this.ctx.sampleRate;
      const len = Math.floor(sr * 1.5);
      const buf = this.ctx.createBuffer(1, len, sr);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buf;

      // Subtle São Paulo afternoon city ambience (warm distant urban bed)
      const ambSource = this.ctx.createBufferSource();
      ambSource.buffer = buf;
      ambSource.loop = true;

      this.cityFilter = this.ctx.createBiquadFilter();
      this.cityFilter.type = 'lowpass';
      this.cityFilter.frequency.value = 300;

      this.ambientGain = this.ctx.createGain();
      this.ambientGain.gain.value = 0.026;

      ambSource.connect(this.cityFilter);
      this.cityFilter.connect(this.ambientGain);
      this.ambientGain.connect(this.masterGain);
      ambSource.start();

      // Dynamic outdoor breeze & high-altitude wind bed modulated by openness, height & speed
      const windSource = this.ctx.createBufferSource();
      windSource.buffer = buf;
      windSource.loop = true;

      this.windFilter = this.ctx.createBiquadFilter();
      this.windFilter.type = 'bandpass';
      this.windFilter.frequency.value = 260;
      this.windFilter.Q.value = 0.72;

      this.windGain = this.ctx.createGain();
      this.windGain.gain.value = 0.008;

      windSource.connect(this.windFilter);
      this.windFilter.connect(this.windGain);
      this.windGain.connect(this.masterGain);
      windSource.start(0, 0.37);

      this.unlocked = true;
    } catch {
      // AudioContext unavailable in restricted headless environments
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.65, this.ctx.currentTime, 0.05);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public updateListenerAndEnvironment(
    camX: number,
    camZ: number,
    rightX: number,
    rightZ: number,
    altitudeAboveGround: number,
    openness01: number,
    airSpeed: number,
    elapsed: number
  ): void {
    this.listenerX = camX;
    this.listenerZ = camZ;
    this.rightX = rightX;
    this.rightZ = rightZ;

    if (!this.ctx || this.ctx.state !== 'running' || !this.windGain || !this.windFilter) {
      return;
    }

    const now = this.ctx.currentTime;
    const altNorm = Math.min(1, Math.max(0, altitudeAboveGround / 55));
    const speedNorm = Math.min(1, Math.max(0, Math.abs(airSpeed) / 14));
    const gust = 0.84 + 0.16 * Math.sin(elapsed * 0.42) * Math.cos(elapsed * 0.19);

    const targetWindGain =
      (0.005 + openness01 * 0.015 + altNorm * 0.052 + speedNorm * 0.024) * gust;
    const targetWindFreq =
      230 + openness01 * 110 + altNorm * 280 + speedNorm * 140 + Math.sin(elapsed * 0.35) * 28;

    this.windGain.gain.setTargetAtTime(targetWindGain, now, 0.14);
    this.windFilter.frequency.setTargetAtTime(targetWindFreq, now, 0.14);

    if (this.ambientGain && this.cityFilter) {
      // Street hum softens naturally as camera ascends high into the sky (Drone F6)
      const targetCityGain = 0.026 * (1 - altNorm * 0.65);
      const targetCityFreq = 300 - altNorm * 110;
      this.ambientGain.gain.setTargetAtTime(targetCityGain, now, 0.18);
      this.cityFilter.frequency.setTargetAtTime(targetCityFreq, now, 0.18);
    }
  }

  public playFootstep(
    surface: FootstepSurface,
    isRunning: boolean,
    isCompanion = false,
    footSide: 'left' | 'right' = 'left',
    worldX?: number,
    worldZ?: number
  ): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain || this.muted) return;
    if (this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const minInterval = isRunning ? 0.18 : 0.32;
    const lastStep = isCompanion ? this.lastCompanionStepTime : this.lastPlayerStepTime;
    if (lastStep >= 0 && now - lastStep < minInterval) {
      return;
    }
    if (isCompanion) {
      this.lastCompanionStepTime = now;
    } else {
      this.lastPlayerStepTime = now;
    }

    let distAtten = 1.0;
    let panValue = footSide === 'left' ? -0.14 : 0.14;
    let airDamp = 1.0;

    if (worldX !== undefined && worldZ !== undefined) {
      const dx = worldX - this.listenerX;
      const dz = worldZ - this.listenerZ;
      const dist = Math.hypot(dx, dz);
      if (isCompanion) {
        if (dist > 28) return;
        distAtten = 1 / (1 + Math.max(0, dist - 1.2) * 0.34);
        const lateral = (dx * this.rightX + dz * this.rightZ) / Math.max(dist, 0.8);
        panValue = Math.max(-0.94, Math.min(0.94, lateral * 0.92));
        airDamp = Math.max(0.45, 1 - dist * 0.018);
      }
    }

    const baseVol = (isRunning ? 0.15 : 0.095) * (isCompanion ? 0.62 : 1.0) * distAtten;
    if (baseVol < 0.002) return;

    // Optional StereoPannerNode for 3D spatial left/right & companion positioning
    let outputNode: AudioNode = this.masterGain;
    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.setValueAtTime(panValue, now);
      panner.connect(this.masterGain);
      outputNode = panner;
    }

    // Warm, muffled lowpass shoe-sole transient (eliminates sharp high-frequency click)
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);

    if (surface === 'sidewalk') {
      filter.frequency.value = (340 + Math.random() * 75) * airDamp;
      filter.Q.value = 0.55;
      env.gain.exponentialRampToValueAtTime(baseVol * 0.92, now + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, now + (isRunning ? 0.088 : 0.105));
    } else if (surface === 'grass') {
      filter.frequency.value = (240 + Math.random() * 55) * airDamp;
      filter.Q.value = 0.45;
      env.gain.exponentialRampToValueAtTime(baseVol * 0.78, now + 0.018);
      env.gain.exponentialRampToValueAtTime(0.0001, now + (isRunning ? 0.11 : 0.132));
    } else {
      // Asphalt tarmac
      filter.frequency.value = (290 + Math.random() * 65) * airDamp;
      filter.Q.value = 0.5;
      env.gain.exponentialRampToValueAtTime(baseVol * 0.88, now + 0.013);
      env.gain.exponentialRampToValueAtTime(0.0001, now + (isRunning ? 0.095 : 0.114));
    }

    src.connect(filter);
    filter.connect(env);
    env.connect(outputNode);
    src.start(now, Math.random() * 0.7, 0.15);

    // Deep, rounded rubber/leather heel sole thud with click-free soft attack ramp
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    const startPitch = surface === 'sidewalk' ? 86 : surface === 'grass' ? 56 : 74;
    const endPitch = surface === 'grass' ? 26 : 33;
    osc.frequency.setValueAtTime(startPitch * (0.94 + Math.random() * 0.12), now);
    osc.frequency.exponentialRampToValueAtTime(endPitch, now + 0.075);

    const thudEnv = this.ctx.createGain();
    const thudScale = surface === 'grass' ? 0.52 : 0.85;
    thudEnv.gain.setValueAtTime(0.0001, now);
    thudEnv.gain.exponentialRampToValueAtTime(baseVol * thudScale, now + 0.009);
    thudEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.088);

    osc.connect(thudEnv);
    thudEnv.connect(outputNode);
    osc.start(now);
    osc.stop(now + 0.095);
  }

  public playNotebookSound(kind: 'open' | 'close' | 'flip' | 'write'): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain || this.muted) return;
    if (this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);

    if (kind === 'flip') {
      filter.frequency.setValueAtTime(1400, now);
      filter.frequency.exponentialRampToValueAtTime(2400, now + 0.11);
      filter.Q.value = 1.6;
      env.gain.exponentialRampToValueAtTime(0.075, now + 0.025);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
      src.connect(filter);
      filter.connect(env);
      env.connect(this.masterGain);
      src.start(now, Math.random() * 0.4, 0.16);
    } else if (kind === 'write') {
      filter.frequency.setValueAtTime(2200, now);
      filter.Q.value = 2.4;
      env.gain.exponentialRampToValueAtTime(0.04, now + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);
      src.connect(filter);
      filter.connect(env);
      env.connect(this.masterGain);
      src.start(now, Math.random() * 0.5, 0.08);
    } else {
      // Soft leather cover & paper rustle on open / close
      const freqStart = kind === 'open' ? 780 : 1250;
      const freqEnd = kind === 'open' ? 1650 : 620;
      filter.frequency.setValueAtTime(freqStart, now);
      filter.frequency.exponentialRampToValueAtTime(freqEnd, now + 0.14);
      filter.Q.value = 1.3;
      env.gain.exponentialRampToValueAtTime(0.085, now + 0.02);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
      src.connect(filter);
      filter.connect(env);
      env.connect(this.masterGain);
      src.start(now, Math.random() * 0.4, 0.19);
    }
  }

  public playShutterSound(): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain || this.muted) return;
    if (this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1650, now);
    osc.frequency.exponentialRampToValueAtTime(240, now + 0.032);

    const clickGain = this.ctx.createGain();
    clickGain.gain.setValueAtTime(0.0001, now);
    clickGain.gain.exponentialRampToValueAtTime(0.18, now + 0.003);
    clickGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.042);

    osc.connect(clickGain);
    clickGain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.045);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 2800;
    filter.Q.value = 1.4;

    const noiseGain = this.ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now + 0.012);
    noiseGain.gain.exponentialRampToValueAtTime(0.09, now + 0.018);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.068);

    src.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(this.masterGain);
    src.start(now + 0.01, Math.random() * 0.4, 0.07);
  }

  public playDoorInteractionSound(kind: 'bell' | 'knock' | 'chime' | 'complete'): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    if (this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;

    if (kind === 'bell') {
      // Classic Brazilian two-note ding-dong chime (E5 -> C5)
      const notes = [
        { freq: 659.25, delay: 0, dur: 0.42, gain: 0.11 },
        { freq: 523.25, delay: 0.24, dur: 0.62, gain: 0.12 },
      ];
      for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        const t0 = now + n.delay;
        const osc = this.ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(n.freq, t0);

        const overtone = this.ctx.createOscillator();
        overtone.type = 'triangle';
        overtone.frequency.setValueAtTime(n.freq * 2, t0);

        const env = this.ctx.createGain();
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.exponentialRampToValueAtTime(n.gain, t0 + 0.012);
        env.gain.exponentialRampToValueAtTime(0.0001, t0 + n.dur);

        const overEnv = this.ctx.createGain();
        overEnv.gain.setValueAtTime(0.0001, t0);
        overEnv.gain.exponentialRampToValueAtTime(n.gain * 0.22, t0 + 0.008);
        overEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + n.dur * 0.45);

        osc.connect(env);
        env.connect(this.masterGain);
        overtone.connect(overEnv);
        overEnv.connect(this.masterGain);

        osc.start(t0);
        osc.stop(t0 + n.dur + 0.02);
        overtone.start(t0);
        overtone.stop(t0 + n.dur * 0.5);
      }
      return;
    }

    if (kind === 'knock') {
      // Three warm wooden door knocks
      const delays = [0, 0.16, 0.32];
      for (let i = 0; i < delays.length; i++) {
        const t0 = now + delays[i];
        const osc = this.ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(175 + i * 6, t0);
        osc.frequency.exponentialRampToValueAtTime(72, t0 + 0.055);

        const env = this.ctx.createGain();
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.exponentialRampToValueAtTime(0.16, t0 + 0.004);
        env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.075);

        osc.connect(env);
        env.connect(this.masterGain);
        osc.start(t0);
        osc.stop(t0 + 0.085);

        if (this.noiseBuffer) {
          const src = this.ctx.createBufferSource();
          src.buffer = this.noiseBuffer;
          const filter = this.ctx.createBiquadFilter();
          filter.type = 'bandpass';
          filter.frequency.value = 680;
          filter.Q.value = 1.8;
          const nEnv = this.ctx.createGain();
          nEnv.gain.setValueAtTime(0.0001, t0);
          nEnv.gain.exponentialRampToValueAtTime(0.065, t0 + 0.003);
          nEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.045);
          src.connect(filter);
          filter.connect(nEnv);
          nEnv.connect(this.masterGain);
          src.start(t0, Math.random() * 0.5, 0.05);
        }
      }
      return;
    }

    // Soft confirmation chime or day-completion chord
    const freqs = kind === 'complete' ? [392.0, 493.88, 587.33, 783.99] : [523.25, 659.25, 783.99];
    for (let i = 0; i < freqs.length; i++) {
      const t0 = now + i * 0.085;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freqs[i], t0);
      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.exponentialRampToValueAtTime(0.085, t0 + 0.015);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.45);
      osc.connect(env);
      env.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.48);
    }
  }

  public playMentalPrayerSound(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    if (this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    // Soft warm ascending harmonic pad (C5 -> E5 -> G5 -> B5)
    const notes = [523.25, 659.25, 783.99, 987.77];
    for (let i = 0; i < notes.length; i++) {
      const t0 = now + i * 0.095;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], t0);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.exponentialRampToValueAtTime(0.055, t0 + 0.06);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.05);

      osc.connect(env);
      env.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 1.1);
    }
  }

  public playDoorTransitionSound(): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain || this.muted) return;
    if (this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    // Soft latch click + warm wooden door whoosh
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(95, now + 0.14);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.11, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  public playWaterBaptismSound(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    if (this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    // Gentle water splash wash (filtered noise) + warm golden chord
    if (this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(620, now);
      filter.frequency.exponentialRampToValueAtTime(1150, now + 0.35);
      filter.frequency.exponentialRampToValueAtTime(420, now + 1.05);
      filter.Q.value = 1.2;

      const wGain = this.ctx.createGain();
      wGain.gain.setValueAtTime(0.0001, now);
      wGain.gain.exponentialRampToValueAtTime(0.085, now + 0.14);
      wGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.15);

      src.connect(filter);
      filter.connect(wGain);
      wGain.connect(this.masterGain);
      src.start(now, 0.1, 1.2);
    }

    const chord = [523.25, 659.25, 783.99, 1046.5];
    for (let i = 0; i < chord.length; i++) {
      const t0 = now + 0.22 + i * 0.11;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(chord[i], t0);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.exponentialRampToValueAtTime(0.075, t0 + 0.045);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.35);

      osc.connect(env);
      env.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 1.4);
    }
  }

  public playBikeBellSound(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    if (this.ctx.state !== 'running') {
      this.ctx.resume().catch(() => {});
      return;
    }

    const now = this.ctx.currentTime;
    const rings = [0, 0.105];
    for (const offset of rings) {
      const t0 = now + offset;
      const partials: Array<[number, number, number]> = [
        [2140, 0.085, 0.28],
        [3215, 0.042, 0.20],
        [4390, 0.018, 0.12],
      ];
      for (const [freq, amp, dur] of partials) {
        const osc = this.ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t0);

        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(amp, t0 + 0.008);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

        osc.connect(gain);
        gain.connect(this.masterGain);
        osc.start(t0);
        osc.stop(t0 + dur + 0.02);
      }
    }
  }

  public dispose(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
