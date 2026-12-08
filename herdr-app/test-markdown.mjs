// Preview state, refresh, and race tests; no input is sent to the live app.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("./mods/dotfiles-files/main.js", import.meta.url), "utf8")
  .replace(/^import .*;\r?\n/gm, "")
  .replace("export async function markIgnored", "async function markIgnored")
  .replace("export default class Files", "class Files");
let clock = 1000;
let visible = true;
let tree = { content: { mod: "dotfiles-files" } };
let content = "# Hello\n\n**Markdown**";
let reader = async () => content;
let reads = [];
let tasks = [];
let editors = [];
let markdown = [];
let sharedValues = {};
let activeSpaces = [];
function element() {
  const state = { kids: [] };
  let builder;
  builder = new Proxy(state, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === "child") return child => { target.kids.push(child); return builder; };
      if (prop === "children") return children => { target.kids.push(...children); return builder; };
      if (prop === "when") return (condition, fn) => condition ? fn(builder) : builder;
      if (["id", "on_click", "raw_html", "selectable"].includes(prop)) {
        return value => { target[prop === "id" ? "elementId" : prop] = value; return builder; };
      }
      return () => builder;
    },
  });
  return builder;
}
const { Files } = vm.runInNewContext(`${source}\n({ Files })`, {
  View: class {},
  Date: { now: () => clock },
  window: () => ({ visible }),
  layout: () => tree,
  checking: () => false,
  shared: name => sharedValues[name],
  setShared: (name, value) => { sharedValues[name] = value; },
  props: () => ({ preview_requests: true }),
  spaces: () => activeSpaces,
  panes: () => [],
  focused: () => null,
  theme: () => ({ accent: "#cba6f7", dim: "#6c7086" }),
  settings: () => ({ font_family: "Mono", font_size: 14 }),
  div: element, h_flex: element, v_flex: element, svg: element,
  Editor: { new: element },
  EditorState: { new(options) {
    const state = { ...options, released: false, release() { this.released = true; } };
    editors.push(state);
    return state;
  } },
  TextView: { markdown(id, text) {
    const view = element();
    markdown.push({ id, text, view });
    return view;
  } },
  exec: async () => ({ code: 128 }),
  readTextFile: (path, options) => { reads.push({ path, ...options }); return reader(path, options); },
});
const cx = {
  notify() {},
  spawn(fn) { tasks.push(Promise.resolve().then(() => fn(cx))); },
};
async function settle() {
  while (tasks.length) await Promise.all(tasks.splice(0));
}
function fresh(on = null) {
  reads = []; editors = []; markdown = []; tasks = [];
  reader = async () => content;
  visible = true;
  sharedValues = {};
  activeSpaces = [{ id: "s1", active: true, machine: on, folder: "/repo" }];
  tree = { content: { mod: "dotfiles-files" } };
  const files = new Files();
  files.pinnedSelections = new Map();
  files.saved = new Map();
  files.root = "/repo";
  files.on = on;
  files.context = {};
  files.current = context => context === files.context;
  files.refresh = files.refreshIfDue = () => {};
  return files;
}
function find(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.elementId === id) return node;
  return node.kids?.map(child => find(child, id)).find(Boolean);
}

const files = fresh();
files.show("docs/PLAN.MD", cx);
await settle();
assert.equal(files.sourceView, false);
assert.equal(files.preview.text, content);
assert.equal(editors.length, 0, "rendered mode shouldn't allocate a source editor");
let rendered = files.render(cx);
assert.equal(markdown.at(-1).text, content);
assert.equal(markdown.at(-1).view.raw_html, false);
assert.equal(markdown.at(-1).view.selectable, true);
find(rendered, "files-source").on_click({}, cx);
assert.equal(files.code.value, content);
assert.equal(files.code.language, "markdown");
find(rendered, "files-preview").on_click({}, cx);
assert.equal(files.sourceView, false);

const previousEditor = files.code;
content = "# Updated\n\n- saved by an agent";
files.preview.dirty = true;
files.refreshPreviewIfDue(cx);
await settle();
assert.equal(files.preview.text, content);
assert.equal(previousEditor.released, true);
assert.equal(files.code, null);
rendered = files.render(cx);
find(rendered, "files-source").on_click({}, cx);
assert.equal(files.code.value, content);
const unchanged = files.code;
files.preview.dirty = true;
files.refreshPreviewIfDue(cx);
await settle();
assert.equal(files.code, unchanged, "unchanged reads must preserve source scroll/selection state");

