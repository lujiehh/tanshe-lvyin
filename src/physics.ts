import { BALL_CONFIG, PITCH, RULES } from './config';
import { AthleteBody, BallBody, MatchState, PhysicsEvent } from './types';

interface CircleBody {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  mass: number;
  invMass: number;
  restitution: number;
  isBall: boolean;
  athlete?: AthleteBody;
}

const GOAL_POSTS: Array<{ x: number; y: number }> = [
  { x: PITCH.left, y: PITCH.goalTop },
  { x: PITCH.left, y: PITCH.goalBottom },
  { x: PITCH.right, y: PITCH.goalTop },
  { x: PITCH.right, y: PITCH.goalBottom },
];

// 45-degree chamfer planes at the four pitch corners so balls never jam in corners
interface BevelPlane {
  px: number;
  py: number;
  nx: number;
  ny: number;
}

const S2 = Math.SQRT1_2;
const CORNER_BEVELS: BevelPlane[] = [
  { px: PITCH.left + PITCH.cornerBevel, py: PITCH.top, nx: S2, ny: S2 }, // top-left
  { px: PITCH.right - PITCH.cornerBevel, py: PITCH.top, nx: -S2, ny: S2 }, // top-right
  { px: PITCH.left + PITCH.cornerBevel, py: PITCH.bottom, nx: S2, ny: -S2 }, // bottom-left
  { px: PITCH.right - PITCH.cornerBevel, py: PITCH.bottom, nx: -S2, ny: -S2 }, // bottom-right
];

