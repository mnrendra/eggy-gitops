import {
  buildPrDescription,
  compareSemver,
  extractLinkedIssueNumbers,
  extractReleaseSummary,
  findLatestVersion,
  generateChangelogMarkdown,
  hasBreakingChangeMarker,
  hasBreakingCommit,
  parseIssueOrPrTitle,
  parseReleaseCommitSubject,
  suggestNextPatchVersion,
  validatePullRequest,
} from "./gitops.mjs";
import { ActionRuntimeError, logWarning, setOutput } from "./github.mjs";

const ISSUE_GUARD_MARKER = "<!-- eggy-gitops:issue-guard -->";
const ISSUE_BRANCH_MARKER_PREFIX = "<!-- eggy-gitops:issue-branch:";
const ISSUE_BRANCH_EXTRACT_RE = /<!-- eggy-gitops:issue-branch:([^\s>]+)\s*-->/;
const PR_GUARD_MARKER = "<!-- eggy-gitops:pr-guard -->";

const encodeRef = (ref) => String(ref).split("/").map(encodeURIComponent).join("/");

function isTrustedAuthorAssociation(association, allowedSet) {
  if (allowedSet.has("*")) return true;
  return allowedSet.has(String(association || "NONE").trim().toUpperCase());
}

function renderIssueBranchComment({ branchName, baseBranch, issueTitle, issueNumber }) {
  return [
    `${ISSUE_BRANCH_MARKER_PREFIX}${branchName} -->`,
    `✅ **Branch \`${branchName}\` ready (from \`${baseBranch}\`)**`,
    "",
    "```sh",
    "git fetch origin",
    `git checkout ${branchName}`,
    "```",
    "",
    `When ready, open a Pull Request from \`${branchName}\` → \`${baseBranch}\` with the exact title **\`${issueTitle}\`** (Squash & Merge) — \`issues:\` and \`commits:\` in the PR description will be filled automatically.`,
  ].join("\n");
}

async function createBranchFromBase(gh, { baseBranch, issueNodeId, issueNumber, desiredBranch }) {
  const baseRef = await gh.rest(`/repos/${gh.repository}/git/ref/heads/${encodeRef(baseBranch)}`);
  if (!baseRef.ok || typeof baseRef.data?.object?.sha !== "string") {
    throw new ActionRuntimeError(`Required base branch '${baseBranch}' does not exist in ${gh.repository}.`);
  }
  const baseSha = baseRef.data.object.sha;

  let branchName = desiredBranch;
  const checkExisting = await gh.rest(`/repos/${gh.repository}/git/ref/heads/${encodeRef(branchName)}`);
  if (checkExisting.ok) {
    branchName = `${desiredBranch}-${issueNumber}`;
  }

  if (issueNodeId) {
    const repoQuery = await gh.graphql(
      `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id } }`,
      { owner: gh.owner, name: gh.repo }
    );
    const repositoryId = repoQuery.data?.repository?.id;
    if (repositoryId) {
      const linked = await gh.graphql(
        `mutation($input: CreateLinkedBranchInput!) {
          createLinkedBranch(input: $input) {
            linkedBranch { ref { name } }
          }
        }`,
        {
          input: {
            repositoryId,
            issueId: issueNodeId,
            oid: baseSha,
            name: branchName,
          },
        }
      );
      if (linked.ok && linked.data?.createLinkedBranch?.linkedBranch?.ref?.name) {
        return linked.data.createLinkedBranch.linkedBranch.ref.name;
      }
    }
  }

  const created = await gh.rest(`/repos/${gh.repository}/git/refs`, {
    method: "POST",
    body: { ref: `refs/heads/${branchName}`, sha: baseSha },
  });
  if (created.status !== 201 && created.status !== 422) {
    throw new ActionRuntimeError(
      `Failed to create branch '${branchName}' from '${baseBranch}' (HTTP ${created.status}).`
    );
  }
  return branchName;
}

