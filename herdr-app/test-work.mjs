// Test the dotfiles-work panel without the app: payload checks, attention,
// folding, filters, boards, refresh, and a render of every board against
// stubbed UI builders so drawing code runs with real data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const script = path => read(path).replace(/^import [\s\S]*?;\r?\n/gm, "").replace(/^export (default )?/gm, "");

// Every Maxwell panel carries the same source.js, since mods can't share files.
assert.equal(read("./mods/dotfiles-work/source.js"), read("./mods/dotfiles-prs/source.js"), "source.js copies match");

const { sample } = vm.runInNewContext(`${script("./mods/dotfiles-work/sample.js")}\n({ sample })`);
const src = vm.runInNewContext(`${script("./mods/dotfiles-work/source.js")}\n({ SourceError })`, {
  home: () => "/home/me", readTextFile: async () => null, exec: async () => ({}),
});

// UI builders: every method chains; `when` runs its branch; style callbacks
// (hover) run; event handlers don't.
const rendered = [];
const icons = [];
let theme = {};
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

const calls = [];
let spaceList = [];
let layoutRoot = null;
let respond = async (_e, args) => sample(args);
const store = new Map();
const { WorkBoard, isBoardList, mostUrgent, spaceFor, remaining, age, prSummary } = vm.runInNewContext(
  `${script("./mods/dotfiles-work/main.js")}\n({ WorkBoard, isBoardList, mostUrgent, spaceFor, remaining, age, prSummary })`, {
    View: class {},
    div: ui, svg: path => { icons.push(path); return node; }, v_flex: ui, h_flex: ui,
    SourceError: src.SourceError,
    sample,
    sourcesPath: () => "/home/me/.config/maxwell/sources.json",
    readEntry: async () => respond.entry ?? { command: ["maxwell", "work"], on: null },
    call: (entry, args) => { calls.push(["call", args]); return respond(entry, args); },
    checking: () => false,
    layout: () => layoutRoot,
    layoutOptions: () => ({ space_marks: "letter" }),
    run: (command, args) => calls.push([command, args]),
    settings: () => ({}),
    shared: () => ({}),
    spaces: () => spaceList,
    theme: () => theme,
    window: () => ({ visible: true }),
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
  });

let timers = [];
let tasks = [];
const cx = {
  notify() {}, stop_propagation() {},
  write_to_clipboard: text => calls.push(["clipboard", text]),
  open_url: url => calls.push(["open_url", url]),
  spawn: fn => { tasks.push(fn(cx)); },
  sleep: async () => {},
  timer: { every: (ms, fn) => timers.push({ ms, fn, every: true }), after: (ms, fn) => timers.push({ ms, fn }) },
};
const settle = async () => { await Promise.all(tasks); tasks = []; };
const json = x => JSON.parse(JSON.stringify(x));

// Payload checks: required fields only; optional ones may be missing.
const list = sample(["list"]);
assert.ok(isBoardList(list));
assert.ok(isBoardList({ fetchedAt: "x", boards: [{ id: "b", title: "B", columns: [{ id: "c", title: "C", cards: [{ id: "1", title: "T" }] }] }] }),
  "a minimal board is valid");
assert.ok(!isBoardList({ fetchedAt: "x", boards: [{ id: "b", title: "B", columns: [{ id: "c", cards: [] }] }] }), "columns need a title");
assert.ok(!isBoardList({ fetchedAt: "x", boards: [{ id: "b", title: "B", columns: [{ id: "c", title: "C", cards: [{ id: "1" }] }] }] }), "cards need a title");
assert.ok(!isBoardList({ fetchedAt: "x" }));

// Attention: the most urgent level; low only when asked for.
const at = level => ({ id: level, title: level, attention: level ? { level } : undefined });
assert.equal(mostUrgent([at("low"), at("normal"), at(null)]).label, "Normal");
assert.equal(mostUrgent([at("normal"), at("high")]).label, "High");
assert.equal(mostUrgent([at("low")]), null, "low alone lights no dot");
assert.equal(mostUrgent([at("low")], true).label, "Low");
assert.equal(mostUrgent([{ id: "1", title: "x", attention: { level: "urgent" } }]), null, "unknown levels are ignored");

