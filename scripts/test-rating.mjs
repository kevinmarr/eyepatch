// When Eyepatch asks for a rating (extension/rating.js).
import assert from "node:assert/strict";
import * as r from "../extension/rating.js";

const DAY = 24 * 60 * 60 * 1000;
const t0 = Date.UTC(2026, 0, 5, 12);
const mods = (ids, extra = {}) => ids.map((id) => ({ id, enabled: true, ...extra }));

// judgeTurn
const judge = (o) => r.judgeTurn({ stopReason: "end_turn", changed: new Set(["a"]), mods: mods(["a"]), modErrors: {}, ...o });
assert.equal(judge({}), "good");
assert.equal(judge({ stopReason: "cancelled" }), "neutral");
assert.equal(judge({ stopReason: "error" }), "failed");
assert.equal(judge({ stopReason: "max_tokens" }), "failed");
assert.equal(judge({ changed: new Set() }), "neutral", "no mod changed");
assert.equal(judge({ mods: [] }), "neutral", "the only change was a delete");
assert.equal(judge({ modErrors: { a: "bad @match" } }), "failed");
assert.equal(judge({ mods: mods(["a"], { error: "parse error" }) }), "failed");

// workingMods: on and without an error
const list = [...mods(["a", "b"]), { id: "c", enabled: false }, ...mods(["d"], { error: "x" }), ...mods(["e"])];
assert.equal(r.workingMods(list, {}), 3);
assert.equal(r.workingMods(list, { e: "register failed" }), 2);

// First ask: 3 working mods, the same day is fine.
const s0 = r.fresh();
assert.equal(r.shouldAsk(s0, t0, 2), false);
assert.equal(r.shouldAsk(s0, t0, 3), true);

// Not now: again at a good turn 30 days later (still with 3 working mods), and that's the last time.
let s = r.asked(s0, t0);
assert.equal(r.shouldAsk(s, t0 + 20 * DAY, 17), false);
assert.equal(r.shouldAsk(s, t0 + 31 * DAY, 2), false);
assert.equal(r.shouldAsk(s, t0 + 31 * DAY, 3), true);
s = r.asked(s, t0 + 31 * DAY);
assert.equal(r.shouldAsk(s, t0 + 400 * DAY, 17), false);

// Rating ends it.
assert.equal(r.shouldAsk(r.rated(s0), t0, 17), false);

console.log("rating: ok");
