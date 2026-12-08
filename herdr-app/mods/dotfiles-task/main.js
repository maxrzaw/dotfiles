// New task space: the app-side replacement for the TUI's `herdr-task`.
// Makes a space on a machine with four tabs: agent, editor, lazygit, shell.
//
// A short wizard, one question per screen: Machine -> Name -> Folder.
// The Machine step is skipped when there is only one machine (or props.machine
// is given), so no machine name lives in this file.
//
// Keys: Machine: Up/Down move, 1-9 or Enter pick. Name: Enter goes on. Folder:
// matching folders show as you type; Up/Down choose one and Enter fills it in,
// Enter with none chosen creates the space. Esc goes back a step; on the first
// step it cancels. Clicking a machine or a folder works too. (Tab is not used:
// it belongs to the window and moves focus out of the text box.)
//
// props (optional): { machine: "<hc machine>" | "" (this computer), agent: "claude" }
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, focused, home, machines, props, closeOverlay, spaces, theme } from "herdr";

const MAX_HINTS = 8;

const TABS = (agent) => [
  { name: "agent", argv: [agent] },
  { name: "editor", argv: ["nvim"] },
  { name: "lazygit", argv: ["lazygit"] },
  { name: "shell", argv: null },
];

// `herdr-app do` prints what it made as JSON, or { error } and exits 1.
async function app(args) {
  const r = await exec("herdr-app", ["do", ...args]);
  let out;
  try { out = JSON.parse(r.stdout); } catch { out = { error: r.stdout || r.stderr || "no output" }; }
  if (out.error) throw new Error(out.error);
  return out;
}

// "" is this computer. Its paths are Windows ones when its home is.
const windowsLocal = (machine) => machine === "" && /^[A-Za-z]:|\\/.test(home());

// A machine's $HOME, asked of the machine once per dialog and then remembered.
function homeOf(machine, homes) {
  if (machine === "") return Promise.resolve(home()); // the app knows its own
  if (!homes.has(machine)) {
    homes.set(machine, exec("sh", ["-c", 'printf %s "$HOME"'], { on: machine }).then((r) => r.stdout.trim()));
  }
  return homes.get(machine);
}

// The app passes --folder through as-is, so a literal "~" fails to start a
// terminal. Resolve it against the target machine's own $HOME.
async function expandHome(folder, machine, homes) {
  if (folder !== "~" && !folder.startsWith("~/")) return folder;
  const root = await homeOf(machine, homes);
  if (!root) throw new Error(`could not resolve ~ on ${machine || "this computer"}`);
  return root.replace(/[\\/]+$/, "") + folder.slice(1);
}

// Every sub-folder name of `dir` (dot-folders too), read on that machine. One
// listing serves every prefix typed under it; matching() narrows it locally.
// The local Windows machine has no sh, so it asks PowerShell instead.
async function listAll(dir, machine) {
  let out;
  if (windowsLocal(machine)) {
    const ps = "& { param($d) Get-ChildItem -LiteralPath $d -Directory -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.Name } }";
    out = (await exec("pwsh", ["-NoProfile", "-Command", ps, dir])).stdout;
  } else {
    // An unmatched glob stays literal, so test that each hit is a directory.
    const sh = 'cd "$1" 2>/dev/null && for d in */ .[!.]*/; do [ -d "$d" ] && echo "${d%/}"; done';
    out = (await exec("sh", ["-c", sh, "_", dir], { on: machine || null })).stdout;
  }
  return out.split(/\r?\n/).filter(Boolean).sort();
}

// The names that continue `partial`. Dot-folders only when it starts with a dot,
// as a shell glob does; case is ignored on Windows only.
function matching(names, partial, ignoreCase) {
  const p = ignoreCase ? partial.toLowerCase() : partial;
  return names.filter((n) => (partial.startsWith(".") || !n.startsWith("."))
    && (ignoreCase ? n.toLowerCase() : n).startsWith(p));
}

