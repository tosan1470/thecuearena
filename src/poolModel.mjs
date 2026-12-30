// Shared table geometry, physics, and 8-ball rules. No browser or server dependencies.
const TURN_SECONDS = 30;
const SIZE = 32;
const R = SIZE / 2 - 2; // ball radius used by physics
const groupOf = (n) => (n === 8 ? "eight" : n <= 7 ? "solids" : "stripes");

// Pool physics in table pixels. The 820px playing length represents a 2.54m
// (9-foot) playing surface. Values are approximate equipment calibration,
// with separate cloth sliding, rolling, ball impact and cushion response.
// Reference: https://drdavepoolinfo.com/faq/physics/physical-properties/
const PX_PER_METRE = 820 / 2.54;
const GRAVITY = 9.81 * PX_PER_METRE;
const SLIDE_DECEL = 0.20 * GRAVITY;
const ROLL_DECEL = 0.015 * GRAVITY;
const BALL_RESTITUTION = 0.96;
const BALL_FRICTION = 0.05;
const RAIL_RESTITUTION = 0.76;
const RAIL_FRICTION = 0.14;
const SPIN_DECEL = 10 * R;
const STOP_VEL = 0.65;       // subpixel motion only
const PHYSICS_DT = 1 / 480;
const MAX_SHOT_SPEED = 1650;
const MAX_BREAK_SPEED = 2350;
const AIM_DEAD = 30;          // ignore the area where a tiny drag can flip the cue
const AIM_RESPONSE = 0.042;   // seconds; responsive, frame-rate independent smoothing
const AIM_MAX_RATE = 10;      // radians per second; prevents sudden angle jumps
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const angleDifference = (from, to) => wrapAngle(to - from);
const CUE_LUNGE_TIME = 0.115;
const CUE_FADE_TIME = 0.16;
const MIN_POWER = 2;
const POCKET_RADIUS = 22;
const CORNER_POCKET_BACK = 3;
const SIDE_POCKET_BACK = 10;
// Pocketing requires a ball actually crossing an open cushion mouth.
// These are ball-centre clearances; the visual opening has radius 19.
const POCKET_DROP_RADIUS = POCKET_RADIUS - 3;
const SIDE_MOUTH_HALF = 14;
const CORNER_MOUTH = 36; // angled path through a corner jaw
const POCKET_PLACEMENT_CLEARANCE = 31;
const POCKET_DROP_TIME = 0.13;
const BALL_GAP = 2 * R + 0.6;
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const shotSpeed = (power, isBreak) =>
  (isBreak ? MAX_BREAK_SPEED : MAX_SHOT_SPEED) * Math.pow(clamp(power / 100, 0, 1), 1.15);

