# Eyepatch agent instructions

## Shared instructions and skills

- Edit this file for repository-wide guidance. Keep each project skill and its
  supporting files in `.agents/skills/<name>/`, with `SKILL.md` as the entry point.
- Git tracks `CLAUDE.md` as a relative symlink to `AGENTS.md` and each
  `.claude/skills/<name>` as a relative symlink to its shared skill directory.
  Keep `.claude/` and `.claude/skills/` as real directories. Project settings
  and launch configurations stay in `.claude/`. Git ignores `.claude/worktrees/`.
- When adding or importing a skill, create the shared directory first. From
  the repository root, replace `<name>` below with the skill's directory name
  and commit the skill and its link together.

  ```sh
  ln -s "../../.agents/skills/<name>" ".claude/skills/<name>"
  git add -- ".agents/skills/<name>" ".claude/skills/<name>"
  ```

- Update the matching link when renaming or removing a skill. Verify that
  every link resolves to the shared file and appears as mode `120000` in
  `git ls-files -s`. Preserve any unique local edits before replacing a copy.

## Project skills

- Read [eyepatch-ui](.agents/skills/eyepatch-ui/SKILL.md) before changing
  extension UI, including copy, icons, and states.
- Use [eyepatch-browser-testing](.agents/skills/eyepatch-browser-testing/SKILL.md)
  to check extension behavior in Chromium.
