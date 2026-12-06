/**
 * Pure, zero-dependency GitOps validation, SemVer 2.0, and Conventional Commits
 * changelog generator.
 */

export const DEFAULT_COMMIT_TYPES = [
  "feat",
  "fix",
  "security",
  "perf",
  "refactor",
  "docs",
  "build",
  "ci",
  "chore",
  "test",
  "style",
  "revert",
];

export const DEFAULT_BRANCH_AUTHOR_ASSOCIATIONS = ["OWNER", "MEMBER", "COLLABORATOR"];

const TYPE_SECTIONS = [
  ["feat", "Features"],
  ["fix", "Bug Fixes"],
  ["security", "Security"],
  ["perf", "Performance Improvements"],
  ["revert", "Reverts"],
  ["refactor", "Code Refactoring"],
  ["docs", "Documentation"],
  ["build", "Build System"],
  ["ci", "Continuous Integration"],
  ["chore", "Maintenance"],
  ["test", "Tests"],
  ["style", "Styles"],
];

const MAX_TITLE_LENGTH = 256;
const MAX_BODY_LENGTH = 65_536;
const VALID_TYPE_TOKEN_RE = /^[a-z][a-z0-9-]{0,31}$/;
const VALID_BRANCH_NAME_RE = /^[A-Za-z0-9._/-]{1,255}$/;

const SEMVER_PART = "(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(alpha|beta|rc)\\.(0|[1-9]\\d*))?";
const SEMVER_RE = new RegExp(`^v?${SEMVER_PART}$`);
const RELEASE_TITLE_RE = new RegExp(`^release: v(${SEMVER_PART})$`);
const RELEASE_COMMIT_SUBJECT_RE = new RegExp(`^release: v(${SEMVER_PART})(?:\\s*\\(#\\d+\\))?$`);

export class GitOpsError extends Error {}

export function validateBranchName(name, label = "branch") {
  const value = String(name ?? "").trim();
  if (
    !VALID_BRANCH_NAME_RE.test(value) ||
    value.includes("..") ||
    value.includes("//") ||
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.startsWith(".") ||
    value.endsWith(".") ||
    value.endsWith(".lock")
  ) {
    throw new GitOpsError(`Invalid ${label} name: '${value}'.`);
  }
  return value;
}

export function parseAllowedTypes(raw) {
  const list = String(raw || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => VALID_TYPE_TOKEN_RE.test(s) && s !== "release");
  return list.length > 0 ? [...new Set(list)] : DEFAULT_COMMIT_TYPES;
}

export function parseAuthorAssociations(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return new Set(DEFAULT_BRANCH_AUTHOR_ASSOCIATIONS);
  const items = trimmed
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  if (items.includes("ALL") || items.includes("*")) return new Set(["*"]);
  const valid = items.filter((s) => /^[A-Z_]{2,32}$/.test(s));
  if (valid.length === 0) {
    throw new GitOpsError(`Invalid branch-author-associations: '${raw}'.`);
  }
  return new Set(valid);
}

function boundedBody(rawBody) {
  const str = String(rawBody ?? "");
  return str.length > MAX_BODY_LENGTH ? str.slice(0, MAX_BODY_LENGTH) : str;
}

export function parseSemver(raw) {
  const text = String(raw ?? "").trim();
  if (text.length > 64) return null;
  const match = text.match(SEMVER_RE);
  if (!match) return null;
  return {
    version: `${match[1]}.${match[2]}.${match[3]}${match[4] ? `-${match[4]}.${match[5]}` : ""}`,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prereleaseChannel: match[4] || null,
    prereleaseNumber: match[5] !== undefined ? Number(match[5]) : null,
  };
}

/**
 * Compare two SemVer 2.0 versions: returns -1 if a < b, 0 if a == b, 1 if a > b.
 */
