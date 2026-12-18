# Eyepatch privacy policy

Last updated: December 11, 2026

Eyepatch is a free, open source Chrome extension
([github.com/kevinmarr/eyepatch](https://github.com/kevinmarr/eyepatch)) for
modifying websites using your own local coding agent.

Eyepatch does _not_ collect any information about you: your identity, browsing activity, page content, agent chats, or mods. It does not collect analytics, usage data, or error reports.

## Data stored on your computer

Eyepatch writes your mods, saved chats, installed agents, and logs inside `~/.eyepatch` on your computer (mods go in another folder instead if you choose one in Settings). Values your mods save are kept in Chrome's storage for the extension. Uninstalling Eyepatch Agent Bridge deletes what it wrote except your mods, their settings and your chats, which stay in `~/.eyepatch` until you delete that folder; removing the extension deletes what Chrome kept for it. See the README's Uninstall section.

## Data sent to your AI provider

The agent you connect to Eyepatch can read the page the chat is about, and pages it opens itself to check a mod, but not your other tabs. This includes the page text, HTML, address, title and screenshots, plus the messages and images you send. The privacy policy and
terms of your AI provider apply to usage in Eyepatch.

## Network requests

Eyepatch makes requests to the following services:
- The Agent Client Protocol registry (cdn.agentclientprotocol.com), to find the current versions of the agents Eyepatch offers.
- Wherever that registry says an agent is published (for example GitHub or npm), to download the agents you choose to install and their updates.
- This project's GitHub Releases (github.com), to download updates to Eyepatch Agent Bridge, the extension's companion program.
- Whatever your mods ask for: files a userscript names with `@require` or `@resource`, and requests it makes with `GM_xmlhttpRequest`.

## After removing Eyepatch

When you remove Eyepatch, Chrome opens eyepatch.dev/uninstalled, which asks why and says how to uninstall Eyepatch Agent Bridge too. The link has your operating system (Windows, macOS or Linux), so the page can show the right steps, and the Eyepatch version. Its form works like the feedback form below: only what you send reaches us.

## Feedback

The extension's "Send feedback" menu item opens a form at eyepatch.dev/feedback. Only what you send there reaches us, by email: your message, your email address if you give one, the Eyepatch version and your browser's user agent. The form uses Cloudflare Turnstile to keep out spam; Cloudflare's privacy policy applies to that check.

## Contact

Questions or concerns: open an issue at
[github.com/kevinmarr/eyepatch/issues](https://github.com/kevinmarr/eyepatch/issues).
This policy's history is public in that repository.
