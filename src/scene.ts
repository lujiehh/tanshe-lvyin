import { CanvasGraphics } from './canvas2d';
import { computeAIShot } from './ai';
import { AudioController } from './audio';
import {
  ATHLETE_PROFILES,
  BALL_CONFIG,
  BUMPER_LAYOUT,
  DEFAULT_FORMATION,
  FORMATIONS,
  PICKUP_CANDIDATES,
  PITCH,
  RULES,
  TEAM_COLORS,
  WORLD,
} from './config';
import { RoomNetworkManager } from './network';
import { areBodiesSettled, predictAimTrajectory, stepPhysics, stopAllBodies } from './physics';
import {
  AIDifficulty,
  AthleteBody,
  GameMode,
  MatchState,
  NetMatchSnapshot,
  NetMessage,
  PhysicsEvent,
  TeamFormations,
  TeamId,
} from './types';
import { UIManager } from './ui';

interface SparkParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: number;
}

interface ShockwaveRing {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  life: number;
  maxLife: number;
  color: number;
}

interface ConfettiPiece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  vAngle: number;
  w: number;
  h: number;
  color: number;
  life: number;
  maxLife: number;
}

interface FloatingCallout {
  x: number;
  y: number;
  label: string;
  colorHex: string;
  vy: number;
  life: number;
  maxLife: number;
}

const ROLE_SHORT_LABELS: Record<string, string> = {
  tank: '坦克',
  striker: '前锋',
  midfielder: '中场',
  defender: '后卫',
  shooter: '射手',
};

const CONFETTI_COLORS = [0x38bdf8, 0xfb7185, 0xfacc15, 0x4ade80, 0xc084fc, 0xf97316, 0xffffff];

export class PitchScene {
  public matchState!: MatchState;

  private audio!: AudioController;
  private ui!: UIManager;
  private net: RoomNetworkManager | null = null;

  // Native Canvas 2D renderer
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private gfx: CanvasGraphics | null = null;
  private pitchCanvas: HTMLCanvasElement | null = null;

  // Viewport & Camera state
  private canvasWidth = 1360;
  private canvasHeight = 820;
  private dpr = 1;
  private camZoom = 1;
  private camCenterX = WORLD.width * 0.5;
  private camCenterY = WORLD.height * 0.5;
  private shakeTimer = 0;
  private shakeDuration = 0;
  private shakeIntensity = 0;
  private rafId: number | null = null;
  private lastFrameTime = 0;

  // Particles & Juice
  private sparks: SparkParticle[] = [];
  private rings: ShockwaveRing[] = [];
  private confetti: ConfettiPiece[] = [];
  private callouts: FloatingCallout[] = [];
  private ballTrail: Array<{ x: number; y: number; alpha: number }> = [];

  private hitStopTimer = 0;
  private goalSlowMoTimer = 0;
  private goalFlashTimer = 0;
  private goalFlashSide: 'left' | 'right' | null = null;
  private elapsedTime = 0;
  private lastTickSecond = 6;
  private paused = false;
  private bannerTimer = 0;

  // Slingshot dragging state
  private draggingAthlete: AthleteBody | null = null;
  private hoveredAthlete: AthleteBody | null = null;
  private dragPointerX = 0;
  private dragPointerY = 0;
  private activePointerId: number | null = null;

  // AI turn state
  private aiThinkTimer = 0;
  private aiPlannedShot: { athlete: AthleteBody; vx: number; vy: number } | null = null;

  // Online sync state
  private netSyncAccum = 0;
  private pendingNetEvents: PhysicsEvent[] = [];
  private pendingGuestShot = false;
  private pendingGuestShotTimer = 0;
  private guestAthleteTargets = new Map<string, { x: number; y: number }>();
  private guestBallTarget: { x: number; y: number } | null = null;

  private selectedFormations: TeamFormations = {
    blue: DEFAULT_FORMATION,
    red: DEFAULT_FORMATION,
  };
  private selectedDifficulty: AIDifficulty = 'normal';

  private isPortrait = false;
  private camRotation = 0;

  private cleanupListeners: Array<() => void> = [];

  constructor() {}

  public setServices(audio: AudioController, ui: UIManager, net?: RoomNetworkManager): void {
    this.audio = audio;
    this.ui = ui;
    this.net = net ?? null;
  }

  public getSelectedFormations(): TeamFormations {
    return { ...this.selectedFormations };
  }

  private syncUi(selected: AthleteBody | null = null): void {
    this.ui?.syncState(this.matchState, selected, this.net?.getState());
  }

  private isOnlineHost(): boolean {
    return this.matchState?.mode === 'online' && this.net?.getRole() === 'host';
  }

  private isOnlineGuest(): boolean {
    return this.matchState?.mode === 'online' && this.net?.getRole() === 'guest';
  }

  private canLocalControlTeam(team: TeamId): boolean {
    if (this.matchState.mode === 'ai') {
      return team === 'blue';
    }
    if (this.matchState.mode === 'online') {
      if (this.net?.getRole() === 'host') return team === 'blue';
      if (this.net?.getRole() === 'guest') return team === 'red';
      return false;
    }
    return true;
  }

