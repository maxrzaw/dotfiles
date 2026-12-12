// Work board panel: a kanban board from the Maxwell source named "work" in
// ~/.config/maxwell/sources.json (see herdr-app/maxwell-contract.md), drawn for
// a narrow side panel: each column is a collapsible section. The source decides
// the boards, columns, badges and what needs attention; the panel only draws.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, layout, layoutOptions, run, settings, shared, spaces, theme, window } from "herdr";
import { SourceError, call, readEntry, sourcesPath } from "./source.js";
import { sample } from "./sample.js";

const ICON = "mods/dotfiles-work/";
const CHROME = "mods/workspace-chrome/";
const COPIED_MS = 1500;

// Polling while the panel is showing. Failures retry after RETRY_MS, then every POLL_MS.
const TICK_MS = 5000;
const POLL_MS = 300000;
const RETRY_MS = 60000;
// Herdr refused to start the call because too many are running: try again soon.
const BUSY_RETRY_MS = 10000;
// A panel mounted again within this of the last call shows that call's data.
const REOPEN_GAP_MS = 30000;

const ask = (entry, args) => call(entry, args, sample);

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
  return !panel.hidden && body.active === "work";
}

/** True when a list response has the fields the panel reads. */
function isBoardList(body) {
  return typeof body?.fetchedAt === "string" && Array.isArray(body.boards)
    && body.boards.every(b => typeof b?.id === "string" && typeof b.title === "string" && Array.isArray(b.columns)
      && b.columns.every(c => typeof c?.id === "string" && typeof c.title === "string" && Array.isArray(c.cards)
        && c.cards.every(card => typeof card?.id === "string" && typeof card.title === "string")));
}

// Attention, most urgent first. Only high and normal call for action.
const LEVELS = {
  high: { rank: 3, tone: "blocked", label: "High", counts: true },
  normal: { rank: 2, tone: "accent", label: "Normal", counts: true },
  low: { rank: 1, tone: "dim", label: "Low", counts: false },
};
const levelOf = card => LEVELS[card.attention?.level] ?? null;

/** The most urgent card's level in a list, or null; low only when `withLow`. */
function mostUrgent(cards, withLow = false) {
  let best = null;
  for (const card of cards) {
    const level = levelOf(card);
    if (level && (withLow || level.counts) && (!best || level.rank > best.rank)) best = level;
  }
  return best;
}

const BADGE_TONES = { blocked: "blocked", warning: "ansi3", info: "accent", muted: "dim" };
const PR_STATES = { active: "Open", draft: "Draft", completed: "Merged", abandoned: "Abandoned" };

/** "1 open · 2 merged" for the card row; abandoned PRs don't count. */
export function prSummary(prs) {
  const list = Array.isArray(prs) ? prs.filter(p => p && p.state !== "abandoned") : [];
  const open = list.filter(p => p.state === "active" || p.state === "draft").length;
  const merged = list.filter(p => p.state === "completed").length;
  const other = list.length - open - merged;
  const parts = [
    ...(open ? [`${open} open`] : []),
    ...(merged ? [`${merged} merged`] : []),
    ...(other ? [`${other} PR${other === 1 ? "" : "s"}`] : []),
  ];
  return parts.length ? { text: parts.join(" · "), open } : null;
}

// The first space checked out on one of the card's branches.
function spaceFor(card, list) {
  const branches = new Set(card.branches ?? []);
  return list.find(s => s.branch && branches.has(s.branch)) ?? null;
}

function age(iso, now) {
  const ms = now - Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const days = Math.floor(ms / 86400000);
  if (days < 1) return "<1d";
  if (days < 60) return `${days}d`;
  return `${Math.floor(days / 30)}mo`;
}

/** "3 days left", "Ends today", "Ended" for a period with an end date. */
function remaining(period, now) {
  const end = Date.parse(period?.end ?? "");
  if (Number.isNaN(end)) return null;
  const days = Math.ceil((end - now) / 86400000);
  if (days < 0) return "Ended";
  if (days === 0) return "Ends today";
  return `${days} day${days === 1 ? "" : "s"} left`;
}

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
    return isBoardList(body) ? body : null;
  } catch { return null; }
}

function loadJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback; }
  catch { return fallback; }
}

// Shared by every instance of the panel: Herdr can mount the block again while
// an earlier call is still running, and the new one should join that call.
const source = { inflight: null };
const calledAt = () => Number(localStorage.getItem("calledAt") ?? 0);

function fetchBoards(force) {
  source.inflight ??= (async () => {
    try {
      const entry = await readEntry("work");
      const body = await ask(entry, ["list", ...(force ? ["--refresh"] : [])]);
      if (!isBoardList(body)) throw new SourceError("invalid", "The source's list response is missing fields this panel needs");
      return { entry, body };
    } finally {
      source.inflight = null;
      localStorage.setItem("calledAt", String(Date.now()));
    }
  })();
  return source.inflight;
}

export default class WorkBoard extends View {
  init(_props, cx) {
    this.expanded = null;
    this.copied = null;
    // Folding per board/column; a column not listed folds when it is done.
    this.folded = loadJson("folded", {});
    this.boardId = localStorage.getItem("board");
    this.onlyMine = localStorage.getItem("onlyMine") === "true";
    this.data = loadLast();
    this.problem = null;
    this.sample = false;
    this.loading = false;
    this.failures = 0;
    this.nextAt = calledAt() + REOPEN_GAP_MS;
    this.shown = false;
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
    if (!this.problem) return POLL_MS;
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
        const { entry, body } = await fetchBoards(force);
        this.sample = entry.command === "sample";
        this.data = body;
        localStorage.setItem("last", JSON.stringify(body));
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

  /** The chosen board, or the first when the choice is gone. */
  board() {
    const boards = this.data?.boards ?? [];
    return boards.find(b => b.id === this.boardId) ?? boards[0] ?? null;
  }

  selectBoard(id, cx) {
    this.boardId = id;
    this.expanded = null;
    localStorage.setItem("board", id);
    cx.notify();
  }

  isFolded(board, column) {
    const saved = this.folded[`${board.id}/${column.id}`];
    return typeof saved === "boolean" ? saved : column.done === true;
  }

  toggleColumn(board, column, cx) {
    this.folded[`${board.id}/${column.id}`] = !this.isFolded(board, column);
    localStorage.setItem("folded", JSON.stringify(this.folded));
    cx.notify();
  }

  toggleMine(cx) {
    this.onlyMine = !this.onlyMine;
    localStorage.setItem("onlyMine", String(this.onlyMine));
    cx.notify();
  }

  /** The column's cards under the "just mine" filter. */
  visibleCards(column) {
    return this.onlyMine ? column.cards.filter(c => c.assignedToMe === true) : column.cards;
  }

  toggleCard(key, cx) {
    this.expanded = this.expanded === key ? null : key;
    cx.notify();
  }

  goTo(space) {
    run("space.select", { id: space.id });
  }

  copyId(card, key, cx) {
    cx.write_to_clipboard(card.id);
    const copied = this.copied = { key };
    cx.timer.after(COPIED_MS, cx => {
      if (this.copied !== copied) return;
      this.copied = null;
      cx.notify();
    });
    cx.notify();
  }

  iconButton(t, id, icon, label, onClick, active = false) {
    return div().id(id).p(4).rounded(5).flex_none().cursor_pointer()
      .text_color(active ? t.accent : t.dim)
      .when(active, el => el.bg(t.accent + "22"))
      .hover(s => s.bg(t.hover).text_color(active ? t.accent : t.foreground)).tooltip(label)
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(svg(icon).size(14));
  }

  action(t, id, icon, label, onClick, primary = false) {
    return h_flex().id(id).h(26).px(9).gap(6).flex_none().items_center().rounded(6).cursor_pointer()
      .text_size(12).font_medium()
      .when(primary, el => el.bg(t.solid).text_color(t.solid_foreground).hover(s => s.opacity(0.9)))
      .when(!primary, el => el.border(1).border_color(t.border).text_color(t.foreground).hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(svg(icon).size(13)).child(label);
  }

  header(t, board) {
    const data = this.problem?.kind === "notSetUp" ? null : this.data;
    const mineAvailable = Boolean(board?.columns.some(c => c.cards.some(card => card.assignedToMe === true)));
    const refresh = this.loading
      ? h_flex().id("work-refresh").p(4).flex_none().text_color(t.dim).tooltip("Refreshing…")
        .child(svg(`${CHROME}spinner.svg`).size(14).spin(900))
      : this.iconButton(t, "work-refresh", `${ICON}refresh.svg`, "Refresh", cx => this.refresh(cx, true));
    return h_flex().h(40).flex_none().px(12).gap(6).items_center()
      .child(svg(`${ICON}kanban.svg`).size(15).flex_none().text_color(t.accent))
      .child(div().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(board?.title ?? "Work"))
      .child(div().flex_1())
      .when(Boolean(data), el => el.child(div().id("work-stamp").flex_none().text_size(11).text_color(t.dim)
        .tooltip(this.sample ? "Built-in sample data" : "When the source last fetched")
        .child(this.sample ? "sample" : stamp(data.fetchedAt, Date.now()))))
      .when(mineAvailable, el => el.child(this.iconButton(t, "work-mine", `${ICON}user.svg`,
        this.onlyMine ? "Showing only mine" : "Show only mine", cx => this.toggleMine(cx), this.onlyMine)))
      .child(refresh)
      .when(Boolean(board?.url), el => el.child(this.iconButton(t, "work-open-board", `${ICON}external-link.svg`,
        "Open the board", cx => cx.open_url(board.url))));
  }

  // One pill per board, when there is more than one.
  switcher(t, board) {
    const boards = this.data?.boards ?? [];
    if (boards.length < 2) return null;
    return h_flex().id("work-boards").px(12).pb(6).gap(4).flex_wrap().flex_none()
      .children(boards.map(b => {
        const chosen = b.id === board?.id;
        const urgent = chosen ? null : mostUrgent(b.columns.flatMap(c => c.cards));
        return h_flex().id(`work-board-${b.id}`).h(22).px(8).gap(5).items_center().rounded(11).cursor_pointer()
          .text_size(11.5).font_medium()
          .when(chosen, el => el.bg(t.selected).text_color(t.foreground))
          .when(!chosen, el => el.text_color(t.muted).hover(s => s.bg(t.hover)))
          .on_click((_e, cx) => this.selectBoard(b.id, cx))
          .child(b.title)
          .when(Boolean(urgent), el => el.child(div().size(6).rounded_full().bg(t[urgent.tone] ?? t.accent)));
      }));
  }

  // The board's period, such as the sprint and how long it has left.
  periodLine(t, board) {
    const period = board?.period;
    if (!period?.title) return null;
    const left = remaining(period, Date.now());
    return h_flex().px(12).pb(6).gap(6).flex_none().text_size(11.5)
      .child(div().text_color(t.muted).child(period.title))
      .when(Boolean(left), el => el.child(div().text_color(left === "Ended" ? t.ansi3 : t.dim).child(`· ${left}`)));
  }

  banner(t) {
    const p = this.problem;
    const look = p && PROBLEMS[p.kind];
    if (!look) return null;
    const color = t[look.tone] ?? t.blocked;
    return h_flex().id("work-problem").mx(12).mt(8).px(8).py(6).gap(7).flex_none().items_start().rounded(6)
      .bg(color + "1f").text_size(11.5)
      .child(svg(`${ICON}alert.svg`).size(13).flex_none().mt(1).text_color(color))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().font_semibold().text_color(color).child(look.title))
        .child(div().text_color(t.foreground).child(p.message))
        .when(Boolean(look.hint), el => el.child(div().text_color(t.dim).child(look.hint))));
  }

