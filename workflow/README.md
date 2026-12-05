# workflow

Scripts for working in git worktrees. Each repo is a bare clone with one worktree per
branch:

```
repo/
  .bare/        the bare clone
  .git          a file containing "gitdir: ./.bare"
  develop/      a worktree
  my-feature/   another worktree
```

## Install

Symlink the scripts into a directory on `PATH`:

```bash
for s in ~/dotfiles/workflow/bin/*; do ln -sfn "$s" ~/.local/bin/; done
```

Keep `inventory` and `inventory.ts` together, and `remove-worktree` alongside them.
`inventory` resolves its symlink to find the other two.

## Scripts

| Script                         | Purpose                                                                                                                                                                                                        |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new-worktree <branch> [base]` | Create a worktree for a new or existing branch, symlink shared config from the repo root into it, and install dependencies. `--no-install` skips the install; `--herdr[=NAME]` opens a herdr workspace for it. |
| `remove-worktree <name>`       | Remove a worktree and its local branch. `--keep-branch` keeps the branch; `--force` removes the worktree even if it has changes.                                                                               |
| `inventory`                    | Report the state of every worktree and clean up the ones you name. See below.                                                                                                                                  |

`new-worktree` and `remove-worktree` find the repo root by walking up from the current
directory to the folder holding `.bare`. They work from the root or from inside any
worktree.

## inventory

`inventory scan` looks at every repo under `~/source`, whether it's bare-layout or a
single checkout. To scan a different folder, set `INVENTORY_ROOT` or pass `--root DIR`.
It records one JSON line per worktree:

- the pull request for its branch, on Azure DevOps or GitHub
- how it compares to origin and to the default branch
- uncommitted changes
- any herdr workspaces open in it

The scan doesn't change anything. It reads the remote with `git ls-remote` instead of
fetching.

Each scan is saved to `~/.cache/inventory/` and linked as `latest.jsonl`. Every other
command reads `latest.jsonl` unless you pipe in a report or pass one with `--report`.

```bash
inventory scan                  # scan and save
inventory show                  # grouped tables; --markdown for markdown
inventory plan                  # what each action would do to each worktree
inventory get-latest --dry-run --category default-behind
```

The actions:

| Action              | What it does                                                                                                                                                            |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `remove-worktree`   | Removes a finished worktree using the `remove-worktree` script. Finished means your own PR was completed, or a PR you checked out to review was completed or abandoned. |
| `return-to-default` | Moves a single checkout off a merged branch: switches to the default branch, fast-forwards it, and deletes the old branch.                                              |
| `get-latest`        | Fast-forwards a clean branch that is only behind origin.                                                                                                                |
| `herdr-workspace`   | Opens a herdr workspace for a worktree that doesn't have one.                                                                                                           |
| `close-herdr`       | Closes the herdr workspaces in a worktree whose branch is done.                                                                                                         |

An action only runs on the IDs you give it, or on a whole category with `--category`.
Before running anything, it checks every item against the report and against the
worktree's current state. If any item fails a check, it runs nothing.

A branch is only deleted if it's finished and the PR contains its current commit. A branch that was never pushed is never deleted.
`--dry-run` runs the same checks and prints the commands without running them.

If a repo's working default branch isn't origin's HEAD, set it in that repo's config:

```bash
git config inventory.defaultBranch docs
```

Run `inventory --help` for every option.

### Requirements

- Node 24 or later. It runs `inventory.ts` directly through type stripping, with no
  build step.
- `az` with the `azure-devops` extension, signed in, for Azure DevOps pull requests.
- `gh`, signed in, for GitHub pull requests.
- Optional: herdr. It's only queried when running inside herdr. `herdr-workspace` also
  needs the `herdr-task` function from `../zsh/herdr.zsh`.
