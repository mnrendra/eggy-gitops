# Security Policy

## Supported Versions

Security updates are applied to the latest stable release (`main` / `v1`). Always pin this action to a full 40-character commit SHA in production workflows.

| Version | Supported |
| --- | --- |
| Latest release | ✅ |
| Older releases | ❌ |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues, discussions, or pull requests.

Report vulnerabilities privately via GitHub's **[Private Vulnerability Reporting](https://github.com/mnrendra/eggy-gitops/security/advisories/new)** ("Report a vulnerability" under the repository's **Security** tab).

- **Acknowledgement**: within **5 working days**
- **Remediation & coordinated advisory**: targeted within **14 days** for confirmed vulnerabilities

> Never include real `ghs_...` tokens, OIDC JWTs, or private keys in a report.

## Security Design

- Zero npm runtime dependencies (`node24` built-in ESM + `fetch`).
- Never checks out or executes untrusted PR fork code (`pull_request_target` close handler operates strictly over the GitHub REST API and verifies `1 PR = 1 Issue` + exact title match before closing).
- Prevents public issue branch-spam DoS by restricting automatic branch creation to trusted `author_association` roles (`OWNER,MEMBER,COLLABORATOR` by default).
- Fails closed on GitHub tag/commit API errors so SemVer monotonicity and `BREAKING CHANGE` rules can never be bypassed silently.
- Ignores spoofed non-Bot comment markers (`user.type === "Bot"` check).
- Masks `github-token`, escapes `%`, `\r`, `\n` before workflow commands, and sets `redirect: "error"` + `AbortSignal.timeout` on every API call.