// Spaces match any linked branch; ages and the sprint countdown.
const space = (id, branch) => ({ id, name: id, branch });
assert.equal(spaceFor({ branches: ["a", "b"] }, [space("x", "c"), space("y", "b")]).id, "y");
assert.equal(spaceFor({}, [space("x", "c")]), null);
const now = Date.parse("2026-12-11T12:00:00Z");
assert.equal(remaining({ end: "2026-12-15T12:00:00Z" }, now), "4 days left");
assert.equal(remaining({ end: "2026-12-11T18:00:00Z" }, now), "1 day left");
assert.equal(remaining({ end: "2026-12-10T12:00:00Z" }, now), "Ended");
assert.equal(remaining({ title: "Sprint" }, now), null);
assert.equal(age("2026-12-08T12:00:00Z", now), "3d");
assert.equal(age("nope", now), null);

// Opening: the first tick asks for the list.
const view = new WorkBoard();
view.init({}, cx);
await settle();
assert.equal(JSON.stringify(calls.at(-1)), JSON.stringify(["call", ["list"]]));
assert.equal(view.board().id, "sprint", "first board by default");
assert.equal(view.problem, null);

// Done columns start folded; folding is remembered per board and column.
const board = view.board();
const done = board.columns.find(c => c.done);
const ready = board.columns.find(c => c.id === "next");
assert.equal(view.isFolded(board, done), true);
assert.equal(view.isFolded(board, ready), false);
view.toggleColumn(board, done, cx);
assert.equal(view.isFolded(board, done), false);
assert.equal(JSON.parse(store.get("folded"))["sprint/completed"], false);

// Just mine filters cards by assignedToMe.
const doing = board.columns.find(c => c.id === "doing");
assert.equal(view.visibleCards(doing).length, 4);
view.toggleMine(cx);
assert.equal(json(view.visibleCards(doing).map(c => c.id)).join(), "5102");
assert.equal(store.get("onlyMine"), "true");
view.toggleMine(cx);

// Boards: the choice is remembered, and a vanished one falls back to the first.
view.selectBoard("bugs", cx);
assert.equal(view.board().id, "bugs");
assert.equal(store.get("board"), "bugs");
view.boardId = "gone";
assert.equal(view.board().id, "sprint");
view.selectBoard("sprint", cx);

// Cards expand one at a time, keyed by board; copy puts the id on the clipboard.
view.toggleCard("sprint:5102", cx);
assert.equal(view.expanded, "sprint:5102");
view.toggleCard("sprint:5102", cx);
assert.equal(view.expanded, null);
calls.length = 0;
view.copyId({ id: "5102" }, "sprint:5102", cx);
assert.equal(JSON.stringify(calls), JSON.stringify([["clipboard", "5102"]]));
assert.equal(view.copied.key, "sprint:5102");
timers.at(-1).fn(cx);
assert.equal(view.copied, null);

// A failing source keeps the board; busy retries quietly; not set up shows setup.
const good = view.data;
respond = async () => { throw new src.SourceError("failed", "Azure DevOps answered 500"); };
view.refresh(cx, false); await settle();
assert.equal(view.problem.kind, "failed");
assert.equal(view.data, good);
view.problem = null; view.failures = 0;
respond = async () => { throw new src.SourceError("busy", "16 execs are running already"); };
view.refresh(cx, false); await settle();
assert.equal(view.problem, null);
assert.ok(view.nextAt - Date.now() <= 10000);
respond = async () => ({ version: 1, fetchedAt: "x", boards: [{ id: "b" }] });
view.refresh(cx, false); await settle();
assert.equal(view.problem.kind, "invalid");
assert.equal(view.data, good);

// A panel mounted right after a call shows that data without calling.
const again = new WorkBoard();
const before = calls.filter(x => x[0] === "call").length;
again.init({}, cx); await settle();
assert.equal(calls.filter(x => x[0] === "call").length, before);
assert.equal(again.board().id, "sprint");

