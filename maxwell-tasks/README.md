# Maxwell tasks source

A personal task list, as a dependency-free Node CLI implementing the `tasks`
source of `../herdr-app/maxwell-contract.md`. Requires Node 20+.

Unlike `prs` and `work`, which mirror a service, this source owns its data. It
is only a store: it keeps tasks and their links, and never calls another
source. Anything that finds tasks elsewhere (a panel button, an agent, a script
that sweeps messages) is a client that calls `add`.

## Setup

Add an entry to `~/.config/maxwell/sources.json`, preserving other sources. Use
the absolute Node path (`command -v node`) and your actual dotfiles location:

```json
{
  "tasks": {
    "command": ["/absolute/path/to/node", "/absolute/path/to/dotfiles/maxwell-tasks/bin/maxwell-tasks.mjs"]
  }
}
```

Add `"on": "<machine>"` to keep the tasks on another machine, so that agents
there and panels here share one list.

## Commands

```sh
maxwell-tasks.mjs add --title "Review retry fix" --due 2026-12-22 --link prs:1234
maxwell-tasks.mjs add --title "Reply to Dana" --link messages:C08ABC123:1765912345.001200 --once
maxwell-tasks.mjs list
maxwell-tasks.mjs update 3 --snooze 2026-12-20 --no-due
maxwell-tasks.mjs done 3
maxwell-tasks.mjs for prs:1234
```

| Command | Does |
|---|---|
| `info` | Lists the commands. |
| `list` | Open, Snoozed and Recently closed (14 days) sections. |
| `task <id>` | One task, or null. |
| `for <ref>...` | Every task linking any of the items, open or closed. |
| `add --title <t> [--notes <n>] [--due <date>] [--snooze <when>] [--via <who>] [--link <ref>]... [--link-json <json>]... [--once]` | Adds a task. |
| `update <id> [--title] [--notes] [--due] [--snooze] [--no-notes] [--no-due] [--no-snooze]` | Changes or clears fields. |
| `done <id>`, `drop <id>`, `reopen <id>` | Changes the state. |
| `link <id> <ref>`, `link <id> --link-json <json>`, `unlink <id> <ref>` | Attaches or detaches an item. |

- A **ref** names an item in any Maxwell source as `source:id`, split on the
  first colon. `url:https://…` links a plain web page. `--link-json` takes the
  full `{ "source", "id", "url", "title" }` so the link can be shown and opened.
  Two refs are the same when their source and id match.
- `--once` makes `add` safe to repeat: if any task, open or closed, already
  links one of the given refs, that task is returned with `existing: true` and
  nothing is added.
- `--due` is a date. `--snooze` is a date (the start of that day, local time)
  or a full ISO 8601 time; a snoozed task leaves the Open section until then.
- `--via` is free text recording who added the task. It is stored and never
  interpreted.

## Data

`~/.local/share/maxwell/tasks.json` (`XDG_DATA_HOME` supported;
`MAXWELL_TASKS_FILE` overrides the path). This is the only copy of the tasks:

- Writes take a lock, then replace the file atomically, so panels and agents
  can write at the same time.
- A file that exists but can't be read as a tasks file is an error. It is
  never treated as empty and never overwritten.
- Before the first write of each day the file is copied to
  `backups/tasks-YYYY-MM-DD.json` beside it; the newest 14 are kept. That
  guards against a bad edit, not a lost disk: back the directory up elsewhere.
- The file is created with private permissions. It holds whatever is typed
  into titles and notes, so keep it and its backups out of any repository.

## Tests

```sh
node --test maxwell-tasks/test.mjs
```
