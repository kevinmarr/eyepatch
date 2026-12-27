import { covers, EVERY_SITE, MOST_NAMED, restrict, siteNames, sitesConnected, siteOf, sitesRunOn, sitesTrusted, stylesLoad } from "./sites.js";

// Asking before a chat reaches another site (see sites.js for what a site is).
//
// - A chat may use the sites the user sent it a message from, and any they
//   allow, until it ends. Browser tools check the page they're about to act
//   on, however the tab got there.
// - A mod may run on some sites and fetch from some, each allowed for good:
//   those of the chat that wrote it, and any the user allows. Until then it
//   goes without the rest.
// - A script that reaches beyond a chat's sites may only be changed by that
//   chat once the user allows it. Until then the version from before keeps
//   running: otherwise a page that misleads an agent could get into every
//   site one of the user's mods runs on.
// - Styles may run and be changed anywhere: they can't run code. Except ones
//   that load something, which can give away what's on a page.
//
// Mods the user installs or edits themselves aren't asked about. The answers
// are kept here and in the extension's storage, not in the mods folder, which
// agents can write to.

// mod id -> { run, connect: the sites it's allowed; held: { run, connect },
// those it asked for and isn't; denied: the ones of these the user said no to;
// code, heldCode: which code is allowed, and which waits (see codeOf) }
const STORE = "modSites";
const VERSION = "modVersion:"; // + mod id -> the script as last allowed, as JSON
const PARTS = ["run", "connect"];
const JUST_ENDED_MS = 5000; // an edit can reach us a moment after its turn

const none = () => ({ run: [], connect: [] });
const add = (map, key, value) => (map.has(key) ? map.get(key).add(value) : map.set(key, new Set([value])));

const PLAIN_STYLE = "style"; // the code of every style that loads nothing

/** Identifies what a mod does, wherever it runs. */
async function codeOf(mod) {
  const { kind, sections, js, requires, resources, grants, world, runAt, allFrames } = mod;
  if (kind === "css" && !stylesLoad(mod)) return PLAIN_STYLE;
  const bytes = new TextEncoder().encode(JSON.stringify([js ?? sections, requires, resources, [...(grants ?? [])].sort(), world, runAt, allFrames]));
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))));
}

/**
 * `post(tabId, event)` shows a chat event; `waiting(tabId)` says its browser
 * calls are waiting for the user; `agentName(tabId)`; `resync(modIds, tabId,
 * sites)` applies mods again once they're allowed more.
 */
