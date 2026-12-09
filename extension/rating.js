// When to ask for a Chrome Web Store rating. After a few good mods on more
// than one day, a card under a turn that went well asks once; "Not now" asks
// again at a good turn 30+ days later, and that's the last time. Rating (from
// the card or the toolbar button's menu) ends it.

export const RATE_URL = "https://chromewebstore.google.com/detail/eyepatch/ilbbppjdddgjalodmdcmgdigaakgblpe/reviews";
export const FEEDBACK_URL = "https://eyepatch.dev/feedback";

const KEY = "rating";
const FIRST_ASK_MODS = 3; // good mods before the first ask, besides the first (usually the welcome page's example)
const SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ASKS = 2;

/** { mods, days: up to 2 distinct days with a good mod, asks, lastAskAt, done } */
export const fresh = () => ({ mods: 0, days: [], asks: 0, lastAskAt: 0, done: false });

export async function load() {
  const { [KEY]: r } = await chrome.storage.sync.get(KEY).catch(() => ({}));
  return { ...fresh(), ...r };
}
export const save = (r) => chrome.storage.sync.set({ [KEY]: r }).catch(() => {});

const dayOf = (now) => new Date(now).toDateString();

/** A turn ended with a mod the agent made or changed applying cleanly. */
export function countGoodMod(r, now) {
  const day = dayOf(now);
  return { ...r, mods: r.mods + 1, days: r.days.includes(day) ? r.days : [...r.days, day].slice(-2) };
}

export function shouldAsk(r, now) {
  if (r.done || r.asks >= MAX_ASKS) return false;
  if (r.asks === 0) return r.mods > FIRST_ASK_MODS && r.days.length >= 2;
  return now - r.lastAskAt >= SNOOZE_MS;
}

export const asked = (r, now) => ({ ...r, asks: r.asks + 1, lastAskAt: now });
export const rated = (r) => ({ ...r, done: true });

/**
 * How a finished turn went. "good": it ended normally, the agent made or
 * changed a mod, and every mod it touched that still exists applies without
 * an error. Mistakes the agent fixed along the way don't count; only the end
 * state does. "failed": it ended with an error, or left a mod broken.
 * "neutral": the user stopped it, or it was a turn without mods.
 */
export function judgeTurn({ stopReason, changed, mods, modErrors }) {
  if (stopReason === "cancelled") return "neutral";
  if (stopReason !== "end_turn") return "failed";
  const ids = new Set(mods.map((m) => m.id));
  const touched = [...changed].filter((id) => ids.has(id));
  if (touched.some((id) => modErrors[id] || mods.find((m) => m.id === id)?.error)) return "failed";
  return touched.length ? "good" : "neutral";
}
