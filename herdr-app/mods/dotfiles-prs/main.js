// Pull requests panel: the sections a Maxwell source defines, such as my PRs and
// those waiting on my team. The source is the one named "prs" in
// ~/.config/maxwell/sources.json (see herdr-app/maxwell-contract.md). A PR whose
// source branch is checked out in a space gets that space's chip; click a row
// for details and actions.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, layout, layoutOptions, run, settings, shared, spaces, theme, window } from "herdr";
import { SourceError, call, readEntry, sourcesPath } from "./source.js";
import { sample } from "./sample.js";

const ask = (entry, args) => call(entry, args, sample);

/** True when a list response has the fields the panel reads. */
function isPrList(body) {
  return typeof body?.fetchedAt === "string" && Array.isArray(body.sections)
    && body.sections.every(s => typeof s?.id === "string" && typeof s.title === "string" && Array.isArray(s.prs));
}

const ICON = "mods/dotfiles-prs/";
const CHROME = "mods/workspace-chrome/";
const STALE_DAYS = 14;
const COPIED_MS = 1500;

// Polling: while the panel is showing, every POLL_MS, or BUSY_POLL_MS while a
// check is running. Failures retry after RETRY_MS, then every POLL_MS.
const TICK_MS = 5000;
const POLL_MS = 300000;
const BUSY_POLL_MS = 30000;
const RETRY_MS = 60000;
// Herdr refused to start the call because too many are running: try again soon.
const BUSY_RETRY_MS = 10000;
// A panel mounted again within this of the last call shows that call's data.
const REOPEN_GAP_MS = 30000;
// After a re-queue, how long the service gets to start the run before the PR is fetched again.
const REQUEUE_SETTLE_MS = 8000;
const REQUEUEABLE = new Set(["failed", "notRun"]);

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
  return !panel.hidden && body.active === "prs";
}

// The space checked out on the PR's source branch. Branch names like
// users/<me>/<topic> are nearly unique, so the branch decides; if spaces in
// several repos share it, the one named for the PR's repo, or with it in its
// folder path (worktrees sit at <repo>/<branch>), wins, else the first.
function spaceFor(pr, list) {
  const hits = list.filter(s => s.branch && s.branch === pr.sourceBranch);
  const repo = pr.repo.toLowerCase();
  const inRepo = s => s.name.toLowerCase() === repo
    || (s.folder ?? "").toLowerCase().split(/[\\/]/).includes(repo);
  return hits.find(inRepo) ?? hits[0] ?? null;
}

function age(iso, now) {
  const days = Math.floor((now - Date.parse(iso)) / 86400000);
  if (days < 1) {
    const hours = Math.floor((now - Date.parse(iso)) / 3600000);
    return { text: hours < 1 ? "<1h" : `${hours}h`, days };
  }
  if (days < 60) return { text: `${days}d`, days };
  return { text: `${Math.floor(days / 30)}mo`, days };
}

// Per-PR times (ms) kept on this machine: "reviewed" holds your marks on others'
// PRs, "unmarked" when you cleared one that your vote had marked.
function loadTimes(key) {
  try {
    const times = JSON.parse(localStorage.getItem(key) ?? "{}");
    return times && typeof times === "object" && !Array.isArray(times) ? times : {};
  } catch { return {}; }
}

// Votes that say you've reviewed: anything but "none".
const SIGNALS = new Set(["approved", "approvedWithSuggestions", "waitingForAuthor", "rejected"]);
const votedAt = pr => SIGNALS.has(pr.myVote?.vote) ? Date.parse(pr.myVote.at ?? "") : NaN;

// "reviewed" until the source says the PR changed after your latest mark or
// vote, then "updated". A vote counts unless you cleared it after casting it.
// A source that sends no changedAt keeps a mark until it's cleared.
function markOf(pr, marks, cleared = {}) {
  if (pr.byMe) return null;
  const marked = typeof marks?.[pr.id] === "number" ? marks[pr.id] : -Infinity;
  const voted = votedAt(pr);
  const at = Math.max(marked, voted > (cleared?.[pr.id] ?? -Infinity) ? voted : -Infinity);
  if (at === -Infinity) return null;
  return Date.parse(pr.changedAt ?? "") > at ? "updated" : "reviewed";
}

