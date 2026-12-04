import { state } from "../game-engine.js";
import { groupManager } from "../logic/group-manager.js";

const LOCK_TIMEOUT_MS = 5000;
const locks = new Map();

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
  const timer = setTimeout(() => locks.delete(lockId), duration);
  locks.set(lockId, { pieceIds: new Set(pieceIds), timer, expiresAt: Date.now() + duration });
}

export function releaseDragLock(lockId) {
  const lock = locks.get(lockId);
  if (!lock) return;
  clearTimeout(lock.timer);
  locks.delete(lockId);
}

export function clearDragLocks() {
  for (const lockId of locks.keys()) releaseDragLock(lockId);
}

export function isPieceOrGroupLocked(pieceId) {
  for (const [lockId, lock] of locks) {
    if (Date.now() >= lock.expiresAt) releaseDragLock(lockId);
  }
  if (locks.size === 0) return false;
  const piece = state.pieces.find((p) => p.id === pieceId);
  if (!piece) return false;
  const group = piece.groupId ? groupManager.getGroup(piece.groupId) : null;
  const pieces = group ? group.allPieces : [piece];
  return pieces.some((p) =>
    [...locks.values()].some((lock) => lock.pieceIds.has(p.id)),
  );
}
