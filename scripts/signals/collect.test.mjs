import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { chooseSources, collectSource } from "./collect.mjs";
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

const laws = source("public-laws");
const lawFeed = (posted) =>
  `<item><guid isPermaLink="false">PLAW-119publ140</guid><title>Public Law 119 - 140 - Choices for Increased Mobility Act of 2026</title><pubDate>${posted}</pubDate></item>`;
const lawPage = "https://www.govinfo.gov/content/pkg/PLAW-119publ140/html/PLAW-119publ140.htm";
const lawText = (note) => `<html><body><pre>
[119th Congress Public Law 140]

To amend title XVIII of the Social Security Act to clarify payment rules
            program. ${note}

    Be it enacted by the Senate and House of Representatives of the
United States of America in Congress assembled,
</pre></body></html>`;
const NOTE = "&lt;&lt;NOTE: Nov. 10, \n                     2026 -  [H.R. 1703]&gt;&gt;";

test("files a law under the day it was enacted, once, even when it is posted again", async () => {
  const first = web({ [laws.feed]: lawFeed("Tue, 22 Dec 2026 16:12:04 +0000"), [lawPage]: lawText(NOTE) });
  // Some older laws print the note without its brackets.
  assert.equal(laws.dateFromText("Office Building''. NOTE: Jan. 4, 2011 - [H.R. 5877] Be it"), "2011-01-04");
  const result = await collectSource(laws, { out, fetchImpl: first.fetchImpl });
  assert.deepEqual(result.failures, []);
  const text = readFileSync(join(out, "public-laws/2026/2026-11-10-plaw-119publ140.md"), "utf8");
  assert.match(text, /^released: "2026-12-22"$/m);
  assert.match(text, /\n\nBe it enacted by the Senate and House of Representatives of the United States of America/);

  const again = web({ [laws.feed]: lawFeed("Wed, 20 Jan 2027 10:00:00 +0000") });
  const second = await collectSource(laws, { out, fetchImpl: again.fetchImpl });
  assert.deepEqual([second.saved, second.failures], [[], []]);
  assert.deepEqual(again.asked, [laws.feed]);
});

