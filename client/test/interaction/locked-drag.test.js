import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/js/game-engine.js", () => ({ state: { pieces: [{ id: 1 }] } }));
vi.mock("@/js/logic/group-manager.js", () => ({ groupManager: { getGroup: vi.fn() } }));
vi.mock("@/js/logic/game-table-controller.js", () => ({ gameTableController: {} }));
vi.mock("@/js/persistence/persistence.js", () => ({ requestAutoSave: vi.fn() }));
vi.mock("@/js/interaction/hl-interaction-handler.js", () => ({
  onPieceSelected: vi.fn(), onPieceDragged: vi.fn(),
}));
vi.mock("@/js/ui/display.js", () => ({
  applyHighlight: vi.fn(), ensureRectInView: vi.fn(), getViewportState: vi.fn(),
  clearAllPieceOutlines: vi.fn(), getPanOffset: vi.fn(), setPanOffset: vi.fn(),
  setIsPanning: vi.fn(), getIsPanning: vi.fn(), setLastPanPosition: vi.fn(),
  getLastPanPosition: vi.fn(),
}));

import * as hlHandler from "@/js/interaction/hl-interaction-handler.js";
import { receiveDragLock, clearDragLocks } from "@/js/comm/drag-locks.js";
import { UIInteractionManager } from "@/js/ui/ui-interaction-manager.js";

afterEach(() => {
  clearDragLocks();
  vi.restoreAllMocks();
});

it("blocks a locked drag and allows a new drag after expiry", () => {
  vi.useFakeTimers();
  const manager = Object.create(UIInteractionManager.prototype);
  manager._clearLongPressTimer = vi.fn();
  manager._clearDragPauseTimer = vi.fn();
  manager.activeTouchIds = new Set();
  const element = document.createElement("div");
  element.className = "piece";
  element.dataset.id = "1";
  const event = { target: element, interaction: { pointerType: "mouse" } };
  const start = vi.fn();
  document.addEventListener("drag:start", start);

  receiveDragLock({ lockId: "remote", pieceIds: [1] });
  manager._onDragStart(event);
  manager._onDragMove(event);
  manager._onDragEnd(event);
  expect(hlHandler.onPieceSelected).not.toHaveBeenCalled();
  expect(hlHandler.onPieceDragged).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();

  vi.advanceTimersByTime(5000);
  manager._onDragStart(event);
  expect(hlHandler.onPieceSelected).toHaveBeenCalledWith(1);
  expect(start).toHaveBeenCalledOnce();
  document.removeEventListener("drag:start", start);
  vi.useRealTimers();
});
