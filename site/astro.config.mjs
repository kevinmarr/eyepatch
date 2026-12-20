import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://eyepatch.dev",
  build: { format: "file", inlineStylesheets: "never" },
  // The Worker uses the OS comments on /uninstalled when rendering the response.
  compressHTML: false,
  vite: { build: { assetsInlineLimit: 0 } },
});
