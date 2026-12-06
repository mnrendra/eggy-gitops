/**
 * Pure, zero-dependency GitOps validation, configurable branch topology matrix,
 * trusted GitHub Bot rules, SemVer 2.0, and Conventional Commits changelog generator.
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
export const DEFAULT_DEV_ALIASES = ["dev", "development"];
export const DEFAULT_MAIN_ALLOWED_SOURCES = ["dev", "development", "hotfix", "release"];
export const DEFAULT_DEV_ALLOWED_SOURCES = ["main"];
export const DEFAULT_DEV_ALLOWED_PREFIXES = DEFAULT_COMMIT_TYPES.map((t) => `${t}/`);
export const DEFAULT_HOTFIX_ALLOWED_PREFIXES = ["fix/"];

/**
 * Recommended, safest official GitHub App bots bound to both their verified
 * GitHub App `[bot]` login (`user.type === "Bot"`) AND branch prefix.
 */
export const DEFAULT_DEV_ALLOWED_BOTS = [
  "dependabot[bot]:dependabot/",
  "renovate[bot]:renovate/",
  "step-security-bot[bot]:stepsecurity/",
];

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
const VALID_BOT_ACTOR_RE = /^[A-Za-z0-9_.-]+(?:\[bot\])?$/;
const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const SEMVER_PART = "(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(alpha|beta|rc)\\.(0|[1-9]\\d*))?";
const SEMVER_RE = new RegExp(`^v?${SEMVER_PART}$`);
const RELEASE_TITLE_RE = new RegExp(`^release: v(${SEMVER_PART})$`);
const RELEASE_COMMIT_SUBJECT_RE = new RegExp(`^release: v(${SEMVER_PART})(?:\\s*\\(#\\d+\\))?$`);

export class GitOpsError extends Error {}

function isNoneKeyword(raw) {
  const normalized = String(raw ?? "").trim().toLowerCase();
  return normalized === "none" || normalized === "false" || normalized === "-";
}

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

export function validateBranchPrefix(prefix, label = "branch prefix") {
  const raw = String(prefix ?? "").trim();
  const withSlash = raw.endsWith("/") ? raw : `${raw}/`;
  const stem = withSlash.slice(0, -1);
  validateBranchName(stem, label);
  return withSlash;
}

export function parseBranchList(raw, fallback = [], label = "branch list") {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return [...fallback];
  }
  if (isNoneKeyword(raw)) return [];
  const items = String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => validateBranchName(s, label));
  return [...new Set(items)];
}

export function parsePrefixList(raw, fallback = [], label = "prefix list") {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return [...fallback];
  }
  if (isNoneKeyword(raw)) return [];
  const items = String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => validateBranchPrefix(s, label));
  return [...new Set(items)];
}

/**
 * Parse trusted bot rules (`<bot-login>:<branch-prefix/>` or `<branch-prefix/>`).
 */
export function parseBotRules(raw, fallback = DEFAULT_DEV_ALLOWED_BOTS) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return parseBotRules(fallback.join(","), []);
  }
  if (isNoneKeyword(raw)) return [];

  const list = Array.isArray(raw) ? raw : String(raw).split(",");
  const rules = [];
  for (const item of list) {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const actor = item.actor ? String(item.actor).trim() : null;
      if (actor && (!VALID_BOT_ACTOR_RE.test(actor) || actor.length > 64)) {
        throw new GitOpsError(`Invalid bot actor in rule: '${actor}'.`);
      }
      const prefix = validateBranchPrefix(item.prefix, "bot branch prefix");
      rules.push({ actor, prefix });
      continue;
    }

    const entry = String(item ?? "").trim();
    if (!entry) continue;
    const colonIdx = entry.indexOf(":");
    if (colonIdx > 0) {
      const actor = entry.slice(0, colonIdx).trim();
      const rawPrefix = entry.slice(colonIdx + 1).trim();
      if (!VALID_BOT_ACTOR_RE.test(actor) || actor.length > 64) {
        throw new GitOpsError(`Invalid bot actor '${actor}' in dev-allowed-bots.`);
      }
      const prefix = validateBranchPrefix(rawPrefix, "bot branch prefix");
      rules.push({ actor, prefix });
    } else {
      const prefix = validateBranchPrefix(entry, "bot branch prefix");
      rules.push({ actor: null, prefix });
    }
  }
  return rules;
}

