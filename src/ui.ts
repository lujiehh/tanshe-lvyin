import { ATHLETE_PROFILES, BUMPER_LAYOUT, DEFAULT_FORMATION, FORMATIONS, PITCH, RULES } from './config';
import { buildInviteLink, sanitizeRoomCode } from './network';
import {
  AIDifficulty,
  AthleteBody,
  FormationId,
  GameMode,
  MatchState,
  OnlineLobbyState,
  TeamFormations,
  TeamId,
} from './types';

const CAREER_STORAGE_KEY = 'tanshe_lvyin_career_v1';

interface CareerStats {
  wins: number;
  goals: number;
  streak: number;
  bestStreak: number;
  hardWins: number;
}

const DIFF_LABELS: Record<AIDifficulty, string> = {
  easy: '简单',
  normal: '普通',
  hard: '困难',
};

export interface UICallbacks {
  onStart: (mode: GameMode, formations: TeamFormations, aiDifficulty: AIDifficulty) => void;
  onFormationsChange: (formations: TeamFormations, changedTeam: TeamId) => void;
  onReturnToTitle: () => void;
  onRestart: () => void;
  onToggleMute: () => boolean;
  onUiClick: () => void;
  onCreateRoom: () => void;
  onJoinRoom: (roomCode: string) => void;
  onLeaveRoom: () => void;
  onGuestReadyToggle: (ready: boolean) => void;
  onSendEmote: (text: string) => void;
  onReconnect: () => void;
  onBackToLocal: () => void;
}

export class UIManager {
  private hudTop: HTMLElement;
  private hudBottom: HTMLElement;
  private titleOverlay: HTMLElement;
  private victoryOverlay: HTMLElement;
  private disconnectOverlay: HTMLElement;
  private helpOverlay: HTMLElement;
  private bannerOverlay: HTMLElement;
  private bannerBox: HTMLElement;
  private bannerTitle: HTMLElement;
  private bannerSub: HTMLElement;

  private pillBlue: HTMLElement;
  private pillRed: HTMLElement;
  private scoreBlue: HTMLElement;
  private scoreRed: HTMLElement;
  private blueTeamName: HTMLElement;
  private redTeamName: HTMLElement;
  private turnLabel: HTMLElement;
  private timerValue: HTMLElement;
  private timerBarFill: HTMLElement;
  private goalTargetChip: HTMLElement;

  private hintPill: HTMLElement;
  private athleteCard: HTMLElement;
  private cardNum: HTMLElement;
  private cardName: HTMLElement;
  private cardDesc: HTMLElement;
  private statPower: HTMLElement;
  private statMass: HTMLElement;
  private statBounce: HTMLElement;

  private modePvpBtn: HTMLButtonElement;
  private modeAiBtn: HTMLButtonElement;
  private modeOnlineBtn: HTMLButtonElement;
  private aiDiffPanel: HTMLElement;
  private aiDiffButtons: HTMLButtonElement[];
  private startBtn: HTMLButtonElement;
  private playAgainBtn: HTMLButtonElement;
  private changeFormationBtn: HTMLButtonElement;
  private muteBtn: HTMLButtonElement;
  private muteIcon: HTMLElement;
  private menuBtn: HTMLButtonElement;
  private menuDropdown: HTMLElement;
  private restartBtn: HTMLButtonElement;
  private formationBtn: HTMLButtonElement;

  // Online lobby elements
  private onlinePanel: HTMLElement;
  private onlineEntryView: HTMLElement;
  private onlineRoomView: HTMLElement;
  private createRoomBtn: HTMLButtonElement;
  private joinRoomBtn: HTMLButtonElement;
  private roomCodeInput: HTMLInputElement;
  private onlineEntryError: HTMLElement;
  private roomCodeDisplay: HTMLElement;
  private copyCodeBtn: HTMLButtonElement;
  private copyLinkBtn: HTMLButtonElement;
  private leaveRoomBtn: HTMLButtonElement;
  private onlineStatusDot: HTMLElement;
  private onlineStatusText: HTMLElement;

  // Online quick emote elements
  private emoteBar: HTMLElement;
  private emoteToggleBtn: HTMLButtonElement;
  private emotePopover: HTMLElement;
  private emoteToast: HTMLElement;
  private emoteButtons: HTMLButtonElement[];
  private emoteToastTimer: number | null = null;
  private emoteCooldownTimer: number | null = null;

  // Gameplay guide modal elements
  private helpTitleBtn: HTMLButtonElement;
  private helpCloseBtn: HTMLButtonElement;
  private helpOkBtn: HTMLButtonElement;

  // Disconnect modal elements
  private disconnectReason: HTMLElement;
  private reconnectBtn: HTMLButtonElement;
  private backLocalBtn: HTMLButtonElement;

  private formationPreviewSvg: SVGSVGElement;
  private blueFormationCol: HTMLElement;
  private redFormationCol: HTMLElement;
  private blueFormationLabel: HTMLElement;
  private redFormationLabel: HTMLElement;
  private blueFormationCode: HTMLElement;
  private redFormationCode: HTMLElement;
  private formationButtons: HTMLButtonElement[];

  private victoryTitle: HTMLElement;
  private victorySummary: HTMLElement;
  private vicBlue: HTMLElement;
  private vicRed: HTMLElement;
  private careerStrip: HTMLElement;
  private shareResultBtn: HTMLButtonElement;
  private lastShareText = '';
  private recordedVictoryKey = '';

