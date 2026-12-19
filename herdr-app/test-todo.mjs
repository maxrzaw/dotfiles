// Test the dotfiles-todo panel without the app: payload checks, due dates,
// folding, adding and changing tasks against both the built-in sample and the
// real maxwell-tasks CLI, failures, and a render against stubbed UI builders
// so drawing code runs with real data.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const script = path => read(path).replace(/^import [\s\S]*?;\r?\n/gm, "").replace(/^export (default )?/gm, "");

// Every Maxwell panel carries the same source.js, since mods can't share files.
assert.equal(read("./mods/dotfiles-todo/source.js"), read("./mods/dotfiles-prs/source.js"), "source.js copies match");

const { sample, sampleSuggestions } = vm.runInNewContext(`${script("./mods/dotfiles-todo/sample.js")}\n({ sample, sampleSuggestions })`);
const src = vm.runInNewContext(`${script("./mods/dotfiles-todo/source.js")}\n({ SourceError })`, {
  home: () => "/home/me", readTextFile: async () => null, exec: async () => ({}),
});

// UI builders: every method chains; `when` runs its branch; style callbacks
// (hover) run; event handlers don't.
const rendered = [];
const node = new Proxy(function () {}, {
  get: (_t, name) => (...args) => {
    if (name === "when") return args[0] ? args[1](node) : node;
    if (name === "child") rendered.push(args[0]);
    if (name === "children") rendered.push(...args[0]);
    if (!String(name).startsWith("on_")) for (const a of args) if (typeof a === "function" && name !== "tooltip") a(node);
    return node;
  },
});
const ui = () => node;

// A text box: holds a value and runs its submit handler when asked.
class FakeInput {
  constructor({ value = "" } = {}) { this.text = value; this.handlers = {}; }
  value() { return this.text; }
  set_value(text) { this.text = text; }
  on(event, fn) { this.handlers[event] = fn; }
  focus() {}
  submit(cx) { this.handlers.submit?.({}, cx); }
}

const calls = [];
let layoutRoot = null;
let entry = { command: "sample", on: null };
// The rules file's text; "{}" names no sources, so nothing is asked for suggestions.
let rulesText = "{}";
// What each other source answers to `suggestions`, or { fail } to throw.
let offered = {};
// The decision log's files by path, and how many writes to refuse as stale first.
const logs = new Map();
let staleWrites = 0;
let logBroken = false;
const logged = () => [...logs.values()].join("").split("\n").filter(Boolean).map(l => JSON.parse(l));
let respond = async (_e, args) => sample(args);
const store = new Map();
const { Todo, isTaskList, localDay, nextMonday, dueLabel, wakeLabel, ruleFor, plan, keepArgs, isSuggestions, decision } = vm.runInNewContext(
  `${script("./mods/dotfiles-todo/main.js")}\n({ Todo, isTaskList, localDay, nextMonday, dueLabel, wakeLabel, ruleFor, plan, keepArgs, isSuggestions, decision })`, {
    home: () => "/home/me",
    readTextFile: async path => {
      if (path.includes("/decisions-")) return logs.get(path) ?? null;
      assert.equal(path, "/home/me/.config/maxwell/todo.json");
      if (rulesText === null) throw new Error("no such file");
      return rulesText;
    },
    writeTextFile: async (path, text, expected) => {
      assert.match(path, /^\/home\/me\/\.local\/share\/maxwell\/decisions-\d{4}-\d{2}(\.\d)?\.jsonl$/);
      if (logBroken) throw new Error("no such folder");
      if (staleWrites > 0) { staleWrites--; throw new Error("stale snapshot"); }
      assert.equal(expected, logs.get(path) ?? null, "written against what was read");
      logs.set(path, text);
      return null;
    },
    sampleSuggestions,
    View: class {},
    div: ui, svg: () => node, v_flex: ui, h_flex: ui,
    Input: { new: () => node }, InputState: { new: options => new FakeInput(options) },
    SourceError: src.SourceError,
    sample,
    sourcesPath: () => "/home/me/.config/maxwell/sources.json",
    readEntry: async name => (name === "tasks" ? entry : { command: ["maxwell", name], on: "elsewhere", name }),
    call: (e, args, fallback) => {
      if (args[0] === "suggestions") {
        calls.push([e.name ?? "sample", ...args]);
        if (e.command === "sample") return fallback(args);
        if (offered[e.name]?.fail) throw offered[e.name].fail;
        return offered[e.name];
      }
      calls.push(args);
      return respond(e, args);
    },
    checking: () => false,
    layout: () => layoutRoot,
    settings: () => ({}),
    theme: () => ({}),
    window: () => ({ visible: true }),
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
  });

