export interface InvoiceReference {
  /** Text as it appeared in the bank reference, e.g. "RE2026-00277". */
  raw: string;
  /** Canonical invoice number, e.g. "RE-2026-00277". */
  invoiceNo: string;
}

// Outgoing invoices: "RE-2026-00041", also written "RE2026-00041" by some payers.
const OUTGOING = /\bRE-?(\d{4})-(\d{5})\b/g;
// Incoming (supplier) invoices: "ER-L00124-01377".
const INCOMING = /\bER-(L\d{5})-(\d{5})\b/g;

/**
 * Extracts every invoice number from a free-text bank reference, in order of appearance,
 * without duplicates. "RE-2026-00533 + RE-2026-00791" yields two references.
 * Returns [] for references without an invoice number ("Kontoführung", "Rechnung").
 */
export function extractInvoiceReferences(reference: string): InvoiceReference[] {
  const found: { index: number; ref: InvoiceReference }[] = [];
  for (const m of reference.matchAll(OUTGOING)) {
    found.push({ index: m.index, ref: { raw: m[0], invoiceNo: `RE-${m[1]}-${m[2]}` } });
  }
  for (const m of reference.matchAll(INCOMING)) {
    found.push({ index: m.index, ref: { raw: m[0], invoiceNo: `ER-${m[1]}-${m[2]}` } });
  }
  found.sort((a, b) => a.index - b.index);
  const seen = new Set<string>();
  return found.map((f) => f.ref).filter((r) => !seen.has(r.invoiceNo) && seen.add(r.invoiceNo));
}
