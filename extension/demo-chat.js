// A canned chat for checking the side panel without Chrome or Agent Bridge:
// every Markdown element, tool calls with details, thinking, a plan and a
// permission request. Open sidepanel.html?demo (serve extension/ over HTTP).
// ?demo&ask ends on two questions from ask_user, ?demo&ask=one on one, and
// ?demo&ask=perm on a question an agent asked as a permission request.
// Send any message to watch a reply stream in; "slow" streams word by word,
// anything else streams a paragraph at a time.

const params = new URLSearchParams(location.search);
const card = params.has("backup") ? "backup" : params.has("rate") ? "review" : null;

export const tab = { url: "https://thequietreader.substack.com/p/the-quiet-death-of-the-table-of-contents", title: "The quiet death of the table of contents" };

const MODELS = ["Default (recommended)", "Opus 5.5", "Sonnet 5.5", "Haiku 5.5"].map((name) => ({ value: name.toLowerCase().replace(/\W+/g, "-"), name }));

const state = {
  bridge: { connected: true, agentId: "claude-acp", agent: "Claude", ready: true, images: true, busy: false, needsAgent: false },
  auth: null,
  model: { current: "sonnet-5-5", options: MODELS },
  mode: {
    current: "auto",
    options: [
      ["default", "Manual", "Always ask before making changes"],
      ["acceptEdits", "Accept edits", "Automatically accept all file edits"],
      ["plan", "Plan", "Create a plan before making changes"],
      ["auto", "Auto", "Claude handles permission decisions"],
      ["bypassPermissions", "Bypass permissions", "Accepts all permissions"],
    ].map(([value, name, description]) => ({ value, name, description })),
  },
  effort: { current: "high", options: ["Default", "Low", "Medium", "High", "Xhigh", "Max"].map((name) => ({ value: name.toLowerCase(), name })) },
  agents: {
    selected: "claude-acp",
    list: [
      { id: "claude-acp", name: "Claude", installedVersion: "1" },
      { id: "codex-acp", name: "ChatGPT", installedVersion: "1" },
      { id: "antigravity-acp", name: "Gemini", installedVersion: "1" },
    ],
  },
  userScripts: true,
  modErrors: {},
  mods: [
    { id: "substack-readable-toc.user.css", name: "Substack: legible table of contents", description: "Moves the contents into the margin", enabled: true, matches: ["*://*.substack.com/*"], vars: [
      { name: "accent", type: "color", label: "Highlight color", default: "#1a73e8", value: "#d93025" },
      { name: "width", type: "range", label: "Margin width", default: "240", min: 160, max: 360, step: 10, unit: "px" },
      { name: "side", type: "select", label: "Side", default: "left", options: [{ label: "Left", value: "left" }, { label: "Right", value: "right" }] },
      { name: "numbers", type: "checkbox", label: "Number sections", default: "1" },
      { name: "gap", type: "number", label: "Gap", default: "12", min: 0, max: 48, unit: "px" },
      { name: "font", type: "text", label: "Font", default: "inherit" },
    ] },
    { id: "substack-hide-subscribe.user.css", name: "Hide in-article subscribe prompts", enabled: false, matches: ["*://*.substack.com/*"] },
  ],
  sessionId: "demo",
};

const REPLY = `# Readable contents

The table of contents now sits in the *left margin*, and the current section is **highlighted** as you scroll. The styles are in \`substack-readable-toc.user.css\`; turn it off any time from the menu or in [Settings](https://example.com/settings).

## Breakpoints

| Width | Position | Behaviour |
| --- | --- | --- |
| 1400 px and up | Left margin | Always shown |
| 1100–1399 px | Left margin | Collapsed to dots |
| Below 1100 px | Hidden | There's no margin |

### What changed

- Headings are bigger and easier to scan
  - Text goes from 11 px to 14 px
  - The current section is **bold**
- Each heading links to its section
- Long titles wrap instead of being cut off

1. Open a long post and scroll to check the highlight
2. Tell me if the margin feels too wide
3. Turn it off from the menu if it gets in the way

> Posts with fewer than three headings keep it hidden.

\`\`\`js
const links = document.querySelectorAll(".toc-gutter a");
const observer = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (e.isIntersecting) setActive(e.target.id);
  }
});
\`\`\`

---

That's it. A ~~very~~ long URL wraps too: https://thequietreader.substack.com/p/the-quiet-death-of-the-table-of-contents#section-four`;

