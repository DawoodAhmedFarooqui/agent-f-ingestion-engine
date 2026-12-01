import type { ActiveDecisions } from "../decisions/decisions.service.js";
import type {
  StgAccount,
  StgBankTransaction,
  StgFxRate,
  StgInvoice,
  StgPartner,
} from "../generated/prisma/client.js";

/** Where a staged row came from. Fingerprints use file hash + row number, never database ids. */
export interface RowRef {
  sourceRowId: bigint;
  sourceFileId: bigint;
  fileName: string;
  sha256: string;
  rowNumber: number;
}

export interface Staged<T> {
  ref: RowRef;
  value: T;
}

/** Everything in staging, in load order (source file, then row number). */
export interface StagedData {
  partners: Staged<StgPartner>[];
  invoices: Staged<StgInvoice>[];
  bankTransactions: Staged<StgBankTransaction>[];
  /** Statement currency per bank file. */
  bankStatements: { sourceFileId: bigint; fileName: string; sha256: string; accountIban: string; currency: string }[];
  fxRates: Staged<StgFxRate>[];
  accounts: Staged<StgAccount>[];
}

/**
 * error   - the item is excluded from booking until it is decided
 * warning - the item is used, but needs review or a decision by the finance lead
 * info    - handled automatically by a documented rule; listed for transparency
 */
export type Severity = "error" | "warning" | "info";

export interface Finding {
  ruleId: string;
  severity: Severity;
  entityType: "partner" | "invoice" | "bank_transaction" | "bank_statement" | "fx_rate" | "account";
  entityKey: string;
  message: string;
  details: Record<string, unknown>;
  refs: RowRef[];
  /** Extra facts that make this finding distinct (e.g. the chosen version), joined into the fingerprint. */
  fingerprintParts: string[];
}

export function fingerprintOf(f: Finding): string {
  return [f.ruleId, f.entityType, f.entityKey, ...f.fingerprintParts].join(":");
}

/** "invoices.csv line 17" style label, used in messages. */
export function where(ref: RowRef): string {
  return `${ref.fileName} row ${ref.rowNumber}`;
}

/** Stable short reference to a source row across rebuilds: first 16 hex chars of the file hash + row. */
export function rowKey(ref: RowRef): string {
  return `${ref.sha256.slice(0, 16)}#${ref.rowNumber}`;
}

/** The version of each record that later stages (booking, matching) must use. */
export interface ResolvedData {
  partners: Map<string, Staged<StgPartner>>;
  invoices: Map<string, Staged<StgInvoice>>;
  bankTransactions: Map<string, Staged<StgBankTransaction>>;
  /** currency -> rates sorted by date. EUR has none (rate 1). */
  fxRates: Map<string, Staged<StgFxRate>[]>;
  accounts: Map<string, Staged<StgAccount>>;
  /** Items left out of the resolved view, with the rule that excluded them. */
  excluded: { entityType: Finding["entityType"]; entityKey: string; ruleId: string }[];
  /** Active finance-lead decisions applied to this view (S8). */
  decisions: ActiveDecisions;
  /** Invoices whose version was chosen by a decision: invoice number -> decision id. */
  decidedVersions: Map<string, bigint>;
}
