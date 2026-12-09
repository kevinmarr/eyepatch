// When Eyepatch asks for a rating (extension/rating.js).
import assert from "node:assert/strict";
import * as r from "../extension/rating.js";

const DAY = 24 * 60 * 60 * 1000;
const t0 = Date.UTC(2026, 0, 5, 12);
const mods = (ids, extra = {}) => ids.map((id) => ({ id, ...extra }));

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

// First ask: more than 3 good mods (the first is the welcome page's), on 2+ days.
let s = r.fresh();
for (let i = 0; i < 4; i++) s = r.countGoodMod(s, t0 + i * 1000);
assert.equal(s.mods, 4);
assert.equal(r.shouldAsk(s, t0), false, "all on one day");
s = r.countGoodMod(r.fresh(), t0);
for (let i = 0; i < 2; i++) s = r.countGoodMod(s, t0 + DAY);
assert.equal(r.shouldAsk(s, t0 + DAY), false, "3 mods, one of them the welcome page's");
s = r.countGoodMod(s, t0 + DAY);
assert.equal(r.shouldAsk(s, t0 + DAY), true);

// Not now: again at a good turn 30 days later, and that's the last time.
s = r.asked(s, t0 + DAY);
assert.equal(r.shouldAsk(s, t0 + 20 * DAY), false);
assert.equal(r.shouldAsk(s, t0 + 31 * DAY), true);
s = r.asked(s, t0 + 31 * DAY);
assert.equal(r.shouldAsk(s, t0 + 400 * DAY), false);

// Rating ends it.
assert.equal(r.shouldAsk(r.rated({ ...r.fresh(), mods: 10, days: ["a", "b"] }), t0), false);

console.log("rating: ok");
