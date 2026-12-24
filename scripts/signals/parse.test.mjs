import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeEntities, deliveredDate, htmlToText, isoDate, parseCsv, parseRss, slug } from "./parse.mjs";

test("reads CDATA, escaped and plain RSS fields", () => {
  const [item] = parseRss(
    `<rss><item><title>Trade &#8211; Tariffs &amp; Coal</title><link><![CDATA[https://a.gov/x]]></link>` +
      `<guid isPermaLink="false">G-1</guid><description>&lt;b&gt;Hi&lt;/b&gt;</description></item></rss>`,
  );
  assert.equal(item.title, "Trade – Tariffs & Coal");
  assert.equal(item.link, "https://a.gov/x");
  assert.equal(item.guid, "G-1");
  assert.equal(item.description, "<b>Hi</b>");
  assert.equal(item.pubDate, "");
});

test("decodes entities once and leaves unknown ones alone", () => {
  assert.equal(decodeEntities("&amp;lt; &#x2014; &bogus; &#99999999;"), "&lt; — &bogus; &#99999999;");
});

test("turns HTML into paragraphs without scripts or styles", () => {
  assert.equal(
    htmlToText("<head><title>x</title></head><style>p{}</style><p>One\n two</p><script>bad()</script><p>Three<br/>four</p>"),
    "One two\n\nThree\nfour",
  );
});

test("removing markup never assembles new markup", () => {
  assert.equal(htmlToText("<p>a<scr<!-- x -->ipt>bad()</script>b</p>").includes("<script"), false);
  assert.equal(htmlToText("<!<!-- x -->-- y --><p>kept</p>").includes("<!--"), false);
  assert.equal(htmlToText("<p>kept</p><script>never closed <p>gone</p>"), "kept");
  assert.equal(htmlToText("<p>a</p><!-- hidden --!><p>b</p>"), "a\n\nb");
  assert.equal(htmlToText("<header>Title</header><p>5 < 6</p>"), "Title\n\n5 < 6");
});

test("reads each feed's date format without shifting the day", () => {
  assert.equal(isoDate("Mon, 21 Dec 2026"), "2026-12-21");
  assert.equal(isoDate("Mon, 21 Dec 2026 21:29:20 +0000"), "2026-12-21");
  assert.equal(isoDate("October 1, 2026"), "2026-10-01");
  assert.equal(isoDate("2026-12-17"), "2026-12-17");
  assert.throws(() => isoDate("soon"), /unreadable date/);
  assert.throws(() => isoDate(""), /unreadable date/);
});

test("finds the day a speech was given", () => {
  assert.equal(deliveredDate("Remarks in Denton, Texas\n\nOctober 1, 2026\n\nThe President."), "2026-10-01");
  assert.equal(deliveredDate("No date here"), null);
});

test("file names cannot escape the archive", () => {
  assert.equal(slug("../../etc/passwd"), "etc-passwd");
  assert.throws(() => slug("../.."), /no usable name/);
});

test("reads quoted CSV fields holding commas, quotes, line breaks and nothing", () => {
  assert.deepEqual(parseCsv('a,b,c\r\n"x, ""y""\nz",,3\n1,2,""\n'), [
    { a: 'x, "y"\nz', b: "", c: "3" },
    { a: "1", b: "2", c: "" },
  ]);
  assert.deepEqual(parseCsv("a,b\n1,"), [{ a: "1", b: "" }]);
  assert.throws(() => parseCsv("a,b\n1,2,3\n"), /uneven/);
});
