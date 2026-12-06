import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const MAIN = fileURLToPath(new URL("../src/main.mjs", import.meta.url));
const DEV_SHA = "1111111111111111111111111111111111111111";
const HEAD_SHA = "2222222222222222222222222222222222222222";
const PREV_SHA = "9999999999999999999999999999999999999999";

async function withMockGitHub(handler, run) {
  const calls = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const parsedBody = body ? JSON.parse(body) : null;
      calls.push({ method: req.method, url: req.url, body: parsedBody });
      handler(req, res, parsedBody);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    return await run(origin, calls);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

function runAction(origin, eventName, eventPayload, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "eggy-gitops-"));
  const outputPath = join(dir, "output");
  const eventPath = join(dir, "event.json");
  writeFileSync(outputPath, "");
  writeFileSync(eventPath, JSON.stringify(eventPayload));

  return new Promise((resolve) => {
    const child = spawn(process.execPath, [MAIN], {
      env: {
        PATH: process.env.PATH,
        GITHUB_TOKEN: "ghs_mockToken0123456789abcdefghij",
        GITHUB_REPOSITORY: "octo/example",
        GITHUB_API_URL: origin,
        GITHUB_GRAPHQL_URL: `${origin}/graphql`,
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_EVENT_NAME: eventName,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_OUTPUT: outputPath,
        GITHUB_SHA: HEAD_SHA,
        GITHUB_REF: "refs/heads/main",
        ...extraEnv,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) =>
      resolve({ code, stdout, stderr, output: readFileSync(outputPath, "utf8") })
    );
  });
}

function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

test("issue mode creates branch from dev for trusted author and ignores spoofed user comments", async () => {
  await withMockGitHub(
    (req, res) => {
      if (req.url.endsWith("/comments?per_page=100")) {
        // Spoofed comment by a regular User must be ignored!
        return json(res, 200, [
          {
            id: 99,
            user: { type: "User" },
            body: "<!-- eggy-gitops:issue-guard -->\n<!-- eggy-gitops:issue-branch:spoofed -->",
          },
        ]);
      }
      if (req.url.endsWith("/git/ref/heads/dev")) return json(res, 200, { object: { sha: DEV_SHA } });
      if (req.url.endsWith("/git/ref/heads/chore/update-md-files")) return json(res, 404, {});
      if (req.url === "/graphql") return json(res, 200, { errors: [{ message: "not linked" }] });
      if (req.url.endsWith("/git/refs") && req.method === "POST") return json(res, 201, {});
      if (req.url.endsWith("/issues/5/comments") && req.method === "POST") return json(res, 201, { id: 1 });
      json(res, 404, {});
    },
    async (origin, calls) => {
      const res = await runAction(origin, "issues", {
        action: "opened",
        issue: {
          number: 5,
          title: "chore: update md files",
          node_id: "I_5",
          author_association: "OWNER",
        },
      });
      assert.equal(res.code, 0, res.stderr);
      assert.match(res.output, /branch<<ghadelim_[0-9a-f]+\nchore\/update-md-files\n/);
      assert.ok(
        calls.some(
          (c) =>
            c.method === "POST" &&
            c.url.endsWith("/git/refs") &&
            c.body.ref === "refs/heads/chore/update-md-files"
        )
      );
      // Must POST a new bot comment rather than PATCHing the spoofed user comment #99.
      assert.ok(!calls.some((c) => c.method === "PATCH" && c.url.endsWith("/comments/99")));
    }
  );
});

test("issue mode blocks branch-spam from untrusted NONE public users", async () => {
  await withMockGitHub(
    (req, res) => {
      if (req.url.endsWith("/comments?per_page=100")) return json(res, 200, []);
      if (req.url.endsWith("/issues/6/comments") && req.method === "POST") return json(res, 201, { id: 2 });
      json(res, 404, {});
    },
    async (origin, calls) => {
      const res = await runAction(origin, "issues", {
        action: "opened",
        issue: { number: 6, title: "feat: external suggestion", author_association: "NONE" },
      });
      assert.equal(res.code, 0, res.stderr);
      assert.ok(!calls.some((c) => c.url.includes("/git/refs")));
    }
  );
});

