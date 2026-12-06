import { state } from "../game-engine.js";
import { groupManager } from "../logic/group-manager.js";
import { ELEMENTS_DISABLE, ELEMENTS_ENABLE } from "../constants/custom-events.js";

const LOCK_TIMEOUT_MS = 5000;
const locks = new Map();

/**
 * Check whether any active lock still covers the given piece (or any member
 * of its group).
 */
function isStillLocked(pieceId) {
  const piece = state.pieces.find((p) => p.id === pieceId);
  if (!piece) return false;
  const group = piece.groupId ? groupManager.getGroup(piece.groupId) : null;
  const pieces = group ? group.allPieces : [piece];
  return pieces.some((p) =>
    [...locks.values()].some((lock) => lock.pieceIds.has(p.id)),
  );
}

/**
 * After removing a lock, determine which of its pieces are no longer covered
 * by any remaining lock (considering group membership) and dispatch
 * ELEMENTS_ENABLE for those.
 */
function dispatchEnableForUnlocked(pieceIds) {
  const toEnable = new Set();
  for (const pieceId of pieceIds) {
    if (!isStillLocked(pieceId)) {
      toEnable.add(pieceId);
    }
  }
  if (toEnable.size > 0) {
    document.dispatchEvent(
      new CustomEvent(ELEMENTS_ENABLE, { detail: { pieceIds: [...toEnable] } }),
    );
  }
}

export function receiveDragLock(data) {
  const { lockId, pieceIds, remainingMs = LOCK_TIMEOUT_MS } = data || {};
  if (typeof lockId !== "string" || !Array.isArray(pieceIds) ||
      !pieceIds.every(Number.isSafeInteger) ||
      !Number.isFinite(remainingMs) || remainingMs <= 0) {
    console.warn("[DragLocks] Invalid drag lock:", data);
    return;
  }
  releaseDragLock(lockId);
  const duration = Math.min(remainingMs, LOCK_TIMEOUT_MS);
  const timer = setTimeout(() => releaseDragLock(lockId), duration);
  locks.set(lockId, { pieceIds: new Set(pieceIds), timer, expiresAt: Date.now() + duration });
  document.dispatchEvent(
    new CustomEvent(ELEMENTS_DISABLE, { detail: { pieceIds } }),
  );
}

export function releaseDragLock(lockId) {
  const lock = locks.get(lockId);
  if (!lock) return;
  clearTimeout(lock.timer);
  locks.delete(lockId);
  dispatchEnableForUnlocked(lock.pieceIds);
}

export function clearDragLocks() {
  for (const lockId of [...locks.keys()]) releaseDragLock(lockId);
}

export function isPieceOrGroupLocked(pieceId) {
  for (const [lockId, lock] of locks) {
    if (Date.now() >= lock.expiresAt) releaseDragLock(lockId);
  }
  if (locks.size === 0) return false;
  return isStillLocked(pieceId);
}
