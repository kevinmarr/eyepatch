import { GOOGLE_DOMAINS, PUBLIC_SUFFIXES } from "./public-suffixes.js";

// Which sites a chat's agent, and the mods it writes, may reach. A page can
// try to mislead the agent, and the agent acts with the user's logins, so it
// starts with the site the user wrote from and asks before any other
// (site-access.js does the asking).
//
// A site is a registrable domain ("reddit.com" for old.reddit.com; on shared
// hosting, "someone.github.io"), or a host that has none ("localhost",
// "127.0.0.1"). A mod's rules can also need "*" (every site), "*.github.io"
// (every site under a public suffix) or "file:" (local files).

export const EVERY_SITE = "*";
const FILES = "file:";

/** The public suffix a host ends with, by the Public Suffix List's algorithm. */
function suffixOf(host) {
  const labels = host.split(".");
  for (let i = 0; i < labels.length; i++) {
    const rest = labels.slice(i).join(".");
    if (PUBLIC_SUFFIXES.has(`!${rest}`)) return labels.slice(i + 1).join(".");
    if (PUBLIC_SUFFIXES.has(rest) || PUBLIC_SUFFIXES.has(["*", ...labels.slice(i + 1)].join("."))) return rest;
  }
  return labels.at(-1);
}
const isPublicSuffix = (host) => PUBLIC_SUFFIXES.has(host) || (PUBLIC_SUFFIXES.has(host.replace(/^[^.]+/, "*")) && !PUBLIC_SUFFIXES.has(`!${host}`));

// Domains of one service, which count as one site: mods for it often name them
// all, and asking about each would tell the user nothing. Only ones with the
// same owner; the first is the name shown.
const SAME_SITE = [
  ["x.com", "twitter.com"],
  ["youtube.com", "youtu.be", "youtube-nocookie.com"],
  ["google.com", ...GOOGLE_DOMAINS.filter((d) => d !== "google.com")],
  ["amazon.com", ..."ae ca cn co.jp co.uk co.za com.au com.be com.br com.mx com.tr de eg es fr ie in it nl pl sa se sg".split(" ").map((s) => `amazon.${s}`)],
  ["github.com", "raw.githubusercontent.com", "gist.githubusercontent.com"],
  ["notion.com", "notion.so"],
  ["chatgpt.com", "openai.com"],
  ["localhost", "127.0.0.1", "[::1]"],
];
const SITE_NAME = new Map(SAME_SITE.flatMap(([name, ...others]) => others.map((o) => [o, name])));
/** Every domain of a site. */
const domainsOf = (site) => SAME_SITE.find(([name]) => name === site) ?? [site];

const isAddress = (host) => host.startsWith("[") || /^[\d.]+$/.test(host);

/** A host's registrable domain, or the host if it has none. */
function domainOf(host) {
  host = host.toLowerCase().replace(/\.$/, "");
  if (isAddress(host)) return host;
  const suffix = suffixOf(host);
  return host === suffix ? host : `${host.slice(0, -suffix.length - 1).split(".").at(-1)}.${suffix}`;
}

/** The site a host is part of. */
export const siteOfHost = (host) => SITE_NAME.get(domainOf(host)) ?? domainOf(host);

/** A page's site; null for pages that aren't on one (chrome://, about:blank). */
export function siteOf(url) {
  let u;
  try {
    u = new URL(url);
    if (u.protocol === "blob:") u = new URL(u.pathname);
  } catch {
    return null;
  }
  if (u.protocol === "file:") return FILES;
  return ["http:", "https:"].includes(u.protocol) ? siteOfHost(u.hostname) : null;
}

/** Whether `sites` (a Set or array) include `site`. */
export function covers(sites, site) {
  const has = (s) => (sites instanceof Set ? sites.has(s) : sites.includes(s));
  if (has(EVERY_SITE) || has(site)) return true;
  // someone.github.io, by *.github.io or *.io.
  return site.split(".").some((_, i, labels) => i > 0 && has(`*.${labels.slice(i).join(".")}`));
}

/** Whether a page is on one of `sites`. */
export function isOn(sites, url) {
  const site = siteOf(url);
  // (google.co.uk is on google.com, and by its own name on *.uk.)
  return site != null && (covers(sites, site) || (site !== FILES && covers(sites, domainOf(new URL(url.replace(/^blob:/, "")).hostname))));
}

/** The site for a host as a rule writes it: exact, "*.example.com" or "*". */
function siteOfRuleHost(host) {
  host = host.toLowerCase().replace(/:\d+$/, "");
  const wild = host.startsWith("*.");
  if (wild) host = host.slice(2);
  if (!host || host.includes("*")) return EVERY_SITE;
  return wild && isPublicSuffix(host) ? `*.${host}` : siteOfHost(host);
}

const PATTERN = /^(\*|[a-z-]+):\/\/([^/]*)(\/.*)$/;