export function matchTrustedBotRule({
  headRef,
  authorLogin = "",
  authorType = "",
  isSameRepo = true,
  botRules = [],
}) {
  if (!isSameRepo || String(authorType).trim() !== "Bot") return null;
  const branch = String(headRef ?? "").trim();
  const login = String(authorLogin ?? "").trim().toLowerCase();

  for (const rule of botRules || []) {
    if (rule.actor && rule.actor.toLowerCase() !== login) continue;
    if (branch.startsWith(rule.prefix) && branch.length > rule.prefix.length) {
      return rule;
    }
  }
  return null;
}

/**
 * Build the complete target-branch governance matrix from configurable inputs
 * (with sensible defaults) plus optional `branch-matrix` JSON overrides.
 */
export function buildBranchMatrix({
  mainBranch = "main",
  devBranch = "dev",
  hotfixBranch = "hotfix",
  mainAllowedSources,
  devAllowedSources,
  devAllowedPrefixes,
  hotfixAllowedPrefixes,
  devAllowedBots,
  branchMatrixJson = "",
  allowedTypes = DEFAULT_COMMIT_TYPES,
} = {}) {
  const validMain = validateBranchName(mainBranch, "main-branch");
  const validDev = validateBranchName(devBranch, "dev-branch");
  if (validDev === validMain) {
    throw new GitOpsError("'dev-branch' and 'main-branch' must be different branches.");
  }

  let validHotfix = null;
  if (hotfixBranch !== undefined && hotfixBranch !== null && String(hotfixBranch).trim() !== "" && !isNoneKeyword(hotfixBranch)) {
    validHotfix = validateBranchName(hotfixBranch, "hotfix-branch");
    if (validHotfix === validMain || validHotfix === validDev) {
      throw new GitOpsError("'hotfix-branch' must be different from 'main-branch' and 'dev-branch'.");
    }
  }

  // "development" is automatically recognized as an optional alias of "dev".
  const devTargetCandidates =
    validDev === "dev"
      ? ["dev", "development"]
      : validDev === "development"
        ? ["development", "dev"]
        : [validDev];

  const defaultMainSources = [
    ...new Set([
      ...(validDev === "dev" || validDev === "development" ? ["dev", "development"] : [validDev]),
      ...(validHotfix ? [validHotfix] : []),
      "release",
    ]),
  ];
  const resolvedMainSources = parseBranchList(
    mainAllowedSources,
    defaultMainSources,
    "main-allowed-sources"
  );

  const resolvedDevSources = parseBranchList(
    devAllowedSources,
    [validMain],
    "dev-allowed-sources"
  );
  const defaultDevPrefixes = allowedTypes.map((t) => `${t}/`);
  const resolvedDevPrefixes = parsePrefixList(
    devAllowedPrefixes,
    defaultDevPrefixes,
    "dev-allowed-prefixes"
  );
  const resolvedHotfixPrefixes = parsePrefixList(
    hotfixAllowedPrefixes,
    DEFAULT_HOTFIX_ALLOWED_PREFIXES,
    "hotfix-allowed-prefixes"
  );
  const resolvedDevBots = parseBotRules(devAllowedBots, DEFAULT_DEV_ALLOWED_BOTS);

  const targets = new Map();

  for (const devTarget of devTargetCandidates) {
    targets.set(devTarget, {
      kind: "integration",
      allowedSources: [...resolvedDevSources],
      allowedPrefixes: [...resolvedDevPrefixes],
      allowedBots: [...resolvedDevBots],
      sameRepoForSources: true,
    });
  }

  if (validHotfix) {
    targets.set(validHotfix, {
      kind: "hotfix",
      allowedSources: [],
      allowedPrefixes: [...resolvedHotfixPrefixes],
      allowedBots: [],
      sameRepoForSources: true,
    });
  }

  targets.set(validMain, {
    kind: "release",
    allowedSources: [...resolvedMainSources],
    allowedPrefixes: [],
    allowedBots: [],
    sameRepoForSources: true,
  });

  if (branchMatrixJson && String(branchMatrixJson).trim()) {
    let parsedJson;
    try {
      parsedJson = JSON.parse(String(branchMatrixJson));
    } catch {
      throw new GitOpsError("Invalid JSON in 'branch-matrix' input.");
    }
    if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
      throw new GitOpsError("'branch-matrix' must be a JSON object mapping target branches to rules.");
    }

    for (const [rawTarget, rawRule] of Object.entries(parsedJson)) {
      if (FORBIDDEN_OBJECT_KEYS.has(rawTarget)) {
        throw new GitOpsError(`Forbidden key '${rawTarget}' in 'branch-matrix'.`);
      }
      const targetName = validateBranchName(rawTarget, "branch-matrix target");
      if (rawRule === null || rawRule === false) {
        targets.delete(targetName);
        continue;
      }
      if (typeof rawRule !== "object" || Array.isArray(rawRule)) {
        throw new GitOpsError(`Rule for '${targetName}' in 'branch-matrix' must be an object.`);
      }
      const existing = targets.get(targetName) || {
        kind: "integration",
        allowedSources: [],
        allowedPrefixes: [],
        allowedBots: [],
        sameRepoForSources: true,
      };
      const kind = rawRule.kind ? String(rawRule.kind).trim() : existing.kind;
      if (!["release", "hotfix", "integration"].includes(kind)) {
        throw new GitOpsError(
          `Invalid kind '${kind}' for '${targetName}' in 'branch-matrix' (expected 'release', 'hotfix', or 'integration').`
        );
      }
      targets.set(targetName, {
        kind,
        allowedSources:
          rawRule.allowedSources !== undefined
            ? Array.isArray(rawRule.allowedSources)
              ? rawRule.allowedSources.map((s) => validateBranchName(s, `${targetName}.allowedSources`))
              : parseBranchList(rawRule.allowedSources, [], `${targetName}.allowedSources`)
            : existing.allowedSources,
        allowedPrefixes:
          rawRule.allowedPrefixes !== undefined
            ? Array.isArray(rawRule.allowedPrefixes)
              ? rawRule.allowedPrefixes.map((p) => validateBranchPrefix(p, `${targetName}.allowedPrefixes`))
              : parsePrefixList(rawRule.allowedPrefixes, [], `${targetName}.allowedPrefixes`)
            : existing.allowedPrefixes,
        allowedBots:
          rawRule.allowedBots !== undefined
            ? parseBotRules(rawRule.allowedBots, [])
            : existing.allowedBots,
        sameRepoForSources:
          rawRule.sameRepoForSources !== undefined
            ? Boolean(rawRule.sameRepoForSources)
            : existing.sameRepoForSources,
      });
    }
  }

  return {
    mainBranch: validMain,
    devBranch: validDev,
    hotfixBranch: validHotfix,
    devCandidates: devTargetCandidates,
    targets,
  };
}

