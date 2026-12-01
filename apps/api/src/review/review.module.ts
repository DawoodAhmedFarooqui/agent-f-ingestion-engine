import { Module } from "@nestjs/common";
import { DecisionsModule } from "../decisions/decisions.module.js";
import { IngestionModule } from "../ingestion/ingestion.module.js";
import { ReportingModule } from "../reporting/reporting.module.js";
import { ReviewController } from "./review.controller.js";

@Module({
  imports: [ReportingModule, DecisionsModule, IngestionModule],
  controllers: [ReviewController],
})
export class ReviewModule {}
