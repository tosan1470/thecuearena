import React, { useEffect, useRef, useState, useCallback } from "react";
import Phaser from "phaser";

// ── Constants ────────────────────────────────────────────────────────────────
const BALL_DEF = [
  { color: "#ffffff", label: "",   stripe: false }, // 0 cue
  { color: "#f5c518", label: "1",  stripe: false },
  { color: "#1a4fcc", label: "2",  stripe: false },
  { color: "#d42020", label: "3",  stripe: false },
  { color: "#8b1aaa", label: "4",  stripe: false },
  { color: "#e06010", label: "5",  stripe: false },
  { color: "#1a8c2e", label: "6",  stripe: false },
  { color: "#8c1515", label: "7",  stripe: false },
  { color: "#111111", label: "8",  stripe: false },
  { color: "#f5c518", label: "9",  stripe: true  },
  { color: "#1a4fcc", label: "10", stripe: true  },
  { color: "#d42020", label: "11", stripe: true  },
  { color: "#8b1aaa", label: "12", stripe: true  },
  { color: "#e06010", label: "13", stripe: true  },
  { color: "#1a8c2e", label: "14", stripe: true  },
  { color: "#8c1515", label: "15", stripe: true  },
];

const TURN_SECONDS = 30;
const SIZE = 32;
const R = SIZE / 2 - 2; // ball radius used by physics
const groupOf = (n) => (n === 8 ? "eight" : n <= 7 ? "solids" : "stripes");

// Physics / control tuning
const MAX_SHOT_SPEED = 1650; // px/s at 100% power for ordinary shots
const MAX_BREAK_SPEED = 2050; // stronger opening break only
const NORMAL_BALL_MAX_SPEED = 1700;
const BREAK_BALL_MAX_SPEED = 2100;
const ROLL_DECEL_FAST = 290; // px/s² at stroke speed; keeps break travel controlled
const ROLL_DECEL_SLOW = 75;  // px/s² near rest; avoids an abrupt stop
const ROLL_BLEND_SPEED = 285; // blend between slow roll and fast cloth resistance
const STOP_VEL = 2;          // snap only when motion is effectively invisible
const AIM_DEAD = 14;         // px around the cue ball where the aim angle is frozen
const POWER_DIST = 200;      // px of pull-back (beyond the dead zone) for 100% power
const SPIN_RAMP = 0.12;      // s over which follow/draw is transferred after contact
const BALL_GAP = 2 * R + 0.6; // rack spacing: ball diameter plus a hair

// Blend the resistance continuously so the last part of a roll tapers naturally.
// A positive low-speed minimum prevents balls creeping indefinitely.
function rollingSpeedAfterStep(speed, dt) {
  if (speed <= STOP_VEL) return 0;
  const t = Math.min(speed / ROLL_BLEND_SPEED, 1);
  const blend = t * t * (3 - 2 * t);
  const decel = ROLL_DECEL_SLOW + (ROLL_DECEL_FAST - ROLL_DECEL_SLOW) * blend;
  const next = Math.max(0, speed - decel * dt);
  return next <= STOP_VEL ? 0 : next;
}

// Adapt these two lines to your match object's real field names.
function resolveSeat(match, userId) {
  if (!match || userId == null) return null;
  if (match.player1Id === userId) return 1;
  if (match.player2Id === userId) return 2;
  return null;
}

function makeUi(match) {
  return {
    turn: 1,
    p1: { name: match?.player1Name || "Player 1", score: 0, potted: [], type: null },
    p2: { name: match?.player2Name || "Player 2", score: 0, potted: [], type: null },
    neutral: [],
    message: "Break! Player 1's turn",
    power: 0,
    ballsMoving: false,
    placing: false,
    winner: null,
    winReason: "",
    time: TURN_SECONDS,
  };
}

// ── Ball texture ─────────────────────────────────────────────────────────────
function drawBallCanvas(num) {
  const def = BALL_DEF[num];
  const c = document.createElement("canvas");
  c.width = c.height = SIZE;
  const ctx = c.getContext("2d");
  const cx = SIZE / 2, cy = SIZE / 2, r = SIZE / 2 - 2;

  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.5)";
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 2;

  if (def.stripe) {
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff"; ctx.fill();
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = def.color;
    ctx.fillRect(0, cy - r * 0.42, SIZE, r * 0.84);
    ctx.restore();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(0,0,0,0.25)"; ctx.lineWidth = 1; ctx.stroke();
  } else {
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = def.color; ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,0.3)"; ctx.lineWidth = 1; ctx.stroke();
  }
  ctx.restore();

  if (num > 0) {
    const br = num >= 10 ? 7.5 : 6.5;
    ctx.beginPath(); ctx.arc(cx, cy, br, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff"; ctx.fill();
    ctx.fillStyle = "#111111";
    ctx.font = `bold ${num >= 10 ? 7 : 8}px Arial`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(def.label, cx, cy + 0.5);
  }

  const grad = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.35, 0, cx, cy, r);
  grad.addColorStop(0, "rgba(255,255,255,0.55)");
  grad.addColorStop(0.4, "rgba(255,255,255,0)");
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = grad; ctx.fill();
  return c;
}

// ── Sound (Web Audio) ────────────────────────────────────────────────────────
let audioCtx = null;
function getAudioCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === "suspended") audioCtx.resume();
  return audioCtx;
}

function playBallHit(power = 50) {
  try {
    const ctx = getAudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    const freq = 400 + power * 4;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.4, ctx.currentTime + 0.08);
    gain.gain.setValueAtTime(Math.min(0.35, (power / 100) * 0.5), ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
    osc.type = "triangle";
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.12);
  } catch (e) {}
}

function playPocket() {
  try {
    const ctx = getAudioCtx();
    const buf = ctx.createBuffer(1, ctx.sampleRate * 0.3, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / data.length, 2) * 0.6;
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    src.buffer = buf; src.connect(gain); gain.connect(ctx.destination);
    gain.gain.setValueAtTime(0.4, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
    src.start();
  } catch (e) {}
}

function playWallBounce() {
  try {
    const ctx = getAudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.frequency.setValueAtTime(220, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(110, ctx.currentTime + 0.06);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.07);
    osc.type = "sawtooth";
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.07);
  } catch (e) {}
}

