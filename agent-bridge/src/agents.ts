import { existsSync, rmSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HOME, MODS_DIR } from "./config.ts";

/**
 * Which coding agents Eyepatch can run, and getting a copy of them.
 *
 * Like Zed, we use the ACP registry (https://agentclientprotocol.com) as the
 * catalog and install a managed copy of each chosen agent under
 * ~/.eyepatch/agents/<id>/<version>. Registry entries are either a
 * per-platform archive (downloaded and checked against its sha256) or an npm
 * package. npm packages are installed and run with Bun: Agent Bridge's own
 * executable acts as the `bun` command when started with BUN_BE_BUN=1, so
 * nothing else needs installing. When the registry lists a newer version,
 * it's installed in the background and used the next time the agent starts.
 *
 * Several Agent Bridges can share ~/.eyepatch (one per Chrome profile), so
 * installs take a lock, and each process marks the copies it's running so
 * another one's update doesn't delete them.
 *
 * Each registry agent can instead use an "existing installation": one the
 * user installed themselves, found on their PATH (or given as a command),
 * run as it is and never updated or deleted by us. Agents whose ACP support
 * is a separate adapter around the user's CLI (Claude) get that adapter
 * installed and kept up to date by us, pointed at the user's CLI.
 *
 * EYEPATCH_AGENT="cmd args..." overrides all of this with a custom command.
 */

// EYEPATCH_REGISTRY_URL: for tests, which use their own registry.json.
const REGISTRY_URL = process.env.EYEPATCH_REGISTRY_URL || "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const AGENTS_DIR = path.join(HOME, "agents");
const REGISTRY_CACHE = path.join(HOME, "registry.json");
const SETTINGS_FILE = path.join(HOME, "settings.json");
const INSTALL_INFO = ".eyepatch-install.json";
const LOCK_FILE = path.join(AGENTS_DIR, ".lock");
const BUN_CACHE = path.join(HOME, "cache", "bun");

/**
 * Registry entries we don't list at all (reviewed against the registry,
 * Nov 2026): they aren't agents you can chat with, or are retired or
 * duplicates.
 */
const HIDDEN: Record<string, string> = {
  "agoragentic-acp": "It's an agent marketplace, not a coding agent",
  harn: "It's a language for writing agent pipelines, not a coding agent",
  kimi: "Archived by Moonshot AI in favor of Kimi Code",
  "opencode-v2": "Same as OpenCode, kept in the registry for older installs",
};

/**
 * Agents Eyepatch can't install a managed copy of, and why; an existing
 * installation still works. The npm ones were tested and don't run on Bun
 * (they do on Node).
 */
const NO_MANAGED_COPY: Record<string, string> = {
  "pi-acp": "Needs pi installed separately",
  nova: "Doesn't run on Bun yet",
  qoder: "Doesn't run on Bun yet",
  "minimax-code": "Doesn't run on Bun yet",
};

/**
 * Agents whose ACP support is an adapter that runs a CLI the user may
 * already have. Their "existing installation" is our copy of the adapter
 * (from npm, without the CLI it would otherwise bundle), told where the
 * user's CLI is with `env`. `sameVersions`: the npm package's versions are
 * the registry's, so we install the registry's (otherwise we do when the
 * registry lists that npm package, or npm's latest).
 */
const ADAPTERS: Record<string, { cli: string; package: string; bin: string; env: string; sameVersions?: boolean }> = {
  // https://github.com/agentclientprotocol/claude-agent-acp (src/claude-cli.ts). Skips its bundled claude, ~450 MB.
  "claude-acp": { cli: "claude", package: "@agentclientprotocol/claude-agent-acp", bin: "claude-agent-acp", env: "CLAUDE_CODE_EXECUTABLE" },
  // https://github.com/agentclientprotocol/codex-acp (src/index.ts): it runs `codex app-server`. Skips the
  // codex binary from @openai/codex's optional dependencies, ~400 MB. Its README warns that other codex
  // versions than the one it depends on may not work.
  "codex-acp": { cli: "codex", package: "@agentclientprotocol/codex-acp", bin: "codex-acp", env: "CODEX_PATH" },
  // https://github.com/tao12345666333/amp-acp (README): AMP_CLI_PATH. The npm package still brings
  // @ampcode/cli (~15 MB in all, vs ~90 MB for the registry's download).
  "amp-acp": { cli: "amp", package: "amp-acp", bin: "amp-acp", env: "AMP_CLI_PATH", sameVersions: true },
  // https://github.com/svkozak/pi-acp: runs `pi --mode rpc`. PI_ACP_PI_COMMAND is read in dist/index.js
  // (0.0.35) but not in the README; its version check runs `pi` from the PATH regardless.
  "pi-acp": { cli: "pi", package: "pi-acp", bin: "pi-acp", env: "PI_ACP_PI_COMMAND" },
};

/** Shown first in the picker; the rest are under "More agents". */
const FEATURED = ["claude-acp", "codex-acp", "gemini", "github-copilot-cli", "cursor", "opencode"];

/** Id used for the agent given by EYEPATCH_AGENT. */
export const CUSTOM = "custom";

/**
 * A registry agent installed by hand, from each agent's own docs (checked
 * Nov 2026; agents with adapters are in ADAPTERS instead).
 * - `commands`: what its usual install puts on the PATH, most likely first,
 *   when that isn't its npm package's or archive's command (see
 *   localCommandNames).
 * - `args`: what starts it in ACP mode, when that isn't the registry's.
 * - `olderArgs`: what older versions take instead, tried in turn if `args`
 *   don't work.
 * - `docs`: the page saying how to start it in ACP mode (or set it up in an
 *   editor over ACP), when the registry's website/repository isn't it.
 *   agentclientprotocol.com has no such page of its own; its Agents page
 *   (get-started/agents) links some of these.
 */
