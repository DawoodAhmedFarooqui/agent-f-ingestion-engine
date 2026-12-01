/**
 * The approved accounting rules (docs/accounting-rules.md, approved in D-029) as data and pure
 * functions. Every account number here appears in the customer's chart of accounts; booking also
 * checks that at runtime against the loaded chart.
 */

export const ACCOUNTS = {
  receivables: "1200",
  inputVat19: "1406",
  payables: "3300",
  outputVat19: "3806",
  outputVat7: "3801",
  revenue19: "4400",
  revenue7: "4300",
  revenueEuTaxFree: "4125",
  revenueNonEuTaxFree: "4120",
} as const;

/** O-1: expense account by supplier-invoice description. Reviewed once; unknown descriptions are not booked. */
export const EXPENSE_ACCOUNT_BY_DESCRIPTION: Readonly<Record<string, string>> = {
  "Rohmaterial Stahlprofile": "5400",
  "Schrauben und Kleinteile": "5400",
  "Miete Lagerhalle": "6310",
  "Nebenkosten Büro": "6320",
  "Bürobedarf Papier Toner": "6815",
  "Druckerpatronen und Ordner": "6815",
  "Telefon und Internet": "6805",
  "Kfz-Versicherung Transporter": "6520",
  "Diesel Tankkarte": "6530",
  "Messestand Hannover": "6600",
  "Bewirtung Kundentermin": "6640",
  "Rechtsberatung Vertrag": "6825",
  "Beratung Digitalisierung": "6825",
  "Steuerberatung Jahresabschluss": "6827",
  "Wartung und Lizenz Paket": "6837",
  "AWS Cloud Services Rechnung": "6837",
  "Hetzner Server Miete": "6835",
  "Schulung + Reise": "6300",
};

/** EU member states other than Germany (for O-1 tax-free intra-community supplies). */
export const EU_COUNTRIES_EXCEPT_DE: ReadonlySet<string> = new Set([
  "AT", "BE", "BG", "CY", "CZ", "DK", "EE", "ES", "FI", "FR", "GR", "HR", "HU", "IE", "IT", "LT", "LU", "LV", "MT",
  "NL", "PL", "PT", "RO", "SE", "SI", "SK",
]);

export type RuleOutcome<T> = { ok: true; value: T } | { ok: false; ruleId: string; message: string };

export interface RevenueRule {
  revenueAccount: string;
  /** null for tax-free sales */
  vatAccount: string | null;
  note: string;
}

/**
 * O-1 revenue account and O-3 missing country. The revenue account follows from the customer's
 * country and the VAT rate exactly as invoiced; nothing is re-classified.
 */
export function revenueRule(country: string | null, vatRatePercent: number): RuleOutcome<RevenueRule> {
  const domestic = (how: string): RuleOutcome<RevenueRule> => {
    if (vatRatePercent === 19) return { ok: true, value: { revenueAccount: ACCOUNTS.revenue19, vatAccount: ACCOUNTS.outputVat19, note: `O-1 revenue DE 19 %${how}` } };
    if (vatRatePercent === 7) return { ok: true, value: { revenueAccount: ACCOUNTS.revenue7, vatAccount: ACCOUNTS.outputVat7, note: `O-1 revenue DE 7 %${how}` } };
    return { ok: false, ruleId: "BOOKING_NO_REVENUE_RULE", message: `domestic sale at ${vatRatePercent} % VAT has no approved revenue rule` };
  };
  if (country === "DE") return domestic("");
  if (country === null) {
    // O-3: a customer without country that is charged German VAT is treated as German.
    return vatRatePercent > 0
      ? domestic(" (O-3: no country, German VAT charged)")
      : { ok: false, ruleId: "BOOKING_NO_REVENUE_RULE", message: "customer has no country and no VAT was charged; the tax treatment cannot be determined" };
  }
  const euOrNot = EU_COUNTRIES_EXCEPT_DE.has(country);
  if (vatRatePercent !== 0) {
    return { ok: false, ruleId: "BOOKING_NO_REVENUE_RULE", message: `sale to ${country} with ${vatRatePercent} % VAT has no approved revenue rule` };
  }
  return euOrNot
    ? { ok: true, value: { revenueAccount: ACCOUNTS.revenueEuTaxFree, vatAccount: null, note: `O-1 tax-free EU supply (${country})` } }
    : { ok: true, value: { revenueAccount: ACCOUNTS.revenueNonEuTaxFree, vatAccount: null, note: `O-1 tax-free non-EU sale (${country})` } };
}

/** O-1 expense account and O-2 input VAT (19 % only, the only rate in the export). */
export function expenseRule(description: string, vatRatePercent: number): RuleOutcome<{ expenseAccount: string; vatAccount: string }> {
  const expenseAccount = EXPENSE_ACCOUNT_BY_DESCRIPTION[description];
  if (!expenseAccount) {
    return { ok: false, ruleId: "BOOKING_NO_EXPENSE_ACCOUNT", message: `description "${description}" is not in the approved expense mapping (O-1)` };
  }
  if (vatRatePercent !== 19) {
    return { ok: false, ruleId: "BOOKING_NO_INPUT_VAT_RULE", message: `supplier invoice at ${vatRatePercent} % VAT has no approved input-VAT rule (O-2 covers 19 %)` };
  }
  return { ok: true, value: { expenseAccount, vatAccount: ACCOUNTS.inputVat19 } };
}

/**
 * O-7: corrections that arrive with a later export are posted on that export's date, taken from
 * the file name (e.g. invoices_delta_2026-10-31.csv). Without a date in the name there is no approved
 * posting date, so the correction is not booked.
 */
export function exportDateFromFileName(fileName: string): Date | null {
  const m = /(\d{4})-(\d{2})-(\d{2})/.exec(fileName);
  if (!m) return null;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00.000Z`);
  return d.toISOString().slice(0, 10) === `${m[1]}-${m[2]}-${m[3]}` ? d : null;
}
