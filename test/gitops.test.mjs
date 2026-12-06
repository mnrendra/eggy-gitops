import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GitOpsError,
  buildPrDescription,
  compareSemver,
  extractLinkedIssueNumbers,
  extractReleaseSummary,
  findLatestVersion,
  generateChangelogMarkdown,
  hasBreakingChangeMarker,
  parseAuthorAssociations,
  parseIssueOrPrTitle,
  parseReleaseCommitSubject,
  validateBranchName,
  validatePullRequest,
} from "../src/gitops.mjs";
import { escapeData } from "../src/github.mjs";

test("parseIssueOrPrTitle validates Conventional Commits, release: vX.Y.Z, and length bounds", () => {
  const work = parseIssueOrPrTitle("chore: update md files");
  assert.equal(work.kind, "work");
  assert.equal(work.branchName, "chore/update-md-files");

  const rel = parseIssueOrPrTitle("release: v1.0.0");
  assert.equal(rel.kind, "release");
  assert.equal(rel.version, "1.0.0");
  assert.equal(rel.tag, "v1.0.0");

  for (const invalid of [
    "",
    "update md files",
    "release: 1.0.0",
    "release: v1.0",
    "feat:",
    "unknown: x",
    `feat: ${"a".repeat(300)}`,
  ]) {
    assert.throws(() => parseIssueOrPrTitle(invalid), GitOpsError);
  }
});

test("validateBranchName and parseAuthorAssociations reject unsafe values", () => {
  assert.equal(validateBranchName("dev"), "dev");
  assert.equal(validateBranchName("release/1.x"), "release/1.x");
  for (const bad of ["", "/dev", "dev/", "a..b", "a//b", ".hidden", "branch.lock", "a b"]) {
    assert.throws(() => validateBranchName(bad), GitOpsError, bad);
  }

  assert.deepEqual([...parseAuthorAssociations("")], ["OWNER", "MEMBER", "COLLABORATOR"]);
  assert.deepEqual([...parseAuthorAssociations("ALL")], ["*"]);
  assert.throws(() => parseAuthorAssociations("123"), GitOpsError);
});

test("compareSemver and findLatestVersion follow SemVer 2.0", () => {
  assert.equal(compareSemver("0.2.0", "0.1.0"), 1);
  assert.equal(compareSemver("0.1.0", "0.2.0"), -1);
  assert.equal(compareSemver("0.10.0", "0.2.0"), 1);
  assert.equal(compareSemver("1.0.0", "1.0.0-rc.1"), 1);
  assert.equal(findLatestVersion(["v0", "v0.1", "v0.1.0", "v0.2.0"]).version, "0.2.0");
});

test("parseReleaseCommitSubject supports plain and (#PR) merge subjects", () => {
  assert.equal(parseReleaseCommitSubject("release: v0.2.0").version, "0.2.0");
  assert.equal(parseReleaseCommitSubject("release: v1.0.0 (#12)").version, "1.0.0");
  assert.throws(() => parseReleaseCommitSubject("feat: something (#5)"), GitOpsError);
});

test("extractLinkedIssueNumbers treats issues: block as authoritative and extractReleaseSummary supports stripBreakingLines", () => {
  const releasePrBody = `Fixes #2 timeout regression in OIDC client.

BREAKING CHANGE: dropped legacy config.

issues:
- release: v1.0.0 (#7)

commits:
- fix: timeout (#2) (94a216e)`;

  assert.deepEqual(extractLinkedIssueNumbers(releasePrBody), [7]);
  assert.equal(
    extractReleaseSummary(releasePrBody),
    "Fixes #2 timeout regression in OIDC client.\n\nBREAKING CHANGE: dropped legacy config."
  );
  assert.equal(
    extractReleaseSummary(releasePrBody, { stripBreakingLines: true }),
    "Fixes #2 timeout regression in OIDC client."
  );
});

