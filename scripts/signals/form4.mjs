/**
 * SEC Form 4: company insiders reporting trades in their own company's shares.
 *
 * Off until two environment variables are set:
 *   LOOKOUT_SEC_CONTACT    "Name name@example.com", sent to the SEC as the User-Agent
 *   LOOKOUT_SEC_COMPANIES  the companies to follow, as SEC company numbers (CIKs)
 *
 * The contact is sent only to sec.gov over https, redirects included. It is never
 * logged, put in an error or saved. The company list is configuration because this
 * repo is public and the list can say what somebody owns. See docs/signals.md.
 */
import { decodeEntities, isoDate, slug } from "./parse.mjs";

const GAP_MS = 200; // 5 requests a second; the SEC's limit is 10 for all of a user's machines
const MAX_REDIRECTS = 3;
const WINDOW_DAYS = 365; // the SEC's list of recent filings always reaches back this far

/** The SEC's own code list: https://www.sec.gov/edgar/searchedgar/ownershipformcodes.html */
const CODES = {
  P: "open-market or private purchase",
  S: "open-market or private sale",
  A: "grant or award from the company",
  D: "returned or sold to the company",
  F: "shares given up to pay an exercise price or tax",
  I: "discretionary transaction in a company plan",
  M: "option exercised or award converted",
  C: "derivative converted",
  E: "short derivative position expired",
  H: "long derivative position expired or cancelled for value",
  O: "out-of-the-money option exercised",
  X: "option exercised",
  G: "gift",
  L: "small acquisition",
  W: "inheritance",
  Z: "moved into or out of a voting trust",
  J: "other; see the footnotes",
  U: "shares tendered in a change of control",
};

/**
 * A small strict XML reader: elements and text, attributes only as raw text.
 * Anything it does not understand is an error, never a guess.
 */
function parseXml(xml) {
  const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([A-Za-z_][\w:.-]*)([^<>]*?)(\/?)>|([^<]+)/y;
  const root = { name: "", attributes: "", children: [], text: "" };
  const open = [root];
  const source = xml.replace(/^\uFEFF/, "");
  while (token.lastIndex < source.length) {
    const at = token.lastIndex;
    const match = token.exec(source);
    if (!match) throw new Error(`unreadable XML at character ${at}`);
    const [, cdata, closing, name, attributes, empty, text] = match;
    const parent = open.at(-1);
    if (cdata !== undefined) parent.text += cdata;
    else if (text !== undefined) parent.text += decodeEntities(text);
    else if (closing) {
      if (open.length === 1 || parent.name !== name) throw new Error(`unexpected </${name}> in the XML`);
      open.pop();
    } else if (name) {
      const node = { name, attributes, children: [], text: "" };
      parent.children.push(node);
      if (!empty) open.push(node);
    }
  }
  if (open.length > 1) throw new Error(`<${open.at(-1).name}> is never closed in the XML`);
  return root;
}

const all = (node, name) => node?.children.filter((child) => child.name === name) ?? [];
const at = (node, ...path) => path.reduce((from, name) => all(from, name)[0], node);
const textOf = (node) => (node?.text ?? "").replace(/\s+/g, " ").trim();
const isTrue = (node) => /^(1|true)$/i.test(textOf(node));

function required(node, what) {
  const text = textOf(node);
  if (!text) throw new Error(`the filing has no ${what}`);
  return text;
}

/** Dates may carry a time zone ("2026-12-01-05:00"), which is not part of the day. */
const day = (text) => isoDate(text.replace(/(?<=^\d{4}-\d{2}-\d{2})(Z|[+-]\d{2}:\d{2})$/, ""));

