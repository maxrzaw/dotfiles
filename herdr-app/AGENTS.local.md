# Personal Herdr App configuration

Personal config lives in `~/dotfiles/herdr-app/`, with individual files and
the personal mod symlinked here by `~/dotfiles/herdr-app/install.sh`.
Do not version-control this whole app home: generated guides, shipped mods,
layouts, and runtime state belong to the app.

Keep the old TUI configuration in `~/dotfiles/herdr/` as a parallel fallback.
Read `~/dotfiles/herdr-app/README.md` for the migration and deliberate differences.
The Ctrl+A prefix takes the shell's beginning-of-line shortcut; press Ctrl+A
twice to send it through. Never replace it with plain Ctrl+letter shortcuts.

The personal `dotfiles` layout uses `dotfiles-files`, a clone of Files that
dims Git-ignored names and icons. Edit these in the dotfiles repository, not
the shipped `main` layout or `files` mod.

`dotfiles-files` also renders Markdown with Preview/Source controls and live
refresh (local folder watch plus polling fallback; remote polling while shown).
Keep remote-image transfer out unless requested.

`:HerdrPreview` is registered by `nvim/lua/mzawisa/herdr.lua` only inside core
terminals. `dotfiles-preview-bridge` listens for `dotfiles.preview` terminal
labels, resolves the source machine, and opens the opt-in Files panel. Keep
the zero-width bridge block mounted even when Files is hidden.