// ── Presentational components (module scope: stable identity, no remounting) ─
function BallIcon({ num, size = 22 }) {
  const def = BALL_DEF[num];
  const bg = def.stripe
    ? `linear-gradient(180deg,#fff 28%,${def.color} 28%,${def.color} 72%,#fff 72%)`
    : def.color;
  return (
    <div style={{
      width: size, height: size, borderRadius: "50%", flexShrink: 0,
      background: bg, border: "1.5px solid rgba(255,255,255,0.3)",
      boxShadow: `0 0 5px ${def.color}77`,
      display: "flex", alignItems: "center", justifyContent: "center",
      fontFamily: "Arial, sans-serif",
    }}>
      <span style={{
        background: "rgba(255,255,255,0.9)", borderRadius: "50%", width: "55%", height: "55%",
        display: "flex", alignItems: "center", justifyContent: "center",
        fontSize: size * 0.3 + "px", color: "#111", fontWeight: "bold",
      }}>
        {num > 0 ? num : ""}
      </span>
    </div>
  );
}

function TimerRing({ seconds, isActive }) {
  const r = 22, c = 24;
  const circ = 2 * Math.PI * r;
  const pct = seconds / TURN_SECONDS;
  const color = seconds <= 8 ? "#ef4444" : seconds <= 15 ? "#f59e0b" : "#4ade80";
  return (
    <svg width={48} height={48} style={{ position: "absolute", top: -3, left: -3, pointerEvents: "none" }}>
      <circle cx={c} cy={c} r={r} fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth={3} />
      {isActive && (
        <circle cx={c} cy={c} r={r} fill="none" stroke={color} strokeWidth={3}
          strokeDasharray={`${circ * pct} ${circ}`} strokeLinecap="round"
          transform={`rotate(-90 ${c} ${c})`}
          style={{ transition: "stroke-dasharray 0.9s linear,stroke 0.3s" }} />
      )}
    </svg>
  );
}

function PlayerPanel({ player, data, isActive, timeLeft, timerRunning }) {
  const accent = player === 1 ? "#e06010" : "#1a4fcc";
  const tColor = timeLeft <= 8 ? "#ef4444" : timeLeft <= 15 ? "#f59e0b" : "#4ade80";
  return (
    <div style={{
      display: "flex", alignItems: "center", gap: 12,
      background: isActive ? "rgba(255,255,255,0.07)" : "rgba(0,0,0,0.35)",
      border: `2px solid ${isActive ? "#4ade80" : "rgba(255,255,255,0.1)"}`,
      borderRadius: 14, padding: "8px 14px", transition: "all 0.3s", minWidth: 210,
    }}>
      <div style={{ position: "relative", width: 42, height: 42, flexShrink: 0 }}>
        <div style={{
          width: 42, height: 42, borderRadius: "50%",
          background: `linear-gradient(135deg,${accent},${accent}88)`,
          display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20,
          border: `2px solid ${isActive ? "#4ade80" : "rgba(255,255,255,0.2)"}`,
        }}>
          {player === 1 ? "🧑" : "👤"}
        </div>
        <TimerRing seconds={timeLeft} isActive={isActive && timerRunning} />
      </div>
      <div style={{ flex: 1 }}>
        <div style={{ color: isActive ? "#4ade80" : "#ccc", fontWeight: "bold", fontSize: 13, letterSpacing: 1 }}>{data.name}</div>
        <div style={{ color: "#888", fontSize: 11 }}>{data.type || "unassigned"} · {data.score} potted</div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", minWidth: 38 }}>
        <div style={{ fontSize: 22, fontWeight: "bold", lineHeight: 1, color: isActive ? tColor : "rgba(255,255,255,0.2)", transition: "color 0.3s" }}>
          {isActive ? timeLeft : "—"}
        </div>
        {isActive && <div style={{ fontSize: 9, color: "#555", letterSpacing: 1 }}>SEC</div>}
      </div>
    </div>
  );
}

function PottedRack({ items }) {
  const ownerColor = { 0: "#888", 1: "#e06010", 2: "#1a4fcc" };
  return (
    <div style={{
      display: "flex", flexDirection: "column", alignItems: "center", gap: 5,
      background: "rgba(0,0,0,0.55)", border: "1px solid rgba(255,255,255,0.1)",
      borderRadius: 12, padding: "10px 7px", minHeight: 200, minWidth: 44,
    }}>
      <div style={{ color: "#555", fontSize: 9, letterSpacing: 1, marginBottom: 4, writingMode: "vertical-rl", transform: "rotate(180deg)" }}>POTTED</div>
      {items.length === 0 && <div style={{ color: "#333", fontSize: 10 }}>—</div>}
      {items.map((it) => (
        <div key={it.n} style={{ position: "relative" }}>
          <BallIcon num={it.n} size={28} />
          <div style={{
            position: "absolute", top: -2, right: -2, width: 9, height: 9, borderRadius: "50%",
            background: ownerColor[it.owner], border: "1px solid #fff",
          }} />
        </div>
      ))}
    </div>
  );
}

function spinLabel(spin) {
  const parts = [];
  if (spin.y < -0.15) parts.push("Follow");
  else if (spin.y > 0.15) parts.push("Draw");
  if (spin.x < -0.15) parts.push("Left");
  else if (spin.x > 0.15) parts.push("Right");
  return parts.length ? parts.join(" + ") : "Center";
}

