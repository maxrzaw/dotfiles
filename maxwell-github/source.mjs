import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fetchIssue, fetchPr, graphql, identity, mapLimit, search } from "./github.mjs";

export function validateConfig(config) {
  if (!Array.isArray(config.repositories) || !config.repositories.length ||
      !config.repositories.every(r => typeof r === "string" && /^[\w.-]+\/[\w.-]+$/.test(r))) {
    throw new Error("github.json must contain a nonempty repositories array of owner/repo names.");
  }
  const value = {
    repositories: [...new Set(config.repositories)].sort(),
    doneDays: config.doneDays ?? 14,
    cacheSeconds: config.cacheSeconds ?? 60,
    labels: { inProgress: "status:in-progress", review: "status:review", blocked: "blocked", ...config.labels },
  };
  for (const key of ["doneDays", "cacheSeconds"]) {
    if (!Number.isInteger(value[key]) || value[key] < 0) throw new Error(`${key} must be a nonnegative integer.`);
  }
  if (!Object.values(value.labels).every(x => typeof x === "string" && x.trim())) throw new Error("labels must be nonempty strings.");
  return value;
}

const displayName = user => user?.name?.trim() || user?.login || "Unknown";
const vote = state => ({ APPROVED: "approved", CHANGES_REQUESTED: "waitingForAuthor" })[state] ?? "none";

export function normalizePr(pr, login) {
  const reviewers = new Map();
  for (const review of pr.reviews) {
    if (!review.author || ["PENDING", "COMMENTED", "DISMISSED"].includes(review.state)) continue;
    reviewers.set(review.author.login, { name: displayName(review.author), required: false, group: false, vote: vote(review.state) });
  }
  for (const request of pr.requests) {
    const r = request.requestedReviewer;
    if (!r) continue;
    // A review request does not establish that this specific reviewer is required by a rule.
    reviewers.set(r.login ?? `team:${r.slug}`, { name: displayName(r), required: false, group: !!r.slug, vote: "none" });
  }
  return {
    id: identity(pr.repo, pr.number), title: pr.title.trim(), url: pr.url,
    repo: pr.repo.split("/")[1], author: displayName(pr.author), byMe: pr.author?.login === login,
    createdAt: pr.createdAt, draft: pr.isDraft, sourceBranch: pr.headRefName, targetBranch: pr.baseRefName,
    conflicts: pr.mergeable === "CONFLICTING", reviewers: [...reviewers.values()],
    threads: { total: pr.threads.length, active: pr.threads.filter(t => !t.isResolved).length },
    checks: pr.checks.map(c => ({
      id: c.id, name: c.name ?? c.context, required: c.isRequired,
      state: checkState(c), url: c.detailsUrl || c.targetUrl || null, canRequeue: false,
    })),
  };
}

export function checkState(c) {
  if (c.context) return ({ SUCCESS: "passed", FAILURE: "failed", ERROR: "failed", PENDING: "running", EXPECTED: "notRun" })[c.state] ?? "notRun";
  if (c.status !== "COMPLETED") return "running";
  if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(c.conclusion)) return "passed";
  if (["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"].includes(c.conclusion)) return "failed";
  return "notRun";
}

export function issueColumn(issue, config, now) {
  if (issue.state === "CLOSED") {
    return issue.stateReason === "COMPLETED" && Date.parse(issue.closedAt) >= now - config.doneDays * 86400000 ? "done" : null;
  }
  const labels = new Set(issue.labels.map(l => l.name.toLowerCase()));
  if (labels.has(config.labels.review.toLowerCase())) return "review";
  if (labels.has(config.labels.inProgress.toLowerCase())) return "doing";
  return "backlog";
}

export function normalizeIssue(issue, login, config) {
  const blocked = issue.labels.some(l => l.name.toLowerCase() === config.labels.blocked.toLowerCase());
  return {
    id: identity(issue.repo, issue.number), title: issue.title.trim(), url: issue.url,
    assignee: issue.assignees.length ? issue.assignees.map(displayName).join(" · ") : undefined,
    assignedToMe: issue.assignees.some(a => a.login === login),
    badges: [
      { text: issue.repo.split("/")[1], tone: "muted" },
      ...issue.labels.filter(l => ![config.labels.inProgress, config.labels.review].some(s => s.toLowerCase() === l.name.toLowerCase()))
        .map(l => ({ text: l.name, tone: l.name.toLowerCase() === config.labels.blocked.toLowerCase() ? "blocked" : "muted" })),
    ],
    // Only flag a blocked issue as needing me when it is actually assigned to me.
    ...(blocked && issue.state === "OPEN" && issue.assignees.some(a => a.login === login)
      ? { attention: { level: "high", reason: "Assigned to you and labeled blocked" } } : {}),
  };
}

