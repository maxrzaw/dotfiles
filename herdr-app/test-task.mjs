// Test the dotfiles-task wizard without the app, a remote machine, or the person's window.
// A fake `exec` stands in for every machine and records each command it is asked.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("./mods/dotfiles-task/main.js", import.meta.url), "utf8")
  .replace(/^import .*;\r?\n/gm, "")
  .replace("export default class TaskSpace", "class TaskSpace");

const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (value) => JSON.stringify(value);

class FakeInput {
  static new(options) { const input = new FakeInput(); input.text = options.value ?? ""; input.handlers = {}; return input; }
  value() { return this.text; }
  // Like the real app: editing from code does not fire "change"; typing does.
  set_value(text) { this.text = text; }
  set_selected_range() {}
  focus() {}
  on(event, handler) { this.handlers[event] = handler; }
  type(text) { this.text = text; this.handlers.change?.({}, cx); }
}

const cx = {
  notify() {}, stop_propagation() {}, focus_handle: () => ({ focus() {} }),
  timer: { after: (ms, fn) => setTimeout(() => fn(cx), ms) },
  spawn: (fn) => fn(cx),
};

// `tree` maps a folder to its sub-folders. `tools` records what was run.
function makeWizard({ machineList, home, tree, appResults = [], focusedSpace }) {
  const ran = [];
  const exec = async (command, args = [], options = {}) => {
    ran.push({ command, args, on: options.on ?? null });
    if (command === "sh" && args[1]?.includes("$HOME")) return { code: 0, stdout: "/home/remote", stderr: "" };
    if (command === "sh" || command === "pwsh") {
      const dir = command === "sh" ? args[3] : args[3];
      return { code: 0, stdout: (tree[dir] ?? []).join("\n"), stderr: "" };
    }
    if (command === "herdr-app") {
      const next = appResults.shift() ?? { space: "sp1" };
      return { code: next.error ? 1 : 0, stdout: json(next), stderr: "" };
    }
    throw new Error(`unexpected command ${command}`);
  };
  const proxy = new Proxy({}, { get: () => () => proxy });
  const ctx = vm.createContext({
    exec, home: () => home, View: class {}, InputState: FakeInput, Input: proxy, div: () => proxy, v_flex: () => proxy, h_flex: () => proxy,
    machines: () => machineList, focused: () => (focusedSpace ? { space: focusedSpace.id } : null),
    spaces: () => (focusedSpace ? [focusedSpace] : []), props: () => ({ overlay: "o" }), closeOverlay() { ran.push("closed"); }, theme: () => ({}),
  });
  const Wizard = vm.runInContext(`${source}\nTaskSpace`, ctx);
  const wizard = new Wizard();
  wizard.init({}, cx);
  return { wizard, ran };
}

const listings = (ran) => ran.filter((r) => r.command === "sh" && !r.args[1].includes("$HOME") || r.command === "pwsh");
const REMOTE = { name: "remote1", layout: "ready" };
const HERE = { name: null, layout: "ready" };
const tree = {
  "/home/remote/": ["dotfiles", "dotfiles-old", ".config", "source"],
  "/home/remote/dotfiles/": ["nvim", "zsh", ".git"],
  "/home/remote/source/": ["Alpha", "alpha2"],
};

// --- the machine step: shown for several machines, skipped for one ---
{
  const one = makeWizard({ machineList: [HERE], home: "/home/me", tree });
  assert.equal(one.wizard.step, "name", "a lone machine is picked for you");
  assert.equal(one.wizard.machine, "");
  const two = makeWizard({ machineList: [HERE, REMOTE], home: "/home/me", tree });
  assert.equal(two.wizard.step, "machine");
  assert.equal(two.wizard.machine, undefined, "no default when there is a choice");
  two.wizard.onKey({ key: "down" }, cx);
  two.wizard.onKey({ key: "enter" }, cx);
  assert.equal(two.wizard.machine, "remote1");
  assert.equal(two.wizard.step, "name");
  two.wizard.onKey({ key: "escape" }, cx);
  assert.equal(two.wizard.step, "machine", "Esc goes back a step");
}

