// worker.js - Generic multiplayer room server for Cloudflare Workers.
//
// The room router (create/join/recent-room listing), the Durable Object room
// (WebSocket protocol, roster, drag locks), and the KV registry are generic;
// the game only supplies its session state shape through a session store
// (see ./shared/session.js). A consuming game wraps this module:
//
//   import { createMultiplayWorker } from "multiplay/server";
//   const worker = createMultiplayWorker(mySessionStore);
//   export const GameRoom = worker.GameRoom;
//   export default { fetch: (request, env, ctx) => worker.fetch(request, env, ctx) };

import { DurableObject } from "cloudflare:workers";
import { createSessionStore } from "./shared/session.js";
import { randomPlayerName } from "./shared/player-names.js";

export { createSessionStore } from "./shared/session.js";

const ROOM_LIST_KEY = "recent_rooms";
const MAX_RECENT_ROOMS = 5;
const CLIENT_ROOMS_PREFIX = "client_rooms.";
const MAX_CLIENT_ROOMS = 10;
const ROOM_TTL = 3600;

function getCorsHeaders(request) {
  const origin = request.headers.get("Origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function jsonResponse(request, body, init = {}) {
  return Response.json(body, {
    ...init,
    headers: {
      ...getCorsHeaders(request),
      ...(init.headers || {}),
    },
  });
}

function optionsResponse(request) {
  return new Response(null, {
    status: 204,
    headers: getCorsHeaders(request),
  });
}

function createRoomId() {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
}

function parseJsonMessage(data) {
  if (typeof data === "string") return JSON.parse(data);
  if (data instanceof ArrayBuffer) {
    return JSON.parse(new TextDecoder().decode(data));
  }
  if (ArrayBuffer.isView(data)) {
    return JSON.parse(new TextDecoder().decode(data.buffer));
  }
  return null;
}

function send(ws, type, payload) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type, payload }));
}

function broadcast(sockets, type, payload, except = null) {
  for (const ws of sockets) {
    if (ws === except) continue;
    send(ws, type, payload);
  }
}

// Build the player roster from the socket attachments in connection order.
function buildRoster(sockets) {
  const roster = [];
  for (const socket of sockets) {
    const attachment = socket.deserializeAttachment() || {};
    if (!attachment.clientId) continue;
    roster.push({
      clientId: attachment.clientId,
      playerName: attachment.playerName || null,
    });
  }
  return roster;
}

