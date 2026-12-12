import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";

const run = promisify(execFile);

export async function accountKey() {
  // Resolve the active credential locally: cache hits and offline fallback need no API call.
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (token) return `token:${createHash("sha256").update(token).digest("hex")}`;
  try {
    const { stdout } = await run("gh", ["config", "get", "user", "--host", "github.com"], { timeout: 5000 });
    if (!stdout.trim()) throw new Error("No active GitHub user");
    return stdout.trim();
  } catch {
    throw new Error("Cannot identify the active GitHub account. Install gh and run gh auth login.");
  }
}

export async function graphql(query, variables = {}) {
  const args = ["api", "--hostname", "github.com", "graphql", "-f", `query=${query}`];
  for (const [key, value] of Object.entries(variables)) {
    if (value !== null) args.push(typeof value === "number" ? "-F" : "-f", `${key}=${value}`);
  }
  let stdout;
  try {
    ({ stdout } = await run("gh", args, { timeout: 20000, maxBuffer: 8 * 1024 * 1024 }));
  } catch (e) {
    if (e.code === "ENOENT") throw new Error("GitHub CLI is missing: install gh, then run gh auth login.");
    // Do not include stdout: gh can return a partial GraphQL response on error.
    throw new Error(`GitHub request failed: ${String(e.stderr || e.message).trim()}. Check gh auth status and repository access.`);
  }
  const result = JSON.parse(stdout);
  if (result.errors?.length) throw new Error(result.errors.map(e => e.message).join("; "));
  return result.data;
}

export async function pages(fetchPage) {
  const nodes = [];
  let cursor = null;
  do {
    const page = await fetchPage(cursor);
    nodes.push(...page.nodes.filter(Boolean));
    if (!page.pageInfo.hasNextPage) break;
    if (!page.pageInfo.endCursor || page.pageInfo.endCursor === cursor) throw new Error("GitHub pagination did not advance.");
    cursor = page.pageInfo.endCursor;
  } while (true);
  return nodes;
}

export async function search(query, api = graphql) {
  return pages(async cursor => {
    const { search: result } = await api(`query($q:String!, $cursor:String) {
      search(query:$q, type:ISSUE, first:100, after:$cursor) {
        issueCount pageInfo { hasNextPage endCursor }
        nodes { ... on Issue { number repository { nameWithOwner } }
                ... on PullRequest { number repository { nameWithOwner } } }
      }
    }`, { q: query, cursor });
    // Search silently caps results at 1,000. Never pass an incomplete board off as complete.
    if (result.issueCount > 1000) throw new Error("GitHub search matched over 1,000 items; narrow the configured repositories.");
    return result;
  });
}

export async function mapLimit(items, fn, limit = 4) {
  const results = new Array(items.length);
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const i = index++;
      results[i] = await fn(items[i]);
    }
  }));
  return results;
}

export function identity(repo, number) {
  return `${repo}#${number}`;
}

function variables(repo, number, cursor = null) {
  const [owner, name] = repo.split("/");
  return { owner, name, number, cursor };
}

async function connection(repo, number, type, field, selection, api) {
  return pages(async cursor => {
    const data = await api(`query($owner:String!, $name:String!, $number:Int!, $cursor:String) {
      repository(owner:$owner, name:$name) {
        ${type}(number:$number) {
          ${field}(first:100, after:$cursor) { pageInfo { hasNextPage endCursor } nodes { ${selection} } }
        }
      }
    }`, variables(repo, number, cursor));
    const item = data.repository?.[type];
    if (!item) throw new Error(`${repo}#${number} is unavailable.`);
    return item[field];
  });
}

export async function fetchPr(repo, number, api = graphql) {
  const data = await api(`query($owner:String!, $name:String!, $number:Int!) {
    repository(owner:$owner, name:$name) { pullRequest(number:$number) {
      number title url state createdAt isDraft headRefName baseRefName mergeable
      author { login ... on User { name } }
      commits(last:1) { nodes { commit { oid } } }
    } }
  }`, { owner: repo.split("/")[0], name: repo.split("/")[1], number });
  const pr = data.repository?.pullRequest;
  if (!pr || pr.state !== "OPEN") return null;
  const reviews = await connection(repo, number, "pullRequest", "latestReviews",
    "state author { login ... on User { name } }", api);
  const requests = await connection(repo, number, "pullRequest", "reviewRequests",
    "requestedReviewer { ... on User { login name } ... on Team { name slug } ... on Mannequin { login } }", api);
  const threads = await connection(repo, number, "pullRequest", "reviewThreads", "isResolved", api);
  const oid = pr.commits.nodes[0]?.commit.oid;
  const checks = oid ? await pages(async cursor => {
    const result = await api(`query($owner:String!, $name:String!, $oid:GitObjectID!, $number:Int!, $cursor:String) {
      repository(owner:$owner, name:$name) { object(oid:$oid) { ... on Commit {
        statusCheckRollup { contexts(first:100, after:$cursor) {
          pageInfo { hasNextPage endCursor }
          nodes {
            ... on CheckRun { id name status conclusion detailsUrl isRequired(pullRequestNumber:$number) }
            ... on StatusContext { id context state targetUrl isRequired(pullRequestNumber:$number) }
          }
        } }
      } } }
    }`, { owner: repo.split("/")[0], name: repo.split("/")[1], oid, number, cursor });
    return result.repository.object.statusCheckRollup?.contexts ?? { nodes: [], pageInfo: { hasNextPage: false } };
  }) : [];
  return { ...pr, repo, reviews, requests, threads, checks };
}

export async function fetchIssue(repo, number, api = graphql) {
  const data = await api(`query($owner:String!, $name:String!, $number:Int!) {
    repository(owner:$owner, name:$name) { issue(number:$number) {
      number title url state stateReason closedAt updatedAt
    } }
  }`, { owner: repo.split("/")[0], name: repo.split("/")[1], number });
  const issue = data.repository?.issue;
  if (!issue) throw new Error(`${repo}#${number} is unavailable.`);
  const labels = await connection(repo, number, "issue", "labels", "name color", api);
  const assignees = await connection(repo, number, "issue", "assignees", "login name", api);
  return { ...issue, repo, labels, assignees };
}
