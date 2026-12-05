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
| `c`, `n`, `p`                  | New / next / previous tab                                         |
| Shift+`x`                     | Close tab                                                         |
| Shift+`w`, Shift+`t`, Shift+`p` | Rename space / tab / pane (matches the TUI)                         |
| `h`, `s`                       | Split below / right (horizontal divider / side-by-side)            |
| Arrow keys                     | Focus pane left / down / up / right                               |
| `x`, `z`                       | Close / zoom pane                                                 |
| `r`                            | Resize mode: h/j/k/l, Shift for larger steps, Enter/Esc to finish |
| `w`                            | Space picker: j/k or arrows, Enter, or 1–9; Esc cancels           |
| Shift+`n`                      | New space                                                         |
| `b`                            | Toggle sidebar                                                    |
| `q`                            | Close window; core terminals keep running                         |
| Shift+`r`                      | Explain live reload (saving config already applies it)            |
| Ctrl+A                         | Send Ctrl+A to the terminal (shell beginning-of-line)             |
| Esc                            | Cancel                                                            |

Plain j/k/l remain reserved for tab selection, just as in the TUI; no new
plain Ctrl+letter or Option+letter shortcuts steal normal typing. Option
selectors apply only inside the prefix popup. The personal mod runs no shell
commands, reads no external files, and makes no network requests.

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
herdr-app check ~/.config/herdr-app/mods/dotfiles-prefix
herdr-app check ~/.config/herdr-app/mods/dotfiles-files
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
