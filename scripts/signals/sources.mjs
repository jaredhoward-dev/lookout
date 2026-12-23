/**
 * What governments say and do, then the bodies that check them. Each one publishes
 * a feed meant for automated readers.
 * See docs/signals.md for why each is here, and which were left out.
 *
 * `list` turns the feed body into items: { id, title, date, url, text?, textUrl? }.
 * An item with `text` is complete; otherwise the collector fetches `textUrl` and
 * passes the page through `extract`.
 */
import { deliveredDate, htmlToText, isoDate, parseRss, slug } from "./parse.mjs";

const FEDERAL_REGISTER =
  "https://www.federalregister.gov/api/v1/documents.json?per_page=40&order=newest" +
  "&conditions%5Btype%5D%5B%5D=PRESDOCU" +
  ["title", "document_number", "publication_date", "html_url", "raw_text_url"]
    .map((name) => `&fields%5B%5D=${name}`)
    .join("");

/** A feed whose own summary is what gets saved, with a link to the full document. */
const summaries = (id, feed, options = {}) => ({
  id,
  feed,
  minText: 1, // a one-line summary is normal here
  ...options,
  list: (body) =>
    parseRss(body).map((item) => ({
      id: slug(new URL(item.link).pathname.split("/").filter(Boolean).at(-1).replace(/\.doc\.htm$/, "")),
      title: item.title,
      date: isoDate(item.pubDate),
      url: item.link,
      text: htmlToText(item.description).replace(/\s*The post .* appeared first on .*$/s, ""),
    })),
});

