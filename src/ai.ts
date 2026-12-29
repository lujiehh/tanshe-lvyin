import { PITCH } from './config';
import { stepPhysics } from './physics';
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
  kind: 'attack' | 'bank' | 'clear' | 'block';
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

function applyAngleJitter(vx: number, vy: number, maxHalfRad: number): { vx: number; vy: number } {
  if (maxHalfRad <= 0) return { vx, vy };
  const jitter = (Math.random() - 0.5) * 2 * maxHalfRad;
  const cos = Math.cos(jitter);
  const sin = Math.sin(jitter);
  return {
    vx: vx * cos - vy * sin,
    vy: vx * sin + vy * cos,
  };
}

/**
 * Easy AI: Original straight ghost-ball pool heuristic with noticeable human-like jitter.
 */
function computeEasyShot(state: MatchState, team: TeamId): AIShotDecision | null {
  const candidates = state.athletes.filter((a) => a.team === team);
  if (candidates.length === 0) return null;

  const targetGoalX = team === 'red' ? PITCH.left - 18 : PITCH.right + 18;
  const targetGoalY = PITCH.centerY + (Math.random() - 0.5) * 90;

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
      const powerFactor = Math.min(0.95, Math.max(0.52, dist / 480 + 0.32));
      const speed = a.profile.maxSpeed * powerFactor;
      const jittered = applyAngleJitter(dirX * speed, dirY * speed, 0.065);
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
    const speed = closest.profile.maxSpeed * 0.82;
    return { athlete: closest, vx: (dx / d) * speed, vy: (dy / d) * speed };
  }

  return bestChoice;
}

/**
 * Generates tactical candidate shots for Normal (Attack + Defense/Clearance/Blocking)
 * and Hard (+ Bank Shots off top/bottom cushions).
 */
