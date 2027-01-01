/** Wider than a space, in font sizes. */
const APART = 0.4;

const numbers = (value: unknown) =>
  Array.isArray(value) ? value.map((each) => (typeof each === "number" ? each : 0)) : [];

/**
 * Whether a run of a PDF's text layer stands back along its line, apart from the run drawn before
 * it. pdf.js puts a space only where a line goes on, so a row's cells drawn right to left would
 * read as one figure: "9-Dec-21" and, before it, "90,504" as "9-Dec-2190,504" (#5198).
 */
export function drawnApart(before: object | undefined, run: object): boolean {
  if (!before || !("transform" in before) || !("transform" in run)) return false;
  const [a = 0, b = 0, , , e = 0, f = 0] = numbers(run.transform);
  const [, , , , fromE = 0, fromF = 0] = numbers(before.transform);
  const size = Math.hypot(a, b);
  if (size === 0) return false;
  const back = ((fromE - e) * a + (fromF - f) * b) / size;
  const width = "width" in run && typeof run.width === "number" ? run.width : 0;
  return back - width > size * APART;
}
