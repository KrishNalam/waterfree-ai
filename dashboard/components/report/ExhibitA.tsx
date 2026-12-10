"use client";
/** EXHIBIT A — where the heat goes. Owner: agent 2. All kW/°C/L from the live rule (or none, when Fix OFF) run. */
import s from "./exhibitA.module.css";

export type ExhibitAProps = {
  itKw: number;          // data-centre IT load = heat produced
  ghKw: number;          // heat to greenhouse
  tankKw: number;        // heat into hot-water tank (charging); 0 hides the pipe
  dryKw: number;         // heat to dry cooler
  towerKw: number;       // heat to cooling tower (uses water)
  ghTempC: number | null;
  towerWaterL: number;   // water evaporated by the tower so far in this run
};
const n = (x: number) => Math.round(x).toLocaleString();
export function ExhibitA(p: ExhibitAProps) {
  const rows = [
    { kw: p.ghKw, name: "GREENHOUSE", sub: `PLANTS KEPT AT ${p.ghTempC == null ? "—" : n(p.ghTempC)} °C`, on: "#111" },
    ...(p.tankKw > 1 ? [{ kw: p.tankKw, name: "HOT-WATER TANK", sub: "SAVED FOR LATER", on: "#111" }] : []),
    { kw: p.dryKw, name: "DRY COOLER", sub: "FREE WHEN IT'S COLD OUT", on: "#111" },
    { kw: p.towerKw, name: "COOLING TOWER", sub: `WATER WASTED: ${n(p.towerWaterL)} L`, on: "#d0141e" },
  ];
  const H = 260, step = H / rows.length, cy = H / 2;
  const max = Math.max(p.itKw, 1);
  return (
    <svg className={s.svg} viewBox={`0 0 900 ${H}`} role="img" aria-label="Where the data centre heat goes">
      <rect className={s.box} x="4" y={cy - 60} width="210" height="120" />
      <text className={s.m} x="16" y={cy - 30} fontSize="12">DATA CENTRE</text>
      <text className={s.t} x="16" y={cy} fontSize="13" fontWeight="700">SERVERS MAKE HEAT</text>
      <text className={s.t} x="16" y={cy + 36} fontSize="28" fontWeight="700">{n(p.itKw)} kW</text>
      {rows.map((r, i) => {
        const y = step * i + step / 2, live = r.kw > 1;
        const w = live ? Math.min(14, Math.max(2, (r.kw / max) * 14)) : 2;
        const d = `M214 ${cy} C 280 ${cy} 270 ${y} 340 ${y} L 560 ${y}`;
        const col = live ? r.on : "#c9c9c9";
        const dur = (6 - 4.5 * Math.min(1, r.kw / max)).toFixed(2);
        return (
          <g key={r.name}>
            <path d={d} fill="none" stroke={col} strokeWidth={w} strokeDasharray={live ? undefined : "6 6"} />
            <polygon points={`560,${y - 8} 576,${y} 560,${y + 8}`} fill={col} />
            {live && [0, 1, 2, 3].map((k) => (
              <circle key={k} className={s.dot} r={Math.max(3, w / 2 + 1)}>
                <animateMotion dur={`${dur}s`} begin={`${-(k * Number(dur)) / 4}s`} repeatCount="indefinite" path={d} />
              </circle>
            ))}
            <text className={live && r.on !== "#111" ? s.red : s.t} x="350" y={y - w / 2 - 6} fontSize="13" fontWeight="700">{n(r.kw)} kW</text>
            <text className={live && r.on !== "#111" ? s.red : s.t} x="590" y={y - 2} fontSize="15" fontWeight="700">{r.name}</text>
            <text className={live && r.on !== "#111" ? s.red : s.m} x="590" y={y + 16} fontSize="11">{r.sub}</text>
          </g>
        );
      })}
    </svg>
  );
}
