export type Samples = Record<string, { earlier: number[]; now: number[] }>;

const sorted = (values: readonly number[]) => [...values].sort((a, b) => a - b);
const at = (values: readonly number[], share: number) => {
  const all = sorted(values);
  if (all.length === 0) return Number.NaN;
  const place = share * (all.length - 1);
  const low = all[Math.floor(place)] ?? 0;
  return low + ((all[Math.ceil(place)] ?? low) - low) * (place - Math.floor(place));
};
/** The middle half of the values: how far apart runs of one version are. */
const spreadOf = (values: readonly number[]) => at(values, 0.75) - at(values, 0.25);

/** The least a person notices, by what a row measures. */
function noticed(row: string): number {
  if (/typed letter|for a letter|slow frame/.test(row)) return 16;
  if (row.endsWith("(MB)")) return 100;
  if (row.endsWith("(s)")) return 1;
  return 100;
}

export function verdictOf(row: string, { earlier, now }: Samples[string]): string {
  if (earlier.length === 0 || now.length === 0) return "";
  const difference = at(now, 0.5) - at(earlier, 0.5);
  if (Math.abs(difference) <= Math.max(spreadOf(earlier), spreadOf(now))) return "same";
  if (difference < 0) return "better";
  const clearly = difference > 0.1 * at(earlier, 0.5) && difference > noticed(row);
  return clearly ? "WORSE" : "worse, not noticed";
}

const number = (value: number) =>
  Number.isNaN(value) ? "" : value >= 100 ? value.toFixed(0) : value.toFixed(1);
const cell = (values: readonly number[]) =>
  values.length === 0
    ? ""
    : `${number(at(values, 0.5))} (${number(Math.min(...values))} to ${number(Math.max(...values))})`;

/** Each row's middle value and, in brackets, its lowest and highest, for both versions. */
export function tableOf(samples: Samples): string {
  const rows = Object.entries(samples)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([row, of]) => {
      const change = 100 * (at(of.now, 0.5) / at(of.earlier, 0.5) - 1);
      const changed = Number.isFinite(change)
        ? `${change > 0 ? "+" : ""}${change.toFixed(0)}%`
        : "";
      return `| ${row} | ${cell(of.earlier)} | ${cell(of.now)} | ${changed} | ${verdictOf(row, of)} | ${of.now.length} |`;
    });
  return ["| | Earlier | Now | Change | | Runs |", "|---|---|---|---|---|---|", ...rows, ""].join(
    "\n",
  );
}
