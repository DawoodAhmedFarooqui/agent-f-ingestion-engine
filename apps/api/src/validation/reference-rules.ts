/** Rules for bank transactions, FX rates and the chart of accounts. */
import type { StgAccount, StgBankTransaction, StgFxRate } from "../generated/prisma/client.js";
import { type Finding, rowKey, type Staged, type StagedData, where } from "./types.js";
import { groupVersions, sameFileRepeats, type VersionGroup } from "./versions.js";

/** Shared handling: identical repeats in one file are info; different versions are an error and excluded. */
function resolveSimple<T>(
  groups: VersionGroup<T>[],
  entityType: Finding["entityType"],
  label: string,
): { resolved: Map<string, Staged<T>>; findings: Finding[]; excluded: Set<string> } {
  const resolved = new Map<string, Staged<T>>();
  const findings: Finding[] = [];
  const excluded = new Set<string>();
  const prefix = entityType.toUpperCase();
  for (const g of groups) {
    for (const v of g.versions) {
      if (sameFileRepeats(v).length) {
        findings.push({
          ruleId: `${prefix}_DUPLICATE_ROW`, severity: "info", entityType, entityKey: g.key,
          message: `${label} ${g.key} appears ${v.rows.length} times with identical content; counted once.`,
          details: { rows: v.rows.map((r) => where(r.ref)) }, refs: v.rows.map((r) => r.ref), fingerprintParts: [rowKey(v.first.ref)],
        });
      }
    }
    if (g.versions.length === 1) {
      resolved.set(g.key, g.versions[0].first);
    } else {
      excluded.add(g.key);
      findings.push({
        ruleId: `${prefix}_CONFLICT`, severity: "error", entityType, entityKey: g.key,
        message: `${label} ${g.key} appears with ${g.versions.length} different contents (${g.versions.map((v) => where(v.first.ref)).join(", ")}); it is not used until decided.`,
        details: { rows: g.versions.map((v) => where(v.first.ref)) }, refs: g.versions.map((v) => v.first.ref),
        fingerprintParts: g.versions.map((v) => rowKey(v.first.ref)),
      });
    }
  }
  return { resolved, findings, excluded };
}

export function resolveAccounts(rows: readonly Staged<StgAccount>[]) {
  return resolveSimple(groupVersions(rows, (a) => a.account, (a) => [a.name, a.type]), "account", "Account");
}

export function resolveFxRates(rows: readonly Staged<StgFxRate>[]) {
  const r = resolveSimple(
    groupVersions(rows, (f) => `${f.currency}@${f.date.toISOString().slice(0, 10)}`, (f) => [f.ratePerEurScaled]),
    "fx_rate",
    "Exchange rate",
  );
  const byCurrency = new Map<string, Staged<StgFxRate>[]>();
  for (const rate of r.resolved.values()) {
    byCurrency.set(rate.value.currency, [...(byCurrency.get(rate.value.currency) ?? []), rate]);
  }
  for (const list of byCurrency.values()) list.sort((a, b) => a.value.date.getTime() - b.value.date.getTime());
  return { ...r, byCurrency };
}

export function resolveBankTransactions(
  rows: readonly Staged<StgBankTransaction>[],
  statements: StagedData["bankStatements"],
  currenciesWithRates: ReadonlySet<string>,
) {
  const r = resolveSimple(
    groupVersions(rows, (t) => t.transactionId, (t) => [
      t.bookingDate, t.valueDate, t.amountCents, t.currency, t.counterpartyName, t.counterpartyIban, t.reference,
    ]),
    "bank_transaction",
    "Bank transaction",
  );

  for (const [id, { value: t }] of r.resolved) {
    if (t.currency !== "EUR" && !currenciesWithRates.has(t.currency)) {
      r.excluded.add(id);
      r.findings.push({
        ruleId: "BANK_TRANSACTION_UNSUPPORTED_CURRENCY", severity: "error", entityType: "bank_transaction", entityKey: id,
        message: `Bank transaction ${id} is in ${t.currency}, which has no exchange rates in the export.`,
        details: {}, refs: [r.resolved.get(id)!.ref], fingerprintParts: [],
      });
    }
  }
  for (const id of r.excluded) r.resolved.delete(id);

  // One finding per statement: transactions in a currency other than the account's currency.
  for (const s of statements) {
    const foreign = [...r.resolved.values()].filter((t) => t.ref.sourceFileId === s.sourceFileId && t.value.currency !== s.currency);
    if (foreign.length === 0) continue;
    const currencies = [...new Set(foreign.map((t) => t.value.currency))].sort();
    r.findings.push({
      ruleId: "BANK_FOREIGN_CURRENCY_ON_ACCOUNT", severity: "warning", entityType: "bank_statement", entityKey: s.fileName,
      message: `${foreign.length} transactions on the ${s.currency} account ${s.accountIban} are stated in ${currencies.join(", ")}. ` +
        `How they are converted and booked is an accounting rule to agree (S4b).`,
      details: { accountCurrency: s.currency, currencies, transactionIds: foreign.map((t) => t.value.transactionId) },
      refs: foreign.map((t) => t.ref), fingerprintParts: [s.sha256.slice(0, 16)],
    });
  }
  return r;
}
