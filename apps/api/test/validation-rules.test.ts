import { describe, expect, it } from "vitest";
import type { StgBankTransaction, StgInvoice, StgPartner } from "../src/generated/prisma/client.js";
import { expectedVatCents, resolveInvoices } from "../src/validation/invoice-rules.js";
import { resolvePartners } from "../src/validation/partner-rules.js";
import { resolveBankTransactions } from "../src/validation/reference-rules.js";
import { validateAndResolve } from "../src/validation/resolve.js";
import { fingerprintOf, type RowRef, type Staged } from "../src/validation/types.js";

let nextRowId = 1n;
function ref(fileId: number, rowNumber: number, fileName = `file${fileId}.csv`): RowRef {
  return { sourceRowId: nextRowId++, sourceFileId: BigInt(fileId), fileName, sha256: `${fileId}`.padStart(64, "a"), rowNumber };
}
const day = (s: string) => new Date(`${s}T00:00:00Z`);

function partner(over: Partial<StgPartner> = {}, at = ref(1, 2)): Staged<StgPartner> {
  return {
    ref: at,
    value: {
      id: 0n, sourceRowId: at.sourceRowId, partnerNo: "K00001", name: "Müller Technik KG", nameWasTrimmed: false,
      type: "customer", country: "DE", vatId: "DE354357005", iban: "DE47471867224898293829", email: "a@b.example",
      contactPerson: "Ben", city: "Dresden", createdDate: day("2025-12-30"), ...over,
    },
  };
}

function invoice(over: Partial<StgInvoice> = {}, at = ref(2, 2)): Staged<StgInvoice> {
  return {
    ref: at,
    value: {
      id: 0n, sourceRowId: at.sourceRowId, invoiceNo: "RE-2026-00001", partnerNo: "K00001", invoiceDate: day("2026-03-17"),
      invoiceDateFormat: "DE", dueDate: day("2026-05-01"), currency: "EUR", netCents: 10000n, vatRatePercent: 19,
      vatCents: 1900n, grossCents: 11900n, kind: "invoice", description: "x", status: "open", ...over,
    },
  };
}

const partners = new Map([
  ["K00001", partner()],
  ["L00101", partner({ partnerNo: "L00101", type: "supplier", vatId: "DE778976145", iban: "DE65923461695056139399" })],
]);
const rules = (fs: { ruleId: string }[]) => fs.map((f) => f.ruleId).sort();

describe("expectedVatCents (integer, half away from zero)", () => {
  it.each([
    [10000n, 19, 1900n],
    [5n, 19, 1n], // 0.95 cent -> 1
    [2n, 25, 1n], // 0.5 cent -> 1
    [-2n, 25, -1n],
    [-1097584n, 19, -208541n], // a real credit note
    [826969n, 0, 0n],
  ])("%s at %i %% -> %s", (net, rate, vat) => expect(expectedVatCents(net, rate)).toBe(vat));
});

