const TRACKS: Record<string, string> = {
  bgm: 'assets/audio/bgm_pitch.mp3',
  kick: 'assets/audio/sfx_kick.wav',
  heavy_hit: 'assets/audio/sfx_heavy_hit.wav',
  bumper: 'assets/audio/sfx_bumper.wav',
  wall: 'assets/audio/sfx_wall.wav',
  post: 'assets/audio/sfx_post.wav',
  boost: 'assets/audio/sfx_boost.wav',
  whistle: 'assets/audio/sfx_whistle.wav',
  goal: 'assets/audio/sfx_goal.wav',
  tick: 'assets/audio/sfx_tick.wav',
  ui: 'assets/audio/sfx_ui.wav',
};

const MUTE_STORAGE_KEY = 'slingshot_pitch_muted';
const DEFAULT_BGM_VOLUME = 0.28;
const DEFAULT_SFX_VOLUME = 0.82;
const DEFAULT_SFX_MIN_GAP_MS = 35;

export class AudioController {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private bgmGain: GainNode | null = null;
  private bgmSource: AudioBufferSourceNode | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private lastPlayedAt = new Map<string, number>();

  private muted = false;
  private loaded = false;
  private loadingPromise: Promise<void> | null = null;
  private bgmStarted = false;

  constructor() {
    try {
      this.muted = window.localStorage.getItem(MUTE_STORAGE_KEY) === '1';
    } catch {
      this.muted = false;
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    const ctx = new AudioCtx();
    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 1;
    master.connect(ctx.destination);

    this.ctx = ctx;
    this.masterGain = master;
    return ctx;
  }

  private async loadTracks(): Promise<void> {
    const ctx = this.ensureContext();
    if (!ctx) return;

    await Promise.all(
      Object.entries(TRACKS).map(async ([key, url]) => {
        try {
          const res = await fetch(url);
          if (!res.ok) return;
          const arr = await res.arrayBuffer();
          const buf = await ctx.decodeAudioData(arr);
          this.buffers.set(key, buf);
        } catch {
          // Ignore individual track load failure
        }
      })
    );
  }

  private startBgm(volume = DEFAULT_BGM_VOLUME, fadeMs = 400): void {
    const ctx = this.ctx;
    const master = this.masterGain;
    const buf = this.buffers.get('bgm');
    if (!ctx || !master || !buf) return;

    if (this.bgmSource) {
      try {
        this.bgmSource.stop();
        this.bgmSource.disconnect();
      } catch {
        // ignore
      }
      this.bgmSource = null;
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;

    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + fadeMs / 1000);

    src.connect(gain);
    gain.connect(master);
    src.start(now);

    this.bgmSource = src;
    this.bgmGain = gain;
  }

  public unlockAndStart(): void {
    this.ensureContext();
    if (!this.loadingPromise) {
      this.loadingPromise = this.loadTracks().then(() => {
        this.loaded = true;
        if (!this.bgmStarted) {
          this.bgmStarted = true;
          this.startBgm(DEFAULT_BGM_VOLUME, 400);
        }
      });
    } else if (this.loaded && !this.bgmStarted) {
      this.bgmStarted = true;
      this.startBgm(DEFAULT_BGM_VOLUME, 300);
    }
  }

  public playSfx(
    key: keyof typeof TRACKS,
    opts?: { volume?: number; rate?: number; jitter?: number; minGapMs?: number }
  ): void {
    if (!this.loaded || this.muted) return;
    const ctx = this.ctx;
    const master = this.masterGain;
    const buf = this.buffers.get(key);
    if (!ctx || !master || !buf) return;

    const minGap = opts?.minGapMs ?? DEFAULT_SFX_MIN_GAP_MS;
    const nowMs = performance.now();
    const prev = this.lastPlayedAt.get(key) ?? 0;
    if (nowMs - prev < minGap) return;
    this.lastPlayedAt.set(key, nowMs);

    const src = ctx.createBufferSource();
    src.buffer = buf;

    const baseRate = opts?.rate ?? 1;
    const jitter = opts?.jitter ?? 0;
    const rate = jitter > 0 ? baseRate * (1 + (Math.random() * 2 - 1) * jitter) : baseRate;
    src.playbackRate.value = Math.max(0.25, Math.min(4, rate));

    const gain = ctx.createGain();
    gain.gain.value = (opts?.volume ?? 1) * DEFAULT_SFX_VOLUME;

    src.connect(gain);
    gain.connect(master);
    src.start();
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    try {
      window.localStorage.setItem(MUTE_STORAGE_KEY, this.muted ? '1' : '0');
    } catch {
      // ignore
    }
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 1, this.ctx.currentTime, 0.02);
    }
    if (!this.muted) {
      this.unlockAndStart();
    }
    return this.muted;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public dispose(): void {
    if (this.bgmSource) {
      try {
        this.bgmSource.stop();
        this.bgmSource.disconnect();
      } catch {
        // ignore
      }
      this.bgmSource = null;
    }
    if (this.bgmGain) {
      this.bgmGain.disconnect();
      this.bgmGain = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.masterGain = null;
    this.buffers.clear();
  }
}
