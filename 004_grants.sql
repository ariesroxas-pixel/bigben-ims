-- 004_grants.sql: table access for signed-in users.
-- Newer Supabase projects no longer expose new tables automatically.
-- Signed-in users get table access here; the row-level security rules in 001
-- still decide what each role and warehouse may see or change.
-- Anonymous visitors get nothing. Run after 001-003 (safe to run again).

grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke all on all tables in schema public from anon;

-- tables added by later scripts get the same access
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant usage, select on sequences to authenticated;
