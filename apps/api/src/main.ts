import "reflect-metadata";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module.js";
import { loadConfig } from "./config.js";

/** The built review UI (apps/web/dist), served from the same port when it exists. */
const WEB_DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/dist");

async function bootstrap(): Promise<void> {
  const { port } = loadConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.enableShutdownHooks(); // runs onModuleDestroy, so the database pool is closed on SIGTERM/SIGINT
  if (existsSync(WEB_DIST)) app.useStaticAssets(WEB_DIST);
  await app.listen(port);
  console.log(`API listening on http://localhost:${port}${existsSync(WEB_DIST) ? " (review UI at /)" : ""}`);
}

await bootstrap();
