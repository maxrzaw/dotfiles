// Check a `prs` or `work` source against maxwell-contract.md.
//   node test-maxwell-contract.mjs [prs|work]                    the panel's built-in sample
//   node test-maxwell-contract.mjs [prs|work] [--on <machine>] <command...>
//     e.g. --on dev_vm node /home/me/dev/maxwell/bin/maxwell.ts prs
// The kind defaults to prs. With --on, the command runs through `hc exec`, as
// the panel's would. Read-only: it calls info, list, pr and card, never
// requeue or move (which write).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const VERSION = 1;
const VOTES = ["approved", "approvedWithSuggestions", "waitingForAuthor", "rejected", "none"];
const STATES = ["passed", "failed", "running", "notRun"];

let argv = process.argv.slice(2);
const kind = argv[0] === "work" || argv[0] === "prs" ? argv.shift() : "prs";
let on = null;
if (argv[0] === "--on") [, on, ...argv] = argv;

function sampleSource() {
  const text = readFileSync(new URL(`./mods/dotfiles-${kind}/sample.js`, import.meta.url), "utf8").replace(/^export /gm, "");
  const { sample } = vm.runInNewContext(`${text}\n({ sample })`);
  return args => ({ code: 0, body: JSON.parse(JSON.stringify(sample(args))) });
}

function commandSource(command) {
  return args => {
    const [program, rest] = on ? ["hc", ["exec", "--on", on, ...command, ...args]] : [command[0], [...command.slice(1), ...args]];
    let code = 0, stdout;
    try {
      stdout = execFileSync(program, rest, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], timeout: 120000 });
    } catch (e) {
      if (e.stdout === undefined) throw e;
      ({ status: code, stdout } = e);
    }
    if (!stdout.trim()) throw new Error(`${program} ${args.join(" ")}: no output (exit ${code})`);
    const lines = stdout.trim().split("\n");
    assert.equal(lines.length, 1, `exactly one JSON object on stdout, got ${lines.length} lines`);
    return { code, body: JSON.parse(lines[0]) };
  };
}

const source = argv.length ? commandSource(argv) : sampleSource();
const label = argv.length ? `${argv.join(" ")}${on ? ` (on ${on})` : ""}` : "built-in sample";

const isIso = s => typeof s === "string" && !Number.isNaN(Date.parse(s));
const isUrl = s => typeof s === "string" && /^https?:\/\//.test(s);

function checkEnvelope(body, code, what) {
  assert.equal(body.version, VERSION, `${what}: version`);
  if (code !== 0) {
    assert.equal(typeof body.error, "string", `${what}: a failure carries error`);
    throw new Error(`${what} failed (exit ${code}): ${body.error}`);
  }
  assert.ok(isIso(body.fetchedAt), `${what}: fetchedAt is ISO 8601`);
  if ("stale" in body) assert.equal(typeof body.stale?.error, "string", `${what}: stale.error`);
}

