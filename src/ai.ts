import { PITCH } from './config';
import { AthleteBody, MatchState, TeamId } from './types';

export interface AIShotDecision {
  athlete: AthleteBody;
  vx: number;
  vy: number;
}

/**
 * Computes a smart pool-style shot for the AI team (attacks toward the opponent's goal).
 */
export function computeAIShot(state: MatchState, team: TeamId): AIShotDecision | null {
  const candidates = state.athletes.filter((a) => a.team === team);
  if (candidates.length === 0) return null;

  const targetGoalX = team === 'red' ? PITCH.left - 18 : PITCH.right + 18;
  const targetGoalY = PITCH.centerY + (Math.random() - 0.5) * 80;

  const ball = state.ball;
  // Vector from ball to target goal
  const gdx = targetGoalX - ball.x;
  const gdy = targetGoalY - ball.y;
  const gDist = Math.hypot(gdx, gdy) || 1;
  const gnx = gdx / gDist;
  const gny = gdy / gDist;

  let bestScore = -Infinity;
  let bestChoice: AIShotDecision | null = null;

  for (const a of candidates) {
    // Ideal ghost-ball contact point behind the ball relative to target goal
    const contactDist = a.radius + ball.radius - 2;
    const ghostX = ball.x - gnx * contactDist;
    const ghostY = ball.y - gny * contactDist;

    const dx = ghostX - a.x;
    const dy = ghostY - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const dirX = dx / dist;
    const dirY = dy / dist;

    // Alignment between shot direction and ball-to-goal direction
    const alignment = dirX * gnx + dirY * gny;

    // Check if another athlete or bumper blocks the direct path
    let blockedPenalty = 0;
    for (const other of state.athletes) {
      if (other.id === a.id) continue;
      const ox = other.x - a.x;
      const oy = other.y - a.y;
      const proj = ox * dirX + oy * dirY;
      if (proj > 0 && proj < dist) {
        const perp = Math.abs(ox * -dirY + oy * dirX);
        if (perp < a.radius + other.radius + 6) {
          blockedPenalty += 1.4;
        }
      }
    }
    for (const bumper of state.bumpers) {
      const bx = bumper.x - a.x;
      const by = bumper.y - a.y;
      const proj = bx * dirX + by * dirY;
      if (proj > 0 && proj < dist) {
        const perp = Math.abs(bx * -dirY + by * dirX);
        if (perp < a.radius + bumper.radius + 4) {
          blockedPenalty += 1.1;
        }
      }
    }

    // Prefer good alignment, closer distance, strong power/mass
    const distScore = 1 - Math.min(1, dist / 950);
    const powerScore = a.profile.maxSpeed / 1200;
    const score = alignment * 2.2 + distScore * 1.1 + powerScore * 0.45 - blockedPenalty;

    if (score > bestScore) {
      bestScore = score;
      // Add slight natural imperfection so AI feels fun & beatable
      const jitterAngle = (Math.random() - 0.5) * 0.08;
      const cos = Math.cos(jitterAngle);
      const sin = Math.sin(jitterAngle);
      const finalDirX = dirX * cos - dirY * sin;
      const finalDirY = dirX * sin + dirY * cos;

      const powerFactor = Math.min(1, Math.max(0.55, dist / 460 + 0.35));
      const speed = a.profile.maxSpeed * powerFactor;
      bestChoice = {
        athlete: a,
        vx: finalDirX * speed,
        vy: finalDirY * speed,
      };
    }
  }

  // Fallback if all shots have poor alignment: hit ball toward center/away from own goal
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
    const speed = closest.profile.maxSpeed * 0.85;
    return {
      athlete: closest,
      vx: (dx / d) * speed,
      vy: (dy / d) * speed,
    };
  }

  return bestChoice;
}
