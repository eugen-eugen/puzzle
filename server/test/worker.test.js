import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, mock, test } from "node:test";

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
const { default: worker, PuzzleRoom } = await import("../src/worker.js");
hooks.deregister();

beforeEach(() => {
  mock.method(console, "log", () => {});
  mock.method(console, "error", () => {});
});

afterEach(() => mock.restoreAll());

test("WebSocket join tracks the entire KV update without delaying or replacing the upgrade response", async () => {
  const read = Promise.withResolvers();
  const write = Promise.withResolvers();
  const writing = Promise.withResolvers();
  const upgradeResponse = { status: 101, webSocket: {} };
  const membership = { roomId: "room1", imageUrl: "puzzle.png", pieceCount: 20, createdAt: 123 };
  const get = mock.fn(async (key) => (key === "client_rooms.client1" ? read.promise : [membership]));
  const put = mock.fn((...args) => {
    writing.resolve(args);
    return write.promise;
  });
  const waitUntil = mock.fn();
  const env = {
    PUZZLE_ROOM: { getByName: () => ({ fetch: async () => upgradeResponse }) },
    ROOM_REGISTRY: { get, put },
  };
  const request = new Request("https://puzzle.test/api/rooms/room1?clientId=client1", {
    headers: { Upgrade: "websocket" },
  });

  const response = await worker.fetch(request, env, { waitUntil });

  assert.equal(response, upgradeResponse);
  assert.equal(waitUntil.mock.callCount(), 1);
  assert.equal(put.mock.callCount(), 0);

  let completed = false;
  const background = waitUntil.mock.calls[0].arguments[0].then(() => {
    completed = true;
  });
  read.resolve([]);
  const [key, value, options] = await writing.promise;
  assert.equal(key, "client_rooms.client1");
  const records = JSON.parse(value);
  assert.equal(records.length, 1);
  const { lastSeenAt, ...record } = records[0];
  assert.deepEqual(record, { ...membership, role: "joined" });
  assert.equal(typeof lastSeenAt, "number");
  assert.deepEqual(options, { expirationTtl: 3600 });
  assert.equal(completed, false);

  write.resolve();
  await background;
  assert.equal(completed, true);
});

test("WebSocket join logs background KV write failures", async () => {
  const error = new Error("KV write failed");
  const waitUntil = mock.fn();
  const env = {
    PUZZLE_ROOM: { getByName: () => ({ fetch: async () => ({ status: 101 }) }) },
    ROOM_REGISTRY: {
      get: async () => [],
      put: async () => {
        throw error;
      },
    },
  };
  const request = new Request("https://puzzle.test/api/rooms/room1?clientId=client1", {
    headers: { Upgrade: "websocket" },
  });

  await worker.fetch(request, env, { waitUntil });
  assert.equal(waitUntil.mock.callCount(), 1);
  await waitUntil.mock.calls[0].arguments[0];

  assert.deepEqual(console.error.mock.calls[0].arguments, [
    "[PuzzleRoom] Failed to record room membership:",
    error,
  ]);
});

test("POST room creation still awaits the membership write", async () => {
  const write = Promise.withResolvers();
  const writing = Promise.withResolvers();
  const waitUntil = mock.fn();
  const env = {
    PUZZLE_ROOM: { getByName: () => ({ fetch: async () => new Response("ok") }) },
    ROOM_REGISTRY: {
      get: async () => [],
      put: async (key) => {
        if (key === "client_rooms.client1") {
          writing.resolve();
          await write.promise;
        }
      },
    },
  };
  const request = new Request("https://puzzle.test/api/rooms", {
    method: "POST",
    body: JSON.stringify({ clientId: "client1" }),
  });

  let completed = false;
  const response = worker.fetch(request, env, { waitUntil }).then((result) => {
    completed = true;
    return result;
  });

  await writing.promise;
  assert.equal(completed, false);
  assert.equal(waitUntil.mock.callCount(), 0);
  write.resolve();
  assert.equal((await response).status, 200);
});

