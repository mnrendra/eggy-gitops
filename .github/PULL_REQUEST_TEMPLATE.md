<!--
MANDATORY PULL REQUEST RULES (enforced & auto-filled by eggy-gitops):
1. Allowed Branch Topology:
   - Target `main`: ONLY accepts PRs from `dev`, `development`, `hotfix`, or `release` (Create a Merge Commit).
   - Target `hotfix`: ONLY accepts PRs from `fix/*` branches (`fix: <summary>`).
   - Target `dev` / `development`: ONLY accepts PRs from `<type>/*` branches (`feat/*`, `fix/*`, `chore/*`, `docs/*`, etc. — Squash & Merge), plus `main` for special back-merge cases.
2. 1 Pull Request = 1 Issue:
   - Set the PR title to match the relevant Issue title character-for-character.
   - `issues:` and `commits:` will be populated automatically by eggy-gitops (and merging closes the linked Issue).
3. Release PRs targeting `main` (`release: v<version>`):
   - Version MUST be strictly higher than the latest existing release.
   - Write a concise release note below (`issues:` and `commits:` will be placed below your release note automatically).
   - If `v<version>` increments the MAJOR version number, include `BREAKING CHANGE: <reason>` in both this PR description and the merge commit description.
-->
