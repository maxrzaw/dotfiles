#!/usr/bin/env node
import { execFile } from "node:child_process";
import { existsSync, fstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isatty } from "node:tty";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const SCHEMA = 4;
const REPORT_DIR = join(homedir(), ".cache", "inventory");
const LATEST_REPORT = join(REPORT_DIR, "latest.jsonl");

const USAGE = `Usage:
  inventory scan [--root DIR] [--repo NAME]...
  inventory show [--markdown] [--repo NAME]... [report.jsonl]
  inventory plan [--repo NAME]... [report.jsonl]
  inventory remove-worktree   [--dry-run] [--report FILE] (ID... | --category CAT...)
  inventory return-to-default [--dry-run] [--report FILE] (ID... | --category CAT...)
  inventory get-latest        [--dry-run] [--report FILE] (ID... | --category CAT...)
  inventory herdr-workspace   [--dry-run] [--report FILE] [--label NAME] (ID... | --category CAT...)
  inventory close-herdr       [--dry-run] [--report FILE] (ID... | --category CAT...)

scan  Inventories every worktree of every git repo directly under --root (default
      $INVENTORY_ROOT, else ~/source)
      and writes one JSON record per worktree, to ~/.cache/inventory/report-<time>.jsonl
      (linked as latest.jsonl) and to stdout unless that is a terminal. Read-only: it uses
      git ls-remote for live remote state instead of fetching, and az / gh for pull requests.
show  Renders a saved report grouped by category.
plan  Lists, for every record, which action would accept it and the commands it would run,
      or why it is refused. Changes nothing.

Everything that reads a report takes it from a file argument or --report, else from piped
stdin, else from latest.jsonl. Actions act only on the IDs given, or on every record in the
given --category (repeatable). Every one is checked first, against the report and the
worktree's current state; if any fails, nothing runs. --dry-run does the same checks and
prints the commands instead of running them.
  remove-worktree    Bare-layout worktree whose branch is done: runs bin/remove-worktree.
  return-to-default  Single checkout on a merged branch: switch to the updated default branch
                     and delete the old local branch.
  get-latest         Clean branch that is only behind its origin branch: fetch, merge --ff-only.
  herdr-workspace    Worktree with no herdr pane in it: create a workspace with herdr-task,
                     labeled with the repo name for the default branch, otherwise the
                     worktree directory name (--label, for a single ID).
  close-herdr        Finished branch (merged or closed review) with herdr panes in it: close each
                     whole workspace holding them. Refused for a workspace that also has panes
                     elsewhere (flagged herdr-mixed by scan). Run it before remove-worktree, which
                     refuses worktrees herdr is using.

Herdr is only queried when running inside herdr (HERDR_ENV=1); otherwise records say "?".

--repo  Limits either command to the named repos (case-insensitive, repeatable).`;

type Layout = "bare-worktree" | "main-checkout" | "linked-worktree";

type Category =
  | "merged"
  | "abandoned"
  | "open-pr"
  | "review-active"
  | "review-done"
  | "pushed-no-pr"
  | "upstream-gone"
  | "never-pushed"
  | "default-ok"
  | "default-behind"
  | "default-ahead"
  | "detached"
  | "missing"
  | "error";

interface PullRequest {
  id: number;
  url: string;
  title: string;
  status: "active" | "completed" | "abandoned";
  author: string;
  is_mine: boolean;
  draft: boolean;
  closed: string | null;
  source_commit: string | null;
  /** False when local HEAD has commits the PR never saw, e.g. a branch name reused after a merge. */
  covers_head: boolean;
}

interface DirtyFile {
  status: string;
  path: string;
}

/** behind is null when origin has commits this clone has never fetched, so they can't be counted. */
interface RemoteComparison {
  ahead: number;
  behind: number | null;
}

interface DefaultComparison {
  ahead: number;
  behind: number;
  is_ancestor: boolean;
  local_ref_stale: boolean;
}

/** Workspaces with at least one pane whose cwd is inside the worktree. */
interface HerdrPresence {
  workspaces: { id: string; label: string; outside_panes: { pane_id: string; cwd: string }[] }[];
  panes: string[];
}

interface WorktreeRecord {
  schema: number;
  scanned_at: string;
  id: string;
  repo: string;
  path: string;
  layout: Layout;
  remote_url: string | null;
  branch: string | null;
  head: string | null;
  default_branch: string | null;
  is_default_branch: boolean;
  remote_head: string | null;
  had_upstream: boolean;
  vs_remote: RemoteComparison | null;
  vs_default: DefaultComparison | null;
  dirty: { staged: number; modified: number; untracked: number; files: DirtyFile[] };
  pr: PullRequest | null;
  category: Category;
  flags: string[];
  error: string | null;
  /** null when the scan ran outside herdr, so presence is unknown. */
  herdr: HerdrPresence | null;
}

// ---------- process helpers ----------

interface RunResult {
  ok: boolean;
  out: string;
  err: string;
}

function run(cmd: string, args: string[], cwd?: string): Promise<RunResult> {
  return new Promise((done) =>
    execFile(cmd, args, { cwd, maxBuffer: 64 << 20, timeout: 90_000 }, (e, out, err) =>
      done({ ok: !e, out: String(out), err: String(err).trim() }),
    ),
  );
}

async function git(dir: string, ...args: string[]): Promise<string | null> {
  const r = await run("git", ["-C", dir, ...args]);
  return r.ok ? r.out.trim() : null;
}

async function gitSucceeds(dir: string, ...args: string[]): Promise<boolean> {
  return (await run("git", ["-C", dir, ...args])).ok;
}

function limiter(max: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((wake) => waiting.push(wake));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

const limitRepos = limiter(8);
const limitPrLookups = limiter(6);

// ---------- remotes ----------

type RemoteHost =
  | { kind: "ado"; org: string; project: string; repo: string }
  | { kind: "github"; slug: string }
  | { kind: "other" };

function parseRemoteUrl(url: string): RemoteHost {
  const patterns: [RegExp, (m: RegExpMatchArray) => RemoteHost][] = [
    [
      /^(?:[^@]+@)?(?:ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com):v3\/([^/]+)\/([^/]+)\/([^/]+?)\/?$/,
      (m) => ({ kind: "ado", org: m[1], project: m[2], repo: m[3] }),
    ],
    [
      /^https:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/]+?)\/?$/,
      (m) => ({ kind: "ado", org: m[1], project: m[2], repo: m[3] }),
    ],
    [
      /^https:\/\/([^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/]+?)\/?$/,
      (m) => ({ kind: "ado", org: m[1], project: m[2], repo: m[3] }),
    ],
    [/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/, (m) => ({ kind: "github", slug: m[1] })],
  ];
  for (const [re, build] of patterns) {
    const m = url.match(re);
    if (!m) continue;
    const host = build(m);
    if (host.kind === "ado") {
      return {
        kind: "ado",
        org: decodeURIComponent(host.org),
        project: decodeURIComponent(host.project),
        repo: decodeURIComponent(host.repo),
      };
    }
    return host;
  }
  return { kind: "other" };
}