export function stepPhysics(state: MatchState, dt: number): PhysicsEvent[] {
  const events: PhysicsEvent[] = [];
  const substeps = 8;
  const subDt = dt / substeps;

  // Build unified circle list
  const bodies: CircleBody[] = state.athletes.map((a) => ({
    x: a.x,
    y: a.y,
    vx: a.vx,
    vy: a.vy,
    radius: a.radius,
    mass: a.mass,
    invMass: a.invMass,
    restitution: a.restitution,
    isBall: false,
    athlete: a,
  }));

  const ballNode: CircleBody = {
    x: state.ball.x,
    y: state.ball.y,
    vx: state.ball.vx,
    vy: state.ball.vy,
    radius: state.ball.radius,
    mass: state.ball.mass,
    invMass: state.ball.invMass,
    restitution: state.ball.restitution,
    isBall: true,
  };
  bodies.push(ballNode);

  let goalScored = false;

  for (let step = 0; step < substeps; step++) {
    // 1. Integrate velocities & damping
    for (const b of bodies) {
      b.x += b.vx * subDt;
      b.y += b.vy * subDt;

      const drag = b.isBall ? state.ball.drag : b.athlete!.drag;
      const damp = Math.exp(-drag * subDt);
      b.vx *= damp;
      b.vy *= damp;

      // Clamp extreme speeds to keep physics crisp
      const speedSq = b.vx * b.vx + b.vy * b.vy;
      const maxCap = b.isBall ? 1650 : 1550;
      if (speedSq > maxCap * maxCap) {
        const s = maxCap / Math.sqrt(speedSq);
        b.vx *= s;
        b.vy *= s;
      }
    }

    // 2. Circle-vs-circle collisions (athletes & ball)
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i];
        const b = bodies[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const minDist = a.radius + b.radius;
        const distSq = dx * dx + dy * dy;

        if (distSq < minDist * minDist && distSq > 1e-8) {
          const dist = Math.sqrt(distSq);
          const nx = dx / dist;
          const ny = dy / dist;
          const overlap = minDist - dist;

          const totalInvMass = a.invMass + b.invMass;
          // Positional separation
          const sepFactor = 1.0;
          a.x -= nx * overlap * (a.invMass / totalInvMass) * sepFactor;
          a.y -= ny * overlap * (a.invMass / totalInvMass) * sepFactor;
          b.x += nx * overlap * (b.invMass / totalInvMass) * sepFactor;
          b.y += ny * overlap * (b.invMass / totalInvMass) * sepFactor;

          // Relative velocity along normal
          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const velAlongNormal = rvx * nx + rvy * ny;

          if (velAlongNormal < 0) {
            let e = Math.min(1.18, Math.max(a.restitution, b.restitution));
            // Shooter / Tank ball-strike bonus
            let strikeBoost = 1.0;
            if (a.isBall && b.athlete) {
              strikeBoost = b.athlete.profile.ballStrikeBonus;
              state.ball.lastTouchedBy = b.athlete.team;
            } else if (b.isBall && a.athlete) {
              strikeBoost = a.athlete.profile.ballStrikeBonus;
              state.ball.lastTouchedBy = a.athlete.team;
            }

            const jImpulse = (-(1 + e) * velAlongNormal) / totalInvMass;
            const ix = jImpulse * nx;
            const iy = jImpulse * ny;

            a.vx -= ix * a.invMass * (a.isBall ? strikeBoost : 1);
            a.vy -= iy * a.invMass * (a.isBall ? strikeBoost : 1);
            b.vx += ix * b.invMass * (b.isBall ? strikeBoost : 1);
            b.vy += iy * b.invMass * (b.isBall ? strikeBoost : 1);

            const impactSpeed = -velAlongNormal;
            if (impactSpeed > 45) {
              const cx = a.x + nx * a.radius;
              const cy = a.y + ny * a.radius;
              const intensity = Math.min(1, impactSpeed / 780);

              const hasTank = a.athlete?.role === 'tank' || b.athlete?.role === 'tank';
              const isHeavy = (hasTank && impactSpeed > 180) || impactSpeed > 520;

              if (a.athlete) a.athlete.hitFlash = Math.max(a.athlete.hitFlash, 0.14);
              if (b.athlete) b.athlete.hitFlash = Math.max(b.athlete.hitFlash, 0.14);

              if (isHeavy) {
                events.push({
                  type: 'heavy_hit',
                  x: cx,
                  y: cy,
                  intensity: Math.max(0.55, intensity),
                  color: 0xfbbf24,
                });
              } else if (a.isBall || b.isBall) {
                events.push({
                  type: 'kick',
                  x: cx,
                  y: cy,
                  intensity,
                  color: 0xffffff,
                });
              } else {
                events.push({
                  type: 'athlete_hit',
                  x: cx,
                  y: cy,
                  intensity,
                  color: 0xe2e8f0,
                });
              }
            }
          }
        }
      }
    }

    // 3. Collisions with bumpers
    for (const b of bodies) {
      for (const bumper of state.bumpers) {
        const dx = b.x - bumper.x;
        const dy = b.y - bumper.y;
        const minDist = b.radius + bumper.radius;
        const distSq = dx * dx + dy * dy;
        if (distSq < minDist * minDist && distSq > 1e-8) {
          const dist = Math.sqrt(distSq);
          const nx = dx / dist;
          const ny = dy / dist;
          b.x = bumper.x + nx * minDist;
          b.y = bumper.y + ny * minDist;

          const vn = b.vx * nx + b.vy * ny;
          if (vn < 0) {
            const bounceMult = b.isBall ? 1.18 : Math.max(1.08, b.restitution);
            b.vx -= (1 + bounceMult) * vn * nx;
            b.vy -= (1 + bounceMult) * vn * ny;

            // Extra lively bumper kick so hits feel bouncy and fun
            const extraKick = b.isBall ? 230 : 185;
            b.vx += nx * extraKick;
            b.vy += ny * extraKick;

            bumper.pulse = 1.0;
            events.push({
              type: 'bumper',
              x: bumper.x + nx * bumper.radius,
              y: bumper.y + ny * bumper.radius,
              intensity: Math.min(1, (Math.abs(vn) + extraKick) / 680),
              color: 0xfacc15,
            });
          }
        }
      }
    }

    // 4. Collisions with goalposts (4 solid circular posts)
    for (const b of bodies) {
      for (const post of GOAL_POSTS) {
        const dx = b.x - post.x;
        const dy = b.y - post.y;
        const minDist = b.radius + PITCH.postRadius;
        const distSq = dx * dx + dy * dy;
        if (distSq < minDist * minDist && distSq > 1e-8) {
          const dist = Math.sqrt(distSq);
          const nx = dx / dist;
          const ny = dy / dist;
          b.x = post.x + nx * minDist;
          b.y = post.y + ny * minDist;

          const vn = b.vx * nx + b.vy * ny;
          if (vn < 0) {
            const e = 0.88;
            b.vx -= (1 + e) * vn * nx;
            b.vy -= (1 + e) * vn * ny;
            if (-vn > 60) {
              events.push({
                type: 'post',
                x: post.x + nx * PITCH.postRadius,
                y: post.y + ny * PITCH.postRadius,
                intensity: Math.min(1, -vn / 600),
                color: 0xf8fafc,
              });
            }
          }
        }
      }
    }

    // 5. Boundary walls, corner bevels, and goal box containment
    for (const b of bodies) {
      const wallRest = b.isBall ? 0.86 : Math.min(1.06, b.restitution * 0.92);

      // Top & bottom touchlines
      if (b.y - b.radius < PITCH.top) {
        b.y = PITCH.top + b.radius;
        if (b.vy < 0) {
          const spd = -b.vy;
          b.vy = -b.vy * wallRest;
          if (spd > 75) {
            events.push({ type: 'wall', x: b.x, y: PITCH.top, intensity: Math.min(1, spd / 700), color: 0x94a3b8 });
          }
        }
      } else if (b.y + b.radius > PITCH.bottom) {
        b.y = PITCH.bottom - b.radius;
        if (b.vy > 0) {
          const spd = b.vy;
          b.vy = -b.vy * wallRest;
          if (spd > 75) {
            events.push({ type: 'wall', x: b.x, y: PITCH.bottom, intensity: Math.min(1, spd / 700), color: 0x94a3b8 });
          }
        }
      }

      // Corner bevels (45 degrees)
      for (const bevel of CORNER_BEVELS) {
        const dist = (b.x - bevel.px) * bevel.nx + (b.y - bevel.py) * bevel.ny;
        if (dist < b.radius) {
          const pen = b.radius - dist;
          b.x += bevel.nx * pen;
          b.y += bevel.ny * pen;
          const vn = b.vx * bevel.nx + b.vy * bevel.ny;
          if (vn < 0) {
            b.vx -= (1 + wallRest) * vn * bevel.nx;
            b.vy -= (1 + wallRest) * vn * bevel.ny;
            if (-vn > 75) {
              events.push({ type: 'wall', x: b.x - bevel.nx * b.radius, y: b.y - bevel.ny * b.radius, intensity: Math.min(1, -vn / 700), color: 0x94a3b8 });
            }
          }
        }
      }

      const inGoalMouthY = b.y > PITCH.goalTop + PITCH.postRadius * 0.5 && b.y < PITCH.goalBottom - PITCH.postRadius * 0.5;

      // Left endline / Left goal box
      if (b.x - b.radius < PITCH.left) {
        if (inGoalMouthY) {
          // Both ball and athletes can enter left goal box; constrain to goal interior net
          const backWall = PITCH.left - PITCH.goalDepth + b.radius;
          if (b.x < backWall) {
            b.x = backWall;
            if (b.vx < 0) b.vx = -b.vx * (b.isBall ? 0.35 : 0.45);
          }
          if (b.y - b.radius < PITCH.goalTop) {
            b.y = PITCH.goalTop + b.radius;
            if (b.vy < 0) b.vy = -b.vy * 0.45;
          }
          if (b.y + b.radius > PITCH.goalBottom) {
            b.y = PITCH.goalBottom - b.radius;
            if (b.vy > 0) b.vy = -b.vy * 0.45;
          }
        } else {
          b.x = PITCH.left + b.radius;
          if (b.vx < 0) {
            const spd = -b.vx;
            b.vx = -b.vx * wallRest;
            if (spd > 75) {
              events.push({ type: 'wall', x: PITCH.left, y: b.y, intensity: Math.min(1, spd / 700), color: 0x94a3b8 });
            }
          }
        }
      }

      // Right endline / Right goal box
      if (b.x + b.radius > PITCH.right) {
        if (inGoalMouthY) {
          const backWall = PITCH.right + PITCH.goalDepth - b.radius;
          if (b.x > backWall) {
            b.x = backWall;
            if (b.vx > 0) b.vx = -b.vx * (b.isBall ? 0.35 : 0.45);
          }
          if (b.y - b.radius < PITCH.goalTop) {
            b.y = PITCH.goalTop + b.radius;
            if (b.vy < 0) b.vy = -b.vy * 0.45;
          }
          if (b.y + b.radius > PITCH.goalBottom) {
            b.y = PITCH.goalBottom - b.radius;
            if (b.vy > 0) b.vy = -b.vy * 0.45;
          }
        } else {
          b.x = PITCH.right - b.radius;
          if (b.vx > 0) {
            const spd = b.vx;
            b.vx = -b.vx * wallRest;
            if (spd > 75) {
              events.push({ type: 'wall', x: PITCH.right, y: b.y, intensity: Math.min(1, spd / 700), color: 0x94a3b8 });
            }
          }
        }
      }
    }

    // 6. Speed-boost pickups (athletes only)
    for (const b of bodies) {
      if (b.isBall || !b.athlete) continue;
      const spd = Math.hypot(b.vx, b.vy);
      if (spd < 30) continue;

      for (const pickup of state.pickups) {
        if (!pickup.active) continue;
        const dx = b.x - pickup.x;
        const dy = b.y - pickup.y;
        const hitDist = b.radius + pickup.radius;
        if (dx * dx + dy * dy <= hitDist * hitDist) {
          pickup.active = false;
          const dirX = b.vx / spd;
          const dirY = b.vy / spd;
          b.vx += dirX * RULES.boostImpulse;
          b.vy += dirY * RULES.boostImpulse;
          b.athlete.boostedTimer = 0.85;
          events.push({
            type: 'boost',
            x: pickup.x,
            y: pickup.y,
            intensity: 1,
            team: b.athlete.team,
            color: 0x22d3ee,
            athleteId: b.athlete.id,
          });
        }
      }
    }

    // 7. Goal detection (only trigger once per stepPhysics call)
    if (!goalScored && state.phase === 'moving') {
      const inMouth = ballNode.y > PITCH.goalTop && ballNode.y < PITCH.goalBottom;
      if (inMouth && ballNode.x < PITCH.left - BALL_CONFIG.radius * 0.35) {
        goalScored = true;
        events.push({
          type: 'goal',
          x: PITCH.left,
          y: ballNode.y,
          intensity: 1,
          team: 'red', // Red scores in Left goal
        });
      } else if (inMouth && ballNode.x > PITCH.right + BALL_CONFIG.radius * 0.35) {
        goalScored = true;
        events.push({
          type: 'goal',
          x: PITCH.right,
          y: ballNode.y,
          intensity: 1,
          team: 'blue', // Blue scores in Right goal
        });
      }
    }
  }

  // Write back updated positions & velocities
  for (let i = 0; i < state.athletes.length; i++) {
    const a = state.athletes[i];
    const b = bodies[i];
    a.x = b.x;
    a.y = b.y;
    a.vx = b.vx;
    a.vy = b.vy;
    const spd = Math.hypot(a.vx, a.vy);
    if (spd > 15) {
      a.angle = Math.atan2(a.vy, a.vx);
    }
    if (a.boostedTimer > 0) a.boostedTimer = Math.max(0, a.boostedTimer - dt);
    if (a.hitFlash > 0) a.hitFlash = Math.max(0, a.hitFlash - dt);
  }

  state.ball.x = ballNode.x;
  state.ball.y = ballNode.y;
  state.ball.vx = ballNode.vx;
  state.ball.vy = ballNode.vy;
  const ballSpd = Math.hypot(state.ball.vx, state.ball.vy);
  state.ball.spinAngle += (ballSpd * dt) / state.ball.radius;

  // Decay bumper pulses
  for (const bumper of state.bumpers) {
    if (bumper.pulse > 0) {
      bumper.pulse = Math.max(0, bumper.pulse - dt * 4.2);
    }
  }

  return events;
}