// PR counts on the card row.
const pr = state => ({ title: "t", ...(state ? { state } : {}) });
assert.equal(prSummary(undefined), null);
assert.equal(prSummary([]), null);
assert.equal(prSummary([pr("abandoned")]), null, "abandoned PRs don't count");
assert.equal(prSummary([pr("active"), pr("draft"), pr("completed")]).text, "2 open · 1 merged");
assert.equal(prSummary([pr("completed"), pr("completed")]).text, "2 merged");
assert.equal(prSummary([pr("completed"), pr("completed")]).open, 0);
assert.equal(prSummary([pr(), pr("active")]).text, "1 open · 1 PR", "a PR without a state still counts");
assert.equal(prSummary([pr(), pr()]).text, "2 PRs");

// Render every board, every card expanded, with and without the filter, and
// the empty, loading, setup and minimal states.
respond = async (_e, args) => sample(args);
view.problem = null;
const space5102 = space("Webhooks", "users/me/webhook-retries");
spaceList = [space5102];
for (const b of view.data.boards) {
  view.selectBoard(b.id, cx);
  for (const c of b.columns) view.folded[`${b.id}/${c.id}`] = false;
  for (const mine of [false, true]) {
    view.onlyMine = mine;
    view.render();
    for (const c of b.columns) for (const card of c.cards) { view.expanded = `${b.id}:${card.id}`; view.render(); }
  }
}
assert.ok(rendered.includes("Sprint 12"), "period title shown");

// Your own cards carry a person icon beside the title; others don't. One card of
// yours stays in both renders so the header's "just mine" button is the same.
view.selectBoard("sprint", cx);
view.expanded = null;
const saved = view.data;
const someCard = saved.boards[0].columns.flatMap(c => c.cards)[0];
const personIcons = cards => {
  view.data = { ...saved, boards: [{ ...saved.boards[0], columns: [{ id: "x", title: "X", cards }] }] };
  icons.length = 0; view.render();
  return icons.filter(i => i === "mods/dotfiles-work/user.svg").length;
};
const yours = { ...someCard, id: "y1", assignedToMe: true };
const other = { ...someCard, id: "o1", assignedToMe: false, attention: undefined };
assert.equal(personIcons([yours, { ...other, assignedToMe: true }]), personIcons([yours, other]) + 1, "your card has the person icon");
view.data = saved;
assert.ok(rendered.includes("Blocked on your answer about coupon rules"), "high attention reason on the card");
assert.ok(rendered.includes("4/3"), "column count against its limit");
assert.ok(rendered.includes("3 more on the board."), "cards the source left out");
assert.ok(rendered.includes("Unassigned"), "missing assignee reads unassigned");
assert.ok(rendered.includes("1 open · 1 merged"), "PR counts on the card row");
assert.ok(rendered.includes("2 merged"), "merged-only PR count");
assert.ok(rendered.includes("PO Approval") && rendered.includes("Done"), "card statuses shown");
const merged = view.data.boards[0].columns.find(c => c.id === "completed").cards.map(c => c.status.text);
assert.equal(merged.join(), "PO Approval,Done,Done", "the source's order is kept: PO Approval above Done");
view.problem = { kind: "notSetUp", message: "No sources.json" }; view.render();
assert.ok(rendered.includes("Not set up on this machine"));
const empty = new WorkBoard(); store.delete("last"); store.set("calledAt", "0");
respond = () => new Promise(() => {});
empty.init({}, cx); empty.render();
assert.ok(rendered.includes("Loading…"));
tasks = [];
const minimal = new WorkBoard();
minimal.data = { fetchedAt: new Date().toISOString(), boards: [{ id: "m", title: "M", columns: [{ id: "c", title: "C", cards: [{ id: "1", title: "Only required" }] }] }] };
minimal.folded = {}; minimal.problem = null; minimal.onlyMine = false;
minimal.render();
minimal.expanded = "m:1"; minimal.render();
minimal.data = { fetchedAt: new Date().toISOString(), boards: [] }; minimal.render();
assert.ok(rendered.includes("The source defines no boards."));
console.log("dotfiles-work: payload checks, attention, spaces, folding, just mine, boards, cards, refresh, remount, PR counts and render passed.");
