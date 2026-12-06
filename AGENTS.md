# AGENTS.md

Instructions for AI coding agents working in **eggy-gitops** (a reusable, zero-dependency Node 24 GitHub Action implementing 1 Issue = 1 Branch from `dev` = 1 PR governance and monotonic SemVer tag/release publishing for any GitHub repository).

## Repository Layout

- `package.json` — Zero-dependency metadata, Node 24 engine constraint, and convenience scripts (`check`, `test`, `test:watch`, `verify`).
- `action.yml` — Action metadata, configurable branch matrix inputs (`main-branch`, `dev-branch`, `hotfix-branch`, `main-allowed-sources`, `dev-allowed-sources`, `dev-allowed-prefixes`, `hotfix-allowed-prefixes`, `dev-allowed-bots`, `branch-matrix`), operational inputs (`allowed-types`, `sync-floating-tags`, `branch-author-associations`, `mode`, `github-token`, `timeout-ms`), outputs, and `node24` entrypoint.
- `src/gitops.mjs` — Pure SemVer 2.0 parser/comparator, issue/PR title & body validators, and built-in Conventional Commits Markdown changelog generator.
- `src/github.mjs` — Hardened GitHub REST & GraphQL client (`HTTPS`, `redirect: "error"`, `AbortSignal.timeout`), workflow-command escaping, and `GITHUB_OUTPUT` writer.
- `src/handlers.mjs` — Mode handlers (`issue`, `pr-validate`, `pr-close`, `release`).
- `src/main.mjs` — Entrypoint resolving `mode` from inputs + `$GITHUB_EVENT_NAME` / `$GITHUB_EVENT_PATH`.
- `templates/` — Copy-pasteable Issue/PR templates and caller workflow examples for external repositories.
- `test/gitops.test.mjs`, `test/e2e.test.mjs` — Unit and mock GitHub HTTP server end-to-end tests (`node:test`).

## Required Verification Commands

```sh
npm run verify
```

## Non-Negotiable Rules

1. **Zero npm runtime dependencies.** Keep `src/*.mjs` strictly on Node 24 built-ins.
2. **Prevent workflow command injection & secret leakage.** Mask `github-token` via `::add-mask::`, escape `%`, `\r`, `\n` via `sanitizeMessage` before `::error::`/`::warning::`, and keep `redirect: "error"` + `AbortSignal.timeout(...)` on every `fetch`.
3. **Never require untrusted code checkout & always fail closed.** Keep all modes operating over `$GITHUB_EVENT_PATH` + GitHub REST/GraphQL API, fail closed on tag/commit lookup errors, verify `user.type === "Bot"` on bot comment markers, restrict repo branch creation by `branch-author-associations`, and verify `1 PR = 1 Issue` + title match before auto-closing issues.
4. **Follow GitOps discipline.** Follow `CONTRIBUTING.md` (`<type>: <summary>` or `release: v<version>`); do not commit, tag, or push unless explicitly requested by the user.
