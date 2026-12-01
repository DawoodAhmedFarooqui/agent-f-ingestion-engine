/**
 * JSON API for the review UI (S9). Thin: every endpoint delegates to the same services the CLI uses,
 * so the UI can never show or do something the CLI and its tests do not.
 */
import { BadRequestException, Body, Controller, Get, Inject, InternalServerErrorException, Param, Post, Query } from "@nestjs/common";
import { DecisionError, DecisionsService } from "../decisions/decisions.service.js";
import { IngestionFailedError, IngestionService } from "../ingestion/ingestion.service.js";
import { openItemSummary } from "../reporting/format.js";
import { ReportingService } from "../reporting/reporting.service.js";

/** BigInt is not JSON: money and ids are sent as strings (cents), dates as ISO strings. */
export function plain(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(plain);
  if (value instanceof Map) return Object.fromEntries([...value].map(([k, v]) => [k, plain(v)]));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  return value;
}

interface DecisionBody { type?: string; invoiceNo?: string; row?: string; reason?: string; decidedBy?: string }

@Controller("api")
export class ReviewController {
  constructor(
    @Inject(ReportingService) private readonly reporting: ReportingService,
    @Inject(DecisionsService) private readonly decisions: DecisionsService,
    @Inject(IngestionService) private readonly ingestion: IngestionService,
  ) {}

  @Get("summary")
  async summary() {
    const r = await this.reporting.build();
    const { openItems, ...rest } = r;
    return plain({ ...rest, openItemSummary: openItemSummary(openItems) });
  }

  @Get("open-items")
  async openItems(@Query("side") side?: string, @Query("status") status?: string, @Query("q") q?: string) {
    const r = await this.reporting.build();
    const term = q?.trim().toUpperCase();
    const items = r.openItems.filter(
      (o) => (!side || o.side === side) && (!status || o.status === status) && (!term || o.documentNo.includes(term) || o.partnerNo.includes(term)),
    );
    return plain({ total: items.length, items: items.slice(0, 500) });
  }

  @Get("issues")
  async issues(@Query("rule") rule?: string, @Query("severity") severity?: string, @Query("undecided") undecided?: string) {
    const issues = await this.decisions.currentIssues({ ruleId: rule || undefined, severity: severity || undefined, undecided: undecided === "true" });
    return plain(issues.map((i) => ({
      id: i.id, ruleId: i.ruleId, severity: i.severity, entityType: i.entityType, entityKey: i.entityKey, message: i.message,
      decision: i.decisions[0] ?? null,
    })));
  }

  @Get("issues/:id/rows")
  async issueRows(@Param("id") id: string) {
    const links = await this.decisions.issueSourceRows(BigInt(id));
    return plain(links);
  }

  @Get("trace/:key")
  async trace(@Param("key") key: string) {
    return plain(await this.reporting.trace(key.trim()));
  }

  @Post("issues/:id/decisions")
  async decide(@Param("id") id: string, @Body() body: DecisionBody) {
    const payload: Record<string, string> = {};
    if (body.invoiceNo) payload.invoiceNo = body.invoiceNo.trim();
    if (body.row) payload.row = body.row;
    return this.withReevaluation(
      () => this.decisions.record({ issueId: BigInt(id), type: body.type ?? "", payload, reason: body.reason ?? "", decidedBy: body.decidedBy ?? "" }),
      `ui decision on issue #${id}`,
    );
  }

  @Post("decisions/:id/withdraw")
  async withdraw(@Param("id") id: string, @Body() body: { reason?: string; withdrawnBy?: string }) {
    return this.withReevaluation(() => this.decisions.withdraw(BigInt(id), body.withdrawnBy ?? "", body.reason ?? ""), `ui withdraw decision #${id}`);
  }

  /** Records the change, then re-evaluates the books at once (an import run with no new files). */
  private async withReevaluation(change: () => Promise<{ id: bigint }>, command: string) {
    let decision;
    try {
      decision = await change();
    } catch (err) {
      if (err instanceof DecisionError) throw new BadRequestException(err.message);
      throw err;
    }
    try {
      const run = await this.ingestion.ingest([], command);
      return plain({ decision, run });
    } catch (err) {
      if (err instanceof IngestionFailedError) {
        throw new InternalServerErrorException(`Decision saved, but re-evaluating failed (run #${err.runId}); nothing was booked: ${err.message}`);
      }
      throw err;
    }
  }
}
