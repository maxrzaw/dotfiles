# Maxwell GitHub source

Read-only, dependency-free Node CLI implementing `../herdr-app/maxwell-contract.md`.
Uses `gh api graphql` and the active **github.com** account from `gh auth login`.
Requires Node 20+ and GitHub CLI. No tokens or repository selection are committed.
Private repos need access through that account.

## Setup

Create `~/.config/maxwell/github.json` (local, not symlinked into dotfiles):

```json
{
  "repositories": ["owner/repo", "owner/another-repo"],
  "doneDays": 14,
  "cacheSeconds": 60,
  "labels": {
    "inProgress": "status:in-progress",
    "review": "status:review",
    "blocked": "blocked"
  }
}
```

Add these entries to `~/.config/maxwell/sources.json`, preserving other sources.
Use the absolute Node path (`command -v node`) and your actual dotfiles location:

```json
{
  "prs": {
    "command": ["/absolute/path/to/node", "/absolute/path/to/dotfiles/maxwell-github/bin/maxwell-github.mjs", "prs"]
  },
  "work": {
    "command": ["/absolute/path/to/node", "/absolute/path/to/dotfiles/maxwell-github/bin/maxwell-github.mjs", "work"]
  }
}
```

The Herdr App rereads sources automatically. Buttons may take a minute to appear.
`MAXWELL_GITHUB_CONFIG` overrides the configuration path for CLI testing.

## Behavior

- PRs: all open PRs in the configured repositories, grouped into Mine,
  Needs my review (direct user requests), and Other open PRs (including bots).
  A PR can appear in Mine and Needs my review. Each section is newest first.
  Team membership expansion is not implemented.
- PR details include latest submitted reviews, pending review requests,
  unresolved review threads, conflicts, and checks on the latest commit.
  Required checks use GitHub's `isRequired`, not a naming heuristic.
  Requests are not represented as mandatory individual reviewers: GitHub's
  required review counts/code-owner rules don't map to that boolean.
  GitHub's unknown mergeability maps to `conflicts: false`; it is not a
  guarantee that a PR is mergeable.
- Issues: one combined GitHub Issues board, across all configured repos.
  Open issues go to Backlog unless labeled `status:in-progress` or
  `status:review` (Review wins if both). Closed issues override labels.
  Done holds issues closed as completed within the last 14 days; not-planned
  issues are excluded. Newest updated issues first in each column.
  Repo badges distinguish cards with the same issue number.
- Assignees and labels are shown. Assigned-to-you blocked issues get an
  attention indicator. Branches, linked PRs, issue types, estimates and
  time-in-column are not yet populated; no guesswork based on issue titles
  or update times.
- No labels, issues, PRs or workflows are created or changed. `info` advertises
  no `move`/`requeue` commands, so panels cannot offer those writes.

All connections paginate. Searches above GitHub's 1,000-result limit fail
explicitly instead of silently losing cards. Details fetch with four-item
concurrency; very large scopes may exceed the panels' 60-second timeout.

Cache: `~/.cache/maxwell/github-*.json` (`XDG_CACHE_HOME` supported), private
file permissions, atomic replacement. Keys include the repository configuration
and active account (or a credential hash for environment tokens). Configuration
or account changes invalidate prior data. `--refresh` bypasses the 60-second
cache. Fetch failures return the original cached timestamp and `stale.error`;
without a matching cache they exit nonzero with `{version, error}`.

## Tests

```sh
node --test maxwell-github/test.mjs
node herdr-app/test-maxwell-contract.mjs prs node "$PWD/maxwell-github/bin/maxwell-github.mjs" prs
node herdr-app/test-maxwell-contract.mjs work node "$PWD/maxwell-github/bin/maxwell-github.mjs" work
```

Manual commands:

```sh
node maxwell-github/bin/maxwell-github.mjs prs list --refresh
node maxwell-github/bin/maxwell-github.mjs work list --refresh
node maxwell-github/bin/maxwell-github.mjs prs pr 'owner/repo#123' --refresh
node maxwell-github/bin/maxwell-github.mjs work card 'owner/repo#42'
```
