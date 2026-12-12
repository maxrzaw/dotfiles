// Finding and calling a Maxwell source, per herdr-app/maxwell-contract.md.
// Shared by the Maxwell panels: each mod keeps an identical copy, because a mod
// can't import another's files (test-maxwell-panels.mjs checks they match).
// Every failure becomes a SourceError whose `kind` tells the panel what to show:
//   notSetUp  no sources.json, or no entry for this source
//   invalid   sources.json or the response is malformed
//   notFound  the command could not run
//   version   the source speaks a contract version this panel doesn't know
//   failed    the source ran and reported an error
//   busy      Herdr has too many calls running; try again shortly
import { exec, home, readTextFile } from "herdr";

export const CONTRACT_VERSION = 1;
const TIMEOUT_MS = 60000;
// Herdr's own refusal when too many execs are already running.
const BUSY = /execs are running already/i;
// What a missing program or script looks like on stderr when it runs through a shell or node.
const MISSING = /command not found|not recognized|No such file|Cannot find module|ENOENT/i;

export const sourcesPath = () => `${home()}/.config/maxwell/sources.json`;

export class SourceError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

/** The entry for `name` in sources.json: { command: string[] | "sample", on: string | null }. */
export async function readEntry(name) {
  const path = sourcesPath();
  const text = await readTextFile(path).catch(() => null);
  if (text === null) throw new SourceError("notSetUp", `No ${path}`);
  let all;
  try { all = JSON.parse(text); }
  catch (e) { throw new SourceError("invalid", `${path} is not valid JSON: ${e.message}`); }
  const entry = all?.[name];
  if (entry === undefined) throw new SourceError("notSetUp", `${path} has no "${name}" entry`);
  const { command, on = null } = entry ?? {};
  const isArgv = Array.isArray(command) && command.length > 0 && command.every(a => typeof a === "string" && a);
  if (command !== "sample" && !isArgv) {
    throw new SourceError("invalid", `"${name}".command in ${path} must be "sample" or an array of strings`);
  }
  if (on !== null && typeof on !== "string") throw new SourceError("invalid", `"${name}".on in ${path} must be a machine name`);
  return { command, on };
}

const where = on => (on ? ` on ${on}` : "");
const firstLine = text => text.trim().split("\n").find(Boolean)?.trim() ?? "";

/** Runs one command against the entry and returns the parsed response.
 *  `sample` answers for "command": "sample": the panel's built-in data. */
export async function call(entry, args, sample) {
  if (entry.command === "sample") {
    if (!sample) throw new SourceError("invalid", "This panel has no sample data");
    return sample(args);
  }
  const [program, ...rest] = entry.command;
  let result;
  try {
    result = await exec(program, [...rest, ...args], { on: entry.on, timeout: TIMEOUT_MS });
  } catch (e) {
    const message = String(e?.message ?? e);
    if (BUSY.test(message)) throw new SourceError("busy", message);
    throw new SourceError("notFound", `Can't run ${program}${where(entry.on)}: ${message}`);
  }
  const { code, stdout, stderr } = result;
  let body;
  try { body = JSON.parse(stdout); }
  catch {
    if (code === 126 || code === 127 || MISSING.test(stderr)) {
      throw new SourceError("notFound", `Can't run ${entry.command.join(" ")}${where(entry.on)}: ${firstLine(stderr) || `exit ${code}`}`);
    }
    throw new SourceError(code ? "failed" : "invalid",
      code ? `Source failed (exit ${code}): ${firstLine(stderr) || "no output"}` : "Source printed something other than JSON");
  }
  if (body?.version !== CONTRACT_VERSION) {
    throw new SourceError("version", `Source speaks contract version ${body?.version ?? "(none)"}; this panel knows ${CONTRACT_VERSION}`);
  }
  if (code !== 0) throw new SourceError("failed", typeof body.error === "string" ? body.error : `Source failed (exit ${code})`);
  return body;
}
