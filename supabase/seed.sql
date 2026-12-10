-- T008 seed: local-only demo data (ARCH "Seeded demo data"). Secrets are also in scripts/dev.env.
-- demo-a keeps all sizing column defaults; demo-b shows per-site sizing (M2: smaller greenhouse/loop, no tank).
insert into public.sites (id, slug, name, lat, lon) values
  ('a0000000-0000-4000-8000-00000000000a', 'demo-a', 'Demo A — Stockholm', 59.3293, 18.0686);
insert into public.sites (id, slug, name, lat, lon, gh_floor_m2, gh_loop_capacity_kw, tank_capacity_kwh, tank_max_kw) values
  ('b0000000-0000-4000-8000-00000000000b', 'demo-b', 'Demo B — Uppsala', 59.8586, 17.6389, 2000, 500, 0, 0);

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change,
  email_change_token_current, phone_change, phone_change_token, reauthentication_token)
select '00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated', u.email,
  extensions.crypt(u.pw, extensions.gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
  '', '', '', '', '', '', '', ''
from (values
  ('a1111111-1111-4111-8111-111111111111'::uuid, 'demo-a@example.com', 'demo-a-password'),
  ('b2222222-2222-4222-8222-222222222222'::uuid, 'demo-b@example.com', 'demo-b-password')
) as u(id, email, pw);

insert into auth.identities (id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
select gen_random_uuid(), u.id::text, u.id,
  jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
  'email', now(), now(), now()
from (values
  ('a1111111-1111-4111-8111-111111111111'::uuid, 'demo-a@example.com'),
  ('b2222222-2222-4222-8222-222222222222'::uuid, 'demo-b@example.com')
) as u(id, email);

insert into public.site_members (site_id, user_id, role) values
  ('a0000000-0000-4000-8000-00000000000a', 'a1111111-1111-4111-8111-111111111111', 'operator'),
  ('b0000000-0000-4000-8000-00000000000b', 'b2222222-2222-4222-8222-222222222222', 'operator');

insert into public.site_device_keys (site_id, key_sha256, label) values
  ('a0000000-0000-4000-8000-00000000000a', encode(extensions.digest('dev-key-demo-a-local-only', 'sha256'), 'hex'), 'default'),
  ('b0000000-0000-4000-8000-00000000000b', encode(extensions.digest('dev-key-demo-b-local-only', 'sha256'), 'hex'), 'default');

-- definitions are identical to scenarios/*.json (tests/test_rls_http.py checks this); site_id null = bundled
insert into public.scenarios (key, name, location_name, lat, lon, start_date, end_date, definition) values
  ('stockholm-winter', 'Stockholm winter week (Jan 2024)', 'Stockholm', 59.3293, 18.0686, '2024-01-15', '2024-01-21',
   '{"key":"stockholm-winter","name":"Stockholm winter week (Jan 2024)","location":{"name":"Stockholm","lat":59.3293,"lon":18.0686},"start_date":"2024-01-15","end_date":"2024-01-21","weather_fixture":"stockholm_2024-01-15_2024-01-21.csv","faults":[],"grid_co2_kg_per_kwh":0.045}'::jsonb),
  ('stockholm-summer', 'Stockholm summer week (Jul 2024)', 'Stockholm', 59.3293, 18.0686, '2024-07-15', '2024-07-21',
   '{"key":"stockholm-summer","name":"Stockholm summer week (Jul 2024)","location":{"name":"Stockholm","lat":59.3293,"lon":18.0686},"start_date":"2024-07-15","end_date":"2024-07-21","weather_fixture":"stockholm_2024-07-15_2024-07-21.csv","faults":[],"grid_co2_kg_per_kwh":0.045}'::jsonb),
  ('madrid-winter', 'Madrid winter week (Jan 2024)', 'Madrid', 40.4168, -3.7038, '2024-01-15', '2024-01-21',
   '{"key":"madrid-winter","name":"Madrid winter week (Jan 2024)","location":{"name":"Madrid","lat":40.4168,"lon":-3.7038},"start_date":"2024-01-15","end_date":"2024-01-21","weather_fixture":"madrid_2024-01-15_2024-01-21.csv","faults":[],"grid_co2_kg_per_kwh":0.15}'::jsonb),
  ('madrid-summer', 'Madrid summer week (Jul 2024)', 'Madrid', 40.4168, -3.7038, '2024-07-15', '2024-07-21',
   '{"key":"madrid-summer","name":"Madrid summer week (Jul 2024)","location":{"name":"Madrid","lat":40.4168,"lon":-3.7038},"start_date":"2024-07-15","end_date":"2024-07-21","weather_fixture":"madrid_2024-07-15_2024-07-21.csv","faults":[],"grid_co2_kg_per_kwh":0.15}'::jsonb),
  ('phoenix-winter', 'Phoenix winter week (Jan 2024)', 'Phoenix', 33.4484, -112.074, '2024-01-15', '2024-01-21',
   '{"key":"phoenix-winter","name":"Phoenix winter week (Jan 2024)","location":{"name":"Phoenix","lat":33.4484,"lon":-112.074},"start_date":"2024-01-15","end_date":"2024-01-21","weather_fixture":"phoenix_2024-01-15_2024-01-21.csv","faults":[],"grid_co2_kg_per_kwh":0.37}'::jsonb),
  ('phoenix-summer', 'Phoenix summer week (Jul 2024)', 'Phoenix', 33.4484, -112.074, '2024-07-15', '2024-07-21',
   '{"key":"phoenix-summer","name":"Phoenix summer week (Jul 2024)","location":{"name":"Phoenix","lat":33.4484,"lon":-112.074},"start_date":"2024-07-15","end_date":"2024-07-21","weather_fixture":"phoenix_2024-07-15_2024-07-21.csv","faults":[],"grid_co2_kg_per_kwh":0.37}'::jsonb),
  ('singapore-winter', 'Singapore January week (2024)', 'Singapore', 1.3521, 103.8198, '2024-01-15', '2024-01-21',
   '{"key":"singapore-winter","name":"Singapore January week (2024)","location":{"name":"Singapore","lat":1.3521,"lon":103.8198},"start_date":"2024-01-15","end_date":"2024-01-21","weather_fixture":"singapore_2024-01-15_2024-01-21.csv","faults":[],"grid_co2_kg_per_kwh":0.41}'::jsonb),
  ('singapore-summer', 'Singapore July week (2024)', 'Singapore', 1.3521, 103.8198, '2024-07-15', '2024-07-21',
   '{"key":"singapore-summer","name":"Singapore July week (2024)","location":{"name":"Singapore","lat":1.3521,"lon":103.8198},"start_date":"2024-07-15","end_date":"2024-07-21","weather_fixture":"singapore_2024-07-15_2024-07-21.csv","faults":[],"grid_co2_kg_per_kwh":0.41}'::jsonb);

insert into public.rollup_state (id) values (1);
