// GroupManager.js - Centralized group management using Group class
// ------------------------------------------------
// Integrates the Group class with existing puzzle logic
// Handles group creation, merging, detachment, and connectivity validation

import { Group } from "../model/group.js";
import { state } from "../game-engine.js";
import { gameTableController } from "./game-table-controller.js";
import {
  GROUPS_CHANGED,
  PIECES_CONNECTED,
  PIECES_DISCONNECTED,
} from "../constants/custom-events.js";
import { NORTH, EAST, SOUTH, WEST } from "../constants/piece-constants.js";

// Regular expression to match group ID format (e.g., "g123")
const GROUP_ID_PATTERN = /^g(\d+)/;

class GroupManager {
  constructor() {
    // Map of groupId -> Group instance
    this.groups = new Map();

    // Keep track of next available group ID
    this.nextGroupId = 1;

    // Suffix for generated IDs; set per client in multiplayer so that IDs
    // created independently by different players can never be equal
    this.idNamespace = "";
  }

  /**
   * Initialize the group manager with existing pieces
   * This should be called after pieces are loaded/created
   * GroupManager is responsible for assigning groupIds to pieces
   *
   * Group IDs that pieces already carry (saved game, remote multiplayer state)
   * are kept, so all multiplayer clients refer to a group by the same ID and
   * repeated calls do not renumber groups.
   */
  initialize() {
    // Clear existing groups
    this.groups.clear();

    const piecesByGroup = new Map();
    const ungroupedPieces = [];

    state.pieces.forEach((piece) => {
      const groupId = piece.groupId;
      if (!groupId) {
        ungroupedPieces.push(piece);
        return;
      }

      let groupPieces = piecesByGroup.get(groupId);
      if (!groupPieces) {
        groupPieces = [];
        piecesByGroup.set(groupId, groupPieces);
      }
      groupPieces.push(piece);
    });

    // Generated IDs must start above every ID that is kept
    this.updateNextGroupId();

    piecesByGroup.forEach((pieces, groupId) => {
      // Find connected components to handle potentially fragmented groups
      const components = Group._findConnectedComponents(pieces);

      if (components.length > 1) {
        console.warn(
          `[GroupManager] Group ${groupId} is fragmented into ${components.length} components`,
        );
      }

      // The largest component keeps the existing ID, other fragments get new ones
      const keepingComponent = components.reduce((largest, current) =>
        current.length > largest.length ? current : largest,
      );

      components.forEach((componentPieces) => {
        const id =
          componentPieces === keepingComponent
            ? groupId
            : this.generateGroupId();

        const group = new Group(id, componentPieces, {
          validateConnectivity: false,
        });
        this.groups.set(id, group);
      });
    });

    ungroupedPieces.forEach((piece) => this.createSinglePieceGroup(piece));

    console.log(
      `[GroupManager] Initialized with ${this.groups.size} groups for ${state.pieces.length} pieces`,
    );
  }

  /**
   * Set the suffix appended to generated group IDs.
   * @param {string} namespace - Token unique to this client, or empty for none
   */
  setIdNamespace(namespace) {
    this.idNamespace = namespace || "";
  }

  /**
   * Generate a unique group ID
   * @returns {string} A unique group ID in the format "g<number>", or
   *   "g<number>-<namespace>" when an ID namespace is set
   */
  generateGroupId() {
    const id = `g${this.nextGroupId++}`;
    return this.idNamespace ? `${id}-${this.idNamespace}` : id;
  }

  /**
   * Update nextGroupId based on existing groups and pieces
   */
  updateNextGroupId() {
    // Collect all groupIds from groups and pieces
    const groupIds = [
      ...Array.from(this.groups.keys()),
      ...state.pieces.map((piece) => piece.groupId),
    ];

    // Filter valid group IDs, extract numbers, and find maximum
    const maxId = groupIds
      .filter((id) => id && id.match(GROUP_ID_PATTERN))
      .map((id) => parseInt(id.match(GROUP_ID_PATTERN)[1], 10))
      .reduce((max, id) => Math.max(max, id), 0);

    this.nextGroupId = maxId + 1;
  }

  /**
   * Get group by ID
   * @param {string} groupId - The ID of the group to retrieve
   * @returns {Group|undefined} The group instance or undefined if not found
   */
  getGroup(groupId) {
    return this.groups.get(groupId);
  }

  /**
   * Get the count of all groups
   * @returns {number} The total number of groups
   */
  getGroupCount() {
    return this.groups.size;
  }

  /**
   * Get all groups as an iterable of [groupId, group] entries
   * @returns {IterableIterator<[string, Group]>}
   */
  getAllGroups() {
    return this.groups.entries();
  }

  /**
   * Get group containing a specific piece
   * @param {Piece} piece - The piece to find the group for
   * @returns {Group|undefined} The group containing the piece or undefined if not found
   */
  getGroupForPiece(piece) {
    return this.groups.get(piece.groupId);
  }

  /**
   * Create a new group with a single piece
   * @param {Piece} piece - The piece to create a group for
   * @returns {Group} The newly created group
   */
  createSinglePieceGroup(piece) {
    const newGroupId = this.generateGroupId();
    piece._setGroupId(newGroupId);

    const group = new Group(newGroupId, [piece]);
    this.groups.set(newGroupId, group);

    return group;
  }

