import { resolveInvoices } from "./invoice-rules.js";
import { resolvePartners } from "./partner-rules.js";
import { resolveAccounts, resolveBankTransactions, resolveFxRates } from "./reference-rules.js";
import type { ActiveDecisions } from "../decisions/decisions.service.js";
import type { Finding, ResolvedData, StagedData } from "./types.js";

const NO_DECISIONS: ActiveDecisions = { paymentAssignments: new Map(), versionChoices: new Map() };

/**
 * The whole validation step as one pure function: staging in, resolved view + findings out.
 * Deterministic: the same staging data always gives the same result, in the same order.
 */
export function validateAndResolve(
  data: StagedData,
  decisions: ActiveDecisions = NO_DECISIONS,
): { resolved: ResolvedData; findings: Finding[] } {
  const accounts = resolveAccounts(data.accounts);
  const fx = resolveFxRates(data.fxRates);
  const currenciesWithRates = new Set(fx.byCurrency.keys());
  const partners = resolvePartners(data.partners);
  const invoices = resolveInvoices(data.invoices, partners.partners, currenciesWithRates, decisions.versionChoices);
  const bank = resolveBankTransactions(data.bankTransactions, data.bankStatements, currenciesWithRates);

  // One entry per excluded item, naming the first error rule that excluded it.
  const excludedByKey = new Map<string, ResolvedData["excluded"][number]>();
  const findings = [...accounts.findings, ...fx.findings, ...partners.findings, ...invoices.findings, ...bank.findings];
  for (const f of findings) {
    if (f.severity !== "error") continue;
    const isExcluded =
      (f.entityType === "invoice" && invoices.excluded.has(f.entityKey)) ||
      (f.entityType === "bank_transaction" && bank.excluded.has(f.entityKey)) ||
      (f.entityType === "fx_rate" && fx.excluded.has(f.entityKey)) ||
      (f.entityType === "account" && accounts.excluded.has(f.entityKey));
    const key = `${f.entityType}:${f.entityKey}`;
    if (isExcluded && !excludedByKey.has(key)) {
      excludedByKey.set(key, { entityType: f.entityType, entityKey: f.entityKey, ruleId: f.ruleId });
    }
  }
  const excluded = [...excludedByKey.values()];

  return {
    resolved: {
      partners: partners.partners,
      invoices: invoices.invoices,
      bankTransactions: bank.resolved,
      fxRates: fx.byCurrency,
      accounts: accounts.resolved,
      excluded,
      decisions,
      decidedVersions: invoices.decidedVersions,
    },
    findings,
  };
}
