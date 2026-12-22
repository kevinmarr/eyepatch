// When to ask for a Chrome Web Store rating. Once there are a few mods turned
// on and working, a card under a turn that went well asks; "Not now" asks
// again at a good turn 30+ days later, and that's the last time. Rating (from
// the card or the toolbar button's menu) ends it.

export const RATE_URL = "https://chromewebstore.google.com/detail/eyepatch/ilbbppjdddgjalodmdcmgdigaakgblpe/reviews";
export const FEEDBACK_URL = "https://eyepatch.dev/feedback";

const KEY = "rating";
const MIN_MODS = 3; // turned on and working; more than the welcome page's example alone
const SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ASKS = 2;

/** { asks, lastAskAt, done } */
export const fresh = () => ({ asks: 0, lastAskAt: 0, done: false });

export async function load() {
  const { [KEY]: r } = await chrome.storage.sync.get(KEY).catch(() => ({}));
  const { asks, lastAskAt, done } = { ...fresh(), ...r };
  return { asks, lastAskAt, done };
}
export const save = (r) => chrome.storage.sync.set({ [KEY]: r }).catch(() => {});

/** Mods that are turned on and run without an error. */
export const workingMods = (mods, modErrors) => mods.filter((m) => m.enabled && !m.error && !modErrors[m.id]).length;

/** Called after a good turn, with the number of working mods. */
export function shouldAsk(r, now, working) {
  if (r.done || r.asks >= MAX_ASKS || working < MIN_MODS) return false;
  return r.asks === 0 || now - r.lastAskAt >= SNOOZE_MS;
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

// Review history syncs as before. Folder choice and the gap between cards
// belong to this profile. Count a backup tip as seen even if left unanswered.
export const BACKUP_URL = "https://eyepatch.dev/docs/backup-and-sync";
export const defaultFolder = (folder) => folder?.custom === false && folder.missing === false;

export function nextCard(schedule, review, now, working, folder) {
  if (schedule.remaining > 0) return { schedule: { ...schedule, remaining: schedule.remaining - 1 } };
  if (shouldAsk(review, now, working)) return { kind: "review", schedule: { ...schedule, remaining: 3 } };
  if (!schedule.backupShown && working >= 5 && defaultFolder(folder)) {
    return { kind: "backup", schedule: { backupShown: true, remaining: 3 } };
  }
  return {};
}
