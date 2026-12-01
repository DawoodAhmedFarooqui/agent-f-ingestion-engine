import { describe, expect, it } from "vitest";
import { rateOn, toEurCents } from "../src/accounting/fx.js";
import { draftInvoiceEntry, draftReversal, type EntryDraft } from "../src/accounting/invoice-booking.js";
import { EXPENSE_ACCOUNT_BY_DESCRIPTION, expenseRule, exportDateFromFileName, revenueRule } from "../src/accounting/rules.js";
import type { StgFxRate, StgInvoice, StgPartner } from "../src/generated/prisma/client.js";
import type { RowRef, Staged } from "../src/validation/types.js";

const day = (s: string) => new Date(`${s}T00:00:00Z`);
const ref: RowRef = { sourceRowId: 7n, sourceFileId: 1n, fileName: "invoices.csv", sha256: "a".repeat(64), rowNumber: 2 };
const CHART = new Set(["1200", "1406", "3300", "3801", "3806", "4125", "4300", "4400", ...Object.values(EXPENSE_ACCOUNT_BY_DESCRIPTION)]);

function inv(over: Partial<StgInvoice> = {}): Staged<StgInvoice> {
  return {
    ref,
    value: {
      id: 1n, sourceRowId: 7n, invoiceNo: "RE-2026-00001", partnerNo: "K00001", invoiceDate: day("2026-03-17"),
      invoiceDateFormat: "DE", dueDate: day("2026-05-01"), currency: "EUR", netCents: 10000n, vatRatePercent: 19,
      vatCents: 1900n, grossCents: 11900n, kind: "invoice", description: "Werkzeugsatz Profi", status: "open", ...over,
    },
  };
}
const partner = (over: Partial<StgPartner> = {}): StgPartner => ({
  id: 1n, sourceRowId: 1n, partnerNo: "K00001", name: "Müller Technik KG", nameWasTrimmed: false, type: "customer",
  country: "DE", vatId: "DE354357005", iban: null, email: null, contactPerson: null, city: null, createdDate: day("2025-01-01"), ...over,
});
const rate = (date: string, scaled: bigint): Staged<StgFxRate> => ({
  ref, value: { id: 1n, sourceRowId: 1n, date: day(date), currency: "USD", ratePerEurScaled: scaled },
});
const ctx = { fxRates: new Map([["USD", [rate("2026-01-30", 1092400n), rate("2026-02-02", 1091000n)]]]), chart: CHART };

function ok(r: ReturnType<typeof draftInvoiceEntry>): EntryDraft {
  if (!r.ok) throw new Error(`expected a draft, got ${r.ruleId}: ${r.message}`);
  return r.value;
}
const sum = (d: EntryDraft) => d.lines.reduce((a, l) => a + l.amountCents, 0n);
const lines = (d: EntryDraft) => d.lines.map((l) => [l.account, l.amountCents]);

describe("revenueRule (O-1, O-3)", () => {
  it.each([
    ["DE", 19, "4400", "3806"],
    ["DE", 7, "4300", "3801"],
    ["AT", 0, "4125", null],
    ["PL", 0, "4125", null],
    ["CH", 0, "4120", null],
    [null, 19, "4400", "3806"], // O-3: no country, German VAT charged -> domestic
  ] as const)("%s at %i %% -> %s / %s", (country, r, revenue, vat) => {
    expect(revenueRule(country, r)).toMatchObject({ ok: true, value: { revenueAccount: revenue, vatAccount: vat } });
  });
  it.each([["DE", 0], ["AT", 19], [null, 0], ["DE", 16]] as const)("has no approved rule for %s at %i %%", (country, r) => {
    expect(revenueRule(country, r)).toMatchObject({ ok: false, ruleId: "BOOKING_NO_REVENUE_RULE" });
  });
});