// One state per PR, most pressing first. `tone` names a theme color. A mark of
// yours replaces the state on someone else's PR, except when they answered you.
function stateOf(pr, mine, mark = null) {
  const state = reviewState(pr, mine);
  if (mine || !mark || state.key === "replied") return state;
  return mark === "updated"
    ? { key: "updated", label: "Updated", tone: "accent" }
    : { key: "reviewed", label: "Reviewed", tone: "dim" };
}

function reviewState(pr, mine) {
  const votes = pr.reviewers.map(r => r.vote);
  const required = pr.reviewers.filter(r => r.required);
  if (pr.draft) return { key: "draft", label: "Draft", tone: "dim" };
  if (pr.conflicts) return { key: "conflicts", label: "Conflicts", tone: "blocked" };
  if (votes.includes("rejected")) return { key: "rejected", label: "Rejected", tone: "blocked" };
  if (votes.includes("waitingForAuthor")) return { key: "waiting", label: mine ? "Changes asked" : "On author", tone: mine ? "blocked" : "dim" };
  if (mine && pr.threads?.active) return { key: "comments", label: `${pr.threads.active} to resolve`, tone: "working" };
  // On someone else's PR: an answer to your comment is your turn; your unanswered comments are theirs.
  const yours = mine ? null : pr.threads?.mine;
  if (yours?.replied) return { key: "replied", label: "Replied", tone: "accent" };
  if (yours?.waiting) return { key: "waiting", label: "On author", tone: "dim" };
  if (required.length && required.every(r => r.vote === "approved" || r.vote === "approvedWithSuggestions")) return { key: "approved", label: "Approved", tone: "done" };
  if (mine && !pr.reviewers.length) return { key: "unassigned", label: "No reviewers", tone: "dim" };
  return mine ? { key: "review", label: "In review", tone: "muted" } : { key: "review", label: "Needs review", tone: "accent" };
}

// Pipeline status, kept apart from review status: it never changes the state chip.
const BUILD_STATES = {
  passed: { text: "Passed", tone: "ansi2" },
  failed: { text: "Failed", tone: "blocked" },
  running: { text: "Running", tone: "working" },
  notRun: { text: "Not run", tone: "dim" },
};

// One summary of the required checks, worst first; null when the PR has none.
function buildsOf(pr) {
  const required = (pr.checks ?? []).filter(b => b.required);
  if (!required.length) return null;
  const failed = required.filter(b => b.state === "failed");
  if (failed.length) return { key: "failed", tip: `${failed.map(b => b.name).join(", ")} failed` };
  const plural = (n, word) => `${n} required check${n === 1 ? "" : "s"} ${word}`;
  const running = required.filter(b => b.state === "running").length;
  if (running) return { key: "running", tip: plural(running, "running") };
  const notRun = required.filter(b => b.state === "notRun").length;
  if (notRun) return { key: "notRun", tip: plural(notRun, "not run") };
  return { key: "passed", tip: required.length === 1 ? "Required check passed" : `All ${required.length} required checks passed` };
}

const VOTES = {
  approved: { text: "Approved", tone: "done" },
  approvedWithSuggestions: { text: "Approved w/ suggestions", tone: "done" },
  waitingForAuthor: { text: "Waiting for author", tone: "ansi3" },
  rejected: { text: "Rejected", tone: "blocked" },
};
const voteOf = vote => VOTES[vote] ?? { text: "No vote", tone: "dim" };