content = null;
files.preview.dirty = true;
files.refreshPreviewIfDue(cx);
await settle();
assert.match(files.fileError, /no longer available/);
assert.equal(files.preview.text, null);
content = "# Recreated";
clock += 5000;
files.refreshPreviewIfDue(cx);
await settle();
assert.equal(files.fileError, null);
assert.equal(files.preview.text, content);

// Remote reads use the original machine; hiding the panel/window pauses polling.
const remote = fresh("workstation");
remote.show("remote.md", cx);
await settle();
assert.deepEqual(reads[0], { path: "/repo/remote.md", on: "workstation" });
assert.equal(remote.preview.nextAt, clock + 3000);
clock += 3000;
remote.refreshPreviewIfDue(cx);
remote.refreshPreviewIfDue(cx);
await settle();
assert.equal(reads.length, 2, "coalesce overlapping refreshes");
visible = false;
clock += 5000;
remote.refreshPreviewIfDue(cx);
await settle();
assert.equal(reads.length, 2);
visible = true;
tree = { hidden: true, children: [{ content: { mod: "dotfiles-files" } }] };
remote.refreshPreviewIfDue(cx);
assert.equal(reads.length, 2);
tree = { type: "stack", active: "changes", children: [
  { id: "files", content: { mod: "dotfiles-files" } }, { id: "changes" },
] };
remote.refreshPreviewIfDue(cx);
assert.equal(reads.length, 2);
tree.active = "files";
remote.refreshPreviewIfDue(cx);
await settle();
assert.equal(reads.length, 3);

// An older file request must not overwrite a newer selection.
const raced = fresh();
let finish;
reader = path => path.endsWith("old.md") ? new Promise(resolve => { finish = resolve; }) : Promise.resolve("# New");
raced.show("old.md", cx);
await Promise.resolve();
raced.show("new.md", cx);
finish("# Old");
await settle();
assert.equal(raced.preview.text, "# New");
assert.equal(raced.file, "new.md");

// Source-only files, binary errors, length bounds, and returning to the tree.
const other = fresh();
content = "const n = 1;";
other.show("index.ts", cx);
await settle();
assert.equal(other.sourceView, true);
assert.equal(other.code.language, "js");
content = "binary\0data";
other.show("image.png", cx);
await settle();
assert.match(other.fileError, /Binary/);
content = "x".repeat(400001);
other.show("large.markdown", cx);
await settle();
assert.ok(other.preview.text.endsWith("… (file truncated)"));
assert.ok(other.preview.text.length < content.length + 30);
other.show(null);
assert.equal(other.preview, null);
assert.equal(other.code, null);

// A Neovim request is absolute and bound to its source machine, not the UI cwd.
const requested = fresh("workstation");
content = "# Remote request";
sharedValues["dotfiles.preview.requests"] = {
  s1: { id: "workstation/t7:request1", space: "s1", on: "workstation", path: "/home/max/other-project/plan.md" },
};
requested.consumePreviewRequest(cx);
await settle();
assert.deepEqual(reads[0], { path: "/home/max/other-project/plan.md", on: "workstation" });
assert.equal(Object.keys(sharedValues["dotfiles.preview.requests"]).length, 0);
assert.equal(requested.pinnedSelections.get("s1").path, requested.file);
// A different pane/cwd in the same space must not change the selected file.
activeSpaces[0].folder = "/some/other/cwd";
requested.watch = () => {};
requested.loadFolder = async () => {};
Files.prototype.refresh.call(requested, cx);
await settle();
assert.equal(requested.file, "/home/max/other-project/plan.md");
assert.deepEqual(reads.at(-1), { path: "/home/max/other-project/plan.md", on: "workstation" });
requested.show(null);
assert.equal(requested.pinnedSelections.has("s1"), false, "back-to-tree explicitly dismisses the selection");
console.log("Markdown preview, source toggle, live refresh, remote routing, visibility, and race tests passed.");
