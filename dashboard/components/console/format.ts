/** Number formatting shared by the console boxes (en-US, tabular figures come from CSS). */
const cache = new Map<number, Intl.NumberFormat>();

export function fmt(n: number | null | undefined, digits = 0): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  let f = cache.get(digits);
  if (!f) {
    f = new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    cache.set(digits, f);
  }
  return f.format(n);
}

export function fmtKw(n: number | null | undefined, digits = 0): string {
  return n === null || n === undefined || !Number.isFinite(n) ? "—" : `${fmt(n, digits)} kW`;
}
