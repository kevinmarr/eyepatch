import { covers, EVERY_SITE, restrict, siteNames, sitesConnected, siteOf, sitesRunOn, sitesWanted } from "./sites.js";

// Asking before a chat reaches another site (see sites.js for what a site is).
//
// - A chat may use the sites the user sent it a message from, and any they
//   allow, until it ends. Browser tools check the page they're about to act
//   on, however the tab got there.
// - A mod may run on and fetch from the sites it was allowed, for good: those
//   of the chat that wrote it, and any the user allows. Until then it runs on
//   the rest. Mods the user installs or edits themselves aren't asked about.
//
// The answers are kept here and in the extension's storage, not in the mods
// folder, which agents can write to.

const STORE = "modSites"; // mod id -> { allowed: [site], denied: [site] }
const JUST_ENDED_MS = 5000; // an edit can reach us a moment after its turn

/**
 * `post(tabId, event)` shows a chat event; `waiting(tabId)` says its browser
 * calls are waiting for the user; `agentName(tabId)`; `resync(modIds, tabId,
 * sites)` applies mods again once they're allowed more.
 */
export function createSiteAccess({ post, waiting, agentName, resync }) {
  const chatSites = new Map(); // tab id -> Set of sites
  const refused = new Map(); // tab id -> Set of sites denied since the user's last message
  const cards = new Map(); // request id -> { tabId, sites, modId, event, done, promise }
  const notes = new Map(); // tab id -> what to tell the agent with its next result
  const ended = new Map(); // tab id -> when its last turn ended
  const busy = new Set(); // tab ids

  let records = null; // STORE, or null before the first mods of a new or updated install
  const loaded = chrome.storage.local.get(STORE).then((s) => (records = s[STORE] ?? null));
  const save = () => chrome.storage.local.set({ [STORE]: records });

  const sitesOfChat = (tabId) => chatSites.get(tabId) ?? new Set();

  function allowChat(tabId, sites) {
    if (!chatSites.has(tabId)) chatSites.set(tabId, new Set());
    for (const s of sites) chatSites.get(tabId).add(s);
    // Other requests this answers too.
    for (const card of [...cards.values()]) if (card.tabId === tabId && card.sites.every((s) => covers(chatSites.get(tabId), s))) settle(card, true);
  }

  // ---------- requests ----------

  function ask(tabId, { sites, modId = null, title, detail }) {
    const id = `site:${crypto.randomUUID()}`;
    const card = { id, tabId, sites, modId };
    card.promise = new Promise((resolve) => (card.done = resolve));
    card.event = {
      type: "permission_request",
      id,
      at: Date.now(),
      toolCall: { title, kind: "site", detail },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    };
    cards.set(id, card);
    post(tabId, card.event);
    return card;
  }

  /** `allowed`: true, false, or null when it no longer matters. */
  function settle(card, allowed) {
    if (!cards.delete(card.id)) return;
    const option = allowed == null ? null : card.event.options[allowed ? 0 : 1];
    post(card.tabId, { type: "permission_resolved", id: card.id, option });
    if (allowed) allowChat(card.tabId, card.sites);
    card.done(allowed);
  }

  // ---------- chats ----------

  /** The site of the page a tool is about to use, once the chat may use it. */
  async function check(tabId, url) {
    const site = siteOf(url);
    if (!site || covers(sitesOfChat(tabId), site)) return;
    const name = siteNames([site]);
    const no = `The user didn't let this chat use ${name}. Don't try to reach it another way. Go on without it, or explain why it's needed.`;
    if (refused.get(tabId)?.has(site)) throw new Error(no);
    let card = [...cards.values()].find((c) => c.tabId === tabId && covers(c.sites, site));
    card ??= ask(tabId, { sites: [site], title: `Let ${agentName(tabId)} use ${name}?`, detail: "It can read and change pages there, including while you're signed in." });
    waiting(tabId);
    const allowed = await card.promise;
    await card.applied;
    if (allowed) return;
    if (allowed === false && !card.modId) {
      if (!refused.has(tabId)) refused.set(tabId, new Set());
      refused.get(tabId).add(site);
    }
    throw new Error(allowed === false ? no : "The request was cancelled.");
  }

  /** Before a browser call: wait for the user's answer about mods this chat just saved. */
  async function modsAnswered(tabId) {
    const open = [...cards.values()].filter((c) => c.tabId === tabId && c.modId);
    if (!open.length) return;
    waiting(tabId);
    await Promise.all(open.map((c) => c.applied));
  }

  // ---------- mods ----------

  /** The chats whose agent made a change; none if the user did. */
  function authors(id, { changed, byUser, reloadTabs }) {
    if (byUser.includes(id)) return [];
    if (reloadTabs?.length && changed.includes(id)) return reloadTabs;
    // An agent can also write files in ways that aren't reported as edits.
    return [...new Set([...busy, ...[...ended].filter(([, at]) => Date.now() - at < JUST_ENDED_MS).map(([t]) => t)])];
  }

  /** The mods as they may run, asking about the sites agents just gave them. */
  async function gate(mods, { changed = [], byUser = [], reloadTabs = null }) {
    await loaded;
    const first = records == null; // mods from before Eyepatch asked keep working
    records ??= {};
    // (No mods at all can mean a folder that's missing for now.)
    if (mods.length) for (const id of Object.keys(records)) if (!mods.some((m) => m.id === id)) delete records[id];
    const out = mods.map((mod) => {
      const parts = { run: sitesRunOn(mod), connect: sitesConnected(mod) };
      const all = [...new Set([...parts.run, ...parts.connect])];
      const r = (records[mod.id] ??= { allowed: [], denied: [] });
      const by = first ? [] : authors(mod.id, { changed, byUser, reloadTabs });
      const isNew = (s) => !covers(r.allowed, s);
      if (first || byUser.includes(mod.id)) {
        r.allowed.push(...sitesWanted(mod).filter(isNew));
        r.denied = [];
      } else if (!by.length) {
        // The user's own edit, but not an answer to what they were asked about.
        const asked = [...cards.values()].filter((c) => c.modId === mod.id).flatMap((c) => c.sites);
        if (!r.denied.length && !asked.length) r.allowed.push(...sitesWanted(mod).filter(isNew));
        else r.allowed.push(...all.filter((s) => isNew(s) && !r.denied.includes(s) && !asked.includes(s)));
      } else {
        // Asking for more than single sites ("*"), it gets those of the chat meanwhile.
        const chat = [...sitesOfChat(by[0])].filter((s) => by.every((t) => covers(sitesOfChat(t), s)));
        r.allowed.push(...[...new Set([...all, ...chat])].filter((s) => isNew(s) && covers(chat, s) && (all.includes(s) || covers(all, s))));
      }
      r.denied = r.denied.filter((s) => all.includes(s) && isNew(s));
      const need = mod.error ? [] : all.filter((s) => isNew(s) && !r.denied.includes(s));
      const open = [...cards.values()].find((c) => c.modId === mod.id);
      if (open && String(open.sites) !== String(need)) settle(open, null);
      if (need.length && by.length && cards.get(open?.id) == null) askForMod(by[0], mod, need, parts);
      return restrict(mod, r.allowed);
    });
    await save();
    return out;
  }

  function askForMod(tabId, mod, sites, { run, connect }) {
    // (The name is the agent's text: kept short, on one line and without markup.)
    const name = mod.name.replace(/[\s`*_[\]<>“”"\\]+/g, " ").trim().slice(0, 40);
    const names = siteNames(sites);
    const runs = sites.some((s) => run.includes(s));
    const fetches = sites.some((s) => !run.includes(s) && connect.includes(s));
    const every = sites.includes(EVERY_SITE);
    const card = ask(tabId, {
      sites,
      modId: mod.id,
      title: `Let “${name}” ${runs && fetches ? "use" : runs ? "run on" : "get data from"} ${names}?`,
      detail: runs ? `It can read and change ${every ? "every page you open" : "pages there"}, including while you're signed in.` : `Its requests can include your sign-in there.`,
    });
    card.applied = card.promise.then(async (allowed) => {
      if (allowed == null) return;
      if (!allowed) notes.set(tabId, `The user didn't let ${mod.id} use ${names}. It runs without ${every ? "the other sites" : names}. Don't work around it; they can allow it later in Settings.`);
      await answerMod(mod.id, sites, allowed, tabId);
    });
  }

  async function answerMod(id, sites, allowed, tabId = null) {
    await loaded;
    const r = records?.[id];
    if (!r) return;
    r.denied = r.denied.filter((s) => !sites.includes(s));
    (allowed ? r.allowed : r.denied).push(...sites.filter((s) => !(allowed ? r.allowed : r.denied).includes(s)));
    await save();
    await resync([id], tabId, sites);
  }

  return {
    check,
    modsAnswered,
    gate,

    /** The user sent a message from this page. */
    messageFrom(tabId, url) {
      refused.delete(tabId);
      const site = siteOf(url);
      if (site) allowChat(tabId, [site]);
    },
    /** The user approved an agent's own request to open this URL. */
    opened(tabId, url) {
      const site = siteOf(url);
      if (site) allowChat(tabId, [site]);
    },
    mayUse: (tabId, url) => !siteOf(url) || covers(sitesOfChat(tabId), siteOf(url)),
    answer(id, optionId) {
      const card = cards.get(id);
      if (card) settle(card, optionId === "allow");
    },
    /** Settings' "Allow on …". */
    allowMod(id, sites) {
      const card = [...cards.values()].find((c) => c.modId === id);
      if (card && sites.every((s) => covers(card.sites, s)) && card.sites.length === sites.length) return settle(card, true);
      return answerMod(id, sites, true);
    },
    pending: (tabId) => [...cards.values()].filter((c) => c.tabId === tabId).map((c) => c.event),
    takeNote(tabId) {
      const note = notes.get(tabId);
      notes.delete(tabId);
      return note;
    },
    setBusy(tabId, on) {
      if (on) return void busy.add(tabId);
      if (!busy.delete(tabId)) return;
      ended.set(tabId, Date.now());
      // Nothing waits for these anymore. (A mod's stays: the mod does.)
      for (const c of [...cards.values()]) if (c.tabId === tabId && !c.modId) settle(c, null);
    },
    /** The chat ended (another starts in its place, or its tab closed). */
    forget(tabId) {
      for (const c of [...cards.values()]) if (c.tabId === tabId) settle(c, null);
      for (const m of [chatSites, refused, notes, ended]) m.delete(tabId);
      busy.delete(tabId);
    },
  };
}
