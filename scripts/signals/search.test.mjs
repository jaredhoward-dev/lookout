import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { buildIndex, readRecord, search } from "./search.mjs";

let dir;
let db;
const record = (source, date, title, body) =>
  `---\nsource: "${source}"\nid: "x"\ntitle: ${JSON.stringify(title)}\ndate: "${date}"\nurl: "https://a.gov"\n---\n\n${body}\n`;

before(() => {
  dir = mkdtempSync(join(tmpdir(), "search-"));
  mkdirSync(join(dir, "a/2026"), { recursive: true });
  writeFileSync(join(dir, "a/2026/1.md"), record("a", "2026-01-01", 'On "Trade": part 1', "New tariffs on coal."));
  writeFileSync(join(dir, "a/2026/2.md"), record("b", "2026-02-01", "Oil", "A tariff on oil, and --- a rule."));
  db = buildIndex(dir);
});
after(() => rmSync(dir, { recursive: true, force: true }));

test("reads the header back exactly", () => {
  const doc = readRecord(record("a", "2026-01-01", 'On "Trade": part 1', "Body"));
  assert.equal(doc.title, 'On "Trade": part 1');
  assert.equal(doc.body, "Body\n");
  assert.throws(() => readRecord("no header here"), /no header/);
});

test("finds word forms, newest first", () => {
  assert.deepEqual(search(db, ["tariffs"]).map((row) => row.title), ["Oil", 'On "Trade": part 1']);
});

test("needs every word, and filters by source and date", () => {
  assert.equal(search(db, ["tariff", "coal"]).length, 1);
  assert.equal(search(db, ["tariff"], { source: "b" }).length, 1);
  assert.equal(search(db, ["tariff"], { since: "2026-01-15" }).length, 1);
  assert.equal(search(db, ["tariff"], { limit: 1 }).length, 1);
});

test("punctuation in a search is text, not query syntax", () => {
  for (const word of ['"', "coal*", "NOT", "title:oil", "a-b", "("]) assert.doesNotThrow(() => search(db, [word]));
});

test("names the file when a record is damaged", () => {
  const bad = mkdtempSync(join(tmpdir(), "search-bad-"));
  writeFileSync(join(bad, "broken.md"), "oops");
  assert.throws(() => buildIndex(bad), /broken\.md: no header/);
  rmSync(bad, { recursive: true, force: true });
});
