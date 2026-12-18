// Test prefix dispatch without sending keys to the person's real window.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("./mods/dotfiles-prefix/main.js", import.meta.url), "utf8")
  .replace(/^import .*;\r?\n/gm, "")
  .replace("export default class Prefix", "class Prefix");
const calls = [];
let timers = [];
let commandWaiters = [];
let focusedTerminal = "t1";
let taskModLinked = true;
let layoutRoot = null;
const list = Array.from({ length: 12 }, (_, i) => ({ id: `s${i + 1}`, name: `Space ${i + 1}`, active: i === 0 }));
const { Prefix, BINDINGS, ACTIONS } = vm.runInNewContext(`${source}\n({ Prefix, BINDINGS, ACTIONS })`, {
  View: class {},
  checking: () => false,
  closeOverlay: id => calls.push(["close", id]),
  focused: () => ({ terminal: focusedTerminal }),
  nextCommand: () => new Promise(resolve => commandWaiters.push(resolve)),
  props: () => ({ overlay: "prefix-test" }),
  run: (command, args) => calls.push([command, args]),
  appHome: () => "/app",
  readTextFile: async path => (taskModLinked || !path.includes("dotfiles-task") ? "{}" : null),
  spaces: () => list,
  layout: () => layoutRoot,
  notify: n => calls.push(["notify", n]),
});
// The most recent spawned task, so a test can await async dispatch.
let pending = null;
const cx = {
  focus_handle: () => ({ focus() {} }), notify() {}, stop_propagation() {},
  spawn: fn => (pending = fn(cx)),
  timer: { after: (ms, fn) => timers.push({ ms, fn }) },
};
function fresh() {
  calls.length = 0;
  timers = [];
  commandWaiters = [];
  focusedTerminal = "t1";
  const p = new Prefix();
  p.init({}, cx);
  return p;
}
function press(p, key, modifiers = {}) {
  p.key({ key, modifiers: { shift: false, control: false, alt: false, platform: false, ...modifiers } }, cx);
}
function expectCommand(key, command, args, modifiers) {
  const p = fresh();
  press(p, key, modifiers);
  const expected = command === "pane.go" ? [[command, args]] : [["close", "prefix-test"], [command, args]];
  assert.equal(JSON.stringify(calls), JSON.stringify(expected));
}

for (let i = 1; i <= 9; i++) expectCommand(String(i), "tab.select", { index: i });
for (const [i, key] of ["j", "k", "l", ";"].entries()) {
  expectCommand(key, "tab.select", { index: i + 1 });
  expectCommand(key, "space.select", { index: i + 1 }, { shift: true });
  expectCommand(key, "agent.select", { index: i + 1 }, { alt: true });
}
expectCommand(":", "space.select", { index: 4 }, { shift: true });
for (const [key, command, args, modifiers] of [
  ["c", "tab.new"], ["n", "space.new"], ["p", "tab.prev"],
  ["d", "space.close", undefined, { shift: true }],
  ["x", "tab.close", undefined, { shift: true }],
  ["t", "tab.rename", undefined, { shift: true }],
  ["w", "space.rename", undefined, { shift: true }],
  ["p", "pane.rename", undefined, { shift: true }],
  ["h", "pane.split", { direction: "down" }],
  ["s", "pane.split", { direction: "right" }],
  ["left", "pane.go", { direction: "left" }],
  ["down", "pane.go", { direction: "down" }],
  ["up", "pane.go", { direction: "up" }],
  ["right", "pane.go", { direction: "right" }],
  ["x", "pane.close"], ["z", "pane.zoom"],
  ["q", "window.close"],
  ["b", "layout.toggle", { id: "sidebar" }],
  ["a", "terminal.send_key", { keys: "ctrl-a", terminal: "t1" }, { control: true }],
]) {
  expectCommand(key, command, args, modifiers);
}
const resize = fresh();
press(resize, "r");
for (const key of ["h", "j", "k", "l"]) press(resize, key);
press(resize, "h", { shift: true });
assert.equal(calls.length, 5);
assert.equal(calls[4][1].px, 80);
press(resize, "enter");
assert.equal(calls[5][0], "close");

const picker = fresh();
press(picker, "w");
for (let i = 0; i < 20; i++) press(picker, "j");
assert.equal(picker.at, 11);
press(picker, "k");
press(picker, "enter");
assert.equal(calls[1][1].id, "s11");
for (const key of ["escape", "unknown"]) {
  const p = fresh();
  press(p, key);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "close");
}
const reload = fresh();
press(reload, "r", { shift: true });
assert.equal(calls[1][0], "notify");

// Navigation gets a rolling timeout; the initial prefix never times out.
const navigation = fresh();
assert.equal(timers.length, 0);
press(navigation, "left");
press(navigation, "down");
assert.equal(navigation.repeat, true);
assert.equal(timers.length, 2);
assert.ok(timers.every(timer => timer.ms === 500));
timers[0].fn();
assert.equal(calls.length, 2, "an older timeout must not cancel a renewed repeat");
timers[1].fn();
assert.equal(calls[2][0], "close");
timers[1].fn();
assert.equal(calls.length, 3, "dismissing is idempotent");

