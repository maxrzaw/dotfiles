# Maxwell contract

Maxwell is Max's personal operating system. This contract is how its clients
(Herdr panels, `dotfiles-prs` first, and agents) find and talk to its sources.
Clients own the contract; any backend that implements it is a Maxwell source.
The primary implementation is the private `maxwell` repo (`~/dev/maxwell` on
dev_vm); other backends would be named `maxwell-<name>`.
Nothing company-specific belongs here or in the clients.

Source names (`prs`, ...) name the data, not the backend: different machines
can get `prs` from different backends.

## Finding a source: `~/.config/maxwell/sources.json`

One file per machine, on the machine that runs the panel. It is never tracked
in dotfiles. Write entries by hand; a source's installer may add its own entry
when it runs on the panel's machine, but a source on another machine (`on`)
can't, so that entry is always written by hand.

```json
{
  "prs": {
    "on": "dev_vm",
    "command": ["node", "/home/mzawisa/dev/maxwell/bin/maxwell.ts", "prs"]
  }
}
```

| Field | Meaning |
|---|---|
| key (`prs`) | The source a panel asks for. One entry per source. |
| `command` | The program and its first arguments, as an array. The panel appends the command (`info`, `list`, ...) and its arguments. Nothing is passed through a shell: no `~`, globs or variables, so use absolute paths valid on the `on` machine. The string `"sample"` instead of an array selects the panel's built-in sample data. |
| `on` | Optional. The machine to run `command` on, as `hc machine ls` names it. Omitted or `null` means this computer. |

The panel rereads the file on each refresh, so edits apply without a restart.

- **No file, or no entry for the source:** not set up on this machine. The
  panel shows how to set it up, and its tab-bar button can hide.
- **Entry present, but the command can't run:** the panel shows a not-found
  error naming the command, and rechecks on open, on refresh and every few
  minutes.

## Commands

```
<command> info                     → { version, commands: [...] }
<command> list [--refresh]         → { version, fetchedAt, ...data }
<command> pr <id> [--refresh]      → { version, fetchedAt, pr }       (prs only)
<command> requeue <id> <check-id>  → { version, ok: true }            (prs only)
<command> card <id> [--refresh]    → { version, fetchedAt, card }     (work only)
<command> move <id> <column-id>    → { version, ok: true }            (work only, later)
```

- `info` lists the commands that work. A panel offers an action only if its
  command is listed: no `requeue`, no Re-queue buttons.
- `--refresh` asks the source to fetch now (the person clicked ↻, or just
  re-queued a build). The source may decline, for instance to protect an API's
  rate limit, and return what it has.
- Without `--refresh` the source decides freely: its cache or a new fetch.
  Callers never say how fresh is fresh enough.

## Responses

- Exactly one JSON object on stdout; logs and diagnostics on stderr.
- `version` is always present. This document is version **1**. A panel refuses
  a version it doesn't know, with a message naming both.
- `fetchedAt` (ISO 8601) is when the data was really fetched from its service,
  not when the command ran. Panels show it as "as of".
- **Failure:** nonzero exit and `{ version, error }`. `error` is written for
  the person and shown as is, so say how to fix it when known
  (`"Not signed in to Azure: run az login"`).
- **A fetch failed but cached data exists:** a normal response with the cached
  data and `stale: { error }`. The panel shows the data under a warning.
- Unknown fields are ignored, so sources and panels can add optional fields
  without a version bump.

## Caching and polling

- A source keeps its own cache, by convention `~/.cache/maxwell/<source>.json` on
  its machine, so every caller (panels, agents) shares one fetch.
- Panels choose when to ask: every 5 minutes while the window is visible,
  more often while their data shows something in progress (a running build),
  at once on ↻ or when the panel opens, and not at all while hidden.
- A panel also keeps its last good response, so a source that is missing or
  failing still leaves something to show.

## The `prs` payload

Provider-neutral: sources give finished URLs and opaque ids, so a panel never
builds a service URL or knows which service it is talking to. The source also
decides what to show and how to group it: which PRs count as "mine", which
team or rule a section stands for, and its title are company knowledge, so
they live in the source and panels hold no labels of their own.

`list` returns:

```json
{
  "version": 1,
  "fetchedAt": "2026-12-11T20:45:00Z",
  "allUrl": "https://…",
  "sections": [
    { "id": "mine", "title": "Mine", "empty": "No open PRs.", "prs": [PullRequest] },
    { "id": "platform", "title": "Platform review", "prs": [PullRequest] }
  ]
}
```

- `allUrl`: every open PR in the service's own UI, for an "open all" button.
- `sections`: shown in this order. Each has:
  - `id`: unique among the sections and stable over time; panels remember
    folding by it.
  - `title`: shown as is.
  - `empty`: optional text for when `prs` is empty.
  - `truncated`: optional; true when more PRs matched than the source returns.
  - `prs`: newest first, each at most once.
