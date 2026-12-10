-- T021: scope custom scenarios to the creating site.
-- scenarios.site_id null = bundled/global (stockholm-*); otherwise visible only to members of that site.
-- dc CLI / runner never create scenarios through create_scenario (the runner reads scenarios as the DB owner), so no CLI change is needed;
-- scenarios inserted directly (e.g. by tests) keep site_id null = global.

alter table public.scenarios add column site_id uuid null references public.sites on delete cascade;
create index scenarios_site_id_idx on public.scenarios (site_id) where site_id is not null;

-- Legacy custom rows: attribute them to the site that used them (only when exactly one site did).
update public.scenarios s
   set site_id = u.site_id
  from (select scenario_key, (array_agg(distinct site_id))[1] as site_id
          from public.runs group by scenario_key having count(distinct site_id) = 1) u
 where s.key = u.scenario_key and s.key like 'custom-%' and s.site_id is null;

drop policy scenarios_select on public.scenarios;
create policy scenarios_select on public.scenarios for select to authenticated
  using (site_id is null or public.is_site_member(site_id));

drop function public.create_scenario(text, text, double precision, double precision, date, date);

create function public.create_scenario(p_name text, p_location_name text, p_lat double precision, p_lon double precision,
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
  if p_site is null or not public.is_site_member(p_site) then
    raise exception 'not a member of this site' using errcode = '42501';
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

revoke all on function public.create_scenario(text, text, double precision, double precision, date, date, uuid) from public, anon;
grant execute on function public.create_scenario(text, text, double precision, double precision, date, date, uuid) to authenticated;

-- request_run is SECURITY DEFINER (bypasses RLS), so it must itself refuse scenarios the caller cannot see.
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
  if not exists (select 1 from public.scenarios s
                  where s.key = p_scenario_key and (s.site_id is null or public.is_site_member(s.site_id))) then
    raise exception 'unknown scenario' using errcode = '42501';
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

revoke all on function public.request_run(uuid, text, text[], int, real) from public, anon;
grant execute on function public.request_run(uuid, text, text[], int, real) to authenticated;