export function compareSemver(a, b) {
  const pa = typeof a === "string" ? parseSemver(a) : a;
  const pb = typeof b === "string" ? parseSemver(b) : b;
  if (!pa || !pb) {
    throw new GitOpsError(`Invalid SemVer comparison: '${a}' vs '${b}'.`);
  }

  for (const field of ["major", "minor", "patch"]) {
    if (pa[field] !== pb[field]) return pa[field] > pb[field] ? 1 : -1;
  }

  if (!pa.prereleaseChannel && !pb.prereleaseChannel) return 0;
  // Normal version has higher precedence than a prerelease (1.0.0 > 1.0.0-rc.1).
  if (!pa.prereleaseChannel) return 1;
  if (!pb.prereleaseChannel) return -1;

  if (pa.prereleaseChannel !== pb.prereleaseChannel) {
    return pa.prereleaseChannel > pb.prereleaseChannel ? 1 : -1;
  }
  if (pa.prereleaseNumber !== pb.prereleaseNumber) {
    return pa.prereleaseNumber > pb.prereleaseNumber ? 1 : -1;
  }
  return 0;
}

export function findLatestVersion(tagNames) {
  const parsed = [];
  for (const raw of tagNames || []) {
    const text = String(typeof raw === "string" ? raw : raw?.name ?? "").trim();
    if (!text.startsWith("v")) continue;
    const sv = parseSemver(text.slice(1));
    if (sv && `v${sv.version}` === text) parsed.push(sv);
  }
  if (parsed.length === 0) return null;
  parsed.sort((a, b) => compareSemver(b, a));
  return parsed[0];
}

export function suggestNextPatchVersion(latest) {
  const sv = typeof latest === "string" ? parseSemver(latest) : latest;
  if (!sv) return "0.1.0";
  if (sv.prereleaseChannel) {
    return `${sv.major}.${sv.minor}.${sv.patch}-${sv.prereleaseChannel}.${sv.prereleaseNumber + 1}`;
  }
  return `${sv.major}.${sv.minor}.${sv.patch + 1}`;
}

export function toBranchSlug(description) {
  const slug = String(description ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56)
    .replace(/-+$/g, "");
  return slug || "task";
}

export function parseIssueOrPrTitle(rawTitle, allowedTypes = DEFAULT_COMMIT_TYPES) {
  const title = String(rawTitle ?? "").trim();
  if (!title || title.length > MAX_TITLE_LENGTH) {
    throw new GitOpsError(
      `Issue/PR title must be between 1 and ${MAX_TITLE_LENGTH} characters.`
    );
  }

  const safeTypes = (allowedTypes || DEFAULT_COMMIT_TYPES).filter(
    (t) => VALID_TYPE_TOKEN_RE.test(t) && t !== "release"
  );
  const types = safeTypes.length > 0 ? safeTypes : DEFAULT_COMMIT_TYPES;

  const releaseMatch = title.match(RELEASE_TITLE_RE);
  if (releaseMatch) {
    const semver = parseSemver(releaseMatch[1]);
    return {
      kind: "release",
      title,
      version: semver.version,
      tag: `v${semver.version}`,
      semver,
    };
  }

  const workRe = new RegExp(
    `^(${types.join("|")})(?:\\(([a-z0-9._-]{1,32})\\))?(!)?: ([^\\s].*)$`
  );
  const workMatch = title.match(workRe);
  if (workMatch) {
    const [, type, scope, bang, description] = workMatch;
    const cleanDesc = description.trim();
    return {
      kind: "work",
      title,
      type,
      scope: scope || null,
      breaking: Boolean(bang),
      description: cleanDesc,
      branchName: `${type}/${toBranchSlug(cleanDesc)}`,
    };
  }

  throw new GitOpsError(
    `Invalid title "${title}". Regular titles must start with a Conventional Commit prefix (${types.join(", ")}) — e.g. "chore: update md files" — and release titles must use "release: v<major>.<minor>.<patch>" (e.g. "release: v1.0.0").`
  );
}

export function parseReleaseCommitSubject(rawSubject, releaseBranch = "main") {
  const subject = String(rawSubject ?? "").trim();
  if (!subject || subject.length > MAX_TITLE_LENGTH) {
    throw new GitOpsError(`Invalid release commit subject length on '${releaseBranch}'.`);
  }
  const match = subject.match(RELEASE_COMMIT_SUBJECT_RE);
  if (!match) {
    throw new GitOpsError(
      `HEAD commit on '${releaseBranch}' must follow "release: v<version>" (got "${subject}").`
    );
  }
  const semver = parseSemver(match[1]);
  return { version: semver.version, tag: `v${semver.version}`, semver };
}

