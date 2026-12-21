// session-shape.test.js - A toy game proves the worker is game-agnostic:
// its session store supplies the state shape, and the room syncs and
// broadcasts that shape without any puzzle-specific code.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mock, test } from "node:test";

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return {
        url: "data:text/javascript,export class DurableObject { constructor(ctx) { this.ctx = ctx; } }",
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});
const { createMultiplayWorker, createSessionStore } = await import("../src/worker.js");
hooks.deregister();

// A toy "lights" game: the config carries a hue, the state is the list of
// lit light ids, and a move carries the new lit lights.
const lightsStore = createSessionStore({
  createSession(options = {}) {
    return { config: { hue: options.hue ?? 200 }, state: [] };
  },
  applyMove(session, data) {
    if (Array.isArray(data?.lights)) session.state = data.lights;
  },
  applyFullState(session, data) {
    if (Array.isArray(data?.lights)) session.state = data.lights;
  },
  roomMetadata(options = {}) {
    return { hue: options.hue ?? null };
  },
});

test("toy game creates a room through the router with its own config shape", async () => {
  const api = createMultiplayWorker(lightsStore);
  const kv = new Map();
  const env = {
    GAME_ROOM: { getByName: () => room },
    ROOM_REGISTRY: {
      get: async (key) => (kv.has(key) ? JSON.parse(kv.get(key)) : null),
      put: async (key, value) => kv.set(key, value),
    },
  };

  const room = new api.GameRoom(
    {
      blockConcurrencyWhile: (fn) => fn?.(),
      getWebSockets: () => [],
      storage: {
        get: async () => undefined,
        put: async () => {},
        setAlarm: mock.fn(),
      },
    },
    {},
  );

  const response = await api.fetch(
    new Request("https://multiplay.test/api/rooms", {
      method: "POST",
      body: JSON.stringify({ hue: 120, clientId: "client1" }),
    }),
    env,
    { waitUntil: () => {} },
  );

  assert.equal(response.status, 200);
  const { roomId } = await response.json();
  assert.equal(typeof roomId, "string");
  assert.ok(roomId.length > 0);

  // The room exposes the toy config, and the registry entry carries the
  // store-supplied room metadata.
  const status = await room.fetch(new Request(`https://multiplay.test/api/rooms/${roomId}`));
  const body = await status.json();
  assert.deepEqual(body.config, { hue: 120 });

  const registry = JSON.parse(kv.get("recent_rooms"));
  assert.equal(registry[0].roomId, roomId);
  assert.equal(registry[0].hue, 120);
});

test("toy room syncs its own state shape and broadcasts moves in it", async () => {
  const api = createMultiplayWorker(lightsStore);
  const stored = new Map();
  const sockets = [];

  class FakeSocket {
    constructor() {
      this.readyState = WebSocket.OPEN;
      this.attachment = null;
      this.sent = [];
    }
    serializeAttachment(data) {
      this.attachment = data;
    }
    deserializeAttachment() {
      return this.attachment;
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {}
    receive(type, payload) {
      this.sent.push({ type, payload });
    }
  }

  // Node lacks WebSocketPair and rejects Response status 101, so stub both
  // for the duration of this test.
  const OriginalWebSocketPair = globalThis.WebSocketPair;
  const OriginalResponse = globalThis.Response;
  globalThis.WebSocketPair = class {
    constructor() {
      this.client = new FakeSocket();
      this.server = new FakeSocket();
    }
  };
  globalThis.Response = class {
    constructor(body, init = {}) {
      this.body = body;
      this.status = init.status;
      this.webSocket = init.webSocket;
    }
  };
  globalThis.Response.json = (body, init = {}) => new globalThis.Response(body, init);

  try {
    const ctx = {
      blockConcurrencyWhile: () => {},
      getWebSockets: () => sockets,
      acceptWebSocket: (ws) => sockets.push(ws),
      storage: {
        get: async (key) => stored.get(key),
        put: async (key, value) => stored.set(key, value),
        setAlarm: mock.fn(),
      },
    };
    const room = new api.GameRoom(ctx, {});

    await room.fetch(
      new Request("https://multiplay.test/init/room1", {
        method: "POST",
        body: JSON.stringify({ hue: 90 }),
      }),
    );

    room.handleWebSocket("room1");
    room.handleWebSocket("room1");
    const [first, second] = sockets;

    // The init_state carries the toy session shape.
    const init = second.sent.find((message) => message.type === "init_state");
    assert.deepEqual(init.payload.config, { hue: 90 });
    assert.deepEqual(init.payload.state, []);
    assert.equal(init.payload.roomId, "room1");
    assert.equal(init.payload.playerCount, 2);

    // A move in the toy shape is applied, persisted, and broadcast with the
    // sender's client id attached.
    second.sent.length = 0;
    first.sent.length = 0;
    await room.webSocketMessage(
      second,
      JSON.stringify({ type: "move", data: { lights: [1, 2] } }),
    );

    const update = first.sent.find((message) => message.type === "state_update");
    assert.deepEqual(update.payload, {
      lights: [1, 2],
      fromClient: second.deserializeAttachment().clientId,
    });
    assert.deepEqual(stored.get("session").state, [1, 2]);

    // A full state in the toy shape replaces the persisted state silently.
    second.sent.length = 0;
    first.sent.length = 0;
    await room.webSocketMessage(
      second,
      JSON.stringify({ type: "full_state", data: { lights: [3] } }),
    );
    assert.deepEqual(stored.get("session").state, [3]);
    assert.equal(first.sent.length, 0);
  } finally {
    globalThis.WebSocketPair = OriginalWebSocketPair;
    globalThis.Response = OriginalResponse;
  }
});