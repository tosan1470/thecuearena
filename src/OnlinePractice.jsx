import React, { useEffect, useRef, useState, useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import PoolGame from "./PoolGame";
import PracticeCameras from "./PracticeCameras";
import logo from "./assets/logo.png";

const API = "/api/practice/rooms";
const STORAGE = "thecuearena-free-practice:";
const cleanCode = (value) => String(value || "").trim().toUpperCase().replace(/[^A-F0-9]/g, "").slice(0, 6);
const storageKey = (roomId, role) => STORAGE + (role === "spectator" ? "watch:" : "") + roomId;
function remembered(roomId, role = "player") {
  if (!roomId) return null;
  try {
    const v = JSON.parse(sessionStorage.getItem(storageKey(roomId, role)));
    if (v?.roomId !== roomId || typeof v.token !== "string") return null;
    if (role === "spectator") return v.role === "spectator" && v.seat === null ? v : null;
    return (v.seat === 1 || v.seat === 2) ? { ...v, role: "player" } : null;
  } catch { return null; }
}
function remember(session) {
  try { sessionStorage.setItem(storageKey(session.roomId, session.role), JSON.stringify(session)); }
  catch { /* Private/blocked browser storage: the current tab still works. */ }
}
function forget(session) {
  try { sessionStorage.removeItem(storageKey(session.roomId, session.role)); } catch {}
}
async function request(path, { token, body, signal, keepalive } = {}) {
  const options = { method: body === undefined ? "GET" : "POST", signal, keepalive,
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

function PracticeChat({ messages, spectator, connected, onSend }) {
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const list = useRef(null);
  const lastId = messages.at(-1)?.id;
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [lastId]);
  async function submit(event) {
    event.preventDefault();
    if (!connected || spectator || sending || !message.trim()) return;
    const text = message.trim();
    setSending(true); setError("");
    try {
      await onSend(text);
      setMessage((current) => current.trim() === text ? "" : current);
    } catch (err) {
      setError(err.message || "Message not sent. Please try again.");
    } finally { setSending(false); }
  }
  return (
    <section aria-label="Room chat" style={{ maxWidth: 1000, margin: "0 auto", padding: "0 16px 24px" }}>
      <div style={{ background: "#171b23", border: "1px solid #4b4129", borderRadius: 12, padding: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 10 }}>
          <strong style={{ color: "#d4af37", fontSize: 14 }}>Live chat</strong>
          <span style={{ fontSize: 12, color: "#b6b1a6" }}>{spectator ? "Players only · View only" : "Visible to room viewers"}</span>
        </div>
        <div ref={list} role="log" aria-label="Chat messages" aria-live="polite"
          style={{ maxHeight: 180, minHeight: 50, overflowY: "auto", display: "grid", gap: 8, marginBottom: 12 }}>
          {messages.length === 0 && <span style={{ fontSize: 13, color: "#b6b1a6" }}>No messages yet.</span>}
          {messages.map((item) => (
            <div key={item.id} style={{ display: "flex", gap: 8, alignItems: "baseline", fontSize: 13, overflowWrap: "anywhere", minWidth: 0 }}>
              <strong style={{ color: "#d4af37", flexShrink: 0 }}>Player {item.seat}:</strong>
              <span style={{ whiteSpace: "pre-wrap", minWidth: 0 }}>{item.message}</span>
            </div>
          ))}
        </div>
        {!spectator && <form onSubmit={submit} style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input aria-label="Chat message" maxLength={240} value={message} onChange={(e) => setMessage(e.target.value)}
            placeholder={connected ? "Message your opponent…" : "Reconnecting to chat…"} disabled={!connected}
            style={{ minWidth: 0, flex: 1, background: "#0d1117", color: "#f0e5cb", border: "1px solid #66552d", borderRadius: 8, padding: 10, fontSize: 13 }} />
          <button type="submit" style={button} disabled={!connected || sending || !message.trim()}>{sending ? "Sending…" : "Send"}</button>
        </form>}
        {error && <p role="alert" style={{ color: "#fca5a5", fontSize: 12, marginBottom: 0 }}>{error}</p>}
      </div>
    </section>
  );
}

export default function OnlinePractice() {
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const previousMargin = document.body.style.margin;
    const previousBackground = document.body.style.background;
    document.body.style.margin = "0";
    document.body.style.background = "#0d1117";
    return () => {
      document.body.style.margin = previousMargin;
      document.body.style.background = previousBackground;
    };
  }, []);
  const initial = cleanCode(params.get("room"));
  const watchLink = params.get("watch") === "1";
  const [session, setSession] = useState(() => remembered(initial, watchLink ? "spectator" : "player"));
  const [roomCode, setRoomCode] = useState(initial);
  const [snapshot, setSnapshot] = useState(null);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [copied, setCopied] = useState("");
  const [fallbackLink, setFallbackLink] = useState("");
  const activeSession = useRef(session);
  activeSession.current = session;

  const accept = useCallback((snap, token) => {
    if (!snap || activeSession.current?.roomId !== snap.roomId || activeSession.current?.token !== token) return;
    setSnapshot((prev) => !prev || prev.roomId !== snap.roomId || snap.seq > prev.seq ? snap : prev);
  }, []);
  const leave = () => {
    const current = activeSession.current;
    if (current?.role === "spectator") {
      forget(current);
      request("/" + current.roomId + "/leave", { token: current.token, body: {}, keepalive: true }).catch(() => {});
    }
    // Player seats stay reserved: re-enter the same room in this browser tab
    // to restore your seat after navigating away or losing the connection.
    activeSession.current = null;
    setSession(null); setSnapshot(null); setConnected(false); setError(""); setConnectionError(""); setCopied(""); setFallbackLink("");
    setParams({ online: "1" }, { replace: true });
  };
  async function enter(kind) {
    if (busy) return;
    const code = cleanCode(roomCode);
    const role = kind === "watch" ? "spectator" : "player";
    if (kind !== "create" && code.length !== 6) { setError("Enter the six-character room code."); return; }
    setBusy(true); setError(""); setConnectionError(""); setSnapshot(null); setConnected(false);
    try {
      let next = kind !== "create" ? remembered(code, role) : null;
      let snap;
      // A previously assigned seat can reconnect even if both seats are filled.
      if (next) {
        try { snap = await request("/" + code + "/state", { token: next.token }); }
        catch (err) {
          if (![401, 404].includes(err.status)) throw err;
          forget(next); next = null;
        }
      }
      if (!next) {
        const path = kind === "create" ? "" : "/" + code + "/" + (kind === "watch" ? "watch" : "join");
        const data = await request(path, { body: {} });
        next = { roomId: data.roomId, role, seat: data.seat, token: data.token };
        snap = data.snapshot;
      }
      activeSession.current = next;
      remember(next);
      setSession(next); setRoomCode(next.roomId); accept(snap, next.token);
      setParams({ online: "1", room: next.roomId, ...(role === "spectator" ? { watch: "1" } : {}) }, { replace: true });
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    let alive = true, expired = false, retryTimer = null, resolveRetry = null, reader = null;
    let lastStream = 0, lastGood = Date.now(), polling = false;
    let offline = navigator.onLine === false;
    const onOffline = () => {
      offline = true; lastStream = 0;
      setConnected(false); setConnectionError("Connection interrupted. Reconnecting…");
    };
    const onOnline = () => { offline = false; lastStream = 0; };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    if (offline) onOffline();
    // A forwarded dev-server port may buffer streaming responses. Use the
    // same authoritative state endpoint until the stream is delivering frames.
    const acceptConnection = (snap, fromStream = false) => {
      if (!alive || expired || offline) return;
      lastGood = Date.now();
      if (fromStream) lastStream = lastGood;
      accept(snap, session.token);
      setConnected(true); setConnectionError("");
    };
    const fallback = setInterval(async () => {
      if (!alive || expired || offline || polling || Date.now() - lastStream < 1700) return;
      polling = true;
      try {
        const snap = await request("/" + session.roomId + "/state", { token: session.token, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]) });
        acceptConnection(snap);
      } catch (err) {
        if (!alive) return;
        if ([401, 404].includes(err.status)) { expired = true; setConnected(false); setConnectionError(err.message); controller.abort(); }
        else if (Date.now() - lastGood > 2200) {
          setConnected(false); setConnectionError("Connection interrupted. Reconnecting…");
        }
      } finally { polling = false; }
    }, 100);
    const wait = () => new Promise((resolve) => { resolveRetry = resolve; retryTimer = setTimeout(resolve, 900); });
    const run = async () => {
      while (alive && !expired) {
        try {
          const response = await fetch(API + "/" + session.roomId + "/events", {
            headers: { Authorization: "Bearer " + session.token }, signal: controller.signal,
            cache: "no-store",
          });
          if (!response.ok) {
            const info = await response.json().catch(() => ({}));
            if ([401,404].includes(response.status)) {
              expired = true;
              if (alive) { setConnectionError(info.error || "Room expired. Leave and create a new room."); setConnected(false); }
              return;
            }
            throw new Error(info.error || "Connection unavailable");
          }
          if (!response.body) throw new Error("Streaming unavailable");
          reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          while (alive && !expired) {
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
          if (Date.now() - lastGood > 2200) { setConnected(false); setConnectionError("Connection interrupted. Reconnecting…"); }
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
      resolveRetry?.();
      clearInterval(fallback);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      if (reader) reader.cancel().catch(() => {});
    };
  }, [session?.roomId, session?.token, accept]);

  const sendAction = async (action) => {
    const current = activeSession.current;
    if (!current || current.role !== "player" || !connected) throw new Error("Wait for the player connection");
    const snap = await request("/" + current.roomId + "/action", { token: current.token, body: action, signal: AbortSignal.timeout(5000) });
    accept(snap, current.token);
    return snap;
  };
  // A slow preview request must not block the real shot or placement request.
  const sendPreview = async (action) => {
    const current = activeSession.current;
    if (!current || current.role !== "player" || !connected) throw new Error("Disconnected");
    const snap = await request("/" + current.roomId + "/action", {
      token: current.token, body: action, signal: AbortSignal.timeout(2000),
    });
    accept(snap, current.token);
  };
  const sendChat = async (message) => {
    const current = activeSession.current;
    if (!current || current.role !== "player" || !connected) throw new Error("Chat is unavailable");
    const snap = await request("/" + current.roomId + "/chat", {
      token: current.token, body: { message }, signal: AbortSignal.timeout(5000),
    });
    accept(snap, current.token);
  };
  if (!session) return (
    <div style={{ minHeight: "100vh", background: "#0d1117", color: "#f0e5cb", display: "grid", placeItems: "center", padding: 20, fontFamily: "Arial,sans-serif" }}>
      <div style={{ width: "100%", maxWidth: 420, padding: 22, boxSizing: "border-box", background: "#171b23", border: "1px solid #66552d", borderRadius: 15 }}>
        <img src={logo} alt="thecuearena" style={{ width: 78, display: "block", margin: "0 auto 16px" }} />
        <h1 style={{ fontSize: 20, textAlign: "center", margin: "0 0 8px" }}>{watchLink ? "Watch live" : "Free multiplayer practice"}</h1>
        <p style={{ fontSize: 13, color: "#b6b1a6", textAlign: "center", margin: "0 0 20px" }}>{watchLink ? "Watch an invited practice match without taking a player seat." : "Create a room, join a second player, or watch their match. No entry fees, deposits or prizes."}</p>
        {!watchLink && <button type="button" disabled={busy} onClick={() => enter("create")} style={{ ...button, width: "100%" }}>Create practice room</button>}
        <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
          <input aria-label="Room code" value={roomCode} onChange={(e) => setRoomCode(cleanCode(e.target.value))}
            placeholder="Room code" maxLength={6} style={{ minWidth: 0, flex: 1, background: "#0d1117", color: "#f0e5cb",
              padding: 10, border: "1px solid #66552d", borderRadius: 8, fontSize: 14, textTransform: "uppercase" }} />
          {!watchLink && <button type="button" disabled={busy} onClick={() => enter("join")} style={secondary}>Join room</button>}
          <button type="button" disabled={busy} onClick={() => enter("watch")} style={watchLink ? button : secondary}>Watch live</button>
        </div>
        {error && <p role="alert" style={{ color: "#fca5a5", fontSize: 13 }}>{error}</p>}
        <a href="/game" style={{ color: "#d4af37", display: "block", textAlign: "center", fontSize: 13, marginTop: 18 }}>Back to local practice</a>
      </div>
    </div>
  );
  const share = new URL("/game", window.location.origin);
  share.searchParams.set("online", "1"); share.searchParams.set("room", session.roomId);
  const playerLink = share.toString();
  share.searchParams.set("watch", "1");
  const spectatorLink = share.toString();
  const spectator = session.role === "spectator";
  const copyLink = async (kind) => {
    const link = kind === "watch" ? spectatorLink : playerLink;
    setCopied(""); setFallbackLink(""); setError("");
    try { await navigator.clipboard.writeText(link); setCopied(kind); }
    catch { setFallbackLink(link); }
  };
  return (
    <div style={{ background: "#0d1117", color: "#f0e5cb", minHeight: "100vh", fontFamily: "Arial,sans-serif" }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "center", gap: 12, padding: "10px 14px",
        borderBottom: "1px solid #4b4129", background: "#171b23", fontSize: 13 }}>
        <strong style={{ color: "#d4af37" }}>{spectator ? "Watch live" : "Free practice"} · Room {session.roomId}</strong>
        <span>{spectator ? "Spectator · View only" : `You are Player ${session.seat}`}</span>
        <span role="status" style={{ color: connected ? "#4ade80" : "#fbbf24" }}>{connected ? "Connected" : snapshot ? "Reconnecting…" : "Connecting…"}</span>
        <span>{snapshot?.players === 2 ? "2/2 players" : "Waiting for Player 2"}</span>
        <span>{snapshot?.spectatorCount ?? 0} watching</span>
        {!spectator && <button onClick={() => copyLink("player")} style={secondary}>{copied === "player" ? "Copied" : "Copy player link"}</button>}
        <button onClick={() => copyLink("watch")} style={secondary}>{copied === "watch" ? "Copied" : "Copy watch link"}</button>
        <button onClick={leave} style={secondary}>{spectator ? "Stop watching" : "Leave room"}</button>
        {(connectionError || error) && <span role="alert" style={{ color: "#fca5a5" }}>{connectionError || error}</span>}
        {fallbackLink && <input aria-label="Room invitation link" readOnly value={fallbackLink} onFocus={(e) => e.target.select()}
          style={{ background: "#0d1117", color: "#f0e5cb", border: "1px solid #66552d", padding: 8, width: "min(100%, 380px)" }} />}
      </div>
      {snapshot ? <>
        <PracticeCameras key={session.token} session={session} connected={connected} snapshot={snapshot} request={request} />
        <PoolGame online={{ roomId: session.roomId, seat: session.seat, spectator, snapshot, connected,
          sendAction: spectator ? undefined : sendAction, sendPreview: spectator ? undefined : sendPreview, onLeave: leave }} />
        <PracticeChat key={session.token} messages={snapshot.chat ?? []} spectator={spectator} connected={connected} onSend={sendChat} />
      </> : <p style={{ textAlign: "center", padding: 32 }}>Connecting to the practice table…</p>}
    </div>
  );
}
