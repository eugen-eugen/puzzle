// client-identity.js - Stable per-client identity for multiplay rooms.
//
// The server uses the client id to attribute moves, roster entries, and drag
// locks to a player. The id is generated once per browser origin and persisted
// in localStorage, so a returning player keeps the same id across sessions.

const DEFAULT_KEY_PREFIX = "multiplay.clientId.v1.";

function storageKey(storageKeyPrefix) {
  const origin =
    typeof window !== "undefined" && window.location ? window.location.origin : "local";
  return `${storageKeyPrefix}${origin}`;
}

function generateClientId() {
  const randomPart =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

  return `client-${randomPart}`;
}

/**
 * Return the persisted client id for this origin, generating one on first use.
 * Falls back to a fresh id when storage is unavailable (private mode, Node).
 * @param {Object} [options]
 * @param {string} [options.storageKeyPrefix] - Prefix of the storage key, so
 *   several games can keep separate ids on one origin.
 * @returns {string} The client id.
 */
export function getClientId({ storageKeyPrefix = DEFAULT_KEY_PREFIX } = {}) {
  try {
    const key = storageKey(storageKeyPrefix);
    let id = localStorage.getItem(key);
    if (!id) {
      id = generateClientId();
      localStorage.setItem(key, id);
    }
    return id;
  } catch {
    return generateClientId();
  }
}