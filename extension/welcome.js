import { mark } from "./icons.js";

document.getElementById("mark").outerHTML = mark({ size: 40 });

const setup = import("./welcome-setup.js");
document.getElementById("start").addEventListener("click", async () => (await setup).start());
