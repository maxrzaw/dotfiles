// The built-in sample source ("command": "sample" in sources.json): fictional
// boards in the contract's shape. The sprint board is shaped as the real one
// will be: Up Next holds only my New/Ready items, then the in-progress
// columns, then one column for PO Approval and work done in the last 14 days,
// PO Approval first so the finished cards sit at the bottom. Some cards carry every field and some only
// the required ones, so the panel's handling of missing fields shows. Times
// are relative to now so ages and the sprint countdown stay meaningful.

const DAY = 86400000;
const ago = days => new Date(Date.now() - days * DAY).toISOString();
const ahead = days => new Date(Date.now() + days * DAY).toISOString();
const url = id => `https://work.example.com/items/${id}`;
const STORY = { name: "User Story", color: "#009ccc" };
const BUG = { name: "Bug", color: "#cc293d" };
const TASK = { name: "Task", color: "#f2cb1d" };
const ME = "Max Sample";

function card(fields) {
  return { url: url(fields.id), assignedToMe: fields.assignee === ME, ...fields };
}

function list() {
  return {
    version: 1,
    fetchedAt: new Date().toISOString(),
    boards: [
      {
        id: "sprint",
        title: "Platform sprint",
        url: "https://work.example.com/boards/platform",
        period: { title: "Sprint 12", start: ago(9), end: ahead(4) },
        columns: [
          {
            id: "next", title: "Up Next",
            cards: [
              card({ id: "5120", title: "Show order history on the account page", type: STORY, assignee: ME, estimate: 5,
                columnSince: ago(3), parent: { title: "Account self-service", url: url("5001") },
                badges: [{ text: "Needs Refinement", tone: "warning" }] }),
              card({ id: "5134", title: "Spike: compare search index options", type: STORY, assignee: ME, estimate: 2, columnSince: ago(1) }),
            ],
          },
          {
            id: "doing", title: "In Progress", limit: 3,
            cards: [
              card({ id: "5102", title: "Retry failed invoice webhooks with backoff", type: STORY, assignee: ME,
                estimate: 3, columnSince: ago(4), parent: { title: "Billing reliability", url: url("5000") },
                branches: ["users/me/webhook-retries"],
                prs: [
                  { title: "Retry failed invoice webhooks with backoff", url: "https://code.example.com/Billing.Service/pull/4087", state: "active" },
                  { title: "Add a retry count column to webhook events", url: "https://code.example.com/Billing.Service/pull/4061", state: "completed" },
                  { title: "Retry webhooks in a background job", url: "https://code.example.com/Billing.Service/pull/4052", state: "abandoned" },
                ],
                attention: { level: "normal", reason: "3 review comments to resolve" } }),
              card({ id: "5111", title: "Cart total is wrong after removing a coupon", type: BUG, assignee: "Jordan Patel",
                columnSince: ago(6), badges: [{ text: "Blocked", tone: "blocked" }, { text: "Prod", tone: "info" }],
                attention: { level: "high", reason: "Blocked on your answer about coupon rules" } }),
              card({ id: "5115", title: "Add a search index for product SKUs", type: STORY, assignee: "Jordan Patel",
                estimate: 5, columnSince: ago(2), branches: ["users/jpatel/sku-index"] }),
              card({ id: "5118", title: "Write the SKU index migration", type: TASK, assignee: "Riley Novak", estimate: 1, columnSince: ago(1) }),
            ],
          },
          {
            id: "review", title: "Code Review",
            cards: [
              card({ id: "5096", title: "Replace the date picker with the shared component", type: STORY, assignee: "Avery Chen",
                estimate: 2, columnSince: ago(1), branches: ["users/achen/shared-date-picker"],
                prs: [{ title: "Replace the date picker with the shared component", url: "https://code.example.com/Storefront.UI/pull/4095", state: "active" }],
                attention: { level: "normal", reason: "Waiting on your review" } }),
            ],
          },
          {
            id: "test", title: "Testing",
            cards: [
              card({ id: "5088", title: "Cache packages between pipeline runs", type: STORY, assignee: "Riley Novak",
                estimate: 3, columnSince: ago(2), attention: { level: "low", reason: "You're the tester when it's ready" } }),
            ],
          },
          {
            id: "completed", title: "PO Approval / Done", done: true,
            cards: [
              card({ id: "5079", title: "Show delivery estimates on the cart page", type: STORY, assignee: ME, estimate: 3,
                columnSince: ago(1), status: { text: "PO Approval", tone: "info" },
                attention: { level: "low", reason: "Waiting on the PO" } }),
              card({ id: "5071", title: "Document the local setup script", type: STORY, assignee: ME, estimate: 1, columnSince: ago(2),
                status: { text: "Done" },
                prs: [
                  { title: "Document the local setup script", url: "https://code.example.com/Storefront.UI/pull/4070", state: "completed" },
                  { title: "Link the setup script from the README", url: "https://code.example.com/Docs/pull/4072", state: "completed" },
                ] }),
              card({ id: "5064", title: "Drop the unused tax columns", type: STORY, assignee: "Riley Novak", estimate: 2, columnSince: ago(5),
                status: { text: "Done" } }),
            ],
          },
        ],
      },
      {
        id: "bugs",
        title: "Bug triage",
        columns: [
          { id: "new", title: "New", total: 5, cards: [
            card({ id: "5150", title: "Search box loses focus on mobile", type: BUG, columnSince: ago(1),
              attention: { level: "normal" } }),
            { id: "5152", title: "Typo on the receipt email" },
          ] },
          { id: "triaged", title: "Triaged", cards: [] },
        ],
      },
    ],
  };
}

/** Answers a command the way a real source would. */
export function sample(args) {
  const [command, id] = args;
  if (command === "info") return { version: 1, commands: ["info", "list", "card"] };
  const body = list();
  if (command === "list") return body;
  if (command === "card") {
    const found = body.boards.flatMap(b => b.columns.flatMap(c => c.cards)).find(c => c.id === id) ?? null;
    return { version: 1, fetchedAt: body.fetchedAt, card: found };
  }
  throw Object.assign(new Error(`sample: unknown command "${command}"`), { kind: "failed" });
}