test("issue mode updates PR title instructions on title edit without creating a duplicate branch", async () => {
  await withMockGitHub(
    (req, res) => {
      if (req.url.endsWith("/comments?per_page=100")) {
        return json(res, 200, [
          {
            id: 42,
            user: { type: "Bot" },
            body: "<!-- eggy-gitops:issue-guard -->\n<!-- eggy-gitops:issue-branch:feat/old-name -->\nOld text",
          },
        ]);
      }
      if (req.url.endsWith("/issues/comments/42") && req.method === "PATCH") return json(res, 200, { id: 42 });
      json(res, 404, {});
    },
    async (origin, calls) => {
      const res = await runAction(origin, "issues", {
        action: "edited",
        issue: { number: 7, title: "feat: renamed clean title", author_association: "MEMBER" },
      });
      assert.equal(res.code, 0, res.stderr);
      assert.ok(!calls.some((c) => c.url.includes("/git/refs")));
      const patchCall = calls.find((c) => c.method === "PATCH" && c.url.endsWith("/issues/comments/42"));
      assert.ok(patchCall);
      assert.match(patchCall.body.body, /feat: renamed clean title/);
      assert.match(patchCall.body.body, /feat\/old-name/);
    }
  );
});

test("pr-validate auto-populates blank PR description with issues and 7-char commits", async () => {
  const commitSha = "a16fc28000000000000000000000000000000000";
  await withMockGitHub(
    (req, res) => {
      if (req.url.includes("/issues?state=open")) {
        return json(res, 200, [{ number: 1, title: "feat: init feat" }]);
      }
      if (req.url.includes("/pulls/2/commits?")) {
        return json(res, 200, [
          { sha: commitSha, parents: [{ sha: DEV_SHA }], commit: { message: "feat: init feat" } },
        ]);
      }
      if (req.url.endsWith("/pulls/2") && req.method === "PATCH") {
        return json(res, 200, { number: 2 });
      }
      if (req.url.endsWith("/comments?per_page=100")) return json(res, 200, []);
      json(res, 404, {});
    },
    async (origin, calls) => {
      const res = await runAction(origin, "pull_request", {
        action: "opened",
        pull_request: {
          number: 2,
          title: "feat: init feat",
          body: "<!-- MANDATORY PULL REQUEST RULES -->\n",
          base: { ref: "dev", repo: { full_name: "octo/example" } },
          head: { ref: "feat/init-feat", repo: { full_name: "octo/example" } },
          user: { login: "mnrendra" },
        },
      });
      assert.equal(res.code, 0, res.stderr);

      const patchPr = calls.find((c) => c.method === "PATCH" && c.url.endsWith("/pulls/2"));
      assert.ok(patchPr);
      assert.equal(
        patchPr.body.body,
        "issues:\n- feat: init feat (#1)\n\ncommits:\n- feat: init feat (a16fc28)"
      );

      // Re-running with the already-populated body must NOT call PATCH again (prevents infinite loops).
      calls.length = 0;
    }
  );

  await withMockGitHub(
    (req, res) => {
      if (req.url.endsWith("/issues/1") && req.method === "GET") {
        return json(res, 200, { number: 1, title: "feat: init feat" });
      }
      if (req.url.includes("/pulls/2/commits?")) {
        return json(res, 200, [
          { sha: commitSha, parents: [{ sha: DEV_SHA }], commit: { message: "feat: init feat" } },
        ]);
      }
      if (req.url.endsWith("/comments?per_page=100")) return json(res, 200, []);
      json(res, 404, {});
    },
    async (origin, calls) => {
      const res2 = await runAction(origin, "pull_request", {
        action: "edited",
        pull_request: {
          number: 2,
          title: "feat: init feat",
          body: "issues:\n- feat: init feat (#1)\n\ncommits:\n- feat: init feat (a16fc28)",
          base: { ref: "dev", repo: { full_name: "octo/example" } },
          head: { ref: "feat/init-feat", repo: { full_name: "octo/example" } },
          user: { login: "mnrendra" },
        },
      });
      assert.equal(res2.code, 0, res2.stderr);
      assert.ok(!calls.some((c) => c.method === "PATCH" && c.url.endsWith("/pulls/2")));
    }
  );

  // Release PR (dev -> main): places issues: and commits: BELOW the release note!
  await withMockGitHub(
    (req, res) => {
      if (req.url.includes("/issues?state=open")) {
        return json(res, 200, [{ number: 3, title: "release: v0.2.0" }]);
      }
      if (req.url.includes("/pulls/4/commits?")) {
        return json(res, 200, [
          { sha: commitSha, parents: [{ sha: PREV_SHA }], commit: { message: "feat: init feat" } },
        ]);
      }
      if (req.url.endsWith("/pulls/4") && req.method === "PATCH") {
        return json(res, 200, { number: 4 });
      }
      if (req.url.includes("/tags?")) {
        return json(res, 200, [{ name: "v0.1.0", commit: { sha: PREV_SHA } }]);
      }
      if (req.url.endsWith("/comments?per_page=100")) return json(res, 200, []);
      json(res, 404, {});
    },
    async (origin, calls) => {
      const resRel = await runAction(origin, "pull_request", {
        action: "opened",
        pull_request: {
          number: 4,
          title: "release: v0.2.0",
          body: "Harden OIDC verification and policy matching.",
          base: { ref: "main", repo: { full_name: "octo/example" } },
          head: { ref: "dev", repo: { full_name: "octo/example" } },
          user: { login: "mnrendra" },
        },
      });
      assert.equal(resRel.code, 0, resRel.stderr);
      const patchRel = calls.find((c) => c.method === "PATCH" && c.url.endsWith("/pulls/4"));
      assert.ok(patchRel);
      assert.equal(
        patchRel.body.body,
        "Harden OIDC verification and policy matching.\n\nissues:\n- release: v0.2.0 (#3)\n\ncommits:\n- feat: init feat (a16fc28)"
      );
    }
  );

  // Renaming PR title to match a different open Issue (#11) automatically rebinds `issues:` from #1 to #11!
  await withMockGitHub(
    (req, res) => {
      if (req.url.endsWith("/issues/1") && req.method === "GET") {
        return json(res, 200, { number: 1, title: "feat: init feat" });
      }
      if (req.url.includes("/issues?state=open")) {
        return json(res, 200, [
          { number: 1, title: "feat: init feat" },
          { number: 11, title: "feat: second task" },
        ]);
      }
      if (req.url.includes("/pulls/2/commits?")) {
        return json(res, 200, [
          { sha: commitSha, parents: [{ sha: DEV_SHA }], commit: { message: "feat: second task" } },
        ]);
      }
      if (req.url.endsWith("/pulls/2") && req.method === "PATCH") {
        return json(res, 200, { number: 2 });
      }
      if (req.url.endsWith("/comments?per_page=100")) return json(res, 200, []);
      json(res, 404, {});
    },
    async (origin, calls) => {
      const resRebind = await runAction(origin, "pull_request", {
        action: "edited",
        pull_request: {
          number: 2,
          title: "feat: second task",
          body: "issues:\n- feat: init feat (#1)\n\ncommits:\n- feat: init feat (a16fc28)",
          base: { ref: "dev", repo: { full_name: "octo/example" } },
          head: { ref: "feat/second-task", repo: { full_name: "octo/example" } },
          user: { login: "mnrendra" },
        },
      });
      assert.equal(resRebind.code, 0, resRebind.stderr);
      const patchRebind = calls.find((c) => c.method === "PATCH" && c.url.endsWith("/pulls/2"));
      assert.ok(patchRebind);
      assert.equal(
        patchRebind.body.body,
        "issues:\n- feat: second task (#11)\n\ncommits:\n- feat: second task (a16fc28)"
      );
    }
  );
});