// Pointer events cover mouse, touch and pen.
function SpinIndicator({ spin, onChange, disabled }) {
  const dragging = useRef(false);
  const cx = 32, cy = 32, r = 24, reach = r - 6;
  const apply = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    let x = (e.clientX - rect.left - rect.width / 2) / reach;
    let y = (e.clientY - rect.top - rect.height / 2) / reach;
    const m = Math.hypot(x, y);
    if (m > 1) { x /= m; y /= m; }
    onChange({ x, y });
  };
  const end = () => { dragging.current = false; };
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4, opacity: disabled ? 0.5 : 1 }}>
      <div style={{ color: "#555", fontSize: 9, letterSpacing: 1 }}>SPIN</div>
      <div
        style={{ position: "relative", width: 64, height: 64, cursor: disabled ? "default" : "crosshair", touchAction: "none" }}
        onPointerDown={(e) => {
          if (disabled) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          dragging.current = true;
          apply(e);
        }}
        onPointerMove={(e) => { if (dragging.current) apply(e); }}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <svg width={64} height={64} style={{ pointerEvents: "none" }}>
          <circle cx={cx} cy={cy} r={r} fill="rgba(255,255,255,0.04)" stroke="rgba(255,255,255,0.15)" strokeWidth={1} />
          <line x1={cx - r} y1={cy} x2={cx + r} y2={cy} stroke="rgba(255,255,255,0.1)" strokeWidth={1} />
          <line x1={cx} y1={cy - r} x2={cx} y2={cy + r} stroke="rgba(255,255,255,0.1)" strokeWidth={1} />
          <circle cx={cx} cy={cy} r={6} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth={1} />
          <text x={cx} y={cy - r - 4} textAnchor="middle" fill="#444" fontSize={8}>TOP</text>
          <text x={cx} y={cy + r + 10} textAnchor="middle" fill="#444" fontSize={8}>BTM</text>
          <text x={cx - r - 4} y={cy + 3} textAnchor="end" fill="#444" fontSize={8}>L</text>
          <text x={cx + r + 4} y={cy + 3} textAnchor="start" fill="#444" fontSize={8}>R</text>
          <circle cx={cx + spin.x * reach} cy={cy + spin.y * reach} r={6} fill="#38bdf8" opacity={0.9} />
          <circle cx={cx + spin.x * reach} cy={cy + spin.y * reach} r={3} fill="white" opacity={0.8} />
        </svg>
      </div>
      <div style={{ color: "#8aa", fontSize: 10, minHeight: 12 }}>{spinLabel(spin)}</div>
      <button
        onClick={() => onChange({ x: 0, y: 0 })}
        disabled={disabled}
        style={{ fontSize: 9, color: "#555", background: "transparent", border: "1px solid #333", borderRadius: 4, padding: "2px 8px", cursor: "pointer", letterSpacing: 1 }}>
        RESET
      </button>
    </div>
  );
}

function PowerMeter({ pct }) {
  const color = pct > 70 ? "#ef4444" : pct > 40 ? "#f59e0b" : "#22c55e";
  const segments = 10;
  return (
    <div style={{
      display: "flex", flexDirection: "column", alignItems: "center", gap: 6, padding: "12px 10px",
      background: "rgba(0,0,0,0.55)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 12, minHeight: 200,
    }}>
      <div style={{ color: "#555", fontSize: 9, letterSpacing: 1, writingMode: "vertical-rl", transform: "rotate(180deg)", marginBottom: 6 }}>POWER</div>
      <div style={{ display: "flex", flexDirection: "column-reverse", gap: 3, flex: 1, justifyContent: "flex-start" }}>
        {Array.from({ length: segments }).map((_, i) => {
          const threshold = (i + 1) * (100 / segments);
          const filled = pct >= threshold;
          const seg = threshold > 70 ? "#ef4444" : threshold > 40 ? "#f59e0b" : "#22c55e";
          return (
            <div key={i} style={{
              width: 18, height: 14, borderRadius: 3,
              background: filled ? seg : "rgba(255,255,255,0.07)",
              boxShadow: filled ? `0 0 6px ${seg}88` : "none",
              transition: "background 0.04s,box-shadow 0.04s",
            }} />
          );
        })}
      </div>
      <div style={{ color, fontSize: 11, fontWeight: "bold", minWidth: 28, textAlign: "center" }}>{pct}%</div>
    </div>
  );
}

const btnBase = { color: "white", border: "none", borderRadius: 10, padding: "12px 28px", fontSize: "1rem", fontWeight: "bold", cursor: "pointer" };

function ResultOverlay({ ui, mySeat, hasSubmit, submit, onRetry, onPlayAgain }) {
  let footer;
  if (!hasSubmit) {
    footer = (
      <button onClick={onPlayAgain} style={{
        ...btnBase, background: "linear-gradient(135deg,#e8c97a,#c9a227)", color: "#1a1a2e",
        padding: "12px 36px", letterSpacing: 2, textTransform: "uppercase",
      }}>Play Again</button>
    );
  } else if (mySeat == null) {
    footer = <div style={{ color: "#f87171", maxWidth: 320 }}>Result not submitted: your seat in this match couldn't be determined.</div>;
  } else if (submit.status === "sent") {
    footer = (
      <div style={{ color: ui.winner === mySeat ? "#4ade80" : "#f87171", fontWeight: "bold" }}>
        ✓ Result submitted — you {ui.winner === mySeat ? "won" : "lost"}
      </div>
    );
  } else if (submit.status === "error") {
    footer = (
      <div>
        <div style={{ color: "#f87171", marginBottom: 12 }}>{submit.error || "Couldn't submit the result."}</div>
        <button onClick={onRetry} style={{ ...btnBase, background: "linear-gradient(135deg,#e8c97a,#c9a227)", color: "#1a1a2e" }}>Retry</button>
      </div>
    );
  } else {
    footer = <div style={{ color: "#aaa" }}>Submitting result…</div>;
  }

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.82)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 999, padding: 16 }}>
      <div style={{ background: "linear-gradient(135deg,#1a1a2e,#16213e)", border: "2px solid #e8c97a", borderRadius: 20, padding: "40px 48px", textAlign: "center", boxShadow: "0 0 80px rgba(232,201,122,0.3)" }}>
        <div style={{ fontSize: "3rem", marginBottom: 10 }}>🏆</div>
        <h2 style={{ color: "#e8c97a", fontSize: "2rem", margin: "0 0 8px", letterSpacing: 2 }}>PLAYER {ui.winner} WINS!</h2>
        <p style={{ color: "#aaa", margin: "0 0 6px" }}>{ui.winReason}</p>
        <p style={{ color: "#888", marginBottom: 28 }}>P1: {ui.p1.score} potted · P2: {ui.p2.score} potted</p>
        {footer}
      </div>
    </div>
  );
}

