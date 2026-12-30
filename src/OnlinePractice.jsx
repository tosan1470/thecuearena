import React, { useEffect, useRef, useState, useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import PoolGame from "./PoolGame";
import logo from "./assets/logo.png";

const API = "/api/practice/rooms";
const STORAGE = "thecuearena-free-practice:";
const cleanCode = (value) => String(value || "").trim().toUpperCase().replace(/[^A-F0-9]/g, "").slice(0, 6);
function remembered(roomId) {
  if (!roomId) return null;
  try {
    const v = JSON.parse(sessionStorage.getItem(STORAGE + roomId));
    return v?.roomId === roomId && (v.seat === 1 || v.seat === 2) && typeof v.token === "string" ? v : null;
  } catch { return null; }
}
async function request(path, { token, body, signal } = {}) {
  const options = { method: body === undefined ? "GET" : "POST", signal,
    headers: { ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }) } };
  if (body !== undefined) options.body = JSON.stringify(body);
  const res = await fetch(API + path, options);
  let data;
  try { data = await res.json(); } catch { throw new Error("Free practice server is unavailable. Start the Codespace dev server."); }
  if (!res.ok) throw Object.assign(new Error(data.error || "Practice request failed"), { status: res.status });
  return data;
}
const button = { background: "#d4af37", color: "#15130d", border: "none", borderRadius: 8,
  padding: "10px 15px", fontWeight: 700, cursor: "pointer", fontSize: 13 };
const secondary = { ...button, background: "#20242c", color: "#e8d9b6", border: "1px solid #62532e" };

