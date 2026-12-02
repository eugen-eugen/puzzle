// client-identity.js - Stable per-client identity for the puzzle app.
//
// Generates a unique clientId exactly once and persists it in localStorage,
// scoped to the app's origin (the "games URL"). The same clientId is sent to
// the server on room create/join so the server can track which rooms this
// client has been in (used by the gallery's "online games" filter).
//
// Because localStorage is partitioned per origin, the clientId is inherently
// tied to the games URL: a deployment served from a different origin gets a
// distinct identity. The origin is also embedded in the storage key to make
// that scoping explicit.

const LS_KEY_PREFIX = "puzzle.clientId.v1.";

/**
 * Build the localStorage key for the clientId, scoped to the current origin.
 * @returns {string}
 */
function storageKey() {
  const origin =
    typeof window !== "undefined" && window.location
      ? window.location.origin
      : "local";
  return `${LS_KEY_PREFIX}${origin}`;
}

/**
 * Generate a new unique clientId.
 * @returns {string}
 */
function generateClientId() {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  // Fallback for non-secure contexts where crypto.randomUUID is unavailable.
  return (
    "c-" +
    Date.now().toString(36) +
    "-" +
    Math.random().toString(36).slice(2, 10)
  );
}

/**
 * Get the stable clientId for this client.
 *
 * On first use the id is generated and persisted; on subsequent calls the
 * persisted value is returned, so the client keeps the same identity across
 * sessions (until the user clears site data).
 *
 * @returns {string} The stable clientId.
 */
export function getClientId() {
  try {
    const key = storageKey();
    let id = localStorage.getItem(key);
    if (!id) {
      id = generateClientId();
      localStorage.setItem(key, id);
    }
    return id;
  } catch {
    // localStorage unavailable (e.g. privacy mode / storage disabled) — fall
    // back to a session-only identity so online mode still works in-session.
    return generateClientId();
  }
}
