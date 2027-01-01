import React, { useRef, useState } from "react";
import { sendPasswordResetEmail } from "firebase/auth";

const successMessage =
  "If an account exists for this email, a reset link will be sent. Check your inbox and spam folder.";

export default function PasswordReset({ auth, email, setEmail, onBack, inputStyle }) {
  const [status, setStatus] = useState(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (inFlight.current || status?.kind === "success") return;
    const address = email.trim();
    if (!address) {
      setStatus({ kind: "error", message: "Enter the email address for your account." });
      return;
    }
    inFlight.current = true;
    setSending(true);
    setStatus(null);
    try {
      await sendPasswordResetEmail(auth, address);
      setStatus({ kind: "success", message: successMessage });
    } catch (error) {
      // Use the same response for nonexistent and existing accounts.
      // This also works when Firebase email enumeration protection is disabled.
      if (error?.code === "auth/user-not-found") {
        setStatus({ kind: "success", message: successMessage });
      } else if (error?.code === "auth/invalid-email") {
        setStatus({ kind: "error", message: "Enter a valid email address." });
      } else if (error?.code === "auth/too-many-requests") {
        setStatus({ kind: "error", message: "Too many requests. Please wait a few minutes and try again." });
      } else {
        setStatus({ kind: "error", message: "We couldn't request a reset link. Please try again shortly." });
      }
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <h2 style={{ color: "white", fontSize: "22px", margin: "0 0 8px" }}>Reset your password</h2>
      <p style={{ color: "#cbd5e1", fontSize: "14px", lineHeight: 1.5, margin: "0 0 18px" }}>
        Enter the email address associated with your thecuearena account.
      </p>
      <label htmlFor="reset-email" style={{ display: "block", color: "#94a3b8", fontSize: "12px", marginBottom: "5px" }}>
        EMAIL
      </label>
      <input
        id="reset-email"
        name="email"
        type="email"
        autoComplete="email"
        placeholder="you@example.com"
        required
        disabled={sending}
        value={email}
        onChange={(event) => {
          setEmail(event.target.value);
          setStatus(null);
        }}
        style={{ ...inputStyle, width: "100%", marginRight: 0 }}
      />
      {status && (
        <p role={status.kind === "error" ? "alert" : "status"} style={{
          fontSize: "13px", lineHeight: 1.5, color: status.kind === "error" ? "#fca5a5" : "#bbf7d0",
          margin: "14px 0 0", overflowWrap: "anywhere"
        }}>
          {status.message}
        </p>
      )}
      <button type="submit" disabled={sending || status?.kind === "success"} style={{
        width: "100%", padding: "13px", borderRadius: "10px", border: "none",
        fontWeight: "bold", fontSize: "15px",
        cursor: sending || status?.kind === "success" ? "not-allowed" : "pointer",
        background: sending || status?.kind === "success" ? "#475569" : "#38bdf8",
        color: "white", marginTop: "16px"
      }}>
        {sending ? "Sending reset link…" : "Send reset link"}
      </button>
      <button type="button" disabled={sending} onClick={onBack} style={{
        width: "100%", background: "transparent", border: "none", color: "#7dd3fc",
        cursor: sending ? "not-allowed" : "pointer", fontSize: "13px",
        fontWeight: "bold", marginTop: "14px", padding: "8px"
      }}>
        Back to login
      </button>
    </form>
  );
}
