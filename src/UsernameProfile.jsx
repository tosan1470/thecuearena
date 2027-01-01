import React, { useRef, useState } from "react";
import { reserveUsername, usernameMessage } from "./usernameStore.mjs";

export default function UsernameProfile({ db, uid, currentName = "", initialName = "", onSaved, onCancel, inputStyle }) {
  const [draft, setDraft] = useState(currentName || initialName);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);

  async function save(event) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setError("");
    setSaving(true);
    try {
      const profile = await reserveUsername(db, uid, draft);
      onSaved(profile);
    } catch (err) {
      setError(usernameMessage(err));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} style={{ background: "#1e293b", border: "1px solid #334155", borderRadius: 16, padding: 24, maxWidth: 480, margin: "0 auto 24px", color: "white", boxSizing: "border-box" }}>
      <h2 style={{ color: "#38bdf8", fontSize: 22, margin: "0 0 10px" }}>{currentName ? "Profile settings" : "Choose your username"}</h2>
      <p style={{ color: "#cbd5e1", fontSize: 14, lineHeight: 1.5, margin: "0 0 20px" }}>{currentName ? "Change the name shown in future matches and chat." : "Set your public player name once. Your email stays private."}</p>
      <label htmlFor="profile-username" style={{ display: "block", color: "#94a3b8", fontSize: 12, marginBottom: 6 }}>USERNAME</label>
      <input id="profile-username" type="text" value={draft} onChange={e => { setDraft(e.target.value); setError(""); }} autoComplete="username" maxLength={20} required disabled={saving}
        style={{ ...inputStyle, width: "100%", marginRight: 0 }} placeholder="Choose a username" />
      <p style={{ color: "#94a3b8", fontSize: 12, margin: "8px 0" }}>3–20 letters, numbers or underscores.</p>
      {error && <p role="alert" style={{ color: "#fca5a5", fontSize: 14 }}>{error}</p>}
      <button type="submit" disabled={saving} style={{ width: "100%", padding: 12, border: 0, borderRadius: 10, background: saving ? "#475569" : "#38bdf8", fontWeight: "bold", color: "white", cursor: saving ? "not-allowed" : "pointer", marginTop: 10 }}>
        {saving ? "Saving…" : "Save username"}
      </button>
      {onCancel && <button type="button" onClick={onCancel} disabled={saving} style={{ background: "transparent", border: 0, color: "#7dd3fc", width: "100%", padding: 12, cursor: "pointer" }}>Cancel</button>}
    </form>
  );
}
