import { fillIcons, mark } from "./icons.js";

fillIcons();
document.getElementById("mark").outerHTML = mark({ size: 32 });

const setup = import("./welcome-setup.js");
document.getElementById("start").addEventListener("click", async () => (await setup).start());