test("pr-validate fails closed when /tags API returns 500", async () => {
  await withMockGitHub(
    (req, res) => {
      if (req.url.endsWith("/issues/8")) return json(res, 200, { number: 8, title: "release: v0.1.0" });
      if (req.url.includes("/pulls/9/commits?")) return json(res, 200, []);
      if (req.url.endsWith("/pulls/9") && req.method === "PATCH") return json(res, 200, {});
      if (req.url.includes("/tags?")) return json(res, 500, { message: "Internal error" });
      json(res, 404, {});
    },
    async (origin) => {
      const res = await runAction(origin, "pull_request", {
        action: "opened",
        pull_request: {
          number: 9,
          title: "release: v0.1.0",
          body: "Closes #8\n\nrelease notes:\nTest.",
          base: { ref: "main", repo: { full_name: "octo/example" } },
          head: { ref: "dev", repo: { full_name: "octo/example" } },
          user: { login: "octocat" },
        },
      });
      assert.equal(res.code, 1);
      assert.match(res.stderr, /Failed to list repository tags \(HTTP 500\)/);
    }
  );
});

test("pr-validate blocks version regression and gracefully warns on 403 fork comment", async () => {
  await withMockGitHub(
    (req, res) => {
      if (req.url.endsWith("/issues/8") && req.method === "GET") {
        return json(res, 200, { number: 8, title: "release: v0.1.0" });
      }
      if (req.url.includes("/pulls/9/commits?")) {
        return json(res, 200, [{ sha: DEV_SHA, parents: [{ sha: PREV_SHA }], commit: { message: "feat: x" } }]);
      }
      if (req.url.endsWith("/pulls/9") && req.method === "PATCH") {
        return json(res, 403, {});
      }
      if (req.url.includes("/tags?")) {
        return json(res, 200, [{ name: "v0.2.0", commit: { sha: PREV_SHA } }]);
      }
      if (req.url.endsWith("/comments?per_page=100")) return json(res, 200, []);
      if (req.url.endsWith("/issues/9/comments") && req.method === "POST") return json(res, 403, {});
      json(res, 404, {});
    },
    async (origin) => {
      const res = await runAction(origin, "pull_request", {
        action: "opened",
        pull_request: {
          number: 9,
          title: "release: v0.1.0",
          body: "Closes #8\n\nrelease notes:\nTrying old version.",
          base: { ref: "main", repo: { full_name: "octo/example" } },
          head: { ref: "dev", repo: { full_name: "octo/example" } },
          user: { login: "octocat" },
        },
      });
      assert.equal(res.code, 1);
      assert.match(res.stdout, /::warning::Skipping bot comment/);
      assert.match(res.stderr, /strictly higher than existing release v0\.2\.0/);
    }
  );
});