/** The sites one rule names. */
function sitesOfRule(rule) {
  switch (rule.type) {
    case "match": {
      const m = PATTERN.exec(rule.value);
      if (!m) return [EVERY_SITE];
      return [m[1] === "file" ? FILES : siteOfRuleHost(m[2])];
    }
    case "domain":
      return [siteOfRuleHost(`*.${rule.value}`)];
    case "url":
    case "prefix": {
      const m = /^([a-z-]+):\/\/([^/?#]*)([/?#])?/.exec(rule.value);
      if (!m) return [EVERY_SITE];
      if (m[1] === "file") return [FILES];
      // A prefix that ends in its host ("https://exam") matches other hosts too.
      return [rule.type === "prefix" && !m[3] ? EVERY_SITE : siteOfRuleHost(m[2])];
    }
    case "regex": {
      // Only a guess, for what to ask about: the mod is registered on the
      // allowed sites alone, whatever its regex matches.
      const src = rule.source.replace(/\\([./])/g, "$1");
      // The first host in each URL it has.
      return (src.includes("//") ? src.split("//").slice(1) : [src]).map((url) => {
        const host = /^localhost\b|[a-z0-9-]+(?:\.[a-z0-9-]+)+/i.exec(url)?.[0];
        return host ? siteOfHost(host) : EVERY_SITE;
      });
    }
  }
  return [EVERY_SITE];
}

const compact = (sites) => (sites.includes(EVERY_SITE) ? [EVERY_SITE] : [...new Set(sites)]);

/** The sites a mod's rules say it runs on. */
export function sitesRunOn(mod) {
  return compact((mod.filter?.any ?? (mod.matches ?? []).map((value) => ({ type: "match", value }))).flatMap(sitesOfRule));
}

/** The sites a mod runs on, for one the user trusts: a regex may match more than its guess. */
export const sitesTrusted = (mod) => (mod.filter?.any.some((r) => r.type === "regex") ? [EVERY_SITE] : sitesRunOn(mod));

/** `@connect` covers subdomains: "com" is every .com site. */
const siteOfConnect = (host) => siteOfRuleHost(host === "*" ? host : `*.${host.replace(/^\*\./, "")}`);

/** The sites a mod may fetch from with the user's logins (`@connect`). */
export function sitesConnected(mod) {
  if (!["xmlhttpRequest", "download", "cookie"].some((g) => mod.grants?.includes(g))) return [];
  return compact((mod.connects ?? []).filter((c) => c !== "self").map(siteOfConnect));
}

/**
 * Whether a style loads anything, which can tell a server what's on the page
 * (`input[value^="a"] { background: url(…) }`). Errs towards yes: comments
 * count, since finding where one ends takes a whole CSS parser.
 */
export function stylesLoad(mod) {
  return (mod.sections ?? []).some(({ css }) => {
    // Escapes can spell any of it: \75 rl(…).
    const text = css
      .replace(/\\(?:([0-9a-f]{1,6})\s?|([^\n]))/gi, (_, hex, c) => (hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : c))
      .replace(/@namespace\s+[\w-]*\s*(url\(\s*)?["']?http:\/\/www\.w3\.org\/[\w/.-]*["']?\s*\)?\s*;/gi, "");
    // url() of data, or of something in the page, loads nothing.
    return /@import|image-set\(|\bimage\(|\bsrc\(|\burl\((?!\s*["']?\s*(?:data:|#))/i.test(text);
  });
}

/** Match-pattern hosts for a site. */
const patternHost = (site) => (site.startsWith("*") || isAddress(site) || !site.includes(".") ? site : `*.${site}`);

/** A mod's match patterns, narrowed to the allowed sites. */
function narrow(patterns, allowed) {
  const out = new Set();
  for (const p of patterns) {
    const m = PATTERN.exec(p === "<all_urls>" ? "*://*/*" : p);
    if (!m) continue;
    const [, scheme, host, path] = m;
    const site = scheme === "file" ? FILES : siteOfRuleHost(host);
    if (covers(allowed, site)) out.add(p);
    else if (site.startsWith("*")) {
      for (const s of allowed.filter((s) => s !== FILES).flatMap(domainsOf)) if (site === EVERY_SITE || s.endsWith(site.slice(1))) out.add(`${scheme}://${patternHost(s)}${path}`);
    }
  }
  return [...out];
}

/**
 * The mod as it may run: only on the sites in `allowed.run`, and fetching only
 * from those in `allowed.connect`. `held` lists the sites it asks for that
 * aren't, and `onlySites` the ones it may run on (see modApplies).
 */
export function restrict(mod, allowed) {
  const run = sitesRunOn(mod).filter((s) => !covers(allowed.run, s));
  const connect = sitesConnected(mod).filter((s) => !covers(allowed.connect, s));
  const out = { ...mod };
  // Narrowed even when nothing's held: a regex can match more sites than its guess.
  if (!covers(allowed.run, EVERY_SITE)) {
    out.matches = narrow(mod.matches ?? [], allowed.run);
    out.onlySites = allowed.run;
  }
  if (connect.length) {
    out.connects = mod.connects.flatMap((c) => {
      if (c === "self") return [c];
      const site = siteOfConnect(c);
      if (covers(allowed.connect, site)) return [c];
      return site === EVERY_SITE ? allowed.connect.filter((s) => s !== FILES).flatMap(domainsOf).map((s) => s.replace(/^\*\./, "")) : [];
    });
  }
  if (run.length || connect.length) out.held = { run, connect };
  return out;
}

export const MOST_NAMED = 3;
/** "a.com", "a.com and b.com", "a.com, b.com and 3 more sites", "every .com site", "every site". */
export function siteNames(sites) {
  if (sites.includes(EVERY_SITE)) return "every site";
  const names = sites.map((s) => (s === FILES ? "local files" : s.startsWith("*.") ? `every ${s.slice(1)} site` : s));
  if (names.length > MOST_NAMED) return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more sites`;
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
}