export async function runIssueMode(gh, event, config) {
  const issue = event?.issue;
  if (!issue || typeof issue.number !== "number") {
    throw new ActionRuntimeError("Issue mode requires an 'issues' webhook event payload.");
  }

  const issueNumber = issue.number;
  const issueTitle = issue.title || "";
  const issueNodeId = issue.node_id || "";
  const canProvisionBranch = isTrustedAuthorAssociation(
    issue.author_association,
    config.branchAuthorAssociations
  );

  let parsed;
  try {
    parsed = parseIssueOrPrTitle(issueTitle, config.allowedTypes);
  } catch (err) {
    await gh.upsertBotComment(
      issueNumber,
      ISSUE_GUARD_MARKER,
      [
        "⛔ **Invalid Issue Title**",
        "",
        err.message,
        "",
        "**Required formats:**",
        "- Regular task: `<type>: <description>` (e.g. `chore: update md files`, `feat: add rate limit check`)",
        "- Release task: `release: v<major>.<minor>.<patch>` (e.g. `release: v1.0.0`)",
        "",
        `_Rename this issue title to re-run validation${canProvisionBranch ? ` and create its branch from \`${config.baseBranch}\` automatically` : ""}._`,
      ].join("\n")
    );
    throw new ActionRuntimeError(err.message);
  }

  if (parsed.kind === "release") {
    if (!canProvisionBranch) {
      const msg = "Only repository maintainers/collaborators may open 'release: v<version>' issues.";
      await gh.upsertBotComment(issueNumber, ISSUE_GUARD_MARKER, `⛔ **Release Issue Blocked**\n\n${msg}`);
      throw new ActionRuntimeError(msg);
    }

    const tags = await gh.listAllTags();
    const latest = findLatestVersion(tags);
    if (latest && compareSemver(parsed.semver, latest) <= 0) {
      const suggested = suggestNextPatchVersion(latest);
      const msg = `Release version v${parsed.version} must be strictly higher than existing release v${latest.version}. Rename this issue to e.g. "release: v${suggested}".`;
      await gh.upsertBotComment(issueNumber, ISSUE_GUARD_MARKER, `⛔ **Release Issue Blocked**\n\n${msg}`);
      throw new ActionRuntimeError(msg);
    }

    const compareUrl = `${gh.repoWebUrl}/compare/${encodeURIComponent(config.releaseBranch)}...${encodeURIComponent(config.baseBranch)}?expand=1&title=${encodeURIComponent(parsed.title)}`;
    await gh.upsertBotComment(
      issueNumber,
      ISSUE_GUARD_MARKER,
      [
        `✅ **Release Issue Validated (\`${parsed.tag}\`)**`,
        "",
        `- Open the release Pull Request from \`${config.baseBranch}\` → \`${config.releaseBranch}\` named **\`${parsed.title}\`**: [Create Release PR](${compareUrl})`,
        "- `issues:` and `commits:` will be populated automatically; include concise release notes and use **Create a merge commit**.",
        ...(latest && parsed.semver.major > latest.major
          ? [`- ⚠️ Major version bump (\`v${latest.version}\` → \`${parsed.tag}\`): include \`BREAKING CHANGE: ...\` in both the PR description and merge commit description.`]
          : []),
      ].join("\n")
    );
    return;
  }

  if (!canProvisionBranch) {
    await gh.upsertBotComment(
      issueNumber,
      ISSUE_GUARD_MARKER,
      [
        "✅ **Issue Title Validated**",
        "",
        `Automatic in-repository branch creation from \`${config.baseBranch}\` is restricted to repository collaborators. External contributors may fork \`${config.baseBranch}\` into \`${parsed.branchName}\` and open a Pull Request targeting \`${config.baseBranch}\` titled **\`${parsed.title}\`** with \`Closes #${issueNumber}\`.`,
      ].join("\n")
    );
    console.log(
      `Validated Issue #${issueNumber}; skipped in-repo branch creation for author_association='${issue.author_association || "NONE"}'.`
    );
    return;
  }

  const existingBranchComment = await gh.findCommentWithMarker(issueNumber, ISSUE_BRANCH_MARKER_PREFIX);
  if (existingBranchComment) {
    const match = existingBranchComment.body.match(ISSUE_BRANCH_EXTRACT_RE);
    const existingBranch = match?.[1] || parsed.branchName;
    setOutput("branch", existingBranch);
    await gh.upsertBotComment(
      issueNumber,
      ISSUE_GUARD_MARKER,
      renderIssueBranchComment({
        branchName: existingBranch,
        baseBranch: config.baseBranch,
        issueTitle: parsed.title,
        issueNumber,
      })
    );
    console.log(
      `Issue #${issueNumber} already has branch '${existingBranch}'; updated instructions for current title.`
    );
    return;
  }

  const branchName = await createBranchFromBase(gh, {
    baseBranch: config.baseBranch,
    issueNodeId,
    issueNumber,
    desiredBranch: parsed.branchName,
  });

  setOutput("branch", branchName);
  await gh.upsertBotComment(
    issueNumber,
    ISSUE_GUARD_MARKER,
    renderIssueBranchComment({
      branchName,
      baseBranch: config.baseBranch,
      issueTitle: parsed.title,
      issueNumber,
    })
  );
  console.log(`Created branch '${branchName}' from '${config.baseBranch}' for Issue #${issueNumber}.`);
}

