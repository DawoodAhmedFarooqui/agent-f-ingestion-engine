import { Module } from "@nestjs/common";
import { IssuesModule } from "../issues/issues.module.js";
import { AccountingService } from "./accounting.service.js";

@Module({
  imports: [IssuesModule],
  providers: [AccountingService],
  exports: [AccountingService],
})
export class AccountingModule {}
