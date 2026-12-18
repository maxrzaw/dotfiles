// The built-in sample source ("command": "sample" in sources.json): fictional
// PRs in the contract's shape, covering every state the panel can show, in
// three sections; the last overlaps the others, as a rule-based section would.
// Times are relative to now so the ages stay meaningful.

const HOUR = 3600000;
const ME = "Max Sample";
const ago = hours => new Date(Date.now() - hours * HOUR).toISOString();
const pull = (repo, id) => `https://code.example.com/${repo}/pull/${id}`;
const run = n => `https://ci.example.com/runs/${n}`;
// Builds can be re-queued; status gates (named "... gate") come from outside and can't.
const check = (id, name, required, state, url = null) => ({ id, name, required, state, url, canRequeue: !/gate$/i.test(name) });
const group = (name, vote = "none", required = true) => ({ name, required, group: true, vote });
const person = (name, vote = "none", required = false) => ({ name, required, group: false, vote });

function pr(fields) {
  return {
    byMe: fields.author === ME, draft: false, conflicts: false, targetBranch: "main", threads: { total: 0, active: 0 }, checks: [],
    ...fields,
    url: pull(fields.repo, fields.id),
  };
}

const waitingOn = name => p => p.reviewers.some(r => r.group && r.required && r.name === name && r.vote === "none");

function list() {
  const mine = [
      pr({
        id: "4102", repo: "Storefront.UI", title: "Show delivery estimates on the cart page",
        author: ME, createdAt: ago(20), draft: true, sourceBranch: "users/me/delivery-estimates",
        reviewers: [], threads: { total: 2, active: 0 },
        checks: [
          check("c1", "Storefront.UI-PR", true, "notRun"),
          check("c2", "Lint", true, "notRun"),
          check("c3", "Visual tests", false, "failed", run(9120)),
        ],
      }),
      pr({
        id: "4087", repo: "Billing.Service", title: "Retry failed invoice webhooks with backoff",
        author: ME, createdAt: ago(50), sourceBranch: "users/me/webhook-retries",
        reviewers: [group("Platform Developers"), group("DB Approvers"), person("Priya Raman", "approvedWithSuggestions")],
        threads: { total: 5, active: 3 },
        checks: [
          check("c4", "Billing.Service-PR", true, "running", run(9131)),
          check("c5", "Code quality gate", true, "passed"),
        ],
      }),
      pr({
        id: "3990", repo: "Infra.Pipelines", title: "Cache NuGet packages between pipeline runs",
        author: ME, createdAt: ago(24 * 6), sourceBranch: "users/me/nuget-cache",
        reviewers: [group("Pipeline Approvers", "approved")],
        threads: { total: 1, active: 0 },
        checks: [check("c6", "Pipelines-Validate", true, "passed", run(8990))],
      }),
      pr({
        id: "3721", repo: "Docs", title: "Document the local setup script",
        author: ME, createdAt: ago(24 * 40), sourceBranch: "users/me/setup-docs",
        reviewers: [], threads: null,
      }),
  ];
  const team = [
        pr({
          id: "4110", repo: "Catalog.Service", title: "Add a search index for product SKUs",
          author: "Jordan Patel", createdAt: ago(3), sourceBranch: "users/jpatel/sku-index",
          reviewers: [group("Platform Developers")], threads: { total: 1, active: 1, mine: { waiting: 1, replied: 0 } },
          changedAt: ago(1),
          checks: [
            check("c7", "Catalog.Service-PR", true, "failed", run(9140)),
            check("c8", "AI review", false, "notRun"),
          ],
        }),
        pr({
          id: "4095", repo: "Storefront.UI", title: "Replace the date picker with the shared component",
          author: "Avery Chen", createdAt: ago(28), sourceBranch: "users/achen/shared-date-picker",
          reviewers: [group("Platform Developers"), person("Sam Okafor", "waitingForAuthor"), person(ME, "approvedWithSuggestions")],
          threads: { total: 4, active: 2 }, myVote: { vote: "approvedWithSuggestions", at: ago(6) }, changedAt: ago(20),
          checks: [check("c9", "Storefront.UI-PR", true, "passed", run(9101))],
        }),
        pr({
          id: "4031", repo: "Catalog.Service", title: "Rename the legacy inventory tables",
          author: "Riley Novak", createdAt: ago(24 * 9), conflicts: true, sourceBranch: "feature/inventory-rename",
          reviewers: [group("Platform Developers"), group("DB Approvers")],
          checks: [
            check("c10", "Catalog.Service-PR", true, "notRun"),
            check("c11", "Code quality gate", true, "notRun"),
          ],
        }),
        pr({
          id: "3954", repo: "Billing.Service", title: "Drop the unused tax columns",
          author: "Riley Novak", createdAt: ago(24 * 18), sourceBranch: "users/rnovak/drop-tax-columns",
          reviewers: [group("Platform Developers"), group("DB Approvers", "rejected"), person(ME, "waitingForAuthor")],
          threads: { total: 6, active: 2 }, myVote: { vote: "waitingForAuthor", at: ago(24 * 2) }, changedAt: ago(5),
          checks: [check("c12", "Migrations-PR", true, "passed", run(8870))],
        }),
  ];
  return {
    version: 1,
    fetchedAt: new Date().toISOString(),
    allUrl: "https://code.example.com/pulls",
    sections: [
      { id: "mine", title: "Mine", empty: "No open PRs.", prs: mine },
      { id: "platform", title: "Platform review", empty: "Nothing waiting on the team.", prs: team },
      { id: "db", title: "Needs DB Approvers", prs: [...mine, ...team].filter(waitingOn("DB Approvers")) },
    ],
  };
}

/** Answers a command the way a real source would. */
export function sample(args) {
  const [command, id] = args;
  if (command === "info") return { version: 1, commands: ["info", "list", "pr", "requeue"] };
  if (command === "requeue") return { version: 1, ok: true };
  const body = list();
  if (command === "list") return body;
  if (command === "pr") {
    const found = body.sections.flatMap(x => x.prs).find(p => p.id === id) ?? null;
    return { version: 1, fetchedAt: body.fetchedAt, pr: found };
  }
  throw Object.assign(new Error(`sample: unknown command "${command}"`), { kind: "failed" });
}
