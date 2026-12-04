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
