-- T010: device ingest RPCs (ARCH "Ingest RPC"). service_role only; called by the ingest edge function.

-- True iff the plaintext key hashes (sha256 hex) to a non-revoked site_device_keys row.
create or replace function public.device_key_valid(p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_key is not null and exists (
    select 1 from public.site_device_keys k
     where k.key_sha256 = encode(extensions.digest(p_key, 'sha256'), 'hex') and k.revoked_at is null);
$$;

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
      tower_fan_kwh_cum double precision, comfort_min_cum int, minutes_cum int)
  ), ins as (
    insert into public.readings (
      run_id, site_id, sim_time, it_kw, inference_kw, training_kw,
      q_gh_kw, q_dry_kw, q_tower_kw, q_backup_kw, q_sun_kw, q_vent_kw,
      gh_temp_c, t_out_c, sw_wm2, vent_frac, gh_pump_ok, jobs_running, jobs_waiting,
      applied_command_id, faults_active,
      it_kwh_cum, gh_kwh_cum, dry_kwh_cum, tower_kwh_cum, backup_heat_kwh_cum, gas_kwh_cum, water_l_cum,
      gh_pump_kwh_cum, dry_fan_kwh_cum, tower_fan_kwh_cum, comfort_min_cum, minutes_cum)
    select v_run.id, v_run.site_id, s.sim_time, s.it_kw, s.inference_kw, s.training_kw,
      s.q_gh_kw, s.q_dry_kw, s.q_tower_kw, s.q_backup_kw, s.q_sun_kw, s.q_vent_kw,
      s.gh_temp_c, s.t_out_c, s.sw_wm2, s.vent_frac, s.gh_pump_ok, s.jobs_running, s.jobs_waiting,
      s.applied_command_id, coalesce(s.faults_active, '{}'),
      s.it_kwh_cum, s.gh_kwh_cum, s.dry_kwh_cum, s.tower_kwh_cum, s.backup_heat_kwh_cum, s.gas_kwh_cum, s.water_l_cum,
      s.gh_pump_kwh_cum, s.dry_fan_kwh_cum, s.tower_fan_kwh_cum, s.comfort_min_cum, s.minutes_cum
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

-- Supabase default privileges grant execute to anon/authenticated on new functions: service_role only.
revoke all on function public.device_key_valid(text) from public, anon, authenticated;
revoke all on function public.device_ingest(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.device_key_valid(text) to service_role;
grant execute on function public.device_ingest(text, uuid, jsonb) to service_role;
