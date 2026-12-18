// Test the dotfiles-prs panel without the app: space matching, states, row
// actions, finding and calling its Maxwell source, and when it refreshes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
// Mod files as plain scripts: imports come from the context, exports become globals.
const script = path => read(path).replace(/^import [\s\S]*?;\r?\n/gm, "").replace(/^export (default )?/gm, "");

const { sample } = vm.runInNewContext(`${script("./mods/dotfiles-prs/sample.js")}\n({ sample })`);

// source.js, against a stubbed file and exec.
const host = { file: null, exec: null, execCalls: [] };
const src = vm.runInNewContext(
  `${script("./mods/dotfiles-prs/source.js")}\n({ SourceError, call, readEntry, sourcesPath })`, {
    home: () => "/home/me",
    readTextFile: async () => host.file,
    exec: async (cmd, args, opts) => { host.execCalls.push([cmd, args, opts]); return host.exec(cmd, args, opts); },
  });

const fails = async (promise, kind, pattern) => {
  const e = await promise.then(() => null, e => e);
  assert.ok(e, `expected a ${kind} failure`);
  assert.equal(e.kind, kind, e.message);
  if (pattern) assert.match(e.message, pattern);
};

// Finding the entry.
host.file = null;
await fails(src.readEntry("prs"), "notSetUp", /No \/home\/me\/\.config\/maxwell\/sources\.json/);
host.file = "{}";
await fails(src.readEntry("prs"), "notSetUp", /no "prs" entry/);
host.file = "{ nope";
await fails(src.readEntry("prs"), "invalid", /not valid JSON/);
host.file = JSON.stringify({ prs: { command: "maxwell prs" } });
await fails(src.readEntry("prs"), "invalid", /must be "sample" or an array/);
host.file = JSON.stringify({ prs: { command: ["maxwell"], on: 3 } });
await fails(src.readEntry("prs"), "invalid", /machine name/);
host.file = JSON.stringify({ prs: { command: "sample" } });
assert.deepEqual({ ...(await src.readEntry("prs")) }, { command: "sample", on: null });
host.file = JSON.stringify({ prs: { on: "dev_vm", command: ["node", "/x/maxwell.ts", "prs"] } });
const entry = await src.readEntry("prs");
assert.equal(entry.on, "dev_vm");

// Calling it: the panel's arguments go after the entry's, on the entry's machine.
const reply = (body, code = 0, stderr = "") => () => ({ code, stdout: body === null ? "" : JSON.stringify(body), stderr });
host.exec = reply({ version: 1, commands: ["info"] });
assert.deepEqual([...(await src.call(entry, ["info"])).commands], ["info"]);
assert.deepEqual(JSON.parse(JSON.stringify(host.execCalls.at(-1))),
  ["node", ["/x/maxwell.ts", "prs", "info"], { on: "dev_vm", timeout: 60000 }]);
host.exec = () => { throw new Error("machine unreachable"); };
await fails(src.call(entry, ["list"]), "notFound", /Can't run node on dev_vm: machine unreachable/);
// Herdr refusing because too many calls are running is busy, not missing.
host.exec = () => { throw new Error("`herdr.exec`: 16 execs are running already"); };
await fails(src.call(entry, ["list"]), "busy", /16 execs/);
host.exec = reply(null, 127, "sh: node: not found");
await fails(src.call(entry, ["list"]), "notFound", /node: not found/);
host.exec = reply(null, 1, "Error: Cannot find module '/x/maxwell.ts'\n    at foo");
await fails(src.call(entry, ["list"]), "notFound", /Cannot find module/);
host.exec = reply(null, 1, "Segfault\n");
await fails(src.call(entry, ["list"]), "failed", /exit 1\): Segfault/);
host.exec = reply(null, 0);
await fails(src.call(entry, ["list"]), "invalid", /other than JSON/);
host.exec = reply({ version: 2, mine: [] });
await fails(src.call(entry, ["list"]), "version", /version 2; this panel knows 1/);
host.exec = reply({ version: 1, error: "Not signed in to Azure: run az login" }, 1);
await fails(src.call(entry, ["list"]), "failed", /^Not signed in to Azure: run az login$/);
// The sample answers without running anything.
const calls0 = host.execCalls.length;
assert.ok(Array.isArray((await src.call({ command: "sample", on: null }, ["list"], sample)).sections));
await fails(src.call({ command: "sample", on: null }, ["list"]), "invalid", /no sample data/);
assert.equal(host.execCalls.length, calls0);
assert.equal((await src.call({ command: "sample", on: null }, ["pr", "4087"], sample)).pr.id, "4087");
assert.equal((await src.call({ command: "sample", on: null }, ["pr", "1"], sample)).pr, null);