  public mount(container: HTMLElement): void {
    this.sparks = [];
    this.rings = [];
    this.confetti = [];
    this.callouts = [];
    this.ballTrail = [];
    this.hitStopTimer = 0;
    this.elapsedTime = 0;
    this.draggingAthlete = null;
    this.hoveredAthlete = null;
    this.activePointerId = null;
    this.aiThinkTimer = 0;
    this.aiPlannedShot = null;
    this.paused = false;
    this.netSyncAccum = 0;
    this.pendingNetEvents = [];
    this.pendingGuestShot = false;
    this.pendingGuestShotTimer = 0;
    this.guestAthleteTargets.clear();
    this.guestBallTarget = null;

    this.matchState = this.createInitialMatchState('ai', 'title', this.selectedFormations);

    const canvas = document.createElement('canvas');
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.touchAction = 'none';
    container.innerHTML = '';
    container.appendChild(canvas);

    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;
    this.ctx = ctx;
    this.gfx = new CanvasGraphics(ctx);

    this.drawStaticPitch();
    this.setupInput();
    this.updateCameraLayout();

    const onResize = () => this.updateCameraLayout();
    const onOrientation = () => window.setTimeout(() => this.updateCameraLayout(), 80);
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onOrientation);
    this.cleanupListeners.push(() => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onOrientation);
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', onResize);
      this.cleanupListeners.push(() => {
        window.visualViewport?.removeEventListener('resize', onResize);
      });
    }

    this.syncUi(null);
    this.lastFrameTime = performance.now();
    const loop = (now: number) => {
      const deltaMs = Math.max(0, now - this.lastFrameTime);
      this.lastFrameTime = now;
      this.update(now, deltaMs);
      this.rafId = window.requestAnimationFrame(loop);
    };
    this.rafId = window.requestAnimationFrame(loop);
  }

  public dispose(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    for (const fn of this.cleanupListeners) fn();
    this.cleanupListeners = [];
    this.clearCallouts();
  }

  private createInitialMatchState(
    mode: GameMode,
    screen: 'title' | 'playing',
    formations: TeamFormations,
    aiDifficulty: AIDifficulty = this.selectedDifficulty
  ): MatchState {
    const state: MatchState = {
      screen,
      mode,
      aiDifficulty,
      formations: { blue: formations.blue, red: formations.red },
      phase: 'aim',
      activeTeam: 'blue',
      score: { blue: 0, red: 0 },
      turnTimeLeft: RULES.turnDuration,
      turnCount: 1,
      settleElapsed: 0,
      celebrationTimer: 0,
      lastScorer: null,
      winner: null,
      athletes: [],
      ball: {
        x: PITCH.centerX,
        y: PITCH.centerY,
        vx: 0,
        vy: 0,
        radius: BALL_CONFIG.radius,
        mass: BALL_CONFIG.mass,
        invMass: 1 / BALL_CONFIG.mass,
        restitution: BALL_CONFIG.restitution,
        drag: BALL_CONFIG.drag,
        spinAngle: 0,
        lastTouchedBy: null,
      },
      bumpers: BUMPER_LAYOUT.map((b) => ({ ...b, pulse: 0 })),
      pickups: [],
    };

    this.resetKickoffPositions(state);
    this.trySpawnPickup(state);
    return state;
  }

  private resetKickoffPositions(state: MatchState): void {
    state.athletes = [];
    const teams: TeamId[] = ['blue', 'red'];
    for (const team of teams) {
      const sign = team === 'blue' ? 1 : -1;
      const formationDef = FORMATIONS[state.formations[team]] ?? FORMATIONS[DEFAULT_FORMATION];
      for (const slot of formationDef.slots) {
        const profile = ATHLETE_PROFILES[slot.role];
        state.athletes.push({
          id: `${team}_${slot.role}`,
          team,
          role: slot.role,
          profile,
          x: PITCH.centerX + slot.dx * sign,
          y: PITCH.centerY + slot.dy,
          vx: 0,
          vy: 0,
          radius: profile.radius,
          mass: profile.mass,
          invMass: 1 / profile.mass,
          restitution: profile.restitution,
          drag: profile.drag,
          angle: team === 'blue' ? 0 : Math.PI,
          boostedTimer: 0,
          hitFlash: 0,
        });
      }
    }

    state.ball.x = PITCH.centerX;
    state.ball.y = PITCH.centerY;
    state.ball.vx = 0;
    state.ball.vy = 0;
    state.ball.lastTouchedBy = null;
    this.ballTrail = [];
  }

  private trySpawnPickup(state: MatchState): void {
    const activeCount = state.pickups.filter((p) => p.active).length;
    if (activeCount >= RULES.maxPickups) return;

    // Pick a candidate spot far from athletes, ball, and existing pickups
    const shuffled = [...PICKUP_CANDIDATES].sort(() => Math.random() - 0.5);
    for (const spot of shuffled) {
      let clear = true;
      if (Math.hypot(spot.x - state.ball.x, spot.y - state.ball.y) < 60) clear = false;
      for (const a of state.athletes) {
        if (Math.hypot(spot.x - a.x, spot.y - a.y) < a.radius + 45) {
          clear = false;
          break;
        }
      }
      for (const p of state.pickups) {
        if (p.active && Math.hypot(spot.x - p.x, spot.y - p.y) < 80) {
          clear = false;
          break;
        }
      }
      if (clear) {
        state.pickups.push({
          id: `boost_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          x: spot.x,
          y: spot.y,
          radius: 17,
          active: true,
          pulsePhase: Math.random() * Math.PI * 2,
        });
        return;
      }
    }
  }

  private showTimedBanner(
    title: string,
    sub: string,
    team: TeamId | undefined,
    durationSec: number,
    broadcast = true
  ): void {
    this.bannerTimer = durationSec;
    this.ui?.showBanner(title, sub, team);
    if (broadcast && this.isOnlineHost()) {
      this.net?.send({ type: 'banner', title, sub, team, duration: durationSec });
    }
  }

  public showLocalNotice(title: string, sub: string, team: TeamId | undefined, durationSec: number): void {
    this.showTimedBanner(title, sub, team, durationSec, false);
  }

  private clearBanner(): void {
    this.bannerTimer = 0;
    this.ui?.hideBanner();
  }

  public setFormations(formations: Partial<TeamFormations>): void {
    if (formations.blue && FORMATIONS[formations.blue]) {
      this.selectedFormations.blue = formations.blue;
    }
    if (formations.red && FORMATIONS[formations.red]) {
      this.selectedFormations.red = formations.red;
    }
    if (this.matchState && this.matchState.screen === 'title') {
      this.matchState.formations = { ...this.selectedFormations };
      this.resetKickoffPositions(this.matchState);
      this.rebuildAthleteTexts();
    }
  }

  public startNewMatch(
    mode: GameMode,
    formations?: Partial<TeamFormations>,
    aiDifficulty?: AIDifficulty
  ): void {
    if (aiDifficulty) {
      this.selectedDifficulty = aiDifficulty;
    }
    if (formations) {
      if (formations.blue && FORMATIONS[formations.blue]) {
        this.selectedFormations.blue = formations.blue;
      }
      if (formations.red && FORMATIONS[formations.red]) {
        this.selectedFormations.red = formations.red;
      }
    }
    this.audio?.unlockAndStart();
    this.paused = false;
    this.ui?.hideDisconnectOverlay();
    this.matchState = this.createInitialMatchState(
      mode,
      'playing',
      this.selectedFormations,
      this.selectedDifficulty
    );
    this.draggingAthlete = null;
    this.hoveredAthlete = null;
    this.activePointerId = null;
    this.aiThinkTimer = 0;
    this.aiPlannedShot = null;
    this.pendingGuestShot = false;
    this.pendingGuestShotTimer = 0;
    this.netSyncAccum = 0;
    this.pendingNetEvents = [];
    this.guestAthleteTargets.clear();
    this.guestBallTarget = null;
    this.confetti = [];
    this.sparks = [];
    this.rings = [];
    this.lastTickSecond = 6;
    this.rebuildAthleteTexts();
    this.updateCameraLayout();
    this.audio?.playSfx('whistle', { volume: 0.75 });
    if (this.isOnlineHost()) {
      this.net?.send({
        type: 'start_match',
        formations: { ...this.selectedFormations },
        snapshot: this.createNetSnapshot(),
      });
    }
    this.showTimedBanner('比赛开始！', '蓝队率先开球', 'blue', 0.9);
    this.syncUi(null);
  }

  private startGuestMatchFromSnapshot(formations: TeamFormations, snapshot: NetMatchSnapshot): void {
    this.selectedFormations = { blue: formations.blue, red: formations.red };
    this.ui?.setFormations(this.selectedFormations);
    this.ui?.hideDisconnectOverlay();
    this.audio?.unlockAndStart();
    this.paused = false;
    this.matchState = this.createInitialMatchState('online', 'playing', this.selectedFormations);
    this.draggingAthlete = null;
    this.hoveredAthlete = null;
    this.activePointerId = null;
    this.pendingGuestShot = false;
    this.pendingGuestShotTimer = 0;
    this.confetti = [];
    this.sparks = [];
    this.rings = [];
    this.lastTickSecond = 6;
    this.applyNetSnapshot(snapshot, true);
    this.rebuildAthleteTexts();
    this.updateCameraLayout();
    this.audio?.playSfx('whistle', { volume: 0.75 });
    this.syncUi(null);
  }

  public sendEmote(text: string): void {
    if (this.matchState?.mode !== 'online' || !this.net?.isConnected()) return;
    const role = this.net.getRole();
    if (role !== 'host' && role !== 'guest') return;
    const team: TeamId = role === 'host' ? 'blue' : 'red';
    this.net.send({ type: 'emote', team, text });
    this.audio?.playSfx('ui', { volume: 0.55, rate: 1.18 });
    this.ui?.showEmoteToast(team, text, true);
  }

  public restartCurrentMatch(): void {
    this.startNewMatch(this.matchState.mode, this.matchState.formations, this.matchState.aiDifficulty);
  }

  public returnToTitle(): void {
    this.clearBanner();
    this.draggingAthlete = null;
    this.hoveredAthlete = null;
    this.activePointerId = null;
    this.aiThinkTimer = 0;
    this.aiPlannedShot = null;
    this.pendingGuestShot = false;
    this.pendingGuestShotTimer = 0;
    this.confetti = [];
    this.sparks = [];
    this.rings = [];
    this.matchState = this.createInitialMatchState(
      this.matchState?.mode ?? 'pvp',
      'title',
      this.selectedFormations
    );
    this.rebuildAthleteTexts();
    this.updateCameraLayout();
    this.syncUi(null);
  }

  public handlePeerDisconnected(reason: string): void {
    if (this.matchState && this.matchState.mode === 'online' && this.matchState.screen !== 'title') {
      this.paused = true;
      this.draggingAthlete = null;
      this.activePointerId = null;
      this.pendingGuestShot = false;
      this.clearBanner();
      const canReconnect = Boolean(this.net?.getRoomCode());
      this.ui?.showDisconnectOverlay(reason, canReconnect);
    } else if (this.net) {
      this.syncUi(null);
    }
  }

  public handleNetworkMessage(msg: NetMessage): void {
    if (msg.type === 'hello') {
      if (this.net?.getRole() === 'host') {
        if (msg.formations?.red && FORMATIONS[msg.formations.red]) {
          this.selectedFormations.red = msg.formations.red;
          this.ui?.setFormations({ red: msg.formations.red });
          this.setFormations({ red: msg.formations.red });
        }
        // Sync host's blue formation to guest
        this.net.send({
          type: 'formation',
          team: 'blue',
          formation: this.selectedFormations.blue,
        });
      } else if (this.net?.getRole() === 'guest') {
        if (msg.formations?.blue && FORMATIONS[msg.formations.blue]) {
          this.selectedFormations.blue = msg.formations.blue;
          this.ui?.setFormations({ blue: msg.formations.blue });
          this.setFormations({ blue: msg.formations.blue });
        }
      }
      return;
    }

    if (msg.type === 'formation') {
      if (FORMATIONS[msg.formation]) {
        const patch: Partial<TeamFormations> = { [msg.team]: msg.formation };
        this.ui?.setFormations(patch);
        this.setFormations(patch);
      }
      return;
    }

    if (msg.type === 'ready') {
      if (this.net?.getRole() === 'host') {
        this.ui?.setGuestReady(Boolean(msg.ready));
        this.audio?.playSfx('ui', { volume: 0.7, rate: msg.ready ? 1.25 : 0.9 });
      }
      return;
    }

    if (msg.type === 'start_match') {
      if (this.net?.getRole() === 'guest') {
        this.startGuestMatchFromSnapshot(msg.formations, msg.snapshot);
      }
      return;
    }

    if (msg.type === 'shot') {
      if (!this.isOnlineHost()) return;
      if (this.matchState.screen !== 'playing' || this.matchState.phase !== 'aim') return;
      if (this.matchState.activeTeam !== 'red') return;
      const target = this.matchState.athletes.find((a) => a.id === msg.athleteId && a.team === 'red');
      if (!target) return;
      if (!Number.isFinite(msg.vx) || !Number.isFinite(msg.vy)) return;
      if (this.launchAthleteById(target.id, msg.vx, msg.vy)) {
        this.broadcastHostState();
      }
      return;
    }

    if (msg.type === 'state_sync') {
      if (!this.isOnlineGuest()) return;
      const prevPhase = this.matchState.phase;
      const prevTurn = this.matchState.turnCount;
      const snapReset =
        (prevPhase === 'goal_celebration' && msg.snapshot.phase === 'aim') ||
        msg.snapshot.turnCount < prevTurn;
      this.applyNetSnapshot(msg.snapshot, snapReset);
      if (msg.snapshot.phase !== 'aim') {
        this.pendingGuestShot = false;
        this.pendingGuestShotTimer = 0;
      }
      if (msg.events && msg.events.length > 0) {
        this.playPhysicsEventFx(msg.events);
      }
      if (msg.snapshot.screen === 'gameover') {
        this.clearBanner();
      }
      this.syncUi(this.draggingAthlete ?? this.hoveredAthlete);
      return;
    }

    if (msg.type === 'banner') {
      if (this.isOnlineGuest()) {
        this.showTimedBanner(msg.title, msg.sub, msg.team, msg.duration, false);
      }
      return;
    }

    if (msg.type === 'emote') {
      this.audio?.playSfx('ui', { volume: 0.65, rate: 1.28 });
      this.ui?.showEmoteToast(msg.team, msg.text, false);
      return;
    }

    if (msg.type === 'return_lobby') {
      this.paused = false;
      this.ui?.hideDisconnectOverlay();
      this.ui?.setGuestReady(false);
      this.returnToTitle();
      return;
    }

    if (msg.type === 'rematch_request') {
      if (this.isOnlineHost()) {
        this.restartCurrentMatch();
      }
    }
  }

  public createNetSnapshot(): NetMatchSnapshot {
    const s = this.matchState;
    return {
      screen: s.screen,
      phase: s.phase,
      activeTeam: s.activeTeam,
      score: { blue: s.score.blue, red: s.score.red },
      formations: { blue: s.formations.blue, red: s.formations.red },
      turnTimeLeft: s.turnTimeLeft,
      turnCount: s.turnCount,
      lastScorer: s.lastScorer,
      winner: s.winner,
      athletes: s.athletes.map((a) => ({
        id: a.id,
        x: Math.round(a.x * 10) / 10,
        y: Math.round(a.y * 10) / 10,
        vx: Math.round(a.vx * 10) / 10,
        vy: Math.round(a.vy * 10) / 10,
        angle: Math.round(a.angle * 100) / 100,
        boostedTimer: Math.round(a.boostedTimer * 100) / 100,
        hitFlash: Math.round(a.hitFlash * 100) / 100,
      })),
      ball: {
        x: Math.round(s.ball.x * 10) / 10,
        y: Math.round(s.ball.y * 10) / 10,
        vx: Math.round(s.ball.vx * 10) / 10,
        vy: Math.round(s.ball.vy * 10) / 10,
        spinAngle: Math.round(s.ball.spinAngle * 100) / 100,
        lastTouchedBy: s.ball.lastTouchedBy,
      },
      bumpers: s.bumpers.map((b) => ({
        id: b.id,
        pulse: Math.round(b.pulse * 100) / 100,
      })),
      pickups: s.pickups
        .filter((p) => p.active)
        .map((p) => ({
          id: p.id,
          x: p.x,
          y: p.y,
          radius: p.radius,
          active: p.active,
          pulsePhase: Math.round(p.pulsePhase * 100) / 100,
        })),
    };
  }

  private broadcastHostState(extraEvents?: PhysicsEvent[]): void {
    if (!this.isOnlineHost() || !this.net?.isConnected()) return;
    const events =
      extraEvents && extraEvents.length > 0
        ? [...this.pendingNetEvents, ...extraEvents]
        : this.pendingNetEvents.length > 0
          ? [...this.pendingNetEvents]
          : undefined;
    this.pendingNetEvents = [];
    this.netSyncAccum = 0;
    this.net.send({
      type: 'state_sync',
      snapshot: this.createNetSnapshot(),
      events,
    });
  }

  private applyNetSnapshot(snapshot: NetMatchSnapshot, snapImmediately: boolean): void {
    const s = this.matchState;
    const prevPhase = s.phase;
    s.screen = snapshot.screen;
    s.phase = snapshot.phase;
    s.activeTeam = snapshot.activeTeam;
    s.score.blue = snapshot.score.blue;
    s.score.red = snapshot.score.red;
    s.formations = { blue: snapshot.formations.blue, red: snapshot.formations.red };
    s.turnTimeLeft = snapshot.turnTimeLeft;
    s.turnCount = snapshot.turnCount;
    s.lastScorer = snapshot.lastScorer;
    s.winner = snapshot.winner;

    if (prevPhase !== 'aim' && s.phase === 'aim') {
      this.lastTickSecond = 6;
    }

    for (const netA of snapshot.athletes) {
      const localA = s.athletes.find((a) => a.id === netA.id);
      if (!localA) continue;
      const dist = Math.hypot(netA.x - localA.x, netA.y - localA.y);
      if (snapImmediately || dist > 140 || s.phase === 'aim') {
        localA.x = netA.x;
        localA.y = netA.y;
      } else {
        // Gentle authoritative drift correction on top of 60fps local physics
        localA.x += (netA.x - localA.x) * 0.32;
        localA.y += (netA.y - localA.y) * 0.32;
      }
      localA.vx = netA.vx;
      localA.vy = netA.vy;
      localA.angle = netA.angle;
      localA.boostedTimer = netA.boostedTimer;
      localA.hitFlash = Math.max(localA.hitFlash, netA.hitFlash);
    }

    const ballDist = Math.hypot(snapshot.ball.x - s.ball.x, snapshot.ball.y - s.ball.y);
    if (snapImmediately || ballDist > 160 || s.phase === 'aim') {
      s.ball.x = snapshot.ball.x;
      s.ball.y = snapshot.ball.y;
      if (snapImmediately) this.ballTrail = [];
    } else {
      s.ball.x += (snapshot.ball.x - s.ball.x) * 0.35;
      s.ball.y += (snapshot.ball.y - s.ball.y) * 0.35;
    }
    s.ball.vx = snapshot.ball.vx;
    s.ball.vy = snapshot.ball.vy;
    s.ball.spinAngle = snapshot.ball.spinAngle;
    s.ball.lastTouchedBy = snapshot.ball.lastTouchedBy;

    for (const netB of snapshot.bumpers) {
      const localB = s.bumpers.find((b) => b.id === netB.id);
      if (localB) {
        localB.pulse = Math.max(localB.pulse, netB.pulse);
      }
    }

    s.pickups = snapshot.pickups.map((p) => ({ ...p }));
  }

  private stepGuestInterpolation(dt: number): void {
    const s = this.matchState;

    if (this.pendingGuestShot) {
      this.pendingGuestShotTimer -= dt;
      if (this.pendingGuestShotTimer <= 0) {
        this.pendingGuestShot = false;
      }
    }

    for (const p of s.pickups) {
      p.pulsePhase += dt * 3.5;
    }
    for (const b of s.bumpers) {
      if (b.pulse > 0) b.pulse = Math.max(0, b.pulse - dt * 4.2);
    }

    if (s.phase === 'aim') {
      s.turnTimeLeft = Math.max(0, s.turnTimeLeft - dt);
      const wholeSec = Math.ceil(s.turnTimeLeft);
      if (wholeSec <= 5 && wholeSec >= 1 && wholeSec < this.lastTickSecond) {
        this.lastTickSecond = wholeSec;
        this.audio?.playSfx('tick', { volume: 0.55 });
      }
      this.syncUi(this.draggingAthlete ?? this.hoveredAthlete);
      return;
    }

    if (s.phase === 'moving' || s.phase === 'goal_celebration') {
      // Run full 60fps local physics prediction on Guest so movement & bounces are butter-smooth
      // while Host snapshots gently correct any drift and remain authoritative for goals/turns.
      stepPhysics(s, s.phase === 'goal_celebration' ? dt * 0.45 : dt);
      const ballSpeed = Math.hypot(s.ball.vx, s.ball.vy);
      if (ballSpeed > 180) {
        this.ballTrail.push({ x: s.ball.x, y: s.ball.y, alpha: 0.55 });
        if (this.ballTrail.length > 14) this.ballTrail.shift();
      }
    }
  }

  public setPaused(p: boolean): void {
    this.paused = p;
  }

  public launchAthleteById(athleteId: string, vx: number, vy: number): boolean {
    if (this.matchState.screen !== 'playing' || this.matchState.phase !== 'aim') return false;
    const athlete = this.matchState.athletes.find((a) => a.id === athleteId);
    if (!athlete || athlete.team !== this.matchState.activeTeam) return false;

    this.clearBanner();
    const spd = Math.hypot(vx, vy);
    const maxS = athlete.profile.maxSpeed;
    const scale = spd > maxS ? maxS / spd : 1;
    athlete.vx = vx * scale;
    athlete.vy = vy * scale;
    athlete.angle = Math.atan2(athlete.vy, athlete.vx);

    this.matchState.phase = 'moving';
    this.matchState.settleElapsed = 0;
    this.draggingAthlete = null;
    this.activePointerId = null;
    this.aiPlannedShot = null;

    this.audio?.playSfx('kick', { volume: 0.65, rate: 0.92 + (spd / maxS) * 0.25 });
    this.spawnSparks(athlete.x, athlete.y, 10, TEAM_COLORS[athlete.team].light, 190);
    this.syncUi(null);
    if (this.isOnlineHost()) {
      this.broadcastHostState([
        {
          type: 'kick',
          x: athlete.x,
          y: athlete.y,
          intensity: Math.min(1, spd / maxS),
          team: athlete.team,
        },
      ]);
    }
    return true;
  }

  public forceGoal(scoringTeam: TeamId): void {
    if (this.matchState.screen !== 'playing') return;
    this.handleGoalScored(scoringTeam, scoringTeam === 'blue' ? PITCH.right : PITCH.left, PITCH.centerY);
  }

  private clearCallouts(): void {
    this.callouts = [];
  }

  private rebuildAthleteTexts(): void {
    // Athlete jersey numbers and role tags are drawn directly in Canvas 2D each frame
  }

  private shakeCamera(durationMs: number, intensity: number): void {
    this.shakeDuration = Math.max(durationMs / 1000, 0.05);
    this.shakeTimer = this.shakeDuration;
    this.shakeIntensity = Math.max(this.shakeIntensity, intensity);
  }

  private getWorldPoint(clientX: number, clientY: number): { x: number; y: number } {
    if (!this.canvas) return { x: WORLD.width * 0.5, y: WORLD.height * 0.5 };
    const rect = this.canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? this.canvasWidth / rect.width : this.dpr;
    const scaleY = rect.height > 0 ? this.canvasHeight / rect.height : this.dpr;
    const px = (clientX - rect.left) * scaleX - this.canvasWidth * 0.5;
    const py = (clientY - rect.top) * scaleY - this.canvasHeight * 0.5;
    const cos = Math.cos(-this.camRotation);
    const sin = Math.sin(-this.camRotation);
    const rx = (px * cos - py * sin) / this.camZoom;
    const ry = (px * sin + py * cos) / this.camZoom;
    return {
      x: this.camCenterX + rx,
      y: this.camCenterY + ry,
    };
  }

  private setupInput(): void {
    const canvas = this.canvas;
    if (!canvas) return;

    const onPointerDown = (ev: PointerEvent) => {
      this.audio?.unlockAndStart();
      if (this.matchState.screen !== 'playing' || this.matchState.phase !== 'aim') return;
      if (!this.canLocalControlTeam(this.matchState.activeTeam)) return;
      if (this.pendingGuestShot) return;
      if (this.activePointerId !== null) return;

      const worldPt = this.getWorldPoint(ev.clientX, ev.clientY);
      const hit = this.findActiveAthleteAt(worldPt.x, worldPt.y);
      if (hit) {
        this.clearBanner();
        this.draggingAthlete = hit;
        this.activePointerId = ev.pointerId;
        this.dragPointerX = worldPt.x;
        this.dragPointerY = worldPt.y;
        try {
          canvas.setPointerCapture(ev.pointerId);
        } catch {
          // ignore
        }
        this.syncUi(hit);
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      const worldPt = this.getWorldPoint(ev.clientX, ev.clientY);
      if (this.draggingAthlete && ev.pointerId === this.activePointerId) {
        this.dragPointerX = worldPt.x;
        this.dragPointerY = worldPt.y;
      } else if (
        this.matchState.screen === 'playing' &&
        this.matchState.phase === 'aim' &&
        this.canLocalControlTeam(this.matchState.activeTeam)
      ) {
        const hovered = this.findActiveAthleteAt(worldPt.x, worldPt.y);
        if (hovered !== this.hoveredAthlete) {
          this.hoveredAthlete = hovered;
          this.syncUi(hovered);
        }
      }
    };

    const finishDrag = (ev: PointerEvent) => {
      if (!this.draggingAthlete || ev.pointerId !== this.activePointerId) return;

      const athlete = this.draggingAthlete;
      const worldPt = this.getWorldPoint(ev.clientX, ev.clientY);
      const dx = athlete.x - worldPt.x;
      const dy = athlete.y - worldPt.y;
      const pullDist = Math.hypot(dx, dy);

      this.draggingAthlete = null;
      this.activePointerId = null;

      if (pullDist >= RULES.minPullDistance) {
        const clamped = Math.min(pullDist, RULES.maxPullDistance);
        const powerRatio = clamped / RULES.maxPullDistance;
        const speed = athlete.profile.maxSpeed * (0.18 + 0.82 * powerRatio);
        const vx = (dx / pullDist) * speed;
        const vy = (dy / pullDist) * speed;

        if (this.isOnlineGuest()) {
          if (athlete.team === 'red' && this.net?.isConnected()) {
            this.pendingGuestShot = true;
            this.pendingGuestShotTimer = 1.2;
            this.net.send({ type: 'shot', athleteId: athlete.id, vx, vy });
            // Client-side instant launch prediction so Guest feels zero input lag!
            athlete.vx = vx;
            athlete.vy = vy;
            this.matchState.phase = 'moving';
            this.audio?.playSfx('kick', { volume: 0.65, rate: 0.92 + powerRatio * 0.25 });
            this.spawnSparks(athlete.x, athlete.y, 10, TEAM_COLORS[athlete.team].light, 190);
          }
          this.syncUi(null);
        } else {
          this.launchAthleteById(athlete.id, vx, vy);
        }
      } else {
        this.syncUi(null);
      }
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);

    this.cleanupListeners.push(() => {
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
    });
  }

  private findActiveAthleteAt(wx: number, wy: number): AthleteBody | null {
    let best: AthleteBody | null = null;
    let bestDist = Infinity;
    const minTouchWorldR = Math.min(64, (28 * this.dpr) / this.camZoom);
    for (const a of this.matchState.athletes) {
      if (a.team !== this.matchState.activeTeam) continue;
      const d = Math.hypot(wx - a.x, wy - a.y);
      // Generous touch target radius (at least ~44-56 screen px diameter on phones)
      const hitRadius = Math.max(a.radius + 16, 44, minTouchWorldR);
      if (d <= hitRadius && d < bestDist) {
        bestDist = d;
        best = a;
      }
    }
    return best;
  }

  private updateCameraLayout(): void {
    const canvas = this.canvas;
    if (!canvas) return;
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 3);
    this.dpr = dpr;
    const cssW = Math.max(1, window.innerWidth);
    const cssH = Math.max(1, window.innerHeight);
    const vw = Math.max(1, Math.round(cssW * dpr));
    const vh = Math.max(1, Math.round(cssH * dpr));

    if (canvas.width !== vw || canvas.height !== vh) {
      canvas.width = vw;
      canvas.height = vh;
    }
    this.canvasWidth = vw;
    this.canvasHeight = vh;

    const portrait = cssH > cssW;
    this.isPortrait = portrait;
    // Flip camera 180 deg for online Red Guest in BOTH portrait (+90 deg) and landscape (180 deg)
    // so Red Guest always plays from the bottom (mobile) or left (desktop), just like Blue Host!
    const flipForGuest = this.matchState?.screen !== 'title' && this.isOnlineGuest();
    this.camRotation = portrait
      ? flipForGuest
        ? Math.PI / 2
        : -Math.PI / 2
      : flipForGuest
        ? Math.PI
        : 0;

    // Reserve clean top/bottom margins for the HTML scoreboard & bottom athlete card (in CSS px, scaled by DPR)
    let topSafeCss: number;
    let bottomSafeCss: number;
    let sideSafeCss: number;

    if (portrait) {
      topSafeCss = cssH < 680 ? 74 : 82;
      bottomSafeCss = cssH < 680 ? 36 : 42;
      sideSafeCss = 2;
    } else {
      topSafeCss = cssH < 450 ? 54 : 84;
      bottomSafeCss = cssH < 450 ? 40 : 58;
      sideSafeCss = cssW < 500 ? 8 : 20;
    }

    const topSafe = topSafeCss * dpr;
    const bottomSafe = bottomSafeCss * dpr;
    const sideSafe = sideSafeCss * dpr;

    const availW = Math.max(100, vw - sideSafe * 2);
    const availH = Math.max(100, vh - topSafe - bottomSafe);

    // In portrait, crop outer stadium border tightly around the playable pitch (640 wide) & goals (1272 tall)
    // so the pitch fills mobile screens much larger and clearer.
    const fitW = portrait ? 684 : WORLD.width;
    const fitH = portrait ? 1288 : WORLD.height;

    const zoomX = availW / fitW;
    const zoomY = availH / fitH;
    const zoom = Math.min(zoomX, zoomY);

    this.camZoom = zoom;
    // Offset camera so the pitch centers nicely between top HUD and bottom HUD
    const verticalBiasPx = (topSafe - bottomSafe) * 0.5;
    if (portrait) {
      const portraitDir = this.camRotation > 0 ? -1 : 1;
      this.camCenterX = WORLD.width * 0.5 + (portraitDir * verticalBiasPx) / zoom;
      this.camCenterY = WORLD.height * 0.5;
    } else {
      const landDir = this.camRotation === 0 ? 1 : -1;
      this.camCenterX = WORLD.width * 0.5;
      this.camCenterY = WORLD.height * 0.5 - (landDir * verticalBiasPx) / zoom;
    }
  }

  public update(_time: number, deltaMs: number): void {
    if (this.paused) return;
    const dt = Math.min(deltaMs / 1000, 0.05);
    this.stepSimulation(dt);
    this.renderFrame();
  }

  public stepSimulation(dt: number): void {
    this.elapsedTime += dt;

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) {
        this.clearBanner();
      }
    }

    // Always animate visual particles & callouts
    this.updateParticles(dt);

    if (this.matchState.screen !== 'playing') {
      // Gentle idle animation on title/victory screen
      for (const p of this.matchState.pickups) {
        p.pulsePhase += dt * 3.2;
      }
      return;
    }

    // Online Guest relies on Host for authoritative simulation and smoothly interpolates between snapshots
    if (this.isOnlineGuest()) {
      this.stepGuestInterpolation(dt);
      return;
    }

    if (this.hitStopTimer > 0) {
      this.hitStopTimer = Math.max(0, this.hitStopTimer - dt);
      return;
    }

    // Animate pickups
    for (const p of this.matchState.pickups) {
      p.pulsePhase += dt * 3.5;
    }

    if (this.matchState.phase === 'aim') {
      // 20-second turn countdown
      this.matchState.turnTimeLeft -= dt;

      // Countdown tick in last 5 seconds
      const wholeSec = Math.ceil(this.matchState.turnTimeLeft);
      if (wholeSec <= 5 && wholeSec >= 1 && wholeSec < this.lastTickSecond) {
        this.lastTickSecond = wholeSec;
        this.audio?.playSfx('tick', { volume: 0.55 });
      }

      if (this.matchState.turnTimeLeft <= 0) {
        this.matchState.turnTimeLeft = 0;
        this.draggingAthlete = null;
        this.activePointerId = null;
        this.aiPlannedShot = null;
        this.audio?.playSfx('whistle', { volume: 0.65, rate: 0.85 });
        this.switchTurn(true);
        return;
      }

      // Optional AI turn
      if (this.matchState.mode === 'ai' && this.matchState.activeTeam === 'red') {
        if (!this.aiPlannedShot) {
          this.aiPlannedShot = computeAIShot(this.matchState, 'red', this.matchState.aiDifficulty);
          this.aiThinkTimer = 0.72;
        } else {
          this.aiThinkTimer -= dt;
          if (this.aiThinkTimer <= 0) {
            const shot = this.aiPlannedShot;
            this.launchAthleteById(shot.athlete.id, shot.vx, shot.vy);
          }
        }
      }

      this.syncUi(this.draggingAthlete ?? this.hoveredAthlete);

      if (this.isOnlineHost()) {
        this.netSyncAccum += dt;
        if (this.netSyncAccum >= 0.25) {
          this.broadcastHostState();
        }
      }
    } else if (this.matchState.phase === 'moving') {
      this.matchState.settleElapsed += dt;

      const events = stepPhysics(this.matchState, dt);
      this.processPhysicsEvents(events);

      // Add ball trail when moving fast
      const ballSpeed = Math.hypot(this.matchState.ball.vx, this.matchState.ball.vy);
      if (ballSpeed > 180) {
        this.ballTrail.push({ x: this.matchState.ball.x, y: this.matchState.ball.y, alpha: 0.55 });
        if (this.ballTrail.length > 14) this.ballTrail.shift();
      }

      if (this.matchState.phase === 'moving') {
        const settled =
          areBodiesSettled(this.matchState) || this.matchState.settleElapsed >= RULES.maxSettleTime;
        if (settled) {
          stopAllBodies(this.matchState);
          this.ejectAthletesFromGoals();
          this.switchTurn(false);
          return;
        }
      }

      if (this.isOnlineHost()) {
        this.netSyncAccum += dt;
        if (this.netSyncAccum >= 0.08 || this.pendingNetEvents.length > 0) {
          this.broadcastHostState();
        }
      }
    } else if (this.matchState.phase === 'goal_celebration') {
      // Cinematic bullet-time slow-mo right after crossing the goal line!
      let simScale = 0.52;
      if (this.goalSlowMoTimer > 0) {
        this.goalSlowMoTimer = Math.max(0, this.goalSlowMoTimer - dt);
        simScale = 0.18;
      }
      stepPhysics(this.matchState, dt * simScale);
      this.matchState.celebrationTimer -= dt;
      if (this.matchState.celebrationTimer <= 0) {
        this.finishGoalCelebration();
        return;
      }
      if (this.isOnlineHost()) {
        this.netSyncAccum += dt;
        if (this.netSyncAccum >= 0.05) {
          this.broadcastHostState();
        }
      }
    }
  }

  private ejectAthletesFromGoals(): void {
    const ejected: AthleteBody[] = [];
    for (const a of this.matchState.athletes) {
      if (a.x - a.radius < PITCH.left) {
        a.x = PITCH.left + a.radius + 6;
        a.y = Math.max(PITCH.top + a.radius + 6, Math.min(PITCH.bottom - a.radius - 6, a.y));
        ejected.push(a);
      } else if (a.x + a.radius > PITCH.right) {
        a.x = PITCH.right - a.radius - 6;
        a.y = Math.max(PITCH.top + a.radius + 6, Math.min(PITCH.bottom - a.radius - 6, a.y));
        ejected.push(a);
      }
    }
    if (ejected.length === 0) return;

    // Separate ejected athletes cleanly from the ball and other athletes without pushing anyone back into the goal
    const ball = this.matchState.ball;
    for (let iter = 0; iter < 8; iter++) {
      for (const a of ejected) {
        // Push away from ball (never move the ball)
        const bdx = a.x - ball.x;
        const bdy = a.y - ball.y;
        const bMin = a.radius + ball.radius + 3;
        const bDistSq = bdx * bdx + bdy * bdy;
        if (bDistSq < bMin * bMin) {
          const dist = Math.sqrt(bDistSq) || 0.001;
          const nx = bDistSq > 1e-6 ? bdx / dist : a.x < PITCH.centerX ? 1 : -1;
          const ny = bDistSq > 1e-6 ? bdy / dist : 0;
          a.x = ball.x + nx * bMin;
          a.y = ball.y + ny * bMin;
        }

        // Push away from other athletes
        for (const other of this.matchState.athletes) {
          if (other === a) continue;
          const dx = a.x - other.x;
          const dy = a.y - other.y;
          const minD = a.radius + other.radius + 3;
          const distSq = dx * dx + dy * dy;
          if (distSq < minD * minD) {
            const dist = Math.sqrt(distSq) || 0.001;
            const nx = distSq > 1e-6 ? dx / dist : a.x < PITCH.centerX ? 1 : -1;
            const ny = distSq > 1e-6 ? dy / dist : 1;
            a.x = other.x + nx * minD;
            a.y = other.y + ny * minD;
          }
        }

        // Keep strictly inside playable pitch bounds
        a.x = Math.max(PITCH.left + a.radius + 4, Math.min(PITCH.right - a.radius - 4, a.x));
        a.y = Math.max(PITCH.top + a.radius + 4, Math.min(PITCH.bottom - a.radius - 4, a.y));
      }
    }
  }

  private processPhysicsEvents(events: PhysicsEvent[]): void {
    const nonGoalEvents: PhysicsEvent[] = [];
    for (const ev of events) {
      if (ev.type === 'goal' && ev.team) {
        if (this.isOnlineHost()) {
          this.pendingNetEvents.push(...nonGoalEvents, ev);
        }
        this.playPhysicsEventFx(nonGoalEvents);
        this.handleGoalScored(ev.team, ev.x, ev.y);
        return;
      }
      nonGoalEvents.push(ev);
    }

    if (nonGoalEvents.length > 0) {
      if (this.isOnlineHost()) {
        this.pendingNetEvents.push(...nonGoalEvents);
      }
      this.playPhysicsEventFx(nonGoalEvents);
    }
  }

  private playPhysicsEventFx(events: PhysicsEvent[]): void {
    for (const ev of events) {
      if (ev.type === 'goal') {
        this.audio?.playSfx('whistle', { volume: 0.7 });
        this.audio?.playSfx('goal', { volume: 0.95 });
        this.shakeCamera(220, 0.009);
        this.goalSlowMoTimer = 0.42;
        this.goalFlashTimer = 0.95;
        this.goalFlashSide = ev.x < PITCH.centerX ? 'left' : 'right';
        if (navigator.vibrate) navigator.vibrate([30, 40, 50]);
        this.spawnGoalConfetti(ev.x, ev.y);
      } else if (ev.type === 'heavy_hit') {
        this.audio?.playSfx('heavy_hit', { volume: 0.75 + ev.intensity * 0.25, jitter: 0.06 });
        this.spawnSparks(ev.x, ev.y, 18, 0xfbbf24, 340);
        this.spawnRing(ev.x, ev.y, 12, 68, 0xfbbf24, 0.28);
        this.shakeCamera(120, 0.006 * ev.intensity);
        if (!this.isOnlineGuest()) this.hitStopTimer = 0.032;
        if (navigator.vibrate) navigator.vibrate(20);
      } else if (ev.type === 'kick') {
        this.audio?.playSfx('kick', { volume: 0.45 + ev.intensity * 0.45, jitter: 0.08 });
        this.spawnSparks(ev.x, ev.y, 10, 0xffffff, 220);
      } else if (ev.type === 'athlete_hit') {
        this.audio?.playSfx('wall', { volume: 0.35 + ev.intensity * 0.4, rate: 0.9, jitter: 0.08 });
        this.spawnSparks(ev.x, ev.y, 8, 0xe2e8f0, 180);
      } else if (ev.type === 'bumper') {
        this.audio?.playSfx('bumper', { volume: 0.6 + ev.intensity * 0.35, jitter: 0.1 });
        this.spawnSparks(ev.x, ev.y, 14, 0xfacc15, 290);
        this.spawnRing(ev.x, ev.y, 20, 62, 0xfacc15, 0.25);
        this.shakeCamera(70, 0.003);
      } else if (ev.type === 'wall') {
        this.audio?.playSfx('wall', { volume: 0.3 + ev.intensity * 0.4, jitter: 0.08 });
        this.spawnSparks(ev.x, ev.y, 6, 0x94a3b8, 150);
      } else if (ev.type === 'post') {
        this.audio?.playSfx('post', { volume: 0.7 + ev.intensity * 0.3, jitter: 0.05 });
        this.spawnSparks(ev.x, ev.y, 14, 0xffffff, 260);
        this.spawnRing(ev.x, ev.y, 10, 44, 0xffffff, 0.22);
        this.shakeCamera(90, 0.004);
      } else if (ev.type === 'boost') {
        this.audio?.playSfx('boost', { volume: 0.85 });
        this.spawnSparks(ev.x, ev.y, 16, 0x22d3ee, 300);
        this.spawnRing(ev.x, ev.y, 14, 65, 0x22d3ee, 0.3);
        this.spawnCallout(ev.x, ev.y - 16, '+疾风加速!', '#67e8f9');
      }
    }
  }

  private handleGoalScored(scoringTeam: TeamId, gx: number, gy: number): void {
    if (this.matchState.phase === 'goal_celebration' || this.matchState.phase === 'gameover') return;

    this.matchState.score[scoringTeam] += 1;
    this.matchState.lastScorer = scoringTeam;
    this.matchState.phase = 'goal_celebration';
    this.matchState.celebrationTimer = RULES.goalCelebrationTime;

    this.audio?.playSfx('whistle', { volume: 0.7 });
    this.audio?.playSfx('goal', { volume: 0.95 });
    this.shakeCamera(220, 0.009);
    this.goalSlowMoTimer = 0.42;
    this.goalFlashTimer = 0.95;
    this.goalFlashSide = scoringTeam === 'blue' ? 'right' : 'left';
    if (navigator.vibrate) navigator.vibrate([30, 40, 50]);

    // Confetti burst across the pitch!
    this.spawnGoalConfetti(gx, gy);

    const teamName =
      scoringTeam === 'blue' ? '蓝队' : this.matchState.mode === 'ai' ? '电脑红队' : '红队';
    this.showTimedBanner('进球啦！', `${teamName}破门得分！`, scoringTeam, 1.85);
    this.syncUi(null);
    if (this.isOnlineHost()) {
      this.broadcastHostState();
    }
  }

  private finishGoalCelebration(): void {
    const s = this.matchState;
    if (s.score.blue >= RULES.winScore || s.score.red >= RULES.winScore) {
      s.winner = s.score.blue >= RULES.winScore ? 'blue' : 'red';
      s.phase = 'gameover';
      s.screen = 'gameover';
      this.clearBanner();
      this.syncUi(null);
      if (this.isOnlineHost()) {
        this.broadcastHostState();
      }
      return;
    }

    // Reset positions for next kickoff; team that conceded kicks off
    this.resetKickoffPositions(s);
    s.activeTeam = s.lastScorer === 'blue' ? 'red' : 'blue';
    s.phase = 'aim';
    s.turnTimeLeft = RULES.turnDuration;
    s.turnCount += 1;
    this.lastTickSecond = 6;
    this.aiPlannedShot = null;
    this.trySpawnPickup(s);
    this.audio?.playSfx('whistle', { volume: 0.65 });
    const kickTeam = s.activeTeam === 'blue' ? '蓝队' : s.mode === 'ai' ? '电脑红队' : '红队';
    this.showTimedBanner('重新开球', `${kickTeam}回合`, s.activeTeam, 0.9);
    this.syncUi(null);
    if (this.isOnlineHost()) {
      this.broadcastHostState();
    }
  }

  private switchTurn(timedOut: boolean): void {
    const s = this.matchState;
    s.activeTeam = s.activeTeam === 'blue' ? 'red' : 'blue';
    s.phase = 'aim';
    s.turnTimeLeft = RULES.turnDuration;
    s.turnCount += 1;
    this.lastTickSecond = 6;
    this.aiPlannedShot = null;

    // Occasionally spawn a speed-boost pickup every 2 turns
    if (s.turnCount % 2 === 0) {
      this.trySpawnPickup(s);
    }

    const nextName = s.activeTeam === 'blue' ? '蓝队' : s.mode === 'ai' ? '电脑红队' : '红队';
    if (timedOut) {
      this.showTimedBanner('超时换边！', `轮到${nextName}操作`, s.activeTeam, 1.0);
    }
    this.syncUi(null);
    if (this.isOnlineHost()) {
      this.broadcastHostState();
    }
  }

  // ---- Particles & FX ----

  private spawnSparks(x: number, y: number, count: number, color: number, maxSpeed: number): void {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = maxSpeed * (0.35 + Math.random() * 0.65);
      const maxLife = 0.22 + Math.random() * 0.2;
      this.sparks.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: maxLife,
        maxLife,
        size: 2.5 + Math.random() * 2.5,
        color,
      });
    }
  }

  private spawnRing(
    x: number,
    y: number,
    radius: number,
    maxRadius: number,
    color: number,
    maxLife: number
  ): void {
    this.rings.push({ x, y, radius, maxRadius, life: maxLife, maxLife, color });
  }

  private spawnGoalConfetti(gx: number, gy: number): void {
    const dirSign = gx < PITCH.centerX ? 1 : -1;
    // Burst from the scored goal mouth + celebratory shower across center
    for (let i = 0; i < 110; i++) {
      const fromGoal = i < 65;
      const x = fromGoal ? gx + dirSign * 12 : PITCH.left + Math.random() * PITCH.width;
      const y = fromGoal ? gy + (Math.random() - 0.5) * 140 : PITCH.top + Math.random() * PITCH.height;
      const angle = fromGoal
        ? (dirSign > 0 ? 0 : Math.PI) + (Math.random() - 0.5) * 1.4
        : Math.random() * Math.PI * 2;
      const spd = fromGoal ? 180 + Math.random() * 440 : 60 + Math.random() * 190;
      const maxLife = 1.4 + Math.random() * 1.1;
      this.confetti.push({
        x,
        y,
        vx: Math.cos(angle) * spd,
        vy: Math.sin(angle) * spd - 40,
        angle: Math.random() * Math.PI * 2,
        vAngle: (Math.random() - 0.5) * 12,
        w: 7 + Math.random() * 6,
        h: 4 + Math.random() * 4,
        color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
        life: maxLife,
        maxLife,
      });
    }
  }

  private spawnCallout(x: number, y: number, label: string, colorHex: string): void {
    const portraitDir = this.camRotation > 0 ? -1 : 1;
    const landDir = this.camRotation === 0 ? 1 : -1;
    const sx = this.isPortrait ? x + portraitDir * 16 : x;
    const sy = this.isPortrait ? y : y - landDir * 16;
    this.callouts.push({ x: sx, y: sy, label, colorHex, vy: -52, life: 0.9, maxLife: 0.9 });
  }

  private updateParticles(dt: number): void {
    if (this.goalFlashTimer > 0) {
      this.goalFlashTimer = Math.max(0, this.goalFlashTimer - dt);
      if (this.goalFlashTimer <= 0) this.goalFlashSide = null;
    }
    if (this.shakeTimer > 0) {
      this.shakeTimer = Math.max(0, this.shakeTimer - dt);
      if (this.shakeTimer <= 0) this.shakeIntensity = 0;
    }
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const p = this.sparks[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= Math.exp(-5.5 * dt);
      p.vy *= Math.exp(-5.5 * dt);
      p.life -= dt;
      if (p.life <= 0) this.sparks.splice(i, 1);
    }

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life -= dt;
      if (r.life <= 0) this.rings.splice(i, 1);
    }

    for (let i = this.confetti.length - 1; i >= 0; i--) {
      const c = this.confetti[i];
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.vx *= Math.exp(-1.5 * dt);
      c.vy = c.vy * Math.exp(-1.2 * dt) + 85 * dt;
      c.angle += c.vAngle * dt;
      c.life -= dt;
      if (c.life <= 0) this.confetti.splice(i, 1);
    }

    for (let i = this.ballTrail.length - 1; i >= 0; i--) {
      this.ballTrail[i].alpha -= dt * 2.4;
      if (this.ballTrail[i].alpha <= 0) this.ballTrail.splice(i, 1);
    }

    for (let i = this.callouts.length - 1; i >= 0; i--) {
      const c = this.callouts[i];
      c.life -= dt;
      if (this.isPortrait) {
        const portraitDir = this.camRotation > 0 ? -1 : 1;
        c.x += -portraitDir * c.vy * dt;
      } else {
        const landDir = this.camRotation === 0 ? 1 : -1;
        c.y += landDir * c.vy * dt;
      }
      if (c.life <= 0) {
        this.callouts.splice(i, 1);
      }
    }
  }

  // ---- Vector Rendering ----

  private drawStaticPitch(): void {
    const scale = 2;
    const offscreen = document.createElement('canvas');
    offscreen.width = WORLD.width * scale;
    offscreen.height = WORLD.height * scale;
    const octx = offscreen.getContext('2d');
    if (!octx) return;
    octx.scale(scale, scale);
    const g = new CanvasGraphics(octx);
    this.pitchCanvas = offscreen;

    // Stadium dark apron background
    g.fillStyle(0x0b1622, 1);
    g.fillRect(0, 0, WORLD.width, WORLD.height);

    // Outer stadium deck frame
    g.fillStyle(0x132638, 1);
    g.fillRoundedRect(22, 26, WORLD.width - 44, WORLD.height - 52, 26);
    g.lineStyle(2, 0x26445f, 0.9);
    g.strokeRoundedRect(22, 26, WORLD.width - 44, WORLD.height - 52, 26);

    // Mowed turf stripes
    const stripes = 12;
    const stripeW = PITCH.width / stripes;
    for (let i = 0; i < stripes; i++) {
      g.fillStyle(i % 2 === 0 ? 0x15803d : 0x166534, 1);
      g.fillRect(PITCH.left + i * stripeW, PITCH.top, stripeW + 0.5, PITCH.height);
    }

    // Subtle turf inner shadow border
    g.lineStyle(12, 0x052e16, 0.22);
    g.strokeRect(PITCH.left + 6, PITCH.top + 6, PITCH.width - 12, PITCH.height - 12);

    // Recessed Goal Boxes (left = Blue defends, right = Red defends)
    this.drawGoalBox(g, 'left', TEAM_COLORS.blue.primary);
    this.drawGoalBox(g, 'right', TEAM_COLORS.red.primary);

    // Crisp white pitch lines
    g.lineStyle(3, 0xffffff, 0.85);
    // Halfway line
    g.beginPath();
    g.moveTo(PITCH.centerX, PITCH.top);
    g.lineTo(PITCH.centerX, PITCH.bottom);
    g.strokePath();

    // Center circle & spot
    g.strokeCircle(PITCH.centerX, PITCH.centerY, 86);
    g.fillStyle(0xffffff, 0.9);
    g.fillCircle(PITCH.centerX, PITCH.centerY, 5);

    // Penalty boxes
    const penW = 165;
    const penH = 340;
    const goalAreaW = 68;
    const goalAreaH = 224;

    g.strokeRect(PITCH.left, PITCH.centerY - penH / 2, penW, penH);
    g.strokeRect(PITCH.left, PITCH.centerY - goalAreaH / 2, goalAreaW, goalAreaH);
    g.fillCircle(PITCH.left + 118, PITCH.centerY, 4);

    g.strokeRect(PITCH.right - penW, PITCH.centerY - penH / 2, penW, penH);
    g.strokeRect(PITCH.right - goalAreaW, PITCH.centerY - goalAreaH / 2, goalAreaW, goalAreaH);
    g.fillCircle(PITCH.right - 118, PITCH.centerY, 4);

    // Penalty arcs
    g.beginPath();
    g.arc(PITCH.left + 118, PITCH.centerY, 68, -0.68, 0.68, false);
    g.strokePath();
    g.beginPath();
    g.arc(PITCH.right - 118, PITCH.centerY, 68, Math.PI - 0.68, Math.PI + 0.68, false);
    g.strokePath();

    // Solid perimeter walls with 45-degree corner bevels
    const b = PITCH.cornerBevel;
    // Mask outside corners cleanly with stadium deck color
    g.fillStyle(0x132638, 1);
    g.fillTriangle(PITCH.left - 2, PITCH.top - 2, PITCH.left + b, PITCH.top - 2, PITCH.left - 2, PITCH.top + b);
    g.fillTriangle(PITCH.right + 2, PITCH.top - 2, PITCH.right - b, PITCH.top - 2, PITCH.right + 2, PITCH.top + b);
    g.fillTriangle(PITCH.left - 2, PITCH.bottom + 2, PITCH.left + b, PITCH.bottom + 2, PITCH.left - 2, PITCH.bottom - b);
    g.fillTriangle(PITCH.right + 2, PITCH.bottom + 2, PITCH.right - b, PITCH.bottom + 2, PITCH.right + 2, PITCH.bottom - b);

    // Thick metallic boundary rail (leaving goal mouths open)
    g.lineStyle(8, 0xe2e8f0, 0.95);
    // Top rail + top bevels
    g.beginPath();
    g.moveTo(PITCH.left, PITCH.goalTop);
    g.lineTo(PITCH.left, PITCH.top + b);
    g.lineTo(PITCH.left + b, PITCH.top);
    g.lineTo(PITCH.right - b, PITCH.top);
    g.lineTo(PITCH.right, PITCH.top + b);
    g.lineTo(PITCH.right, PITCH.goalTop);
    g.strokePath();

    // Bottom rail + bottom bevels
    g.beginPath();
    g.moveTo(PITCH.left, PITCH.goalBottom);
    g.lineTo(PITCH.left, PITCH.bottom - b);
    g.lineTo(PITCH.left + b, PITCH.bottom);
    g.lineTo(PITCH.right - b, PITCH.bottom);
    g.lineTo(PITCH.right, PITCH.bottom - b);
    g.lineTo(PITCH.right, PITCH.goalBottom);
    g.strokePath();

    // Team-tinted LED inner trim on left/right rails
    g.lineStyle(3, TEAM_COLORS.blue.light, 0.7);
    g.beginPath();
    g.moveTo(PITCH.left + b, PITCH.top);
    g.lineTo(PITCH.centerX, PITCH.top);
    g.moveTo(PITCH.left + b, PITCH.bottom);
    g.lineTo(PITCH.centerX, PITCH.bottom);
    g.strokePath();

    g.lineStyle(3, TEAM_COLORS.red.light, 0.7);
    g.beginPath();
    g.moveTo(PITCH.centerX, PITCH.top);
    g.lineTo(PITCH.right - b, PITCH.top);
    g.moveTo(PITCH.centerX, PITCH.bottom);
    g.lineTo(PITCH.right - b, PITCH.bottom);
    g.strokePath();

    // Solid circular goalposts
    const posts = [
      { x: PITCH.left, y: PITCH.goalTop, color: TEAM_COLORS.blue.light },
      { x: PITCH.left, y: PITCH.goalBottom, color: TEAM_COLORS.blue.light },
      { x: PITCH.right, y: PITCH.goalTop, color: TEAM_COLORS.red.light },
      { x: PITCH.right, y: PITCH.goalBottom, color: TEAM_COLORS.red.light },
    ];
    for (const post of posts) {
      g.fillStyle(0xffffff, 1);
      g.fillCircle(post.x, post.y, PITCH.postRadius);
      g.lineStyle(3, post.color, 1);
      g.strokeCircle(post.x, post.y, PITCH.postRadius);
    }
  }

  private drawGoalBox(g: CanvasGraphics, side: 'left' | 'right', accent: number): void {
    const x = side === 'left' ? PITCH.left - PITCH.goalDepth : PITCH.right;
    const y = PITCH.goalTop;
    const w = PITCH.goalDepth;
    const h = PITCH.goalHeight;

    g.fillStyle(0x0b1f16, 0.92);
    g.fillRect(x, y, w, h);

    // Subtle team tint inside goal
    g.fillStyle(accent, 0.16);
    g.fillRect(x, y, w, h);

    // Crisp net mesh
    g.lineStyle(1.2, 0xffffff, 0.24);
    for (let nx = x + 12; nx < x + w; nx += 14) {
      g.beginPath();
      g.moveTo(nx, y);
      g.lineTo(nx, y + h);
      g.strokePath();
    }
    for (let ny = y + 14; ny < y + h; ny += 16) {
      g.beginPath();
      g.moveTo(x, ny);
      g.lineTo(x + w, ny);
      g.strokePath();
    }

    // Outer goal frame
    g.lineStyle(5, 0xf8fafc, 0.95);
    g.beginPath();
    if (side === 'left') {
      g.moveTo(PITCH.left, y);
      g.lineTo(x, y);
      g.lineTo(x, y + h);
      g.lineTo(PITCH.left, y + h);
    } else {
      g.moveTo(PITCH.right, y);
      g.lineTo(x + w, y);
      g.lineTo(x + w, y + h);
      g.lineTo(PITCH.right, y + h);
    }
    g.strokePath();

    // Dashed goal line
    g.lineStyle(3, 0xffffff, 0.75);
    const lx = side === 'left' ? PITCH.left : PITCH.right;
    g.beginPath();
    g.moveTo(lx, y);
    g.lineTo(lx, y + h);
    g.strokePath();
  }

  private renderFrame(): void {
    const ctx = this.ctx;
    const dg = this.gfx;
    if (!ctx || !dg) return;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#0b1622';
    ctx.fillRect(0, 0, this.canvasWidth, this.canvasHeight);

    let shakeX = 0;
    let shakeY = 0;
    if (this.shakeTimer > 0 && this.shakeDuration > 0) {
      const mag = this.shakeIntensity * Math.min(this.canvasWidth, this.canvasHeight) * (this.shakeTimer / this.shakeDuration);
      shakeX = (Math.random() * 2 - 1) * mag;
      shakeY = (Math.random() * 2 - 1) * mag;
    }

    ctx.translate(this.canvasWidth * 0.5 + shakeX, this.canvasHeight * 0.5 + shakeY);
    ctx.rotate(this.camRotation);
    ctx.scale(this.camZoom, this.camZoom);
    ctx.translate(-this.camCenterX, -this.camCenterY);

    if (this.pitchCanvas) {
      ctx.drawImage(this.pitchCanvas, 0, 0, WORLD.width, WORLD.height);
    }

    // Glowing goal-frame highlight pulse on goal!
    if (this.goalFlashTimer > 0 && this.goalFlashSide) {
      const pulse = Math.min(1, this.goalFlashTimer / 0.95);
      const gx = this.goalFlashSide === 'left' ? PITCH.left - PITCH.goalDepth : PITCH.right;
      const flashColor = this.goalFlashSide === 'left' ? TEAM_COLORS.red.light : TEAM_COLORS.blue.light;
      dg.fillStyle(flashColor, 0.28 * pulse);
      dg.fillRect(gx, PITCH.goalTop, PITCH.goalDepth, PITCH.goalHeight);
      dg.lineStyle(6 + pulse * 4, 0xfef08a, 0.85 * pulse);
      dg.strokeRect(gx, PITCH.goalTop, PITCH.goalDepth, PITCH.goalHeight);
    }

    // 1. Bumpers
    for (const b of this.matchState.bumpers) {
      const scale = 1 + b.pulse * 0.22;
      const r = b.radius * scale;

      // Shadow
      dg.fillStyle(0x000000, 0.35);
      dg.fillCircle(b.x + 3, b.y + 4, r + 2);

      // Outer glowing ring
      dg.fillStyle(0xf59e0b, 0.28 + b.pulse * 0.45);
      dg.fillCircle(b.x, b.y, r + 6 + b.pulse * 6);

      // Metallic rim
      dg.fillStyle(0x1e293b, 1);
      dg.fillCircle(b.x, b.y, r);
      dg.lineStyle(4, b.pulse > 0.1 ? 0xfef08a : 0xfacc15, 1);
      dg.strokeCircle(b.x, b.y, r - 2);

      // Inner core
      dg.fillStyle(b.pulse > 0.1 ? 0xffffff : 0xf59e0b, 1);
      dg.fillCircle(b.x, b.y, r * 0.48);
      dg.fillStyle(0x0f172a, 0.85);
      dg.fillCircle(b.x, b.y, r * 0.22);
    }

    // 2. Speed-Boost Pickups
    for (const p of this.matchState.pickups) {
      if (!p.active) continue;
      const pulse = 1 + Math.sin(p.pulsePhase) * 0.12;
      const r = p.radius * pulse;

      // Glow aura
      dg.fillStyle(0x22d3ee, 0.24);
      dg.fillCircle(p.x, p.y, r + 8);

      // Disc
      dg.fillStyle(0x083344, 0.92);
      dg.fillCircle(p.x, p.y, r);
      dg.lineStyle(2.5, 0x67e8f9, 1);
      dg.strokeCircle(p.x, p.y, r);

      // Double chevron icon (>>)
      dg.lineStyle(3, 0xfef08a, 1);
      for (const ox of [-4, 3]) {
        dg.beginPath();
        dg.moveTo(p.x + ox - 3, p.y - 6);
        dg.lineTo(p.x + ox + 3, p.y);
        dg.lineTo(p.x + ox - 3, p.y + 6);
        dg.strokePath();
      }
    }

    // 3. Ball speed trail
    for (const pt of this.ballTrail) {
      dg.fillStyle(0xffffff, pt.alpha * 0.45);
      dg.fillCircle(pt.x, pt.y, this.matchState.ball.radius * 0.72 * pt.alpha);
    }

    // 4. Athletes
    const isAimPhase = this.matchState.screen === 'playing' && this.matchState.phase === 'aim';
    const breath = 0.5 + 0.5 * Math.sin(this.elapsedTime * 5.2);

    for (const a of this.matchState.athletes) {
      const tc = TEAM_COLORS[a.team];
      const isTurnActive =
        isAimPhase &&
        a.team === this.matchState.activeTeam &&
        this.canLocalControlTeam(a.team);

      // Breathing selection ring on active team's athletes
      if (isTurnActive) {
        const ringAlpha = this.draggingAthlete === a ? 0.95 : 0.35 + breath * 0.4;
        const ringR = a.radius + 5 + breath * 3.5;
        dg.lineStyle(2.5, tc.glow, ringAlpha);
        dg.strokeCircle(a.x, a.y, ringR);
      }

      // Speed boost aura
      if (a.boostedTimer > 0) {
        dg.lineStyle(4, 0x22d3ee, Math.min(1, a.boostedTimer * 1.4));
        dg.strokeCircle(a.x, a.y, a.radius + 7);
      }

      // Ground shadow
      dg.fillStyle(0x000000, 0.34);
      dg.fillCircle(a.x + 3, a.y + 5, a.radius);

      // Outer team rim
      dg.fillStyle(a.hitFlash > 0 ? 0xffffff : tc.dark, 1);
      dg.fillCircle(a.x, a.y, a.radius);

      // Primary body disc
      dg.fillStyle(a.hitFlash > 0 ? 0xfef08a : tc.primary, 1);
      dg.fillCircle(a.x, a.y, a.radius - 3.5);

      // Top glossy highlight crescent
      dg.fillStyle(tc.light, 0.42);
      dg.fillCircle(a.x - a.radius * 0.16, a.y - a.radius * 0.2, a.radius * 0.52);

      // Crisp border
      dg.lineStyle(2.5, 0xffffff, 0.9);
      dg.strokeCircle(a.x, a.y, a.radius - 1);

      // Role-specific vector insignia
      this.drawRoleInsignia(dg, a);

      // Draw crisp athlete jersey number and role tag directly in Canvas 2D
      const textRot = -this.camRotation;
      const portraitDir = this.camRotation > 0 ? -1 : 1;
      const landDir = this.camRotation === 0 ? 1 : -1;
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';

      // Jersey number
      ctx.save();
      ctx.translate(
        this.isPortrait ? a.x - portraitDir : a.x,
        this.isPortrait ? a.y : a.y + landDir
      );
      ctx.rotate(textRot);
      ctx.font = `700 ${Math.round(a.radius * 0.68)}px "ChakraPetch", monospace`;
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#0b1622';
      ctx.fillStyle = '#ffffff';
      ctx.strokeText(String(a.profile.number), 0, 0);
      ctx.fillText(String(a.profile.number), 0, 0);
      ctx.restore();

      // Role short label
      const roleLabel = ROLE_SHORT_LABELS[a.role] ?? '';
      if (roleLabel) {
        ctx.save();
        ctx.translate(
          this.isPortrait ? a.x - portraitDir * (a.radius + 11) : a.x,
          this.isPortrait ? a.y : a.y + landDir * (a.radius + 11)
        );
        ctx.rotate(textRot);
        ctx.globalAlpha = isAimPhase ? 0.92 : 0.45;
        ctx.font = '700 11px "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#09131d';
        ctx.fillStyle = a.team === 'blue' ? '#bae6fd' : '#fecdd3';
        ctx.strokeText(roleLabel, 0, 0);
        ctx.fillText(roleLabel, 0, 0);
        ctx.restore();
      }
      ctx.restore();
    }

    // 5. Soccer Ball
    this.drawSoccerBall(dg);

    // 6. Slingshot Aim Guide
    this.renderAimGuide();

    // 7. Sparks, Shockwaves & Confetti
    this.renderFx();

    // 8. Floating Callouts
    if (this.callouts.length > 0) {
      const textRot = -this.camRotation;
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.font = '700 18px "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#09131d';
      for (const c of this.callouts) {
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(textRot);
        ctx.globalAlpha = Math.max(0, c.life / c.maxLife);
        ctx.fillStyle = c.colorHex;
        ctx.strokeText(c.label, 0, 0);
        ctx.fillText(c.label, 0, 0);
        ctx.restore();
      }
      ctx.restore();
    }

    ctx.restore();
  }

  private drawRoleInsignia(g: CanvasGraphics, a: AthleteBody): void {
    const r = a.radius;
    if (a.role === 'tank') {
      // Heavy armored hexagonal/rivet ring
      g.lineStyle(3, 0xfbbf24, 0.9);
      g.strokeCircle(a.x, a.y, r - 6);
      g.fillStyle(0xfef08a, 0.95);
      for (let i = 0; i < 6; i++) {
        const ang = (i * Math.PI) / 3;
        g.fillCircle(a.x + Math.cos(ang) * (r - 6), a.y + Math.sin(ang) * (r - 6), 2.3);
      }
    } else if (a.role === 'striker') {
      // Speed chevron fins on sides
      g.lineStyle(2.5, 0xfef08a, 0.95);
      g.strokeCircle(a.x, a.y, r - 4.5);
    } else if (a.role === 'defender') {
      // High-bounce spring double-ring
      g.lineStyle(2.5, 0x4ade80, 0.95);
      g.strokeCircle(a.x, a.y, r - 5);
      g.lineStyle(1.5, 0xbbf7d0, 0.8);
      g.strokeCircle(a.x, a.y, r - 9);
    } else if (a.role === 'shooter') {
      // Crosshair ticks at N/S/E/W
      g.lineStyle(2, 0xfde047, 0.95);
      for (let i = 0; i < 4; i++) {
        const ang = (i * Math.PI) / 2;
        g.beginPath();
        g.moveTo(a.x + Math.cos(ang) * (r - 8), a.y + Math.sin(ang) * (r - 8));
        g.lineTo(a.x + Math.cos(ang) * (r - 1), a.y + Math.sin(ang) * (r - 1));
        g.strokePath();
      }
    } else {
      // Midfielder subtle inner captain ring
      g.lineStyle(1.8, 0xffffff, 0.55);
      g.strokeCircle(a.x, a.y, r - 6.5);
    }
  }

  private drawSoccerBall(g: CanvasGraphics): void {
    const ball = this.matchState.ball;
    // Shadow
    g.fillStyle(0x000000, 0.36);
    g.fillCircle(ball.x + 3, ball.y + 4, ball.radius);

    // White leather sphere
    g.fillStyle(0xf8fafc, 1);
    g.fillCircle(ball.x, ball.y, ball.radius);

    // Rotating dark pentagon spots
    g.fillStyle(0x0f172a, 0.92);
    g.fillCircle(ball.x, ball.y, ball.radius * 0.34);
    for (let i = 0; i < 5; i++) {
      const ang = ball.spinAngle + (i * Math.PI * 2) / 5;
      const px = ball.x + Math.cos(ang) * ball.radius * 0.74;
      const py = ball.y + Math.sin(ang) * ball.radius * 0.74;
      g.fillCircle(px, py, ball.radius * 0.24);
    }

    // Crisp outline
    g.lineStyle(2, 0x0f172a, 0.85);
    g.strokeCircle(ball.x, ball.y, ball.radius);
  }

  private renderAimGuide(): void {
    const ag = this.gfx;
    if (!ag) return;

    if (!this.draggingAthlete || this.matchState.phase !== 'aim') return;

    const a = this.draggingAthlete;
    const dx = a.x - this.dragPointerX;
    const dy = a.y - this.dragPointerY;
    const pullDist = Math.hypot(dx, dy);

    if (pullDist < RULES.minPullDistance) {
      // Cancel zone indicator
      ag.lineStyle(2, 0x94a3b8, 0.65);
      ag.strokeCircle(a.x, a.y, a.radius + 10);
      return;
    }

    const clamped = Math.min(pullDist, RULES.maxPullDistance);
    const powerRatio = clamped / RULES.maxPullDistance;
    const dirX = dx / pullDist;
    const dirY = dy / pullDist;

    // Color shifts green -> amber -> red with charge power
    const chargeColor =
      powerRatio < 0.5 ? 0x4ade80 : powerRatio < 0.82 ? 0xfacc15 : 0xf87171;

    // 1. Pull-back elastic band behind athlete
    const handleX = a.x - dirX * clamped;
    const handleY = a.y - dirY * clamped;
    ag.lineStyle(5, chargeColor, 0.75);
    ag.beginPath();
    ag.moveTo(a.x, a.y);
    ag.lineTo(handleX, handleY);
    ag.strokePath();

    // Pull handle knot
    ag.fillStyle(chargeColor, 0.95);
    ag.fillCircle(handleX, handleY, 8);
    ag.lineStyle(2, 0xffffff, 0.9);
    ag.strokeCircle(handleX, handleY, 8);

    // 2. Charging power ring around athlete
    const ringR = a.radius + 10;
    ag.lineStyle(5, 0x0f172a, 0.55);
    ag.strokeCircle(a.x, a.y, ringR);
    ag.lineStyle(5, chargeColor, 0.95);
    ag.beginPath();
    ag.arc(a.x, a.y, ringR, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * powerRatio, false);
    ag.strokePath();

    // 3. Predicted aiming trajectory with bounce
    const preview = predictAimTrajectory(this.matchState, a, dirX, dirY, powerRatio);
    const pts = preview.points;

    // Draw dotted trajectory line along segments
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const segLen = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      const step = 16;
      const steps = Math.max(1, Math.floor(segLen / step));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const px = p0.x + (p1.x - p0.x) * t;
        const py = p0.y + (p1.y - p0.y) * t;
        const fade = Math.max(0.25, 1 - (i * 0.35 + t * 0.45));
        ag.fillStyle(i === 0 ? 0xffffff : chargeColor, fade);
        ag.fillCircle(px, py, i === 0 ? 3.5 : 2.8);
      }
    }

    // 4. Target highlight ring if lined up with ball or another athlete
    if (preview.hitTarget) {
      const ht = preview.hitTarget;
      ag.lineStyle(3, ht.isBall ? 0xfacc15 : 0xf87171, 0.95);
      ag.strokeCircle(ht.x, ht.y, ht.radius + 6);
    }
  }

  private renderFx(): void {
    const fg = this.gfx;
    if (!fg) return;

    // Shockwave rings
    for (const r of this.rings) {
      const progress = 1 - r.life / r.maxLife;
      const curR = r.radius + (r.maxRadius - r.radius) * progress;
      const alpha = Math.max(0, (1 - progress) * 0.85);
      fg.lineStyle(4 * (1 - progress) + 1, r.color, alpha);
      fg.strokeCircle(r.x, r.y, curR);
    }

    // Impact sparks
    for (const p of this.sparks) {
      const alpha = Math.max(0, p.life / p.maxLife);
      fg.fillStyle(p.color, alpha);
      fg.fillCircle(p.x, p.y, p.size * alpha + 0.8);
      // Short velocity streak
      fg.lineStyle(2, p.color, alpha * 0.7);
      fg.beginPath();
      fg.moveTo(p.x, p.y);
      fg.lineTo(p.x - p.vx * 0.025, p.y - p.vy * 0.025);
      fg.strokePath();
    }

    // Confetti pieces
    for (const c of this.confetti) {
      const alpha = Math.min(1, (c.life / c.maxLife) * 1.4);
      const cos = Math.cos(c.angle);
      const sin = Math.sin(c.angle);
      const hw = c.w * 0.5;
      const hh = c.h * 0.5 * (0.4 + 0.6 * Math.abs(Math.sin(c.angle * 1.7)));
      fg.fillStyle(c.color, alpha);
      fg.beginPath();
      fg.moveTo(c.x + (-hw * cos - -hh * sin), c.y + (-hw * sin + -hh * cos));
      fg.lineTo(c.x + (hw * cos - -hh * sin), c.y + (hw * sin + -hh * cos));
      fg.lineTo(c.x + (hw * cos - hh * sin), c.y + (hw * sin + hh * cos));
      fg.lineTo(c.x + (-hw * cos - hh * sin), c.y + (-hw * sin + hh * cos));
      fg.closePath();
      fg.fillPath();
    }
  }
}
