// To-do panel: the task list from the Maxwell source named "tasks" in
// ~/.config/maxwell/sources.json (see herdr-app/maxwell-contract.md). The
// source decides the sections and their order; the panel draws them and sends
// the person's changes back.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { checking, home, layout, readTextFile, settings, theme, window, writeTextFile } from "herdr";
import { SourceError, call, readEntry, sourcesPath } from "./source.js";
import { sample, sampleSuggestions } from "./sample.js";

const ICON = "mods/dotfiles-todo/";
const CHROME = "mods/workspace-chrome/";
const PANEL = "todo";
const SOURCE = "tasks";
const VIA = "panel:todo";

// Polling while the panel is showing: another client may have added a task.
const TICK_MS = 5000;
const POLL_MS = 60000;
// Suggestions come from other sources, often on another machine: ask less often.
const SUGGEST_MS = 300000;
const SUGGEST_RETRY_MS = 60000;
// Herdr refused to start the call because too many are running: try again soon.
const BUSY_RETRY_MS = 10000;

const ask = (entry, args) => call(entry, args, sample);

export const rulesPath = () => `${home()}/.config/maxwell/todo.json`;
// With sample tasks and no rules of its own, the panel shows the sample's suggestions.
const SAMPLE_RULES = { prs: {}, work: {} };

/** The rules file: which sources to ask, and what to do with each kind. Null when there is none. */
async function readRules() {
  const path = rulesPath();
  const text = await readTextFile(path).catch(() => null);
  if (text === null) return null;
  let rules;
  try { rules = JSON.parse(text); }
  catch (e) { throw new SourceError("invalid", `${path} is not valid JSON: ${e.message}`); }
  if (!rules || typeof rules !== "object" || Array.isArray(rules)) throw new SourceError("invalid", `${path} must be an object of sources`);
  return rules;
}

/** What to do with a kind of suggestion: "auto", "suggest" or "off". */
export function ruleFor(rules, source, kind) {
  const value = rules?.[source]?.[kind] ?? rules?.[source]?.["*"];
  return value === "auto" || value === "off" ? value : "suggest";
}

export const refKey = ref => `${ref.source}:${ref.id}`;

/** True when a suggestions response has the fields the panel reads. */
export function isSuggestions(body) {
  return Array.isArray(body?.suggestions) && body.suggestions.every(s => typeof s?.ref?.source === "string"
    && typeof s.ref.id === "string" && typeof s.kind === "string" && typeof s.title === "string");
}

/** One entry per item: its first kind that isn't off, kept automatically if any of its kinds is. */
export function plan(rules, source, suggestions) {
  const byItem = new Map();
  for (const s of suggestions) {
    const rule = ruleFor(rules, source, s.kind);
    if (rule === "off") continue;
    const seen = byItem.get(refKey(s.ref));
    if (!seen) byItem.set(refKey(s.ref), { ...s, rule });
    else if (rule === "auto") seen.rule = "auto";
  }
  return [...byItem.values()];
}

// Every suggestion kept or set aside is noted here, one JSON object per line, to
// tune what the sources suggest. A file per month keeps each under the 1 MiB a
// mod can read; a month that outgrows it continues in a second and third part.
const LOG_PARTS = ["", ".2", ".3"];
export const logPath = (month, part = "") => `${home()}/.local/share/maxwell/decisions-${month}${part}.jsonl`;
// Reasons offered for setting a suggestion aside, beside typing one.
const WHY = ["Already handled", "No reply needed", "Not for me", "Not now"];

/** What is noted about one decision: "saved", "auto" or "dismissed", with `why` when given. */
export function decision(action, s, now, why) {
  return {
    at: new Date(now).toISOString(), action, ...(why ? { why } : {}),
    source: s.ref.source, kind: s.kind, rule: s.rule,
    ref: s.ref, title: s.title, ...(s.reason ? { reason: s.reason } : {}), ...(s.at ? { suggestedAt: s.at } : {}),
  };
}

