import { Controller, Get, Inject, Logger, ServiceUnavailableException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";

@Controller("health")
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  // Explicit @Inject: dev (tsx) and tests (Vitest) do not emit decorator metadata, so Nest
  // could not infer the constructor parameter type on its own.
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Get()
  async check(): Promise<{ status: "ok"; database: "ok" }> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch (err) {
      // The caller gets a plain 503; the cause goes to the server log for whoever operates it.
      this.logger.error(`Database health check failed: ${err instanceof Error ? err.message : String(err)}`);
      throw new ServiceUnavailableException({ status: "error", database: "unreachable" });
    }
    return { status: "ok", database: "ok" };
  }
}