export function createSiteAccess({ post, waiting, agentName, resync }) {
  const chatSites = new Map(); // tab id -> Set of sites
  const refused = new Map(); // tab id -> Set of sites denied since the user's last message
  const refusedMods = new Map(); // tab id -> Set of mods it may not change, until then too
  const editable = new Map(); // tab id -> Set of mods the user let it change or run
  const lastSite = new Map(); // tab id -> the site of the user's last message
  const allowedCode = new Map(); // mod id -> the change just allowed
  // Request id -> { tabId, sites: what allowing it lets the chat use, event,
  // done, promise } and for a mod's: modId, need: { code, run, connect }.
  const cards = new Map();
  const notes = new Map(); // tab id -> what to tell the agent with its next result
  const ended = new Map(); // tab id -> when its last turn ended
  const busy = new Set(); // tab ids

  let records = null; // STORE, or null before the first mods of a new or updated install
  const versions = new Map(); // mod id -> its VERSION
  const loaded = (async () => {
    records = (await chrome.storage.local.get(STORE))[STORE] ?? null;
    const kept = await chrome.storage.local.get(Object.keys(records ?? {}).map((id) => VERSION + id));
    for (const [key, json] of Object.entries(kept)) versions.set(key.slice(VERSION.length), json);
  })();
  const save = () => chrome.storage.local.set({ [STORE]: records });

  const sitesOfChat = (tabId) => chatSites.get(tabId) ?? new Set();

  function allowChat(tabId, sites) {
    for (const s of sites) add(chatSites, tabId, s);
    // Other requests this answers too.
    const now = sitesOfChat(tabId);
    for (const card of [...cards.values()])
      if (card.tabId === tabId && !card.need?.code && (card.need ? [...card.need.run, ...card.need.connect] : card.sites).every((s) => covers(now, s))) settle(card, true);
  }

  // ---------- requests ----------

  function ask(tabId, { sites, modId = null, need = null, title, detail }) {
    const id = `site:${crypto.randomUUID()}`;
    const card = { id, tabId, sites, modId, need };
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
    if (allowed === false && !card.modId) add(refused, tabId, site);
    throw new Error(allowed === false ? no : "The request was cancelled.");
  }

  /** Before a browser call: wait for the user's answer about mods this chat just saved. */
  async function modsAnswered(tabId) {
    for (let open; (open = [...cards.values()].filter((c) => c.tabId === tabId && c.modId)).length; ) {
      waiting(tabId);
      await Promise.all(open.map((c) => c.applied));
    }
  }

  // ---------- mods ----------

  /** The chats whose agent made a change; none if the user did. */
  function authors(id, { changed, byUser, reloadTabs }) {
    if (byUser.includes(id)) return [];
    if (reloadTabs?.length && changed.includes(id)) return reloadTabs;
    // An agent can also write files in ways that aren't reported as edits.
    return [...new Set([...busy, ...[...ended].filter(([, at]) => Date.now() - at < JUST_ENDED_MS).map(([t]) => t)])];
  }

  /** The mods as they may run, asking about what agents just changed. */
  async function gate(mods, { changed = [], byUser = [], reloadTabs = null }) {
    await loaded;
    const codes = new Map(await Promise.all(mods.map(async (m) => [m.id, await codeOf(m)])));
    const first = records == null; // mods from before Eyepatch asked keep working
    records ??= {};
    // (No mods at all can mean a folder that's missing for now.)
    if (mods.length)
      for (const id of Object.keys(records))
        if (!codes.has(id)) {
          delete records[id];
          versions.delete(id);
          chrome.storage.local.remove(VERSION + id);
        }
    const out = mods.map((mod) => {
      const r = (records[mod.id] ??= { run: [], connect: [], held: none(), denied: none(), code: null, heldCode: null });
      if (mod.error) return mod; // doesn't run
      const by = first ? [] : authors(mod.id, { changed, byUser, reloadTabs });
      const code = codes.get(mod.id);
      const trusted = first || byUser.includes(mod.id) || code === PLAIN_STYLE;
      const want = { run: sitesRunOn(mod), connect: sitesConnected(mod) };
      const isNew = (part) => (s) => !covers(r[part], s);
      const heldBefore = { ...r.held, code: r.heldCode };
      let codeOk = code === r.code || r.code == null || trusted;
      if (trusted) {
        r.denied = none();
        r.run.push(...sitesTrusted(mod).filter(isNew("run")));
        r.connect.push(...want.connect.filter(isNew("connect")));
      } else if (!by.length) {
        // The user's own edit, but not an answer to what they were asked about.
        for (const part of PARTS) r[part].push(...want[part].filter((s) => isNew(part)(s) && !r.held[part].includes(s)));
        codeOk ||= !r.heldCode || allowedCode.get(mod.id) === code;
      } else {
        const chat = [...sitesOfChat(by[0])].filter((s) => by.every((t) => covers(sitesOfChat(t), s)));
        const inChat = (s) => covers(chat, s);
        if (!codeOk) {
          if ([...r.run, ...r.connect].every(inChat)) codeOk = true;
          else if ([...want.run, ...want.connect].every(inChat)) {
            // Now only for this chat's sites. To reach the others again, it asks.
            for (const part of PARTS) r[part] = [...want[part]];
            codeOk = true;
          } else codeOk = by.every((t) => editable.get(t)?.has(mod.id)) || allowedCode.get(mod.id) === code;
        }
        // Asking for more than single sites ("*"), it gets those of the chat meanwhile.
        for (const part of PARTS) r[part].push(...[...new Set([...want[part], ...chat])].filter((s) => isNew(part)(s) && inChat(s) && covers(want[part], s)));
      }
      if (codeOk) {
        r.code = code;
        r.heldCode = null;
        keepVersion(mod);
      } else r.heldCode = code;
      for (const part of PARTS) {
        r.held[part] = want[part].filter(isNew(part));
        r.denied[part] = r.denied[part].filter((s) => r.held[part].includes(s));
      }

      const need = { code: !codeOk, run: r.held.run.filter((s) => !r.denied.run.includes(s)), connect: r.held.connect.filter((s) => !r.denied.connect.includes(s)) };
      const needs = need.code || need.run.length || need.connect.length;
      const open = [...cards.values()].find((c) => c.modId === mod.id);
      const running = codeOk ? mod : (versions.get(mod.id) && JSON.parse(versions.get(mod.id))) || null;
      if (!open || !needs || JSON.stringify(open.need) !== JSON.stringify(need)) {
        if (open) settle(open, null);
        // Once per change: not when another chat's changes bring the mods again.
        const isChange = (reloadTabs?.length && changed.includes(mod.id)) || (need.code && heldBefore.code !== code) || PARTS.some((p) => need[p].some((s) => !heldBefore[p].includes(s)));
        const tabId = open?.tabId ?? by[0];
        const saidNo = need.code && refusedMods.get(tabId)?.has(mod.id);
        if (needs && !saidNo && (open || (by.length && isChange))) askForMod(tabId, running ?? mod, need, r, mod.kind === "css");
      }
      if (codeOk) return restrict(mod, r);
      // The version the user allowed keeps running, on and off as they like.
      return { ...restrict(running ? { ...running, enabled: mod.enabled } : mod, running ? r : none()), heldChange: true };
    });
    allowedCode.clear();
    await save();
    return out;
  }

  /** Remembers a mod as it is now, to keep it running while a change to it waits. */
  function keepVersion(mod) {
    const json = JSON.stringify(mod);
    if (versions.get(mod.id) === json) return;
    versions.set(mod.id, json);
    chrome.storage.local.set({ [VERSION + mod.id]: json }).catch((e) => console.error("[eyepatch] keeping a mod's version:", e));
  }

  /** `mod`: as it runs now, so a change can't rename it in the question. `style`: one that loads something. */
  function askForMod(tabId, mod, need, r, style) {
    // (The name is the agent's text: kept short, on one line and without markup.)
    const name = `“${mod.name.replace(/[\s`*_[\]<>“”"\\]+/g, " ").trim().slice(0, 40)}”`;
    const { run, connect } = need;
    const reaches = (runs, run, gets, connect) =>
      !connect.length ? `${runs} ${siteNames(run)}` : !run.length ? `${gets} ${siteNames(connect)}` : String(run) === String(connect) ? `${runs} and ${gets} ${siteNames(run)}` : `${runs} ${siteNames(run)} and ${gets} ${siteNames(connect)}`;
    let title, detail;
    if (need.code) {
      const now = PARTS.map((p) => ({ run: sitesRunOn, connect: sitesConnected })[p](mod).filter((s) => covers(r[p], s)));
      title = `Let ${agentName(tabId)} change ${name}?`;
      detail = [
        now.some((s) => s.length) && `It ${reaches("runs on", now[0], "gets data from", now[1])}${lastSite.has(tabId) ? `, and you're chatting on ${siteNames([lastSite.get(tabId)])}` : ""}.`,
        style && "The change loads files from the web, which can reveal what's on those pages.",
        (run.length || connect.length) && `The change also lets it ${reaches("run on", run, "get data from", connect)}.`,
      ];
    } else {
      title = `Let ${name} ${reaches("run on", run, "get data from", connect)}?`;
      detail = [
        style && "It loads files from the web, which can reveal what's on your pages.",
        !style && run.length && `It can read and change ${run.includes(EVERY_SITE) ? "every page you open" : "pages there"}, including while you're signed in.`,
        connect.length && (connect.includes(EVERY_SITE) ? "It can read sites you're signed in to, even without opening them." : "Its requests can include your sign-in there."),
      ];
    }
    // The chat gets to use the sites too if the question named each: not "every
    // .com site", or "a.com, b.com and 998 more sites".
    const card = ask(tabId, { sites: run.length > MOST_NAMED ? [] : run.filter((s) => !s.startsWith("*")), modId: mod.id, need, title, detail: detail.filter(Boolean).join(" ") });
    card.applied = card.promise.then(async (allowed) => {
      if (allowed == null) return;
      if (allowed) add(editable, tabId, mod.id);
      else if (need.code) {
        add(refusedMods, tabId, mod.id);
        notes.set(tabId, `The user didn't let this chat change ${mod.id}, which other sites use too. Its earlier version keeps running. Undo your edit to the file, and don't work around this.`);
      } else notes.set(tabId, `The user didn't let ${mod.id} ${reaches("run on", run, "get data from", connect)}. It runs without that. Don't work around it; they can allow it later in Settings.`);
      await answerMod(mod.id, need, allowed, tabId);
    });
  }

  async function answerMod(id, need, allowed, tabId = null) {
    await loaded;
    const r = records?.[id];
    if (!r) return;
    for (const part of PARTS) {
      const sites = need[part] ?? [];
      r.denied[part] = r.denied[part].filter((s) => !sites.includes(s));
      // (Refusing a change says nothing about its sites.)
      if (allowed || !need.code) (allowed ? r : r.denied)[part].push(...sites.filter((s) => !(allowed ? r : r.denied)[part].includes(s)));
    }
    if (allowed && need.code) allowedCode.set(id, r.heldCode);
    await save();
    await resync([id], tabId, need.code ? null : [...(need.run ?? []), ...(need.connect ?? [])]);
  }

  return {
    check,
    modsAnswered,
    gate,

    /** The user sent a message from this page. */
    messageFrom(tabId, url) {
      refused.delete(tabId);
      refusedMods.delete(tabId);
      const site = siteOf(url);
      if (!site) return void lastSite.delete(tabId);
      lastSite.set(tabId, site);
      allowChat(tabId, [site]);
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
    /** Settings' "Allow on …", "Allow data from …" or "Allow change". */
    allowMod(id, part) {
      const need = part === "code" ? { code: true } : { [part]: records?.[id]?.held[part] ?? [] };
      return answerMod(id, need, true);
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
      for (const m of [chatSites, refused, refusedMods, editable, lastSite, notes, ended]) m.delete(tabId);
      busy.delete(tabId);
    },
  };
}
