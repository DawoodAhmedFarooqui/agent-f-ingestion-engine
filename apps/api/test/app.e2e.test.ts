import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshMigratedTestDatabase, TEST_DATABASE_URL } from "./helpers/db.js";

let app: INestApplication;

beforeAll(async () => {
  await freshMigratedTestDatabase();
  process.env.DATABASE_URL = TEST_DATABASE_URL; // read by PrismaService when the module is built
  const { AppModule } = await import("../src/app.module.js");
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication({ logger: false });
  await app.listen(0);
});
afterAll(async () => {
  await app?.close(); // runs onModuleDestroy: the Prisma connection is closed
});

describe("Nest application", () => {
  it("boots and reports a healthy database on GET /health", async () => {
    const res = await fetch(`${await app.getUrl()}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", database: "ok" });
  });
});
