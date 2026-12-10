// Device ingest edge function (ARCH "Ingest HTTP contract"). Check order:
// 405 -> 401 (no header) -> 401 (invalid key) -> 400 (bad JSON / schema) -> rpc device_ingest (404 -> 403 -> 409 -> 200).
// Talks to PostgREST with the service-role key from the edge runtime's own environment.

const FAULT_KINDS = ["pump_failure", "sensor_dropout"];
const REAL_MAX = 3.4e38; // Postgres `real` columns overflow beyond this
const REAL_MIN = 1.17549435e-38; // smallest normal `real`; nonzero values below underflow ("out of range")
const DOUBLE_MIN = 2.2250738585072014e-308; // smallest normal `double precision`
const INT_MAX = 2147483647;

// True when a finite number cannot be stored in the column type (overflow, or nonzero underflow).
function realOutOfRange(v: number): boolean {
  const a = Math.abs(v);
  return a > REAL_MAX || (a !== 0 && a < REAL_MIN);
}
function doubleOutOfRange(v: number): boolean {
  const a = Math.abs(v);
  return a !== 0 && a < DOUBLE_MIN;
}

type Spec = { name: string; type: "real" | "double" | "int" | "nonneg_int" | "bool" };
const REQUIRED: Spec[] = [
  ...["it_kw", "inference_kw", "training_kw", "q_gh_kw", "q_dry_kw", "q_tower_kw", "q_backup_kw", "q_sun_kw",
    "q_vent_kw", "t_out_c", "sw_wm2", "vent_frac"].map((name) => ({ name, type: "real" as const })),
  { name: "gh_pump_ok", type: "bool" },
  { name: "jobs_running", type: "int" },
  { name: "jobs_waiting", type: "int" },
  ...["it_kwh_cum", "gh_kwh_cum", "dry_kwh_cum", "tower_kwh_cum", "backup_heat_kwh_cum", "gas_kwh_cum", "water_l_cum",
    "gh_pump_kwh_cum", "dry_fan_kwh_cum", "tower_fan_kwh_cum"].map((name) => ({ name, type: "double" as const })),
  { name: "comfort_min_cum", type: "int" },
  { name: "minutes_cum", type: "int" },
];
// M2 keys: OPTIONAL (old devices / the M6 rig stay valid); absent -> the DB column default.
const OPTIONAL: Spec[] = [
  ...["q_tank_in_kw", "q_tank_out_kw", "tank_soc_kwh", "training_backlog_kwh"].map((name) => ({ name, type: "real" as const })),
  ...["tank_in_kwh_cum", "tank_out_kwh_cum"].map((name) => ({ name, type: "double" as const })),
  ...["training_min_slack_min", "jobs_deferred_min_cum", "jobs_missed_cum"].map((name) => ({ name, type: "nonneg_int" as const })),
];
const KNOWN_KEYS = new Set<string>([
  "sim_time", "gh_temp_c", "applied_command_id", "faults_active", "boiler_setpoint_c",
  ...REQUIRED.map((s) => s.name), ...OPTIONAL.map((s) => s.name),
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]00:?00)$/i;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function isIsoUtc(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const m = ISO_RE.exec(v);
  if (!m) return false;
  const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4], m[5]].map(Number);
  const s = m[6] === undefined ? 0 : Number(m[6]);
  const dt = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d &&
    dt.getUTCHours() === h && dt.getUTCMinutes() === mi && s <= 59;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function checkSpec(r: Record<string, unknown>, spec: Spec, required: boolean, path: string, out: string[]): void {
  const p = `${path}.${spec.name}`;
  if (!(spec.name in r)) {
    if (required) out.push(`${p}: required`);
    return;
  }
  const v = r[spec.name];
  if (spec.type === "bool") {
    if (typeof v !== "boolean") out.push(`${p}: must be a boolean`);
  } else if (spec.type === "int") {
    if (typeof v !== "number" || !Number.isInteger(v) || Math.abs(v) > INT_MAX) out.push(`${p}: must be an integer`);
  } else if (spec.type === "nonneg_int") {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > INT_MAX) out.push(`${p}: must be a non-negative integer`);
  } else if (typeof v !== "number" || !Number.isFinite(v)) {
    out.push(`${p}: must be a finite number`);
  } else if ((spec.type === "real" && realOutOfRange(v)) || (spec.type === "double" && doubleOutOfRange(v))) {
    out.push(`${p}: out of range`);
  }
}

