# Multiplayer Mode Architecture

This document explains how online multiplayer is structured in the puzzle project, from URL entry to real-time synchronization.

## 1. High-Level Design

The multiplayer implementation uses a client-server architecture. The
reusable multiplayer core lives in the separate `multiplay` project
(repository `eugen-eugen/multiplay`; game-agnostic client transport module
and Cloudflare Worker + Durable Object server); this repository keeps only
thin puzzle adapters on top of it:

- Client: browser app in `client/`, with `client/js/comm/network-manager.js`
  as the puzzle adapter on the `multiplay` client module
- Server: thin `server/` Cloudflare Worker + Durable Object built from
  `multiplay/server` with a puzzle-specific session store
- Transport: WebSocket for real-time updates, HTTP for room lifecycle
- Session model: authoritative room session state persisted in Durable Object storage

Core idea:

- The host creates a room and uploads puzzle configuration and full puzzle state.
- Joiners connect to the room and receive an `init_state` snapshot.
- During gameplay, clients send incremental piece movements.
- The server broadcasts updates to all other connected clients.

## 2. Main Components

### Client components

- `client/js/comm/online-game.js`
  - Orchestrates online mode startup for host and join flows.
  - Handles deferred initial sync (`pendingInitialSync`) until puzzle generation completes.

- `client/js/comm/network-manager.js`
  - Puzzle adapter on the `multiplay` client module (`createRoomClient`).
  - Delegates the WebSocket transport, room lifecycle, and wire protocol to
    `multiplay`; keeps all puzzle glue: applying remote state updates,
    drag-lock handling, group membership rendering, and the DOM events
    (`online:*`) consumed by the UI.
  - Integrates with drag/connect/disconnect events.
  - Sends the client's `clientId` on room create (POST body) and join
    (WebSocket query param), and passes it to `GET /api/rooms` so the
    gallery lists only this client's rooms.

- `multiplay/client/src/client-identity.js` in the `multiplay` project
  (moved out of `client/js/comm/`)
  - Generates a stable `clientId` exactly once and persists it in `localStorage`, scoped to the app origin (the games URL).
  - Falls back to a session-only id when `localStorage` is unavailable.
  - The puzzle adapter calls it with the storage key prefix
    `puzzle.clientId.v1.` to keep the existing stored id.

- `client/js/app.js`
  - Bootstraps URL parsing and startup flow.
  - Runs `initOnlineMode(...)` based on `state.onlineMode`.
  - Reconstructs puzzle pieces from server snapshot for joiners.

- `client/js/utils/url-util.js`
  - Parses `?online=new` (host) and `?online=<roomId>` (join).

### Server components

- `server/src/worker.js`
  - Thin adapter: builds the worker via `createMultiplayWorker(puzzleSessionStore)`
    from `multiplay/server` and re-exports its `GameRoom` class and `fetch` handler.
  - HTTP API for room create/list/join routes, CORS handling, and the
    Durable Object class `GameRoom` with WebSocket handling and persisted
    room session state all live in `multiplay/server`.

- `server/src/shared/puzzle-session.js`
  - Room state helpers:
  - `createPuzzleSession`, `applyMove`, `applyFullState`, `applyConfig`, `createInitState`.
  - `puzzleSessionStore`: maps the generic `multiplay` session protocol onto
    the puzzle session shape above (move/full-state payloads nested under
    their keys, room metadata, init-state context).

- `server/wrangler.toml`
  - Durable Object binding `GAME_ROOM` (class `GameRoom`).
  - KV namespace `ROOM_REGISTRY` for recent room metadata and per-client room membership.

## 3. Runtime Modes

Multiplayer starts from URL params:

- Host mode: `?online=new`
  - `state.onlineMode = "host"`
  - A room is created via `POST /api/rooms`.

- Join mode: `?online=<roomId>`
  - `state.onlineMode = "join"`
  - Client connects directly to room WebSocket endpoint.

## 4. Room Lifecycle

### 4.1 Room creation

