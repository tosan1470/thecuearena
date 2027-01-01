import { doc, runTransaction } from "firebase/firestore";

const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,20}$/;
export function validateUsername(raw) {
  const username = String(raw ?? "").trim();
  if (!USERNAME_PATTERN.test(username)) {
    throw new Error("Choose 3–20 letters, numbers or underscores.");
  }
  if (/^(admin|administrator|moderator|support|thecuearena)$/i.test(username)) {
    throw new Error("That username is reserved. Choose a different name.");
  }
  return { username, usernameKey: username.toLowerCase() };
}

export function usernameMessage(error) {
  if (error?.code === "username/taken") return "That username is already taken. Choose another.";
  if (error?.code === "permission-denied" || error?.code === "unauthenticated") {
    return "Username setup is unavailable. Please try again or contact support.";
  }
  if (error?.code === "username/conflict") return "Your username reservation needs support assistance.";
  if (error?.code) return "We couldn't save your username. Please try again.";
  return error?.message || "We couldn't save your username. Please try again.";
}

// The transaction reads the current account profile and both reservation
// documents before writing. This enforces case-insensitive uniqueness across
// racing signups and renames when paired with the ownership rules.
export async function reserveUsername(db, uid, raw, api = { doc, runTransaction }) {
  if (!uid) throw new Error("Sign in to set a username.");
  const next = validateUsername(raw);
  const profileRef = api.doc(db, "playerProfiles", uid);
  const claimRef = api.doc(db, "usernameClaims", next.usernameKey);
  return api.runTransaction(db, async tx => {
    const profileSnap = await tx.get(profileRef);
    const existing = profileSnap.exists() ? profileSnap.data() : null;
    const claim = await tx.get(claimRef);
    if (claim.exists() && claim.data().uid !== uid) {
      throw Object.assign(new Error("Username taken"), { code: "username/taken" });
    }
    let priorRef = null;
    let priorClaim = null;
    if (existing?.usernameKey && existing.usernameKey !== next.usernameKey) {
      priorRef = api.doc(db, "usernameClaims", existing.usernameKey);
      priorClaim = await tx.get(priorRef);
      if (priorClaim.exists() && priorClaim.data().uid !== uid) {
        throw Object.assign(new Error("Invalid previous reservation"), { code: "username/conflict" });
      }
    }
    if (!claim.exists()) tx.set(claimRef, { uid });
    tx.set(profileRef, next);
    if (priorRef && priorClaim.exists()) tx.delete(priorRef);
    return next;
  });
}
