import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/js/game-engine.js", () => ({ state: { pieces: [] } }));
vi.mock("@/js/logic/game-table-controller.js", () => ({
  gameTableController: { getPiecePosition: vi.fn(() => ({ x: 10, y: 20 })) },
}));
vi.mock("@/js/logic/group-manager.js", () => ({
  groupManager: { getGroup: vi.fn(), setIdNamespace: vi.fn() },
}));
vi.mock("@/js/logic/group-renderer.js", () => ({
  hasGroupElement: vi.fn(), getGroupElement: vi.fn(), updateGroupPosition: vi.fn(),
  renderGroup: vi.fn(), removeGroupElement: vi.fn(),
}));
vi.mock("@/js/logic/piece-renderer.js", () => ({ getPieceElement: vi.fn() }));
vi.mock("@/js/ui/display.js", () => ({ applyPieceTransform: vi.fn() }));
vi.mock("@/js/comm/client-identity.js", () => ({ getClientId: () => "client" }));

import { state } from "@/js/game-engine.js";
import { groupManager } from "@/js/logic/group-manager.js";
import { isPieceOrGroupLocked } from "@/js/comm/drag-locks.js";
import { disconnect, startOnlineGame } from "@/js/comm/network-manager.js";

class FakeSocket extends EventTarget {
  static OPEN = 1;
  constructor() {
    super();
    this.readyState = FakeSocket.OPEN;
    this.messages = [];
    FakeSocket.instance = this;
    queueMicrotask(() => {
      this.dispatchEvent(new Event("open"));
      // Mirror the real server: deliver init_state with the server-assigned
      // player name, the own client ID, and the initial roster right after
      // the socket opens.
      this.receive("init_state", {
        playerCount: 1,
        playerName: "Vega",
        clientId: "client-1",
        players: [{ clientId: "client-1", playerName: "Vega" }],
      });
    });
  }
  send(message) {
    this.messages.push(JSON.parse(message));
  }
  close() {}
  receive(type, payload) {
    this.dispatchEvent(new MessageEvent("message", {
      data: JSON.stringify({ type, payload }),
    }));
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true, json: async () => ({ roomId: "room" }),
  })));
  state.pieces = [
    { id: 1, groupId: "group", rotation: 0 },
    { id: 2, groupId: "group", rotation: 0 },
  ];
  groupManager.getGroup.mockImplementation((id) =>
    id === "group" ? { allPieces: state.pieces } : null,
  );
});

afterEach(() => {
  disconnect();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("broadcasts group locks, renews on movement, and releases after the final move", async () => {
  await startOnlineGame({ pieceCount: 2 });
  const socket = FakeSocket.instance;
  document.dispatchEvent(new CustomEvent("drag:start", { detail: { pieceId: 1 } }));
  expect(socket.messages).toHaveLength(1);
  const lock = socket.messages[0];
  expect(lock.type).toBe("drag_lock");
  expect(lock.data.pieceIds).toEqual([1, 2]);

  vi.advanceTimersByTime(2000);
  document.dispatchEvent(new CustomEvent("drag:move", { detail: { piece: state.pieces[0] } }));
  expect(socket.messages[1]).toEqual(lock);

  vi.advanceTimersByTime(3000);
  socket.receive("player_count", { count: 2 });
  expect(socket.messages[2].data).toEqual({ ...lock.data, remainingMs: 2000 });

  document.dispatchEvent(new CustomEvent("drag:end", { detail: { pieceId: 1 } }));
  expect(socket.messages.slice(-2).map((message) => message.type)).toEqual(["move", "drag_unlock"]);
  expect(socket.messages.at(-1).data.lockId).toBe(lock.data.lockId);
});

it("applies remote lock messages and clears them on disconnect", async () => {
  await startOnlineGame({ pieceCount: 2 });
  const socket = FakeSocket.instance;
  socket.receive("drag_lock", { lockId: "remote", pieceIds: [1] });
  expect(isPieceOrGroupLocked(2)).toBe(true);
  socket.receive("drag_unlock", { lockId: "remote" });
  expect(isPieceOrGroupLocked(2)).toBe(false);
  socket.receive("drag_lock", { lockId: "remote", pieceIds: [1] });
  disconnect();
  expect(isPieceOrGroupLocked(1)).toBe(false);
});

it("replaces a group lock on detachment and can re-lock after five idle seconds", async () => {
  await startOnlineGame({ pieceCount: 2 });
  const socket = FakeSocket.instance;
  document.dispatchEvent(new CustomEvent("drag:start", { detail: { pieceId: 1 } }));
  const original = socket.messages[0].data.lockId;

  state.pieces[0].groupId = null;
  document.dispatchEvent(new CustomEvent("pieces:disconnected", {
    detail: { pieceId: 1 },
  }));
  const unlock = socket.messages.find((message) => message.type === "drag_unlock");
  const replacement = socket.messages.filter((message) => message.type === "drag_lock").at(-1);
  expect(unlock.data.lockId).toBe(original);
  expect(replacement.data.lockId).not.toBe(original);
  expect(replacement.data.pieceIds).toEqual([1]);

  vi.advanceTimersByTime(5000);
  document.dispatchEvent(new CustomEvent("drag:move", { detail: { piece: state.pieces[0] } }));
  expect(socket.messages.at(-1)).toEqual(replacement);
});
