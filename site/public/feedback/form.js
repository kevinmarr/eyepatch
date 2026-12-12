// Sends the form without leaving the page.
const form = document.getElementById("form");
const error = document.getElementById("error");
const done = document.getElementById("done");
const button = form.querySelector("button");
const widget = form.querySelector(".cf-turnstile");
const FALLBACK = "Couldn't send it. Try again, or email support@eyepatch.dev.";

// The extension's link says which version it is: ?v=0.2.1
const v = new URLSearchParams(location.search).get("v");
if (v && /^\d+(\.\d+){0,3}$/.test(v)) form.elements.version.value = v;

function showError(text) {
  error.textContent = text;
  error.hidden = false;
}

// On the uninstalled page, "Other" opens a box for the reason.
const other = form.querySelector(".other");
if (other) form.addEventListener("change", (e) => {
  if (e.target.name !== "reason") return;
  other.hidden = e.target.value !== "other";
  if (!other.hidden) other.focus();
});

// Turnstile runs only when Send is pressed, and shows itself, just above
// Send, only when it needs a click. Its script loads first (both are defer).
let challenge = null;
const widgetId = window.turnstile?.render(widget, {
  sitekey: widget.dataset.sitekey,
  appearance: "interaction-only",
  execution: "execute",
  size: "flexible",
  callback: (token) => challenge?.resolve(token),
  "error-callback": () => {
    challenge?.reject(new Error("turnstile"));
    return true; // handled: don't let Turnstile log it
  },
});
// It takes no room until then, so the gap above it goes only while it shows.
new ResizeObserver(() => widget.classList.toggle("shown", widget.offsetHeight > 0)).observe(widget);

function verify() {
  if (widgetId === undefined) return Promise.reject(new Error("turnstile"));
  const token = window.turnstile.getResponse(widgetId);
  if (token) return Promise.resolve(token);
  return new Promise((resolve, reject) => {
    challenge = { resolve, reject };
    window.turnstile.execute(widgetId);
  }).finally(() => { challenge = null; });
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  error.hidden = true;
  const reason = form.elements.reason;
  if (reason && !reason.value) return showError("Pick one first.");
  if ((!reason || reason.value === "other") && !form.elements.message.value.trim()) {
    return showError(reason ? "Say a little more first." : "Write a message first.");
  }
  button.disabled = true;
  button.textContent = "Sending…";
  try {
    await verify();
    const res = await fetch("/feedback", { method: "POST", body: new FormData(form), headers: { Accept: "application/json" } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return showError(body.error || FALLBACK);
    form.hidden = true;
    done.hidden = false;
    document.getElementById("alt").hidden = true;
  } catch {
    showError(FALLBACK);
  } finally {
    // A Turnstile token works once.
    if (!form.hidden && widgetId !== undefined) window.turnstile.reset(widgetId);
    button.disabled = false;
    button.textContent = "Send";
  }
});