interface LiveRemote {
  defaultBranch: string | null;
  heads: Map<string, string>;
}

async function readLiveRemote(dir: string): Promise<LiveRemote | string> {
  const r = await run("git", ["-C", dir, "ls-remote", "--symref", "origin", "HEAD", "refs/heads/*"]);
  if (!r.ok) return `git ls-remote failed: ${r.err}`;
  const live: LiveRemote = { defaultBranch: null, heads: new Map() };
  for (const line of r.out.split("\n")) {
    const symref = line.match(/^ref: refs\/heads\/(.+)\tHEAD$/);
    if (symref) {
      live.defaultBranch = symref[1];
      continue;
    }
    const head = line.match(/^([0-9a-f]{40})\trefs\/heads\/(.+)$/);
    if (head) live.heads.set(head[2], head[1]);
  }
  return live;
}

// ---------- pull requests ----------

const identities = new Map<string, Promise<string | null>>();

function myIdentity(kind: "ado" | "github"): Promise<string | null> {
  if (!identities.has(kind)) {
    const lookup =
      kind === "ado"
        ? run("az", ["account", "show", "--query", "user.name", "-o", "tsv"])
        : run("gh", ["api", "user", "--jq", ".login"]);
    identities.set(
      kind,
      lookup.then((r) => (r.ok ? r.out.trim().toLowerCase() : null)),
    );
  }
  return identities.get(kind)!;
}

/** Prefers an active PR; otherwise the most recently created one. */
function pickPullRequest<T extends { status: string; created: string }>(prs: T[]): T | null {
  return (
    prs.find((p) => p.status === "active") ??
    [...prs].sort((a, b) => b.created.localeCompare(a.created))[0] ??
    null
  );
}

async function findAdoPullRequest(
  host: Extract<RemoteHost, { kind: "ado" }>,
  branch: string,
): Promise<PullRequest | null> {
  const r = await limitPrLookups(() =>
    run("az", [
      "repos", "pr", "list",
      "--org", `https://dev.azure.com/${host.org}`,
      "--project", host.project,
      "--repository", host.repo,
      "--source-branch", branch,
      "--status", "all",
      "--top", "50",
      "-o", "json",
    ]),
  );
  if (!r.ok) throw new Error(`az repos pr list failed for ${host.repo} ${branch}: ${r.err}`);
  const me = await myIdentity("ado");
  const prs = (JSON.parse(r.out) as any[]).map((p) => ({
    status: p.status as PullRequest["status"],
    created: p.creationDate as string,
    pr: {
      id: p.pullRequestId,
      url: `https://dev.azure.com/${encodeURIComponent(host.org)}/${encodeURIComponent(host.project)}/_git/${encodeURIComponent(host.repo)}/pullrequest/${p.pullRequestId}`,
      title: p.title,
      status: p.status,
      author: p.createdBy?.displayName ?? "unknown",
      is_mine: !!me && String(p.createdBy?.uniqueName ?? "").toLowerCase() === me,
      draft: !!p.isDraft,
      closed: p.closedDate && !String(p.closedDate).startsWith("0001-") ? p.closedDate : null,
      source_commit: p.lastMergeSourceCommit?.commitId ?? null,
      covers_head: false,
    } satisfies PullRequest,
  }));
  return pickPullRequest(prs)?.pr ?? null;
}

const GITHUB_STATUS: Record<string, PullRequest["status"]> = {
  OPEN: "active",
  MERGED: "completed",
  CLOSED: "abandoned",
};

async function findGithubPullRequest(slug: string, branch: string): Promise<PullRequest | null> {
  const r = await limitPrLookups(() =>
    run("gh", [
      "pr", "list", "-R", slug, "--head", branch, "--state", "all", "--limit", "20",
      "--json", "number,state,author,isDraft,closedAt,createdAt,headRefOid,url,title",
    ]),
  );
  if (!r.ok) throw new Error(`gh pr list failed for ${slug} ${branch}: ${r.err}`);
  const me = await myIdentity("github");
  const prs = (JSON.parse(r.out) as any[]).map((p) => ({
    status: GITHUB_STATUS[p.state] ?? "abandoned",
    created: p.createdAt as string,
    pr: {
      id: p.number,
      url: p.url,
      title: p.title,
      status: GITHUB_STATUS[p.state] ?? "abandoned",
      author: p.author?.login ?? "unknown",
      is_mine: !!me && String(p.author?.login ?? "").toLowerCase() === me,
      draft: !!p.isDraft,
      closed: p.closedAt || null,
      source_commit: p.headRefOid ?? null,
      covers_head: false,
    } satisfies PullRequest,
  }));
  return pickPullRequest(prs)?.pr ?? null;
}

function findPullRequest(host: RemoteHost, branch: string): Promise<PullRequest | null> {
  if (host.kind === "ado") return findAdoPullRequest(host, branch);
  if (host.kind === "github") return findGithubPullRequest(host.slug, branch);
  return Promise.resolve(null);
}

// ---------- local state ----------

interface WorktreeEntry {
  path: string;
  head: string | null;
  branch: string | null;
  bare: boolean;
}

function parseWorktreeList(porcelain: string): WorktreeEntry[] {
  return porcelain
    .split("\n\n")
    .filter((block) => block.trim())
    .map((block) => {
      const entry: WorktreeEntry = { path: "", head: null, branch: null, bare: false };
      for (const line of block.split("\n")) {
        if (line.startsWith("worktree ")) entry.path = line.slice(9);
        else if (line.startsWith("HEAD ")) entry.head = line.slice(5);
        else if (line.startsWith("branch ")) entry.branch = line.slice(7).replace(/^refs\/heads\//, "");
        else if (line === "bare") entry.bare = true;
      }
      return entry;
    });
}

async function readDirty(dir: string): Promise<WorktreeRecord["dirty"]> {
  const out = (await run("git", ["-C", dir, "status", "--porcelain=v1", "-z", "--untracked-files=normal"])).out;
  const dirty: WorktreeRecord["dirty"] = { staged: 0, modified: 0, untracked: 0, files: [] };
  const fields = out.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (entry.length < 4) continue;
    const [x, y, path] = [entry[0], entry[1], entry.slice(3)];
    if (x === "R" || x === "C") i++; // -z puts the rename source in the next field
    if (x === "?") dirty.untracked++;
    else {
      if (x !== " ") dirty.staged++;
      if (y !== " ") dirty.modified++;
    }
    dirty.files.push({ status: x + y, path });
  }
  return dirty;
}

