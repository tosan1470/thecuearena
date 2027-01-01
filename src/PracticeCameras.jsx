import React, { useCallback, useEffect, useRef, useState } from "react";

const emptyFeeds = () => ({ 1: { live: false, id: 0 }, 2: { live: false, id: 0 } });
const actionButton = {
  color: "#20190b", background: "#d4af37", padding: "7px 12px", border: 0,
  borderRadius: 7, fontWeight: 700, fontSize: 12, cursor: "pointer",
};

// Low-bandwidth, video-only preview for invited free-practice rooms.
// Actual camera access starts only after the player clicks Share camera.
export default function PracticeCameras({ session, connected, snapshot, request }) {
  const spectator = session.role === "spectator";
  const path = "/" + session.roomId + "/camera";
  const [feeds, setFeeds] = useState(emptyFeeds);
  const feedsRef = useRef(feeds);
  const [stream, setStream] = useState(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const localVideo = useRef(null);
  const runRef = useRef(null);
  const mounted = useRef(true);
  const canvas = useRef(null);
  const connectedRef = useRef(connected);
  connectedRef.current = connected;

  const api = useCallback((body, options = {}) => request(path, {
    token: session.token, ...(body === undefined ? {} : { body }), ...options,
  }), [request, path, session.token]);

  const release = useCallback((run) => {
    if (!run) return;
    clearInterval(run.timer);
    run.controller.abort();
    for (const track of run.stream?.getTracks() ?? []) track.stop();
    if (run.generation) {
      api({ type: "stop", generation: run.generation }, { keepalive: true }).catch(() => {});
      run.generation = null;
    }
  }, [api]);

  const stop = useCallback(() => {
    const run = runRef.current;
    runRef.current = null;
    release(run);
    if (mounted.current) { setStream(null); setStarting(false); }
  }, [release]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const run = runRef.current;
      runRef.current = null;
      release(run);
    };
  }, [release]);

  useEffect(() => {
    if (!connected && runRef.current) {
      stop();
      setError("Connection interrupted. Camera sharing stopped; reconnect and share again.");
    }
  }, [connected, stop]);

  useEffect(() => {
    if (!connected) {
      feedsRef.current = emptyFeeds(); setFeeds(feedsRef.current);
      return;
    }
    const controller = new AbortController();
    let running = false;
    const read = async () => {
      if (running || controller.signal.aborted) return;
      running = true;
      try {
        const old = feedsRef.current;
        const result = await request(path + "?p1=" + old[1].id + "&p2=" + old[2].id, {
          token: session.token,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2500)]),
        });
        if (controller.signal.aborted) return;
        const next = {};
        for (const n of [1, 2]) {
          const received = result[n];
          next[n] = received?.live ? { ...received, image: received.image ?? old[n].image } : { live: false, id: 0 };
        }
        if (next[1].id !== old[1].id || next[2].id !== old[2].id) {
          feedsRef.current = next; setFeeds(next);
        }
      } catch {
        // A stale image must not remain marked as a live feed.
        if (!controller.signal.aborted) { feedsRef.current = emptyFeeds(); setFeeds(feedsRef.current); }
      } finally { running = false; }
    };
    read();
    const timer = setInterval(read, 300);
    return () => { clearInterval(timer); controller.abort(); };
  }, [connected, path, request, session.token]);

  useEffect(() => {
    const video = localVideo.current;
    if (!video) return;
    video.srcObject = stream;
    if (stream) video.play().catch(() => {});
    return () => { video.srcObject = null; };
  }, [stream]);

  async function start() {
    if (spectator || !connected || runRef.current) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Camera access requires a supported browser and a secure HTTPS connection.");
      return;
    }
    const run = { controller: new AbortController(), stream: null, generation: null, timer: null, sending: false };
    runRef.current = run;
    setStarting(true); setError("");
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { width: { ideal: 480 }, height: { ideal: 270 }, frameRate: { ideal: 10, max: 15 } },
      });
      run.stream = media;
      if (runRef.current !== run || !mounted.current || !connectedRef.current) { release(run); return; }
      const { generation } = await api({ type: "start" }, { signal: AbortSignal.timeout(5000) });
      run.generation = generation;
      if (runRef.current !== run || !mounted.current || !connectedRef.current) { release(run); return; }
      for (const track of media.getVideoTracks()) {
        track.addEventListener("ended", () => {
          if (runRef.current !== run) return;
          stop(); setError("Camera disconnected. Share again to resume.");
        }, { once: true });
      }
      setStream(media); setStarting(false);
      canvas.current ??= document.createElement("canvas");
      canvas.current.width = 320; canvas.current.height = 180;
      run.timer = setInterval(async () => {
        const video = localVideo.current;
        if (runRef.current !== run || run.sending || !video || video.readyState < 2) return;
        run.sending = true;
        try {
          const context = canvas.current.getContext("2d");
          const w = video.videoWidth, h = video.videoHeight;
          if (!w || !h) return;
          // Fit the full camera image within the preview, without distortion.
          const scale = Math.min(320 / w, 180 / h);
          const dw = w * scale, dh = h * scale;
          context.fillStyle = "#111"; context.fillRect(0, 0, 320, 180);
          context.drawImage(video, (320-dw)/2, (180-dh)/2, dw, dh);
          let image = canvas.current.toDataURL("image/jpeg", 0.62);
          if (image.length > 64000) image = canvas.current.toDataURL("image/jpeg", 0.35);
          await api({ type: "frame", generation, image }, {
            signal: AbortSignal.any([run.controller.signal, AbortSignal.timeout(3000)]),
          });
        } catch (err) {
          if (runRef.current === run && err.status !== 429) {
            stop(); setError("Camera sharing stopped. Check the connection and share again.");
          }
        } finally { run.sending = false; }
      }, 220);
    } catch (err) {
      if (runRef.current === run) {
        stop();
        setError(err.name === "NotAllowedError" ? "Camera permission was not granted." :
          "Could not start the camera. Check browser permissions and your connection.");
      } else release(run);
    }
  }

  return (
    <section aria-label="Live player cameras" style={{ maxWidth: 1000, padding: "14px 16px 0", margin: "0 auto" }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 }}>
        {[1, 2].map((seat) => {
          const own = !spectator && session.seat === seat;
          const feed = feeds[seat];
          const live = own ? !!stream : !!feed?.live && !!feed.image;
          const active = !!snapshot && snapshot.phase !== "waiting" && snapshot.phase !== "finished" && snapshot.turn === seat;
          return (
            <div key={seat} style={{ border: "1px solid " + (active ? "#d4af37" : "#4b4129"), borderRadius: 11, overflow: "hidden", background: "#171b23", minWidth: 0 }}>
              <div style={{ padding: "8px 10px", fontSize: 12, display: "flex", gap: 6, justifyContent: "space-between", flexWrap: "wrap", color: "#e8d9b6" }}>
                <strong>Player {seat}{own ? " · You" : ""}</strong>
                <span style={{ color: active ? "#e8c97a" : "#a7a39b" }}>{active ? (own ? "YOUR TURN" : "ON TURN") : "WAITING"}</span>
              </div>
              <div style={{ position: "relative", aspectRatio: "16 / 9", background: "#0a0d12", display: "grid", placeItems: "center" }}>
                {own && <video ref={localVideo} playsInline muted autoPlay aria-label="Your local camera preview"
                  style={{ width: "100%", height: "100%", objectFit: "contain", display: stream ? "block" : "none" }}/>}
                {!own && live && <img src={feed.image} alt={`Player ${seat} live camera`} style={{ width: "100%", height: "100%", objectFit: "contain" }}/>}
                {!live && <span style={{ color: "#a7a39b", fontSize: 13, textAlign: "center", padding: 8 }}>{own && starting ? "Opening camera…" : "Camera off"}</span>}
                {live && <span style={{ position: "absolute", top: 8, left: 8, fontSize: 10, color: "#fff", background: "#9e2929", padding: "4px 6px", borderRadius: 4 }}>LIVE</span>}
              </div>
              {own && <div style={{ padding: "8px 10px" }}>
                <button type="button" onClick={stream || starting ? stop : start} disabled={!connected && !stream && !starting} style={actionButton}>
                  {stream || starting ? "Stop camera" : "Share camera"}
                </button>
              </div>}
            </div>
          );
        })}
      </div>
      {!spectator && <p style={{ color: "#b6b1a6", margin: "8px 0 0", fontSize: 12 }}>
        Camera sharing is optional and video-only. Both players and anyone with the watch link can see it. The practice server keeps only the latest preview frame and does not record video.
      </p>}
      {error && <p role="alert" style={{ color: "#fca5a5", fontSize: 12, margin: "8px 0 0" }}>{error}</p>}
    </section>
  );
}
