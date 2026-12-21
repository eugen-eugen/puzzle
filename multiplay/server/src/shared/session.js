// session.js - Generic room session store.
//
// A room session pairs an opaque game config with an opaque game state,
// persisted in the Durable Object's storage. The consuming game supplies the
// state shape and move semantics by overriding any of the store functions;
// the defaults keep config and state as plain JSON values.

export function createSessionStore(overrides = {}) {
  const store = {
    /** Build a fresh session from the room creation request body. */
    createSession(options = {}) {
      return { config: { ...options }, state: null };
    },

    /**
     * Apply an incremental move message. Default: no persistent change;
     * games with incremental state supply their own applyMove.
     */
    applyMove(session, data) {
      // Intentionally a no-op by default.
    },

    /** Apply a full-state message; default: replace the state wholesale. */
    applyFullState(session, data) {
      session.state = data ?? null;
    },

    /** Apply a config message; default: shallow-merge into the config. */
    applyConfig(session, data = {}) {
      if (data && typeof data === "object") Object.assign(session.config, data);
    },

    /** Summarize room metadata for the KV registry entry. */
    roomMetadata(options = {}) {
      return {};
    },

    /** Build the init_state payload sent to a connecting player. */
    createInitState(session, context = {}) {
      return {
        config: session.config,
        state: session.state,
        roomId: context.roomId ?? null,
        playerCount: context.playerCount ?? 1,
        playerName: context.playerName ?? null,
        clientId: context.clientId ?? null,
        players: context.players ?? [],
      };
    },
  };

  return { ...store, ...overrides };
}