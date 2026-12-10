-- Row-level security on every table, with no policies.
--
-- Only the API reads and writes these tables, connecting as the tables' owner (or, on
-- Supabase, a role with BYPASSRLS), so nothing it does changes. What it closes is any
-- other way in: on Supabase the Data API (PostgREST) serves the public schema to the
-- anon and authenticated roles, and with RLS on and no policies they see no rows.
-- A new table needs the same line in its migration; the e2e setup fails without it.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;

  -- Supabase's API roles: take back the grants they get by default. (They don't exist
  -- anywhere else, so this does nothing locally or in CI.)
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
  END IF;
END $$;
