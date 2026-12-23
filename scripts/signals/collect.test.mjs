import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { collectSource } from "./collect.mjs";
import { SOURCES } from "./sources.mjs";

const source = (id) => SOURCES.find((entry) => entry.id === id);
const LONG = "The President. We will be announcing new measures on trade next week.";

let out;
beforeEach(() => { out = mkdtempSync(join(tmpdir(), "signals-")); });
afterEach(() => { rmSync(out, { recursive: true, force: true }); });

/** A fake web: address to body. Anything else is a 404. Records what was asked for. */
function web(pages) {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    return url in pages
      ? { ok: true, status: 200, text: async () => pages[url] }
      : { ok: false, status: 404, text: async () => "" };
  };
  return { asked, fetchImpl };
}

const remarks = source("presidential-remarks");
const remarksFeed = (...numbers) =>
  numbers
    .map((n) => `<item><guid>DCPD-${n}</guid><title>DCPD-${n} - Remarks ${n}</title><pubDate>Tue, 03 Nov 2026 22:12:00 +0000</pubDate></item>`)
    .join("");
const remarksPage = (n) => `https://www.govinfo.gov/content/pkg/DCPD-${n}/html/DCPD-${n}.htm`;

test("saves a speech under the day it was given and keeps the release date", async () => {
  const { fetchImpl } = web({
    [remarks.feed]: remarksFeed("202600664"),
    [remarksPage("202600664")]: `<p>October 1, 2026</p><p>${LONG}</p>`,
  });
  const result = await collectSource(remarks, { out, fetchImpl });
  assert.deepEqual(result.failures, []);
  const text = readFileSync(join(out, "presidential-remarks/2026/2026-10-01-dcpd-202600664.md"), "utf8");
  assert.match(text, /^date: "2026-10-01"$/m);
  assert.match(text, /^released: "2026-11-03"$/m);
  assert.match(text, /announcing new measures/);
});

test("a second run fetches only the feed and leaves saved files alone", async () => {
  const pages = {
    [remarks.feed]: remarksFeed("202600664"),
    [remarksPage("202600664")]: `<p>October 1, 2026</p><p>${LONG}</p>`,
  };
  const [path] = (await collectSource(remarks, { out, fetchImpl: web(pages).fetchImpl })).saved;
  writeFileSync(path, "kept");
  const second = web(pages);
  const result = await collectSource(remarks, { out, fetchImpl: second.fetchImpl });
  assert.deepEqual(result.saved, []);
  assert.deepEqual(second.asked, [remarks.feed]);
  assert.equal(readFileSync(path, "utf8"), "kept");
});

test("one missing document is reported and does not stop the others", async () => {
  const { fetchImpl } = web({
    [remarks.feed]: remarksFeed("202600001", "202600002"),
    [remarksPage("202600002")]: `<p>May 2, 2026</p><p>${LONG}</p>`,
  });
  const result = await collectSource(remarks, { out, fetchImpl });
  assert.equal(result.saved.length, 1);
  assert.match(result.failures[0], /dcpd-202600001: HTTP 404/);
});

test("an empty feed, a dead feed and an empty page are failures, not quiet success", async () => {
  const empty = await collectSource(remarks, { out, fetchImpl: web({ [remarks.feed]: "<rss/>" }).fetchImpl });
  assert.match(empty.failures[0], /listed nothing/);
  const dead = await collectSource(remarks, { out, fetchImpl: web({}).fetchImpl });
  assert.match(dead.failures[0], /HTTP 404/);
  const blank = await collectSource(remarks, {
    out,
    fetchImpl: web({ [remarks.feed]: remarksFeed("202600003"), [remarksPage("202600003")]: "<p></p>" }).fetchImpl,
  });
  assert.match(blank.failures[0], /almost no text/);
  assert.deepEqual(readdirSync(out), []);
});

test("does not follow a feed link to another site", async () => {
  const fed = source("federal-register");
  const body = JSON.stringify({
    results: [{ title: "T", document_number: "2026-1", publication_date: "2026-12-17", html_url: "https://x", raw_text_url: "https://evil.example/a.txt" }],
  });
  const fake = web({ [fed.feed]: body });
  const result = await collectSource(fed, { out, fetchImpl: fake.fetchImpl });
  assert.match(result.failures[0], /refusing to fetch from evil\.example/);
  assert.deepEqual(fake.asked, [fed.feed]);
});