  setup(t) {
    const mono = settings().font_family ?? "JetBrains Mono";
    const example = '{\n  "work": {\n    "on": "<machine>",\n    "command": ["node", "/path/to/maxwell.ts", "work"]\n  }\n}';
    return v_flex().id("work-setup").px(14).py(12).gap(8).text_size(12).text_color(t.muted)
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Not set up on this machine"))
      .child(div().child("The board comes from a Maxwell source. Add a \"work\" entry to"))
      .child(div().font_family(mono).text_size(11.5).text_color(t.foreground).child(sourcesPath()))
      .child(div().px(8).py(6).rounded(6).bg(t.raised).font_family(mono).text_size(11).text_color(t.foreground)
        .child(example))
      .child(div().child("\"on\" is optional (omit it for this computer). Use \"command\": \"sample\" for sample data."))
      .child(div().text_color(t.dim).child(this.problem.message));
  }

  // The attention dot, or on your own cards a person icon in the dot's color.
  dot(t, card, key) {
    const level = levelOf(card);
    const slot = h_flex().w(10).flex_none().items_center().justify_center();
    if (card.assignedToMe === true) {
      const color = level?.counts ? t[level.tone] ?? t.foreground : t.foreground;
      return slot.id(`work-mine-${key}`).tooltip(level ? `Assigned to you · ${level.label} attention` : "Assigned to you")
        .child(svg(`${ICON}user.svg`).size(11).text_color(color));
    }
    if (!level) return slot;
    return slot.child(div().size(7).rounded_full().bg(t[level.tone] ?? t.dim));
  }

