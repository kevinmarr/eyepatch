// eyepatch.dev/feedback: a form whose messages are emailed to us.
// eyepatch.dev/uninstall-agent-bridge: what Chrome opens after Eyepatch is
// removed, saying how to uninstall Eyepatch Agent Bridge too.

const MAX_MESSAGE = 5000;
const FALLBACK = "Couldn't send it. Try again, or email support@eyepatch.dev.";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/feedback" || url.pathname === "/feedback/") {
      if (request.method === "POST") return submit(request, env, url).catch((e) => {
        console.error("feedback:", e);
        return json({ error: FALLBACK }, 500);
      });
      if (request.method === "GET" || request.method === "HEAD") return page(request, env, url);
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD, POST" } });
    }
    if (url.pathname === "/uninstall-agent-bridge" || url.pathname === "/uninstall-agent-bridge/") {
      if (request.method === "GET" || request.method === "HEAD") return uninstallPage(request, env, url);
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    // The page's links to Settings: Eyepatch redirects this address to its
    // Settings page (a web page can't link to it), so it's only reached
    // without Eyepatch installed.
    if (url.pathname === "/uninstall-agent-bridge/settings") {
      if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
      const asset = await env.ASSETS.fetch(new Request(new URL("/uninstall-agent-bridge-settings.html", url), { method: "GET" }));
      return withHeaders(new Response(request.method === "HEAD" ? null : asset.body, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } }));
    }
    const res = await env.ASSETS.fetch(request);
    return withHeaders(res);
  },
};

const CSP = [
  "default-src 'none'",
  "script-src 'self' https://challenges.cloudflare.com",
  "frame-src https://challenges.cloudflare.com",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

function withHeaders(res, extra = {}) {
  const out = new Response(res.body, res);
  out.headers.set("Content-Security-Policy", CSP);
  out.headers.set("X-Content-Type-Options", "nosniff");
  out.headers.set("Referrer-Policy", "no-referrer");
  for (const [k, v] of Object.entries(extra)) out.headers.set(k, v);
  return out;
}

/** The form, with Turnstile's public key filled in. */
async function page(request, env, url) {
  const asset = await env.ASSETS.fetch(new Request(new URL("/feedback.html", url), { method: "GET" }));
  const html = (await asset.text()).replace("{{TURNSTILE_SITE_KEY}}", escapeAttr(env.TURNSTILE_SITE_KEY ?? ""));
  return withHeaders(new Response(request.method === "HEAD" ? null : html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } }));
}

/**
 * The uninstall page. The extension's link says which system it's on
 * (?os=win, mac, linux or cros: chrome.runtime.getPlatformInfo), and only
 * Windows has another way to uninstall.
 */
export async function uninstallPage(request, env, url) {
  const asset = await env.ASSETS.fetch(new Request(new URL("/uninstall-agent-bridge.html", url), { method: "GET" }));
  let html = await asset.text();
  if (url.searchParams.get("os") === "win") html = html.replace(/<!--\/?windows-->/g, "");
  else html = html.replace(/<!--windows-->[\s\S]*?<!--\/windows-->\s*/g, "");
  return withHeaders(new Response(request.method === "HEAD" ? null : html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } }));
}

const json = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function submit(request, env, url) {
  // Only this page's own form.
  const origin = request.headers.get("Origin");
  if (origin && origin !== url.origin) return json({ error: "Not allowed." }, 403);

  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const { success } = await env.FEEDBACK_LIMIT.limit({ key: ip });
  if (!success) return json({ error: "Too many messages. Try again in a minute." }, 429);

  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: FALLBACK }, 400);
  }
  const message = String(form.get("message") ?? "").replace(/\r\n?/g, "\n").trim();
  const email = String(form.get("email") ?? "").trim();
  const version = String(form.get("version") ?? "");
  if (!message) return json({ error: "Write a message first." }, 400);
  if (message.length > MAX_MESSAGE) return json({ error: `Keep it under ${MAX_MESSAGE} characters.` }, 400);
  if (email && (email.length > 254 || !/^[^\s@<>",]+@[^\s@<>",]+\.[^\s@<>",]+$/.test(email))) {
    return json({ error: "That email address doesn't look right." }, 400);
  }

  if (!(await isHuman(String(form.get("cf-turnstile-response") ?? ""), ip, env))) {
    return json({ error: "Couldn't check that you're not a bot. Reload the page and try again." }, 403);
  }

  const details = [
    `Eyepatch: ${/^\d+(\.\d+){0,3}$/.test(version) ? version : "unknown"}`,
    `Browser: ${request.headers.get("User-Agent") ?? "unknown"}`,
    `Reply to: ${email || "(no email given)"}`,
  ];
  await env.EMAIL.send({
    from: { email: env.FEEDBACK_FROM, name: "Eyepatch feedback" },
    to: env.FEEDBACK_TO,
    ...(email && { replyTo: email }),
    subject: `Feedback: ${subjectLine(message)}`,
    text: `${message}\n\n--\n${details.join("\n")}\n`,
  });
  return json({ ok: true });
}

/** Turnstile's verdict on the form's token. */
async function isHuman(token, ip, env) {
  if (!token || !env.TURNSTILE_SECRET) return false;
  const body = new FormData();
  body.set("secret", env.TURNSTILE_SECRET);
  body.set("response", token);
  body.set("remoteip", ip);
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
  const out = await res.json().catch(() => ({}));
  return out.success === true;
}

/** The message's first line, short and on one line. */
export function subjectLine(message) {
  const line = message.split(/\r?\n/).find((l) => l.trim())?.trim() ?? "";
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
}

const escapeAttr = (s) => s.replace(/[&"<>]/g, (c) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[c]);
