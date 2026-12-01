import { describe, expect, it } from "vitest";
import type { EntryDraft } from "../src/accounting/invoice-booking.js";
import { analyseSettlements, type BookedInvoice, type PaymentContext, planPayment } from "../src/accounting/payment-booking.js";
import type { StgBankTransaction, StgFxRate } from "../src/generated/prisma/client.js";
import type { RowRef, Staged } from "../src/validation/types.js";

const day = (s: string) => new Date(`${s}T00:00:00Z`);
const ref: RowRef = { sourceRowId: 50n, sourceFileId: 2n, fileName: "bank_transactions.json", sha256: "b".repeat(64), rowNumber: 1 };

function tx(over: Partial<StgBankTransaction> = {}): Staged<StgBankTransaction> {
  return {
    ref,
    value: {
      id: 1n, sourceRowId: 50n, transactionId: "TX000410", bookingDate: day("2026-04-10"), valueDate: day("2026-04-12"),
      amountCents: 11900n, currency: "EUR", counterpartyName: "Müller Technik KG", counterpartyIban: "DE47", reference: "RE-2026-00001", ...over,
    },
  };
}
const invoice = (over: Partial<BookedInvoice> = {}): BookedInvoice => ({
  documentNo: "RE-2026-00001", partnerNo: "K00001", side: "receivable", currency: "EUR", grossOriginalCents: 11900n,
  grossEurCents: 11900n, sourceRowId: 7n, ...over,
});
const rate = (date: string, scaled: bigint): Staged<StgFxRate> => ({ ref, value: { id: 1n, sourceRowId: 1n, date: day(date), currency: "USD", ratePerEurScaled: scaled } });

function context(invoices: BookedInvoice[] = [invoice()]): PaymentContext {
  return {
    invoices: new Map(invoices.map((i) => [i.documentNo, i])),
    customersByName: new Map([["Köhler Technik GmbH & Co. KG", ["K00073"]], ["Doppelt GmbH", ["K00001", "K00002"]]]),
    partnerByIban: new Map([["DE47", "K00001"], ["DE66", "K00004"]]),
    fxRates: new Map([["USD", [rate("2026-04-09", 1117800n)]]]),
    chart: new Set(["1200", "1800", "3300", "6855"]),
  };
}
function draft(plan: ReturnType<typeof planPayment>): EntryDraft {
  if (!plan.ok) throw new Error(`${plan.ruleId}: ${plan.message}`);
  return plan.draft;
}
const lines = (d: EntryDraft) => d.lines.map((l) => [l.account, l.amountCents, l.documentNo]);
const sum = (d: EntryDraft) => d.lines.reduce((a, l) => a + l.amountCents, 0n);

