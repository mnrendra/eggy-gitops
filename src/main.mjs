import { readFileSync } from "node:fs";
import {
  DEFAULT_COMMIT_TYPES,
  GitOpsError,
  buildBranchMatrix,
  parseAllowedTypes,
  parseAuthorAssociations,
} from "./gitops.mjs";
import {
  ActionRuntimeError,
  createGitHubClient,
  getInput,
  logError,
  parseBoolean,
  parseTimeout,
  setOutput,
} from "./github.mjs";
import { runIssueMode, runPrCloseMode, runPrValidateMode, runReleaseMode } from "./handlers.mjs";

const VALID_MODES = new Set(["auto", "issue", "pr-validate", "pr-close", "release"]);
const DEFAULT_DEV_PREFIXES_CSV = DEFAULT_COMMIT_TYPES.map((t) => `${t}/`).join(",");

function resolveMode(requestedMode, eventName, event) {
  if (requestedMode !== "auto") return requestedMode;

  if (eventName === "issues") return "issue";
  if (eventName === "pull_request") {
    return event?.action === "closed" ? "pr-close" : "pr-validate";
  }
  if (eventName === "pull_request_target") {
    if (event?.action === "closed") return "pr-close";
    return "pr-validate";
  }
  if (eventName === "push") return "release";

  throw new ActionRuntimeError(
    `Cannot auto-detect mode for GitHub event '${eventName}'. Set input 'mode' explicitly.`
  );
}

function loadEventPayload() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) return {};
  try {
    return JSON.parse(readFileSync(eventPath, "utf8"));
  } catch {
    throw new ActionRuntimeError("Failed to parse GITHUB_EVENT_PATH JSON payload.");
  }
}

async function run() {
  const rawMode = getInput("mode", "auto").toLowerCase();
  if (!VALID_MODES.has(rawMode)) {
    throw new ActionRuntimeError(`Invalid mode '${rawMode}'.`);
  }

  const token = getInput("github-token", process.env.GITHUB_TOKEN || "");
  if (token) {
    console.log(`::add-mask::${token}`);
  }

  const rawAllowedTypes = getInput("allowed-types", "");
  const allowedTypes = parseAllowedTypes(rawAllowedTypes);
  const rawDevPrefixes = getInput("dev-allowed-prefixes", "");
  const effectiveDevPrefixes =
    !rawDevPrefixes || (rawAllowedTypes && rawDevPrefixes === DEFAULT_DEV_PREFIXES_CSV)
      ? ""
      : rawDevPrefixes;

  const branchMatrix = buildBranchMatrix({
    mainBranch: getInput("main-branch", "main"),
    devBranch: getInput("dev-branch", "dev"),
    hotfixBranch: getInput("hotfix-branch", "hotfix"),
    mainAllowedSources: getInput("main-allowed-sources", ""),
    devAllowedSources: getInput("dev-allowed-sources", ""),
    devAllowedPrefixes: effectiveDevPrefixes,
    hotfixAllowedPrefixes: getInput("hotfix-allowed-prefixes", ""),
    devAllowedBots: getInput("dev-allowed-bots", ""),
    branchMatrixJson: getInput("branch-matrix", ""),
    allowedTypes,
  });

  const config = {
    mainBranch: branchMatrix.mainBranch,
    devBranch: branchMatrix.devBranch,
    hotfixBranch: branchMatrix.hotfixBranch,
    branchMatrix,
    allowedTypes,
    syncFloatingTags: parseBoolean("sync-floating-tags", getInput("sync-floating-tags", "true")),
    branchAuthorAssociations: parseAuthorAssociations(
      getInput("branch-author-associations", "OWNER,MEMBER,COLLABORATOR")
    ),
    timeoutMs: parseTimeout(getInput("timeout-ms", "15000")),
  };

  const event = loadEventPayload();
  const mode = resolveMode(rawMode, process.env.GITHUB_EVENT_NAME || "", event);
  setOutput("mode", mode);

  const gh = createGitHubClient({
    token,
    repository: process.env.GITHUB_REPOSITORY || "",
    apiUrl: process.env.GITHUB_API_URL,
    graphqlUrl: process.env.GITHUB_GRAPHQL_URL,
    serverUrl: process.env.GITHUB_SERVER_URL,
    timeoutMs: config.timeoutMs,
  });

  if (mode === "issue") {
    await runIssueMode(gh, event, config);
  } else if (mode === "pr-validate") {
    await runPrValidateMode(gh, event, config);
  } else if (mode === "pr-close") {
    await runPrCloseMode(gh, event);
  } else if (mode === "release") {
    await runReleaseMode(gh, config, {
      headSha: process.env.GITHUB_SHA || "",
      gitRef: process.env.GITHUB_REF || "",
      event,
    });
  }
}

run().catch((err) => {
  const known = err instanceof ActionRuntimeError || err instanceof GitOpsError;
  logError(known ? err.message : `Unexpected error: ${err?.message || err}`);
  process.exitCode = 1;
});
