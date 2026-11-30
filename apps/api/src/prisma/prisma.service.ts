import { Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { loadConfig } from "../config.js";
import { PrismaClient } from "../generated/prisma/client.js";

/**
 * The single database client of the application. Connects when the Nest module starts and
 * disconnects on shutdown. Multi-step writes use `prisma.$transaction(async (tx) => ...)`, which
 * commits when the callback resolves and rolls everything back when it throws.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    super({ adapter: new PrismaPg({ connectionString: loadConfig().databaseUrl }) });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