// --- folder suggestions on a remote machine ---
{
  const { wizard, ran } = makeWizard({ machineList: [HERE, REMOTE], home: "/home/me", tree });
  wizard.pick("remote1", cx);
  wizard.name.type("demo");
  wizard.next(cx);
  assert.equal(wizard.step, "folder");

  wizard.folder.type("~/");
  await wait();
  assert.equal(json(wizard.hints), json(["dotfiles", "dotfiles-old", "source"]), "dot-folders hidden by default");
  assert.equal(listings(ran).length, 1, "one listing for ~/");

  // Typing further under the same folder filters locally: no new commands.
  for (const text of ["~/d", "~/do", "~/dotfiles", "~/dotfiles-", "~/s"]) wizard.folder.type(text);
  await wait();
  assert.equal(listings(ran).length, 1, "narrowing a prefix does not list again");
  assert.equal(json(wizard.hints), json(["source"]));
  wizard.folder.type("~/dotfiles");
  assert.equal(json(wizard.hints), json(["dotfiles", "dotfiles-old"]), "no slash: names starting with it");
  wizard.folder.type("~/.");
  assert.equal(json(wizard.hints), json([".config"]), "a leading dot asks for dot-folders");

  // A slash lists the folder's contents; the ~ was resolved once, on the machine.
  wizard.folder.type("~/dotfiles/");
  await wait();
  assert.equal(json(wizard.hints), json(["nvim", "zsh"]));
  assert.equal(wizard.hintHead, "~/dotfiles/");
  assert.equal(ran.filter((r) => r.args?.[1]?.includes("$HOME")).length, 1, "home looked up once");
  assert.ok(ran.filter((r) => r.on === "remote1").length >= 2, "commands ran on the chosen machine");

  // Going back up reuses the cached listing.
  const before = listings(ran).length;
  wizard.folder.type("~/");
  assert.equal(listings(ran).length, before);
  assert.equal(wizard.hints.length, 3);

  // Choose with Down + Enter: fills the field and lists the next level, though
  // setting the field from code fires no change event.
  wizard.folder.type("~/s");
  wizard.onKey({ key: "down" }, cx);
  assert.equal(wizard.hintAt, 0);
  wizard.next(cx);
  assert.equal(wizard.folder.value(), "~/source/");
  await wait();
  assert.equal(json(wizard.hints), json(["Alpha", "alpha2"]), "case matters on a remote machine");
  assert.equal(wizard.hintAt, -1);

  // Bare words are relative to nothing we know.
  wizard.folder.type("projects");
  assert.equal(wizard.hints.length, 0);
}

// --- the local Windows machine, listed through PowerShell, ignoring case ---
{
  const winTree = { "C:\\Users\\me/": ["Dotfiles", "docs", ".git"], "C:\\Users\\me\\Dotfiles\\": ["herdr-app"] };
  const { wizard, ran } = makeWizard({ machineList: [HERE], home: "C:\\Users\\me", tree: winTree });
  wizard.name.type("w");
  wizard.next(cx);
  wizard.folder.type("~/do");
  await wait();
  assert.equal(json(wizard.hints), json(["Dotfiles", "docs"]), "case-insensitive, dot-folders hidden");
  assert.ok(ran.some((r) => r.command === "pwsh"));
  assert.equal(ran.find((r) => r.command === "pwsh").args.length, 4, "a single argument: nothing empty to be dropped");
  wizard.folder.type("C:\\Users\\me\\Dotfiles\\");
  await wait();
  assert.equal(json(wizard.hints), json(["herdr-app"]));
  wizard.folder.type("~/DO");
  assert.equal(json(wizard.hints), json(["Dotfiles", "docs"]));
}

// --- creating the space ---
{
  const { wizard, ran } = makeWizard({ machineList: [REMOTE], home: "/home/me", tree, appResults: [{ space: "sp9" }, {}, {}, {}] });
  wizard.name.type("demo");
  wizard.next(cx);
  wizard.folder.type("~/dotfiles");
  wizard.next(cx);
  await wait();
  const calls = ran.filter((r) => r.command === "herdr-app").map((r) => r.args);
  assert.equal(calls.length, 4);
  assert.equal(json(calls[0].slice(0, 7)), json(["do", "space.new", "--name", "demo", "--machine", "remote1", "--folder"]));
  assert.equal(calls[0][7], "/home/remote/dotfiles", "~ is expanded before it reaches the app");
  assert.equal(json(calls.slice(1).map((c) => c[c.indexOf("--name") + 1])), json(["editor", "lazygit", "shell"]));
  assert.ok(calls.slice(1).every((c) => c.includes("sp9")));
  assert.equal(ran.at(-1), "closed");
}

// --- a failure part-way removes the half-built space ---
{
  const { wizard, ran } = makeWizard({
    machineList: [REMOTE], home: "/home/me", tree,
    appResults: [{ space: "sp7" }, {}, { error: "no such program" }, {}],
  });
  wizard.name.type("demo");
  wizard.next(cx);
  wizard.next(cx);
  await wait();
  const calls = ran.filter((r) => r.command === "herdr-app").map((r) => r.args);
  const close = calls.find((c) => c.includes("space.close"));
  assert.ok(close, "the orphan space is closed");
  assert.ok(close.includes("sp7") && close.includes("--confirmed"));
  assert.equal(wizard.busy, false, "the person can try again");
  assert.match(wizard.error, /no such program/);
  assert.ok(!ran.includes("closed"), "the dialog stays open to show the error");
}

console.log("dotfiles-task: all checks passed");
