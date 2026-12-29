import { PITCH } from './config';
import { areBodiesSettled, stepPhysics } from './physics';
import { AIDifficulty, AthleteBody, MatchState, TeamId } from './types';

export interface AIShotDecision {
  athlete: AthleteBody;
  vx: number;
  vy: number;
}

interface CandidateShot {
  athlete: AthleteBody;
  vx: number;
  vy: number;
  heuristic: number;
  kind: 'attack' | 'bank' | 'clear' | 'block' | 'disrupt';
}

function pathBlockedPenalty(
  state: MatchState,
  shooter: AthleteBody,
  targetX: number,
  targetY: number,
  ignoreBall = false
): number {
  const dx = targetX - shooter.x;
  const dy = targetY - shooter.y;
  const dist = Math.hypot(dx, dy) || 1;
  const dirX = dx / dist;
  const dirY = dy / dist;

  let penalty = 0;
  for (const other of state.athletes) {
    if (other.id === shooter.id) continue;
    const ox = other.x - shooter.x;
    const oy = other.y - shooter.y;
    const proj = ox * dirX + oy * dirY;
    if (proj > 0 && proj < dist) {
      const perp = Math.abs(ox * -dirY + oy * dirX);
      if (perp < shooter.radius + other.radius + 5) {
        penalty += 1.45;
      }
    }
  }
  for (const bumper of state.bumpers) {
    const bx = bumper.x - shooter.x;
    const by = bumper.y - shooter.y;
    const proj = bx * dirX + by * dirY;
    if (proj > 0 && proj < dist) {
      const perp = Math.abs(bx * -dirY + by * dirX);
      if (perp < shooter.radius + bumper.radius + 4) {
        penalty += 1.15;
      }
    }
  }
  if (!ignoreBall) {
    const ball = state.ball;
    const bx = ball.x - shooter.x;
    const by = ball.y - shooter.y;
    const proj = bx * dirX + by * dirY;
    if (proj > 0 && proj < dist - ball.radius) {
      const perp = Math.abs(bx * -dirY + by * dirX);
      if (perp < shooter.radius + ball.radius + 4) {
        penalty += 0.9;
      }
    }
  }
  return penalty;
}

function rotateVec(vx: number, vy: number, angleRad: number): { vx: number; vy: number } {
  if (angleRad === 0) return { vx, vy };
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  return {
    vx: vx * cos - vy * sin,
    vy: vx * sin + vy * cos,
  };
}

function applyAngleJitter(vx: number, vy: number, maxHalfRad: number): { vx: number; vy: number } {
  if (maxHalfRad <= 0) return { vx, vy };
  return rotateVec(vx, vy, (Math.random() - 0.5) * 2 * maxHalfRad);
}

/**
 * Easy AI: Basic straight ghost-ball pool heuristic with noticeable human-like error.
 */
function computeEasyShot(state: MatchState, team: TeamId): AIShotDecision | null {
  const candidates = state.athletes.filter((a) => a.team === team);
  if (candidates.length === 0) return null;

  const targetGoalX = team === 'red' ? PITCH.left - 18 : PITCH.right + 18;
  const targetGoalY = PITCH.centerY + (Math.random() - 0.5) * 96;

  const ball = state.ball;
  const gdx = targetGoalX - ball.x;
  const gdy = targetGoalY - ball.y;
  const gDist = Math.hypot(gdx, gdy) || 1;
  const gnx = gdx / gDist;
  const gny = gdy / gDist;

  let bestScore = -Infinity;
  let bestChoice: AIShotDecision | null = null;

  for (const a of candidates) {
    const contactDist = a.radius + ball.radius - 2;
    const ghostX = ball.x - gnx * contactDist;
    const ghostY = ball.y - gny * contactDist;

    const dx = ghostX - a.x;
    const dy = ghostY - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const dirX = dx / dist;
    const dirY = dy / dist;

    const alignment = dirX * gnx + dirY * gny;
    const blockedPenalty = pathBlockedPenalty(state, a, ghostX, ghostY, true);
    const distScore = 1 - Math.min(1, dist / 950);
    const powerScore = a.profile.maxSpeed / 1200;
    const score = alignment * 2.2 + distScore * 1.1 + powerScore * 0.45 - blockedPenalty;

    if (score > bestScore) {
      bestScore = score;
      const powerFactor = Math.min(0.92, Math.max(0.52, dist / 480 + 0.32));
      const speed = a.profile.maxSpeed * powerFactor;
      const jittered = applyAngleJitter(dirX * speed, dirY * speed, 0.075);
      bestChoice = { athlete: a, vx: jittered.vx, vy: jittered.vy };
    }
  }

  if (bestScore < -0.4 && candidates.length > 0) {
    let closest = candidates[0];
    let minD = Infinity;
    for (const a of candidates) {
      const d = Math.hypot(ball.x - a.x, ball.y - a.y);
      if (d < minD) {
        minD = d;
        closest = a;
      }
    }
    const dx = ball.x - closest.x;
    const dy = ball.y - closest.y;
    const d = Math.hypot(dx, dy) || 1;
    const speed = closest.profile.maxSpeed * 0.8;
    return { athlete: closest, vx: (dx / d) * speed, vy: (dy / d) * speed };
  }

  return bestChoice;
}