/** A field that holds a value, footnotes, or both. A missing value stays missing: null, not 0. */
function field(node) {
  const value = textOf(at(node, "value"));
  const notes = all(node, "footnoteId").map((note) => note.attributes.match(/\bid\s*=\s*["']([^"']+)/)?.[1] ?? "?");
  return { value: value || null, notes };
}

function amount(node) {
  const { value, notes } = field(node);
  if (value !== null && !/^\d+(\.\d*)?$|^\.\d+$/.test(value)) throw new Error(`unreadable amount: ${JSON.stringify(value)}`);
  return { value, notes };
}

function row(node, derivative) {
  const amounts = at(node, "transactionAmounts");
  const after = at(node, "postTransactionAmounts");
  const coding = at(node, "transactionCoding");
  const ownership = at(node, "ownershipNature");
  const held = {
    derivative,
    security: textOf(at(node, "securityTitle", "value")) || "unnamed security",
    after: amount(at(after, "sharesOwnedFollowingTransaction")),
    afterValue: amount(at(after, "valueOwnedFollowingTransaction")),
    ownership: { D: "directly", I: "indirectly" }[textOf(at(ownership, "directOrIndirectOwnership", "value"))] ?? null,
    nature: textOf(at(ownership, "natureOfOwnership", "value")),
    underlying: textOf(at(node, "underlyingSecurity", "underlyingSecurityTitle", "value")),
    exercisePrice: amount(at(node, "conversionOrExercisePrice")),
    // Every footnote on the row, wherever it hangs: it may be the reason a value is missing.
    notes: [...new Set(notesUnder(node))],
  };
  if (!node.name.endsWith("Transaction")) return held;
  return {
    ...held,
    date: day(required(at(node, "transactionDate", "value"), "transaction date")),
    code: textOf(at(coding, "transactionCode")) || null,
    swap: isTrue(at(coding, "equitySwapInvolved")),
    shares: amount(at(amounts, "transactionShares")),
    total: amount(at(amounts, "transactionTotalValue")),
    price: amount(at(amounts, "transactionPricePerShare")),
    direction: { A: "acquired", D: "disposed" }[textOf(at(amounts, "transactionAcquiredDisposedCode", "value"))] ?? null,
  };
}

const notesUnder = (node) => [...field(node).notes, ...node.children.flatMap(notesUnder)];

export function parseForm4(xml) {
  const doc = at(parseXml(xml), "ownershipDocument");
  if (!doc) throw new Error("not an ownership filing; layout may have changed");
  const type = required(at(doc, "documentType"), "document type");
  if (type !== "4" && type !== "4/A") throw new Error(`expected Form 4, got ${JSON.stringify(type)}`);

  const owners = all(doc, "reportingOwner").map((owner) => {
    const relation = at(owner, "reportingOwnerRelationship");
    const roles = [
      isTrue(at(relation, "isDirector")) && "director",
      isTrue(at(relation, "isOfficer")) && ["officer", textOf(at(relation, "officerTitle"))].filter(Boolean).join(": "),
      isTrue(at(relation, "isTenPercentOwner")) && "10% owner",
      isTrue(at(relation, "isOther")) && ["other", textOf(at(relation, "otherText"))].filter(Boolean).join(": "),
    ].filter(Boolean);
    // The filing also gives an address, often a home. It is not kept.
    const id = at(owner, "reportingOwnerId");
    return { name: textOf(at(id, "rptOwnerName")) || `insider ${required(at(id, "rptOwnerCik"), "insider")}`, roles };
  });
  if (owners.length === 0) throw new Error("the filing has no insider");

  const rows = (kind) => [
    ...all(at(doc, "nonDerivativeTable"), `nonDerivative${kind}`).map((node) => row(node, false)),
    ...all(at(doc, "derivativeTable"), `derivative${kind}`).map((node) => row(node, true)),
  ];
  const issuer = at(doc, "issuer");
  const original = textOf(at(doc, "dateOfOriginalSubmission"));
  const plan = at(doc, "aff10b5One");
  return {
    amendment: type === "4/A",
    originalDate: original ? day(original) : null,
    issuer: {
      cik: required(at(issuer, "issuerCik"), "company"),
      name: textOf(at(issuer, "issuerName")),
      symbol: textOf(at(issuer, "issuerTradingSymbol")),
    },
    owners,
    plan: plan ? isTrue(plan) : null, // null: filed on a form without the box
    left: isTrue(at(doc, "notSubjectToSection16")),
    transactions: rows("Transaction"),
    holdings: rows("Holding"),
    footnotes: all(at(doc, "footnotes"), "footnote").map((note) => ({
      id: note.attributes.match(/\bid\s*=\s*["']([^"']+)/)?.[1] ?? "?",
      text: textOf(note),
    })),
    remarks: textOf(at(doc, "remarks")),
  };
}

const refs = (notes) => (notes.length ? ` [${notes.join(", ")}]` : "");

function describeHeld(row) {
  const amount = row.after.value !== null ? row.after.value : row.afterValue.value !== null ? `$${row.afterValue.value} worth` : "amount not given";
  const how = row.ownership ? ` (${[`held ${row.ownership}`, row.nature].filter(Boolean).join(": ")})` : "";
  return `${amount}${how}`;
}

function describeSecurity(row) {
  if (!row.derivative) return row.security;
  const price = row.exercisePrice.value === null ? "" : ` at $${row.exercisePrice.value}`;
  return `${row.security} (derivative${row.underlying ? ` on ${row.underlying}` : ""}${price})`;
}

function describeTransaction(row) {
  const size = row.shares.value !== null ? row.shares.value : row.total.value !== null ? `$${row.total.value} worth` : "amount not given";
  const price = row.price.value === null ? "price not given" : `$${row.price.value} each`;
  const kind = row.code === null ? "no transaction code" : `${row.code}, ${CODES[row.code] ?? "a code this reader does not know"}`;
  return (
    `- ${row.date}: ${row.direction ?? "direction not given"} ${size} of ${describeSecurity(row)}, ${price}. ` +
    `Code ${kind}${row.swap ? "; involves an equity swap" : ""}. Held after: ${describeHeld(row)}.${refs(row.notes)}`
  );
}

/** Only codes P and S are trades the insider chose to make with somebody else. */
const isTrade = (row) => row.code === "P" || row.code === "S";

export function renderForm4(filing) {
  const { issuer } = filing;
  const section = (title, rows, describe) => (rows.length ? [`${title}\n\n${rows.map(describe).join("\n")}`] : []);
  const trades = filing.transactions.filter(isTrade);
  const plan = { true: "yes", false: "no", null: "not stated" }[filing.plan];
  return [
    `Company: ${issuer.name || "name not given"} (${issuer.symbol || "no symbol"}), CIK ${issuer.cik}`,
    `Insider: ${filing.owners.map(({ name, roles }) => `${name} (${roles.join(", ") || "role not given"})`).join("; ")}`,
    ...(filing.left ? ["The insider marked that they may no longer have to report."] : []),
    `Under a trading plan arranged in advance (Rule 10b5-1): ${plan}`,
    ...(filing.amendment
      ? [
          `AMENDMENT (4/A) to the filing of ${filing.originalDate ?? "a date not given"}. It lists only added or corrected lines, ` +
            "so read it with the original and do not count both.",
        ]
      : []),
    ...(trades.length ? [] : ["No open-market or private purchases or sales in this filing."]),
    ...section("Purchases and sales (open-market or private)", trades, describeTransaction),
    ...section(
      "Other changes (grants, exercises, tax withholding, gifts and the like)",
      filing.transactions.filter((row) => !isTrade(row)),
      describeTransaction,
    ),
    ...section("Other holdings listed", filing.holdings, (row) => `- ${describeSecurity(row)}: ${describeHeld(row)}.${refs(row.notes)}`),
    ...section("Footnotes", filing.footnotes, ({ id, text }) => `- ${id}: ${text}`),
    ...(filing.remarks ? [`Remarks: ${filing.remarks}`] : []),
  ].join("\n\n");
}

function secUrl(address) {
  const url = new URL(address);
  if (url.protocol !== "https:" || url.port || !(url.hostname === "sec.gov" || url.hostname.endsWith(".sec.gov"))) {
    throw new Error(`refusing to fetch from ${url.host}`);
  }
  return url.href;
}

/** Reads sec.gov, spaced out, with the contact. Stops for good once the SEC refuses. */
function secReader(contact, { fetchImpl, now, wait }) {
  let nextTurn = 0;
  let refused = null;
  const request = async (url) => {
    const time = now();
    const turn = Math.max(time, nextTurn);
    nextTurn = turn + GAP_MS;
    if (turn > time) await wait(turn - time);
    if (refused) throw new Error(`not requested: the SEC answered HTTP ${refused} earlier in this run`);
    const response = await fetchImpl(url, {
      headers: { "user-agent": contact },
      redirect: "manual", // so the contact cannot follow a redirect off sec.gov
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 403 || response.status === 429) refused = response.status;
    return response;
  };
  return async (address) => {
    let url = secUrl(address);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await request(url);
      const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!location) {
        if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
        return response.text();
      }
      url = secUrl(new URL(location, url).href);
    }
    throw new Error(`too many redirects from ${address}`);
  };
}

/** The Form 4s in one company's list of recent filings, newest first. */
function listFilings(body, cik, since) {
  let list;
  try {
    list = JSON.parse(body);
  } catch {
    throw new Error("list of filings is not JSON"); // the parser would quote the page
  }
  const { name, filings } = list;
  const recent = filings?.recent;
  const columns = ["accessionNumber", "filingDate", "form", "primaryDocument"].map((key) => recent?.[key]);
  if (!columns.every((column) => Array.isArray(column) && column.length === columns[0].length)) {
    throw new Error("list of filings has changed layout");
  }
  const [accessions, dates, forms, documents] = columns;
  const found = accessions
    .map((accession, i) => ({ accession, date: isoDate(dates[i]), form: forms[i], document: documents[i] }))
    .filter(({ form }) => form === "4" || form === "4/A");
  if (found.length === 0) throw new Error("no Form 4 listed; check that this is a company's CIK");
  return found
    .filter(({ date }) => date >= since)
    .map(({ accession, date, form, document }) => {
      const folder = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replaceAll("-", "")}`;
      return {
        id: slug(accession),
        title: `Form ${form}: ${name}`,
        date,
        url: `${folder}/${accession}-index.htm`,
        // The list points at the SEC's styled page (xslF345X06/name.xml); the data is one level up.
        document: `${folder}/${document.replace(/^xsl[^/]*\//, "")}`,
      };
    });
}

const systemClock = { now: Date.now, wait: (ms) => new Promise((done) => setTimeout(done, ms)) };

export function form4Source(clock = systemClock) {
  return {
    id: "insider-trades",
    async open({ env, fetchImpl }) {
      const contact = env.LOOKOUT_SEC_CONTACT?.trim();
      const companies = [...new Set((env.LOOKOUT_SEC_COMPANIES ?? "").split(/[\s,]+/).filter(Boolean))];
      const missing = [
        !contact && "LOOKOUT_SEC_CONTACT",
        companies.length === 0 && "LOOKOUT_SEC_COMPANIES",
      ].filter(Boolean);
      if (missing.length > 0) return { notConfigured: `set ${missing.join(" and ")}; see docs/signals.md` };
      // Checked here because fetch would quote a bad header value in its error.
      if (!/^[\x20-\x7e]+$/.test(contact) || !/[^\s@]@[^\s@]+\.[^\s@]/.test(contact)) {
        throw new Error("LOOKOUT_SEC_CONTACT must be plain text that includes an email address");
      }
      const wrong = companies.filter((cik) => !/^\d{1,10}$/.test(cik));
      // Not quoted back: the contact may have been put in the wrong variable.
      if (wrong.length > 0) throw new Error(`LOOKOUT_SEC_COMPANIES takes CIK numbers; ${wrong.length} of ${companies.length} entries are not`);

      const read = secReader(contact, { fetchImpl, ...clock });
      const since = new Date(clock.now() - WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
      const failures = [];
      const items = new Map(); // one filing can be listed under two followed companies
      for (const cik of new Set(companies.map((value) => value.padStart(10, "0")))) {
        try {
          const body = await read(`https://data.sec.gov/submissions/CIK${cik}.json`);
          for (const { document, ...item } of listFilings(body, cik, since)) {
            items.set(item.id, { ...item, load: async () => renderForm4(parseForm4(await read(document))) });
          }
        } catch (error) {
          failures.push(`company ${cik}: ${error.message}`);
        }
      }
      return { items: [...items.values()].sort((a, b) => b.date.localeCompare(a.date)), failures };
    },
  };
}