const HAND_INSTALLED: Record<string, { commands?: string[]; args?: string[]; olderArgs?: string[][]; docs?: string }> = {
  // The CLI's own ACP mode (`agy acp`); the registry runs a separate agy_acp_server.par.
  "antigravity-acp": { commands: ["agy"], args: ["acp"], docs: "https://antigravity.google/docs/ide/extensions/acp" },
  auggie: { docs: "https://docs.augmentcode.com/cli/acp" },
  bob: { docs: "https://bob.ibm.com/docs/shell/features/acp" },
  cline: { docs: "https://docs.cline.bot/usage/acp" },
  "codebuddy-code": { commands: ["codebuddy", "cbc"], docs: "https://www.codebuddy.cn/docs/cli/acp" },
  "cortex-code": { docs: "https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code-acp" },
  "crow-cli": { docs: "https://crow-ai.dev/docs/clients/" },
  // cursor.com/install links both; `agent` first would also find Autohand's `agent` (its installers add one).
  cursor: { commands: ["cursor-agent", "agent"] },
  deepagents: { docs: "https://docs.langchain.com/oss/javascript/deepagents/acp" },
  devin: { docs: "https://docs.devin.ai/cli/acp/zed" },
  dimcode: { commands: ["dim"], docs: "https://dimagent.cn/docs/acp" },
  dirac: { commands: ["dirac"], docs: "https://github.com/dirac-run/dirac/blob/master/cli/README.md" },
  // Factory's docs say `--output-format acp`; the registry has used acp-daemon since droid 0.197, so a current droid takes it.
  "factory-droid": { docs: "https://docs.factory.com/ide-integrations" },
  "fast-agent": { docs: "https://fast-agent.ai/acp/" },
  // `--acp` since v0.33 (packages/cli/src/config/config.ts); older versions only take --experimental-acp.
  gemini: { commands: ["gemini"], olderArgs: [["--experimental-acp"]], docs: "https://geminicli.com/docs/cli/acp-mode/" },
  "github-copilot-cli": { commands: ["copilot"], docs: "https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server" },
  "grok-build": { commands: ["grok"], docs: "https://docs.x.ai/build/cli/headless-scripting" },
  junie: { docs: "https://junie.jetbrains.com/docs/junie-cli-acp.html" },
  // npm's @kilocode/cli would otherwise be guessed as `cli`.
  kilo: { commands: ["kilo"], docs: "https://kilo.ai/docs/code-with-ai/platforms/cli" },
  kimchi: { docs: "https://docs.kimchi.dev/docs/coding-acp" },
  "kimi-code": { commands: ["kimi"], docs: "https://moonshotai.github.io/kimi-code/en/guides/ides.html" },
  // The registry runs @minimax-ai/code-acp, a launcher that finds or installs mcode (it has no setting for where).
  "minimax-code": { commands: ["mcode"], docs: "https://code.minimax.io/docs/cli/integrations" },
  "mistral-vibe": { docs: "https://docs.mistral.ai/vibe/code/use-vibe-in-other-ides" },
  "muse-code": { commands: ["muse"], docs: "https://dev.meta.ai/docs/muse-code" },
  opencode: { docs: "https://opencode.ai/docs/cli/acp/" },
  poolside: { commands: ["pool"], docs: "https://github.com/poolsideai/pool#run-as-an-acp-server-pool-acp" },
  qoder: { commands: ["qoder", "qodercli"], docs: "https://docs.qoder.com/cli/acp" },
  // The registry also passes --experimental-skills, which is now ignored.
  "qwen-code": { commands: ["qwen"], args: ["--acp"], docs: "https://qwenlm.github.io/qwen-code-docs/en/users/integration-zed/" },
  // docs/acp.md: ACP clients must pass --acp (the registry passes nothing).
  sigit: { args: ["--acp"], docs: "https://github.com/getsigit/sigit/blob/main/docs/acp.md" },
  stakpak: { docs: "https://stakpak.gitbook.io/docs/how-it-works/agent-client-protocol-acp" },
};

/** A registry agent's existing installation: the user's own command. */
type LocalAgent = { id: string; cmd: string; args: string[] };

export type LaunchSpec = { cmd: string; args: string[]; env: Record<string, string> };

type BinaryTarget = { archive: string; cmd: string; args?: string[]; env?: Record<string, string>; sha256?: string };
type NpxDist = { package: string; args?: string[]; env?: Record<string, string> };
type RegistryAgent = {
  id: string;
  name: string;
  version: string;
  description?: string;
  icon?: string;
  website?: string;
  repository?: string;
  distribution: { binary?: Record<string, BinaryTarget>; npx?: NpxDist; uvx?: { package: string; args?: string[] } };
};

/**
 * A copy we installed. `adapterFor`: it's an adapter (see ADAPTERS) run with
 * the user's CLI at that path, not the agent's own distribution. Stored in a
 * version folder of its own (`<version>+adapter`).
 */
type InstallInfo = { id: string; version: string; launch: LaunchSpec; adapterFor?: string; installedAt?: number };

const ADAPTER_SUFFIX = "+adapter";

/** An npm package spec without its version. */
const packageName = (spec: string) => spec.replace(/(.)@[^@/]*$/, "$1");

/** An agent's adapter package (see ADAPTERS), at the registry's version when the registry lists that package. */
function adapterPackage(agent: RegistryAgent): string {
  const { package: pkg, sameVersions } = ADAPTERS[agent.id];
  const listed = agent.distribution.npx?.package;
  return listed && packageName(listed) === pkg ? listed : sameVersions ? `${pkg}@${agent.version}` : pkg;
}
const registryVersion = (v: string) => (v.endsWith(ADAPTER_SUFFIX) ? v.slice(0, -ADAPTER_SUFFIX.length) : v);

/**
 * The PATH of the user's login shell. Chrome starts Agent Bridge with a bare
 * one on macOS (no Homebrew, npm or ~/.local/bin), where hand-installed agents
 * usually are, and where their `#!/usr/bin/env node` needs to find Node.
 */
async function loginShellPath(): Promise<string> {
  const own = process.env.PATH ?? "";
  if (process.platform === "win32") return own;
  const home = os.homedir();
  const usual = ["/opt/homebrew/bin", "/usr/local/bin", `${home}/.local/bin`, `${home}/.bun/bin`, `${home}/.npm-global/bin`, `${home}/.volta/bin`, `${home}/.opencode/bin`];
  let fromShell = "";
  try {
    const marker = "__EYEPATCH_PATH__=";
    const child = Bun.spawn([process.env.SHELL || "/bin/sh", "-l", "-i", "-c", `printf '\\n${marker}%s\\n' "$PATH"`], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    const timer = setTimeout(() => child.kill(), 5000);
    const out = await new Response(child.stdout).text();
    clearTimeout(timer);
    fromShell = out.split("\n").find((l) => l.startsWith(marker))?.slice(marker.length) ?? "";
  } catch {}
  const dirs = [...fromShell.split(path.delimiter), ...own.split(path.delimiter), ...usual].filter(Boolean);
  return [...new Set(dirs)].join(path.delimiter);
}

type InstallProgress = {
  id: string;
  name: string;
  version: string;
  update: boolean;
  phase: "waiting" | "downloading" | "verifying" | "extracting" | "npm" | "checking";
  received: number;
  total: number | null;
  detail: string;
};

/** The registry's name for this OS/CPU, e.g. darwin-aarch64 or linux-x86_64-musl. */
const PLATFORM = (() => {
  const os = { darwin: "darwin", linux: "linux", win32: "windows" }[process.platform as string];
  const arch = { arm64: "aarch64", x64: "x86_64" }[process.arch as string];
  if (!os || !arch) return null;
  const musl = os === "linux" && ["/lib/ld-musl-x86_64.so.1", "/lib/ld-musl-aarch64.so.1"].some((f) => existsSync(f));
  return `${os}-${arch}${musl ? "-musl" : ""}`;
})();

/** Why there's no managed copy, for Settings: the reasons in NO_MANAGED_COPY are ours, not the user's. */
const notSupported = (agent: RegistryAgent) => `Not supported for ${agent.name}`;

function howToInstall(agent: RegistryAgent): { binary: BinaryTarget } | { npx: NpxDist } | { reason: string } {
  const binary = PLATFORM ? agent.distribution.binary?.[PLATFORM] : undefined;
  if (binary) return { binary };
  if (agent.distribution.npx) return { npx: agent.distribution.npx };
  if (agent.distribution.uvx) return { reason: notSupported(agent) }; // needs Python (uv), which Eyepatch doesn't install yet
  return { reason: "Not available for this OS/CPU" };
}

/** Run Bun (this executable, acting as Bun) with these args. */
const BUN_ENV = { BUN_BE_BUN: "1" };

async function run(cmd: string[], opts: { cwd?: string; env?: Record<string, string>; onOutput?: (line: string) => void } = {}) {
  const child = Bun.spawn(cmd, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdout: "pipe", stderr: "pipe" });
  let tail = "";
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true });
      tail = (tail + text).slice(-2000);
      const line = text.trim().split("\n").pop();
      if (line) opts.onOutput?.(line);
    }
  };
  await Promise.all([read(child.stdout), read(child.stderr)]);
  const code = await child.exited;
  if (code !== 0) throw new Error(`${path.basename(cmd[0])} exited with ${code}: ${tail.trim().split("\n").slice(-3).join(" ")}`);
}

