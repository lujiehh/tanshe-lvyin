import Phaser from 'phaser';
import { AudioController } from './audio';
import { RoomNetworkManager, sanitizeRoomCode } from './network';
import { PitchScene } from './scene';
import { GameHandle, GameMode, TeamFormations, TeamId } from './types';
import { UIManager } from './ui';

function boot(): void {
  const audio = new AudioController();
  const scene = new PitchScene();

  let ui!: UIManager;

  const net = new RoomNetworkManager({
    onLobbyChange: (onlineState) => {
      ui.setOnlineState(onlineState);
      if (scene.matchState) {
        ui.syncState(scene.matchState, null, onlineState);
      }
    },
    onMessage: (msg) => {
      scene.handleNetworkMessage(msg);
    },
    onPeerConnected: (role) => {
      audio.playSfx('ui', { volume: 0.75, rate: 1.15 });
      net.send({
        type: 'hello',
        role,
        formations: scene.getSelectedFormations(),
      });
    },
    onPeerDisconnected: (reason) => {
      scene.handlePeerDisconnected(reason);
    },
  });

  ui = new UIManager({
    onStart: (mode: GameMode, formations: TeamFormations) => {
      if (mode === 'online') {
        if (net.getRole() !== 'host' || !net.isConnected()) return;
      }
      scene.startNewMatch(mode, formations);
    },
    onFormationsChange: (formations: TeamFormations, changedTeam: TeamId) => {
      scene.setFormations(formations);
      if (net.isConnected()) {
        net.send({
          type: 'formation',
          team: changedTeam,
          formation: formations[changedTeam],
        });
      }
    },
    onReturnToTitle: () => {
      if (scene.matchState?.mode === 'online' && net.isConnected()) {
        net.send({ type: 'return_lobby' });
      }
      scene.returnToTitle();
    },
    onRestart: () => {
      if (scene.matchState?.mode === 'online') {
        if (net.getRole() === 'host' && net.isConnected()) {
          scene.restartCurrentMatch();
        } else if (net.getRole() === 'guest' && net.isConnected()) {
          net.send({ type: 'rematch_request' });
          scene.showLocalNotice('已发送请求', '等待蓝队房主重新开球...', 'red', 1.6);
        }
        return;
      }
      scene.restartCurrentMatch();
    },
    onToggleMute: () => audio.toggleMute(),
    onUiClick: () => {
      audio.unlockAndStart();
      audio.playSfx('ui', { volume: 0.65 });
    },
    onCreateRoom: () => {
      net.createRoom();
    },
    onJoinRoom: (roomCode: string) => {
      net.joinRoom(roomCode);
    },
    onLeaveRoom: () => {
      net.leaveRoom();
      if (scene.matchState?.screen !== 'title') {
        scene.returnToTitle();
      }
    },
    onReconnect: () => {
      scene.setPaused(false);
      scene.returnToTitle();
      ui.selectMode('online');
      net.reconnect();
    },
    onBackToLocal: () => {
      net.leaveRoom();
      scene.setPaused(false);
      scene.returnToTitle();
    },
    onCreateManualOffer: () => net.createManualOffer(),
    onAcceptManualOffer: (code: string) => net.acceptManualOffer(code),
    onAcceptManualAnswer: (code: string) => net.acceptManualAnswer(code),
  });

  ui.setMutedVisual(audio.isMuted());
  scene.setServices(audio, ui, net);

  // Check URL query parameter for room invite link (?room=XXXXXX)
  try {
    const params = new URLSearchParams(window.location.search);
    const inviteRoom = params.get('room');
    if (inviteRoom) {
      const cleaned = sanitizeRoomCode(inviteRoom);
      if (cleaned.length >= 4) {
        ui.prefillRoomCodeFromUrl(cleaned);
      }
    }
  } catch {
    // ignore URL parse issues
  }

  const getDpr = (): number => Math.min(Math.max(window.devicePixelRatio || 1, 1), 3);
  const initialDpr = getDpr();

  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent: 'game-container',
    backgroundColor: '#0b1622',
    antialias: true,
    roundPixels: false,
    scale: {
      mode: Phaser.Scale.NONE,
      width: Math.max(1, Math.round(window.innerWidth * initialDpr)),
      height: Math.max(1, Math.round(window.innerHeight * initialDpr)),
      zoom: 1 / initialDpr,
    },
    scene: [scene],
  });

  const syncHiDpiScale = (): void => {
    const dpr = getDpr();
    const w = Math.max(1, Math.round(window.innerWidth * dpr));
    const h = Math.max(1, Math.round(window.innerHeight * dpr));
    game.scale.setZoom(1 / dpr);
    game.scale.resize(w, h);
  };

  window.addEventListener('resize', syncHiDpiScale);
  window.addEventListener('orientationchange', () => {
    window.setTimeout(syncHiDpiScale, 80);
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncHiDpiScale);
  }

  // Unlock audio on first keyboard interaction as well
  window.addEventListener(
    'keydown',
    () => {
      audio.unlockAndStart();
    },
    { once: true }
  );

  // Expose deterministic window.game handle for automated inspection & playtesting
  const handle: GameHandle = {
    get state() {
      const ms = scene.matchState;
      const firstBlue = ms?.athletes?.find((a) => a.team === ms.activeTeam) ?? null;
      return {
        screen: ms?.screen ?? 'title',
        mode: ms?.mode ?? 'pvp',
        formations: ms?.formations
          ? { ...ms.formations }
          : ({ blue: 'balanced', red: 'balanced' } as TeamFormations),
        phase: ms?.phase ?? 'aim',
        activeTeam: ms?.activeTeam ?? 'blue',
        score: (ms?.score?.blue ?? 0) + (ms?.score?.red ?? 0),
        blueScore: ms?.score?.blue ?? 0,
        redScore: ms?.score?.red ?? 0,
        turnTimeLeft: ms?.turnTimeLeft ?? 20,
        turnCount: ms?.turnCount ?? 1,
        lives: 3,
        player: firstBlue
          ? { x: firstBlue.x, y: firstBlue.y, vx: firstBlue.vx, vy: firstBlue.vy }
          : null,
        ball: ms?.ball
          ? { x: ms.ball.x, y: ms.ball.y, vx: ms.ball.vx, vy: ms.ball.vy }
          : { x: 680, y: 410, vx: 0, vy: 0 },
        winner: ms?.winner ?? null,
        online: net.getState(),
      };
    },
    sim(seconds: number) {
      const steps = Math.max(1, Math.round(seconds * 60));
      const dt = seconds / steps;
      for (let i = 0; i < steps; i++) {
        scene.stepSimulation(dt);
      }
    },
    pause() {
      scene.setPaused(true);
    },
    resume() {
      scene.setPaused(false);
    },
    startMatch(mode: GameMode = 'pvp', formations?: Partial<TeamFormations>) {
      if (formations) {
        ui.setFormations(formations);
      }
      scene.startNewMatch(mode, formations);
    },
    setFormations(formations: Partial<TeamFormations>) {
      ui.setFormations(formations);
      scene.setFormations(formations);
    },
    launchAthlete(athleteId: string, vx: number, vy: number) {
      return scene.launchAthleteById(athleteId, vx, vy);
    },
    triggerGoal(scoringTeam: TeamId) {
      scene.forceGoal(scoringTeam);
    },
  };

  window.game = handle;

  // Handle WebGL context loss gracefully
  game.events.once('ready', () => {
    const canvas = game.canvas;
    if (canvas) {
      canvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        scene.setPaused(true);
      });
      canvas.addEventListener('webglcontextrestored', () => {
        scene.setPaused(false);
      });
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
