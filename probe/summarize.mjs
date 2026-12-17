import { readFileSync } from "node:fs";

const rows = readFileSync(process.argv[2], "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
const arms = [...new Set(rows.map((row) => row.arm))];
const pauses = [...new Set(rows.map((row) => row.pauseMs))].sort((a, b) => a - b);
const median = (values) => {
  const sorted = values.filter((v) => typeof v === "number").sort((a, b) => a - b);
  if (sorted.length === 0) return "n/a";
  const mid = Math.floor(sorted.length / 2);
  return Math.round(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
};
const range = (values) => {
  const sorted = values.filter((v) => typeof v === "number").sort((a, b) => a - b);
  return sorted.length ? `${sorted[0]}–${sorted.at(-1)}` : "n/a";
};
const lines = [
  "Send key to the turn's first event (Started), its first reply words and its end, in ms: median (min–max). Scripted ACP stand-in as Antigravity, so the program's own check and start are near zero here; a real program's time adds to every arm that waits for it.",
  "",
  "| Send after first character | Arm | Runs | Started | First words | End | Not landed |",
  "|---|---|---|---|---|---|---|",
];
for (const pause of pauses) {
  for (const arm of arms) {
    const own = rows.filter((row) => row.arm === arm && row.pauseMs === pause);
    lines.push(
      `| ${pause / 1000} s | ${arm} | ${own.length} | ${median(own.map((r) => r.startedMs))} (${range(own.map((r) => r.startedMs))}) | ${median(own.map((r) => r.firstWordsMs))} (${range(own.map((r) => r.firstWordsMs))}) | ${median(own.map((r) => r.endMs))} (${range(own.map((r) => r.endMs))}) | ${own.filter((r) => r.state !== "landed").length} |`,
    );
  }
}
process.stdout.write(`${lines.join("\n")}\n`);
