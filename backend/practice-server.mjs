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
const MAX_SPECTATORS = 20;
const WATCH_ACTIVE_MS = 15000;
const WATCH_TOKEN_TTL = 120000;
const MAX_CHAT_MESSAGES = 40;
const MAX_CHAT_LENGTH = 240;
const CHAT_COOLDOWN_MS = 1000;
// Free-practice preview only: one small, ephemeral JPEG per opted-in player.
// Frames are separate from the game stream, never stored in chat or on disk.
const CAMERA_FRAME_TTL = 4500;
const CAMERA_FRAME_MAX = 64000;
const CAMERA_FRAME_INTERVAL = 150;
const token = () => randomBytes(24).toString("hex");
function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}
async function body(req, max = 8192) {
  let data = "";
  for await (const chunk of req) {
    data += chunk;
    if (data.length > max) throw failure("Request too large", 413);
  }
  try { return data ? JSON.parse(data) : {}; }
  catch { throw failure("Invalid JSON", 400); }
}
function authenticate(req, room) {
  const auth = req.headers.authorization || "";
  const key = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  for (const seat of [1, 2]) if (key && key === room.tokens[seat]) return { role: "player", seat, key };
  if (key && room.watchers.has(key)) return { role: "spectator", seat: null, key };
  throw failure("Invalid room session", 401);
}

