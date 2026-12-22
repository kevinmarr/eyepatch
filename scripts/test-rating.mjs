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

// Both eligible at once. Review wins, with three successful edits in between.
const folder = { custom: false, missing: false };
const first = r.nextCard({}, s0, t0, 5, folder);
assert.equal(first.kind, "review");
const snoozed = r.asked(s0, t0);
let schedule = first.schedule;
for (let i = 0; i < 3; i++) {
  const next = r.nextCard(schedule, snoozed, t0, 5, folder);
  assert.equal(next.kind, undefined);
  schedule = next.schedule;
}
for (const unavailable of [null, {}, { ...folder, custom: true }, { ...folder, missing: true }]) {
  assert.deepEqual(r.nextCard(schedule, snoozed, t0, 5, unavailable), {});
}
assert.deepEqual(r.nextCard(schedule, snoozed, t0, 4, folder), {});
const backup = r.nextCard(schedule, snoozed, t0, 5, folder);
assert.equal(backup.kind, "backup");
schedule = backup.schedule;
for (let i = 0; i < 3; i++) {
  const next = r.nextCard(schedule, snoozed, t0 + 31 * DAY, 5, folder);
  assert.equal(next.kind, undefined);
  schedule = next.schedule;
}
assert.deepEqual(r.nextCard(schedule, r.rated(s0), t0, 5, folder), {});
assert.equal(r.nextCard(schedule, snoozed, t0 + 31 * DAY, 5, folder).kind, "review");

console.log("rating: ok");