  private selectedMode: GameMode = 'ai';
  private selectedDifficulty: AIDifficulty = 'normal';
  private selectedFormations: TeamFormations = {
    blue: DEFAULT_FORMATION,
    red: DEFAULT_FORMATION,
  };
  private onlineState: OnlineLobbyState = {
    role: 'none',
    status: 'idle',
    roomCode: '',
    statusMessage: '',
    transport: 'none',
    peerConnected: false,
  };
  private guestReady = false;
  private isCoarsePointer = false;
  private copyResetTimer: number | null = null;

  constructor(private callbacks: UICallbacks) {
    this.isCoarsePointer = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;

    this.hudTop = document.getElementById('hud-top')!;
    this.hudBottom = document.getElementById('hud-bottom')!;
    this.titleOverlay = document.getElementById('title-overlay')!;
    this.victoryOverlay = document.getElementById('victory-overlay')!;
    this.disconnectOverlay = document.getElementById('disconnect-overlay')!;
    this.helpOverlay = document.getElementById('help-overlay')!;
    this.bannerOverlay = document.getElementById('banner-overlay')!;
    this.bannerBox = document.getElementById('banner-box')!;
    this.bannerTitle = document.getElementById('banner-title')!;
    this.bannerSub = document.getElementById('banner-sub')!;

    this.pillBlue = document.getElementById('pill-blue')!;
    this.pillRed = document.getElementById('pill-red')!;
    this.scoreBlue = document.getElementById('score-blue')!;
    this.scoreRed = document.getElementById('score-red')!;
    this.blueTeamName = document.getElementById('blue-team-name')!;
    this.redTeamName = document.getElementById('red-team-name')!;
    this.turnLabel = document.getElementById('turn-label')!;
    this.timerValue = document.getElementById('timer-value')!;
    this.timerBarFill = document.getElementById('timer-bar-fill')!;
    this.goalTargetChip = document.getElementById('goal-target-chip')!;

    this.hintPill = document.getElementById('hint-pill')!;
    this.athleteCard = document.getElementById('athlete-card')!;
    this.cardNum = document.getElementById('card-num')!;
    this.cardName = document.getElementById('card-name')!;
    this.cardDesc = document.getElementById('card-desc')!;
    this.statPower = document.getElementById('stat-power')!;
    this.statMass = document.getElementById('stat-mass')!;
    this.statBounce = document.getElementById('stat-bounce')!;

    this.modePvpBtn = document.getElementById('mode-pvp') as HTMLButtonElement;
    this.modeAiBtn = document.getElementById('mode-ai') as HTMLButtonElement;
    this.modeOnlineBtn = document.getElementById('mode-online') as HTMLButtonElement;
    this.aiDiffPanel = document.getElementById('ai-diff-panel')!;
    this.aiDiffButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.ai-diff-btn[data-diff]'));
    this.startBtn = document.getElementById('btn-start') as HTMLButtonElement;
    this.playAgainBtn = document.getElementById('btn-play-again') as HTMLButtonElement;
    this.changeFormationBtn = document.getElementById('btn-change-formation') as HTMLButtonElement;
    this.muteBtn = document.getElementById('btn-mute') as HTMLButtonElement;
    this.muteIcon = document.getElementById('mute-icon')!;
    this.menuBtn = document.getElementById('btn-menu') as HTMLButtonElement;
    this.menuDropdown = document.getElementById('hud-menu-dropdown')!;
    this.restartBtn = document.getElementById('btn-restart') as HTMLButtonElement;
    this.formationBtn = document.getElementById('btn-formation') as HTMLButtonElement;

    this.onlinePanel = document.getElementById('online-panel')!;
    this.onlineEntryView = document.getElementById('online-entry-view')!;
    this.onlineRoomView = document.getElementById('online-room-view')!;
    this.createRoomBtn = document.getElementById('btn-create-room') as HTMLButtonElement;
    this.joinRoomBtn = document.getElementById('btn-join-room') as HTMLButtonElement;
    this.roomCodeInput = document.getElementById('input-room-code') as HTMLInputElement;
    this.onlineEntryError = document.getElementById('online-entry-error')!;
    this.roomCodeDisplay = document.getElementById('room-code-display')!;
    this.copyCodeBtn = document.getElementById('btn-copy-code') as HTMLButtonElement;
    this.copyLinkBtn = document.getElementById('btn-copy-link') as HTMLButtonElement;
    this.leaveRoomBtn = document.getElementById('btn-leave-room') as HTMLButtonElement;
    this.onlineStatusDot = document.getElementById('online-status-dot')!;
    this.onlineStatusText = document.getElementById('online-status-text')!;

    this.emoteBar = document.getElementById('emote-bar')!;
    this.emoteToggleBtn = document.getElementById('btn-emote-toggle') as HTMLButtonElement;
    this.emotePopover = document.getElementById('emote-popover')!;
    this.emoteToast = document.getElementById('emote-toast')!;
    this.emoteButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.emote-btn[data-emote]'));

    this.helpTitleBtn = document.getElementById('btn-help-title') as HTMLButtonElement;
    this.helpCloseBtn = document.getElementById('btn-help-close') as HTMLButtonElement;
    this.helpOkBtn = document.getElementById('btn-help-ok') as HTMLButtonElement;

    this.disconnectReason = document.getElementById('disconnect-reason')!;
    this.reconnectBtn = document.getElementById('btn-reconnect') as HTMLButtonElement;
    this.backLocalBtn = document.getElementById('btn-back-local') as HTMLButtonElement;

    this.formationPreviewSvg = document.getElementById('formation-preview-svg') as unknown as SVGSVGElement;
    this.blueFormationCol = document.getElementById('formation-col-blue')!;
    this.redFormationCol = document.getElementById('formation-col-red')!;
    this.blueFormationLabel = document.getElementById('blue-formation-label')!;
    this.redFormationLabel = document.getElementById('red-formation-label')!;
    this.blueFormationCode = document.getElementById('blue-formation-code')!;
    this.redFormationCode = document.getElementById('red-formation-code')!;
    this.formationButtons = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.formation-btn[data-team][data-formation]')
    );