test("drag locks are broadcast to other players without persisting session state", async () => {
  const sender = { readyState: WebSocket.OPEN, deserializeAttachment: () => ({ clientId: "sender" }), send: mock.fn() };
  const receiver = { readyState: WebSocket.OPEN, send: mock.fn() };
  const put = mock.fn();
  const ctx = {
    blockConcurrencyWhile: () => {},
    getWebSockets: () => [sender, receiver],
    storage: { put },
  };
  const room = new PuzzleRoom(ctx, {});

  for (const [type, data] of [
    ["drag_lock", { lockId: "token", pieceIds: [1, 2] }],
    ["drag_unlock", { lockId: "token" }],
  ]) {
    await room.webSocketMessage(sender, JSON.stringify({ type, data }));
    assert.deepEqual(JSON.parse(receiver.send.mock.calls.at(-1).arguments[0]), { type, payload: data });
  }
  assert.equal(sender.send.mock.callCount(), 0);
  assert.equal(put.mock.callCount(), 0);

  await room.webSocketMessage(sender, JSON.stringify({
    type: "drag_lock", data: { lockId: "bad", pieceIds: [1, "2"] },
  }));
  assert.equal(receiver.send.mock.callCount(), 2);
});

test("init_state assigns unique player names to sockets joining the same room", async () => {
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
  }

  // Node lacks WebSocketPair and rejects Response status 101, so stub both
  // for the duration of this test.
  const OriginalWebSocketPair = globalThis.WebSocketPair;
  const OriginalResponse = globalThis.Response;
  globalThis.WebSocketPair = class {
    constructor() {
      // Object.values() on the pair yields [client, server]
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

  try {
    const ctx = {
      blockConcurrencyWhile: () => {},
      getWebSockets: () => sockets,
      acceptWebSocket: (ws) => sockets.push(ws),
      storage: { put: mock.fn(), setAlarm: mock.fn() },
    };
    const room = new PuzzleRoom(ctx, {});

    room.handleWebSocket("room1");
    room.handleWebSocket("room1");

    assert.equal(sockets.length, 2);
    const [first, second] = sockets;
    const firstName = first.deserializeAttachment().playerName;
    const secondName = second.deserializeAttachment().playerName;
    assert.notEqual(firstName, secondName);

    // Each socket received its own init_state carrying the assigned name
    const firstInit = first.sent.find((message) => message.type === "init_state");
    const secondInit = second.sent.find((message) => message.type === "init_state");
    assert.equal(firstInit.payload.playerName, firstName);
    assert.equal(secondInit.payload.playerName, secondName);

    // The joining client sees the seated player in its init_state roster,
    // which carries the join order, the own client ID, and the full roster.
    const firstAttachment = first.deserializeAttachment();
    const secondAttachment = second.deserializeAttachment();
    assert.equal(secondInit.payload.clientId, secondAttachment.clientId);
    assert.deepEqual(secondInit.payload.players, [
      { clientId: firstAttachment.clientId, playerName: firstName },
      { clientId: secondAttachment.clientId, playerName: secondName },
    ]);

    // The seated client receives a player_roster update with the same roster
    // without moving a piece.
    const rosterUpdate = first.sent.find((message) => message.type === "player_roster");
    assert.deepEqual(rosterUpdate.payload.players, secondInit.payload.players);
  } finally {
    globalThis.WebSocketPair = OriginalWebSocketPair;
    globalThis.Response = OriginalResponse;
  }
});

test("player_roster drops the leaving player when a client disconnects", async () => {
  class FakeSocket {
    constructor(clientId, playerName) {
      this.readyState = WebSocket.OPEN;
      this.attachment = { clientId, playerName };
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
  }

  const seated = new FakeSocket("client-seated", "Vega");
  const leaver = new FakeSocket("client-leaver", "Mira");
  const ctx = {
    blockConcurrencyWhile: () => {},
    getWebSockets: () => [seated, leaver],
    storage: { put: mock.fn() },
  };
  const room = new PuzzleRoom(ctx, {});

  await room.webSocketClose(leaver, 1000, "bye");

  // The remaining client's roster drops to only its own name.
  const rosterUpdate = seated.sent.find((message) => message.type === "player_roster");
  assert.deepEqual(rosterUpdate.payload.players, [
    { clientId: "client-seated", playerName: "Vega" },
  ]);
});