1. Host calls `startOnlineGame(config)`.
2. Client sends `POST /api/rooms` with image/puzzle config plus its `clientId`.
3. Worker creates a room ID and initializes the Durable Object session.
4. Worker optionally stores room metadata in KV (`ROOM_REGISTRY`) for recent rooms listing.
5. Worker records the room in the host's per-client room list (role `created`).
6. Host receives room ID and opens room WebSocket (with `?clientId=`).

### 4.2 Room join

1. Joiner opens WebSocket to `/api/rooms/<roomId>?clientId=<clientId>`.
2. Worker forwards the upgrade to the Durable Object, then records the room in the joiner's per-client room list (role `joined`) using `ctx.waitUntil()`. This keeps the KV update alive after the response without delaying the handshake; failures are logged.
3. Durable Object accepts socket and returns `init_state`, including a randomly assigned player name.
4. Joiner loads the image from `init_state.config.imageUrl`.
5. Joiner reconstructs full puzzle pieces from `init_state.pieces` when available.
6. Joiner applies latest positions from `init_state.piecePositions`.

### 4.3 Room expiration

- On room initialization, Durable Object sets an alarm for 1 hour.
- On alarm, connected sockets are closed and storage is cleared.

## 5. Data Model

Per-room server session structure (`createPuzzleSession`):

- `config`
  - `imageUrl`, `pieceCount`, `noRotate`, `removeColor`, `license`
- `pieces`
  - Map keyed by piece ID containing current movement state:
  - `x`, `y`, `rotation`, `groupId`, `zIndex`
- `fullState`
  - Full serialized piece array sent by host (includes geometry needed for deterministic reconstruction by joiners)

Why both `pieces` and `fullState` exist:

- `fullState` is needed so joiners can rebuild exact piece geometry.
- `pieces` tracks latest incremental movement state over time.

Room registry (KV `ROOM_REGISTRY`):

- `recent_rooms`
  - Global list of the most recent rooms (max 5, TTL 1h).
  - Entry: `{ roomId, imageUrl, pieceCount, createdAt }`.
- `client_rooms.<clientId>`
  - Per-client list of rooms that client has been in (max 10, TTL 1h).
  - Entry: `{ roomId, role, imageUrl, pieceCount, createdAt, lastSeenAt }`.
  - `role` is `created` or `joined` (first recorded role wins).
  - Maintained via read-modify-write on room create and WebSocket join; a rare concurrent race may drop one entry, which is acceptable for this casual app.
  - The gallery's "online games" filter lists this per-client list, so each client only sees rooms it created or joined that are still alive.

## 6. Wire Protocol

All WebSocket messages use JSON envelopes:

- Client to server: `{ type, data }`
- Server to client: `{ type, payload }`

Message types:

- `init_state` (server -> client)
  - Initial snapshot on connect. Includes the server-assigned `playerName`
    (random astronomical name) for the connecting player.

- `move` (client -> server)
  - Incremental movement updates for one piece or a whole group.

- `state_update` (server -> other clients)
  - Broadcast of incoming `move` data.

- `drag_lock` / `drag_unlock` (client -> server -> other clients)
  - Transient lock token and piece IDs for the moving piece or group. These
    messages are broadcast only and are never stored in the room snapshot.

- `full_state` (client -> server)
  - Host sends complete serialized puzzle state after puzzle generation/scatter.

- `config` (client -> server)
  - Config update payload.

- `config_update` (server -> clients)
  - Broadcast of latest room config.

- `player_count` (server -> clients)
  - Broadcast when users join/leave.

## 7. Synchronization Strategy

### 7.1 Initial synchronization

Host sends:

- `sendFullState()` once puzzle is ready.
- `sendConfig(...)` with current puzzle settings.

Joiners consume `init_state` and either:

- Reconstruct from `init_state.pieces` + apply `piecePositions`, or
- Fall back to local puzzle generation if no full state is available yet.

### 7.2 Incremental synchronization

Client emits movement updates on game events:

- `DRAG_END`: send moved piece/group position and orientation.
- `PIECES_CONNECTED`: send whole merged group state.
- `PIECES_DISCONNECTED`: send detached piece state.

