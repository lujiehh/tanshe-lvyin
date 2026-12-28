import { createAudio, type AudioManager } from '@pillowfort/web-kit/audio';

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

export class AudioController {
  private mgr: AudioManager;
  private loaded = false;
  private loadingPromise: Promise<void> | null = null;
  private bgmStarted = false;

  constructor() {
    this.mgr = createAudio({
      bgmVolume: 0.28,
      sfxVolume: 0.82,
      muteStorageKey: 'slingshot_pitch_muted',
      defaultSfxMinGapMs: 35,
    });
  }

  public unlockAndStart(): void {
    this.mgr.unlock();
    if (!this.loadingPromise) {
      this.loadingPromise = this.mgr.load(TRACKS).then(() => {
        this.loaded = true;
        if (!this.bgmStarted) {
          this.bgmStarted = true;
          this.mgr.playBgm('bgm', { loop: true, volume: 0.28, fadeMs: 400 });
        }
      });
    } else if (this.loaded && !this.bgmStarted) {
      this.bgmStarted = true;
      this.mgr.playBgm('bgm', { loop: true, volume: 0.28, fadeMs: 300 });
    }
  }

  public playSfx(
    key: keyof typeof TRACKS,
    opts?: { volume?: number; rate?: number; jitter?: number; minGapMs?: number }
  ): void {
    if (!this.loaded) return;
    this.mgr.playSfx(key, opts);
  }

  public toggleMute(): boolean {
    const muted = this.mgr.toggleMute();
    if (!muted) {
      this.unlockAndStart();
    }
    return muted;
  }

  public isMuted(): boolean {
    return this.mgr.isMuted();
  }

  public dispose(): void {
    this.mgr.dispose();
  }
}
