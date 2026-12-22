// Run with Node from any directory. All requests, including the embedded
// Eyepatch panels, resolve to files in this checkout.
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = new URL("../", import.meta.url);
const origin = "http://eyepatch.test";
const viewport = { width: 1280, height: 800 };
const demoModules = ["/extension/demo-chat.js", "/extension/demo-settings.js"];

async function prepare(page, number) {
  await page.evaluate(async () => {
    const { fillIcons, mark } = await import("/extension/icons.js");
    fillIcons();
    for (const el of document.querySelectorAll("[data-mark]")) el.outerHTML = mark({ size: 25 });
  });
  const panel = page.frames().find((f) => f.parentFrame() === page.mainFrame());
  if (number === 1) await panel.locator(".md").last().waitFor();
  if (number === 4) {
    await panel.addStyleTag({
      content: `
      .page { padding-top: 16px }
      .page > :not(#mods-section) { display: none }
      body { overflow: hidden }
    `,
    });
    const toggle = panel.getByRole("switch", { name: "Reading mode" });
    await toggle.waitFor();
    // Demo mode has no access to Chrome's favicon cache.
    await panel.evaluate(() => {
      const icons = { "calendar.google.com": "calendar.png", "google.com": "google.ico", "wikipedia.org": "wikipedia.ico" };
      for (const label of document.querySelectorAll(".site-label")) {
        const img = new Image(16, 16);
        img.className = "favicon";
        img.src = "/store-assets/source/sites/" + icons[label.title];
        label.querySelector("svg").replaceWith(img);
      }
    });
    const box = await toggle.boundingBox();
    await page.locator("#hand").evaluate((hand, box) => {
      hand.style.left = box.x + box.width - 14 + "px";
      hand.style.top = box.y + box.height - 10 + "px";
    }, box);
  }
  if (number === 5) {
    // Every AI is installed here, so the menu is the complete list: drop the
    // current-AI check and fit the menu to its names.
    await panel.addStyleTag({ content: "#agent-menu { width: max-content; min-width: 0 } #agent-menu .check { display: none }" });
    await panel.locator("#agent").click();
    await page.mouse.move(10, 10);
    // Crop to the open menu, keeping its real dimensions and corner radius.
    const menu = await panel.locator("#agent-menu").evaluate(async (el) => {
      await document.fonts.ready;
      // Whole pixels, so the panel behind can't show through at the edge once scaled.
      el.style.width = Math.ceil(el.getBoundingClientRect().width) + "px";
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height, radius: parseFloat(getComputedStyle(el).borderRadius) };
    });
    await page.evaluate(({ x, y, width, height, radius }) => {
      // As tall as the slide's margins allow, right edge on the margin.
      const scale = 640 / height;
      Object.assign(document.querySelector(".win").style, {
        left: 1215 - width * scale + "px",
        width: width * scale + "px",
        height: height * scale + "px",
        top: (innerHeight - height * scale) / 2 + "px",
        borderRadius: radius * scale + "px",
      });
      Object.assign(document.querySelector("iframe").style, {
        transform: `scale(${scale})`,
        left: -x * scale + "px",
        top: -y * scale + "px",
      });
    }, menu);
  }
  await Promise.all(
    page.frames().map((frame) =>
      frame.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(Array.from(document.images, (img) => img.decode()));
      }),
    ),
  );
}

async function render(browser, slide, number) {
  const page = await browser.newPage({
    viewport: number ? viewport : { width: 440, height: 280 },
    deviceScaleFactor: 1,
    locale: "en-US",
    timezoneId: "America/Los_Angeles",
    colorScheme: number === 4 ? "dark" : "light",
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  try {
    await page.clock.setFixedTime(new Date("2026-12-16T18:48:00Z"));
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || !/^\/(extension|store-assets|site\/public\/art)\//.test(url.pathname)) return route.abort();
      const path = demoModules.includes(url.pathname) && !url.search ? "store-assets/source/demo.js" : url.pathname.slice(1);
      await route.fulfill({ path: fileURLToPath(new URL(path, root)) });
    });
    await page.goto(origin + "/store-assets/" + slide + ".html");
    await prepare(page, number);
    const image = await page.screenshot({ animations: "disabled" });
    if (errors.length) throw new Error(errors.join("\n"));
    return image;
  } finally {
    await page.close();
  }
}

const build = new URL("build/", import.meta.url);
await mkdir(build, { recursive: true });
const browser = await chromium.launch({ channel: "chromium" });
try {
  for (let number = 0; number <= 5; number++) {
    const slide = number ? `screenshot-${number}` : "small-promo-tile";
    const output = new URL(`${slide}.png`, build);
    await writeFile(output, await render(browser, slide, number));
    console.log("Wrote", fileURLToPath(output));
  }
} finally {
  await browser.close();
}
