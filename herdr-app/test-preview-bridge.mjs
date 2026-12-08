import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("./mods/dotfiles-preview-bridge/main.js", import.meta.url), "utf8")
  .replace(/^import .*;\r?\n/gm, "")
  .replace("export default class PreviewBridge", "class PreviewBridge");
let all = [];
let allPanes = [];
let active;
let values;
let calls;
const Bridge = vm.runInNewContext(`${source}\nPreviewBridge`, {
  View: class {},
  checking: () => false,
  terminals: () => all,
  panes: () => allPanes,
  spaces: () => active ? [active] : [],
  shared: key => values[key],
  setShared: (key, value) => { values[key] = value; },
  run: (command, args) => calls.push([command, args]),
  div: () => ({ size() { return this; } }),
});
function setup(on = null, old = undefined) {
  const prefix = on ? `${on}/` : "";
  all = [{ address: `${prefix}t7`, state: "live", labels: { "dotfiles.preview": old } }];
  allPanes = [{ terminal: `${prefix}t7`, tab: `${prefix}tab1` }];
  active = { id: `${prefix}space1`, active: true, machine: on, tabs: [{ id: `${prefix}tab1` }] };
  values = {}; calls = [];
  const bridge = new Bridge();
  bridge.init();
  return bridge;
}
const label = (id, path = "/repo/README.md", extra = {}) => JSON.stringify({ v: 1, id, path, ...extra });
let bridge = setup();
all[0].labels["dotfiles.preview"] = label("local");
bridge.render();
let request = values["dotfiles.preview.requests"][active.id];
assert.equal(request.path, "/repo/README.md");
assert.equal(request.on, null);
assert.equal(request.id, "t7:local");
assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
  ["layout.select", { stack: "panel-body", child: "files" }],
  ["layout.show", { id: "panel" }],
]);
bridge.render();
assert.equal(calls.length, 2, "must not replay on subsequent renders");
all[0].labels["dotfiles.preview"] = label("again");
bridge.render();
assert.equal(calls.length, 4, "same file can be explicitly requested again");

bridge = setup("workstation", label("stale"));
bridge.render();
assert.equal(calls.length, 0, "initial snapshot must not replay saved labels");
all[0].labels["dotfiles.preview"] = label("remote", "/home/max/notes/plan.md", { on: "wrong-machine" });
bridge.render();
request = values["dotfiles.preview.requests"][active.id];
assert.equal(request.on, "workstation");
assert.equal(request.path, "/home/max/notes/plan.md");

bridge = setup("windows");
all[0].labels["dotfiles.preview"] = label("win", "C:\\source\\plan.md");
bridge.render();
assert.equal(values["dotfiles.preview.requests"][active.id].path, "C:\\source\\plan.md");

bridge = setup();
for (const invalid of ["bad json", label("relative", "notes.md"), label("nul", "/file\0.md"), JSON.stringify({ path: "/file.md" })]) {
  all[0].labels["dotfiles.preview"] = invalid;
  bridge.render();
}
assert.equal(calls.length, 0);
allPanes[0].tab = "different-space-tab";
all[0].labels["dotfiles.preview"] = label("inactive");
bridge.render();
assert.equal(calls.length, 0, "an inactive space must not steal focus");
allPanes[0].tab = "tab1";
bridge.render();
assert.equal(calls.length, 0, "switching later must not replay the inactive request");

bridge = setup();
all = [{ address: "new-terminal", state: "live", labels: { "dotfiles.preview": label("old") } }];
bridge.render();
assert.equal(calls.length, 0, "a newly connected terminal gets a baseline, not a replay");
console.log("Preview bridge: local/remote routing, Windows paths, replay protection, and input validation passed.");