describe("planPayment (O-8 matching by invoice number)", () => {
  it("books a customer payment: bank / receivable, linked to the invoice", () => {
    const plan = planPayment(tx(), context());
    expect(plan).toMatchObject({ ok: true, kind: "payment", notes: [] });
    const d = draft(plan);
    expect(lines(d)).toEqual([["1800", 11900n, null], ["1200", -11900n, "RE-2026-00001"]]);
    expect([d.entryType, d.documentNo, d.partnerNo, d.postingDate, d.sourceRowId]).toEqual(["payment", "TX000410", "K00001", day("2026-04-10"), 50n]);
  });

  it("books a supplier payment: payable / bank", () => {
    const sup = invoice({ documentNo: "ER-L00124-01377", partnerNo: "L00124", side: "payable" });
    const d = draft(planPayment(tx({ amountCents: -11900n, reference: "ER-L00124-01377" }), context([sup])));
    expect(lines(d)).toEqual([["1800", -11900n, null], ["3300", 11900n, "ER-L00124-01377"]]);
  });

  it("books the full amount of a part- or over-payment; the difference stays open (no tolerance)", () => {
    expect(lines(draft(planPayment(tx({ amountCents: 5950n }), context())))).toEqual([["1800", 5950n, null], ["1200", -5950n, "RE-2026-00001"]]);
    expect(lines(draft(planPayment(tx({ amountCents: 12900n }), context())))).toEqual([["1800", 12900n, null], ["1200", -12900n, "RE-2026-00001"]]);
  });

  it("settles several invoices in full when the payment equals their sum, and refuses to guess otherwise", () => {
    const two = [invoice(), invoice({ documentNo: "RE-2026-00002", grossOriginalCents: 100n, grossEurCents: 100n })];
    const ok = draft(planPayment(tx({ amountCents: 12000n, reference: "RE-2026-00001 + RE-2026-00002" }), context(two)));
    expect(lines(ok)).toEqual([["1800", 12000n, null], ["1200", -11900n, "RE-2026-00001"], ["1200", -100n, "RE-2026-00002"]]);
    expect(planPayment(tx({ amountCents: 11000n, reference: "RE-2026-00001 + RE-2026-00002" }), context(two))).toMatchObject({ ok: false, ruleId: "PAYMENT_MULTI_UNALLOCATED" });
  });

  it("converts a USD payment at the last rate on or before the booking date, keeping the original amount (O-5)", () => {
    const usd = invoice({ currency: "USD", grossOriginalCents: 659066n, grossEurCents: 597917n });
    const d = draft(planPayment(tx({ currency: "USD", amountCents: 659066n, bookingDate: day("2026-04-11") }), context([usd])));
    expect(lines(d)).toEqual([["1800", 589610n, null], ["1200", -589610n, "RE-2026-00001"]]); // 6,590.66 / 1.1178
    expect(d.lines[1]).toMatchObject({ currency: "USD", originalCents: -659066n, fxRateDate: day("2026-04-09") });
    expect(d.lines[0].ruleNote).toContain("EUR value estimated");
  });

  it.each([
    ["PAYMENT_UNKNOWN_INVOICE", tx({ reference: "RE-2026-09999" })],
    ["PAYMENT_DIRECTION_MISMATCH", tx({ amountCents: -11900n })],
    ["PAYMENT_CURRENCY_MISMATCH", tx({ currency: "USD" })],
    ["PAYMENT_NO_FX_RATE", tx({ currency: "USD", bookingDate: day("2026-01-02") })],
    ["PAYMENT_UNIDENTIFIED", tx({ reference: "Rechnung", counterpartyName: "Meyer Service" })],
    ["PAYMENT_REFUND_PAYEE_UNKNOWN", tx({ reference: "Rückerstattung Gutschrift", amountCents: -100n, counterpartyName: "Doppelt GmbH" })],
  ] as const)("does not book %s", (ruleId, t) => {
    expect(planPayment(t, context())).toMatchObject({ ok: false, ruleId });
  });

  it("warns, but still books by invoice number, when the IBAN belongs to another partner (O-10)", () => {
    const plan = planPayment(tx({ counterpartyIban: "DE66" }), context());
    expect(plan).toMatchObject({ ok: true, notes: [{ ruleId: "PAYMENT_IBAN_OTHER_PARTNER", severity: "warning" }] });
  });

  it("books bank fees to 6855 without VAT (O-9)", () => {
    const d = draft(planPayment(tx({ reference: "Kontoführung", amountCents: -1074n, counterpartyName: "Sparkasse Nord" }), context()));
    expect([d.entryType, d.ruleId]).toEqual(["bank_fee", "O-9"]);
    expect(lines(d)).toEqual([["6855", 1074n, null], ["1800", -1074n, null]]);
  });

  it("books a refund to the customer found by exact name and asks for confirmation (O-6)", () => {
    const plan = planPayment(tx({ reference: "Rückerstattung Gutschrift", amountCents: -38884n, counterpartyName: "Köhler Technik GmbH & Co. KG", counterpartyIban: null }), context());
    expect(plan).toMatchObject({ ok: true, kind: "refund", notes: [{ ruleId: "PAYMENT_REFUND_TO_CONFIRM" }] });
    const d = draft(plan);
    expect(lines(d)).toEqual([["1200", 38884n, null], ["1800", -38884n, null]]);
    expect(d.lines[0].partnerNo).toBe("K00073");
  });

  it("refuses accounts missing from the chart", () => {
    expect(planPayment(tx(), { ...context(), chart: new Set(["1200"]) })).toMatchObject({ ok: false, ruleId: "BOOKING_ACCOUNT_NOT_IN_CHART" });
  });

  it("every booked plan balances", () => {
    const usd = invoice({ currency: "USD", grossOriginalCents: 33333n, grossEurCents: 29820n });
    for (const [t, c] of [[tx(), context()], [tx({ currency: "USD", amountCents: 33333n }), context([usd])], [tx({ reference: "Kontoführung", amountCents: -5n }), context()]] as const) {
      expect(sum(draft(planPayment(t, c)))).toBe(0n);
    }
  });
});

describe("analyseSettlements", () => {
  const inv = invoice();
  const pay = (paidOriginal: bigint, paidEur = paidOriginal, documentNo = "RE-2026-00001") => ({ documentNo, paidOriginalCents: paidOriginal, paidEurCents: paidEur, sourceRowId: 50n });

  it("reports nothing for an exactly paid EUR invoice, or an unpaid one", () => {
    expect(analyseSettlements(new Map([[inv.documentNo, inv]]), [pay(11900n)])).toEqual([]);
    expect(analyseSettlements(new Map([[inv.documentNo, inv]]), [])).toEqual([]);
  });

  it("reports what remains open, and what was paid too much, summing all payments", () => {
    const [partial] = analyseSettlements(new Map([[inv.documentNo, inv]]), [pay(5950n)]);
    expect([partial.ruleId, partial.message]).toEqual(["PAYMENT_PARTIAL", "RE-2026-00001: paid 59.50 of 119.00 EUR; 59.50 remains open (O-8)."]);
    const [over] = analyseSettlements(new Map([[inv.documentNo, inv]]), [pay(5950n), pay(6950n)]);
    expect(over.ruleId).toBe("PAYMENT_OVERPAID");
    expect(over.message).toContain("the excess of 10.00 is a credit on K00001's account");
  });

  it("reports an exchange-rate difference on a fully paid foreign-currency invoice, leaving it open", () => {
    const usd = invoice({ currency: "USD", grossOriginalCents: 659066n, grossEurCents: 597917n });
    const [fx] = analyseSettlements(new Map([[usd.documentNo, usd]]), [pay(659066n, 589610n)]);
    expect(fx.ruleId).toBe("PAYMENT_FX_DIFFERENCE");
    expect(fx.message).toContain("the exchange loss of 83.07 EUR stays open on K00001's account");
  });
});
