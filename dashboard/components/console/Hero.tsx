import { heatSplit, type HeatSplitKey } from "@/lib/console";
import s from "./ConsolePage.module.css";

const BATHTUB_L = 150;

/** Hero band: the pitch line and the big live water counter (saved with the fix, evaporated without it). */
export function Hero({ waterL, fixOn }: { waterL: number | null; fixOn: boolean }) {
  return (
    <section className={s["con-hero"]}>
      <p className={s["con-hero-line"]}>
        Data centres evaporate millions of litres of water. We give the heat to a greenhouse instead.
      </p>
      {waterL !== null ? (
        <p className={`${s["con-hero-count"]} ${fixOn ? "" : s["con-hero-bad"]}`} data-testid="hero-water">
          💧 {Math.round(waterL).toLocaleString("en-US")} L {fixOn ? "saved" : "evaporated"} · 🛁{" "}
          {Math.round(waterL / BATHTUB_L).toLocaleString("en-US")} bathtubs
        </p>
      ) : null}
    </section>
  );
}

const SPLIT: { key: HeatSplitKey; label: string; cls: string }[] = [
  { key: "greenhouse", label: "Greenhouse", cls: "con-heatbar-gh" },
  { key: "tank", label: "Hot-water store", cls: "con-heatbar-tank" },
  { key: "dry", label: "Dry cooler", cls: "con-heatbar-dry" },
  { key: "tower", label: "Cooling tower", cls: "con-heatbar-tower" },
];

/** Big "where the heat goes now" bar: live kW split across the heat sinks; zero-kW sinks are left out. */
export function HeatBar({ reading }: { reading: Parameters<typeof heatSplit>[0] }) {
  const split = heatSplit(reading);
  const parts = SPLIT.map((p) => ({ ...p, ...split.parts.find((x) => x.key === p.key)! })).filter((p) => p.kw > 0.5);
  return (
    <section className={s["con-heatbar"]} aria-label="Where the heat goes now">
      <h2 className={s["con-lbl"]}>Where the heat goes now · {Math.round(split.totalKw).toLocaleString("en-US")} kW</h2>
      <div className={s["con-heatbar-bar"]} role="img" aria-label={parts.map((p) => `${p.label} ${Math.round(p.kw)} kW`).join(", ")}>
        {parts.map((p) => (
          <span key={p.key} className={s[p.cls]} style={{ flexGrow: p.fraction }}>
            {p.fraction > 0.12 ? `${p.label} ${Math.round(p.kw)} kW` : ""}
          </span>
        ))}
      </div>
      <div className={s["con-heatbar-legend"]}>
        {parts.map((p) => (
          <span key={p.key}>
            <i className={s[p.cls]} /> {p.label} <b>{Math.round(p.kw).toLocaleString("en-US")} kW</b>
          </span>
        ))}
      </div>
    </section>
  );
}
