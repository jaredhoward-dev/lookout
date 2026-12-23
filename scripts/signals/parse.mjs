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

/** HTML to readable text, one blank line between blocks. */
export function htmlToText(html) {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|head|nav|noscript)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/\s+/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(p|div|h[1-6]|li|ul|ol|tr|table|blockquote|section|article)\b[^>]*>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(text)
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
