import { expect, test } from "bun:test";

test("agents Eyepatch can't run are hidden; others say why they're unavailable", async () => {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const { HOME } = await import("../src/config.ts");
  const { AgentManager } = await import("../src/agents.ts");
  // The real registry isn't fetched in tests.
  const agents = [
    { id: "nova", name: "Nova", version: "1.0.0", distribution: { npx: { package: "nova@1.0.0" } } },
    { id: "py", name: "Py Agent", version: "1.0.0", distribution: { uvx: { package: "py-agent" } } },
    { id: "elsewhere", name: "Elsewhere", version: "1.0.0", distribution: { binary: { "plan9-mips": { archive: "https://example.com/a.zip", cmd: "a" } } } },
  ];
  await fs.writeFile(path.join(HOME, "registry.json"), JSON.stringify({ agents }));
  const m = new AgentManager(() => {});
  await m.init();
  const list = m.view().list;
  expect(list.some((a) => a.id === "nova")).toBe(false);
  expect(list.find((a) => a.id === "py")?.unavailable).toBe("Not supported for Py Agent");
  expect(list.find((a) => a.id === "elsewhere")?.unavailable).toBe("Not available for this OS/CPU");
});
