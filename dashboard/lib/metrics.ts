/** The only TS copy of the water-saved formula (ARCH: Dashboard). WF comes from `runs.constants`, never hard-coded. */
export function waterSavedL(itKwhCum: number, waterLCum: number, waterFactorLPerKwh: number): number {
  return itKwhCum * waterFactorLPerKwh - waterLCum;
}

const nf0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export function formatL(litres: number): string {
  if (!Number.isFinite(litres)) return "—";
  const a = Math.abs(litres);
  if (a >= 1e6) return `${nf2.format(litres / 1e6)} ML`;
  return `${nf0.format(litres)} L`;
}

export function formatKwh(kwh: number): string {
  if (!Number.isFinite(kwh)) return "—";
  const a = Math.abs(kwh);
  if (a >= 1e6) return `${nf2.format(kwh / 1e6)} GWh`;
  if (a >= 1e4) return `${nf1.format(kwh / 1e3)} MWh`;
  return `${nf0.format(kwh)} kWh`;
}

/** Water factor from `runs.constants` (= dccore.constants.as_dict()). */
export function waterFactorFromConstants(constants: unknown): number | null {
  if (constants && typeof constants === "object") {
    const v = (constants as Record<string, unknown>)["WATER_FACTOR_L_PER_KWH"];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}
