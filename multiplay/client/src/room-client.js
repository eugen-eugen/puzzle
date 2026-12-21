// room-client.js - Game-agnostic room transport for the multiplay protocol.
//
// Owns the HTTP room lifecycle (create, join, recent-room listing) and the
// WebSocket room channel: it connects, waits for the server's init_state
// snapshot, maps incoming messages to named events, and forwards outgoing
// messages. The consuming game supplies its state shape through the
// server-side session store; this module only moves JSON envelopes.

import { getClientId as defaultGetClientId } from "./client-identity.js";

const ROOMS_ENDPOINT = "/api/rooms";

function toWebSocketUrl(serverUrl) {
  return serverUrl.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
}

/**
 * Fetch the list of rooms this client has been in (created or joined).
 * Standalone helper, also used by the room client itself.
 * @param {Object} options
 * @param {string} options.serverUrl - Base URL of the multiplay server.
 * @param {Function} [options.getClientId] - Stable client identity provider.
 * @returns {Promise<Array>} The room entries, empty on any failure.
 */
export async function fetchRecentRooms({ serverUrl, getClientId = defaultGetClientId }) {
  try {
    const clientId = encodeURIComponent(getClientId());
    const response = await fetch(`${serverUrl}${ROOMS_ENDPOINT}?clientId=${clientId}`);
    if (!response.ok) return [];
    const data = await response.json();
    return data.rooms || [];
  } catch {
    return [];
  }
}

/**
 * Create a room client bound to a multiplay server.
 * @param {Object} options
 * @param {string} options.serverUrl - Base URL of the multiplay server,
 *   e.g. "https://your-worker.example".
 * @param {Function} [options.getClientId] - Stable client identity provider;
 *   defaults to the persisted module client id.
 */
export function createRoomClient(options = {}) {
  const { serverUrl, getClientId = defaultGetClientId } = options;
  if (!serverUrl) throw new Error("multiplay: serverUrl is required");

  let socket = null;
  let roomId = null;
  let playerCount = 1;
  let players = [];
  let ownClientId = null;
  let isOnline = false;
  let generation = 0;
  let resolveInit = null;
  let rejectInit = null;
  const pending = [];
  const listeners = new Map();

  function emit(event, payload) {
    const callbacks = listeners.get(event);
    if (!callbacks) return;
    for (const callback of [...callbacks]) callback(payload);
  }

  function send(type, data) {
    const message = JSON.stringify({ type, data });
    if (socket && socket.readyState === 1 /* WebSocket.OPEN */) {
      socket.send(message);
      return;
    }
    pending.push(message);
  }

  function handleMessage(event) {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;

    switch (message.type) {
      case "init_state": {
        const payload = message.payload || {};
        playerCount = payload.playerCount ?? 1;
        ownClientId = payload.clientId ?? null;
        players = Array.isArray(payload.players) ? payload.players : [];
        if (resolveInit) resolveInit(payload);
        break;
      }
      case "state_update":
        emit("move", message.payload);
        break;
      case "player_roster": {
        const previous = players;
        const next = Array.isArray(message.payload?.players) ? message.payload.players : [];
        const previousIds = new Set(previous.map((player) => player.clientId));
        const currentIds = new Set(next.map((player) => player.clientId));
        players = next;
        const joined = next.filter((player) => !previousIds.has(player.clientId));
        const left = previous.filter((player) => !currentIds.has(player.clientId));
        if (joined.length > 0) emit("peer-joined", { players: next, joined });
        if (left.length > 0) emit("peer-left", { players: next, left });
        break;
      }
      case "player_count": {
        const previousCount = playerCount;
        playerCount = message.payload?.count ?? previousCount;
        emit("player-count", { count: playerCount, previousCount });
        break;
      }
      case "config_update":
        emit("config-update", message.payload);
        break;
      case "drag_lock":
        emit("drag-lock", message.payload);
        break;
      case "drag_unlock":
        emit("drag-unlock", message.payload);
        break;
      case "full_state":
        emit("full-state", message.payload);
        break;
      default:
        break;
    }
  }

  function connect(nextRoomId) {
    roomId = nextRoomId;
    const currentGeneration = ++generation;
    isOnline = true;
    playerCount = 1;
    players = [];
    ownClientId = null;

    const initPromise = new Promise((resolve, reject) => {
      resolveInit = resolve;
      rejectInit = reject;
    });

    const clientId = encodeURIComponent(getClientId());
    const wsUrl = `${toWebSocketUrl(serverUrl)}${ROOMS_ENDPOINT}/${roomId}?clientId=${clientId}`;
    socket = new WebSocket(wsUrl);

    socket.addEventListener("open", () => {
      for (const message of pending.splice(0)) socket.send(message);
    });
    socket.addEventListener("message", (event) => {
      if (currentGeneration !== generation) return;
      handleMessage(event);
    });
    socket.addEventListener("close", (event) => {
      if (currentGeneration !== generation) return;
      isOnline = false;
      socket = null;
      emit("disconnected", { code: event.code });
    });
    socket.addEventListener("error", () => {
      if (currentGeneration !== generation) return;
      isOnline = false;
      if (rejectInit) rejectInit(new Error(`Failed to connect to ${wsUrl}`));
    });

    return initPromise;
  }

  function disconnect() {
    generation++;
    if (socket) {
      const closing = socket;
      socket = null;
      closing.close(1000, "client leave");
    }
    isOnline = false;
    roomId = null;
    playerCount = 1;
    players = [];
    ownClientId = null;
    pending.length = 0;
  }

  return {
    /**
     * Create a room with the given creation config, then connect to it.
     * @param {Object} [config] - Game-agnostic room creation config, merged
     *   with the client id.
     * @returns {Promise<Object>} The server's init_state payload.
     */
    createRoom(config = {}) {
      const clientId = getClientId();
      return fetch(`${serverUrl}${ROOMS_ENDPOINT}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...config, clientId }),
      })
        .then(async (response) => {
          if (!response.ok) throw new Error(`Failed to create room (${response.status})`);
          const { roomId: createdRoomId } = await response.json();
          return connect(createdRoomId);
        });
    },

    /**
     * Connect to an existing room.
     * @param {string} nextRoomId - The room to join.
     * @returns {Promise<Object>} The server's init_state payload.
     */
    joinRoom(nextRoomId) {
      return connect(nextRoomId);
    },

    send,

    /** Send an incremental move with the game's move payload. */
    sendMove(data) {
      send("move", data);
    },

    /** Send the full board state. */
    sendFullState(pieces) {
      send("full_state", { pieces });
    },

    /** Send a config update. */
    sendConfig(config) {
      send("config", config);
    },

    fetchRecentRooms() {
      return fetchRecentRooms({ serverUrl, getClientId });
    },

    on(event, callback) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(callback);
    },

    off(event, callback) {
      const callbacks = listeners.get(event);
      if (callbacks) callbacks.delete(callback);
    },

    disconnect,

    get roomId() {
      return roomId;
    },
    get playerCount() {
      return playerCount;
    },
    get players() {
      return players;
    },
    get ownClientId() {
      return ownClientId;
    },
    get isOnline() {
      return isOnline;
    },
  };
}