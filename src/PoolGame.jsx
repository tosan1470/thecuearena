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
const AIM_DEAD = 14;
const POWER_DIST = 200;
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

        this.aimAngle = null;

        this.currentPlayer = 1;
        this.playerType = { 1: null, 2: null };
        this.pottedAll = [];
        this.shotLog = [];
        this.isBreakShot = true;
        this.shot = null;

        this.shooting = false;
        this.isDragging = false;
        this.power = 0;
        this.winner = null;
        this.settleTime = 0;
        this.simAccumulator = 0;

        this.placing = false;
        this.placeZone = null;

        this.cueAnimating = false;
        this.cueAnimT = 0;
        this.cueAnimShot = null;
        this.cueImpactDone = false;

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

        this.cueBall = this.add.image(this.headX, this.tY, "cueball");
        this.setupBall(this.cueBall); this.cueBall.num = 0;

        this.balls = [];
        const order = [1, 9, 2, 10, 8, 3, 11, 4, 12, 5, 13, 6, 14, 7, 15];
        let idx = 0;
        for (let row = 0; row < 5; row++) {
          for (let col = 0; col <= row; col++) {
            const num = order[idx++];
            const b = this.add.image(
              this.footX + row * BALL_GAP * 0.866,
              this.tY + (col - row / 2) * BALL_GAP,
              `b${num}`
            );
            this.setupBall(b); b.num = num;
            this.balls.push(b);
          }
        }

        this.aimGfx = this.add.graphics().setDepth(9);
        this.cueGfx = this.add.graphics().setDepth(11);

        this.input.on("pointerdown", this.onDown, this);
        this.input.on("pointermove", this.onMove, this);
        this.input.on("pointerup", this.onUp, this);

        this.startTurn(1, "Break! Player 1's turn");
      }

      setupBall(b) {
        resetMotion(b);
        b.setDepth(5);
      }

      resetBall(b, x, y) {
        resetMotion(b);
        b.setPosition(x, y).setActive(true).setVisible(true);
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
          this.resetBall(this.cueBall, spot.x, spot.y);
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
          this.resetBall(this.cueBall, spot.x, spot.y);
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
        this.resetBall(this.cueBall, x, y);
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
        this.cueImpactDone = false;
        this.cueAnimShot = {
          nx: Math.cos(this.aimAngle), ny: Math.sin(this.aimAngle), power: this.power,
          spd: shotSpeed(this.power, this.isBreakShot),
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

      // ── Fixed-step planar billiards simulation ──────────────────────────
      checkPocket(b) {
        if (!b.active) return false;
        if (!this.pocketPositions.some((p) => (b.x - p.x) ** 2 + (b.y - p.y) ** 2 < 22 ** 2)) return false;
        resetMotion(b);
        b.setActive(false).setVisible(false);
        playPocket();
        if (b.num === 0) this.shot.cuePotted = true;
        else {
          this.pottedAll.push(b.num);
          this.shot.potted.push(b.num);
        }
        return true;
      }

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
          if (hit > 60) playWallBounce();
        }
        this.checkPocket(b);
      }

      physicsStep(dt) {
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
              if (impact > 40) playBallHit(Math.min(impact / 10, 100));
            }
          }
          for (const b of balls) this.constrainBall(b);
        }
        const stopped = balls.every((b) => !b.active || isResting(b));
        this.settleTime = stopped ? this.settleTime + dt : 0;
        if (this.settleTime >= 0.15) {
          this.shooting = false;
          this.settleTime = 0;
          this.simAccumulator = 0;
          for (const b of balls) if (b.active) resetMotion(b);
          this.resolveTurn();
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
        playBallHit(power);
        this.shooting = true;
        this.settleTime = 0;
        this.simAccumulator = 0;
        setUi((s) => ({ ...s, ballsMoving: true }));
      }

      // ── Frame loop ────────────────────────────────────────────────────────
      update(_time, frameDelta) {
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

        let launchedThisFrame = false;
        if (this.cueAnimating) {
          this.cueAnimT += Math.min(Math.max(frameDelta ?? dt, 0), 100) / 1000;
          const { nx, ny, power, cx, cy } = this.cueAnimShot;
          const LUNGE = 0.075, FADE = 0.14;
          this.cueGfx.clear(); this.aimGfx.clear();
          const base = 18 + power * 0.4;
          if (this.cueAnimT < LUNGE) {
            const p = this.cueAnimT / LUNGE;
            this._drawCueRaw(cx, cy, nx, ny, base * (1 - p) + R * p, 1.0);
          } else {
            if (!this.cueImpactDone) {
              this.cueImpactDone = true;
              this.fireShot();
              launchedThisFrame = true;
            }
            const f = (this.cueAnimT - LUNGE) / FADE;
            if (f < 1) {
              this._drawCueRaw(cx, cy, nx, ny, R + 5 * f, 1.0 - f);
            } else {
              this.cueGfx.clear();
              this.cueAnimating = false;
            }
          }
        }

        if (!this.shooting || launchedThisFrame) return;
        // Limit catch-up after a sleeping tab; normal rendering at any frame
        // rate drives the same 480 physics steps per simulated second.
        this.simAccumulator += Math.min(Math.max(frameDelta ?? dt, 0), 100) / 1000;
        while (this.shooting && this.simAccumulator + 1e-10 >= PHYSICS_DT) {
          this.simAccumulator -= PHYSICS_DT;
          this.physicsStep(PHYSICS_DT);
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