let pending = [];
const cx = {
  notify() {}, stop_propagation() {},
  open_url: url => calls.push(["open_url", url]),
  spawn: fn => { pending.push(fn(cx)); },
  timer: { every() {}, after() {} },
};
// A write spawns a read when it finishes, so drain until nothing is left.
const settle = async () => { while (pending.length) await Promise.all(pending.splice(0)); };
const json = x => JSON.parse(JSON.stringify(x));
// Values made inside the panel's script context compare by content.
const same = (actual, expected, message) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), message);
const titles = (view, id) => json(view.data.sections.find(s => s.id === id).tasks.map(t => t.title));

// Payload checks: required fields only.
assert.ok(isTaskList(sample(["list"])));
assert.ok(isTaskList({ fetchedAt: "x", sections: [{ id: "s", title: "S", tasks: [{ id: "1", title: "T", state: "open" }] }] }));
assert.ok(!isTaskList({ fetchedAt: "x", sections: [{ id: "s", tasks: [] }] }), "sections need a title");
assert.ok(!isTaskList({ fetchedAt: "x", sections: [{ id: "s", title: "S", tasks: [{ id: "1", title: "T" }] }] }), "tasks need a state");
assert.ok(!isTaskList({ fetchedAt: "x" }));

// Dates are the person's own: a Friday afternoon, wherever this runs.
const friday = new Date(2026, 11, 18, 15, 0, 0).getTime();
assert.equal(localDay(friday), "2026-12-18");
assert.equal(localDay(friday, 14), "2027-01-01");
assert.equal(nextMonday(friday), "2026-12-21");
assert.equal(nextMonday(new Date(2026, 11, 21, 9).getTime()), "2026-12-28", "on a Monday it is the one after");
assert.equal(nextMonday(new Date(2026, 11, 20, 9).getTime()), "2026-12-21", "on a Sunday it is the next day");
same(json(dueLabel("2026-12-18", friday)), { text: "Today", when: "today" });
same(json(dueLabel("2026-12-19", friday)), { text: "Tomorrow", when: "later" });
same(json(dueLabel("2026-12-16", friday)), { text: "Dec 16", when: "late" });
same(json(dueLabel("2027-01-04", friday)), { text: "Jan 4", when: "later" });
assert.equal(dueLabel(null, friday), null);
assert.equal(dueLabel("soon", friday), null);
assert.equal(wakeLabel(new Date(2026, 11, 22, 0, 0).toISOString()), "Dec 22");
assert.equal(wakeLabel("nope"), null);

// Opening: the first tick asks for the list.
const view = new Todo();
view.init({}, cx);
await settle();
same(calls.at(-1), ["list"]);
assert.equal(view.problem, null);
assert.equal(view.sample, true);
assert.equal(titles(view, "open")[0], "Review the webhook retry change", "overdue first");

// A hidden panel doesn't ask; showing it again does.
layoutRoot = { id: "root", children: [{ id: "panel", hidden: false, children: [{ id: "panel-body", active: "work", children: [] }] }] };
calls.length = 0;
view.nextAt = 0; view.tick(cx); await settle();
assert.equal(calls.length, 0);
layoutRoot.children[0].children[0].active = "todo";
view.tick(cx); await settle();
same(calls, [["list"]]);
layoutRoot = null;

// Closed sections start folded; folding is remembered by section id.
const [open, , closed] = view.data.sections;
assert.equal(view.isFolded(closed), true);
assert.equal(view.isFolded(open), false);
view.toggleSection(closed, cx);
assert.equal(view.isFolded(closed), false);
assert.equal(JSON.parse(store.get("folded")).closed, false);

