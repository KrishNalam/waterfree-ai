/**
 * Pure view models for the console page (T045): header clock, status strip, totals ledger, decision feed, run banner.
 * No React, no I/O. Raw rows are shaped by lib/console.ts; this file turns them into the strings/ordering the page renders.
 */
import {
  commandInForce,
  feedItems,
  feedLimit,
  formatAge,
  formatWf,
  progress,
  readingAgeSeconds,
  runMode,
  type CommandRow,
  type ConsoleDecision,
  type ConsoleReading,
  type RunMode,
  type Totals,
} from "@/lib/console";
import { formatKwh, formatL } from "@/lib/metrics";
import { activeFaultKinds, FAULT_LABELS, formatSimTime, type FaultKind, type FaultRow } from "@/lib/live";

/** Shown wherever a baseline-derived value is "—" (ARCH: baseline = same weather and seed, no reuse, start settings). */
export const BASELINE_NOTE = "baseline: same weather and seed, no reuse, start settings";

const DASH = "—";
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Header sim clock, UTC: `Mon 15 Jan 00:00 UTC`; "—" before the first reading or for an unparseable time. */
export function headerClock(simTime: string | number | null | undefined): string {
  if (simTime === null || simTime === undefined) return DASH;
  const ms = typeof simTime === "number" ? simTime : Date.parse(simTime);
  if (!Number.isFinite(ms)) return DASH;
  const d = new Date(ms);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} UTC`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Run banner
// ---------------------------------------------------------------------------------------------------------------------

export type RunBanner = { tone: "info" | "bad"; text: string };

/** Banner for a run that is not running (stopped / finished / failed); null for requested/running/unknown. */
export function runBanner(status: string, error: string | null | undefined): RunBanner | null {
  switch (status) {
    case "stopped":
      return { tone: "info", text: "This run was stopped. The numbers below are its final state." };
    case "finished":
      return { tone: "info", text: "This run has finished. The numbers below are its final state." };
    case "failed":
      return { tone: "bad", text: `This run failed${error ? `: ${error}` : "."} The numbers below are its last state.` };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Status strip
// ---------------------------------------------------------------------------------------------------------------------

export type StatusChip = { key: string; text: string; tone?: "on" | "warn" | "bad" };

export type StatusStripModel = {
  mode: RunMode;
  modeLabel: string;
  /** Active faults (cleared_at is null), one chip each. Empty -> the page shows "no faults". */
  faults: StatusChip[];
  /** "day 2 of 7"; "—" while the horizon is unknown. */
  dayLabel: string;
  /** 0–1 progress-bar fill. */
  fraction: number;
  /** Details only: gh_max / dry_max / vent / tank / boiler chips; empty when the command in force is unknown. */
  commandChips: StatusChip[];
  /** Details only: "last reading 3 s ago" or "no readings yet". */
  ageLabel: string;
};

function commandChips(command: ReturnType<typeof commandInForce>): StatusChip[] {
  if (!command) return [];
  const chips: StatusChip[] = [
    { key: "gh", text: `greenhouse ≤ ${Math.round(command.ghMaxKw)} kW` },
    { key: "dry", text: `dry cooler ≤ ${Math.round(command.dryMaxKw)} kW` },
    { key: "vent", text: `vent ${command.ventPct}%`, tone: command.ventPct > 0 ? "warn" : undefined },
  ];
  if (command.tankChargeKw > 0) chips.push({ key: "tank", text: `tank charge ${Math.round(command.tankChargeKw)} kW` });
  else if (command.tankDischargeKw > 0) chips.push({ key: "tank", text: `tank discharge ${Math.round(command.tankDischargeKw)} kW` });
  else chips.push({ key: "tank", text: "tank idle" });
  chips.push({
    key: "boiler",
    text: command.boilerSetpointC === null ? "boiler sp —" : `boiler sp ${command.boilerSetpointC.toFixed(1)} °C`,
  });
  return chips;
}

export function statusStripModel(input: {
  controller: string;
  horizonMin: number | null | undefined;
  latest: ConsoleReading | null;
  command: ReturnType<typeof commandInForce>;
  faults: Pick<FaultRow, "kind" | "cleared_at">[];
  nowMs: number;
}): StatusStripModel {
  const { controller, horizonMin, latest, command, faults, nowMs } = input;
  const mode = runMode(controller, command);
  const prog = progress(latest?.minutes_cum ?? 0, horizonMin);
  const age = latest ? readingAgeSeconds(latest.received_t, nowMs) : null;
  return {
    mode,
    modeLabel: mode === "safe" ? "safe mode" : mode,
    faults: [...activeFaultKinds(faults)].sort().map((k) => ({
      key: k,
      text: `fault: ${FAULT_LABELS[k as FaultKind] ?? k}`,
      tone: "bad" as const,
    })),
    dayLabel: prog ? `day ${prog.day} of ${prog.days}` : DASH,
    fraction: prog ? prog.fraction : 0,
    commandChips: commandChips(command),
    ageLabel: latest ? `last reading ${formatAge(age)} ago` : "no readings yet",
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Totals ledger
// ---------------------------------------------------------------------------------------------------------------------

export type LedgerKey = "gas" | "co2" | "water" | "comfort" | "extra" | "training";

export type LedgerItem = {
  key: LedgerKey;
  label: string;
  value: string;
  sub: string;
  tone?: "leaf" | "water" | "warn" | "bad";
  /** Only shown with Show details. */
  detail: boolean;
};

/** Fixed pitch order (ARCH): gas avoided, net CO₂ avoided, water saved, crop comfort; then (details) extra electricity, training. */
export const LEDGER_ORDER: readonly LedgerKey[] = ["gas", "co2", "water", "comfort", "extra", "training"];

/** `1.23 t` (net CO₂ is an estimate, so the label says so); negative stays negative. */
export function formatTonnes(kg: number | null): string {
  return kg === null || !Number.isFinite(kg) ? DASH : `${(kg / 1000).toFixed(2)} t`;
}

function signedKwh(kwh: number | null): string {
  if (kwh === null || !Number.isFinite(kwh)) return DASH;
  return `${kwh >= 0 ? "+" : "−"}${formatKwh(Math.abs(kwh))}`;
}

/**
 * Totals ledger in LEDGER_ORDER. `totals` null (no reading yet) -> every value "—". A null baseline gives "—" for gas avoided,
 * net CO₂ and extra electricity, with BASELINE_NOTE as their sub-line. `details` false drops the detail items.
 */
export function ledgerModel(totals: Totals | null, hasBaseline: boolean, details: boolean): LedgerItem[] {
  const t = totals;
  const baselineSub = BASELINE_NOTE;
  const gasOk = t !== null && t.gasAvoidedKwh !== null;
  const items: Record<LedgerKey, LedgerItem> = {
    gas: {
      key: "gas",
      label: "Gas avoided",
      value: gasOk ? formatKwh(t.gasAvoidedKwh as number) : DASH,
      sub: gasOk ? `of ${formatKwh(t.gasWithoutReuseKwh as number)} without reuse` : hasBaseline ? "waiting for the first reading" : baselineSub,
      tone: gasOk ? "leaf" : undefined,
      detail: false,
    },
    co2: {
      key: "co2",
      label: "Net CO₂ avoided (estimate)",
      value: t !== null && t.netCo2AvoidedKg !== null ? formatTonnes(t.netCo2AvoidedKg) : DASH,
      sub: t !== null && t.netCo2AvoidedKg !== null ? "estimate: gas saved − extra electricity" : hasBaseline ? "needs the CO₂ factors in this run" : baselineSub,
      tone: t === null || t.netCo2AvoidedKg === null ? undefined : t.netCo2AvoidedKg >= 0 ? "leaf" : "bad",
      detail: false,
    },
    water: {
      key: "water",
      label: "Water saved",
      value: t !== null && t.waterSavedL !== null ? formatL(t.waterSavedL) : DASH,
      sub:
        t !== null && t.waterWithoutReuseL !== null
          ? `of ${formatL(t.waterWithoutReuseL)} without reuse · WF ${formatWf(t.waterFactor)} L/kWh`
          : t !== null
            ? "water factor missing from this run's constants"
            : "waiting for the first reading",
      tone: t !== null && t.waterSavedL !== null ? "water" : undefined,
      detail: false,
    },
    comfort: {
      key: "comfort",
      label: "Crop comfort",
      value: t === null ? DASH : `${t.comfortPct.toFixed(1)}%`,
      sub:
        t !== null && t.bandLowC !== null && t.bandHighC !== null
          ? `time in ${t.bandLowC}–${t.bandHighC} °C band`
          : "time in the comfort band",
      tone: t !== null && t.comfortPct < 99 ? "warn" : undefined,
      detail: false,
    },
    extra: {
      key: "extra",
      label: "Extra electricity",
      value: t !== null && t.extraElectricityKwh !== null ? signedKwh(t.extraElectricityKwh) : DASH,
      sub: t !== null && t.extraElectricityKwh !== null ? "pumps + fans, the cost of reuse" : baselineSub,
      tone: t !== null && t.extraElectricityKwh !== null ? "warn" : undefined,
      detail: true,
    },
    training: {
      key: "training",
      label: "Training deadlines",
      value: t === null ? DASH : `${t.jobsMissed} missed`,
      sub: t === null ? "waiting for the first reading" : `${t.deferredJobHours.toFixed(1)} job-hours deferred`,
      tone: t !== null && t.jobsMissed > 0 ? "bad" : undefined,
      detail: true,
    },
  };
  return LEDGER_ORDER.map((k) => items[k]).filter((i) => details || !i.detail);
}

// ---------------------------------------------------------------------------------------------------------------------
// Decision feed
// ---------------------------------------------------------------------------------------------------------------------

export type FeedRow = {
  id: number;
  simTime: string;
  /** `2024-01-15 03:20Z` */
  timeLabel: string;
  reason: string;
  override: boolean;
  /** OVERRIDE_* reason codes of the decision (empty for plain command changes). */
  overrideCodes: string[];
};

/** Feed rows: 3 simple / 50 details, newest first; override-applied rows are flagged and carry their OVERRIDE_* codes. */
export function feedModel(decisions: readonly ConsoleDecision[], details: boolean): FeedRow[] {
  const byId = new Map(decisions.map((d) => [d.id, d]));
  return feedItems(decisions, feedLimit(details)).map((i) => ({
    id: i.id,
    simTime: i.simTime,
    timeLabel: formatSimTime(i.simTime),
    reason: i.reason,
    override: i.kind === "override",
    overrideCodes: (byId.get(i.id)?.reason_codes ?? []).filter((c) => c.startsWith("OVERRIDE_")),
  }));
}

/** Command row for `applied_command_id` out of what the page has loaded (re-export so the page has one import point). */
export function commandFor(commands: readonly CommandRow[], id: number | null | undefined) {
  return commandInForce(commands, id);
}
