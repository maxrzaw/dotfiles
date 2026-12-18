// Tasks and their links, as plain functions over the stored data. A link is an
// opaque ref to an item in some Maxwell source; nothing here calls a source.

const RECENT_DAYS = 14;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const iso = now => new Date(now).toISOString();

const text = (value, what) => {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${what} must not be empty.`);
  return value.trim();
};

function day(value, what) {
  if (!DAY.test(value) || Number.isNaN(Date.parse(value))) throw new Error(`${what} must be a date, YYYY-MM-DD.`);
  return value;
}

/** A date means the start of that day here; anything else must be a full time. */
function time(value, what) {
  const at = DAY.test(value) ? new Date(`${value}T00:00:00`) : new Date(value);
  if (Number.isNaN(at.getTime())) throw new Error(`${what} must be a date (YYYY-MM-DD) or an ISO 8601 time.`);
  return at.toISOString();
}

/** `source:id`, split on the first colon so ids may contain colons. */
export function parseRef(value) {
  const at = typeof value === "string" ? value.indexOf(":") : -1;
  if (at < 1) throw new Error(`A link is written source:id, such as prs:1234. Got "${value}".`);
  return makeRef({ source: value.slice(0, at), id: value.slice(at + 1) });
}

export function makeRef(ref) {
  if (!ref || typeof ref !== "object") throw new Error("A link must be an object with source and id.");
  const source = text(ref.source, "A link's source");
  if (!/^[a-z][a-z0-9-]*$/.test(source)) throw new Error(`A link's source is a source name such as prs. Got "${source}".`);
  const id = text(ref.id, "A link's id");
  const out = { source, id };
  const url = ref.url ?? (source === "url" ? id : null);
  if (url != null) out.url = text(url, "A link's url");
  if (ref.title != null) out.title = text(ref.title, "A link's title");
  return out;
}

const sameRef = (a, b) => a.source === b.source && a.id === b.id;

function find(data, id) {
  const task = data.tasks.find(t => t.id === id);
  if (!task) throw new Error(`No task ${id}.`);
  return task;
}

function attach(task, ref, now) {
  const at = task.links.findIndex(l => sameRef(l, ref));
  if (at < 0) task.links.push({ ...ref, linkedAt: iso(now) });
  // Linking again refreshes the title and URL shown for it.
  else task.links[at] = { ...task.links[at], ...ref };
}

/** Fields shared by add and update; `null` clears one. */
function apply(task, fields) {
  if (fields.title !== undefined) task.title = text(fields.title, "A title").replace(/\s+/g, " ");
  if (fields.notes !== undefined) task.notes = fields.notes === null ? null : text(fields.notes, "Notes");
  if (fields.due !== undefined) task.due = fields.due === null ? null : day(fields.due, "--due");
  if (fields.snooze !== undefined) task.snoozedUntil = fields.snooze === null ? null : time(fields.snooze, "--snooze");
}

/** With `once`, a task that already links one of `links` is returned instead, whatever its state. */
export function add(data, { links = [], once = false, via, ...fields }, now = Date.now()) {
  if (once) {
    if (!links.length) throw new Error("--once needs a --link to look for.");
    const existing = data.tasks.find(t => t.links.some(l => links.some(ref => sameRef(l, ref))));
    if (existing) return { task: existing, existing: true };
  }
  if (fields.title === undefined) throw new Error("add needs --title.");
  const task = {
    id: String(data.nextId), title: "", notes: null, state: "open",
    createdAt: iso(now), updatedAt: iso(now), closedAt: null,
    due: null, snoozedUntil: null, via: via == null ? null : text(via, "--via"), links: [],
  };
  apply(task, fields);
  for (const ref of links) attach(task, ref, now);
  data.nextId += 1;
  data.tasks.push(task);
  return { task };
}

export function update(data, id, fields, now = Date.now()) {
  const task = find(data, id);
  apply(task, fields);
  task.updatedAt = iso(now);
  return { task };
}

export function setState(data, id, state, now = Date.now()) {
  const task = find(data, id);
  task.state = state;
  task.closedAt = state === "open" ? null : iso(now);
  if (state !== "open") task.snoozedUntil = null;
  task.updatedAt = iso(now);
  return { task };
}

export function link(data, id, ref, now = Date.now()) {
  const task = find(data, id);
  attach(task, ref, now);
  task.updatedAt = iso(now);
  return { task };
}

export function unlink(data, id, ref, now = Date.now()) {
  const task = find(data, id);
  const kept = task.links.filter(l => !sameRef(l, ref));
  if (kept.length === task.links.length) throw new Error(`Task ${id} has no link ${ref.source}:${ref.id}.`);
  task.links = kept;
  task.updatedAt = iso(now);
  return { task };
}

export const get = (data, id) => data.tasks.find(t => t.id === id) ?? null;

/** Every task linking any of the items, open or closed. */
export const forRefs = (data, refs) => data.tasks.filter(t => t.links.some(l => refs.some(ref => sameRef(l, ref))));

export function list(data, now = Date.now()) {
  const open = [], snoozed = [], closed = [];
  for (const task of data.tasks) {
    if (task.state !== "open") {
      if (Date.parse(task.closedAt) >= now - RECENT_DAYS * 86_400_000) closed.push(task);
    } else if (task.snoozedUntil && Date.parse(task.snoozedUntil) > now) {
      snoozed.push(task);
    } else {
      open.push(task);
    }
  }
  // Due tasks first, soonest first; the rest oldest first.
  open.sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.createdAt.localeCompare(b.createdAt));
  snoozed.sort((a, b) => a.snoozedUntil.localeCompare(b.snoozedUntil));
  closed.sort((a, b) => b.closedAt.localeCompare(a.closedAt));
  return {
    sections: [
      { id: "open", title: "Open", empty: "Nothing to do.", tasks: open },
      { id: "snoozed", title: "Snoozed", tasks: snoozed },
      { id: "closed", title: "Recently closed", done: true, tasks: closed },
    ],
  };
}