async function findOpenIssuesByExactTitle(gh, targetTitle, headRef) {
  const wanted = String(targetTitle ?? "").trim();
  if (!wanted) return [];

  const matches = [];
  for (let page = 1; page <= 10; page += 1) {
    const res = await gh.rest(`/repos/${gh.repository}/issues?state=open&per_page=100&page=${page}`);
    if (!res.ok || !Array.isArray(res.data)) {
      throw new ActionRuntimeError(`Failed to search open issues (HTTP ${res.status}).`);
    }
    if (res.data.length === 0) break;
    for (const item of res.data) {
      if (item?.pull_request) continue;
      if (String(item?.title || "").trim() === wanted) {
        matches.push({
          number: item.number,
          title: item.title || "",
          isPullRequest: false,
        });
      }
    }
    if (res.data.length < 100) break;
  }

  // If multiple open issues share the exact title, disambiguate via -<issueNumber> suffix on branch if present.
  if (matches.length > 1 && headRef) {
    const suffixMatch = String(headRef).match(/-(\d+)$/);
    if (suffixMatch) {
      const bySuffix = matches.find((m) => m.number === Number(suffixMatch[1]));
      if (bySuffix) return [bySuffix];
    }
  }

  return matches;
}

async function fetchPullRequestCommits(gh, prNumber) {
  const all = [];
  for (let page = 1; page <= 10; page += 1) {
    const res = await gh.rest(`/repos/${gh.repository}/pulls/${prNumber}/commits?per_page=100&page=${page}`);
    if (!res.ok || !Array.isArray(res.data)) {
      throw new ActionRuntimeError(`Failed to fetch commits for PR #${prNumber} (HTTP ${res.status}).`);
    }
    if (res.data.length === 0) break;
    for (const item of res.data) {
      all.push({
        sha: item.sha || "",
        message: item.commit?.message || "",
        parentCount: item.parents?.length ?? 1,
      });
    }
    if (res.data.length < 100) break;
  }

  const nonMerge = all.filter((c) => c.parentCount <= 1);
  return nonMerge.length > 0 ? nonMerge : all;
}