  status(t, card, key) {
    const color = t[BADGE_TONES[card.status.tone] ?? "dim"] ?? t.dim;
    return h_flex().id(`work-status-${key}`).h(18).px(6).flex_none().items_center().rounded(5)
      .bg(color + "26").text_color(color).text_size(10.5).font_semibold().child(card.status.text);
  }

  badge(t, b, i, key) {
    const color = t[BADGE_TONES[b.tone] ?? "dim"] ?? t.dim;
    return h_flex().id(`work-badge-${key}-${i}`).h(17).px(5).flex_none().items_center().rounded(4)
      .bg(color + "22").text_color(color).text_size(10.5).font_medium().child(b.text);
  }

  prChip(t, card, key) {
    const summary = prSummary(card.prs);
    const color = summary.open ? t.accent : t.dim;
    const tip = card.prs.filter(p => p?.state !== "abandoned")
      .map(p => (PR_STATES[p.state] ? `${PR_STATES[p.state]}: ` : "") + p.title).join("\n");
    return h_flex().id(`work-prs-${key}`).h(18).px(6).flex_none().items_center().rounded(5)
      .bg(color + "1f").text_color(color).text_size(10.5).font_medium().tooltip(tip).child(summary.text);
  }

  spaceChip(t, key, space) {
    const letter = [...space.name][0]?.toUpperCase() ?? "?";
    return h_flex().id(`work-space-${key}`).h(18).pl(2).pr(6).gap(4).flex_none().items_center().rounded(5)
      .bg(t.raised).text_size(11).text_color(t.muted).cursor_pointer()
      .hover(s => s.bg(t.selected).text_color(t.foreground)).tooltip(`Go to ${space.name}`)
      .on_click((_e, cx) => { cx.stop_propagation(); this.goTo(space); })
      .child(h_flex().size(14).flex_none().items_center().justify_center().rounded(4).bg(markFill(t, space))
        .text_size(9).font_bold().text_color("#ffffff").child(letter))
      .child(div().max_w(96).truncate().child(space.name));
  }

  detail(t, label, value) {
    return h_flex().gap(8).items_start().text_size(11.5)
      .child(div().w(68).flex_none().text_color(t.dim).child(label))
      .child(value);
  }

  link(t, id, text, url) {
    return div().id(id).min_w(0).truncate().text_color(t.foreground)
      .when(Boolean(url), el => el.cursor_pointer().hover(s => s.text_color(t.accent)).tooltip("Open")
        .on_click((_e, cx) => { cx.stop_propagation(); cx.open_url(url); }))
      .child(text);
  }