describe("invoice versions", () => {
  it("counts identical rows once and reports repeats in the same file", () => {
    const r = resolveInvoices([invoice({}, ref(2, 2)), invoice({}, ref(2, 9))], partners, new Set());
    expect(r.invoices.size).toBe(1);
    expect(rules(r.findings)).toEqual(["INVOICE_DUPLICATE_ROW"]);
  });

  it("treats the same invoice in a later export as overlap, not as an issue", () => {
    const r = resolveInvoices([invoice({}, ref(2, 2)), invoice({}, ref(3, 2))], partners, new Set());
    expect(r.findings).toEqual([]);
    expect(r.invoices.get("RE-2026-00001")?.ref.sourceFileId).toBe(2n); // first occurrence is the one used
  });

  it.each([
    ["corrected row after the open row", [["open", 2], ["corrected", 3]]],
    ["corrected row before the open row (order does not matter)", [["corrected", 2], ["open", 3]]],
  ] as const)("uses the corrected version: %s", (_label, versions) => {
    const rows = versions.map(([status, line], i) => invoice({ status, grossCents: 11900n + BigInt(i), netCents: 10000n + BigInt(i) }, ref(2, line)));
    const r = resolveInvoices(rows, partners, new Set());
    expect(r.invoices.get("RE-2026-00001")?.value.status).toBe("corrected");
    expect(rules(r.findings)).toContain("INVOICE_CORRECTED");
    expect(r.excluded.size).toBe(0);
  });

  it("excludes an invoice with competing versions and no single corrected one", () => {
    for (const statuses of [["open", "open"], ["corrected", "corrected"]] as const) {
      const rows = statuses.map((status, i) => invoice({ status, grossCents: 11900n + BigInt(i) }, ref(2, i + 2)));
      const r = resolveInvoices(rows, partners, new Set());
      expect(r.invoices.size).toBe(0);
      expect(r.excluded).toEqual(new Set(["RE-2026-00001"]));
      expect(rules(r.findings)).toEqual(["INVOICE_VERSION_CONFLICT"]);
    }
  });

  it("reports a delta correction with both amounts and links both source rows", () => {
    const old = invoice({ grossCents: 1242566n, netCents: 1242566n, vatCents: 0n, vatRatePercent: 0 }, ref(2, 1107, "invoices.csv"));
    const corr = invoice({ status: "corrected", grossCents: 1118309n, netCents: 1118309n, vatCents: 0n, vatRatePercent: 0 }, ref(3, 17, "invoices_delta.csv"));
    const [f] = resolveInvoices([old, corr], partners, new Set()).findings;
    expect(f.message).toBe(
      "RE-2026-00001: the corrected version (invoices_delta.csv row 17, gross 11183.09 EUR) replaces invoices.csv row 1107 (gross 12425.66).",
    );
    expect(f.refs.map((r) => r.rowNumber)).toEqual([17, 1107]);
  });
});

describe("invoice checks", () => {
  it("accepts a correct invoice and credit note without findings", () => {
    const credit = invoice({ invoiceNo: "RE-2026-01653", kind: "credit_note", netCents: -10000n, vatCents: -1900n, grossCents: -11900n });
    expect(resolveInvoices([invoice(), credit], partners, new Set()).findings).toEqual([]);
  });

  it("warns about a 1-cent total difference and keeps the invoice", () => {
    const r = resolveInvoices([invoice({ grossCents: 11901n })], partners, new Set());
    expect(rules(r.findings)).toEqual(["INVOICE_TOTAL_MISMATCH"]);
    expect(r.findings[0].details).toMatchObject({ differenceCents: "-1" });
    expect(r.invoices.size).toBe(1);
  });

  it("warns when VAT is not the rate applied to net", () => {
    expect(rules(resolveInvoices([invoice({ vatCents: 1899n, grossCents: 11899n })], partners, new Set()).findings)).toEqual(["INVOICE_VAT_MISMATCH"]);
  });

  it.each([
    ["INVOICE_UNKNOWN_PARTNER", { partnerNo: "K99999" }],
    ["INVOICE_PARTNER_ROLE_MISMATCH", { partnerNo: "L00101" }],
    ["INVOICE_SIGN_MISMATCH", { kind: "credit_note" }],
    ["INVOICE_UNSUPPORTED_CURRENCY", { currency: "CHF" }],
  ] as const)("excludes on %s", (rule, over) => {
    const r = resolveInvoices([invoice(over)], partners, new Set(["USD"]));
    expect(rules(r.findings)).toEqual([rule]);
    expect(r.invoices.size).toBe(0);
  });

  it("accepts USD when rates exist, and warns about an unknown VAT rate and an early due date", () => {
    const r = resolveInvoices(
      [invoice({ currency: "USD", vatRatePercent: 16, vatCents: 1600n, grossCents: 11600n, dueDate: day("2026-03-01") })],
      partners, new Set(["USD"]),
    );
    expect(rules(r.findings)).toEqual(["INVOICE_DUE_BEFORE_INVOICE_DATE", "INVOICE_VAT_RATE_UNKNOWN"]);
    expect(r.invoices.size).toBe(1);
  });
});