export default function OnlinePractice() {
  const [params, setParams] = useSearchParams();
  const initial = cleanCode(params.get("room"));
  const [session, setSession] = useState(() => remembered(initial));
  const [roomCode, setRoomCode] = useState(initial);
  const [snapshot, setSnapshot] = useState(null);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const activeSession = useRef(session);
  activeSession.current = session;

  const accept = useCallback((snap) => {
    if (!snap || activeSession.current?.roomId !== snap.roomId) return;
    setSnapshot((prev) => !prev || prev.roomId !== snap.roomId || snap.seq > prev.seq ? snap : prev);
  }, []);
  const leave = () => {
    if (activeSession.current) sessionStorage.removeItem(STORAGE + activeSession.current.roomId);
    activeSession.current = null;
    setSession(null); setSnapshot(null); setConnected(false); setError(""); setCopied(false);
    setParams({ online: "1" }, { replace: true });
  };
  async function enter(kind) {
    if (busy) return;
    const code = cleanCode(roomCode);
    if (kind === "join" && code.length !== 6) { setError("Enter the six-character room code."); return; }
    setBusy(true); setError(""); setSnapshot(null); setConnected(false);
    try {
      const data = await request(kind === "create" ? "" : "/" + code + "/join", { body: {} });
      const next = { roomId: data.roomId, seat: data.seat, token: data.token };
      activeSession.current = next;
      sessionStorage.setItem(STORAGE + next.roomId, JSON.stringify(next));
      setSession(next); setRoomCode(next.roomId); accept(data.snapshot);
      setParams({ online: "1", room: next.roomId }, { replace: true });
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    let alive = true, retryTimer = null, reader = null;
    let lastStream = 0, lastGood = 0, polling = false;
    // A forwarded dev-server port may buffer streaming responses. Use the
    // same authoritative state endpoint until the stream is delivering frames.
    const acceptConnection = (snap, fromStream = false) => {
      if (!alive) return;
      lastGood = Date.now();
      if (fromStream) lastStream = lastGood;
      accept(snap);
      setConnected(true); setError("");
    };
    const fallback = setInterval(async () => {
      if (!alive || polling || Date.now() - lastStream < 1700) return;
      polling = true;
      try {
        const snap = await request("/" + session.roomId + "/state", { token: session.token, signal: controller.signal });
        acceptConnection(snap);
      } catch (err) {
        if (!alive) return;
        if ([401, 404].includes(err.status)) { setConnected(false); setError(err.message); }
        else if (Date.now() - lastGood > 2200) {
          setConnected(false); setError("Connection interrupted. Reconnecting…");
        }
      } finally { polling = false; }
    }, 100);
    const wait = () => new Promise((resolve) => { retryTimer = setTimeout(resolve, 900); });
    const run = async () => {
      while (alive) {
        try {
          const response = await fetch(API + "/" + session.roomId + "/events", {
            headers: { Authorization: "Bearer " + session.token }, signal: controller.signal,
            cache: "no-store",
          });
          if (!response.ok) {
            const info = await response.json().catch(() => ({}));
            if ([401,404].includes(response.status)) {
              if (alive) { setError(info.error || "Room expired. Leave and create a new room."); setConnected(false); }
              return;
            }
            throw new Error(info.error || "Connection unavailable");
          }
          if (!response.body) throw new Error("Streaming unavailable");
          reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          while (alive) {
            const { value, done } = await reader.read();
            if (done) throw new Error("Connection closed");
            buffer += decoder.decode(value, { stream: true });
            // Server sends one JSON snapshot in each SSE data frame.
            let cut;
            while ((cut = buffer.indexOf("\n\n")) >= 0) {
              const packet = buffer.slice(0, cut);
              buffer = buffer.slice(cut + 2);
              if (!packet.startsWith("data: ")) continue;
              const snap = JSON.parse(packet.slice(6));
              if (!alive) return;
              acceptConnection(snap, true);
            }
          }
        } catch (err) {
          if (!alive || controller.signal.aborted) return;
          if (Date.now() - lastGood > 2200) { setConnected(false); setError("Connection interrupted. Reconnecting…"); }
          await wait();
        } finally {
          if (reader) { reader.releaseLock(); reader = null; }
        }
      }
    };
    run();
    return () => {
      alive = false;
      controller.abort();
      clearTimeout(retryTimer);
      clearInterval(fallback);
      if (reader) reader.cancel().catch(() => {});
    };
  }, [session?.roomId, session?.token, accept]);

  const sendAction = async (action) => {
    const current = activeSession.current;
    if (!current || !connected) throw new Error("Wait for the room connection");
    const snap = await request("/" + current.roomId + "/action", { token: current.token, body: action });
    accept(snap);
    return snap;
  };
  // A slow preview request must not block the real shot or placement request.
  const sendPreview = async (action) => {
    const current = activeSession.current;
    if (!current || !connected) throw new Error("Disconnected");
    const snap = await request("/" + current.roomId + "/action", {
      token: current.token, body: action, signal: AbortSignal.timeout(2000),
    });
    accept(snap);
  };
  if (!session) return (
    <div style={{ minHeight: "100vh", background: "#0d1117", color: "#f0e5cb", display: "grid", placeItems: "center", padding: 20, fontFamily: "Arial,sans-serif" }}>
      <div style={{ width: "100%", maxWidth: 420, padding: 22, boxSizing: "border-box", background: "#171b23", border: "1px solid #66552d", borderRadius: 15 }}>
        <img src={logo} alt="thecuearena" style={{ width: 78, display: "block", margin: "0 auto 16px" }} />
        <h1 style={{ fontSize: 20, textAlign: "center", margin: "0 0 8px" }}>Free multiplayer practice</h1>
        <p style={{ fontSize: 13, color: "#b6b1a6", textAlign: "center", margin: "0 0 20px" }}>Create a room or join a second player. No entry fees, deposits or prizes.</p>
        <button type="button" disabled={busy} onClick={() => enter("create")} style={{ ...button, width: "100%" }}>Create practice room</button>
        <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
          <input aria-label="Room code" value={roomCode} onChange={(e) => setRoomCode(cleanCode(e.target.value))}
            placeholder="Room code" maxLength={6} style={{ minWidth: 0, flex: 1, background: "#0d1117", color: "#f0e5cb",
              padding: 10, border: "1px solid #66552d", borderRadius: 8, fontSize: 14, textTransform: "uppercase" }} />
          <button type="button" disabled={busy} onClick={() => enter("join")} style={secondary}>Join room</button>
        </div>
        {error && <p role="alert" style={{ color: "#fca5a5", fontSize: 13 }}>{error}</p>}
        <a href="/game" style={{ color: "#d4af37", display: "block", textAlign: "center", fontSize: 13, marginTop: 18 }}>Back to local practice</a>
      </div>
    </div>
  );
  const share = new URL("/game", window.location.origin);
  share.searchParams.set("online", "1"); share.searchParams.set("room", session.roomId);
  const shareUrl = share.toString();
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(shareUrl); setCopied(true); }
    catch { setError("Copy the room link from the address bar."); }
  };
  return (
    <div style={{ background: "#0d1117", color: "#f0e5cb", minHeight: "100vh", fontFamily: "Arial,sans-serif" }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "center", gap: 12, padding: "10px 14px",
        borderBottom: "1px solid #4b4129", background: "#171b23", fontSize: 13 }}>
        <strong style={{ color: "#d4af37" }}>Free practice · Room {session.roomId}</strong>
        <span>You are Player {session.seat}</span>
        <span style={{ color: connected ? "#4ade80" : "#fbbf24" }}>{connected ? "Connected" : "Connecting…"}</span>
        <span>{snapshot?.players === 2 ? "2/2 players" : "Waiting for Player 2"}</span>
        <button onClick={copyLink} style={secondary}>{copied ? "Copied" : "Copy room link"}</button>
        <button onClick={leave} style={secondary}>Leave room</button>
        {error && <span role="alert" style={{ color: "#fca5a5" }}>{error}</span>}
      </div>
      {snapshot ? <PoolGame online={{ roomId: session.roomId, seat: session.seat, snapshot, connected, sendAction, sendPreview, onLeave: leave }} /> :
        <p style={{ textAlign: "center", padding: 32 }}>Connecting to the practice table…</p>}
    </div>
  );
}
