"use client";
/** EXHIBIT B — WHY (newest 3 decisions, plain English) and EXHIBIT C — WITHOUT THE FIX. */
import { plainReason } from "@/lib/plain-reason";
import s from "./exhibitBC.module.css";

const RULES: [RegExp, string][] = [
  [/pump fault/i, "PUMP BROKEN → HEAT TO COOLING TOWER, GAS BOILER ON"],
  [/baseline: all heat to cooling tower/i, "NO FIX → EVERYTHING TO THE COOLING TOWER"],
  [/heating setpoint/i, "GREENHOUSE COLD → SEND IT THE HEAT"],
  [/no heat needed/i, "GREENHOUSE WARM → NO HEAT NEEDED"],
  [/heat store charging/i, "STORE HOT WATER FOR LATER"],
  [/heat store discharging/i, "USE STORED HOT WATER"],
  [/dry cooler/i, "COLD OUTSIDE → OUTDOOR AIR COOLS FOR FREE"],
];

export function shortReason(reason: string): string {
  const hits = RULES.filter(([re]) => re.test(reason)).map(([, t]) => t);
  if (hits[0]?.startsWith("PUMP") || hits[0]?.startsWith("NO FIX")) return hits[0];
  if (hits.length) {
    const [a, b] = hits;
    const out = b && (a.includes("→") ? `${a.split(" → ")[0]} → ${a.split(" → ")[1]}, ${b.replace(/ .*→ /, " ")}` : `${a}, ${b}`);
    if (out && out.length <= 60) return out;
    return a.includes("→") || !b ? a : `${a}, ${b}`;
  }
  return plainReason(reason).split(/[;.]/)[0].toUpperCase();
}

export type ExhibitBProps = { reasons: string[] }; // raw controller reason strings, newest first
export function ExhibitB({ reasons }: ExhibitBProps) {
  return (
    <div>
      {reasons.slice(0, 3).map((r, i) => (
        <p key={i} className={s.line}>{"> " + shortReason(r)}</p>
      ))}
    </div>
  );
}

export type ExhibitCProps = { noneTowerWaterL: number | null; noneGasKwh: number | null };
export function ExhibitC({ noneTowerWaterL, noneGasKwh }: ExhibitCProps) {
  return (
    <div>
      {noneTowerWaterL != null && (
        <p className={s.line}>TOWER WOULD HAVE EVAPORATED <span className={s.red}>{Math.round(noneTowerWaterL).toLocaleString("en-US")} L</span></p>
      )}
      {noneGasKwh != null && (
        <p className={s.line}>GAS BOILER WOULD HAVE BURNED {(noneGasKwh / 1000).toFixed(1)} MWh</p>
      )}
    </div>
  );
}
