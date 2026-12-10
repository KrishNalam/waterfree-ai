-- T008: RLS, membership helper, dashboard RPCs (ARCH "RLS (T008)" / "RPCs for the dashboard").

create function public.is_site_member(p_site uuid) returns boolean
  language sql stable security definer set search_path = ''
  as $$ select exists (select 1 from public.site_members where site_id = p_site and user_id = auth.uid()) $$;
revoke all on function public.is_site_member(uuid) from public, anon;
grant execute on function public.is_site_member(uuid) to authenticated;

alter table sites enable row level security;
alter table site_members enable row level security;
alter table site_device_keys enable row level security;
alter table scenarios enable row level security;
alter table runs enable row level security;
alter table readings enable row level security;
alter table commands enable row level security;
alter table decisions enable row level security;
alter table faults enable row level security;
alter table alerts enable row level security;
alter table readings_hourly enable row level security;
alter table rollup_state enable row level security;

create policy sites_select on sites for select to authenticated using (public.is_site_member(id));
create policy site_members_select on site_members for select to authenticated using (user_id = auth.uid());
create policy scenarios_select on scenarios for select to authenticated using (true);
create policy runs_select on runs for select to authenticated using (public.is_site_member(site_id));
create policy readings_select on readings for select to authenticated using (public.is_site_member(site_id));
create policy commands_select on commands for select to authenticated using (public.is_site_member(site_id));
create policy decisions_select on decisions for select to authenticated using (public.is_site_member(site_id));
create policy faults_select on faults for select to authenticated using (public.is_site_member(site_id));
create policy alerts_select on alerts for select to authenticated using (public.is_site_member(site_id));
create policy readings_hourly_select on readings_hourly for select to authenticated using (public.is_site_member(site_id));
-- site_device_keys and rollup_state: no policies (service only).

-- anon gets nothing; authenticated is read-only (all user writes go through the RPCs below).
revoke all on sites, site_members, site_device_keys, scenarios, runs, readings, commands, decisions, faults, alerts,
  readings_hourly, rollup_state from anon;
revoke insert, update, delete, truncate, references, trigger on sites, site_members, site_device_keys, scenarios, runs,
  readings, commands, decisions, faults, alerts, readings_hourly, rollup_state from authenticated;

-- request_run: one 'requested' run per controller; two controllers share a new compare_group.
create function public.request_run(p_site uuid, p_scenario_key text, p_controllers text[], p_seed int, p_speed real default 24)
  returns setof uuid
  language plpgsql security definer set search_path = ''
as $$
declare
  v_group uuid;
  v_id uuid;
  v_ctl text;
  v_n int := coalesce(cardinality(p_controllers), 0);
begin
  if auth.uid() is null or not public.is_site_member(p_site) then
    raise exception 'not a member of this site' using errcode = '42501';
  end if;
  if v_n < 1 or v_n > 2 then
    raise exception 'p_controllers must have 1-2 items' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(p_controllers) c where c is null or c not in ('none', 'rule'))
     or (v_n = 2 and p_controllers[1] = p_controllers[2]) then
    raise exception 'p_controllers must be distinct values from {none, rule}' using errcode = '22023';
  end if;
  if v_n = 2 then
    v_group := gen_random_uuid();
  end if;
  foreach v_ctl in array p_controllers loop
    insert into public.runs (site_id, scenario_key, controller, seed, speed, compare_group, requested_by)
    values (p_site, p_scenario_key, v_ctl, p_seed, p_speed, v_group, auth.uid())
    returning id into v_id;
    return next v_id;
  end loop;
  return;
end $$;

create function public.stop_run(p_run uuid) returns void
  language plpgsql security definer set search_path = ''
as $$
declare v_site uuid;
begin
  select site_id into v_site from public.runs where id = p_run;
  if v_site is null or auth.uid() is null or not public.is_site_member(v_site) then
    raise exception 'not a member of this run''s site' using errcode = '42501';
  end if;
  update public.runs set status = 'stopped', finished_at = now()
   where id = p_run and status in ('requested', 'running');
end $$;

create function public.inject_fault(p_run uuid, p_kind text) returns bigint
  language plpgsql security definer set search_path = ''