export async function runPrValidateMode(gh, event, config) {
  const pr = event?.pull_request;
  if (!pr || typeof pr.number !== "number") {
    throw new ActionRuntimeError("pr-validate mode requires a 'pull_request' event payload.");
  }

  const prNumber = pr.number;
  const prTitle = pr.title || "";
  let effectivePrBody = pr.body || "";
  const baseRef = pr.base?.ref || "";
  const headRef = pr.head?.ref || "";
  const isSameRepo = pr.head?.repo?.full_name === pr.base?.repo?.full_name;
  const authorLogin = pr.user?.login || "";

  let linkedIssues = [];
  if (authorLogin !== "dependabot[bot]") {
    const issueNumbers = extractLinkedIssueNumbers(effectivePrBody);
    if (issueNumbers.length > 0) {
      for (const num of issueNumbers) {
        const res = await gh.rest(`/repos/${gh.repository}/issues/${num}`);
        if (!res.ok || !res.data) {
          linkedIssues.push({ number: num, title: "", isPullRequest: false, missing: true });
          continue;
        }
        linkedIssues.push({
          number: num,
          title: res.data.title || "",
          isPullRequest: Boolean(res.data.pull_request),
        });
      }
    } else {
      linkedIssues = await findOpenIssuesByExactTitle(gh, prTitle, headRef);
    }

    const missing = linkedIssues.filter((i) => i.missing);
    if (missing.length > 0) {
      const msg = `Linked issue(s) not found in ${gh.repository}: ${missing.map((i) => `#${i.number}`).join(", ")}.`;
      await gh.upsertBotComment(prNumber, PR_GUARD_MARKER, `⛔ **Pull Request Blocked**\n\n- ${msg}`);
      throw new ActionRuntimeError(msg);
    }

    // If the PR title was renamed to match a different open Issue, automatically rebind `issues:` to that Issue.
    if (
      linkedIssues.length === 1 &&
      !linkedIssues[0].missing &&
      !linkedIssues[0].isPullRequest &&
      String(linkedIssues[0].title || "").trim() !== String(prTitle || "").trim()
    ) {
      const rebound = await findOpenIssuesByExactTitle(gh, prTitle, headRef);
      if (rebound.length === 1) {
        linkedIssues = rebound;
      }
    }

    // Auto-populate / sync PR description (`issues:` + `commits:`) when 1 valid Issue is resolved.
    if (linkedIssues.length === 1 && !linkedIssues[0].isPullRequest) {
      const prCommits = await fetchPullRequestCommits(gh, prNumber);
      const isReleasePr =
        baseRef === config.releaseBranch || /^release:\s+v/i.test(String(prTitle).trim());
      const generatedBody = buildPrDescription({
        issue: linkedIssues[0],
        commits: prCommits,
        existingBody: effectivePrBody,
        isRelease: isReleasePr,
      });

      if (generatedBody && generatedBody.trim() !== String(effectivePrBody).trim()) {
        const updateRes = await gh.rest(`/repos/${gh.repository}/pulls/${prNumber}`, {
          method: "PATCH",
          body: { body: generatedBody },
        });
        if (updateRes.ok) {
          console.log(
            `Auto-populated PR #${prNumber} description with Issue #${linkedIssues[0].number} and ${prCommits.length} commit(s).`
          );
        } else if (updateRes.status === 403) {
          logWarning(
            `Skipping PR #${prNumber} description auto-fill (read-only token on fork Pull Request).`
          );
        } else {
          logWarning(`Could not update PR #${prNumber} description (HTTP ${updateRes.status}).`);
        }
        effectivePrBody = generatedBody;
      }
    }
  }

  const existingTagNames = baseRef === config.releaseBranch ? await gh.listAllTags() : [];
  const result = validatePullRequest({
    prTitle,
    prBody: effectivePrBody,
    baseRef,
    headRef,
    baseBranch: config.baseBranch,
    releaseBranch: config.releaseBranch,
    allowedTypes: config.allowedTypes,
    isSameRepo,
    authorLogin,
    linkedIssues,
    existingTagNames,
  });

  if (!result.ok) {
    await gh.upsertBotComment(
      prNumber,
      PR_GUARD_MARKER,
      [
        "⛔ **Pull Request Governance Check Failed**",
        "",
        ...result.errors.map((e) => `- ${e}`),
        "",
        "_Update the Pull Request title/description to automatically re-run this check._",
      ].join("\n")
    );
    throw new ActionRuntimeError(result.errors.join(" | "));
  }

  const priorComment = await gh.findCommentWithMarker(prNumber, PR_GUARD_MARKER);
  if (priorComment && priorComment.body.includes("⛔")) {
    await gh.upsertBotComment(prNumber, PR_GUARD_MARKER, "✅ **All Pull Request governance checks passed.**");
  }
  console.log(`PR #${prNumber} passed all GitOps governance checks.`);
}

