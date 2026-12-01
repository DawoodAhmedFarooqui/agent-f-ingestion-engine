import { Module } from "@nestjs/common";
import { AccountingModule } from "../accounting/accounting.module.js";
import { IssuesModule } from "../issues/issues.module.js";
import { ValidationModule } from "../validation/validation.module.js";
import { IngestionService } from "./ingestion.service.js";

@Module({
  imports: [IssuesModule, ValidationModule, AccountingModule],
  providers: [IngestionService],
  exports: [IngestionService],
})
export class IngestionModule {}