// Adding: Enter in the box sends the title, clears the box and reads the list again.
calls.length = 0;
view.adding.set_value("  Call the bank  ");
view.adding.submit(cx); await settle();
same(calls, [["add", "--title", "Call the bank", "--via", "panel:todo"], ["list"]]);
assert.equal(view.adding.value(), "");
assert.ok(titles(view, "open").includes("Call the bank"));
calls.length = 0;
view.adding.set_value("   "); view.adding.submit(cx); await settle();
assert.equal(calls.length, 0, "an empty box adds nothing");

// Rows expand one at a time and carry boxes holding the title and notes.
const bank = view.data.sections[0].tasks.find(t => t.title === "Call the bank");
view.toggleTask(bank, cx);
assert.equal(view.expanded, bank.id);
assert.equal(view.edit.title.value(), "Call the bank");
calls.length = 0;
view.edit.title.submit(cx); await settle();
assert.equal(calls.length, 0, "nothing changed, nothing sent");
view.edit.title.set_value("Call the bank about the card");
view.edit.notes.set_value("Before noon");
view.edit.notes.submit(cx); await settle();
same(calls[0], ["update", bank.id, "--title", "Call the bank about the card", "--notes", "Before noon"]);
const noted = view.data.sections[0].tasks.find(t => t.id === bank.id);
assert.equal(noted.notes, "Before noon");
calls.length = 0;
view.toggleTask(noted, cx); view.toggleTask(noted, cx);
view.edit.notes.set_value("");
view.saveEdit(noted, cx); await settle();
same(calls[0], ["update", bank.id, "--no-notes"], "emptying the box clears the notes");
view.toggleTask(noted, cx);
assert.equal(view.expanded, null);
assert.equal(view.edit, null);

// Notes of several lines are shown but get no one-line box.
view.toggleTask({ id: "x", title: "Long", state: "open", notes: "one\ntwo" }, cx);
assert.equal(view.edit.notes, null);
view.toggleTask({ id: "x" }, cx);

// A failed change says so and keeps the list; a failed read keeps it too.
const good = view.data;
respond = async (_e, args) => {
  if (args[0] === "done") throw new src.SourceError("failed", "No task 99.");
  return sample(args);
};
view.write(cx, ["done", "99"]); await settle();
assert.equal(view.writeError, "No task 99.");
assert.equal(view.problem, null);
respond = async () => { throw new src.SourceError("failed", "tasks.json is not valid JSON"); };
view.refresh(cx); await settle();
assert.equal(view.problem.kind, "failed");
assert.equal(json(view.data).sections.length, json(good).sections.length);
view.problem = null; view.writeError = null;
respond = async () => { throw new src.SourceError("busy", "16 execs are running already"); };
view.refresh(cx); await settle();
assert.equal(view.problem, null, "busy retries quietly");
assert.ok(view.nextAt - Date.now() <= 10000);
respond = async () => ({ version: 1, fetchedAt: "x", sections: [{ id: "s" }] });
view.refresh(cx); await settle();
assert.equal(view.problem.kind, "invalid");

