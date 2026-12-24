/**
 * A table's total in a Word file or a Note (#2994): the User's own AI is given a gap with the rows
 * that were added, and "Doesn't add up" shows only where it says the total should be their sum.
 * Through the core's public interface, as the Check button, the AI's own app and a Note check.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim } from "../helpers/agents";
import { all, checkTotals, lineOf, none, retype, sales, shownOn } from "../helpers/checkedTables";
import { createTempDataFolder } from "../helpers/core";
import { readMind } from "../helpers/minds";
import { fakePrinter } from "../helpers/printer";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

const WORDS = {
  en: {
    head: "Needs a look · Doesn’t add up",
    gap: "The rows above add to 400; the total says 410",
    adds: "The rows above add to 400",
    rows: ["North: 150", "South: 250"],
    column: "Sales",
  },
  "zh-CN": {
    head: "需要留意：计算有误",
    gap: "上面各行相加为 400，合计写的是 410",
    adds: "上面各行相加为 400",
    rows: ["华北: 150", "华南: 250"],
    column: "销售额",
  },
} as const;

describe.each(["file", "own-app", "note"] as const)("a total checked by %s", (route) => {
  test.each(["en", "zh-CN"] as const)(
    "a wrong one is given with its rows, and shown once the AI says it should add up (%s)",
    async (language) => {
      const words = WORDS[language];
      const at = await checkTotals(route, language, sales(language, "410"));

      expect(lineOf(at, "410")?.sums).toEqual([
        { id: 1, column: words.column, total: "410", rows: words.rows, addsTo: "400" },
      ]);
      expect(at.lines.filter((line) => line.sums)).toHaveLength(1);
      expect(at.rules).toContain("doesntAddUp");
      expect(await shownOn(at, language, "410")).toMatchObject({
        head: words.head,
        lines: [words.gap],
        verdict: "supported",
      });
      await at.core.close();
    },
    60_000,
  );

  test.each(["en", "zh-CN"] as const)(
    "a gap the AI doesn't confirm says nothing (%s)",
    async (language) => {
      const at = await checkTotals(route, language, sales(language, "410"), none);
      expect(lineOf(at, "410")?.sums).toHaveLength(1);
      expect(await shownOn(at, language, "410")).toMatchObject({
        shown: { state: "supported" },
        lines: [],
      });
      await at.core.close();
    },
    60_000,
  );

  test.each(["en", "zh-CN"] as const)(
    "a right one is given as any line is, and its card says what its rows add to (%s)",
    async (language) => {
      const at = await checkTotals(route, language, sales(language, "400"));
      expect(lineOf(at, "400")).toBeDefined();
      expect(at.lines.filter((line) => line.sums)).toEqual([]);
      expect(lineOf(at, "400")?.workings).toEqual([
        { id: 1, figure: "400", working: expect.any(String), comesTo: "400", agrees: true },
      ]);
      expect(await shownOn(at, language, "400")).toMatchObject({
        shown: { state: "supported" },
        lines: [WORDS[language].adds],
      });
      await at.core.close();
    },
    60_000,
  );
});

describe("what a total's result says afterwards", () => {
  test("a row changed above it asks for a new check, unless the total adds up again (#5150)", async () => {
    const at = await checkTotals("note", "en", sales("en", "410"), all, { headed: true });
    retype(at.client, "150", "155");
    expect((await shownOn(at, "en", "410")).shown).toEqual({
      state: "needs-recheck",
      why: "context",
    });
    retype(at.client, "155", "160");
    expect(await shownOn(at, "en", "410")).toMatchObject({
      shown: { state: "supported" },
      lines: ["The rows above add to 410"],
    });
    await at.core.close();
  }, 60_000);

  test("a gap the AI left unsaid is asked about again once a row above it changed", async () => {
    const at = await checkTotals("note", "en", sales("en", "410"), none, { headed: true });
    expect((await shownOn(at, "en", "410")).shown).toEqual({ state: "supported" });
    retype(at.client, "150", "165");
    expect((await shownOn(at, "en", "410")).shown).toEqual({
      state: "needs-recheck",
      why: "context",
    });
    await at.core.close();
  }, 60_000);

  test("a row changed while the AI reads it is given again before its word on the total counts", async () => {
    const at = await checkTotals("note", "en", sales("en", "410"), none, { headed: true });
    retype(at.client, "150", "165");
    let asked = 0;
    await at.check((line) => {
      if (!line.sums) return [];
      asked++;
      if (asked === 1) retype(at.client, "South", "Exports");
      return all(line);
    });
    expect(asked).toBe(2);
    expect((await shownOn(at, "en", "410")).lines).toEqual([
      "The rows above add to 415; the total says 410",
    ]);
    await at.core.close();
  }, 60_000);

  test("a gap over more rows than a page can name is left unsaid, and the total checked as ever", async () => {
    const site = (at: number) =>
      `Site ${at}, ${"past the lighthouse and the old harbour wall ".repeat(4).trim()}`;
    const sites = Array.from({ length: 20 }, (_, at) => [site(at), "21"]);
    const at = await checkTotals("note", "en", [["Site", "Boats"], ...sites, ["Total", "431"]]);
    expect(lineOf(at, "431")).toBeDefined();
    expect(at.lines.filter((line) => line.sums)).toEqual([]);
    expect(await shownOn(at, "en", "431")).toMatchObject({
      shown: { state: "supported" },
      lines: [],
    });
    await at.core.close();
  }, 60_000);

  test("a total its Documents contradict says in the check record that it doesn't add up too", async () => {
    const at = await checkTotals("note", "en", sales("en", "410"), all, {
      headed: true,
      verdict: "contradicted",
    });
    const out = await createTempDataFolder();
    await at.core.setOutputLocation(out);
    const saved = await at.core.saveCheckRecord(at.mindId);
    if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
    const csv = readFileSync(join(out, saved.file.name.replace(/\.(pdf|csv)$/u, ".csv")), "utf8");
    expect(csv).toContain("Doesn’t add up. The rows above add to 400; the total says 410.");
    await at.core.close();
  }, 60_000);

  test("two rows changed under a right total ask for a new check too", async () => {
    const at = await checkTotals("note", "en", sales("en", "400"), all, { headed: true });
    retype(at.client, "150", "160");
    retype(at.client, "250", "240");
    expect((await shownOn(at, "en", "400")).shown).toMatchObject({ state: "needs-recheck" });
    await at.core.close();
  }, 60_000);

  test("a wrong total reported as nothing to check still says so, and an id of no gap changes nothing", async () => {
    const verdict = "nothing to check";
    const at = await checkTotals("file", "en", sales("en", "410"), all, { verdict });
    expect((await shownOn(at, "en", "410")).head).toBe(WORDS.en.head);
    expect((await at.core.fileCorrections(at.mindId)).text.split("\n\n").slice(1)).toEqual([
      "1. Now: Total — 410\nDoesn’t add up. The rows above add to 400; the total says 410.",
    ]);
    await at.core.close();
    const other = await checkTotals("file", "en", sales("en", "410"), () => [99], { verdict });
    await expect(shownOn(other, "en", "410")).rejects.toThrow("No check on 410.");
    await other.core.close();
  }, 60_000);

  test("a total no Document holds still says it doesn't add up", async () => {
    const at = await checkTotals("file", "en", sales("en", "410"), all, { verdict: "not found" });
    expect(await shownOn(at, "en", "410")).toMatchObject({
      head: "Needs a look · Doesn’t add up",
      verdict: "unsupported",
    });
    await at.core.close();
  }, 60_000);

  test("the Figures list, the check record and the Word file's comment say it too", async () => {
    const { printed, printer } = fakePrinter();
    const at = await checkTotals("note", "en", sales("en", "410"), all, { headed: true, printer });
    const { rows } = await at.core.getFigureSchedule(at.mindId);
    expect(rows.find((row) => row.reading.chars === "410")?.footing[0]).toMatchObject({
      agrees: false,
      sum: 400,
    });

    const out = await createTempDataFolder();
    await at.core.setOutputLocation(out);
    const saved = await at.core.saveCheckRecord(at.mindId);
    if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
    const csv = readFileSync(join(out, saved.file.name.replace(/\.(pdf|csv)$/u, ".csv")), "utf8");
    expect(csv).toContain("Doesn’t add up. The rows above add to 400; the total says 410.");
    // Its own table says it, so the record doesn't give it as what a Document says, or tick it.
    const [record = ""] = (printed.at(-1)?.body ?? "")
      .split('<div class="record-item">')
      .filter((item) => item.includes("The rows above add to 400; the total says 410."));
    expect(record).toContain("<b>Doesn’t add up</b>");
    expect(record).not.toContain("What it says");
    expect(record).not.toContain("m5 12.5 4.5 4.5L19 7.5");

    const exported = await at.core.exportMind(at.mindId, {
      format: "docx",
      commentFailedChecks: true,
    });
    expect(exported.sentenceChecks.comments).toBe(1);
    await at.core.close();
  }, 60_000);

  test("a figure that is no sum of its rows never reaches the AI as one", async () => {
    const at = await checkTotals("note", "en", [
      ["Region", "Growth"],
      ["North", "15%"],
      ["South", "25%"],
      ["Total", "20%"],
    ]);
    expect(at.lines.filter((line) => line.sums)).toEqual([]);
    const spans = claimSpans(readMind(at.client), null);
    expect(spans.flatMap(({ check }) => check.sums ?? [])).toEqual([]);
    await at.core.close();
  }, 60_000);
});
