import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { collectSource, runFailed } from "./collect.mjs";
import { form4Source, parseForm4, renderForm4 } from "./form4.mjs";

const CONTACT = "Example Reader reader@example.com";
const ENV = { LOOKOUT_SEC_CONTACT: CONTACT, LOOKOUT_SEC_COMPANIES: "1234" };
const LIST = "https://data.sec.gov/submissions/CIK0000001234.json";
const FOLDER = "https://www.sec.gov/Archives/edgar/data/1234";

const value = (tag, content, ...notes) =>
  `<${tag}>${content === null ? "" : `<value>${content}</value>`}${notes.map((id) => `<footnoteId id="${id}"/>`).join("")}</${tag}>`;

/** One reported trade, laid out as in the SEC's ownership XML specification 5.6. */
function trade({ code = "P", swap = 0, shares = "1000", price = value("transactionPricePerShare", "12.50"), direction = "A", after = "5000", table = "nonDerivative", date = "2026-12-01", extra = "" }) {
  return `<${table}Transaction>
    ${value("securityTitle", "Common Stock")}${extra}
    ${value("transactionDate", date)}
    <transactionCoding><transactionFormType>4</transactionFormType><transactionCode>${code}</transactionCode><equitySwapInvolved>${swap}</equitySwapInvolved></transactionCoding>
    <transactionAmounts>${value("transactionShares", shares)}${price}${value("transactionAcquiredDisposedCode", direction)}</transactionAmounts>
    <postTransactionAmounts>${value("sharesOwnedFollowingTransaction", after)}</postTransactionAmounts>
    <ownershipNature>${value("directOrIndirectOwnership", "D")}</ownershipNature>
  </${table}Transaction>`;
}

function filing({ type = "4", head = "", plan = "<aff10b5One>0</aff10b5One>", rows = trade({}), derivatives = "", notes = "" } = {}) {
  return `<?xml version="1.0"?>
<ownershipDocument>
  <schemaVersion>X0609</schemaVersion><documentType>${type}</documentType><periodOfReport>2026-12-01</periodOfReport>${head}
  <issuer><issuerCik>0000001234</issuerCik><issuerName>Example &amp; Co</issuerName><issuerTradingSymbol>EXC</issuerTradingSymbol></issuer>
  <reportingOwner>
    <reportingOwnerId><rptOwnerCik>0000009999</rptOwnerCik><rptOwnerName>Doe Jane</rptOwnerName></reportingOwnerId>
    <reportingOwnerAddress><rptOwnerStreet1>1 Private Lane</rptOwnerStreet1><rptOwnerCity>Anywhere</rptOwnerCity></reportingOwnerAddress>
    <reportingOwnerRelationship><isDirector>true</isDirector><isOfficer>1</isOfficer><isTenPercentOwner>0</isTenPercentOwner><officerTitle>CEO</officerTitle></reportingOwnerRelationship>
  </reportingOwner>${plan}
  <nonDerivativeTable>${rows}</nonDerivativeTable>
  <derivativeTable>${derivatives}</derivativeTable>
  <footnotes>${notes}</footnotes>
</ownershipDocument>`;
}

test("reads the company, insider, role and trade, and leaves out the address", () => {
  const parsed = parseForm4(filing());
  assert.deepEqual(parsed.issuer, { cik: "0000001234", name: "Example & Co", symbol: "EXC" });
  assert.deepEqual(parsed.owners, [{ name: "Doe Jane", roles: ["director", "officer: CEO"] }]);
  const [row] = parsed.transactions;
  assert.equal(row.code, "P");
  assert.equal(row.date, "2026-12-01");
  assert.equal(row.shares.value, "1000");
  assert.equal(row.price.value, "12.50");
  assert.equal(row.direction, "acquired");
  assert.equal(row.after.value, "5000");
  const text = renderForm4(parsed);
  assert.match(text, /acquired 1000 of Common Stock, \$12\.50 each\. Code P, open-market or private purchase\. Held after: 5000 \(held directly\)/);
  assert.doesNotMatch(text, /Private Lane|Anywhere/);
});

