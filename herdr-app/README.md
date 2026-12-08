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
nvim --headless -u NONE -l nvim/tests/herdr-preview.lua
herdr-app check ~/.config/herdr-app/mods/dotfiles-prefix
herdr-app check ~/.config/herdr-app/mods/dotfiles-files
herdr-app check ~/.config/herdr-app/mods/dotfiles-preview-bridge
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
