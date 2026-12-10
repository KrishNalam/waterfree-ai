-- Cloud only: password login role for the Python runner (connects via Supavisor session pooler as
-- dc_backend.<project-ref>). Password is set out of band: alter role dc_backend password '...'.
create role dc_backend login bypassrls;
alter role dc_backend set search_path = public, extensions;
grant usage on schema public, extensions to dc_backend;
grant all on all tables in schema public to dc_backend;
grant all on all sequences in schema public to dc_backend;
grant execute on all functions in schema public to dc_backend;
alter default privileges for role postgres in schema public grant all on tables to dc_backend;
alter default privileges for role postgres in schema public grant all on sequences to dc_backend;
alter default privileges for role postgres in schema public grant execute on functions to dc_backend;
