import { execFileSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const siteDir = resolve(import.meta.dirname, "..");
const distDir = resolve(siteDir, "dist");
const publicDir = resolve(siteDir, "public");
const astroBin = resolve(siteDir, "node_modules", ".bin", process.platform === "win32" ? "astro.cmd" : "astro");

rmSync(distDir, { recursive: true, force: true });

execFileSync(astroBin, ["build"], {
  cwd: siteDir,
  stdio: "inherit",
  env: { ...process.env, ASTRO_TELEMETRY_DISABLED: "1" },
});

if (existsSync(publicDir)) {
  cpSync(publicDir, distDir, { recursive: true });
}
