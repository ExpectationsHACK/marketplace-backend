// A fresh, seeded PostgreSQL database for every e2e run (never touches the development database).
//
// By default this runs its own local Postgres (port 5434, data in .pgdata-test/, see
// scripts/pg-local.mjs) and stops it afterwards. Set TEST_DATABASE_URL to use a server you run
// yourself (CI uses a service container); its public schema is wiped.
import { execSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import pg from 'pg';
// @ts-expect-error: a plain JavaScript module shared with scripts/db.mjs
import { pgStart, pgStop } from '../scripts/pg-local.mjs';

const LOCAL = { dataDir: '.pgdata-test', port: 5434, user: 'sokoni', password: 'sokoni-test-only' };
export const LOCAL_TEST_URL = `postgresql://${LOCAL.user}:${LOCAL.password}@localhost:${LOCAL.port}/sokoni_test`;

export default async function setup() {
  const url = process.env.TEST_DATABASE_URL ?? LOCAL_TEST_URL;
  let started = false;
  if (!process.env.TEST_DATABASE_URL) {
    started = await pgStart(LOCAL);
    const admin = new pg.Client({ connectionString: `postgresql://${LOCAL.user}:${LOCAL.password}@localhost:${LOCAL.port}/postgres` });
    await admin.connect();
    const found = await admin.query("SELECT 1 FROM pg_database WHERE datname = 'sokoni_test'");
    if (!found.rowCount) await admin.query("CREATE DATABASE \"sokoni_test\" ENCODING 'UTF8' TEMPLATE template0");
    await admin.end();
  }

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await client.end();

  for (const dir of ['test-uploads', 'test-private-uploads']) rmSync(dir, { recursive: true, force: true });
  // DIRECT_URL too: prisma.config.ts prefers it, and a .env pointing at a hosted database must never be migrated here.
  const env = { ...process.env, DATABASE_URL: url, DIRECT_URL: url };
  execSync('npx prisma migrate deploy', { env, stdio: 'ignore' });
  execSync('npx tsx prisma/seed.ts', { env, stdio: 'ignore' });

  // Every table keeps row-level security on (see the row_level_security migration): on
  // Supabase, a table without it is readable by anyone through the Data API.
  const check = new pg.Client({ connectionString: url });
  await check.connect();
  const open = await check.query<{ relname: string }>(
    "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity ORDER BY 1",
  );
  await check.end();
  if (open.rowCount) {
    throw new Error(`Row-level security is off for: ${open.rows.map((r) => r.relname).join(', ')}. Add ALTER TABLE ... ENABLE ROW LEVEL SECURITY to the migration that creates them.`);
  }

  return async () => {
    // Leave a server we didn't start (someone's running it) alone.
    if (started) await pgStop(LOCAL.dataDir);
  };
}
