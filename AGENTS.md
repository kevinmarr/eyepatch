See README.md for a high level overview of the project.

AGENTS.md and `.agents/` are the sources of truth for agent instructions and skills; CLAUDE.md and skills inside `.claude/` are individually symlinked to those source files. Maintain this pattern when authoring new skills.

When changing user-facing behavior, check the agent guide
(`agent-bridge/src/agent-guide.md`) and any help articles in
`agent-bridge/knowledge/`. Keep UI paths, labels and availability accurate
in the same PR. For new features, consider when the agent should suggest them.