// main.js, with the source and the layout stubbed.
const calls = [];
let spaceList = [];
let layoutRoot = null;
let respond = async () => sample(["list"]);
const store = new Map();
// UI builders: every method chains; `when` runs its branch; text children and
// element ids are recorded in order; event handlers don't run.
const rendered = [];
const node = new Proxy(function () {}, {
  get: (_t, name) => (...args) => {
    if (name === "when") return args[0] ? args[1](node) : node;
    if (name === "id") rendered.push(`#${args[0]}`);
    if (name === "child" && typeof args[0] === "string") rendered.push(args[0]);
    if (!String(name).startsWith("on_")) for (const a of args) if (typeof a === "function" && name !== "tooltip") a(node);
    return node;
  },
});
const ui = () => node;
const { PullRequests, spaceFor, stateOf, markOf, buildsOf, source: shared, isPrList } = vm.runInNewContext(
  `${script("./mods/dotfiles-prs/main.js")}\n({ PullRequests, spaceFor, stateOf, markOf, buildsOf, source, isPrList })`, {
    View: class {},
    div: ui, svg: ui, v_flex: ui, h_flex: ui,
    SourceError: src.SourceError,
    sample,
    sourcesPath: src.sourcesPath,
    readEntry: async () => respond.entry ?? { command: ["maxwell", "prs"], on: null },
    call: (entry, args) => { calls.push(["call", args]); return respond(entry, args); },
    checking: () => false,
    layout: () => layoutRoot,
    layoutOptions: () => ({ space_marks: "letter" }),
    run: (command, args) => calls.push([command, args]),
    settings: () => ({}),
    shared: () => ({}),
    spaces: () => spaceList,
    theme: () => ({}),
    window: () => ({ visible: true }),
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
  });

let timers = [];
let tasks = [];
const sleeps = [];
const cx = {
  notify() {}, stop_propagation() {},
  write_to_clipboard: text => calls.push(["clipboard", text]),
  open_url: url => calls.push(["open_url", url]),
  spawn: fn => { tasks.push(fn(cx)); },
  sleep: async ms => { sleeps.push(ms); },
  timer: { every: (ms, fn) => timers.push({ ms, fn, every: true }), after: (ms, fn) => timers.push({ ms, fn }) },
};
const sec = (data, id) => data.sections.find(x => x.id === id);
const settle = async () => { await Promise.all(tasks); tasks = []; };
const space = (id, name, branch, folder = "") => ({ id, name, branch, folder, status: null });
const pr = { id: "7", repo: "Storefront.UI", sourceBranch: "users/me/topic", targetBranch: "develop", reviewers: [], draft: false, conflicts: false, checks: [] };

// Branch decides; no branch, no match.
assert.equal(spaceFor(pr, [space("a", "Billing", "develop")]), null);
assert.equal(spaceFor(pr, [space("a", "Billing", null)]), null);
assert.equal(spaceFor(pr, [space("a", "Anything", "users/me/topic")]).id, "a");
// Several spaces on the branch: the first one.
assert.equal(spaceFor(pr, [space("a", "One", "users/me/topic"), space("b", "Two", "users/me/topic")]).id, "a");
// The same branch name in another repo loses to the PR's own repo, by name or by folder.
assert.equal(spaceFor(pr, [space("a", "Billing", "users/me/topic"), space("b", "storefront.ui", "users/me/topic")]).id, "b");
assert.equal(spaceFor(pr, [space("a", "Billing", "users/me/topic"), space("b", "Search", "users/me/topic", "/src/Storefront.UI")]).id, "b");
// A worktree at <repo>/<branch> counts as that repo.
assert.equal(spaceFor(pr, [space("a", "Billing", "users/me/topic", "/src/Billing/topic"), space("b", "Search", "users/me/topic", "/src/Storefront.UI/topic")]).id, "b");

