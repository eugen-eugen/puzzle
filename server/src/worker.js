// worker.js - puzzle Cloudflare Worker: the multiplay transport plus the
// puzzle session store. All room lifecycle, WebSocket handling, and KV room
// registry logic lives in the reusable "multiplay" package; this module only
// supplies the puzzle-specific session shape and wiring.

import { createMultiplayWorker } from "multiplay/server";
import { puzzleSessionStore } from "./shared/puzzle-session.js";

const worker = createMultiplayWorker(puzzleSessionStore);

export const GameRoom = worker.GameRoom;

export default {
  fetch: (request, env, ctx) => worker.fetch(request, env, ctx),
};