test("validatePullRequest enforces target branches, 1 PR = 1 Issue, version monotonicity, and BREAKING CHANGE", () => {
  const okDev = validatePullRequest({
    prTitle: "chore: update md files",
    prBody: "Closes #12",
    baseRef: "dev",
    headRef: "chore/update-md-files",
    linkedIssues: [{ number: 12, title: "chore: update md files", isPullRequest: false }],
  });
  assert.equal(okDev.ok, true);

  const wrongTarget = validatePullRequest({
    prTitle: "chore: update md files",
    prBody: "Closes #12",
    baseRef: "feat/other",
    headRef: "chore/update-md-files",
    linkedIssues: [{ number: 12, title: "chore: update md files", isPullRequest: false }],
  });
  assert.equal(wrongTarget.ok, false);
  assert.match(wrongTarget.errors.join("\n"), /must target either 'dev'/);

  const regressed = validatePullRequest({
    prTitle: "release: v0.2.0",
    prBody: "Closes #15\n\nrelease notes:\nFixes.",
    baseRef: "main",
    headRef: "dev",
    linkedIssues: [{ number: 15, title: "release: v0.2.0", isPullRequest: false }],
    existingTagNames: ["v0.3.0"],
  });
  assert.equal(regressed.ok, false);
  assert.match(regressed.errors.join("\n"), /rename this Pull Request/);

  const majorWithoutBreaking = validatePullRequest({
    prTitle: "release: v1.0.0",
    prBody: "Closes #16\n\nrelease notes:\nStable 1.0.",
    baseRef: "main",
    headRef: "dev",
    linkedIssues: [{ number: 16, title: "release: v1.0.0", isPullRequest: false }],
    existingTagNames: ["v0.3.0"],
  });
  assert.equal(majorWithoutBreaking.ok, false);
  assert.match(majorWithoutBreaking.errors.join("\n"), /BREAKING CHANGE/);

  const majorValid = validatePullRequest({
    prTitle: "release: v1.0.0",
    prBody: "Closes #16\n\nrelease notes:\nStable 1.0.\n\nBREAKING CHANGE: removed legacy policy.",
    baseRef: "main",
    headRef: "dev",
    linkedIssues: [{ number: 16, title: "release: v1.0.0", isPullRequest: false }],
    existingTagNames: ["v0.3.0"],
  });
  assert.equal(majorValid.ok, true);
  assert.equal(hasBreakingChangeMarker("BREAKING CHANGE: yes"), true);
});

test("generateChangelogMarkdown renders categorized Conventional Commits notes", () => {
  const md = generateChangelogMarkdown({
    version: "1.0.0",
    previousTag: "v0.2.0",
    currentTag: "v1.0.0",
    repoWebUrl: "https://github.com/octo/example",
    dateIso: "2026-12-06T12:00:00Z",
    headBody: "BREAKING CHANGE: dropped legacy config file.",
    commits: [
      { sha: "aaaaaaa111111111111111111111111111111111", message: "feat(oidc): validate jti (#5)" },
      { sha: "bbbbbbb222222222222222222222222222222222", message: "security: escape workflow commands (#6)" },
    ],
  });

  assert.match(md, /## \[1\.0\.0\]\(https:\/\/github\.com\/octo\/example\/compare\/v0\.2\.0\.\.\.v1\.0\.0\) \(2026-12-06\)/);
  assert.match(md, /### ⚠ BREAKING CHANGES/);
  assert.match(md, /### Features/);
  assert.match(md, /\*\*oidc:\*\* validate jti \(\[#5\]/);
  assert.match(md, /### Security/);
});

test("buildPrDescription formats exact issues and 7-char commits blocks, placing them below release notes on release PRs", () => {
  const exact = buildPrDescription({
    issue: { number: 1, title: "feat: init feat" },
    commits: [{ sha: "a16fc28999999999999999999999999999999999", message: "feat: init feat\n\ndetails" }],
    existingBody: "<!-- template comment -->\n",
    isRelease: false,
  });
  assert.equal(exact, "issues:\n- feat: init feat (#1)\n\ncommits:\n- feat: init feat (a16fc28)");

  const withReleaseNotes = buildPrDescription({
    issue: { number: 3, title: "release: v1.0.0" },
    commits: [{ sha: "a16fc28999999999999999999999999999999999", message: "feat: init feat" }],
    existingBody: "First stable release.\n\nBREAKING CHANGE: new config path.",
    isRelease: true,
  });
  assert.equal(
    withReleaseNotes,
    "First stable release.\n\nBREAKING CHANGE: new config path.\n\nissues:\n- release: v1.0.0 (#3)\n\ncommits:\n- feat: init feat (a16fc28)"
  );

  // Idempotent when re-fed its own output:
  const reBuilt = buildPrDescription({
    issue: { number: 3, title: "release: v1.0.0" },
    commits: [{ sha: "a16fc28999999999999999999999999999999999", message: "feat: init feat" }],
    existingBody: withReleaseNotes,
    isRelease: true,
  });
  assert.equal(reBuilt, withReleaseNotes);
});

test("escapeData neutralizes workflow command injection", () => {
  assert.equal(escapeData("bad\n::stop-commands::x\r%"), "bad%0A::stop-commands::x%0D%25");
});