export const SOURCES = [
  {
    id: "presidential-remarks",
    feed: "https://www.govinfo.gov/rss/dcpd.xml",
    list: (body) =>
      // Running indexes (DCPD-2026DIGEST, DCPD-2026NOMINATIONS, …) are not remarks.
      parseRss(body).filter((item) => !/^DCPD-\d{4}[A-Z]+$/.test(item.guid)).map((item) => {
        const number = item.guid.match(/^DCPD-\d+$/)?.[0];
        if (!number) throw new Error(`unexpected document id: ${item.guid}`);
        return {
          id: number.toLowerCase(),
          title: item.title.replace(/^DCPD-\d+ - /, ""),
          date: isoDate(item.pubDate),
          url: `https://www.govinfo.gov/app/details/${number}`,
          textUrl: `https://www.govinfo.gov/content/pkg/${number}/html/${number}.htm`,
        };
      }),
    extract: htmlToText,
    dateFromText: deliveredDate,
  },
  {
    id: "presidential-actions",
    feed: "https://www.whitehouse.gov/presidential-actions/feed/",
    list: (body) =>
      parseRss(body).map((item) => ({
        id: slug(new URL(item.link).pathname.split("/").filter(Boolean).at(-1) ?? ""),
        title: item.title,
        date: isoDate(item.pubDate),
        url: item.link,
        text: htmlToText(item.content),
      })),
  },
  {
    id: "federal-register",
    feed: FEDERAL_REGISTER,
    list: (body) =>
      JSON.parse(body).results.map((doc) => ({
        id: slug(doc.document_number),
        title: doc.title,
        date: isoDate(doc.publication_date),
        url: doc.html_url,
        textUrl: doc.raw_text_url,
      })),
    extract: htmlToText,
  },
  {
    id: "fed-speeches",
    feed: "https://www.federalreserve.gov/feeds/speeches.xml",
    list: (body) =>
      parseRss(body).map((item) => ({
        id: slug(new URL(item.link).pathname.split("/").at(-1).replace(/\.htm$/, "")),
        title: item.title,
        date: isoDate(item.pubDate),
        url: item.link,
        textUrl: item.link,
      })),
    extract: (html) => {
      const start = html.indexOf('<div id="article">');
      const end = html.search(/<div class=['"]lastUpdate['"]/);
      if (start < 0 || end < start) throw new Error("speech page layout changed");
      return htmlToText(html.slice(start, end));
    },
  },
  {
    // One file per advisory per date, so a raised or lowered level is a new file.
    id: "travel-advisories",
    feed: "https://travel.state.gov/_res/rss/TAsTWs.xml",
    list: (body) => {
      const items = parseRss(body).map((item) => ({
        id: slug(item.title.split(/ [-–] Level /)[0]),
        title: item.title,
        date: isoDate(item.pubDate),
        url: item.link,
        text: htmlToText(item.description),
      }));
      // The feed can list a country twice on one date; keep the fuller entry.
      const fullest = new Map();
      for (const item of items) {
        const key = `${item.date}-${item.id}`;
        if (!(fullest.get(key)?.text.length >= item.text.length)) fullest.set(key, item);
      }
      return [...fullest.values()];
    },
  },

  // Checks on the official account.
  summaries("gao-reports", "https://www.gao.gov/rss/reports.xml"),
  summaries("cbo-publications", "https://www.cbo.gov/publications/all/rss.xml"),
  summaries("fact-checks", "https://www.factcheck.org/feed/"),
  summaries("un-press", "https://press.un.org/en/rss.xml"),

  // Congress and the courts.
  {
    // The feed's date is when GPO posted the file, and old laws are posted again.
    // Filing by the day a law was enacted keeps one file per law.
    id: "public-laws",
    feed: "https://www.govinfo.gov/rss/plaw.xml",
    list: (body) =>
      parseRss(body).map((item) => {
        if (!/^PLAW-\d+(publ|pvtl)\d+$/.test(item.guid)) throw new Error(`unexpected document id: ${item.guid}`);
        return {
          id: item.guid.toLowerCase(),
          title: item.title,
          date: isoDate(item.pubDate),
          url: `https://www.govinfo.gov/app/details/${item.guid}`,
          textUrl: `https://www.govinfo.gov/content/pkg/${item.guid}/html/${item.guid}.htm`,
        };
      }),
    // Preformatted text: only a blank line ends a paragraph.
    extract: (html) => htmlToText(html.replace(/\n\s*\n/g, "<p>")),
    dateFromText: (text) => {
      // Margin note beside the title: <<NOTE: Nov. 10, 2026 -  [H.R. 1703]>>
      // Laws passed without a signature have it too; "Approved ..." is missing there.
      const enacted = text.match(/\bNOTE: ([A-Z][a-z]+\.? \d{1,2}, \d{4}) - \[/);
      if (!enacted) throw new Error("no enactment date; layout may have changed");
      return isoDate(enacted[1]);
    },
  },
  {
    // The address leads to the current term's list. The opinions are PDFs whose
    // addresses change when they are revised, so the docket page is the link kept.
    id: "supreme-court-opinions",
    feed: "https://www.supremecourt.gov/opinions/slipopinions.aspx",
    mayBeEmpty: true, // a term opens in October, weeks before its first opinion
    list: (body) => {
      // The latest opinions and the rest of the term are separate tables.
      const tables = body.split(/<th[^>]*>R-<\/th>/).slice(1).map((part) => part.split("</table>")[0]);
      if (tables.length === 0) throw new Error("opinions page layout changed");
      return tables.flatMap((table) => table.split(/<tr[^>]*>/).slice(1)).map((row) => {
        const [, date, docket, name] = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((cell) => cell[1].trim());
        const day = date?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
        const link = name?.match(/^<a href='(\/opinions\/[^']+)'[^>]* title="([^"]*)">([^<]+)<\/a>/);
        if (!day || !docket || !link) throw new Error("opinions page layout changed");
        const holding = htmlToText(link[2]) || "The Court's list gives no summary.";
        // Original cases are listed as "141, Orig." and filed as 22O141.
        const number = docket.replace(/^(\d+), Orig\.?$/, "22o$1").toLowerCase();
        return {
          id: slug(number),
          title: htmlToText(link[3]),
          date: isoDate(`20${day[3]}-${day[1].padStart(2, "0")}-${day[2].padStart(2, "0")}`),
          url: `https://www.supremecourt.gov/docket/docketfiles/html/public/${number}.html`,
          text: `${holding}\n\nDocket ${docket}. Opinion when saved: https://www.supremecourt.gov${link[1]}`,
        };
      });
    },
  },
];
