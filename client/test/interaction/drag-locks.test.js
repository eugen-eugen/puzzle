import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/js/game-engine.js", () => ({ state: { pieces: [] } }));
vi.mock("@/js/logic/group-manager.js", () => ({
  groupManager: { getGroup: vi.fn() },
}));

import { state } from "@/js/game-engine.js";
import { groupManager } from "@/js/logic/group-manager.js";
import {
  clearDragLocks,
  isPieceOrGroupLocked,
  receiveDragLock,
  releaseDragLock,
} from "@/js/comm/drag-locks.js";

describe("remote drag locks", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    state.pieces = [{ id: 1, groupId: "g1" }, { id: 2, groupId: "g1" }, { id: 3 }];
    groupManager.getGroup.mockImplementation((id) =>
      id === "g1" ? { allPieces: state.pieces.slice(0, 2) } : null,
    );
  });

  afterEach(() => {
    clearDragLocks();
    vi.useRealTimers();
  });

  it("locks the whole group until release or exactly five seconds", () => {
    receiveDragLock({ lockId: "a", pieceIds: [1] });
    expect(isPieceOrGroupLocked(2)).toBe(true);
    expect(isPieceOrGroupLocked(3)).toBe(false);
    vi.advanceTimersByTime(4999);
    expect(isPieceOrGroupLocked(1)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isPieceOrGroupLocked(2)).toBe(false);

    receiveDragLock({ lockId: "b", pieceIds: [3] });
    releaseDragLock("b");
    expect(isPieceOrGroupLocked(3)).toBe(false);
  });

  it("renews on another event and keeps overlapping locks independent", () => {
    receiveDragLock({ lockId: "a", pieceIds: [1] });
    vi.advanceTimersByTime(4000);
    receiveDragLock({ lockId: "a", pieceIds: [1] });
    receiveDragLock({ lockId: "b", pieceIds: [2] });
    releaseDragLock("a");
    expect(isPieceOrGroupLocked(1)).toBe(true);
    vi.advanceTimersByTime(4999);
    expect(isPieceOrGroupLocked(1)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isPieceOrGroupLocked(1)).toBe(false);
  });

  it("honors the remaining lifetime sent to a joining player", () => {
    receiveDragLock({ lockId: "a", pieceIds: [3], remainingMs: 200 });
    vi.advanceTimersByTime(199);
    expect(isPieceOrGroupLocked(3)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isPieceOrGroupLocked(3)).toBe(false);
  });
});
