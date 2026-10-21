// A local PostgreSQL for development, with nothing to install: the server
// binaries come from an npm package (see scripts/pg-local.mjs).
//
//   npm run db:start     start it (stays in the foreground; Ctrl+C stops it)
//
// Data lives in .pgdata/ (gitignored). The server listens on localhost only, on
// PG_PORT (default 5433, so it never collides with an installed Postgres), and
// has the database `sokoni`. The e2e suite runs its own server (test/global-setup.ts).
// In production, point DATABASE_URL at a managed Postgres instead.
import pg from 'pg';
import { pgStart, pgStop } from './pg-local.mjs';

const port = Number(process.env.PG_PORT ?? 5433);
const dataDir = '.pgdata';
const user = 'sokoni';
const password = 'sokoni-dev-only';

await pgStart({ dataDir, port, user, password });
const admin = new pg.Client({ connectionString: `postgresql://${user}:${password}@localhost:${port}/postgres` });
await admin.connect();
const found = await admin.query("SELECT 1 FROM pg_database WHERE datname = 'sokoni'");
if (!found.rowCount) await admin.query('CREATE DATABASE "sokoni"');
await admin.end();
console.log(`Postgres is running on localhost:${port} (database sokoni). Ctrl+C stops it.`);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  try {
    await pgStop(dataDir);
  } catch (error) {
    console.error(`Couldn't stop Postgres cleanly: ${error.message}`);
  }
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