/**
 * Generates rich tactical candidate shots:
 * - Normal: 5-point corner direct attacks + defensive clearances + goal-line blocking
 * - Hard:   Full-power sniper shots + cushion bank shots (ball-first & athlete-first) + angle sweeps
 */
function buildTacticalCandidates(
  state: MatchState,
  team: TeamId,
  isHard: boolean
): CandidateShot[] {
  const athletes = state.athletes.filter((a) => a.team === team);
  const ball = state.ball;
  const attackDir = team === 'red' ? -1 : 1;
  const targetGoalX = team === 'red' ? PITCH.left - 18 : PITCH.right + 18;
  const ownGoalX = team === 'red' ? PITCH.right : PITCH.left;

  const distBallToOwnGoal = Math.hypot(ball.x - ownGoalX, ball.y - PITCH.centerY);
  const inDangerZone = distBallToOwnGoal < 360;
  const highDanger = distBallToOwnGoal < 230;

  const out: CandidateShot[] = [];

  // 1. Direct Attack Shots across 5 target points inside the goal mouth (including tight top/bottom corners!)
  const aimYs = isHard
    ? [PITCH.centerY - 76, PITCH.centerY - 38, PITCH.centerY, PITCH.centerY + 38, PITCH.centerY + 76]
    : [PITCH.centerY - 58, PITCH.centerY, PITCH.centerY + 58];

  for (const a of athletes) {
    for (const aimY of aimYs) {
      const gdx = targetGoalX - ball.x;
      const gdy = aimY - ball.y;
      const gDist = Math.hypot(gdx, gdy) || 1;
      const gnx = gdx / gDist;
      const gny = gdy / gDist;

      const contactDist = a.radius + ball.radius - 1.2;
      const ghostX = ball.x - gnx * contactDist;
      const ghostY = ball.y - gny * contactDist;

      const dx = ghostX - a.x;
      const dy = ghostY - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      const dirX = dx / dist;
      const dirY = dy / dist;

      const alignment = dirX * gnx + dirY * gny;
      if (alignment < 0.05) continue;

      const blocked = pathBlockedPenalty(state, a, ghostX, ghostY, true);
      const distScore = 1 - Math.min(1, dist / 950);
      const strikeScore = (a.profile.maxSpeed * a.profile.ballStrikeBonus) / 1300;
      const score = alignment * 2.6 + distScore * 1.05 + strikeScore * 0.6 - blocked;

      // Full-power sniper shot (Hard tries 100% power; Normal uses adaptive strong power)
      const powerFactor = isHard ? 1.0 : Math.min(1, Math.max(0.72, dist / 360 + 0.52));
      const speed = a.profile.maxSpeed * powerFactor;
      out.push({
        athlete: a,
        vx: dirX * speed,
        vy: dirY * speed,
        heuristic: score,
        kind: 'attack',
      });

      // In Hard mode, also add a controlled medium-power finesse shot for close-range precision
      if (isHard && dist < 240 && alignment > 0.55) {
        const medSpeed = a.profile.maxSpeed * 0.72;
        out.push({
          athlete: a,
          vx: dirX * medSpeed,
          vy: dirY * medSpeed,
          heuristic: score - 0.15,
          kind: 'attack',
        });
      }
    }
  }

  // 2. Defensive Clearance Shots (when ball is in own defensive third, clear it safely upfield/to flanks!)
  if (inDangerZone) {
    const clearTargets = [
      { x: PITCH.centerX + attackDir * 280, y: PITCH.top + 75 },
      { x: PITCH.centerX + attackDir * 280, y: PITCH.bottom - 75 },
      { x: PITCH.centerX + attackDir * 360, y: PITCH.centerY },
    ];
    for (const a of athletes) {
      for (const ct of clearTargets) {
        const cdx = ct.x - ball.x;
        const cdy = ct.y - ball.y;
        const cDist = Math.hypot(cdx, cdy) || 1;
        const cnx = cdx / cDist;
        const cny = cdy / cDist;

        const contactDist = a.radius + ball.radius - 1.2;
        const ghostX = ball.x - cnx * contactDist;
        const ghostY = ball.y - cny * contactDist;
        if (ghostX < PITCH.left - 45 || ghostX > PITCH.right + 45) continue;

        const dx = ghostX - a.x;
        const dy = ghostY - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        const dirX = dx / dist;
        const dirY = dy / dist;
        const alignment = dirX * cnx + dirY * cny;
        if (alignment < 0.2) continue;

        const towardOwnGoal = (ownGoalX - ball.x) * dirX;
        if (towardOwnGoal > 18) continue;

        const blocked = pathBlockedPenalty(state, a, ghostX, ghostY, true);
        const distScore = 1 - Math.min(1, dist / 800);
        const dangerBonus = highDanger ? 1.9 : 0.95;
        const massBonus = (a.profile.mass / 2.85) * 0.45;
        const score = alignment * 2.2 + distScore * 1.15 + massBonus + dangerBonus - blocked;

        const speed = a.profile.maxSpeed * Math.min(1, Math.max(0.82, dist / 320 + 0.6));
        out.push({
          athlete: a,
          vx: dirX * speed,
          vy: dirY * speed,
          heuristic: score,
          kind: 'clear',
        });
      }
    }

    // 3. Goal-Line Blocking / Screening (park Tank/Defender directly on the ball->ownGoal threat line!)
    const bxToOwn = ownGoalX - ball.x;
    const byToOwn = PITCH.centerY - ball.y;
    const bDist = Math.hypot(bxToOwn, byToOwn) || 1;
    const screenFrac = Math.min(0.66, Math.max(0.35, 1 - 70 / bDist));
    const blockX = Math.max(
      PITCH.left + 42,
      Math.min(PITCH.right - 42, ball.x + bxToOwn * screenFrac)
    );
    const blockY = Math.max(
      PITCH.goalTop + 24,
      Math.min(PITCH.goalBottom - 24, ball.y + byToOwn * screenFrac)
    );

    for (const a of athletes) {
      const dx = blockX - a.x;
      const dy = blockY - a.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 26) continue;
      const dirX = dx / dist;
      const dirY = dy / dist;

      const blocked = pathBlockedPenalty(state, a, blockX, blockY, false);
      if (blocked > 0.8) continue;

      const neededSpeed = Math.min(a.profile.maxSpeed * 0.95, Math.max(150, dist * a.drag * 1.06));
      const massPref = a.profile.mass / 2.85;
      const score = (highDanger ? 2.25 : 1.15) + massPref * 0.95 + (1 - Math.min(1, dist / 650)) * 0.7 - blocked;
      out.push({
        athlete: a,
        vx: dirX * neededSpeed,
        vy: dirY * neededSpeed,
        heuristic: score,
        kind: 'block',
      });
    }
  }

  // 4. Hard Mode Only: Cushion Bank Shots (Ball-first & Athlete-first off Top/Bottom walls!)
  if (isHard) {
    const mirrorTopGoalY = 2 * (PITCH.top + ball.radius) - PITCH.centerY;
    const mirrorBotGoalY = 2 * (PITCH.bottom - ball.radius) - PITCH.centerY;
    const bankTargets = [
      { x: targetGoalX, y: mirrorTopGoalY },
      { x: targetGoalX, y: mirrorBotGoalY },
      { x: targetGoalX, y: mirrorTopGoalY + 35 },
      { x: targetGoalX, y: mirrorBotGoalY - 35 },
    ];

    for (const a of athletes) {
      for (const bt of bankTargets) {
        const bdx = bt.x - ball.x;
        const bdy = bt.y - ball.y;
        const bDist = Math.hypot(bdx, bdy) || 1;
        const bnx = bdx / bDist;
        const bny = bdy / bDist;

        const contactDist = a.radius + ball.radius - 1.2;
        const ghostX = ball.x - bnx * contactDist;
        const ghostY = ball.y - bny * contactDist;
        if (
          ghostX < PITCH.left + a.radius ||
          ghostX > PITCH.right - a.radius ||
          ghostY < PITCH.top + a.radius ||
          ghostY > PITCH.bottom - a.radius
        ) {
          continue;
        }

        const dx = ghostX - a.x;
        const dy = ghostY - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        const dirX = dx / dist;
        const dirY = dy / dist;
        const alignment = dirX * bnx + dirY * bny;
        if (alignment < 0.25) continue;

        const blocked = pathBlockedPenalty(state, a, ghostX, ghostY, true);
        const distScore = 1 - Math.min(1, dist / 900);
        const score = alignment * 2.45 + distScore * 0.95 + (a.profile.maxSpeed / 1200) * 0.55 - blocked;
        const speed = a.profile.maxSpeed; // Full power for cushion bank shots!

        out.push({
          athlete: a,
          vx: dirX * speed,
          vy: dirY * speed,
          heuristic: score,
          kind: 'bank',
        });
      }
    }

    // 5. Hard Mode Only: Athlete-First Cushion Bank Shots (bounce athlete off top/bottom wall into the ball!)
    const mirrorTopBallY = 2 * (PITCH.top + 24) - ball.y;
    const mirrorBotBallY = 2 * (PITCH.bottom - 24) - ball.y;
    for (const a of athletes) {
      for (const mBallY of [mirrorTopBallY, mirrorBotBallY]) {
        const dx = ball.x - a.x;
        const dy = mBallY - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        if (dist > 920) continue;
        const dirX = dx / dist;
        const dirY = dy / dist;
        const approachX = (targetGoalX - ball.x) * (ball.x - a.x);
        if (approachX < -60) continue;
        const speed = a.profile.maxSpeed;
        out.push({
          athlete: a,
          vx: dirX * speed,
          vy: dirY * speed,
          heuristic: 1.65 + (a.profile.restitution > 1 ? 0.6 : 0) + (1 - Math.min(1, dist / 920)) * 0.75,
          kind: 'bank',
        });
      }
    }

    // 6. Hard Mode Only: Direct full-power strike toward ball center (great for rebounds & scrambling)
    for (const a of athletes) {
      const dx = ball.x - a.x;
      const dy = ball.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      if (dist > 520) continue;
      const towardTarget = (targetGoalX - ball.x) * dx > 0;
      if (!towardTarget) continue;
      const speed = a.profile.maxSpeed;
      out.push({
        athlete: a,
        vx: (dx / dist) * speed,
        vy: (dy / dist) * speed,
        heuristic: 1.85 + (1 - dist / 520) * 0.8,
        kind: 'attack',
      });
    }
  }

  return out;
}

