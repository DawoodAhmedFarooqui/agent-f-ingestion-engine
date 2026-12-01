import { Module } from "@nestjs/common";
import { HealthController } from "./health/health.controller.js";
import { DecisionsModule } from "./decisions/decisions.module.js";
import { IngestionModule } from "./ingestion/ingestion.module.js";
import { PrismaModule } from "./prisma/prisma.module.js";
import { ReportingModule } from "./reporting/reporting.module.js";
import { ReviewModule } from "./review/review.module.js";

/**
 * Root module. Feature modules are added when their section is built (ingestion, validation and
 * issues, accounting, reconciliation, reporting, decisions). Parsing (src/parse) is deliberately
 * not a Nest module: it is pure functions with no state or dependencies to inject.
 */
@Module({
  imports: [PrismaModule, IngestionModule, ReportingModule, DecisionsModule, ReviewModule],
  controllers: [HealthController],
})
export class AppModule {}