test("keeps chosen purchases and sales apart from grants, exercises and tax withholding", () => {
  const rows = ["S", "A", "M", "F", "G"].map((code) => trade({ code, direction: code === "A" || code === "M" ? "A" : "D" })).join("");
  const text = renderForm4(parseForm4(filing({ rows })));
  const [chosen, other] = text.split("Other changes");
  assert.match(chosen, /Code S, open-market or private sale/);
  assert.doesNotMatch(chosen, /Code [AMFG],/);
  assert.match(other, /Code A, grant or award/);
  assert.match(other, /Code M, option exercised/);
  assert.match(other, /Code F, shares given up to pay an exercise price or tax/);
  assert.doesNotMatch(other, /Code S,/);
  const none = renderForm4(parseForm4(filing({ rows: trade({ code: "F", direction: "D" }) })));
  assert.match(none, /No open-market or private purchases or sales in this filing/);
});

test("a missing price is said to be missing, and a price of zero stays zero", () => {
  const missing = trade({ code: "A", price: value("transactionPricePerShare", null, "F1") });
  const parsed = parseForm4(filing({ rows: missing, notes: '<footnote id="F1">Granted for service.</footnote>' }));
  assert.equal(parsed.transactions[0].price.value, null);
  assert.match(renderForm4(parsed), /price not given.*\[F1\]/);
  assert.match(renderForm4(parsed), /F1: Granted for service\./);
  const zero = parseForm4(filing({ rows: trade({ code: "A", price: value("transactionPricePerShare", "0") }) }));
  assert.match(renderForm4(zero), /\$0 each/);
});

test("an amendment says what it amends and warns against counting twice", () => {
  const head = "<dateOfOriginalSubmission>2026-11-20-05:00</dateOfOriginalSubmission>";
  const parsed = parseForm4(filing({ type: "4/A", head }));
  assert.equal(parsed.amendment, true);
  assert.equal(parsed.originalDate, "2026-11-20");
  assert.match(renderForm4(parsed), /AMENDMENT \(4\/A\) to the filing of 2026-11-20.*do not count both/);
  assert.doesNotMatch(renderForm4(parseForm4(filing())), /AMENDMENT/);
});

test("reports the prearranged plan box, including when the form has none", () => {
  const plan = (box) => renderForm4(parseForm4(filing({ plan: box }))).match(/10b5-1\): (.*)/)[1];
  assert.equal(plan("<aff10b5One>1</aff10b5One>"), "yes");
  assert.equal(plan("<aff10b5One>false</aff10b5One>"), "no");
  assert.equal(plan(""), "not stated");
});

test("labels derivatives, swaps, other holdings and codes it does not know", () => {
  const extra = value("conversionOrExercisePrice", "40");
  const derivatives = trade({ code: "S", swap: 1, table: "derivative", extra }) +
    `<derivativeHolding>${value("securityTitle", "Warrant")}<postTransactionAmounts>${value("valueOwnedFollowingTransaction", "2500")}</postTransactionAmounts></derivativeHolding>`;
  const text = renderForm4(parseForm4(filing({ rows: trade({ code: "Q" }), derivatives })));
  assert.match(text, /Common Stock \(derivative at \$40\).*involves an equity swap/);
  assert.match(text, /Other holdings listed\n\n- Warrant \(derivative\): \$2500 worth/);
  assert.match(text, /Code Q, a code this reader does not know/);
});

test("refuses anything it cannot read instead of guessing", () => {
  assert.throws(() => parseForm4("<html><body>Undeclared Automated Tool</body></html>"), /not an ownership filing/);
  assert.throws(() => parseForm4(filing({ type: "3" })), /expected Form 4/);
  assert.throws(() => parseForm4(filing().replace("</issuer>", "")), /unexpected <\/ownershipDocument>/);
  assert.throws(() => parseForm4(filing().replace("</ownershipDocument>", "")), /never closed/);
  assert.throws(() => parseForm4(filing({ rows: trade({ shares: "1,000" }) })), /unreadable amount/);
});

let out;
beforeEach(() => { out = mkdtempSync(join(tmpdir(), "form4-")); });
afterEach(() => { rmSync(out, { recursive: true, force: true }); });

