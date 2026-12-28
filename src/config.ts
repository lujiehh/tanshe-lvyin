import { AthleteProfile, AthleteRoleId, FormationId, TeamId } from './types';

export const WORLD = {
  width: 1360,
  height: 820,
} as const;

export const PITCH = {
  left: 110,
  right: 1250,
  top: 90,
  bottom: 730,
  width: 1140,
  height: 640,
  centerX: 680,
  centerY: 410,
  goalHeight: 204,
  goalTop: 410 - 102,
  goalBottom: 410 + 102,
  goalDepth: 66,
  postRadius: 10,
  cornerBevel: 42,
} as const;

export const RULES = {
  winScore: 3,
  turnDuration: 20,
  maxPullDistance: 175,
  minPullDistance: 18,
  settleSpeedThreshold: 14,
  maxSettleTime: 6.5,
  goalCelebrationTime: 2.0,
  boostImpulse: 440,
  maxPickups: 2,
} as const;

export const BALL_CONFIG = {
  radius: 17,
  mass: 0.62,
  restitution: 0.9,
  drag: 0.92,
} as const;

export const TEAM_COLORS: Record<
  TeamId,
  {
    primary: number;
    light: number;
    dark: number;
    glow: number;
    hex: string;
    name: string;
  }
> = {
  blue: {
    primary: 0x2563eb,
    light: 0x38bdf8,
    dark: 0x1e3a8a,
    glow: 0x7dd3fc,
    hex: '#38bdf8',
    name: '蓝队',
  },
  red: {
    primary: 0xdc2626,
    light: 0xfb7185,
    dark: 0x7f1d1d,
    glow: 0xfda4af,
    hex: '#fb7185',
    name: '红队',
  },
};

export const ATHLETE_PROFILES: Record<AthleteRoleId, AthleteProfile> = {
  tank: {
    role: 'tank',
    name: '重型坦克',
    shortDesc: '超大质量，撞击力惊人',
    number: 1,
    radius: 32,
    mass: 2.85,
    maxSpeed: 720,
    restitution: 0.72,
    drag: 1.48,
    ballStrikeBonus: 1.15,
    aimPreviewBounces: 1,
    aimPreviewLength: 260,
    statPower: 62,
    statMass: 98,
    statBounce: 58,
  },
  striker: {
    role: 'striker',
    name: '疾风前锋',
    shortDesc: '极速冲刺，滑行距离超长',
    number: 9,
    radius: 21,
    mass: 0.78,
    maxSpeed: 1240,
    restitution: 0.86,
    drag: 1.02,
    ballStrikeBonus: 1.04,
    aimPreviewBounces: 1,
    aimPreviewLength: 320,
    statPower: 98,
    statMass: 36,
    statBounce: 74,
  },
  midfielder: {
    role: 'midfielder',
    name: '稳健中场',
    shortDesc: '攻守均衡，控球稳定',
    number: 8,
    radius: 25,
    mass: 1.25,
    maxSpeed: 960,
    restitution: 0.84,
    drag: 1.2,
    ballStrikeBonus: 1.05,
    aimPreviewBounces: 1,
    aimPreviewLength: 300,
    statPower: 78,
    statMass: 64,
    statBounce: 72,
  },
  defender: {
    role: 'defender',
    name: '弹跳后卫',
    shortDesc: '高额弹性，疯狂角度反弹',
    number: 4,
    radius: 27,
    mass: 1.55,
    maxSpeed: 860,
    restitution: 1.14,
    drag: 1.22,
    ballStrikeBonus: 1.08,
    aimPreviewBounces: 1,
    aimPreviewLength: 280,
    statPower: 70,
    statMass: 76,
    statBounce: 98,
  },
  shooter: {
    role: 'shooter',
    name: '精准射手',
    shortDesc: '超长瞄准线，射门加成',
    number: 10,
    radius: 23,
    mass: 0.96,
    maxSpeed: 1080,
    restitution: 0.88,
    drag: 1.14,
    ballStrikeBonus: 1.14,
    aimPreviewBounces: 2,
    aimPreviewLength: 520,
    statPower: 88,
    statMass: 48,
    statBounce: 78,
  },
};

