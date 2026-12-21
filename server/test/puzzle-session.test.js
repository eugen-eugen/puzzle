import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// puzzle-session.js imports "multiplay/server", which imports the
// cloudflare:workers module that only exists inside a Worker runtime.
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
const { puzzleSessionStore } = await import("../src/shared/puzzle-session.js");
hooks.deregister();

test("createSession defaults the puzzle session shape", () => {
  const session = puzzleSessionStore.createSession({});
  assert.deepEqual(session, {
    config: {
      imageUrl: null,
      pieceCount: 20,
      noRotate: false,
      removeColor: false,
      license: null,
    },
    pieces: {},
    fullState: null,
  });
});

test("createSession carries the room options into the config", () => {
  const session = puzzleSessionStore.createSession({
    imageUrl: "https://example.com/pic.jpg",
    pieceCount: 40,
    noRotate: true,
    removeColor: true,
    license: "CC0",
  });
  assert.equal(session.config.imageUrl, "https://example.com/pic.jpg");
  assert.equal(session.config.pieceCount, 40);
  assert.equal(session.config.noRotate, true);
  assert.equal(session.config.removeColor, true);
  assert.equal(session.config.license, "CC0");
});

test("applyMove reads the puzzle pieces payload", () => {
  const session = puzzleSessionStore.createSession({});
  puzzleSessionStore.applyMove(session, {
    pieces: [
      { id: "1", x: 10, y: 20, rotation: 90, groupId: "g1", zIndex: 3 },
      { id: "2", x: 0, y: 0 },
    ],
  });
  assert.deepEqual(session.pieces["1"], {
    x: 10,
    y: 20,
    rotation: 90,
    groupId: "g1",
    zIndex: 3,
  });
  assert.deepEqual(session.pieces["2"], {
    x: 0,
    y: 0,
    rotation: 0,
    groupId: null,
    zIndex: 0,
  });
});

test("applyMove ignores payloads without a pieces array", () => {
  const session = puzzleSessionStore.createSession({});
  puzzleSessionStore.applyMove(session, {});
  puzzleSessionStore.applyMove(session, undefined);
  assert.deepEqual(session.pieces, {});
});

test("applyFullState reads the puzzle pieces payload", () => {
  const session = puzzleSessionStore.createSession({});
  puzzleSessionStore.applyFullState(session, {
    pieces: [
      { id: "1", position: { x: 5, y: 6 }, rotation: 90 },
      { id: "2", displayX: 7, displayY: 8 },
    ],
  });
  assert.equal(session.fullState.length, 2);
  assert.deepEqual(session.pieces["1"], {
    x: 5,
    y: 6,
    rotation: 90,
    groupId: null,
    zIndex: 0,
  });
  assert.deepEqual(session.pieces["2"], {
    x: 7,
    y: 8,
    rotation: 0,
    groupId: null,
    zIndex: 0,
  });
});

test("applyConfig updates only the defined keys", () => {
  const session = puzzleSessionStore.createSession({});
  puzzleSessionStore.applyConfig(session, { pieceCount: 60, noRotate: true });
  assert.equal(session.config.pieceCount, 60);
  assert.equal(session.config.noRotate, true);
  assert.equal(session.config.imageUrl, null);
});

test("roomMetadata keeps the room listing fields", () => {
  assert.deepEqual(puzzleSessionStore.roomMetadata({ imageUrl: "u", pieceCount: 30 }), {
    imageUrl: "u",
    pieceCount: 30,
  });
  assert.deepEqual(puzzleSessionStore.roomMetadata({}), {
    imageUrl: null,
    pieceCount: null,
  });
});

test("createInitState maps the store context onto the init payload", () => {
  const session = puzzleSessionStore.createSession({ imageUrl: "u", pieceCount: 20 });
  session.fullState = [{ id: "1" }];
  session.pieces = { "1": { x: 1, y: 2, rotation: 0, groupId: null, zIndex: 0 } };
  const context = {
    roomId: "room-1",
    playerCount: 2,
    playerName: "Vega",
    players: [{ clientId: "c1", playerName: "Vega" }],
    clientId: "c1",
  };
  assert.deepEqual(puzzleSessionStore.createInitState(session, context), {
    config: session.config,
    pieces: session.fullState,
    piecePositions: session.pieces,
    roomId: "room-1",
    playerCount: 2,
    playerName: "Vega",
    clientId: "c1",
    players: context.players,
  });
});