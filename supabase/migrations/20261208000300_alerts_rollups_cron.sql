-- T009: alert triggers (gh_out_of_band, fault_active), hourly rollups + pg_cron, run_summary.
-- Semantics mirror dccore.alerts.AlertTracker.on_reading (parity checked by tests/test_alert_parity.py).
-- The rollup_state row (id=1) is inserted by seed.sql; rollup_readings() upserts it defensively.

create extension if not exists pg_cron with schema pg_catalog;

-- ------------------------------------------------------------------ alert triggers
create or replace function public.alerts_on_reading() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_low  real;
  v_high real;
begin
  -- gh_out_of_band: null temperature -> no change
  if new.gh_temp_c is not null then
    select s.band_low_c, s.band_high_c into v_low, v_high from public.sites s where s.id = new.site_id;
    if new.gh_temp_c < v_low or new.gh_temp_c > v_high then
      insert into public.alerts (run_id, site_id, kind, severity, message, source, opened_sim_time)
      values (new.run_id, new.site_id, 'gh_out_of_band', 'warning',
              format('Greenhouse %s °C outside comfort band [%s, %s] °C',
                     to_char(round(new.gh_temp_c::numeric, 1), 'FM990.0'),
                     to_char(round(v_low::numeric, 1), 'FM990.0'),
                     to_char(round(v_high::numeric, 1), 'FM990.0')),
              'db', new.sim_time)
      on conflict (run_id, kind) where resolved_sim_time is null do nothing;
    else
      update public.alerts a
         set resolved_sim_time = new.sim_time
       where a.run_id = new.run_id and a.kind = 'gh_out_of_band' and a.resolved_sim_time is null;
    end if;
  end if;

  -- fault_active
  if cardinality(new.faults_active) > 0 then
    insert into public.alerts (run_id, site_id, kind, severity, message, source, opened_sim_time)
    values (new.run_id, new.site_id, 'fault_active', 'critical',
            'Fault active: ' || array_to_string(new.faults_active, ', '), 'db', new.sim_time)
    on conflict (run_id, kind) where resolved_sim_time is null do nothing;
  else
    update public.alerts a
       set resolved_sim_time = new.sim_time
     where a.run_id = new.run_id and a.kind = 'fault_active' and a.resolved_sim_time is null;
  end if;
  return null;
end;
$$;
revoke all on function public.alerts_on_reading() from public, anon, authenticated;

drop trigger if exists readings_alerts on public.readings;
create trigger readings_alerts after insert on public.readings
  for each row execute function public.alerts_on_reading();

-- ------------------------------------------------------------------ hourly rollups
-- Recomputes every (run, UTC hour) bucket holding a reading received after the watermark. Water/gas are the
-- delta of the cumulative meters over the hour: last cum in the hour minus the last cum before it (0 at run start).
create or replace function public.rollup_readings() returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_wm timestamptz;
  v_max timestamptz;
  v_n int;
begin
  insert into public.rollup_state (id) values (1) on conflict (id) do nothing;
  select last_received_at into v_wm from public.rollup_state where id = 1 for update;
  select max(received_at) into v_max from public.readings where received_at > v_wm;
  if v_max is null then
    return 0;
  end if;

  with dirty as (
    select distinct run_id, date_trunc('hour', sim_time, 'UTC') as hour
      from public.readings
     where received_at > v_wm and received_at <= v_max
  ), agg as (
    select d.run_id, max(r.site_id::text)::uuid as site_id, d.hour, count(*)::int as n,
           avg(r.it_kw) as it_kw_avg, avg(r.q_gh_kw) as q_gh_kw_avg, avg(r.q_dry_kw) as q_dry_kw_avg,
           avg(r.q_tower_kw) as q_tower_kw_avg, avg(r.q_backup_kw) as q_backup_kw_avg,
           avg(r.gh_temp_c) as gh_temp_c_avg, min(r.gh_temp_c) as gh_temp_c_min, max(r.gh_temp_c) as gh_temp_c_max,
           avg(r.t_out_c) as t_out_c_avg, avg(r.sw_wm2) as sw_wm2_avg,
           (array_agg(r.water_l_cum order by r.sim_time desc))[1] as water_end,
           (array_agg(r.gas_kwh_cum order by r.sim_time desc))[1] as gas_end
      from dirty d
      join public.readings r
        on r.run_id = d.run_id and r.sim_time >= d.hour and r.sim_time < d.hour + interval '1 hour'
     group by d.run_id, d.hour
  ), ins as (
    insert into public.readings_hourly as h (run_id, site_id, hour, n, it_kw_avg, q_gh_kw_avg, q_dry_kw_avg,
        q_tower_kw_avg, q_backup_kw_avg, gh_temp_c_avg, gh_temp_c_min, gh_temp_c_max, t_out_c_avg, sw_wm2_avg,
        water_l, gas_kwh, updated_at)
    select a.run_id, a.site_id, a.hour, a.n, a.it_kw_avg, a.q_gh_kw_avg, a.q_dry_kw_avg, a.q_tower_kw_avg,
           a.q_backup_kw_avg, a.gh_temp_c_avg, a.gh_temp_c_min, a.gh_temp_c_max, a.t_out_c_avg, a.sw_wm2_avg,
           a.water_end - coalesce(p.water_l_cum, 0), a.gas_end - coalesce(p.gas_kwh_cum, 0), now()
      from agg a
      left join lateral (
        select pr.water_l_cum, pr.gas_kwh_cum from public.readings pr
         where pr.run_id = a.run_id and pr.sim_time < a.hour
         order by pr.sim_time desc limit 1) p on true
    on conflict (run_id, hour) do update set
      site_id = excluded.site_id, n = excluded.n, it_kw_avg = excluded.it_kw_avg,
      q_gh_kw_avg = excluded.q_gh_kw_avg, q_dry_kw_avg = excluded.q_dry_kw_avg,
      q_tower_kw_avg = excluded.q_tower_kw_avg, q_backup_kw_avg = excluded.q_backup_kw_avg,
      gh_temp_c_avg = excluded.gh_temp_c_avg, gh_temp_c_min = excluded.gh_temp_c_min,
      gh_temp_c_max = excluded.gh_temp_c_max, t_out_c_avg = excluded.t_out_c_avg,
      sw_wm2_avg = excluded.sw_wm2_avg, water_l = excluded.water_l, gas_kwh = excluded.gas_kwh,
      updated_at = excluded.updated_at
    returning 1
  )
  select count(*)::int into v_n from ins;

  update public.rollup_state set last_received_at = v_max where id = 1;
  return v_n;
