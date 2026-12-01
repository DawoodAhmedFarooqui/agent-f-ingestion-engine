import type { StgInvoice, StgPartner } from "../generated/prisma/client.js";
import { type Finding, rowKey, type Staged, where } from "./types.js";
import { groupVersions, sameFileRepeats, type Version } from "./versions.js";

const invoiceContent = (i: StgInvoice) => [
  i.partnerNo, i.invoiceDate, i.dueDate, i.currency, i.netCents, i.vatRatePercent, i.vatCents, i.grossCents, i.kind,
  i.description, i.status,
];

const KNOWN_VAT_RATES = [0, 7, 19];
const eur = (cents: bigint) => (Number(cents) / 100).toFixed(2);

/** VAT for a net amount, rounded half away from zero to the cent, in integers only. */
export function expectedVatCents(netCents: bigint, ratePercent: number): bigint {
  const abs = netCents < 0n ? -netCents : netCents;
  const rounded = (abs * BigInt(ratePercent) * 2n + 100n) / 200n; // = round(abs * rate / 100)
  return netCents < 0n ? -rounded : rounded;
}

/**
 * Picks the version of each invoice number that counts.
 *
 * - Identical rows are one invoice (repeats in the same file are reported as info).
 * - Different versions: the single version marked "corrected" wins, wherever it appears.
 *   Assumption checked against the bank data: for every invoice corrected in the first export, the
 *   payment matches the corrected amount (see decision log D-025).
 * - Different versions without exactly one "corrected" version: conflict, excluded until decided.
 */
export function resolveInvoices(
  rows: readonly Staged<StgInvoice>[],
  partners: Map<string, Staged<StgPartner>>,
  currenciesWithRates: ReadonlySet<string>,
  versionChoices: ReadonlyMap<string, { sourceRowId: bigint; decisionId: bigint }> = new Map(),
): { invoices: Map<string, Staged<StgInvoice>>; findings: Finding[]; excluded: Set<string>; decidedVersions: Map<string, bigint> } {
  const findings: Finding[] = [];
  const invoices = new Map<string, Staged<StgInvoice>>();
  const excluded = new Set<string>();
  const decidedVersions = new Map<string, bigint>();

  for (const group of groupVersions(rows, (i) => i.invoiceNo, invoiceContent)) {
    const no = group.key;
    for (const v of group.versions) {
      const repeats = sameFileRepeats(v);
      if (repeats.length) {
        findings.push({
          ruleId: "INVOICE_DUPLICATE_ROW", severity: "info", entityType: "invoice", entityKey: no,
          message: `${no} appears ${repeats.length + 1} times with identical content in ${v.first.ref.fileName}; counted once.`,
          details: { rows: v.rows.map((r) => where(r.ref)) }, refs: v.rows.map((r) => r.ref), fingerprintParts: [rowKey(v.first.ref)],
        });
      }
    }
    if (group.versions.length === 1) {
      invoices.set(no, group.versions[0].first);
      continue;
    }
    const corrected = group.versions.filter((v) => v.first.value.status === "corrected");
    if (corrected.length === 1) {
      const chosen = corrected[0];
      const replaced = group.versions.filter((v) => v !== chosen);
      invoices.set(no, chosen.first);
      findings.push(correctionFinding(no, chosen, replaced));
    } else {
      // S8: the finance lead may choose the valid version; the conflict stays reported (it is a fact
      // about the data) but the invoice is no longer excluded.
      const choice = versionChoices.get(no);
      const chosenRow = choice && group.versions.flatMap((v) => v.rows).find((r) => r.ref.sourceRowId === choice.sourceRowId);
      if (chosenRow) {
        invoices.set(no, chosenRow);
        decidedVersions.set(no, choice.decisionId);
      } else {
        excluded.add(no);
      }
      findings.push({
        ruleId: "INVOICE_VERSION_CONFLICT", severity: "error", entityType: "invoice", entityKey: no,
        message: `${no} has ${group.versions.length} different versions and ${corrected.length === 0 ? "none" : corrected.length} marked "corrected"; ` +
          `it is not booked until the finance lead chooses the valid version.`,
        details: { versions: group.versions.map((v) => ({ row: where(v.first.ref), grossEur: eur(v.first.value.grossCents), status: v.first.value.status })) },
        refs: group.versions.map((v) => v.first.ref), fingerprintParts: group.versions.map((v) => rowKey(v.first.ref)),
      });
    }
  }

  for (const [no, inv] of invoices) {
    const errors = checkInvoice(no, inv, partners, currenciesWithRates);
    findings.push(...errors);
    if (errors.some((f) => f.severity === "error")) excluded.add(no);
  }
  for (const no of excluded) invoices.delete(no);
  return { invoices, findings, excluded, decidedVersions };
}

