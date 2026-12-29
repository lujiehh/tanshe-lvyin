export type TeamId = 'blue' | 'red';

export type AthleteRoleId = 'tank' | 'striker' | 'midfielder' | 'defender' | 'shooter';

export type FormationId = 'balanced' | 'diamond' | 'attack' | 'defense';

export interface TeamFormations {
  blue: FormationId;
  red: FormationId;
}

export type GameMode = 'pvp' | 'ai' | 'online';

export type AIDifficulty = 'easy' | 'normal' | 'hard';

export type NetworkRole = 'none' | 'host' | 'guest';

export type ConnectionStatus =
  | 'idle'
  | 'matching'
  | 'creating'
  | 'waiting'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'error';

export interface OnlineLobbyState {
  role: NetworkRole;
  status: ConnectionStatus;
  roomCode: string;
  statusMessage: string;
  transport: 'none' | 'ws' | 'webrtc' | 'local';
  peerConnected: boolean;
  signalingState?: 'connecting' | 'online' | 'blocked';
  signalingBackend?: string;
}

export type ScreenState = 'title' | 'playing' | 'gameover';

export type TurnPhase = 'aim' | 'moving' | 'goal_celebration' | 'gameover';

export interface AthleteProfile {
  role: AthleteRoleId;
  name: string;
  shortDesc: string;
  number: number;
  radius: number;
  mass: number;
  maxSpeed: number;
  restitution: number;
  drag: number; // Exponential damping rate per second
  ballStrikeBonus: number; // Multiplier on impulse delivered to ball
  aimPreviewBounces: number;
  aimPreviewLength: number;
  statPower: number; // 0-100 for UI bar
  statMass: number; // 0-100 for UI bar
  statBounce: number; // 0-100 for UI bar
}

export interface AthleteBody {
  id: string;
  team: TeamId;
  role: AthleteRoleId;
  profile: AthleteProfile;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  mass: number;
  invMass: number;
  restitution: number;
  drag: number;
  angle: number;
  boostedTimer: number;
  hitFlash: number;
}

export interface BallBody {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  mass: number;
  invMass: number;
  restitution: number;
  drag: number;
  spinAngle: number;
  lastTouchedBy: TeamId | null;
}

export interface BumperEntity {
  id: string;
  x: number;
  y: number;
  radius: number;
  pulse: number; // 0..1 animation pulse on hit
}

export interface BoostPickup {
  id: string;
  x: number;
  y: number;
  radius: number;
  active: boolean;
  pulsePhase: number;
}

export type PhysicsEventType =
  | 'kick'
  | 'heavy_hit'
  | 'athlete_hit'
  | 'bumper'
  | 'wall'
  | 'post'
  | 'boost'
  | 'goal';

export interface PhysicsEvent {
  type: PhysicsEventType;
  x: number;
  y: number;
  intensity: number; // 0..1 normalized impact strength
  team?: TeamId;
  color?: number;
  athleteId?: string;
}

export interface MatchState {
  screen: ScreenState;
  mode: GameMode;
  aiDifficulty: AIDifficulty;
  formations: TeamFormations;
  phase: TurnPhase;
  activeTeam: TeamId;
  score: { blue: number; red: number };
  turnTimeLeft: number;
  turnCount: number;
  settleElapsed: number;
  celebrationTimer: number;
  lastScorer: TeamId | null;
  winner: TeamId | null;
  athletes: AthleteBody[];
  ball: BallBody;
  bumpers: BumperEntity[];
  pickups: BoostPickup[];
}

export interface NetMatchSnapshot {
  screen: ScreenState;
  phase: TurnPhase;
  activeTeam: TeamId;
  score: { blue: number; red: number };
  formations: TeamFormations;
  turnTimeLeft: number;
  turnCount: number;
  lastScorer: TeamId | null;
  winner: TeamId | null;
  athletes: Array<{
    id: string;
    x: number;
    y: number;
    vx: number;
    vy: number;
    angle: number;
    boostedTimer: number;
    hitFlash: number;
  }>;
  ball: {
    x: number;
    y: number;
    vx: number;
    vy: number;
    spinAngle: number;
    lastTouchedBy: TeamId | null;
  };
  bumpers: Array<{ id: string; pulse: number }>;
  pickups: Array<{
    id: string;
    x: number;
    y: number;
    radius: number;
    active: boolean;
    pulsePhase: number;
  }>;
}

export type NetMessage =
  | { type: 'hello'; role: 'host' | 'guest'; formations: TeamFormations }
  | { type: 'formation'; team: TeamId; formation: FormationId }
  | { type: 'ready'; ready: boolean }
  | { type: 'start_match'; formations: TeamFormations; snapshot: NetMatchSnapshot }
  | { type: 'shot'; athleteId: string; vx: number; vy: number }
  | { type: 'state_sync'; snapshot: NetMatchSnapshot; events?: PhysicsEvent[] }
  | { type: 'banner'; title: string; sub: string; team?: TeamId; duration: number }
  | { type: 'emote'; team: TeamId; text: string }
  | { type: 'return_lobby' }
  | { type: 'rematch_request' }
  | { type: 'ping'; t: number }
  | { type: 'pong'; t: number }
  | { type: 'bye' };

export interface GameHandle {
  state: {
    screen: ScreenState;
    mode: GameMode;
    formations: TeamFormations;
    phase: TurnPhase;
    activeTeam: TeamId;
    score: number;
    blueScore: number;
    redScore: number;
    turnTimeLeft: number;
    turnCount: number;
    lives: number;
    player: { x: number; y: number; vx: number; vy: number } | null;
    ball: { x: number; y: number; vx: number; vy: number };
    winner: TeamId | null;
    online?: OnlineLobbyState;
  };
  sim(seconds: number): void;
  pause(): void;
  resume(): void;
  startMatch(mode?: GameMode, formations?: Partial<TeamFormations>): void;
  setFormations(formations: Partial<TeamFormations>): void;
  launchAthlete(athleteId: string, vx: number, vy: number): boolean;
  triggerGoal(scoringTeam: TeamId): void;
}

declare global {
  interface Window {
    game?: GameHandle;
  }
}
