// The built-in sample source ("command": "sample" in sources.json): fictional
// tasks in the contract's shape, kept in memory so the panel's buttons work
// until the app restarts. Dates are relative to now so due chips stay
// meaningful.

const DAY = 86400000;
const iso = ms => new Date(ms).toISOString();
const day = offset => {
  const d = new Date(Date.now() + offset * DAY);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

let tasks = null;
let nextId = 1;

function make(fields, createdDaysAgo = 1) {
  const at = iso(Date.now() - createdDaysAgo * DAY);
  return {
    id: String(nextId++), notes: null, state: "open", createdAt: at, updatedAt: at, closedAt: null,
    due: null, snoozedUntil: null, via: "sample", links: [], ...fields,
  };
}

function seed() {
  const closed = make({ title: "Book the team offsite room", state: "done" }, 6);
  closed.closedAt = iso(Date.now() - 2 * DAY);
  return [
    make({ title: "Review the webhook retry change", due: day(-2), via: "panel:prs",
      links: [{ source: "prs", id: "4087", title: "Retry failed invoice webhooks with backoff", url: "https://code.example.com/Billing.Service/pull/4087" }] }, 4),
    make({ title: "Answer Jordan about coupon rules", due: day(0), notes: "They need the rule for stacked coupons.",
      links: [
        { source: "messages", id: "C0SAMPLE:1700000000.000100", title: "Jordan: which coupon wins when two apply?", url: "https://chat.example.com/archives/C0SAMPLE/p1700000000000100" },
        { source: "work", id: "5111", title: "Cart total is wrong after removing a coupon", url: "https://work.example.com/items/5111" },
      ] }, 1),
    make({ title: "Write the on-call handover notes", due: day(5) }, 3),
    make({ title: "Read the search index comparison",
      links: [{ source: "url", id: "https://docs.example.com/search-index", url: "https://docs.example.com/search-index" }] }, 9),
    make({ title: "Renew the conference ticket", snoozedUntil: iso(Date.now() + 6 * DAY) }, 12),
    closed,
  ];
}

function list() {
  const now = Date.now();
  const open = tasks.filter(t => t.state === "open" && !(t.snoozedUntil && Date.parse(t.snoozedUntil) > now))
    .sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.createdAt.localeCompare(b.createdAt));
  return {
    version: 1, fetchedAt: iso(now),
    sections: [
      { id: "open", title: "Open", empty: "Nothing to do.", tasks: open },
      { id: "snoozed", title: "Snoozed", tasks: tasks.filter(t => t.state === "open" && !open.includes(t)) },
      { id: "closed", title: "Recently closed", done: true, tasks: tasks.filter(t => t.state !== "open") },
    ],
  };
}

/** Flag values from an argument list: `--due x` gives due, `--no-due` gives null. */
function flags(args) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--once") out.once = true;
    else if (args[i].startsWith("--no-")) out[args[i].slice(5)] = null;
    else if (args[i].startsWith("--")) out[args[i].slice(2)] = args[++i];
  }
  return out;
}

function apply(task, f) {
  if (f.title !== undefined) task.title = f.title;
  if (f.notes !== undefined) task.notes = f.notes;
  if (f.due !== undefined) task.due = f.due;
  if (f.snooze !== undefined) task.snoozedUntil = f.snooze === null ? null : new Date(f.snooze.length === 10 ? `${f.snooze}T00:00:00` : f.snooze).toISOString();
  task.updatedAt = iso(Date.now());
}

/** What the sample's other sources would suggest: items that could become tasks. */
export function sampleSuggestions(source) {
  const at = iso(Date.now() - DAY / 6);
  const all = {
    prs: {
      kinds: [{ id: "review", title: "Waiting on my review" }, { id: "comments", title: "Comments to resolve on my PRs" }],
      suggestions: [
        { ref: { source: "prs", id: "4087", title: "Retry failed invoice webhooks with backoff", url: "https://code.example.com/Billing.Service/pull/4087" },
          kind: "review", title: "Review: Retry failed invoice webhooks with backoff", reason: "Waiting on your review", at },
        { ref: { source: "prs", id: "4102", title: "Add a search index for product SKUs", url: "https://code.example.com/Catalog.Service/pull/4102" },
          kind: "review", title: "Review: Add a search index for product SKUs", reason: "Waiting on your review", at },
        { ref: { source: "prs", id: "4095", title: "Show order history on the account page", url: "https://code.example.com/Account.Web/pull/4095" },
          kind: "comments", title: "Resolve comments: Show order history on the account page", reason: "2 comments to resolve", at },
      ],
    },
    work: {
      kinds: [{ id: "attention", title: "Cards that need me" }],
      suggestions: [
        { ref: { source: "work", id: "5140", title: "Coupon codes ignore the expiry date", url: "https://work.example.com/items/5140" },
          kind: "attention", title: "Coupon codes ignore the expiry date", reason: "Ready for you to test" },
      ],
    },
  };
  return { version: 1, fetchedAt: iso(Date.now()), kinds: [], suggestions: [], ...all[source] };
}

export function sample(args) {
  tasks ??= seed();
  const [command, ...rest] = args;
  if (command === "info") return { version: 1, commands: ["info", "list", "add", "update", "done", "drop", "reopen"] };
  if (command === "list") return list();
  if (command === "for") {
    return { version: 1, fetchedAt: iso(Date.now()), tasks: tasks.filter(t => t.links.some(l => rest.includes(`${l.source}:${l.id}`))) };
  }
  if (command === "add") {
    const f = flags(rest);
    const link = f["link-json"] ? JSON.parse(f["link-json"]) : null;
    const existing = f.once && link ? tasks.find(t => t.links.some(l => l.source === link.source && l.id === link.id)) : null;
    if (existing) return { version: 1, ok: true, task: existing, existing: true };
    const task = make({ via: f.via ?? "sample", links: link ? [link] : [] }, 0);
    apply(task, f);
    tasks.push(task);
    return { version: 1, ok: true, task };
  }
  const task = tasks.find(t => t.id === rest[0]);
  if (!task) throw new Error(`No task ${rest[0]}.`);
  if (command === "update") apply(task, flags(rest.slice(1)));
  else if (command === "done" || command === "drop" || command === "reopen") {
    task.state = command === "done" ? "done" : command === "drop" ? "dropped" : "open";
    task.closedAt = task.state === "open" ? null : iso(Date.now());
    if (task.state !== "open") task.snoozedUntil = null;
  } else throw new Error(`The sample source has no "${command}" command.`);
  return { version: 1, ok: true, task };
}
