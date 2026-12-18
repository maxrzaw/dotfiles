#!/bin/sh
# Link only personal configuration, never the app's generated files or state.
set -eu
source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
app_home=${HERDR_APP_HOME:-"$HOME/.config/herdr-app"}
backup_suffix=$(date +%Y%m%d-%H%M%S)-$$

link_config() {
    source_path="$source_dir/$1"
    target_path="$app_home/$1"
    mkdir -p "$(dirname "$target_path")"
    if [ -L "$target_path" ] && [ "$(readlink "$target_path")" = "$source_path" ]; then
        return
    fi
    if [ -e "$target_path" ] || [ -L "$target_path" ]; then
        mv "$target_path" "$target_path.before-dotfiles-$backup_suffix"
        echo "Backed up $target_path"
    fi
    ln -s "$source_path" "$target_path"
    echo "Linked $target_path"
}

link_config themes/catppuccin-mocha.json
link_config mods/dotfiles-prefix
link_config mods/dotfiles-files
link_config mods/dotfiles-preview-bridge
link_config mods/dotfiles-task
link_config mods/dotfiles-prs
link_config mods/dotfiles-work
link_config mods/dotfiles-todo
link_config mods/dotfiles-tabs
link_config layouts/dotfiles.json
link_config AGENTS.local.md
link_config settings.json
link_config keys.json
