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
export function ExhibitA(_p: ExhibitAProps) {
  return null;
}
