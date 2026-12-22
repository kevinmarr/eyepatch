// The Bridge uses the same Markdown filenames as MCP topic IDs.
const files = import.meta.glob("../../agent-bridge/knowledge/*.md", { eager: true });
export const articles = Object.fromEntries(Object.entries(files).map(([path, file]) => {
  const topic = path.split("/").pop().slice(0, -3);
  return [topic, { ...file.frontmatter, href: `/docs/${topic}`, file }];
}));

export const groups = [
  { title: "Getting started", topics: ["setup-and-agents", "tabs-and-chats"] },
  { title: "Using Eyepatch", topics: ["selecting-elements", "using-images", "adjustable-mods"] },
  { title: "Managing mods", topics: ["backup-and-sync", "importing-mods", "userscript-support", "files-and-storage"] },
  { title: "Privacy and support", topics: ["privacy-and-permissions", "troubleshooting-bridge", "uninstall"] },
];

export async function articleHTML(topic) {
  const html = await articles[topic].file.compiledContent();
  return html.replace(/href="\.\/([\w-]+)\.md"/g, (_, slug) => `href="${articles[slug].href}"`);
}
