import { Module } from "@nestjs/common";
import { IssuesService } from "./issues.service.js";

@Module({
  providers: [IssuesService],
  exports: [IssuesService],
})
export class IssuesModule {}