const t0 = Date.now() - 6 * 60_000;
const at = (s) => t0 + s * 1000;
const tool = (id, title, kind, s, extra = {}) => [
  { type: "session_update", at: at(s), update: { sessionUpdate: "tool_call", toolCallId: id, title, kind, status: "in_progress" } },
  { type: "session_update", at: at(s + 2), update: { sessionUpdate: "tool_call_update", toolCallId: id, status: extra.status ?? "completed", ...extra } },
];
const chunk = (text, s, kind = "agent_message_chunk") => ({ type: "session_update", at: at(s), update: { sessionUpdate: kind, content: { type: "text", text } } });

const TRANSCRIPT = [
  { type: "user_message", at: at(0), text: "Make the table of contents readable" },
  chunk("The page builds its contents from the h2 and h3 headings inside the post body. ", 2, "agent_thought_chunk"),
  chunk("I can lift that list into the left margin with a mod and highlight the visible section with an IntersectionObserver.", 4, "agent_thought_chunk"),
  chunk("I’ll look at how the page builds its table of contents first.", 9),
  ...tool("t1", "mcp__eyepatch__get_page_content", "other", 10),
  ...tool("t2", "mcp__eyepatch__query_selector_all", "other", 13, { rawInput: { selector: "nav.toc" } }),
  ...tool("t3", "Create mod `substack-readable-toc`", "edit", 16),
  ...tool("t4", "Edit `substack-readable-toc.user.css`", "edit", 19, {
    content: [{ type: "diff", path: "substack-readable-toc.user.css", oldText: ".toc-gutter a { color: inherit; }\n.toc-gutter { width: 180px; }", newText: ".toc-gutter a { color: inherit; opacity: .6; }\n.toc-gutter a.active { opacity: 1; font-weight: 600; }\n.toc-gutter { width: 180px; }" }],
  }),
  ...tool("t5", "Run `npm test`", "execute", 22, { status: "failed", rawOutput: "FAIL mod.test.js\n  ✕ highlights the visible section (12 ms)\n\nTests: 1 failed, 3 passed" }),
  ...tool("t6", "Edit `substack-toc-highlight.user.js`", "edit", 26),
  ...tool("t7", "Run `npm test`", "execute", 29, { rawOutput: "PASS mod.test.js\nTests: 4 passed" }),
  { type: "permission_request", at: at(32), id: "p1", toolCall: { title: "mcp__eyepatch__run_js", rawInput: { code: "return [...document.querySelectorAll('.toc-gutter a')].length;" } }, options: [{ optionId: "a", name: "Allow", kind: "allow_once" }, { optionId: "b", name: "Always allow in this chat", kind: "allow_always" }, { optionId: "c", name: "Deny", kind: "reject_once" }] },
  { type: "permission_resolved", at: at(35), id: "p1", option: { name: "Allow", kind: "allow_once" } },
  ...tool("t8", "mcp__eyepatch__screenshot", "other", 36),
  { type: "session_update", at: at(40), update: { sessionUpdate: "plan", entries: [{ content: "Find the headings", status: "completed" }, { content: "Write the mod", status: "completed" }, { content: "Check it on a long post", status: "completed" }] } },
  chunk(REPLY, 44),
  { type: "turn_end", at: at(72), stopReason: "end_turn" },
  // ?demo&rate or ?demo&backup previews a post-turn card.
  ...(card ? [{ type: "turn_card", kind: card, at: at(73), id: "r1" }] : []),
];

