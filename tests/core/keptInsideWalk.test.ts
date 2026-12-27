import { beforeAll, describe, expect, test } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import { walkKeptInside } from "../helpers/keptInsideWalk";
import { findSecretHit } from "../helpers/keptInsideWaysOut";

/*
 * Random walk of kept-inside Folders: what is kept inside a Folder never leaves it through
 * checks, conversations, connected AI tools, exports, or copies. KEPT_INSIDE="<first>:<count>"
 * runs other seeds.
 */

const [FIRST = 1, COUNT = 20] = (process.env.KEPT_INSIDE ?? "1:20").split(":").map(Number);
if (!(Number.isInteger(FIRST) && Number.isInteger(COUNT) && FIRST > 0 && COUNT > 0))
  throw new Error('KEPT_INSIDE is "<first seed>:<count>" with whole positive numbers');
const seeds = Array.from({ length: COUNT }, (_, at) => FIRST + at);
const TIMEOUT = 30_000 + COUNT * 10_000;

describe("kept-inside Folders random walk", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  test("number secrets skip hex hashes but still match standalone, formatted, and CJK-adjacent figures", () => {
    for (const kind of ["quote-num", "chart-num", "analysis-num", "calc-num"] as const) {
      expect(findSecretHit("sha256:f6c7db5091186674554d", { token: "911866", kind })).toBe(-1);
      expect(findSecretHit('{"value":911866}', { token: "911866", kind })).toBeGreaterThanOrEqual(
        0,
      );
      expect(findSecretHit("911866%", { token: "911866", kind })).toBe(0);
      expect(findSecretHit("£911866", { token: "911866", kind })).toBe(1);
      expect(findSecretHit("911866万元", { token: "911866", kind })).toBe(0);
      expect(findSecretHit("收入911866", { token: "911866", kind })).toBe(2);
    }
    expect(
      findSecretHit("prefixKestrelDocA1s19suffix", { token: "KestrelDocA1s19", kind: "doc-name" }),
    ).toBe(6);
  });

  // protects=what is kept inside a walled Folder never leaks to Notes outside it across moves, renames, newer versions, deletes and wall toggles, while Notes inside still use their own Documents and open Documents stay reachable; fails_when=a walled secret leaves its wall or an open/own-wall Document is wrongly withheld
  test("kept-inside walk", { timeout: TIMEOUT }, async () => {
    const bad: string[] = [];
    for (const seed of seeds) {
      const { steps, leaks, reverseFaults } = await walkKeptInside(seed);
      if (leaks.length > 0 || reverseFaults.length > 0) {
        const lines = [
          ...leaks.map(
            (l) =>
              `LEAK [${l.step}] note=${l.note} surface=${l.surface} kind=${l.kind} source=${l.source} token=${l.token} :: ${l.excerpt}`,
          ),
          ...reverseFaults.map((f) => `REVERSE ${f}`),
        ];
        bad.push(`seed ${seed}: ${steps.join(" > ")}\n  ${lines.join("\n  ")}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
