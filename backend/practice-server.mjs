// Free, in-memory multiplayer practice only. No Firebase, wallet, Stripe or payouts.
import { randomBytes } from "node:crypto";
import { setTableGeometry, rackBalls, poolModel, resetMotion, shotSpeed, groupOf,
  TURN_SECONDS, PHYSICS_DT, CUE_LUNGE_TIME, CUE_FADE_TIME, MIN_POWER } from "../src/poolModel.mjs";

function plainBall(num, x, y) {
  const b = {
    num, x, y, active: true, visible: true, scale: 1, alpha: 1,
    setPosition(x, y) { this.x = x; this.y = y; return this; },
    setActive(value) { this.active = value; return this; },
    setVisible(value) { this.visible = value; return this; },
    setScale(value) { this.scale = value; return this; },
    setAlpha(value) { this.alpha = value; return this; },
  };
  resetMotion(b);
  return b;
}
const failure = (message, status = 409) => Object.assign(new Error(message), { status });
const finite = (v) => typeof v === "number" && Number.isFinite(v);

export class PracticeMatch {
  constructor(now = Date.now()) {
    this.now = now;
    setTableGeometry(this);
    rackBalls(this, plainBall);
    this.currentPlayer = 1;
    this.playerType = { 1: null, 2: null };
    this.pottedAll = [];
    this.pottedBy = new Map();
    this.pocketDrops = [];
    this.shotLog = [];
    this.isBreakShot = true;
    this.shot = null;
    this.shooting = false;
    this.cueAnimating = false;
    this.cueAnimT = 0;
    this.cueAnimShot = null;
    this.cueImpactDone = false;
    this.settleTime = 0;
    this.simAccumulator = 0;
    this.placing = false;
    this.placeZone = null;
    this.controlEpoch = 0;
    this.winner = null;
    this.winReason = "";
    this.started = false;
    this.deadline = null;
    this.lastTime = TURN_SECONDS;
    this.message = "Waiting for Player 2";
    this.aimPreview = null;
    this.soundId = 0;
    this.sounds = [];
  }

  get phase() {
    if (this.winner) return "finished";
    if (!this.started) return "waiting";
    if (this.shooting || this.cueAnimating) return "moving";
    return this.placing ? "placing" : "ready";
  }
  get time() {
    return this.deadline == null ? this.lastTime :
      Math.max(0, Math.ceil((this.deadline - this.now) / 1000));
  }
  begin(now) {
    if (this.started) return;
    this.now = now;
    this.started = true;
    this.startTurn(1, "Break! Player 1's turn");
  }
  startTurn(next, message, opts = {}) {
    this.currentPlayer = next;
    this.controlEpoch++;
    this.aimPreview = null;
    this.placing = !!opts.ballInHand;
    this.placeZone = opts.zone || null;
    this.cueAnimating = false;
    this.cueAnimShot = null;
    this.shooting = false;
    this.message = message;
    this.lastTime = TURN_SECONDS;
    this.deadline = this.now + TURN_SECONDS * 1000;
    if (this.placing) {
      const b = this.cueBall;
      const spot = this.findSpot(b.active ? b.x : this.headX, b.active ? b.y : this.tY);
      this.resetBall(b, spot.x, spot.y);
    }
  }
  timeoutTurn() {
    if (this.phase !== "ready" && this.phase !== "placing") return;
    if (this.placing) {
      const spot = this.findSpot(this.cueBall.x, this.cueBall.y);
      this.resetBall(this.cueBall, spot.x, spot.y);
    }
    const next = this.currentPlayer === 1 ? 2 : 1;
    this.startTurn(next, `Time's up! Player ${next}'s turn${this.targetHint(next)}`);
  }
  endGame(winner, reason) {
    this.winner = winner;
    this.aimPreview = null;
    this.winReason = reason;
    this.deadline = null;
    this.shooting = false;
    this.cueAnimating = false;
    this.message = `Player ${winner} wins — ${reason}`;
  }
  sound(type, power = 0) {
    this.sounds.push({ id: ++this.soundId, type, power });
    if (this.sounds.length > 32) this.sounds.shift();
  }
  playBallHit(power) { this.sound("hit", power); }
  playWallBounce() { this.sound("rail"); }
  playPocket() { this.sound("pocket"); }
  onFireShot() {}
  syncRackIndicators() {}