// The agent asking the user: ?demo&ask, ?demo&ask=one, ?demo&ask=perm, ?demo&ask=site.
const ASK = params.get("ask");
const PLACEMENT = {
  question: "Where should the reading time go?",
  options: [
    { label: "Under the title", description: "Next to the date and author" },
    { label: "Above the title", description: "Small and muted, like a kicker" },
    { label: "In the margin", description: "Beside the table of contents" },
  ],
};
const ASKING = [
  { type: "user_message", at: at(0), text: "Show how long each post takes to read" },
  chunk("Reading time depends on words per minute and whether to count code blocks and images.", 2, "agent_thought_chunk"),
  ...tool("a1", "mcp__eyepatch__get_page_content", "other", 4),
  ...(ASK === "site"
    ? [
        { type: "permission_request", at: at(8), id: "site:1", toolCall: { title: "Let Claude use google.com?", kind: "site", detail: "It can read and change pages there, including while you're signed in." }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] },
        { type: "permission_request", at: at(9), id: "site:3", toolCall: { title: "Let Claude change “Price checker”?", kind: "site", detail: "It runs on every site, and you're chatting on substack.com." }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] },
        { type: "permission_request", at: at(9), id: "site:2", toolCall: { title: "Let “Readable line length” run on every site?", kind: "site", detail: "It can read and change every page you open, including while you're signed in." }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] },
      ]
    : ASK === "perm"
    ? [
        { type: "permission_request", at: at(8), id: "p9", toolCall: { title: "Which reading speed should I use?", content: [{ type: "content", content: { type: "text", text: "Most sites use 200–250 words per minute. Substack's own estimate uses 265." } }] }, options: [
          { optionId: "o1", name: "200 words per minute", kind: "allow_once" },
          { optionId: "o2", name: "238 words per minute", kind: "allow_once" },
          { optionId: "o3", name: "265, like Substack", kind: "allow_once" },
          { optionId: "o4", name: "Let me set it", kind: "allow_once" },
          { optionId: "o5", name: "Cancel", kind: "reject_once" },
        ] },
      ]
    : ASK === "one"
      ? [{ type: "session_update", at: at(8), update: { sessionUpdate: "tool_call", toolCallId: "a2", title: "mcp__eyepatch__ask_user", kind: "other", status: "in_progress" } }, { type: "question", at: at(8), id: "q1", questions: [PLACEMENT] }]
      : [
          { type: "session_update", at: at(7), update: { sessionUpdate: "tool_call", toolCallId: "a2", title: "mcp__eyepatch__ask_user", kind: "other", status: "in_progress" } },
          { type: "question", at: at(7), id: "q0", questions: [{ question: "Which reading speed should I use?", options: [{ label: "200 wpm" }, { label: "238 wpm" }, { label: "265 wpm" }] }] },
          { type: "question_resolved", at: at(12), id: "q0", answers: [{ selected: ["238 wpm"] }] },
          ...tool("a3", "mcp__eyepatch__query_selector_all", "other", 14, { rawInput: { selector: "article .body" } }),
          { type: "session_update", at: at(17), update: { sessionUpdate: "tool_call", toolCallId: "a4", title: "mcp__eyepatch__ask_user", kind: "other", status: "in_progress" } },
          { type: "question", at: at(17), id: "q1", questions: [PLACEMENT, { question: "What should count toward it?", multiSelect: true, options: [{ label: "Body text" }, { label: "Code blocks", description: "Read slower, at half speed" }, { label: "Image captions" }, { label: "Footnotes" }] }, { question: "Show it on short posts?", options: [{ label: "On every post" }, { label: "Only over 3 minutes", description: "Short notes stay as they are" }] }] },
        ]),
];
// The open question arrives a moment after the chat loads, as it would live.
const LATER = ASK != null ? ASKING.splice(-1) : [];
if (ASK != null) {
  TRANSCRIPT.splice(0, TRANSCRIPT.length, ...ASKING);
  state.bridge.busy = true;
}

const HISTORY = [
  ["Add Wine-Searcher links next to each bottle", "https://www.klwines.com/Products?filters=sv2_206", 3],
  ["Hide the subscribe prompts", "https://thequietreader.substack.com/p/notes", 50],
  ["dark mode for the docs", "https://docs.python.org/3/library/asyncio.html", 60 * 30],
  ["Collapse the PR sidebar", "https://github.com/acme/web/pull/482", 60 * 60 * 26],
].map(([title, url, minsAgo], i) => ({ sessionId: `h${i}`, title, url, agent: "Claude", updatedAt: new Date(Date.now() - minsAgo * 60_000).toISOString() }));

