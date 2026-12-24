/**
 * Pure parsing helpers for the signal collector. No network, no filesystem.
 *
 * The RSS reader is deliberately small: it handles the handful of known
 * government feeds in sources.mjs, not arbitrary XML.
 */

const NAMED = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
  hellip: "…", bull: "•", sect: "§",
};

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body) => {
    if (body[0] !== "#") return NAMED[body.toLowerCase()] ?? whole;
    const code = /^#x/i.test(body) ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** Read one tag's text from an RSS item, unwrapping CDATA or entity escaping. */
function field(item, tag) {
  const match = item.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
  if (!match) return "";
  const raw = match[1].trim();
  const cdata = raw.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  return cdata ? cdata[1].trim() : decodeEntities(raw);
}

export function parseRss(xml) {
  return [...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/g)].map(([, item]) => ({
    title: decodeEntities(field(item, "title")),
    link: field(item, "link"),
    guid: field(item, "guid"),
    pubDate: field(item, "pubDate"),
    description: field(item, "description"),
    content: field(item, "content:encoded"),
  }));
}

const DROPPED = new Set(["script", "style", "head", "nav", "noscript"]);
const BLOCKS = new Set([
  "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "ul", "ol", "tr", "table",
  "blockquote", "section", "article",
]);

/**
 * HTML to readable text, one blank line between blocks.
 *
 * One pass from start to end. Removing tags in repeated passes can leave a new
 * tag behind, made from the pieces either side of a removed one.
 */
export function htmlToText(html) {
  const source = html.replace(/\s+/g, " ");
  const markup = /<!--|<[!?][^>]*>|<(\/?)([a-z][a-z0-9]*)\b[^>]*>/gi;
  let out = "";
  let from = 0;
  for (let match = markup.exec(source); match; match = markup.exec(source)) {
    out += source.slice(from, match.index);
    from = markup.lastIndex;
    const name = match[2]?.toLowerCase();
    let close = null;
    if (match[0] === "<!--") close = /--!?>/g;
    else if (!match[1] && DROPPED.has(name)) close = new RegExp(`</${name}\\b[^>]*>`, "gi");
    else if (name === "br") out += "\n";
    else if (BLOCKS.has(name)) out += "\n\n";
    if (close) {
      // Never closed: drop the rest, and the collector reports the missing text.
      close.lastIndex = from;
      from = close.exec(source) ? close.lastIndex : source.length;
      markup.lastIndex = from;
    }
  }
  return decodeEntities(out + source.slice(from))
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Any date the feeds use, as YYYY-MM-DD; throws rather than guessing. */
export function isoDate(value) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const time = Date.parse(/\d{2}:\d{2}/.test(value) ? value : `${value} 00:00:00 GMT`);
  if (Number.isNaN(time)) throw new Error(`unreadable date: ${JSON.stringify(value)}`);
  return new Date(time).toISOString().slice(0, 10);
}

/**
 * The day a speech was given. Transcripts reach GovInfo weeks later, so the
 * feed's date is the release date; the delivery date is printed at the top.
 */
export function deliveredDate(text) {
  const months = "January|February|March|April|May|June|July|August|September|October|November|December";
  const match = text.slice(0, 1500).match(new RegExp(`\\b(?:${months}) \\d{1,2}, \\d{4}\\b`));
  return match ? isoDate(match[0]) : null;
}

/** A safe filename part: no separators, no leading dots, bounded length. */
export function slug(value) {
  const out = value.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 100).replace(/^-+|-+$/g, "");
  if (!out) throw new Error(`no usable name in ${JSON.stringify(value)}`);
  return out;
}

/** CSV with a header row to objects; quoted fields may hold commas, quotes and line breaks. */
export function parseCsv(text) {
  const rows = [[]];
  for (const [, quoted, plain, end] of text.matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g)) {
    rows.at(-1).push(quoted === undefined ? plain : quoted.replaceAll('""', '"'));
    if (end !== ",") rows.push([]);
  }
  const [header, ...records] = rows.filter((row) => row.length > 1);
  if (records.some((row) => row.length !== header.length)) throw new Error("CSV rows have uneven lengths");
  return records.map((row) => Object.fromEntries(header.map((name, i) => [name, row[i]])));
}
