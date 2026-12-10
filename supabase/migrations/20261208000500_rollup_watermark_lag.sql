-- T017: rollup watermark lag.
-- readings.received_at defaults to now(), which is the transaction START time. A batch whose transaction started
-- before a cron tick but commits after it is invisible to that tick. The old watermark (max(received_at) of committed
-- rows) could already sit above such a batch's received_at, so its hourly buckets were never rolled up.
-- Fix: only consider rows with received_at <= now() - 30 s (cutoff) and advance the watermark to the cutoff itself,
-- never to max(received_at). A batch is therefore picked up by a later tick as long as its transaction commits
-- within 30 s of starting. Trade-off: live dashboards see hourly rollups >= 30 s late (the cron runs every minute
-- anyway). Hourly buckets are still recomputed from raw readings, so they sum to run totals and re-runs are idempotent.
create or replace function public.rollup_readings() returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_wm timestamptz;
  v_cutoff timestamptz := now() - interval '30 seconds';
  v_n int;
begin
  insert into public.rollup_state (id) values (1) on conflict (id) do nothing;
  select last_received_at into v_wm from public.rollup_state where id = 1 for update;
  if v_cutoff <= v_wm then
    return 0;
  end if;

  with dirty as (
    select distinct run_id, date_trunc('hour', sim_time, 'UTC') as hour
      from public.readings
     where received_at > v_wm and received_at <= v_cutoff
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

  update public.rollup_state set last_received_at = v_cutoff where id = 1;
  return v_n;
end;
$$;
revoke all on function public.rollup_readings() from public, anon, authenticated;
