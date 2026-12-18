// The tasks file: the only copy of the data, so reads are strict and writes are
// locked, atomic and snapshotted once a day.
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

export const SCHEMA = 1;
const KEEP_SNAPSHOTS = 14;
/** A lock older than this was left by a run that died. */
const STALE_LOCK_MS = 30_000;
const WAIT_MS = 10_000;
const RM = { recursive: true, force: true, maxRetries: 5, retryDelay: 20 };

export function dataFile(env = process.env) {
  return env.MAXWELL_TASKS_FILE || join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "maxwell", "tasks.json");
}

/** Only a missing file is a fresh start: an unreadable one must never be overwritten. */
export async function read(file) {
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { schema: SCHEMA, nextId: 1, tasks: [] };
    throw new Error(`Cannot read ${file}: ${e.message}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`${file} is not valid JSON (${e.message}). Fix it or restore a copy from ${join(dirname(file), "backups")}.`);
  }
  if (data?.schema !== SCHEMA || !Number.isInteger(data.nextId) || !Array.isArray(data.tasks)) {
    throw new Error(`${file} is not a schema ${SCHEMA} tasks file. Update maxwell-tasks or restore a copy from ${join(dirname(file), "backups")}.`);
  }
  return data;
}

async function withLock(file, fn) {
  const lock = `${file}.lock`;
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch (e) {
      // Windows answers EPERM while another run is still removing the lock.
      if (e.code !== "EEXIST" && e.code !== "EPERM") throw e;
      const age = await stat(lock).then(s => Date.now() - s.mtimeMs, () => 0);
      if (age > STALE_LOCK_MS) {
        await rm(lock, RM);
      } else if (Date.now() > deadline) {
        throw new Error(`Another maxwell-tasks write is still running (${lock}).`);
      } else {
        await sleep(50);
      }
    }
  }
  try {
    return await fn();
  } finally {
    await rm(lock, RM);
  }
}

/** Windows refuses to replace a file while a reader has it open. */
async function replace(from, to) {
  for (let tries = 0; ; tries++) {
    try {
      return await rename(from, to);
    } catch (e) {
      if (tries >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) {
        await rm(from, { force: true });
        throw e;
      }
      await sleep(25);
    }
  }
}

const localDay = now => {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Before the first write of a day, keep yesterday's state. */
async function snapshot(file, now) {
  const dir = join(dirname(file), "backups");
  const stem = basename(file, ".json");
  const target = join(dir, `${stem}-${localDay(now)}.json`);
  if (await stat(target).then(() => true, () => false)) return;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await copyFile(file, target);
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw e;
  }
  const dated = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d{4}-\\d{2}-\\d{2}\\.json$`);
  const old = (await readdir(dir)).filter(name => dated.test(name)).sort().slice(0, -KEEP_SNAPSHOTS);
  await Promise.all(old.map(name => rm(join(dir, name), { force: true })));
}

/** Read, let `change` edit the data in place, write it back. Returns what `change` returns. */
export async function mutate(file, change, now = Date.now()) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  return withLock(file, async () => {
    const data = await read(file);
    const result = change(data);
    await snapshot(file, now);
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    await replace(tmp, file);
    return result;
  });
}