function cloneForRollout(state: MatchState): MatchState {
  return {
    screen: 'playing',
    mode: state.mode,
    aiDifficulty: state.aiDifficulty,
    formations: state.formations,
    phase: 'moving',
    activeTeam: state.activeTeam,
    score: { blue: state.score.blue, red: state.score.red },
    turnTimeLeft: state.turnTimeLeft,
    turnCount: state.turnCount,
    settleElapsed: 0,
    celebrationTimer: 0,
    lastScorer: state.lastScorer,
    winner: null,
    athletes: state.athletes.map((a) => ({ ...a })),
    ball: { ...state.ball },
    bumpers: state.bumpers.map((b) => ({ ...b })),
    pickups: state.pickups.map((p) => ({ ...p })),
  };
}

/**
 * Estimates how dangerous the opponent's next turn is from a resulting board state
 * (used by Hard AI to avoid handing the opponent an easy open-goal tap-in).
 */
function estimateOpponentThreat(sim: MatchState, myTeam: TeamId): number {
  const oppTeam: TeamId = myTeam === 'red' ? 'blue' : 'red';
  const ownGoalX = myTeam === 'red' ? PITCH.right : PITCH.left;
  const ball = sim.ball;
  const gdx = ownGoalX - ball.x;
  const gdy = PITCH.centerY - ball.y;
  const gDist = Math.hypot(gdx, gdy) || 1;
  const gnx = gdx / gDist;
  const gny = gdy / gDist;

  let maxThreat = 0;
  for (const opp of sim.athletes) {
    if (opp.team !== oppTeam) continue;
    const dx = ball.x - opp.x;
    const dy = ball.y - opp.y;
    const dist = Math.hypot(dx, dy) || 1;
    if (dist > 520) continue;
    const align = (dx / dist) * gnx + (dy / dist) * gny;
    if (align < 0.35) continue;
    const blocked = pathBlockedPenalty(sim, opp, ball.x, ball.y, true);
    const threat = align * (1 - dist / 550) * (1 - Math.min(0.85, gDist / 1100)) * 320 - blocked * 95;
    if (threat > maxThreat) maxThreat = threat;
  }
  return maxThreat;
}

