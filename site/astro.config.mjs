import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import { eyepatchDarkTheme, eyepatchLightTheme } from "./docs-src/code-themes.mjs";

export default defineConfig({
  site: "https://eyepatch.dev",
  base: "/docs",
  srcDir: "./docs-src",
  publicDir: "./docs-public",
  outDir: "./dist/docs",
  integrations: [
    starlight({
      title: "Eyepatch Docs",
      description: "Mental models, workflows, privacy details, and reference for Eyepatch.",
      favicon: "/icon.svg",
      customCss: ["@fontsource/oxanium/700.css", "./docs-src/styles/custom.css"],
      credits: false,
      disable404Route: false,
      expressiveCode: {
        themes: [eyepatchLightTheme, eyepatchDarkTheme],
        useStarlightDarkModeSwitch: true,
        styleOverrides: {
          borderRadius: "12px",
          borderWidth: "1px",
          borderColor: "var(--ep-line)",
          codeBackground: "var(--ep-bg-elevated)",
          codeFontFamily: "var(--ep-mono)",
          codeFontSize: "0.8125rem",
          codeLineHeight: "1.65",
          codePaddingBlock: "1rem",
          codePaddingInline: "1.15rem",
          uiFontFamily: "var(--ep-font)",
          frames: {
            frameBoxShadowCssValue: "none",
            editorActiveTabBackground: "var(--ep-bg-elevated)",
            editorActiveTabForeground: "var(--ep-text)",
            editorTabBarBackground: "var(--ep-surface)",
            editorTabBarBorderBottomColor: "var(--ep-line-subtle)",
            editorTabBarBorderColor: "var(--ep-line)",
            editorActiveTabBorderColor: "var(--ep-line-subtle)",
            editorActiveTabIndicatorTopColor: "transparent",
            editorActiveTabIndicatorBottomColor: "var(--ep-bg-elevated)",
            terminalBackground: "var(--ep-bg-elevated)",
            terminalTitlebarBackground: "var(--ep-surface)",
            terminalTitlebarBorderBottomColor: "var(--ep-line-subtle)",
            terminalTitlebarForeground: "var(--ep-text-muted)",
            inlineButtonBackground: "var(--ep-bg-elevated)",
            inlineButtonBorder: "var(--ep-line)",
            inlineButtonForeground: "var(--ep-text-muted)",
            inlineButtonBackgroundHoverOrFocusOpacity: "1",
            inlineButtonBackgroundActiveOpacity: "1",
            tooltipSuccessBackground: "var(--ep-text)",
            tooltipSuccessForeground: "var(--ep-bg)",
          },
          textMarkers: {
            markBackground: "var(--ep-surface)",
            markBorderColor: "var(--ep-line)",
            defaultLuminance: "50%",
          },
        },
      },
      components: {
        SiteTitle: "./docs-src/components/SiteTitle.astro",
        Header: "./docs-src/components/Header.astro",
        ThemeSelect: "./docs-src/components/ThemeSelect.astro",
        Footer: "./docs-src/components/Footer.astro",
        Hero: "./docs-src/components/Hero.astro",
      },
      sidebar: [
        { label: "Overview", link: "/" },
        {
          label: "How Eyepatch works",
          items: [
            { label: "How mods work", slug: "how-it-works/how-mods-work" },
            { label: "Your tab, workspaces, and background work", slug: "how-it-works/workspaces-and-background" },
            { label: "Agents, subscriptions, and models", slug: "how-it-works/agents-and-models" },
          ],
        },
        {
          label: "Getting more out of Eyepatch",
          items: [
            { label: "Prompting and iterating on mods", slug: "guides/prompting-and-iterating" },
            { label: "Organizing, syncing, and editing mods", slug: "guides/organizing-and-syncing" },
            { label: "Using existing userscripts and styles", slug: "guides/existing-userscripts-and-styles" },
          ],
        },
        {
          label: "Privacy, permissions, and safety",
          items: [
            { label: "Privacy and local architecture", slug: "safety/privacy-and-architecture" },
            { label: "Permissions and staying safe", slug: "safety/permissions-and-safety" },
          ],
        },
        {
          label: "Reference & troubleshooting",
          items: [
            { label: "Troubleshooting", slug: "reference/troubleshooting" },
            { label: "Uninstalling cleanly", slug: "reference/uninstalling" },
            { label: "Userscript & UserCSS compatibility", slug: "reference/compatibility" },
            { label: "Advanced configuration", slug: "reference/advanced-configuration" },
            {
              label: "Component showcase",
              slug: "reference/design-showcase",
              badge: { text: "Preview", variant: "note" },
            },
          ],
        },
      ],
    }),
  ],
});