  details(t, card, key, space) {
    const level = levelOf(card);
    const copied = this.copied?.key === key;
    return v_flex().mt(6).pt(8).pl(17).gap(5).border_t(1).border_color(t.border)
      .when(Boolean(level), el => el.child(this.detail(t, "Attention",
        div().flex_1().min_w(0).text_color(t[level.tone] ?? t.foreground)
          .child(card.attention.reason ? `${level.label}: ${card.attention.reason}` : level.label))))
      .when(Boolean(card.type?.name), el => el.child(this.detail(t, "Type", div().text_color(t.foreground).child(card.type.name))))
      .child(this.detail(t, "Assignee", div().text_color(card.assignee ? t.foreground : t.dim).child(card.assignee ?? "Unassigned")))
      .when(card.estimate != null, el => el.child(this.detail(t, "Estimate", div().text_color(t.foreground).child(String(card.estimate)))))
      .when(Boolean(card.parent?.title), el => el.child(this.detail(t, "Parent",
        this.link(t, `work-parent-${key}`, card.parent.title, card.parent.url))))
      .when(Boolean(card.branches?.length), el => el.child(this.detail(t, "Branches",
        v_flex().flex_1().min_w(0).children(card.branches.map(b => div().min_w(0).truncate().text_color(t.foreground).tooltip(b).child(b))))))
      .when(Boolean(card.prs?.length), el => el.child(this.detail(t, "PRs",
        v_flex().flex_1().min_w(0).gap(2).children(card.prs.map((pr, i) => h_flex().gap(6).min_w(0).items_center()
          .child(div().flex_1().min_w(0).child(this.link(t, `work-pr-${key}-${i}`, pr.title, pr.url)))
          .when(Boolean(PR_STATES[pr.state]), el => el.child(div().flex_none().text_color(t.dim).child(PR_STATES[pr.state]))))))))
      .child(h_flex().mt(4).gap(6).flex_wrap()
        .when(Boolean(space), el => el.child(this.action(t, `work-go-${key}`, `${CHROME}terminal.svg`, "Go to space",
          () => this.goTo(space), true)))
        .when(Boolean(card.url), el => el.child(this.action(t, `work-open-${key}`, `${ICON}external-link.svg`, "Open in browser",
          cx => cx.open_url(card.url), !space)))
        .child(this.action(t, `work-copy-${key}`, copied ? `${CHROME}check.svg` : `${CHROME}file-text.svg`,
          copied ? "Copied" : "Copy id", cx => this.copyId(card, key, cx))));
  }

