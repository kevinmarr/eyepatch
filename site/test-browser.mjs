// Run against npm run dev. Chrome supplies the H.264 decoder for the launch film.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ baseURL: "http://localhost:8787", viewport: { width: 1366, height: 810 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", event => {
    if (event.type() === "error") errors.push(event.text());
  });
  // Don't alter the tester's clipboard, send feedback or contact Turnstile.
  await page.addInitScript(() => {
    navigator.clipboard.writeText = async text => { window.copied = text; };
  });
  await page.route("https://challenges.cloudflare.com/**", route => route.fulfill({ contentType: "text/javascript", body: "" }));
  const media = [];
  page.on("request", req => { if (req.resourceType() === "media") media.push(req.url()); });
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  const film = page.locator("video");
  assert.ok(await film.evaluate(v => v.paused));
  assert.deepEqual(media, []);
  const watch = page.locator(".watch");
  await watch.click();
  await page.waitForFunction(() => document.querySelector("video").currentTime > .1);
  assert.ok(await film.evaluate(v => !v.muted && v.volume > 0));
  // Exercise Chrome's native timeline, including a seek past the initial buffer.
  const box = await film.boundingBox();
  const timeline = box.y + box.height - 20;
  const seeked = fraction => page.waitForFunction(target => {
    const video = document.querySelector("video");
    return !video.seeking && Math.abs(video.currentTime / video.duration - target) < .05;
  }, fraction);
  await page.mouse.click(box.x + box.width * .7, timeline);
  await seeked(.7);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .25, timeline, { steps: 8 });
  await page.mouse.up();
  await seeked(.25);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelector("video").paused);
  assert.ok(await watch.evaluate(a => a === document.activeElement));
  const center = (id, offset = 0) => page.locator(id).evaluate((el, offset) => {
    const box = el.getBoundingClientRect();
    window.scrollBy(0, box.top + box.height / 2 - innerHeight / 2 + offset);
  }, offset);
  const trail = page.locator(".trail img");
  const sponsored = page.locator(".sponsored");
  const copy = page.locator(".copy");
  const wiki = page.locator(".night");
  assert.ok(await sponsored.isVisible());
  assert.ok(!await copy.isVisible());
  // One example should have the viewport to itself while it transforms.
  const spacing = await page.locator(".window").evaluateAll(windows =>
    windows.slice(1).map((el, i) => (el.getBoundingClientRect().top - windows[i].getBoundingClientRect().top) / innerHeight));
  assert.ok(spacing.every(distance => distance > .75 && distance < 1));
  await center("#search", -160);
  await page.waitForFunction(() => {
    const offset = Number(document.querySelector(".strike path").style.strokeDashoffset);
    return offset > .7 && offset < .9;
  });
  await center("#search");
  await page.waitForFunction(() => {
    const offset = Number(document.querySelector(".strike path").style.strokeDashoffset);
    return offset > .2 && offset < .32;
  });
  const start = await trail.evaluate(img => img.style.transform);
  await center("#calendar");
  await sponsored.waitFor({ state: "hidden" });
  await page.locator(".slot").nth(1).waitFor({ state: "visible" });
  assert.ok(!await copy.isVisible());
  await center("#calendar", 153);
  await copy.waitFor({ state: "visible" });
  await page.locator(".slot").first().click();
  await copy.click();
  assert.equal(await page.evaluate(() => window.copied), "I’m free at these times (PT)\nTuesday, 1–2 PM\nWednesday, 11 AM–noon");
  await page.locator(".slot").nth(1).click();
  await page.locator(".slot").nth(2).click();
  assert.ok(await copy.isDisabled());
  await center("#wiki");
  await page.waitForFunction(() => {
    const el = document.querySelector("#wiki");
    const fraction = parseFloat(el.style.getPropertyValue("--radius")) / el.offsetWidth;
    return fraction > .48 && fraction < .6;
  });
  assert.notEqual(await trail.evaluate(img => img.style.transform), start);
  await center("#wiki", 260);
  await page.waitForFunction(() => {
    const el = document.querySelector("#wiki");
    return parseFloat(el.style.getPropertyValue("--radius")) > el.offsetWidth;
  });
  await center("#search", -260);
  await sponsored.waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector(".strike path").style.strokeDashoffset === "1");
  assert.ok(!await copy.isVisible());
  await page.locator("summary").first().click();
  assert.ok(await page.locator("details").first().evaluate(d => d.open));
  await page.getByRole("button", { name: "Credits" }).click();
  assert.ok(await page.getByRole("dialog").isVisible());
  await page.keyboard.press("Escape");
  assert.ok(!await page.getByRole("dialog").isVisible());
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await page.evaluate(() => document.fonts.ready);
  assert.ok(!await trail.isVisible());
  assert.ok(!await sponsored.isVisible());
  assert.ok(await copy.isVisible());
  assert.ok(await film.evaluate(v => v.paused));
  for (const width of [320, 375, 430, 600, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth), `overflow at ${width}`);
    assert.ok(await wiki.evaluate(el => el.scrollHeight <= el.clientHeight + 1), `wiki clipped at ${width}`);
  }
  await page.getByText("Privacy", { exact: true }).click();
  await page.getByText("Eyepatch privacy policy", { exact: true }).waitFor();
  await page.getByRole("link", { name: "Help", exact: true }).click();
  const topics = await page.locator("main li a").evaluateAll(links => links.map(link => link.pathname));
  assert.ok(topics.includes("/docs/backup-and-sync"));
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    let policy;
    for (const path of ["/docs", "/privacy", ...topics]) {
      assert.equal((await page.goto(path)).status(), 200);
      await page.evaluate(() => document.fonts.ready);
      assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth), `${path} overflow at ${width}`);
      if (path === "/docs") continue;
      const layout = await page.locator("article").evaluate(article => {
        const type = ["h1", "h2", "p"].map(selector => {
          const style = getComputedStyle(article.querySelector(selector));
          return [style.fontSize, style.fontWeight, style.lineHeight, style.letterSpacing, style.color];
        });
        return [article.offsetWidth, ...type];
      });
      if (path === "/privacy") policy = layout;
      else assert.deepEqual(layout, policy, `${path} should share the privacy page's reading layout`);
    }
  }
  await page.locator("article .back").click();
  await page.locator('a[href="/docs/selecting-elements"]').click();
  await page.locator('a[href="/docs/using-images"]').click();
  await page.locator("article h2 a").first().click();
  assert.ok(new URL(page.url()).hash);
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const path of ["/", "/docs", topics[0], "/privacy", "/feedback", "/uninstalled"]) {
      await page.goto(path);
      const background = await page.locator("html").evaluate(el => getComputedStyle(el).backgroundColor);
      const paper = colorScheme === "dark" ? "rgb(22, 22, 22)" : "rgb(255, 255, 255)";
      assert.equal(background, path === "/" ? "rgb(250, 249, 246)" : paper, path);
      if (path === "/feedback" || path === "/uninstalled") {
        assert.equal(await page.locator("button.primary").evaluate(el => getComputedStyle(el).fontSize), "14.5px");
      }
      assert.equal(await page.locator("h1").first().evaluate(el => getComputedStyle(el).fontWeight),
        path === "/" ? "560" : "600", path);
    }
  }
  await page.goto("/feedback?v=1.2.3");
  assert.equal(await page.locator("[name=version]").inputValue(), "1.2.3");
  await page.getByText("Send", { exact: true }).click();
  assert.ok(await page.getByText("Write a message first.").isVisible());
  await page.goto("/uninstalled?os=mac");
  assert.equal(await page.locator(".os").count(), 1);
  await page.getByLabel("Other", { exact: true }).check();
  assert.ok(await page.locator(".other").isVisible());
  await page.getByRole("button", { name: "Copy" }).click();
  assert.match(await page.evaluate(() => window.copied), /Library\/Application/);
  await page.locator('a[href="/docs/uninstall"]').click();
  await page.locator("#linux + p + pre button").click();
  assert.equal(await page.evaluate(() => window.copied), "~/.local/share/eyepatch/eyepatch-agent-bridge uninstall");
  assert.deepEqual(errors, []);
  console.log("Homepage, video, demos, credits, help, privacy and forms: ok");
} finally {
  await browser.close();
}
