/**
 * What governments say and do, then the bodies that check them. Each one publishes
 * a feed meant for automated readers, or a page whose robots.txt and terms allow them.
 * See docs/signals.md for why each is here, and which were left out.
 *
 * `list` turns the feed body into items: { id, title, date, url, text?, textUrl? }.
 * An item with `text` is complete; otherwise the collector fetches `textUrl` and
 * passes the page through `extract`. A source that needs settings or several feeds
 * has `open` instead, returning { items, failures } or { notConfigured }; its items
 * may have `load`, which fetches the text.
 *
 * `holdsDays` is how many days back the source's own list reached when it was
 * measured (docs/signals.md). It is left out where that was not measured. A short
 * one puts the source in the collector's daily run.
 */
import { form4Source } from "./form4.mjs";
import { deliveredDate, htmlToText, isoDate, parseCsv, parseRss, slug } from "./parse.mjs";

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

/** UCDP's file has one row per violent event; save deaths by country and by pair of sides. */
function conflictTotals(csv) {
  const events = parseCsv(csv);
  const totals = (rows, key) => {
    const groups = new Map();
    for (const row of rows) {
      const group = groups.get(row[key]) ?? { events: 0, best: 0, low: 0, high: 0 };
      group.events += 1;
      for (const estimate of ["best", "low", "high"]) {
        const deaths = row[estimate];
        if (!row[key] || !/^\d+$/.test(deaths ?? "")) throw new Error("conflict file columns changed");
        group[estimate] += Number(deaths);
      }
      groups.set(row[key], group);
    }
    return [...groups]
      .sort(([a, x], [b, y]) => y.best - x.best || a.localeCompare(b))
      .map(([name, t]) => `- ${name}: ${t.best} deaths (low ${t.low}, high ${t.high}) in ${t.events} events`);
  };
  if (events.length === 0) throw new Error("conflict file has no events");
  const settled = events.filter((event) => event.code_status === "Clear").length;
  // XXX is UCDP's placeholder for a side it has not identified yet.
  const identified = events.filter((event) => !/XXX\d/.test(event.dyad_name));
  return [
    `Preliminary: UCDP marks ${settled} of ${events.length} events as clear; the rest are still being checked. ` +
      "Deaths are its best estimate; in some events that is outside its own low and high.",
    `By country:\n${totals(events, "country").join("\n")}`,
    `Deadliest pairs of sides, where both are identified:\n${totals(identified, "dyad_name").slice(0, 15).join("\n")}`,
    "Source: Uppsala Conflict Data Program, UCDP Candidate Events Dataset, CC BY 4.0. Totals added up by this collector.",
  ].join("\n\n");
}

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
  summaries("un-press", "https://press.un.org/en/rss.xml", { holdsDays: 2 }),

  // Congress and the courts.
  {
    // The feed's date is when GPO posted the file, and old laws are posted again.
    // Filing by the day a law was enacted keeps one file per law.
    id: "public-laws",
    holdsDays: 180,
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

  // Other governments, energy and conflict data.
  {
    // Foreign Office, Defence and No 10. A page republished later is a new file.
    id: "uk-government",
    holdsDays: 23,
    pauseMs: 500, // four at once stays under GOV.UK's limit of 10 requests a second
    feed:
      "https://www.gov.uk/api/search.json?count=100&order=-public_timestamp" +
      "&filter_content_purpose_supergroup=news_and_communications&fields=title,link,public_timestamp" +
      ["foreign-commonwealth-development-office", "ministry-of-defence", "prime-ministers-office-10-downing-street"]
        .map((name) => `&filter_organisations=${name}`)
        .join(""),
    list: (body) =>
      JSON.parse(body).results.map((doc) => ({
        id: slug(doc.link.split("/").at(-1)),
        title: doc.title,
        date: isoDate(doc.public_timestamp),
        url: `https://www.gov.uk${doc.link}`,
        textUrl: `https://www.gov.uk/api/content${doc.link}`,
      })),
    extract: (body) => htmlToText(JSON.parse(body).details.body),
  },
  summaries(
    "eu-commission",
    "https://ec.europa.eu/commission/presscorner/api/rss?language=en&pagesize=100",
    { holdsDays: 12 },
  ),
  {
    id: "canada-global-affairs",
    holdsDays: 39,
    feed:
      "https://api.io.canada.ca/io-server/gc/news/en/v2?dept=departmentofforeignaffairstradeanddevelopment" +
      "&sort=publishedDate&orderBy=desc&pick=50&format=json",
    minText: 1, // the feed's one-line summary; the full page is on another host
    list: (body) =>
      JSON.parse(body).feed.entry.map((entry) => ({
        id: slug(entry.link.split("/").at(-1).replace(/\.html$/, "")),
        title: entry.title,
        date: isoDate(entry.publishedDate.slice(0, 10)), // the day in Ottawa, not in UTC
        url: entry.link,
        text: htmlToText(entry.teaser),
      })),
  },
  {
    // There is no feed; this is the public news page.
    id: "iea-news",
    holdsDays: 180,
    feed: "https://www.iea.org/news",
    list: (html) =>
      [...html.matchAll(/<article>([\s\S]*?)<\/article>/g)]
        .map(([, entry]) => entry)
        .filter((entry) => entry.includes('href="/news/')) // not commentaries
        .map((entry) => {
          const path = entry.match(/href="(\/news\/[^"]+)"/)?.[1];
          const title = entry.match(/<h5[^>]*>([\s\S]*?)<\/h5>/)?.[1];
          const date = entry.match(/listing__date[^>]*>\s*([^<]+?)\s*</)?.[1];
          if (!path || !title || !date) throw new Error("news page layout changed");
          const url = `https://www.iea.org${path}`;
          return { id: slug(path.split("/").at(-1)), title: htmlToText(title), date: isoDate(date), url, textUrl: url };
        }),
    extract: (html) => {
      const start = html.indexOf('<div class="o-page__content">');
      const end = html.slice(start).search(/<aside|<footer/);
      if (start < 0 || end < 0) throw new Error("news article layout changed");
      return htmlToText(html.slice(start, start + end));
    },
  },
  {
    // Monthly event files, saved as totals. Dated by the last day of the period covered.
    id: "ucdp-conflict-deaths",
    feed: "https://ucdp.uu.se/downloads/",
    list: (html) =>
      [
        ...html.matchAll(
          /<p>((?:[A-Z][a-z]+-)?([A-Z][a-z]+) (\d{4})) \| Version ([\d.]+)[^<]*<\/p>\s*<div class="availableas">\s*<a href="([^"]+\/candidateged\/[^"]+\.csv)"/g,
        ),
      ].map(([, period, month, year, version, url]) => {
        const firstDay = new Date(`${month} 1, ${year} 00:00:00 GMT`);
        const lastDay = new Date(Date.UTC(firstDay.getUTCFullYear(), firstDay.getUTCMonth() + 1, 0));
        return {
          id: slug(`candidate-events-${version}`),
          title: `UCDP candidate events, ${period} (version ${version})`,
          date: lastDay.toISOString().slice(0, 10),
          url,
          textUrl: url,
        };
      }),
    extract: conflictTotals,
  },

  // Company insiders' trades; off until configured.
  form4Source(),
];
