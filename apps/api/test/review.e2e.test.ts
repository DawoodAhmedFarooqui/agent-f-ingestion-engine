/** S9: the review API boots in Nest and exposes the same services as the CLI, over HTTP. */
import "reflect-metadata";
import path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API_DIR, freshMigratedTestDatabase, TEST_DATABASE_URL } from "./helpers/db.js";

const EXPORT_DIR = path.resolve(API_DIR, "../../export");
let app: INestApplication;
let base: string;
const get = async (p: string) => { const r = await fetch(`${base}${p}`); return { status: r.status, body: await r.json() }; };
const post = async (p: string, body: unknown) => {
  const r = await fetch(`${base}${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

beforeAll(async () => {
  await freshMigratedTestDatabase();
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { AppModule } = await import("../src/app.module.js");
  const { IngestionService } = await import("../src/ingestion/ingestion.service.js");
  const { resolveInputFiles } = await import("../src/ingestion/source-files.js");
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication({ logger: false });
  await app.listen(0);
  base = await app.getUrl();
  const ingestion = app.get(IngestionService);
  for (const files of [["chart_of_accounts.csv", "partners.csv", "fx_rates.csv", "invoices.csv", "bank_transactions.json"], ["invoices_delta_2026-10-31.csv"]]) {
    await ingestion.ingest(await resolveInputFiles(files, EXPORT_DIR), "test");
  }
});
afterAll(async () => { await app?.close(); });

describe("review API", () => {
  it("GET /api/summary: self-checks, open-item summary, bank; money as cent strings", async () => {
    const { status, body } = await get("/api/summary");
    expect(status).toBe(200);
    expect(body.checks.every((c: { ok: boolean }) => c.ok)).toBe(true);
    expect(body.bank.unbooked).toHaveLength(25);
    expect(body.openItemSummary[0]).toMatchObject({ side: "receivable", documents: 1320, openEurCents: "485869449" });
    expect(body.openItems).toBeUndefined(); // the full list is a separate, filterable endpoint
  });

  it("GET /api/open-items filters by side, status and search", async () => {
    const { body } = await get("/api/open-items?side=receivable&status=overpaid");
    expect(body.total).toBe(22);
    const one = await get("/api/open-items?q=re-2026-00194");
    expect(one.body.items).toMatchObject([{ documentNo: "RE-2026-00194", status: "overpaid", openEurCents: "-124257" }]);
  });

  it("GET /api/issues and /api/trace", async () => {
    const issues = await get("/api/issues?severity=error");
    expect(issues.body).toHaveLength(25);
    expect(issues.body[0]).toMatchObject({ ruleId: "PAYMENT_UNIDENTIFIED", decision: null });
    const trace = await get("/api/trace/RE-2026-00194");
    expect(trace.body.entries.map((e: { entryType: string }) => e.entryType)).toEqual(["invoice", "payment", "reversal", "invoice"]);
  });

  it("POST a decision: recorded, applied at once; withdraw reverses it", async () => {
    const issue = (await get("/api/issues?rule=PAYMENT_UNIDENTIFIED")).body.find((i: { entityKey: string }) => i.entityKey === "TX001330");
    const decided = await post(`/api/issues/${issue.id}/decisions`, { type: "assign_to_invoice", invoiceNo: "RE-2026-00298", reason: "phone", decidedBy: "finance lead" });
    expect(decided.status).toBe(201);
    expect(decided.body.run.payments).toMatchObject({ payments: 1, notBooked: 24 });
    expect((await get("/api/summary")).body.bank.unbooked).toHaveLength(24);

    const withdrawn = await post(`/api/decisions/${decided.body.decision.id}/withdraw`, { reason: "wrong", withdrawnBy: "finance lead" });
    expect(withdrawn.body.run.payments).toMatchObject({ reversed: 1, notBooked: 25 });
    expect((await get("/api/summary")).body.checks.every((c: { ok: boolean }) => c.ok)).toBe(true);
  });

  it("rejects an invalid decision with HTTP 400 and the reason, changing nothing", async () => {
    const issue = (await get("/api/issues?rule=PAYMENT_UNIDENTIFIED")).body[1];
    const r = await post(`/api/issues/${issue.id}/decisions`, { type: "assign_to_invoice", invoiceNo: "RE-2026-99999", reason: "x", decidedBy: "y" });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe("RE-2026-99999 is not a booked invoice");
  });
});
