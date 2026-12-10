// AC11 realtime check: signed in as demo-a (anon key + password), subscribe to INSERTs on `readings`
// (RLS-filtered by Realtime), then assert that readings of the e2e run arrive within 2 s of their received_at.
//
//   node scripts/e2e-realtime.mjs --ready-file <f> --run-id-file <f> [--timeout 90] [--min-events 5]
//
// Writes <ready-file> once the channel is SUBSCRIBED (the shell then starts the run), waits for <run-id-file>
// (written by the shell with the run id), collects INSERT events of that run, and exits 0 only if at least one
// event was delivered within 2000 ms of its received_at. Env (scripts/dev.env): NEXT_PUBLIC_SUPABASE_URL, _ANON_KEY.
import { createRequire } from "node:module";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "..", "dashboard", "package.json"));
const { createClient } = require("@supabase/supabase-js");

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
};
const readyFile = arg("ready-file");
const runIdFile = arg("run-id-file");
const timeoutS = Number(arg("timeout", "90"));
const minEvents = Number(arg("min-events", "5"));
const LIMIT_MS = 2000;
if (!readyFile || !runIdFile) {
  console.error("usage: e2e-realtime.mjs --ready-file F --run-id-file F [--timeout S] [--min-events N]");
  process.exit(2);
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
if (!anon) {
  console.error("e2e-realtime: NEXT_PUBLIC_SUPABASE_ANON_KEY not set (source scripts/dev.env)");
  process.exit(2);
}

const supabase = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
const { data: auth, error: authErr } = await supabase.auth.signInWithPassword({
  email: "demo-a@example.com",
  password: "demo-a-password",
});
if (authErr) {
  console.error("e2e-realtime: sign-in as demo-a failed:", authErr.message);
  process.exit(1);
}
supabase.realtime.setAuth(auth.session.access_token);

const events = []; // {run_id, sim_time, latencyMs}
function onInsert(p) {
  const now = Date.now();
  const row = p.new;
  events.push({ run_id: row.run_id, sim_time: row.sim_time, latencyMs: now - Date.parse(row.received_at) });
}

async function subscribeOnce() {
  const channel = supabase.channel(`e2e-readings-${Date.now()}`).on(
    "postgres_changes",
    { event: "INSERT", schema: "public", table: "readings" },
    onInsert,
  );
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("channel did not reach SUBSCRIBED in 15 s")), 15000);
    channel.subscribe((status, err) => {
      if (status === "SUBSCRIBED") {
        clearTimeout(t);
        resolve();
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        clearTimeout(t);
        reject(new Error(`channel ${status}${err ? `: ${err.message}` : ""}`));
      }
    });
  }).catch(async (e) => {
    await supabase.removeChannel(channel);
    throw e;
  });
}
// the stack may still be settling after a `db reset`: retry the subscription a few times
for (let attempt = 1; ; attempt++) {
  try {
    await subscribeOnce();
    break;
  } catch (e) {
    console.error(`e2e-realtime: subscribe attempt ${attempt} failed: ${e.message}`);
    if (attempt >= 6) process.exit(1);
    await new Promise((r) => setTimeout(r, 3000));
  }
}
// Realtime needs a moment after SUBSCRIBED before the postgres_changes listener is armed.
await new Promise((r) => setTimeout(r, 1500));
writeFileSync(readyFile, "ready\n");
console.log("e2e-realtime: subscribed as demo-a; waiting for the run id");

const deadline = Date.now() + timeoutS * 1000;
let runId = null;
while (Date.now() < deadline) {
  if (!runId && existsSync(runIdFile)) {
    runId = readFileSync(runIdFile, "utf8").trim() || null;
    if (runId) console.log(`e2e-realtime: watching run ${runId}`);
  }
  if (runId && events.filter((e) => e.run_id === runId).length >= minEvents) break;
  await new Promise((r) => setTimeout(r, 200));
}
await supabase.removeAllChannels();

const mine = runId ? events.filter((e) => e.run_id === runId) : [];
if (mine.length === 0) {
  console.error(`e2e-realtime: FAIL, no realtime INSERT for run ${runId} (${events.length} other events)`);
  process.exit(1);
}
const lat = mine.map((e) => e.latencyMs).sort((a, b) => a - b);
const fast = lat.filter((l) => l <= LIMIT_MS).length;
console.log(
  `e2e-realtime: ${mine.length} INSERT events; latency vs received_at: min ${lat[0]} ms, ` +
    `median ${lat[Math.floor(lat.length / 2)]} ms, max ${lat[lat.length - 1]} ms; ${fast} within ${LIMIT_MS} ms`,
);
if (fast < 1) {
  console.error(`e2e-realtime: FAIL, no event arrived within ${LIMIT_MS} ms of received_at`);
  process.exit(1);
}
console.log("e2e-realtime: PASS");
process.exit(0);