    this.victoryTitle = document.getElementById('victory-title')!;
    this.victorySummary = document.getElementById('victory-summary')!;
    this.vicBlue = document.getElementById('vic-blue')!;
    this.vicRed = document.getElementById('vic-red')!;
    this.careerStrip = document.getElementById('career-strip')!;
    this.shareResultBtn = document.getElementById('btn-share-result') as HTMLButtonElement;

    this.bindEvents();
    this.updateModeUI();
    this.updateFormationUI();
  }

  private bindEvents(): void {
    this.modePvpBtn.addEventListener('click', () => {
      this.callbacks.onUiClick();
      if (this.onlineState.role !== 'none') {
        this.callbacks.onLeaveRoom();
      }
      this.selectMode('pvp');
    });

    this.modeAiBtn.addEventListener('click', () => {
      this.callbacks.onUiClick();
      if (this.onlineState.role !== 'none') {
        this.callbacks.onLeaveRoom();
      }
      this.selectMode('ai');
    });

    this.modeOnlineBtn.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.selectMode('online');
    });

    const closeEmotes = () => {
      this.emotePopover.classList.add('hidden');
      this.emoteToggleBtn.setAttribute('aria-expanded', 'false');
    };

    this.emoteToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onUiClick();
      const willOpen = this.emotePopover.classList.contains('hidden');
      this.emotePopover.classList.toggle('hidden', !willOpen);
      this.emoteToggleBtn.setAttribute('aria-expanded', String(willOpen));
    });

    document.addEventListener('click', (e) => {
      if (
        !this.emotePopover.classList.contains('hidden') &&
        !this.emoteBar.contains(e.target as Node)
      ) {
        closeEmotes();
      }
    });

    for (const btn of this.emoteButtons) {
      btn.addEventListener('click', () => {
        const text = btn.dataset.emote;
        if (!text || btn.disabled) return;
        closeEmotes();
        this.callbacks.onSendEmote(text);
        for (const b of this.emoteButtons) b.disabled = true;
        if (this.emoteCooldownTimer !== null) clearTimeout(this.emoteCooldownTimer);
        this.emoteCooldownTimer = window.setTimeout(() => {
          for (const b of this.emoteButtons) b.disabled = false;
          this.emoteCooldownTimer = null;
        }, 1200);
      });
    }

    this.createRoomBtn.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onCreateRoom();
    });

    this.joinRoomBtn.addEventListener('click', () => {
      this.callbacks.onUiClick();
      const code = sanitizeRoomCode(this.roomCodeInput.value);
      this.roomCodeInput.value = code;
      this.callbacks.onJoinRoom(code);
    });

    this.roomCodeInput.addEventListener('input', () => {
      const cleaned = sanitizeRoomCode(this.roomCodeInput.value);
      if (this.roomCodeInput.value !== cleaned) {
        this.roomCodeInput.value = cleaned;
      }
    });

    this.roomCodeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.joinRoomBtn.click();
      }
    });

    this.copyCodeBtn.addEventListener('click', () => {
      this.callbacks.onUiClick();
      if (!this.onlineState.roomCode) return;
      this.copyTextWithFeedback(this.onlineState.roomCode, this.copyCodeBtn, '复制房间码');
    });

    this.copyLinkBtn.addEventListener('click', () => {
      this.callbacks.onUiClick();
      if (!this.onlineState.roomCode) return;
      const link = buildInviteLink(this.onlineState.roomCode);
      this.copyTextWithFeedback(link, this.copyLinkBtn, '复制链接');
    });

    this.leaveRoomBtn.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onLeaveRoom();
    });

    const openHelp = () => {
      this.callbacks.onUiClick();
      this.helpOverlay.classList.remove('hidden');
    };
    const closeHelp = () => {
      this.callbacks.onUiClick();
      this.helpOverlay.classList.add('hidden');
    };

    this.helpTitleBtn.addEventListener('click', openHelp);
    this.helpCloseBtn.addEventListener('click', closeHelp);
    this.helpOkBtn.addEventListener('click', closeHelp);
    this.helpOverlay.addEventListener('click', (e) => {
      if (e.target === this.helpOverlay) {
        closeHelp();
      }
    });

    const closeMenu = () => {
      this.menuDropdown.classList.add('hidden');
      this.menuBtn.setAttribute('aria-expanded', 'false');
    };

    this.menuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onUiClick();
      const willOpen = this.menuDropdown.classList.contains('hidden');
      this.menuDropdown.classList.toggle('hidden', !willOpen);
      this.menuBtn.setAttribute('aria-expanded', String(willOpen));
    });

    document.addEventListener('click', (e) => {
      if (
        !this.menuDropdown.classList.contains('hidden') &&
        !this.menuDropdown.contains(e.target as Node) &&
        !this.menuBtn.contains(e.target as Node)
      ) {
        closeMenu();
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!this.helpOverlay.classList.contains('hidden')) {
          closeHelp();
        }
        closeMenu();
      }
    });

    this.reconnectBtn.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.hideDisconnectOverlay();
      this.callbacks.onReconnect();
    });

    this.backLocalBtn.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.hideDisconnectOverlay();
      this.selectMode('ai');
      this.callbacks.onBackToLocal();
    });

    for (const btn of this.formationButtons) {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const team = btn.dataset.team as TeamId | undefined;
        const formation = btn.dataset.formation as FormationId | undefined;
        if (!team || !formation || !FORMATIONS[formation]) return;
        this.callbacks.onUiClick();
        this.selectedFormations[team] = formation;
        this.updateFormationUI();
        this.callbacks.onFormationsChange({ ...this.selectedFormations }, team);
      });
    }

    for (const btn of this.aiDiffButtons) {
      btn.addEventListener('click', () => {
        const diff = btn.dataset.diff as AIDifficulty | undefined;
        if (!diff) return;
        this.callbacks.onUiClick();
        this.selectedDifficulty = diff;
        this.updateModeUI();
      });
    }

    this.startBtn.addEventListener('click', () => {
      if (this.startBtn.disabled) return;
      this.callbacks.onUiClick();
      if (this.selectedMode === 'online' && this.onlineState.role === 'guest') {
        if (!this.onlineState.peerConnected) return;
        this.guestReady = !this.guestReady;
        this.callbacks.onGuestReadyToggle(this.guestReady);
        this.updateModeUI();
        this.updateFormationUI();
        return;
      }
      this.callbacks.onStart(this.selectedMode, { ...this.selectedFormations }, this.selectedDifficulty);
    });

    this.playAgainBtn.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onRestart();
    });

    this.changeFormationBtn.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onReturnToTitle();
    });

    this.shareResultBtn.addEventListener('click', () => {
      this.callbacks.onUiClick();
      if (!this.lastShareText) return;
      this.copyTextWithFeedback(this.lastShareText, this.shareResultBtn, '📋 复制战绩发给朋友');
    });

    this.restartBtn.addEventListener('click', () => {
      this.menuDropdown.classList.add('hidden');
      this.menuBtn.setAttribute('aria-expanded', 'false');
      this.callbacks.onUiClick();
      this.callbacks.onRestart();
    });

    this.formationBtn.addEventListener('click', () => {
      this.menuDropdown.classList.add('hidden');
      this.menuBtn.setAttribute('aria-expanded', 'false');
      this.callbacks.onUiClick();
      this.callbacks.onReturnToTitle();
    });

    this.muteBtn.addEventListener('click', () => {
      const muted = this.callbacks.onToggleMute();
      this.setMutedVisual(muted);
    });
  }

  private copyTextWithFeedback(text: string, btn: HTMLButtonElement, defaultLabel: string): void {
    const applyFeedback = () => {
      btn.textContent = '已复制 ✓';
      if (this.copyResetTimer !== null) clearTimeout(this.copyResetTimer);
      this.copyResetTimer = window.setTimeout(() => {
        btn.textContent = defaultLabel;
        this.copyResetTimer = null;
      }, 1600);
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(applyFeedback)
        .catch(() => {
          this.fallbackCopy(text);
          applyFeedback();
        });
    } else {
      this.fallbackCopy(text);
      applyFeedback();
    }
  }

  private fallbackCopy(text: string): void {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    } catch {
      // ignore
    }
  }

  public selectMode(mode: GameMode): void {
    this.selectedMode = mode;
    this.updateModeUI();
    this.updateFormationUI();
  }

  public getSelectedMode(): GameMode {
    return this.selectedMode;
  }

  public prefillRoomCodeFromUrl(code: string): void {
    const cleaned = sanitizeRoomCode(code);
    if (cleaned.length < 4) return;
    this.selectMode('online');
    this.roomCodeInput.value = cleaned;
    this.onlineEntryError.textContent = `已识别邀请房间码 ${cleaned}，点击「加入房间」即可联机！`;
    this.onlineEntryError.classList.remove('hidden');
  }

  public isGuestReady(): boolean {
    return this.guestReady;
  }

  public setGuestReady(ready: boolean): void {
    this.guestReady = ready;
    this.updateModeUI();
    this.updateFormationUI();
  }

  public setOnlineState(online: OnlineLobbyState): void {
    if (!online.peerConnected || online.role === 'none') {
      this.guestReady = false;
    }
    this.onlineState = { ...online };
    this.updateModeUI();
    this.updateFormationUI();
  }

  private updateModeUI(): void {
    this.modePvpBtn.classList.toggle('selected', this.selectedMode === 'pvp');
    this.modeAiBtn.classList.toggle('selected', this.selectedMode === 'ai');
    this.modeOnlineBtn.classList.toggle('selected', this.selectedMode === 'online');

    const isOnline = this.selectedMode === 'online';
    this.onlinePanel.classList.toggle('hidden', !isOnline);
    this.aiDiffPanel.classList.toggle('hidden', this.selectedMode !== 'ai');
    for (const btn of this.aiDiffButtons) {
      btn.classList.toggle('selected', btn.dataset.diff === this.selectedDifficulty);
    }

    if (!isOnline) {
      this.blueFormationLabel.textContent = '蓝队阵型';
      this.redFormationLabel.textContent =
        this.selectedMode === 'ai' ? `电脑红队(${DIFF_LABELS[this.selectedDifficulty]})` : '红队阵型';
      this.startBtn.classList.remove('hidden', 'ready-cancel');
      this.startBtn.disabled = false;
      this.startBtn.textContent = '开始比赛';
      return;
    }

    const inRoom = this.onlineState.role === 'host' || this.onlineState.role === 'guest';
    this.onlineEntryView.classList.toggle('hidden', inRoom);
    this.onlineRoomView.classList.toggle('hidden', !inRoom);

    if (!inRoom) {
      this.blueFormationLabel.textContent = '蓝队阵型（房主）';
      this.redFormationLabel.textContent = '红队阵型（客队）';
      const hasErr = this.onlineState.status === 'error' && !!this.onlineState.statusMessage;
      if (hasErr) {
        this.onlineEntryError.textContent = this.onlineState.statusMessage;
        this.onlineEntryError.classList.remove('hidden');
      } else if (!this.onlineEntryError.textContent?.includes('已识别邀请房间码')) {
        this.onlineEntryError.classList.add('hidden');
      }
      this.startBtn.classList.add('hidden');
    } else {
      this.onlineEntryError.classList.add('hidden');
      this.roomCodeDisplay.textContent = this.onlineState.roomCode || '------';
      this.onlineStatusText.textContent = this.onlineState.statusMessage || '准备中...';
      this.onlineStatusDot.className = `status-dot ${this.onlineState.status}`;

      if (this.onlineState.role === 'host') {
        this.blueFormationLabel.textContent = '蓝队阵型（你·房主）';
        this.redFormationLabel.textContent = this.guestReady ? '红队阵型（已准备 ✓）' : '红队阵型（对手）';
        this.startBtn.classList.remove('hidden', 'ready-cancel');
        this.startBtn.disabled = !this.onlineState.peerConnected || !this.guestReady;
        if (!this.onlineState.peerConnected) {
          this.startBtn.textContent = '等待红队对手加入...';
        } else if (!this.guestReady) {
          this.startBtn.textContent = '等待红队对手准备...';
          this.onlineStatusText.textContent = '红队对手已加入，等待红队点击「准备就绪」...';
        } else {
          this.startBtn.textContent = '开始联机比赛';
          this.onlineStatusText.textContent = '红队对手已准备就绪，点击下方按钮开始比赛！';
        }
      } else {
        this.blueFormationLabel.textContent = '蓝队阵型（房主）';
        this.redFormationLabel.textContent = this.guestReady ? '红队阵型（你·已准备 ✓）' : '红队阵型（你·客队）';
        this.startBtn.classList.remove('hidden');
        this.startBtn.disabled = !this.onlineState.peerConnected;
        this.startBtn.classList.toggle('ready-cancel', this.onlineState.peerConnected && this.guestReady);
        if (!this.onlineState.peerConnected) {
          this.startBtn.textContent = '正在连接房间...';
        } else if (!this.guestReady) {
          this.startBtn.textContent = '准备就绪';
          this.onlineStatusText.textContent = '已连接蓝队房主，选好阵型后请点击下方「准备就绪」！';
        } else {
          this.startBtn.textContent = '已准备（点击取消）';
          this.onlineStatusText.textContent = '已准备就绪！等待蓝队房主开始比赛...';
        }
      }
    }
  }

  public setFormations(formations: Partial<TeamFormations>): void {
    if (formations.blue && FORMATIONS[formations.blue]) {
      this.selectedFormations.blue = formations.blue;
    }
    if (formations.red && FORMATIONS[formations.red]) {
      this.selectedFormations.red = formations.red;
    }
    this.updateFormationUI();
  }

  private updateFormationUI(): void {
    const isOnline = this.selectedMode === 'online';
    const lockBlue = isOnline && this.onlineState.role === 'guest';
    const lockRed = isOnline && (this.onlineState.role === 'host' || (this.onlineState.role === 'guest' && this.guestReady));

    this.blueFormationCol.classList.toggle('locked', lockBlue);
    this.redFormationCol.classList.toggle('locked', lockRed);

    for (const btn of this.formationButtons) {
      const team = btn.dataset.team as TeamId;
      const formation = btn.dataset.formation as FormationId;
      const active = this.selectedFormations[team] === formation;
      btn.classList.toggle('selected', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.disabled = (team === 'blue' && lockBlue) || (team === 'red' && lockRed);
    }

    const blueDef = FORMATIONS[this.selectedFormations.blue];
    const redDef = FORMATIONS[this.selectedFormations.red];
    this.blueFormationCode.textContent = `${blueDef.name} ${blueDef.code}`;
    this.redFormationCode.textContent = `${redDef.name} ${redDef.code}`;

    this.renderFormationPreview();
  }

  private renderFormationPreview(): void {
    const svg = this.formationPreviewSvg;
    if (!svg) return;

    const pLeft = 18;
    const pRight = 362;
    const pTop = 10;
    const pBottom = 110;
    const pW = pRight - pLeft;
    const pH = pBottom - pTop;
    const cx = pLeft + pW * 0.5;
    const cy = pTop + pH * 0.5;
    const scaleX = pW / PITCH.width;
    const scaleY = pH / PITCH.height;

    const toSvgX = (dx: number) => (cx + dx * scaleX).toFixed(1);
    const toSvgY = (dy: number) => (cy + dy * scaleY).toFixed(1);

    const parts: string[] = [];

    parts.push(
      `<rect x="${pLeft}" y="${pTop}" width="${pW}" height="${pH}" rx="7" fill="#14532d" stroke="rgba(255,255,255,0.28)" stroke-width="1.5"/>`
    );
    for (let i = 0; i < 6; i++) {
      if (i % 2 === 1) {
        const sx = pLeft + (pW / 6) * i;
        parts.push(
          `<rect x="${sx.toFixed(1)}" y="${pTop + 1}" width="${(pW / 6).toFixed(1)}" height="${pH - 2}" fill="rgba(255,255,255,0.04)"/>`
        );
      }
    }

    parts.push(
      `<line x1="${cx}" y1="${pTop}" x2="${cx}" y2="${pBottom}" stroke="rgba(255,255,255,0.28)" stroke-width="1.2"/>`
    );
    parts.push(`<circle cx="${cx}" cy="${cy}" r="16" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="1.2"/>`);

    const gH = PITCH.goalHeight * scaleY;
    const gY = cy - gH * 0.5;
    parts.push(
      `<rect x="${pLeft - 11}" y="${gY.toFixed(1)}" width="11" height="${gH.toFixed(1)}" rx="2" fill="rgba(56,189,248,0.2)" stroke="#38bdf8" stroke-width="1.4"/>`
    );
    parts.push(
      `<rect x="${pRight}" y="${gY.toFixed(1)}" width="11" height="${gH.toFixed(1)}" rx="2" fill="rgba(251,113,133,0.2)" stroke="#fb7185" stroke-width="1.4"/>`
    );

    for (const b of BUMPER_LAYOUT) {
      const bx = toSvgX(b.x - PITCH.centerX);
      const by = toSvgY(b.y - PITCH.centerY);
      parts.push(`<circle cx="${bx}" cy="${by}" r="3.6" fill="#facc15" stroke="#854d0e" stroke-width="1"/>`);
    }

    parts.push(`<circle cx="${cx}" cy="${cy}" r="3.2" fill="#ffffff" stroke="#0f172a" stroke-width="1"/>`);

    const teams: TeamId[] = ['blue', 'red'];
    for (const team of teams) {
      const sign = team === 'blue' ? 1 : -1;
      const fill = team === 'blue' ? '#2563eb' : '#dc2626';
      const stroke = team === 'blue' ? '#bae6fd' : '#fecdd3';
      const slots = FORMATIONS[this.selectedFormations[team]].slots;
      for (const slot of slots) {
        const profile = ATHLETE_PROFILES[slot.role];
        const px = toSvgX(slot.dx * sign);
        const py = toSvgY(slot.dy);
        const r = Math.max(5.2, Math.min(8.2, profile.radius * 0.24)).toFixed(1);
        parts.push(
          `<circle cx="${px}" cy="${py}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/>` +
            `<text x="${px}" y="${(Number(py) + 2.6).toFixed(1)}" text-anchor="middle" font-size="7.2" font-weight="700" fill="#ffffff" font-family="ChakraPetch, monospace">${profile.number}</text>`
        );
      }
    }

    svg.innerHTML = parts.join('');
  }

  public setMutedVisual(muted: boolean): void {
    this.muteIcon.textContent = muted ? '🔇' : '🔊';
  }

  public showDisconnectOverlay(reason: string, canReconnect: boolean): void {
    this.disconnectReason.textContent = reason || '与对手的网络连接已中断';
    this.reconnectBtn.classList.toggle('hidden', !canReconnect);
    this.disconnectOverlay.classList.remove('hidden');
  }

  public hideDisconnectOverlay(): void {
    this.disconnectOverlay.classList.add('hidden');
  }

  public syncState(state: MatchState, selectedAthlete: AthleteBody | null, online?: OnlineLobbyState): void {
    const isPlaying = state.screen === 'playing';
    const isTitle = state.screen === 'title';
    const isOver = state.screen === 'gameover';
    const isOnlineMatch = state.mode === 'online' && online && online.role !== 'none';
    const myOnlineTeam: TeamId | null = isOnlineMatch
      ? online.role === 'host'
        ? 'blue'
        : 'red'
      : null;

    this.titleOverlay.classList.toggle('hidden', !isTitle);
    this.victoryOverlay.classList.toggle('hidden', !isOver);
    this.hudTop.classList.toggle('hidden', isTitle);
    this.hudBottom.classList.toggle('hidden', !isPlaying);
    this.emoteBar.classList.toggle('hidden', !(isPlaying && isOnlineMatch && online?.peerConnected));

    if (isTitle) {
      this.hideBanner();
      return;
    }

    // Scoreboard
    this.scoreBlue.textContent = String(state.score.blue);
    this.scoreRed.textContent = String(state.score.red);
    if (isOnlineMatch) {
      this.blueTeamName.textContent = online.role === 'host' ? '蓝队(你)' : '蓝队(房主)';
      this.redTeamName.textContent = online.role === 'guest' ? '红队(你)' : '红队(对手)';
      this.restartBtn.classList.toggle('hidden', online.role === 'guest');
    } else {
      this.blueTeamName.textContent = '蓝队';
      this.redTeamName.textContent =
        state.mode === 'ai' ? `电脑(${DIFF_LABELS[state.aiDifficulty ?? 'normal']})` : '红队';
      this.restartBtn.classList.remove('hidden');
    }

    const blueForm = FORMATIONS[state.formations.blue] ?? FORMATIONS[DEFAULT_FORMATION];
    const redForm = FORMATIONS[state.formations.red] ?? FORMATIONS[DEFAULT_FORMATION];
    if (isOnlineMatch && online.roomCode) {
      this.goalTargetChip.textContent = `房间 ${online.roomCode} · 蓝:${blueForm.shortName} · 红:${redForm.shortName} · 先入${RULES.winScore}球`;
    } else {
      this.goalTargetChip.textContent = `蓝:${blueForm.shortName}${blueForm.code} · 红:${redForm.shortName}${redForm.code} · 先入${RULES.winScore}球`;
    }

    const blueActive = state.activeTeam === 'blue';
    this.pillBlue.classList.toggle('active', blueActive);
    this.pillBlue.classList.toggle('inactive', !blueActive);
    this.pillRed.classList.toggle('active', !blueActive);
    this.pillRed.classList.toggle('inactive', blueActive);

    // Turn & Countdown Timer
    if (state.phase === 'moving') {
      this.turnLabel.textContent = '球场结算中';
    } else if (state.phase === 'goal_celebration') {
      this.turnLabel.textContent = '进球庆祝！';
    } else if (state.phase === 'gameover') {
      this.turnLabel.textContent = '比赛结束';
    } else if (isOnlineMatch) {
      this.turnLabel.textContent = state.activeTeam === myOnlineTeam ? '你的回合' : '对手回合';
    } else {
      const teamLabel = state.activeTeam === 'blue' ? '蓝队' : state.mode === 'ai' ? '电脑红队' : '红队';
      this.turnLabel.textContent = `${teamLabel}回合`;
    }

    const secs = Math.max(0, Math.ceil(state.turnTimeLeft));
    const urgent = state.phase === 'aim' && state.turnTimeLeft <= 5.0;
    this.timerValue.textContent = `${secs}s`;
    this.timerValue.classList.toggle('urgent', urgent);

    const pct = Math.max(0, Math.min(100, (state.turnTimeLeft / RULES.turnDuration) * 100));
    this.timerBarFill.style.width = `${pct}%`;
    this.timerBarFill.classList.toggle('red-turn', !blueActive);
    this.timerBarFill.classList.toggle('urgent', urgent);

    // Bottom Athlete Card vs Hint
    if (selectedAthlete) {
      this.hintPill.classList.add('hidden');
      this.athleteCard.classList.remove('hidden');
      this.athleteCard.classList.toggle('blue', selectedAthlete.team === 'blue');
      this.athleteCard.classList.toggle('red', selectedAthlete.team === 'red');

      this.cardNum.textContent = String(selectedAthlete.profile.number);
      this.cardNum.classList.toggle('blue', selectedAthlete.team === 'blue');
      this.cardNum.classList.toggle('red', selectedAthlete.team === 'red');

      this.cardName.textContent = selectedAthlete.profile.name;
      this.cardDesc.textContent = selectedAthlete.profile.shortDesc;
      this.statPower.style.width = `${selectedAthlete.profile.statPower}%`;
      this.statMass.style.width = `${selectedAthlete.profile.statMass}%`;
      this.statBounce.style.width = `${selectedAthlete.profile.statBounce}%`;
    } else {
      this.athleteCard.classList.add('hidden');
      this.hintPill.classList.remove('hidden');
      if (state.phase === 'aim') {
        if (state.mode === 'ai' && state.activeTeam === 'red') {
          this.hintPill.textContent = '电脑红队正在瞄准出击...';
        } else if (isOnlineMatch) {
          const teamText = state.activeTeam === 'blue' ? '蓝队' : '红队';
          if (state.activeTeam === myOnlineTeam) {
            const verb = this.isCoarsePointer ? '按住拖动' : '点击拖拽';
            this.hintPill.textContent = `你的回合（${teamText}）：${verb}己方球员向后蓄力，松开撞击足球！`;
          } else {
            this.hintPill.textContent = `等待对手（${teamText}）瞄准出击...`;
          }
        } else {
          const teamText = state.activeTeam === 'blue' ? '蓝队' : '红队';
          const verb = this.isCoarsePointer ? '按住拖动' : '点击拖拽';
          this.hintPill.textContent = `${teamText}回合：${verb}己方球员向后蓄力，松开撞击足球！`;
        }
      } else if (state.phase === 'moving') {
        this.hintPill.textContent = '碰撞进行中，等待所有球员与足球停稳...';
      } else if (state.phase === 'goal_celebration') {
        this.hintPill.textContent = '精彩破门！即将重新开球...';
      }
    }

    if (!isOver) {
      this.recordedVictoryKey = '';
    }

    // Victory screen
    if (isOver && state.winner) {
      let winnerLabel: string;
      const diffName = DIFF_LABELS[state.aiDifficulty ?? 'normal'];
      if (isOnlineMatch) {
        const teamText = state.winner === 'blue' ? '蓝队' : '红队';
        winnerLabel = state.winner === myOnlineTeam ? `你赢了！（${teamText}胜）` : `对手获胜（${teamText}胜）`;
        this.playAgainBtn.textContent = online.role === 'host' ? '再来一局' : '请求再来一局';
        this.changeFormationBtn.textContent = '返回大厅';
      } else {
        winnerLabel =
          state.winner === 'blue' ? '蓝队获胜！' : state.mode === 'ai' ? `电脑(${diffName})获胜！` : '红队获胜！';
        this.playAgainBtn.textContent = '再来一局';
        this.changeFormationBtn.textContent = '返回大厅';
      }
      this.victoryTitle.textContent = winnerLabel;
      this.vicBlue.textContent = String(state.score.blue);
      this.vicRed.textContent = String(state.score.red);
      this.victorySummary.textContent = `历经 ${state.turnCount} 回合激战，率先攻入 ${RULES.winScore} 球赢得胜利！`;

      const victoryKey = `${state.mode}:${state.score.blue}-${state.score.red}:${state.turnCount}:${state.winner}`;
      if (this.recordedVictoryKey !== victoryKey) {
        this.recordedVictoryKey = victoryKey;
        const isOnlineFlag = Boolean(isOnlineMatch);
        const stats = this.recordCareerResult(state, isOnlineFlag, myOnlineTeam);
        this.renderCareerAndShare(state, stats, isOnlineFlag, myOnlineTeam);
      }
    }
  }

  private loadCareerStats(): CareerStats {
    try {
      const raw = window.localStorage.getItem(CAREER_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<CareerStats>;
        return {
          wins: Number(parsed.wins) || 0,
          goals: Number(parsed.goals) || 0,
          streak: Number(parsed.streak) || 0,
          bestStreak: Number(parsed.bestStreak) || 0,
          hardWins: Number(parsed.hardWins) || 0,
        };
      }
    } catch {
      // ignore
    }
    return { wins: 0, goals: 0, streak: 0, bestStreak: 0, hardWins: 0 };
  }

  private recordCareerResult(
    state: MatchState,
    isOnlineMatch: boolean,
    myOnlineTeam: TeamId | null
  ): CareerStats {
    const stats = this.loadCareerStats();
    if (state.mode === 'ai') {
      stats.goals += state.score.blue;
      if (state.winner === 'blue') {
        stats.wins += 1;
        stats.streak += 1;
        if (stats.streak > stats.bestStreak) stats.bestStreak = stats.streak;
        if (state.aiDifficulty === 'hard') stats.hardWins += 1;
      } else {
        stats.streak = 0;
      }
    } else if (isOnlineMatch && myOnlineTeam) {
      stats.goals += state.score[myOnlineTeam];
      if (state.winner === myOnlineTeam) {
        stats.wins += 1;
        stats.streak += 1;
        if (stats.streak > stats.bestStreak) stats.bestStreak = stats.streak;
      } else {
        stats.streak = 0;
      }
    }
    try {
      window.localStorage.setItem(CAREER_STORAGE_KEY, JSON.stringify(stats));
    } catch {
      // ignore
    }
    return stats;
  }

  private renderCareerAndShare(
    state: MatchState,
    stats: CareerStats,
    isOnlineMatch: boolean,
    myOnlineTeam: TeamId | null
  ): void {
    const parts = [`累计胜场 ${stats.wins}`, `总进球 ${stats.goals}`];
    if (stats.streak >= 2) parts.push(`🔥 当前 ${stats.streak} 连胜`);
    if (stats.hardWins > 0) parts.push(`🏆 击败困难人机 ${stats.hardWins} 次`);
    this.careerStrip.textContent = `生涯战绩：${parts.join(' · ')}`;
    this.careerStrip.classList.remove('hidden');

    const url = 'https://game.zhizhucode.cn/';
    const diffName = DIFF_LABELS[state.aiDifficulty ?? 'normal'];
    const scoreStr = `${state.score.blue}:${state.score.red}`;
    if (state.mode === 'ai') {
      if (state.winner === 'blue') {
        const streakNote = stats.streak >= 2 ? `（已 ${stats.streak} 连胜！）` : '';
        this.lastShareText = `⚽ 我在《弹射绿茵》以 ${scoreStr} 击败了${diffName}人机${streakNote}手机电脑免下载秒开，来踢一局试试 👉 ${url}`;
      } else {
        this.lastShareText = `⚽ 《弹射绿茵》的${diffName}人机有点猛，刚踢了个 ${scoreStr}，不服来战 👉 ${url}`;
      }
    } else if (isOnlineMatch && myOnlineTeam) {
      const won = state.winner === myOnlineTeam;
      this.lastShareText = won
        ? `⚽ 刚在《弹射绿茵》联机对战 ${scoreStr} 拿下胜利！免下载点开就能开房踢 👉 ${url}`
        : `⚽ 刚在《弹射绿茵》和朋友联机激战 ${state.turnCount} 回合（${scoreStr}），太上头了 👉 ${url}`;
    } else {
      const side = state.winner === 'blue' ? '蓝队' : '红队';
      this.lastShareText = `⚽ 刚在《弹射绿茵》本地双人对战踢出 ${scoreStr}（${side}胜），点开就能玩 👉 ${url}`;
    }
  }

  public showEmoteToast(team: TeamId, text: string, isSelf: boolean): void {
    const label = team === 'blue' ? (isSelf ? '蓝队(你)' : '蓝队') : isSelf ? '红队(你)' : '红队';
    this.emoteToast.textContent = `${label}：${text}`;
    this.emoteToast.className = team;
    // Restart pop animation cleanly
    void this.emoteToast.offsetWidth;
    if (this.emoteToastTimer !== null) clearTimeout(this.emoteToastTimer);
    this.emoteToastTimer = window.setTimeout(() => {
      this.emoteToast.classList.add('hidden');
      this.emoteToastTimer = null;
    }, 2200);
  }

  public showBanner(title: string, sub: string, team?: TeamId): void {
    this.bannerTitle.textContent = title;
    this.bannerSub.textContent = sub;
    this.bannerBox.classList.remove('blue', 'red');
    if (team) {
      this.bannerBox.classList.add(team);
    }
    this.bannerOverlay.classList.remove('hidden');
  }

  public hideBanner(): void {
    this.bannerOverlay.classList.add('hidden');
  }
}
