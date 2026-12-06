# Contributing Guidelines

Thank you for your interest in contributing to **eggy-gitops**! By participating in this project, you agree to abide by our [Code of Conduct](./CODE_OF_CONDUCT.md). Report security vulnerabilities privately via [SECURITY.md](./SECURITY.md).

## Prerequisites

- **Node.js 24+**
- **Git**

This action intentionally uses **zero npm runtime dependencies**.

## GitOps Workflow (Mandatory)

This repository dogfoods its own **1 Issue → 1 Branch (`from dev`) → 1 Pull Request** workflow:

1. **Open an Issue** ([.github/ISSUE_TEMPLATE.md](./.github/ISSUE_TEMPLATE.md)):
   - Work issue: `<type>: <summary>` (e.g., `chore: update md files`, `feat: support custom changelog header`) — automatically creates `<type>/<slug>` from `dev`.
   - Release issue: `release: v<major>.<minor>.<patch>` (strictly greater than the latest existing release).
2. **Verify Locally**:
   ```sh
   npm run verify
   # (runs `npm run check` for syntax + `npm test` for unit & e2e tests)
   ```
3. **Open a Pull Request** ([.github/PULL_REQUEST_TEMPLATE.md](./.github/PULL_REQUEST_TEMPLATE.md)):
   - **1 PR = 1 Issue** with identical title and linked `Closes #<number>` (auto-closed on merge).
   - **Any branch → `dev`**: Squash & Merge.
   - **`dev` → `main`**: Create a Merge Commit titled `release: v<version>` with concise `release notes:` (and `BREAKING CHANGE:` in both PR & merge commit descriptions if incrementing the major version).

## Maintainer

[@mnrendra](https://github.com/mnrendra)
