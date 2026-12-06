# GitHub Copilot Instructions — eggy-gitops

This repository implements **Eggy GitOps**, a zero-dependency **Node 24** GitHub Action (`src/*.mjs`) that enforces 1 Issue = 1 Branch (from `dev`) = 1 PR governance, blocks SemVer regressions, auto-closes merged issues, and publishes Git tags, categorized GitHub Releases, and floating `v<major>`/`v<major>.<minor>` tags.

See [AGENTS.md](../AGENTS.md) and [CONTRIBUTING.md](../CONTRIBUTING.md) for complete rules.

## Key Review & Coding Rules

- Keep zero npm runtime dependencies (Node 24 built-ins only).
- Ensure untrusted Issue/PR titles, bodies, and API errors are escaped (`%`, `\r`, `\n`) before emitting workflow commands, and `github-token` is masked with `::add-mask::`.
- Ensure all `fetch` calls enforce HTTPS (HTTP allowed only for loopback in local tests), `redirect: "error"`, and `AbortSignal.timeout(...)`.
- Never require checking out PR head code in `pr-close` (`pull_request_target`), and always verify single-issue link + exact title match before closing an issue.
- Fail closed on GitHub API errors when listing tags/commits, ignore non-`Bot` comment markers, and enforce `branch-author-associations` before creating branches on public repos.
- Run `node --check src/*.mjs` and `node --test test/` and add unit/e2e tests for every behavioral change.