test("does not guess when a law has no enactment date or an unknown id", async () => {
  const posted = lawFeed("Tue, 22 Dec 2026 16:12:04 +0000");
  const { fetchImpl } = web({ [laws.feed]: posted, [lawPage]: lawText("") });
  const result = await collectSource(laws, { out, fetchImpl });
  assert.deepEqual(result.saved, []);
  assert.match(result.failures[0], /no enactment date/);
  assert.throws(() => laws.list(posted.replace("PLAW-119publ140", "OTHER-1")), /unexpected document id/);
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

const court = source("supreme-court-opinions");
const termTable = (...rows) =>
  `<table><tr><th scope="col">R-</th><th scope="col">Date</th></tr>${rows.join("")}</table>`;
const opinions = (...rows) => `<table><tr><td>Search</td></tr></table>${termTable(...rows)}`;
const opinion = (date, docket, holding, name) =>
  `<tr>
     <td style="text-align: center;">3</td><td style="text-align: center;">${date}</td><td>${docket}</td>
     <td><a href='/opinions/26pdf/a_1.pdf' target='_blank' title="${holding}">${name}</a><br /><br />
<b>Revisions</b>: <a href='/opinions/26pdf/a_diff.pdf' target='_blank'>12/10/26</a><br />
</td><td>NG</td><td><span>610/1</span></td>
   </tr>`;

test("reads every table in the Supreme Court's list of opinions", () => {
  const items = court.list(
    opinions(
      opinion("12/09/26", "25-459", "An individual qualifies as a “consumer” if he rents any good.", "Salazar v. Paramount Global"),
      opinion("5/26/26", "141, Orig.", "", "Texas v. New Mexico"),
    ) + termTable(
      opinion("11/09/26", "26A560", "The stay is granted.", "Smith &amp; Co. v. Doe"),
    ),
  );
  assert.deepEqual(items[0], {
    id: "25-459",
    title: "Salazar v. Paramount Global",
    date: "2026-12-09",
    url: "https://www.supremecourt.gov/docket/docketfiles/html/public/25-459.html",
    text: "An individual qualifies as a “consumer” if he rents any good.\n\nDocket 25-459. Opinion when saved: https://www.supremecourt.gov/opinions/26pdf/a_1.pdf",
  });
  assert.equal(items[1].url, "https://www.supremecourt.gov/docket/docketfiles/html/public/22o141.html");
  assert.equal(items[1].date, "2026-05-26");
  assert.match(items[1].text, /gives no summary/);
  assert.deepEqual([items[2].id, items[2].title], ["26a560", "Smith & Co. v. Doe"]);
});

test("a term with no opinions yet is fine, but a changed page is a failure", async () => {
  const run = (body) => collectSource(court, { out, fetchImpl: web({ [court.feed]: body }).fetchImpl });
  assert.deepEqual((await run(opinions())).failures, []);
  assert.match((await run("<p>Moved</p>")).failures[0], /layout changed/);
  assert.match((await run(opinions("<tr><td>3</td></tr>"))).failures[0], /layout changed/);
});

test("waits between documents where a site states a request limit", async () => {
  const limited = {
    id: "x", feed: "https://a.gov/f", pauseMs: 40, extract: (body) => body,
    list: () => Array.from({ length: 5 }, (_, n) => ({ id: `d${n}`, title: "t", date: "2026-01-01", url: "u", textUrl: `https://a.gov/${n}` })),
  };
  const at = [];
  const fetchImpl = async () => (at.push(performance.now()), { ok: true, status: 200, text: async () => LONG });
  const result = await collectSource(limited, { out, fetchImpl });
  assert.equal(result.saved.length, 5);
  // The feed, four documents at once, then the fifth after a pause.
  assert.ok(at[5] - at[1] >= 35, `fifth document came after ${at[5] - at[1]} ms`);
});

test("saves the full text of a UK government page from its content address", async () => {
  const uk = source("uk-government");
  const link = "/government/speeches/uk-statement-at-the-un";
  const { fetchImpl } = web({
    [uk.feed]: JSON.stringify({ results: [{ title: "UK statement", link, public_timestamp: "2026-12-23T17:47:45Z" }] }),
    [`https://www.gov.uk/api/content${link}`]: JSON.stringify({ details: { body: `<div class="govspeak"><p>${LONG}</p></div>` } }),
  });
  const result = await collectSource(uk, { out, fetchImpl });
  assert.deepEqual(result.failures, []);
  const text = readFileSync(join(out, "uk-government/2026/2026-12-23-uk-statement-at-the-un.md"), "utf8");
  assert.match(text, /^url: "https:\/\/www\.gov\.uk\/government\/speeches\/uk-statement-at-the-un"$/m);
  assert.match(text, /announcing new measures/);
});

test("names a European Commission release by its reference number", () => {
  const [item] = source("eu-commission").list(
    "<item><title>Aid</title><link>https://ec.europa.eu/commission/presscorner/detail/en/ip_26_2920</link><description>Press release</description><pubDate>Wed, 23 Dec 2026 09:53:25 GMT</pubDate></item>",
  );
  assert.deepEqual([item.id, item.date, item.text], ["ip-26-2920", "2026-12-23", "Press release"]);
});

test("dates a Canadian release by the day it was published in Ottawa", () => {
  const [item] = source("canada-global-affairs").list(
    JSON.stringify({ feed: { entry: [{ link: "https://www.canada.ca/en/news/a-call.html", teaser: "A &amp; B spoke.", publishedDate: "2026-12-20T22:28:37-05:00", title: "A call" }] } }),
  );
  assert.deepEqual([item.id, item.date, item.text], ["a-call", "2026-12-20", "A & B spoke."]);
});

test("lists IEA news but not commentaries, and fails if either layout moves", () => {
  const { list, extract } = source("iea-news");
  const entry = (path) =>
    `<article><a href="${path}"><h5 class="t"><span>Oil &amp; gas</span></h5><div class="m-news-detailed-listing__date f-ui-2">\n 18 December 2026\n</div></a></article>`;
  const items = list(entry("/commentaries/view") + entry("/news/oil-and-gas"));
  assert.deepEqual(items, [{
    id: "oil-and-gas", title: "Oil & gas", date: "2026-12-18",
    url: "https://www.iea.org/news/oil-and-gas", textUrl: "https://www.iea.org/news/oil-and-gas",
  }]);
  assert.throws(() => list(entry("/news/oil").replace("listing__date", "listing__day")), /layout changed/);
  assert.equal(extract('<nav>Menu</nav><div class="o-page__content"><p>Supply</p></div><aside>Report</aside>'), "Supply");
  assert.throws(() => extract("<p>Supply</p>"), /layout changed/);
});

const conflict = source("ucdp-conflict-deaths");
const release = (period, version, dir = "candidateged") =>
  `<p>${period} | Version ${version} (global) available as:</p> <div class="availableas"> <a href="https://ucdp.uu.se/downloads/${dir}/v${version}.csv" class="dl-btn">CSV</a></div>`;

test("dates a conflict file by the last day it covers, for one month or several", () => {
  const items = conflict.list(
    release("February 2028", "28.0.2") + release("January-September 2026", "26.01.26.09") + release("June 2026", "1", "other"),
  );
  assert.deepEqual(items.map(({ id, date }) => [id, date]), [
    ["candidate-events-28-0-2", "2028-02-29"],
    ["candidate-events-26-01-26-09", "2026-09-30"],
  ]);
});

test("adds up conflict deaths by country and by identified sides", () => {
  const header = "code_status,country,dyad_name,source_headline,best,low,high\n";
  const text = conflict.extract(
    `${header}Clear,Sudan,A - B,"Clashes, again",5,4,9\nCheck dyad,Sudan,XXX650 - XXX650,x,2,2,2\nClear,Mali,C - D,x,30,10,40\n`,
  );
  assert.match(text, /2 of 3 events as clear/);
  assert.match(text, /By country:\n- Mali: 30 deaths \(low 10, high 40\) in 1 events\n- Sudan: 7 deaths \(low 6, high 11\) in 2 events\n/);
  assert.match(text, /- A - B: 5 deaths/);
  assert.doesNotMatch(text, /XXX/);
  assert.throws(() => conflict.extract(header.replace("best", "deaths") + "Clear,Mali,C - D,x,1,1,1\n"), /columns changed/);
  assert.throws(() => conflict.extract(header), /no events/);
});

const ids = (sources) => sources.map((entry) => entry.id);

test("a daily run collects only the sources whose list reaches back under two weeks", () => {
  assert.deepEqual(ids(chooseSources(SOURCES, { daily: true })), ["un-press", "eu-commission"]);
  const sources = [{ id: "short", holdsDays: 13 }, { id: "edge", holdsDays: 14 }, { id: "unmeasured" }];
  assert.deepEqual(ids(chooseSources(sources, { daily: true })), ["short"]);
});

test("a plain run collects every source, and a named run only that one", () => {
  assert.deepEqual(chooseSources(SOURCES, {}), SOURCES);
  assert.deepEqual(ids(chooseSources(SOURCES, { source: "un-press" })), ["un-press"]);
  assert.throws(() => chooseSources(SOURCES, { source: "no-such-source" }), /unknown source; use one of: presidential-remarks, /);
});

test("refuses --daily together with --source", () => {
  assert.throws(() => chooseSources(SOURCES, { daily: true, source: "un-press" }), /cannot be used together/);
});

test("a source's reach is a whole number of days, or left out where not measured", () => {
  for (const { id, holdsDays } of SOURCES) {
    if (holdsDays !== undefined) assert.ok(Number.isInteger(holdsDays) && holdsDays > 0, id);
  }
  assert.equal(source("un-press").holdsDays, 2);
  assert.equal(source("eu-commission").holdsDays, 12);
  assert.equal(source("presidential-actions").holdsDays, undefined);
});
