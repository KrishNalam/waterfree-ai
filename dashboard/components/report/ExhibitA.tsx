"use client";
/** EXHIBIT A — where the heat goes. Owner: agent 2. All kW/°C/L from the live rule (or none, when Fix OFF) run. */
export type ExhibitAProps = {
  itKw: number;          // data-centre IT load = heat produced
  ghKw: number;          // heat to greenhouse
  tankKw: number;        // heat into hot-water tank (charging); 0 hides the pipe
  dryKw: number;         // heat to dry cooler
  towerKw: number;       // heat to cooling tower (uses water)
  ghTempC: number | null;
  towerWaterL: number;   // water evaporated by the tower so far in this run
};

const n = (v: number) => Math.round(v).toLocaleString("en-US");

// ponytail: plain text rows until the SVG pipe schematic lands.
export function ExhibitA(p: ExhibitAProps) {
  const rows: [string, number, string, boolean][] = [
    ["GREENHOUSE", p.ghKw, p.ghTempC == null ? "" : `PLANTS KEPT AT ${p.ghTempC.toFixed(1)} °C`, false],
    ["HOT-WATER TANK", p.tankKw, "SAVED FOR LATER", false],
    ["DRY COOLER", p.dryKw, "FREE WHEN IT'S COLD OUT", false],
    ["COOLING TOWER", p.towerKw, `WATER WASTED: ${n(p.towerWaterL)} L`, true],
  ];
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(180px,auto) 1fr", gap: "0 2rem", alignItems: "center" }}>
      <div style={{ border: "2px solid var(--ink)", padding: "1rem" }}>
        DATA CENTRE<br />SERVERS MAKE HEAT<br /><b>{n(p.itKw)} kW</b>
      </div>
      <div>
        {rows.filter(([label, kw]) => label !== "HOT-WATER TANK" || kw > 1).map(([label, kw, note, water]) => {
          const on = kw > 1;
          const color = !on ? "var(--faint)" : water ? "var(--wasted)" : "var(--heat)";
          return (
            <div key={label} style={{ display: "flex", gap: "1rem", alignItems: "baseline", color: on ? undefined : "var(--muted)" }}>
              <span style={{ color, minWidth: "11ch" }}>{on ? "━━━━▶" : "┄┄┄┄▶"} {n(kw)} kW</span>
              <b style={{ minWidth: "14ch", color: water && on ? "var(--wasted)" : undefined }}>{label}</b>
              <span style={{ color: water && on ? "var(--wasted)" : "var(--muted)" }}>{note}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
