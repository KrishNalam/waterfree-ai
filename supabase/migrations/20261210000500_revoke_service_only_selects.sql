-- T035: site_device_keys and rollup_state are service-only. RLS with no policy already hid every row from
-- `authenticated`, but the table-level SELECT grant was needless exposure (and leaked the tables into PostgREST types).
-- anon already has nothing. postgres / service_role (and the SECURITY DEFINER functions) are unaffected.
revoke select on public.site_device_keys, public.rollup_state from authenticated;
