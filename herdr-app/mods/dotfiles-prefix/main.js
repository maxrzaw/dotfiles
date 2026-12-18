import { View, div } from "gpui-kit";
import { appHome, checking, closeOverlay, focused, layout, nextCommand, notify, props, readTextFile, run, spaces, theme } from "herdr";

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

const REPEAT_MS = 500;
// Shift+N opens this personal mod when it is linked, else herdr's own dialog.
const TASK_MOD = "dotfiles-task";
const DIRECTIONS = { h: "left", j: "down", k: "up", l: "right" };
const SELECTORS = ["j", "k", "l", ";"];
// Actions are [chord, command, args?, repeatable?]. Dispatch and help share
// this table; prefix.* commands are handled locally by this view.
const BINDINGS = [
  { title: "Tabs & Spaces", rows: [
    { keys: "c", label: "New tab", actions: [["c", "tab.new"]] },
    { keys: "p", label: "Previous tab", actions: [["p", "tab.prev"]] },
    { keys: "1–9", label: "Select tab", actions: Array.from({ length: 9 }, (_, i) => [String(i + 1), "tab.select", { index: i + 1 }]) },
    { keys: "j / k / l / ;", label: "Tabs 1–4", actions: SELECTORS.map((key, i) => [key, "tab.select", { index: i + 1 }]) },
    { keys: "Shift+J/K/L/;", label: "Spaces 1–4", actions: SELECTORS.map((key, i) => [`shift-${key}`, "space.select", { index: i + 1 }]) },
    { keys: "Alt+J/K/L/;", label: "Agents 1–4", actions: SELECTORS.map((key, i) => [`alt-${key}`, "agent.select", { index: i + 1 }]) },
    { keys: "w", label: "Space picker (j/k)", actions: [["w", "prefix.spaces"]] },
    { keys: "n", label: "New space", actions: [["n", "space.new"]] },
    { keys: "Shift+N", label: "New task space (wizard)", actions: [["shift-n", "prefix.task"]] },
    { keys: "Shift+D", label: "Close space", actions: [["shift-d", "space.close"]] },
    { keys: "Shift+W", label: "Rename space", actions: [["shift-w", "space.rename"]] },
    { keys: "Shift+T", label: "Rename tab", actions: [["shift-t", "tab.rename"]] },
  ] },
  { title: "Panes & Layout", rows: [
    { keys: "h", label: "Split below", actions: [["h", "pane.split", { direction: "down" }]] },
    { keys: "s", label: "Split right", actions: [["s", "pane.split", { direction: "right" }]] },
    { keys: "← ↓ ↑ →", label: "Focus pane · repeat", actions: ["left", "down", "up", "right"].map(direction => [direction, "pane.go", { direction }, true]) },
    { keys: "x", label: "Close pane", actions: [["x", "pane.close"]] },
    { keys: "Shift+X", label: "Close tab", actions: [["shift-x", "tab.close"]] },
    { keys: "z", label: "Zoom pane", actions: [["z", "pane.zoom"]] },
    { keys: "r", label: "Resize mode (h/j/k/l)", actions: [["r", "prefix.resize"]] },
    { keys: "Shift+P", label: "Rename pane", actions: [["shift-p", "pane.rename"]] },
    { keys: "b", label: "Toggle sidebar", actions: [["b", "layout.toggle", { id: "sidebar" }]] },
    { keys: "g", label: "Toggle PRs panel", actions: [["g", "prefix.prs"]] },
    { keys: "t", label: "Toggle work board", actions: [["t", "prefix.work"]] },
    { keys: "o", label: "Toggle to-do list", actions: [["o", "prefix.todo"]] },
    { keys: "q", label: "Close window; keep terminals", actions: [["q", "window.close"]] },
  ] },
  { title: "Footer", rows: [
    { keys: "Ctrl+A again", label: "Send Ctrl+A to terminal", actions: [["ctrl-a", "prefix.send"]] },
    { keys: "Esc", label: "Cancel", actions: [["escape", "prefix.cancel"], ["ctrl-c", "prefix.cancel"]] },
    { keys: "Shift+R", label: "Reload info", actions: [["shift-r", "prefix.reload"]] },
  ] },
];
const ACTIONS = new Map(BINDINGS.flatMap(group => group.rows.flatMap(row => row.actions.map(action => [action[0], action]))));