function correctionFinding(no: string, chosen: Version<StgInvoice>, replaced: Version<StgInvoice>[]): Finding {
  const c = chosen.first.value;
  return {
    ruleId: "INVOICE_CORRECTED", severity: "warning", entityType: "invoice", entityKey: no,
    message: `${no}: the corrected version (${where(chosen.first.ref)}, gross ${eur(c.grossCents)} ${c.currency}) replaces ` +
      replaced.map((v) => `${where(v.first.ref)} (gross ${eur(v.first.value.grossCents)})`).join(", ") + ".",
    details: {
      used: { row: where(chosen.first.ref), grossCents: c.grossCents.toString() },
      replaced: replaced.map((v) => ({ row: where(v.first.ref), grossCents: v.first.value.grossCents.toString(), status: v.first.value.status })),
    },
    refs: [chosen.first.ref, ...replaced.map((v) => v.first.ref)],
    fingerprintParts: [rowKey(chosen.first.ref)],
  };
}

function checkInvoice(
  no: string,
  { value: i, ref }: Staged<StgInvoice>,
  partners: Map<string, Staged<StgPartner>>,
  currenciesWithRates: ReadonlySet<string>,
): Finding[] {
  const out: Finding[] = [];
  const add = (ruleId: string, severity: Finding["severity"], message: string, details: Record<string, unknown> = {}) =>
    out.push({ ruleId, severity, entityType: "invoice", entityKey: no, message: `${no}: ${message}`, details, refs: [ref], fingerprintParts: [rowKey(ref)] });

  const partner = partners.get(i.partnerNo);
  const expectedType = no.startsWith("RE-") ? "customer" : "supplier";
  if (!partner) add("INVOICE_UNKNOWN_PARTNER", "error", `partner ${i.partnerNo} is not in the partner list.`);
  else if (partner.value.type !== expectedType) {
    add("INVOICE_PARTNER_ROLE_MISMATCH", "error", `${no.startsWith("RE-") ? "outgoing" : "incoming"} invoice for ${i.partnerNo}, which is a ${partner.value.type}.`);
  }

  const isCredit = i.kind === "credit_note";
  const signs = [i.netCents, i.vatCents, i.grossCents].filter((c) => c !== 0n);
  if (signs.some((c) => (isCredit ? c > 0n : c < 0n))) {
    add("INVOICE_SIGN_MISMATCH", "error", `${isCredit ? "credit note with positive" : "invoice with negative"} amounts.`);
  }
  if (i.currency !== "EUR" && !currenciesWithRates.has(i.currency)) {
    add("INVOICE_UNSUPPORTED_CURRENCY", "error", `currency ${i.currency} has no exchange rates in the export.`);
  }
  if (!KNOWN_VAT_RATES.includes(i.vatRatePercent)) {
    add("INVOICE_VAT_RATE_UNKNOWN", "warning", `VAT rate ${i.vatRatePercent} % is not one of ${KNOWN_VAT_RATES.join(", ")} %.`);
  }
  const vat = expectedVatCents(i.netCents, i.vatRatePercent);
  if (vat !== i.vatCents) {
    add("INVOICE_VAT_MISMATCH", "warning", `VAT ${eur(i.vatCents)} differs from ${i.vatRatePercent} % of net ${eur(i.netCents)} = ${eur(vat)}.`,
      { vatCents: i.vatCents.toString(), expectedVatCents: vat.toString() });
  }
  const diff = i.netCents + i.vatCents - i.grossCents;
  if (diff !== 0n) {
    add("INVOICE_TOTAL_MISMATCH", "warning", `net ${eur(i.netCents)} + VAT ${eur(i.vatCents)} = ${eur(i.netCents + i.vatCents)}, but gross is ${eur(i.grossCents)} (difference ${eur(diff)}).`,
      { netCents: i.netCents.toString(), vatCents: i.vatCents.toString(), grossCents: i.grossCents.toString(), differenceCents: diff.toString() });
  }
  if (i.dueDate < i.invoiceDate) add("INVOICE_DUE_BEFORE_INVOICE_DATE", "warning", "due date is before the invoice date.");
  return out;
}
