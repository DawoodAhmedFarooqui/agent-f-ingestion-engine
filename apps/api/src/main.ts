import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { loadConfig } from "./config.js";

async function bootstrap(): Promise<void> {
  const { port } = loadConfig();
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks(); // runs onModuleDestroy, so the database pool is closed on SIGTERM/SIGINT
  await app.listen(port);
  console.log(`API listening on http://localhost:${port}`);
}

await bootstrap();