function versionDir(id: string, version: string) {
  // Registry ids and versions are plain names, but don't trust them as paths.
  const safe = (s: string) => s.replace(/[^\w.+-]/g, "_");
  return path.join(AGENTS_DIR, safe(id), safe(version));
}

/** An npm package's "bin": the one named after it, or its only one. */
async function npmBin(dir: string, pkgSpec: string): Promise<string> {
  const name = packageName(pkgSpec);
  const pkgDir = path.join(dir, "node_modules", name);
  const pkg = await Bun.file(path.join(pkgDir, "package.json")).json();
  const bins: Record<string, string> = typeof pkg.bin === "string" ? { [name.split("/").pop()!]: pkg.bin } : (pkg.bin ?? {});
  const entries = Object.entries(bins);
  if (!entries.length) throw new Error(`${name} has no command to run`);
  const unscoped = name.split("/").pop()!;
  const [, rel] = entries.find(([k]) => k === unscoped) ?? entries[0];
  const bin = path.resolve(pkgDir, rel);
  if (!bin.startsWith(dir + path.sep)) throw new Error(`${name}'s command points outside its folder`);
  return bin;
}

/**
 * Placeholders in a saved launch command, filled in at launch: Bun (this
 * executable, whose path changes when it's updated or moved) and the agent's
 * install folder (so ~/.eyepatch can move). $NODE is the older name for $BUN,
 * from installs made when Agent Bridge ran on Node.
 */
const BUN = "$BUN";
const NODE = "$NODE";
const DIR = "$DIR";

/** Run JS bins with Bun, so the user doesn't need Node. */
async function launchForScript(file: string, args: string[], env: Record<string, string>): Promise<LaunchSpec> {
  const head = await Bun.file(file).slice(0, 200).text().catch(() => "");
  const isJs = /\.[cm]?[jt]s$/.test(file) || /^#!.*\b(node|bun)\b/.test(head);
  return isJs ? { cmd: BUN, args: [file, ...args], env } : { cmd: file, args, env };
}

/** Fill in the placeholders of a stored launch command. */
function resolveLaunch(launch: LaunchSpec, dir: string): LaunchSpec {
  const fill = (s: string) => (s === BUN || s === NODE ? process.execPath : s.startsWith(DIR) ? dir + s.slice(DIR.length) : s);
  const viaBun = launch.cmd === BUN || launch.cmd === NODE;
  return { cmd: fill(launch.cmd), args: launch.args.map(fill), env: viaBun ? { ...BUN_ENV, ...launch.env } : launch.env };
}

/**
 * Start the agent and ask it for a conversation (ACP initialize, then
 * session/new). Returns why it can't chat, or null if it can or the check was
 * inconclusive (e.g. it needs signing in first, or is slow to start).
 */
async function checkCanChat(spec: LaunchSpec): Promise<string | null> {
  const child = Bun.spawn([spec.cmd, ...spec.args], {
    cwd: MODS_DIR,
    env: { ...process.env, ...spec.env },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  const send = (m: object) => {
    try {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
      child.stdin.flush();
    } catch {}
  };
  const NOT_FOUND = -32601;
  let answered = false;
  const answer = (async (): Promise<string | null> => {
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of child.stdout) {
      buf += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        let msg: { id?: number; error?: { code?: number } };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          answered = true;
          if (msg.error?.code === NOT_FOUND) return "didn't start as an agent";
          if (msg.error) return null;
          send({ id: 2, method: "session/new", params: { cwd: MODS_DIR, mcpServers: [] } });
        } else if (msg.id === 2) {
          return msg.error?.code === NOT_FOUND ? "can't start a conversation" : null;
        }
      }
    }
    // It quit without answering (e.g. it doesn't take those arguments).
    return answered ? null : "quit when started as an agent";
  })();
  send({
    id: 1,
    method: "initialize",
    params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } },
  });
  const result = await Promise.race([answer, Bun.sleep(60_000).then(() => null)]);
  child.kill();
  return result;
}

/**
 * Roughly how much a downloaded agent takes once unpacked, without
 * downloading it: a zip's central directory lists each file's size, and a
 * gzip's last 4 bytes are its uncompressed size (for a .tar.gz, the tar's,
 * which is about what it unpacks to), both read with Range requests. Checked
 * against real installs of every darwin-aarch64 archive in the registry (Nov
 * 2026): within 4%. Other archives (e.g. .tar.bz2) are guessed at
 * UNPACKED_RATIO times the download (the median there was 2.6, the range 1.0
 * to 4.2); a bare executable is its download.
 */
const UNPACKED_RATIO = 2.6;

/** What a download is, from its file name: "raw" is a bare executable. */
const archiveKindOf = (name: string) => (/\.zip$/i.test(name) ? "zip" : /\.(tar\.gz|tgz|tar\.xz|tar\.bz2|tar)$/i.test(name) ? "tar" : "raw");