export function connect() {
  const listeners = [];
  const emit = (msg) => setTimeout(() => listeners.forEach((l) => l(structuredClone(msg))), 0);
  const event = (e) => emit({ type: "event", event: { at: Date.now(), ...e } });
  const queue = [];
  const setBusy = (busy) => {
    state.bridge.busy = busy;
    state.queue = queue.map((m) => ({ ...m, images: m.images?.map((i) => i.thumb), elements: m.elements?.map((e) => e.label) }));
    emit({ type: "state", state });
    if (!busy && queue.length) setTimeout(() => respond(...Object.values(queue.shift())), 300);
  };
  const stop = () => {
    timers.forEach(clearTimeout);
    timers = [];
    event({ type: "turn_end", stopReason: "cancelled" });
    setBusy(false);
  };
  let timers = [];
  const later = (ms, fn) => timers.push(setTimeout(fn, ms));

  function respond(text, images, elements) {
    if (state.bridge.busy) {
      queue.push({ text, images, elements, id: String(Math.random()) });
      return setBusy(true);
    }
    event({ type: "user_message", text, ...(images?.length ? { images: images.map((i) => i.thumb) } : {}), ...(elements?.length ? { elements } : {}) });
    setBusy(true);
    const words = /slow/i.test(text);
    let t = 600;
    later(t, () => event({ type: "session_update", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Checking what's on the page before changing it." } } }));
    t += 1500;
    if (/think/i.test(text))
      for (const thinking of ["Looking for the promoted label.", "It's in a span inside each post's header.", "Hiding the whole post, not just the label."]) {
        later(t, () => event({ type: "session_update", update: { sessionUpdate: "tool_call", toolCallId: "x" + t, title: "mcp__eyepatch__query_selector_all", kind: "other", status: "in_progress" } }));
        later(t + 600, () => event({ type: "session_update", update: { sessionUpdate: "tool_call_update", toolCallId: "x" + t, status: "completed" } }));
        later(t + 800, () => event({ type: "session_update", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: thinking } } }));
        t += 1800;
      }
    for (const [id, title, kind] of [["n1", "mcp__eyepatch__get_page_content", "other"], ["n2", "mcp__eyepatch__query_selector_all", "other"], ["n3", "Edit `substack-readable-toc.user.css`", "edit"], ["n4", "Edit `substack-toc-highlight.user.js`", "edit"], ["n5", "mcp__eyepatch__reload_tab", "other"]]) {
      later(t, () => event({ type: "session_update", update: { sessionUpdate: "tool_call", toolCallId: id + t, title, kind, status: "in_progress" } }));
      t += 1200;
      later(t, () => event({ type: "session_update", update: { sessionUpdate: "tool_call_update", toolCallId: id + (t - 1200), status: "completed" } }));
      t += 200;
    }
    const pieces = words ? REPLY.split(/(?<=\s)/) : REPLY.split(/(?<=\n\n)/);
    for (const p of pieces) {
      later(t, () => event({ type: "session_update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: p } } }));
      t += words ? 25 : 350;
    }
    later(t, () => {
      event({ type: "turn_end", stopReason: "end_turn" });
      setBusy(false);
    });
  }

  // After the user answers the demo's question: a short reply ends the turn.
  function finishAsking() {
    later(600, () => event({ type: "session_update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Got it. The reading time is in `substack-reading-time.user.js`." } } }));
    later(900, () => {
      event({ type: "turn_end", stopReason: "end_turn" });
      setBusy(false);
    });
  }

  const port = {
    onMessage: {
      addListener(l) {
        listeners.push(l);
        if (listeners.length === 1) {
          emit({ type: "init", state, transcript: TRANSCRIPT });
          for (const e of LATER) later(1200, () => event(e));
        }
      },
    },
    onDisconnect: { addListener() {} },
    postMessage(msg) {
      switch (msg.type) {
        case "prompt":
          return respond(msg.text, msg.images, msg.elements);
        case "pick_element":
          return later(800, () => emit({ type: "picked", element: { selector: "article > nav.toc", label: "nav.toc", html: "<nav class=\"toc\"></nav>" } }));
        case "pick_cancel":
          return;
        case "cancel":
          if (queue.length) emit({ type: "queue_restore", items: queue.splice(0) });
          return stop();
        case "queue_send_now": {
          const i = queue.findIndex((m) => m.id === msg.id);
          queue.unshift(...queue.splice(i, 1));
          return stop();
        }
        case "new_session":
          timers.forEach(clearTimeout);
          state.bridge.busy = false;
          emit({ type: "init", state, transcript: [] });
          // Agents announce their commands right after a new session; nothing shows for it.
          return event({ type: "session_update", update: { sessionUpdate: "available_commands_update", availableCommands: [] } });
        case "history_list":
          return emit({ type: "history", items: HISTORY });
        case "set_model":
          state.model.current = msg.value;
          return emit({ type: "state", state });
        case "set_mode":
          state.mode.current = msg.value;
          return emit({ type: "state", state });
        case "set_effort":
          state.effort.current = msg.value;
          return emit({ type: "state", state });
        case "mod_set_vars":
          for (const [k, v] of Object.entries(msg.values)) state.mods.find((m) => m.id === msg.id).vars.find((x) => x.name === k).value = v;
          return emit({ type: "state", state });
        case "mod_set_enabled":
          state.mods.find((m) => m.id === msg.id).enabled = msg.enabled;
          return emit({ type: "state", state });
        case "permission_response":
          event({ type: "permission_resolved", id: msg.id });
          return ASK === "perm" && finishAsking();
        case "question_response":
          event({ type: "question_resolved", id: msg.id, answers: msg.answers });
          return finishAsking();
      }
    },
  };
  return port;
}