// States, most pressing first.
const r = (vote, required = true) => ({ name: "R", group: false, vote, required });
assert.equal(stateOf({ ...pr, draft: true, conflicts: true }, true).key, "draft");
assert.equal(stateOf({ ...pr, conflicts: true }, false).key, "conflicts");
assert.equal(stateOf({ ...pr, reviewers: [r("approved"), r("rejected", false)] }, false).key, "rejected");
assert.equal(stateOf({ ...pr, reviewers: [r("waitingForAuthor")] }, true).label, "Changes asked");
assert.equal(stateOf({ ...pr, reviewers: [r("waitingForAuthor")] }, false).label, "On author");
assert.equal(stateOf({ ...pr, threads: { total: 2, active: 1 } }, true).label, "1 to resolve");
// Your own comments on someone else's PR.
const yours = (waiting, replied) => ({ ...pr, threads: { total: 2, active: 2, mine: { waiting, replied } } });
assert.equal(stateOf(yours(1, 0), false).label, "On author", "your comment waits on the author");
assert.equal(stateOf(yours(1, 0), false).key, "waiting");
assert.equal(stateOf(yours(1, 1), false).label, "Replied", "an answer is your turn, even with another still waiting");
assert.equal(stateOf(yours(0, 0), false).label, "Needs review");
assert.equal(stateOf({ ...pr, threads: { total: 2, active: 2 } }, false).label, "Needs review", "a source that can't tell");
assert.equal(stateOf({ ...yours(1, 0), reviewers: [r("approved")] }, false).label, "On author", "before approved");
assert.equal(stateOf(yours(1, 0), true).label, "2 to resolve", "on your own PR the open threads count as before");
assert.equal(stateOf({ ...pr, reviewers: [r("approved"), r("approvedWithSuggestions"), r("none", false)] }, false).key, "approved");
assert.equal(stateOf({ ...pr, reviewers: [r("approved"), r("none")] }, false).key, "review");
assert.equal(stateOf(pr, false).label, "Needs review");
assert.equal(stateOf(pr, true).label, "No reviewers");

// Checks: only required ones count, worst first; none means no icon.
const c = (state, required = true, name = state) => ({ id: name, name, required, state, url: null });
assert.equal(buildsOf({ ...pr, checks: [] }), null);
assert.equal(buildsOf({ ...pr, checks: [c("failed", false)] }), null);
assert.equal(buildsOf({ ...pr, checks: [c("passed"), c("notRun"), c("running")] }).key, "running");
assert.equal(buildsOf({ ...pr, checks: [c("passed"), c("notRun")] }).tip, "1 required check not run");
assert.equal(buildsOf({ ...pr, checks: [c("passed"), c("failed", true, "Migrations.PR")] }).tip, "Migrations.PR failed");
assert.equal(buildsOf({ ...pr, checks: [c("passed"), c("passed")] }).tip, "All 2 required checks passed");
// A failing check never changes the review chip.
assert.equal(stateOf({ ...pr, checks: [c("failed")] }, false).label, "Needs review");

// Opening: the first tick asks the source (without --refresh) and polls every 5 s after.
const view = new PullRequests();
view.init({}, cx);
await settle();
assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), ["call", ["list"]]);
assert.equal(timers.at(-1).ms, 5000);
const tick = timers.at(-1).fn;
assert.equal(view.problem, null);
assert.equal(view.data.sections.map(x => x.id).join(), "mine,platform,db");
assert.ok(sec(JSON.parse(store.get("last")), "mine").prs.length === 4, "last good response is kept");
// The sample has a running check: poll again in 30 s, not 5 minutes.
const soon = view.nextAt - Date.now();
assert.ok(soon > 25000 && soon <= 30000, `running checks poll in 30 s, got ${soon}`);