export async function archiveSize(url: string): Promise<number | null> {
  // "identity": some hosts (dl.google.com) otherwise send these gzipped.
  const opts = { redirect: "follow", headers: { "accept-encoding": "identity" }, signal: AbortSignal.timeout(8000) } as const;
  const res = await fetch(url, { ...opts, method: "HEAD" });
  const total = Number(res.headers.get("content-length")) || 0;
  if (!total) return null;
  const range = async (start: number, end: number) => {
    const r = await fetch(url, { ...opts, headers: { ...opts.headers, range: `bytes=${start}-${end}` }, decompress: false });
    if (r.status !== 206) throw new Error("no range requests");
    return new DataView(await r.arrayBuffer());
  };
  const name = new URL(url).pathname.toLowerCase();
  const kind = archiveKindOf(name);
  if (kind === "raw" || name.endsWith(".tar")) return total;
  try {
    if (name.endsWith(".zip")) {
      const tail = await range(Math.max(0, total - 22 - 0xffff), total - 1); // end of central directory, after a comment of up to 64 KB
      let i = tail.byteLength - 22;
      while (i >= 0 && tail.getUint32(i, true) !== 0x06054b50) i--;
      const [cdSize, cdOffset] = i >= 0 ? [tail.getUint32(i + 12, true), tail.getUint32(i + 16, true)] : [0, 0];
      if (!cdSize || cdOffset === 0xffffffff) throw new Error("not a zip we can read (zip64?)");
      const cd = await range(cdOffset, cdOffset + cdSize - 1);
      let sum = 0;
      for (let p = 0; p + 46 <= cd.byteLength && cd.getUint32(p, true) === 0x02014b50; ) {
        const size = cd.getUint32(p + 24, true);
        if (size === 0xffffffff) throw new Error("zip64 entry");
        sum += size;
        p += 46 + cd.getUint16(p + 28, true) + cd.getUint16(p + 30, true) + cd.getUint16(p + 32, true);
      }
      return sum;
    }
    if (/\.(tar\.gz|tgz)$/.test(name)) {
      const isize = (await range(total - 4, total - 1)).getUint32(0, true); // modulo 4 GB
      if (isize >= total) return isize;
    }
  } catch {}
  return Math.round(total * UNPACKED_RATIO);
}

/**
 * Roughly what `bun add <pkg>` puts on disk: the unpacked size of the package
 * and its dependencies (and peer dependencies, which Bun installs too), from
 * npm's metadata. Each resolves to the newest version its range allows, once;
 * optional ones only if they're for this OS, CPU and C library (and
 * `optional` is true). File system overhead isn't counted.
 */
export async function npmSize(spec: string, { optional }: { optional: boolean }): Promise<number | null> {
  type Version = {
    version: string;
    dist?: { unpackedSize?: number };
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    os?: string[];
    cpu?: string[];
  };
  const docs = new Map<string, Promise<{ "dist-tags"?: Record<string, string>; versions?: Record<string, Version> } | null>>();
  const doc = (name: string) => {
    if (!docs.has(name)) {
      docs.set(
        name,
        fetch(`https://registry.npmjs.org/${name.replace("/", "%2F")}`, { headers: { accept: "application/vnd.npm.install-v1+json" }, signal: AbortSignal.timeout(15_000) })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      );
    }
    return docs.get(name)!;
  };
  // npm's metadata has no libc field; platform packages say "musl" in their name.
  const musl = Boolean(PLATFORM?.endsWith("-musl"));
  const fits = (name: string, v: Version) =>
    /musl/.test(name) === musl &&
    (!v.os || v.os.some((o) => o === process.platform || (o.startsWith("!") && o.slice(1) !== process.platform))) &&
    (!v.cpu || v.cpu.some((c) => c === process.arch || (c.startsWith("!") && c.slice(1) !== process.arch)));
  const resolve = async (name: string, range: string): Promise<Version | null> => {
    // An alias, "npm:<package>@<range>" (e.g. @openai/codex's platform binaries).
    const alias = /^npm:(@?[^@]+)(?:@(.*))?$/.exec(range);
    if (alias) [name, range] = [alias[1], alias[2] ?? "latest"];
    const d = await doc(name);
    if (!d?.versions) return null;
    const tagged = d["dist-tags"]?.[range || "latest"];
    if (tagged) return d.versions[tagged] ?? null;
    const best = Object.keys(d.versions).filter((v) => Bun.semver.satisfies(v, range)).sort((a, b) => Bun.semver.order(b, a))[0];
    return best ? d.versions[best] : null;
  };
  const at = spec.lastIndexOf("@");
  const [name, range] = at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : [spec, "latest"];
  const seen = new Set<string>();
  let total = 0;
  let queue: [string, string][] = [[name, range]];
  while (queue.length && seen.size < 3000) {
    const next: [string, string][] = [];
    await Promise.all(
      queue.map(async ([n, r]) => {
        const v = await resolve(n, r);
        if (!v || seen.has(`${n}@${v.version}`)) return;
        seen.add(`${n}@${v.version}`);
        total += v.dist?.unpackedSize ?? 0;
        next.push(...Object.entries(v.dependencies ?? {}));
        next.push(...Object.entries(v.peerDependencies ?? {}).filter(([p]) => !v.peerDependenciesMeta?.[p]?.optional));
        if (!optional) return;
        for (const [on, or] of Object.entries(v.optionalDependencies ?? {})) {
          const ov = await resolve(on, or);
          if (ov && fits(on, ov)) next.push([on, or]);
        }
      }),
    );
    queue = next;
  }
  return total || null;
}

/** A word of a command line, quoted if it needs to be. */
const quoteArg = (s: string) => (/^[\w@%+=:,./~-]+$/.test(s) ? s : `"${s.replace(/(["\\$`])/g, "\\$1")}"`);


const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM";
  }
};

/**
 * Hold the install lock (shared by every Agent Bridge using this
 * ~/.eyepatch) while `work` runs. Returns null without running it if
 * another process holds the lock and `wait` is false.
 */
async function withInstallLock<T>(work: () => Promise<T>, { wait, onWait }: { wait: boolean; onWait?: () => void }): Promise<T | null> {
  for (let waited = false; ; ) {
    try {
      await fs.writeFile(LOCK_FILE, String(process.pid), { flag: "wx" });
      break;
    } catch (e) {
      if ((e as { code?: string }).code !== "EEXIST") throw e;
      const holder = Number(await fs.readFile(LOCK_FILE, "utf8").catch(() => ""));
      if (!holder || !pidAlive(holder)) {
        await fs.rm(LOCK_FILE, { force: true }); // left by a process that died
        continue;
      }
      if (!wait) return null;
      if (!waited) onWait?.();
      waited = true;
      await Bun.sleep(1000);
    }
  }
  try {
    return await work();
  } finally {
    await fs.rm(LOCK_FILE, { force: true });
  }
}

/** Marks an installed copy as running in this process, so no other process prunes it. */
const inUseFile = (dir: string) => path.join(dir, `.in-use-${process.pid}`);