function chordFor(e) {
  const key = e.key.toLowerCase(), m = e.modifiers;
  if (m.platform) return null;
  if (m.control) return !m.alt ? `ctrl-${key}` : null;
  const base = key === ":" || key === "semicolon" ? ";" : key;
  if (m.alt) return SELECTORS.includes(base) ? `alt-${base}` : null;
  return m.shift || key === ":" ? `shift-${base}` : base;
}

export default class Prefix extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.mode = "prefix";
    this.repeat = false;
    this.generation = 0;
    this.dismissed = false;
    this.at = Math.max(0, spaces().findIndex(s => s.active));
    this.terminal = focused()?.terminal;
    // This command is delivered by the scoped binding, ahead of the global opener.
    if (!checking()) cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (this.dismissed) return;
        if (command === "send-prefix") this.sendPrefix();
      }
    });
  }

  dismiss() {
    if (this.dismissed) return;
    this.dismissed = true;
    this.generation++;
    closeOverlay(props().overlay);
  }

  execute(command, args) {
    this.dismiss();
    run(command, args);
  }

  sendPrefix() {
    if (this.dismissed) return;
    const terminal = focused()?.terminal ?? this.terminal;
    if (!terminal) return this.dismiss();
    this.execute("terminal.send_key", { keys: "ctrl-a", terminal });
  }

  dispatch(binding, cx) {
    const [, command, args, repeatable] = binding;
    if (command === "prefix.cancel") return this.dismiss();
    if (command === "prefix.send") return this.sendPrefix();
    if (command === "prefix.resize" || command === "prefix.spaces") {
      this.repeat = false;
      this.generation++;
      this.mode = command === "prefix.resize" ? "resize" : "spaces";
      cx.notify();
      return;
    }
    if (command === "prefix.reload") {
      this.dismiss();
      notify({ title: "Config is live", body: "Save keys, settings or mods to reload; no server reload needed." });
      return;
    }
    if (command === "prefix.task") {
      // mod.open fails on a missing mod, so look for it first and fall back.
      cx.spawn(async () => {
        const found = await readTextFile(`${appHome()}/mods/${TASK_MOD}/mod.json`).catch(() => null);
        if (this.dismissed) return;
        if (found !== null) this.execute("mod.open", { name: TASK_MOD });
        else this.execute("space.new");
      });
      return;
    }
    const sidePanel = { "prefix.prs": "prs", "prefix.work": "work", "prefix.todo": "todo" }[command];
    if (sidePanel) {
      // Same as the tab bar's panel buttons: close it if showing, else select and show it.
      const panel = findNode(layout(), "panel"), body = findNode(layout(), "panel-body");
      if (panel && !panel.hidden && body?.active === sidePanel) return this.execute("layout.hide", { id: "panel" });
      this.execute("layout.select", { stack: "panel-body", child: sidePanel });
      run("layout.show", { id: "panel" });
      return;
    }
    if (!repeatable) return this.execute(command, args);
    run(command, args);
    this.repeat = true;
    const generation = ++this.generation;
    cx.timer.after(REPEAT_MS, () => {
      if (!this.dismissed && generation === this.generation) this.dismiss();
    });
    cx.notify();
  }

  key(e, cx) {
    cx.stop_propagation();
    if (this.dismissed) return;
    const key = e.key.toLowerCase();
    const m = e.modifiers;
    const binding = ACTIONS.get(chordFor(e));
    if (key === "escape" || binding?.[1] === "prefix.cancel") return this.dismiss();
    if (e.is_held && this.mode === "prefix" && !binding?.[3]) return;
    // Raw-event fallback; normally the scoped binding delivers send-prefix.
    if (binding?.[1] === "prefix.send") return this.sendPrefix();
    if (this.mode === "resize") {
      if (key === "enter") this.dismiss();
      else if (DIRECTIONS[key] && !m.control && !m.alt && !m.platform) {
        run("pane.resize", { direction: DIRECTIONS[key], px: m.shift ? 80 : 40 });
      }
      return;
    }
    if (this.mode === "spaces") {
      const list = spaces();
      if (key === "j" || key === "down") this.at = Math.min(list.length - 1, this.at + 1);
      else if (key === "k" || key === "up") this.at = Math.max(0, this.at - 1);
      else if (/^[1-9]$/.test(key) && list[Number(key) - 1]) {
        this.execute("space.select", { id: list[Number(key) - 1].id });
      } else if (key === "enter" && list[this.at]) {
        this.execute("space.select", { id: list[this.at].id });
      }
      cx.notify();
      return;
    }
    // Repeat navigation only: typing x/h/s here must never close or split a pane.
    if (this.repeat && !binding?.[3]) return this.dismiss();
    if (binding) return this.dispatch(binding, cx);
    // Unknown prefix keys are consumed, never sent accidentally to a program.
    this.dismiss();
  }

  render() {
    const t = theme();
    let body;
    if (this.mode === "spaces") {
      const list = spaces();
      this.at = Math.max(0, Math.min(this.at, list.length - 1));
      // Window the list so j/k can reach every space without overflowing.
      const start = Math.max(0, this.at - 5);
      body = div().flex().flex_col().children(list.slice(start, start + 10).map((s, i) =>
        div().id(`space-${s.id}`).px(8).py(5).rounded(4)
          .bg(start + i === this.at ? t.hover : t.background)
          .cursor_pointer().on_click(() => this.execute("space.select", { id: s.id }))
          .child(`${start + i + 1}. ${s.name}${s.active ? " •" : ""}`)));
      if (!list.length) body = div().child("No spaces yet. Esc, then Ctrl+A n to create one.");
    } else if (this.mode === "resize") {
      body = div().child(`${Object.keys(DIRECTIONS).join(" / ")} resize · Shift doubles step · Enter / Esc finish`);
    } else {
      const group = (title, shortcuts) => div().flex().flex_col().flex_1().min_w(0).gap(7)
        .child(div().h(24).flex_none().font_semibold().text_color(t.muted).mb(3).child(title))
        .children(shortcuts.map(({ keys, label }) => div().flex().h(26).flex_none().gap(10).items_center()
          .child(div().w(120).flex_none().font_medium().text_color(t.accent).child(keys))
          .child(div().flex_1().min_w(0).child(label))));
      body = div().flex().flex_col().gap(16)
        .child(div().flex().gap(28).children(
          BINDINGS.filter(section => section.title !== "Footer").map(section => group(section.title, section.rows))))
        .child(div().border_t(1).border_color(t.border).pt(10).text_color(t.muted)
          .child(this.repeat ? "Arrows repeat · other keys cancel · Esc to finish"
            : BINDINGS.find(section => section.title === "Footer").rows.map(row => `${row.keys}: ${row.label}`).join(" · ")));
    }
    return div().id("dotfiles-prefix").track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .flex().flex_col().gap(14).p(20).text_size(13)
      .bg(t.background).text_color(t.foreground)
      .child(div().font_semibold().text_color(t.accent)
        .child(this.mode === "prefix" ? this.repeat ? `Repeat arrows · ${REPEAT_MS} ms` : "Ctrl+A" : this.mode === "resize" ? "Resize panes" : "Spaces · j/k · Enter"))
      .child(body);
  }
}