### 7.3 Conflict handling

Dragging broadcasts a lock for every piece in the moving group. Other clients
ignore interaction with the locked piece or group, including rotation and
connections. A release removes the lock; otherwise each client expires it
after five seconds. Further movement renews the lock, and group membership
changes replace it. A newly joining player receives the remaining lifetime of
active locks from existing players. These advisory locks do not provide
server-side arbitration of simultaneous drags.

To avoid local drag jitter caused by remote updates, client keeps:

- `locallyDraggedPieces` set

During `state_update`, updates for pieces currently dragged locally are ignored.

Behavioral rule:

- Local interaction has temporary priority while dragging.
- Once drag ends, the piece is unmarked and future remote updates are accepted.

### 7.4 Group consistency

Remote updates may include `groupId` transitions.

Client-side logic in `network-manager.js`:

- Tracks pieces leaving old groups.
- Tracks pieces joining new groups.
- Rebuilds or updates group structures.
- Re-renders group visuals and positions after membership changes.

This keeps visual and logical grouping aligned across players.

Group ID rules (a `groupId` must mean the same group on every client):

- Joiners keep the group IDs received from the server; `GroupManager.initialize()` does not renumber IDs that pieces already carry.
- Each client creates new groups (for example on detach) from a local counter, so on going online `network-manager.js` sets a random per-client ID namespace. Generated IDs then look like `g<number>-<namespace>` and cannot match a group created by another player.

## 8. HTTP API Surface

Implemented in `multiplay/server` and wired up by `server/src/worker.js`:

- `GET /health`
  - Health endpoint.

- `GET /api/rooms`
  - Room list from KV registry.
  - With `?clientId=<clientId>`: returns only the rooms that client has been in (created or joined), from its per-client list.
  - Without `clientId`: returns the global recent-rooms list (legacy behavior).

- `POST /api/rooms`
  - Create room + initialize session with provided config.
  - Body may include `clientId`; the room is recorded in that client's per-client room list.

- `GET /api/rooms/new`
  - Convenience room creation endpoint.

- `GET /api/rooms/<roomId>`
  - Room metadata when used as normal HTTP.

- `GET /api/rooms/<roomId>` with `Upgrade: websocket`
  - Real-time room channel.
  - `?clientId=<clientId>` records the join in that client's per-client room list.

## 9. End-to-End Flow (Sequence)

```mermaid
sequenceDiagram
  participant H as Host Client
  participant W as Worker API
  participant R as Durable Object Room
  participant J as Joiner Client

  H->>W: POST /api/rooms (config + clientId)
  W->>R: /init/<roomId>
  R-->>W: room initialized
  W-->>H: { roomId }

  H->>R: WebSocket connect (?clientId)
  R-->>H: init_state

  H->>R: full_state (serialized pieces)
  H->>R: config

  J->>R: WebSocket connect (/api/rooms/<roomId>?clientId)
  R-->>J: init_state (config + fullState + piecePositions)

  H->>R: move
  R-->>J: state_update

  J->>R: move
  R-->>H: state_update

  R-->>H: player_count
  R-->>J: player_count
```

## 10. Design Tradeoffs

Current strengths:

- Simple protocol and straightforward client integration.
- Deterministic join flow because host can share full piece geometry.
- Durable Object persistence survives transient disconnects inside room lifetime.

Current limitations:

- No server-side conflict arbitration beyond last write distribution.
- No optimistic versioning or vector clocks for concurrent edits.
- Room expiration is fixed to 1 hour.
- No authentication layer on room access.

## 11. Related Files

- `client/js/comm/online-game.js`
- `client/js/comm/network-manager.js`
- `client/js/app.js`
- `client/js/utils/url-util.js`
- `server/src/worker.js`
- `server/src/shared/puzzle-session.js`
- `server/wrangler.toml`
- `multiplay/client/src/` in the `multiplay` project (client transport module)
- `multiplay/server/src/` in the `multiplay` project (Worker + Durable Object server)