export async function buildList(kind, config, api = graphql, now = Date.now()) {
  const repositoryFields = config.repositories.map((repo, i) => {
    const [owner, name] = repo.split("/");
    return `r${i}: repository(owner:${JSON.stringify(owner)}, name:${JSON.stringify(name)}) { nameWithOwner }`;
  }).join("\n");
  const accessible = await api(`query { viewer { login } ${repositoryFields} }`);
  const { viewer } = accessible;
  for (let i = 0; i < config.repositories.length; i++) {
    if (!accessible[`r${i}`]) throw new Error(`Cannot access ${config.repositories[i]}; check gh auth status and repository permissions.`);
  }
  const scope = config.repositories.map(repo => `repo:${repo}`).join(" ");
  const fetched = () => new Date().toISOString();
  if (kind === "prs") {
    const hits = await search(`is:pr is:open ${scope}`, api);
    const raw = (await mapLimit(hits, h => fetchPr(h.repository.nameWithOwner, h.number, api))).filter(Boolean);
    raw.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const all = raw.map(p => normalizePr(p, viewer.login));
    const requested = new Set(raw.filter(p => p.requests.some(r => r.requestedReviewer?.login === viewer.login)).map(p => identity(p.repo, p.number)));
    return {
      version: 1, fetchedAt: fetched(), allUrl: `https://github.com/pulls?q=${encodeURIComponent(`is:pr is:open ${scope}`)}`,
      sections: [
        { id: "mine", title: "Mine", empty: "No open PRs.", prs: all.filter(p => p.byMe) },
        { id: "review", title: "Needs my review", empty: "No reviews requested.", prs: all.filter(p => requested.has(p.id)) },
        { id: "other", title: "Other open PRs", prs: all.filter(p => !p.byMe && !requested.has(p.id)) },
      ],
    };
  }
  const since = new Date(now - config.doneDays * 86400000).toISOString().slice(0, 10);
  const hits = [
    ...await search(`is:issue is:open ${scope}`, api),
    ...await search(`is:issue is:closed reason:completed closed:>=${since} ${scope}`, api),
  ];
  const unique = [...new Map(hits.map(h => [identity(h.repository.nameWithOwner, h.number), h])).values()];
  const raw = await mapLimit(unique, h => fetchIssue(h.repository.nameWithOwner, h.number, api));
  raw.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const columns = [
    { id: "backlog", title: "Backlog", cards: [] },
    { id: "doing", title: "In Progress", cards: [] },
    { id: "review", title: "Review", cards: [] },
    { id: "done", title: "Done", done: true, cards: [] },
  ];
  for (const issue of raw) {
    const column = columns.find(c => c.id === issueColumn(issue, config, now));
    if (column) column.cards.push(normalizeIssue(issue, viewer.login, config));
  }
  return { version: 1, fetchedAt: fetched(), boards: [{ id: "github-issues", title: "GitHub Issues", columns }] };
}

export async function cachedList({ kind, config, cacheFile, refresh, load = buildList, now = Date.now() }) {
  // Include account and configuration in the cache key so repo/account changes cannot leak old data.
  const fingerprint = createHash("sha256").update(JSON.stringify(config)).digest("hex");
  let cached;
  try {
    const candidate = JSON.parse(await readFile(cacheFile, "utf8"));
    if (candidate.fingerprint === fingerprint && candidate.kind === kind && candidate.body?.version === 1) cached = candidate.body;
  } catch { /* Missing or corrupt cache: fetch anew. */ }
  if (!refresh && cached && now - Date.parse(cached.fetchedAt) < config.cacheSeconds * 1000) return cached;
  let body;
  try {
    body = await load(kind, config);
  } catch (e) {
    if (cached) return { ...cached, stale: { error: e.message } };
    throw e;
  }
  await mkdir(dirname(cacheFile), { recursive: true, mode: 0o700 });
  const tmp = `${cacheFile}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify({ fingerprint, kind, body }), { mode: 0o600 });
  await rename(tmp, cacheFile);
  return body;
}
