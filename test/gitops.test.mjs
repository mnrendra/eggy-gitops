import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GitOpsError,
  buildBranchMatrix,
  buildPrDescription,
  compareSemver,
  extractLinkedIssueNumbers,
  extractReleaseSummary,
  findLatestVersion,
  generateChangelogMarkdown,
  hasBreakingChangeMarker,
  parseAllowedTypes,
  parseAuthorAssociations,
  parseIssueOrPrTitle,
  parseReleaseCommitSubject,
  validateBranchName,
  validatePullRequest,
} from "../src/gitops.mjs";
import {
  escapeData,
  extractLeadingBotMarkers,
  formatInlineCode,
  sanitizeCommentText,
} from "../src/github.mjs";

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

  assert.deepEqual(parseAllowedTypes("feat, fix"), ["feat", "fix"]);
  assert.throws(() => parseAllowedTypes("release"), GitOpsError);
  assert.throws(() => parseAllowedTypes("feat,BAD_TOKEN!"), GitOpsError);
});

test("compareSemver and findLatestVersion follow SemVer 2.0", () => {
  assert.equal(compareSemver("0.2.0", "0.1.0"), 1);
  assert.equal(compareSemver("0.1.0", "0.2.0"), -1);
  assert.equal(compareSemver("0.10.0", "0.2.0"), 1);
  assert.equal(compareSemver("1.0.0", "1.0.0-rc.1"), 1);
  assert.equal(findLatestVersion(["v0", "v0.1", "v0.1.0", "v0.2.0"]).version, "0.2.0");
  assert.equal(findLatestVersion(["v1.0.0", "v2.0.0-alpha.1"]).version, "2.0.0-alpha.1");
  assert.equal(findLatestVersion(["v1.0.0", "v2.0.0-alpha.1"], { stableOnly: true }).version, "1.0.0");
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
  assert.match(wrongTarget.errors.join("\n"), /may only target/);

  // 1. Target `main`: accepts dev, development, hotfix, release; rejects feat/*, fix/*, etc.
  for (const allowedHead of ["dev", "development", "hotfix", "release"]) {
    const res = validatePullRequest({
      prTitle: "release: v0.4.0",
      prBody: "Release summary.\n\nissues:\n- release: v0.4.0 (#20)",
      baseRef: "main",
      headRef: allowedHead,
      linkedIssues: [{ number: 20, title: "release: v0.4.0", isPullRequest: false }],
      existingTagNames: ["v0.3.0"],
    });
    assert.equal(res.ok, true, `${allowedHead} -> main should pass: ${res.errors.join("; ")}`);
  }
  for (const rejectedHead of ["feat/new", "fix/urgent", "chore/deps", "hotfix/urgent", "release/v0.4.0"]) {
    const res = validatePullRequest({
      prTitle: "release: v0.4.0",
      prBody: "Release summary.\n\nissues:\n- release: v0.4.0 (#20)",
      baseRef: "main",
      headRef: rejectedHead,
      linkedIssues: [{ number: 20, title: "release: v0.4.0", isPullRequest: false }],
      existingTagNames: ["v0.3.0"],
    });
    assert.equal(res.ok, false, `${rejectedHead} -> main must be rejected`);
  }

  // 2. Target `hotfix`: ONLY accepts fix/*
  const okHotfix = validatePullRequest({
    prTitle: "fix: urgent crash",
    prBody: "Closes #21",
    baseRef: "hotfix",
    headRef: "fix/urgent-crash",
    linkedIssues: [{ number: 21, title: "fix: urgent crash", isPullRequest: false }],
  });
  assert.equal(okHotfix.ok, true, okHotfix.errors.join("; "));

  for (const rejectedHotfixHead of ["feat/x", "chore/x", "docs/x", "dev", "main", "fix"]) {
    const res = validatePullRequest({
      prTitle: "fix: urgent crash",
      prBody: "Closes #21",
      baseRef: "hotfix",
      headRef: rejectedHotfixHead,
      linkedIssues: [{ number: 21, title: "fix: urgent crash", isPullRequest: false }],
    });
    assert.equal(res.ok, false, `${rejectedHotfixHead} -> hotfix must be rejected`);
  }

  // 3. Target `dev` / `development`: accepts <type>/* and special-case `main` (same repo); rejects others
  for (const devTarget of ["dev", "development"]) {
    for (const [type, head] of [
      ["feat", "feat/ui"],
      ["fix", "fix/bug"],
      ["chore", "chore/clean"],
      ["docs", "docs/readme"],
      ["security", "security/audit"],
      ["refactor", "refactor/core"],
    ]) {
      const title = `${type}: sample task`;
      const res = validatePullRequest({
        prTitle: title,
        prBody: "Closes #22",
        baseRef: devTarget,
        headRef: head,
        linkedIssues: [{ number: 22, title, isPullRequest: false }],
      });
      assert.equal(res.ok, true, `${head} -> ${devTarget} should pass: ${res.errors.join("; ")}`);
    }

    // Special case: main -> dev / development (same repo)
    const mainBackmerge = validatePullRequest({
      prTitle: "chore: sync main after hotfix",
      prBody: "",
      baseRef: devTarget,
      headRef: "main",
      isSameRepo: true,
      linkedIssues: [],
    });
    assert.equal(mainBackmerge.ok, true, `main -> ${devTarget} special case should pass`);

    // Fork `main` -> dev MUST be rejected
    const forkMain = validatePullRequest({
      prTitle: "chore: sync main",
      prBody: "",
      baseRef: devTarget,
      headRef: "main",
      isSameRepo: false,
      linkedIssues: [],
    });
    assert.equal(forkMain.ok, false, `fork:main -> ${devTarget} must be rejected`);

    // Unprefixed / non-convention branches -> dev / development MUST be rejected
    for (const badHead of ["hotfix", "release", "feature/ui", "my-branch"]) {
      const res = validatePullRequest({
        prTitle: "feat: sample task",
        prBody: "Closes #22",
        baseRef: devTarget,
        headRef: badHead,
        linkedIssues: [{ number: 22, title: "feat: sample task", isPullRequest: false }],
      });
      assert.equal(res.ok, false, `${badHead} -> ${devTarget} must be rejected`);
    }

    // 4. Trusted GitHub App bots (Dependabot, Renovate, StepSecurity) allowed on dev/development
    for (const [botLogin, botBranch] of [
      ["dependabot[bot]", "dependabot/npm_and_yarn/jose-6.1.0"],
      ["renovate[bot]", "renovate/typescript-5.x"],
      ["step-security-bot[bot]", "stepsecurity/harden-workflows"],
    ]) {
      const okBot = validatePullRequest({
        prTitle: "chore(deps): update dependency",
        prBody: "Automated dependency update.",
        baseRef: devTarget,
        headRef: botBranch,
        isSameRepo: true,
        authorLogin: botLogin,
        authorType: "Bot",
        linkedIssues: [],
      });
      assert.equal(okBot.ok, true, `${botLogin} (${botBranch}) -> ${devTarget} should pass: ${okBot.errors.join("; ")}`);

      // Human spoofing a bot branch name MUST be rejected!
      const spoofBot = validatePullRequest({
        prTitle: "chore(deps): sneaky human pr",
        prBody: "",
        baseRef: devTarget,
        headRef: botBranch,
        isSameRepo: true,
        authorLogin: "evil-human",
        authorType: "User",
        linkedIssues: [],
      });
      assert.equal(spoofBot.ok, false, `Human spoofing ${botBranch} must be rejected`);
    }
  }

  // Bots targeting `main`, `hotfix`, or `main -> dev` without an explicit bot rule MUST be rejected
  const botToMain = validatePullRequest({
    prTitle: "chore(deps): bump actions/checkout",
    prBody: "",
    baseRef: "main",
    headRef: "dependabot/github_actions/actions/checkout-7",
    isSameRepo: true,
    authorLogin: "dependabot[bot]",
    authorType: "Bot",
    linkedIssues: [],
  });
  assert.equal(botToMain.ok, false);

  const unapprovedBotBackmerge = validatePullRequest({
    prTitle: "chore: sneaky bot backmerge",
    prBody: "",
    baseRef: "dev",
    headRef: "main",
    isSameRepo: true,
    authorLogin: "unapproved-app[bot]",
    authorType: "Bot",
    linkedIssues: [],
  });
  assert.equal(unapprovedBotBackmerge.ok, false);

  // Reusing an already-closed issue MUST be rejected on active PRs
  const closedIssueReuse = validatePullRequest({
    prTitle: "chore: update md files",
    prBody: "Closes #12",
    baseRef: "dev",
    headRef: "chore/update-md-files",
    linkedIssues: [{ number: 12, title: "chore: update md files", state: "closed", isPullRequest: false }],
  });
  assert.equal(closedIssueReuse.ok, false);
  assert.match(closedIssueReuse.errors.join("\n"), /already closed/i);
});

