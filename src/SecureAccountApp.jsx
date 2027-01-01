import React, { useState, useEffect, useRef } from "react";
import logo from "./assets/logo.png";
import PasswordReset from "./PasswordReset";
import UsernameProfile from "./UsernameProfile";
import { reserveUsername, validateUsername, usernameMessage } from "./usernameStore.mjs";
import { doc, onSnapshot, setDoc } from "firebase/firestore";
import { db, auth } from "./firebase";
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, onAuthStateChanged } from "firebase/auth";

// Temporary account-only entry point. No match, wallet or payment API
// is imported or invoked. The original App and pool game remain intact.
function useWindowWidth() {
  const [width, setWidth] = useState(window.innerWidth);
  useEffect(() => {
    const handler = () => setWidth(window.innerWidth);
    window.addEventListener("resize", handler);
    return () => window.removeEventListener("resize", handler);
  }, []);
  return width;
}

export default function SecureAccountApp() {
  const [username, setUsername] = useState("");
  const [profileStatus, setProfileStatus] = useState("loading");
  const [profileSettingsOpen, setProfileSettingsOpen] = useState(false);
  const [profileRetry, setProfileRetry] = useState(0);
  const [signupUsername, setSignupUsername] = useState("");
  const [signupBusy, setSignupBusy] = useState(false);
  const signupPending = useRef(false);
  const [email, setEmail]       = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [dob, setDob] = useState("");
  const [isSignUpMode, setIsSignUpMode] = useState(false);
  const [showResetForm, setShowResetForm] = useState(false);
  const [agreedToS, setAgreedToS]       = useState(false);
  const [agreedPP, setAgreedPP]         = useState(false);
  const [modalContent, setModalContent] = useState(null);
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);

  const windowWidth = useWindowWidth();
  const isMobile    = windowWidth < 768;

  useEffect(() => onAuthStateChanged(auth, firebaseUser => {
    setUsername("");
    setProfileStatus("loading");
    setProfileSettingsOpen(false);
    setUser(firebaseUser);
    setAuthReady(true);
  }), []);

  useEffect(() => {
    if (!user?.uid) return;
    setProfileStatus("loading");
    let active = true;
    const stop = onSnapshot(doc(db, "playerProfiles", user.uid), snapshot => {
      if (!active) return;
      const name = snapshot.exists() ? snapshot.data().username : "";
      setUsername(typeof name === "string" ? name : "");
      setProfileStatus(name ? "ready" : "missing");
    }, () => {
      if (!active) return;
      setProfileStatus("error");
    });
    return () => { active = false; stop(); };
  }, [user?.uid, profileRetry]);

  const handleSignUp = async () => {
    if (signupPending.current) return;
    let requestedUsername;
    try { requestedUsername = validateUsername(signupUsername).username; }
    catch (error) { alert(usernameMessage(error)); return; }
    if (!agreedToS) { alert("Please agree to the Terms of Service to continue."); return; }
    if (!agreedPP)  { alert("Please agree to the Privacy Policy to continue."); return; }
    if (password !== confirmPassword) { alert("Passwords do not match."); return; }
    if (password.length < 6) { alert("Password must be at least 6 characters."); return; }
    if (!dob) { alert("Please enter your date of birth."); return; }
    const dobDate = new Date(dob);
    const today = new Date();
    const age = today.getFullYear() - dobDate.getFullYear() -
      (today < new Date(today.getFullYear(), dobDate.getMonth(), dobDate.getDate()) ? 1 : 0);
    if (age < 18) { alert("You must be at least 18 years old to register."); return; }
    signupPending.current = true;
    setSignupBusy(true);
    try {
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);
      // Store only private registration metadata; never create or alter funds.
      try {
        await setDoc(doc(db, "privateRegistrations", userCredential.user.uid), { dob });
      } catch (error) {
        alert("Your account was created, but your registration details need review. Match and payment access remains paused.");
      }
      // Auth signup and Firestore are separate services. If another player
      // reserves the name first, the new account stays accessible and the
      // one-time username setup lets the player pick a different name.
      try {
        await reserveUsername(db, userCredential.user.uid, requestedUsername);
        setSignupUsername("");
        alert("Account created successfully!");
      } catch (error) {
        alert("Account created. " + usernameMessage(error));
      }
      setIsSignUpMode(false);
      setPassword("");
      setConfirmPassword("");
      setDob("");
    } catch (error) {
      alert(error.message);
    } finally {
      signupPending.current = false;
      setSignupBusy(false);
    }
  };

  const handleLogin = async () => {
    try {
      await signInWithEmailAndPassword(auth, email, password);
      setPassword("");
    } catch (error) {
      alert(error.message);
    }
  };

  const handleLogout = async () => {
    await signOut(auth);
    setUser(null);
    setPassword("");
    setConfirmPassword("");
    setUsername("");
    setSignupUsername("");
    setProfileStatus("loading");
    setProfileSettingsOpen(false);
  };

  const inputStyle = {
    width: isMobile ? "100%" : "250px",
    padding: "12px",
    borderRadius: "10px",
    border: "1px solid #334155",
    background: "#1e293b",
    color: "white",
    marginRight: "10px",
    boxSizing: "border-box",
  };

  const btnBase = {
    border: "none",
    padding: "10px 20px",
    borderRadius: "10px",
    color: "white",
    cursor: "pointer",
    fontWeight: "bold",
  };

  const glowBtn = (color, glowRgb, disabled) => ({
    ...btnBase,
    background: disabled ? "#475569" : color,
    cursor: disabled ? "not-allowed" : "pointer",
    boxShadow: disabled ? "none" : `0 0 15px rgba(${glowRgb},0.5)`,
    transition: "all 0.3s ease",
  });

  const Header = () => (
    <div style={{
      width: "100%", padding: isMobile ? "12px 15px" : "15px 30px", background: "#111827",
      borderBottom: "1px solid #1e293b", display: "flex",
      justifyContent: "space-between", alignItems: "center",
      position: "sticky", top: 0, zIndex: 1000, boxSizing: "border-box",
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
        <img src={logo} alt="thecuearena" style={{
          width: "55px", height: "55px", borderRadius: "12px",
          boxShadow: "0 0 15px rgba(234,179,8,0.6)",
        }} />
        <h2 style={{ color: "#38bdf8", margin: 0, textShadow: "0 0 10px #38bdf8" }}>
          thecuearena
        </h2>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
        <div style={{ color: "#fbbf24", fontWeight: "bold", fontSize: 12 }}>MAINTENANCE</div>
        {user && (
          <button onClick={handleLogout}
            style={{ ...btnBase, background: "#ef4444", padding: "8px 16px", fontSize: "13px" }}>
            Logout
          </button>
        )}
      </div>
    </div>
  );

  // ── Everything else: lobby / waiting / finished screens ──────────────────
  return (
    <>
      <Header />

      {!authReady ? (
        <main style={{ background: "#0f172a", minHeight: "100vh", color: "white", padding: 28 }}><p role="status">Checking your sign-in…</p></main>
      ) : !user ? (
        /* ══ LOGIN / SIGN UP ══════════════════════════════════════════════════ */
        <div style={{
          padding: isMobile ? "15px" : "30px", fontFamily: "Arial",
          background: "#0f172a", minHeight: "100vh", color: "white",
          display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
        }}>
          <div role="note" style={{ maxWidth: 480, margin: "0 auto 18px", padding: "12px 16px", background: "#1e293b", borderRadius: 10, border: "1px solid #475569", textAlign: "center", color: "#fcd34d", fontSize: 14 }}>
            Account access only. Matches and payments are paused during the security review.
          </div>
          <div style={{ textAlign: "center", marginBottom: "30px" }}>
            <img src={logo} alt="thecuearena" style={{
              width: "80px", height: "80px", borderRadius: "16px",
              boxShadow: "0 0 25px rgba(234,179,8,0.7)", marginBottom: "12px",
            }} />
            <h1 style={{
              fontSize: isMobile ? "28px" : "36px", fontWeight: "bold",
              color: "#38bdf8", margin: 0, textShadow: "0 0 20px #38bdf8",
            }}>thecuearena</h1>
          </div>

          <div style={{
            background: "#1e293b", borderRadius: "20px", padding: "30px",
            width: isMobile ? "100%" : "400px", boxSizing: "border-box",
            boxShadow: "0 0 30px rgba(56,189,248,0.2)", border: "1px solid #334155",
          }}>
            {showResetForm ? (
              <PasswordReset auth={auth} email={email} setEmail={setEmail} inputStyle={inputStyle}
                onBack={() => { setShowResetForm(false); setIsSignUpMode(false); }} />
            ) : (
              <>
            {/* Tab toggle */}
            <div style={{ display: "flex", marginBottom: "24px", borderRadius: "10px", overflow: "hidden", border: "1px solid #334155" }}>
              <button onClick={() => setIsSignUpMode(false)} style={{
                flex: 1, padding: "10px", border: "none", fontWeight: "bold", cursor: "pointer", fontSize: "14px", transition: "all 0.2s",
                background: !isSignUpMode ? "#38bdf8" : "transparent", color: !isSignUpMode ? "white" : "#94a3b8",
              }}>Login</button>
              <button onClick={() => setIsSignUpMode(true)} style={{
                flex: 1, padding: "10px", border: "none", fontWeight: "bold", cursor: "pointer", fontSize: "14px", transition: "all 0.2s",
                background: isSignUpMode ? "#22c55e" : "transparent", color: isSignUpMode ? "white" : "#94a3b8",
              }}>Sign Up</button>
            </div>

            <div style={{ marginBottom: "12px" }}>
              <label htmlFor="auth-email" style={{ display: "block", color: "#94a3b8", fontSize: "12px", marginBottom: "5px" }}>EMAIL</label>
              <input id="auth-email" type="email" autoComplete="email" placeholder="you@example.com" value={email}
                onChange={(e) => setEmail(e.target.value)}
                style={{ ...inputStyle, width: "100%", marginRight: 0 }} />
            </div>

            <div style={{ marginBottom: "12px" }}>
              <label htmlFor="auth-password" style={{ display: "block", color: "#94a3b8", fontSize: "12px", marginBottom: "5px" }}>PASSWORD</label>
              <input id="auth-password" type="password" autoComplete={isSignUpMode ? "new-password" : "current-password"} placeholder="Min. 6 characters" value={password}
                onChange={(e) => setPassword(e.target.value)}
                style={{ ...inputStyle, width: "100%", marginRight: 0 }} />
            </div>

            {!isSignUpMode && (
              <div style={{ textAlign: "right", marginBottom: "12px" }}>
                <button type="button" onClick={() => setShowResetForm(true)} style={{
                  background: "transparent", border: "none", padding: "4px 0",
                  color: "#7dd3fc", fontSize: "13px", fontWeight: "bold", cursor: "pointer",
                }}>Forgot password?</button>
              </div>
            )}

            {isSignUpMode && (
              <>
                <div style={{ marginBottom: "12px" }}>
                  <label htmlFor="signup-username" style={{ display: "block", color: "#94a3b8", fontSize: "12px", marginBottom: "5px" }}>USERNAME</label>
                  <input id="signup-username" type="text" autoComplete="username" placeholder="Choose a username" maxLength={20}
                    value={signupUsername} onChange={e => setSignupUsername(e.target.value)}
                    style={{ ...inputStyle, width: "100%", marginRight: 0 }} />
                  <p style={{ color: "#94a3b8", fontSize: 12, margin: "5px 0" }}>3–20 letters, numbers or underscores. This is your public player name.</p>
                </div>
                <div style={{ marginBottom: "12px" }}>
                  <label style={{ display: "block", color: "#94a3b8", fontSize: "12px", marginBottom: "5px" }}>CONFIRM PASSWORD</label>
                  <input type="password" placeholder="Re-enter password" value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    style={{ ...inputStyle, width: "100%", marginRight: 0,
                      borderColor: confirmPassword && confirmPassword !== password ? "#ef4444" : "#334155" }} />
                  {confirmPassword && confirmPassword !== password && (
                    <p style={{ color: "#ef4444", fontSize: "11px", margin: "4px 0 0" }}>Passwords do not match</p>
                  )}
                  {confirmPassword && confirmPassword === password && (
                    <p style={{ color: "#22c55e", fontSize: "11px", margin: "4px 0 0" }}>&#10003; Passwords match</p>
                  )}
                </div>

                <div style={{ marginBottom: "12px" }}>
                  <label style={{ display: "block", color: "#94a3b8", fontSize: "12px", marginBottom: "5px" }}>
                    DATE OF BIRTH <span style={{ color: "#64748b" }}>(must be 18+)</span>
                  </label>
                  <input type="date" value={dob} onChange={(e) => setDob(e.target.value)}
                    max={new Date(new Date().setFullYear(new Date().getFullYear() - 18)).toISOString().split("T")[0]}
                    style={{ ...inputStyle, width: "100%", marginRight: 0, colorScheme: "dark" }} />
                </div>

                <div style={{ marginBottom: "16px", marginTop: "4px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "10px" }}>
                    <input type="checkbox" id="tos" checked={agreedToS} onChange={(e) => setAgreedToS(e.target.checked)}
                      style={{ width: "16px", height: "16px", accentColor: "#22c55e", cursor: "pointer", flexShrink: 0 }} />
                    <label htmlFor="tos" style={{ color: "#94a3b8", fontSize: "13px", lineHeight: 1.4 }}>
                      I agree to the{" "}
                      <span onClick={() => setModalContent("tos")}
                        style={{ color: "#38bdf8", cursor: "pointer", textDecoration: "underline", display: "inline-flex", alignItems: "center", gap: "4px" }}>
                        Terms of Service
                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>
                        </svg>
                      </span>
                    </label>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                    <input type="checkbox" id="pp" checked={agreedPP} onChange={(e) => setAgreedPP(e.target.checked)}
                      style={{ width: "16px", height: "16px", accentColor: "#22c55e", cursor: "pointer", flexShrink: 0 }} />
                    <label htmlFor="pp" style={{ color: "#94a3b8", fontSize: "13px", lineHeight: 1.4 }}>
                      I agree to the{" "}
                      <span onClick={() => setModalContent("pp")}
                        style={{ color: "#38bdf8", cursor: "pointer", textDecoration: "underline", display: "inline-flex", alignItems: "center", gap: "4px" }}>
                        Privacy Policy
                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>
                        </svg>
                      </span>
                    </label>
                  </div>
                </div>
              </>
            )}

            <button disabled={signupBusy} onClick={isSignUpMode ? handleSignUp : handleLogin} style={{
              width: "100%", padding: "13px", borderRadius: "10px", border: "none",
              fontWeight: "bold", fontSize: "15px", cursor: "pointer",
              background: isSignUpMode ? "#22c55e" : "#38bdf8", color: "white", marginTop: "8px",
              boxShadow: isSignUpMode ? "0 0 20px rgba(34,197,94,0.4)" : "0 0 20px rgba(56,189,248,0.4)",
              transition: "all 0.2s",
            }}>
              {signupBusy ? "Creating account…" : isSignUpMode ? "Create Account" : "Login"}
            </button>

            <p style={{ textAlign: "center", color: "#64748b", fontSize: "13px", marginTop: "16px", marginBottom: 0 }}>
              {isSignUpMode
                ? <>Already have an account?{" "}<span onClick={() => setIsSignUpMode(false)} style={{ color: "#38bdf8", cursor: "pointer" }}>Login</span></>
                : <>New here?{" "}<span onClick={() => setIsSignUpMode(true)} style={{ color: "#22c55e", cursor: "pointer" }}>Create an account</span></>
              }
            </p>
              </>
            )}
          </div>
        </div>

      ) : profileStatus !== "ready" || signupBusy ? (
        <main style={{ padding: "30px 15px", fontFamily: "Arial", background: "#0f172a", minHeight: "100vh", color: "white", boxSizing: "border-box" }}>
          {signupBusy || profileStatus === "loading" ? (
            <p role="status" style={{ textAlign: "center", color: "#cbd5e1" }}>Loading your player profile…</p>
          ) : profileStatus === "error" ? (
            <div style={{ margin: "0 auto", maxWidth: 480, textAlign: "center" }}>
              <p role="alert">We couldn't load your player profile. Your account is still signed in.</p>
              <button style={glowBtn("#38bdf8", "56,189,248", false)} onClick={() => setProfileRetry(n => n + 1)}>Try again</button>
            </div>
          ) : (
            <UsernameProfile db={db} uid={user.uid} initialName={signupUsername} inputStyle={inputStyle}
              onSaved={profile => { setUsername(profile.username); setProfileStatus("ready"); setSignupUsername(""); }} />
          )}
        </main>
      ) : (
        /* ══ LOBBY ═══════════════════════════════════════════════════════════ */
        <div style={{
          padding: isMobile ? "15px" : "30px", fontFamily: "Arial",
          background: "#0f172a", minHeight: "100vh", color: "white",
        }}>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: "20px" }}>
            <h2 style={{ margin: 0, fontSize: 22, color: "white", overflowWrap: "anywhere" }}>Welcome, {username}!</h2>
            <button type="button" style={{ ...btnBase, background: "#1e293b", border: "1px solid #334155", color: "#7dd3fc" }} onClick={() => setProfileSettingsOpen(open => !open)}>Profile settings</button>
          </div>
          {profileSettingsOpen && (
            <UsernameProfile db={db} uid={user.uid} currentName={username} inputStyle={inputStyle}
              onSaved={profile => { setUsername(profile.username); setProfileSettingsOpen(false); }}
              onCancel={() => setProfileSettingsOpen(false)} />
          )}

          <section style={{ background: "#1e293b", border: "1px solid #334155", padding: 24, borderRadius: 16, maxWidth: 660 }}>
            <h2 style={{ color: "#fcd34d", margin: "0 0 8px" }}>Account access only</h2>
            <p style={{ color: "#cbd5e1", lineHeight: 1.6, margin: 0 }}>Your username and account settings are available. Matches, deposits, withdrawals and wallet balance changes are paused while we secure the platform. Please do not send money.</p>
          </section>
        </div>
      )}
      {/* ══ TERMS / PRIVACY MODAL ════════════════════════════════════════════ */}
      {modalContent && (
        <div onClick={() => setModalContent(null)} style={{
          position: "fixed", inset: 0, background: "rgba(0,0,0,0.75)",
          display: "flex", alignItems: "center", justifyContent: "center",
          zIndex: 9999, padding: "20px", boxSizing: "border-box",
        }}>
          <div onClick={(e) => e.stopPropagation()} style={{
            background: "#1e293b", borderRadius: "16px", padding: "28px",
            maxWidth: "500px", width: "100%", maxHeight: "80vh", overflowY: "auto",
            border: "1px solid #334155", boxShadow: "0 0 40px rgba(56,189,248,0.2)",
          }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "20px" }}>
              <h2 style={{ margin: 0, color: "#38bdf8", fontSize: "18px" }}>
                {modalContent === "tos" ? "Terms of Service" : "Privacy Policy"}
              </h2>
              <button onClick={() => setModalContent(null)} style={{
                background: "transparent", border: "none", color: "#94a3b8",
                cursor: "pointer", fontSize: "22px", lineHeight: 1, padding: "4px 8px",
              }}>✕</button>
            </div>

            {modalContent === "tos" ? (
              <div style={{ color: "#cbd5e1", fontSize: "14px", lineHeight: 1.7 }}>
                <p style={{ color: "#fcd34d" }}>Account-only security maintenance: match and payment functions are unavailable. These existing terms are subject to review before gameplay and payment features reopen.</p>
                <p><strong style={{ color: "white" }}>1. Acceptance of Terms</strong><br />By creating an account and using thecuearena, you agree to be bound by these Terms of Service.</p>
                <p><strong style={{ color: "white" }}>2. Eligibility</strong><br />You must be at least 18 years of age to register and participate.</p>
                <p><strong style={{ color: "white" }}>3. Fair Play</strong><br />All match results must be reported honestly. Fraudulent claims will result in account suspension and forfeiture of funds.</p>
                <p><strong style={{ color: "white" }}>4. Wagers &amp; Fees</strong><br />A 10% platform fee is deducted from the total match pool. Entry fees are non-refundable once a match begins.</p>
                <p><strong style={{ color: "white" }}>5. Disputes</strong><br />Disputed matches are reviewed by admins. Admin decisions are final.</p>
                <p><strong style={{ color: "white" }}>6. Account Termination</strong><br />We reserve the right to suspend accounts that violate these terms or engage in fraudulent activity.</p>
                <p><strong style={{ color: "white" }}>7. Changes to Terms</strong><br />These terms may be updated at any time. Continued use constitutes acceptance.</p>
              </div>
            ) : (
              <div style={{ color: "#cbd5e1", fontSize: "14px", lineHeight: 1.7 }}>
                <p><strong style={{ color: "white" }}>1. Information We Collect</strong><br />We collect your email, date of birth, username, match history, and wallet balance. Payment functions are currently paused in this interface.</p>
                <p><strong style={{ color: "white" }}>2. How We Use Your Information</strong><br />Your data is used solely to operate the platform.</p>
                <p><strong style={{ color: "white" }}>3. Data Storage</strong><br />Account data is stored in Firebase. We are reviewing the security of existing records. We do not sell or share your personal information.</p>
                <p><strong style={{ color: "white" }}>4. Date of Birth</strong><br />Collected for the 18+ age requirement. New registration details are restricted to the account owner; formal age verification is still required before paid play.</p>
                <p><strong style={{ color: "white" }}>5. Cookies &amp; Local Storage</strong><br />We use browser local storage for session preferences. Your username is saved to your account. No third-party tracking cookies.</p>
                <p><strong style={{ color: "white" }}>6. Your Rights</strong><br />You may request account deletion at any time. Data will be removed within 30 days.</p>
                <p><strong style={{ color: "white" }}>7. Contact</strong><br />For privacy questions, contact us through the platform's support channel.</p>
              </div>
            )}

            <button onClick={() => {
              if (modalContent === "tos") setAgreedToS(true);
              else setAgreedPP(true);
              setModalContent(null);
            }} style={{
              width: "100%", marginTop: "20px", padding: "12px", borderRadius: "10px",
              border: "none", fontWeight: "bold", fontSize: "14px", cursor: "pointer",
              background: "#22c55e", color: "white", boxShadow: "0 0 15px rgba(34,197,94,0.4)",
            }}>
              I Agree
            </button>
          </div>
        </div>
      )}
    </>
  );
}