test("a changed travel advisory is a new file beside the old one", async () => {
  const travel = source("travel-advisories");
  const feed = (level, day) =>
    `<item><title>Oman - Level ${level}: Reconsider</title><link>https://travel.state.gov/o</link><pubDate>Fri, ${day} Dec 2026</pubDate><description><![CDATA[<p>${LONG}</p>]]></description></item>`;
  await collectSource(travel, { out, fetchImpl: web({ [travel.feed]: feed(2, "04") }).fetchImpl });
  await collectSource(travel, { out, fetchImpl: web({ [travel.feed]: feed(3, "11") }).fetchImpl });
  assert.deepEqual(readdirSync(join(out, "travel-advisories/2026")).sort(), ["2026-12-04-oman.md", "2026-12-11-oman.md"]);
});

test("reads only the speech from a Fed page, and fails if the layout moves", () => {
  const { extract } = source("fed-speeches");
  assert.equal(extract(`<nav>Menu</nav><div id="article"><p>Policy</p></div><div class='lastUpdate' id="lastUpdate">x</div>`), "Policy");
  assert.throws(() => extract("<p>Policy</p>"), /layout changed/);
});

test("skips running index entries but still reports an id it does not know", async () => {
  const index = "<item><guid>DCPD-2026DIGEST</guid><title>Digest</title><pubDate>Tue, 03 Nov 2026 22:12:00 +0000</pubDate></item>";
  const [item, ...rest] = remarks.list(index + remarksFeed("202600664"));
  assert.equal(item.id, "dcpd-202600664");
  assert.equal(rest.length, 0);
  assert.throws(() => remarks.list(index.replace("DCPD-2026DIGEST", "OTHER-1")), /unexpected document id/);
});

test("keeps the fuller entry when a country is listed twice on one date", async () => {
  const travel = source("travel-advisories");
  const entry = (text) =>
    `<item><title>Tonga - Level 1: Normal</title><link>https://travel.state.gov/t</link><pubDate>Mon, 21 Dec 2026</pubDate><description>${text}</description></item>`;
  const items = travel.list(entry("short") + entry(LONG) + entry("tiny"));
  assert.deepEqual(items.map((item) => item.text), [LONG]);
});

test("reports a name collision instead of overwriting", async () => {
  const fake = { id: "x", feed: "https://a.gov/f", list: () => [1, 2].map((n) => ({ id: "same", title: "t", date: "2026-01-01", url: "u", text: LONG + n })) };
  const result = await collectSource(fake, { out, fetchImpl: web({ "https://a.gov/f": "" }).fetchImpl });
  assert.equal(result.saved.length, 1);
  assert.match(result.failures[0], /not overwriting/);
});

test("saves a checking source's summary without the feed's footer", async () => {
  const checks = source("fact-checks");
  const feed = `<item><title>Claim</title><link>https://www.factcheck.org/2026/12/a-claim/</link><pubDate>Fri, 18 Dec 2026 01:00:00 +0000</pubDate><description><![CDATA[<p>Not so.</p><p>The post <a href="x">Claim</a> appeared first on <a href="y">FactCheck.org</a>.</p>]]></description></item>`;
  const result = await collectSource(checks, { out, fetchImpl: web({ [checks.feed]: feed }).fetchImpl });
  assert.deepEqual(result.failures, []);
  const text = readFileSync(join(out, "fact-checks/2026/2026-12-18-a-claim.md"), "utf8");
  assert.match(text, /Not so\./);
  assert.doesNotMatch(text, /appeared first/);
});

test("an error page served in place of a document is not saved", async () => {
  const { fetchImpl } = web({
    [remarks.feed]: remarksFeed("202600664"),
    [remarksPage("202600664")]: `<h1>Error</h1><p>${LONG}</p>`,
  });
  const redirected = async (url) => ({
    ...(await fetchImpl(url)),
    url: url === remarks.feed ? url : "https://www.govinfo.gov/error",
  });
  const result = await collectSource(remarks, { out, fetchImpl: redirected });
  assert.deepEqual(result.saved, []);
  assert.match(result.failures[0], /error page from .*DCPD-202600664/);
});
