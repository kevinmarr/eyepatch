// Copy buttons: copy the command beside them, and show a check for a moment.
const CHECK = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

for (const button of document.querySelectorAll(".command .icon-btn")) {
  const copyIcon = button.innerHTML;
  let timer;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(button.parentElement.querySelector("code").textContent);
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
