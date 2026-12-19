# Herdr App

Personal desktop configuration, separate from the old `../herdr/config.toml`
TUI setup (which stays usable).

Run `sh ~/dotfiles/herdr-app/install.sh` to install. It links **only** personal
files into `${HERDR_APP_HOME:-~/.config/herdr-app}` and backs up existing files
beside them as `*.before-dotfiles-<timestamp>-<pid>`. It never links the whole
directory: Herdr generates its guides, types, shipped mods/layouts and state.
`setup.sh` also calls this installer. Settings edited in the app can change
the tracked settings; review the Git diff before committing.

## Migrated settings

- Catppuccin Mocha, dark appearance (no automatic light/dark switching).
- Sounds off; notifications remain in-app through the shipped toast.
- Existing desktop zoom (1.2), font/terminal defaults retained.
- The default macOS shortcuts are retained, with Ctrl+A added in `keys.json`.

## Prefix workflow

Press **Ctrl+A**, release, then:

| Key                            | Action                                                            |
| ------------------------------ | ----------------------------------------------------------------- |
| `1`–`9`, `j` / `k` / `l` / `;` | Tabs by index / tabs 1–4                                          |
| Shift+`j` / `k` / `l` / `;`    | Spaces 1–4                                                        |
| Alt+`j` / `k` / `l` / `;`      | Agents 1–4 (sidebar navigation order)                             |
| `c`, `p`                       | New / previous tab (`n` is now New space)                         |
| Shift+`x`                     | Close tab                                                         |
| Shift+`w`, Shift+`t`, Shift+`p` | Rename space / tab / pane (matches the TUI)                         |
| `h`, `s`                       | Split below / right (horizontal divider / side-by-side)            |
| Arrow keys                     | Focus pane; repeat arrows within 500 ms without another prefix    |
| `x`, `z`                       | Close / zoom pane                                                 |
| `r`                            | Resize mode: h/j/k/l, Shift for larger steps, Enter/Esc to finish |
| `w`                            | Space picker: j/k or arrows, Enter, or 1–9; Esc cancels           |
| `n`                            | New space (herdr's own dialog)                                    |
| Shift+`n`                      | New task space wizard (`dotfiles-task`; falls back to `n` if the mod is not linked) |
| Shift+`d`                      | Close space (asks to confirm)                                     |
| `b`                            | Toggle sidebar                                                    |
| `q`                            | Close window; core terminals keep running                         |
| Shift+`r`                      | Explain live reload (saving config already applies it)            |
| Ctrl+A                         | Send Ctrl+A to the terminal (shell beginning-of-line)             |
| Esc                            | Cancel                                                            |

Plain j/k/l remain reserved for tab selection, just as in the TUI; no new
plain Ctrl+letter or Option+letter shortcuts steal normal typing. Option
selectors apply only inside the prefix popup. The personal mod runs no shell
commands, reads no external files, and makes no network requests.

Only arrow navigation repeats. Each arrow restarts a 500 ms window; waiting
or pressing Esc ends it. Other keys cancel the repeat window and are consumed,
not replayed into a terminal or interpreted as split/close commands. The initial
Ctrl+A popup still waits indefinitely. Resize and space-picker modes are unchanged.

`keys.json` has a mod-specific Ctrl+A binding delivered via `nextCommand()`,
so the second Ctrl+A sends a literal prefix rather than toggling the popup.
After navigating it targets the newly focused terminal. `BINDINGS` in the
prefix mod is the shared definition for dispatch and the aligned help rows.

## Differences from the TUI

- The desktop has no documented native prefix map, so `dotfiles-prefix` owns
  the prefix popup, resize mode and a small j/k space picker. No Rust selector
  plugin is needed; selectors use the desktop's built-in index commands.
- Detach becomes **close window**, not quit or close space.
- No config reload command: the app watches files. Shift+R does not restart it.
- Pane headers/agent labels use the shipped main layout. The TUI's
  `show_agent_labels_on_pane_borders` has no direct desktop setting.
- `right_click_passthrough_modifier = "ctrl"` has no documented desktop
  equivalent. It is not silently approximated: the app offers per-terminal
  `terminal.right_click` with `to: "program"` or `"menu"`, and Shift+right-click
  always opens its menu. No terminal labels were changed during migration.
- TUI onboarding, navigate-mode options, and plugin commands are not copied
  as unsupported JSON settings. The app's welcome state is left alone.

## Checks

```sh
node ~/dotfiles/herdr-app/test.mjs
node ~/dotfiles/herdr-app/test-files.mjs
node ~/dotfiles/herdr-app/test-markdown.mjs
node ~/dotfiles/herdr-app/test-preview-bridge.mjs
node ~/dotfiles/herdr-app/test-task.mjs
node ~/dotfiles/herdr-app/test-prs.mjs
node ~/dotfiles/herdr-app/test-work.mjs
node ~/dotfiles/herdr-app/test-todo.mjs
node --test ~/dotfiles/maxwell-tasks/test.mjs
node ~/dotfiles/herdr-app/test-maxwell-contract.mjs
node ~/dotfiles/herdr-app/test-maxwell-contract.mjs work
nvim --headless -u NONE -l nvim/tests/herdr-preview.lua
herdr-app check ~/.config/herdr-app/mods/dotfiles-prefix
herdr-app check ~/.config/herdr-app/mods/dotfiles-files
herdr-app check ~/.config/herdr-app/mods/dotfiles-preview-bridge
herdr-app check ~/.config/herdr-app/mods/dotfiles-prs
herdr-app check ~/.config/herdr-app/mods/dotfiles-tabs
herdr-app check ~/.config/herdr-app/mods/dotfiles-work
herdr-app status
```

After mod changes, also capture with `herdr-app shot <path.png>` and inspect
the image. Do not edit generated `AGENTS.md`, types, or shipped mods.

## Files: dim ignored entries

The personal `dotfiles` layout is a clone of `main`, using `dotfiles-files`
instead of the shipped Files mod. Ignored names and icons use the theme's
dim color; entries remain visible, expandable, and clickable. Git status
badges keep their existing colors.

Ignore detection uses batched `git check-ignore` on each loaded folder,
including newly expanded folders, with the same machine routing as its
listing. This honors Git ignore rules and negations without recursively
scanning ignored trees. Tracked files are not dimmed merely because their
names match an ignore rule. Outside a repository, or when Git is unavailable,
the browser keeps its normal colors. No new network calls are added.

Select it with `herdr-app do layout.switch --name dotfiles`; switch to `main`
to return to the untouched shipped layout. The cloned layout/mod do not
automatically receive upstream changes.

## Files: live Markdown preview

Click a `.md`, `.markdown`, or `.mdown` file to open rendered Markdown.
Use **Preview / Source** to switch to the original read-only text; the back
arrow returns to the tree. Other files keep their source preview.

Local saves use the existing folder watcher, with a five-second polling
fallback for missed events. Remote files are reread about every three seconds.
Preview refresh pauses when the panel is hidden, Changes is selected, or the
window is not visible; reopening catches up. Unchanged contents do not rebuild
the source editor. Reads retain the selected file's machine, and stale reads
cannot replace a newer selection.

Previews remain bounded to 400,000 characters. Missing/binary/unreadable files
show an error and are retried while open. Raw HTML is shown literally, not
interpreted. There is no custom image resolver or remote-image transfer/cache;
images are left to the native Markdown renderer.

An embedding can supply an optional relative `file` prop for its initial
selection, e.g. `"props": {"bare": true, "file": "README.md"}`.

## Neovim: `:HerdrPreview` (local or remote)

`nvim/lua/mzawisa/herdr.lua` registers `:HerdrPreview` only when
`HC_TERMINAL_ID` is set. It previews the current file's **saved** contents,
warns about unsaved changes, and rejects unnamed/special/missing files.
Markdown renders; other text opens as source. No buffer-following or auto-save.
Existing Neovim sessions can load it with:

```vim
:lua require("mzawisa.herdr").setup()
```

Install the Neovim configuration and `hc` on the machine running Neovim.
Install the Herdr App mods/layout on the desktop client. Neither `herdr-app`
nor a separate network service is needed on the remote workstation.

Transport:

1. Neovim uses `hc label $HC_TERMINAL_ID dotfiles.preview=<JSON>` through an
   argv-based asynchronous process, with a unique ID for each explicit request.
2. The always-mounted `dotfiles-preview-bridge` subscribes to terminal data in
   the personal layout. It reveals Files and forwards a one-time local shared
   request. Machine identity comes from the source pane's space, not the payload.
3. The Files panel opts in with `"preview_requests": true`, consumes the
   request, and reads the absolute path on that machine. The selection stays
   pinned within its space across pane/cwd changes until another file or Back
   is selected.

This requires the personal `dotfiles` layout, a connected client, and the
source terminal's space to be active. Requests from other spaces are ignored
instead of stealing focus. Old labels are baselined on reconnect/mod startup,
so reopening the app doesn't replay earlier commands. Multiple clients viewing
the same space can each display the request. The label contains a file path,
not file contents; the last label remains until overwritten or the terminal
ends. A successful Neovim notification means **request sent**, not an
acknowledgment that a desktop is connected.

The bridge and Files handoff were tested against the local live core/window.
Remote-machine routing is unit-tested with machine-qualified terminal/tab IDs;
a live remote test still needs a configured remote core.

## Pull requests panel

`dotfiles-prs` lists PRs in the sections its source defines (mine, my team's
reviews, or any company rule; titles come from the source too). It is a
third side panel (stack child `prs`) beside
Files and Changes: click **PRs** in the tab bar or press prefix `g`. Like the
other panels, the choice is remembered per space.

A PR whose source branch is checked out in a space shows that space's mark as a
chip; click it to go there. If several spaces have the branch, the one named for
the PR's repo (or whose folder path contains it) wins, else the first. Click a
row to expand it: branches, reviewer votes, comments, checks, and **Go to space**,
**Open in browser** and **Copy branch**.

Pipeline status is kept apart from review status and never changes the state
chip. A small icon on each row sums up the **required** checks (✓ passed,
✗ failed, spinner running, hollow circle not run; none when the PR has no
checks). The expanded row lists every check, required and optional, builds and
status gates alike; one with a run opens it. Failed and not-run builds get a
re-queue button (status gates can't be re-queued); the row updates a few seconds
later. Passed is green. A folded section shows a red dot when a required check
failed, beside its review dot.

The PRs button needs `dotfiles-tabs`, a clone of the shipped `sheet-tabs` whose
changes are the extra button (`EXTRA_PANELS`) and hiding it while
`~/.config/maxwell/sources.json` has no `prs` entry (reread every minute; prefix
`g` still opens the panel). It does not receive upstream updates to `sheet-tabs`.

### Data

For GitHub PRs and issues, use the read-only adapter in
[`../maxwell-github/`](../maxwell-github/README.md). Its repository list and both
source entries are local to each machine; no panel changes are needed.

The panel gets its PRs from the Maxwell source named `prs` in
`~/.config/maxwell/sources.json` (`maxwell-contract.md` is the spec). The primary
source is the private `maxwell` repo on dev_vm; nothing company-specific lives
in dotfiles. This Windows machine runs it there:

```json
{ "prs": { "on": "dev_vm", "command": ["node", "/home/mzawisa/dev/maxwell/bin/maxwell.ts", "prs"] } }
```

`"command": "sample"` uses fictional built-in data (`mods/dotfiles-prs/sample.js`)
instead, for trying the UI anywhere.

- While the panel is showing it asks every 5 minutes, every 30 s while a check
  is running, and at once when it opens or on ↻ (which passes `--refresh`). It
  asks nothing while hidden or while the window is.
- The last good response is kept, so a failing or missing source still leaves
  data on screen, under a banner saying what went wrong: stale data (the source
  couldn't fetch, e.g. `az login` expired), couldn't refresh, source not found,
  incompatible version, or a bad `sources.json`. Failures retry after a minute,
  then every 5 minutes.
- With no file or no `prs` entry the panel explains how to set one up.

`test-maxwell-contract.mjs` checks a source against the contract: no arguments
for the sample, or the command, e.g.
`MSYS_NO_PATHCONV=1 node test-maxwell-contract.mjs --on dev_vm node /home/mzawisa/dev/maxwell/bin/maxwell.ts prs`
(the variable stops Git Bash rewriting the remote path). It only reads.

## Work board panel

`dotfiles-work` is a kanban board for the side panel (stack child `work`): click
**Work** in the tab bar or press prefix `t`. It reads the Maxwell source named
`work` (`maxwell-contract.md` has the payload), which defines the boards, their
columns, badges, and what needs attention. Only ids, titles and columns are
required; the panel leaves out whatever else a source doesn't send.

- Each column is a collapsible section with its count, against its
  work-in-progress limit when it has one. Done columns start folded. Folding,
  the chosen board and the filter are remembered.
- With several boards, pills under the header switch between them; a pill shows
  a dot when its board has high or normal attention.
- Cards keep the source's order, so a column that merges states (PO Approval
  above Done) is sorted by the source; each card's `status` shows as a chip.
  A dot shows attention: high (with its reason on
  the card), normal, or low (reason on hover). A folded column shows a dot for
  its most urgent high or normal card.
- The person icon shows only cards assigned to me, when the source says which.
- A card whose linked branch is checked out in a space gets that space's chip.
  Click a card for its details, linked PRs, **Go to space**, **Open in browser**
  and **Copy id**.
- Polling, the last-good data, problem banners and setup help work as in the
  PRs panel. There is no `work` source in Maxwell yet, so this machine's
  `sources.json` points `work` at the fictional sample.

Mods can't import each other's files, so each Maxwell panel keeps an identical
copy of `source.js`; `test-work.mjs` and `test-todo.mjs` fail if they differ.

## To-do panel

`dotfiles-todo` is a task list for the side panel (stack child `todo`): click
**To-do** in the tab bar or press prefix `o`. It reads and changes the Maxwell
source named `tasks` (`maxwell-contract.md` has the payload). The source here
is [`../maxwell-tasks/`](../maxwell-tasks/README.md), a plain store: it keeps
tasks and their links to items in other sources, and knows nothing about where
a task came from. The panel is called To-do because "task" already names the
task-space wizard.

- The box at the top adds a task: type a title and press Enter.
- Sections come from the source: Open, Snoozed and Recently closed, the last
  folded at first. A folded section shows a dot when a task in it is overdue.
- A row has a circle that marks the task done, its title, and a chip for its
  due date: red when overdue, amber for today. A task's links sit under the
  title and open in the browser.
- Click a row to change it: edit the title or notes and press Enter (or
  **Save**), set the due date or snooze it until tomorrow or Monday, or
  **Drop** it. A closed task has **Reopen**. Notes of several lines are shown
  but not edited here.
- It asks the source when it opens and every minute while showing, so a task
  added by another client turns up. A change that fails says so in a banner
  and leaves the list as it was.
- **Suggested** lists what other sources say needs me, for sources that have a
  `suggestions` command (`maxwell-contract.md`, "Suggestions"). **Save** keeps
  one as a task linked to its item. **Dismiss** asks why (type a reason and
  press Enter, or pick one, or **No reason**) and sets it aside until the
  source reports something newer for it. An item that already has a task, open
  or closed, is never suggested.
- Every suggestion saved, dismissed or kept automatically is added to
  `~/.local/share/maxwell/decisions-YYYY-MM.jsonl` on this machine, one JSON
  object per line: when, `action` (`saved`, `dismissed`, `auto`), `why`, the
  source, kind and rule, the item's ref, and the suggestion's title and reason
  as shown. It is there to tune what the sources suggest. It holds the same
  text the suggestions do, Slack messages included, so it stays out of any
  repository. A month's file past 1 MiB continues in `.2` and `.3`.
- `~/.config/maxwell/todo.json` names the sources to ask and what to do with
  each kind of suggestion: `"auto"` keeps it as a task without asking,
  `"suggest"` lists it (the default), `"off"` ignores it. Without the file
  nothing is asked. Automatic kinds are kept while the panel is showing, when
  it opens and every five minutes; ↻ asks at once.
- A source that fails, or answers from its cache because it couldn't fetch
  (Slack's sign-in lasts about four hours), is named in a line under the
  suggestions; the others still show.
- A task kept from a suggestion shows **Cleared** once its source stops
  suggesting the item (the PR was approved, the card moved). It stays until I
  tick it.
- Set up with a `tasks` entry in `~/.config/maxwell/sources.json`; without one
  the panel shows how. `"command": "sample"` gives fictional tasks that can be
  changed until the app restarts.

## Moving from a remote machine's TUI

The app can keep its spaces on a remote machine (listed by `hc machine ls`), so
the terminals still run under that machine's own `hc`. Nothing runs locally
except the window.

- `bin/import-tui-session` is a throwaway: it reads the remote TUI session over
  ssh and recreates each workspace as a space on that machine
  (`--host <ssh alias> --machine <hc machine>`, plus `--dry-run`, `--only <name>`).
  Re-running skips spaces that already exist. Delete it when the move is done.
- The `dotfiles-task` mod replaces `herdr-task` for the app. Prefix Shift+N (or the
  palette: Ctrl+Shift+P → "New task space") opens a short wizard: machine (skipped
  when there is only one), name, folder. It makes a space on that machine with agent /
  editor / lazygit / shell tabs. In the folder step, matching folders appear as you type;
  Up/Down choose one and Enter fills it in (Tab is the window's, so it is not used).
  No machine name is stored in the mod. `herdr-task` and `new-worktree --herdr` still
  drive the TUI and are unchanged; they cannot reach the app from the remote machine.

### Windows links without admin

Symlinks need admin unless Developer Mode is on. Mod folders can be linked with a
junction instead, which needs neither:

```powershell
New-Item -ItemType Junction -Path "$HOME\.config\herdr-app\mods\dotfiles-task" `
  -Target "$HOME\dotfiles\herdr-app\mods\dotfiles-task"
```
