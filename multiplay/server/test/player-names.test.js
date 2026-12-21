import assert from "node:assert/strict";
import { test } from "node:test";
import { PLAYER_NAMES, randomPlayerName } from "../src/shared/player-names.js";

test("randomPlayerName returns a name from the list", () => {
  const name = randomPlayerName();
  assert.ok(PLAYER_NAMES.includes(name));
});

test("randomPlayerName never returns a taken name while free names remain", () => {
  // Take every name except the last one: the only free name must be returned.
  const taken = new Set(PLAYER_NAMES.slice(0, -1));
  for (let i = 0; i < 50; i++) {
    assert.equal(randomPlayerName(taken), PLAYER_NAMES.at(-1));
  }
});

test("randomPlayerName avoids the given taken names", () => {
  const taken = new Set(["Mercury", "Venus", "Earth"]);
  for (let i = 0; i < 100; i++) {
    const name = randomPlayerName(taken);
    assert.ok(!taken.has(name));
    assert.ok(PLAYER_NAMES.includes(name));
  }
});

test("randomPlayerName falls back to the full list when every name is taken", () => {
  const taken = new Set(PLAYER_NAMES);
  for (let i = 0; i < 50; i++) {
    const name = randomPlayerName(taken);
    assert.ok(PLAYER_NAMES.includes(name));
  }
});