// Hidden panel: no calls, even when due. Reopening asks at once.
const panelLayout = (hidden, active) => ({ id: "root", children: [{ id: "panel", hidden, children: [{ id: "panel-body", active }] }] });
const callCount = () => calls.filter(x => x[0] === "call").length;
layoutRoot = panelLayout(true, "prs");
view.nextAt = 0;
let before = callCount();
tick(cx); await settle();
assert.equal(callCount(), before, "hidden panel does not poll");
layoutRoot = panelLayout(false, "files");
tick(cx); await settle();
assert.equal(callCount(), before, "another panel in front does not poll");
layoutRoot = panelLayout(false, "prs");
view.nextAt = Date.now() + 999999;
store.set("calledAt", "0");
tick(cx); await settle();
assert.equal(callCount(), before + 1, "opening the panel refreshes at once");
tick(cx); await settle();
assert.equal(callCount(), before + 1, "and then waits for the interval");

// ↻ asks the source to fetch now.
view.refresh(cx, true); await settle();
assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), ["call", ["list", "--refresh"]]);

// No running checks: every 5 minutes.
const quiet = () => { const b = sample(["list"]); for (const p of b.sections.flatMap(x => x.prs)) p.checks = p.checks.filter(x => x.state !== "running"); return b; };
respond = async () => quiet();
view.refresh(cx, false); await settle();
assert.ok(view.nextAt - Date.now() > 290000);

// Stale data is shown with its error.
respond = async () => ({ ...quiet(), stale: { error: "Not signed in to Azure: run az login" } });
view.refresh(cx, false); await settle();
assert.equal(view.problem.kind, "stale");
assert.equal(view.problem.message, "Not signed in to Azure: run az login");
assert.ok(view.nextAt - Date.now() <= 60000, "first failure retries in a minute");

// A failing source keeps the last good data; repeated failures back off to 5 minutes.
const good = view.data;
respond = async () => { throw new src.SourceError("failed", "Azure DevOps answered 500"); };
view.refresh(cx, false); await settle();
assert.equal(view.problem.kind, "failed");
assert.equal(view.data, good);
assert.ok(view.nextAt - Date.now() > 290000);
// A malformed response is a problem, not data.
respond = async () => ({ version: 1, fetchedAt: "x", mine: "nope" });
view.refresh(cx, false); await settle();
assert.equal(view.problem.kind, "invalid");
assert.equal(view.data, good);
// Not set up.
respond = async () => { throw new src.SourceError("notSetUp", "No sources.json"); };
view.refresh(cx, false); await settle();
assert.equal(view.problem.kind, "notSetUp");
// Recovery clears the problem.
respond = async () => quiet();
view.refresh(cx, false); await settle();
assert.equal(view.problem, null);
assert.equal(view.failures, 0);

// A panel mounted again right after a call shows that call's data without calling.
const restored = new PullRequests();
before = callCount();
restored.init({}, cx);
await settle();
assert.equal(sec(restored.data, "mine").prs.length, 4);
assert.equal(callCount(), before, "no call within 30 s of the last one");
// Later it calls, and only for the list: it already knows the source's commands.
store.set("calledAt", String(Date.now() - 31000));
restored.nextAt = 0;
restored.tick(cx); await settle();
assert.equal(JSON.stringify(calls.filter(x => x[0] === "call").slice(before).map(x => x[1])), JSON.stringify([["list"]]));

// Instances share one call while it runs.
let release;
respond = () => new Promise(r => { release = () => r(quiet()); });
before = callCount();
view.refresh(cx, false);
restored.refresh(cx, false);
await new Promise(r => setTimeout(r, 0));
assert.equal(callCount(), before + 1, "two panels, one call");
release(); await settle();
assert.equal(view.data, restored.data);
assert.equal(view.loading || restored.loading, false);

// Busy: Herdr's limit, so no banner, no failure counted, and a retry in 10 s.
respond = async () => { throw new src.SourceError("busy", "`herdr.exec`: 16 execs are running already"); };
const failuresBefore = view.failures;
view.refresh(cx, false); await settle();
assert.equal(view.problem, null);
assert.equal(view.failures, failuresBefore);
const retry = view.nextAt - Date.now();
assert.ok(retry > 5000 && retry <= 10000, `busy retries in 10 s, got ${retry}`);
respond = async () => quiet();

