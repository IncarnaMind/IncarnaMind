import {   readFile,  writeFile } from "node:fs/promises";
import {  join } from "node:path";
import { describe, expect, test } from "vitest";
import {   setUpWithDocuments } from "../helpers/citations";
import { createTempDataFolder } from "../helpers/core";
import { type ModelCall, scriptedModel } from "../helpers/models";

/**
 * The assistant does what the app can (#1110), through the core's public interface as the
 * window asks: it finds what to act on with list_commands and runs commands on it with
 * run_command. A change inside IncarnaMind runs at once and one Undo takes back the Run; a file
 * saved outside the Output location and files added from a folder wait for the User. The model's
 * choices are scripted; real models' are tried by hand.
 */

const DOCUMENTS = [
  { name: "Northwind invoice March.md", contents: "# March\n\nNorthwind billed 1,200 euros.\n" },
  { name: "Northwind invoice April.md", contents: "# April\n\nNorthwind billed 1,400 euros.\n" },
  { name: "Lease Harbour Street.md", contents: "# Harbour Street\n\nThe rent is 900 euros.\n" },
  { name: "Draft plan.md", contents: "# Plan\n\nA first draft.\n" },
];

type Step = (results: ModelCall["results"]) => { tool: string; input: unknown };

/** A model that makes these calls, one a step, each from what the earlier ones returned, then replies. */
const calling = (...steps: Step[]) =>
  scriptedModel((call) => {
    const made = call.results.filter((each) =>
      /^(?:list_commands|run_command|search_documents)$/.test(each.tool),
    ).length;
    const step = steps[made];
    return step ? { calls: [step(call.results)] } : { text: "Done." };
  });

/** The ids list_commands last found. */
const idsFound = (results: ModelCall["results"]): string[] => {
  const listed = results.filter((each) => each.tool === "list_commands").at(-1)?.text ?? "";
  return [...listed.matchAll(/^- (\S+): /gm)].map((match) => match[1] ?? "");
};

const find =
  (name: string, kind = "document"): Step =>
  () => ({
    tool: "list_commands",
    input: { kind, name },
  });

const run =
  (command: string, input: Record<string, unknown> = {}): Step =>
  (results) => ({
    tool: "run_command",
    input: { command, ids: idsFound(results), ...input },
  });











describe("Commands that reach outside IncarnaMind wait for the User (#1110)", {
  timeout: 60_000,
}, () => {
  const exportMind = (folder?: string) =>
    calling(
      find("Tides", "mind"),
      run("mind.export", { format: "markdown", ...(folder && { folder }) }),
    );







  // protects=a preview that can't check the folder's names says so, instead of showing names it couldn't read; fails_when=every error but "not there" is treated as a free name; no_claim=the text of the failure.
  test("a preview whose folder can't be read fails rather than checking its names", async () => {
    const folder = join(await createTempDataFolder(), "not-a-folder");
    await writeFile(folder, "A file, not a folder.");
    const { core, mind } = await setUpWithDocuments(exportMind(folder), DOCUMENTS);
    await expect(
      core.previewMindExport(mind.id, { format: "markdown" }, folder),
    ).rejects.toMatchObject({ code: "ENOTDIR" });
    expect(await readFile(folder, "utf8")).toBe("A file, not a folder.");
  });














});