export function stripHtmlComments(text) {
  return boundedBody(text).replace(/<!--[\s\S]*?-->/g, "");
}

/**
 * Extract linked issue numbers:
 * 1. If an `issues:` section is present with `#N` entries, it is authoritative
 *    (so prose like "Fixes #2" inside release notes never pollutes `1 PR = 1 Issue`).
 * 2. Otherwise, fall back to `Closes/Fixes/Resolves #N` keywords.
 */
export function extractLinkedIssueNumbers(rawBody) {
  const clean = stripHtmlComments(rawBody);
  const fromIssuesBlock = new Set();

  const lines = clean.split(/\r?\n/);
  let inIssuesBlock = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^issues\s*:/i.test(trimmed)) {
      inIssuesBlock = true;
      for (const m of trimmed.matchAll(/#(\d+)\b/g)) fromIssuesBlock.add(Number(m[1]));
      continue;
    }
    if (inIssuesBlock) {
      if (/^(?:commits?|release\s+notes?|summary|---+|##+\s)/i.test(trimmed)) {
        inIssuesBlock = false;
        continue;
      }
      if (trimmed !== "" && !/^[-*]\s/.test(trimmed)) {
        inIssuesBlock = false;
        continue;
      }
      for (const m of trimmed.matchAll(/#(\d+)\b/g)) fromIssuesBlock.add(Number(m[1]));
    }
  }

  if (fromIssuesBlock.size > 0) {
    return [...fromIssuesBlock];
  }

  const fromKeywords = new Set();
  for (const match of clean.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b/gi)) {
    fromKeywords.add(Number(match[1]));
  }
  return [...fromKeywords];
}

/**
 * Extract human-written short release notes / summary from a PR or merge commit body.
 */
export function extractReleaseSummary(rawBody, { stripBreakingLines = false } = {}) {
  const clean = stripHtmlComments(rawBody);
  const lines = clean.split(/\r?\n/);
  const kept = [];
  let skippingListBlock = false;

  for (const line of lines) {
    const trimmed = line.trim();

    if (/^\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s*(?:#\d+)?\s*$/i.test(trimmed)) {
      continue;
    }
    if (stripBreakingLines && /^BREAKING[ -]CHANGES?\s*:/i.test(trimmed)) {
      continue;
    }
    if (/^(?:issues?|commits?)\s*:/i.test(trimmed)) {
      skippingListBlock = true;
      continue;
    }
    if (skippingListBlock) {
      if (trimmed === "" || /^[-*]\s/.test(trimmed)) {
        continue;
      }
      skippingListBlock = false;
    }
    if (/^release\s+notes?\s*:\s*$/i.test(trimmed) || /^##+\s*release\s+notes?\s*$/i.test(trimmed)) {
      continue;
    }
    const inlineMatch = trimmed.match(/^release\s+notes?\s*:\s*(.+)$/i);
    if (inlineMatch) {
      kept.push(inlineMatch[1].trim());
      continue;
    }
    kept.push(line);
  }

  return kept.join("\n").trim();
}

export function extractBreakingNotes(text) {
  const clean = stripHtmlComments(text);
  const notes = [];
  for (const line of clean.split(/\r?\n/)) {
    const m = line.trim().match(/^BREAKING[ -]CHANGES?\s*:\s*(.+)$/);
    if (m) notes.push(m[1].trim());
  }
  return notes;
}

export function hasBreakingChangeMarker(text) {
  return /\bBREAKING[ -]CHANGES?\b/.test(stripHtmlComments(text));
}

export function hasBreakingCommit(commits) {
  return (commits || []).some(
    ({ message }) =>
      /^[a-z][a-z0-9-]*(?:\([^)]+\))?!:/m.test(boundedBody(message)) ||
      hasBreakingChangeMarker(message)
  );
}

function singleLine(text) {
  return String(text ?? "").replace(/<!--/g, "< !--").replace(/[\r\n]+/g, " ").trim();
}

/**
 * Format the canonical PR description:
 * - Work PRs (`any -> dev`): `issues:` then `commits:` (plus any extra notes).
 * - Release PRs (`dev -> main`): concise release notes at the top, with
 *   `issues:` and `commits:` placed below the release notes.
 */
export function buildPrDescription({ issue, commits = [], existingBody = "", isRelease = false }) {
  const metaSections = [];

  if (issue && typeof issue.number === "number" && issue.title) {
    metaSections.push(`issues:\n- ${singleLine(issue.title)} (#${issue.number})`);
  }

  const commitLines = (commits || [])
    .filter((c) => c && typeof c.sha === "string" && c.sha.length >= 7)
    .map((c) => {
      const subject = singleLine(String(c.message || "").split(/\r?\n/)[0]) || "commit";
      return `- ${subject} (${c.sha.slice(0, 7)})`;
    });

  if (commitLines.length > 0) {
    metaSections.push(`commits:\n${commitLines.join("\n")}`);
  }

  const extraNotes = extractReleaseSummary(existingBody);
  if (!extraNotes) {
    return metaSections.join("\n\n");
  }

  if (isRelease) {
    return [extraNotes, ...metaSections].join("\n\n");
  }

  return [...metaSections, extraNotes].join("\n\n");
}

/**
 * Validate all PR governance rules for `any -> baseBranch` and `baseBranch -> releaseBranch`.
 */
export function validatePullRequest({
  prTitle,
  prBody,
  baseRef,
  headRef,
  baseBranch = "dev",
  releaseBranch = "main",
  allowedTypes = DEFAULT_COMMIT_TYPES,
  isSameRepo = true,
  authorLogin = "",
  linkedIssues = [],
  existingTagNames = [],
}) {
  const errors = [];
  const title = String(prTitle ?? "").trim();

  if (authorLogin === "dependabot[bot]") {
    if (baseRef !== baseBranch) {
      errors.push(`Dependabot PRs must target '${baseBranch}', not '${baseRef}'.`);
      return { ok: false, errors };
    }
    try {
      const parsed = parseIssueOrPrTitle(title, allowedTypes);
      if (parsed.kind !== "work") {
        errors.push("Dependabot PR title must use a Conventional Commit prefix.");
      }
    } catch (err) {
      errors.push(err.message);
    }
    return { ok: errors.length === 0, errors };
  }

  let parsedTitle = null;
  try {
    parsedTitle = parseIssueOrPrTitle(title, allowedTypes);
  } catch (err) {
    errors.push(err.message);
  }

  if (linkedIssues.length === 0) {
    errors.push(
      'Every Pull Request must link to 1 relevant Issue (e.g. `Closes #12` or `issues:\\n- <issue-title> (#12)`).'
    );
  } else if (linkedIssues.length > 1) {
    errors.push(
      `1 Pull Request must link to exactly 1 Issue (found ${linkedIssues.length}: ${linkedIssues.map((i) => `#${i.number}`).join(", ")}).`
    );
  } else {
    const issue = linkedIssues[0];
    if (issue.isPullRequest) {
      errors.push(`#${issue.number} is a Pull Request, not an Issue. Link the relevant Issue instead.`);
    } else if (String(issue.title).trim() !== title) {
      errors.push(
        `Pull Request title "${title}" must match Issue #${issue.number} title "${String(issue.title).trim()}" (1 PR = 1 Issue).`
      );
    }
  }

  if (baseRef === releaseBranch) {
    if (!isSameRepo || headRef !== baseBranch) {
      errors.push(
        `Pull Requests targeting '${releaseBranch}' must come exclusively from the '${baseBranch}' branch (got '${headRef}').`
      );
    }

    if (parsedTitle && parsedTitle.kind !== "release") {
      errors.push(
        `Pull Requests from '${baseBranch}' to '${releaseBranch}' must be named "release: v<version>" (e.g. "release: v1.0.0").`
      );
    }

    if (parsedTitle && parsedTitle.kind === "release") {
      const latest = findLatestVersion(existingTagNames);
      if (latest && compareSemver(parsedTitle.semver, latest) <= 0) {
        const nextSuggested = suggestNextPatchVersion(latest);
        errors.push(
          `Release version v${parsedTitle.version} must be strictly higher than existing release v${latest.version}. Please rename this Pull Request (and its linked Issue) to a higher version such as "release: v${nextSuggested}".`
        );
      }

      const summary = extractReleaseSummary(prBody);
      if (!summary) {
        errors.push(
          `Release Pull Requests targeting '${releaseBranch}' must include a concise release note summary in the description.`
        );
      }

      if (latest && parsedTitle.semver.major > latest.major && !hasBreakingChangeMarker(prBody)) {
        errors.push(
          `Release v${parsedTitle.version} increments the MAJOR version from v${latest.version}; you must include "BREAKING CHANGE: <explanation>" in both the Pull Request description and the merge commit description.`
        );
      }
    }
  } else if (baseRef === baseBranch) {
    if (headRef === releaseBranch) {
      errors.push(`Do not open a Pull Request from '${releaseBranch}' to '${baseBranch}'.`);
    }
    if (parsedTitle && parsedTitle.kind === "release") {
      errors.push(
        `Pull Requests targeting '${baseBranch}' must use a Conventional Commit title (e.g. "feat: ..."), not "${title}". Release titles ("release: v...") are only for '${baseBranch}' -> '${releaseBranch}'.`
      );
    }
  } else {
    errors.push(
      `Pull Requests must target either '${baseBranch}' (work PRs) or '${releaseBranch}' (release PRs from '${baseBranch}'), got '${baseRef}'.`
    );
  }

  return { ok: errors.length === 0, errors, parsedTitle };
}

function linkifySubject(subject, repoWebUrl) {
  return subject.replace(/#(\d+)\b/g, `[#$1](${repoWebUrl}/issues/$1)`);
}

/**
 * Pure Conventional Commits Markdown changelog generator (zero external packages).
 */
export function generateChangelogMarkdown({
  version,
  previousTag = null,
  currentTag,
  repoWebUrl,
  dateIso = new Date().toISOString().slice(0, 10),
  commits = [],
  headBody = "",
}) {
  const datePart = String(dateIso).slice(0, 10);
  const headingTitle = previousTag
    ? `[${version}](${repoWebUrl}/compare/${previousTag}...${currentTag})`
    : version;
  const sections = new Map(TYPE_SECTIONS.map(([type]) => [type, []]));
  const otherSection = [];
  const breakingItems = [...extractBreakingNotes(headBody)];

  for (const item of commits) {
    const hash = String(item.hash || item.sha || "").trim();
    const shortHash = hash.slice(0, 7);
    const fullMessage = boundedBody(item.message).trim();
    if (!fullMessage) continue;

    const [firstLine, ...restLines] = fullMessage.split(/\r?\n/);
    const bodyText = restLines.join("\n");
    for (const note of extractBreakingNotes(bodyText)) {
      if (!breakingItems.includes(note)) breakingItems.push(note);
    }

    const m = firstLine.trim().match(/^([a-z][a-z0-9-]*)(?:\(([^)]+)\))?(!)?:\s*(.+)$/);
    if (!m) continue;
    const [, type, scope, bang, rawSubject] = m;
    if (type === "release" || type === "merge") continue;

    const subject = linkifySubject(rawSubject.trim(), repoWebUrl);
    if (bang && !breakingItems.includes(rawSubject.trim())) {
      breakingItems.push(rawSubject.trim());
    }

    const scopePrefix = scope ? `**${scope}:** ` : "";
    const commitLink = hash ? ` ([${shortHash}](${repoWebUrl}/commit/${hash}))` : "";
    const bullet = `* ${scopePrefix}${subject}${commitLink}`;

    if (sections.has(type)) {
      sections.get(type).push(bullet);
    } else {
      otherSection.push(bullet);
    }
  }

  const out = [`## ${headingTitle} (${datePart})`];

  if (breakingItems.length > 0) {
    out.push("", "### ⚠ BREAKING CHANGES", "", ...breakingItems.map((n) => `* ${linkifySubject(n, repoWebUrl)}`));
  }

  for (const [type, sectionTitle] of TYPE_SECTIONS) {
    const items = sections.get(type);
    if (items && items.length > 0) {
      out.push("", `### ${sectionTitle}`, "", ...items);
    }
  }

  if (otherSection.length > 0) {
    out.push("", "### Other Changes", "", ...otherSection);
  }

  return out.join("\n");
}
