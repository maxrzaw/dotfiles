import { View, div } from "gpui-kit";
import { closeOverlay, focused, notify, props, run, spaces, theme } from "herdr";

const ACTIONS = {
  c: ["tab.new"],
  n: ["tab.next"],
  p: ["tab.prev"],
  "shift-x": ["tab.close"],
  "shift-t": ["tab.rename"],
  "shift-w": ["space.rename"],
  "shift-p": ["pane.rename"],
  h: ["pane.split", { direction: "down" }],
  s: ["pane.split", { direction: "right" }],
  left: ["pane.go", { direction: "left" }],
  down: ["pane.go", { direction: "down" }],
  up: ["pane.go", { direction: "up" }],
  right: ["pane.go", { direction: "right" }],
  x: ["pane.close"],
  z: ["pane.zoom"],
  q: ["window.close"],
  "shift-n": ["space.new"],
  b: ["layout.toggle", { id: "sidebar" }],
};
const DIRECTIONS = { h: "left", j: "down", k: "up", l: "right" };
const SELECTORS = ["j", "k", "l", ";"];

export default class Prefix extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.mode = "prefix";
    this.at = Math.max(0, spaces().findIndex(s => s.active));
    this.terminal = focused()?.terminal;
  }

  close() {
    closeOverlay(props().overlay);
  }

  execute(command, args) {
    this.close();
    run(command, args);
  }

  key(e, cx) {
    cx.stop_propagation();
    if (e.is_held && this.mode === "prefix") return;
    const key = e.key.toLowerCase();
    const m = e.modifiers;
    if (key === "escape" || (m.control && key === "c")) {
      this.close();
      return;
    }
    if (this.mode === "resize") {
      if (key === "enter") this.close();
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
    // Ctrl+A, Ctrl+A passes the shell's beginning-of-line key through.
    if (m.control && key === "a" && !m.alt && !m.platform) {
      this.execute("terminal.send_key", { keys: "ctrl-a", terminal: this.terminal });
      return;
    }
    // Normalize shifted punctuation and letters on macOS and other platforms.
    const base = key === ":" ? ";" : key === "minus" ? "-" : key === "semicolon" ? ";" : key;
    if (!m.control && !m.platform) {
      const index = SELECTORS.indexOf(base);
      if (index >= 0) {
        this.execute(m.alt ? "agent.select" : m.shift || key === ":" ? "space.select" : "tab.select", { index: index + 1 });
        return;
      }
      if (!m.alt) {
        const chord = m.shift ? `shift-${base}` : base;
        if (/^[1-9]$/.test(chord)) {
          this.execute("tab.select", { index: Number(chord) });
          return;
        }
        if (chord === "r" || chord === "w") {
          this.mode = chord === "r" ? "resize" : "spaces";
          cx.notify();
          return;
        }
        if (chord === "shift-r") {
          this.close();
          notify({ title: "Config is live", body: "Save keys, settings or mods to reload; no server reload needed." });
          return;
        }
        if (ACTIONS[chord]) {
          this.execute(...ACTIONS[chord]);
          return;
        }
      }
    }
    // Unknown prefix keys are consumed, never sent accidentally to a program.
    this.close();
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
      if (!list.length) body = div().child("No spaces yet. Esc, then Ctrl+A Shift+N to create one.");
    } else if (this.mode === "resize") {
      body = div().child("h / j / k / l resize · Shift doubles step · Enter / Esc finish");
    } else {
      const group = (title, shortcuts) => div().flex().flex_col().flex_1().min_w(0).gap(7)
        .child(div().h(24).flex_none().font_semibold().text_color(t.muted).mb(3).child(title))
        .children(shortcuts.map(([keys, label]) => div().flex().h(26).flex_none().gap(10).items_center()
          .child(div().w(120).flex_none().font_medium().text_color(t.accent).child(keys))
          .child(div().flex_1().min_w(0).child(label))));
      body = div().flex().flex_col().gap(16)
        .child(div().flex().gap(28)
          .child(group("Tabs & Spaces", [
            ["c", "New tab"],
            ["n / p", "Next / previous tab"],
            ["1–9", "Select tab"],
            ["j / k / l / ;", "Tabs 1–4"],
            ["Shift+J/K/L/;", "Spaces 1–4"],
            ["Alt+J/K/L/;", "Agents 1–4"],
            ["w", "Space picker (j/k)"],
            ["Shift+N", "New space"],
            ["Shift+W", "Rename space"],
            ["Shift+T", "Rename tab"],
          ]))
          .child(group("Panes & Layout", [
            ["h", "Split below"],
            ["s", "Split right"],
            ["← ↓ ↑ →", "Focus pane"],
            ["x", "Close pane"],
            ["Shift+X", "Close tab"],
            ["z", "Zoom pane"],
            ["r", "Resize mode (h/j/k/l)"],
            ["Shift+P", "Rename pane"],
            ["b", "Toggle sidebar"],
            ["q", "Close window; keep terminals"],
          ])))
        .child(div().border_t(1).border_color(t.border).pt(10).flex().justify_between().gap(16).text_color(t.muted)
          .child(div().child("Ctrl+A again: send Ctrl+A to terminal"))
          .child(div().child("Esc: cancel · Shift+R: reload info")));
    }
    return div().id("dotfiles-prefix").track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .flex().flex_col().gap(14).p(20).text_size(13)
      .bg(t.background).text_color(t.foreground)
      .child(div().font_semibold().text_color(t.accent)
        .child(this.mode === "prefix" ? "Ctrl+A" : this.mode === "resize" ? "Resize panes" : "Spaces · j/k · Enter"))
      .child(body);
  }
}
