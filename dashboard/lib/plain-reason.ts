/** Decision-log reasons in everyday words: one rule per controller clause; noise clauses dropped, unknown ones kept. */
const N = "(-?[\\d.]+)";
const RULES: [RegExp, string | null][] = [
  [/^MPC \S+ h plan$/, null],
  [/^vent /, null],
  [/^greenhouse .* vent setpoint/, null],
  [/^gas boiler backs up/, null],
  [/^safe mode active$/, null],
  [/^training runs now(?! \(greenhouse needs)/, null],
  [new RegExp(`^Greenhouse ${N} °C < ${N} °C heating setpoint → up to ${N} kW to greenhouse`), "greenhouse is cold ($1 °C), so up to $3 kW of server heat goes to it"],
  [new RegExp(`^Greenhouse ${N} °C ≥ .*no heat needed`), "greenhouse is warm enough ($1 °C), no heat needed"],
  [new RegExp(`^up to ${N} kW to greenhouse`), "up to $1 kW of server heat goes to the greenhouse"],
  [new RegExp(`^heat store charging up to ${N} kW`), "saving up to $1 kW as hot water for later"],
  [new RegExp(`^heat store discharging up to ${N} kW`), "using stored hot water (up to $1 kW)"],
  [new RegExp(`^outdoor ${N} °C ≤ ${N} °C → dry cooler up to ${N} kW`), "it is $1 °C outside, so outdoor air cooling takes up to $3 kW (no water)"],
  [/^training deferred/, "moved some computer work to when the greenhouse needs heat"],
  [/^training runs now \(greenhouse needs heat\)/, "running computer work now, the greenhouse needs the heat"],
  [/^baseline: all heat to cooling tower/, "no fix: all heat goes to the cooling tower, which evaporates water"],
  [/^greenhouse loop pump fault/, "the greenhouse pump is broken, so no heat can go there"],
  [/^Greenhouse sensor stale/, "greenhouse sensor went quiet, so no heat is sent there to play safe"],
  [new RegExp(`^gas boiler holds ${N} °C`), "the gas boiler keeps the greenhouse at $1 °C"],
  [/^Startup:/, "starting up with everything at safe settings"],
];

export function plainReason(reason: string): string {
  const parts: string[] = [];
  for (const raw of reason.split("; ")) {
    const clause = raw.replace(/^plan: /, "").trim();
    let text: string | null = clause;
    for (const [re, out] of RULES) {
      const m = clause.match(re);
      if (m) {
        text = out === null ? null : out.replace(/\$(\d)/g, (_, i) => m[Number(i)]);
        break;
      }
    }
    if (text && !parts.includes(text)) parts.push(text);
  }
  const out = parts.join("; ");
  return out ? out[0].toUpperCase() + out.slice(1) + "." : reason;
}
