# Running the API on Supabase Postgres

The API is a long-running NestJS server, so it uses Supabase's **session pooler**
(port 5432). It does not need the transaction pooler (port 6543), which is for
serverless functions. Only the database moves to Supabase: the API keeps its own
sign-in, and the web app still talks only to the API.

The code is ready for it:

- `prisma.config.ts` sends migrations through `DIRECT_URL` when it's set.
- Production refuses a remote `DATABASE_URL` without `sslmode=verify-full` (or `verify-ca`).
- `DATABASE_POOL_MAX` caps the connections each API process opens.
- Every table has row-level security on, so Supabase's Data API can't read them.
- `npm run db:check` checks a connection before you point the API at it.

## 1. Create the project

1. Create a project at supabase.com. Pick the region nearest your users and your
   API server; for Nigeria and Kenya that is usually `eu-west` (London or Frankfurt).
   Keep the database password somewhere safe.
2. **Turn off the Data API**: Project Settings → Data API. The API is the only client,
   and with it off nothing outside reaches the tables over HTTP. (The row-level
   security migration also covers this if it's ever switched back on.)
3. **Enforce SSL**: Database → Settings → SSL Configuration → *Enforce SSL on incoming
   connections*. On the same page, **download the CA certificate**.

## 2. Create the API's database role

Open the SQL editor, paste `prisma/supabase-setup.sql`, replace `CHANGE_ME` with a long
random password, and run it. It:

- creates the `prisma` role the API connects as;
- installs `pg_trgm`, which search needs, in Supabase's `extensions` schema;
- puts that schema on the `prisma` role's search path.

## 3. Connection strings

Under **Connect** in the dashboard, copy the **Session pooler** string. It looks like
`postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres`.
Change the user to `prisma.<ref>` and the password to the one from step 2.

Save the CA certificate from step 1 on the API server, for example at
`/etc/sokoni/supabase-ca.crt` (it isn't secret). Then set two variables. They point at
the same database, but node-postgres (the running API) and Prisma's CLI (migrations)
spell TLS differently:

```dotenv
# The running API and the seed script (node-postgres): verify the server's certificate and name.
DATABASE_URL="postgresql://prisma.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=verify-full&sslrootcert=/etc/sokoni/supabase-ca.crt"

# Prisma migrate and studio (Prisma's own engine): same database, its TLS parameters.
DIRECT_URL="postgresql://prisma.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require&sslcert=/etc/sokoni/supabase-ca.crt&sslaccept=strict"

# Session-pooler connections are limited per project (the number is on the Connect
# page and depends on your compute size). Keep pool size × API processes under it.
DATABASE_POOL_MAX=10
```

Use absolute paths for the certificate. Percent-encode any `@ : / ? #` in the password.

## 4. Migrate, seed, check

From the API folder, with those variables set:

```bash
npx prisma migrate deploy   # creates the tables (uses DIRECT_URL)
npm run db:seed             # only for a demo or staging database: fictional people and listings
npm run db:check            # connection, TLS, role, pg_trgm, migrations, row-level security
```

`db:check` exits with an error and says what to fix if anything is off. When it says
**Ready.**, start the API with `NODE_ENV=production`; the start-up checks refuse an
unencrypted remote database.

## Things to know

- **Never run `npm run db:reset` or `prisma migrate dev` with these variables set.**
  Both drop the database. Deploys run `prisma migrate deploy`, which only applies new
  migrations.
- **New tables need row-level security.** Add
  `ALTER TABLE "X" ENABLE ROW LEVEL SECURITY;` to the migration that creates them. The
  e2e setup fails if any table lacks it.
- **Local development and tests are unchanged.** They use the local Postgres, and the
  e2e setup pins both URLs to its own test database.
- **Photos can live in Supabase Storage too.** Use `STORAGE_DRIVER=s3` with the
  project's S3 endpoint and keys, and `S3_FORCE_PATH_STYLE=true`. Keep the buckets
  private.
- **Backups.** The free plan has none. Paid plans have daily backups, and
  point-in-time recovery is an add-on. Take a `pg_dump` before risky migrations.