/**
 * Simulates a candidate shot forward using the real physics engine (with early exit on goal/settle)
 * and scores the resulting board state.
 */
function evaluateShotByRollout(
  state: MatchState,
  team: TeamId,
  cand: CandidateShot,
  maxSteps: number,
  checkOppThreat: boolean
): number {
  const sim = cloneForRollout(state);
  const shooter = sim.athletes.find((a) => a.id === cand.athlete.id);
  if (!shooter) return -9999;

  shooter.vx = cand.vx;
  shooter.vy = cand.vy;

  const targetGoalX = team === 'red' ? PITCH.left : PITCH.right;
  const ownGoalX = team === 'red' ? PITCH.right : PITCH.left;
  const oppTeam: TeamId = team === 'red' ? 'blue' : 'red';

  const initDistToTarget = Math.hypot(sim.ball.x - targetGoalX, sim.ball.y - PITCH.centerY);
  const initDistToOwn = Math.hypot(sim.ball.x - ownGoalX, sim.ball.y - PITCH.centerY);

  let scoredForUs = false;
  let scoredAgainstUs = false;
  let scoreStep = maxSteps;
  let minBallDistToTarget = initDistToTarget;
  let touchedBall = false;

  const dt = 1 / 30;
  for (let step = 0; step < maxSteps; step++) {
    const events = stepPhysics(sim, dt);
    for (const ev of events) {
      if (ev.type === 'goal') {
        if (ev.team === team) {
          scoredForUs = true;
          scoreStep = step;
        } else if (ev.team === oppTeam) {
          scoredAgainstUs = true;
        }
      } else if (ev.type === 'kick' || ev.type === 'heavy_hit') {
        touchedBall = true;
      }
    }
    if (scoredForUs || scoredAgainstUs) break;

    const dTarget = Math.hypot(sim.ball.x - targetGoalX, sim.ball.y - PITCH.centerY);
    if (dTarget < minBallDistToTarget) minBallDistToTarget = dTarget;

    if (step > 8 && areBodiesSettled(sim)) break;
  }

  // Huge reward for scoring a real goal (prefer faster, cleaner goals!)
  if (scoredForUs) return 3000 - scoreStep * 8;
  if (scoredAgainstUs) return -5000;

  const finalDistToTarget = Math.hypot(sim.ball.x - targetGoalX, sim.ball.y - PITCH.centerY);
  const finalDistToOwn = Math.hypot(sim.ball.x - ownGoalX, sim.ball.y - PITCH.centerY);

  let score = (initDistToTarget - finalDistToTarget) * 1.25;
  score += (initDistToTarget - minBallDistToTarget) * 0.4;

  // Bonus for putting ball right in front of opponent goal mouth
  if (finalDistToTarget < 240 && Math.abs(sim.ball.y - PITCH.centerY) < 130) {
    score += (240 - finalDistToTarget) * 0.9;
  }

  // Strong defensive rewards for clearing danger away from own goal
  if (initDistToOwn < 340) {
    score += (finalDistToOwn - initDistToOwn) * 1.5;
  }
  if (finalDistToOwn < 200) {
    score -= (200 - finalDistToOwn) * 2.1;
  }

  // Reward defensive screening: our athletes standing between final ball and own goal
  const bx = ownGoalX - sim.ball.x;
  const by = PITCH.centerY - sim.ball.y;
  const bDist = Math.hypot(bx, by) || 1;
  if (bDist < 440) {
    const bnx = bx / bDist;
    const bny = by / bDist;
    for (const a of sim.athletes) {
      if (a.team !== team) continue;
      const ax = a.x - sim.ball.x;
      const ay = a.y - sim.ball.y;
      const proj = ax * bnx + ay * bny;
      if (proj > 10 && proj < bDist) {
        const perp = Math.abs(ax * -bny + ay * bnx);
        if (perp < a.radius + 26) {
          score += 65 + a.profile.mass * 20;
        }
      }
    }
  }

  if (checkOppThreat) {
    score -= estimateOpponentThreat(sim, team) * 0.95;
  }

  if (!touchedBall && cand.kind !== 'block') {
    score -= 140;
  }

  return score;
}

