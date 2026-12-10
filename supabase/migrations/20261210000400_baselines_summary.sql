-- T034: per-run shadow baseline (run_baselines), run_summary v2 (schema 2, optional "as of minute"), readings_series (bucketed series).

-- ------------------------------------------------------------------ run_baselines (written by the runner as service role)
-- element i+1 (1-based) = value after i * step_min sim-minutes; element 1 = 0.
create table public.run_baselines (
  run_id uuid primary key references public.runs on delete cascade,
  site_id uuid not null references public.sites on delete cascade,
  step_min int not null check (step_min > 0),
  it_kwh_cum float8[] not null,
  gas_kwh_cum float8[] not null,
  aux_kwh_cum float8[] not null,
  water_l_cum float8[] not null,
  created_at timestamptz not null default now());

alter table public.run_baselines enable row level security;
create policy run_baselines_select on public.run_baselines for select to authenticated
  using (public.is_site_member(site_id));
-- no write policies; not in the realtime publication.
revoke all on public.run_baselines from anon;
revoke insert, update, delete, truncate, references, trigger on public.run_baselines from authenticated;

-- ------------------------------------------------------------------ run_summary v2 (security invoker: RLS applies)
drop function public.run_summary(uuid);
create function public.run_summary(p_run uuid, p_until_minute int default null) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  r public.runs;
  l public.readings;
  b public.run_baselines;
  has_reading boolean;
  wf float8; gas_co2 float8; grid_co2 float8; cap float8;
  v_it float8 := 0; v_gh float8 := 0; v_dry float8 := 0; v_tower float8 := 0; v_backup float8 := 0;
  v_gas float8 := 0; v_water float8 := 0; v_pump float8 := 0; v_fan float8 := 0; v_tfan float8 := 0;
  v_minutes int := 0; v_pct float8 := 0; v_tank_in float8 := 0; v_tank_out float8 := 0; v_soc float8 := 0;
  v_missed int := 0; v_deferred_min int := 0; v_sim_time text := null;
  v_saved_total float8; v_saved_gh float8; v_saved_tank float8;
  v_base jsonb := null; v_aux_total float8;
  v_gas_avoided float8 := null; v_aux_extra float8 := null; v_net float8 := null;
  pos float8; lo int; frac float8; n int;
  base_gas float8; base_aux float8; base_water float8;
begin
  select * into r from public.runs where id = p_run;
  if not found then
    return null;
  end if;
  select * into l from public.readings x
   where x.run_id = p_run and (p_until_minute is null or x.minutes_cum <= p_until_minute)
   order by x.sim_time desc limit 1;
  has_reading := found;
  wf := (r.constants ->> 'WATER_FACTOR_L_PER_KWH')::float8;
  gas_co2 := (r.constants ->> 'GAS_CO2_KG_PER_KWH')::float8;
  grid_co2 := (r.constants ->> 'GRID_CO2_KG_PER_KWH')::float8;
  cap := coalesce((r.site_config ->> 'tank_capacity_kwh')::float8,
                  (select s.tank_capacity_kwh::float8 from public.sites s where s.id = r.site_id));
  if has_reading then
    v_it := l.it_kwh_cum; v_gh := l.gh_kwh_cum; v_dry := l.dry_kwh_cum; v_tower := l.tower_kwh_cum;
    v_backup := l.backup_heat_kwh_cum; v_gas := l.gas_kwh_cum; v_water := l.water_l_cum;
    v_pump := l.gh_pump_kwh_cum; v_fan := l.dry_fan_kwh_cum; v_tfan := l.tower_fan_kwh_cum;
    v_minutes := l.minutes_cum;
    v_pct := case when l.minutes_cum > 0 then 100.0 * l.comfort_min_cum / l.minutes_cum else 0 end;
    v_tank_in := l.tank_in_kwh_cum; v_tank_out := l.tank_out_kwh_cum; v_soc := l.tank_soc_kwh;
    v_missed := l.jobs_missed_cum; v_deferred_min := l.jobs_deferred_min_cum;
    v_sim_time := to_char(l.sim_time at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  else
    wf := coalesce(wf, 0); gas_co2 := coalesce(gas_co2, 0);
  end if;
  v_aux_total := v_pump + v_fan + v_tfan;
  v_saved_total := v_it * wf - v_water;
  v_saved_gh := v_gh * wf;
  v_saved_tank := v_tank_out * wf;

  if has_reading then
    select * into b from public.run_baselines where run_id = p_run;
    if found then
      n := coalesce(array_length(b.gas_kwh_cum, 1), 0);
      if n > 0 then
        pos := l.minutes_cum::float8 / b.step_min;
        lo := floor(pos)::int;
        if lo + 1 >= n then   -- clamp to the last element
          base_gas := b.gas_kwh_cum[n]; base_aux := b.aux_kwh_cum[n]; base_water := b.water_l_cum[n];
        else
          frac := pos - lo;
          base_gas := b.gas_kwh_cum[lo + 1] + frac * (b.gas_kwh_cum[lo + 2] - b.gas_kwh_cum[lo + 1]);
          base_aux := b.aux_kwh_cum[lo + 1] + frac * (b.aux_kwh_cum[lo + 2] - b.aux_kwh_cum[lo + 1]);
          base_water := b.water_l_cum[lo + 1] + frac * (b.water_l_cum[lo + 2] - b.water_l_cum[lo + 1]);
        end if;
        v_base := jsonb_build_object('gas_kwh', base_gas, 'aux_electricity_kwh', base_aux, 'water_l', base_water);
        v_gas_avoided := base_gas - v_gas;
        v_aux_extra := v_aux_total - base_aux;
        v_net := v_gas_avoided * gas_co2 - v_aux_extra * grid_co2;   -- null when GRID constant is missing
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'schema', 2,
    'run_id', r.id, 'controller', r.controller, 'status', r.status, 'minutes', v_minutes,
    'sim_time', v_sim_time, 'horizon_min', r.horizon_min,
    'energy_kwh', jsonb_build_object('it', v_it, 'greenhouse', v_gh, 'dry_cooler', v_dry,
                                     'tower', v_tower, 'backup_heat', v_backup,
                                     'tank_in', v_tank_in, 'tank_out', v_tank_out),
    'gas_kwh', v_gas,
    'co2_gas_kg_estimate', v_gas * gas_co2,
    'water_l', jsonb_build_object('tower', v_water, 'baseline_equivalent', v_it * wf,
                                  'saved_total', v_saved_total,
                                  'saved_greenhouse', v_saved_gh,
                                  'saved_tank', v_saved_tank,
                                  'saved_dry_cooler', v_saved_total - v_saved_gh - v_saved_tank),
    'aux_electricity_kwh', jsonb_build_object('gh_pump', v_pump, 'dry_fan', v_fan, 'tower_fan', v_tfan,
                                              'total', v_aux_total),
    'comfort', jsonb_build_object('pct_in_band', v_pct),
    'water_factor_l_per_kwh', wf,
    'tank', jsonb_build_object('soc_kwh', v_soc, 'capacity_kwh', cap),
    'baseline', v_base,
    'gas_avoided_kwh', v_gas_avoided,
    'aux_extra_kwh', v_aux_extra,
    'co2_net_avoided_kg', v_net,
    'grid_co2_kg_per_kwh', grid_co2,
    'training', jsonb_build_object('jobs_missed', v_missed, 'deferred_job_hours', v_deferred_min / 60.0));