/** A clock that only moves when somebody waits. Overlapping waits share the time. */
function clock() {
  let time = Date.parse("2026-12-20T00:00:00Z");
  return { now: () => time, wait: async (ms) => {
    const until = time + ms;
    await null;
    time = Math.max(time, until);
  } };
}

/** A fake SEC: address to a body, or to { status, location }. Records each request. */
function sec(pages, time = clock()) {
  const asked = [];
  const fetchImpl = async (url, options) => {
    asked.push({ url, agent: options.headers["user-agent"], redirect: options.redirect, at: time.now() });
    const page = pages[url] ?? { status: 404 };
    const { status, location } = typeof page === "string" ? { status: 200 } : page;
    return {
      ok: status === 200,
      status,
      headers: new Headers(location ? { location } : {}),
      text: async () => (typeof page === "string" ? page : ""),
    };
  };
  return { asked, fetchImpl, source: form4Source(time) };
}

const ORIGINAL = "0001234567-26-000001";
const AMENDED = "0001234567-26-000002";
const listing = (...rows) =>
  JSON.stringify({
    name: "Example & Co",
    filings: {
      recent: {
        accessionNumber: rows.map((row) => row[0]),
        filingDate: rows.map((row) => row[1]),
        form: rows.map((row) => row[2]),
        primaryDocument: rows.map((row) => row[3] ?? "xslF345X06/doc.xml"),
      },
    },
  });
const documentOf = (accession) => `${FOLDER}/${accession.replaceAll("-", "")}/doc.xml`;

test("without settings it makes no request, is reported, and fails only when named", async () => {
  for (const [env, missing] of [
    [{}, /LOOKOUT_SEC_CONTACT and LOOKOUT_SEC_COMPANIES/],
    [{ LOOKOUT_SEC_COMPANIES: "1234" }, /set LOOKOUT_SEC_CONTACT;/],
    [{ LOOKOUT_SEC_CONTACT: CONTACT }, /set LOOKOUT_SEC_COMPANIES;/],
  ]) {
    const web = sec({});
    const result = await collectSource(web.source, { out, env, fetchImpl: web.fetchImpl });
    assert.match(result.notConfigured, missing);
    assert.deepEqual(result.failures, []);
    assert.deepEqual(web.asked, []);
    assert.equal(runFailed([result], false), false);
    assert.equal(runFailed([result], true), true);
  }
});