/** Adds a line to this month's log. The write is refused if the file changed meanwhile, so it is read again. */
async function note(entry) {
  const line = `${JSON.stringify(entry)}\n`;
  let last;
  for (const part of LOG_PARTS) {
    const path = logPath(localDay(Date.parse(entry.at)).slice(0, 7), part);
    for (let tries = 0; tries < 3; tries++) {
      try {
        const text = await readTextFile(path);
        await writeTextFile(path, (text ?? "") + line, text ?? null);
        return;
      } catch (e) {
        last = e;
      }
    }
  }
  throw new Error(`Couldn't write ${logPath(entry.at.slice(0, 7))}: ${last?.message ?? last}`);
}

/** The `add` that keeps a suggestion as a task; `how` is "auto" or "suggested". */
export function keepArgs(s, how) {
  const { source, id, url, title } = s.ref;
  const ref = { source, id, ...(url ? { url } : {}), ...(title ? { title } : {}) };
  return ["add", "--title", s.title, "--link-json", JSON.stringify(ref), "--via", `${how}:${source}/${s.kind}`, "--once"];
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// Showing means the side panel is open on this block. In a layout without
// that panel the block is always on screen.
function panelShown(root) {
  const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
  if (!panel || !body) return true;
  return !panel.hidden && body.active === PANEL;
}

/** True when a list response has the fields the panel reads. */
export function isTaskList(body) {
  return typeof body?.fetchedAt === "string" && Array.isArray(body.sections)
    && body.sections.every(s => typeof s?.id === "string" && typeof s.title === "string" && Array.isArray(s.tasks)
      && s.tasks.every(t => typeof t?.id === "string" && typeof t.title === "string" && typeof t.state === "string"));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = n => String(n).padStart(2, "0");

/** The local date `offset` days from `now`, as YYYY-MM-DD. */
export function localDay(now, offset = 0) {
  const d = new Date(now);
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Monday of the week after `now`. */
export function nextMonday(now) {
  const weekday = new Date(now).getDay();
  return localDay(now, ((8 - weekday) % 7) || 7);
}

const dayNumber = day => {
  const [y, m, d] = day.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
};

/** How to show a due date: its text and whether it is late, today or later. */
export function dueLabel(due, now) {
  if (typeof due !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(due)) return null;
  const days = dayNumber(due) - dayNumber(localDay(now));
  const [, month, date] = due.split("-").map(Number);
  const text = days === 0 ? "Today" : days === 1 ? "Tomorrow" : `${MONTHS[month - 1]} ${date}`;
  return { text, when: days < 0 ? "late" : days === 0 ? "today" : "later" };
}

/** "Dec 22" for the day a snoozed task comes back. */
export function wakeLabel(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

const linkText = link => link.title || (link.source === "url" ? link.id : `${link.source} ${link.id}`);

const PROBLEMS = {
  failed: { title: "Couldn't read the tasks", tone: "blocked" },
  notFound: { title: "Source not found", tone: "blocked", hint: "Rechecks every minute, or press ↻." },
  version: { title: "Incompatible source", tone: "blocked" },
  invalid: { title: "Bad source setup", tone: "blocked" },
  write: { title: "That change wasn't saved", tone: "blocked" },
  log: { title: "The decision wasn't logged", tone: "ansi3" },
};

function loadJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback; }
  catch { return fallback; }
}

function loadLast() {
  const body = loadJson("last", null);
  return isTaskList(body) ? body : null;
}

export default class Todo extends View {
  init(_props, cx) {
    this.expanded = null;
    this.edit = null;
    this.folded = loadJson("folded", {});
    this.data = loadLast();
    this.problem = null;
    this.writeError = null;
    this.sample = false;
    this.loading = false;
    this.again = false;
    this.saving = false;
    this.nextAt = 0;
    this.shown = false;
    // Items other sources say need the person, not yet tasks and not set aside.
    this.suggested = [];
    this.suggestErrors = [];
    this.suggesting = false;
    this.suggestAt = 0;
    // What the asked sources still suggest, to mark kept tasks whose item no longer needs the person.
    this.live = { asked: new Set(), keys: new Set() };
    this.dismissed = loadJson("dismissed", {});
    // The suggestion being set aside, with the box for why: { key, input }.
    this.dismissing = null;
    this.logError = null;
    if (checking()) return;
    this.adding = InputState.new({ value: "", placeholder: "Add a task…" });
    this.adding.on("submit", (_e, cx) => this.add(cx));
    this.tick(cx);
    cx.timer.every(TICK_MS, cx => this.tick(cx));
  }

  // Asks the source only while the panel is on screen: when it opens, then
  // each time the interval is up.
  tick(cx) {
    const visible = (window()?.visible ?? true) && panelShown(layout());
    const opened = visible && !this.shown;
    this.shown = visible;
    if (visible && (opened || Date.now() >= this.nextAt)) this.refresh(cx);
  }

  refresh(cx) {
    // A change made while a read is running needs a second read to show up.
    if (this.loading) { this.again = true; return; }
    this.loading = true;
    cx.notify();
    cx.spawn(async cx => {
      let busy = false;
      try {
        const entry = await readEntry(SOURCE);
        const body = await ask(entry, ["list"]);
        if (!isTaskList(body)) throw new SourceError("invalid", "The source's list response is missing fields this panel needs");
        this.sample = entry.command === "sample";
        this.data = body;
        localStorage.setItem("last", JSON.stringify(body));
        this.problem = null;
        if (Date.now() >= this.suggestAt) this.suggest(cx);
      } catch (e) {
        // Busy is Herdr's limit, not the source failing: keep what is shown and retry.
        if (e?.kind === "busy") busy = true;
        else this.problem = { kind: e?.kind ?? "failed", message: e?.message ?? String(e) };
      } finally {
        this.loading = false;
        this.nextAt = Date.now() + (busy ? BUSY_RETRY_MS : POLL_MS);
        cx.notify();
        if (this.again) {
          this.again = false;
          this.refresh(cx);
        }
      }
    });
  }

  // Asks each source in the rules file what needs the person, leaves out what
  // already has a task, keeps the automatic kinds and lists the rest.
  suggest(cx) {
    if (this.suggesting) return;
    this.suggesting = true;
    cx.spawn(async cx => {
      const errors = [];
      let kept = false;
      let rules = null;
      try {
        rules = (await readRules()) ?? (this.sample ? SAMPLE_RULES : null);
        const found = [];
        const live = { asked: new Set(), keys: new Set() };
        for (const name of Object.keys(rules ?? {})) {
          if (name === SOURCE) continue;
          try {
            const entry = this.sample ? { command: "sample", on: null } : await readEntry(name);
            const body = await call(entry, ["suggestions"], () => sampleSuggestions(name));
            if (!isSuggestions(body)) throw new SourceError("invalid", "its suggestions are missing fields this panel needs");
            live.asked.add(name);
            for (const s of body.suggestions) live.keys.add(refKey(s.ref));
            found.push(...plan(rules, name, body.suggestions));
            // Older suggestions are still shown; say why they may be out of date.
            if (typeof body.stale?.error === "string") errors.push(`${name}: ${body.stale.error}`);
          } catch (e) {
            errors.push(`${name}: ${e?.message ?? e}`);
          }
        }
        const tasks = await readEntry(SOURCE);
        const linked = new Set();
        if (found.length) {
          const body = await ask(tasks, ["for", ...found.map(s => refKey(s.ref))]);
          for (const task of body.tasks ?? []) for (const l of task.links ?? []) linked.add(refKey(l));
        }
        const fresh = found.filter(s => !linked.has(refKey(s.ref)));
        for (const s of fresh.filter(s => s.rule === "auto")) {
          await ask(tasks, keepArgs(s, "auto"));
          kept = true;
          await note(decision("auto", s, Date.now())).catch(e => { this.logError = e.message; });
        }
        this.suggested = fresh.filter(s => s.rule === "suggest");
        this.live = live;
      } catch (e) {
        errors.push(e?.message ?? String(e));
      } finally {
        this.suggestErrors = errors;
        this.suggesting = false;
        // Without rules nothing was asked, so looking again for the file is cheap.
        this.suggestAt = Date.now() + (errors.length || !rules ? SUGGEST_RETRY_MS : SUGGEST_MS);
        cx.notify();
        if (kept) this.refresh(cx);
      }
    });
  }

  /** The suggestions to show: those not set aside, or changed since they were. */
  suggestions() {
    return this.suggested.filter(s => {
      const aside = this.dismissed[refKey(s.ref)];
      return aside === undefined || (typeof s.at === "string" && s.at > aside);
    });
  }

  log(cx, action, s, why) {
    cx.spawn(async cx => {
      try {
        await note(decision(action, s, Date.now(), why));
        this.logError = null;
      } catch (e) {
        this.logError = e.message;
      }
      cx.notify();
    });
  }

  keep(s, cx) {
    if (this.saving) return;
    this.suggested = this.suggested.filter(x => x !== s);
    this.dismissing = null;
    this.write(cx, keepArgs(s, "suggested"));
    this.log(cx, "saved", s);
  }

  // Dismiss first asks why: a box to type in and a few common answers.
  askWhy(s, cx) {
    const key = refKey(s.ref);
    if (this.dismissing?.key === key) this.dismissing = null;
    else {
      const input = InputState.new({ value: "", placeholder: "Why? Enter to dismiss" });
      input.on("submit", (_e, cx) => this.dismiss(s, cx, input.value()));
      this.dismissing = { key, input };
      input.focus?.();
    }
    cx.notify();
  }

  // Set aside until the source reports something newer for the item.
  dismiss(s, cx, why = "") {
    this.dismissed[refKey(s.ref)] = s.at ?? "9999";
    localStorage.setItem("dismissed", JSON.stringify(this.dismissed));
    this.dismissing = null;
    this.log(cx, "dismissed", s, why.trim());
    cx.notify();
  }

  /** A task kept from a suggestion whose item its source no longer suggests. */
  cleared(task) {
    if (task.state !== "open" || !/^(auto|suggested):/.test(task.via ?? "")) return false;
    const links = (task.links ?? []).filter(l => this.live.asked.has(l.source));
    return links.length > 0 && links.every(l => !this.live.keys.has(refKey(l)));
  }

  /** Sends one change to the source, then reads the list again. */
  write(cx, args) {
    if (this.saving) return;
    this.saving = true;
    this.writeError = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        await ask(await readEntry(SOURCE), args);
      } catch (e) {
        this.writeError = e?.kind === "busy" ? "Herdr is busy. Try again in a moment." : e?.message ?? String(e);
      } finally {
        this.saving = false;
        this.refresh(cx);
      }
    });
  }

  add(cx) {
    const title = this.adding.value().trim();
    if (!title || this.saving) return;
    this.adding.set_value("");
    this.write(cx, ["add", "--title", title, "--via", VIA]);
  }

  isFolded(section) {
    const saved = this.folded[section.id];
    return typeof saved === "boolean" ? saved : section.done === true;
  }

  toggleSection(section, cx) {
    this.folded[section.id] = !this.isFolded(section);
    localStorage.setItem("folded", JSON.stringify(this.folded));
    cx.notify();
  }

  // An open row carries boxes to change its title and notes; Enter in either saves.
  toggleTask(task, cx) {
    if (this.expanded === task.id) {
      this.expanded = null;
      this.edit = null;
    } else {
      this.expanded = task.id;
      const title = InputState.new({ value: task.title });
      // Notes of several lines are shown, not edited: the box holds one line.
      const notes = (task.notes ?? "").includes("\n") ? null : InputState.new({ value: task.notes ?? "", placeholder: "Notes" });
      title.on("submit", (_e, cx) => this.saveEdit(task, cx));
      notes?.on("submit", (_e, cx) => this.saveEdit(task, cx));
      this.edit = { title, notes };
    }
    cx.notify();
  }

  saveEdit(task, cx) {
    const args = [];
    const title = this.edit.title.value().trim();
    if (title && title !== task.title) args.push("--title", title);
    if (this.edit.notes) {
      const notes = this.edit.notes.value().trim();
      if (notes && notes !== (task.notes ?? "")) args.push("--notes", notes);
      else if (!notes && task.notes) args.push("--no-notes");
    }
    if (args.length) this.write(cx, ["update", task.id, ...args]);
  }

  iconButton(t, id, icon, label, onClick) {
    return div().id(id).p(4).rounded(5).flex_none().cursor_pointer().text_color(t.dim)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(label)
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(svg(icon).size(14));
  }

  action(t, id, label, onClick, chosen = false) {
    return h_flex().id(id).h(24).px(8).flex_none().items_center().rounded(6).cursor_pointer()
      .text_size(11.5).font_medium().border(1)
      .when(chosen, el => el.border_color(t.accent).text_color(t.accent))
      .when(!chosen, el => el.border_color(t.border).text_color(t.foreground).hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(label);
  }

  input(t, state) {
    return Input.new(state).h(30).px(8).rounded(7).border_1().border_color(t.border)
      .bg(t.background).text_size(12.5).text_color(t.foreground);
  }

  header(t) {
    const refresh = this.loading || this.saving
      ? h_flex().id("todo-refresh").p(4).flex_none().text_color(t.dim).tooltip(this.saving ? "Saving…" : "Refreshing…")
        .child(svg(`${CHROME}spinner.svg`).size(14).spin(900))
      : this.iconButton(t, "todo-refresh", `${ICON}refresh.svg`, "Refresh", cx => { this.suggestAt = 0; this.refresh(cx); });
    return h_flex().h(40).flex_none().px(12).gap(6).items_center()
      .child(svg(`${ICON}list-todo.svg`).size(15).flex_none().text_color(t.accent))
      .child(div().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child("To-do"))
      .child(div().flex_1())
      .when(this.sample, el => el.child(div().id("todo-sample").flex_none().text_size(11).text_color(t.dim)
        .tooltip("Built-in sample data; changes last until the app restarts").child("sample")))
      .child(refresh);
  }

  banner(t) {
    const p = this.writeError ? { kind: "write", message: this.writeError }
      : this.problem ?? (this.logError ? { kind: "log", message: this.logError } : null);
    const look = p && PROBLEMS[p.kind];
    if (!look) return null;
    const color = t[look.tone] ?? t.blocked;
    return h_flex().id("todo-problem").mx(12).mt(8).px(8).py(6).gap(7).flex_none().items_start().rounded(6)
      .bg(color + "1f").text_size(11.5)
      .child(svg(`${ICON}alert.svg`).size(13).flex_none().mt(1).text_color(color))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().font_semibold().text_color(color).child(look.title))
        .child(div().text_color(t.foreground).child(p.message))
        .when(Boolean(look.hint), el => el.child(div().text_color(t.dim).child(look.hint))));
  }

  setup(t) {
    const mono = settings().font_family ?? "JetBrains Mono";
    const example = '{\n  "tasks": {\n    "command": ["node", "/path/to/dotfiles/maxwell-tasks/bin/maxwell-tasks.mjs"]\n  }\n}';
    return v_flex().id("todo-setup").px(14).py(12).gap(8).text_size(12).text_color(t.muted)
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Not set up on this machine"))
      .child(div().child("Tasks come from a Maxwell source. Add a \"tasks\" entry to"))
      .child(div().font_family(mono).text_size(11.5).text_color(t.foreground).child(sourcesPath()))
      .child(div().px(8).py(6).rounded(6).bg(t.raised).font_family(mono).text_size(11).text_color(t.foreground)
        .child(example))
      .child(div().child("Add \"on\": \"<machine>\" to keep the tasks on another machine. Use \"command\": \"sample\" for sample data."))
      .child(div().text_color(t.dim).child(this.problem.message));
  }

  // The circle that finishes an open task, or the check that reopens a closed one.
  mark(t, task) {
    const slot = h_flex().id(`todo-mark-${task.id}`).size(18).flex_none().items_center().justify_center().rounded(9).cursor_pointer();
    if (task.state === "open") {
      return slot.tooltip("Mark done").hover(s => s.bg(t.accent + "33"))
        .on_click((_e, cx) => { cx.stop_propagation(); this.write(cx, ["done", task.id]); })
        .child(div().size(13).rounded_full().border(1).border_color(t.muted));
    }
    return slot.tooltip("Reopen").hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); this.write(cx, ["reopen", task.id]); })
      .child(svg(`${CHROME}${task.state === "done" ? "circle-check" : "x"}.svg`).size(14).text_color(t.dim));
  }

  chip(t, id, text, color, tip) {
    return h_flex().id(id).h(18).px(6).flex_none().items_center().rounded(5)
      .bg(color + "22").text_color(color).text_size(10.5).font_medium()
      .when(Boolean(tip), el => el.tooltip(tip)).child(text);
  }

  link(t, task, link, i) {
    return h_flex().id(`todo-link-${task.id}-${i}`).pl(25).gap(5).min_w(0).items_center().text_size(11.5).text_color(t.muted)
      .when(Boolean(link.url), el => el.cursor_pointer().hover(s => s.text_color(t.accent)).tooltip("Open")
        .on_click((_e, cx) => { cx.stop_propagation(); cx.open_url(link.url); }))
      .child(svg(`${ICON}${link.source === "url" ? "external-link" : "link"}.svg`).size(11).flex_none())
      .child(div().flex_1().min_w(0).truncate().child(linkText(link)));
  }

  detail(t, label, value) {
    return h_flex().gap(8).items_center().text_size(11.5)
      .child(div().w(48).flex_none().text_color(t.dim).child(label))
      .child(value);
  }

  details(t, task, now) {
    const set = (...args) => cx => this.write(cx, ["update", task.id, ...args]);
    const today = localDay(now), tomorrow = localDay(now, 1), monday = nextMonday(now);
    const snoozed = task.snoozedUntil && Date.parse(task.snoozedUntil) > now;
    const open = task.state === "open";
    // Clicks in here are for the boxes and buttons, not for folding the row.
    return v_flex().id(`todo-details-${task.id}`).mt(6).pt(8).pl(25).gap(6).border_t(1).border_color(t.border).cursor_default()
      .on_click((_e, cx) => cx.stop_propagation())
      .child(this.input(t, this.edit.title))
      .when(Boolean(this.edit.notes), el => el.child(this.input(t, this.edit.notes)))
      .when(!this.edit.notes, el => el.child(div().text_size(12).text_color(t.muted).child(task.notes)))
      .when(open, el => el
        .child(this.detail(t, "Due", h_flex().gap(5).flex_wrap()
          .child(this.action(t, `todo-due-today-${task.id}`, "Today", set("--due", today), task.due === today))
          .child(this.action(t, `todo-due-tomorrow-${task.id}`, "Tomorrow", set("--due", tomorrow), task.due === tomorrow))
          .child(this.action(t, `todo-due-monday-${task.id}`, "Monday", set("--due", monday), task.due === monday))
          .when(Boolean(task.due), el => el.child(this.action(t, `todo-due-none-${task.id}`, "No date", set("--no-due"))))))
        .child(this.detail(t, "Snooze", h_flex().gap(5).flex_wrap()
          .when(!snoozed, el => el
            .child(this.action(t, `todo-snooze-tomorrow-${task.id}`, "Tomorrow", set("--snooze", tomorrow)))
            .child(this.action(t, `todo-snooze-monday-${task.id}`, "Monday", set("--snooze", monday))))
          .when(Boolean(snoozed), el => el.child(this.action(t, `todo-wake-${task.id}`, "Wake now", set("--no-snooze")))))))
      .child(h_flex().mt(2).gap(5).flex_wrap()
        .child(this.action(t, `todo-save-${task.id}`, "Save", cx => this.saveEdit(task, cx)))
        .when(open, el => el.child(this.action(t, `todo-drop-${task.id}`, "Drop", cx => this.write(cx, ["drop", task.id]))))
        .when(!open, el => el.child(this.action(t, `todo-reopen-${task.id}`, "Reopen", cx => this.write(cx, ["reopen", task.id])))));
  }

  task(t, task, now) {
    const open = this.expanded === task.id && this.edit;
    const closed = task.state !== "open";
    const due = closed ? null : dueLabel(task.due, now);
    const dueColor = due?.when === "late" ? t.blocked : due?.when === "today" ? t.ansi3 : t.dim;
    const wake = !closed && task.snoozedUntil && Date.parse(task.snoozedUntil) > now ? wakeLabel(task.snoozedUntil) : null;
    const links = Array.isArray(task.links) ? task.links.filter(l => l && typeof l.source === "string" && typeof l.id === "string") : [];
    return v_flex().id(`todo-task-${task.id}`).flex_none().px(8).py(6).gap(3).rounded(7).cursor_pointer()
      .when(open, el => el.bg(t.hover)).when(!open, el => el.hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => this.toggleTask(task, cx))
      .child(h_flex().gap(7).items_center()
        .child(this.mark(t, task))
        .child(div().flex_1().min_w(0).text_size(13).when(!open, el => el.truncate())
          .text_color(closed ? t.dim : t.foreground).child(task.title))
        .when(task.state === "dropped", el => el.child(this.chip(t, `todo-dropped-${task.id}`, "Dropped", t.dim)))
        .when(this.cleared(task), el => el.child(this.chip(t, `todo-cleared-${task.id}`, "Cleared", t.accent,
          "The linked item no longer needs you")))
        .when(Boolean(wake), el => el.child(this.chip(t, `todo-wake-chip-${task.id}`, wake, t.dim, "Snoozed until then")))
        .when(Boolean(due), el => el.child(this.chip(t, `todo-due-${task.id}`, due.text, dueColor,
          due.when === "late" ? "Overdue" : "Due"))))
      .children(links.map((l, i) => this.link(t, task, l, i)))
      .when(Boolean(open), el => el.child(this.details(t, task, now)));
  }

  // An item another source says needs the person: keep it as a task or set it aside.
  suggestion(t, s, i) {
    const asking = this.dismissing?.key === refKey(s.ref);
    return v_flex().id(`todo-suggestion-${i}`).flex_none().px(8).py(6).gap(4).rounded(7)
      .hover(el => el.bg(t.hover))
      .when(Boolean(s.ref.url), el => el.cursor_pointer().on_click((_e, cx) => cx.open_url(s.ref.url)))
      .child(h_flex().gap(7).items_center()
        .child(h_flex().size(18).flex_none().items_center().justify_center().text_color(t.accent)
          .child(svg(`${ICON}link.svg`).size(13)))
        .child(div().id(`todo-suggestion-title-${i}`).flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground)
          .tooltip(s.title).child(s.title)))
      .child(h_flex().pl(25).gap(6).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(s.reason ?? s.ref.source))
        .child(this.action(t, `todo-keep-${i}`, "Save", cx => this.keep(s, cx)))
        .child(this.action(t, `todo-dismiss-${i}`, "Dismiss", cx => this.askWhy(s, cx), asking)))
      .when(asking, el => el.child(v_flex().id(`todo-why-${i}`).pl(25).pt(2).gap(5).cursor_default()
        .on_click((_e, cx) => cx.stop_propagation())
        .child(this.input(t, this.dismissing.input))
        .child(h_flex().gap(5).flex_wrap()
          .children(WHY.map((why, n) => this.action(t, `todo-why-${i}-${n}`, why, cx => this.dismiss(s, cx, why))))
          .child(this.action(t, `todo-why-${i}-none`, "No reason", cx => this.dismiss(s, cx))))));
  }

  suggestedSection(t) {
    const shown = this.suggestions();
    if (!shown.length && !this.suggestErrors.length) return [];
    const section = { id: "suggested", title: "Suggested" };
    const folded = this.isFolded(section);
    const header = h_flex().id("todo-section-suggested").mt(4).h(26).px(8).gap(7).flex_none().items_center()
      .text_size(11.5).rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => this.toggleSection(section, cx))
      .child(div().font_medium().text_color(t.muted).child(section.title))
      .child(div().text_color(t.dim).child(String(shown.length)))
      .child(div().flex_1())
      .child(svg(`${CHROME}chevron-${folded ? "right" : "down"}.svg`).size(13).text_color(t.dim));
    if (folded) return [header];
    return [header, ...shown.map((s, i) => this.suggestion(t, s, i)),
      ...this.suggestErrors.map(text => div().px(25).py(3).text_size(11.5).text_color(t.dim).child(text))];
  }

  section(t, section, now) {
    const folded = this.isFolded(section);
    const overdue = folded && section.tasks.some(task => task.state === "open" && dueLabel(task.due, now)?.when === "late");
    const header = h_flex().id(`todo-section-${section.id}`).mt(4).h(26).px(8).gap(7).flex_none().items_center()
      .text_size(11.5).rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => this.toggleSection(section, cx))
      .child(div().font_medium().text_color(t.muted).child(section.title))
      .child(div().text_color(t.dim).child(String(section.tasks.length)))
      .child(div().flex_1())
      .when(overdue, el => el.child(div().id(`todo-dot-${section.id}`).size(6).rounded_full().bg(t.blocked).tooltip("Overdue tasks inside")))
      .child(svg(`${CHROME}chevron-${folded ? "right" : "down"}.svg`).size(13).text_color(t.dim));
    if (folded) return [header];
    if (!section.tasks.length) {
      return typeof section.empty === "string"
        ? [header, div().px(25).py(4).text_size(12).text_color(t.dim).child(section.empty)]
        : [header];
    }
    return [header, ...section.tasks.map(task => this.task(t, task, now))];
  }

  body(t) {
    if (this.problem?.kind === "notSetUp") return [this.setup(t)];
    if (!this.data) {
      const text = this.loading ? "Loading…" : this.problem ? "Nothing to show yet." : "";
      return [div().px(14).py(10).text_size(12).text_color(t.dim).child(text)];
    }
    const now = Date.now();
    return [...this.suggestedSection(t), ...this.data.sections.flatMap(s => this.section(t, s, now))];
  }

  render() {
    const t = theme();
    const banner = this.banner(t);
    const ready = this.problem?.kind !== "notSetUp" && Boolean(this.adding);
    return v_flex().size_full().min_h(0).text_color(t.foreground)
      .child(this.header(t))
      .when(ready, el => el.child(div().px(12).pb(8).flex_none().child(this.input(t, this.adding))))
      .child(div().h(1).flex_none().mx(12).bg(t.border))
      .when(Boolean(banner), el => el.child(banner))
      .child(v_flex().id("todo-list").flex_1().min_h(0).px(6).pb(8)
        .overflow_y_scrollbar().mode("hover")
        .children(this.body(t)));
  }
}