export function createPracticeApi({ now = Date.now, autoTick = true } = {}) {
  const rooms = new Map();
  let timer = null;
  function isWatching(room, key, t) {
    const watcher = room.watchers.get(key);
    return !!watcher && (t - watcher.lastSeen <= WATCH_ACTIVE_MS ||
      [...room.streams].some((stream) => stream.key === key && !stream.res.destroyed));
  }
  function pruneWatchers(room, t) {
    for (const [key, watcher] of room.watchers) {
      if (t - watcher.lastSeen > WATCH_TOKEN_TTL && !isWatching(room, key, t)) room.watchers.delete(key);
    }
  }
  function watcherCount(room, t) {
    return [...room.watchers.keys()].filter((key) => isWatching(room, key, t)).length;
  }
  function publish(room) {
    const snap = {
      ...room.match.snapshot(room.id, ++room.seq, room.tokens[2] ? 2 : 1),
      spectatorCount: watcherCount(room, now()),
      chat: room.chat.slice(),
    };
    room.latest = snap;
    room.lastPublish = now();
    const packet = "data: " + JSON.stringify(snap) + "\n\n";
    for (const stream of room.streams) {
      if (stream.blocked || stream.res.destroyed) continue;
      if (!stream.res.write(packet)) stream.blocked = true;
    }
    return snap;
  }
  function stepRoom(room, t) {
    pruneWatchers(room, t);
    for (const camera of room.cameras.values()) {
      if (t - camera.lastSeen > CAMERA_FRAME_TTL) camera.image = null;
    }
    const previous = room.match.phase;
    room.match.advance(t);
    const fast = previous === "moving" || room.match.phase === "moving";
    if (room.match.phase !== room.latest.phase || room.match.controlEpoch !== room.latest.controlEpoch ||
        room.match.time !== room.latest.time || watcherCount(room, t) !== room.latest.spectatorCount ||
        (fast && t - room.lastPublish >= 28) || t - room.lastPublish >= 1000) publish(room);
    return room.latest;
  }
  function tick() {
    const t = now();
    for (const [id, room] of rooms) {
      if (!room.streams.size && t - room.lastSeen > ROOM_TTL) { rooms.delete(id); continue; }
      stepRoom(room, t);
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
          seq: 0, latest: null, lastSeen: now(), lastPublish: 0, streams: new Set(),
          watchers: new Map(), chat: [], nextChatId: 0, chatLastSent: new Map(), cameras: new Map(), cameraSeq: 0 };
        rooms.set(id, room);
        return json(res, 201, { roomId: id, seat: 1, token: room.tokens[1], snapshot: publish(room) });
      }
      const route = url.pathname.match(/^\/api\/practice\/rooms\/([A-Fa-f0-9]{6})\/(join|watch|leave|events|state|action|chat|camera)$/);
      if (!route) throw failure("Unknown practice endpoint", 404);
      const room = rooms.get(route[1].toUpperCase());
      if (!room) throw failure("Room not found or expired. Create a new practice room.", 404);
      const action = route[2];
      pruneWatchers(room, now());
      if (action === "join" && req.method === "POST") {
        if (room.tokens[2]) throw failure("This room already has two players");
        room.tokens[2] = token();
        room.lastSeen = now();
        room.match.begin(now());
        return json(res, 200, { roomId: room.id, seat: 2, token: room.tokens[2], snapshot: publish(room) });
      }
      // Watching does not occupy either player seat and cannot begin a match.
      if (action === "watch" && req.method === "POST") {
        if (room.watchers.size >= MAX_SPECTATORS) throw failure("Spectator capacity reached", 429);
        const key = token();
        room.lastSeen = now();
        room.watchers.set(key, { lastSeen: room.lastSeen });
        return json(res, 200, { roomId: room.id, role: "spectator", seat: null, token: key, snapshot: publish(room) });
      }
      const { role, seat, key } = authenticate(req, room);
      room.lastSeen = now();
      if (role === "spectator") room.watchers.get(key).lastSeen = room.lastSeen;
      if (action === "leave" && req.method === "POST") {
        if (role !== "spectator") throw failure("Only spectator sessions may be revoked here", 403);
        room.watchers.delete(key);
        for (const stream of room.streams) {
          if (stream.key !== key) continue;
          room.streams.delete(stream);
          stream.res.end();
        }
        return json(res, 200, publish(room));
      }
      if (action === "state" && req.method === "GET") {
        // Polling clients reuse the last authoritative frame between ticks,
        // instead of broadcasting an extra frame for each spectator poll.
        return json(res, 200, stepRoom(room, now()));
      }
      if (action === "action" && req.method === "POST") {
        if (role !== "player") throw failure("Spectators cannot control the table", 403);
        const input = await body(req);
        room.match.act(seat, input, now());
        return json(res, 200, publish(room));
      }
      if (action === "chat" && req.method === "POST") {
        if (role !== "player") throw failure("Spectator chat is read-only", 403);
        const input = await body(req);
        const message = typeof input?.message === "string" ? input.message.trim() : "";
        if (!message || message.length > MAX_CHAT_LENGTH || /[\u0000-\u001f\u007f]/.test(message)) {
          throw failure("Enter a single-line message of 1–240 characters", 400);
        }
        const t = now();
        if (t - (room.chatLastSent.get(seat) ?? -Infinity) < CHAT_COOLDOWN_MS) {
          throw failure("Please wait a moment before sending another message", 429);
        }
        room.chatLastSent.set(seat, t);
        room.chat.push({ id: ++room.nextChatId, seat, message, time: t });
        if (room.chat.length > MAX_CHAT_MESSAGES) room.chat.shift();
        return json(res, 200, publish(room));
      }
      if (action === "camera" && req.method === "GET") {
        const t = now();
        const cameras = {};
        for (const n of [1, 2]) {
          const camera = room.cameras.get(n);
          const live = !!camera?.image && t - camera.lastSeen <= CAMERA_FRAME_TTL;
          if (!live) {
            if (camera) camera.image = null;
            cameras[n] = { live: false, id: 0 };
          } else cameras[n] = { live: true, id: camera.id,
            ...(url.searchParams.get("p" + n) === String(camera.id) ? {} : { image: camera.image }) };
        }
        return json(res, 200, cameras);
      }
      if (action === "camera" && req.method === "POST") {
        if (role !== "player") throw failure("Only players may share their own camera", 403);
        const input = await body(req, CAMERA_FRAME_MAX + 1024);
        if (input?.type === "start") {
          const generation = token();
          room.cameras.set(seat, { generation, image: null, id: 0, lastSeen: now(), lastFrame: -Infinity });
          return json(res, 200, { generation });
        }
        const camera = room.cameras.get(seat);
        if (!camera || input?.generation !== camera.generation) throw failure("Camera session has ended", 409);
        if (input.type === "stop") {
          room.cameras.delete(seat);
          return json(res, 200, { live: false });
        }
        if (input.type !== "frame") throw failure("Unknown camera request", 400);
        const image = input.image;
        if (typeof image !== "string" || image.length > CAMERA_FRAME_MAX ||
            !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(image)) {
          throw failure("Invalid camera frame", 400);
        }
        const decoded = Buffer.from(image.slice(23), "base64");
        if (decoded.length < 4 || decoded[0] !== 0xff || decoded[1] !== 0xd8 ||
            decoded.at(-2) !== 0xff || decoded.at(-1) !== 0xd9) throw failure("Invalid JPEG frame", 400);
        const t = now();
        if (t - camera.lastFrame < CAMERA_FRAME_INTERVAL) throw failure("Camera frames are arriving too quickly", 429);
        camera.image = image; camera.id = ++room.cameraSeq; camera.lastFrame = t; camera.lastSeen = t;
        return json(res, 200, { id: camera.id });
      }
      if (action === "events" && req.method === "GET") {
        if ([...room.streams].filter((s) => s.key === key).length >= 2) {
          throw failure("Too many open tabs for this room session", 429);
        }
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform",
          "Connection": "keep-alive", "X-Accel-Buffering": "no" });
        res.flushHeaders?.();
        const stream = { res, key, blocked: false };
        room.streams.add(stream);
        if (watcherCount(room, now()) !== room.latest.spectatorCount) publish(room);
        else stream.blocked = !res.write("data: " + JSON.stringify(room.latest) + "\n\n");
        res.on("drain", () => {
          if (!res.destroyed) stream.blocked = !res.write("data: " + JSON.stringify(room.latest) + "\n\n");
        });
        res.on("close", () => {
          room.streams.delete(stream);
          room.lastSeen = now();
          // Brief grace permits streaming reconnects and polling fallback.
          if (role === "spectator" && room.watchers.has(key)) room.watchers.get(key).lastSeen = room.lastSeen;
        });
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
