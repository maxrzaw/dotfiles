// Exercise ignore detection with real Git, without automating the live window.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import vm from "node:vm";

const command = promisify(execFile);
const root = await mkdtemp(join(process.env.TMPDIR || "/private/var/folders/sb/fp6scl912d12vygb9wpv1x7m0000gn/T/opencode", "herdr-files-"));
const source = (await readFile(new URL("./mods/dotfiles-files/main.js", import.meta.url), "utf8"))
  .replace(/^import .*;\r?\n/gm, "")
  .replace("export async function markIgnored", "async function markIgnored")
  .replace("export default class Files", "class Files");
let calls = [];
let failure = null;
function element() {
  const state = { children: [] };
  let builder;
  builder = new Proxy(state, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === "child") return child => { target.children.push(child); return builder; };
      if (prop === "when") return (condition, fn) => condition ? fn(builder) : builder;
      if (prop === "text_color") return color => { target.color = color; return builder; };
      return () => builder;
    },
  });
  return builder;
}
const { markIgnored, Files } = vm.runInNewContext(`${source}\n({ markIgnored, Files })`, {
  View: class {},
  div: element, h_flex: element, svg: element,
  exec: async (cmd, args, options) => {
    calls.push({ cmd, args, ...options });
    if (failure === "throw") throw new Error("Git unavailable");
    if (failure) return { code: failure, stdout: "", stderr: "Unavailable" };
    try {
      const result = await command(cmd, args, { cwd: options.cwd });
      return { code: 0, ...result };
    } catch (error) {
      return { code: error.code, stdout: error.stdout || "", stderr: error.stderr || "" };
    }
  },
});

try {
  await command("git", ["init", "-q", root]);
  await writeFile(join(root, ".gitignore"), "*.log\n!important.log\ncache/\n");
  for (const name of ["normal.txt", "ignored.log", "important.log", "tracked.log", "-odd.log", "line\nbreak.log"]) {
    await writeFile(join(root, name), "");
  }
  await command("git", ["-C", root, "add", "-f", "tracked.log"]);
  await mkdir(join(root, "cache"));
  await writeFile(join(root, "cache", "child.txt"), "");

  const names = ["normal.txt", "ignored.log", "important.log", "tracked.log", "-odd.log", "line\nbreak.log", "cache"];
  const result = await markIgnored(names.map(name => ({ name, dir: name === "cache" })), root, null);
  assert.deepEqual(Array.from(result, entry => entry.ignored), [false, true, false, false, true, true, true]);
  const children = await markIgnored([{ name: "child.txt", dir: false }], join(root, "cache"), null);
  assert.equal(children[0].ignored, true);

  // Batching, explicit machine routing, and argv (never shell interpolation).
  calls = [];
  failure = 1;
  await markIgnored(Array.from({ length: 130 }, (_, i) => ({ name: `${i}.txt` })), root, "vps");
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => c.on === "vps" && c.args.length <= 68));
  for (const error of [128, "throw"]) {
    failure = error;
    const entries = [{ name: "normal.txt" }];
    assert.equal(await markIgnored(entries, root, null), entries);
  }

  const files = new Files();
  files.root = root;
  files.entries = new Map([["", result]]);
  files.folders = new Set();
  files.marks = {};
  const rows = files.rows("", 0, [], { dim: "dim", muted: "muted", foreground: "foreground" });
  for (const [i, row] of rows.entries()) {
    assert.equal(row.children[1].color, result[i].ignored ? "dim" : "muted");
    assert.equal(row.children[2].color, result[i].ignored ? "dim" : "foreground");
  }
  console.log("Git ignore detection, batching, fallback, and row colors passed.");
} finally {
  await rm(root, { recursive: true, force: true });
}
