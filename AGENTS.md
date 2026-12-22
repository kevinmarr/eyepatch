See [README.md](README.md) for architecture, local setup, tests and releases.

AGENTS.md and `.agents/` are the sources of truth for agent instructions and skills. CLAUDE.md and skills inside `.claude/` are individually symlinked to those source files. Maintain this pattern when authoring new skills.

## Where to document changes

- Put user-facing instructions and compatibility details in [agent-bridge/knowledge/](agent-bridge/knowledge/). These articles power both `eyepatch_help` and [eyepatch.dev/docs](https://eyepatch.dev/docs). Follow the [article conventions](site/README.md#help-articles) for new topics.
- Keep [the agent guide](agent-bridge/src/agent-guide.md) focused on everyday UI directions, when to suggest features, and how to write and test mods. Use the help tool for details.
- Keep contributor guidance in the root README and site operations in [site/README.md](site/README.md). Link to an existing source or generate a view from it instead of copying the same facts. [PRIVACY.md](PRIVACY.md) supplies the public privacy policy.
- Call it by its full name, **Eyepatch Agent Bridge**, in user-facing copy, including installers. Developer notes and code may shorten it to Agent Bridge.

When changing user-facing behavior, check the agent guide and relevant articles in the same PR. Verify visible labels, UI paths and when features are available. For article changes, run `npm test` and `npm --prefix site test` after installing dependencies in both directories.
