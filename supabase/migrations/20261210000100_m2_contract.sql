-- T024: M2 DB/ingest contract (ARCH "M2 data model -> 000100"). Never edit merged migrations; this one ALTERs / replaces.

alter table public.sites add column it_capacity_kw real not null default 1000 check (it_capacity_kw > 0),
  add column gh_loop_capacity_kw real not null default 900 check (gh_loop_capacity_kw >= 0),
  add column dry_max_kw real not null default 600 check (dry_max_kw >= 0),
  add column boiler_capacity_kw real not null default 1200 check (boiler_capacity_kw >= 0),
  add column tank_capacity_kwh real not null default 5232.5 check (tank_capacity_kwh >= 0),
  add column tank_max_kw real not null default 900 check (tank_max_kw >= 0);

alter table public.readings add column q_tank_in_kw real not null default 0, add column q_tank_out_kw real not null default 0,
  add column tank_soc_kwh real not null default 0, add column tank_in_kwh_cum double precision not null default 0,
  add column tank_out_kwh_cum double precision not null default 0, add column boiler_setpoint_c real,
  add column training_backlog_kwh real not null default 0, add column training_min_slack_min int not null default 1440,
  add column jobs_deferred_min_cum int not null default 0, add column jobs_missed_cum int not null default 0;

alter table public.commands add column boiler_setpoint_c real,
  add column tank_charge_kw real not null default 0 check (tank_charge_kw >= 0),
  add column tank_discharge_kw real not null default 0 check (tank_discharge_kw >= 0),
  add constraint commands_tank_one_way check (not (tank_charge_kw > 0 and tank_discharge_kw > 0)),
  add constraint commands_controller_check check (controller in ('none','rule','mpc'));

alter table public.decisions add column reason_codes text[] not null default '{}', add column override_applied boolean not null default false,
  add column plan jsonb, add constraint decisions_controller_check check (controller in ('none','rule','mpc'));

alter table public.runs drop constraint runs_controller_check,
  add constraint runs_controller_check check (controller in ('none','rule','mpc')),
  add column horizon_min int check (horizon_min > 0);      -- set by the runner at launch (progress bar)