async function hasCommit(dir: string, sha: string): Promise<boolean> {
  return gitSucceeds(dir, "cat-file", "-e", `${sha}^{commit}`);
}

async function leftRightCount(dir: string, left: string, right: string): Promise<[number, number]> {
  const out = await git(dir, "rev-list", "--left-right", "--count", `${left}...${right}`);
  const [a, b] = (out ?? "0\t0").split(/\s+/).map(Number);
  return [a, b];
}

async function compareWithRemote(dir: string, head: string, remoteHead: string): Promise<RemoteComparison> {
  if (head === remoteHead) return { ahead: 0, behind: 0 };
  if (await hasCommit(dir, remoteHead)) {
    const [ahead, behind] = await leftRightCount(dir, head, remoteHead);
    return { ahead, behind };
  }
  const unpushed = await git(dir, "rev-list", "--count", head, "--not", "--remotes=origin");
  return { ahead: Number(unpushed ?? 0), behind: null };
}

async function compareWithDefault(
  dir: string,
  head: string,
  defaultBranch: string,
  liveDefaultHead: string | undefined,
): Promise<DefaultComparison | null> {
  const localRef = `refs/remotes/origin/${defaultBranch}`;
  const localSha = await git(dir, "rev-parse", "-q", "--verify", localRef);
  if (!localSha) return null;
  const [ahead, behind] = await leftRightCount(dir, head, localRef);
  return {
    ahead,
    behind,
    is_ancestor: await gitSucceeds(dir, "merge-base", "--is-ancestor", head, localRef),
    local_ref_stale: liveDefaultHead !== undefined && liveDefaultHead !== localSha,
  };
}

// ---------- categorizing ----------

function categorize(r: WorktreeRecord): Category {
  if (r.error) return "error";
  if (!r.branch) return "detached";
  if (r.is_default_branch) {
    const ahead = r.vs_remote?.ahead ?? 0;
    const behind = r.vs_remote?.behind;
    if (behind === null || (behind ?? 0) > 0) return "default-behind";
    return ahead > 0 ? "default-ahead" : "default-ok";
  }
  if (r.pr?.covers_head) {
    if (!r.pr.is_mine) return r.pr.status === "active" ? "review-active" : "review-done";
    return ({ active: "open-pr", completed: "merged", abandoned: "abandoned" } as const)[r.pr.status];
  }
  if (r.remote_head) return "pushed-no-pr";
  return r.had_upstream ? "upstream-gone" : "never-pushed";
}

async function deriveFlags(r: WorktreeRecord): Promise<string[]> {
  const flags: string[] = [];
  const { staged, modified, untracked } = r.dirty;
  if (staged + modified + untracked > 0) flags.push("dirty");
  if (r.vs_remote) {
    const { ahead, behind } = r.vs_remote;
    if (ahead > 0 && behind !== 0) flags.push(behind === null ? "local-commits?" : "diverged");
    else if (ahead > 0) flags.push("unpushed-commits");
  }
  if (r.had_upstream && r.branch && !r.remote_head) flags.push("upstream-gone");
  if (!r.is_default_branch && r.vs_default?.is_ancestor) flags.push("no-unique-commits");
  if (r.pr && !r.pr.covers_head) flags.push("head-not-in-pr");
  if (r.herdr?.workspaces.some((w) => w.outside_panes.length)) flags.push("herdr-mixed");
  return flags;
}

async function prCoversHead(dir: string, head: string, pr: PullRequest): Promise<boolean> {
  if (!pr.source_commit) return false;
  if (pr.source_commit === head) return true;
  return (
    (await hasCommit(dir, pr.source_commit)) &&
    (await gitSucceeds(dir, "merge-base", "--is-ancestor", head, pr.source_commit))
  );
}

// ---------- herdr ----------

interface HerdrPane {
  paneId: string;
  workspaceId: string;
  agent: string | null;
  agentStatus: string | null;
  cwds: string[];
}

interface HerdrState {
  panes: HerdrPane[];
  labels: Map<string, string>;
}

async function readHerdr(): Promise<HerdrState | null> {
  // herdr's guide: never inspect a session from outside a herdr-managed pane.
  if (process.env.HERDR_ENV !== "1") return null;
  const [workspaces, panes] = await Promise.all([run("herdr", ["workspace", "list"]), run("herdr", ["pane", "list"])]);
  if (!workspaces.ok || !panes.ok) throw new Error(`herdr query failed: ${workspaces.err || panes.err}`);
  const labels = new Map<string, string>(
    (JSON.parse(workspaces.out).result?.workspaces ?? []).map((w: any) => [w.workspace_id, w.label ?? ""]),
  );
  const stripDeleted = (cwd: unknown) => (typeof cwd === "string" ? cwd.replace(/ \(deleted\)$/, "") : null);
  return {
    labels,
    panes: (JSON.parse(panes.out).result?.panes ?? []).map((p: any) => ({
      paneId: p.pane_id,
      workspaceId: p.workspace_id,
      agent: p.agent ?? null,
      agentStatus: p.agent_status ?? null,
      cwds: [stripDeleted(p.cwd), stripDeleted(p.foreground_cwd)].filter((c): c is string => !!c),
    })),
  };
}

const paneInside = (pane: HerdrPane, path: string) => pane.cwds.some((c) => c === path || c.startsWith(path + "/"));

function herdrPresence(state: HerdrState | null, path: string): HerdrPresence | null {
  if (!state) return null;
  const inside = state.panes.filter((p) => paneInside(p, path));
  const workspaceIds = [...new Set(inside.map((p) => p.workspaceId))];
  return {
    workspaces: workspaceIds.map((id) => ({
      id,
      label: state.labels.get(id) ?? "",
      outside_panes: state.panes
        .filter((p) => p.workspaceId === id && !paneInside(p, path))
        .map((p) => ({ pane_id: p.paneId, cwd: p.cwds[0] ?? "unknown" })),
    })),
    panes: inside.map((p) => p.paneId),
  };
}

// ---------- scan ----------

function blankRecord(base: Partial<WorktreeRecord> & Pick<WorktreeRecord, "id" | "repo" | "path">): WorktreeRecord {
  return {
    schema: SCHEMA,
    scanned_at: "",
    layout: "main-checkout",
    remote_url: null,
    branch: null,
    head: null,
    default_branch: null,
    is_default_branch: false,
    remote_head: null,
    had_upstream: false,
    vs_remote: null,
    vs_default: null,
    dirty: { staged: 0, modified: 0, untracked: 0, files: [] },
    pr: null,
    category: "error",
    flags: [],
    error: null,
    herdr: null,
    ...base,
  };
}

