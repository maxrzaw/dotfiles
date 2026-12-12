import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { pages, search, mapLimit, fetchPr, fetchIssue } from "./github.mjs";
import { validateConfig, checkState, normalizePr, normalizeIssue, issueColumn, cachedList, buildList } from "./source.mjs";

const config = validateConfig({ repositories: ["me/repo"] });
const now = Date.parse("2026-12-11T12:00:00Z");
const issue = {
  repo: "me/repo", number: 4, title: " Fix it ", url: "https://github.com/me/repo/issues/4",
  state: "OPEN", stateReason: null, updatedAt: "2026-12-11T10:00:00Z", labels: [], assignees: [],
};
const pr = {
  repo: "me/repo", number: 1, title: " PR ", url: "https://github.com/me/repo/pull/1",
  state: "OPEN", createdAt: "2026-12-10T12:00:00Z", isDraft: false, author: { login: "me", name: "Max" },
  headRefName: "fix", baseRefName: "main", mergeable: "CONFLICTING", reviews: [
    { state: "APPROVED", author: { login: "other", name: "Other" } },
    { state: "CHANGES_REQUESTED", author: { login: "third" } },
  ],
  requests: [{ requestedReviewer: { login: "other", name: "Other" } }, { requestedReviewer: { name: "Team", slug: "team" } }],
  threads: [{ isResolved: true }, { isResolved: false }],
  checks: [{ id: "c", name: "Tests", isRequired: true, status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/run" }],
  commits: { nodes: [{ commit: { oid: "abc" } }] },
};
const page = (nodes, more = false) => ({ nodes, pageInfo: { hasNextPage: more, endCursor: more ? "next" : null } });

test("configuration validates and normalizes repository scope", () => {
  assert.deepEqual(validateConfig({ repositories: ["me/z", "me/a", "me/a"] }).repositories, ["me/a", "me/z"]);
  for (const repositories of [[], ["me"], ["me/repo is:open"], ["https://github.com/me/repo"]]) {
    assert.throws(() => validateConfig({ repositories }));
  }
  assert.throws(() => validateConfig({ repositories: ["me/repo"], doneDays: -1 }));
});

test("pagination includes later pages and rejects nonadvancing cursors", async () => {
  assert.deepEqual(await pages(async cursor => cursor ? page([2]) : page([1], true)), [1, 2]);
  await assert.rejects(pages(async () => page([1], true)), /did not advance/);
  await assert.rejects(search("test", async () => ({ search: { ...page([]), issueCount: 1001 } })), /1,000/);
});

test("bounded concurrency preserves ordering", async () => {
  let active = 0, peak = 0;
  const result = await mapLimit([1, 2, 3, 4, 5], async n => {
    active++;
    peak = Math.max(peak, active);
    await Promise.resolve();
    active--;
    return n * 2;
  }, 2);
  assert.equal(peak, 2);
  assert.deepEqual(result, [2, 4, 6, 8, 10]);
});

test("PR review, thread and required-check mappings", () => {
  const result = normalizePr(pr, "me");
  assert.equal(result.id, "me/repo#1");
  assert.equal(result.byMe, true);
  assert.equal(result.conflicts, true);
  assert.deepEqual(result.threads, { total: 2, active: 1 });
  assert.equal(result.reviewers.find(r => r.name === "Other").vote, "none");
  assert.equal(result.reviewers.find(r => r.name === "third").vote, "waitingForAuthor");
  assert.equal(result.reviewers.find(r => r.group).required, false);
  assert.equal(result.checks[0].required, true);
  assert.equal(result.checks[0].state, "failed");
  assert.equal(result.checks[0].canRequeue, false);
});

test("GitHub check states include neutral, cancelled and pending checks", () => {
  for (const conclusion of ["SUCCESS", "SKIPPED", "NEUTRAL"]) assert.equal(checkState({ status: "COMPLETED", conclusion }), "passed");
  for (const conclusion of ["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED"]) assert.equal(checkState({ status: "COMPLETED", conclusion }), "failed");
  assert.equal(checkState({ status: "QUEUED" }), "running");
  assert.equal(checkState({ context: "gate", state: "ERROR" }), "failed");
  assert.equal(checkState({ context: "gate", state: "PENDING" }), "running");
});

test("issue status precedence, completed window, and not-planned exclusion", () => {
  assert.equal(issueColumn(issue, config, now), "backlog");
  const labeled = { ...issue, labels: [{ name: "STATUS:IN-PROGRESS" }, { name: "status:review" }] };
  assert.equal(issueColumn(labeled, config, now), "review");
  assert.equal(issueColumn({ ...labeled, labels: labeled.labels.slice(0, 1) }, config, now), "doing");
  const closed = { ...labeled, state: "CLOSED", stateReason: "COMPLETED", closedAt: "2026-12-10T12:00:00Z" };
  assert.equal(issueColumn(closed, config, now), "done");
  assert.equal(issueColumn({ ...closed, stateReason: "NOT_PLANNED" }, config, now), null);
  assert.equal(issueColumn({ ...closed, closedAt: "2026-11-01T00:00:00Z" }, config, now), null);
});

test("issue cards preserve assignees, repo badges and explicit attention only", () => {
  const blocked = { ...issue, labels: [{ name: "blocked" }], assignees: [{ login: "me", name: "Max" }] };
  const card = normalizeIssue(blocked, "me", config);
  assert.equal(card.assignedToMe, true);
  assert.equal(card.attention.level, "high");
  assert.equal(card.badges[0].text, "repo");
  assert.equal(normalizeIssue(blocked, "another", config).attention, undefined);
  assert.equal(card.columnSince, undefined);
  assert.equal(card.branches, undefined);
});

function fixtureApi({ prs = [], issues = [] } = {}) {
  return async (query, vars) => {
    if (query.includes("query { viewer")) return { viewer: { login: "me" }, r0: { nameWithOwner: "me/repo" } };
    if (query.includes("search(")) {
      const items = vars.q.includes("is:pr") ? prs : issues.filter(i => vars.q.includes("is:open") ? i.state === "OPEN" : i.state === "CLOSED");
      return { search: { ...page(items.map(i => ({ number: i.number, repository: { nameWithOwner: i.repo } }))), issueCount: items.length } };
    }
    if (query.includes("object(oid")) return { repository: { object: { statusCheckRollup: { contexts: page(pr.checks) } } } };
    const type = query.includes("pullRequest(number") ? "pullRequest" : "issue";
    const item = (type === "pullRequest" ? prs : issues).find(i => i.number === vars.number);
    for (const [field, key] of Object.entries({ latestReviews: "reviews", reviewRequests: "requests", reviewThreads: "threads", labels: "labels", assignees: "assignees" })) {
      if (query.includes(`${field}(first`)) return { repository: { [type]: { [field]: page(item[key]) } } };
    }
    return { repository: { [type]: item } };
  };
}

test("GraphQL adapter fetches full PR and issue fixtures", async () => {
  const api = fixtureApi({ prs: [pr], issues: [issue] });
  const result = await fetchPr("me/repo", 1, api);
  assert.deepEqual(result.reviews, pr.reviews);
  assert.deepEqual(result.checks, pr.checks);
  assert.deepEqual(await fetchIssue("me/repo", 4, api), issue);
  assert.equal(await fetchPr("me/repo", 99, api), null);
});

test("list envelopes group all PRs and assign each issue to one column", async () => {
  const bot = { ...pr, number: 2, author: { login: "bot" }, requests: [] };
  const requested = { ...pr, number: 3, author: { login: "other" }, requests: [{ requestedReviewer: { login: "me" } }] };
  const api = fixtureApi({ prs: [pr, bot, requested], issues: [issue, { ...issue, number: 5, labels: [{ name: "status:review" }] }] });
  const prs = await buildList("prs", config, api, now);
  assert.deepEqual(prs.sections.map(s => s.prs.map(p => p.id)), [["me/repo#1"], ["me/repo#3"], ["me/repo#2"]]);
  const work = await buildList("work", config, api, now);
  assert.deepEqual(work.boards[0].columns.map(c => c.cards.length), [1, 0, 1, 0]);
});

test("cache: hits, refresh, original timestamp, stale fallback and scope isolation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "maxwell-github-test-"));
  try {
    const cacheFile = join(dir, "cache.json");
    const body = { version: 1, fetchedAt: new Date(now).toISOString(), sections: [] };
    let calls = 0;
    const options = { kind: "prs", config, cacheFile, now, load: async () => { calls++; return body; } };
    assert.deepEqual(await cachedList(options), body);
    await cachedList(options);
    assert.equal(calls, 1);
    await cachedList({ ...options, refresh: true });
    assert.equal(calls, 2);
    const load = async () => { throw new Error("offline"); };
    const stale = await cachedList({ ...options, refresh: true, load });
    assert.deepEqual(stale, { ...body, stale: { error: "offline" } });
    assert.equal(JSON.parse(await readFile(cacheFile, "utf8")).body.stale, undefined);
    await assert.rejects(cachedList({ ...options, config: { ...config, account: "other" }, load }), /offline/);
    await assert.rejects(cachedList({ ...options, config: { ...config, repositories: ["me/other"] }, load }), /offline/);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("CLI advertises read-only capabilities and structured failures", () => {
  const cli = new URL("./bin/maxwell-github.mjs", import.meta.url);
  const result = JSON.parse(execFileSync(process.execPath, [cli.pathname, "work", "info"], { encoding: "utf8" }));
  assert.deepEqual(result.commands, ["info", "list", "card"]);
  try {
    execFileSync(process.execPath, [cli.pathname, "prs", "requeue"], { encoding: "utf8", stdio: "pipe" });
    assert.fail("must reject writes");
  } catch (e) {
    assert.equal(e.status, 1);
    assert.equal(JSON.parse(e.stdout).version, 1);
  }
});
