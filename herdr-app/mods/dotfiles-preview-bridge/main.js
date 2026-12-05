// Mounted independently of Files, so a request can reveal a closed Files panel.
import { View, div } from "gpui-kit";
import { terminals, panes, spaces, shared, setShared, run, checking } from "herdr";

const LABEL = "dotfiles.preview";
const REQUESTS = "dotfiles.preview.requests";

function requestFrom(raw) {
  if (typeof raw !== "string" || raw.length > 16000) return null;
  try {
    const request = JSON.parse(raw);
    if (request.v !== 1 || typeof request.id !== "string" || !request.id || request.id.length > 200
      || typeof request.path !== "string" || request.path.includes("\0")
      || !/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(request.path)) return null;
    return request;
  } catch { return null; }
}

export default class PreviewBridge extends View {
  init() {
    this.seen = new Map();
    if (checking()) return;
    // Snapshot existing labels: reconnecting/reloading must not replay old commands.
    for (const terminal of terminals()) this.seen.set(terminal.address, terminal.labels?.[LABEL]);
    setShared(REQUESTS, {});
  }

  render() {
    if (!checking()) {
      const all = terminals(), allPanes = panes(), active = spaces().find(space => space.active);
      const live = new Set(all.map(terminal => terminal.address));
      for (const address of this.seen.keys()) if (!live.has(address)) this.seen.delete(address);
      for (const terminal of all) {
        const raw = terminal.labels?.[LABEL];
        const known = this.seen.has(terminal.address), previous = this.seen.get(terminal.address);
        this.seen.set(terminal.address, raw);
        if (!known || !raw || raw === previous || terminal.state !== "live") continue;
        const pane = allPanes.find(pane => pane.terminal === terminal.address);
        // Don't steal another space's screen or reopen stale requests on a later visit.
        if (!active || !pane || !active.tabs.some(tab => tab.id === pane.tab)) continue;
        const request = requestFrom(raw);
        if (!request) continue;
        const value = {
          id: `${terminal.address}:${request.id}`,
          path: request.path,
          space: active.id,
          // Trust the source pane's machine, never a machine supplied by the request.
          on: active.machine ?? null,
        };
        setShared(REQUESTS, { ...(shared(REQUESTS) ?? {}), [active.id]: value });
        run("layout.select", { stack: "panel-body", child: "files" });
        run("layout.show", { id: "panel" });
      }
    }
    // A zero-width block is still mounted; subscriptions, not polling, drive delivery.
    return div().size(0);
  }
}