async function scanRepo(
  root: string,
  repo: string,
  repoDir: string,
  scannedAt: string,
  herdr: HerdrState | null,
): Promise<WorktreeRecord[]> {
  const idFor = (path: string) => {
    const rel = relative(root, path);
    if (rel === "") return basename(path);
    return rel.startsWith("..") || isAbsolute(rel) ? path : rel;
  };
  const failed = (error: string) => [
    { ...blankRecord({ id: idFor(repoDir), repo, path: repoDir, error }), scanned_at: scannedAt },
  ];

  const porcelain = await git(repoDir, "worktree", "list", "--porcelain");
  if (porcelain === null) return failed("git worktree list failed");
  const entries = parseWorktreeList(porcelain);
  const isBareLayout = entries.some((e) => e.bare);
  const worktrees = entries.filter((e) => !e.bare);
  if (worktrees.length === 0) return failed("repo has no worktrees");

  const remoteUrl = await git(repoDir, "remote", "get-url", "origin");
  const host = remoteUrl ? parseRemoteUrl(remoteUrl) : ({ kind: "other" } as const);
  const live = remoteUrl ? await readLiveRemote(repoDir) : "no origin remote";
  const liveError = typeof live === "string" ? live : null;
  // For repos whose working branch isn't origin's HEAD.
  const configuredDefault = await git(repoDir, "config", "--get", "inventory.defaultBranch");
  const defaultBranch = configuredDefault || (typeof live === "string" ? null : live.defaultBranch);

  return Promise.all(
    worktrees.map(async (wt, index): Promise<WorktreeRecord> => {
      const record = blankRecord({
        id: idFor(wt.path),
        repo,
        path: wt.path,
        layout: isBareLayout ? "bare-worktree" : index === 0 ? "main-checkout" : "linked-worktree",
        remote_url: remoteUrl,
        branch: wt.branch,
        head: wt.head,
        default_branch: defaultBranch,
        error: liveError,
      });
      record.scanned_at = scannedAt;

      if (!existsSync(wt.path)) {
        record.category = "missing";
        return record;
      }
      record.dirty = await readDirty(wt.path);

      if (wt.branch && wt.head && typeof live !== "string") {
        record.is_default_branch = wt.branch === defaultBranch;
        record.remote_head = live.heads.get(wt.branch) ?? null;
        record.had_upstream = (await git(wt.path, "config", `branch.${wt.branch}.merge`)) !== null;
        if (record.remote_head) record.vs_remote = await compareWithRemote(wt.path, wt.head, record.remote_head);
        if (defaultBranch && !record.is_default_branch) {
          record.vs_default = await compareWithDefault(wt.path, wt.head, defaultBranch, live.heads.get(defaultBranch));
        }
        if (!record.is_default_branch) {
          try {
            record.pr = await findPullRequest(host, wt.branch);
            if (record.pr) record.pr.covers_head = await prCoversHead(wt.path, wt.head, record.pr);
          } catch (e) {
            record.error = (e as Error).message;
          }
        }
      }

      record.herdr = herdrPresence(herdr, wt.path);
      record.flags = await deriveFlags(record);
      record.category = categorize(record);
      return record;
    }),
  );
}

/**
 * Candidates are root itself and its immediate children. They're grouped by git common dir
 * because each worktree of a bare-layout repo also has a .git file, and scanning them
 * separately would report every worktree once per sibling.
 */
async function findRepos(root: string): Promise<{ name: string; dir: string }[]> {
  const candidates = [
    root,
    ...readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => join(root, d.name)),
  ].filter((dir) => existsSync(join(dir, ".git")));

  const byCommonDir = new Map<string, string>();
  for (const dir of candidates) {
    const commonDir = await git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir");
    if (commonDir && !byCommonDir.has(commonDir)) byCommonDir.set(commonDir, dir);
  }
  return [...byCommonDir].map(([commonDir, dir]) => {
    const leaf = basename(commonDir);
    const name = leaf === ".git" || leaf === ".bare" ? basename(dirname(commonDir)) : leaf.replace(/\.git$/, "");
    return { name, dir };
  });
}

/** Keeps items whose name is in `wanted`; every wanted name must match something, so a typo can't pass as an empty result. */
function filterByRepo<T>(items: T[], nameOf: (item: T) => string, wanted: string[] | undefined): T[] {
  if (!wanted?.length) return items;
  const available = [...new Set(items.map(nameOf))].sort((a, b) => a.localeCompare(b));
  const unmatched = wanted.filter((w) => !available.some((name) => name.toLowerCase() === w.toLowerCase()));
  if (unmatched.length) {
    throw new Error(`no repo named ${unmatched.join(", ")}; available: ${available.join(", ") || "(none)"}`);
  }
  const keep = new Set(wanted.map((w) => w.toLowerCase()));
  return items.filter((item) => keep.has(nameOf(item).toLowerCase()));
}

async function scan(root: string, repoFilter: string[] | undefined): Promise<void> {
  if (!existsSync(root)) throw new Error(`root directory not found: ${root}`);
  const repos = filterByRepo(await findRepos(root), (r) => r.name, repoFilter);
  process.stderr.write(`scanning ${repos.length} repos under ${root}...\n`);

  const scannedAt = new Date().toISOString();
  const herdr = await readHerdr();
  const perRepo = await Promise.all(
    repos.map(({ name, dir }) => limitRepos(() => scanRepo(root, name, dir, scannedAt, herdr))),
  );
  const records = perRepo.flat().sort((a, b) => a.id.localeCompare(b.id));
  const text = records.map((r) => JSON.stringify(r) + "\n").join("");
  const saved = saveReport(text, scannedAt);
  if (!isatty(1)) process.stdout.write(text);
  process.stderr.write(`wrote ${records.length} records to ${saved}\n`);
}

function saveReport(text: string, scannedAt: string): string {
  mkdirSync(REPORT_DIR, { recursive: true });
  const name = `report-${scannedAt.replace(/[-:]/g, "").replace("T", "-").slice(0, 15)}.jsonl`;
  writeFileSync(join(REPORT_DIR, name), text);
  // Swapped in with a rename so a reader never finds latest.jsonl missing.
  const temp = `${LATEST_REPORT}.${process.pid}`;
  symlinkSync(name, temp);
  renameSync(temp, LATEST_REPORT);
  return join(REPORT_DIR, name);
}

// ---------- show ----------