async function inUseByOthers(dir: string) {
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    const pid = Number(/^\.in-use-(\d+)$/.exec(name)?.[1]);
    if (!pid || pid === process.pid) continue;
    if (pidAlive(pid)) return true;
    await fs.rm(path.join(dir, name), { force: true });
  }
  return false;
}

/** The agent settings a chat can pick, remembered per agent. */
export type SelectKind = "model" | "effort" | "mode";

export class AgentManager {
  private registry: RegistryAgent[] = [];
  private registryError: string | null = null;
  private settings: {
    agent?: string;
    models?: Record<string, string>;
    efforts?: Record<string, string>;
    modes?: Record<string, string>;
    local?: LocalAgent[];
  } = {};
  private local = new Map<string, LocalAgent>(); // registry id -> its existing installation
  private adding: { id: string; name: string; error: string | null; busy: boolean } | null = null;
  private sizes = new Map<string, Promise<number | null>>(); // "<id>@<version>[+adapter]" -> bytes on disk, roughly
  private searchPath = process.env.PATH ?? "";
  private searchPathReady: Promise<void> = Promise.resolve();
  private installed = new Map<string, InstallInfo>(); // id -> newest installed copy
  private installing: InstallProgress | null = null;
  private installError: { id: string; message: string } | null = null;
  private readonly custom = process.env.EYEPATCH_AGENT?.trim() || null;
  private updateListeners: Array<(id: string) => void> = [];
  private running = new Set<string>(); // version dirs this process marked in use

  constructor(private readonly send: (msg: Record<string, unknown>) => void) {}

  async init() {
    await fs.mkdir(AGENTS_DIR, { recursive: true });
    this.settings = await Bun.file(SETTINGS_FILE)
      .json()
      .catch(() => ({}));
    this.local = new Map((this.settings.local ?? []).filter((a) => a?.id && a.cmd && !a.id.includes(":")).map((a) => [a.id, { id: a.id, cmd: a.cmd, args: a.args ?? [] }]));
    // Needed before a local agent starts; otherwise it can come in the background.
    this.searchPathReady = loginShellPath().then((p) => void (this.searchPath = p));
    if (this.local.size) await this.searchPathReady;
    this.registry = await Bun.file(REGISTRY_CACHE)
      .json()
      .then((r) => r.agents ?? [])
      .catch(() => []);
    await this.scanInstalled();
    process.on("exit", () => {
      for (const dir of this.running) rmSync(inUseFile(dir), { force: true });
    });
    // Fetch a fresh catalog in the background; it may bring updates.
    void this.refresh();
  }

  /** A newer copy of an installed agent is ready; it's used the next time that agent starts. */
  onUpdated(listener: (id: string) => void) {
    this.updateListeners.push(listener);
  }

  /** The agent new tabs start with: the one picked most recently. */
  get defaultId(): string | null {
    if (this.custom) return CUSTOM;
    // A chosen agent whose copy is gone (e.g. its folder was deleted) has to be picked again.
    const id = this.settings.agent;
    return id && (this.installed.has(id) || this.local.has(id)) ? id : null;
  }

  installedIds(): string[] {
    return this.custom ? [CUSTOM] : [...this.installed.keys(), ...this.local.keys()];
  }

  /** Delete an agent's copy (or stop using one the user installed). New tabs fall back to another installed agent. */
  async remove(id: string) {
    if (this.custom) return;
    if (this.local.has(id)) {
      this.local.delete(id);
      if (this.settings.agent === id) this.settings.agent = this.installedIds()[0];
      await this.saveSettings();
      this.sendView();
      return;
    }
    if (this.installing?.id === id || !this.installed.has(id)) return;
    this.installed.delete(id);
    if (this.installError?.id === id) this.installError = null;
    if (this.settings.agent === id) {
      this.settings.agent = this.installedIds().find((x) => x !== id);
      await this.saveSettings();
    }
    this.sendView();
    await fs.rm(path.join(AGENTS_DIR, id), { recursive: true, force: true }).catch((e) => console.warn(`[agents] removing ${id}:`, e));
  }

  isInstalled(id: string) {
    return id === CUSTOM ? Boolean(this.custom) : this.installed.has(id) || this.local.has(id);
  }

  /** How to start an agent, or undefined if it isn't installed. */
  launchSpec(id: string): LaunchSpec | undefined {
    if (this.custom) {
      const [cmd, ...args] = this.custom.split(/\s+/);
      return { cmd, args, env: {} };
    }
    const local = this.local.get(id);
    if (local) return { cmd: local.cmd, args: local.args, env: this.localEnv() };
    const info = this.installed.get(id);
    if (!info) return undefined;
    const spec = resolveLaunch(info.launch, versionDir(id, info.version));
    // An adapter's CLI may want the user's PATH too (pi-acp runs `pi --version`; npm CLIs need node).
    return info.adapterFor ? { ...spec, env: { ...this.localEnv(), ...spec.env } } : spec;
  }

  /** The agent is starting: mark its copy as in use by this process. */
  async markRunning(id: string) {
    const info = this.installed.get(id);
    if (!info || this.local.has(id)) return; // the user's own installation runs, not our copy
    const dir = versionDir(id, info.version);
    this.running.add(dir);
    await fs.writeFile(inUseFile(dir), "").catch(() => {});
  }

  /** The agent stopped: its copy can be pruned by whoever updates it. */
  async markStopped(id: string) {
    const info = this.installed.get(id);
    for (const dir of [...this.running]) {
      if (path.dirname(dir) !== path.dirname(versionDir(id, info?.version ?? "x"))) continue;
      this.running.delete(dir);
      await fs.rm(inUseFile(dir), { force: true });
    }
  }

  /** Display name from the registry. */
  nameOf(id: string) {
    return this.registry.find((a) => a.id === id)?.name ?? id;
  }

  /** The model, effort level or mode last picked for an agent. */
  preferred(kind: SelectKind, id: string): string | undefined {
    return this.settings[`${kind}s`]?.[id];
  }

  async setPreferred(kind: SelectKind, id: string, value: string) {
    const key = `${kind}s` as const;
    this.settings[key] = { ...this.settings[key], [id]: value };
    await this.saveSettings();
  }

  private async saveSettings() {
    this.settings.local = [...this.local.values()];
    await Bun.write(SETTINGS_FILE, JSON.stringify(this.settings, null, 2));
  }

