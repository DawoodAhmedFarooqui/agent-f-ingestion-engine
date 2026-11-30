/**
 * Integrity rules of the lineage, issues and decisions tables, exercised through Prisma (the way
 * the application will use them). Each test uses its own unique values, so no cleanup between
 * tests is needed; truncating would bypass the immutability triggers these tests check.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { createTestPrisma, freshMigratedTestDatabase } from "./helpers/db.js";

let prisma: PrismaClient;
const sha = () => randomBytes(32).toString("hex");
const unique = () => randomBytes(6).toString("hex");

async function run(command = `test-${unique()}`) {
  return prisma.importRun.create({ data: { command } });
}

async function file() {
  const r = await run();
  return prisma.sourceFile.create({
    data: { sha256: sha(), fileName: "invoices.csv", fileKind: "invoices", byteSize: 10n, encoding: "utf-8", firstImportRunId: r.id },
  });
}

async function issue(fingerprint = `fp-${unique()}`) {
  const r = await run();
  return prisma.issue.create({
    data: {
      fingerprint, ruleId: "TEST_RULE", severity: "warning", entityType: "invoice", entityKey: "RE-1",
      message: "test", firstSeenRunId: r.id, lastSeenRunId: r.id,
    },
  });
}

beforeAll(async () => {
  await freshMigratedTestDatabase();
  prisma = createTestPrisma();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("lineage tables", () => {
  it("reject loading the same file content twice (unique sha256)", async () => {
    const f = await file();
    await expect(
      prisma.sourceFile.create({
        data: { sha256: f.sha256, fileName: "copy.csv", fileKind: "invoices", byteSize: 10n, encoding: "utf-8", firstImportRunId: f.firstImportRunId },
      }),
    ).rejects.toThrow(/Unique constraint/);
  });

  it("reject a sha256 that is not 64 lowercase hex characters", async () => {
    const r = await run();
    await expect(
      prisma.sourceFile.create({
        data: { sha256: "ABC", fileName: "x", fileKind: "invoices", byteSize: 1n, encoding: "utf-8", firstImportRunId: r.id },
      }),
    ).rejects.toThrow(/source_file_sha256_check/);
  });

  it("reject duplicate row numbers within one file", async () => {
    const f = await file();
    await prisma.sourceRow.create({ data: { sourceFileId: f.id, rowNumber: 1, rawText: "a" } });
    await expect(prisma.sourceRow.create({ data: { sourceFileId: f.id, rowNumber: 1, rawText: "b" } })).rejects.toThrow(
      /Unique constraint/,
    );
  });

  it("do not allow source rows or files to be changed or deleted", async () => {
    const f = await file();
    const row = await prisma.sourceRow.create({ data: { sourceFileId: f.id, rowNumber: 1, rawText: "a" } });
    await expect(prisma.sourceRow.update({ where: { id: row.id }, data: { rawText: "b" } })).rejects.toThrow(/immutable/);
    await expect(prisma.sourceRow.delete({ where: { id: row.id } })).rejects.toThrow(/immutable/);
    await expect(prisma.sourceFile.update({ where: { id: f.id }, data: { fileName: "x" } })).rejects.toThrow(/immutable/);
    await expect(prisma.$executeRaw`DELETE FROM source_file WHERE id = ${f.id}`).rejects.toThrow(/immutable/);
    const still = await prisma.sourceRow.findUniqueOrThrow({ where: { id: row.id } });
    expect(still.rawText).toBe("a");
  });

  it("require finished_at exactly when a run is no longer running", async () => {
    await expect(prisma.importRun.create({ data: { command: "x", status: "succeeded" } })).rejects.toThrow(
      /import_run_check/,
    );
    const r = await run();
    const done = await prisma.importRun.update({
      where: { id: r.id },
      data: { status: "failed", finishedAt: new Date(), error: "boom" },
    });
    expect(done.status).toBe("failed");
  });
});

describe("issues and decisions", () => {
  it("keep one issue per fingerprint", async () => {
    const i = await issue();
    await expect(issue(i.fingerprint)).rejects.toThrow(/Unique constraint/);
  });

  it("reject an unknown severity", async () => {
    const r = await run();
    await expect(
      prisma.issue.create({
        data: {
          fingerprint: `fp-${unique()}`, ruleId: "R", severity: "fatal", entityType: "x", entityKey: "y", message: "m",
          firstSeenRunId: r.id, lastSeenRunId: r.id,
        },
      }),
    ).rejects.toThrow(/issue_severity_check/);
  });

  it("allow only one active decision per issue, and a new one after withdrawal", async () => {
    const i = await issue();
    const decide = () =>
      prisma.decision.create({ data: { issueId: i.id, decisionType: "accept", reason: "ok", decidedBy: "finance lead" } });
    const first = await decide();
    await expect(decide()).rejects.toThrow(/Unique constraint/);
    await prisma.decision.update({
      where: { id: first.id },
      data: { withdrawnAt: new Date(), withdrawnBy: "finance lead", withdrawnReason: "changed mind" },
    });
    await decide();
    expect(await prisma.decision.count({ where: { issueId: i.id } })).toBe(2);
  });

  it("require who and why when a decision is withdrawn", async () => {
    const i = await issue();
    const d = await prisma.decision.create({ data: { issueId: i.id, decisionType: "accept", reason: "ok", decidedBy: "fl" } });
    await expect(prisma.decision.update({ where: { id: d.id }, data: { withdrawnAt: new Date() } })).rejects.toThrow(
      /decision_check/,
    );
  });
});

describe("transactions ($transaction)", () => {
  it("commit when the callback succeeds", async () => {
    const command = `committed-${unique()}`;
    await prisma.$transaction(async (tx) => {
      await tx.importRun.create({ data: { command } });
    });
    expect(await prisma.importRun.count({ where: { command } })).toBe(1);
  });

  it("roll back everything when the callback throws", async () => {
    const command = `rolled-back-${unique()}`;
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.importRun.create({ data: { command } });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await prisma.importRun.count({ where: { command } })).toBe(0);
  });
});
