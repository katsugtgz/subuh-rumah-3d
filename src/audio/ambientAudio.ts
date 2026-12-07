import { LightingPresetId } from '../world/lightingModel';
import { WeatherCondition } from '../world/weatherModel';

export class AmbientHouseAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private breezeSrc: AudioBufferSourceNode | null = null;
  private breezeGain: GainNode | null = null;
  private breezeFilter: BiquadFilterNode | null = null;
  private rainSrc: AudioBufferSourceNode | null = null;
  private rainGain: GainNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;
  private tickTimer: number | null = null;
  private birdTimer: number | null = null;
  private muteSuspendTimer: number | null = null;
  private visibilityBound = false;
  private resumeGeneration = 0;
  private muted = false;
  private paused = false;
  private currentPreset: LightingPresetId = 'subuh';
  private currentWeather: WeatherCondition = 'clear';
  private pendingRainIntensity = 0;
  private lastServoMs = 0;
  private started = false;

  private shouldBeRunning(): boolean {
    return !this.paused && !this.muted && !(typeof document !== 'undefined' && document.hidden);
  }

  private getPresetBreezeParams(preset: LightingPresetId): { freq: number; gain: number } {
    if (preset === 'subuh') {
      return { freq: 220, gain: 0.055 };
    }
    if (preset === 'pagi') {
      return { freq: 340, gain: 0.075 };
    }
    return { freq: 280, gain: 0.065 };
  }

  private getWeatherRainParams(
    condition: WeatherCondition,
    rainIntensity: number,
  ): { freq: number; gain: number } {
    const safeIntensity = Number.isFinite(rainIntensity) ? Math.max(0, rainIntensity) : 0;
    const gain =
      condition === 'storm'
        ? 0.16
        : condition === 'rain'
          ? Math.max(0.06, safeIntensity * 0.12)
          : condition === 'mist'
            ? 0.015
            : 0;
    const freq = condition === 'storm' ? 1050 : 1320;
    return { freq, gain };
  }

  private clearMuteSuspendTimer(): void {
    if (this.muteSuspendTimer !== null) {
      window.clearTimeout(this.muteSuspendTimer);
      this.muteSuspendTimer = null;
    }
  }

  private suspendContext(): void {
    this.resumeGeneration += 1;
    const ctx = this.ctx;
    if (!ctx || ctx.state === 'closed') return;
    // Call suspend unconditionally (not gated on state === 'running') so a queued
    // suspend reliably wins over an in-flight async resume() or freshly created context.
    ctx.suspend().catch(() => {});
  }

  private resumeContext(): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state === 'closed' || !this.shouldBeRunning()) return;
    const gen = ++this.resumeGeneration;
    ctx
      .resume()
      .then(() => {
        if (
          this.ctx === ctx &&
          ctx.state !== 'closed' &&
          (this.resumeGeneration !== gen || !this.shouldBeRunning())
        ) {
          ctx.suspend().catch(() => {});
        }
      })
      .catch(() => {});
  }

  private onVisibilityChange = (): void => {
    if (!this.ctx || this.ctx.state === 'closed') return;
    if (typeof document !== 'undefined' && document.hidden) {
      this.suspendContext();
    } else if (this.shouldBeRunning()) {
      this.resumeContext();
    }
  };

  public start(): void {
    if (this.started) {
      if (this.ctx && this.ctx.state === 'suspended' && this.shouldBeRunning()) {
        this.resumeContext();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;
      this.started = true;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.35;
      master.connect(ctx.destination);
      this.masterGain = master;

      // Shared 2-second procedural noise buffer with smooth loop-wrap crossfade
      const bufferSize = ctx.sampleRate * 2;
      const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const out = noiseBuffer.getChannelData(0);
      let lastOut = 0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        out[i] = (lastOut + 0.04 * white) / 1.04;
        lastOut = out[i];
      }
      const fadeSamples = Math.min(2048, Math.floor(bufferSize * 0.05));
      for (let i = 0; i < fadeSamples; i++) {
        const t = i / fadeSamples;
        const idx = bufferSize - fadeSamples + i;
        out[idx] = out[idx] * (1 - t) + out[0] * t;
      }

      // 1. Soft filtered room-tone / dawn breeze through blinds (apply pre-start preset)
      const breezeParams = this.getPresetBreezeParams(this.currentPreset);
      const breezeSrc = ctx.createBufferSource();
      breezeSrc.buffer = noiseBuffer;
      breezeSrc.loop = true;
      this.breezeSrc = breezeSrc;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = breezeParams.freq;
      filter.Q.value = 0.9;
      this.breezeFilter = filter;

      const bGain = ctx.createGain();
      bGain.gain.value = breezeParams.gain;
      this.breezeGain = bGain;

      breezeSrc.connect(filter);
      filter.connect(bGain);
      bGain.connect(master);
      breezeSrc.start();

      // 2. Rain patter against exterior window glass (apply pre-start weather)
      const rainParams = this.getWeatherRainParams(this.currentWeather, this.pendingRainIntensity);
      const rainSrc = ctx.createBufferSource();
      rainSrc.buffer = noiseBuffer;
      rainSrc.loop = true;
      this.rainSrc = rainSrc;

      const rFilter = ctx.createBiquadFilter();
      rFilter.type = 'bandpass';
      rFilter.frequency.value = rainParams.freq;
      rFilter.Q.value = 0.75;
      this.rainFilter = rFilter;

      const rGain = ctx.createGain();
      rGain.gain.value = rainParams.gain;
      this.rainGain = rGain;

      rainSrc.connect(rFilter);
      rFilter.connect(rGain);
      rGain.connect(master);
      rainSrc.start();

      if (!this.visibilityBound && typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this.onVisibilityChange);
        this.visibilityBound = true;
      }

      if (!this.shouldBeRunning()) {
        this.suspendContext();
      }

      // Quiet nostalgic wall clock tick every 1s
      let tickToggle = false;
      this.tickTimer = window.setInterval(() => {
        if (
          !this.ctx ||
          this.muted ||
          this.paused ||
          document.hidden ||
          this.ctx.state !== 'running'
        ) {
          return;
        }
        tickToggle = !tickToggle;
        this.playClockTick(tickToggle ? 1120 : 880);
      }, 1000);

      // Faint distant dawn bird chirp in Pagi (when not storming/raining heavily)
      this.birdTimer = window.setInterval(() => {
        if (
          !this.ctx ||
          this.muted ||
          this.paused ||
          document.hidden ||
          this.ctx.state !== 'running'
        ) {
          return;
        }
        if (
          this.currentPreset === 'pagi' &&
          this.currentWeather !== 'rain' &&
          this.currentWeather !== 'storm' &&
          Math.random() < 0.55
        ) {
          this.playDistantBird();
        }
      }, 4200);
    } catch {
      // AudioContext blocked or unsupported; clean up any partial nodes/timers/listeners
      this.dispose();
    }
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    if (!this.ctx) return;
    if (paused) {
      this.suspendContext();
    } else if (this.shouldBeRunning()) {
      this.resumeContext();
    }
  }

  public setPreset(preset: LightingPresetId): void {
    this.currentPreset = preset;
    if (!this.ctx || !this.breezeFilter || !this.breezeGain) return;
    const now = this.ctx.currentTime;
    const { freq, gain } = this.getPresetBreezeParams(preset);
    this.breezeFilter.frequency.setTargetAtTime(freq, now, 0.5);
    this.breezeGain.gain.setTargetAtTime(gain, now, 0.5);
  }

  public setWeather(condition: WeatherCondition, rainIntensity: number): void {
    this.currentWeather = condition;
    this.pendingRainIntensity = rainIntensity;
    if (!this.ctx || !this.rainGain || !this.rainFilter) return;
    const now = this.ctx.currentTime;
    const { freq, gain } = this.getWeatherRainParams(condition, rainIntensity);
    this.rainFilter.frequency.setTargetAtTime(freq, now, 0.6);
    this.rainGain.gain.setTargetAtTime(gain, now, 0.6);
  }

  public playThunderRumble(): void {
    if (
      !this.ctx ||
      this.muted ||
      this.paused ||
      document.hidden ||
      this.ctx.state !== 'running' ||
      !this.masterGain
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(68, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 1.4);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.055, now + 0.18);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 1.5);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(now);
    osc.stop(now + 1.55);
  }

  /**
   * Subtle Outlast camcorder optical lens servo motor sound when zooming in/out.
   */
  public playZoomServo(zoomingIn: boolean): void {
    const nowPerf = performance.now();
    if (nowPerf - this.lastServoMs < 190) return;
    this.lastServoMs = nowPerf;

    if (
      !this.ctx ||
      this.muted ||
      this.paused ||
      document.hidden ||
      this.ctx.state !== 'running' ||
      !this.masterGain
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(zoomingIn ? 190 : 245, now);
    osc.frequency.linearRampToValueAtTime(zoomingIn ? 255 : 175, now + 0.085);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.02, now + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0006, now + 0.095);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.1);
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.clearMuteSuspendTimer();
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.35, now, 0.08);
    if (muted) {
      // Allow the 80ms exponential ramp to fade cleanly before suspending AudioContext
      this.muteSuspendTimer = window.setTimeout(() => {
        this.muteSuspendTimer = null;
        if (this.muted && this.ctx && this.ctx.state !== 'closed') {
          this.suspendContext();
        }
      }, 280);
    } else if (this.shouldBeRunning() && this.ctx.state === 'suspended') {
      this.resumeContext();
    }
  }

  public playSwitchClick(on: boolean): void {
    if (
      !this.ctx ||
      !this.masterGain ||
      this.muted ||
      this.paused ||
      document.hidden ||
      this.ctx.state !== 'running'
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(on ? 520 : 390, now);
    osc.frequency.exponentialRampToValueAtTime(on ? 780 : 240, now + 0.035);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.05);
  }

  public playFootstep(surface: 'carpet' | 'tile' | 'wood'): void {
    if (
      !this.ctx ||
      this.muted ||
      this.paused ||
      document.hidden ||
      this.ctx.state !== 'running' ||
      !this.masterGain
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const pitchJitter = 0.92 + Math.random() * 0.16;

    if (surface === 'carpet') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(85 * pitchJitter, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.075);
      gain.gain.setValueAtTime(0.045, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    } else if (surface === 'tile') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(195 * pitchJitter, now);
      osc.frequency.exponentialRampToValueAtTime(75, now + 0.055);
      gain.gain.setValueAtTime(0.04, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    } else {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(130 * pitchJitter, now);
      osc.frequency.exponentialRampToValueAtTime(58, now + 0.065);
      gain.gain.setValueAtTime(0.048, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    }

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.09);
  }

  private playClockTick(freq: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(220, now + 0.018);
    gain.gain.setValueAtTime(0.016, now);
    gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.022);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.025);
  }

  private playDistantBird(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const notes = [2150, 2580, 2320];
    notes.forEach((baseFreq, i) => {
      if (!this.ctx || !this.masterGain) return;
      const t0 = now + i * 0.13;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseFreq, t0);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.14, t0 + 0.09);
      gain.gain.setValueAtTime(0.0005, t0);
      gain.gain.linearRampToValueAtTime(0.012, t0 + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0005, t0 + 0.11);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
      };
      osc.start(t0);
      osc.stop(t0 + 0.12);
    });
  }

  public dispose(): void {
    this.resumeGeneration += 1;
    this.clearMuteSuspendTimer();
    if (this.visibilityBound && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
      this.visibilityBound = false;
    }
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.birdTimer !== null) {
      window.clearInterval(this.birdTimer);
      this.birdTimer = null;
    }
    if (this.breezeSrc) {
      try {
        this.breezeSrc.stop();
      } catch {
        // Ignore if source already stopped
      }
      try {
        this.breezeSrc.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.breezeSrc = null;
    }
    if (this.rainSrc) {
      try {
        this.rainSrc.stop();
      } catch {
        // Ignore if source already stopped
      }
      try {
        this.rainSrc.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.rainSrc = null;
    }
    for (const node of [
      this.breezeFilter,
      this.breezeGain,
      this.rainFilter,
      this.rainGain,
      this.masterGain,
    ]) {
      if (node) {
        try {
          node.disconnect();
        } catch {
          // Ignore disconnect error
        }
      }
    }
    this.breezeFilter = null;
    this.breezeGain = null;
    this.rainFilter = null;
    this.rainGain = null;
    this.masterGain = null;
    this.started = false;
    if (this.ctx) {
      const ctxToClose = this.ctx;
      this.ctx = null;
      if (ctxToClose.state !== 'closed') {
        ctxToClose.close().catch(() => {});
      }
    }
  }
}
