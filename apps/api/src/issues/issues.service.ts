import { Injectable } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client.js";

export interface RecordIssueInput {
  runId: bigint;
  /** Deterministic key: the same finding on a re-run updates the existing issue instead of adding one. */
  fingerprint: string;
  ruleId: string;
  severity: "info" | "warning" | "error";
  entityType: string;
  entityKey: string;
  message: string;
  details: Prisma.InputJsonValue;
  /** The source rows behind the finding. */
  sourceRowIds: bigint[];
}

/**
 * Records findings as issues. Always called inside the caller's transaction, so issues commit or
 * roll back together with the data they describe.
 */
@Injectable()
export class IssuesService {
  async record(tx: Prisma.TransactionClient, input: RecordIssueInput): Promise<bigint> {
    const issue = await tx.issue.upsert({
      where: { fingerprint: input.fingerprint },
      create: {
        fingerprint: input.fingerprint,
        ruleId: input.ruleId,
        severity: input.severity,
        entityType: input.entityType,
        entityKey: input.entityKey,
        message: input.message,
        details: input.details,
        firstSeenRunId: input.runId,
        lastSeenRunId: input.runId,
      },
      update: { lastSeenRunId: input.runId },
    });
    if (input.sourceRowIds.length > 0) {
      await tx.issueSourceRow.createMany({
        data: input.sourceRowIds.map((sourceRowId) => ({ issueId: issue.id, sourceRowId })),
        skipDuplicates: true,
      });
    }
    return issue.id;
  }
}
