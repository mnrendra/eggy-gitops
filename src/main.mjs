import { readFileSync } from "node:fs";
import {
  GitOpsError,
  parseAllowedTypes,
  parseAuthorAssociations,
  validateBranchName,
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

  const baseBranch = validateBranchName(getInput("base-branch", "dev"), "base-branch");
  const releaseBranch = validateBranchName(getInput("release-branch", "main"), "release-branch");
  if (baseBranch === releaseBranch) {
    throw new ActionRuntimeError("'base-branch' and 'release-branch' must be different branches.");
  }

  const config = {
    baseBranch,
    releaseBranch,
    syncFloatingTags: parseBoolean("sync-floating-tags", getInput("sync-floating-tags", "true")),
    allowedTypes: parseAllowedTypes(getInput("allowed-types", "")),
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
