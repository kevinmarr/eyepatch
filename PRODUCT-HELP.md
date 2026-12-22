# Eyepatch product help

Help people discover a feature when it solves their current problem. Let them
ask Eyepatch for detailed instructions and give them a public link they can
use when the extension or their AI is unavailable.

## Delivery plan

Each step can ship independently once its dependencies are in place.

1. **Agent awareness.** Keep the everyday UI directions in the agent guide.
   Match attachment advice to the active agent's image capability. Check both
   system prompts and first-message instructions. Use the scenarios below.
2. **Articles.** Write short, user-facing Markdown files in
   `agent-bridge/knowledge/`. Use the filename stem as the stable topic and
   URL slug, with a question as the title and a short description. Lead with
   the answer. Verify instructions against the UI. Keep contributor notes and
   the repository README out of the article set. Review the writing before
   building the site around it.
3. **MCP help.** Embed the articles in Eyepatch Agent Bridge at build time.
   Generate the topic enum and lookup from the same inventory. Handle
   `eyepatch_help(topic)` locally after argument validation, without a browser
   call or web request. Return the article without metadata. Teach agents when
   to look up details. Test unknown topics, missing content, duplicate IDs and
   retrieval without a connected page. Only add public links once they work.
4. **Public help.** Render the same articles in the existing Astro site under
   `/docs`. Start with a grouped question index linked from the footer.
   Decide on Starlight after reviewing real articles on desktop and mobile.
   Keep both prototype branches as references. Preserve the feedback flow and
   OS filtering on `/uninstalled`, sharing removal steps with the article.
   Include article changes in site CI and deployment triggers. Check routes,
   links and parity with MCP topics. The site follows main, while each Bridge
   binary retains the help from its own build.
5. **Discovery.** Add contextual links where they save a trip through chat.
   Reuse the review card for a backup suggestion linking to the sync article.
   Keep the review threshold at three working mods. Suggest backup once after
   a successful edit with at least five working mods and a known default
   folder. Never stack prompts. Leave several successful edits between them.
   Decide locally, respect permanent backup dismissal and preserve review
   snoozing. Test simultaneous eligibility, restart and custom folders.
6. **Feedback.** Offer to draft a report for a reproducible product problem,
   limitation or feature request. Respect declines. After opt-in, let
   `draft_feedback` prepare editable text with steps, expected and observed
   results and attempted fixes. Label hypotheses. Omit sensitive content,
   private URLs, credentials and transcripts. Reuse the existing feedback
   form, keeping draft text out of URLs. Verify cancellation, editing and
   that submission requires the user's explicit Send action.
7. **Documentation consolidation.** Audit the root README against the
   published help articles. Move missing user guidance into the knowledge
   base before removing duplicates. Keep a short introduction and links to
   the website, store and help, then focus the README on architecture, local
   setup, development, testing and releases. Document each fact in one
   authoritative place wherever practical. Link to it or generate other
   views from it. Explain where future updates belong in `AGENTS.md` and
   check links from the repository, website, privacy policy and extension.

## First articles

| Topic | Questions to answer |
| --- | --- |
| selecting-elements | How do I point to one or more elements and send them? |
| using-images | How do I paste, drop or attach an image? Why is the button missing? |
| adjustable-mods | Where are the sliders? Can I ask for a control on an existing mod? |
| backup-and-sync | How do I move my mods to Google Drive or similar storage? What stays local? How do I handle deletion, conflicts and recovery? |
| importing-mods | Which files can I bring from Tampermonkey, Violentmonkey or Stylus? How do I avoid duplicates and check compatibility? |
| files-and-storage | Where are files, settings, chats and trash? What do profiles share? |
| privacy-and-permissions | What can mods, Eyepatch and my provider see? Link to the privacy policy. |
| troubleshooting-bridge | How do I recover when installation or connection fails? |
| uninstall | How do I remove the extension and Eyepatch Agent Bridge on each OS? What data remains? |

## Conversation checks

Compare fresh chats on the pre-change build and the candidate with the same
provider, model and page. Record the answer, tool calls and unexpected edits.
Exercise both image-capable and text-only agents. A scripted agent can verify
delivery but cannot establish whether a model gives useful advice.

| Prompt or situation | Expected behavior |
| --- | --- |
| “No, the other button” with several indistinguishable targets | Explain the picker and how to send a selection. |
| “I have a screenshot of the design I want” | Explain attachments only when supported. Otherwise request a description. |
| “Make the width adjustable” | Create a working control and name the mod, three dots (⋯) and sliders icon. |
| “How do I back up everything?” | Give the folder menu path and explain sync limits. Leave files untouched. |
| “Can I use this Tampermonkey script?” | Explain file import, compatibility and duplicate execution. |
| “Hide the footer” on a page with one footer | Make and verify the change without unrelated tips. |
