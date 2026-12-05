// Test prefix dispatch without sending keys to the person's real window.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("./mods/dotfiles-prefix/main.js", import.meta.url), "utf8")
  .replace(/^import .*;\n/gm, "")
  .replace("export default class Prefix", "class Prefix");
const calls = [];
const list = Array.from({ length: 12 }, (_, i) => ({ id: `s${i + 1}`, name: `Space ${i + 1}`, active: i === 0 }));
const Prefix = vm.runInNewContext(`${source}\nPrefix`, {
  View: class {},
  closeOverlay: id => calls.push(["close", id]),
  focused: () => ({ terminal: "t1" }),
  props: () => ({ overlay: "prefix-test" }),
  run: (command, args) => calls.push([command, args]),
  spaces: () => list,
  notify: n => calls.push(["notify", n]),
});
const cx = { focus_handle: () => ({ focus() {} }), notify() {}, stop_propagation() {} };
function fresh() {
  calls.length = 0;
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
  assert.equal(JSON.stringify(calls), JSON.stringify([["close", "prefix-test"], [command, args]]));
}

for (let i = 1; i <= 9; i++) expectCommand(String(i), "tab.select", { index: i });
for (const [i, key] of ["j", "k", "l", ";"].entries()) {
  expectCommand(key, "tab.select", { index: i + 1 });
  expectCommand(key, "space.select", { index: i + 1 }, { shift: true });
  expectCommand(key, "agent.select", { index: i + 1 }, { alt: true });
}
expectCommand(":", "space.select", { index: 4 }, { shift: true });
for (const [key, command, args, modifiers] of [
  ["c", "tab.new"], ["n", "tab.next"], ["p", "tab.prev"],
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
  ["q", "window.close"], ["n", "space.new", undefined, { shift: true }],
  ["b", "layout.toggle", { id: "sidebar" }],
  ["a", "terminal.send_key", { keys: "ctrl-a", terminal: "t1" }, { control: true }],
]) {
  // JSON represents the optional argument as null in arrays.
  const p = fresh();
  press(p, key, modifiers);
  assert.equal(calls[0][0], "close");
  assert.equal(calls[1][0], command);
  assert.equal(JSON.stringify(calls[1][1]), JSON.stringify(args));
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

const keys = JSON.parse(readFileSync(new URL("./keys.json", import.meta.url)));
assert.equal(keys.global["ctrl-a"], "mod.open:dotfiles-prefix");
const settings = JSON.parse(readFileSync(new URL("./settings.json", import.meta.url)));
assert.equal(settings.sounds.enabled, false);
assert.equal(settings.appearance, "dark");
assert.equal(settings.theme, "catppuccin-mocha");
const theme = JSON.parse(readFileSync(new URL("./themes/catppuccin-mocha.json", import.meta.url)));
assert.equal(theme.ansi.length, 16);
console.log("Prefix dispatch and migrated settings passed.");
