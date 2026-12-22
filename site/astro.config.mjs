import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://eyepatch.dev",
  // Plain command blocks keep the site compatible with its no-inline-styles CSP.
  markdown: { syntaxHighlight: false },
  build: { format: "file", inlineStylesheets: "never" },
  // The Worker uses the OS comments on /uninstalled when rendering the response.
  compressHTML: false,
  vite: { build: { assetsInlineLimit: 0 } },
});
