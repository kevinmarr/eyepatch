// eyepatch.dev/docs: Starlight documentation site (built into dist/docs).
// eyepatch.dev/feedback: a form whose messages are emailed to us.
// eyepatch.dev/uninstalled: what Chrome opens after Eyepatch is removed. The
// same form, asking why, then how to uninstall Eyepatch Agent Bridge too.

const MAX_MESSAGE = 5000;
const FALLBACK = "Couldn't send it. Try again, or email support@eyepatch.dev.";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/docs" || url.pathname.startsWith("/docs/")) {
      return docsResponse(request, env, url);
    }
    if (url.pathname === "/feedback" || url.pathname === "/feedback/") {
      if (request.method === "POST") return submit(request, env, url).catch((e) => {
        console.error("feedback:", e);
        return json({ error: FALLBACK }, 500);
      });
      if (request.method === "GET" || request.method === "HEAD") return page(request, env, url);
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD, POST" } });
    }
    if (url.pathname === "/uninstalled" || url.pathname === "/uninstalled/") {
      if (request.method === "GET" || request.method === "HEAD") return uninstalledPage(request, env, url);
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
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

const DOCS_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join("; ");

const STATIC_EXT_RE = /\.(?:js|mjs|cjs|css|svg|png|jpe?g|webp|gif|ico|woff2?|ttf|json|xml|txt|wasm|pf_meta|pf_index|pf_fragment)$/i;

function withHeaders(res, extra = {}, csp = CSP) {
  const out = new Response(res.body, res);
  out.headers.set("Content-Security-Policy", csp);
  out.headers.set("X-Content-Type-Options", "nosniff");
  out.headers.set("Referrer-Policy", "no-referrer");
  for (const [k, v] of Object.entries(extra)) out.headers.set(k, v);
  return out;
}

export async function docsResponse(request, env, url) {
  if (url.pathname === "/docs") {
    return new Response(null, {
      status: 301,
      headers: {
        Location: `/docs/${url.search}`,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  let res = await env.ASSETS.fetch(request);
  if (res.status === 404 && !STATIC_EXT_RE.test(url.pathname)) {
    const notFound = await env.ASSETS.fetch(new Request(new URL("/docs/404.html", url), { method: "GET" }));
    if (notFound.ok) {
      const body = request.method === "HEAD" ? null : notFound.body;
      res = new Response(body, {
        status: 404,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }
  }
  return withHeaders(res, {}, DOCS_CSP);
}

/** A page with the form, with Turnstile's public key filled in. */
async function formPage(env, url, file) {
  const asset = await env.ASSETS.fetch(new Request(new URL(file, url), { method: "GET" }));
  return (await asset.text()).replace("{{TURNSTILE_SITE_KEY}}", escapeAttr(env.TURNSTILE_SITE_KEY ?? ""));
}

function htmlResponse(request, html) {
  return withHeaders(new Response(request.method === "HEAD" ? null : html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } }));
}

async function page(request, env, url) {
  return htmlResponse(request, await formPage(env, url, "/feedback.html"));
}

/** Systems the uninstalled page has steps for, as chrome.runtime.getPlatformInfo names them. */
const SYSTEMS = ["mac", "win", "linux"];

/**
 * The uninstalled page. The extension's link says which system it's on
 * (?os=), and the page keeps only that one's steps for uninstalling
 * Eyepatch Agent Bridge. Without one it knows (cros, or no link), all of them.
 */
export async function uninstalledPage(request, env, url) {
  let html = await formPage(env, url, "/uninstalled.html");
  const os = url.searchParams.get("os");
  if (SYSTEMS.includes(os)) {
    for (const other of SYSTEMS.filter((s) => s !== os)) html = html.replace(new RegExp(`\\s*<!--os:${other}-->[\\s\\S]*?<!--/os:${other}-->`), "");
    html = html.replace("<body>", '<body class="one-os">');
  }
  html = html.replace(/<!--\/?os:\w+-->/g, "");
  return htmlResponse(request, html);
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
  let message = String(form.get("message") ?? "").replace(/\r\n?/g, "\n").trim();
  const email = String(form.get("email") ?? "").trim();
  const version = String(form.get("version") ?? "");
  // Which page sent it: the uninstalled page says so; the feedback page doesn't.
  const uninstalled = form.get("from") === "uninstalled";
  // The uninstalled page asks for one of REASONS, and only "other" comes with text.
  const reason = String(form.get("reason") ?? "");
  if (uninstalled && reason) {
    if (!Object.hasOwn(REASONS, reason)) return json({ error: "Pick one first." }, 400);
    if (reason === "other") {
      if (!message) return json({ error: "Say a little more first." }, 400);
      message = `Other: ${message}`;
    } else message = REASONS[reason];
  }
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
    subject: `${uninstalled ? "Uninstall feedback" : "Feedback"}: ${subjectLine(message)}`,
    text: `${message}\n\n--\n${details.join("\n")}\n`,
  });
  return json({ ok: true });
}

/** The uninstalled page's choices, as its emails say them. */
const REASONS = {
  "no-mods": "I don't need to mod anything",
  "no-subscription": "I don't have an AI subscription to use",
  "no-bridge": "I didn't want to install Eyepatch Agent Bridge",
  trying: "I was just checking it out",
  other: "Other",
};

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
