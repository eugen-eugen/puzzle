// room-client.test.js - Proves the client module owns the room transport:
// room creation/joining, the pending send queue, wire-message-to-event
// mapping, roster diffing, and the recent-room listing.
import assert from "node:assert/strict";
import { mock, test } from "node:test";

const { createRoomClient, fetchRecentRooms } = await import("../src/index.js");

const instances = [];

class FakeSocket extends EventTarget {
  static OPEN = 1;

  constructor(url) {
    super();
    this.url = url;
    this.readyState = 1;
    this.messages = [];
    instances.push(this);
    queueMicrotask(() => {
      this.dispatchEvent(new Event("open"));
      this.receive("init_state", {
        playerCount: 1,
        playerName: "Vega",
        clientId: "me",
        players: [{ clientId: "me", playerName: "Vega" }],
      });
    });
  }

  send(message) {
    this.messages.push(JSON.parse(message));
  }

  close() {}

  receive(type, payload) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type, payload }) }));
  }

  receiveClose(code) {
    const event = new Event("close");
    event.code = code;
    this.dispatchEvent(event);
  }
}

globalThis.WebSocket = FakeSocket;

test("createRoom posts the config with the client id and resolves the init payload", async () => {
  const fetchCalls = [];
  globalThis.fetch = mock.fn(async (url, init) => {
    fetchCalls.push({ url, init });
    return { ok: true, json: async () => ({ roomId: "room1" }) };
  });

  const room = createRoomClient({ serverUrl: "https://multiplay.test" });
  const init = await room.createRoom({ pieceCount: 5 });

  assert.equal(init.playerName, "Vega");
  assert.equal(room.roomId, "room1");
  assert.equal(room.isOnline, true);
  assert.equal(room.playerCount, 1);
  assert.equal(room.ownClientId, "me");

  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, "https://multiplay.test/api/rooms");
  const body = JSON.parse(fetchCalls[0].init.body);
  assert.equal(body.pieceCount, 5);
  assert.match(body.clientId, /^client-/);

  // The WebSocket connects to the derived wss URL with the client id.
  const socket = instances.at(-1);
  assert.match(socket.url, /^wss:\/\/multiplay\.test\/api\/rooms\/room1\?clientId=client-/);
});

test("joinRoom maps wire messages to named events and diffs the roster", async () => {
  globalThis.fetch = mock.fn(async () => ({ ok: true, json: async () => ({ roomId: "room2" }) }));

  const events = [];
  const room = createRoomClient({ serverUrl: "https://multiplay.test" });
  for (const event of ["move", "peer-joined", "peer-left", "player-count", "config-update",
    "drag-lock", "drag-unlock", "full-state", "disconnected"]) {
    room.on(event, (data) => events.push([event, data]));
  }

  await room.joinRoom("room2");
  const socket = instances.at(-1);

  socket.receive("state_update", { pieces: [{ id: 1 }], fromClient: "other" });
  socket.receive("player_roster", {
    players: [
      { clientId: "me", playerName: "Vega" },
      { clientId: "other", playerName: "Mira" },
    ],
  });
  socket.receive("player_count", { count: 2 });
  socket.receive("config_update", { noRotate: true });
  socket.receive("drag_lock", { lockId: "token", pieceIds: [1] });
  socket.receive("drag_unlock", { lockId: "token" });
  socket.receive("full_state", { pieces: [] });
  socket.receive("player_roster", { players: [{ clientId: "me", playerName: "Vega" }] });
  socket.receiveClose(1005);

  assert.deepEqual(events.map(([event]) => event), [
    "move",
    "peer-joined",
    "player-count",
    "config-update",
    "drag-lock",
    "drag-unlock",
    "full-state",
    "peer-left",
    "disconnected",
  ]);
  assert.deepEqual(events[0][1], { pieces: [{ id: 1 }], fromClient: "other" });
  assert.deepEqual(events[1][1], {
    players: [
      { clientId: "me", playerName: "Vega" },
      { clientId: "other", playerName: "Mira" },
    ],
    joined: [{ clientId: "other", playerName: "Mira" }],
  });
  assert.deepEqual(events[2][1], { count: 2, previousCount: 1 });
  assert.deepEqual(events[7][1], {
    players: [{ clientId: "me", playerName: "Vega" }],
    left: [{ clientId: "other", playerName: "Mira" }],
  });
  assert.deepEqual(events[8][1], { code: 1005 });
  assert.equal(room.isOnline, false);
});

test("sends made before the socket opens are queued until it opens", async () => {
  globalThis.fetch = mock.fn(async () => ({ ok: true, json: async () => ({ roomId: "room3" }) }));

  const room = createRoomClient({ serverUrl: "https://multiplay.test" });
  const pending = room.createRoom({ pieceCount: 2 });
  // Sent while the HTTP creation is still in flight: queued, not dropped.
  room.sendMove({ pieces: [{ id: 1 }] });
  await pending;

  const socket = instances.at(-1);
  assert.deepEqual(socket.messages, [{ type: "move", data: { pieces: [{ id: 1 }] } }]);
});

test("disconnect suppresses the disconnected event", async () => {
  globalThis.fetch = mock.fn(async () => ({ ok: true, json: async () => ({ roomId: "room4" }) }));

  const events = [];
  const room = createRoomClient({ serverUrl: "https://multiplay.test" });
  room.on("disconnected", (data) => events.push(data));
  await room.joinRoom("room4");

  const socket = instances.at(-1);
  room.disconnect();
  socket.receiveClose(1000);

  assert.deepEqual(events, []);
  assert.equal(room.isOnline, false);
  assert.equal(room.roomId, null);
});

test("fetchRecentRooms lists the rooms of the client, empty on failure", async () => {
  globalThis.fetch = mock.fn(async (url) => {
    assert.match(url, /\/api\/rooms\?clientId=client-/);
    return { ok: true, json: async () => ({ rooms: [{ roomId: "r1" }], count: 1 }) };
  });
  const rooms = await fetchRecentRooms({ serverUrl: "https://multiplay.test" });
  assert.deepEqual(rooms, [{ roomId: "r1" }]);

  globalThis.fetch = mock.fn(async () => ({ ok: false }));
  assert.deepEqual(await fetchRecentRooms({ serverUrl: "https://multiplay.test" }), []);

  globalThis.fetch = mock.fn(async () => {
    throw new Error("offline");
  });
  assert.deepEqual(await fetchRecentRooms({ serverUrl: "https://multiplay.test" }), []);
});