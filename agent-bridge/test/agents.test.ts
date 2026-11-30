import { expect, test } from "bun:test";

test("an existing installation is found on the PATH, checked, launched and removed", async () => {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const os = await import("node:os");
  const { HOME } = await import("../src/config.ts");
  const { AgentManager } = await import("../src/agents.ts");
  const { ensureModsDir } = await import("../src/mods.ts");
  await ensureModsDir();
  // A hand-installed agent on the PATH that only speaks ACP when started with --acp.
  const bin = await fs.mkdtemp(path.join(os.tmpdir(), "eyepatch-bin-"));
  const cmd = path.join(bin, "eyepatch-fake-agent");
  await fs.writeFile(cmd, `#!/bin/sh\n[ "$1" = "--acp" ] || exit 2\nexec "${process.execPath}" "${import.meta.dir}/fake-agent.ts"\n`, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  // Registry entries for it (the real registry isn't fetched in tests): one with the right arguments, one without.
  const npx = (args: string[]) => ({ npx: { package: "eyepatch-fake-agent@1.0.0", args } });
  const agents = [
    { id: "fake", name: "Fake Agent", version: "1.0.0", repository: "https://example.com/fake", distribution: npx(["--acp"]) },
    { id: "fake-wrong", name: "Wrong Agent", version: "1.0.0", distribution: npx(["--nope"]) },
  ];
  await fs.writeFile(path.join(HOME, "registry.json"), JSON.stringify({ agents }));
  // A managed copy installed earlier, which using the existing installation replaces.
  const managed = path.join(HOME, "agents", "fake", "1.0.0");
  await fs.mkdir(managed, { recursive: true });
  await fs.writeFile(path.join(managed, ".eyepatch-install.json"), JSON.stringify({ id: "fake", version: "1.0.0", launch: { cmd: "/bin/false", args: [], env: {} } }));
  const m = new AgentManager(() => {});
  await m.init();

  const details = await m.inspect("fake");
  expect(details?.existing.found).toBe(cmd);
  expect(details?.existing.command).toBe("eyepatch-fake-agent --acp");
  expect(details?.existing.docs).toBe("https://example.com/fake");
  expect(details?.managed.available).toBe(true);

  expect(await m.useExisting("fake")).toBe(true);
  expect(m.defaultId).toBe("fake");
  expect(m.launchSpec("fake")).toMatchObject({ cmd, args: ["--acp"] });
  const card = m.view().list.find((a) => a.id === "fake");
  expect([card?.mode, card?.installedVersion]).toEqual(["existing", "existing"]);
  // The managed copy is deleted when the agent next starts.
  await m.markRunning("fake");
  await m.pruneOldVersions("fake");
  expect(await Bun.file(path.join(managed, ".eyepatch-install.json")).exists()).toBe(false);

  expect(await m.useExisting("fake-wrong")).toBe(false);
  expect(m.view().adding?.error).toBe("ACP connect error. Try updating Wrong Agent.");
  m.clearAdding();

  await m.remove("fake");
  expect(m.isInstalled("fake")).toBe(false);
  await fs.rm(bin, { recursive: true, force: true });
}, 30_000);

test("archiveSize reads a zip's or .tar.gz's unpacked size without downloading it", async () => {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const os = await import("node:os");
  const { archiveSize } = await import("../src/agents.ts");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "eyepatch-archive-"));
  await fs.mkdir(path.join(dir, "agent"));
  await fs.writeFile(path.join(dir, "agent", "a.txt"), "a".repeat(300_000)); // compresses to almost nothing
  await fs.writeFile(path.join(dir, "agent", "b.txt"), "b".repeat(200_000));
  for (const cmd of [["zip", "-qr", "agent.zip", "agent"], ["tar", "-czf", "agent.tar.gz", "agent"], ["tar", "-cjf", "agent.tar.bz2", "agent"]]) {
    expect(await Bun.spawn(cmd, { cwd: dir }).exited).toBe(0);
  }
  const ranges: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const file = Bun.file(path.join(dir, path.basename(new URL(req.url).pathname)));
      const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.get("range") ?? "");
      if (!range) return new Response(req.method === "HEAD" ? null : file, { headers: { "content-length": String(file.size) } });
      ranges.push(range[0]);
      return new Response(file.slice(Number(range[1]), Number(range[2]) + 1), { status: 206 });
    },
  });
  try {
    const url = (name: string) => `http://localhost:${server.port}/${name}`;
    expect(await archiveSize(url("agent.zip"))).toBe(500_000);
    // A tar's size: the files plus 512-byte headers and padding.
    const tar = (await archiveSize(url("agent.tar.gz")))!;
    expect(tar).toBeGreaterThanOrEqual(500_000);
    expect(tar).toBeLessThan(520_000);
    expect(ranges.length).toBe(3); // the zip's end and central directory, the gzip's last 4 bytes
    // Anything else: a guess from the download's size.
    const bz2 = Bun.file(path.join(dir, "agent.tar.bz2")).size;
    expect(await archiveSize(url("agent.tar.bz2"))).toBe(Math.round(bz2 * 2.6));
  } finally {
    server.stop(true);
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("an existing installation uses the agent's own command, ACP arguments and docs where they differ from the registry's", async () => {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const { HOME } = await import("../src/config.ts");
  const { AgentManager } = await import("../src/agents.ts");
  const agents = [
    { id: "qwen-code", name: "Qwen Code", version: "1", website: "https://example.com/qwen", distribution: { npx: { package: "@qwen-code/qwen-code@1", args: ["--acp", "--experimental-skills"] } } },
    { id: "sigit", name: "siGit", version: "1", website: "https://example.com/sigit", distribution: { binary: { "darwin-aarch64": { archive: "https://example.com/s.tar.gz", cmd: "./sigit" } } } },
    { id: "fast-agent", name: "fast-agent", version: "1", distribution: { uvx: { package: "fast-agent-acp==1", args: ["-x"] } } },
  ];
  await fs.writeFile(path.join(HOME, "registry.json"), JSON.stringify({ agents }));
  const m = new AgentManager(() => {});
  await m.init();
  const qwen = (await m.inspect("qwen-code"))!.existing;
  expect([qwen.command, qwen.looksFor[0], qwen.docs]).toEqual(["qwen --acp", "qwen", "https://qwenlm.github.io/qwen-code-docs/en/users/integration-zed/"]);
  expect((await m.inspect("sigit"))!.existing.command).toBe("sigit --acp");
  expect((await m.inspect("fast-agent"))!.existing.command).toBe("fast-agent-acp -x");
}, 30_000);