export function areBodiesSettled(state: MatchState): boolean {
  const threshSq = RULES.settleSpeedThreshold * RULES.settleSpeedThreshold;
  if (state.ball.vx * state.ball.vx + state.ball.vy * state.ball.vy > threshSq) {
    return false;
  }
  for (const a of state.athletes) {
    if (a.vx * a.vx + a.vy * a.vy > threshSq) {
      return false;
    }
  }
  return true;
}

export function stopAllBodies(state: MatchState): void {
  state.ball.vx = 0;
  state.ball.vy = 0;
  for (const a of state.athletes) {
    a.vx = 0;
    a.vy = 0;
  }
}

export interface AimPreviewResult {
  points: Array<{ x: number; y: number }>;
  hitTarget: { x: number; y: number; radius: number; isBall: boolean } | null;
}

export function predictAimTrajectory(
  state: MatchState,
  shooter: AthleteBody,
  dirX: number,
  dirY: number,
  powerRatio: number
): AimPreviewResult {
  const maxDist = shooter.profile.aimPreviewLength * (0.35 + 0.65 * powerRatio);
  const maxBounces = shooter.profile.aimPreviewBounces;
  const stepSize = 8;

  const points: Array<{ x: number; y: number }> = [{ x: shooter.x, y: shooter.y }];
  let x = shooter.x;
  let y = shooter.y;
  let vx = dirX;
  let vy = dirY;
  let traveled = 0;
  let bounces = 0;
  let hitTarget: AimPreviewResult['hitTarget'] = null;

  const r = shooter.radius;

  while (traveled < maxDist) {
    x += vx * stepSize;
    y += vy * stepSize;
    traveled += stepSize;

    // Check ball collision first
    const bdx = x - state.ball.x;
    const bdy = y - state.ball.y;
    const bMin = r + state.ball.radius;
    if (bdx * bdx + bdy * bdy <= bMin * bMin) {
      points.push({ x, y });
      hitTarget = {
        x: state.ball.x,
        y: state.ball.y,
        radius: state.ball.radius,
        isBall: true,
      };
      break;
    }

    // Check other athletes
    let hitOther = false;
    for (const a of state.athletes) {
      if (a.id === shooter.id) continue;
      const adx = x - a.x;
      const ady = y - a.y;
      const aMin = r + a.radius;
      if (adx * adx + ady * ady <= aMin * aMin) {
        points.push({ x, y });
        hitTarget = { x: a.x, y: a.y, radius: a.radius, isBall: false };
        hitOther = true;
        break;
      }
    }
    if (hitOther) break;

    // Check bumpers
    for (const bumper of state.bumpers) {
      const dx = x - bumper.x;
      const dy = y - bumper.y;
      const minD = r + bumper.radius;
      if (dx * dx + dy * dy <= minD * minD) {
        const d = Math.hypot(dx, dy) || 1;
        const nx = dx / d;
        const ny = dy / d;
        points.push({ x, y });
        if (bounces >= maxBounces) {
          traveled = maxDist;
          break;
        }
        const dot = vx * nx + vy * ny;
        vx -= 2 * dot * nx;
        vy -= 2 * dot * ny;
        x = bumper.x + nx * (minD + 1);
        y = bumper.y + ny * (minD + 1);
        bounces++;
        break;
      }
    }

    // Check walls (allowing trajectory to enter goal box through goal mouth)
    let bounced = false;
    const inGoalMouthY = y > PITCH.goalTop + PITCH.postRadius * 0.5 && y < PITCH.goalBottom - PITCH.postRadius * 0.5;
    if (y - r < PITCH.top) {
      y = PITCH.top + r;
      vy = Math.abs(vy);
      bounced = true;
    } else if (y + r > PITCH.bottom) {
      y = PITCH.bottom - r;
      vy = -Math.abs(vy);
      bounced = true;
    }
    if (x - r < PITCH.left) {
      if (inGoalMouthY) {
        const backWall = PITCH.left - PITCH.goalDepth + r;
        if (x < backWall) {
          x = backWall;
          vx = Math.abs(vx);
          bounced = true;
        }
        if (y - r < PITCH.goalTop) {
          y = PITCH.goalTop + r;
          vy = Math.abs(vy);
          bounced = true;
        } else if (y + r > PITCH.goalBottom) {
          y = PITCH.goalBottom - r;
          vy = -Math.abs(vy);
          bounced = true;
        }
      } else {
        x = PITCH.left + r;
        vx = Math.abs(vx);
        bounced = true;
      }
    } else if (x + r > PITCH.right) {
      if (inGoalMouthY) {
        const backWall = PITCH.right + PITCH.goalDepth - r;
        if (x > backWall) {
          x = backWall;
          vx = -Math.abs(vx);
          bounced = true;
        }
        if (y - r < PITCH.goalTop) {
          y = PITCH.goalTop + r;
          vy = Math.abs(vy);
          bounced = true;
        } else if (y + r > PITCH.goalBottom) {
          y = PITCH.goalBottom - r;
          vy = -Math.abs(vy);
          bounced = true;
        }
      } else {
        x = PITCH.right - r;
        vx = -Math.abs(vx);
        bounced = true;
      }
    }

    if (bounced) {
      points.push({ x, y });
      bounces++;
      if (bounces > maxBounces) break;
    }
  }

  points.push({ x, y });
  return { points, hitTarget };
}
