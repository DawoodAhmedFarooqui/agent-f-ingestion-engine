import { Module } from "@nestjs/common";
import { IssuesModule } from "../issues/issues.module.js";
import { ValidationService } from "./validation.service.js";

@Module({
  imports: [IssuesModule],
  providers: [ValidationService],
  exports: [ValidationService],
})
export class ValidationModule {}
