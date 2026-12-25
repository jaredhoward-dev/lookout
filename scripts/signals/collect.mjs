#!/usr/bin/env node
/**
 * Archive official statements and actions as text files.
 *
 *   node scripts/signals/collect.mjs --out <dir> [--source <id> | --daily] [--limit <n>]
 *
 * --daily collects only the sources whose own list reaches back under two weeks,
 * which a weekly run would miss items from.
 *
 * Writes <out>/<source>/<year>/<date>-<id>.md and never changes or deletes a file
 * that exists: pages get edited and removed, and the archive is the record.
 * Exits 1 if any source or document failed, after saving everything that worked.
 * A source that needs settings it does not have is reported and is not a failure,
 * unless it was asked for by name.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { SOURCES } from "./sources.mjs";

const PER_SOURCE = 4; // documents fetched at once from one site
const MIN_TEXT = 40; // shorter than this means the page layout changed

async function get(url, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: { "user-agent": "lookout-signal-collector" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
  // GovInfo answers a missing document with its error page and status 200.
  if (response.url && new URL(response.url).pathname === "/error") throw new Error(`error page from ${url}`);
  return response.text();
}

/** Files are named <date>-<id>.md; the date can come from the text itself. */
function archivedNames(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .map((path) => String(path).split("/").at(-1))
    .filter((name) => name.endsWith(".md"));
}

function render(source, item, date, text) {
  const meta = { source: source.id, id: item.id, title: item.title, date, url: item.url };
  if (date !== item.date) meta.released = item.date;
  const lines = Object.entries(meta).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return `---\n${lines.join("\n")}\n---\n\n${text}\n`;
}

export async function collectSource(source, { out, limit = Infinity, fetchImpl = fetch, env = process.env }) {
  const result = { source: source.id, listed: 0, saved: [], failures: [] };
  let items;
  try {
    if (source.open) {
      const opened = await source.open({ env, fetchImpl });
      if (opened.notConfigured) return { ...result, notConfigured: opened.notConfigured };
      items = opened.items;
      result.failures.push(...opened.failures.map((failure) => `${source.id}: ${failure}`));
    } else {
      items = source.list(await get(source.feed, fetchImpl));
      if (items.length === 0 && !source.mayBeEmpty) throw new Error("feed listed nothing");
    }
  } catch (error) {
    result.failures.push(`${source.id}: ${error.message}`);
    return result;
  }
  result.listed = items.length;

  const dir = join(out, source.id);
  const names = archivedNames(dir);
  const have = new Set(names);
  // Where the date comes from the text, only the id is known before fetching.
  const known = (item) =>
    source.dateFromText
      ? names.some((name) => name.slice(11) === `${item.id}.md`)
      : have.has(`${item.date}-${item.id}.md`);
  const queue = items.filter((item) => !known(item)).slice(0, limit);

  const save = async (item) => {
    try {
      let text = item.load ? await item.load() : item.text;
      if (text === undefined) {
        // The address came from the feed; never follow it to another site.
        const target = new URL(item.textUrl);
        if (target.protocol !== "https:" || target.host !== new URL(source.feed).host) {
          throw new Error(`refusing to fetch from ${target.host}`);
        }
        text = source.extract(await get(target.href, fetchImpl));
        if (source.pauseMs) await sleep(source.pauseMs); // the site states a request limit
      }
      if (text.length < (source.minText ?? MIN_TEXT)) throw new Error("almost no text; layout may have changed");
      const date = source.dateFromText?.(text) ?? item.date;
      const path = join(dir, date.slice(0, 4), `${date}-${item.id}.md`);
      if (existsSync(path)) throw new Error(`${path} already exists; not overwriting`);
      mkdirSync(dirname(path), { recursive: true });
      // Rename into place, so an interrupted run leaves no half-written record.
      writeFileSync(`${path}.partial`, render(source, item, date, text));
      renameSync(`${path}.partial`, path);
      result.saved.push(path);
    } catch (error) {
      result.failures.push(`${source.id}/${item.id}: ${error.message}`);
    }
  };
  await Promise.all(
    Array.from({ length: PER_SOURCE }, async () => {
      while (queue.length > 0) await save(queue.shift());
    }),
  );
  result.saved.sort();
  return result;
}

/** Asked for by name, a source that cannot run is a failure; in a full run it is a note. */
export const runFailed = (results, named) =>
  results.some((result) => result.failures.length > 0 || (named && result.notConfigured));

const DAILY_UNDER_DAYS = 14; // a list shorter than this can lose items between weekly runs

/** Every source, the one named, or for a daily run those whose list is known to be short. */
export function chooseSources(sources, { source, daily } = {}) {
  if (source && daily) throw new Error("--daily and --source cannot be used together");
  if (daily) return sources.filter((entry) => entry.holdsDays < DAILY_UNDER_DAYS);
  const chosen = sources.filter((entry) => !source || entry.id === source);
  if (chosen.length === 0) {
    throw new Error(`unknown source; use one of: ${sources.map((s) => s.id).join(", ")}`);
  }
  return chosen;
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      source: { type: "string" },
      daily: { type: "boolean" },
      limit: { type: "string" },
    },
  });
  const out = resolve(values.out ?? process.env.LOOKOUT_ARCHIVE ?? "../lookout-private/archive");
  if (!existsSync(dirname(out)) || !statSync(dirname(out)).isDirectory()) {
    throw new Error(`${dirname(out)} does not exist; pass --out or set LOOKOUT_ARCHIVE`);
  }
  const limit = values.limit === undefined ? Infinity : Number(values.limit);
  if (!(limit > 0)) throw new Error("--limit must be a positive number");
  const chosen = chooseSources(SOURCES, values);

  const results = await Promise.all(chosen.map((source) => collectSource(source, { out, limit })));
  for (const { source, listed, saved, failures, notConfigured } of results) {
    if (notConfigured) {
      console.log(`${source}: NOT CONFIGURED, nothing collected: ${notConfigured}`);
      continue;
    }
    console.log(`${source}: ${listed} listed, ${saved.length} new, ${failures.length} failed`);
    for (const path of saved) console.log(`  + ${path}`);
    for (const failure of failures) console.error(`  ! ${failure}`);
  }
  if (runFailed(results, Boolean(values.source))) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`signals: ${error.message}`);
    process.exitCode = 1;
  });
}
