import { Module } from "@nestjs/common";
import { IssuesModule } from "../issues/issues.module.js";
import { ValidationModule } from "../validation/validation.module.js";
import { IngestionService } from "./ingestion.service.js";

@Module({
  imports: [IssuesModule, ValidationModule],
  providers: [IngestionService],
  exports: [IngestionService],
})
export class IngestionModule {}