function buildTacticalCandidates(
  state: MatchState,
  team: TeamId,
  includeBankShots: boolean
): CandidateShot[] {
  const athletes = state.athletes.filter((a) => a.team === team);
  const ball = state.ball;
  const attackDir = team === 'red' ? -1 : 1; // Red attacks left (-x), Blue attacks right (+x)
  const targetGoalX = team === 'red' ? PITCH.left - 18 : PITCH.right + 18;
  const ownGoalX = team === 'red' ? PITCH.right : PITCH.left;

  // Measure defensive danger (0 = safe, 1 = ball right in front of own goal)
  const distBallToOwnGoal = Math.hypot(ball.x - ownGoalX, ball.y - PITCH.centerY);
  const inDangerZone = distBallToOwnGoal < 330;
  const highDanger = distBallToOwnGoal < 210;

  const out: CandidateShot[] = [];

  // 1. Direct Attack Shots (aim at 3 points across opponent goal mouth)
  const aimYs = [PITCH.centerY, PITCH.centerY - 54, PITCH.centerY + 54];
  for (const a of athletes) {
    for (const aimY of aimYs) {
      const gdx = targetGoalX - ball.x;
      const gdy = aimY - ball.y;
      const gDist = Math.hypot(gdx, gdy) || 1;
      const gnx = gdx / gDist;
      const gny = gdy / gDist;

      const contactDist = a.radius + ball.radius - 1.5;
      const ghostX = ball.x - gnx * contactDist;
      const ghostY = ball.y - gny * contactDist;

      const dx = ghostX - a.x;
      const dy = ghostY - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      const dirX = dx / dist;
      const dirY = dy / dist;

      const alignment = dirX * gnx + dirY * gny;
      if (alignment < 0.15) continue; // Avoid hitting ball backward / own-goal risk

      const blocked = pathBlockedPenalty(state, a, ghostX, ghostY, true);
      const distScore = 1 - Math.min(1, dist / 950);
      const strikeScore = (a.profile.maxSpeed * a.profile.ballStrikeBonus) / 1300;
      const score = alignment * 2.5 + distScore * 1.05 + strikeScore * 0.55 - blocked;

      const powerFactor = Math.min(1, Math.max(0.62, dist / 420 + 0.42));
      const speed = a.profile.maxSpeed * powerFactor;
      out.push({
        athlete: a,
        vx: dirX * speed,
        vy: dirY * speed,
        heuristic: score,
        kind: 'attack',
      });
    }
  }

  // 2. Defensive Clearance Shots (when ball is in own defensive third, clear it away from own goal!)
  if (inDangerZone) {
    const clearTargets = [
      { x: PITCH.centerX + attackDir * 240, y: PITCH.top + 85 },
      { x: PITCH.centerX + attackDir * 240, y: PITCH.bottom - 85 },
      { x: PITCH.centerX + attackDir * 300, y: PITCH.centerY },
    ];
    for (const a of athletes) {
      for (const ct of clearTargets) {
        const cdx = ct.x - ball.x;
        const cdy = ct.y - ball.y;
        const cDist = Math.hypot(cdx, cdy) || 1;
        const cnx = cdx / cDist;
        const cny = cdy / cDist;

        const contactDist = a.radius + ball.radius - 1.5;
        const ghostX = ball.x - cnx * contactDist;
        const ghostY = ball.y - cny * contactDist;
        // Skip if ghost point is inside/behind own goal wall out of reach
        if (ghostX < PITCH.left - 35 || ghostX > PITCH.right + 35) continue;

        const dx = ghostX - a.x;
        const dy = ghostY - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        const dirX = dx / dist;
        const dirY = dy / dist;
        const alignment = dirX * cnx + dirY * cny;
        if (alignment < 0.25) continue;

        // Extra check: ensure shot direction does NOT push ball closer to own goal
        const towardOwnGoal = (ownGoalX - ball.x) * dirX;
        if (towardOwnGoal > 20) continue;

        const blocked = pathBlockedPenalty(state, a, ghostX, ghostY, true);
        const distScore = 1 - Math.min(1, dist / 800);
        const dangerBonus = highDanger ? 1.75 : 0.85;
        const massBonus = (a.profile.mass / 2.85) * 0.4;
        const score = alignment * 2.1 + distScore * 1.15 + massBonus + dangerBonus - blocked;

        const speed = a.profile.maxSpeed * Math.min(1, Math.max(0.75, dist / 360 + 0.55));
        out.push({
          athlete: a,
          vx: dirX * speed,
          vy: dirY * speed,
          heuristic: score,
          kind: 'clear',
        });
      }
    }

    // 3. Goal-Line Blocking / Screening (park heavy defender/tank between ball and own goal!)
    const bxToOwn = ownGoalX - ball.x;
    const byToOwn = PITCH.centerY - ball.y;
    const bDist = Math.hypot(bxToOwn, byToOwn) || 1;
    // Place blocker ~55% of the way from ball to own goal, clamped safely in front of goal line
    const screenFrac = Math.min(0.62, Math.max(0.35, 1 - 75 / bDist));
    const blockX = Math.max(
      PITCH.left + 44,
      Math.min(PITCH.right - 44, ball.x + bxToOwn * screenFrac)
    );
    const blockY = Math.max(
      PITCH.goalTop + 26,
      Math.min(PITCH.goalBottom - 26, ball.y + byToOwn * screenFrac)
    );

    for (const a of athletes) {
      // Only consider moving a defender/tank/midfielder who isn't already sitting right there
      const dx = blockX - a.x;
      const dy = blockY - a.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 28) continue;
      const dirX = dx / dist;
      const dirY = dy / dist;

      // Avoid accidentally hitting the ball into our own goal while rushing to block
      const blocked = pathBlockedPenalty(state, a, blockX, blockY, false);
      if (blocked > 0.8) continue;

      // Estimate velocity needed to slide and stop near (blockX, blockY): v ≈ dist * drag
      const neededSpeed = Math.min(a.profile.maxSpeed * 0.92, Math.max(140, dist * a.drag * 1.05));
      const massPref = a.profile.mass / 2.85; // Strongly prefer Tank / Defender for blocking
      const score = (highDanger ? 2.1 : 1.1) + massPref * 0.9 + (1 - Math.min(1, dist / 650)) * 0.7 - blocked;
      out.push({
        athlete: a,
        vx: dirX * neededSpeed,
        vy: dirY * neededSpeed,
        heuristic: score,
        kind: 'block',
      });
    }
  }

  // 4. Hard Mode Only: Cushion Bank Shots (mirror opponent goal across Top & Bottom touchlines!)
  if (includeBankShots) {
    const mirrorTopGoalY = 2 * (PITCH.top + ball.radius) - PITCH.centerY;
    const mirrorBotGoalY = 2 * (PITCH.bottom - ball.radius) - PITCH.centerY;
    const bankTargets = [
      { x: targetGoalX, y: mirrorTopGoalY },
      { x: targetGoalX, y: mirrorBotGoalY },
    ];

    for (const a of athletes) {
      for (const bt of bankTargets) {
        const bdx = bt.x - ball.x;
        const bdy = bt.y - ball.y;
        const bDist = Math.hypot(bdx, bdy) || 1;
        const bnx = bdx / bDist;
        const bny = bdy / bDist;

        const contactDist = a.radius + ball.radius - 1.5;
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
        if (alignment < 0.35) continue;

        const blocked = pathBlockedPenalty(state, a, ghostX, ghostY, true);
        const distScore = 1 - Math.min(1, dist / 900);
        const score = alignment * 2.35 + distScore * 0.95 + (a.profile.maxSpeed / 1200) * 0.5 - blocked;
        const speed = a.profile.maxSpeed * Math.min(1, Math.max(0.78, dist / 350 + 0.52));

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
        if (dist > 880) continue;
        const dirX = dx / dist;
        const dirY = dy / dist;
        // Prefer shots where athlete approaches ball from behind toward opponent goal
        const approachX = (targetGoalX - ball.x) * (ball.x - a.x);
        if (approachX < 0) continue;
        const speed = a.profile.maxSpeed * Math.min(1, Math.max(0.82, dist / 360 + 0.5));
        out.push({
          athlete: a,
          vx: dirX * speed,
          vy: dirY * speed,
          heuristic: 1.5 + (a.profile.restitution > 1 ? 0.55 : 0) + (1 - Math.min(1, dist / 900)) * 0.7,
          kind: 'bank',
        });
      }
    }
  }

  return out;
}