  act(seat, action, now) {
    // The server alone determines turn, valid positions, strength and outcome.
    this.advance(now);
    if (!action || typeof action !== "object") throw failure("Invalid action", 400);
    if (seat !== this.currentPlayer) throw failure("It is not your turn", 403);
    if (action.epoch !== this.controlEpoch) throw failure("The turn has changed; try again");
    if (this.phase === "waiting") throw failure("Waiting for a second player");
    if (action.type === "place") {
      if (this.phase !== "placing") throw failure("Ball in hand is not active");
      if (!finite(action.x) || !finite(action.y) || !this.isSpotValid(action.x, action.y)) {
        throw failure("Choose a valid cue-ball position", 400);
      }
      this.resetBall(this.cueBall, action.x, action.y);
      this.placing = false;
      this.aimPreview = null;
      this.message = `Player ${seat} — aim, then use the power meter`;
      return;
    }
    // Visual-only preview. It cannot move a ball, change the turn or take a shot.
    if (action.type === "aim") {
      if (this.phase !== "ready") throw failure("The table is not ready for aiming");
      if (!finite(action.angle) || !finite(action.power) || action.power < 0 || action.power > 100) {
        throw failure("Invalid aim preview", 400);
      }
      this.aimPreview = {
        angle: Math.atan2(Math.sin(action.angle), Math.cos(action.angle)),
        power: Math.round(action.power),
      };
      return;
    }
    if (action.type !== "shoot") throw failure("Unknown action", 400);
    if (this.phase !== "ready") throw failure("The table is not ready for a shot");
    const { angle, power, spin } = action;
    if (!finite(angle) || !finite(power) || power < MIN_POWER || power > 100 ||
        !spin || !finite(spin.x) || !finite(spin.y) || Math.hypot(spin.x, spin.y) > 1.000001) {
      throw failure("Invalid shot controls", 400);
    }
    this.aimPreview = null;
    this.lastTime = this.time;
    this.deadline = null;
    this.cueAnimating = true;
    this.cueAnimT = 0;
    this.cueImpactDone = false;
    this.cueAnimShot = {
      nx: Math.cos(angle), ny: Math.sin(angle), power,
      spd: shotSpeed(power, this.isBreakShot), cx: this.cueBall.x, cy: this.cueBall.y,
      spin: { x: spin.x, y: spin.y },
    };
    this.message = "In motion…";
  }

  advance(now) {
    const elapsed = Math.min(0.25, Math.max(0, (now - this.now) / 1000));
    this.now = now;
    if (this.phase === "waiting" || this.phase === "finished") return;
    if (this.deadline !== null && this.deadline <= now) {
      this.timeoutTurn();
      return;
    }
    let simulationTime = elapsed;
    if (this.cueAnimating) {
      this.cueAnimT += elapsed;
      if (!this.cueImpactDone && this.cueAnimT >= CUE_LUNGE_TIME) {
        this.cueImpactDone = true;
        this.fireShot();
        simulationTime = Math.min(elapsed, this.cueAnimT - CUE_LUNGE_TIME);
      }
      if (this.cueAnimT >= CUE_LUNGE_TIME + CUE_FADE_TIME) this.cueAnimating = false;
    }
    if (!this.shooting) return;
    this.simAccumulator += simulationTime;
    while (this.shooting && this.simAccumulator + 1e-10 >= PHYSICS_DT) {
      this.simAccumulator -= PHYSICS_DT;
      this.physicsStep(PHYSICS_DT);
    }
  }

  snapshot(roomId, seq, players) {
    const racks = this.getPlayerRacks();
    const player = (n) => {
      const type = this.playerType[n];
      const potted = type ? this.pottedAll.filter((b) => groupOf(b) === type) : [];
      return { name: `Player ${n}`, type, potted, score: potted.length, rackPotted: racks[n] };
    };
    return {
      roomId, seq, players, phase: this.phase, turn: this.currentPlayer,
      controlEpoch: this.controlEpoch, time: this.time, message: this.message,
      placing: this.placing, placeZone: this.placeZone, isBreakShot: this.isBreakShot,
      winner: this.winner, winReason: this.winReason, p1: player(1), p2: player(2),
      balls: [this.cueBall, ...this.balls].map(({ num, x, y, active, visible, scale, alpha }) =>
        ({ num, x, y, active, visible, scale, alpha })),
      aimPreview: this.phase === "ready" ? this.aimPreview ?? {
        angle: Math.atan2(this.tY - this.cueBall.y, (this.isBreakShot ? this.footX : this.tX) - this.cueBall.x),
        power: 0,
      } : null,
      cueAnim: this.cueAnimating ? { ...this.cueAnimShot, t: this.cueAnimT } : null,
      soundId: this.soundId, sounds: this.sounds.slice(),
    };
  }
}
Object.assign(PracticeMatch.prototype, poolModel);

const PREFIX = "/api/practice/rooms";
const ROOM_TTL = 60 * 60 * 1000;
const MAX_ROOMS = 24;
const token = () => randomBytes(24).toString("hex");
function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}
async function body(req) {
  let data = "";
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 8192) throw failure("Request too large", 413);
  }
  try { return data ? JSON.parse(data) : {}; }
  catch { throw failure("Invalid JSON", 400); }
}
function authenticate(req, room) {
  const auth = req.headers.authorization || "";
  const key = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  for (const seat of [1, 2]) if (key && key === room.tokens[seat]) return seat;
  throw failure("Invalid room session", 401);
}