// Built by hand: the script engine ignores toLocale*String options.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function stamp(iso, now) {
  const d = new Date(iso);
  const h = d.getHours();
  const time = `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  const sameDay = new Date(now).toDateString() === d.toDateString();
  return sameDay ? time : `${MONTHS[d.getMonth()]} ${d.getDate()}, ${time}`;
}

// The sidebar's space marks: its palette, and the strong fills it uses under letters.
const DEFAULT_COLOR = "ansi6";
const STRONG = { ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9", ansi5: "#7461e0", ansi2: "#2f8f55", ansi1: "#c24f84" };
function markFill(t, space) {
  const color = shared("space.colors")?.[space.id] ?? DEFAULT_COLOR;
  if (/^#[0-9a-f]{6}$/i.test(color)) return color;
  return (layoutOptions().space_marks === "letter" && STRONG[color]) || t[color] || t[DEFAULT_COLOR];
}

// Targets too usual to mention on a row.
const DEFAULT_TARGETS = new Set(["main", "master", "develop"]);

// States that call for action, shown as a dot on a folded section.
const NEEDS_ME = new Set(["conflicts", "rejected", "waiting", "comments"]);
const NEEDS_TEAM = new Set(["review", "replied", "updated"]);


// How each problem reads in the banner. notSetUp gets the setup view instead.
const PROBLEMS = {
  stale: { title: "Showing cached data", tone: "ansi3" },
  failed: { title: "Couldn't refresh", tone: "blocked" },
  notFound: { title: "Source not found", tone: "blocked", hint: "Rechecks every 5 minutes, or press ↻." },
  version: { title: "Incompatible source", tone: "blocked" },
  invalid: { title: "Bad source setup", tone: "blocked" },
};

function loadLast() {
  try {
    const body = JSON.parse(localStorage.getItem("last") ?? "null");
    return isPrList(body) ? body : null;
  } catch { return null; }
}

const allPrs = data => data.sections.flatMap(s => s.prs);
const hasRunning = data => allPrs(data).some(pr => pr.checks?.some(c => c.state === "running"));
// Whether a PR's state calls for action depends on whose PR it is.
const needsAction = (pr, mark) => (pr.byMe ? NEEDS_ME : NEEDS_TEAM).has(stateOf(pr, pr.byMe, mark).key);

// Shared by every instance of the panel: Herdr can mount the block again (a
// restart, a space switch) while an earlier call is still running, and the
// new one should join that call rather than start another.
const source = { inflight: null, entry: null, entryKey: null, commands: [] };
const calledAt = () => Number(localStorage.getItem("calledAt") ?? 0);

// What the source can do, asked again only when its entry changes.
async function learnCommands(entry) {
  const key = JSON.stringify(entry);
  if (key === source.entryKey) return;
  try {
    const { commands } = await ask(entry, ["info"]);
    source.commands = Array.isArray(commands) ? commands : [];
  } catch (e) {
    if (e?.kind === "busy") throw e;
    source.commands = [];
  }
  source.entry = entry;
  source.entryKey = key;
}

function fetchList(force) {
  source.inflight ??= (async () => {
    try {
      const entry = await readEntry("prs");
      await learnCommands(entry);
      const body = await ask(entry, ["list", ...(force ? ["--refresh"] : [])]);
      if (!isPrList(body)) throw new SourceError("invalid", "The source's list response is missing fields this panel needs");
      return { entry, body };
    } finally {
      source.inflight = null;
      localStorage.setItem("calledAt", String(Date.now()));
    }
  })();
  return source.inflight;
}

export default class PullRequests extends View {
  init(_props, cx) {
    this.expanded = null;
    this.copied = null;
    try { this.folded = new Set(JSON.parse(localStorage.getItem("folded") ?? "[]")); }
    catch { this.folded = new Set(); }
    this.data = loadLast();
    this.marks = loadTimes("reviewed");
    this.cleared = loadTimes("unmarked");
    this.problem = null;
    this.sample = false;
    this.loading = false;
    this.failures = 0;
    this.nextAt = calledAt() + REOPEN_GAP_MS;
    this.shown = false;
    this.requeuing = null;
    this.requeueError = null;
    if (checking()) return;
    this.tick(cx);
    cx.timer.every(TICK_MS, cx => this.tick(cx));
  }

  // Asks the source only while the panel is on screen: when it opens (unless
  // a call just happened), then when the interval is up.
  tick(cx) {
    const visible = (window()?.visible ?? true) && panelShown(layout());
    const opened = visible && !this.shown;
    this.shown = visible;
    const now = Date.now();
    if (visible && ((opened && now - calledAt() >= REOPEN_GAP_MS) || now >= this.nextAt)) this.refresh(cx, false);
  }

  interval() {
    if (!this.problem) return this.data && hasRunning(this.data) ? BUSY_POLL_MS : POLL_MS;
    if (this.problem.kind === "failed" || this.problem.kind === "stale") return this.failures > 1 ? POLL_MS : RETRY_MS;
    return POLL_MS;
  }

  // `force` is the ↻ button: ask the source to fetch rather than use its cache.
  refresh(cx, force) {
    if (this.loading) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async cx => {
      let busy = false;
      try {
        const { entry, body } = await fetchList(force);
        this.sample = entry.command === "sample";
        this.data = body;
        localStorage.setItem("last", JSON.stringify(body));
        if (!body.stale) this.forgetClosed(body);
        this.problem = body.stale ? { kind: "stale", message: String(body.stale.error ?? "Fetch failed") } : null;
      } catch (e) {
        // Busy is Herdr's limit, not the source failing: keep what is shown and retry.
        if (e?.kind === "busy") busy = true;
        else this.problem = { kind: e?.kind ?? "failed", message: e?.message ?? String(e) };
      } finally {
        if (!busy) this.failures = this.problem ? this.failures + 1 : 0;
        this.loading = false;
        this.nextAt = Date.now() + (busy ? BUSY_RETRY_MS : this.interval());
        cx.notify();
      }
    });
  }

  // The mark starts no earlier than the PR's last change, so a clock running
  // behind the source's can't make a fresh mark read as updated.
  markReviewed(pr, cx) {
    const changed = Date.parse(pr.changedAt ?? "");
    this.saveMarks({ ...this.marks, [pr.id]: Math.max(Date.now(), Number.isFinite(changed) ? changed : 0) });
    cx.notify();
  }

  // Clearing also sets aside the vote cast so far; a later vote marks it again.
  unmark(pr, cx) {
    const { [pr.id]: _gone, ...rest } = this.marks;
    this.saveMarks(rest);
    const voted = votedAt(pr);
    if (Number.isFinite(voted)) this.saveCleared({ ...this.cleared, [pr.id]: Math.max(Date.now(), voted) });
    cx.notify();
  }

  markOf(pr) {
    return markOf(pr, this.marks, this.cleared);
  }

  saveMarks(marks) {
    this.marks = marks;
    localStorage.setItem("reviewed", JSON.stringify(marks));
  }

  saveCleared(cleared) {
    this.cleared = cleared;
    localStorage.setItem("unmarked", JSON.stringify(cleared));
  }

  // Marks for PRs no longer listed (merged, abandoned) are dropped.
  forgetClosed(body) {
    const listed = new Set(allPrs(body).map(pr => pr.id));
    const keep = times => Object.fromEntries(Object.entries(times).filter(([id]) => listed.has(id)));
    const marks = keep(this.marks), cleared = keep(this.cleared);
    if (Object.keys(marks).length !== Object.keys(this.marks).length) this.saveMarks(marks);
    if (Object.keys(cleared).length !== Object.keys(this.cleared).length) this.saveCleared(cleared);
  }

  toggleSection(id, cx) {
    if (this.folded.has(id)) this.folded.delete(id);
    else this.folded.add(id);
    localStorage.setItem("folded", JSON.stringify([...this.folded]));
    cx.notify();
  }

  toggleRow(id, cx) {
    this.expanded = this.expanded === id ? null : id;
    cx.notify();
  }

  goTo(space) {
    run("space.select", { id: space.id });
  }

  canRequeue(check) {
    return source.commands.includes("requeue") && check.canRequeue === true && REQUEUEABLE.has(check.state);
  }

  requeue(pr, check, cx) {
    if (this.requeuing || !source.entry) return;
    const key = `${pr.id}/${check.id}`;
    const entry = source.entry;
    this.requeuing = key;
    this.requeueError = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        await ask(entry, ["requeue", pr.id, check.id]);
        await cx.sleep(REQUEUE_SETTLE_MS);
        const body = await ask(entry, ["pr", pr.id, "--refresh"]);
        if (body.pr !== undefined) this.patchPr(pr.id, body.pr);
      } catch (e) {
        this.requeueError = { key, message: e?.message ?? String(e) };
      } finally {
        this.requeuing = null;
        this.nextAt = Date.now() + this.interval();
        cx.notify();
      }
    });
  }

  // Swaps one PR in the shown data; null drops it (no longer open).
  patchPr(id, fresh) {
    if (!this.data) return;
    const swap = list => list.flatMap(p => (p.id !== id ? [p] : fresh ? [fresh] : []));
    this.data = { ...this.data, sections: this.data.sections.map(s => ({ ...s, prs: swap(s.prs) })) };
    localStorage.setItem("last", JSON.stringify(this.data));
  }

  copyBranch(pr, cx) {
    cx.write_to_clipboard(pr.sourceBranch);
    const copied = this.copied = { key: pr.key };
    cx.timer.after(COPIED_MS, cx => {
      if (this.copied !== copied) return;
      this.copied = null;
      cx.notify();
    });
    cx.notify();
  }

  iconButton(t, id, icon, label, onClick) {
    return div().id(id).p(4).rounded(5).flex_none().text_color(t.dim).cursor_pointer()
      .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(label)
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(svg(icon).size(14));
  }

  // A labeled button for the expanded row. `primary` is the action most likely wanted.
  action(t, id, icon, label, onClick, primary = false) {
    return h_flex().id(id).h(26).px(9).gap(6).flex_none().items_center().rounded(6).cursor_pointer()
      .text_size(12).font_medium()
      .when(primary, el => el.bg(t.solid).text_color(t.solid_foreground).hover(s => s.opacity(0.9)))
      .when(!primary, el => el.border(1).border_color(t.border).text_color(t.foreground).hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(svg(icon).size(13)).child(label);
  }

  header(t) {
    const data = this.problem?.kind === "notSetUp" ? null : this.data;
    const refresh = this.loading
      ? h_flex().id("prs-refresh").p(4).flex_none().text_color(t.dim).tooltip("Refreshing…")
        .child(svg(`${CHROME}spinner.svg`).size(14).spin(900))
      : this.iconButton(t, "prs-refresh", `${ICON}refresh.svg`, "Refresh", cx => this.refresh(cx, true));
    return h_flex().h(40).flex_none().px(12).gap(8).items_center()
      .child(svg(`${ICON}git-pull-request.svg`).size(15).text_color(t.accent))
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Pull requests"))
      .child(div().flex_1())
      .when(Boolean(data), el => el.child(div().id("prs-stamp").text_size(11).text_color(t.dim)
        .tooltip(this.sample ? "Built-in sample data" : "When the source last fetched")
        .child(this.sample ? "sample" : `as of ${stamp(data.fetchedAt, Date.now())}`)))
      .child(refresh)
      .when(Boolean(data?.allUrl), el => el.child(this.iconButton(t, "prs-open-all", `${ICON}external-link.svg`,
        "Open all pull requests", cx => cx.open_url(data.allUrl))));
  }

  banner(t) {
    const p = this.problem;
    const look = p && PROBLEMS[p.kind];
    if (!look) return null;
    const color = t[look.tone] ?? t.blocked;
    return h_flex().id("prs-problem").mx(12).mt(8).px(8).py(6).gap(7).flex_none().items_start().rounded(6)
      .bg(color + "1f").text_size(11.5)
      .child(svg(`${ICON}alert.svg`).size(13).flex_none().mt(1).text_color(color))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().font_semibold().text_color(color).child(look.title))
        .child(div().text_color(t.foreground).child(p.message))
        .when(Boolean(look.hint), el => el.child(div().text_color(t.dim).child(look.hint))));
  }

  // No source for "prs" on this machine: say where to add one.
  setup(t) {
    const mono = settings().font_family ?? "JetBrains Mono";
    const example = '{\n  "prs": {\n    "on": "<machine>",\n    "command": ["node", "/path/to/maxwell.ts", "prs"]\n  }\n}';
    return v_flex().id("prs-setup").px(14).py(12).gap(8).text_size(12).text_color(t.muted)
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Not set up on this machine"))
      .child(div().child("Pull requests come from a Maxwell source. Add a \"prs\" entry to"))
      .child(div().font_family(mono).text_size(11.5).text_color(t.foreground).child(sourcesPath()))
      .child(div().px(8).py(6).rounded(6).bg(t.raised).font_family(mono).text_size(11).text_color(t.foreground)
        .child(example))
      .child(div().child("\"on\" is optional (omit it for this computer). Use \"command\": \"sample\" for sample data."))
      .child(div().text_color(t.dim).child(this.problem.message));
  }

  stateChip(t, state) {
    const color = t[state.tone] ?? t.dim;
    return h_flex().h(18).px(6).flex_none().items_center().rounded(5)
      .bg(color + "26").text_color(color).text_size(10.5).font_semibold().child(state.label);
  }

  // The space's mark and name, as the sidebar shows them; a click goes there.
  spaceChip(t, pr, space) {
    const letter = [...space.name][0]?.toUpperCase() ?? "?";
    const status = space.status === "idle" ? null : space.status;
    return h_flex().id(`pr-space-${pr.key}`).h(18).pl(2).pr(6).gap(4).flex_none().items_center().rounded(5)
      .bg(t.raised).text_size(11).text_color(t.muted).cursor_pointer()
      .hover(s => s.bg(t.selected).text_color(t.foreground)).tooltip(`Go to ${space.name}`)
      .on_click((_e, cx) => { cx.stop_propagation(); this.goTo(space); })
      .child(h_flex().size(14).flex_none().items_center().justify_center().rounded(4).bg(markFill(t, space))
        .text_size(9).font_bold().text_color("#ffffff").child(letter))
      .child(div().max_w(96).truncate().child(space.name))
      .when(status === "working", el => el.child(svg(`${CHROME}spinner.svg`).size(10).text_color(t.working).spin(900)))
      .when(status === "blocked" || status === "done", el => el.child(div().size(6).rounded_full().bg(t[status])));
  }

  // The required builds' summary as one small icon, with its reason on hover.
  buildIcon(t, pr, summary) {
    const color = t[BUILD_STATES[summary.key].tone] ?? t.dim;
    const slot = h_flex().id(`pr-builds-${pr.key}`).size(14).flex_none().items_center().justify_center()
      .text_color(color).tooltip(summary.tip);
    if (summary.key === "running") return slot.child(svg(`${CHROME}spinner.svg`).size(11).spin(900));
    if (summary.key === "notRun") return slot.child(div().size(8).rounded_full().border(1.5).border_color(color));
    return slot.child(svg(`${CHROME}${summary.key === "passed" ? "check" : "x"}.svg`).size(12));
  }

  dot(t, state) {
    const color = t[state.tone] ?? t.dim;
    const dot = div().size(7).rounded_full();
    const slot = h_flex().w(10).flex_none().items_center().justify_center();
    return state.key === "draft" || state.key === "reviewed" || state.key === "review" && state.tone === "muted"
      ? slot.child(dot.border(1.5).border_color(color))
      : slot.child(dot.bg(color));
  }

  detail(t, label, value) {
    return h_flex().gap(8).items_start().text_size(11.5)
      .child(div().w(68).flex_none().text_color(t.dim).child(label))
      .child(value);
  }

  // Re-queue for one check: a spinner while it runs, disabled while another does.
  requeueButton(t, pr, b, i) {
    const key = `${pr.id}/${b.id}`;
    if (this.requeuing === key) {
      return h_flex().id(`pr-requeue-${pr.key}-${i}`).size(18).flex_none().items_center().justify_center()
        .text_color(t.working).tooltip("Re-queuing…").child(svg(`${CHROME}spinner.svg`).size(11).spin(900));
    }
    const busy = Boolean(this.requeuing);
    return h_flex().id(`pr-requeue-${pr.key}-${i}`).size(18).flex_none().items_center().justify_center().rounded(4)
      .text_color(t.dim).tooltip(busy ? "Another re-queue is running" : "Re-queue this check")
      .when(!busy, el => el.cursor_pointer().hover(s => s.bg(t.selected).text_color(t.foreground)))
      .when(busy, el => el.opacity(0.4))
      .on_click((_e, cx) => { cx.stop_propagation(); this.requeue(pr, b, cx); })
      .child(svg(`${ICON}refresh.svg`).size(11));
  }

  // Every check, required ones first; one with a run opens it.
  builds(t, pr) {
    const sorted = [...pr.checks].sort((a, b) => Number(b.required) - Number(a.required));
    return v_flex().flex_1().min_w(0).gap(2).children(sorted.flatMap((b, i) => {
      const state = BUILD_STATES[b.state] ?? BUILD_STATES.notRun;
      const row = h_flex().id(`pr-build-${pr.key}-${i}`).gap(5).min_w(0).items_center().rounded(4)
        .when(Boolean(b.url), el => el.cursor_pointer().hover(s => s.bg(t.raised)).tooltip("Open this run")
          .on_click((_e, cx) => { cx.stop_propagation(); cx.open_url(b.url); }))
        .child(div().min_w(0).truncate().text_color(t.foreground).child(b.name))
        .child(div().flex_none().text_color(t.dim).child(b.required ? "required" : "optional"))
        .child(div().flex_1())
        .when(this.canRequeue(b), el => el.child(this.requeueButton(t, pr, b, i)))
        .child(div().flex_none().text_color(t[state.tone] ?? t.dim).child(state.text));
      const error = this.requeueError?.key === `${pr.id}/${b.id}` ? this.requeueError.message : null;
      return error ? [row, div().text_size(11).text_color(t.blocked).child(`Re-queue failed: ${error}`)] : [row];
    }));
  }

  details(t, pr, space, mark) {
    const reviewers = pr.reviewers.length
      ? v_flex().flex_1().min_w(0).gap(2).children(pr.reviewers.map(r => {
          const vote = voteOf(r.vote);
          return h_flex().gap(5).min_w(0).items_center()
            .child(div().min_w(0).truncate().text_color(t.foreground).child(r.name))
            .when(r.required, el => el.child(div().flex_none().text_color(t.dim).child("required")))
            .child(div().flex_1())
            .child(div().flex_none().text_color(t[vote.tone] ?? t.dim).child(vote.text));
        }))
      : div().text_color(t.dim).child("None yet");
    const copied = this.copied?.key === pr.key;
    return v_flex().mt(6).pt(8).pl(17).gap(5).border_t(1).border_color(t.border)
      .child(this.detail(t, "Branch", v_flex().flex_1().min_w(0)
        .child(div().min_w(0).truncate().text_color(t.foreground).tooltip(pr.sourceBranch).child(pr.sourceBranch))
        .child(div().text_color(t.dim).child(`→ ${pr.targetBranch}`))))
      .child(this.detail(t, "Reviewers", reviewers))
      .when(Boolean(pr.threads), el => el.child(this.detail(t, "Comments",
        div().text_color(pr.threads.active ? t.working : t.muted)
          .child([
            `${pr.threads.total} thread${pr.threads.total === 1 ? "" : "s"} · ${pr.threads.active} active`,
            ...(!pr.byMe && pr.threads.mine?.replied ? [`${pr.threads.mine.replied} answered you`] : []),
            ...(!pr.byMe && pr.threads.mine?.waiting ? [`${pr.threads.mine.waiting} of yours unanswered`] : []),
          ].join(" · ")))))
      .when(Boolean(pr.checks?.length), el => el.child(this.detail(t, "Checks", this.builds(t, pr))))
      .when(pr.conflicts, el => el.child(this.detail(t, "Merge",
        div().text_color(t.blocked).child("Conflicts with the target branch"))))
      .child(h_flex().mt(4).gap(6).flex_wrap()
        .when(Boolean(space), el => el.child(this.action(t, `pr-go-${pr.key}`, `${CHROME}terminal.svg`, "Go to space",
          () => this.goTo(space), true)))
        .child(this.action(t, `pr-open-${pr.key}`, `${ICON}external-link.svg`, "Open in browser",
          cx => cx.open_url(pr.url), !space))
        .child(this.action(t, `pr-copy-${pr.key}`, copied ? `${CHROME}check.svg` : `${CHROME}git-branch.svg`,
          copied ? "Copied" : "Copy branch", cx => this.copyBranch(pr, cx)))
        .when(!pr.byMe && mark !== "reviewed", el => el.child(this.action(t, `pr-mark-${pr.key}`, `${CHROME}check.svg`,
          "Mark reviewed", cx => this.markReviewed(pr, cx))))
        .when(!pr.byMe && Boolean(mark), el => el.child(this.action(t, `pr-unmark-${pr.key}`, `${CHROME}x.svg`,
          "Unmark", cx => this.unmark(pr, cx)))));
  }

  row(t, pr, now, all) {
    const mine = pr.byMe;
    const mark = this.markOf(pr);
    const state = stateOf(pr, mine, mark);
    const builds = buildsOf(pr);
    const space = spaceFor(pr, all);
    const open = this.expanded === pr.key;
    const { text: ago, days } = age(pr.createdAt, now);
    const meta = [pr.repo, `!${pr.id}`, ...(mine ? [] : [pr.author.split(" ")[0]]),
      ...(DEFAULT_TARGETS.has(pr.targetBranch) ? [] : [`→ ${pr.targetBranch}`])].join(" · ");
    return v_flex().id(`pr-${pr.key}`).flex_none().px(8).py(6).gap(3).rounded(7).cursor_pointer()
      .when(open, el => el.bg(t.hover)).when(!open, el => el.hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => this.toggleRow(pr.key, cx))
      .child(h_flex().gap(7).items_center()
        .child(this.dot(t, state))
        .child(div().flex_1().min_w(0).text_size(13).when(!open, el => el.truncate())
          .text_color(pr.draft || state.key === "reviewed" ? t.muted : t.foreground).child(pr.title.trim()))
        .child(div().flex_none().self_start().text_size(11.5)
          .text_color(days >= STALE_DAYS ? t.ansi3 : t.dim).child(ago)))
      .child(h_flex().pl(17).gap(6).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(meta))
        .when(Boolean(space), el => el.child(this.spaceChip(t, pr, space)))
        .when(Boolean(pr.threads?.total) && state.key !== "comments", el => el.child(h_flex().gap(3).flex_none().items_center()
          .text_size(11).text_color(t.dim)
          .child(svg(`${ICON}message.svg`).size(11)).child(String(pr.threads.total))))
        .when(Boolean(builds), el => el.child(this.buildIcon(t, pr, builds)))
        .child(this.stateChip(t, state)))
      .when(open, el => el.child(this.details(t, pr, space, mark)));
  }

  section(t, { id, title, empty, truncated, prs: list }, now, all) {
    const open = !this.folded.has(id);
    // Review and builds each get their own dot, so a red one always means a failing build.
    // The review dot takes my color when one of my own PRs needs me.
    const attention = list.filter(pr => needsAction(pr, this.markOf(pr)));
    const forMe = attention.some(pr => pr.byMe);
    const failing = list.some(pr => buildsOf(pr)?.key === "failed");
    const header = h_flex().id(`prs-section-${id}`).mt(4).h(26).px(8).gap(7).flex_none().items_center()
      .text_size(11.5).rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => this.toggleSection(id, cx))
      .child(div().font_medium().text_color(t.muted).child(title))
      .child(div().text_color(t.dim).child(truncated ? `${list.length}+` : String(list.length)))
      .child(div().flex_1())
      .when(!open && attention.length > 0, el => el.child(div().id(`prs-review-dot-${id}`).size(6).rounded_full()
        .bg(forMe ? t.working : t.accent).tooltip("Review needs action")))
      .when(!open && failing, el => el.child(div().id(`prs-build-dot-${id}`).size(6).rounded_full()
        .bg(t.blocked).tooltip("A required check failed")))
      .child(svg(`${CHROME}chevron-${open ? "down" : "right"}.svg`).size(13).text_color(t.dim));
    if (!open) return [header];
    if (!list.length) return [header, div().px(25).py(4).text_size(12).text_color(t.dim).child(empty ?? "Nothing here.")];
    // Newest first, with the ones you reviewed (and unchanged since) at the bottom.
    const resting = pr => Number(this.markOf(pr) === "reviewed");
    const sorted = [...list].sort((a, b) => resting(a) - resting(b) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const rows = sorted.map(pr => this.row(t, { ...pr, key: `${id}:${pr.id}` }, now, all));
    const more = truncated ? [div().px(25).py(4).text_size(11.5).text_color(t.dim).child("More matched than the source returns.")] : [];
    return [header, ...rows, ...more];
  }

  body(t) {
    if (this.problem?.kind === "notSetUp") return [this.setup(t)];
    const data = this.data;
    if (!data) {
      const text = this.loading ? "Loading…" : this.problem ? "Nothing to show yet." : "";
      return [div().px(14).py(10).text_size(12).text_color(t.dim).child(text)];
    }
    const now = Date.now();
    const all = spaces();
    if (!data.sections.length) return [div().px(14).py(10).text_size(12).text_color(t.dim).child("The source defines no sections.")];
    return data.sections.flatMap(s => this.section(t, s, now, all));
  }

  render() {
    const t = theme();
    const banner = this.banner(t);
    return v_flex().size_full().min_h(0).text_color(t.foreground)
      .child(this.header(t))
      .child(div().h(1).flex_none().mx(12).bg(t.border))
      .when(Boolean(banner), el => el.child(banner))
      .child(v_flex().id("prs-list").flex_1().min_h(0).px(6).pb(8)
        .overflow_y_scrollbar().mode("hover")
        .children(this.body(t)));
  }
}