  card(t, board, card, now, all) {
    const key = `${board.id}:${card.id}`;
    const open = this.expanded === key;
    const level = levelOf(card);
    const space = spaceFor(card, all);
    const since = card.columnSince ? age(card.columnSince, now) : null;
    const first = card.assignee?.split(" ")[0];
    const meta = [`#${card.id}`, ...(first ? [first] : []), ...(card.estimate != null ? [`${card.estimate} pts`] : [])].join(" · ");
    return v_flex().id(`work-card-${key}`).flex_none().px(8).py(6).gap(3).rounded(7).cursor_pointer()
      .when(open, el => el.bg(t.hover)).when(!open, el => el.hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => this.toggleCard(key, cx))
      .child(h_flex().gap(7).items_center()
        .child(this.dot(t, card, key))
        .when(Boolean(card.type?.color), el => el.child(div().w(3).h(14).flex_none().rounded(2).bg(card.type.color)))
        .child(div().flex_1().min_w(0).text_size(13).when(!open, el => el.truncate())
          .text_color(t.foreground).child(card.title.trim()))
        .when(Boolean(since), el => el.child(div().flex_none().self_start().text_size(11.5).text_color(t.dim)
          .tooltip("In this column").child(since))))
      // High attention says why on the card itself; the others say it on hover.
      .when(level?.rank === 3 && Boolean(card.attention.reason), el => el.child(div().pl(17).text_size(11.5)
        .text_color(t[level.tone] ?? t.foreground).child(card.attention.reason)))
      .child(h_flex().pl(17).gap(5).items_center()
        .child(div().id(`work-meta-${key}`).flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim)
          .when(Boolean(level && level.rank < 3 && card.attention.reason), el => el.tooltip(card.attention.reason))
          .child(meta))
        .children((card.badges ?? []).filter(b => typeof b?.text === "string").map((b, i) => this.badge(t, b, i, key)))
        .when(Boolean(prSummary(card.prs)), el => el.child(this.prChip(t, card, key)))
        .when(Boolean(space), el => el.child(this.spaceChip(t, key, space)))
        .when(typeof card.status?.text === "string", el => el.child(this.status(t, card, key))))
      .when(open, el => el.child(this.details(t, card, key, space)));
  }

  column(t, board, column, now, all) {
    const folded = this.isFolded(board, column);
    const cards = this.visibleCards(column);
    const total = this.onlyMine ? cards.length : column.total ?? column.cards.length;
    const over = typeof column.limit === "number" && total > column.limit;
    const urgent = folded ? mostUrgent(cards) : null;
    const header = h_flex().id(`work-column-${board.id}-${column.id}`).mt(4).h(26).px(8).gap(7).flex_none().items_center()
      .text_size(11.5).rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => this.toggleColumn(board, column, cx))
      .child(div().font_medium().text_color(t.muted).child(column.title))
      .child(div().id(`work-count-${board.id}-${column.id}`).text_color(over ? t.ansi3 : t.dim)
        .when(over, el => el.tooltip(`Over its limit of ${column.limit}`))
        .child(typeof column.limit === "number" && !this.onlyMine ? `${total}/${column.limit}` : String(total)))
      .child(div().flex_1())
      .when(Boolean(urgent), el => el.child(div().id(`work-dot-${board.id}-${column.id}`).size(6).rounded_full()
        .bg(t[urgent.tone] ?? t.accent).tooltip(`${urgent.label} attention inside`)))
      .child(svg(`${CHROME}chevron-${folded ? "right" : "down"}.svg`).size(13).text_color(t.dim));
    if (folded) return [header];
    if (!cards.length) {
      return [header, div().px(25).py(4).text_size(12).text_color(t.dim).child(this.onlyMine ? "None of yours." : "Empty.")];
    }
    const rows = cards.map(card => this.card(t, board, card, now, all));
    const hidden = this.onlyMine ? 0 : (column.total ?? cards.length) - cards.length;
    const more = hidden > 0 ? [div().px(25).py(4).text_size(11.5).text_color(t.dim).child(`${hidden} more on the board.`)] : [];
    return [header, ...rows, ...more];
  }

  body(t, board) {
    if (this.problem?.kind === "notSetUp") return [this.setup(t)];
    if (!this.data) {
      const text = this.loading ? "Loading…" : this.problem ? "Nothing to show yet." : "";
      return [div().px(14).py(10).text_size(12).text_color(t.dim).child(text)];
    }
    if (!board) return [div().px(14).py(10).text_size(12).text_color(t.dim).child("The source defines no boards.")];
    const now = Date.now();
    const all = spaces();
    return board.columns.flatMap(c => this.column(t, board, c, now, all));
  }

  render() {
    const t = theme();
    const board = this.problem?.kind === "notSetUp" ? null : this.board();
    const banner = this.banner(t);
    const switcher = board ? this.switcher(t, board) : null;
    const period = board ? this.periodLine(t, board) : null;
    return v_flex().size_full().min_h(0).text_color(t.foreground)
      .child(this.header(t, board))
      .when(Boolean(switcher), el => el.child(switcher))
      .when(Boolean(period), el => el.child(period))
      .child(div().h(1).flex_none().mx(12).bg(t.border))
      .when(Boolean(banner), el => el.child(banner))
      .child(v_flex().id("work-list").flex_1().min_h(0).px(6).pb(8)
        .overflow_y_scrollbar().mode("hover")
        .children(this.body(t, board)));
  }
}