// Sections come from the source. A PR in two sections is patched in both.
const twice = sec(view.data, "db").prs.find(p => p.id === "4087");
assert.ok(twice && sec(view.data, "mine").prs.some(p => p.id === "4087"), "the sample's 4087 is in two sections");
view.patchPr("4087", { ...twice, title: "Retitled" });
assert.equal(sec(view.data, "mine").prs.find(p => p.id === "4087").title, "Retitled");
assert.equal(sec(view.data, "db").prs.find(p => p.id === "4087").title, "Retitled");
// Its two rows expand on their own.
view.toggleRow("db:4087", cx);
assert.equal(view.expanded, "db:4087");
view.toggleRow("db:4087", cx);
// A response without sections is not data.
assert.ok(!isPrList({ fetchedAt: "x", sections: [{ id: "a", prs: [] }] }), "sections need a title");
assert.ok(isPrList({ fetchedAt: "x", sections: [] }));

// Re-queue: offered on failed and not-run checks the source can start again,
// and only when the source lists the command.
const json = x => JSON.parse(JSON.stringify(x));
const failedBuild = { id: "c7", name: "X-PR", required: true, state: "failed", url: null, canRequeue: true };
shared.commands = ["info", "list", "pr", "requeue"];
assert.ok(view.canRequeue(failedBuild));
assert.ok(view.canRequeue({ ...failedBuild, state: "notRun" }));
assert.ok(!view.canRequeue({ ...failedBuild, state: "passed" }));
assert.ok(!view.canRequeue({ ...failedBuild, state: "running" }));
assert.ok(!view.canRequeue({ ...failedBuild, canRequeue: false }));
shared.commands = ["info", "list", "pr"];
assert.ok(!view.canRequeue(failedBuild));
shared.commands = ["info", "list", "pr", "requeue"];
// The sample marks builds re-queueable and gates not.
const sampleChecks = sample(["list"]).sections.flatMap(x => x.prs).flatMap(p => p.checks);
assert.ok(sampleChecks.find(x => x.name === "Code quality gate").canRequeue === false);
assert.ok(sampleChecks.find(x => x.name === "Lint").canRequeue === true);

// Clicking it re-queues, waits for the run to start, then fetches that PR alone.
const target = sec(view.data, "platform").prs.find(p => p.id === "4110");
calls.length = 0;
respond = async (_e, args) => args[0] === "requeue" ? { version: 1, ok: true }
  : { version: 1, fetchedAt: new Date().toISOString(), pr: { ...target, checks: target.checks.map(x => x.id === "c7" ? { ...x, state: "running" } : x) } };
view.requeue(target, target.checks[0], cx);
assert.equal(view.requeuing, "4110/c7");
view.requeue(target, target.checks[1], cx);
await settle();
assert.deepEqual(json(calls.map(x => x[1])), [["requeue", "4110", "c7"], ["pr", "4110", "--refresh"]], "one re-queue at a time");
assert.equal(sleeps.at(-1), 8000);
assert.equal(view.requeuing, null);
assert.equal(sec(view.data, "platform").prs.find(p => p.id === "4110").checks[0].state, "running");
assert.equal(sec(JSON.parse(store.get("last")), "platform").prs.find(p => p.id === "4110").checks[0].state, "running");
// A PR that closed meanwhile drops out.
respond = async (_e, args) => args[0] === "requeue" ? { version: 1, ok: true } : { version: 1, fetchedAt: new Date().toISOString(), pr: null };
view.requeue(target, target.checks[0], cx); await settle();
assert.ok(!sec(view.data, "platform").prs.some(p => p.id === "4110"));
// A failure is shown under that check.
respond = async () => { throw new src.SourceError("failed", "Only build checks can be re-queued"); };
view.requeue(target, target.checks[0], cx); await settle();
assert.deepEqual(json(view.requeueError), { key: "4110/c7", message: "Only build checks can be re-queued" });
assert.equal(view.requeuing, null);