export async function runPrCloseMode(gh, event) {
  const pr = event?.pull_request;
  if (!pr || !pr.merged) {
    console.log("Pull Request was not merged; nothing to close.");
    return;
  }

  const issueNumbers = extractLinkedIssueNumbers(pr.body || "");
  if (issueNumbers.length === 0) {
    console.log("No linked issue found in merged PR; nothing to close.");
    return;
  }
  if (issueNumbers.length > 1) {
    logWarning(
      `Merged PR #${pr.number} references multiple issues (${issueNumbers.map((n) => `#${n}`).join(", ")}); skipping auto-close to enforce 1 PR = 1 Issue.`
    );
    return;
  }

  const num = issueNumbers[0];
  const issueRes = await gh.rest(`/repos/${gh.repository}/issues/${num}`);
  if (!issueRes.ok || !issueRes.data || issueRes.data.pull_request) {
    logWarning(`Could not load linked Issue #${num} (HTTP ${issueRes.status}); skipping auto-close.`);
    return;
  }

  const prTitle = String(pr.title || "").trim();
  const issueTitle = String(issueRes.data.title || "").trim();
  if (prTitle !== issueTitle) {
    logWarning(
      `Skipping auto-close of Issue #${num}: title "${issueTitle}" does not match merged PR #${pr.number} title "${prTitle}".`
    );
    return;
  }

  if (issueRes.data.state === "closed") {
    console.log(`Linked Issue #${num} is already closed.`);
    return;
  }

  const closeRes = await gh.rest(`/repos/${gh.repository}/issues/${num}`, {
    method: "PATCH",
    body: { state: "closed", state_reason: "completed" },
  });
  if (closeRes.ok) {
    console.log(`Closed linked Issue #${num} after merging PR #${pr.number}.`);
  } else {
    logWarning(`Could not close Issue #${num}: HTTP ${closeRes.status}.`);
  }
}

async function fetchCommitsForRelease(gh, previousTag, headSha) {
  if (previousTag) {
    const commits = [];
    for (let page = 1; page <= 10; page += 1) {
      const cmp = await gh.rest(
        `/repos/${gh.repository}/compare/${encodeURIComponent(previousTag)}...${encodeURIComponent(headSha)}?per_page=100&page=${page}`
      );
      if (!cmp.ok || !Array.isArray(cmp.data?.commits)) {
        throw new ActionRuntimeError(
          `Failed to compare commits ${previousTag}...${headSha} (HTTP ${cmp.status}).`
        );
      }
      for (const c of cmp.data.commits) {
        if ((c.parents?.length ?? 0) <= 1) {
          commits.push({ sha: c.sha, message: c.commit?.message || "" });
        }
      }
      if (cmp.data.commits.length < 100) break;
    }
    return commits.reverse();
  }

  const commits = [];
  for (let page = 1; page <= 10; page += 1) {
    const res = await gh.rest(
      `/repos/${gh.repository}/commits?sha=${encodeURIComponent(headSha)}&per_page=100&page=${page}`
    );
    if (!res.ok || !Array.isArray(res.data)) {
      throw new ActionRuntimeError(`Failed to list commits for ${headSha} (HTTP ${res.status}).`);
    }
    if (res.data.length === 0) break;
    for (const c of res.data) {
      if ((c.parents?.length ?? 0) <= 1) {
        commits.push({ sha: c.sha, message: c.commit?.message || "" });
      }
    }
    if (res.data.length < 100) break;
  }
  return commits;
}

