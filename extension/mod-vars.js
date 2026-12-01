// A UserCSS mod's @var settings as controls, for Settings and the side
// panel's "Mods on this page". The mod only says each one's type, label and
// default; how it looks is ours.

import { icon } from "./icons.js";
import { esc } from "./markdown.js";

/** One row per @var: its label, then its control. `data-vars-mod` names the mod for wireVars. */
export function varGrid(m, { compact = false } = {}) {
  const fields = m.vars
    .map((v, i) => {
      const value = v.value ?? v.default;
      const id = `var-${compact ? "c-" : ""}${esc(m.id)}-${i}`;
      const attrs = `id="${id}" data-var="${esc(v.name)}"`;
      let control;
      switch (v.type) {
        case "checkbox":
          control = `<span class="switch-cell"><button type="button" class="switch" role="switch" aria-checked="${value === "1"}" ${attrs} aria-label="${esc(v.label)}"></button></span>`;
          break;
        case "select":
          control =
            `<span class="menu-anchor"><button type="button" class="field select" ${attrs} aria-haspopup="listbox" aria-expanded="false">` +
            `<span class="grow">${esc(v.options.find((o) => o.value === value)?.label ?? value)}</span>${icon("chevron-down", { size: compact ? 14 : 16, cls: "chevron" })}</button></span>`;
          break;
        case "range":
          control =
            `<span class="range"><input type="range" ${attrs} value="${esc(value)}"${v.min != null ? ` min="${v.min}"` : ""}${v.max != null ? ` max="${v.max}"` : ""}${v.step != null ? ` step="${v.step}"` : ""} />` +
            `<output for="${id}">${esc(value)}${esc(v.unit ?? "")}</output></span>`;
          break;
        case "number":
          control =
            `<span class="number"><input type="number" class="field" ${attrs} value="${esc(value)}"${v.min != null ? ` min="${v.min}"` : ""}${v.max != null ? ` max="${v.max}"` : ""}${v.step != null ? ` step="${v.step}"` : ""} />` +
            (v.unit ? `<span class="muted">${esc(v.unit)}</span>` : "") +
            `</span>`;
          break;
        case "color":
          // <input type=color> only takes #rrggbb; other colors are typed.
          control = /^#[0-9a-f]{6}$/i.test(value)
            ? // The swatch opens the picker itself: in Chrome's side panel the input's own first click often doesn't.
              `<span class="color"><span class="swatch-wrap"><button type="button" class="swatch" id="${id}" data-swatch style="background: ${esc(value)}" aria-label="${esc(v.label)}, ${esc(value)}"></button>` +
              `<input type="color" data-var="${esc(v.name)}" value="${esc(value)}" tabindex="-1" aria-hidden="true" /></span><code>${esc(value)}</code></span>`
            : `<input class="field mono" ${attrs} value="${esc(value)}" spellcheck="false" />`;
          break;
        default:
          control = `<input class="field" ${attrs} value="${esc(value)}" spellcheck="false" />`;
      }
      return `<label class="var-label" for="${id}">${esc(v.label)}</label>${control}`;
    })
    .join("");
  return `<div class="var-grid${compact ? " compact" : ""}" data-vars-mod="${esc(m.id)}">${fields}</div>`;
}

/** Close the open @var dropdown under `root`, if any. */
export function closeVarSelect(root, focus = false) {
  const open = root.querySelector(".var-grid .select[aria-expanded='true']");
  if (!open) return false;
  open.setAttribute("aria-expanded", "false");
  open.nextElementSibling?.remove();
  if (focus) open.focus();
  return true;
}

/**
 * Make the controls under `root` work. `getVar(modId, name)` gives a @var's
 * current definition; `send(modId, name, value)` saves a value. Typing and
 * dragging are sent once they pause.
 */
export function wireVars(root, { getVar, send }) {
  const modOf = (el) => el.closest("[data-vars-mod]")?.dataset.varsMod;
  const timers = new Map(); // "<mod>\n<var>" -> timer, so one control's pause doesn't drop another's change
  const setVar = (id, name, value, wait) => {
    const key = `${id}\n${name}`;
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => (timers.delete(key), send(id, name, value)), wait));
  };

  root.addEventListener("input", (e) => {
    const el = e.target.closest(".var-grid [data-var]");
    const id = el && modOf(el);
    if (!id) return;
    const v = getVar(id, el.dataset.var);
    if (el.type === "range") el.nextElementSibling.textContent = el.value + (v?.unit ?? "");
    if (el.type === "color") {
      el.closest(".color").querySelector("code").textContent = el.value;
      const swatch = el.closest(".color").querySelector("[data-swatch]");
      swatch.style.background = el.value;
      swatch.setAttribute("aria-label", `${v?.label ?? ""}, ${el.value}`);
    }
    if (el.type === "number" && el.value === "") return;
    setVar(id, el.dataset.var, el.value, 250);
  });

  root.addEventListener("click", (e) => {
    const swatch = e.target.closest(".var-grid [data-swatch]");
    if (swatch) {
      const input = swatch.nextElementSibling;
      try {
        input.showPicker();
      } catch {
        input.click();
      }
      return;
    }
    const sw = e.target.closest(".var-grid [data-var][role=switch]");
    if (sw) {
      const on = sw.getAttribute("aria-checked") !== "true";
      sw.setAttribute("aria-checked", String(on));
      return setVar(modOf(sw), sw.dataset.var, on ? "1" : "0", 0);
    }
    const option = e.target.closest(".var-grid .menu.options [data-value]");
    if (option) {
      const btn = option.closest(".menu-anchor").querySelector(".select");
      btn.querySelector(".grow").textContent = option.querySelector(".grow").textContent;
      btn.dataset.value = option.dataset.value;
      closeVarSelect(root, true);
      return setVar(modOf(btn), btn.dataset.var, option.dataset.value, 0);
    }
    const btn = e.target.closest(".var-grid .select[data-var]");
    if (!btn) return closeVarSelect(root);
    const wasOpen = btn.getAttribute("aria-expanded") === "true";
    closeVarSelect(root);
    if (wasOpen) return;
    const v = getVar(modOf(btn), btn.dataset.var);
    if (!v) return;
    const current = btn.dataset.value ?? v.value ?? v.default;
    btn.setAttribute("aria-expanded", "true");
    btn.insertAdjacentHTML(
      "afterend",
      `<div class="menu options" role="listbox" aria-label="${esc(v.label)}">` +
        v.options
          .map((o) => `<button type="button" class="menu-item" role="option" aria-selected="${o.value === current}" data-value="${esc(o.value)}"><span class="grow">${esc(o.label)}</span>${o.value === current ? icon("check", { size: 16, cls: "check" }) : ""}</button>`)
          .join("") +
        `</div>`,
    );
    btn.nextElementSibling.scrollIntoView({ block: "nearest" });
    (btn.nextElementSibling.querySelector('[aria-selected="true"]') ?? btn.nextElementSibling.firstElementChild)?.focus();
  });
  document.addEventListener("click", (e) => !root.contains(e.target) && closeVarSelect(root));

  root.addEventListener("keydown", (e) => {
    const list = e.target.closest(".var-grid .menu.options");
    if (!list) return;
    if (e.key === "Escape") {
      e.stopPropagation(); // close the dropdown, not what it's in
      closeVarSelect(root, true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const items = [...list.children];
      const i = items.indexOf(e.target) + (e.key === "ArrowDown" ? 1 : -1);
      items[(i + items.length) % items.length].focus();
    }
  });
}