function validateReading(r: unknown, path: string, out: string[]): void {
  if (!isObject(r)) {
    out.push(`${path}: must be an object`);
    return;
  }
  for (const k of Object.keys(r)) {
    if (!KNOWN_KEYS.has(k)) out.push(`${path}.${k}: unknown key`);
  }
  if (!("sim_time" in r)) out.push(`${path}.sim_time: required`);
  else if (!isIsoUtc(r.sim_time)) out.push(`${path}.sim_time: must be an ISO-8601 UTC timestamp string`);

  for (const spec of REQUIRED) checkSpec(r, spec, true, path, out);
  for (const spec of OPTIONAL) checkSpec(r, spec, false, path, out);

  if ("boiler_setpoint_c" in r && r.boiler_setpoint_c !== null &&
    (typeof r.boiler_setpoint_c !== "number" || !Number.isFinite(r.boiler_setpoint_c) || realOutOfRange(r.boiler_setpoint_c))) {
    out.push(`${path}.boiler_setpoint_c: must be a finite number or null`);
  }

  if (!("gh_temp_c" in r)) out.push(`${path}.gh_temp_c: required (number or null)`);
  else if (r.gh_temp_c !== null && (typeof r.gh_temp_c !== "number" || !Number.isFinite(r.gh_temp_c) || realOutOfRange(r.gh_temp_c))) {
    out.push(`${path}.gh_temp_c: must be a finite number or null`);
  }

  if (!("applied_command_id" in r)) out.push(`${path}.applied_command_id: required (integer or null)`);
  else if (r.applied_command_id !== null && (typeof r.applied_command_id !== "number" || !Number.isSafeInteger(r.applied_command_id))) {
    out.push(`${path}.applied_command_id: must be an integer or null`);
  }

  if (!("faults_active" in r)) out.push(`${path}.faults_active: required`);
  else if (!Array.isArray(r.faults_active)) out.push(`${path}.faults_active: must be an array`);
  else {
    r.faults_active.forEach((k, i) => {
      if (typeof k !== "string" || !FAULT_KINDS.includes(k)) {
        out.push(`${path}.faults_active[${i}]: must be one of ${FAULT_KINDS.join(", ")}`);
      }
    });
  }
}

function validateBody(body: unknown): string[] {
  const out: string[] = [];
  if (!isObject(body)) return ["body: must be a JSON object"];
  for (const k of Object.keys(body)) {
    if (k !== "run_id" && k !== "readings") out.push(`${k}: unknown key`);
  }
  if (typeof body.run_id !== "string" || !UUID_RE.test(body.run_id)) out.push("run_id: must be a UUID string");
  if (!Array.isArray(body.readings)) out.push("readings: must be an array");
  else if (body.readings.length < 1 || body.readings.length > 120) out.push("readings: must contain 1 to 120 items");
  else body.readings.forEach((r, i) => validateReading(r, `readings[${i}]`, out));
  return out;
}

async function rpc(fn: string, args: unknown): Promise<unknown> {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set");
  const res = await fetch(`${url.replace(/\/$/, "")}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`rpc ${fn} failed: ${res.status} ${await res.text()}`);
  return await res.json();
}

async function handle(req: Request): Promise<Response> {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  const key = req.headers.get("x-device-key");
  if (!key) return json(401, { error: "unauthorized" });
  if ((await rpc("device_key_valid", { p_key: key })) !== true) return json(401, { error: "unauthorized" });

  let body: unknown;
  try {
    body = JSON.parse(await req.text());
  } catch {
    return json(400, { error: "invalid_payload", details: ["body: must be valid JSON"] });
  }
  const details = validateBody(body);
  if (details.length > 0) return json(400, { error: "invalid_payload", details: details.slice(0, 50) });

  const b = body as { run_id: string; readings: unknown[] };
  const res = (await rpc("device_ingest", { p_key: key, p_run_id: b.run_id, p_readings: b.readings })) as Record<string, unknown>;
  switch (res.status) {
    case 200:
      return json(200, {
        inserted: res.inserted,
        duplicates: res.duplicates,
        run_status: res.run_status,
        command: res.command ?? null,
        faults_active: res.faults_active ?? [],
      });
    case 401:
      return json(401, { error: "unauthorized" });
    case 403:
      return json(403, { error: "forbidden" });
    case 404:
      return json(404, { error: "run_not_found" });
    case 409:
      return json(409, { error: "run_not_running", run_status: res.run_status });
    default:
      throw new Error(`unexpected device_ingest status ${String(res.status)}`);
  }
}

Deno.serve(async (req: Request) => {
  try {
    return await handle(req);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    return json(500, { error: "internal_error" });
  }
});