export function parseAllowedTypes(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return [...DEFAULT_COMMIT_TYPES];

  const items = trimmed
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  if (items.length === 0) {
    throw new GitOpsError(`Invalid allowed-types: '${raw}'.`);
  }

  for (const token of items) {
    if (!VALID_TYPE_TOKEN_RE.test(token) || token === "release") {
      throw new GitOpsError(`Invalid commit type '${token}' in allowed-types.`);
    }
  }

  return [...new Set(items)];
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

export function findLatestVersion(tagNames, { stableOnly = false } = {}) {
  const parsed = [];
  for (const raw of tagNames || []) {
    const text = String(typeof raw === "string" ? raw : raw?.name ?? "").trim();
    if (!text.startsWith("v")) continue;
    const sv = parseSemver(text.slice(1));
    if (!sv || `v${sv.version}` !== text) continue;
    if (stableOnly && sv.prereleaseChannel) continue;
    parsed.push(sv);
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

export function parseReleaseCommitSubject(rawSubject, mainBranch = "main") {
  const subject = String(rawSubject ?? "").trim();
  if (!subject || subject.length > MAX_TITLE_LENGTH) {
    throw new GitOpsError(`Invalid release commit subject length on '${mainBranch}'.`);
  }
  const match = subject.match(RELEASE_COMMIT_SUBJECT_RE);
  if (!match) {
    throw new GitOpsError(
      `HEAD commit on '${mainBranch}' must follow "release: v<version>" (got "${subject}").`
    );
  }
  const semver = parseSemver(match[1]);
  return { version: semver.version, tag: `v${semver.version}`, semver };
}

export function stripHtmlComments(text) {
  return boundedBody(text).replace(/<!--[\s\S]*?-->/g, "");
}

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
      if (trimmed === "") {
        if (fromIssuesBlock.size > 0) {
          inIssuesBlock = false;
        }
        continue;
      }
      if (!/^[-*]\s/.test(trimmed)) {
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

export function extractReleaseSummary(rawBody, { stripBreakingLines = false } = {}) {
  const clean = stripHtmlComments(rawBody);
  const lines = clean.split(/\r?\n/);
  const kept = [];
  let skippingListBlock = false;
  let sawListItem = false;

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
      sawListItem = false;
      continue;
    }
    if (skippingListBlock) {
      if (/^[-*]\s/.test(trimmed)) {
        sawListItem = true;
        continue;
      }
      if (trimmed === "" && !sawListItem) {
        continue;
      }
      skippingListBlock = false;
      sawListItem = false;
      if (trimmed === "") {
        continue;
      }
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
  return extractBreakingNotes(text).length > 0;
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

function matchesAnyPrefix(branchName, prefixes) {
  const value = String(branchName ?? "").trim();
  return (prefixes || []).some(
    (prefix) => value.startsWith(prefix) && value.length > prefix.length
  );
}

/**
 * Validate all PR governance rules against the resolved configurable branch matrix.
 */
export function validatePullRequest({
  prTitle,
  prBody,
  baseRef,
  headRef,
  mainBranch = "main",
  devBranch = "dev",
  hotfixBranch = "hotfix",
  allowedTypes = DEFAULT_COMMIT_TYPES,
  branchMatrix = null,
  isSameRepo = true,
  authorLogin = "",
  authorType = "",
  linkedIssues = [],
  existingTagNames = [],
}) {
  const errors = [];
  const title = String(prTitle ?? "").trim();
  const matrix =
    branchMatrix ||
    buildBranchMatrix({
      mainBranch,
      devBranch,
      hotfixBranch,
      allowedTypes,
    });

  const targetRule = matrix.targets.get(baseRef);
  if (!targetRule) {
    const allowedTargets = [...matrix.targets.keys()].map((b) => `'${b}'`).join(", ");
    errors.push(`Pull Requests may only target ${allowedTargets} (got '${baseRef}').`);
    return { ok: false, errors, parsedTitle: null };
  }

  // 1. Trusted GitHub Bot check (bound to `user.type === "Bot"` + same-repo + configured bot rules).
  const matchedBot = matchTrustedBotRule({
    headRef,
    authorLogin,
    authorType,
    isSameRepo,
    botRules: targetRule.allowedBots,
  });
  if (matchedBot) {
    if (!title || title.length > MAX_TITLE_LENGTH) {
      errors.push(`Bot Pull Request title must be between 1 and ${MAX_TITLE_LENGTH} characters.`);
    } else if (RELEASE_TITLE_RE.test(title) && targetRule.kind !== "release") {
      errors.push(`Bot Pull Request targeting '${baseRef}' must not use a 'release: v...' title.`);
    }
    return { ok: errors.length === 0, errors, parsedTitle: null, isTrustedBot: true };
  }

  // If a Bot opened a PR that is NOT allowed on this target branch, reject with a clear explanation.
  if (String(authorType).trim() === "Bot" && !matchedBot) {
    errors.push(
      `Bot '${authorLogin}' from branch '${headRef}' is not permitted to target '${baseRef}'.`
    );
    return { ok: false, errors, parsedTitle: null };
  }

  // 2. Special-case exact source branch into an integration target (e.g. `main -> dev`/`development`).
  const isExactAllowedIntegrationSource =
    targetRule.kind === "integration" && targetRule.allowedSources.includes(headRef);
  if (isExactAllowedIntegrationSource) {
    if (targetRule.sameRepoForSources && !isSameRepo) {
      errors.push(
        `Pull Requests from '${headRef}' into '${baseRef}' must originate from the same repository, not a fork.`
      );
      return { ok: false, errors, parsedTitle: null };
    }
    if (linkedIssues.length > 1) {
      errors.push(
        `1 Pull Request may link at most 1 Issue (found ${linkedIssues.length}: ${linkedIssues.map((i) => `#${i.number}`).join(", ")}).`
      );
    } else if (linkedIssues.length === 1) {
      const issue = linkedIssues[0];
      if (issue.isPullRequest) {
        errors.push(`#${issue.number} is a Pull Request, not an Issue.`);
      } else if (String(issue.title).trim() !== title) {
        errors.push(
          `Pull Request title "${title}" must match Issue #${issue.number} title "${String(issue.title).trim()}" (1 PR = 1 Issue).`
        );
      }
    }
    if (!title || title.length > MAX_TITLE_LENGTH) {
      errors.push(`Pull Request title must be between 1 and ${MAX_TITLE_LENGTH} characters.`);
    }
    return { ok: errors.length === 0, errors, parsedTitle: null };
  }

  // 3. Standard Issue-driven PRs (`release`, `hotfix`, and `integration` prefix branches).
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
    } else {
      if (issue.state && String(issue.state).trim().toLowerCase() !== "open") {
        errors.push(
          `Issue #${issue.number} is already ${issue.state}. Open a new Issue or reopen #${issue.number} to satisfy 1 Issue = 1 PR.`
        );
      }
      if (String(issue.title).trim() !== title) {
        errors.push(
          `Pull Request title "${title}" must match Issue #${issue.number} title "${String(issue.title).trim()}" (1 PR = 1 Issue).`
        );
      }
    }
  }

  // Check whether `headRef` is permitted by `targetRule` (`allowedSources` or `allowedPrefixes`).
  const sourceMatched =
    targetRule.allowedSources.includes(headRef) && (!targetRule.sameRepoForSources || isSameRepo);
  const prefixMatched = matchesAnyPrefix(headRef, targetRule.allowedPrefixes);

  if (!sourceMatched && !prefixMatched) {
    const allowedDesc = [
      ...targetRule.allowedSources.map((s) => `'${s}'`),
      ...targetRule.allowedPrefixes.map((p) => `'${p}*'`),
      ...targetRule.allowedBots.map((b) => (b.actor ? `${b.actor} ('${b.prefix}*')` : `'${b.prefix}*'`)),
    ].join(", ");
    errors.push(
      `Branch '${baseRef}' only accepts Pull Requests from ${allowedDesc || "configured sources"} (got '${headRef}'${!isSameRepo && targetRule.allowedSources.includes(headRef) ? " from fork" : ""}).`
    );
  }

  if (targetRule.kind === "release") {
    if (parsedTitle && parsedTitle.kind !== "release") {
      errors.push(
        `Pull Requests targeting '${baseRef}' must be named "release: v<version>" (e.g. "release: v1.0.0").`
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
          `Release Pull Requests targeting '${baseRef}' must include a concise release note summary in the description.`
        );
      }

      if (latest && parsedTitle.semver.major > latest.major && !hasBreakingChangeMarker(prBody)) {
        errors.push(
          `Release v${parsedTitle.version} increments the MAJOR version from v${latest.version}; you must include "BREAKING CHANGE: <explanation>" in both the Pull Request description and the merge commit description.`
        );
      }
    }
  } else if (targetRule.kind === "hotfix") {
    const hotfixCommitTypes = targetRule.allowedPrefixes
      .map((p) => p.slice(0, -1))
      .filter((t) => allowedTypes.includes(t));
    if (parsedTitle && parsedTitle.kind !== "work") {
      errors.push(`Pull Requests targeting '${baseRef}' must use a work commit title, not "${title}".`);
    } else if (
      parsedTitle &&
      hotfixCommitTypes.length > 0 &&
      !hotfixCommitTypes.includes(parsedTitle.type)
    ) {
      errors.push(
        `Pull Requests targeting '${baseRef}' must use ${hotfixCommitTypes.map((t) => `'${t}: ...'`).join(" or ")} (got "${title}").`
      );
    }
  } else if (targetRule.kind === "integration") {
    if (parsedTitle && parsedTitle.kind === "release") {
      errors.push(
        `Pull Requests targeting '${baseRef}' must use a Conventional Commit title (e.g. "feat: ..."), not "${title}".`
      );
    }
  }

  return { ok: errors.length === 0, errors, parsedTitle };
}

function linkifySubject(subject, repoWebUrl) {
  return subject.replace(/#(\d+)\b/g, `[#$1](${repoWebUrl}/issues/$1)`);
}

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
