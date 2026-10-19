import { Global, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';
import { PrismaClient } from '../generated/prisma/client.js';
import type { Env } from '../config/env.js';

/**
 * One PrismaClient per process. SQLite via the better-sqlite3 driver adapter
 * in development; for PostgreSQL swap in @prisma/adapter-pg here and change
 * the datasource provider in prisma/schema.prisma.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(config: ConfigService<Env, true>) {
    super({ adapter: new PrismaBetterSqlite3({ url: config.get('DATABASE_URL', { infer: true }) }) });
  }

  /**
   * SQLite's query planner relies on table statistics; without them a new index
   * can make a query far slower (a chat list once went from 0.1s to 7s). This
   * refreshes them when they're stale, cheaply, as SQLite recommends for
   * long-running connections. Postgres keeps its own statistics (autovacuum).
   */
  async onModuleInit() {
    try {
      await this.$executeRawUnsafe('PRAGMA optimize=0x10002');
    } catch (error) {
      new Logger('Prisma').warn(`Couldn't refresh query statistics: ${(error as Error).message}`);
    }
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}

@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