end;
$$;
revoke all on function public.run_summary(uuid, int) from public, anon;
grant execute on function public.run_summary(uuid, int) to authenticated, service_role;

-- ------------------------------------------------------------------ readings_series (console side panels)
create function public.readings_series(p_run uuid, p_from timestamptz, p_to timestamptz, p_bucket_min int)
  returns table (bucket timestamptz, n int, it_kw real, inference_kw real, training_kw real, q_gh_kw real,
    q_tank_in_kw real, q_tank_out_kw real, q_dry_kw real, q_tower_kw real, q_backup_kw real, q_sun_kw real,
    q_vent_kw real, gh_temp_c real, gh_temp_min_c real, gh_temp_max_c real, t_out_c real, sw_wm2 real,
    vent_frac real, tank_soc_kwh real, it_kwh_cum float8, water_l_cum float8, gas_kwh_cum float8)
language plpgsql stable security invoker set search_path = '' as $$
#variable_conflict use_column
declare
  v_origin timestamptz;
  v_found boolean;
begin
  if p_bucket_min is null or p_bucket_min < 1 or p_bucket_min > 60 then
    raise exception 'p_bucket_min must be between 1 and 60' using errcode = '22023';
  end if;
  if p_from is null or p_to is null or p_to <= p_from then
    raise exception 'p_to must be after p_from' using errcode = '22023';
  end if;
  if p_to - p_from > interval '8 days' then
    raise exception 'range must not exceed 8 days' using errcode = '22023';
  end if;
  select coalesce(ru.sim_start, date_trunc('day', p_from)), true into v_origin, v_found
    from public.runs ru where ru.id = p_run;
  if v_found is not true then
    return;
  end if;
  return query
  select date_bin(make_interval(mins => p_bucket_min), rd.sim_time, v_origin) as bucket,
         count(*)::int,
         avg(rd.it_kw)::real, avg(rd.inference_kw)::real, avg(rd.training_kw)::real, avg(rd.q_gh_kw)::real,
         avg(rd.q_tank_in_kw)::real, avg(rd.q_tank_out_kw)::real, avg(rd.q_dry_kw)::real, avg(rd.q_tower_kw)::real,
         avg(rd.q_backup_kw)::real, avg(rd.q_sun_kw)::real, avg(rd.q_vent_kw)::real,
         avg(rd.gh_temp_c)::real, min(rd.gh_temp_c)::real, max(rd.gh_temp_c)::real,
         avg(rd.t_out_c)::real, avg(rd.sw_wm2)::real, avg(rd.vent_frac)::real,
         (array_agg(rd.tank_soc_kwh order by rd.sim_time desc))[1],
         (array_agg(rd.it_kwh_cum order by rd.sim_time desc))[1],
         (array_agg(rd.water_l_cum order by rd.sim_time desc))[1],
         (array_agg(rd.gas_kwh_cum order by rd.sim_time desc))[1]
    from public.readings rd
   where rd.run_id = p_run and rd.sim_time >= p_from and rd.sim_time < p_to
   group by 1
   order by 1;
end;
$$;
revoke all on function public.readings_series(uuid, timestamptz, timestamptz, int) from public, anon;
grant execute on function public.readings_series(uuid, timestamptz, timestamptz, int) to authenticated, service_role;