describe("partner rules", () => {
  it("flags a possible duplicate company once, naming the shared fields, and never merges", () => {
    const a = partner({ partnerNo: "K00004", name: "Hoffmann Service GmbH" });
    const b = partner({ partnerNo: "K00161", name: "Hoffmann Service GmbH", nameWasTrimmed: true }, ref(1, 162));
    const r = resolvePartners([a, b]);
    expect(r.partners.size).toBe(2);
    expect(rules(r.findings)).toEqual(["PARTNER_NAME_WHITESPACE", "PARTNER_POSSIBLE_DUPLICATE"]);
    const dup = r.findings.find((f) => f.ruleId === "PARTNER_POSSIBLE_DUPLICATE")!;
    expect(dup.entityKey).toBe("K00004+K00161");
    expect(dup.details).toEqual({ partners: ["K00004", "K00161"], sharedFields: ["iban", "vatId"] });
  });

  it.each([
    ["DE12345", "DE"],
    ["n/a", "FR"],
    ["ATU12345678", "DE"], // prefix does not match the country
  ])("flags VAT id %s for a %s partner as implausible", (vatId, country) => {
    expect(rules(resolvePartners([partner({ vatId, country })]).findings)).toEqual(["PARTNER_VAT_ID_IMPLAUSIBLE"]);
  });

  it("flags a missing country with hints, and accepts plausible foreign VAT ids", () => {
    expect(rules(resolvePartners([partner({ country: null })]).findings)).toEqual(["PARTNER_COUNTRY_MISSING"]);
    expect(resolvePartners([partner({ country: "AT", vatId: "ATU12821948", iban: "AT48511925524761269847" })]).findings).toEqual([]);
  });

  it("uses the latest version of a partner from a later export and reports the change", () => {
    const r = resolvePartners([partner({ city: "Dresden" }, ref(1, 2)), partner({ city: "Leipzig" }, ref(5, 2))]);
    expect(r.partners.get("K00001")?.value.city).toBe("Leipzig");
    expect(rules(r.findings)).toEqual(["PARTNER_CHANGED"]);
  });
});

describe("bank rules", () => {
  const tx = (over: Partial<StgBankTransaction> = {}, at = ref(7, 1)): Staged<StgBankTransaction> => ({
    ref: at,
    value: {
      id: 0n, sourceRowId: at.sourceRowId, transactionId: "TX1", bookingDate: day("2026-04-10"), valueDate: day("2026-04-12"),
      amountCents: 473555n, currency: "EUR", counterpartyName: "x", counterpartyIban: null, reference: "RE-2026-00041", ...over,
    },
  });
  const statement = [{ sourceFileId: 7n, fileName: "bank.json", sha256: "b".repeat(64), accountIban: "DE00", currency: "EUR" }];

  it("reports foreign-currency transactions once per statement, and excludes conflicting duplicates", () => {
    const r = resolveBankTransactions(
      [tx(), tx({ transactionId: "TX2", currency: "USD" }, ref(7, 2)), tx({ transactionId: "TX3" }, ref(7, 3)), tx({ transactionId: "TX3", amountCents: 1n }, ref(7, 4))],
      statement, new Set(["USD"]),
    );
    expect(rules(r.findings)).toEqual(["BANK_FOREIGN_CURRENCY_ON_ACCOUNT", "BANK_TRANSACTION_CONFLICT"]);
    expect([...r.resolved.keys()]).toEqual(["TX1", "TX2"]);
  });
});

describe("validateAndResolve", () => {
  it("is deterministic and lists each excluded item once", () => {
    const data = {
      partners: [partner()], invoices: [invoice({ partnerNo: "K99999", currency: "CHF" })], bankTransactions: [],
      bankStatements: [], fxRates: [], accounts: [],
    };
    const a = validateAndResolve(data);
    const b = validateAndResolve(data);
    expect(a.findings.map(fingerprintOf)).toEqual(b.findings.map(fingerprintOf));
    expect(a.resolved.excluded).toEqual([{ entityType: "invoice", entityKey: "RE-2026-00001", ruleId: "INVOICE_UNKNOWN_PARTNER" }]);
  });
});
