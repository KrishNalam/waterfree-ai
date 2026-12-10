import r from "./report.module.css";

export type HeaderProps = { live: boolean; day: number | null; days: number; location: string; tOutC: number | null };

/** Report masthead: department line, LIVE · DAY N OF 7, location + outdoor temp. */
export function Header({ live, day, days, location, tOutC }: HeaderProps) {
  return (
    <header className={r.header}>
      <div className={r.headRow}>
        <span className={r.dept}>DEPARTMENT OF WATER-FREE COMPUTING</span>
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