  /**
   * Delete copies of an agent other than the one we launch (all of them, when
   * it runs from the user's own installation), unless another Agent Bridge is
   * running them.
   */
  async pruneOldVersions(id: string) {
    const keep = this.local.has(id) ? undefined : this.installed.get(id);
    if ((!keep && !this.local.has(id)) || this.installing?.id === id) return; // don't delete an install in progress
    const keepDir = keep && versionDir(id, keep.version);
    const dir = path.dirname(versionDir(id, "x"));
    for (const v of await fs.readdir(dir).catch(() => [] as string[])) {
      const old = path.join(dir, v);
      if (old === keepDir || v.endsWith(".partial") || this.running.has(old) || (await inUseByOthers(old))) continue;
      await fs.rm(old, { recursive: true, force: true }).catch(() => {});
    }
    if (!keep) {
      await this.scanInstalled();
      await fs.rmdir(dir).catch(() => {}); // only if nothing was left in use
    }
  }

  async refresh() {
    try {
      const res = await fetch(REGISTRY_URL, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (!Array.isArray(body?.agents)) throw new Error("unexpected format");
      this.registry = body.agents;
      this.registryError = null;
      await Bun.write(REGISTRY_CACHE, JSON.stringify(body));
    } catch (e) {
      this.registryError = `Couldn't load the agent list: ${(e as Error).message}`;
      console.warn("[agents]", this.registryError);
    }
    // Another Agent Bridge may have installed or updated agents meanwhile.
    await this.scanInstalled();
    this.sendView();
    void this.updateInstalled();
  }

  /** Install the registry's newer versions of installed agents, one at a time. */
  private async updateInstalled() {
    if (this.custom) return;
    for (const [id, current] of [...this.installed]) {
      const latest = this.registry.find((a) => a.id === id);
      if (!latest || latest.version === registryVersion(current.version) || this.installing || this.local.has(id)) continue;
      console.log(`[agents] updating ${id} ${current.version} → ${latest.version}`);
      try {
        // If another Agent Bridge is installing, it'll do the update; we pick it up on the next scan.
        // An adapter stays an adapter, for the same CLI.
        const done = await withInstallLock(() => this.install(latest, true, current.adapterFor), { wait: false });
        if (done === null) continue;
        for (const l of this.updateListeners) l(id);
      } catch (e) {
        console.warn(`[agents] update of ${id} failed:`, (e as Error).message);
      }
    }
  }

  /**
   * Use Eyepatch's managed copy of an agent (installing it if needed) and
   * make it the default for new tabs. Replaces an existing installation the
   * agent used. Returns false if it couldn't be installed.
   */
  async choose(id: string): Promise<boolean> {
    if (this.custom) return id === CUSTOM;
    if (this.installing) return false;
    this.installError = null;
    const agent = this.registry.find((a) => a.id === id);
    const managed = () => {
      const info = this.installed.get(id);
      return info && !info.adapterFor ? info : undefined;
    };
    const switching = this.local.has(id) || Boolean(this.installed.get(id)?.adapterFor);
    if (!managed()) {
      if (NO_MANAGED_COPY[id] || HIDDEN[id]) {
        this.failInstall(id, NO_MANAGED_COPY[id] && agent ? notSupported(agent) : (NO_MANAGED_COPY[id] ?? HIDDEN[id]));
        return false;
      }
      if (!agent) {
        this.failInstall(id, "That agent isn't in the registry");
        return false;
      }
      try {
        await withInstallLock(
          async () => {
            await this.scanInstalled(); // another Agent Bridge may have just installed it
            if (!managed()) await this.install(agent, false);
          },
          { wait: true, onWait: () => this.startProgress(agent, false, "waiting") },
        );
      } catch (e) {
        this.failInstall(id, (e as Error).message);
        return false;
      } finally {
        if ((this.installing as InstallProgress | null)?.phase === "waiting") this.installing = null;
      }
    }
    this.local.delete(id);
    this.settings.agent = id;
    await this.saveSettings();
    this.sendView();
    if (switching) for (const l of this.updateListeners) l(id); // restart it as the managed copy
    return true;
  }

  /** Local agents get the login shell's PATH (for `#!/usr/bin/env node` and the like). */
  private localEnv(): Record<string, string> {
    return process.platform === "win32" ? {} : { PATH: this.searchPath };
  }

  /** Where a command is, on the user's PATH or as a path. */
  private which(cmd: string): string | null {
    if (cmd.includes("/") || (process.platform === "win32" && cmd.includes("\\"))) {
      const full = path.resolve(cmd.replace(/^~(?=[\\/])/, os.homedir()));
      return existsSync(full) ? full : null;
    }
    return Bun.which(cmd, { PATH: this.searchPath });
  }

  /** The commands a hand-installed copy of a registry agent may go by, most likely first. */
  private static localCommandNames(agent: RegistryAgent): string[] {
    const names = [...(HAND_INSTALLED[agent.id]?.commands ?? [])];
    const { npx, uvx } = agent.distribution;
    if (npx) names.push(packageName(npx.package).split("/").pop()!);
    if (uvx) names.push(uvx.package.split(/[=<>~!@[ ]/)[0]);
    for (const t of Object.values(agent.distribution.binary ?? {})) names.push(path.basename(t.cmd.replace(/\\/g, "/")).replace(/\.exe$/i, ""));
    return [...new Set(names.filter(Boolean))];
  }

  /** The arguments that start a hand-installed copy in ACP mode (e.g. `--acp`): usually the registry's. */
  private static acpArgs(agent: RegistryAgent): string[] {
    const { npx, uvx, binary } = agent.distribution;
    const own = PLATFORM ? binary?.[PLATFORM] : undefined;
    return HAND_INSTALLED[agent.id]?.args ?? npx?.args ?? own?.args ?? Object.values(binary ?? {})[0]?.args ?? uvx?.args ?? [];
  }

  /**
   * Look for an existing installation of a registry agent: `found` is where
   * (for an adapter, the user's CLI), `command` how we'd start it in ACP mode,
   * `looksFor` what we looked for.
   */
  private async findExisting(agent: RegistryAgent): Promise<{ found: string | null; command: string; looksFor: string[]; adapter: boolean }> {
    await this.searchPathReady;
    const adapter = ADAPTERS[agent.id];
    if (adapter) return { found: this.which(adapter.cli), command: adapter.bin, looksFor: [adapter.cli], adapter: true };
    const names = AgentManager.localCommandNames(agent);
    const args = AgentManager.acpArgs(agent);
    for (const name of names) {
      const cmd = this.which(name);
      // A managed copy's own folder isn't an existing installation.
      if (cmd && !cmd.startsWith(AGENTS_DIR + path.sep)) return { found: cmd, command: [name, ...args].map(quoteArg).join(" "), looksFor: names, adapter: false };
    }
    return { found: null, command: [names[0] ?? agent.id, ...args].map(quoteArg).join(" "), looksFor: names, adapter: false };
  }

  /** What Settings shows when you open an agent in "Add an agent": its two ways to install. */
  async inspect(id: string) {
    const agent = this.registry.find((a) => a.id === id);
    if (!agent) return null;
    const how = howToInstall(agent);
    const managedReason = NO_MANAGED_COPY[id] ? notSupported(agent) : "reason" in how ? how.reason : null;
    const existing = await this.findExisting(agent);
    return {
      id,
      managed: { available: !managedReason, reason: managedReason, size: managedReason ? null : await this.sizeOf(agent, false) },
      existing: {
        found: existing.found,
        command: existing.command,
        looksFor: existing.looksFor,
        adapter: existing.adapter ? { cli: ADAPTERS[id].cli, size: await this.sizeOf(agent, true) } : null,
        docs: HAND_INSTALLED[id]?.docs ?? agent.website ?? agent.repository ?? null,
      },
    };
  }

  /** Roughly how much disk a copy would use (an adapter: without its bundled CLI); null if unknown. */
  private sizeOf(agent: RegistryAgent, adapter: boolean): Promise<number | null> {
    const key = `${agent.id}@${agent.version}${adapter ? ADAPTER_SUFFIX : ""}`;
    let size = this.sizes.get(key);
    if (!size) {
      const how = howToInstall(agent);
      size = (
        adapter ? npmSize(adapterPackage(agent), { optional: false })
          : "binary" in how ? archiveSize(how.binary.archive)
            : "npx" in how ? npmSize(how.npx.package, { optional: true })
              : Promise.resolve(null)
      ).catch(() => null);
      this.sizes.set(key, size);
    }
    // Don't keep Settings waiting on a slow registry.
    return Promise.race([size, Bun.sleep(8000).then(() => null)]);
  }

  /**
   * Use an agent's existing installation (for an adapter: install the
   * adapter, pointed at the user's CLI), and make it the default. Checks it
   * can hold a conversation first, trying older versions' ACP arguments if
   * the current ones don't work. Replaces Eyepatch's managed copy, if the
   * agent had one.
   */
  async useExisting(id: string): Promise<boolean> {
    if (this.custom || this.adding?.busy || this.installing) return false;
    const agent = this.registry.find((a) => a.id === id);
    if (!agent) return false;
    this.installError = null;
    this.adding = { id, name: agent.name, error: null, busy: true };
    this.sendView();
    try {
      await this.searchPathReady;
      if (ADAPTERS[id]) {
        const cli = this.which(ADAPTERS[id].cli);
        if (!cli) throw new Error(`Couldn’t find ${ADAPTERS[id].cli}`);
        await withInstallLock(() => this.install(agent, false, cli), { wait: true, onWait: () => this.startProgress(agent, false, "waiting") });
        this.local.delete(id);
      } else {
        const { found: cmd, looksFor } = await this.findExisting(agent);
        if (!cmd) throw new Error(`Couldn’t find ${looksFor.join(" or ")}`);
        let problem: string | null = null;
        for (const args of [AgentManager.acpArgs(agent), ...(HAND_INSTALLED[id]?.olderArgs ?? [])]) {
          const why = await checkCanChat({ cmd, args, env: this.localEnv() });
          if (!why) {
            this.local.set(id, { id, cmd, args });
            problem = null;
            break;
          }
          problem ??= why; // report the current arguments' problem
        }
        if (problem) {
          console.warn(`[agents] ${cmd} ${problem}`);
          throw new Error(`ACP connect error. Try updating ${agent.name}.`);
        }
      }
      this.adding = null;
      this.settings.agent = id;
      await this.saveSettings();
      for (const l of this.updateListeners) l(id); // restart it if it's running another way
      return true;
    } catch (e) {
      this.adding = { id, name: agent.name, error: (e as Error).message, busy: false };
      return false;
    } finally {
      if ((this.installing as InstallProgress | null)?.phase === "waiting") this.installing = null;
      this.sendView();
    }
  }

  /** Forget a failed attempt to use an existing installation. */
  clearAdding() {
    if (this.adding?.busy) return;
    this.adding = null;
    this.sendView();
  }

  private failInstall(id: string, message: string) {
    console.warn(`[agents] install of ${id} failed:`, message);
    this.installError = { id, message };
    this.sendView();
  }

  private async scanInstalled() {
    const found = new Map<string, InstallInfo>();
    for (const id of await fs.readdir(AGENTS_DIR).catch(() => [] as string[])) {
      for (const v of await fs.readdir(path.join(AGENTS_DIR, id)).catch(() => [] as string[])) {
        try {
          const info: InstallInfo = await Bun.file(path.join(AGENTS_DIR, id, v, INSTALL_INFO)).json();
          const prev = found.get(info.id);
          // Prefer the copy matching the registry, then whichever was installed
          // last (a managed copy and an adapter can both be there for a moment).
          const current = (i: InstallInfo) => this.registry.find((a) => a.id === i.id)?.version === registryVersion(i.version);
          const score = (i: InstallInfo) => (current(i) ? 2e13 : 0) + (i.installedAt ?? 0);
          if (!prev || score(info) > score(prev)) found.set(info.id, info);
        } catch {
          // Not a finished install (e.g. interrupted); ignore.
        }
      }
    }
    this.installed = found;
  }

  private startProgress(agent: RegistryAgent, update: boolean, phase: InstallProgress["phase"]) {
    this.installing = { id: agent.id, name: agent.name, version: agent.version, update, phase, received: 0, total: null, detail: "" };
    this.sendView();
  }

  /** `adapterFor`: install the agent's adapter (see ADAPTERS) for the user's CLI at that path, instead of the agent. */
  private async install(agent: RegistryAgent, update: boolean, adapterFor?: string) {
    const adapter = adapterFor ? ADAPTERS[agent.id] : undefined;
    const how: ReturnType<typeof howToInstall> = adapter ? { npx: { package: adapterPackage(agent) } } : howToInstall(agent);
    if ("reason" in how) throw new Error(how.reason);
    const version = agent.version + (adapter ? ADAPTER_SUFFIX : "");
    const dest = versionDir(agent.id, version);
    const tmp = `${dest}.partial`;
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.mkdir(tmp, { recursive: true });
    this.startProgress(agent, update, "binary" in how ? "downloading" : "npm");
    try {
      const launch = "binary" in how ? await this.installBinary(how.binary, tmp) : await this.installNpm(how.npx, tmp, { optional: !adapter });
      if (adapter) launch.env = { ...launch.env, [adapter.env]: adapterFor! };
      const info: InstallInfo = { id: agent.id, version, launch, installedAt: Date.now(), ...(adapter ? { adapterFor } : {}) };
      if (!update) {
        // Some registry entries speak ACP but can't hold a conversation (e.g.
        // marketplaces or tool servers). Find out before calling it installed.
        this.progress({ phase: "checking" });
        const spec = resolveLaunch(launch, tmp);
        const problem = await checkCanChat(adapter ? { ...spec, env: { ...this.localEnv(), ...spec.env } } : spec);
        if (problem) {
          console.warn(`[agents] ${agent.id} ${problem}`);
          throw new Error("ACP connect error.");
        }
      }
      await Bun.write(path.join(tmp, INSTALL_INFO), JSON.stringify(info, null, 2));
      await fs.rm(dest, { recursive: true, force: true });
      await fs.rename(tmp, dest);
      this.installed.set(agent.id, info);
      console.log(`[agents] installed ${agent.id} ${version}`);
    } catch (e) {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
      await fs.rmdir(path.dirname(dest)).catch(() => {}); // only if nothing else is installed there
      throw e;
    } finally {
      this.installing = null;
      this.sendView();
    }
  }

  private progress(patch: Partial<InstallProgress>, throttle = false) {
    if (!this.installing) return;
    Object.assign(this.installing, patch);
    const now = Date.now();
    if (throttle && now - this.lastProgress < 250) return;
    this.lastProgress = now;
    this.sendView();
  }
  private lastProgress = 0;

  private async installBinary(target: BinaryTarget, tmp: string): Promise<LaunchSpec> {
    const url = new URL(target.archive);
    if (url.protocol !== "https:") throw new Error("Refusing to download over plain HTTP");
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
    const total = Number(res.headers.get("content-length")) || null;
    const name = path.basename(url.pathname);
    const archiveKind = archiveKindOf(name);
    const file = path.join(tmp, archiveKind === "raw" ? path.basename(target.cmd) : `download-${name}`);
    const hash = new Bun.CryptoHasher("sha256");
    const out = Bun.file(file).writer();
    let received = 0;
    this.progress({ total });
    for await (const chunk of res.body) {
      hash.update(chunk);
      out.write(chunk);
      received += chunk.length;
      this.progress({ received }, true);
    }
    await out.end();
    this.progress({ phase: "verifying", received });
    if (target.sha256 && hash.digest("hex") !== target.sha256.toLowerCase()) {
      throw new Error("The download didn't match the registry's checksum");
    }
    if (archiveKind !== "raw") {
      this.progress({ phase: "extracting" });
      // bsdtar (macOS, Windows) reads zip too; GNU tar on Linux doesn't.
      if (archiveKind === "zip" && process.platform === "linux") await run(["unzip", "-q", "-o", file, "-d", tmp]);
      else await run(["tar", "-xf", file, "-C", tmp]);
      await fs.rm(file);
    }
    const cmd = path.resolve(tmp, target.cmd);
    if (!cmd.startsWith(tmp + path.sep)) throw new Error("The agent's command points outside its folder");
    await fs.chmod(cmd, 0o755).catch(() => {});
    // Archives sometimes ship a JS entry point rather than a binary.
    const spec = await launchForScript(cmd, target.args ?? [], target.env ?? {});
    const rel = (p: string) => (p.startsWith(tmp + path.sep) ? DIR + p.slice(tmp.length) : p);
    return { ...spec, cmd: rel(spec.cmd), args: spec.args.map(rel) };
  }

  /** `optional: false` leaves out optional dependencies (an adapter's bundled CLI). */
  private async installNpm(npx: NpxDist, tmp: string, { optional = true } = {}): Promise<LaunchSpec> {
    await Bun.write(path.join(tmp, "package.json"), JSON.stringify({ private: true }));
    // Lifecycle scripts don't run (Bun's default for untrusted packages);
    // every npm agent we offer was tested to work without them.
    await run([process.execPath, "add", "--no-summary", ...(optional ? [] : ["--omit=optional"]), npx.package], {
      cwd: tmp,
      env: { ...BUN_ENV, BUN_INSTALL_CACHE_DIR: BUN_CACHE },
      onOutput: (line) => this.progress({ detail: line.slice(0, 200) }, true),
    });
    const bin = await npmBin(tmp, npx.package);
    const spec = await launchForScript(bin, npx.args ?? [], npx.env ?? {});
    const rel = (p: string) => (p.startsWith(tmp + path.sep) ? DIR + p.slice(tmp.length) : p);
    return { ...spec, cmd: rel(spec.cmd), args: spec.args.map(rel) };
  }

  view() {
    const card = (a: RegistryAgent) => {
      const how = howToInstall(a);
      const inst = this.installed.get(a.id);
      const local = this.local.get(a.id);
      // How it's installed: Eyepatch's managed copy, or the user's own (maybe through our adapter).
      const mode = local || inst?.adapterFor ? "existing" : inst ? "managed" : null;
      return {
        id: a.id,
        name: a.name,
        description: a.description ?? null,
        icon: a.icon ?? null,
        website: a.website ?? a.repository ?? null,
        version: a.version,
        installedVersion: local ? "existing" : inst ? registryVersion(inst.version) : null,
        mode,
        command: local ? [local.cmd, ...local.args].map(quoteArg).join(" ") : (inst?.adapterFor ?? null),
        kind: "binary" in how ? "download" : "npx" in how ? "npm" : null,
        unavailable: (NO_MANAGED_COPY[a.id] ? notSupported(a) : "reason" in how ? how.reason : null) as string | null,
      };
    };
    const byFeatured = (a: RegistryAgent) => {
      const i = FEATURED.indexOf(a.id);
      return i < 0 ? FEATURED.length : i;
    };
    const list = [...this.registry]
      .filter((a) => !HIDDEN[a.id] || this.isInstalled(a.id))
      .sort((a, b) => byFeatured(a) - byFeatured(b) || a.name.localeCompare(b.name))
      .map((a) => ({ ...card(a), featured: FEATURED.includes(a.id) }));
    // Keep an installed agent pickable even if it left the registry.
    for (const id of this.installedIds()) {
      if (id === CUSTOM || list.some((a) => a.id === id)) continue;
      const inst = this.installed.get(id);
      const local = this.local.get(id);
      list.push({
        id, name: id, description: null, icon: null, website: null, version: inst?.version ?? "existing",
        installedVersion: inst ? registryVersion(inst.version) : "existing",
        mode: local || inst?.adapterFor ? "existing" : "managed",
        command: local ? [local.cmd, ...local.args].map(quoteArg).join(" ") : (inst?.adapterFor ?? null),
        kind: null, unavailable: null, featured: false,
      });
    }
    return {
      defaultAgent: this.defaultId,
      custom: this.custom,
      agentsDir: AGENTS_DIR.startsWith(os.homedir() + path.sep) ? "~" + AGENTS_DIR.slice(os.homedir().length) : AGENTS_DIR,
      list,
      adding: this.adding,
      installing: this.installing,
      installError: this.installError,
      registryError: this.registry.length ? null : this.registryError,
    };
  }

  sendView() {
    this.send({ type: "agents", agents: this.view() });
  }
}
