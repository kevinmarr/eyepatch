// Copy buttons: copy the command beside them, and show a check for a moment.
const CHECK = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

const copyIcon = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';

for (const block of document.querySelectorAll(".os pre, .guide pre")) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "icon-btn";
  button.setAttribute("aria-label", "Copy");
  button.title = "Copy";
  button.innerHTML = copyIcon;
  block.append(button);
  let timer;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(block.querySelector("code").textContent.trimEnd());
    } catch {
      return;
    }
    button.innerHTML = CHECK;
    button.setAttribute("aria-label", "Copied");
    clearTimeout(timer);
    timer = setTimeout(() => {
      button.innerHTML = copyIcon;
      button.setAttribute("aria-label", "Copy");
    }, 1500);
  });
}