const CATEGORY_ORDER: [Category, string][] = [
  ["merged", "Your PR completed: cleanup candidates"],
  ["review-done", "Someone else's PR closed: review checkouts to clean up"],
  ["abandoned", "Your PR abandoned: may hold unmerged work"],
  ["never-pushed", "Never pushed, no PR"],
  ["upstream-gone", "Upstream branch deleted, no PR"],
  ["pushed-no-pr", "Pushed, no PR"],
  ["open-pr", "Your open PRs"],
  ["review-active", "Review checkouts with an open PR"],
  ["default-behind", "Default branch behind origin"],
  ["default-ahead", "Default branch has local commits"],
  ["default-ok", "Default branch up to date"],
  ["detached", "Detached HEAD"],
  ["missing", "Worktree directory missing"],
  ["error", "Errors"],
];

async function readStdin(): Promise<string> {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

/**
 * Stdin is read as a stream: touching process.stdin makes a pipe non-blocking, so a sync read
 * fails with EAGAIN while the producer (e.g. a running scan) hasn't written yet.
 */
interface Report {
  records: WorktreeRecord[];
  /** null when read from stdin. */
  file: string | null;
}

/** Only a pipe or redirected file counts as input: an agent's shell hands every command a socket. */
function stdinHasReport(): boolean {
  const stat = fstatSync(0);
  return stat.isFIFO() || stat.isFile();
}

async function readReport(fileArg: string | undefined): Promise<Report> {
  let file: string | null = fileArg ?? null;
  if (!file && !stdinHasReport()) {
    if (!existsSync(LATEST_REPORT)) throw new Error(`no report given and no ${LATEST_REPORT}; run 'inventory scan'`);
    file = realpathSync(LATEST_REPORT);
  }
  const text = file ? readFileSync(file, "utf8") : await readStdin();
  return { records: parseReport(text), file };
}

function parseReport(text: string): WorktreeRecord[] {
  return text
    .split("\n")
    .map((line, i) => [line.trim(), i + 1] as const)
    .filter(([line]) => line)
    .map(([line, lineNo]) => {
      let record: WorktreeRecord;
      try {
        record = JSON.parse(line);
      } catch {
        throw new Error(`report line ${lineNo} is not valid JSON`);
      }
      if (record.schema !== SCHEMA) {
        throw new Error(`report line ${lineNo} has schema ${record.schema}; this script reads schema ${SCHEMA}`);
      }
      return record;
    });
}

function describePr(pr: PullRequest | null): string {
  if (!pr) return "-";
  const who = pr.is_mine ? "you" : pr.author;
  return `!${pr.id} ${pr.status}${pr.draft ? " draft" : ""} (${who})`;
}

function describeRemote(r: WorktreeRecord): string {
  if (!r.branch) return "-";
  if (!r.remote_head) return r.had_upstream ? "branch deleted" : "not on remote";
  const c = r.vs_remote;
  if (!c) return "?";
  const behind = c.behind === null ? "behind (unfetched)" : c.behind > 0 ? `behind ${c.behind}` : "";
  const ahead = c.ahead > 0 ? `ahead ${c.ahead}` : "";
  return [ahead, behind].filter(Boolean).join(", ") || "in sync";
}

function describeLocal(r: WorktreeRecord): string {
  const { staged, modified, untracked } = r.dirty;
  const parts = [
    staged && `${staged} staged`,
    modified && `${modified} modified`,
    untracked && `${untracked} untracked`,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "clean";
}

function describeHerdr(r: WorktreeRecord): string {
  if (!r.herdr) return "?";
  return r.herdr.workspaces.map((w) => w.label || w.id).join(", ") || "-";
}

function renderTable(headers: string[], rows: string[][], markdown: boolean): string {
  if (markdown) {
    const esc = (s: string) => s.replace(/\|/g, "\\|");
    return [
      `| ${headers.join(" | ")} |`,
      `|${headers.map(() => "---").join("|")}|`,
      ...rows.map((row) => `| ${row.map(esc).join(" | ")} |`),
    ].join("\n");
  }
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i].length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd();
  return [line(headers), line(widths.map((w) => "-".repeat(w))), ...rows.map(line)].join("\n");
}

function show(records: WorktreeRecord[], markdown: boolean): string {
  const heading = (text: string) => (markdown ? `### ${text}` : `== ${text}`);
  const scannedAt = records[0]?.scanned_at ?? "unknown";
  const out: string[] = [
    markdown ? `## Worktree inventory (scanned ${scannedAt})` : `Worktree inventory (scanned ${scannedAt})`,
    `${records.length} worktrees`,
  ];

  for (const [category, title] of CATEGORY_ORDER) {
    const group = records.filter((r) => r.category === category);
    if (!group.length) continue;
    const rows = group.map((r) => [
      r.id,
      r.branch ?? "(detached)",
      describePr(r.pr),
      describeRemote(r),
      describeLocal(r),
      describeHerdr(r),
      [...r.flags, ...(r.error ? [`error: ${r.error}`] : [])].join(" "),
    ]);
    out.push("", heading(`${title} (${group.length})`), "");
    out.push(renderTable(["ID", "BRANCH", "PR", "REMOTE", "LOCAL", "HERDR", "FLAGS"], rows, markdown));
  }
  return out.join("\n") + "\n";
}

// ---------- actions ----------

type ActionName = "close-herdr" | "remove-worktree" | "return-to-default" | "get-latest" | "herdr-workspace";
/** Also plan's section order: close-herdr comes before remove-worktree, which needs it done. */
const ACTIONS: ActionName[] = ["close-herdr", "remove-worktree", "return-to-default", "get-latest", "herdr-workspace"];
/** Actions that change the git checkout, so the report's HEAD and clean state must still hold. */
const GIT_ACTIONS: ActionName[] = ["remove-worktree", "return-to-default", "get-latest"];

interface ActionOptions {
  label?: string;
}

/** A command to run, or a check that runs mid-action because it needs the fetch before it. */
type Step =
  | { kind: "run"; cmd: string; args: string[]; cwd: string; display?: string }
  | { kind: "check"; label: string; refusal: () => Promise<string | null> };

interface Evaluation {
  action: ActionName;
  why: string;
  blockers: string[];
  steps: Step[];
  /** For actions whose steps depend on herdr's layout right now rather than at scan time. */
  liveSteps?: (herdr: HerdrState) => { summary: string; blockers: string[]; steps: Step[] };
}

const REMOVE_WORKTREE_TOOL = join(dirname(fileURLToPath(import.meta.url)), "remove-worktree");
const HERDR_TASK_SOURCE = join(homedir(), "dotfiles", "zsh", "herdr.zsh");

const gitStep = (dir: string, ...args: string[]): Step => ({ kind: "run", cmd: "git", args: ["-C", dir, ...args], cwd: dir });

function finishedBranchReason(r: WorktreeRecord): string | null {
  if (r.category === "merged" && r.pr) return `PR !${r.pr.id} completed and contains HEAD`;
  if (r.category === "review-done" && r.pr) return `${r.pr.author}'s PR !${r.pr.id} is ${r.pr.status}`;
  return null;
}

function staticBlockers(r: WorktreeRecord): string[] {
  const blockers: string[] = [];
  if (r.flags.includes("dirty")) blockers.push(`dirty in report (${describeLocal(r)})`);
  if (r.flags.includes("diverged")) blockers.push("diverged from origin");
  return blockers;
}

function bareRoot(r: WorktreeRecord): string | null {
  const root = dirname(r.path);
  return r.layout === "bare-worktree" && existsSync(join(root, ".bare")) ? root : null;
}

function describePanes(h: HerdrPresence): string {
  return `herdr pane(s) ${h.panes.join(", ")} in workspace ${h.workspaces.map((w) => `'${w.label || w.id}'`).join(", ")}`;
}

function evaluateRemoveWorktree(r: WorktreeRecord): Evaluation | null {
  const why = r.is_default_branch ? null : finishedBranchReason(r);
  if (!why || r.layout === "main-checkout") return null;
  const root = bareRoot(r);
  const blockers = staticBlockers(r);
  if (r.herdr?.panes.length) blockers.push(`in use by ${describePanes(r.herdr)}; run close-herdr first`);
  if (!root) blockers.push(`bin/remove-worktree only handles worktrees directly under a .bare root`);
  return {
    action: "remove-worktree",
    why,
    blockers,
    steps: root ? [{ kind: "run", cmd: REMOVE_WORKTREE_TOOL, args: [basename(r.path)], cwd: root }] : [],
  };
}

function evaluateReturnToDefault(r: WorktreeRecord): Evaluation | null {
  const why = r.is_default_branch ? null : finishedBranchReason(r);
  if (!why || r.layout !== "main-checkout" || !r.default_branch || !r.branch) return null;
  const d = r.default_branch;
  return {
    action: "return-to-default",
    why: `${why}; would switch to ${d}`,
    blockers: staticBlockers(r),
    steps: [
      gitStep(r.path, "fetch", "--quiet", "origin"),
      {
        kind: "check",
        label: `local ${d}, if it exists, has nothing origin/${d} lacks`,
        refusal: async () => {
          if (!(await gitSucceeds(r.path, "rev-parse", "-q", "--verify", `refs/heads/${d}`))) return null;
          return (await gitSucceeds(r.path, "merge-base", "--is-ancestor", `refs/heads/${d}`, `refs/remotes/origin/${d}`))
            ? null
            : `local ${d} has commits that origin/${d} doesn't`;
        },
      },
      gitStep(r.path, "switch", d),
      gitStep(r.path, "merge", "--ff-only", "--no-stat", `origin/${d}`),
      gitStep(r.path, "branch", "-D", r.branch),
    ],
  };
}

function evaluateGetLatest(r: WorktreeRecord): Evaluation | null {
  const c = r.vs_remote;
  if (!r.branch || !r.remote_head || !c || r.head === r.remote_head || c.behind === 0) return null;
  const b = r.branch;
  const blockers = staticBlockers(r);
  if (c.ahead > 0 && !blockers.length) blockers.push(`${c.ahead} local commit(s) not on origin`);
  return {
    action: "get-latest",
    why: c.behind === null ? `behind origin/${b} (unfetched)` : `behind origin/${b} by ${c.behind}`,
    blockers,
    steps: [
      gitStep(r.path, "fetch", "--quiet", "origin"),
      {
        kind: "check",
        label: `HEAD has nothing origin/${b} lacks`,
        refusal: async () => {
          const extra = Number((await git(r.path, "rev-list", "--count", "HEAD", "--not", `refs/remotes/origin/${b}`)) ?? NaN);
          if (Number.isNaN(extra)) return `origin/${b} not found after fetch`;
          return extra > 0 ? `${extra} local commit(s) not on origin/${b}` : null;
        },
      },
      gitStep(r.path, "merge", "--ff-only", "--no-stat", `origin/${b}`),
    ],
  };
}

function workspaceLabel(r: WorktreeRecord, options: ActionOptions): string {
  return options.label ?? (r.is_default_branch ? r.repo : basename(r.path));
}

function evaluateHerdrWorkspace(r: WorktreeRecord, options: ActionOptions): Evaluation | null {
  if (r.layout === "main-checkout" || r.category === "missing" || r.herdr?.panes.length) return null;
  const label = workspaceLabel(r, options);
  const blockers: string[] = [];
  if (!r.herdr) blockers.push("scanned outside herdr, so existing workspaces are unknown; rescan inside herdr");
  if (!existsSync(HERDR_TASK_SOURCE)) blockers.push(`herdr-task not found at ${HERDR_TASK_SOURCE}`);
  return {
    action: "herdr-workspace",
    why: `no herdr workspace; would create '${label}'`,
    blockers,
    steps: [
      {
        kind: "run",
        cmd: "zsh",
        // Same invocation as new-worktree: herdr-task is a zsh function, and herdr.zsh calls
        // compdef, which only exists after compinit in an interactive shell.
        args: ["-c", 'compdef() { :; }; source "$1"; shift; herdr-task "$@"', "_", HERDR_TASK_SOURCE, label, r.path],
        cwd: r.path,
        display: `herdr-task ${shellQuote(label)} ${shellQuote(r.path)}`,
      },
    ],
  };
}

const herdrStep = (display: string, ...args: string[]): Step => ({
  kind: "run",
  cmd: "herdr",
  args,
  cwd: homedir(),
  display: `herdr ${args.join(" ")}  # ${display}`,
});

/** Closes only whole workspaces, so it refuses one that also has panes outside the worktree. */
function planHerdrClose(path: string, herdr: HerdrState) {
  const presence = herdrPresence(herdr, path)!;
  const inside = herdr.panes.filter((p) => paneInside(p, path));
  const blockers: string[] = [];
  if (!inside.length) blockers.push("no herdr panes are in this worktree any more");
  for (const w of presence.workspaces) {
    const label = w.label || w.id;
    if (w.outside_panes.length) {
      const outside = w.outside_panes.map((p) => `${p.pane_id} in ${p.cwd}`).join(", ");
      blockers.push(`workspace '${label}' also has ${outside}; close or move those panes, then rescan`);
    }
  }
  const me = process.env.HERDR_PANE_ID;
  const myWorkspace = herdr.panes.find((p) => p.paneId === me)?.workspaceId;
  if (myWorkspace && presence.workspaces.some((w) => w.id === myWorkspace)) {
    blockers.push(`would close workspace ${myWorkspace}, which holds the pane running inventory`);
  }
  for (const p of inside) {
    if (p.agentStatus === "working" || p.agentStatus === "blocked") blockers.push(`${p.agent} in ${p.paneId} is ${p.agentStatus}`);
  }
  const agents = inside.filter((p) => p.agent).map((p) => `${p.agentStatus ?? "unknown"} ${p.agent} in ${p.paneId}`);
  const names = presence.workspaces.map((w) => `'${w.label || w.id}'`).join(", ");
  return {
    summary: `closes workspace ${names}${agents.length ? `; ends ${agents.join(", ")}` : ""}`,
    blockers,
    steps: presence.workspaces.map((w) => herdrStep(`workspace '${w.label || w.id}'`, "workspace", "close", w.id)),
  };
}

function evaluateCloseHerdr(r: WorktreeRecord): Evaluation | null {
  const why = r.is_default_branch ? null : finishedBranchReason(r);
  if (!why || !r.herdr?.panes.length) return null;
  return {
    action: "close-herdr",
    why,
    blockers: [],
    steps: [],
    liveSteps: (herdr) => planHerdrClose(r.path, herdr),
  };
}

/** Fills in steps that depend on herdr's current layout; returns any extra blockers. */
async function resolveLiveSteps(e: Evaluation): Promise<string[]> {
  if (!e.liveSteps) return [];
  const herdr = await readLiveHerdr();
  if (!herdr) return ["not running inside herdr"];
  const live = e.liveSteps(herdr);
  e.why = `${e.why}; ${live.summary}`;
  e.steps = live.steps;
  return live.blockers;
}

const EVALUATORS: Record<ActionName, (r: WorktreeRecord, options: ActionOptions) => Evaluation | null> = {
  "close-herdr": evaluateCloseHerdr,
  "remove-worktree": evaluateRemoveWorktree,
  "return-to-default": evaluateReturnToDefault,
  "get-latest": evaluateGetLatest,
  "herdr-workspace": evaluateHerdrWorkspace,
};

let liveHerdr: Promise<HerdrState | null> | undefined;
const readLiveHerdr = () => (liveHerdr ??= readHerdr());

/** Read-only checks that the worktree still looks the way the report says. */
async function liveBlockers(r: WorktreeRecord, action: ActionName, options: ActionOptions): Promise<string[]> {
  if (!existsSync(r.path)) return ["worktree directory no longer exists"];
  const blockers: string[] = [];
  const herdr = await readLiveHerdr();
  const presence = herdrPresence(herdr, r.path);
  if (action === "herdr-workspace") {
    if (!herdr) return ["not running inside herdr"];
    if (presence?.panes.length) blockers.push(`already has ${describePanes(presence)}`);
    const label = workspaceLabel(r, options);
    const taken = [...herdr.labels].find(([, l]) => l === label);
    if (taken) blockers.push(`label '${label}' is already used by workspace ${taken[0]}; pass --label`);
    return blockers;
  }
  if (action === "remove-worktree" && presence?.panes.length) {
    blockers.push(`in use by ${describePanes(presence)}; run close-herdr first`);
  }
  if (!GIT_ACTIONS.includes(action)) return blockers;
  const branch = await git(r.path, "branch", "--show-current");
  const head = await git(r.path, "rev-parse", "HEAD");
  if (branch !== r.branch) blockers.push(`branch is now ${branch || "(detached)"}, report says ${r.branch}`);
  else if (head !== r.head) blockers.push("HEAD moved since the scan; rescan");
  if (await git(r.path, "status", "--porcelain=v1", "--untracked-files=normal")) blockers.push("has uncommitted changes now");
  if (action === "remove-worktree") {
    const cwd = resolve(process.cwd());
    if (cwd === r.path || cwd.startsWith(r.path + "/")) blockers.push("your current directory is inside this worktree");
  }
  return blockers;
}

const NO_ACTION_REASON: Partial<Record<Category, (r: WorktreeRecord) => string>> = {
  "open-pr": (r) => `your PR !${r.pr?.id} is still open`,
  "review-active": (r) => `review checkout; ${r.pr?.author}'s PR !${r.pr?.id} is still open`,
  abandoned: (r) => `PR !${r.pr?.id} abandoned; may hold unmerged work`,
  "pushed-no-pr": () => "pushed, no PR",
  "upstream-gone": () => "upstream branch deleted and no PR contains HEAD; handle manually",
  "never-pushed": () => "never pushed; only exists locally, so no action deletes it",
  "default-ok": () => "default branch up to date",
  "default-ahead": () => "default branch has local commits",
  detached: () => "detached HEAD",
  missing: () => "worktree directory missing",
  error: (r) => `scan error: ${r.error}`,
};

function shellQuote(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

function describeStep(step: Step): string {
  if (step.kind === "check") return `check: ${step.label}`;
  if (step.display) return step.display;
  const cd = step.cmd === "git" ? "" : `(cd ${shellQuote(step.cwd)} && `;
  const cmd = [step.cmd, ...step.args].map(shellQuote).join(" ");
  return cd ? `${cd}${cmd})` : cmd;
}

async function plan(records: WorktreeRecord[], reportFile: string | null): Promise<string> {
  const byAction = new Map<ActionName, { r: WorktreeRecord; e: Evaluation }[]>(ACTIONS.map((a) => [a, []]));
  const refused: string[][] = [];
  const noAction: string[][] = [];

  for (const r of records) {
    const evaluations = ACTIONS.map((a) => EVALUATORS[a](r, {})).filter((e): e is Evaluation => e !== null);
    if (!evaluations.length) {
      noAction.push([r.id, NO_ACTION_REASON[r.category]?.(r) ?? r.category]);
      continue;
    }
    for (const e of evaluations) {
      const blockers = [...new Set([...e.blockers, ...(await liveBlockers(r, e.action, {})), ...(await resolveLiveSteps(e))])];
      if (blockers.length) refused.push([r.id, `${e.action}: ${blockers.join("; ")}`]);
      else byAction.get(e.action)!.push({ r, e });
    }
  }

  const out: string[] = [];
  const toRun: string[] = [];
  const isLatest = existsSync(LATEST_REPORT) && reportFile === realpathSync(LATEST_REPORT);
  const source = reportFile === null ? " < report.jsonl" : isLatest ? "" : ` --report ${shellQuote(reportFile)}`;
  for (const [action, items] of byAction) {
    if (!items.length) continue;
    out.push(`== ${action} (${items.length})`);
    const width = Math.max(...items.map(({ r }) => r.id.length));
    for (const { r, e } of items) {
      out.push(`  ${r.id.padEnd(width)}  ${e.why}`);
      for (const step of e.steps) out.push(`      ${describeStep(step)}`);
    }
    out.push("");
    toRun.push(`  inventory ${action} ${items.map(({ r }) => shellQuote(r.id)).join(" ")}${source}`);
  }
  for (const [title, rows] of [["refused", refused], ["no action", noAction]] as const) {
    if (!rows.length) continue;
    const width = Math.max(...rows.map(([id]) => id.length));
    out.push(`== ${title} (${rows.length})`, ...rows.map(([id, why]) => `  ${id.padEnd(width)}  ${why}`), "");
  }
  out.push(toRun.length ? "To run (delete the ids you want to keep):" : "Nothing is eligible.", ...toRun);
  return out.join("\n") + "\n";
}

function idsInCategories(records: WorktreeRecord[], categories: string[], ids: string[]): string[] {
  if (ids.length) throw new Error("give IDs or --category, not both");
  const known = new Set<string>(CATEGORY_ORDER.map(([c]) => c));
  const unknown = categories.filter((c) => !known.has(c));
  if (unknown.length) throw new Error(`unknown category ${unknown.join(", ")}; categories: ${[...known].join(", ")}`);
  const selected = records.filter((r) => categories.includes(r.category)).map((r) => r.id);
  if (!selected.length) throw new Error(`no records in ${categories.join(", ")} in this report`);
  return selected;
}

async function runAction(
  action: ActionName,
  ids: string[],
  records: WorktreeRecord[],
  dryRun: boolean,
  options: ActionOptions,
): Promise<void> {
  if (!ids.length) throw new Error(`${action} needs at least one ID; run 'inventory plan' to see which are eligible`);
  if (options.label !== undefined && ids.length > 1) throw new Error("--label names one workspace, so it takes exactly one ID");
  const byId = new Map(records.map((r) => [r.id, r]));
  const problems: string[] = [];
  const work: { r: WorktreeRecord; e: Evaluation }[] = [];

  for (const id of [...new Set(ids)]) {
    const r = byId.get(id);
    if (!r) {
      problems.push(`${id}: not in the report`);
      continue;
    }
    const e = EVALUATORS[action](r, options);
    if (!e && action === "herdr-workspace") {
      problems.push(
        r.herdr?.panes.length
          ? `${id}: already has ${describePanes(r.herdr)}`
          : `${id}: herdr-workspace only creates workspaces for worktrees, and this is a ${r.layout}`,
      );
      continue;
    }
    if (!e) {
      const fits = ACTIONS.filter((a) => a !== action && EVALUATORS[a](r, {}));
      const hint = fits.length ? `; ${fits.join(" or ")} applies instead` : `; ${NO_ACTION_REASON[r.category]?.(r) ?? r.category}`;
      problems.push(`${id}: ${action} doesn't apply (${r.category})${hint}`);
      continue;
    }
    const blockers = [...new Set([...e.blockers, ...(await liveBlockers(r, action, options)), ...(await resolveLiveSteps(e))])];
    if (action === "herdr-workspace") {
      const label = workspaceLabel(r, options);
      const sameLabel = work.find((w) => workspaceLabel(w.r, options) === label);
      if (sameLabel) blockers.push(`label '${label}' is also wanted by ${sameLabel.r.id} in this run; give one --label in a separate run`);
    }
    if (blockers.length) problems.push(`${id}: ${blockers.join("; ")}`);
    else work.push({ r, e });
  }
  if (problems.length) {
    throw new Error(`refusing to run; nothing was changed:\n${problems.map((p) => `  ${p}`).join("\n")}`);
  }

  const done: string[] = [];
  for (const [index, { r, e }] of work.entries()) {
    process.stdout.write(`== ${r.id}: ${e.why}\n`);
    for (const step of e.steps) {
      process.stdout.write(`  ${dryRun ? "would run " : "$ "}${describeStep(step)}\n`);
      if (dryRun) continue;
      const failure =
        step.kind === "check"
          ? await step.refusal()
          : await run(step.cmd, step.args, step.cwd).then((res) => {
              const output = (res.out.trim() + "\n" + res.err).trim();
              if (output) process.stdout.write(output.replace(/^/gm, "    ") + "\n");
              return res.ok ? null : "command failed";
            });
      if (failure) {
        const notStarted = work.slice(index + 1).map((w) => w.r.id);
        throw new Error(
          [
            `${r.id}: stopped at '${describeStep(step)}': ${failure}`,
            `completed: ${done.join(", ") || "(none)"}`,
            `not started: ${notStarted.join(", ") || "(none)"}`,
          ].join("\n"),
        );
      }
    }
    done.push(r.id);
  }
  process.stdout.write(
    dryRun ? `dry run: ${work.length} item(s) passed the checks; nothing was changed\n` : `done: ${done.length} item(s); rescan to see the new state\n`,
  );
}

// ---------- main ----------

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case "scan": {
      const { values } = parseArgs({
        args: rest,
        options: { root: { type: "string" }, repo: { type: "string", multiple: true } },
      });
      await scan(resolve(values.root ?? (process.env.INVENTORY_ROOT || join(homedir(), "source"))), values.repo);
      return;
    }
    case "show": {
      const { values, positionals } = parseArgs({
        args: rest,
        options: { markdown: { type: "boolean", default: false }, repo: { type: "string", multiple: true } },
        allowPositionals: true,
      });
      const records = filterByRepo((await readReport(positionals[0])).records, (r) => r.repo, values.repo);
      process.stdout.write(show(records, values.markdown));
      return;
    }
    case "plan": {
      const { values, positionals } = parseArgs({
        args: rest,
        options: { repo: { type: "string", multiple: true } },
        allowPositionals: true,
      });
      const report = await readReport(positionals[0]);
      const records = filterByRepo(report.records, (r) => r.repo, values.repo);
      process.stdout.write(await plan(records, report.file));
      return;
    }
    case "remove-worktree":
    case "return-to-default":
    case "get-latest":
    case "herdr-workspace":
    case "close-herdr": {
      const { values, positionals } = parseArgs({
        args: rest,
        options: {
          "dry-run": { type: "boolean", default: false },
          report: { type: "string" },
          category: { type: "string", multiple: true },
          ...(command === "herdr-workspace" ? { label: { type: "string" as const } } : {}),
        },
        allowPositionals: true,
      });
      const options: ActionOptions = { label: (values as { label?: string }).label };
      const { records } = await readReport(values.report);
      const ids = values.category ? idsInCategories(records, values.category, positionals) : positionals;
      await runAction(command, ids, records, values["dry-run"], options);
      return;
    }
    case undefined:
    case "-h":
    case "--help":
    case "help":
      process.stdout.write(USAGE + "\n");
      return;
    default:
      throw new Error(`unknown command: ${command}\n\n${USAGE}`);
  }
}

main().catch((e: Error) => {
  process.stderr.write(`inventory: ${e.message}\n`);
  process.exit(1);
});
