import { Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client.js";
import { loadActiveDecisions } from "../decisions/decisions.service.js";
import { IssuesService } from "../issues/issues.service.js";
import { validateAndResolve } from "./resolve.js";
import { fingerprintOf, type Finding, type ResolvedData, type RowRef, type Staged, type StagedData } from "./types.js";

export interface ValidationSummary {
  partners: number;
  invoices: number;
  bankTransactions: number;
  excluded: number;
  /** Findings per rule, sorted by severity then rule. */
  rules: { ruleId: string; severity: Finding["severity"]; count: number }[];
}

type Db = Prisma.TransactionClient;

const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 } as const;

/** Joins every staging row to its source row and file, so findings can cite file + row. */
const withOrigin = { sourceRow: { select: { rowNumber: true, sourceFile: { select: { id: true, fileName: true, sha256: true } } } } } as const;
const loadOrder = [{ sourceRow: { sourceFileId: "asc" } }, { sourceRow: { rowNumber: "asc" } }] as const;

function staged<T extends { sourceRowId: bigint; sourceRow: { rowNumber: number; sourceFile: { id: bigint; fileName: string; sha256: string } } }>(
  rows: T[],
): Staged<Omit<T, "sourceRow">>[] {
  return rows.map(({ sourceRow, ...value }) => {
    const ref: RowRef = {
      sourceRowId: value.sourceRowId, sourceFileId: sourceRow.sourceFile.id, fileName: sourceRow.sourceFile.fileName,
      sha256: sourceRow.sourceFile.sha256, rowNumber: sourceRow.rowNumber,
    };
    return { ref, value };
  });
}

@Injectable()
export class ValidationService {
  constructor(@Inject(IssuesService) private readonly issues: IssuesService) {}

  /** Reads all staging data (in load order) from the database. */
  async loadStaged(db: Db): Promise<StagedData> {
    const args = { include: withOrigin, orderBy: [...loadOrder] };
    const [partners, invoices, bankTransactions, fxRates, accounts, statements] = await Promise.all([
      db.stgPartner.findMany(args), db.stgInvoice.findMany(args), db.stgBankTransaction.findMany(args),
      db.stgFxRate.findMany(args), db.stgAccount.findMany(args),
      db.stgBankStatement.findMany({ include: { sourceFile: { select: { fileName: true, sha256: true } } }, orderBy: { sourceFileId: "asc" } }),
    ]);
    return {
      partners: staged(partners), invoices: staged(invoices), bankTransactions: staged(bankTransactions),
      fxRates: staged(fxRates), accounts: staged(accounts),
      bankStatements: statements.map((s) => ({
        sourceFileId: s.sourceFileId, fileName: s.sourceFile.fileName, sha256: s.sourceFile.sha256,
        accountIban: s.accountIban, currency: s.currency,
      })),
    };
  }

  /** The resolved view later stages must use (no side effects). */
  async resolve(db: Db): Promise<ResolvedData> {
    return validateAndResolve(await this.loadStaged(db), await loadActiveDecisions(db)).resolved;
  }

  /**
   * Runs every rule over all staging data and records the findings as issues of this run.
   * Returns the resolved view too, so booking uses exactly what validation decided.
   */
  async validate(db: Db, runId: bigint): Promise<{ summary: ValidationSummary; resolved: ResolvedData }> {
    const { resolved, findings } = validateAndResolve(await this.loadStaged(db), await loadActiveDecisions(db));
    for (const f of findings) {
      await this.issues.record(db, {
        runId,
        fingerprint: fingerprintOf(f),
        ruleId: f.ruleId,
        severity: f.severity,
        entityType: f.entityType,
        entityKey: f.entityKey,
        message: f.message,
        details: f.details as Prisma.InputJsonValue,
        sourceRowIds: f.refs.map((r) => r.sourceRowId),
      });
    }
    const counts = new Map<string, ValidationSummary["rules"][number]>();
    for (const f of findings) {
      const c = counts.get(f.ruleId) ?? { ruleId: f.ruleId, severity: f.severity, count: 0 };
      c.count++;
      counts.set(f.ruleId, c);
    }
    const summary: ValidationSummary = {
      partners: resolved.partners.size,
      invoices: resolved.invoices.size,
      bankTransactions: resolved.bankTransactions.size,
      excluded: resolved.excluded.length,
      rules: [...counts.values()].sort(
        (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.ruleId.localeCompare(b.ruleId),
      ),
    };
    return { summary, resolved };
  }
}