// ── Main component ───────────────────────────────────────────────────────────
export default function PoolGame({ onSubmitResult, match, userId }) {
  const mountRef = useRef(null);
  const gameRef = useRef(null);
  const sceneRef = useRef(null);
  const spinRef = useRef({ x: 0, y: 0 });
  const submittedRef = useRef(false);

  const [session, setSession] = useState(0);
  const [ui, setUi] = useState(() => makeUi(match));
  const [spin, setSpinState] = useState({ x: 0, y: 0 });
  const [submit, setSubmit] = useState({ status: "idle", error: null });
  const uiRef = useRef(ui);
  uiRef.current = ui;

  const setSpin = useCallback((s) => { spinRef.current = s; setSpinState(s); }, []);
  const resetSpin = useCallback(() => setSpin({ x: 0, y: 0 }), [setSpin]);

  const mySeat = resolveSeat(match, userId);

  // ── Game ───────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (gameRef.current || !mountRef.current) return;

    class PoolScene extends Phaser.Scene {
      constructor() { super("Pool"); }

      preload() {
        for (let i = 0; i <= 15; i++) {
          const key = i === 0 ? "cueball" : `b${i}`;
          if (!this.textures.exists(key)) this.textures.addCanvas(key, drawBallCanvas(i));
        }
      }

      create() {
        sceneRef.current = this;

        this.tX = 500; this.tY = 300; this.tW = 820; this.tH = 440;
        this.left = this.tX - this.tW / 2;
        this.right = this.tX + this.tW / 2;
        this.top = this.tY - this.tH / 2;
        this.bottom = this.tY + this.tH / 2;
        this.headX = this.left + this.tW * 0.25;     // head string / cue-ball spot
        this.footX = this.left + this.tW * 0.65;     // rack apex / foot spot

        this.physics.world.setBounds(this.left, this.top, this.tW, this.tH);
        this.physics.world.on("worldbounds", this.onWorldBounds, this);
        this.physics.world.on("worldstep", this.onWorldStep, this);
        this.spinPush = null;
        this.aimAngle = null;

        this.currentPlayer = 1;
        this.playerType = { 1: null, 2: null };
        this.pottedAll = [];
        this.shotLog = [];
        this.isBreakShot = true;
        this.shot = null;

        this.shooting = false;
        this.shotFired = false;
        this.isDragging = false;
        this.power = 0;
        this.winner = null;
        this.settleFrames = 0;
        this.SETTLE_NEEDED = 14;

        this.placing = false;
        this.placeZone = null;

        this.cueAnimating = false;
        this.cueAnimT = 0;
        this.cueAnimShot = null;
        this.cueSide = 0;
        this.cueVert = 0;
        this._prev = new Map();

        this.clockRunning = false;
        this.remainMs = TURN_SECONDS * 1000;
        this.shownSecs = TURN_SECONDS;
        this.lastTick = Date.now();

        this.buildTable();

        this.pocketPositions = [
          { x: this.left + 20, y: this.top + 20 },
          { x: this.tX, y: this.top - 4 },
          { x: this.right - 20, y: this.top + 20 },
          { x: this.left + 20, y: this.bottom - 20 },
          { x: this.tX, y: this.bottom + 4 },
          { x: this.right - 20, y: this.bottom - 20 },
        ];
        const pg = this.add.graphics().setDepth(2);
        this.pocketPositions.forEach((p) => {
          pg.fillStyle(0x1a0a00, 1); pg.fillCircle(p.x, p.y, 22);
          pg.fillStyle(0x0a0a0a, 1); pg.fillCircle(p.x, p.y, 18);
          pg.fillStyle(0x000000, 1); pg.fillCircle(p.x, p.y, 14);
          pg.lineStyle(2, 0x5c2e10, 0.8); pg.strokeCircle(p.x, p.y, 21);
          pg.lineStyle(1, 0x3d1c08, 0.5); pg.strokeCircle(p.x, p.y, 14);
        });

        this.cueBall = this.physics.add.image(this.headX, this.tY, "cueball");
        this.setupBall(this.cueBall); this.cueBall.num = 0;

        this.balls = [];
        const order = [1, 9, 2, 10, 8, 3, 11, 4, 12, 5, 13, 6, 14, 7, 15];
        let idx = 0;
        for (let row = 0; row < 5; row++) {
          for (let col = 0; col <= row; col++) {
            const num = order[idx++];
            const b = this.physics.add.image(
              this.footX + row * BALL_GAP * 0.866,
              this.tY + (col - row / 2) * BALL_GAP,
              `b${num}`
            );
            this.setupBall(b); b.num = num;
            this.balls.push(b);
          }
        }

        this.physics.add.collider(this.cueBall, this.balls, (cue, ball) => this.onCueHit(cue, ball));
        for (let i = 0; i < this.balls.length; i++)
          for (let j = i + 1; j < this.balls.length; j++)
            this.physics.add.collider(this.balls[i], this.balls[j], (a) => {
              const spd = Math.hypot(a.body.velocity.x, a.body.velocity.y);
              if (spd > 40) playBallHit(Math.min(spd / 10, 80));
            });

        this.aimGfx = this.add.graphics().setDepth(9);
        this.cueGfx = this.add.graphics().setDepth(11);

        this.input.on("pointerdown", this.onDown, this);
        this.input.on("pointermove", this.onMove, this);
        this.input.on("pointerup", this.onUp, this);

        this.startTurn(1, "Break! Player 1's turn");
      }

      setupBall(b) {
        b.setCircle(R, SIZE / 2 - R, SIZE / 2 - R);
        b.setBounce(0.92);
        b.setCollideWorldBounds(true);
        b.body.onWorldBounds = true;
        b.setDepth(5);
        b.setMaxVelocity(NORMAL_BALL_MAX_SPEED);
      }

      buildTable() {
        const { tX, tY, tW, tH } = this;
        const sh = this.add.graphics();
        sh.fillStyle(0x000000, 0.6);
        sh.fillRect(tX - tW / 2 - 20 + 10, tY - tH / 2 - 20 + 10, tW + 40, tH + 40);

        this.add.rectangle(tX, tY, tW + 80, tH + 80, 0x2a0e04);
        this.add.rectangle(tX, tY, tW + 66, tH + 66, 0x3d1c08);
        const grain = this.add.graphics();
        grain.lineStyle(1, 0x5c2e10, 0.3);
        for (let i = -5; i <= 5; i++) grain.lineBetween(tX - tW / 2 - 30, tY + i * 12, tX + tW / 2 + 30, tY + i * 12);
        this.add.rectangle(tX, tY, tW + 50, tH + 50, 0x4a2010);
        this.add.rectangle(tX, tY, tW + 38, tH + 38, 0x3d1c08);
        this.add.rectangle(tX, tY, tW + 6, tH + 6, 0x0d5c3c);

        const felt = this.add.graphics();
        felt.fillStyle(0x1a7a50, 1);
        felt.fillRect(tX - tW / 2, tY - tH / 2, tW, tH);
        felt.lineStyle(1, 0x1d8558, 0.18);
        for (let x = tX - tW / 2; x <= tX + tW / 2; x += 12) felt.lineBetween(x, tY - tH / 2, x + tH, tY + tH / 2);
        felt.lineStyle(1, 0x177048, 0.12);
        for (let x = tX - tW / 2; x <= tX + tW / 2 + tH; x += 12) felt.lineBetween(x, tY - tH / 2, x - tH, tY + tH / 2);

        this.add.circle(tX, tY, 5, 0xffffff, 0.15).setDepth(1);
        const baulk = this.add.graphics().setDepth(1);
        baulk.lineStyle(1, 0xffffff, 0.12);
        const bx = tX - tW * 0.25;
        baulk.lineBetween(bx, tY - tH / 2 + 10, bx, tY + tH / 2 - 10);
        baulk.strokeCircle(bx, tY, tH * 0.18);

        const diamonds = this.add.graphics();
        diamonds.fillStyle(0xffd700, 0.7);
        [
          { x: tX - tW / 4, y: tY - tH / 2 - 14 }, { x: tX + tW / 4, y: tY - tH / 2 - 14 },
          { x: tX - tW / 4, y: tY + tH / 2 + 14 }, { x: tX + tW / 4, y: tY + tH / 2 + 14 },
          { x: tX - tW / 2 - 14, y: tY - tH / 4 }, { x: tX - tW / 2 - 14, y: tY + tH / 4 },
          { x: tX + tW / 2 + 14, y: tY - tH / 4 }, { x: tX + tW / 2 + 14, y: tY + tH / 4 },
        ].forEach((d) => {
          diamonds.fillTriangle(d.x, d.y - 5, d.x - 3.5, d.y, d.x, d.y + 5);
          diamonds.fillTriangle(d.x, d.y - 5, d.x + 3.5, d.y, d.x, d.y + 5);
        });
      }

      // ── Turn flow ─────────────────────────────────────────────────────────
      startClock() {
        this.remainMs = TURN_SECONDS * 1000;
        this.shownSecs = TURN_SECONDS;
        this.lastTick = Date.now();
        this.clockRunning = true;
        setUi((s) => ({ ...s, time: TURN_SECONDS }));
      }

      targetHint(p) {
        const t = this.playerType[p];
        if (!t) return "";
        const left = this.balls.filter((b) => b.active && groupOf(b.num) === t).length;
        return left === 0 ? " — shoot the 8-ball" : ` (${t})`;
      }

      startTurn(next, message, opts = {}) {
        this.currentPlayer = next;
        this.placing = !!opts.ballInHand;
        this.placeZone = opts.zone || null;
        this.isDragging = false;
        this.aimGfx.clear(); this.cueGfx.clear();

        if (this.placing) {
          const live = this.cueBall.active;
          const spot = this.findSpot(live ? this.cueBall.x : this.headX, live ? this.cueBall.y : this.tY);
          if (live) this.cueBall.body.reset(spot.x, spot.y);
          else this.cueBall.enableBody(true, spot.x, spot.y, true, true);
          this.cueBall.setVelocity(0, 0);
          this.drawPlaceRing(true);
        }
        this.pushUi({ turn: next, ballsMoving: false, placing: this.placing, power: 0, message });
        this.startClock();
      }

      timeoutTurn() {
        if (this.shooting || this.cueAnimating || this.winner) return;
        this.isDragging = false;
        if (this.placing) {
          const spot = this.findSpot(this.cueBall.x, this.cueBall.y);
          this.cueBall.body.reset(spot.x, spot.y);
          this.placing = false;
        }
        const next = this.currentPlayer === 1 ? 2 : 1;
        this.startTurn(next, `Time's up! Player ${next}'s turn${this.targetHint(next)}`);
      }

      endGame(winner, reason) {
        this.winner = winner;
        this.clockRunning = false;
        this.pushUi({ winner, winReason: reason, ballsMoving: false, message: `🏆 Player ${winner} wins — ${reason}` });
      }

      // ── Ball-in-hand helpers ──────────────────────────────────────────────
      isSpotValid(x, y, ignore = this.cueBall, zone = this.placeZone) {
        const m = R + 2;
        if (x < this.left + m || x > this.right - m || y < this.top + m || y > this.bottom - m) return false;
        if (zone && x > zone.maxX) return false;
        if (this.pocketPositions.some((p) => Phaser.Math.Distance.Between(x, y, p.x, p.y) < 30)) return false;
        return ![this.cueBall, ...this.balls].some(
          (b) => b !== ignore && b.active && Phaser.Math.Distance.Between(b.x, b.y, x, y) < SIZE
        );
      }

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

      drawPlaceRing(valid) {
        this.aimGfx.clear();
        this.aimGfx.lineStyle(2, valid ? 0x4ade80 : 0xef4444, 0.9);
        this.aimGfx.strokeCircle(this.cueBall.x, this.cueBall.y, R + 5);
      }

      movePlace(ptr) {
        const maxX = this.placeZone ? Math.min(this.right - R - 2, this.placeZone.maxX) : this.right - R - 2;
        const x = Phaser.Math.Clamp(ptr.x, this.left + R + 2, maxX);
        const y = Phaser.Math.Clamp(ptr.y, this.top + R + 2, this.bottom - R - 2);
        this.cueBall.body.reset(x, y);
        this.drawPlaceRing(this.isSpotValid(x, y));
      }

      // ── Input (Phaser pointers cover mouse and touch) ─────────────────────
      onDown(ptr) {
        if (this.winner || this.shooting || this.cueAnimating) return;
        if (this.placing) { this.movePlace(ptr); return; }
        this.isDragging = true;
        this.aimAngle = null;
      }

      onMove(ptr) {
        if (this.winner || this.shooting || this.cueAnimating) return;
        if (this.placing) {
          if (ptr.isDown || !ptr.wasTouch) this.movePlace(ptr);
          return;
        }
        if (!this.isDragging) return;
        if (!this.readAim(ptr)) return;
        setUi((s) => ({ ...s, power: Math.round(this.power) }));
        this.drawAim(this.aimAngle);
      }

      // Aim = direction from pointer to cue ball. Inside a small dead zone the last
      // angle is kept, so the cue can't flip or jitter as the pointer nears the ball.
      readAim(ptr) {
        const dx = this.cueBall.x - ptr.x, dy = this.cueBall.y - ptr.y;
        const dist = Math.hypot(dx, dy);
        if (dist >= AIM_DEAD) this.aimAngle = Math.atan2(dy, dx);
        if (this.aimAngle === null) return false;
        this.power = Math.min(Math.max(0, dist - AIM_DEAD) / POWER_DIST, 1) * 100;
        return true;
      }

      onUp(ptr) {
        if (this.winner || this.shooting || this.cueAnimating) return;
        if (this.placing) {
          if (this.isSpotValid(this.cueBall.x, this.cueBall.y)) {
            this.placing = false;
            this.aimGfx.clear();
            this.pushUi({ placing: false, message: `Player ${this.currentPlayer} — aim and shoot` });
          } else {
            setUi((s) => ({ ...s, message: "Can't place there — too close to a ball or pocket" }));
          }
          return;
        }
        if (!this.isDragging) return;
        this.isDragging = false;
        this.aimGfx.clear();
        if (!this.readAim(ptr) || this.power < 2) {
          this.cueGfx.clear();
          setUi((s) => ({ ...s, power: 0 }));
          return;
        }

        this.cueAnimating = true;
        this.cueAnimT = 0;
        this.cueAnimShot = {
          nx: Math.cos(this.aimAngle), ny: Math.sin(this.aimAngle), power: this.power,
          spd: (this.isBreakShot ? MAX_BREAK_SPEED : MAX_SHOT_SPEED) * (this.power / 100),
          cx: this.cueBall.x, cy: this.cueBall.y, spin: { ...spinRef.current },
        };
        this.clockRunning = false;
        setUi((s) => ({ ...s, power: 0, message: "In motion…" }));
        resetSpin();
      }

      drawAim(angle) {
        this.aimGfx.clear(); this.cueGfx.clear();
        const cx = this.cueBall.x, cy = this.cueBall.y;
        const nx = Math.cos(angle), ny = Math.sin(angle);

        this.aimGfx.lineStyle(1.5, 0xffffff, 0.4);
        for (let i = 1; i < 14; i++) {
          const s = 18 + i * 22, e = s + 13;
          this.aimGfx.lineBetween(cx + nx * s, cy + ny * s, cx + nx * e, cy + ny * e);
        }
        this.aimGfx.lineStyle(1.5, 0xffffff, 0.25);
        this.aimGfx.strokeCircle(cx + nx * 300, cy + ny * 300, R);
        this.aimGfx.lineStyle(1.5, 0xffffff, 0.6);
        this.aimGfx.strokeCircle(cx, cy, SIZE / 2 + 3);
        this._drawCueRaw(cx, cy, nx, ny, 18 + this.power * 0.4, 1.0);
      }

      _drawCueRaw(cx, cy, nx, ny, p, alpha) {
        if (alpha <= 0) return;
        const seg = (w, col, a, d0, d1) => {
          this.cueGfx.lineStyle(w, col, alpha * a);
          this.cueGfx.lineBetween(cx - nx * (p + d0), cy - ny * (p + d0), cx - nx * (p + d1), cy - ny * (p + d1));
        };
        seg(4, 0x4488cc, 0.9, 0, 4);
        seg(5, 0xeeeeee, 1, 4, 10);
        seg(5, 0xe8c87a, 1, 10, 95);
        seg(6, 0xd4a840, 0.97, 95, 155);
        seg(7, 0xc8901a, 0.95, 155, 185);
        seg(9, 0x6a3510, 0.9, 185, 255);
        seg(10, 0x3a1a08, 0.85, 255, 270);
      }

      // ── Spin physics ──────────────────────────────────────────────────────
      // Vertical spin (follow / draw) and side throw are applied at first ball contact.
      // Side spin also kicks the cue ball sideways off the first rail it meets.
      onCueHit(cue, ball) {
        const spd = Math.hypot(cue.body.velocity.x, cue.body.velocity.y);
        if (spd > 40) playBallHit(Math.min(spd / 10, 100));
        const s = this.shot;
        if (!s || s.contact) return;
        s.contact = true;
        s.firstHit = ball.num;

        const pv = this._prev.get(cue);
        const pre = pv ? Math.hypot(pv.x, pv.y) : 0;
        if (pre < 1) return;
        const dx = pv.x / pre, dy = pv.y / pre;

        // Follow (top spin, y < 0) pushes the cue ball on; draw (y > 0) pulls it back.
        // Applied gradually in onWorldStep (cloth friction converts spin to motion over
        // a moment) instead of as an instant velocity jump inside the collision callback.
        const k = -this.cueVert * pre * 0.45;
        this.spinPush = { x: dx * k, y: dy * k, left: SPIN_RAMP };

        // Side spin: cue ball squirts one way, object ball is thrown the other.
        const rot = (v, a) => {
          const c = Math.cos(a), sn = Math.sin(a);
          const x = v.x * c - v.y * sn, y = v.x * sn + v.y * c;
          v.x = x; v.y = y;
        };
        rot(cue.body.velocity, this.cueSide * 0.04);
        rot(ball.body.velocity, -this.cueSide * 0.06);
        this.cueVert = 0;
        this.cueSide *= 0.5;
      }

      // Runs after every fixed physics step, so friction and spin transfer don't
      // depend on the display frame rate. _prev holds each ball's velocity at the end
      // of the previous step, i.e. its pre-impact velocity inside collision callbacks.
      onWorldStep() {
        if (!this.shotFired) return;
        const dt = 1 / this.physics.world.fps;
        const cue = this.cueBall;

        const sp = this.spinPush;
        if (sp && cue.active) {
          const f = Math.min(dt, sp.left) / SPIN_RAMP;
          cue.body.velocity.x += sp.x * f;
          cue.body.velocity.y += sp.y * f;
          sp.left -= dt;
          if (sp.left <= 0) this.spinPush = null;
        }

        [cue, ...this.balls].forEach((b) => {
          if (!b.active || !b.body) return;
          const v = b.body.velocity;
          const speed = Math.hypot(v.x, v.y);
          if (speed > 0) {
            const next = rollingSpeedAfterStep(speed, dt);
            if (next === 0) v.set(0, 0);
            else v.scale(next / speed);
          }
          this._prev.set(b, { x: v.x, y: v.y });
        });
      }

      onWorldBounds(body, up, down, left, right) {
        const b = body.gameObject;
        if (!b || !this.shotFired) return;
        const pv = this._prev.get(b);
        const pspd = pv ? Math.hypot(pv.x, pv.y) : 0;
        if (pspd > 80) playWallBounce();
        if (this.shot && this.shot.contact) this.shot.railAfter = true;

        if (b === this.cueBall && Math.abs(this.cueSide) > 0.02 && pspd > 40) {
          const dx = pv.x / pspd, dy = pv.y / pspd;
          const rpx = -dy, rpy = dx; // right-hand perpendicular of travel direction
          const kick = this.cueSide * pspd * 0.3;
          if (left || right) b.body.velocity.y += rpy * kick;
          else b.body.velocity.x += rpx * kick;
          this.cueSide *= 0.5;
        }
      }

      fireShot() {
        const { nx, ny, spd, power, spin } = this.cueAnimShot;
        let ax = nx, ay = ny;
        const off = Math.hypot(spin.x, spin.y);
        if (off > 0.85) { // miscue when striking near the edge of the ball
          const a = Phaser.Math.FloatBetween(-0.12, 0.12) * ((off - 0.85) / 0.15);
          ax = nx * Math.cos(a) - ny * Math.sin(a);
          ay = nx * Math.sin(a) + ny * Math.cos(a);
        }
        this.cueSide = spin.x;
        this.cueVert = spin.y;
        this.spinPush = null;
        // Raise the velocity cap only during the opening break, including transfer to rack balls.
        const ballSpeedCap = this.isBreakShot ? BREAK_BALL_MAX_SPEED : NORMAL_BALL_MAX_SPEED;
        for (const b of [this.cueBall, ...this.balls]) {
          if (b.active && b.body) b.setMaxVelocity(ballSpeedCap);
        }
        this.cueBall.setVelocity(ax * spd, ay * spd);
        this._prev.set(this.cueBall, { x: ax * spd, y: ay * spd });

        const myType = this.playerType[this.currentPlayer];
        this.shot = {
          firstHit: null, contact: false, railAfter: false, potted: [], cuePotted: false,
          isBreak: this.isBreakShot, spin: { ...spin }, power, angle: Math.atan2(ny, nx),
          clearedBefore: !!myType && this.balls.every((b) => !b.active || groupOf(b.num) !== myType),
        };
        playBallHit(power);
        this.shooting = true;
        this.shotFired = true;
        this.settleFrames = 0;
        setUi((s) => ({ ...s, ballsMoving: true }));
      }

      // ── Frame loop ────────────────────────────────────────────────────────
      update() {
        const now = Date.now();
        const dt = now - this.lastTick;
        this.lastTick = now;

        // Shot clock uses wall-clock time, so hiding the tab doesn't pause it.
        if (this.clockRunning && !this.winner) {
          this.remainMs -= dt;
          const secs = Math.max(0, Math.ceil(this.remainMs / 1000));
          if (secs !== this.shownSecs) { this.shownSecs = secs; setUi((s) => ({ ...s, time: secs })); }
          if (this.remainMs <= 0) { this.clockRunning = false; this.timeoutTurn(); }
        }

        if (this.cueAnimating) {
          this.cueAnimT += dt / 1000;
          const { nx, ny, power, cx, cy } = this.cueAnimShot;
          const LUNGE = 0.075, FADE = 0.14;
          this.cueGfx.clear(); this.aimGfx.clear();
          const base = 18 + power * 0.4;
          if (this.cueAnimT < LUNGE) {
            const p = this.cueAnimT / LUNGE;
            this._drawCueRaw(cx, cy, nx, ny, base * (1 - p) - 4 * p, 1.0);
          } else {
            const f = (this.cueAnimT - LUNGE) / FADE;
            if (f < 1) {
              this._drawCueRaw(cx, cy, nx, ny, base * f * 0.5, 1.0 - f);
            } else {
              this.cueGfx.clear();
              this.cueAnimating = false;
              this.fireShot();
            }
          }
          return;
        }

        if (!this.shooting) return;

        // Pocketing: record only; rules are judged once everything stops.
        this.balls.forEach((b) => {
          if (!b.active) return;
          if (this.pocketPositions.some((p) => Phaser.Math.Distance.Between(b.x, b.y, p.x, p.y) < 22)) {
            playPocket();
            b.disableBody(true, true);
            this.pottedAll.push(b.num);
            this.shot.potted.push(b.num);
          }
        });
        if (this.cueBall.active &&
            this.pocketPositions.some((p) => Phaser.Math.Distance.Between(this.cueBall.x, this.cueBall.y, p.x, p.y) < 22)) {
          playPocket();
          this.cueBall.disableBody(true, true);
          this.shot.cuePotted = true;
        }

        const active = [this.cueBall, ...this.balls].filter((b) => b.active && b.body);
        const stopped = active.every((b) => b.body.velocity.x === 0 && b.body.velocity.y === 0);
        this.settleFrames = stopped ? this.settleFrames + 1 : 0;
        if (this.settleFrames >= this.SETTLE_NEEDED && this.shotFired) {
          this.shotFired = false; this.shooting = false; this.settleFrames = 0;
          this.resolveTurn();
        }
      }

      // ── Rules (8-ball, simplified WPA/BCA style) ──────────────────────────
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
          ball8.enableBody(true, spot.x, spot.y, true, true);
          ball8.setVelocity(0, 0);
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

      logShot(s, player, foul) {
        this.shotLog.push({
          player, angle: +s.angle.toFixed(4), power: Math.round(s.power),
          spin: { x: +s.spin.x.toFixed(2), y: +s.spin.y.toFixed(2) },
          firstHit: s.firstHit, potted: [...s.potted], cuePotted: s.cuePotted, foul, t: Date.now(),
        });
      }

      syncScores() {
        const own = (p) => {
          const t = this.playerType[p];
          return t ? this.pottedAll.filter((n) => groupOf(n) === t) : [];
        };
        const neutral = this.playerType[1] ? this.pottedAll.filter((n) => n === 8) : [...this.pottedAll];
        const p1 = own(1), p2 = own(2);
        setUi((s) => ({
          ...s,
          p1: { ...s.p1, score: p1.length, potted: p1, type: this.playerType[1] },
          p2: { ...s.p2, score: p2.length, potted: p2, type: this.playerType[2] },
          neutral,
        }));
      }

      pushUi(patch) { this.syncScores(); setUi((s) => ({ ...s, ...patch })); }
    }

    gameRef.current = new Phaser.Game({
      type: Phaser.AUTO,
      parent: mountRef.current,
      backgroundColor: "#0d1117",
      scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH, width: 1000, height: 600 },
      physics: { default: "arcade", arcade: { debug: false, gravity: { x: 0, y: 0 }, fps: 240 } },
      scene: PoolScene,
    });

    return () => {
      gameRef.current?.destroy(true);
      gameRef.current = null;
      sceneRef.current = null;
    };
    // eslint-disable-next-line
  }, [session]);

  // ── Automatic result submission ───────────────────────────────────────────
  const sendResult = useCallback(async () => {
    const cur = uiRef.current;
    if (!onSubmitResult || mySeat == null || !cur.winner) return;
    setSubmit({ status: "sending", error: null });
    try {
      await onSubmitResult(cur.winner === mySeat ? "win" : "loss", {
        winnerSeat: cur.winner,
        winnerId: cur.winner === 1 ? match?.player1Id : match?.player2Id,
        scores: { p1: cur.p1.score, p2: cur.p2.score },
        reason: cur.winReason,
        shots: sceneRef.current?.shotLog ?? [],
      });
      setSubmit({ status: "sent", error: null });
    } catch (err) {
      setSubmit({ status: "error", error: err?.message || "Couldn't submit the result." });
    }
  }, [onSubmitResult, mySeat, match]);

  useEffect(() => {
    if (ui.winner && onSubmitResult && !submittedRef.current) {
      submittedRef.current = true;
      sendResult();
    }
  }, [ui.winner, onSubmitResult, sendResult]);

  const playAgain = () => {
    submittedRef.current = false;
    setSubmit({ status: "idle", error: null });
    setSpin({ x: 0, y: 0 });
    setUi(makeUi(match));
    setSession((n) => n + 1);
  };

  // ── Render ────────────────────────────────────────────────────────────────
  const rack = [
    ...ui.p1.potted.map((n) => ({ n, owner: 1 })),
    ...ui.p2.potted.map((n) => ({ n, owner: 2 })),
    ...ui.neutral.map((n) => ({ n, owner: 0 })),
  ].sort((a, b) => a.n - b.n);
  const timerRunning = !ui.winner && !ui.ballsMoving;
  const spinLocked = ui.ballsMoving || !!ui.winner || ui.placing;

  return (
    <div style={{
      minHeight: "100vh", background: "linear-gradient(160deg,#0d1117 0%,#12151e 100%)",
      display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
      fontFamily: "'Georgia','Times New Roman',serif", userSelect: "none", padding: 16,
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
        <span style={{ fontSize: "1.5rem" }}>🎱</span>
        <h1 style={{ margin: 0, fontSize: "1.6rem", letterSpacing: 4, color: "#e8c97a", textTransform: "uppercase", textShadow: "0 0 18px rgba(232,201,122,0.5)" }}>
          TheCueArena
        </h1>
        <span style={{ fontSize: "1.5rem" }}>🎱</span>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 14, marginBottom: 10, width: "100%", maxWidth: 1100, justifyContent: "space-between" }}>
        <PlayerPanel player={1} data={ui.p1} isActive={ui.turn === 1 && !ui.winner} timeLeft={ui.turn === 1 ? ui.time : TURN_SECONDS} timerRunning={timerRunning} />
        <div style={{ flex: "1 1 220px", textAlign: "center" }}>
          <div style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 10, padding: "8px 16px", color: ui.winner ? "#fbbf24" : "#e2e8f0", fontSize: 13 }}>
            {ui.message}
          </div>
        </div>
        <PlayerPanel player={2} data={ui.p2} isActive={ui.turn === 2 && !ui.winner} timeLeft={ui.turn === 2 ? ui.time : TURN_SECONDS} timerRunning={timerRunning} />
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", alignItems: "center", gap: 10, width: "100%", maxWidth: 1260 }}>
        <PowerMeter pct={ui.power} />

        <div style={{ flex: "1 1 600px", minWidth: 0, maxWidth: 1000 }}>
          <div style={{ borderRadius: 14, overflow: "hidden", boxShadow: "0 0 50px rgba(0,0,0,0.8),0 0 16px rgba(232,201,122,0.07)", border: "2px solid rgba(232,201,122,0.15)" }}>
            <div ref={mountRef} style={{ width: "100%", aspectRatio: "1000 / 600", touchAction: "none" }} />
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <PottedRack items={rack} />
          <SpinIndicator spin={spin} onChange={setSpin} disabled={spinLocked} />
        </div>
      </div>

      <div style={{ marginTop: 10, display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 20, color: "#4a4a5a", fontSize: 11, letterSpacing: 1 }}>
        <span>🖱 DRAG from cue ball to aim · release to shoot</span>
        <span>↔ DISTANCE = POWER</span>
        <span>🎯 DRAG the spin dial: top = follow, bottom = draw</span>
        <span>✋ BALL IN HAND: drag the cue ball, release to place</span>
      </div>

      {ui.winner && (
        <ResultOverlay
          ui={ui} mySeat={mySeat} hasSubmit={!!onSubmitResult}
          submit={submit} onRetry={sendResult} onPlayAgain={playAgain}
        />
      )}
    </div>
  );
}