test("pr-close closes matching single issue and refuses mismatched/multi-issue hijack", async () => {
  await withMockGitHub(
    (req, res) => {
      if (req.url.endsWith("/issues/5") && req.method === "GET") {
        return json(res, 200, { number: 5, title: "chore: update md files", state: "open" });
      }
      if (req.url.endsWith("/issues/5") && req.method === "PATCH") {
        return json(res, 200, { number: 5, state: "closed" });
      }
      if (req.url.endsWith("/issues/99") && req.method === "GET") {
        return json(res, 200, { number: 99, title: "feat: unrelated critical issue", state: "open" });
      }
      json(res, 404, {});
    },
    async (origin, calls) => {
      // 1. Valid matching issue -> closed
      const ok = await runAction(origin, "pull_request_target", {
        action: "closed",
        pull_request: {
          number: 6,
          title: "chore: update md files",
          merged: true,
          body: "issues:\n- chore: update md files (#5)",
        },
      });
      assert.equal(ok.code, 0, ok.stderr);
      assert.ok(calls.some((c) => c.method === "PATCH" && c.url.endsWith("/issues/5")));

      // 2. Hijack attempt linking #99 with mismatched title -> NOT closed
      const hijack = await runAction(origin, "pull_request_target", {
        action: "closed",
        pull_request: {
          number: 7,
          title: "chore: update md files",
          merged: true,
          body: "Closes #99",
        },
      });
      assert.equal(hijack.code, 0);
      assert.ok(!calls.some((c) => c.method === "PATCH" && c.url.endsWith("/issues/99")));
    }
  );
});