// One row expanded at a time; clicking it again folds it.
view.toggleRow("1", cx);
view.toggleRow("2", cx);
assert.equal(view.expanded, "2");
view.toggleRow("2", cx);
assert.equal(view.expanded, null);

// Go to space selects it; copy puts the branch on the clipboard and resets its label.
calls.length = 0;
view.goTo(space("sp1", "Cart Search", "x"));
const row = { ...pr, key: "mine:7" };
view.copyBranch(row, cx);
assert.equal(JSON.stringify(calls), JSON.stringify([["space.select", { id: "sp1" }], ["clipboard", "users/me/topic"]]));
assert.equal(view.copied.key, "mine:7");
timers.at(-1).fn(cx);
assert.equal(view.copied, null);

// A newer copy keeps its label when the older one's timer fires.
view.copyBranch(row, cx);
const first = timers.at(-1);
// The same PR in another section is another row.
view.copyBranch({ ...row, key: "db:7" }, cx);
first.fn(cx);
assert.equal(view.copied.key, "db:7");
// Marking someone else's PR reviewed: it rests until the source reports a change.
const theirs = { ...pr, id: "50", byMe: false, author: "Pat Lee", threads: null, title: "Theirs", createdAt: "2026-01-01T00:00:00Z", changedAt: "2026-01-02T00:00:00Z" };
assert.equal(markOf(theirs, {}), null);
assert.equal(markOf(theirs, { 50: Date.parse("2026-01-03T00:00:00Z") }), "reviewed");
assert.equal(markOf(theirs, { 50: Date.parse("2026-01-01T12:00:00Z") }), "updated", "changed after the mark");
assert.equal(markOf({ ...theirs, changedAt: undefined }, { 50: 1 }), "reviewed", "a source that can't tell keeps the mark");
assert.equal(markOf({ ...theirs, byMe: true }, { 50: 1 }), null, "your own PRs can't be marked");
assert.equal(stateOf(theirs, false, "reviewed").label, "Reviewed");
assert.equal(stateOf(theirs, false, "updated").label, "Updated");
assert.equal(stateOf({ ...theirs, threads: { total: 1, active: 1, mine: { waiting: 0, replied: 1 } } }, false, "reviewed").label,
  "Replied", "an answer to you still shows");
assert.equal(stateOf(theirs, true, "reviewed").label, stateOf(theirs, true).label, "a mark never touches your own PR");

store.delete("reviewed");
const marking = new PullRequests();
marking.init({}, cx); await settle();
marking.marks = {};
const later = { ...theirs, changedAt: new Date(Date.now() + 60000).toISOString() };
marking.markReviewed(later, cx);
assert.equal(markOf(later, marking.marks), "reviewed", "a source clock ahead of this one doesn't read as updated");
assert.ok(JSON.parse(store.get("reviewed"))["50"] >= Date.parse(later.changedAt), "marks are saved");
const reopened = new PullRequests();
reopened.init({}, cx); await settle();
assert.equal(markOf(later, reopened.marks), "reviewed", "marks come back on reopen");
marking.unmark(later, cx);
assert.equal(markOf(later, marking.marks), null);
assert.equal(store.get("reviewed"), "{}");

// The section: reviewed rows sink to the bottom and stop counting; updated ones count.
const newer = { ...theirs, id: "51", title: "Newer", createdAt: "2026-01-05T00:00:00Z", reviewers: [] };
const section = { id: "s", title: "S", prs: [theirs, newer] };
const titles = () => rendered.filter(x => x === "Theirs" || x === "Newer").join();
marking.marks = { 51: Date.now() };
rendered.length = 0; marking.section({}, section, Date.now(), []);
assert.equal(titles(), "Theirs,Newer", "the reviewed one is last though it's newer");
assert.ok(!rendered.includes("#prs-review-dot-s"));
marking.folded.add("s");
rendered.length = 0; marking.section({}, section, Date.now(), []);
assert.ok(rendered.includes("#prs-review-dot-s"), "the unmarked one still needs review");
marking.marks = { 50: Date.now(), 51: Date.now() };
rendered.length = 0; marking.section({}, section, Date.now(), []);
assert.ok(!rendered.includes("#prs-review-dot-s"), "nothing left to review");
marking.marks = { 50: Date.parse("2026-01-01T12:00:00Z"), 51: Date.now() };
rendered.length = 0; marking.section({}, section, Date.now(), []);
assert.ok(rendered.includes("#prs-review-dot-s"), "an updated PR needs review again");
marking.folded.delete("s");