function checkPr(p, where) {
  const at = `${where} PR ${p?.id}`;
  for (const k of ["id", "title", "repo", "author", "sourceBranch", "targetBranch"]) {
    assert.equal(typeof p[k], "string", `${at}: ${k} is a string`);
  }
  assert.ok(p.id && p.title.trim() === p.title, `${at}: id set, title trimmed`);
  assert.ok(isUrl(p.url), `${at}: url`);
  assert.ok(isIso(p.createdAt), `${at}: createdAt`);
  if (p.changedAt != null) {
    assert.ok(isIso(p.changedAt), `${at}: changedAt`);
    assert.ok(Date.parse(p.changedAt) >= Date.parse(p.createdAt), `${at}: changedAt is not before createdAt`);
  }
  if (p.myVote != null) {
    assert.ok(VOTES.includes(p.myVote.vote) && isIso(p.myVote.at), `${at}: myVote`);
    assert.ok(Date.parse(p.myVote.at) >= Date.parse(p.createdAt), `${at}: myVote is not before createdAt`);
  }
  assert.equal(typeof p.draft, "boolean", `${at}: draft`);
  assert.equal(typeof p.byMe, "boolean", `${at}: byMe`);
  assert.equal(typeof p.conflicts, "boolean", `${at}: conflicts`);
  assert.ok(!p.sourceBranch.startsWith("refs/") && !p.targetBranch.startsWith("refs/"), `${at}: branches without refs/heads/`);
  assert.ok(!/^[^,]+, /.test(p.author), `${at}: author is "First Last", got "${p.author}"`);
  assert.ok(Array.isArray(p.reviewers), `${at}: reviewers`);
  for (const r of p.reviewers) {
    assert.equal(typeof r.name, "string", `${at}: reviewer name`);
    assert.ok(!/^\[[^\]]*\]\\/.test(r.name), `${at}: reviewer name without a [scope]\\ prefix`);
    assert.equal(typeof r.required, "boolean", `${at}: reviewer required`);
    assert.equal(typeof r.group, "boolean", `${at}: reviewer group`);
    assert.ok(VOTES.includes(r.vote), `${at}: vote "${r.vote}"`);
  }
  if (p.threads !== null) {
    assert.ok(Number.isInteger(p.threads?.total) && Number.isInteger(p.threads?.active), `${at}: threads counts`);
    assert.ok(p.threads.active <= p.threads.total, `${at}: active threads <= total`);
    if (p.threads.mine != null) {
      const { waiting, replied } = p.threads.mine;
      assert.ok(Number.isInteger(waiting) && Number.isInteger(replied) && waiting >= 0 && replied >= 0, `${at}: threads.mine counts`);
      assert.ok(waiting + replied <= p.threads.active, `${at}: your threads are among the open ones`);
    }
  }
  assert.ok(Array.isArray(p.checks), `${at}: checks`);
  for (const c of p.checks) {
    assert.ok(typeof c.id === "string" && c.id, `${at}: check id`);
    assert.equal(typeof c.name, "string", `${at}: check name`);
    assert.equal(typeof c.required, "boolean", `${at}: check required`);
    assert.ok(STATES.includes(c.state), `${at}: check state "${c.state}"`);
    assert.ok(c.url === null || isUrl(c.url), `${at}: check url`);
    assert.equal(typeof c.canRequeue, "boolean", `${at}: check canRequeue`);
  }
}

const info = source(["info"]);
assert.equal(info.body.version, VERSION, "info: version");
assert.ok(Array.isArray(info.body.commands) && info.body.commands.includes("info"), "info lists itself");
assert.ok(info.body.commands.includes("list"), "info lists list");
if (kind === "work") checkWork();
else checkPrs();

function checkPrs() {

  const list = source(["list"]);
  checkEnvelope(list.body, list.code, "list");
  assert.ok(isUrl(list.body.allUrl), "list: allUrl");
  assert.ok(Array.isArray(list.body.sections), "list: sections");
  const sectionIds = new Set();
  for (const s of list.body.sections) {
    assert.ok(typeof s.id === "string" && s.id, "section id");
    assert.ok(!sectionIds.has(s.id), `section id "${s.id}" is unique`);
    sectionIds.add(s.id);
    assert.equal(typeof s.title, "string", `section ${s.id}: title`);
    if ("empty" in s) assert.equal(typeof s.empty, "string", `section ${s.id}: empty`);
    if ("truncated" in s) assert.equal(typeof s.truncated, "boolean", `section ${s.id}: truncated`);
    assert.ok(Array.isArray(s.prs), `section ${s.id}: prs`);
    s.prs.forEach(p => checkPr(p, `section ${s.id}`));
    assert.equal(new Set(s.prs.map(p => p.id)).size, s.prs.length, `section ${s.id}: no PR twice`);
  }
  const allPrs = list.body.sections.flatMap(s => s.prs);
  // The same PR in two sections is the same data.
  const seen = new Map();
  for (const p of allPrs) {
    const json = JSON.stringify(p);
    assert.ok(!seen.has(p.id) || seen.get(p.id) === json, `PR ${p.id} is the same in every section`);
    seen.set(p.id, json);
  }

  let prs = "";
  if (info.body.commands.includes("pr")) {
    const any = allPrs[0];
    if (any) {
      const one = source(["pr", any.id]);
      checkEnvelope(one.body, one.code, "pr");
      assert.ok(one.body.pr, `pr ${any.id}: open PR comes back`);
      checkPr(one.body.pr, "pr");
      assert.equal(one.body.pr.id, any.id, "pr: same id");
      prs = `, pr ${any.id}`;
    }
  }

  const count = seen.size;
  console.log(`maxwell contract: ${label} passed (info, list with ${list.body.sections.length} sections, ${count} PRs${prs}${list.body.stale ? "; list was stale" : ""}).`);
}

