# Eggy GitOps Action

Zero-dependency **Node 24** GitHub Action to enforce a clean, deterministic **1 Issue → 1 Branch (from `dev`) → 1 Pull Request → Monotonic SemVer Release** workflow across any GitHub repository (any language, zero config files, zero `actions/checkout` required in governance jobs).

## Features

1. **Issue Title Enforcement & Automatic Branching (`issues`):**
   - Validates that every Issue starts with a Conventional Commit prefix (e.g., `chore: update md files`, `feat: add rate limiter`) or a release prefix (`release: v1.0.0`).
   - Automatically provisions a dedicated `<type>/<slug>` branch checked out from `dev` and links it to the Issue's **Development** sidebar.
2. **Pull Request Governance, Auto-Description, & Auto-Close (`pull_request` / `pull_request_target`):**
   - Enforces **1 Pull Request = 1 Issue** with character-for-character matching titles.
   - Automatically populates and keeps the PR description synchronized in `issues:` + `commits:` (`<7-char-sha>`) format even when the PR description is left blank!
   - Enforces `dev` → `main` release rules: PR title must be `release: v<version>`, must include concise `release notes:`, must be **strictly higher** than the latest existing release tag (otherwise blocks the PR and asks to rename it), and must include `BREAKING CHANGE:` whenever incrementing the **major** version.
   - Automatically closes the linked Issue when a PR merges into `dev` or `main`.
3. **Deterministic Tagging & GitHub Release Publishing (`push` on `main`):**
   - Verifies HEAD on `main` is a real merge commit (`Create a merge commit`, not squash/rebase) named `release: v<version>` and strictly higher than existing releases.
   - Publishes Git tag `v<version>`, generates categorized Markdown release notes (combining the PR's short summary with Conventional Commits sections), and syncs floating **`v<major>`** and **`v<major>.<minor>`** tags.

## Quick Start (for Any Repository)

### 1. Copy the Issue & PR Templates

Copy [`templates/ISSUE_TEMPLATE.md`](./templates/ISSUE_TEMPLATE.md) → `.github/ISSUE_TEMPLATE.md` and [`templates/PULL_REQUEST_TEMPLATE.md`](./templates/PULL_REQUEST_TEMPLATE.md) → `.github/PULL_REQUEST_TEMPLATE.md`.

### 2. Add the 3 Workflows

#### `.github/workflows/issue.yml`

```yaml
name: Issue

on:
  issues:
    types: [opened, edited, reopened]

permissions:
  contents: write
  issues: write

concurrency:
  group: issue-${{ github.event.issue.number }}
  cancel-in-progress: false

jobs:
  issue:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: mnrendra/eggy-gitops@v1 # pin to full commit SHA in production
```

#### `.github/workflows/pr.yml`

```yaml
name: Pull Request

on:
  pull_request:
    types: [opened, edited, synchronize, reopened]
  pull_request_target:
    types: [closed]

permissions:
  contents: read

jobs:
  validate:
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    timeout-minutes: 5
    concurrency:
      group: pr-validate-${{ github.event.pull_request.number }}
      cancel-in-progress: true
    permissions:
      contents: read
      issues: write
      pull-requests: write
    steps:
      - uses: mnrendra/eggy-gitops@v1

  close-linked-issue:
    if: github.event_name == 'pull_request_target' && github.event.pull_request.merged == true
    runs-on: ubuntu-latest
    timeout-minutes: 5
    concurrency:
      group: pr-close-${{ github.event.pull_request.number }}
      cancel-in-progress: false
    permissions:
      issues: write
      pull-requests: read
    steps:
      - uses: mnrendra/eggy-gitops@v1
```

#### `.github/workflows/release.yml`

```yaml
name: Release

on:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: release-${{ github.ref }}
  cancel-in-progress: false

jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - run: echo "Run your language's build & test suite here"

  release:
    needs: [verify]
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: write
    steps:
      - id: gitops
        uses: mnrendra/eggy-gitops@v1
```

> **Tip (Verified GitHub App Signatures):** Pair with [`mnrendra/eggy-token-setup`](https://github.com/mnrendra/eggy-token-setup) and pass `github-token: ${{ steps.eggy.outputs.token }}` to mint branches, tags, and releases under a Verified GitHub App identity with zero stored secrets.

### 3. Recommended Repository Settings

- Create branch `dev` from `main`.
- Under **Settings → General → Pull Requests**: allow **Squash merging** (default commit message: *Pull request title and description*, for `any → dev`) and **Merge commits** (default commit message: *Pull request title and description*, for `dev → main`).
- Under **Settings → Branches / Rulesets**: require status check **`validate`** (and your CI test job) before merging into `dev` and `main`.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `mode` | `auto` | `auto`, `issue`, `pr-validate`, `pr-close`, or `release`. |
| `github-token` | `${{ github.token }}` | Token used for GitHub API calls (masked automatically). |
| `base-branch` | `dev` | Integration branch for issue branches & work PRs. |
| `release-branch` | `main` | Production branch for `release: v<version>` merge PRs. |
| `sync-floating-tags` | `true` | Sync `v<major>` and `v<major>.<minor>` tags on stable releases. |
| `allowed-types` | `feat,fix,security,perf,refactor,docs,build,ci,chore,test,style,revert` | Allowed Conventional Commit prefixes for work issues/PRs. |
| `branch-author-associations` | `OWNER,MEMBER,COLLABORATOR` | Comma-separated `author_association` values allowed to auto-create in-repo branches on issue creation (or `ALL`). |
| `timeout-ms` | `15000` | HTTP timeout (1000–120000 ms). |

## Outputs

| Output | Mode | Description |
| --- | --- | --- |
| `mode` | all | Resolved mode (`issue`, `pr-validate`, `pr-close`, `release`). |
| `branch` | `issue` | Provisioned branch name (e.g., `chore/update-md-files`). |
| `version` | `release` | Published SemVer version (e.g., `1.0.0`). |
| `tag` | `release` | Published Git tag (e.g., `v1.0.0`). |
| `major-tag` | `release` | Updated floating major tag (e.g., `v1` or `v0`). |
| `minor-tag` | `release` | Updated floating minor tag (e.g., `v1.0` or `v0.2`). |
| `release-url` | `release` | URL of the published GitHub Release. |

## Contributing & Support

- [Contributing Guidelines](./CONTRIBUTING.md)
- [Code of Conduct](./CODE_OF_CONDUCT.md)
- [Support](./SUPPORT.md)
- [Security Policy](./SECURITY.md)

## License

[MIT](./LICENSE)
