-- Water-saved leaderboard: each non-baseline run vs the 'none' run of its compare_group, at the same sim minute.
create or replace view public.run_leaderboard with (security_invoker = true) as
select r.id as run_id, r.compare_group, r.controller, r.status, r.scenario_key,
       s.name as scenario_name, s.location_name,
       l.minutes_cum, b.water_l_cum as none_water_l, l.water_l_cum as run_water_l,
       b.water_l_cum - l.water_l_cum as saved_l
  from public.runs r
  join public.runs n on n.compare_group = r.compare_group and n.controller = 'none'
  left join public.scenarios s on s.key = r.scenario_key
  cross join lateral (select x.minutes_cum, x.water_l_cum from public.readings x
                       where x.run_id = r.id order by x.sim_time desc limit 1) l
  cross join lateral (select y.water_l_cum from public.readings y
                       where y.run_id = n.id and y.minutes_cum <= l.minutes_cum
                       order by y.sim_time desc limit 1) b
 where r.controller <> 'none' and r.status in ('running','finished')
   and b.water_l_cum - l.water_l_cum > 0;
grant select on public.run_leaderboard to authenticated;