as $$
declare v_site uuid; v_id bigint;
begin
  select site_id into v_site from public.runs where id = p_run;
  if v_site is null or auth.uid() is null or not public.is_site_member(v_site) then
    raise exception 'not a member of this run''s site' using errcode = '42501';
  end if;
  insert into public.faults (run_id, site_id, kind, created_by)
  values (p_run, v_site, p_kind, auth.uid())
  returning id into v_id;      -- duplicate active fault -> unique_violation
  return v_id;
end $$;

create function public.clear_fault(p_run uuid, p_kind text) returns void
  language plpgsql security definer set search_path = ''
as $$
declare v_site uuid;
begin
  select site_id into v_site from public.runs where id = p_run;
  if v_site is null or auth.uid() is null or not public.is_site_member(v_site) then
    raise exception 'not a member of this run''s site' using errcode = '42501';
  end if;
  update public.faults set cleared_at = now()
   where run_id = p_run and kind = p_kind and cleared_at is null;
end $$;

-- GATE-2 ADDITION: any-location runs. Idempotent on key; definition derived from the stockholm-winter row.
create function public.create_scenario(p_name text, p_location_name text, p_lat double precision, p_lon double precision,
                                       p_start date, p_end date)
  returns text
  language plpgsql security definer set search_path = ''
as $$
declare
  v_key text;
  v_def jsonb;
begin
  if auth.uid() is null then
    raise exception 'authentication required' using errcode = '42501';
  end if;
  if p_name is null or length(btrim(p_name)) = 0 or p_location_name is null or length(btrim(p_location_name)) = 0 then
    raise exception 'name and location_name are required' using errcode = '22023';
  end if;
  if p_lat is null or p_lat < -90 or p_lat > 90 or p_lat = 'NaN'::float8 then
    raise exception 'lat must be within [-90, 90]' using errcode = '22023';
  end if;
  if p_lon is null or p_lon < -180 or p_lon > 180 or p_lon = 'NaN'::float8 then
    raise exception 'lon must be within [-180, 180]' using errcode = '22023';
  end if;
  if p_start is null or p_end is null or (p_end - p_start + 1) < 1 or (p_end - p_start + 1) > 14 then
    raise exception 'date range must span 1-14 days' using errcode = '22023';
  end if;
  if p_end > current_date - 5 then
    raise exception 'end date must be at least 5 days in the past (archive lag)' using errcode = '22023';
  end if;
  v_key := 'custom-' || left(md5(p_lat::text || ',' || p_lon::text || ',' || p_start::text || ',' || p_end::text), 10);
  select definition into v_def from public.scenarios where key = 'stockholm-winter';
  if v_def is null then
    raise exception 'base scenario stockholm-winter is missing' using errcode = 'P0002';
  end if;
  v_def := v_def
    || jsonb_build_object('key', v_key, 'name', p_name,
         'location', jsonb_build_object('name', p_location_name, 'lat', p_lat, 'lon', p_lon),
         'start_date', p_start::text, 'end_date', p_end::text, 'weather_fixture', null);
  insert into public.scenarios (key, name, location_name, lat, lon, start_date, end_date, definition)
  values (v_key, p_name, p_location_name, p_lat, p_lon, p_start, p_end, v_def)
  on conflict (key) do nothing;
  return v_key;
end $$;

-- RPCs: authenticated only (Supabase default privileges would otherwise expose them to anon).
revoke all on function public.request_run(uuid, text, text[], int, real) from public, anon;
revoke all on function public.stop_run(uuid) from public, anon;
revoke all on function public.inject_fault(uuid, text) from public, anon;
revoke all on function public.clear_fault(uuid, text) from public, anon;
revoke all on function public.create_scenario(text, text, double precision, double precision, date, date) from public, anon;
grant execute on function public.request_run(uuid, text, text[], int, real) to authenticated;
grant execute on function public.stop_run(uuid) to authenticated;
grant execute on function public.inject_fault(uuid, text) to authenticated;
grant execute on function public.clear_fault(uuid, text) to authenticated;
grant execute on function public.create_scenario(text, text, double precision, double precision, date, date) to authenticated;