export interface FormationSlot {
  role: AthleteRoleId;
  // Offset from pitch center for Blue team (Red mirrors horizontally)
  dx: number;
  dy: number;
}

export interface FormationDefinition {
  id: FormationId;
  name: string;
  shortName: string;
  code: string;
  shortDesc: string;
  slots: FormationSlot[];
}

export const DEFAULT_FORMATION: FormationId = 'balanced';

export const FORMATIONS: Record<FormationId, FormationDefinition> = {
  balanced: {
    id: 'balanced',
    name: '均衡阵型',
    shortName: '均衡',
    code: '1-2-2',
    shortDesc: '攻守兼备，双箭头前压',
    slots: [
      { role: 'tank', dx: -445, dy: 0 },
      { role: 'defender', dx: -305, dy: -165 },
      { role: 'midfielder', dx: -305, dy: 165 },
      { role: 'shooter', dx: -155, dy: -105 },
      { role: 'striker', dx: -155, dy: 105 },
    ],
  },
  diamond: {
    id: 'diamond',
    name: '菱形阵型',
    shortName: '菱形',
    code: '1-1-2-1',
    shortDesc: '两翼展开，单箭头突前',
    slots: [
      { role: 'tank', dx: -455, dy: 0 },
      { role: 'defender', dx: -340, dy: 0 },
      { role: 'midfielder', dx: -200, dy: -150 },
      { role: 'shooter', dx: -200, dy: 150 },
      { role: 'striker', dx: -95, dy: 0 },
    ],
  },
  attack: {
    id: 'attack',
    name: '强攻阵型',
    shortName: '强攻',
    code: '1-1-3',
    shortDesc: '前场三叉戟，全力施压',
    slots: [
      { role: 'tank', dx: -455, dy: 0 },
      { role: 'defender', dx: -335, dy: 0 },
      { role: 'midfielder', dx: -145, dy: -165 },
      { role: 'striker', dx: -100, dy: 0 },
      { role: 'shooter', dx: -145, dy: 165 },
    ],
  },
  defense: {
    id: 'defense',
    name: '铁桶阵型',
    shortName: '铁桶',
    code: '1-3-1',
    shortDesc: '三将筑墙，单锋反击',
    slots: [
      { role: 'tank', dx: -465, dy: 0 },
      { role: 'defender', dx: -365, dy: -130 },
      { role: 'midfielder', dx: -355, dy: 0 },
      { role: 'shooter', dx: -365, dy: 130 },
      { role: 'striker', dx: -135, dy: 0 },
    ],
  },
};

export const FORMATION_LIST: FormationDefinition[] = [
  FORMATIONS.balanced,
  FORMATIONS.diamond,
  FORMATIONS.attack,
  FORMATIONS.defense,
];

export const KICKOFF_FORMATION: FormationSlot[] = FORMATIONS.balanced.slots;

export const BUMPER_LAYOUT: Array<{ id: string; x: number; y: number; radius: number }> = [
  { id: 'bumper_tl', x: PITCH.left + 46, y: PITCH.top + 46, radius: 22 },
  { id: 'bumper_bl', x: PITCH.left + 46, y: PITCH.bottom - 46, radius: 22 },
  { id: 'bumper_tr', x: PITCH.right - 46, y: PITCH.top + 46, radius: 22 },
  { id: 'bumper_br', x: PITCH.right - 46, y: PITCH.bottom - 46, radius: 22 },
];

export const PICKUP_CANDIDATES: Array<{ x: number; y: number }> = [
  { x: PITCH.centerX, y: PITCH.top + 105 },
  { x: PITCH.centerX, y: PITCH.bottom - 105 },
  { x: PITCH.centerX - 130, y: PITCH.centerY - 210 },
  { x: PITCH.centerX + 130, y: PITCH.centerY + 210 },
  { x: PITCH.centerX - 130, y: PITCH.centerY + 210 },
  { x: PITCH.centerX + 130, y: PITCH.centerY - 210 },
];
