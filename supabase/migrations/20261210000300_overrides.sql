-- T033: live operator overrides (M2-8) + operator-only write RPCs (Gate-2 decision 7).

-- helper: operator (not merely viewer) membership
create function public.is_site_operator(p_site uuid) returns boolean
  language sql stable security definer set search_path = ''
  as $$ select exists (select 1 from public.site_members where site_id = p_site and user_id = auth.uid() and role = 'operator') $$;
revoke all on function public.is_site_operator(uuid) from public, anon;
grant execute on function public.is_site_operator(uuid) to authenticated;

create table public.operator_overrides (
  id bigint generated always as identity primary key,
  run_id uuid not null references public.runs on delete cascade,
  site_id uuid not null references public.sites on delete cascade,
  param text not null check (param in ('heating_setpoint_c', 'gh_max_kw', 'dry_max_kw')),
  value real not null,
  created_by uuid references auth.users,
  created_at timestamptz not null default now(),
  applied_sim_time timestamptz,                                          -- written only by the controller (service role)
  applied_decision_id bigint references public.decisions on delete set null
);
create index operator_overrides_run_id_idx on public.operator_overrides (run_id, id desc);

alter table public.operator_overrides enable row level security;
create policy operator_overrides_select on public.operator_overrides for select to authenticated
  using (public.is_site_member(site_id));
revoke all on public.operator_overrides from anon;
revoke insert, update, delete, truncate, references, trigger on public.operator_overrides from authenticated;

alter publication supabase_realtime add table public.operator_overrides;

-- set_override: check order 42501 -> 55000 -> 22023
create function public.set_override(p_run uuid, p_param text, p_value real) returns bigint
  language plpgsql security definer set search_path = ''
as $$
declare
  v_site uuid;
  v_status text;
  v_gh real;
  v_dry real;
  v_max real;
  v_id bigint;
begin
  select site_id, status into v_site, v_status from public.runs where id = p_run;
  if v_site is null or auth.uid() is null or not public.is_site_operator(v_site) then
    raise exception 'not an operator of this run''s site' using errcode = '42501';
  end if;
  if v_status not in ('requested', 'running') then
    raise exception 'run is not requested or running' using errcode = '55000';
  end if;
  if p_param is null or p_param not in ('heating_setpoint_c', 'gh_max_kw', 'dry_max_kw') then
    raise exception 'unknown override parameter' using errcode = '22023';
  end if;
  if p_value is null or p_value = 'NaN'::real or p_value = 'Infinity'::real or p_value = '-Infinity'::real then
    raise exception 'override value must be a finite number' using errcode = '22023';
  end if;
  select gh_loop_capacity_kw, dry_max_kw into v_gh, v_dry from public.sites where id = v_site;
  if p_param = 'heating_setpoint_c' then
    if p_value < 14 or p_value > 22 then
      raise exception 'heating_setpoint_c must be within [14, 22]' using errcode = '22023';
    end if;
  else
    v_max := case p_param when 'gh_max_kw' then v_gh else v_dry end;
    if p_value < 0 or p_value > v_max then
      raise exception '% must be within [0, %]', p_param, v_max using errcode = '22023';
    end if;
  end if;
  insert into public.operator_overrides (run_id, site_id, param, value, created_by)
  values (p_run, v_site, p_param, p_value, auth.uid())
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.set_override(uuid, text, real) from public, anon;
grant execute on function public.set_override(uuid, text, real) to authenticated;

-- viewer fix: write RPCs require operator (CREATE OR REPLACE; only the membership check changes)
create or replace function public.request_run(p_site uuid, p_scenario_key text, p_controllers text[], p_seed int, p_speed real default 24)
  returns setof uuid
  language plpgsql security definer set search_path = ''
as $$
declare
  v_group uuid;
  v_id uuid;
  v_ctl text;
  v_n int := coalesce(cardinality(p_controllers), 0);
