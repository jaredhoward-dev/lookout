#!/usr/bin/env node
/**
 * Full-text search over the archive.
 *
 *   node scripts/signals/search.mjs [--archive <dir>] [--source <id>] [--since YYYY-MM-DD] [--limit <n>] <words>
 *
 * The text files are the record. The database is an index built from them in
 * memory on every run, so it can never be stale or need migrating or backing up.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export function readRecord(text) {
  const match = text.match(/^---\n([\s\S]*?)\n---\n\n([\s\S]*)$/);
  if (!match) throw new Error("no header");
  const meta = {};
  for (const line of match[1].split("\n")) {
    const at = line.indexOf(": ");
    meta[line.slice(0, at)] = JSON.parse(line.slice(at + 2));
  }
  return { ...meta, body: match[2] };
}

export function buildIndex(archive) {
  const db = new DatabaseSync(":memory:");
  db.exec("create virtual table docs using fts5(title, body, source unindexed, date unindexed, url unindexed, path unindexed, tokenize='porter unicode61')");
  const insert = db.prepare("insert into docs (title, body, source, date, url, path) values (?, ?, ?, ?, ?, ?)");
  db.exec("begin");
  for (const name of readdirSync(archive, { recursive: true }).map(String)) {
    if (!name.endsWith(".md")) continue;
    const path = join(archive, name);
    try {
      const doc = readRecord(readFileSync(path, "utf8"));
      insert.run(doc.title, doc.body, doc.source, doc.date, doc.url, path);
    } catch (error) {
      throw new Error(`${path}: ${error.message}`);
    }
  }
  db.exec("commit");
  return db;
}

/** Every word must appear. Words are quoted, so punctuation is never syntax. */
export function search(db, words, { source = null, since = "", limit = 20 } = {}) {
  const query = words.map((word) => `"${word.replaceAll('"', '""')}"`).join(" ");
  return db
    .prepare(
      `select date, source, title, path, snippet(docs, 1, '[', ']', ' … ', 24) as excerpt
       from docs where docs match ? and (? is null or source = ?) and date >= ?
       order by date desc, rank limit ?`,
    )
    .all(query, source, source, since, limit);
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      archive: { type: "string" }, source: { type: "string" },
      since: { type: "string" }, limit: { type: "string" },
    },
  });
  const words = positionals.flatMap((part) => part.split(/\s+/)).filter(Boolean);
  if (words.length === 0) throw new Error("give at least one word to search for");
  const archive = resolve(values.archive ?? process.env.LOOKOUT_ARCHIVE ?? "../lookout-private/archive");
  if (!existsSync(archive)) throw new Error(`${archive} does not exist; run pnpm signals:collect first`);
  const limit = Number(values.limit ?? 20);
  if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit must be a whole number above 0");
  const found = search(buildIndex(archive), words, { source: values.source, since: values.since, limit });
  for (const { date, source, title, path, excerpt } of found) {
    console.log(`${date}  ${source}  ${title}\n  ${excerpt.replace(/\s+/g, " ")}\n  ${path}\n`);
  }
  console.log(`${found.length} found`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`signals: ${error.message}`);
    process.exitCode = 1;
  }
}
