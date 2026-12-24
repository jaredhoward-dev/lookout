import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { formatReport, MIN_SCORED, parsePredictions, summarize } from "./score.mjs";

const HEAD = "| Made | Claim | Odds | Check on | Result | Score |\n| --- | --- | --- | --- | --- | --- |\n";
const table = (...rows) => `# Predictions\n\nHow it works.\n\n${HEAD}${rows.join("\n")}\n`;
const row = (odds, result = "", score = "", checkOn = "2026-02-01") =>
  `| 2026-01-01 | It rains in Exampleville | ${odds} | ${checkOn} | ${result} | ${score} |`;
const problemsOf = (...rows) => parsePredictions(table(...rows)).problems;

let dir;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "score-"));
});
after(() => rmSync(dir, { recursive: true, force: true }));

function run(text, ...args) {
  const file = join(dir, "predictions.md");
  writeFileSync(file, text);
  const script = fileURLToPath(new URL("./score.mjs", import.meta.url));
  return spawnSync(process.execPath, [script, "--file", file, "--today", "2026-03-01", ...args], { encoding: "utf8" });
}

test("averages the Brier score over scored rows only", () => {
  const { rows, problems } = parsePredictions(
    table(row("80%", "Yes", "0.04"), row("40%", "No: dry all month", "0.16"), row("90%", "Void (not held)", "void"), row("50%")),
  );
  assert.deepEqual(problems, []);
  const summary = summarize(rows, "2026-01-15");
  assert.ok(Math.abs(summary.brier - 0.1) < 1e-9);
  assert.deepEqual([summary.total, summary.scored, summary.void, summary.open], [4, 2, 1, 1]);
});

test("reads 1 and 0 as outcomes, and scores rounded to two decimals", () => {
  const { rows, problems } = parsePredictions(table(row("62%", "1", "0.14"), row("5%", "0", "0.00"), row("5%", "0", "0.0025")));
  assert.deepEqual(problems, []);
  assert.deepEqual(rows.map((each) => each.outcome), [1, 0, 0]);
});

test("lists open rows from their check date on, oldest first", () => {
  const { rows } = parsePredictions(
    table(row("10%", "", "", "2026-03-01"), row("20%"), row("30%", "", "", "2026-03-02"), row("40%", "No", "0.16")),
  );
  assert.deepEqual(summarize(rows, "2026-03-01").due.map((each) => each.odds), [20, 10]);
});

test("puts every odds value in one band, and a claim and its opposite in matching ones", () => {
  const bandOf = (odds) =>
    summarize([{ status: "scored", odds, outcome: 1, brier: 0, checkOn: "2026-02-01" }], "2026-03-01").bands.map((band) => band.count);
  for (let odds = 1; odds <= 99; odds += 1) {
    assert.equal(bandOf(odds).reduce((a, b) => a + b), 1);
    assert.deepEqual(bandOf(odds), bandOf(100 - odds).reverse());
  }
});

test("compares the average odds in a band with how often it happened", () => {
  const { rows } = parsePredictions(table(row("80%", "Yes", "0.04"), row("90%", "No", "0.81")));
  assert.deepEqual(summarize(rows, "2026-03-01").bands.at(-1), { from: 80, to: 99, count: 2, said: 85, happened: 50 });
});

test("warns until there are enough scored predictions", () => {
  const report = (count) =>
    formatReport(summarize(parsePredictions(table(...Array(count).fill(row("80%", "Yes", "0.04")))).rows, "2026-03-01"));
  assert.match(report(0), /WARNING: too few/);
  assert.doesNotMatch(report(0), /Brier|NaN/);
  assert.match(report(MIN_SCORED - 1), /WARNING: too few/);
  assert.match(report(9), /80–99%.*too few/);
  assert.doesNotMatch(report(MIN_SCORED), /WARNING|too few/);
});

test("says when results were filled in before the check date", () => {
  const { rows } = parsePredictions(table(row("80%", "Yes", "0.04")));
  assert.match(formatReport(summarize(rows, "2026-01-15")), /1 scored before the check date/);
  assert.doesNotMatch(formatReport(summarize(rows, "2026-02-01")), /before the check date/);
});

test("reports each kind of bad row with its line", () => {
  const cases = [
    ["| 2026-01-01 | Too short | 50% | 2026-02-01 |", /4 columns/],
    ["| 2026-02-30 | Rain | 50% | 2026-04-01 | | |", /bad date made/],
    ["| Jan 1 | Rain | 50% | 2026-04-01 | | |", /bad date made/],
    ["2026-01-01, a row that lost its pipes", /1 columns/],
    ["| 2026-01-01 | | 50% | 2026-02-01 | | |", /no claim/],
    [row("0%"), /odds must be/],
    [row("100%"), /odds must be/],
    [row("about 50%"), /odds must be/],
    [row("50%", "", "", "soon"), /bad check date/],
    [row("50%", "", "", "2026-01-01"), /not after/],
    [row("50%", "", "0.25"), /score but no result/],
    [row("80%", "Yes", ""), /give 0\.0400/],
    [row("80%", "Yes", "0.64"), /give 0\.0400/],
    [row("80%", "Partly", "0.04"), /must start with yes, no or void/],
    [row("80%", "No ruling yet", "0.64"), /must start with yes, no or void/],
    [row("80%", "0.5", "0.09"), /must start with yes, no or void/],
    [row("80%", "Void", "0.64"), /void result needs/],
  ];
  for (const [bad, message] of cases) {
    const problems = problemsOf(row("50%"), bad);
    assert.equal(problems.length, 1, bad);
    assert.equal(problems[0].line, 8, bad);
    assert.match(problems[0].message, message);
  }
});

test("reports rows cut off from the table, a missing rule line and a renamed column", () => {
  assert.match(problemsOf(row("50%"), "", row("60%"))[0].message, /outside a table/);
  assert.match(parsePredictions(`${HEAD.split("\n")[0]}\n${row("50%")}`).problems[0].message, /expected the/);
  const renamed = parsePredictions(table(row("50%")).replace("Odds", "Chance"));
  assert.equal(renamed.rows.length, 0);
  assert.match(renamed.problems.at(-1).message, /no table headed/);
  assert.match(parsePredictions("").problems[0].message, /no table headed/);
});

test("reads escaped pipes and Windows line endings", () => {
  const { rows, problems } = parsePredictions(table(row("50%").replace("rains", "rains \\| snows")).replaceAll("\n", "\r\n"));
  assert.deepEqual(problems, []);
  assert.equal(rows[0].claim, "It rains \\| snows in Exampleville");
});

test("the command exits 1 on a bad row, and still reports the good ones", () => {
  const bad = run(table(row("80%", "Yes", "0.04"), row("eighty")));
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /predictions\.md:8: odds must be/);
  assert.match(bad.stderr, /incomplete/);
  assert.match(bad.stdout, /1 predictions: 1 scored/);
  const good = run(table(row("80%", "Yes", "0.04"), row("50%")));
  assert.equal(good.status, 0);
  assert.equal(good.stderr, "");
  assert.match(good.stdout, /no result: 1\n {2}line 8 {2}2026-02-01 {2}50%/);
  assert.equal(run(table(row("50%")), "--today", "tomorrow").status, 1);
});