begin
  if auth.uid() is null or not public.is_site_operator(p_site) then
    raise exception 'not an operator of this site' using errcode = '42501';
  end if;
  if v_n < 1 or v_n > 3 then
    raise exception 'p_controllers must have 1-3 items' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(p_controllers) c where c is null or c not in ('none', 'rule', 'mpc'))
     or (select count(distinct c) from unnest(p_controllers) c) <> v_n then
    raise exception 'p_controllers must be distinct values from {none, rule, mpc}' using errcode = '22023';
  end if;
  if not exists (select 1 from public.scenarios s
                  where s.key = p_scenario_key and (s.site_id is null or public.is_site_member(s.site_id))) then
    raise exception 'unknown scenario' using errcode = '42501';
  end if;
  if v_n >= 2 then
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

create or replace function public.stop_run(p_run uuid) returns void
  language plpgsql security definer set search_path = ''
as $$
declare v_site uuid;
begin
  select site_id into v_site from public.runs where id = p_run;
  if v_site is null or auth.uid() is null or not public.is_site_operator(v_site) then
    raise exception 'not an operator of this run''s site' using errcode = '42501';
  end if;
  update public.runs set status = 'stopped', finished_at = now()
   where id = p_run and status in ('requested', 'running');
end $$;

create or replace function public.inject_fault(p_run uuid, p_kind text) returns bigint
  language plpgsql security definer set search_path = ''
as $$
declare v_site uuid; v_id bigint;
begin
  select site_id into v_site from public.runs where id = p_run;
  if v_site is null or auth.uid() is null or not public.is_site_operator(v_site) then
    raise exception 'not an operator of this run''s site' using errcode = '42501';
  end if;
  insert into public.faults (run_id, site_id, kind, created_by)
  values (p_run, v_site, p_kind, auth.uid())
  returning id into v_id;      -- duplicate active fault -> unique_violation
  return v_id;
end $$;

create or replace function public.clear_fault(p_run uuid, p_kind text) returns void
  language plpgsql security definer set search_path = ''
as $$
declare v_site uuid;
begin
  select site_id into v_site from public.runs where id = p_run;
  if v_site is null or auth.uid() is null or not public.is_site_operator(v_site) then
    raise exception 'not an operator of this run''s site' using errcode = '42501';
  end if;
  update public.faults set cleared_at = now()
   where run_id = p_run and kind = p_kind and cleared_at is null;
end $$;

create or replace function public.create_scenario(p_name text, p_location_name text, p_lat double precision, p_lon double precision,
                                                  p_start date, p_end date, p_site uuid)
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
  if p_site is null or not public.is_site_operator(p_site) then
    raise exception 'not an operator of this site' using errcode = '42501';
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
  v_key := 'custom-' || left(md5(p_site::text || ',' || p_lat::text || ',' || p_lon::text || ',' || p_start::text || ',' || p_end::text), 10);
  select definition into v_def from public.scenarios where key = 'stockholm-winter';
  if v_def is null then
    raise exception 'base scenario stockholm-winter is missing' using errcode = 'P0002';
  end if;
  v_def := v_def
    || jsonb_build_object('key', v_key, 'name', p_name,
         'location', jsonb_build_object('name', p_location_name, 'lat', p_lat, 'lon', p_lon),
         'start_date', p_start::text, 'end_date', p_end::text, 'weather_fixture', null);
  insert into public.scenarios (key, name, location_name, lat, lon, start_date, end_date, definition, site_id)
  values (v_key, p_name, p_location_name, p_lat, p_lon, p_start, p_end, v_def, p_site)
  on conflict (key) do nothing;
  if not exists (select 1 from public.scenarios where key = v_key and site_id = p_site) then
    raise exception 'scenario key belongs to another site' using errcode = '42501';
  end if;
  return v_key;
end $$;

-- grants restated for safety (CREATE OR REPLACE preserves them)
revoke all on function public.request_run(uuid, text, text[], int, real) from public, anon;
revoke all on function public.stop_run(uuid) from public, anon;
revoke all on function public.inject_fault(uuid, text) from public, anon;
revoke all on function public.clear_fault(uuid, text) from public, anon;
revoke all on function public.create_scenario(text, text, double precision, double precision, date, date, uuid) from public, anon;
grant execute on function public.request_run(uuid, text, text[], int, real) to authenticated;
grant execute on function public.stop_run(uuid) to authenticated;
grant execute on function public.inject_fault(uuid, text) to authenticated;
grant execute on function public.clear_fault(uuid, text) to authenticated;
grant execute on function public.create_scenario(text, text, double precision, double precision, date, date, uuid) to authenticated;
