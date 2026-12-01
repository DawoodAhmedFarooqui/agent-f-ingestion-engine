import { Inject, Injectable } from "@nestjs/common";
import { AccountingService } from "../accounting/accounting.service.js";
import type { Prisma } from "../generated/prisma/client.js";
import { IssuesService } from "../issues/issues.service.js";
import { decodeExportFile } from "../parse/primitives.js";
import {
  type ParsedFile,
  parseBankTransactions,
  parseChartOfAccounts,
  parseFxRates,
  parseInvoices,
  parsePartners,
} from "../parse/records.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { ValidationService } from "../validation/validation.service.js";
import type { FileSummary, RunSummary } from "./run-summary.js";
import type { InputFile } from "./source-files.js";
import { accountRow, bankTransactionRow, fxRateRow, invoiceRow, partnerRow } from "./staging.js";

/** Serialises ingestion runs: a second run waits until the first one has committed or rolled back. */
const INGEST_LOCK_KEY = 4_242_002;
/** Prisma's default interactive-transaction timeout (5 s) is too short for a full export. */
const TX_TIMEOUT_MS = 120_000;

export const PARSE_ROW_INVALID = "PARSE_ROW_INVALID";

/** The run failed; its transaction was rolled back and the run is recorded as failed. */
export class IngestionFailedError extends Error {
  constructor(
    readonly runId: number,
    message: string,
  ) {
    super(message);
  }
}

type Tx = Prisma.TransactionClient;