describe("expenseRule (O-1, O-2)", () => {
  it("maps all 18 approved descriptions and books 19 % input VAT to 1406", () => {
    expect(Object.keys(EXPENSE_ACCOUNT_BY_DESCRIPTION)).toHaveLength(18);
    expect(expenseRule("Kfz-Versicherung Transporter", 19)).toEqual({ ok: true, value: { expenseAccount: "6520", vatAccount: "1406" } });
  });
  it("does not guess an unknown description or another VAT rate", () => {
    expect(expenseRule("Kaffee", 19)).toMatchObject({ ok: false, ruleId: "BOOKING_NO_EXPENSE_ACCOUNT" });
    expect(expenseRule("Diesel Tankkarte", 7)).toMatchObject({ ok: false, ruleId: "BOOKING_NO_INPUT_VAT_RULE" });
  });
});

describe("FX (O-5)", () => {
  it("uses the rate of the day, else the last earlier rate, never a later one", () => {
    const rates = ctx.fxRates.get("USD")!;
    expect(rateOn(rates, day("2026-01-30"))?.value.ratePerEurScaled).toBe(1092400n);
    expect(rateOn(rates, day("2026-01-31"))?.value.ratePerEurScaled).toBe(1092400n); // Saturday
    expect(rateOn(rates, day("2026-02-02"))?.value.ratePerEurScaled).toBe(1091000n);
    expect(rateOn(rates, day("2026-01-29"))).toBeNull();
  });
  it("converts USD to EUR cents exactly, rounding half away from zero", () => {
    expect(toEurCents(1268416n, 1092400n)).toBe(1161128n); // 12,684.16 USD / 1.0924
    expect(toEurCents(-1268416n, 1092400n)).toBe(-1161128n);
    expect(toEurCents(3n, 2000000n)).toBe(2n); // 1.5 cents -> 2
    expect(toEurCents(0n, 1092400n)).toBe(0n);
  });
});

describe("exportDateFromFileName (O-7)", () => {
  it("reads the export date from the delta file name", () => {
    expect(exportDateFromFileName("invoices_delta_2026-10-31.csv")?.toISOString()).toBe("2026-10-31T00:00:00.000Z");
    expect(exportDateFromFileName("invoices.csv")).toBeNull();
    expect(exportDateFromFileName("invoices_2026-02-30.csv")).toBeNull();
  });
});

