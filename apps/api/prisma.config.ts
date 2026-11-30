import { defineConfig } from "prisma/config";

// Defaults match docker-compose.yml (host port 55432), so a fresh checkout works without a .env file.
// The shadow database is only used by `prisma migrate dev` / `migrate diff` to replay migrations.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: {
    url: process.env.DATABASE_URL ?? "postgres://ingest:ingest@localhost:55432/ingest",
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL ?? "postgres://ingest:ingest@localhost:55432/ingest_shadow",
  },
});