  /**
   * Register an externally-created group (e.g., from remote sync).
   * @param {Group} group - The group to register
   */
  registerGroup(group) {
    this.groups.set(group.id, group);
  }

  /**
   * Merge two groups together
   * This is the main method called when pieces connect
   * @param {Piece} pieceA - First piece whose group will be merged
   * @param {Piece} pieceB - Second piece whose group will be merged
   * @returns {boolean} True if merge was successful, false otherwise
   */
  mergeGroups(pieceA, pieceB) {
    const groupA = this.getGroupForPiece(pieceA);
    const groupB = this.getGroupForPiece(pieceB);

    if (!groupA || !groupB) {
      return false;
    }

    if (groupA === groupB) {
      return true; // Already merged
    }

    try {
      // Check connectivity before merging
      const allPieces = [...groupA.allPieces, ...groupB.allPieces];
      if (!Group.arePiecesConnected(allPieces)) {
        console.warn(
          "[GroupManager] Cannot merge - would create disconnected group",
        );
        return false;
      }

      // Capture border pieces before merge
      const borderBeforeMerge = new Set([
        ...groupA.allBorderPieces,
        ...groupB.allBorderPieces,
      ]);

      // Merge smaller group into larger group
      const [keepGroup, mergeGroup] =
        groupA.size() >= groupB.size() ? [groupA, groupB] : [groupB, groupA];

      // Add all pieces from merge group to keep group
      const piecesToMove = mergeGroup.allPieces;
      keepGroup.addPieces(piecesToMove);

      // Remove the merged group
      this.groups.delete(mergeGroup.id);

      // Dispatch group change event
      document.dispatchEvent(
        new CustomEvent(GROUPS_CHANGED, {
          detail: {
            type: "merged",
            fromGroupId: mergeGroup.id,
            toGroupId: keepGroup.id,
            changedBorder: borderBeforeMerge,
          },
        }),
      );

      const neighbors = Group.getGroupNeighbors(pieceB);

      // Dispatch pieces connected event for persistence
      document.dispatchEvent(
        new CustomEvent(PIECES_CONNECTED, {
          detail: {
            pieceAId: pieceA.id,
            pieceBId: pieceB.id,
            groupId: keepGroup.id,
            pieceId: pieceB.id,
            neighbors: neighbors,
          },
        }),
      );

      return true;
    } catch (error) {
      console.error("[GroupManager] Error during group merge:", error);
      return false;
    }
  }

  /**
   * Detach a piece from its group
   * Handles fragmentation and creates new groups as needed
   * @param {Piece} piece - The piece to detach from its group
   * @returns {Group|null} The new single-piece group or null if detachment failed
   */
  detachPiece(piece) {
    const currentGroup = this.getGroupForPiece(piece);
    if (!currentGroup) {
      return null;
    }

    if (currentGroup.size() === 1) {
      return currentGroup;
    }

    try {
      // Get neighbors BEFORE removing the piece from the group
      const neighbors = Group.getGroupNeighbors(piece);

      // Build changedBorder: detached piece itself + its neighbors
      const changedBorder = [
        piece,
        ...Object.values(neighbors).filter((n) => n !== null),
      ];

      // Remove piece from current group
      const fragmentGroups = currentGroup.removePieces([piece]);

      // Create new single-piece group for detached piece
      const newGroup = this.createSinglePieceGroup(piece);

      // Handle any fragments created by removal
      const fragmentGroupIds = [];
      fragmentGroups.forEach((fragmentGroup) => {
        this.groups.set(fragmentGroup.id, fragmentGroup);
        fragmentGroupIds.push(fragmentGroup.id);
        console.log(
          `[GroupManager] Created fragment group ${
            fragmentGroup.id
          } with ${fragmentGroup.size()} pieces`,
        );
      });

      // Dispatch pieces disconnected event
      document.dispatchEvent(
        new CustomEvent(PIECES_DISCONNECTED, {
          detail: {
            pieceId: piece.id,
            neighbors,
            fromGroupId: currentGroup.id,
            newGroupId: newGroup.id,
            fragmentGroupIds,
          },
        }),
      );

      // Dispatch group change event
      document.dispatchEvent(
        new CustomEvent(GROUPS_CHANGED, {
          detail: {
            type: "detached",
            pieceId: piece.id,
            fromGroupId: currentGroup.id,
            newGroupId: newGroup.id,
            fragmentGroupIds,
            changedBorder,
          },
        }),
      );
      return newGroup;
    } catch (error) {
      console.error("[GroupManager] Error during piece detachment:", error);
      return null;
    }
  }

  /**
   * Validate connectivity of a set of pieces
   * @param {Piece[]} pieces - Array of pieces to validate connectivity for
   * @returns {boolean} True if all pieces are connected, false otherwise
   */
  validateConnectivity(pieces) {
    if (!pieces || pieces.length <= 1) return true;

    const tempGroup = new Group("temp", pieces);
    return tempGroup.isConnected();
  }
}

// Create singleton instance
export const groupManager = new GroupManager();

// Export for direct integration with existing code
export { GroupManager };

// Make groupManager available globally for debugging
if (typeof window !== "undefined") {
  window.groupManager = groupManager;
}