/**
 * Lightweight clone of MatchState for fast headless physics rollout evaluation in Hard mode.
 */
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
 * Simulates a candidate shot forward for ~1.15s using the real physics engine
 * and scores the resulting board state.
 */
function evaluateShotByRollout(state: MatchState, team: TeamId, cand: CandidateShot): number {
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
  let minBallDistToTarget = initDistToTarget;
  let touchedBall = false;

  const dt = 1 / 30;
  for (let step = 0; step < 36; step++) {
    const events = stepPhysics(sim, dt);
    for (const ev of events) {
      if (ev.type === 'goal') {
        if (ev.team === team) scoredForUs = true;
        else if (ev.team === oppTeam) scoredAgainstUs = true;
      } else if (ev.type === 'kick' || ev.type === 'heavy_hit') {
        touchedBall = true;
      }
    }
    if (scoredForUs || scoredAgainstUs) break;

    const dTarget = Math.hypot(sim.ball.x - targetGoalX, sim.ball.y - PITCH.centerY);
    if (dTarget < minBallDistToTarget) minBallDistToTarget = dTarget;
  }

  if (scoredForUs) return 2000;
  if (scoredAgainstUs) return -3000;

  const finalDistToTarget = Math.hypot(sim.ball.x - targetGoalX, sim.ball.y - PITCH.centerY);
  const finalDistToOwn = Math.hypot(sim.ball.x - ownGoalX, sim.ball.y - PITCH.centerY);

  // Reward advancing ball toward opponent goal & moving it out of own danger zone
  let score = (initDistToTarget - finalDistToTarget) * 1.15;
  score += (initDistToTarget - minBallDistToTarget) * 0.45;
  if (initDistToOwn < 300) {
    score += (finalDistToOwn - initDistToOwn) * 1.35;
  }
  if (finalDistToOwn < 180) {
    score -= (180 - finalDistToOwn) * 1.8;
  }

  // Reward defensive screening: count our athletes standing between final ball and own goal
  const bx = ownGoalX - sim.ball.x;
  const by = PITCH.centerY - sim.ball.y;
  const bDist = Math.hypot(bx, by) || 1;
  if (bDist < 420) {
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
          score += 55 + a.profile.mass * 18;
        }
      }
    }
  }

  if (!touchedBall && cand.kind !== 'block') {
    score -= 120;
  }

  return score;
}

/**
 * Computes a shot for the AI team according to selected difficulty:
 * - easy:   Basic straight ghost-ball attack with human-like error
 * - normal: Accurate attack + defensive clearances + goal-line blocking
 * - hard:   Normal + cushion bank shots + real physics rollout selection
 */
export function computeAIShot(
  state: MatchState,
  team: TeamId,
  difficulty: AIDifficulty = state.aiDifficulty ?? 'normal'
): AIShotDecision | null {
  if (difficulty === 'easy') {
    return computeEasyShot(state, team);
  }

  const includeBank = difficulty === 'hard';
  const candidates = buildTacticalCandidates(state, team, includeBank);

  if (candidates.length === 0) {
    return computeEasyShot(state, team);
  }

  // Sort by heuristic descending
  candidates.sort((a, b) => b.heuristic - a.heuristic);

  if (difficulty === 'normal') {
    // Pick best heuristic candidate, but run a quick 1-shot safety rollout on top 4 to prevent own-goals!
    const topN = candidates.slice(0, 4);
    let chosen = topN[0];
    for (const c of topN) {
      const simScore = evaluateShotByRollout(state, team, c);
      if (simScore > -1500) {
        chosen = c;
        break;
      }
    }
    const jittered = applyAngleJitter(chosen.vx, chosen.vy, 0.032);
    return { athlete: chosen.athlete, vx: jittered.vx, vy: jittered.vy };
  }

  // Hard mode: evaluate top 10 diverse candidates (attack + bank + clear + block) via real physics rollout!
  const shortlisted: CandidateShot[] = [];
  const seenKey = new Set<string>();
  for (const c of candidates) {
    const key = `${c.athlete.id}:${c.kind}`;
    if (seenKey.has(key) && shortlisted.length >= 6) continue;
    seenKey.add(key);
    shortlisted.push(c);
    if (shortlisted.length >= 12) break;
  }

  let bestCand = shortlisted[0];
  let bestRollout = -Infinity;
  for (const c of shortlisted) {
    const val = evaluateShotByRollout(state, team, c) + c.heuristic * 8;
    if (val > bestRollout) {
      bestRollout = val;
      bestCand = c;
    }
  }

  // Very tight precision (±0.012 rad ≈ ±0.7 deg)
  const jittered = applyAngleJitter(bestCand.vx, bestCand.vy, 0.012);
  return { athlete: bestCand.athlete, vx: jittered.vx, vy: jittered.vy };
}