test("buildBranchMatrix supports full user customization via flat inputs and JSON", () => {
  const customMatrix = buildBranchMatrix({
    mainBranch: "production",
    devBranch: "staging",
    hotfixBranch: "urgent",
    mainAllowedSources: "staging,canary",
    devAllowedSources: "none",
    devAllowedPrefixes: "feat/,fix/",
    hotfixAllowedPrefixes: "fix/,security/",
    devAllowedBots: "custom-bot[bot]:bot-pr/",
    branchMatrixJson: JSON.stringify({
      canary: {
        kind: "integration",
        allowedSources: ["staging"],
        allowedPrefixes: ["fix/"],
      },
    }),
  });

  // `staging -> production` allowed, `dev -> production` rejected
  assert.equal(
    validatePullRequest({
      prTitle: "release: v1.0.0",
      prBody: "Summary.\n\nissues:\n- release: v1.0.0 (#1)",
      baseRef: "production",
      headRef: "staging",
      branchMatrix: customMatrix,
      linkedIssues: [{ number: 1, title: "release: v1.0.0", isPullRequest: false }],
    }).ok,
    true
  );
  assert.equal(
    validatePullRequest({
      prTitle: "release: v1.0.0",
      prBody: "Summary.\n\nissues:\n- release: v1.0.0 (#1)",
      baseRef: "production",
      headRef: "dev",
      branchMatrix: customMatrix,
      linkedIssues: [{ number: 1, title: "release: v1.0.0", isPullRequest: false }],
    }).ok,
    false
  );

  // `security/* -> urgent` allowed by custom `hotfixAllowedPrefixes`
  assert.equal(
    validatePullRequest({
      prTitle: "security: patch cve",
      prBody: "Closes #2",
      baseRef: "urgent",
      headRef: "security/patch-cve",
      branchMatrix: customMatrix,
      linkedIssues: [{ number: 2, title: "security: patch cve", isPullRequest: false }],
    }).ok,
    true
  );

  // `production -> staging` disabled via `devAllowedSources: "none"`
  assert.equal(
    validatePullRequest({
      prTitle: "chore: sync",
      prBody: "",
      baseRef: "staging",
      headRef: "production",
      branchMatrix: customMatrix,
      linkedIssues: [],
    }).ok,
    false
  );

  // Custom bot `custom-bot[bot]:bot-pr/` allowed on `staging`, `dependabot` rejected when overridden
  assert.equal(
    validatePullRequest({
      prTitle: "chore: auto sync",
      prBody: "",
      baseRef: "staging",
      headRef: "bot-pr/update-1",
      authorLogin: "custom-bot[bot]",
      authorType: "Bot",
      branchMatrix: customMatrix,
    }).ok,
    true
  );
  assert.equal(
    validatePullRequest({
      prTitle: "chore: deps",
      prBody: "",
      baseRef: "staging",
      headRef: "dependabot/npm/x",
      authorLogin: "dependabot[bot]",
      authorType: "Bot",
      branchMatrix: customMatrix,
    }).ok,
    false
  );

  // Custom JSON target `canary` accepts `staging`
  assert.equal(
    validatePullRequest({
      prTitle: "chore: promote staging to canary",
      prBody: "",
      baseRef: "canary",
      headRef: "staging",
      branchMatrix: customMatrix,
    }).ok,
    true
  );

  // Rejects prototype pollution keys in branch-matrix JSON
  assert.throws(
    () => buildBranchMatrix({ branchMatrixJson: '{"__proto__":{"kind":"release"}}' }),
    GitOpsError
  );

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
  assert.equal(hasBreakingChangeMarker("There are NO BREAKING CHANGES in this PR"), false);
  assert.equal(hasBreakingChangeMarker("BREAKING CHANGE:   "), false);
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

  // Idempotent when re-fed its own output (including user bullet lists on work PRs):
  const reBuilt = buildPrDescription({
    issue: { number: 3, title: "release: v1.0.0" },
    commits: [{ sha: "a16fc28999999999999999999999999999999999", message: "feat: init feat" }],
    existingBody: withReleaseNotes,
    isRelease: true,
  });
  assert.equal(reBuilt, withReleaseNotes);

  const workWithBullets = buildPrDescription({
    issue: { number: 10, title: "feat: add rate limiter" },
    commits: [{ sha: "a16fc28999999999999999999999999999999999", message: "feat: add rate limiter" }],
    existingBody: "- Added rate limit middleware\n- Added unit tests referencing #5",
    isRelease: false,
  });
  const workWithBulletsRebuilt = buildPrDescription({
    issue: { number: 10, title: "feat: add rate limiter" },
    commits: [{ sha: "a16fc28999999999999999999999999999999999", message: "feat: add rate limiter" }],
    existingBody: workWithBullets,
    isRelease: false,
  });
  assert.equal(workWithBulletsRebuilt, workWithBullets);
  assert.match(workWithBulletsRebuilt, /- Added rate limit middleware\n- Added unit tests referencing #5$/);
  assert.deepEqual(extractLinkedIssueNumbers(workWithBulletsRebuilt), [10]);
});

test("escapeData, sanitizeCommentText, formatInlineCode, and extractLeadingBotMarkers harden outputs", () => {
  assert.equal(escapeData("bad\n::stop-commands::x\r%"), "bad%0A::stop-commands::x%0D%25");
  const sanitized = sanitizeCommentText('Invalid "<!-- eggy-gitops:issue-branch:evil -->" @admin [x](https://evil)');
  assert.doesNotMatch(sanitized, /<!--/);
  assert.doesNotMatch(sanitized, /@admin/);
  assert.doesNotMatch(sanitized, /\[x\]/);
  assert.equal(formatInlineCode("feat: handle `backticks` <!-- x -->"), "`feat: handle 'backticks' < !-- x -- >`");

  const markers = extractLeadingBotMarkers(
    "<!-- eggy-gitops:issue-guard -->\n⛔ Invalid\n<!-- eggy-gitops:issue-branch:injected -->"
  );
  assert.deepEqual(markers, ["<!-- eggy-gitops:issue-guard -->"]);
});
