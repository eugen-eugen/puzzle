import { state } from "../game-engine.js";
import { groupManager } from "../logic/group-manager.js";

const LOCK_TIMEOUT_MS = 5000;
const locks = new Map();

// Element getters are registered by network-manager.js to avoid a circular
// dependency (drag-locks → piece-renderer → ui-interaction-manager → drag-locks).
let getPieceEl = () => null;
let getGroupEl = () => null;

export function registerElementGetters(pieceGetter, groupGetter) {
  getPieceEl = pieceGetter;
  getGroupEl = groupGetter;
}

/**
 * Resolve the DOM element that should receive the "is-moving" class for a
 * piece. Multi-piece groups use the group wrapper; single-piece groups and
 * ungrouped pieces use the piece element directly.
 */
function getTargetElement(piece) {
  if (piece.groupId) {
    const group = groupManager.getGroup(piece.groupId);
    if (group && group.allPieces.length > 1) {
      return getGroupEl(piece.groupId);
    }
  }
  return getPieceEl(piece.id);
}

/**
 * Apply the "is-moving" class to the DOM elements of the given pieces so
 * other players can see they are being controlled by a remote drag.
 */
function applyLockedOpacity(pieceIds) {
  for (const pieceId of pieceIds) {
    const piece = state.pieces.find((p) => p.id === pieceId);
    if (!piece) continue;

    const el = getTargetElement(piece);
    if (el) el.classList.add("is-moving");
  }
}

/**
 * Remove the "is-moving" class, but only if no remaining lock still affects
 * the same piece (or group).
 */
function restoreOpacityIfUnlocked(pieceIds) {
  for (const pieceId of pieceIds) {
    const piece = state.pieces.find((p) => p.id === pieceId);
    if (!piece) continue;

    const group = piece.groupId ? groupManager.getGroup(piece.groupId) : null;
    const groupPieces = group ? group.allPieces : [piece];
    const stillLocked = groupPieces.some((p) =>
      [...locks.values()].some((lock) => lock.pieceIds.has(p.id)),
    );
    if (!stillLocked) {
      const el = getTargetElement(piece);
      if (el) el.classList.remove("is-moving");
    }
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
  applyLockedOpacity(pieceIds);
}

export function releaseDragLock(lockId) {
  const lock = locks.get(lockId);
  if (!lock) return;
  clearTimeout(lock.timer);
  locks.delete(lockId);
  restoreOpacityIfUnlocked(lock.pieceIds);
}

export function clearDragLocks() {
  for (const lockId of [...locks.keys()]) releaseDragLock(lockId);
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