export function createPracticeApi({ now = Date.now, autoTick = true } = {}) {
  const rooms = new Map();
  let timer = null;
  function publish(room) {
    const snap = room.match.snapshot(room.id, ++room.seq, room.tokens[2] ? 2 : 1);
    room.latest = snap;
    room.lastPublish = now();
    const packet = "data: " + JSON.stringify(snap) + "\n\n";
    for (const stream of room.streams) {
      if (stream.blocked || stream.res.destroyed) continue;
      if (!stream.res.write(packet)) stream.blocked = true;
    }
    return snap;
  }
  function tick() {
    const t = now();
    for (const [id, room] of rooms) {
      if (!room.streams.size && t - room.lastSeen > ROOM_TTL) { rooms.delete(id); continue; }
      const previous = room.match.phase;
      room.match.advance(t);
      const fast = previous === "moving" || room.match.phase === "moving";
      if (room.match.phase !== room.latest.phase || room.match.controlEpoch !== room.latest.controlEpoch ||
          room.match.time !== room.latest.time || (fast && t - room.lastPublish >= 28) ||
          t - room.lastPublish >= 1000) publish(room);
    }
  }
  if (autoTick) {
    timer = setInterval(tick, 1000 / 60);
    timer.unref?.();
  }
  async function middleware(req, res, next = () => json(res, 404, { error: "Not found" })) {
    const url = new URL(req.url, "http://localhost");
    if (!url.pathname.startsWith(PREFIX)) return next();
    try {
      if (url.pathname === PREFIX && req.method === "POST") {
        if (rooms.size >= MAX_ROOMS) throw failure("Practice room capacity reached", 503);
        let id;
        do { id = randomBytes(4).toString("hex").slice(0, 6).toUpperCase(); } while (rooms.has(id));
        const room = { id, tokens: { 1: token(), 2: null }, match: new PracticeMatch(now()),
          seq: 0, latest: null, lastSeen: now(), lastPublish: 0, streams: new Set() };
        rooms.set(id, room);
        return json(res, 201, { roomId: id, seat: 1, token: room.tokens[1], snapshot: publish(room) });
      }
      const route = url.pathname.match(/^\/api\/practice\/rooms\/([A-Fa-f0-9]{6})\/(join|events|state|action)$/);
      if (!route) throw failure("Unknown practice endpoint", 404);
      const room = rooms.get(route[1].toUpperCase());
      if (!room) throw failure("Room not found or expired. Create a new practice room.", 404);
      room.lastSeen = now();
      const action = route[2];
      if (action === "join" && req.method === "POST") {
        if (room.tokens[2]) throw failure("This room already has two players");
        room.tokens[2] = token();
        room.match.begin(now());
        return json(res, 200, { roomId: room.id, seat: 2, token: room.tokens[2], snapshot: publish(room) });
      }
      const seat = authenticate(req, room);
      if (action === "state" && req.method === "GET") {
        room.match.advance(now());
        return json(res, 200, publish(room));
      }
      if (action === "action" && req.method === "POST") {
        const input = await body(req);
        room.match.act(seat, input, now());
        return json(res, 200, publish(room));
      }
      if (action === "events" && req.method === "GET") {
        if ([...room.streams].filter((s) => s.seat === seat).length >= 2) {
          throw failure("Too many open tabs for this player", 429);
        }
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform",
          "Connection": "keep-alive", "X-Accel-Buffering": "no" });
        res.flushHeaders?.();
        const stream = { res, seat, blocked: false };
        room.streams.add(stream);
        res.write("data: " + JSON.stringify(room.latest) + "\n\n");
        res.on("drain", () => { stream.blocked = false; if (!res.destroyed) res.write("data: " + JSON.stringify(room.latest) + "\n\n"); });
        res.on("close", () => { room.streams.delete(stream); room.lastSeen = now(); });
        return;
      }
      throw failure("Method not allowed", 405);
    } catch (error) {
      if (!res.headersSent) json(res, error.status || 500, { error: error.status ? error.message : "Practice room error" });
      else res.end();
    }
  }
  function close() {
    if (timer) clearInterval(timer);
    for (const room of rooms.values()) for (const s of room.streams) s.res.end();
    rooms.clear();
  }
  return { middleware, tick, close };
}

// Only the Codespaces/Vite development server exposes the free test rooms.
// Production builds do not launch this service or modify the paid lobby.
export function practiceMultiplayer() {
  return {
    name: "thecuearena-free-practice",
    configureServer(server) {
      const api = createPracticeApi();
      server.middlewares.use(api.middleware);
      server.httpServer?.once("close", api.close);
    },
  };
}