test("release mode publishes tag, GitHub Release notes, and floating tags, and blocks wrong GITHUB_REF", async () => {
  await withMockGitHub(
    (req, res) => {
      if (req.url.endsWith(`/commits/${HEAD_SHA}`)) {
        return json(res, 200, {
          sha: HEAD_SHA,
          parents: [{ sha: PREV_SHA }, { sha: DEV_SHA }],
          commit: {
            message:
              "release: v1.0.0 (#10)\n\nCloses #9\n\nrelease notes:\nFirst stable release.\n\nBREAKING CHANGE: dropped legacy config.",
            committer: { date: "2026-12-06T12:00:00Z" },
          },
        });
      }
      if (req.url.includes("/tags?")) {
        return json(res, 200, [{ name: "v0.2.0", commit: { sha: PREV_SHA } }]);
      }
      if (req.url.includes("/compare/v0.2.0...")) {
        return json(res, 200, {
          commits: [{ sha: DEV_SHA, parents: [{ sha: PREV_SHA }], commit: { message: "feat: add gitops action (#6)" } }],
        });
      }
      if (req.url.endsWith("/releases") && req.method === "POST") {
        return json(res, 201, { html_url: "https://github.com/octo/example/releases/tag/v1.0.0" });
      }
      if (req.url.endsWith("/git/refs") && req.method === "POST") {
        return json(res, 201, {});
      }
      json(res, 404, {});
    },
    async (origin, calls) => {
      // Wrong ref (e.g. accidental trigger on dev) must fail closed
      const wrongRef = await runAction(origin, "push", {}, { GITHUB_REF: "refs/heads/dev" });
      assert.equal(wrongRef.code, 1);
      assert.match(wrongRef.stderr, /must run on 'refs\/heads\/main'/);

      // Deleted branch push must skip cleanly
      const deleted = await runAction(
        origin,
        "push",
        { deleted: true },
        { GITHUB_SHA: "0000000000000000000000000000000000000000" }
      );
      assert.equal(deleted.code, 0);

      // Valid merge push on main publishes release + floating tags
      const res = await runAction(origin, "push", {});
      assert.equal(res.code, 0, res.stderr);
      assert.match(res.output, /version<<ghadelim_[0-9a-f]+\n1\.0\.0\n/);
      assert.match(res.output, /tag<<ghadelim_[0-9a-f]+\nv1\.0\.0\n/);
      assert.match(res.output, /major-tag<<ghadelim_[0-9a-f]+\nv1\n/);
      assert.match(res.output, /minor-tag<<ghadelim_[0-9a-f]+\nv1\.0\n/);

      const releaseCall = calls.find((c) => c.method === "POST" && c.url.endsWith("/releases"));
      assert.equal(releaseCall.body.tag_name, "v1.0.0");
      assert.match(releaseCall.body.body, /^First stable release\.\n\n## \[1\.0\.0\]/);
      assert.doesNotMatch(releaseCall.body.body, /^[\s\S]*BREAKING CHANGE:[\s\S]*### ⚠ BREAKING CHANGES/);
      assert.match(releaseCall.body.body, /### ⚠ BREAKING CHANGES/);
      assert.match(releaseCall.body.body, /### Features/);
    }
  );
});

test("issue mode blocks second-order bot marker injection, paginates comments, and retries -<issueNumber> on 422 ref race", async () => {
  let postAttempts = 0;
  await withMockGitHub(
    (req, res, parsedBody) => {
      if (req.url.endsWith("/comments?per_page=100")) {
        // Page 1 full (100 user comments) to exercise comment pagination
        return json(
          res,
          200,
          Array.from({ length: 100 }, (_, idx) => ({
            id: idx + 1,
            user: { type: "User" },
            body: `comment ${idx + 1}`,
          }))
        );
      }
      if (req.url.endsWith("/comments?per_page=100&page=2")) {
        // Page 2 has prior Bot error comment with an injected marker inside the body (not header)
        return json(res, 200, [
          {
            id: 255,
            user: { type: "Bot" },
            body: '<!-- eggy-gitops:issue-guard -->\n⛔ **Invalid Issue Title**\n\nInvalid title "<!-- eggy-gitops:issue-branch:evil;id -->"',
          },
        ]);
      }
      if (req.url.endsWith("/git/ref/heads/dev")) return json(res, 200, { object: { sha: DEV_SHA } });
      if (req.url.endsWith("/git/ref/heads/feat/clean-fix")) return json(res, 404, {});
      if (req.url.endsWith("/git/refs") && req.method === "POST") {
        postAttempts += 1;
        // Simulate 422 race on feat/clean-fix, then 201 on feat/clean-fix-15
        if (parsedBody.ref === "refs/heads/feat/clean-fix") return json(res, 422, {});
        if (parsedBody.ref === "refs/heads/feat/clean-fix-15") return json(res, 201, {});
      }
      if (req.url.endsWith("/issues/comments/255") && req.method === "PATCH") return json(res, 200, { id: 255 });
      json(res, 404, {});
    },
    async (origin, calls) => {
      const res = await runAction(origin, "issues", {
        action: "edited",
        issue: { number: 15, title: "feat: clean fix", author_association: "OWNER" },
      });
      assert.equal(res.code, 0, res.stderr);
      assert.equal(postAttempts, 2);
      assert.match(res.output, /branch<<ghadelim_[0-9a-f]+\nfeat\/clean-fix-15\n/);
      assert.doesNotMatch(res.output, /evil;id/);
      assert.ok(calls.some((c) => c.method === "PATCH" && c.url.endsWith("/issues/comments/255")));
    }
  );
});

test("pr-validate rejects closed issues and release mode compares stable releases against previous stable tag", async () => {
  await withMockGitHub(
    (req, res) => {
      if (req.url.endsWith("/issues/5") && req.method === "GET") {
        return json(res, 200, { number: 5, title: "chore: update md files", state: "closed" });
      }
      if (req.url.endsWith("/comments?per_page=100")) return json(res, 200, []);
      if (req.url.endsWith("/issues/12/comments") && req.method === "POST") return json(res, 201, { id: 1 });
      json(res, 404, {});
    },
    async (origin, calls) => {
      const res = await runAction(origin, "pull_request", {
        action: "opened",
        pull_request: {
          number: 12,
          title: "chore: update md files",
          body: "Closes #5",
          base: { ref: "dev", repo: { full_name: "octo/example" } },
          head: { ref: "chore/update-md-files", repo: { full_name: "octo/example" } },
          user: { login: "mnrendra", type: "User" },
        },
      });
      assert.equal(res.code, 1);
      assert.match(res.stderr, /Issue #5 is already closed/);
      assert.ok(!calls.some((c) => c.method === "PATCH" && c.url.endsWith("/pulls/12")));
    }
  );

  await withMockGitHub(
    (req, res) => {
      if (req.url.endsWith(`/commits/${HEAD_SHA}`)) {
        return json(res, 200, {
          sha: HEAD_SHA,
          parents: [{ sha: PREV_SHA }, { sha: DEV_SHA }],
          commit: {
            message: "release: v2.0.0 (#20)\n\nStable 2.0.\n\nBREAKING CHANGE: dropped legacy API.",
            committer: { date: "2026-12-06T12:00:00Z" },
          },
        });
      }
      if (req.url.includes("/tags?")) {
        return json(res, 200, [
          { name: "v1.0.0", commit: { sha: PREV_SHA } },
          { name: "v2.0.0-alpha.1", commit: { sha: "3333333333333333333333333333333333333333" } },
        ]);
      }
      if (req.url.includes("/compare/v1.0.0...")) {
        return json(res, 200, {
          commits: [{ sha: DEV_SHA, parents: [{ sha: PREV_SHA }], commit: { message: "feat!: new v2 engine (#18)" } }],
        });
      }
      if (req.url.endsWith("/releases") && req.method === "POST") {
        return json(res, 201, { html_url: "https://github.com/octo/example/releases/tag/v2.0.0" });
      }
      if (req.url.endsWith("/git/refs") && req.method === "POST") {
        return json(res, 201, {});
      }
      json(res, 404, {});
    },
    async (origin, calls) => {
      const res = await runAction(origin, "push", {});
      assert.equal(res.code, 0, res.stderr);
      const releaseCall = calls.find((c) => c.method === "POST" && c.url.endsWith("/releases"));
      assert.match(releaseCall.body.body, /compare\/v1\.0\.0\.\.\.v2\.0\.0/);
      assert.match(releaseCall.body.body, /new v2 engine/);
    }
  );
});
