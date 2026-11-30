/**
 * Runtime configuration from environment variables. Defaults match docker-compose.yml, so a
 * fresh checkout runs without a .env file. Kept as a plain function rather than @nestjs/config:
 * two settings do not justify another dependency.
 */
export interface AppConfig {
  databaseUrl: string;
  port: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port <= 0) throw new Error(`PORT must be a positive integer, got "${env.PORT}"`);
  return {
    databaseUrl: env.DATABASE_URL ?? "postgres://ingest:ingest@localhost:55432/ingest",
    port,
  };
}
