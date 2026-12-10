// npm run db:check: connects with DATABASE_URL exactly as the API does and reports
// what matters before pointing the API at a database (made for a new Supabase project,
// works anywhere). Changes nothing. Exits 1 if anything needs fixing.
import 'dotenv/config';
import { readdirSync } from 'node:fs';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set (see .env.example).');
  process.exit(1);
}

const problems = [];
const ok = (text) => console.log(`  ok   ${text}`);
const bad = (text) => {
  problems.push(text);
  console.log(`  FIX  ${text}`);
};

const host = new URL(url).hostname;
console.log(`Checking ${host} …`);
const client = new pg.Client({ connectionString: url });
try {
  await client.connect();
} catch (error) {
  console.error(`  Could not connect: ${error.message}`);
  if (/certificate/i.test(error.message)) console.error('  Check sslrootcert points at the CA file from the Supabase dashboard (docs/supabase.md).');
  process.exit(1);
}

const one = async (sql) => (await client.query(sql)).rows[0];

const { version } = await one('SHOW server_version AS version');
ok(`connected, PostgreSQL ${version}`);

const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host);
const ssl = await one('SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()');
if (ssl?.ssl) ok('the connection is encrypted');
else if (local) ok('no TLS (a database on this machine)');
else bad('the connection is not encrypted: add ?sslmode=verify-full&sslrootcert=<CA file> to DATABASE_URL');

const role = await one('SELECT current_user AS name, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user');
if (role.name === 'postgres' && !local) bad('connected as postgres: use the prisma role from prisma/supabase-setup.sql');
else ok(`connected as ${role.name}`);

const trgm = await one("SELECT n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_trgm'");
if (!trgm) bad('pg_trgm is not installed: run prisma/supabase-setup.sql (or migrate, which creates it)');
else {
  try {
    await client.query("SELECT word_similarity('iphnoe', 'iPhone 13 Pro')");
    ok(`pg_trgm (schema ${trgm.schema}) is reachable`);
  } catch {
    bad(`pg_trgm is in schema ${trgm.schema} but not on this role's search_path: see prisma/supabase-setup.sql`);
  }
}

const applied = await client
  .query('SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')
  .then((r) => new Set(r.rows.map((row) => row.migration_name)))
  .catch(() => null);
const expected = readdirSync('prisma/migrations', { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
if (!applied) bad('no migrations applied yet: run npx prisma migrate deploy (uses DIRECT_URL)');
else {
  const missing = expected.filter((name) => !applied.has(name));
  if (missing.length) bad(`migrations not applied: ${missing.join(', ')} (run npx prisma migrate deploy)`);
  else ok(`all ${expected.length} migrations applied`);

  const open = (
    await client.query(
      "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity ORDER BY 1",
    )
  ).rows.map((r) => r.relname);
  if (open.length) bad(`row-level security is off for: ${open.join(', ')}`);
  else ok('row-level security is on for every table');

  if (!role.bypass) {
    const owner = await one("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' AND tableowner <> current_user");
    if (owner.n > 0) bad(`${role.name} has no BYPASSRLS and doesn't own every table, so it would see empty tables`);
  }

  const anon = await one("SELECT count(*)::int AS n FROM pg_roles WHERE rolname = 'anon'");
  if (anon.n) {
    const grants = await one(
      "SELECT count(*)::int AS n FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated')",
    );
    if (grants.n) bad(`the Data API roles (anon, authenticated) hold ${grants.n} table grants in public: run npx prisma migrate deploy`);
    else ok('the Data API roles have no access to the tables');
  }

  const users = await one('SELECT count(*)::int AS n FROM "User"').catch(() => null);
  if (users) ok(`${users.n} users in the database`);
}

await client.end();
console.log(problems.length ? `\n${problems.length} to fix.` : '\nReady.');
process.exit(problems.length ? 1 : 0);