function checkWork() {
  const optional = (v, test, what) => { if (v !== undefined && v !== null) assert.ok(test(v), what); };
  const list = source(["list"]);
  checkEnvelope(list.body, list.code, "list");
  assert.ok(Array.isArray(list.body.boards), "list: boards");
  const boardIds = new Set();
  const cards = new Map();
  for (const b of list.body.boards) {
    assert.ok(typeof b.id === "string" && b.id && !boardIds.has(b.id), `board id "${b.id}" set and unique`);
    boardIds.add(b.id);
    assert.equal(typeof b.title, "string", `board ${b.id}: title`);
    optional(b.url, isUrl, `board ${b.id}: url`);
    optional(b.period, p => typeof p.title === "string" && [p.start, p.end].every(d => d == null || isIso(d)), `board ${b.id}: period`);
    assert.ok(Array.isArray(b.columns), `board ${b.id}: columns`);
    const columnIds = new Set();
    for (const col of b.columns) {
      const at = `board ${b.id} column ${col.id}`;
      assert.ok(typeof col.id === "string" && col.id && !columnIds.has(col.id), `${at}: id set and unique`);
      columnIds.add(col.id);
      assert.equal(typeof col.title, "string", `${at}: title`);
      assert.ok(Array.isArray(col.cards), `${at}: cards`);
      optional(col.limit, n => Number.isFinite(n) && n >= 0, `${at}: limit`);
      optional(col.done, d => typeof d === "boolean", `${at}: done`);
      optional(col.total, n => Number.isInteger(n) && n >= col.cards.length, `${at}: total >= cards`);
      for (const card of col.cards) checkCard(card, `${at} card ${card?.id}`, cards);
    }
  }
  let one = "";
  if (info.body.commands.includes("card")) {
    const [id] = cards.keys();
    if (id) {
      const r = source(["card", id]);
      checkEnvelope(r.body, r.code, "card");
      assert.ok(r.body.card, `card ${id}: comes back`);
      checkCard(r.body.card, "card", new Map());
      assert.equal(r.body.card.id, id, "card: same id");
      one = `, card ${id}`;
    }
  }
  const columns = list.body.boards.reduce((n, b) => n + b.columns.length, 0);
  console.log(`maxwell contract: ${label} (work) passed (info, list with ${list.body.boards.length} boards, ${columns} columns, ${cards.size} cards${one}${list.body.stale ? "; list was stale" : ""}).`);

  function checkCard(card, at, seen) {
    assert.ok(typeof card?.id === "string" && card.id, `${at}: id`);
    assert.equal(typeof card.title, "string", `${at}: title`);
    if (seen.has(card.id)) assert.equal(JSON.stringify(card), seen.get(card.id), `${at}: same data on every board`);
    seen.set(card.id, JSON.stringify(card));
    optional(card.url, isUrl, `${at}: url`);
    optional(card.type, t => typeof t.name === "string" && (t.color == null || /^#[0-9a-f]{6}$/i.test(t.color)), `${at}: type`);
    optional(card.status, s => typeof s.text === "string" && (s.tone == null || ["blocked", "warning", "info", "muted"].includes(s.tone)), `${at}: status`);
    optional(card.assignee, a => typeof a === "string" && !/^[^,]+, /.test(a), `${at}: assignee "First Last"`);
    optional(card.assignedToMe, v => typeof v === "boolean", `${at}: assignedToMe`);
    optional(card.attention, a => ["high", "normal", "low"].includes(a.level) && (a.reason == null || typeof a.reason === "string"), `${at}: attention`);
    optional(card.badges, bs => Array.isArray(bs) && bs.every(b => typeof b.text === "string" && (b.tone == null || ["blocked", "warning", "info", "muted"].includes(b.tone))), `${at}: badges`);
    optional(card.estimate, n => Number.isFinite(n), `${at}: estimate`);
    optional(card.columnSince, isIso, `${at}: columnSince`);
    optional(card.parent, p => typeof p.title === "string" && (p.url == null || isUrl(p.url)), `${at}: parent`);
    optional(card.branches, bs => Array.isArray(bs) && bs.every(b => typeof b === "string" && !b.startsWith("refs/")), `${at}: branches`);
    optional(card.prs, ps => Array.isArray(ps) && ps.every(p => typeof p.title === "string" && (p.url == null || isUrl(p.url))
      && (p.state == null || ["active", "draft", "completed", "abandoned"].includes(p.state))), `${at}: prs`);
  }
}
