/**
 * The finance lead's decisions on issues (S8). A decision is recorded against an issue; the next run
 * (`npm run decide` triggers one immediately) applies it, and the effect is visible in the books and the
 * reports. Withdrawing a decision reverses every journal entry it caused.
 *
 * Decision types:
 *   acknowledge        any issue: "seen, leave as it is" (no booking effect)
 *   assign_to_invoice  PAYMENT_UNIDENTIFIED: book the payment against this invoice  { invoiceNo }
 *   choose_version     INVOICE_VERSION_CONFLICT: book this version              { row: "file.csv#line" }
 */
import { Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";

export const DECISION_TYPES = ["acknowledge", "assign_to_invoice", "choose_version"] as const;
export type DecisionType = (typeof DECISION_TYPES)[number];

const SPECIFIC: Partial<Record<DecisionType, string>> = {
  assign_to_invoice: "PAYMENT_UNIDENTIFIED",
  choose_version: "INVOICE_VERSION_CONFLICT",
};

export class DecisionError extends Error {}

export interface ActiveDecisions {
  /** bank transaction id -> invoice it is assigned to */
  paymentAssignments: Map<string, { invoiceNo: string; decisionId: bigint }>;
  /** invoice number -> chosen source row */
  versionChoices: Map<string, { sourceRowId: bigint; decisionId: bigint }>;
}

type Db = Prisma.TransactionClient;

/** Active (not withdrawn) decisions that change what is booked. */
export async function loadActiveDecisions(db: Db): Promise<ActiveDecisions> {
  const decisions = await db.decision.findMany({
    where: { withdrawnAt: null, decisionType: { in: ["assign_to_invoice", "choose_version"] } },
    include: { issue: true },
  });
  const out: ActiveDecisions = { paymentAssignments: new Map(), versionChoices: new Map() };
  for (const d of decisions) {
    const payload = d.payload as Record<string, string>;
    if (d.decisionType === "assign_to_invoice") {
      out.paymentAssignments.set(d.issue.entityKey, { invoiceNo: payload.invoiceNo, decisionId: d.id });
    } else {
      out.versionChoices.set(d.issue.entityKey, { sourceRowId: BigInt(payload.sourceRowId), decisionId: d.id });
    }
  }
  return out;
}

@Injectable()
export class DecisionsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async record(input: { issueId: bigint; type: string; payload: Record<string, string>; reason: string; decidedBy: string }) {
    if (!(DECISION_TYPES as readonly string[]).includes(input.type)) {
      throw new DecisionError(`unknown decision type "${input.type}" (one of ${DECISION_TYPES.join(", ")})`);
    }
    const type = input.type as DecisionType;
    if (!input.reason.trim() || !input.decidedBy.trim()) throw new DecisionError("a decision needs --reason and --by");

    const issue = await this.prisma.issue.findUnique({
      where: { id: input.issueId },
      include: { sourceRows: { include: { sourceRow: { include: { sourceFile: true } } } } },
    });
    if (!issue) throw new DecisionError(`issue #${input.issueId} does not exist`);
    const specificRule = SPECIFIC[type];
    if (specificRule && issue.ruleId !== specificRule) {
      throw new DecisionError(`"${type}" applies to ${specificRule} issues; issue #${issue.id} is ${issue.ruleId}`);
    }

    let payload: Record<string, string> = {};
    if (type === "assign_to_invoice") {
      const invoiceNo = input.payload.invoiceNo;
      if (!invoiceNo) throw new DecisionError("assign_to_invoice needs --invoice <invoice number>");
      const booked = await this.prisma.journalEntry.findFirst({ where: { documentNo: invoiceNo, entryType: "invoice", reversedBy: null } });
      if (!booked) throw new DecisionError(`${invoiceNo} is not a booked invoice`);
      payload = { invoiceNo };
    } else if (type === "choose_version") {
      const row = input.payload.row;
      const match = issue.sourceRows.find((l) => `${l.sourceRow.sourceFile.fileName}#${l.sourceRow.rowNumber}` === row);
      if (!match) {
        const options = issue.sourceRows.map((l) => `${l.sourceRow.sourceFile.fileName}#${l.sourceRow.rowNumber}`).join(", ");
        throw new DecisionError(`choose_version needs --row with one of: ${options}`);
      }
      payload = { row, sourceRowId: match.sourceRowId.toString() };
    }

    try {
      return await this.prisma.decision.create({
        data: { issueId: issue.id, decisionType: type, payload, reason: input.reason, decidedBy: input.decidedBy },
      });
    } catch (err) {
      if (err instanceof Error && /Unique constraint/.test(err.message)) {
        throw new DecisionError(`issue #${issue.id} already has an active decision; withdraw it first`);
      }
      throw err;
    }
  }

  async withdraw(decisionId: bigint, withdrawnBy: string, reason: string) {
    if (!reason.trim() || !withdrawnBy.trim()) throw new DecisionError("withdrawing needs --reason and --by");
    const d = await this.prisma.decision.findUnique({ where: { id: decisionId } });
    if (!d) throw new DecisionError(`decision #${decisionId} does not exist`);
    if (d.withdrawnAt) throw new DecisionError(`decision #${decisionId} was already withdrawn`);
    return this.prisma.decision.update({
      where: { id: decisionId },
      data: { withdrawnAt: new Date(), withdrawnBy, withdrawnReason: reason },
    });
  }

  /** The source rows behind an issue, as "file#line" (the options for choose_version). */
  async issueSourceRows(issueId: bigint) {
    const links = await this.prisma.issueSourceRow.findMany({
      where: { issueId }, include: { sourceRow: { include: { sourceFile: true } } }, orderBy: { sourceRowId: "asc" },
    });
    return links.map((l) => ({ row: `${l.sourceRow.sourceFile.fileName}#${l.sourceRow.rowNumber}`, rawText: l.sourceRow.rawText }));
  }

  /** Current issues (seen in the latest successful run) with their active decision, if any. */
  async currentIssues(filter: { ruleId?: string; severity?: string; undecided?: boolean } = {}) {
    const latest = await this.prisma.importRun.findFirst({ where: { status: "succeeded" }, orderBy: { id: "desc" } });
    const issues = await this.prisma.issue.findMany({
      where: { lastSeenRunId: latest?.id ?? -1n, ruleId: filter.ruleId, severity: filter.severity },
      include: { decisions: { where: { withdrawnAt: null } } },
      orderBy: { id: "asc" },
    });
    return issues.filter((i) => !filter.undecided || i.decisions.length === 0);
  }
}
