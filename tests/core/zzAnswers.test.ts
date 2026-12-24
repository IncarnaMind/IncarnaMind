import { writeFileSync } from "node:fs";
import { expect, test } from "vitest";
import { at, FACTS, reportLine } from "../helpers/zzOtherLanguage";
test("answers", () => {
  const rows = FACTS.map((f) => `| ${f.kind} | ${reportLine(f, "zh")} | ${reportLine(f, "en")} | ${f.doc === "none" ? "not found" : f.bad ? "contradicted" : "supported"} | ${f.doc === "none" ? "" : `${at(f.src, "en")} / ${at(f.src, "zh")}`.replaceAll("|", "·")} |`);
  writeFileSync("/tmp/olw/files/rows.md", rows.join("\n"));
  expect(rows.length).toBeGreaterThan(30);
});
