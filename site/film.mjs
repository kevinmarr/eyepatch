// The small encode fits the Workers asset limit. With Stream configured the
// page uses that URL directly, so the deploy doesn't need a Git LFS checkout.
import { execFileSync } from "node:child_process";
import { copyFile, readFile, stat } from "node:fs/promises";

const html = await readFile("dist/index.html", "utf8");
if (html.includes('src="/film.mp4"')) {
  const path = "store-assets/video/Eyepatch-Preview-1080p30.mp4";
  const film = `../${path}`;
  // Builds can start with just a Git LFS pointer. Fetch only the site's encode.
  if ((await stat(film)).size < 1024) {
    execFileSync("git", ["lfs", "pull", `--include=${path}`], { cwd: "..", stdio: "inherit" });
    if ((await stat(film)).size < 1024) throw new Error("Could not fetch the film. Check Git LFS or set PUBLIC_FILM_URL.");
  }
  await copyFile(film, "dist/film.mp4");
}
