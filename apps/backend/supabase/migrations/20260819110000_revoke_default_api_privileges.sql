-- New objects in `public` grant nothing to the Data API roles.
--
-- Every table here is written to need an explicit GRANT, but until this
-- migration that rule came from the Supabase CLI's default, not the schema.
-- CLI v3 reversed the default (an unset `auto_expose_new_tables` now keeps the
-- grants), and a hosted project's default depends on when it was created. Stated
-- here, it holds on every database, whatever created it.
--
-- It sorts before the initial schema because default privileges apply only to
-- objects created afterwards. Functions stay executable through PUBLIC, which a
-- schema-level revoke cannot remove; each function that needs it revokes that.

alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated, service_role;
