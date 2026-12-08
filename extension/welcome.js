import { fillIcons, mark } from "./icons.js";

fillIcons();
document.getElementById("mark").outerHTML = mark({ size: 40 });
document.getElementById("panel-mark").outerHTML = mark({ size: 18 });

// Setup loads on its own, so the demo plays even if setup can't (outside Chrome, say).
const setup = import("./welcome-setup.js");
document.getElementById("start").addEventListener("click", async () => (await setup).start());

const demo = document.getElementById("demo");
const thread = demo.querySelector(".d-thread");
const typed = demo.querySelector(".d-typed");

// Each request builds on the page the last one left.
const REQUESTS = ["Hide all ads on this site", "Make recipes easier to read", "Add a button that copies the recipe"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The thread fills from the top and, like the side panel, follows the newest message once it's full.
function add(cls, html = "") {
  const el = thread.appendChild(Object.assign(document.createElement("div"), { className: cls, innerHTML: html }));
  thread.scrollTop = thread.scrollHeight;
  return el;
}
const reply = () => add("d-reply", "<span style='width:90%'></span><span style='width:60%'></span>");

function reset() {
  demo.classList.remove("mod-1", "mod-2", "mod-3", "target-1", "typing", "has-text");
  thread.replaceChildren();
  typed.textContent = "";
}

async function request(text, n) {
  demo.classList.add("typing");
  await sleep(300);
  demo.classList.add("has-text");
  for (const ch of text) {
    typed.textContent += ch;
    await sleep(ch === " " ? 70 : 38 + Math.random() * 40);
  }
  await sleep(500);

  typed.textContent = "";
  demo.classList.remove("typing", "has-text");
  add("d-msg").textContent = text;
  const working = add("d-working", "<i></i><i></i><i></i>");
  if (n === 1) setTimeout(() => demo.classList.add("target-1"), 500);
  await sleep(1800);

  working.remove();
  demo.classList.remove("target-1");
  demo.classList.add(`mod-${n}`);
  reply();
  await sleep(1300);
}

// ?step=2 holds the page as two requests leave it (for checking a step).
const held = Number(new URLSearchParams(location.search).get("step"));

if (held || matchMedia("(prefers-reduced-motion: reduce)").matches) {
  REQUESTS.slice(0, held || REQUESTS.length).forEach((text, i) => {
    add("d-msg").textContent = text;
    reply();
    demo.classList.add(`mod-${i + 1}`);
  });
} else {
  (async () => {
    // The demo stops once setup starts.
    while (!document.getElementById("intro").hidden) {
      reset();
      demo.classList.remove("fading");
      await sleep(900);
      for (const [i, text] of REQUESTS.entries()) await request(text, i + 1);
      await sleep(2000); // the finished page holds a little longer
      demo.classList.add("fading");
      await sleep(500);
    }
  })();
}