for (const key of ["x", "h", "s", "n", "unknown"]) {
  const p = fresh();
  press(p, "left");
  press(p, key);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][0], "close", "non-arrows cancel repeats without executing another command");
  timers[0].fn();
  assert.equal(calls.length, 2);
}
const held = fresh();
held.key({ key: "left", modifiers: {}, is_held: true }, cx);
assert.equal(calls[0][0], "pane.go", "holding arrows should repeat navigation");
held.key({ key: "h", modifiers: {}, is_held: true }, cx);
assert.equal(calls.length, 1, "held keys must not create repeated splits");

// Exercise the mod-command path, not merely the raw key fallback.
const scoped = fresh();
assert.equal(commandWaiters.length, 1);
commandWaiters.shift()("send-prefix");
await new Promise(resolve => setImmediate(resolve));
assert.equal(JSON.stringify(calls), JSON.stringify([
  ["close", "prefix-test"], ["terminal.send_key", { keys: "ctrl-a", terminal: "t1" }],
]));
press(scoped, "a", { control: true });
assert.equal(calls.length, 2, "raw and command delivery must not send the prefix twice");
const afterNavigation = fresh();
press(afterNavigation, "right");
focusedTerminal = "workstation/t9";
commandWaiters.shift()("send-prefix");
await new Promise(resolve => setImmediate(resolve));
assert.equal(calls[2][1].terminal, "workstation/t9", "send prefix to the newly focused terminal, including remote addresses");
timers[0].fn();
assert.equal(calls.length, 3);
assert.equal(typeof Prefix.prototype.close, "undefined", "dismiss must not override the view's cleanup hook");

// Every displayed shortcut declares actions; every dispatch entry has a help row.
const definitions = BINDINGS.flatMap(group => group.rows.flatMap(row => {
  assert.ok(row.keys && row.label && row.actions.length);
  return row.actions;
}));
assert.equal(definitions.length, ACTIONS.size, "duplicate chords would silently overwrite a binding");
assert.equal(definitions.filter(action => action[3]).length, 4);
assert.ok(definitions.filter(action => action[3]).every(action => action[1] === "pane.go"));

// Shift+N opens the task mod when it is linked, else falls back to herdr's dialog.
for (const [linked, expected] of [[true, ["mod.open", { name: "dotfiles-task" }]], [false, ["space.new", undefined]]]) {
  taskModLinked = linked;
  const p = fresh();
  press(p, "n", { shift: true });
  await pending;
  assert.equal(JSON.stringify(calls), JSON.stringify([["close", "prefix-test"], expected]));
}
taskModLinked = true;

// g, t and o open the PRs panel, work board and to-do list in the side stack, or close the one already showing.
const panelLayout = (hidden, active) => ({ id: "root", children: [{ id: "panel", hidden, children: [{ id: "panel-body", active, children: [] }] }] });
for (const [key, child] of [["g", "prs"], ["t", "work"], ["o", "todo"]]) {
  for (const [hidden, active, expected] of [
    [true, "files", [["close", "prefix-test"], ["layout.select", { stack: "panel-body", child }], ["layout.show", { id: "panel" }]]],
    [false, "files", [["close", "prefix-test"], ["layout.select", { stack: "panel-body", child }], ["layout.show", { id: "panel" }]]],
    [false, child === "prs" ? "work" : "prs", [["close", "prefix-test"], ["layout.select", { stack: "panel-body", child }], ["layout.show", { id: "panel" }]]],
    [false, child, [["close", "prefix-test"], ["layout.hide", { id: "panel" }]]],
  ]) {
    layoutRoot = panelLayout(hidden, active);
    const p = fresh();
    press(p, key);
    assert.equal(JSON.stringify(calls), JSON.stringify(expected), `${key} with ${active} ${hidden ? "hidden" : "shown"}`);
  }
}

const keys = JSON.parse(readFileSync(new URL("./keys.json", import.meta.url)));
assert.equal(keys.global["ctrl-a"], "mod.open:dotfiles-prefix");
assert.equal(keys.terminal["ctrl-a"], "mod.open:dotfiles-prefix");
assert.equal(keys["mod:dotfiles-prefix"]["ctrl-a"], "dotfiles-prefix.send-prefix");
const settings = JSON.parse(readFileSync(new URL("./settings.json", import.meta.url)));
assert.equal(settings.sounds.enabled, false);
assert.equal(settings.appearance, "dark");
assert.equal(settings.theme, "catppuccin-mocha");
const theme = JSON.parse(readFileSync(new URL("./themes/catppuccin-mocha.json", import.meta.url)));
assert.equal(theme.ansi.length, 16);
console.log("Prefix dispatch, scoped commands, repeat timing, help definitions, and settings passed.");
