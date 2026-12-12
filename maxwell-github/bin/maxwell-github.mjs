#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { graphql, fetchPr, accountKey } from "../github.mjs";
import { cachedList, normalizePr, validateConfig } from "../source.mjs";

async function main() {
  const [kind, command, ...rest] = process.argv.slice(2);
  if (!["prs", "work"].includes(kind)) throw new Error("Usage: maxwell-github.mjs <prs|work> <info|list|pr|card> [id] [--refresh]");
  const commands = ["info", "list", kind === "prs" ? "pr" : "card"];
  if (!commands.includes(command)) throw new Error(`Unsupported command: ${command}. Available: ${commands.join(", ")}`);
  if (command === "info" && !rest.length) return { version: 1, commands };
  const refresh = rest.includes("--refresh");
  const args = rest.filter(a => a !== "--refresh");
  if ((command === "info" && rest.length) || (command === "list" && args.length) || (["pr", "card"].includes(command) && args.length !== 1)) throw new Error(`Invalid arguments for ${command}.`);
  const file = process.env.MAXWELL_GITHUB_CONFIG || join(homedir(), ".config/maxwell/github.json");
  let parsed;
  try { parsed = JSON.parse(await readFile(file, "utf8")); }
  catch (e) { throw new Error(`Cannot read ${file}: ${e.message}. See maxwell-github/README.md for setup.`); }
  const config = validateConfig(parsed);
  const cacheConfig = { ...config, account: await accountKey() };
  const cacheRoot = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "maxwell");
  const cacheFile = join(cacheRoot, `github-${kind}.json`);
  if (command === "pr") {
    const match = /^(.*)#(\d+)$/.exec(args[0]);
    if (!match || !config.repositories.includes(match[1])) throw new Error("PR id must be a configured owner/repo#number.");
    const suffix = createHash("sha256").update(args[0]).digest("hex").slice(0, 24);
    return cachedList({
      kind, config: { ...cacheConfig, id: args[0] }, refresh, cacheFile: join(cacheRoot, `github-pr-${suffix}.json`),
      load: async () => {
        const { viewer } = await graphql("query { viewer { login } }");
        const raw = await fetchPr(match[1], Number(match[2]));
        return { version: 1, fetchedAt: new Date().toISOString(), pr: raw ? normalizePr(raw, viewer.login) : null };
      },
    });
  }
  const body = await cachedList({ kind, config: cacheConfig, cacheFile, refresh });
  if (command === "card") {
    const card = body.boards.flatMap(b => b.columns.flatMap(c => c.cards)).find(c => c.id === args[0]) ?? null;
    return { version: 1, fetchedAt: body.fetchedAt, card, ...(body.stale ? { stale: body.stale } : {}) };
  }
  return body;
}

try {
  console.log(JSON.stringify(await main()));
} catch (e) {
  console.log(JSON.stringify({ version: 1, error: e.message }));
  process.exitCode = 1;
}
