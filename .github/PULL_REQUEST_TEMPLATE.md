<!--
MANDATORY PULL REQUEST RULES:
1. 1 Pull Request = 1 Issue:
   - PR title MUST match the linked Issue title character-for-character.
   - Link the single relevant Issue below (`Closes #<number>` / `issues:`). Merging this PR automatically closes that Issue.
2. Target `dev` (from `<type>/<slug>` branch — Squash & Merge):
   - PR & squash commit title: `<type>: <short-summary>` (e.g. `chore: update md files`).
3. Target `main` (exclusively from `dev` branch — Create a Merge Commit):
   - PR & merge commit title: `release: v<version>` (e.g. `release: v1.0.0`), strictly higher than the latest existing release.
   - Fill in a concise release note under `release notes:`.
   - If `v<version>` increments the MAJOR version number, you MUST include `BREAKING CHANGE: <reason>` in both this PR description and the merge commit description.
-->

Closes #

issues:
- <!-- exact issue title (#issue-number), e.g. chore: update md files (#12) or release: v1.0.0 (#15) -->

commits:
- <!-- commit title (short-sha), e.g. chore: update md files (abc1234) -->

release notes:
<!-- Write a brief summary (REQUIRED when targeting `main` with `release: v<version>`).
If bumping MAJOR version, include:
BREAKING CHANGE: explain the breaking change here
-->
