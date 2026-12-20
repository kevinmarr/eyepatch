import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";

// HTML comments in pages are notes for writers: keep them out of the built HTML.
function stripComments() {
  const strip = (node) => {
    if (!node.children) return;
    node.children = node.children.filter((child) => !(child.type === "html" && /^<!--[\s\S]*-->$/.test(child.value.trim())));
    node.children.forEach(strip);
  };
  return strip;
}

// Served at eyepatch.dev/docs by its own Worker (wrangler.jsonc). The build
// goes in dist/docs so the asset paths match the URLs under /docs.
export default defineConfig({
  site: "https://eyepatch.dev",
  base: "/docs",
  outDir: "./dist/docs",
  markdown: { remarkPlugins: [stripComments] },
  // There's no landing page: /docs goes to the first article. _redirects does
  // the same on Cloudflare with a real redirect.
  redirects: { "/": "/docs/ai/choosing/" },
  integrations: [
    starlight({
      title: "Eyepatch Docs",
      favicon: "/favicon.svg",
      customCss: ["./src/styles/fonts.css", "./src/styles/theme.css"],
      components: {
        SiteTitle: "./src/components/SiteTitle.astro",
        SocialIcons: "./src/components/HeaderLinks.astro",
        ThemeSelect: "./src/components/ThemeToggle.astro",
        PageTitle: "./src/components/PageTitle.astro",
      },
      head: [
        { tag: "meta", attrs: { property: "og:image", content: "https://eyepatch.dev/art/poster.jpg" } },
      ],
      expressiveCode: {
        themes: ["min-light", "min-dark"],
        useStarlightUiThemeColors: true,
        styleOverrides: {
          borderRadius: "10px",
          borderColor: "var(--ep-rule)",
          codeFontFamily: "var(--__sl-font-mono)",
          uiFontFamily: "var(--__sl-font)",
          frames: { shadowColor: "transparent", frameBoxShadowCssValue: "none" },
        },
      },
      tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 3 },
      sidebar: [
        {
          label: "Your AI",
          items: ["ai/choosing", "ai/switch-accounts", "ai/standing-instructions"],
        },
        {
          label: "Mods",
          items: [
            "mods/where-mods-live",
            "mods/back-up-and-sync",
            "mods/install-from-the-web",
            "mods/other-managers",
            "mods/reference",
            "mods/userscript-support",
          ],
        },
        { label: "Prompting tips", items: ["tips/asking-for-changes", "tips/fixing-a-broken-mod", "tips/what-mods-cant-do"] },
        {
          label: "Privacy & security",
          items: [
            "privacy/what-your-ai-sees",
            "privacy/permissions",
            "privacy/mods-from-the-web",
            "privacy/data-on-your-computer",
            { label: "Privacy policy", link: "https://eyepatch.dev/privacy" },
          ],
        },
        {
          label: "Troubleshooting",
          items: [
            "troubleshooting/agent-bridge",
            "troubleshooting/mod-not-applying",
            "troubleshooting/notifications",
            "troubleshooting/debugging-banner",
            "troubleshooting/report-a-problem",
          ],
        },
        { label: "Manage Eyepatch", items: ["manage/browsers-and-profiles", "manage/uninstall"] },
      ],
    }),
  ],
});
