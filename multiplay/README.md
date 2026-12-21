# multiplay

Game-agnostic real-time multiplayer rooms for browser games. A similar game
should reuse it without change: it owns the room transport (HTTP room
lifecycle plus a WebSocket channel), the player roster, the drag lock, and the
room registry -- while the game itself only supplies its session state shape
and renders the messages it receives.

## Layout

- `client/src/` -- the ESM client module, exported as `"multiplay"`:
  - `room-client.js` -- `createRoomClient({ serverUrl, getClientId })`: room
    creation/joining, the WebSocket channel, message dispatch, and a pending
    send queue until the socket opens.
  - `client-identity.js` -- `getClientId({ storageKeyPrefix })`: a stable,
    per-origin, persisted client identity.
- `server/` -- the Cloudflare Worker + Durable Object server module:
  - `src/worker.js` -- `createMultiplayWorker(sessionStore)` and the default
    `GameRoom` Durable Object; the room router (create/join/registry), the
    WebSocket protocol, and the roster.
  - `src/shared/session.js` -- `createSessionStore(overrides)`: the session
    store contract (session creation, move/full-state/config application,
    init-state composition, room metadata).
  - `src/shared/player-names.js` -- unique per-room player names.
  - `wrangler.toml` -- deployment template (Worker + `GAME_ROOM` binding +
    `ROOM_REGISTRY` KV).

## Client usage

```js
import { createRoomClient } from "multiplay";

const room = createRoomClient({ serverUrl: "https://your-worker.example" });
const init = await room.createRoom({ pieceCount: 35 }); // or room.joinRoom(id)

room.on("move", (data) => render(data.pieces)); // game-specific payload
room.on("peer-joined", ({ players, joined }) => announce(joined));
room.on("peer-left", ({ players, left }) => announce(left));
room.on("player-count", ({ count }) => showPlayers(count));
room.on("drag-lock", (data) => freeze(data.pieceIds));
room.on("drag-unlock", (data) => unfreeze(data.lockId));
room.sendMove({ pieces: movedPieces }); // or sendFullState / sendConfig / send

room.disconnect();
```

Events: `move`, `peer-joined`, `peer-left`, `player-count`, `config-update`,
`drag-lock`, `drag-unlock`, `full-state`, `disconnected`.

## Server usage

A game supplies its session state shape through a session store:

```js
import { createMultiplayWorker, createSessionStore } from "multiplay/server";

const store = createSessionStore({
  createSession(options) {
    return { config: { ...options }, state: null };
  },
  applyMove(session, data) {
    session.state = data.pieces; // the game's move payload
  },
});

const worker = createMultiplayWorker(store);
export const GameRoom = worker.GameRoom;
export default { fetch: (request, env, ctx) => worker.fetch(request, env, ctx) };
```

Deploy with the provided `server/wrangler.toml` template (Durable Object
`GAME_ROOM`, KV namespace `ROOM_REGISTRY`).

## Tests

```sh
npm test   # node --test server/test client/test
```