test("the command says a named source is not configured and exits 1", () => {
  const env = { ...process.env };
  delete env.LOOKOUT_SEC_CONTACT;
  delete env.LOOKOUT_SEC_COMPANIES;
  const script = fileURLToPath(new URL("./collect.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [script, "--source", "insider-trades", "--out", out], { env, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /insider-trades: NOT CONFIGURED/);
});

test("a bad setting is a failure that does not repeat the value", async () => {
  for (const env of [
    { ...ENV, LOOKOUT_SEC_CONTACT: "secretname" },
    { ...ENV, LOOKOUT_SEC_CONTACT: "secretname a@example.com\nx: y" },
    { ...ENV, LOOKOUT_SEC_COMPANIES: "secretname@example.com" },
  ]) {
    const web = sec({});
    const result = await collectSource(web.source, { out, env, fetchImpl: web.fetchImpl });
    assert.equal(result.failures.length, 1);
    assert.doesNotMatch(result.failures[0], /secretname/);
    assert.deepEqual(web.asked, []);
  }
});

test("saves an original and its amendment as separate files, without the contact", async () => {
  const web = sec({
    [LIST]: listing(
      [AMENDED, "2026-12-04", "4/A"],
      [ORIGINAL, "2026-12-02", "4"],
      ["0001234567-26-000003", "2026-12-01", "10-K"],
      ["0001234567-25-000009", "2025-12-01", "4"], // over a year old
    ),
    [documentOf(ORIGINAL)]: filing(),
    [documentOf(AMENDED)]: filing({ type: "4/A", head: "<dateOfOriginalSubmission>2026-12-02</dateOfOriginalSubmission>" }),
  });
  const result = await collectSource(web.source, { out, env: ENV, fetchImpl: web.fetchImpl });
  assert.deepEqual(result.failures, []);
  assert.deepEqual(readdirSync(join(out, "insider-trades/2026")).sort(), [
    `2026-12-02-${ORIGINAL}.md`,
    `2026-12-04-${AMENDED}.md`,
  ]);
  for (const path of result.saved) assert.doesNotMatch(readFileSync(path, "utf8"), /reader@example|Example Reader/);
  assert.match(readFileSync(result.saved[0], "utf8"), new RegExp(`url: "${FOLDER}/000123456726000001/${ORIGINAL}-index.htm"`));
  assert.ok(web.asked.every(({ agent, redirect }) => agent === CONTACT && redirect === "manual"));

  const again = await collectSource(web.source, { out, env: ENV, fetchImpl: web.fetchImpl });
  assert.deepEqual(again.saved, []);
  assert.equal(web.asked.length, 4); // the second run asked only for the list
});

test("never takes the contact off sec.gov, and follows a redirect that stays on it", async () => {
  const moved = `${FOLDER}/moved.xml`;
  for (const [location, failure] of [
    [moved, null],
    ["https://evil.example/doc.xml", /refusing to fetch from evil\.example/],
    ["https://notsec.gov/doc.xml", /refusing to fetch from notsec\.gov/],
    ["http://www.sec.gov/doc.xml", /refusing to fetch/],
  ]) {
    const web = sec({ [LIST]: listing([ORIGINAL, "2026-12-02", "4"]), [documentOf(ORIGINAL)]: { status: 302, location }, [moved]: filing() });
    const result = await collectSource(web.source, { out, env: ENV, fetchImpl: web.fetchImpl });
    if (failure) assert.match(result.failures[0] ?? "already saved", failure);
    else assert.equal(result.saved.length, 1);
    assert.ok(web.asked.every(({ url }) => /^https:\/\/(data|www)\.sec\.gov\//.test(url)));
    rmSync(join(out, "insider-trades"), { recursive: true, force: true });
  }
});

test("stays under the SEC's request limit", async () => {
  const accessions = Array.from({ length: 8 }, (_, i) => `0001234567-26-${String(i).padStart(6, "0")}`);
  const pages = Object.fromEntries(accessions.map((accession) => [documentOf(accession), filing()]));
  const web = sec({ ...pages, [LIST]: listing(...accessions.map((accession) => [accession, "2026-12-02", "4"])) });
  const result = await collectSource(web.source, { out, env: ENV, fetchImpl: web.fetchImpl });
  assert.equal(result.saved.length, 8);
  const turns = web.asked.map(({ at }) => at);
  assert.ok(turns.at(-1) - turns[0] >= 8 * 200, `9 requests in ${turns.at(-1) - turns[0]} ms`);
});

test("stops asking once the SEC refuses", async () => {
  const web = sec({ [LIST]: { status: 403 } });
  const env = { ...ENV, LOOKOUT_SEC_COMPANIES: "1234, 5678" };
  const result = await collectSource(web.source, { out, env, fetchImpl: web.fetchImpl });
  assert.equal(web.asked.length, 1);
  assert.match(result.failures[0], /company 0000001234: HTTP 403/);
  assert.match(result.failures[1], /not requested: the SEC answered HTTP 403/);
});

test("one bad company does not stop the others, and a shared filing is saved once", async () => {
  const other = (cik) => `https://data.sec.gov/submissions/CIK${cik}.json`;
  const web = sec({
    [LIST]: listing([ORIGINAL, "2026-12-02", "4"]),
    [other("0000005678")]: listing([ORIGINAL, "2026-12-02", "4"]),
    [other("0000000007")]: listing(["0001234567-26-000003", "2026-12-01", "10-K"]),
    "https://www.sec.gov/Archives/edgar/data/5678/000123456726000001/doc.xml": filing(),
  });
  const env = { ...ENV, LOOKOUT_SEC_COMPANIES: "1234 5678 7 8 0000001234" };
  const result = await collectSource(web.source, { out, env, fetchImpl: web.fetchImpl });
  assert.equal(result.saved.length, 1);
  assert.equal(result.failures.length, 2);
  assert.match(result.failures[0], /company 0000000007: no Form 4 listed/);
  assert.match(result.failures[1], /company 0000000008: HTTP 404/);
});