/**
 * Computes a shot for the AI team according to selected difficulty:
 * - easy:   Basic straight ghost-ball attack with human-like error
 * - normal: Corner attacks + defensive clearances/blocking + 1.6s physics verification
 * - hard:   Sniper corners + cushion bank shots + angle-sweep + 2.4s physics rollout + opponent threat awareness
 */
export function computeAIShot(
  state: MatchState,
  team: TeamId,
  difficulty: AIDifficulty = state.aiDifficulty ?? 'normal'
): AIShotDecision | null {
  if (difficulty === 'easy') {
    return computeEasyShot(state, team);
  }

  const isHard = difficulty === 'hard';
  const candidates = buildTacticalCandidates(state, team, isHard);

  if (candidates.length === 0) {
    return computeEasyShot(state, team);
  }

  candidates.sort((a, b) => b.heuristic - a.heuristic);

  if (difficulty === 'normal') {
    // Evaluate top 8 diverse candidates with 1.6s physics rollout (48 steps) so Normal plays genuinely smart offense & defense!
    const shortlisted: CandidateShot[] = [];
    const seen = new Set<string>();
    for (const c of candidates) {
      const key = `${c.athlete.id}:${c.kind}`;
      if (seen.has(key) && shortlisted.length >= 4) continue;
      seen.add(key);
      shortlisted.push(c);
      if (shortlisted.length >= 8) break;
    }

    let bestCand = shortlisted[0];
    let bestVal = -Infinity;
    for (const c of shortlisted) {
      const val = evaluateShotByRollout(state, team, c, 48, false) + c.heuristic * 10;
      if (val > bestVal) {
        bestVal = val;
        bestCand = c;
      }
    }

    const jittered = applyAngleJitter(bestCand.vx, bestCand.vy, 0.026);
    return { athlete: bestCand.athlete, vx: jittered.vx, vy: jittered.vy };
  }

  // Hard mode: shortlist top 18 diverse candidates (attack, bank, clear, block) + angle sweeps around top 4!
  const shortlisted: CandidateShot[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    const key = `${c.athlete.id}:${c.kind}`;
    if (seen.has(key) && shortlisted.length >= 10) continue;
    seen.add(key);
    shortlisted.push(c);
    if (shortlisted.length >= 18) break;
  }

  // Fine angle sweep (±0.055 rad ≈ ±3.2 deg) on top 4 attack/bank candidates to thread needles past defenders!
  const sweepBase = shortlisted.filter((c) => c.kind === 'attack' || c.kind === 'bank').slice(0, 4);
  for (const base of sweepBase) {
    for (const delta of [-0.055, 0.055]) {
      const rot = rotateVec(base.vx, base.vy, delta);
      shortlisted.push({
        athlete: base.athlete,
        vx: rot.vx,
        vy: rot.vy,
        heuristic: base.heuristic - 0.1,
        kind: base.kind,
      });
    }
  }

  let bestCand = shortlisted[0];
  let bestRollout = -Infinity;
  for (const c of shortlisted) {
    // Full 2.4s physics rollout (72 steps @ 30Hz, early-exits on goal/settle) + opponent next-turn threat check!
    const val = evaluateShotByRollout(state, team, c, 72, true) + c.heuristic * 6;
    if (val > bestRollout) {
      bestRollout = val;
      bestCand = c;
      // Early-out if we found a fast guaranteed goal!
      if (val > 2900) break;
    }
  }

  // Razor-sharp precision (±0.004 rad ≈ ±0.23 deg)
  const jittered = applyAngleJitter(bestCand.vx, bestCand.vy, 0.004);
  return { athlete: bestCand.athlete, vx: jittered.vx, vy: jittered.vy };
}
