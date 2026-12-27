// Which hosts a regex rule names, for asking the user about them (sites.js).
//
// It spells out the URLs a pattern matches, with ANY where it takes anything
// and SOME where it takes only some characters, and reads the hosts off those:
// "https://(www\.)?(a\.com|.*\.shop)/" names a.com and *.shop. A pattern can
// also match a named host in odd places ("a\.com" in a query). That isn't
// what it's for, and the mod only runs on the sites the user allowed.

const ANY = "\0";
const SOME = "\u0001";
const MOST = 400; // spellings, before giving up

/** The strings a regex source spells out. */
function spell(source) {
  let i = 0;
  const cross = (a, b) => {
    if (a.length * b.length > MOST) throw new Error("too hard");
    return a.flatMap((x) => b.map((y) => x + y));
  };
  const either = (a, b) => {
    const all = [...new Set([...a, ...b])];
    if (all.length > MOST) throw new Error("too hard");
    return all;
  };

  function alternatives() {
    let out = sequence();
    while (source[i] === "|") {
      i++;
      out = either(out, sequence());
    }
    return out;
  }
  function sequence() {
    let out = [""];
    while (i < source.length && source[i] !== "|" && source[i] !== ")") out = cross(out, quantified());
    return out;
  }
  function quantified() {
    const dot = source[i] === ".";
    const what = atom();
    const q = /^(?:[*+?]|\{(\d+)(?:,\d*)?\})\??/.exec(source.slice(i));
    if (!q) return dot ? ["."] : what; // a lone dot: one that should have been escaped
    i += q[0].length;
    if (q[0][0] === "?" || q[0] === "{1}") return q[0] === "{1}" ? what : either([""], what);
    if (what.length === 1 && (what[0] === ANY || what[0] === SOME)) return what;
    // Repeated: nothing (if it may be), once, or anything ending in it.
    const wild = what.map((w) => SOME + w);
    return either(q[0][0] === "+" || Number(q[1]) > 0 ? [] : [""], either(what, wild));
  }
  function atom() {
    const c = source[i++];
    if (c === "^") return [""];
    if (c === "$") return ["/"]; // nothing follows
    if (c === ".") return [ANY];
    if (c === "(") {
      const kind = /^\?(?:[:=!]|<[=!]|<[^>]*>)/.exec(source.slice(i))?.[0] ?? "";
      if (source[i] === "?" && !kind) throw new Error("too hard");
      i += kind.length;
      const inside = alternatives();
      if (source[i++] !== ")") throw new Error("too hard");
      return /[=!]$/.test(kind) ? [""] : inside; // (a lookaround only narrows it)
    }
    if (c === "[") {
      const end = /^\^?\]?(?:\\.|[^\]\\])*\]/.exec(source.slice(i));
      if (!end) throw new Error("too hard");
      i += end[0].length;
      const set = end[0].slice(0, -1);
      if (set[0] === "^" || /\\[SDW]/.test(set)) return [ANY];
      // A few characters, like [.] or [:/]: each of them.
      if (/^(?:\\[^a-z0-9]|[^\\-]){1,4}$/i.test(set)) return [...new Set(set.replace(/\\(.)/g, "$1"))];
      return [SOME];
    }
    if (c === "\\") {
      const e = source[i++] ?? "";
      if (/[bB]/.test(e)) return [""];
      if (/[SDW]/.test(e)) return [ANY];
      if (/[dws]/.test(e)) return [SOME];
      if (/[a-z0-9]/i.test(e)) throw new Error("too hard"); // \x61, \1, ...
      return [e];
    }
    return [c];
  }

  const out = alternatives();
  if (i < source.length) throw new Error("too hard");
  return out;
}

/**
 * The hosts a regex names, as match patterns write them ("a.com", "*.shop"),
 * or "file:". Null when it can match hosts it doesn't name.
 */
export function regexHosts(source) {
  let urls;
  try {
    urls = spell(source);
  } catch {
    return null; // too hard, or too deep for the stack
  }
  const hosts = new Set();
  for (const url of urls) {
    if (/^file:/i.test(url)) {
      hosts.add("file:");
      continue;
    }
    const after = url.indexOf("//");
    const host = (after < 0 ? url : url.slice(after + 2))
      .split(/[/?#:]/)[0]
      .toLowerCase()
      .replace(/\0+$/, ""); // "https://a.com.*": meant for its pages
    const named = /^(.*[\0\u0001])?([^\0\u0001]*)$/.exec(host);
    const [wild, name] = [named[1], named[2]];
    if (!/^\.?[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(name)) return null;
    // Without "//" it could be any text, unless it looks like a host.
    if (after < 0 && !name.replace(/^\./, "").includes(".") && name !== "localhost" && !(wild && name[0] === ".")) return null;
    if (!wild) hosts.add(name.replace(/^\./, ""));
    else if (name[0] === ".") hosts.add(`*${name}`);
    else if (name.includes(".")) hosts.add(`*.${name}`); // ".*a.com"
    else return null;
  }
  return [...hosts];
}
