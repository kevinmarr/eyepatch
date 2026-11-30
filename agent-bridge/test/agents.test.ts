import { expect, test } from "bun:test";
import { splitCommand } from "../src/agents.ts";

test("splitCommand splits words and keeps quoted ones together", () => {
  expect(splitCommand("gemini --experimental-acp")).toEqual(["gemini", "--experimental-acp"]);
  expect(splitCommand(`  "/Applications/My Agent/agent" --acp 'a b'  `)).toEqual(["/Applications/My Agent/agent", "--acp", "a b"]);
  expect(splitCommand(`node "" x`)).toEqual(["node", "", "x"]);
  expect(() => splitCommand(`agent "oops`)).toThrow();
});

test("an existing installation can be used, launched and removed", async () => {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const { HOME } = await import("../src/config.ts");
  const { AgentManager } = await import("../src/agents.ts");
  const { ensureModsDir } = await import("../src/mods.ts");
  await ensureModsDir();
  // A registry entry for the fake agent (the real registry isn't reachable in tests).
  const entry = { id: "fake", name: "Fake Agent", version: "1.0.0", repository: "https://example.com/fake", distribution: { npx: { package: "eyepatch-no-such-package-xyz", args: ["--acp"] } } };
  await fs.writeFile(path.join(HOME, "registry.json"), JSON.stringify({ agents: [entry] }));
  const m = new AgentManager(() => {});
  await m.init();

  const details = await m.inspect("fake");
  expect(details?.existing.found).toBeNull();
  expect(details?.existing.command).toBe("eyepatch-no-such-package-xyz --acp");
  expect(details?.existing.docs).toBe("https://example.com/fake");
  expect(details?.managed.available).toBe(true);

  const fake = `${import.meta.dir}/fake-agent.ts`;
  expect(await m.useExisting("fake", `bun "${fake}"`)).toBe(true);
  expect(m.defaultId).toBe("fake");
  expect(m.launchSpec("fake")?.args).toEqual([fake]);
  const card = m.view().list.find((a) => a.id === "fake");
  expect([card?.mode, card?.installedVersion]).toEqual(["existing", "existing"]);

  expect(await m.useExisting("fake", "no-such-agent-command --acp")).toBe(false);
  expect(m.view().adding?.error).toContain("Couldn’t find");
  m.clearAdding();

  await m.remove("fake");
  expect(m.isInstalled("fake")).toBe(false);
}, 30_000);