// rx, ry represent the surface speed associated with horizontal angular
// velocity; when v == r, the ball is rolling without slipping. A solid
// sphere has I = 2/5 mR², so friction changes r by 2.5 times the impulse/m.
function resetMotion(b) {
  b.vx = b.vy = b.rx = b.ry = b.side = 0;
}
function stepCloth(b, dt) {
  const sx = b.vx - b.rx, sy = b.vy - b.ry;
  const slip = Math.hypot(sx, sy);
  let remaining = dt;
  if (slip > 1e-8) {
    const slideTime = Math.min(dt, slip / (3.5 * SLIDE_DECEL));
    const dv = SLIDE_DECEL * slideTime;
    const ix = sx / slip * dv, iy = sy / slip * dv;
    b.vx -= ix; b.vy -= iy;
    b.rx += 2.5 * ix; b.ry += 2.5 * iy;
    remaining -= slideTime;
  }
  if (remaining > 1e-10) {
    const speed = Math.hypot(b.vx, b.vy);
    const next = Math.max(0, speed - ROLL_DECEL * remaining);
    const k = speed > 0 ? next / speed : 0;
    b.vx *= k; b.vy *= k;
    b.rx = b.vx; b.ry = b.vy;
  }
  // Don't kill a temporarily stationary cue ball with residual draw/follow.
  if (Math.hypot(b.vx, b.vy) <= STOP_VEL &&
      Math.hypot(b.rx, b.ry) <= STOP_VEL) {
    b.vx = b.vy = b.rx = b.ry = 0;
  }
  b.side = Math.sign(b.side) * Math.max(0, Math.abs(b.side) - SPIN_DECEL * dt);
}
function isResting(b) {
  return b.vx === 0 && b.vy === 0 && b.rx === 0 && b.ry === 0;
}
// Equal-mass circular contact: normal impulse transfers momentum along the
// actual line of centres; tangent impulse is limited by contact friction.
// No axis-dependent collision response or extra energy from overlap repair.
function collideBalls(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const d2 = dx * dx + dy * dy, diameter = 2 * R;
  if (d2 >= diameter * diameter) return 0;
  const d = Math.sqrt(d2);
  const nx = d > 1e-8 ? dx / d : 1, ny = d > 1e-8 ? dy / d : 0;
  const tx = -ny, ty = nx;
  const overlap = (diameter - d) * 0.5;
  a.x -= nx * overlap; a.y -= ny * overlap;
  b.x += nx * overlap; b.y += ny * overlap;
  const closing = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
  if (closing <= 0) return 0;
  const jn = (1 + BALL_RESTITUTION) * closing * 0.5;
  const tangentSlip = (a.vx - b.vx) * tx + (a.vy - b.vy) * ty + a.side + b.side;
  const jt = clamp(tangentSlip / 7, -BALL_FRICTION * jn, BALL_FRICTION * jn);
  a.vx -= jn * nx + jt * tx; a.vy -= jn * ny + jt * ty;
  b.vx += jn * nx + jt * tx; b.vy += jn * ny + jt * ty;
  a.side -= 2.5 * jt; b.side -= 2.5 * jt;
  return closing;
}
// Cushion normal restitution and a bounded tangential impulse. Side spin
// can alter the rebound angle, but friction cannot add kinetic energy.
function cushionBounce(b, nx, ny) {
  const vn = b.vx * nx + b.vy * ny;
  if (vn >= 0) return 0;
  const tx = -ny, ty = nx, normalImpulse = -(1 + RAIL_RESTITUTION) * vn;
  const vt = b.vx * tx + b.vy * ty;
  const jt = clamp(-(vt - b.side) / 3.5, -RAIL_FRICTION * normalImpulse, RAIL_FRICTION * normalImpulse);
  b.vx += normalImpulse * nx + jt * tx;
  b.vy += normalImpulse * ny + jt * ty;
  b.side -= 2.5 * jt;
  return -vn;
}


export { TURN_SECONDS, SIZE, R, groupOf, PX_PER_METRE, GRAVITY, SLIDE_DECEL, ROLL_DECEL, BALL_RESTITUTION, BALL_FRICTION, RAIL_RESTITUTION, RAIL_FRICTION, SPIN_DECEL, STOP_VEL, PHYSICS_DT, MAX_SHOT_SPEED, MAX_BREAK_SPEED, AIM_DEAD, AIM_RESPONSE, AIM_MAX_RATE, wrapAngle, angleDifference, CUE_LUNGE_TIME, CUE_FADE_TIME, MIN_POWER, POCKET_RADIUS, CORNER_POCKET_BACK, SIDE_POCKET_BACK, POCKET_DROP_RADIUS, SIDE_MOUTH_HALF, CORNER_MOUTH, POCKET_PLACEMENT_CLEARANCE, POCKET_DROP_TIME, BALL_GAP, clamp, shotSpeed, resetMotion, stepCloth, isResting, collideBalls, cushionBounce };

export function setTableGeometry(table) {
  table.tX = 500; table.tY = 300; table.tW = 820; table.tH = 440;
  table.left = table.tX - table.tW / 2;
  table.right = table.tX + table.tW / 2;
  table.top = table.tY - table.tH / 2;
  table.bottom = table.tY + table.tH / 2;
  table.headX = table.left + table.tW * 0.25;
  table.footX = table.left + table.tW * 0.65;
  table.pocketPositions = [
    { x: table.left - CORNER_POCKET_BACK, y: table.top - CORNER_POCKET_BACK, sx: -1, sy: -1 },
    { x: table.tX, y: table.top - SIDE_POCKET_BACK, sx: 0, sy: -1 },
    { x: table.right + CORNER_POCKET_BACK, y: table.top - CORNER_POCKET_BACK, sx: 1, sy: -1 },
    { x: table.left - CORNER_POCKET_BACK, y: table.bottom + CORNER_POCKET_BACK, sx: -1, sy: 1 },
    { x: table.tX, y: table.bottom + SIDE_POCKET_BACK, sx: 0, sy: 1 },
    { x: table.right + CORNER_POCKET_BACK, y: table.bottom + CORNER_POCKET_BACK, sx: 1, sy: 1 },
  ];
}

