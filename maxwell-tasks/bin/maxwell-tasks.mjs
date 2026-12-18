#!/usr/bin/env node
// maxwell-tasks <command> [args...]: prints one JSON response on stdout, per
// herdr-app/maxwell-contract.md. Any failure exits nonzero with { version, error }.
import { dataFile, mutate, read } from "../store.mjs";
import { add, forRefs, get, link, list, makeRef, parseRef, setState, unlink, update } from "../tasks.mjs";

const VERSION = 1;
const VALUE_FLAGS = ["title", "notes", "due", "snooze", "via", "link", "link-json"];
const CLEAR_FLAGS = { "no-notes": "notes", "no-due": "due", "no-snooze": "snooze" };

/** Splits arguments into positionals, task fields, links and `once`. */
function parse(args, allowed) {
  const out = { positional: [], fields: {}, links: [], once: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) {
      out.positional.push(arg);
      continue;
    }
    const flag = arg.slice(2);
    if (!allowed.includes(flag)) throw new Error(`Unknown option ${arg}.`);
    if (flag === "once") out.once = true;
    else if (flag in CLEAR_FLAGS) out.fields[CLEAR_FLAGS[flag]] = null;
    else {
      if (i + 1 >= args.length) throw new Error(`${arg} needs a value.`);
      const value = args[++i];
      if (flag === "link") out.links.push(parseRef(value));
      else if (flag === "link-json") out.links.push(makeRef(parseJson(value)));
      else out.fields[flag] = value;
    }
  }
  return out;
}

function parseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error("--link-json must be a JSON object with source and id.");
  }
}

function positionals(parsed, names, command) {
  if (parsed.positional.length !== names.length) throw new Error(`Usage: ${command} ${names.map(n => `<${n}>`).join(" ")}`.trim());
  return parsed.positional;
}

const file = dataFile();
const fetched = body => ({ version: VERSION, fetchedAt: new Date().toISOString(), ...body });
const wrote = result => ({ version: VERSION, ok: true, ...result });
const write = change => mutate(file, change).then(wrote);

const COMMANDS = {
  info: async args => {
    positionals(parse(args, []), [], "info");
    return { version: VERSION, commands: Object.keys(COMMANDS) };
  },
  list: async args => {
    positionals(parse(args, []), [], "list");
    return fetched(list(await read(file)));
  },
  task: async args => {
    const [id] = positionals(parse(args, []), ["id"], "task");
    return fetched({ task: get(await read(file), id) });
  },
  for: async args => {
    const refs = parse(args, []).positional.map(parseRef);
    if (!refs.length) throw new Error("Usage: for <ref>...");
    return fetched({ tasks: forRefs(await read(file), refs) });
  },
  add: async args => {
    const parsed = parse(args, [...VALUE_FLAGS, "once"]);
    positionals(parsed, [], "add --title <title>");
    const { via, ...fields } = parsed.fields;
    return write(data => add(data, { ...fields, via, links: parsed.links, once: parsed.once }));
  },
  update: async args => {
    const parsed = parse(args, ["title", "notes", "due", "snooze", ...Object.keys(CLEAR_FLAGS)]);
    const [id] = positionals(parsed, ["id"], "update");
    if (!Object.keys(parsed.fields).length) throw new Error("update needs something to change, such as --title or --due.");
    return write(data => update(data, id, parsed.fields));
  },
  done: async args => {
    const [id] = positionals(parse(args, []), ["id"], "done");
    return write(data => setState(data, id, "done"));
  },
  drop: async args => {
    const [id] = positionals(parse(args, []), ["id"], "drop");
    return write(data => setState(data, id, "dropped"));
  },
  reopen: async args => {
    const [id] = positionals(parse(args, []), ["id"], "reopen");
    return write(data => setState(data, id, "open"));
  },
  link: async args => {
    const parsed = parse(args, ["link-json"]);
    // The ref comes as a second positional, or as one --link-json carrying a title and URL.
    if (parsed.links.length === 1 && parsed.positional.length === 1) {
      return write(data => link(data, parsed.positional[0], parsed.links[0]));
    }
    if (parsed.links.length) throw new Error("Usage: link <id> <ref>, or link <id> --link-json <json>");
    const [id, ref] = positionals(parsed, ["id", "ref"], "link");
    return write(data => link(data, id, parseRef(ref)));
  },
  unlink: async args => {
    const [id, ref] = positionals(parse(args, []), ["id", "ref"], "unlink");
    return write(data => unlink(data, id, parseRef(ref)));
  },
};

const [command, ...args] = process.argv.slice(2);
try {
  const run = COMMANDS[command];
  if (!run) throw new Error(`Unknown command "${command ?? ""}". Known: ${Object.keys(COMMANDS).join(", ")}`);
  console.log(JSON.stringify(await run(args)));
} catch (e) {
  console.log(JSON.stringify({ version: VERSION, error: e.message }));
  process.exitCode = 1;
}