// The same panel against the real CLI: every command it sends is accepted.
const dir = mkdtempSync(join(tmpdir(), "todo-panel-"));
const cli = fileURLToPath(new URL("../maxwell-tasks/bin/maxwell-tasks.mjs", import.meta.url));
try {
  entry = { command: ["node", cli], on: null };
  respond = async (_e, args) => {
    let out;
    try {
      out = execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...process.env, MAXWELL_TASKS_FILE: join(dir, "tasks.json") } });
    } catch (e) {
      throw new src.SourceError("failed", JSON.parse(e.stdout).error);
    }
    return JSON.parse(out);
  };
  const real = new Todo();
  real.init({}, cx); await settle();
  assert.equal(real.problem, null);
  assert.equal(real.sample, false);
  same(json(real.data.sections.map(s => [s.id, s.tasks.length])), [["open", 0], ["snoozed", 0], ["closed", 0]]);
  real.adding.set_value("Try the real source"); real.adding.submit(cx); await settle();
  const made = real.data.sections[0].tasks[0];
  assert.equal(made.via, "panel:todo");
  const now = Date.now();
  for (const args of [
    ["update", made.id, "--due", localDay(now)], ["update", made.id, "--due", nextMonday(now)], ["update", made.id, "--no-due"],
    ["update", made.id, "--snooze", localDay(now, 1)],
  ]) {
    real.write(cx, args); await settle();
    assert.equal(real.writeError, null, args.join(" "));
  }
  same(titles(real, "snoozed"), ["Try the real source"]);
  real.write(cx, ["update", made.id, "--no-snooze"]); await settle();
  real.toggleTask(real.data.sections[0].tasks[0], cx);
  real.edit.title.set_value("Renamed"); real.edit.notes.set_value("With notes"); real.edit.title.submit(cx); await settle();
  assert.equal(real.data.sections[0].tasks[0].notes, "With notes");
  real.write(cx, ["drop", made.id]); await settle();
  assert.equal(real.data.sections[2].tasks[0].state, "dropped");
  real.write(cx, ["reopen", made.id]); await settle();
  real.write(cx, ["done", made.id]); await settle();
  assert.equal(real.writeError, null);
  same(titles(real, "closed"), ["Renamed"]);
  real.write(cx, ["done", "99"]); await settle();
  assert.equal(real.writeError, "No task 99.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// Rules: unlisted kinds are suggested, "*" sets a source's default, and an item
// suggested under several kinds shows once, automatic if any of them is.
const rules = { prs: { review: "auto", noise: "off" }, work: { "*": "off", attention: "suggest" } };
same(["review", "noise", "comments"].map(k => ruleFor(rules, "prs", k)), ["auto", "off", "suggest"]);
same(["attention", "assigned"].map(k => ruleFor(rules, "work", k)), ["suggest", "off"]);
assert.equal(ruleFor(rules, "messages", "dm"), "suggest");
assert.equal(ruleFor({ prs: { review: "always" } }, "prs", "review"), "suggest", "an unknown value means suggest");
const sug = (id, kind, extra = {}) => ({ ref: { source: "prs", id, url: `https://example.com/${id}`, title: `PR ${id}` }, kind, title: `${kind}: PR ${id}`, ...extra });
same(plan(rules, "prs", [sug("1", "noise"), sug("1", "comments"), sug("1", "review"), sug("2", "noise"), sug("3", "review")])
  .map(x => [x.ref.id, x.kind, x.rule]), [["1", "comments", "auto"], ["3", "review", "auto"]]);
same(keepArgs(sug("7", "review"), "auto"), ["add", "--title", "review: PR 7", "--link-json",
  '{"source":"prs","id":"7","url":"https://example.com/7","title":"PR 7"}', "--via", "auto:prs/review", "--once"]);
assert.ok(isSuggestions({ suggestions: [sug("1", "review")] }));
assert.ok(!isSuggestions({ suggestions: [{ kind: "review", title: "x" }] }), "a suggestion needs a ref");
assert.ok(!isSuggestions({}));

// Against the real CLI: automatic kinds become tasks, the rest are listed, and
// items that already have a task (even a finished one) are left out.
const dir2 = mkdtempSync(join(tmpdir(), "todo-suggest-"));
try {
  const env = { ...process.env, MAXWELL_TASKS_FILE: join(dir2, "tasks.json") };
  entry = { command: ["node", cli], on: null };
  respond = async (_e, args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", env }));
  rulesText = JSON.stringify({ prs: { review: "auto" }, work: {}, tasks: {} });
  offered = {
    prs: { version: 1, fetchedAt: "x", kinds: [], suggestions: [sug("10", "review", { at: "2026-12-18T10:00:00Z" }), sug("11", "comments", { reason: "2 comments to resolve", at: "2026-12-18T10:00:00Z" })] },
    work: { fail: new src.SourceError("failed", "Not signed in to Azure: run az login") },
  };
  store.delete("last"); store.delete("dismissed");
  const live = new Todo();
  calls.length = 0;
  live.init({}, cx); await settle();
  same(calls.filter(c => c[1] === "suggestions"), [["prs", "suggestions"], ["work", "suggestions"]], "tasks itself is never asked");
  same(titles(live, "open"), ["review: PR 10"], "the automatic kind was kept");
  assert.equal(live.data.sections[0].tasks[0].via, "auto:prs/review");
  same(live.data.sections[0].tasks[0].links.map(l => [l.source, l.id, l.title]), [["prs", "10", "PR 10"]]);
  same(live.suggestions().map(x => x.ref.id), ["11"]);
  same(live.suggestErrors, ["work: Not signed in to Azure: run az login"], "a failing source doesn't hide the others");
  same(logged().map(d => [d.action, d.source, d.kind, d.rule, d.ref.id]), [["auto", "prs", "review", "auto", "10"]], "automatic keeps are logged");

  // Asking again adds nothing: the item has a task now.
  calls.length = 0;
  live.suggestAt = 0; live.refresh(cx); await settle();
  assert.equal(calls.filter(c => c[0] === "add").length, 0);
  same(titles(live, "open"), ["review: PR 10"]);

  // Save keeps a suggestion as a task and takes it off the list.
  live.keep(live.suggestions()[0], cx); await settle();
  same(titles(live, "open").sort(), ["comments: PR 11", "review: PR 10"]);
  assert.equal(live.data.sections[0].tasks.find(t => t.title === "comments: PR 11").via, "suggested:prs/comments");
  same(live.suggestions(), []);
  same(logged().at(-1), { at: logged().at(-1).at, action: "saved", source: "prs", kind: "comments", rule: "suggest",
    ref: { source: "prs", id: "11", url: "https://example.com/11", title: "PR 11" }, title: "comments: PR 11",
    reason: "2 comments to resolve", suggestedAt: "2026-12-18T10:00:00Z" }, "what was saved is logged whole");

  // Finishing the task doesn't bring the suggestion back, even while the source still offers it.
  const ten = live.data.sections[0].tasks.find(t => t.title === "review: PR 10");
  live.write(cx, ["done", ten.id]); await settle();
  calls.length = 0;
  live.suggestAt = 0; live.refresh(cx); await settle();
  assert.equal(calls.filter(c => c[0] === "add").length, 0);
  same(live.suggestions(), []);

  // A kept task whose item is no longer suggested is marked cleared.
  const eleven = live.data.sections[0].tasks.find(t => t.title === "comments: PR 11");
  assert.equal(live.cleared(eleven), false);
  offered.prs = { ...offered.prs, suggestions: [sug("12", "comments", { at: "2026-12-18T10:00:00Z" })] };
  live.suggestAt = 0; live.refresh(cx); await settle();
  assert.equal(live.cleared(eleven), true);
  assert.equal(live.cleared({ ...eleven, via: "cli" }), false, "only tasks kept from suggestions");
  assert.equal(live.cleared({ ...eleven, links: [{ source: "work", id: "1" }] }), false, "work wasn't answered, so nothing is known");

  // Dismiss sets an item aside until the source reports something newer.
  same(live.suggestions().map(x => x.ref.id), ["12"]);
  // Dismiss asks why first: typing a reason and pressing Enter sets it aside and logs it.
  live.askWhy(live.suggestions()[0], cx);
  assert.equal(live.dismissing.key, "prs:12");
  live.render();
  assert.ok(rendered.includes("Already handled") && rendered.includes("No reason"));
  same(live.suggestions().map(x => x.ref.id), ["12"], "still listed until a reason is given");
  live.dismissing.input.set_value("  it was only a typo fix ");
  staleWrites = 2;
  live.dismissing.input.submit(cx); await settle();
  same(live.suggestions(), []);
  assert.equal(live.dismissing, null);
  same([logged().at(-1).action, logged().at(-1).why, logged().at(-1).ref.id], ["dismissed", "it was only a typo fix", "12"], "logged despite two refused writes");
  assert.equal(live.logError, null);
  assert.equal(logged().length, 3);
  assert.equal(logs.size, 1, "one file for the month");
  assert.equal(JSON.parse(store.get("dismissed"))["prs:12"], "2026-12-18T10:00:00Z");
  offered.prs = { ...offered.prs, suggestions: [sug("12", "comments", { at: "2026-12-18T12:00:00Z" })] };
  live.suggestAt = 0; live.refresh(cx); await settle();
  same(live.suggestions().map(x => x.ref.id), ["12"], "newer activity brings it back");
  // A quick reason, no reason, and asking twice to cancel.
  live.askWhy(live.suggestions()[0], cx); live.askWhy(live.suggestions()[0], cx);
  assert.equal(live.dismissing, null, "Dismiss again closes the question");
  live.dismiss(live.suggestions()[0], cx, "Not for me"); await settle();
  assert.equal(logged().at(-1).why, "Not for me");
  delete live.dismissed["prs:12"];
  live.dismiss(live.suggestions()[0], cx); await settle();
  assert.equal("why" in logged().at(-1), false, "no reason is fine");
  // A log that can't be written says so, and the item is still set aside.
  delete live.dismissed["prs:12"];
  logBroken = true;
  live.dismiss(live.suggestions()[0], cx, "x"); await settle();
  assert.match(live.logError, /Couldn't write .*decisions-.*no such folder/);
  same(live.suggestions(), []);
  live.render();
  assert.ok(rendered.includes("The decision wasn't logged"));
  logBroken = false; live.logError = null;
  delete live.dismissed["prs:12"];
  live.render();
  assert.ok(rendered.includes("Suggested") && rendered.includes("Save") && rendered.includes("Dismiss") && rendered.includes("Cleared"));
  assert.ok(rendered.includes("work: Not signed in to Azure: run az login"));

  // A source answering from its cache still suggests, and says why it is out of date.
  offered.prs = { ...offered.prs, stale: { error: "Not signed in to Slack" } };
  live.suggestAt = 0; live.refresh(cx); await settle();
  same(live.suggestions().map(x => x.ref.id), ["12"]);
  assert.ok(live.suggestErrors.includes("prs: Not signed in to Slack"));

  // No rules file: nothing is asked. A broken one says so.
  rulesText = null; calls.length = 0;
  live.suggestAt = 0; live.refresh(cx); await settle();
  assert.equal(calls.filter(c => c[1] === "suggestions").length, 0);
  same(live.suggestErrors, []);
  rulesText = "{ nope";
  live.suggestAt = 0; live.refresh(cx); await settle();
  assert.match(live.suggestErrors[0], /todo\.json is not valid JSON/);
} finally {
  rmSync(dir2, { recursive: true, force: true });
}

// Sample tasks with no rules file show the sample's own suggestions.
store.delete("last"); store.delete("dismissed");
entry = { command: "sample", on: null };
respond = async (_e, args) => sample(args);
rulesText = null;
const demo = new Todo();
demo.init({}, cx); await settle();
same(demo.suggestions().map(x => x.ref.id), ["4102", "4095", "5140"], "PR 4087 already has a sample task");
demo.render();
assert.ok(rendered.includes("Ready for you to test"));
rulesText = "{}";

// Render the sample with every section open and every task expanded, then the
// setup, loading, empty and minimal states.
entry = { command: "sample", on: null };
respond = async (_e, args) => sample(args);
view.problem = null; view.writeError = null;
view.refresh(cx); await settle();
for (const s of view.data.sections) view.folded[s.id] = false;
view.render();
for (const s of view.data.sections) for (const task of s.tasks) {
  view.expanded = null; view.toggleTask(task, cx); view.render();
}
view.toggleTask({ id: view.expanded }, cx);
for (const text of ["To-do", "Open", "Snoozed", "Recently closed", "Jordan: which coupon wins when two apply?", "https://docs.example.com/search-index",
  "Today", "Due", "Snooze", "Wake now", "Drop", "Reopen"]) {
  assert.ok(rendered.includes(text), `rendered "${text}"`);
}
for (const s of view.data.sections) view.folded[s.id] = true;
view.render();
view.writeError = "No task 99."; view.render();
assert.ok(rendered.includes("That change wasn't saved"));
view.problem = { kind: "notSetUp", message: "No sources.json" }; view.render();
assert.ok(rendered.includes("Not set up on this machine"));
store.delete("last");
respond = () => new Promise(() => {});
const empty = new Todo();
empty.init({}, cx); empty.render();
assert.ok(rendered.includes("Loading…"));
pending = [];
const minimal = new Todo();
minimal.init({}, cx); pending = [];
minimal.data = { fetchedAt: "x", sections: [{ id: "s", title: "Only", empty: "Nothing here.", tasks: [] },
  { id: "t", title: "Bare", tasks: [{ id: "1", title: "Only required", state: "open" }] }] };
minimal.folded = {}; minimal.problem = null; minimal.loading = false;
minimal.render();
minimal.toggleTask(minimal.data.sections[1].tasks[0], cx); minimal.render();
assert.ok(rendered.includes("Nothing here."));
console.log("dotfiles-todo: payload checks, dates, polling, folding, adding, editing, failures, the real CLI, suggestions and render passed.");