function withCorsHeaders(request, response) {
  const headers = new Headers(response.headers);
  const corsHeaders = getCorsHeaders(request);

  Object.entries(corsHeaders).forEach(([key, value]) => {
    headers.set(key, value);
  });

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Build the worker entry point: the room router and the GameRoom Durable
 * Object, both bound to the given session store.
 * @param {Object} sessionStore - Session store from createSessionStore().
 */
export function createMultiplayWorker(sessionStore = createSessionStore()) {
  /**
   * Record that a client was in a room (created or joined it) in the
   * per-client room list. The list is capped and TTL'd, so it naturally
   * reflects "rooms this client was in that are still alive".
   *
   * Uses a read-modify-write on the per-client KV key. A rare concurrent
   * create/join race can drop one entry; that is acceptable for this casual
   * app.
   */
  async function recordClientRoom(env, clientId, roomId, role) {
    if (!env.ROOM_REGISTRY || !clientId) return;

    const key = CLIENT_ROOMS_PREFIX + clientId;

    const list = (await env.ROOM_REGISTRY.get(key, "json")) || [];

    let existing = list.find((entry) => entry.roomId === roomId);
    if (existing) {
      list.splice(list.indexOf(existing), 1);
    } else {
      // Fill in metadata from the global registry for rooms this client only
      // joined (created rooms are added to the global registry in initRoom).
      const globalList = (await env.ROOM_REGISTRY.get(ROOM_LIST_KEY, "json")) || [];
      const globalEntry = globalList.find((entry) => entry.roomId === roomId);
      existing = {
        roomId,
        ...(sessionStore.roomMetadata(globalEntry || {})),
        createdAt: globalEntry?.createdAt ?? Date.now(),
      };
    }

    existing.role = existing.role || role;
    existing.lastSeenAt = Date.now();
    list.unshift(existing);
    if (list.length > MAX_CLIENT_ROOMS) list.length = MAX_CLIENT_ROOMS;

    await env.ROOM_REGISTRY.put(key, JSON.stringify(list), {
      expirationTtl: ROOM_TTL,
    });
    console.log(`[Multiplay] Recorded client ${clientId} in room ${roomId}`);
  }

  async function initRoom(env, roomId, requestBody = {}) {
    const stub = env.GAME_ROOM.getByName(roomId);
    await stub.fetch(
      new Request(`https://room.internal/init/${roomId}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(requestBody),
      }),
    );

    // Track in room registry
    if (env.ROOM_REGISTRY) {
      const list = (await env.ROOM_REGISTRY.get(ROOM_LIST_KEY, "json")) || [];
      list.unshift({
        roomId,
        ...sessionStore.roomMetadata(requestBody),
        createdAt: Date.now(),
      });
      if (list.length > MAX_RECENT_ROOMS) list.length = MAX_RECENT_ROOMS;
      await env.ROOM_REGISTRY.put(ROOM_LIST_KEY, JSON.stringify(list), {
        expirationTtl: ROOM_TTL,
      });
    }

    // Track per-client membership so the gallery can list this client's rooms.
    await recordClientRoom(env, requestBody.clientId, roomId, "created");

    return roomId;
  }

  async function getRoomResponse(env, roomId, request, ctx) {
    const stub = env.GAME_ROOM.getByName(roomId);
    const response = await stub.fetch(request);

    // Important: preserve DO WebSocket upgrade responses as-is.
    // Re-wrapping a 101 response drops the `webSocket` handle and breaks the handshake.
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      // Keep the membership update alive without delaying the handshake.
      const clientId = new URL(request.url).searchParams.get("clientId");
      console.log(`[Multiplay] Client ${clientId} joining room ${roomId}`);
      ctx.waitUntil(
        recordClientRoom(env, clientId, roomId, "joined").catch((error) => {
          console.error("[Multiplay] Failed to record room membership:", error);
        }),
      );
      return response;
    }

    return withCorsHeaders(request, response);
  }

  class GameRoom extends DurableObject {
    constructor(ctx, env) {
      super(ctx, env);
      this.session = sessionStore.createSession();
      this.initialized = false;

      this.ctx.blockConcurrencyWhile(async () => {
        const [session, initialized] = await Promise.all([
          this.ctx.storage.get("session"),
          this.ctx.storage.get("initialized"),
        ]);

        if (session) this.session = session;
        this.initialized = initialized === true;
      });
    }

    async fetch(request) {
      const url = new URL(request.url);

      if (url.pathname.startsWith("/init/") && request.method === "POST") {
        const options = await request.json().catch(() => ({}));
        this.session = sessionStore.createSession(options);
        this.initialized = true;
        await this.persistState();
        // Self-destruct after 1 hour
        await this.ctx.storage.setAlarm(Date.now() + 3600_000);
        return Response.json({ ok: true });
      }

      if (!this.initialized) {
        return Response.json({ error: "Room not found" }, { status: 404 });
      }

      if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
        const roomId = url.pathname.split("/").pop();
        return this.handleWebSocket(roomId);
      }

      const roomId = url.pathname.split("/").pop();
      return Response.json({
        roomId,
        playerCount: this.getConnectedSockets().length,
        config: this.session.config,
      });
    }

    getConnectedSockets() {
      return this.ctx.getWebSockets().filter((socket) => socket.readyState === WebSocket.OPEN);
    }

    async persistState() {
      await this.ctx.storage.put("session", this.session);
      await this.ctx.storage.put("initialized", this.initialized);
    }

    async alarm() {
      for (const ws of this.getConnectedSockets()) {
        ws.close(1000, "Room expired");
      }
      await this.ctx.storage.deleteAll();
      this.initialized = false;
    }

    handleWebSocket(roomId) {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      const clientId = crypto.randomUUID();

      this.ctx.acceptWebSocket(server);

      // Count the joining player explicitly. Right after acceptWebSocket() the
      // runtime may not yet reflect the new socket in getWebSockets() (or it may
      // not report readyState === OPEN yet), so deriving the count from
      // getConnectedSockets() would undercount the joiner and existing players
      // would keep the stale count. We therefore count the other connected
      // sockets and add one for the socket we just accepted.
      const otherSockets = this.getConnectedSockets().filter((socket) => socket !== server);
      const playerCount = otherSockets.length + 1;

      // Collect the names already assigned to players in this room so the new
      // player gets a unique name while those players are connected.
      const takenNames = new Set();
      for (const socket of otherSockets) {
        const attachment = socket.deserializeAttachment() || {};
        if (attachment.playerName) takenNames.add(attachment.playerName);
      }

      // Assign a random astronomical name that is not yet taken in this room
      // and deliver it inside the init_state join response.
      const playerName = randomPlayerName(takenNames);
      server.serializeAttachment({ clientId, playerName });

      // The joining player baselines the full roster (join order, own client
      // ID) silently from the init_state response; the already seated players
      // receive a player_roster update instead.
      const roster = buildRoster(otherSockets);
      roster.push({ clientId, playerName });
      send(
        server,
        "init_state",
        sessionStore.createInitState(this.session, {
          roomId,
          playerCount,
          playerName,
          clientId,
          players: roster,
        }),
      );
      broadcast(otherSockets, "player_roster", { players: roster });
      broadcast(otherSockets, "player_count", { count: playerCount });

      return new Response(null, {
        status: 101,
        webSocket: client,
      });
    }

    async webSocketMessage(ws, message) {
      let envelope;

      try {
        envelope = parseJsonMessage(message);
      } catch {
        return;
      }

      if (!envelope || typeof envelope !== "object") return;

      const type = envelope.type;
      const data = envelope.data || {};
      const attachment = ws.deserializeAttachment() || {};

      if (type === "drag_lock" || type === "drag_unlock") {
        if (typeof data.lockId !== "string" ||
            (type === "drag_lock" &&
              (!Array.isArray(data.pieceIds) || !data.pieceIds.every(Number.isSafeInteger)))) {
          console.warn("[Multiplay] Invalid drag lock message:", type);
          return;
        }
        broadcast(this.getConnectedSockets(), type, data, ws);
        return;
      }

      if (type === "move") {
        sessionStore.applyMove(this.session, data);
        await this.persistState();
        broadcast(
          this.getConnectedSockets(),
          "state_update",
          {
            ...data,
            fromClient: attachment.clientId || null,
          },
          ws,
        );
        return;
      }

      if (type === "full_state") {
        sessionStore.applyFullState(this.session, data);
        await this.persistState();
        return;
      }

      if (type === "config") {
        sessionStore.applyConfig(this.session, data);
        await this.persistState();
        broadcast(this.getConnectedSockets(), "config_update", this.session.config);
      }
    }

    async webSocketClose(ws, code, reason) {
      const remainingSockets = this.getConnectedSockets().filter((socket) => socket !== ws);
      broadcast(remainingSockets, "player_roster", {
        players: buildRoster(remainingSockets),
      });
      broadcast(remainingSockets, "player_count", {
        count: remainingSockets.length,
      });
      ws.close(code, reason);
    }
  }

  async function fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return optionsResponse(request);
    }

    if (url.pathname === "/health") {
      return jsonResponse(request, { ok: true, runtime: "worker" });
    }

    if (url.pathname.startsWith("/api/rooms/") && request.method === "GET") {
      const roomId = url.pathname.split("/").pop();
      if (roomId) {
        return getRoomResponse(env, roomId, request, ctx);
      }
    }

    if (url.pathname === "/api/rooms" && request.method === "GET") {
      const clientId = url.searchParams.get("clientId");
      let rooms;
      if (clientId && env.ROOM_REGISTRY) {
        // Per-client list: only rooms this client has been in.
        rooms = (await env.ROOM_REGISTRY.get(`${CLIENT_ROOMS_PREFIX}${clientId}`, "json")) || [];
      } else {
        // Fallback: global list (legacy behavior for clients without an id).
        rooms = env.ROOM_REGISTRY ? (await env.ROOM_REGISTRY.get(ROOM_LIST_KEY, "json")) || [] : [];
      }
      return jsonResponse(request, { rooms, count: rooms.length });
    }

    if (url.pathname === "/api/rooms" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const roomId = await initRoom(env, createRoomId(), body);
      return jsonResponse(request, { roomId });
    }

    if (url.pathname === "/api/rooms/new" && request.method === "GET") {
      const roomId = await initRoom(env, createRoomId(), {});
      return jsonResponse(request, { roomId });
    }

    return jsonResponse(request, { error: "Not found" }, { status: 404 });
  }

  return { GameRoom, fetch };
}

const worker = createMultiplayWorker();

export const GameRoom = worker.GameRoom;

export default {
  fetch(request, env, ctx) {
    return worker.fetch(request, env, ctx);
  },
};