end;
$$;
revoke all on function public.rollup_readings() from public, anon, authenticated;

select cron.schedule('rollup-readings', '* * * * *', 'select public.rollup_readings()');

-- ------------------------------------------------------------------ run_summary (security invoker: RLS applies)
-- Same formulas as the batch summary, from the last reading's cumulative meters + runs.constants.
-- Returns null when the run does not exist or is not visible to the caller.
create or replace function public.run_summary(p_run uuid) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  r public.runs;
  l public.readings;
  wf float8;
  co2 float8;
  has_reading boolean;
  v_it float8; v_gh float8; v_dry float8; v_tower float8; v_backup float8; v_gas float8; v_water float8;
  v_pump float8; v_fan float8; v_tfan float8; v_minutes int; v_pct float8;
begin
  select * into r from public.runs where id = p_run;
  if not found then
    return null;
  end if;
  select * into l from public.readings where run_id = p_run order by sim_time desc limit 1;
  has_reading := found;
  wf := (r.constants ->> 'WATER_FACTOR_L_PER_KWH')::float8;
  co2 := (r.constants ->> 'GAS_CO2_KG_PER_KWH')::float8;
  if has_reading then
    v_it := l.it_kwh_cum; v_gh := l.gh_kwh_cum; v_dry := l.dry_kwh_cum; v_tower := l.tower_kwh_cum;
    v_backup := l.backup_heat_kwh_cum; v_gas := l.gas_kwh_cum; v_water := l.water_l_cum;
    v_pump := l.gh_pump_kwh_cum; v_fan := l.dry_fan_kwh_cum; v_tfan := l.tower_fan_kwh_cum;
    v_minutes := l.minutes_cum;
    v_pct := case when l.minutes_cum > 0 then 100.0 * l.comfort_min_cum / l.minutes_cum else 0 end;
  else
    v_it := 0; v_gh := 0; v_dry := 0; v_tower := 0; v_backup := 0; v_gas := 0; v_water := 0;
    v_pump := 0; v_fan := 0; v_tfan := 0; v_minutes := 0; v_pct := 0;
    wf := coalesce(wf, 0); co2 := coalesce(co2, 0);
  end if;
  return jsonb_build_object(
    'run_id', r.id, 'controller', r.controller, 'status', r.status, 'minutes', v_minutes,
    'energy_kwh', jsonb_build_object('it', v_it, 'greenhouse', v_gh, 'dry_cooler', v_dry,
                                     'tower', v_tower, 'backup_heat', v_backup),
    'gas_kwh', v_gas,
    'co2_gas_kg_estimate', v_gas * co2,
    'water_l', jsonb_build_object('tower', v_water, 'baseline_equivalent', v_it * wf,
                                  'saved_total', v_it * wf - v_water,
                                  'saved_greenhouse', v_gh * wf, 'saved_dry_cooler', v_dry * wf),
    'aux_electricity_kwh', jsonb_build_object('gh_pump', v_pump, 'dry_fan', v_fan, 'tower_fan', v_tfan,
                                              'total', v_pump + v_fan + v_tfan),
    'comfort', jsonb_build_object('pct_in_band', v_pct),
    'water_factor_l_per_kwh', wf);
end;
$$;
revoke all on function public.run_summary(uuid) from public, anon;
grant execute on function public.run_summary(uuid) to authenticated, service_role;