-- device_ingest: the 10 new reading keys are optional (missing -> column default); command JSON gains 3 fields.
-- Returns {"status": 200|401|403|404|409, "inserted", "duplicates", "run_status", "command", "faults_active"}.
-- Check order: key (401) -> run exists (404) -> run belongs to key's site (403) -> run is running (409) -> insert.
create or replace function public.device_ingest(p_key text, p_run_id uuid, p_readings jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_site uuid;
  v_run public.runs;
  v_total int;
  v_inserted int;
  v_max timestamptz;
  v_cmd jsonb;
  v_faults jsonb;
begin
  select k.site_id into v_site
    from public.site_device_keys k
   where k.key_sha256 = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex') and k.revoked_at is null;
  if v_site is null then
    return jsonb_build_object('status', 401, 'inserted', 0, 'duplicates', 0, 'run_status', null,
                              'command', null, 'faults_active', '[]'::jsonb);
  end if;

  select * into v_run from public.runs where id = p_run_id;
  if not found then
    return jsonb_build_object('status', 404, 'inserted', 0, 'duplicates', 0, 'run_status', null,
                              'command', null, 'faults_active', '[]'::jsonb);
  end if;
  if v_run.site_id <> v_site then
    return jsonb_build_object('status', 403, 'inserted', 0, 'duplicates', 0, 'run_status', null,
                              'command', null, 'faults_active', '[]'::jsonb);
  end if;
  if v_run.status <> 'running' then
    return jsonb_build_object('status', 409, 'inserted', 0, 'duplicates', 0, 'run_status', v_run.status,
                              'command', null, 'faults_active', '[]'::jsonb);
  end if;

  with src as (
    select * from jsonb_to_recordset(p_readings) as r(
      sim_time timestamptz, it_kw real, inference_kw real, training_kw real,
      q_gh_kw real, q_dry_kw real, q_tower_kw real, q_backup_kw real, q_sun_kw real, q_vent_kw real,
      gh_temp_c real, t_out_c real, sw_wm2 real, vent_frac real, gh_pump_ok boolean,
      jobs_running int, jobs_waiting int, applied_command_id bigint, faults_active text[],
      it_kwh_cum double precision, gh_kwh_cum double precision, dry_kwh_cum double precision,
      tower_kwh_cum double precision, backup_heat_kwh_cum double precision, gas_kwh_cum double precision,
      water_l_cum double precision, gh_pump_kwh_cum double precision, dry_fan_kwh_cum double precision,
      tower_fan_kwh_cum double precision, comfort_min_cum int, minutes_cum int,
      q_tank_in_kw real, q_tank_out_kw real, tank_soc_kwh real, tank_in_kwh_cum double precision,
      tank_out_kwh_cum double precision, boiler_setpoint_c real, training_backlog_kwh real,
      training_min_slack_min int, jobs_deferred_min_cum int, jobs_missed_cum int)
  ), ins as (
    insert into public.readings (
      run_id, site_id, sim_time, it_kw, inference_kw, training_kw,
      q_gh_kw, q_dry_kw, q_tower_kw, q_backup_kw, q_sun_kw, q_vent_kw,
      gh_temp_c, t_out_c, sw_wm2, vent_frac, gh_pump_ok, jobs_running, jobs_waiting,
      applied_command_id, faults_active,
      it_kwh_cum, gh_kwh_cum, dry_kwh_cum, tower_kwh_cum, backup_heat_kwh_cum, gas_kwh_cum, water_l_cum,
      gh_pump_kwh_cum, dry_fan_kwh_cum, tower_fan_kwh_cum, comfort_min_cum, minutes_cum,
      q_tank_in_kw, q_tank_out_kw, tank_soc_kwh, tank_in_kwh_cum, tank_out_kwh_cum, boiler_setpoint_c,
      training_backlog_kwh, training_min_slack_min, jobs_deferred_min_cum, jobs_missed_cum)
    select v_run.id, v_run.site_id, s.sim_time, s.it_kw, s.inference_kw, s.training_kw,
      s.q_gh_kw, s.q_dry_kw, s.q_tower_kw, s.q_backup_kw, s.q_sun_kw, s.q_vent_kw,
      s.gh_temp_c, s.t_out_c, s.sw_wm2, s.vent_frac, s.gh_pump_ok, s.jobs_running, s.jobs_waiting,
      s.applied_command_id, coalesce(s.faults_active, '{}'),
      s.it_kwh_cum, s.gh_kwh_cum, s.dry_kwh_cum, s.tower_kwh_cum, s.backup_heat_kwh_cum, s.gas_kwh_cum, s.water_l_cum,
      s.gh_pump_kwh_cum, s.dry_fan_kwh_cum, s.tower_fan_kwh_cum, s.comfort_min_cum, s.minutes_cum,
      coalesce(s.q_tank_in_kw, 0), coalesce(s.q_tank_out_kw, 0), coalesce(s.tank_soc_kwh, 0),
      coalesce(s.tank_in_kwh_cum, 0), coalesce(s.tank_out_kwh_cum, 0), s.boiler_setpoint_c,
      coalesce(s.training_backlog_kwh, 0), coalesce(s.training_min_slack_min, 1440),
      coalesce(s.jobs_deferred_min_cum, 0), coalesce(s.jobs_missed_cum, 0)
      from src s
     order by s.sim_time                      -- the alert trigger is row-by-row: keep time order
    on conflict (run_id, sim_time) do nothing
    returning 1)
  select (select count(*) from src), (select count(*) from ins), (select max(sim_time) from src)
    into v_total, v_inserted, v_max;

  select jsonb_build_object(
           'id', c.id,
           'effective_sim_time', to_char(c.effective_sim_time at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'gh_max_kw', c.gh_max_kw, 'dry_max_kw', c.dry_max_kw, 'vent_frac', c.vent_frac,
           'defer_training', c.defer_training, 'safe_mode', c.safe_mode,
           'boiler_setpoint_c', c.boiler_setpoint_c, 'tank_charge_kw', c.tank_charge_kw, 'tank_discharge_kw', c.tank_discharge_kw,
           'reason', c.reason, 'reason_codes', to_jsonb(c.reason_codes))
    into v_cmd
    from public.commands c
   where c.run_id = v_run.id and c.effective_sim_time <= v_max
   order by c.effective_sim_time desc, c.id desc
   limit 1;

  select coalesce(jsonb_agg(f.kind order by f.kind), '[]'::jsonb) into v_faults
    from public.faults f where f.run_id = v_run.id and f.cleared_at is null;

  return jsonb_build_object('status', 200, 'inserted', v_inserted, 'duplicates', v_total - v_inserted,
                            'run_status', v_run.status, 'command', v_cmd, 'faults_active', v_faults);
end;
$$;

-- request_run: 1-3 distinct controllers from {none, rule, mpc}; >= 2 share one new compare_group. Keeps the T021 scenario check.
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

revoke all on function public.request_run(uuid, text, text[], int, real) from public, anon;
grant execute on function public.request_run(uuid, text, text[], int, real) to authenticated;
-- device_ingest keeps its grants (create or replace preserves them); restate for safety.
revoke all on function public.device_ingest(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.device_ingest(text, uuid, jsonb) to service_role;
