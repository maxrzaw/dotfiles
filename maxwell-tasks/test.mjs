import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mutate, read } from "./store.mjs";
import { add, forRefs, link, list, makeRef, parseRef, setState, unlink, update } from "./tasks.mjs";

const CLI = fileURLToPath(new URL("./bin/maxwell-tasks.mjs", import.meta.url));
const NOW = Date.parse("2026-12-18T15:00:00Z");
const DAY_MS = 86_400_000;
const empty = () => ({ schema: 1, nextId: 1, tasks: [] });

async function tempFile(t) {
  const dir = await mkdtemp(join(tmpdir(), "maxwell-tasks-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "tasks.json");
}

function cli(file, ...args) {
  return new Promise(resolve => {
    execFile(process.execPath, [CLI, ...args], { env: { ...process.env, MAXWELL_TASKS_FILE: file } }, (error, stdout) => {
      const lines = stdout.trim().split("\n");
      assert.equal(lines.length, 1, "exactly one JSON object on stdout");
      resolve({ code: error?.code ?? 0, body: JSON.parse(lines[0]) });
    });
  });
}

test("refs split on the first colon and keep the rest as the id", () => {
  assert.deepEqual(parseRef("prs:1234"), { source: "prs", id: "1234" });
  assert.deepEqual(parseRef("messages:C08ABC123:1765912345.001200"), { source: "messages", id: "C08ABC123:1765912345.001200" });
  assert.deepEqual(parseRef("prs:owner/repo#12"), { source: "prs", id: "owner/repo#12" });
  assert.deepEqual(parseRef("url:https://example.com/a"), { source: "url", id: "https://example.com/a", url: "https://example.com/a" });
  for (const bad of ["prs", ":1", "prs:", "PRs:1", "", undefined]) assert.throws(() => parseRef(bad));
  assert.deepEqual(makeRef({ source: "work", id: "9", url: "https://example.com/9", title: " Card ", extra: 1 }),
    { source: "work", id: "9", url: "https://example.com/9", title: "Card" });
});

test("add numbers tasks, trims the title and never reuses an id", () => {
  const data = empty();
  const { task } = add(data, { title: "  Write\nthe plan ", via: "cli" }, NOW);
  assert.deepEqual(task, {
    id: "1", title: "Write the plan", notes: null, state: "open",
    createdAt: "2026-12-18T15:00:00.000Z", updatedAt: "2026-12-18T15:00:00.000Z", closedAt: null,
    due: null, snoozedUntil: null, via: "cli", links: [],
  });
  data.tasks.length = 0;
  assert.equal(add(data, { title: "Next" }, NOW).task.id, "2");
  assert.throws(() => add(data, {}, NOW), /--title/);
  assert.throws(() => add(data, { title: " " }, NOW));
  assert.throws(() => add(data, { title: "x", due: "tomorrow" }, NOW), /YYYY-MM-DD/);
  assert.equal(data.tasks.length, 1, "a rejected add stores nothing");
});

test("--once returns the task already linking the item, even a closed one", () => {
  const data = empty();
  const ref = parseRef("prs:1234");
  const first = add(data, { title: "Review", links: [ref], once: true }, NOW);
  assert.equal(first.existing, undefined);
  setState(data, "1", "done", NOW);
  const again = add(data, { title: "Review again", links: [ref], once: true }, NOW);
  assert.equal(again.existing, true);
  assert.equal(again.task.id, "1");
  assert.equal(data.tasks.length, 1);
  assert.equal(add(data, { title: "Other", links: [parseRef("prs:1235")], once: true }, NOW).task.id, "2");
  assert.throws(() => add(data, { title: "No link", once: true }, NOW), /--link/);
});

test("update changes and clears fields; unknown tasks are an error", () => {
  const data = empty();
  add(data, { title: "A", notes: "n", due: "2026-12-22" }, NOW);
  const { task } = update(data, "1", { title: "B", notes: null, due: null, snooze: "2026-12-20T09:00:00Z" }, NOW + 1000);
  assert.equal(task.title, "B");
  assert.equal(task.notes, null);
  assert.equal(task.due, null);
  assert.equal(task.snoozedUntil, "2026-12-20T09:00:00.000Z");
  assert.equal(task.updatedAt, "2026-12-18T15:00:01.000Z");
  assert.throws(() => update(data, "7", { title: "x" }, NOW), /No task 7/);
});

test("closing sets closedAt and ends a snooze; reopening clears it", () => {
  const data = empty();
  add(data, { title: "A", snooze: "2026-12-25" }, NOW);
  assert.equal(setState(data, "1", "dropped", NOW).task.state, "dropped");
  assert.equal(data.tasks[0].closedAt, "2026-12-18T15:00:00.000Z");
  assert.equal(data.tasks[0].snoozedUntil, null);
  assert.equal(setState(data, "1", "open", NOW).task.closedAt, null);
});

test("links are matched by source and id, and relinking refreshes the title", () => {
  const data = empty();
  add(data, { title: "A" }, NOW);
  link(data, "1", makeRef({ source: "prs", id: "1", title: "Old" }), NOW);
  link(data, "1", makeRef({ source: "prs", id: "1", title: "New", url: "https://example.com/1" }), NOW + 5000);
  assert.deepEqual(data.tasks[0].links, [
    { source: "prs", id: "1", title: "New", url: "https://example.com/1", linkedAt: "2026-12-18T15:00:00.000Z" },
  ]);
  assert.deepEqual(forRefs(data, [parseRef("prs:1")]).map(t => t.id), ["1"]);
  assert.deepEqual(forRefs(data, [parseRef("work:1"), parseRef("prs:1")]).map(t => t.id), ["1"]);
  assert.deepEqual(forRefs(data, [parseRef("work:1")]), []);
  assert.throws(() => unlink(data, "1", parseRef("work:1"), NOW), /no link work:1/);
  unlink(data, "1", parseRef("prs:1"), NOW);
  assert.deepEqual(data.tasks[0].links, []);
});

test("list sorts open tasks by due date then age, and hides old closed ones", () => {
  const data = empty();
  add(data, { title: "old, no date" }, NOW - 3 * DAY_MS);
  add(data, { title: "due later", due: "2026-12-30" }, NOW - 2 * DAY_MS);
  add(data, { title: "due soon", due: "2026-12-19" }, NOW - DAY_MS);
  add(data, { title: "snoozed", snooze: "2026-12-19T00:00:00Z" }, NOW);
  add(data, { title: "woken", snooze: "2026-12-18T14:00:00Z" }, NOW);
  add(data, { title: "done" }, NOW);
  add(data, { title: "dropped" }, NOW);
  add(data, { title: "long done" }, NOW);
  setState(data, "6", "done", NOW - DAY_MS);
  setState(data, "7", "dropped", NOW);
  setState(data, "8", "done", NOW - 15 * DAY_MS);
  const { sections } = list(data, NOW);
  assert.deepEqual(sections.map(s => s.id), ["open", "snoozed", "closed"]);
  assert.deepEqual(sections.map(s => s.tasks.map(t => t.title)), [
    ["due soon", "due later", "old, no date", "woken"],
    ["snoozed"],
    ["dropped", "done"],
  ]);
});

test("the store writes atomically, snapshots once a day and keeps 14", async t => {
  const file = await tempFile(t);
  assert.deepEqual(await read(file), empty());
  for (let day = 0; day < 17; day++) {
    await mutate(file, data => add(data, { title: `t${day}` }, NOW), NOW + day * DAY_MS);
    await mutate(file, data => add(data, { title: `t${day}b` }, NOW), NOW + day * DAY_MS);
  }
  assert.equal((await read(file)).tasks.length, 34);
  const dir = join(file, "..", "backups");
  const snapshots = (await readdir(dir)).sort();
  assert.equal(snapshots.length, 14);
  // A day's snapshot is the file as it stood before that day's first write.
  assert.equal(JSON.parse(await readFile(join(dir, snapshots.at(-1)), "utf8")).tasks.length, 32);
  assert.deepEqual((await readdir(join(file, ".."))).sort(), ["backups", "tasks.json"]);
});

test("a damaged file is an error and is left untouched", async t => {
  const file = await tempFile(t);
  for (const bad of ["{ not json", JSON.stringify({ schema: 2, nextId: 1, tasks: [] }), "[]"]) {
    await writeFile(file, bad);
    await assert.rejects(read(file), /tasks\.json/);
    await assert.rejects(mutate(file, data => add(data, { title: "x" }, NOW), NOW));
    assert.equal(await readFile(file, "utf8"), bad);
  }
});

test("writers that arrive together all land", async t => {
  const file = await tempFile(t);
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => cli(file, "add", "--title", `task ${i}`)));
  assert.deepEqual(results.filter(r => r.code !== 0).map(r => r.body.error), []);
  const { tasks } = await read(file);
  assert.equal(tasks.length, 12);
  assert.equal(new Set(tasks.map(task => task.id)).size, 12);
});

