import { expect, test, vi } from "vitest";
import type { CheckedUnits } from "../../src/core/wordRedline/selfCheck";
import { createTempDataFolder, startCore } from "../helpers/core";
import { importDrafts } from "../helpers/redlines";
import { paragraph, table, wordFile } from "../helpers/word";

vi.mock("../../src/core/wordRedline/selfCheck", () => ({
  checkUnits: (units: CheckedUnits["wrong"]): CheckedUnits => ({ wrong: units, prints: new Map() }),
}));

test("a redline that doesn't give both drafts back isn't opened, and the log says only the kinds of Block", async () => {
  const errors: [event: string, fields: unknown][] = [];
  const log = {
    info() {},
    warn() {},
    error: (event: string, fields?: unknown) => void errors.push([event, fields]),
  };
  const core = startCore(await createTempDataFolder(), { log });
  const draft = (rate: string) =>
    wordFile({ body: paragraph(`Margin is ${rate}.`) + table([["Rate", rate]]) });
  const { document } = await importDrafts(core, draft("2.25%"), draft("2.50%"));
  const notes = (await core.listMinds()).map((mind) => mind.id);

  await expect(core.compareWordVersions(document.id)).rejects.toMatchObject({
    wording: { key: "error.redline.notRight" },
  });

  expect((await core.listMinds()).map((mind) => mind.id)).toEqual(notes);
  expect(errors).toEqual([
    ["word.redline.notRight", { documentId: document.id, blocks: "paragraph, table", text: false }],
  ]);
  core.close();
});
