<!--
MANDATORY PULL REQUEST RULES (enforced & auto-filled by eggy-gitops):
1. 1 Pull Request = 1 Issue:
   - Set the PR title to match the relevant Issue title character-for-character.
   - `issues:` and `commits:` will be populated automatically by eggy-gitops when this PR is created/updated!
   - Merging this PR automatically closes the linked Issue.
2. Target `dev` (from `<type>/<slug>` branch — Squash & Merge):
   - PR & squash commit title: `<type>: <short-summary>` (e.g. `feat: init feat`, `chore: update md files`).
   - You may leave the description below blank — eggy-gitops fills `issues:` and `commits:` automatically.
3. Target `main` (exclusively from `dev` branch — Create a Merge Commit):
   - PR & merge commit title: `release: v<version>` (e.g. `release: v1.0.0`), strictly higher than the latest existing release.
   - Write a concise release note below (`issues:` and `commits:` will still be placed below your release note automatically).
   - If `v<version>` increments the MAJOR version number, include `BREAKING CHANGE: <reason>` in both this PR description and the merge commit description.
-->