test("the CLI follows the contract's envelope", async t => {
  const file = await tempFile(t);
  const info = await cli(file, "info");
  assert.deepEqual(info.body, {
    version: 1,
    commands: ["info", "list", "task", "for", "add", "update", "done", "drop", "reopen", "link", "unlink"],
  });

  const added = await cli(file, "add", "--title", "Review retry fix", "--due", "2026-12-22", "--via", "panel:prs",
    "--link-json", JSON.stringify({ source: "prs", id: "1234", url: "https://example.com/pr/1234", title: "Fix retry" }));
  assert.equal(added.code, 0);
  assert.equal(added.body.ok, true);
  assert.equal(added.body.task.id, "1");

  const once = await cli(file, "add", "--title", "Duplicate", "--link", "prs:1234", "--once");
  assert.equal(once.body.existing, true);
  assert.equal(once.body.task.id, "1");

  assert.equal((await cli(file, "link", "1", "url:https://example.com/doc")).body.task.links.length, 2);
  assert.equal((await cli(file, "unlink", "1", "url:https://example.com/doc")).body.task.links.length, 1);
  assert.equal((await cli(file, "update", "1", "--no-due", "--notes", "Check the cap")).body.task.due, null);

  const found = await cli(file, "for", "prs:1234");
  assert.ok(!Number.isNaN(Date.parse(found.body.fetchedAt)));
  assert.deepEqual(found.body.tasks.map(task => task.id), ["1"]);
  assert.deepEqual((await cli(file, "for", "work:9", "prs:1234")).body.tasks.map(task => task.id), ["1"]);
  assert.equal((await cli(file, "for")).code, 1);

  assert.equal((await cli(file, "done", "1")).body.task.state, "done");
  const listed = await cli(file, "list");
  assert.deepEqual(listed.body.sections.map(s => [s.id, s.tasks.length]), [["open", 0], ["snoozed", 0], ["closed", 1]]);
  assert.equal((await cli(file, "reopen", "1")).body.task.state, "open");
  assert.equal((await cli(file, "task", "1")).body.task.title, "Review retry fix");
  assert.equal((await cli(file, "task", "99")).body.task, null);

  for (const bad of [["nope"], [], ["done", "99"], ["add"], ["add", "--title"], ["add", "--title", "x", "--color", "red"], ["update", "1"], ["list", "extra"]]) {
    const { code, body } = await cli(file, ...bad);
    assert.equal(code, 1, bad.join(" "));
    assert.deepEqual(Object.keys(body), ["version", "error"]);
  }
});