- A PR may be in several sections (my PR can also wait on a group's review). It
  is the same data in each, and panels treat each appearance as its own row.

`pr <id>` returns `{ version, fetchedAt, pr }`, with `pr` null when the PR is no
longer open. Either may carry `stale`.

A `PullRequest`:

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Opaque; pass back to `pr` and `requeue`. Panels may show it. |
| `title` | string | |
| `url` | string | The PR's page. |
| `repo` | string | Repository name. Panels match it against space names and folders. |
| `author` | string | Display name, "First Last". |
| `byMe` | boolean | The signed-in person created it. Panels word states and choose which action dot it lights by this, not by section. |
| `createdAt` | ISO 8601 | |
| `draft` | boolean | |
| `sourceBranch`, `targetBranch` | string | Branch names without `refs/heads/`. Panels match `sourceBranch` against spaces' branches. |
| `conflicts` | boolean | Merging into the target would conflict. |
| `reviewers` | Reviewer[] | |
| `threads` | `{ total, active, mine? }` or null | Comment threads, and those still open. Null when the source can't tell. `mine`, when the source can tell, counts the open threads the signed-in person commented in: `waiting` where their comment is the latest (the author hasn't answered), `replied` where someone answered after them. |
| `checks` | Check[] | Builds and status gates; empty when there are none. |
| `changedAt` | ISO 8601, optional | The latest push, or comment by someone other than the signed-in person: what a reviewer would come back for. Panels use it to bring back a PR you marked reviewed. Leave it out when the source can't tell; a mark then stays until it's cleared. |
| `myVote` | `{ vote, at }`, optional | The signed-in person's own vote on the PR, a Reviewer `vote`, and `at`, when they cast it (ISO 8601). Panels count a vote other than `"none"` on someone else's PR as marking it reviewed, until `changedAt` is later than `at`. Leave it out when they haven't voted, or when the source can't tell when they did. |

A `Reviewer`: `name`, `required` (boolean), `group` (a team rather than a
person), and `vote`: `"approved"`, `"approvedWithSuggestions"`,
`"waitingForAuthor"`, `"rejected"` or `"none"`.

A `Check`: `id` (opaque; pass to `requeue`), `name`, `required` (boolean),
`state`: `"passed"`, `"failed"`, `"running"` or `"notRun"`, `url`: the run's
page, or null when there is no run to show, and `canRequeue` (boolean): whether
`requeue` can start it again. Status gates posted by outside services usually
can't be.

`requeue <id> <check-id>` starts the check again and returns `{ version, ok: true }`
once the service has accepted it; the run may take a few seconds to appear. It
writes to the service, so panels call it only when the person asks. Panels offer
it on failed and not-run checks with `canRequeue`, then fetch that PR with
`pr <id> --refresh`.

## The `work` payload

A kanban board for a vertical side panel: each column is a collapsible section.
As with `prs`, the source decides everything that is company knowledge: which
boards exist, their columns, which tags matter, and what needs the person's
attention and how urgently.

**Optional fields:** only the fields marked required must be present. A missing
optional field and `null` mean the same thing, and panels leave out whatever
a source doesn't send. A source with only ids, titles and columns still gets a
working board.

`list` returns:

```json
{
  "version": 1,
  "fetchedAt": "2026-12-11T20:45:00Z",
  "boards": [{
    "id": "sprint",
    "title": "Team sprint",
    "url": "https://…",
    "period": { "title": "Sprint 12", "start": "2026-12-01", "end": "2026-12-14" },
    "columns": [
      { "id": "ready", "title": "Ready", "cards": [Card] },
      { "id": "doing", "title": "In Progress", "limit": 4, "cards": [Card] },
      { "id": "done", "title": "Done", "done": true, "total": 41, "cards": [Card] }
    ]
  }]
}
```

A `Board`:

| Field | Type | | Meaning |
|---|---|---|---|
| `id` | string | required | Stable: panels remember the chosen board and folded columns by it. |
| `title` | string | required | |
| `columns` | Column[] | required | In board order. |
| `url` | string | | The board in the service's own UI. |
| `period` | `{ title, start?, end? }` | | The current sprint or other period; dates ISO 8601. |

With several boards, the panel offers a switcher.

A `Column`:

| Field | Type | | Meaning |
|---|---|---|---|
| `id` | string | required | Stable and opaque; passed back to `move`. |
| `title` | string | required | |
| `cards` | Card[] | required | In the order to show them; panels keep it. A column that merges states sorts them itself, such as PO Approval above Done. |
| `limit` | number | | Work-in-progress limit; panels flag a column over it. |
| `done` | boolean | | Finished work; panels fold it by default. |
| `total` | number | | Cards in the column when `cards` holds fewer (a long Done column). Default: `cards.length`. |

A `Card`:

| Field | Type | | Meaning |
|---|---|---|---|
| `id` | string | required | Opaque; passed to `card` and `move`. Panels may show it. |
| `title` | string | required | |
| `url` | string | | The card's page. |
| `type` | `{ name, color? }` | | "User Story", "Bug"; `color` is `#rrggbb`. |
| `status` | `{ text, tone? }` | | The card's own state, for columns that hold several ("PO Approval", "Done"). `tone` as for badges. |
| `assignee` | string | | Display name, "First Last". Missing: unassigned. |
| `assignedToMe` | boolean | | For a "just mine" filter. |
| `attention` | `{ level, reason? }` | | The card needs the person. `level` is `"high"`, `"normal"` or `"low"`; `reason` says why, for the person. Missing: needs nothing. |
| `badges` | `[{ text, tone? }]` | | Flags the source thinks matter ("Blocked"). `tone`: `"blocked"`, `"warning"`, `"info"` or `"muted"` (default). |
| `estimate` | number | | Points or another size. |
| `columnSince` | ISO 8601 | | When it entered its column, for an age. |
| `parent` | `{ title, url? }` | | The feature or epic it belongs to. |
| `branches` | string[] | | Branch names linked to it; panels match them against spaces' branches. |
| `prs` | `[{ title, url?, state? }]` | | Linked PRs. `state`: `"active"`, `"draft"`, `"completed"` or `"abandoned"`. |

Attention levels, as panels show them: **high** and **normal** call for action
and count toward a panel's badge; **low** is worth a look, no rush, and is not
counted. A folded column shows a dot for its most urgent high or normal card.

`card <id>` returns `{ version, fetchedAt, card }`, with `card` null when it is
gone from every board. Either may carry `stale`.

`move <id> <column-id>` (not built yet) moves a card and returns
`{ version, ok: true }`. It writes to the service, so panels call it only when
the person asks, and only if `info` lists it.