describe("draftInvoiceEntry", () => {
  it("books a domestic 19 % invoice: receivable / revenue / output VAT (R-0, O-1)", () => {
    const d = ok(draftInvoiceEntry(inv(), partner(), ctx));
    expect(lines(d)).toEqual([["1200", 11900n], ["4400", -10000n], ["3806", -1900n]]);
    expect(d.lines[0].partnerNo).toBe("K00001");
    expect([d.entryType, d.postingDate, d.sourceRowId, d.ruleId]).toEqual(["invoice", day("2026-03-17"), 7n, "O-1"]);
  });

  it("books a credit note on the opposite sides (O-6)", () => {
    const d = ok(draftInvoiceEntry(inv({ kind: "credit_note", netCents: -10000n, vatCents: -700n, grossCents: -10700n, vatRatePercent: 7 }), partner(), ctx));
    expect(d.entryType).toBe("credit_note");
    expect(lines(d)).toEqual([["1200", -10700n], ["4300", 10000n], ["3801", 700n]]);
  });

  it("books a tax-free EU supply without a VAT line", () => {
    const d = ok(draftInvoiceEntry(inv({ vatRatePercent: 0, vatCents: 0n, grossCents: 10000n }), partner({ country: "AT" }), ctx));
    expect(lines(d)).toEqual([["1200", 10000n], ["4125", -10000n]]);
  });

  it("books a supplier invoice: expense and input VAT / payable (O-1, O-2)", () => {
    const d = ok(draftInvoiceEntry(inv({ invoiceNo: "ER-L00124-01377", partnerNo: "L00124", description: "Bewirtung Kundentermin" }), partner({ partnerNo: "L00124", type: "supplier" }), ctx));
    expect(lines(d)).toEqual([["6640", 10000n], ["1406", 1900n], ["3300", -11900n]]);
    expect(d.lines[2].partnerNo).toBe("L00124");
  });

  it("books stated gross and VAT and lets net absorb a 1-cent difference (O-4)", () => {
    const d = ok(draftInvoiceEntry(inv({ netCents: 229848n, vatCents: 43671n, grossCents: 273520n }), partner(), ctx));
    expect(lines(d)).toEqual([["1200", 273520n], ["4400", -229849n], ["3806", -43671n]]);
    expect(d.lines[1].ruleNote).toContain("O-4 net = gross − VAT (stated net 2298.48 differs by 0.01)");
  });

  it("converts a USD invoice with the last rate before a weekend date and keeps the original amounts (O-5)", () => {
    const d = ok(draftInvoiceEntry(inv({ currency: "USD", invoiceDate: day("2026-01-31"), vatRatePercent: 0, vatCents: 0n, netCents: 1268416n, grossCents: 1268416n }), partner({ country: "AT" }), ctx));
    expect(lines(d)).toEqual([["1200", 1161128n], ["4125", -1161128n]]);
    expect(d.lines[0]).toMatchObject({ currency: "USD", originalCents: 1268416n, fxRateScaled: 1092400n, fxRateDate: day("2026-01-30") });
    expect(d.lines[0].ruleNote).toContain("last rate before the invoice date");
  });

  it("keeps a USD entry with VAT balanced: gross and VAT converted, net is the remainder", () => {
    const d = ok(draftInvoiceEntry(inv({ currency: "USD", invoiceDate: day("2026-02-02"), netCents: 553837n, vatCents: 105229n, grossCents: 659066n }), partner({ country: null }), ctx));
    expect(sum(d)).toBe(0n);
    expect(d.lines[1].ruleNote).toContain("O-3");
  });

  it.each([
    ["BOOKING_NO_FX_RATE", inv({ currency: "USD", invoiceDate: day("2026-01-05") }), partner()],
    ["BOOKING_NO_EXPENSE_ACCOUNT", inv({ invoiceNo: "ER-L1-1", description: "Kaffee" }), partner({ type: "supplier" })],
    ["BOOKING_NO_REVENUE_RULE", inv({ vatRatePercent: 0, vatCents: 0n, grossCents: 10000n }), partner()],
  ] as const)("does not book, and says why: %s", (ruleId, invoice, p) => {
    expect(draftInvoiceEntry(invoice, p, ctx)).toMatchObject({ ok: false, ruleId });
  });

  it("refuses accounts that are not in the loaded chart", () => {
    expect(draftInvoiceEntry(inv(), partner(), { ...ctx, chart: new Set(["1200", "4400"]) })).toMatchObject({
      ok: false, ruleId: "BOOKING_ACCOUNT_NOT_IN_CHART", message: expect.stringContaining("3806"),
    });
  });

  it("every draft balances", () => {
    for (const [i, p] of [
      [inv(), partner()],
      [inv({ vatRatePercent: 7, vatCents: 700n, grossCents: 10700n }), partner()],
      [inv({ currency: "USD", invoiceDate: day("2026-02-02"), netCents: 33333n, vatCents: 6333n, grossCents: 39666n }), partner({ country: null })],
    ] as const) {
      expect(sum(ok(draftInvoiceEntry(i, p, ctx)))).toBe(0n);
    }
  });
});

describe("draftReversal (O-7)", () => {
  it("cancels every line and points at the original entry", () => {
    const original = {
      id: 644n, documentNo: "RE-2026-00194", partnerNo: "K00038", documentDate: day("2026-04-15"),
      lines: [
        { account: "1200", debitCents: 1242566n, creditCents: 0n, partnerNo: "K00038", currency: "EUR", originalCents: null, fxRateScaled: null, fxRateDate: null, documentNo: null },
        { account: "4125", debitCents: 0n, creditCents: 1242566n, partnerNo: null, currency: "EUR", originalCents: null, fxRateScaled: null, fxRateDate: null, documentNo: null },
      ],
    };
    const r = draftReversal(original, day("2026-10-31"), 99n, "corrected");
    expect([r.entryType, r.reversesEntryId, r.postingDate, r.documentDate, r.sourceRowId]).toEqual(["reversal", 644n, day("2026-10-31"), day("2026-04-15"), 99n]);
    expect(lines(r)).toEqual([["1200", -1242566n], ["4125", 1242566n]]);
    expect(sum(r)).toBe(0n);
  });
});