export async function runReleaseMode(gh, config, { headSha, gitRef = "", event = {} }) {
  if (event?.deleted || /^0+$/.test(String(headSha || ""))) {
    console.log("Ref deletion event detected; skipping release.");
    return;
  }

  const expectedRef = `refs/heads/${config.releaseBranch}`;
  if (gitRef && gitRef !== expectedRef) {
    throw new ActionRuntimeError(
      `Release mode must run on '${expectedRef}' (got '${gitRef}').`
    );
  }

  if (!headSha || !/^[0-9a-f]{40}$/i.test(headSha)) {
    throw new ActionRuntimeError(`Invalid GITHUB_SHA for release: '${headSha}'.`);
  }

  const headCommitRes = await gh.rest(`/repos/${gh.repository}/commits/${headSha}`);
  if (!headCommitRes.ok || !headCommitRes.data) {
    throw new ActionRuntimeError(`Failed to fetch HEAD commit ${headSha} (HTTP ${headCommitRes.status}).`);
  }

  const parents = headCommitRes.data.parents || [];
  if (parents.length < 2) {
    throw new ActionRuntimeError(
      `Release aborted: push to '${config.releaseBranch}' must be a merge commit from '${config.baseBranch}' (not squash or rebase).`
    );
  }

  const rawMessage = String(headCommitRes.data.commit?.message || "");
  const [headSubject, ...bodyLines] = rawMessage.split(/\r?\n/);
  const headBody = bodyLines.join("\n").trim();

  let target;
  try {
    target = parseReleaseCommitSubject(headSubject, config.releaseBranch);
  } catch (err) {
    throw new ActionRuntimeError(`Release aborted: ${err.message}`);
  }

  const allTags = await gh.listAllTags();
  const existingSameTag = allTags.find((t) => t.name === target.tag);
  if (existingSameTag) {
    if (existingSameTag.sha === headSha) {
      console.log(`Tag ${target.tag} already points to ${headSha}; skipping duplicate release.`);
      return;
    }
    throw new ActionRuntimeError(
      `Release aborted: tag ${target.tag} already exists on commit ${existingSameTag.sha}.`
    );
  }

  const otherTags = allTags.filter((t) => t.sha !== headSha);
  const latest = findLatestVersion(otherTags);

  if (latest && compareSemver(target.semver, latest) <= 0) {
    throw new ActionRuntimeError(
      `Release aborted: target version ${target.tag} is lower than or equal to existing release v${latest.version}.`
    );
  }

  const previousTag = latest ? `v${latest.version}` : null;
  const commits = await fetchCommitsForRelease(gh, previousTag, headSha);

  if (
    latest &&
    target.semver.major > latest.major &&
    !hasBreakingChangeMarker(headBody) &&
    !hasBreakingCommit(commits)
  ) {
    throw new ActionRuntimeError(
      `Release aborted: ${target.tag} increments MAJOR version from v${latest.version} without a BREAKING CHANGE note in the PR/merge commit or commits.`
    );
  }

  const commitDate = headCommitRes.data.commit?.committer?.date || new Date().toISOString();
  const changelog = generateChangelogMarkdown({
    version: target.version,
    previousTag,
    currentTag: target.tag,
    repoWebUrl: gh.repoWebUrl,
    dateIso: commitDate,
    commits,
    headBody,
  });

  const summary = extractReleaseSummary(headBody, { stripBreakingLines: true });
  const fullNotes = [summary, changelog].filter(Boolean).join("\n\n");
  const isPrerelease = Boolean(target.semver.prereleaseChannel);

  const releaseRes = await gh.rest(`/repos/${gh.repository}/releases`, {
    method: "POST",
    body: {
      tag_name: target.tag,
      target_commitish: headSha,
      name: target.tag,
      body: fullNotes,
      prerelease: isPrerelease,
      make_latest: isPrerelease ? "false" : "true",
    },
  });

  if (!releaseRes.ok) {
    throw new ActionRuntimeError(`Failed to publish GitHub Release ${target.tag} (HTTP ${releaseRes.status}).`);
  }

  setOutput("version", target.version);
  setOutput("tag", target.tag);
  setOutput("release-url", releaseRes.data?.html_url || "");
  console.log(`Published Git tag and GitHub Release ${target.tag} -> ${headSha}`);

  if (!isPrerelease && config.syncFloatingTags) {
    const majorTag = `v${target.semver.major}`;
    const minorTag = `v${target.semver.major}.${target.semver.minor}`;
    await gh.syncFloatingTag(majorTag, headSha);
    await gh.syncFloatingTag(minorTag, headSha);
    setOutput("major-tag", majorTag);
    setOutput("minor-tag", minorTag);
    console.log(`Synced floating tags ${majorTag} and ${minorTag} -> ${headSha}`);
  }
}
