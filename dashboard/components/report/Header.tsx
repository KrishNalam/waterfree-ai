import r from "./report.module.css";

export type HeaderProps = { live: boolean; day: number | null; days: number; location: string; tOutC: number | null };

/** Report masthead: department line, LIVE · DAY N OF 7, location + outdoor temp. */
export function Header({ live, day, days, location, tOutC }: HeaderProps) {
  return (
    <header className={r.header}>
      <div className={r.headRow}>
        <span className={r.dept}><svg aria-hidden="true" width="28" height="28" viewBox="0 0 64 64" style={{ verticalAlign: "middle", marginRight: 10 }}><rect width="64" height="64" rx="12" fill="#111" /><path d="M32 8 C32 8 15 28 15 39 a17 17 0 0 0 34 0 C49 28 32 8 32 8 Z" fill="#2b7fff" /><path d="M32 50 C26 44 25 36 32 28 C39 36 38 44 32 50 Z" fill="#0cab2c" /><path d="M32 50 L32 36" stroke="#111" strokeWidth="1.6" strokeLinecap="round" /><path d="M14 56 q4.5 -4 9 0 t9 0 t9 0 t9 0" fill="none" stroke="#ff7a1a" strokeWidth="3" strokeLinecap="round" /></svg>DEPARTMENT OF WATER-FREE COMPUTING</span>
        <span className={r.live} data-testid="sim-day">
          {live ? <i className={r.dot} aria-hidden /> : null}
          {live ? "LIVE" : "OFFLINE"}
          {day !== null ? ` · DAY ${day} OF ${days}` : ""}
        </span>
      </div>
      <div className={r.loc}>
        {location.toUpperCase()}
        {tOutC !== null ? `, ${Math.round(tOutC).toString().replace("-", "−")} °C` : ""}
      </div>
    </header>
  );
}