export function rackBalls(table, makeBall) {
  table.cueBall = makeBall(0, table.headX, table.tY);
  table.balls = [];
  const order = [1, 9, 2, 10, 8, 3, 11, 4, 12, 5, 13, 6, 14, 7, 15];
  let idx = 0;
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col <= row; col++) {
      const num = order[idx++];
      table.balls.push(makeBall(num,
        table.footX + row * BALL_GAP * 0.866,
        table.tY + (col - row / 2) * BALL_GAP));
    }
  }
}

// Receiver supplies the ball display adapter, sound, turn-clock and UI hooks.
export const poolModel = {
  resetBall(b, x, y) {
    resetMotion(b);
    b.setPosition(x, y).setScale(1).setAlpha(1).setActive(true).setVisible(true);
  }
  ,
  
  targetHint(p) {
    const t = this.playerType[p];
    if (!t) return "";
    const left = this.balls.filter((b) => b.active && groupOf(b.num) === t).length;
    return left === 0 ? " — shoot the 8-ball" : ` (${t})`;
  }
  ,
  
  isSpotValid(x, y, ignore = this.cueBall, zone = this.placeZone) {
    const m = R + 2;
    if (x < this.left + m || x > this.right - m || y < this.top + m || y > this.bottom - m) return false;
    if (zone && x > zone.maxX) return false;
    if (this.pocketPositions.some((p) => Math.hypot(x - p.x, y - p.y) < POCKET_PLACEMENT_CLEARANCE)) return false;
    return ![this.cueBall, ...this.balls].some(
      (b) => b !== ignore && b.active && Math.hypot(b.x - x, b.y - y) < SIZE
    );
  }
  ,
  
  findSpot(x, y, ignore = this.cueBall, zone = this.placeZone) {
    if (this.isSpotValid(x, y, ignore, zone)) return { x, y };
    for (let rad = 8; rad < 500; rad += 8)
      for (let a = 0; a < 360; a += 15) {
        const px = x + Math.cos((a * Math.PI) / 180) * rad;
        const py = y + Math.sin((a * Math.PI) / 180) * rad;
        if (this.isSpotValid(px, py, ignore, zone)) return { x: px, y: py };
      }
    return { x, y };
  }
  ,
  
  rayEntry(cx, cy, nx, ny, x, y, radius) {
    const dx = x - cx, dy = y - cy;
    const along = dx * nx + dy * ny;
    if (along <= 0) return Infinity;
    const across = dx * ny - dy * nx;
    if (Math.abs(across) > radius) return Infinity;
    return Math.max(0, along - Math.sqrt(Math.max(0, radius * radius - across * across)));
  }
  ,
  
  pocketEntry(b) {
    if (!b.active) return null;
    // A ball safely on the felt is never pocketed by proximity alone.
    const left = b.x < this.left + R, right = b.x > this.right - R;
    const top = b.y < this.top + R, bottom = b.y > this.bottom - R;
    if (!left && !right && !top && !bottom) return null;
    const speed = Math.hypot(b.vx, b.vy);
    if (speed <= STOP_VEL) return null;
    const nx = b.vx / speed, ny = b.vy / speed;
  
    for (const p of this.pocketPositions) {
      const crossX = (p.sx === -1 && left && b.vx < 0) ||
        (p.sx === 1 && right && b.vx > 0);
      const crossY = (p.sy === -1 && top && b.vy < 0) ||
        (p.sy === 1 && bottom && b.vy > 0);
      let open = false;
      if (p.sx === 0) {
        open = crossY && Math.abs(b.x - p.x) <= SIDE_MOUTH_HALF;
      } else {
        const nearX = p.sx === -1 ? b.x <= this.left + CORNER_MOUTH : b.x >= this.right - CORNER_MOUTH;
        const nearY = p.sy === -1 ? b.y <= this.top + CORNER_MOUTH : b.y >= this.bottom - CORNER_MOUTH;
        open = (crossX && nearY) || (crossY && nearX);
      }
      // A grazing ball headed along or away from the opening rebounds
      // from the rail instead of being swallowed by an invisible radius.
      if (open && Number.isFinite(this.rayEntry(b.x, b.y, nx, ny, p.x, p.y, POCKET_DROP_RADIUS))) return p;
    }
    return null;
  }
  ,
  
  checkPocket(b) {
    const pocket = this.pocketEntry(b);
    if (!pocket) return false;
    const speed = Math.hypot(b.vx, b.vy);
    const distance = Math.hypot(pocket.x - b.x, pocket.y - b.y);
    this.pocketDrops.push({
      ball: b, x: b.x, y: b.y, pocket, elapsed: 0,
      rollTime: clamp(distance / Math.max(80, speed), 0.055, 0.20), sounded: false,
    });
    // Remove it from collision physics at the mouth but keep it visible.
    // It rolls to the hole, then shrinks and fades as it falls.
    resetMotion(b);
    b.setActive(false);
    if (b.num === 0) this.shot.cuePotted = true;
    else {
      this.pottedAll.push(b.num);
      this.pottedBy.set(b.num, this.currentPlayer);
      this.shot.potted.push(b.num);
    }
    return true;
  }
  ,
  
  stepPocketDrops(dt) {
    let indicatorChanged = false;
    for (let i = this.pocketDrops.length - 1; i >= 0; i--) {
      const d = this.pocketDrops[i], b = d.ball;
      d.elapsed += dt;
      const roll = clamp(d.elapsed / d.rollTime, 0, 1);
      b.setPosition(d.x + (d.pocket.x - d.x) * roll, d.y + (d.pocket.y - d.y) * roll);
      if (roll < 1) continue; // stay full-sized and visible until inside
      if (!d.sounded) { d.sounded = true; this.playPocket(); }
      const fall = clamp((d.elapsed - d.rollTime) / POCKET_DROP_TIME, 0, 1);
      b.setScale(1 - 0.95 * fall).setAlpha(1 - fall * fall);
      if (fall >= 1) {
        b.setVisible(false);
        this.pocketDrops.splice(i, 1);
        if (b.num !== 0) indicatorChanged = true;
      }
    }
    if (indicatorChanged) this.syncRackIndicators();
  }
  ,
  
  constrainBall(b) {
    if (!b.active || this.checkPocket(b)) return;
    let hit = 0;
    if (b.x < this.left + R) {
      b.x = this.left + R; hit = Math.max(hit, cushionBounce(b, 1, 0));
    } else if (b.x > this.right - R) {
      b.x = this.right - R; hit = Math.max(hit, cushionBounce(b, -1, 0));
    }
    if (b.y < this.top + R) {
      b.y = this.top + R; hit = Math.max(hit, cushionBounce(b, 0, 1));
    } else if (b.y > this.bottom - R) {
      b.y = this.bottom - R; hit = Math.max(hit, cushionBounce(b, 0, -1));
    }
    if (hit > 0) {
      if (this.shot.contact) this.shot.railAfter = true;
      if (hit > 60) this.playWallBounce();
    }
  }
  ,
  
  physicsStep(dt) {
    this.stepPocketDrops(dt);
    const balls = [this.cueBall, ...this.balls].filter((b) => b.active);
    for (const b of balls) {
      stepCloth(b, dt * 0.5);
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      stepCloth(b, dt * 0.5);
      this.constrainBall(b);
    }
  
    // Revisit contact clusters to resolve a rack impact without giving
    // touching balls artificial speed. All pairs use the same mass.
    for (let pass = 0; pass < 4; pass++) {
      for (let i = 0; i < balls.length; i++) {
        const a = balls[i];
        if (!a.active) continue;
        for (let j = i + 1; j < balls.length; j++) {
          const b = balls[j];
          if (!b.active) continue;
          const impact = collideBalls(a, b);
          if (impact <= 0) continue;
          if (!this.shot.contact && (a.num === 0 || b.num === 0)) {
            this.shot.contact = true;
            this.shot.firstHit = a.num === 0 ? b.num : a.num;
          }
          if (impact > 40) this.playBallHit(Math.min(impact / 10, 100));
        }
      }
      for (const b of balls) this.constrainBall(b);
    }
    const stopped = this.pocketDrops.length === 0 && balls.every((b) => !b.active || isResting(b));
    this.settleTime = stopped ? this.settleTime + dt : 0;
    if (this.settleTime >= 0.15) {
      this.shooting = false;
      this.settleTime = 0;
      this.simAccumulator = 0;
      for (const b of balls) if (b.active) resetMotion(b);
      this.resolveTurn();
    }
  }
  ,
  
  fireShot() {
    const { nx, ny, spd, power, spin } = this.cueAnimShot;
    let ax = nx, ay = ny;
    const off = Math.hypot(spin.x, spin.y);
    if (off > 0.85) { // miscue when striking near the edge of the ball
      const a = (Math.random() * 0.24 - 0.12) * ((off - 0.85) / 0.15);
      ax = nx * Math.cos(a) - ny * Math.sin(a);
      ay = nx * Math.sin(a) + ny * Math.cos(a);
    }
    const cue = this.cueBall;
    resetMotion(cue);
    cue.vx = ax * spd; cue.vy = ay * spd;
    // A centre strike initially slides. Top/bottom tip offset supplies
    // follow/draw through horizontal spin, not an artificial push.
    cue.rx = -spin.y * spd * 1.5 * ax;
    cue.ry = -spin.y * spd * 1.5 * ay;
    cue.side = spin.x * spd * 1.25;
  
    const myType = this.playerType[this.currentPlayer];
    this.shot = {
      firstHit: null, contact: false, railAfter: false, potted: [], cuePotted: false,
      isBreak: this.isBreakShot, spin: { ...spin }, power, angle: Math.atan2(ny, nx),
      clearedBefore: !!myType && this.balls.every((b) => !b.active || groupOf(b.num) !== myType),
    };
    this.playBallHit(power);
    this.shooting = true;
    this.settleTime = 0;
    this.simAccumulator = 0;
    this.onFireShot();
  }
  ,
  
  resolveTurn() {
    if (this.winner) return;
    const s = this.shot;
    const me = this.currentPlayer, opp = me === 1 ? 2 : 1;
    const myType = this.playerType[me];
  
    // 8-ball potted on the break is re-spotted, not a win or loss.
    let respot8 = false;
    if (s.isBreak && s.potted.includes(8)) {
      respot8 = true;
      s.potted = s.potted.filter((n) => n !== 8);
      this.pottedAll = this.pottedAll.filter((n) => n !== 8);
      this.pottedBy.delete(8);
    }
  
    let foul = null;
    if (s.cuePotted) foul = "Scratch";
    else if (s.firstHit === null) foul = "No ball hit";
    else if (!myType) { if (s.firstHit === 8) foul = "8-ball hit first on an open table"; }
    else if (s.clearedBefore ? s.firstHit !== 8 : groupOf(s.firstHit) !== myType)
      foul = s.clearedBefore ? "Must hit the 8-ball first" : `Must hit ${myType} first`;
    if (!foul && s.potted.length === 0 && !s.railAfter) foul = "No rail after contact";
  
    if (s.potted.includes(8)) {
      const legal = !foul && !!myType && s.clearedBefore;
      this.logShot(s, me, foul);
      this.endGame(legal ? me : opp, legal ? "Sank the 8-ball" : foul ? `8-ball potted on a foul (${foul})` : "8-ball potted too early");
      return;
    }
  
    // Table opens after the break; groups are assigned on the first legal pot.
    if (!myType && !foul && !s.isBreak) {
      const first = s.potted.find((n) => n !== 8);
      if (first) {
        const t = groupOf(first);
        this.playerType[me] = t;
        this.playerType[opp] = t === "solids" ? "stripes" : "solids";
      }
    }
  
    const t = this.playerType[me];
    const pottedOwn = t ? s.potted.some((n) => groupOf(n) === t) : s.potted.length > 0;
  
    this.logShot(s, me, foul);
    this.isBreakShot = false;
  
    if (respot8) {
      const ball8 = this.balls.find((b) => b.num === 8);
      const spot = this.findSpot(this.footX, this.tY, ball8, null);
      this.resetBall(ball8, spot.x, spot.y);
    }
  
    if (foul) {
      const zone = s.isBreak && s.cuePotted ? { maxX: this.headX } : null;
      this.startTurn(opp, `Foul: ${foul}. Player ${opp} — ball in hand${this.targetHint(opp)}`, { ballInHand: true, zone });
    } else if (pottedOwn) {
      this.startTurn(me, `Player ${me} shoots again${this.targetHint(me)}`);
    } else {
      this.startTurn(opp, `Player ${opp}'s turn${this.targetHint(opp)}`);
    }
  }
  ,
  
  logShot(s, player, foul) {
    this.shotLog.push({
      player, angle: +s.angle.toFixed(4), power: Math.round(s.power),
      spin: { x: +s.spin.x.toFixed(2), y: +s.spin.y.toFixed(2) },
      firstHit: s.firstHit, potted: [...s.potted], cuePotted: s.cuePotted, foul, t: Date.now(),
    });
  }
  ,
  
  getPlayerRacks() {
    // Do not display a ball until its pocket animation has finished.
    const dropping = new Set(this.pocketDrops.map((d) => d.ball.num));
    const racks = { 1: [], 2: [] };
    for (const n of this.pottedAll) {
      if (dropping.has(n)) continue;
      const group = groupOf(n);
      const owner = this.playerType[1] === group ? 1 :
        this.playerType[2] === group ? 2 : this.pottedBy.get(n);
      if (owner === 1 || owner === 2) racks[owner].push(n);
    }
    return racks;
  }
  
};