// Your vote marks someone else's PR reviewed, until it changes after the vote.
const voted = (vote, at = "2026-01-03T00:00:00Z") => ({ ...theirs, myVote: { vote, at } });
for (const vote of ["approved", "approvedWithSuggestions", "waitingForAuthor", "rejected"])
  assert.equal(markOf(voted(vote), {}), "reviewed", vote);
assert.equal(markOf(voted("none"), {}), null, "no vote, no mark");
assert.equal(markOf(voted("approved", "2026-01-01T12:00:00Z"), {}), "updated", "changed after the vote");
assert.equal(markOf({ ...voted("approved"), myVote: { vote: "approved" } }, {}), null, "a vote with no time doesn't count");
assert.equal(markOf({ ...voted("approved"), byMe: true }, {}), null, "votes on your own PRs don't count");
assert.equal(markOf(voted("approved", "2026-01-01T12:00:00Z"), { 50: Date.parse("2026-01-03T00:00:00Z") }), "reviewed",
  "a later mark covers the change");
assert.equal(markOf(voted("approved"), {}, { 50: Date.parse("2026-01-04T00:00:00Z") }), null, "cleared after the vote");
assert.equal(markOf(voted("approved"), {}, { 50: Date.parse("2026-01-02T12:00:00Z") }), "reviewed", "voted again after clearing");

store.delete("unmarked");
marking.marks = {}; marking.cleared = {};
const approvedNow = voted("approved", new Date(Date.now() + 60000).toISOString());
assert.equal(marking.markOf(approvedNow), "reviewed");
marking.unmark(approvedNow, cx);
assert.equal(marking.markOf(approvedNow), null, "Unmark sets the vote aside, even from a clock behind the source's");
assert.ok("50" in JSON.parse(store.get("unmarked")), "cleared votes are saved");
marking.unmark(theirs, cx);
assert.ok("50" in marking.cleared, "unmarking without a vote leaves the cleared time alone");
marking.saveCleared({});
marking.unmark(theirs, cx);
assert.equal(store.get("unmarked"), "{}", "no vote, nothing set aside");

// The buttons: Mark reviewed, Unmark once marked, both once updated, neither on your own.
const buttons = (p, marks) => {
  marking.marks = marks; marking.expanded = `s:${p.id}`;
  rendered.length = 0; marking.row({}, { ...p, key: `s:${p.id}` }, Date.now(), []);
  return ["Mark reviewed", "Unmark"].filter(x => rendered.includes(x)).join();
};
assert.equal(buttons(theirs, {}), "Mark reviewed");
assert.equal(buttons(theirs, { 50: Date.now() }), "Unmark");
assert.equal(buttons(theirs, { 50: 1 }), "Mark reviewed,Unmark");
assert.equal(buttons({ ...theirs, byMe: true }, {}), "");

// Marks for PRs that are no longer listed are dropped on a fresh list, kept on a stale one.
marking.saveMarks({ 4110: Date.now(), 999: Date.now() });
marking.saveCleared({ 4095: Date.now(), 998: Date.now() });
respond = async () => ({ ...sample(["list"]), stale: { error: "x" } });
marking.refresh(cx, false); await settle();
assert.ok("999" in marking.marks, "a stale list doesn't drop marks");
respond = async () => sample(["list"]);
marking.refresh(cx, false); await settle();
assert.equal(Object.keys(marking.marks).join(), "4110");
assert.equal(Object.keys(marking.cleared).join(), "4095", "and so are cleared votes");

console.log("dotfiles-prs: sources, calling, refresh and polling, space matching, states, checks, sections, shared calls, busy retry, re-queue, expand, go to space, copy, review marks, votes and rendering passed.");