@Injectable()
export class IngestionService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(IssuesService) private readonly issues: IssuesService,
    @Inject(ValidationService) private readonly validation: ValidationService,
    @Inject(AccountingService) private readonly accounting: AccountingService,
  ) {}

  /**
   * Loads the given files as one import run. All-or-nothing: either every file of the run is
   * stored (new content loaded, known content skipped) and the run is marked succeeded, or nothing
   * from the run remains and the run is marked failed with the reason.
   * Validation runs over all staging data (not only this run's files) at the end of every run,
   * inside the same transaction, so the issue list always reflects everything loaded so far.
   * Booking follows validation in the same transaction: the journal always matches the resolved view.
   */
  async ingest(files: readonly InputFile[], command: string): Promise<RunSummary> {
    // Committed on its own, before any loading, so even a crash leaves a visible trace of the run.
    const run = await this.prisma.importRun.create({ data: { command } });
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${INGEST_LOCK_KEY}::bigint)`;
          const summaries: FileSummary[] = [];
          for (const file of files) summaries.push(await this.loadFile(tx, run.id, file));
          const { summary: validation, resolved } = await this.validation.validate(tx, run.id);
          const booking = await this.accounting.bookInvoices(tx, run.id, resolved);
          const payments = await this.accounting.bookPayments(tx, run.id, resolved);
          const summary: RunSummary = { runId: Number(run.id), files: summaries, validation, booking, payments };
          await tx.importRun.update({
            where: { id: run.id },
            data: { status: "succeeded", finishedAt: new Date(), summary: summary as unknown as Prisma.InputJsonValue },
          });
          return summary;
        },
        { timeout: TX_TIMEOUT_MS, maxWait: TX_TIMEOUT_MS },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.prisma.importRun.update({
        where: { id: run.id },
        data: { status: "failed", finishedAt: new Date(), error: message },
      });
      throw new IngestionFailedError(Number(run.id), message);
    }
  }

  private async loadFile(tx: Tx, runId: bigint, file: InputFile): Promise<FileSummary> {
    const base = { fileName: file.fileName, kind: file.kind, sha256: file.sha256 };

    // Identity is the content hash: the same bytes are never loaded twice, whatever the file name.
    const known = await tx.sourceFile.findUnique({ where: { sha256: file.sha256 } });
    if (known) {
      return {
        ...base, status: "skipped", sourceFileId: Number(known.id), firstLoadedInRun: Number(known.firstImportRunId),
        rows: 0, staged: 0, rowErrors: 0,
      };
    }

    const { text, encoding } = decodeExportFile(file.bytes);
    const sourceFile = await tx.sourceFile.create({
      data: {
        sha256: file.sha256, fileName: file.fileName, fileKind: file.kind, byteSize: BigInt(file.bytes.length),
        encoding, firstImportRunId: runId,
      },
    });
    const ctx = { tx, runId, file, sourceFileId: sourceFile.id };
    const counts = await this.stageByKind(ctx, text);
    return { ...base, status: "loaded", sourceFileId: Number(sourceFile.id), encoding, ...counts };
  }

  private async stageByKind(ctx: LoadContext, text: string): Promise<Counts> {
    const { tx, file } = ctx;
    switch (file.kind) {
      case "partners":
        return this.stageRows(ctx, parseFileOrThrow(file, () => parsePartners(text)), (rows) =>
          tx.stgPartner.createMany({ data: rows.map((r) => partnerRow(r.value, r.sourceRowId)) }),
        );
      case "invoices":
        return this.stageRows(ctx, parseFileOrThrow(file, () => parseInvoices(text, file.fileName)), (rows) =>
          tx.stgInvoice.createMany({ data: rows.map((r) => invoiceRow(r.value, r.sourceRowId)) }),
        );
      case "fx_rates":
        return this.stageRows(ctx, parseFileOrThrow(file, () => parseFxRates(text)), (rows) =>
          tx.stgFxRate.createMany({ data: rows.map((r) => fxRateRow(r.value, r.sourceRowId)) }),
        );
      case "chart_of_accounts":
        return this.stageRows(ctx, parseFileOrThrow(file, () => parseChartOfAccounts(text)), (rows) =>
          tx.stgAccount.createMany({ data: rows.map((r) => accountRow(r.value, r.sourceRowId)) }),
        );
      case "bank_transactions": {
        const parsed = parseFileOrThrow(file, () => parseBankTransactions(text));
        await tx.stgBankStatement.create({
          data: { sourceFileId: ctx.sourceFileId, accountIban: parsed.statement.accountIban, currency: parsed.statement.currency },
        });
        return this.stageRows(ctx, parsed, (rows) =>
          tx.stgBankTransaction.createMany({ data: rows.map((r) => bankTransactionRow(r.value, r.sourceRowId)) }),
        );
      }
    }
  }

  /**
   * Stores every physical row as a source row (header included), then the parsed rows as staging
   * rows linked to their source row, and turns every unparseable row into an issue.
   */
  private async stageRows<T>(
    ctx: LoadContext,
    parsed: ParsedFile<T>,
    insertStaging: (rows: { value: T; sourceRowId: bigint }[]) => Promise<unknown>,
  ): Promise<Counts> {
    const { tx, runId, file, sourceFileId } = ctx;
    const physical = [...(parsed.header ? [parsed.header] : []), ...parsed.rows];
    const created = await tx.sourceRow.createManyAndReturn({
      data: physical.map((r) => ({ sourceFileId, rowNumber: r.rowNumber, rawText: r.raw })),
      select: { id: true, rowNumber: true },
    });
    const sourceRowId = new Map(created.map((c) => [c.rowNumber, c.id]));
    const idOf = (rowNumber: number): bigint => {
      const id = sourceRowId.get(rowNumber);
      if (id === undefined) throw new Error(`${file.fileName}: source row ${rowNumber} was not stored`);
      return id;
    };

    const good: { value: T; sourceRowId: bigint }[] = [];
    let rowErrors = 0;
    for (const row of parsed.rows) {
      if (row.result.ok) {
        good.push({ value: row.result.value, sourceRowId: idOf(row.rowNumber) });
        continue;
      }
      rowErrors++;
      await this.issues.record(tx, {
        runId,
        fingerprint: `${PARSE_ROW_INVALID}:${file.sha256}:${row.rowNumber}`,
        ruleId: PARSE_ROW_INVALID,
        severity: "error",
        entityType: "source_row",
        entityKey: `${file.fileName}#${row.rowNumber}`,
        message: `${file.fileName}, row ${row.rowNumber} could not be read: ${row.result.errors.join("; ")}`,
        details: { fileName: file.fileName, sha256: file.sha256, rowNumber: row.rowNumber, errors: row.result.errors },
        sourceRowIds: [idOf(row.rowNumber)],
      });
    }
    if (good.length > 0) await insertStaging(good);
    return { rows: parsed.rows.length, staged: good.length, rowErrors };
  }
}

interface LoadContext {
  tx: Tx;
  runId: bigint;
  file: InputFile;
  sourceFileId: bigint;
}

interface Counts {
  rows: number;
  staged: number;
  rowErrors: number;
}

/** File-level problems (wrong header, invalid JSON) abort the run; the message names the file. */
function parseFileOrThrow<P>(file: InputFile, parse: () => P): P {
  try {
    return parse();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(message.startsWith(file.fileName) ? message : `${file.fileName}: ${message}`);
  }
}
