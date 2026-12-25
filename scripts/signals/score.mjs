#!/usr/bin/env node
/**
 * Scores past predictions against what happened. Reads only; never edits the file.
 *
 *   node scripts/signals/score.mjs [--file <predictions.md>] [--today YYYY-MM-DD]
 *
 * Exits 1 if any row can't be read. The rows that can be read are still reported,
 * with a note that the figures are incomplete.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const COLUMNS = ["Made", "Claim", "Odds", "Check on", "Result", "Score"];
/** With 30 scored, chance alone still moves a hit rate near 50% by about 9 points. */
export const MIN_SCORED = 30;
export const MIN_IN_BAND = 10;
/** Mirror images around 50%, so a claim and its opposite land in matching bands. */
const BANDS = [[1, 20], [21, 40], [41, 59], [60, 79], [80, 99]];
const OUTCOMES = { yes: 1, 1: 1, no: 0, 0: 0, void: null };

function isDate(text) {
  if (!/^\d{4}-\d\d-\d\d$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  // JavaScript rolls 30 February over to March, so compare it with what was written.
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

/** Splits on every pipe except an escaped one, as Markdown does. */
const cellsOf = (line) =>
  line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim());

/** The outcome word, alone or followed by a note: "No", "Yes: see the ruling", "Void (not held)". */
function readOutcome(result) {
  const word = result.match(/^(yes|no|void|1|0)(?=$|[:;,.](?:\s|$)|\s+[(–—-])/i)?.[1];
  return word === undefined ? undefined : OUTCOMES[word.toLowerCase()];
}

function readRow(line) {
  const cells = cellsOf(line);
  if (cells.length !== COLUMNS.length) throw new Error(`${cells.length} columns, not ${COLUMNS.length}`);
  const [made, claim, odds, checkOn, result, score] = cells;
  if (!isDate(made)) throw new Error(`bad date made "${made}"`);
  if (!claim) throw new Error("no claim");
  if (!/^[1-9]\d?%$/.test(odds)) throw new Error(`odds must be a whole number from 1% to 99%, not "${odds}"`);
  if (!isDate(checkOn)) throw new Error(`bad check date "${checkOn}"`);
  if (checkOn <= made) throw new Error("check date is not after the day it was made");
  const row = { made, claim, odds: Number.parseInt(odds, 10), checkOn };
  if (!result) {
    if (score) throw new Error("has a score but no result");
    return { ...row, status: "open" };
  }
  const outcome = readOutcome(result);
  if (outcome === undefined) throw new Error(`result must start with yes, no or void, not "${result}"`);
  if (outcome === null) {
    if (score.toLowerCase() !== "void") throw new Error(`a void result needs "void" as its score, not "${score}"`);
    return { ...row, status: "void" };
  }
  const brier = (row.odds / 100 - outcome) ** 2;
  // Written scores may be rounded to two decimals.
  if (!/^(?:0?\.\d+|0)$/.test(score) || Math.abs(Number(score) - brier) > 0.005 + 1e-9) {
    throw new Error(`score is "${score}" but ${odds} and this result give ${brier.toFixed(4)}`);
  }
  return { ...row, status: "scored", outcome, brier };
}

/** Inside a table every line is read or reported; outside one, any line with a pipe is reported. */
export function parsePredictions(text) {
  const rows = [];
  const problems = [];
  let tables = 0;
  let inTable = false;
  let expectRule = false;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const report = (message) => problems.push({ line: index + 1, message });
    if (expectRule) {
      expectRule = false;
      const rule = cellsOf(line);
      if (rule.length === COLUMNS.length && rule.every((cell) => /^:?-+:?$/.test(cell))) continue;
      report("expected the | --- | line under the column names");
    }
    if (!line.trim()) {
      inTable = false;
    } else if (cellsOf(line).join("|") === COLUMNS.join("|")) {
      tables += 1;
      inTable = expectRule = true;
    } else if (inTable) {
      try {
        rows.push({ line: index + 1, ...readRow(line) });
      } catch (error) {
        report(error.message);
      }
    } else if (line.includes("|")) {
      report(`table row outside a table headed ${COLUMNS.join(", ")}`);
    }
  }
  if (tables === 0) problems.push({ line: 1, message: `no table headed ${COLUMNS.join(", ")}` });
  return { rows, problems };
}

const mean = (numbers) => numbers.reduce((sum, number) => sum + number, 0) / numbers.length;

export function summarize(rows, today) {
  const scored = rows.filter((row) => row.status === "scored");
  const open = rows.filter((row) => row.status === "open");
  return {
    total: rows.length,
    scored: scored.length,
    void: rows.filter((row) => row.status === "void").length,
    open: open.length,
    early: scored.filter((row) => row.checkOn > today).length,
    due: open.filter((row) => row.checkOn <= today).sort((a, b) => a.checkOn.localeCompare(b.checkOn)),
    brier: scored.length ? mean(scored.map((row) => row.brier)) : null,
    bands: BANDS.map(([from, to]) => {
      const inBand = scored.filter((row) => row.odds >= from && row.odds <= to);
      return {
        from,
        to,
        count: inBand.length,
        said: inBand.length ? mean(inBand.map((row) => row.odds)) : null,
        happened: inBand.length ? mean(inBand.map((row) => row.outcome)) * 100 : null,
      };
    }),
  };
}

export function formatReport(summary) {
  const lines = [`${summary.total} predictions: ${summary.scored} scored, ${summary.open} open, ${summary.void} void`];
  lines.push("", `Check date reached with no result: ${summary.due.length}`);
  for (const { line, checkOn, odds, claim } of summary.due) lines.push(`  line ${line}  ${checkOn}  ${odds}%  ${claim}`);
  lines.push("");
  if (summary.scored < MIN_SCORED) {
    lines.push(`WARNING: too few to mean anything. ${summary.scored} scored; wait for at least ${MIN_SCORED} before judging the odds.`);
  }
  if (summary.scored === 0) return lines.join("\n");
  lines.push(`Brier score: ${summary.brier.toFixed(3)} (0 is perfect; always saying 50% scores 0.250)`);
  if (summary.early > 0) {
    lines.push(`${summary.early} scored before the check date. Things that happen can settle early and things that don't usually can't, so this can skew the figures.`);
  }
  lines.push("", "Odds given   Count   Average odds   Happened");
  for (const { from, to, count, said, happened } of summary.bands) {
    const [average, rate] = count ? [`${said.toFixed(0)}%`, `${happened.toFixed(0)}%`] : ["-", "-"];
    const note = count > 0 && count < MIN_IN_BAND ? "   too few" : "";
    lines.push(`${`${from}–${to}%`.padEnd(10)}${String(count).padStart(8)}${average.padStart(15)}${rate.padStart(11)}${note}`);
  }
  return lines.join("\n");
}

function localToday() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}

function main() {
  const { values } = parseArgs({ options: { file: { type: "string" }, today: { type: "string" } } });
  const today = values.today ?? localToday();
  if (!isDate(today)) throw new Error("--today must be a date like 2026-01-31");
  const file = resolve(values.file ?? process.env.LOOKOUT_PREDICTIONS ?? "../lookout-private/predictions.md");
  const { rows, problems } = parsePredictions(readFileSync(file, "utf8"));
  for (const { line, message } of problems) console.error(`${file}:${line}: ${message}`);
  if (problems.length > 0) {
    console.error(`signals: ${problems.length} problem(s). The figures are incomplete until they are fixed.`);
    process.exitCode = 1;
  }
  console.log(formatReport(summarize(rows, today)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`signals: ${error.message}`);
    process.exitCode = 1;
  }
}
