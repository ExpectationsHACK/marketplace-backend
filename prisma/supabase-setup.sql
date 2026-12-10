-- One-time setup for a new Supabase project. Run it in the dashboard's SQL editor
-- (as the default postgres role) BEFORE the first `prisma migrate deploy`.
-- Steps and reasons: docs/supabase.md.
--
-- 1. Replace CHANGE_ME below with a long random password (keep it out of git):
--      node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"

-- The API's own role. BYPASSRLS because every table has row-level security on with no
-- policies (that's what keeps the Data API out); the API is the only client.
create user "prisma" with password 'CHANGE_ME' bypassrls createdb;

-- Lets the dashboard (which runs as postgres) see and manage what prisma creates.
grant "prisma" to "postgres";

grant usage, create on schema public to prisma;
grant all on all tables in schema public to prisma;
grant all on all routines in schema public to prisma;
grant all on all sequences in schema public to prisma;
alter default privileges for role postgres in schema public grant all on tables to prisma;
alter default privileges for role postgres in schema public grant all on routines to prisma;
alter default privileges for role postgres in schema public grant all on sequences to prisma;

-- Search uses trigram matching. Supabase keeps extensions in their own schema, so
-- install it there and put that schema on prisma's search path (the first migration's
-- CREATE EXTENSION IF NOT EXISTS then finds it and does nothing).
create extension if not exists pg_trgm with schema extensions;
grant usage on schema extensions to prisma;
alter role prisma set search_path = "$user", public, extensions;