export default class TaskSpace extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.agent = p.agent ?? "claude";
    this.busy = false;
    this.error = "";
    this.cursor = 0;

    // "" is this computer (herdr's own convention for --machine).
    this.choices = machines()
      .filter((m) => m.layout !== "unavailable")
      .map((m) => ({ label: m.name ?? "This computer", value: m.name ?? "" }));
    this.machine = p.machine ?? (this.choices.length === 1 ? this.choices[0].value : undefined);
    // Nothing to choose, so the first screen is Name.
    this.skipMachine = this.machine !== undefined;

    this.name = InputState.new({ value: "" });
    this.folder = InputState.new({ value: "" });
    this.name.on("submit", (_e, cx) => this.next(cx));
    this.folder.on("submit", (_e, cx) => this.next(cx));
    this.name.on("change", (_e, cx) => { this.error = ""; cx.notify(); });

    // Folder suggestions. Listings are kept per folder for this dialog's life
    // (`dirs`), so typing under a folder never asks the machine again.
    this.homes = new Map();   // machine -> Promise<$HOME>
    this.dirs = new Map();    // typed folder head -> sub-folder names
    this.loading = new Map(); // typed folder head -> Promise<names>
    this.hints = [];
    this.hintHead = "";
    this.hintAt = -1;
    this.seq = 0;
    this.folder.on("change", (_e, cx) => {
      this.error = "";
      this.hintAt = -1;
      this.refreshHints(cx);
      cx.notify();
    });
    this.handle = cx.focus_handle();

    this.step = this.skipMachine ? "name" : "machine";
    this.focusStep();
    cx.timer.after(300, () => this.focusStep());
  }

  close() { closeOverlay(props().overlay); }

  focusStep() {
    if (this.step === "machine") this.handle.focus();
    else if (this.step === "name") this.name.focus();
    else this.folder.focus();
  }

  goto(step, cx) {
    this.step = step;
    this.error = "";
    this.hints = [];
    this.hintAt = -1;
    if (step === "folder") this.refreshHints(cx, this.prefill());
    this.focusStep();
    cx.notify();
  }

  // Start in the focused space's folder when it is on the chosen machine.
  // Returns the field's text afterwards, so the caller need not read it back.
  prefill() {
    const current = this.folder.value();
    if (current !== "") return current;
    const f = focused();
    const here = spaces().find((s) => s.id === f?.space);
    const text = here && (here.machine ?? "") === this.machine ? (here.folder ?? "") : "";
    if (text) this.folder.set_value(text);
    return text;
  }

  // Work out the suggestions for what is typed. Only absolute or ~ paths: a bare
  // word is relative to nothing we know. `text` is passed by callers that just
  // set the field from code, which does not fire the change event typing does.
  // A folder's contents show once its slash is typed (~/dotfiles/); without the
  // slash this shows folders whose names start with what is typed.
  refreshHints(cx, text = this.folder.value()) {
    const seq = ++this.seq;
    const slash = Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\"));
    const rooted = text.startsWith("/") || text.startsWith("~") || /^[A-Za-z]:/.test(text);
    if (!rooted || (slash < 0 && text !== "~")) { this.hints = []; return; }
    const head = text === "~" ? "~/" : text.slice(0, slash + 1);
    const partial = text === "~" ? "" : text.slice(slash + 1);
    const ignoreCase = windowsLocal(this.machine);
    const show = (names) => { this.hints = matching(names, partial, ignoreCase); this.hintHead = head; };

    // Already listed: filter on the spot, no command and no wait.
    if (this.dirs.has(head)) { show(this.dirs.get(head)); return; }

    if (!this.loading.has(head)) {
      const load = expandHome(head, this.machine, this.homes)
        .then((dir) => listAll(dir, this.machine))
        .then((names) => { this.dirs.set(head, names); return names; })
        .finally(() => this.loading.delete(head));
      this.loading.set(head, load);
    }
    cx.spawn(async (cx) => {
      let names = [];
      try { names = await this.loading.get(head); } catch { /* no list */ }
      if (seq !== this.seq) return; // typed on meanwhile; a newer call owns the list
      show(names);
      cx.notify();
    });
  }

  // Put a suggestion into the field, with a slash so the next level lists.
  useHint(name, cx) {
    const sep = this.hintHead.endsWith("\\") ? "\\" : "/";
    const text = this.hintHead + name + sep;
    this.folder.set_value(text);
    this.folder.set_selected_range({ start: text.length, end: text.length });
    this.folder.focus();
    this.error = "";
    this.hintAt = -1;
    this.refreshHints(cx, text);
    cx.notify();
  }

  pick(value, cx) {
    this.machine = value;
    this.folder.set_value("");
    this.dirs.clear(); // listings belong to one machine
    this.loading.clear();
    this.goto("name", cx);
  }

  next(cx) {
    if (this.busy) return;
    if (this.step === "name") {
      if (!this.name.value().trim()) { this.error = "Give the space a name."; cx.notify(); return; }
      this.goto("folder", cx);
    } else if (this.step === "folder") {
      const shown = this.hints.slice(0, MAX_HINTS);
      // A chosen suggestion is filled in; Enter with none chosen creates.
      if (this.hintAt >= 0 && shown[this.hintAt]) this.useHint(shown[this.hintAt], cx);
      else this.create(cx);
    }
  }

  back(cx) {
    if (this.busy) return;
    if (this.step === "folder") this.goto("name", cx);
    else if (this.step === "name" && !this.skipMachine) this.goto("machine", cx);
    else this.close();
  }

  onKey(e, cx) {
    const key = e.key;
    if (key === "escape") { cx.stop_propagation(); this.back(cx); return; }
    if (this.step === "folder" && (key === "down" || key === "up") && this.hints.length && !this.busy) {
      const n = Math.min(this.hints.length, MAX_HINTS);
      // From "none chosen", Down goes to the first and Up to the last.
      this.hintAt = key === "down" ? (this.hintAt + 1) % n : this.hintAt < 0 ? n - 1 : (this.hintAt + n - 1) % n;
      cx.notify();
      cx.stop_propagation();
      return;
    }
    if (this.step !== "machine" || this.busy) return;
    const n = this.choices.length;
    const move = (by) => { this.cursor = (this.cursor + by + n) % n; cx.notify(); cx.stop_propagation(); };
    if (key === "left" || key === "up") move(-1);
    else if (key === "right" || key === "down") move(1);
    else if (key === "enter") { cx.stop_propagation(); this.pick(this.choices[this.cursor].value, cx); }
    else if (/^[1-9]$/.test(key) && Number(key) <= n) { cx.stop_propagation(); this.pick(this.choices[Number(key) - 1].value, cx); }
  }

  create(cx) {
    const name = this.name.value().trim();
    const typed = this.folder.value().trim();
    this.busy = true;
    this.error = "";
    const tabs = TABS(this.agent);
    cx.spawn(async (cx) => {
      let made = null;
      try {
        const folder = await expandHome(typed, this.machine, this.homes);
        const first = tabs[0];
        made = await app([
          "space.new", "--name", name, "--machine", this.machine,
          ...(folder ? ["--folder", folder] : []),
          "--tab", first.name, "--argv", JSON.stringify(first.argv),
        ]);
        for (const t of tabs.slice(1)) {
          await app([
            "tab.new", "--space", made.space, "--name", t.name,
            ...(folder ? ["--folder", folder] : []),
            ...(t.argv ? ["--argv", JSON.stringify(t.argv)] : []),
            "--focus", "false",
          ]);
        }
        this.close();
      } catch (e) {
        // A half-built space would be left behind, and trying again would make a
        // second one, so take it away before showing what went wrong.
        if (made) await app(["space.close", "--id", made.space, "--confirmed", "true"]).catch(() => {});
        this.error = String(e.message ?? e);
        this.busy = false;
        cx.notify();
      }
    });
  }

  // The matching folders under the field, capped so the dialog stays small.
  hintList() {
    const t = theme();
    const shown = this.hints.slice(0, MAX_HINTS);
    const more = this.hints.length - shown.length;
    return v_flex().pt(8).gap(2)
      .children(shown.map((name, i) => {
        const here = i === this.hintAt;
        return h_flex().id(`hint-${i}`).h(28).px(10).items_center().rounded(7)
          .bg(here ? t.raised : t.popover).text_color(here ? t.foreground : t.muted).text_size(12.5)
          .cursor_pointer().hover((s) => s.bg(t.raised)).on_click((_e, cx) => this.useHint(name, cx))
          .child(name);
      }))
      .when(more > 0, (el) => el.child(div().px(10).pt(2).text_size(11.5).text_color(t.dim).child(`… ${more} more, keep typing to narrow`)));
  }

  machineList() {
    const t = theme();
    return v_flex().gap(4).children(this.choices.map((c, i) => {
      const here = i === this.cursor;
      return h_flex().id(`machine-${i}`).h(38).px(12).gap(12).items_center().rounded(9).border_1()
        .border_color(here ? t.accent : t.input).bg(here ? t.raised : t.background)
        .text_color(t.foreground).text_size(13).cursor_pointer()
        .hover((s) => s.bg(t.raised)).on_click((_e, cx) => this.pick(c.value, cx))
        .child(div().w(14).text_color(t.dim).text_size(12).child(i < 9 ? String(i + 1) : ""))
        .child(c.label);
    }));
  }

  render() {
    const t = theme();
    const label = this.machine === undefined ? "" : this.machine || "This computer";
    const titles = {
      machine: ["Which machine?", "Where the space and its terminals run."],
      name: ["Name the space", "Shown in the sidebar."],
      folder: ["Which folder?", "Blank starts in the machine's home. ~ works. Matching folders show as you type."],
    };
    const [title, hint] = titles[this.step];
    const steps = this.skipMachine ? ["name", "folder"] : ["machine", "name", "folder"];
    const input = (state) => Input.new(state).h(38).px(10).rounded(9).border_1().border_color(t.accent)
      .bg(t.background).text_size(13).text_color(t.foreground);
    const footer = this.step === "machine" ? "↑↓ move · Enter or 1-9 pick · Esc cancel"
      : `${this.step === "folder" && this.hints.length ? "↑↓ choose a folder · " : ""}Enter ${this.step === "folder" ? (this.hintAt >= 0 ? "fill in" : "create") : "next"} · Esc ${this.step === "name" && this.skipMachine ? "cancel" : "back"}`;

    return v_flex().id("task-space").track_focus(this.handle)
      .on_key_down((e, cx) => this.onKey(e, cx))
      .w_full().p(18).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(11.5).text_color(t.dim)
          .child(`New task space · step ${steps.indexOf(this.step) + 1} of ${steps.length}${this.step !== "machine" && label ? ` · ${label}` : ""}`))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().pt(10).text_size(16).font_semibold().child(title))
      .child(div().pt(2).pb(12).text_size(11.5).text_color(t.dim).child(hint))
      .child(this.step === "machine" ? this.machineList() : input(this.step === "name" ? this.name : this.folder))
      .when(this.step === "folder" && this.hints.length > 0, (el) => el.child(this.hintList()))
      .child(div().pt(12).text_size(11.5).text_color(this.error ? t.blocked : t.dim)
        .child(this.error || (this.busy ? "Creating…" : footer)));
  }
}
