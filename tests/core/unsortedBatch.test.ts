/**
 * A batch of a file's lines whose sort reply can't be read is sorted once more in the same press
 * (#4170); if it still can't be read, those lines are left not checked without losing the rest of
 * the check (#3506).
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { checkGenerate, checkReply, isCheckRun, sentenceOf } from "../helpers/checks";
import { sortReply } from "../helpers/claimSentences";
import { addAndProcess } from "../helpers/documents";
import { checkFile } from "../helpers/fileChecks";
import {
  type Handed,
  handOver,
  NORTH,
  OFFICE,
  PLANS,
  started,
  structured,
} from "../helpers/handedFiles";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { type ModelCall, scriptedModel } from "../helpers/models";
import { plainDeck } from "../helpers/pptx";

const FILLERS = Array.from({ length: 10 }, (_, index) => `Remark ${index + 1} on the quays.`);

/** A model that sorts and checks as PLANS say, with `sort` choosing what a sort replies. */
function model(sort: (call: { system: string; prompt: string }) => string, calls: ModelCall[]) {
  return scriptedModel(
    (call) => {
      calls.push(call);
      return checkReply(call, PLANS);
    },
    {
      generate(call) {
        if (call.question === "find-claims") return { text: sort(call) };
        return checkGenerate(PLANS)(call);
      },
    },
  );
}

const sortedAsPlanned = ({ prompt }: { prompt: string }) =>
  sortReply(prompt, (text) => (text in PLANS ? "claim" : "no"));

async function shown(core: Awaited<ReturnType<typeof started>>["core"], mindId: string) {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const versions = new Map((await core.listDocuments()).map((each) => [each.id, each.contentHash]));
  return claimSpans(readMind(client), null).map((span) => [
    span.sentence.text,
    claimCheckShown(span.check, {
      footing: "not-yet-known",
      text: span.sentence.text,
      versions,
      folderId: null,
      scope: null,
    }),
  ]);
}

describe("a batch of lines the sort can't read (#3506)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);
  afterEach(() => vi.restoreAllMocks());

  // protects=one batch of lines whose sort reply can't be read, twice, leaves those lines not checked and logs what the model gave, while the other batches' lines are checked, and the next check sorts them again; fails_when=the whole check fails, the lines are shown checked, nothing is logged, or they are never sorted again
  it("leaves a batch whose reply can't be read not checked, checks the rest, and sorts it again at the next check", async () => {
    let readable = false;
    const warnings: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...said: unknown[]) => {
      warnings.push(said.map(String).join(" "));
    });
    const calls: ModelCall[] = [];
    const { core, coast, writer, files } = await started(calls, {
      model: model((call) => {
        // The batch that holds the last line, alone in its own, gets no sort at all.
        if (!readable && call.prompt.includes(OFFICE)) return "I'm sorry, I can't sort these.";
        return sortedAsPlanned(call);
      }, calls),
    });
    const agent = await connectLegacyAgent(writer.launch);
    const path = join(files, "Harbour review.pptx");
    await writeFile(
      path,
      plainDeck([{ title: "Harbour review", lines: [NORTH, ...FILLERS] }, { lines: [OFFICE] }]),
    );

    const first = structured<Handed>(await handOver(agent, { path, folderId: coast.id }));
    expect(first).toMatchObject({ status: "checked", supported: 1 });
    expect(new Set(calls.filter(isCheckRun).map(sentenceOf))).toEqual(new Set([NORTH]));
    expect(warnings.join("\n")).toMatch(/couldn't be read, twice.*I'm sorry, I can't sort these/);
    const mindId = first.mindId ?? "";
    const marks = await shown(core, mindId);
    expect(marks.map(([text, check]) => [text, (check as { state: string }).state])).toEqual([
      [NORTH, "supported"],
      [OFFICE, "not-checked"],
    ]);
    expect(JSON.stringify(marks[1])).toContain("malformed");

    readable = true;
    const documentId = (await core.handedFileOf(mindId))?.file.documentId ?? "";
    const { start } = await checkFile(core, documentId);
    expect(start).toMatchObject({ kind: "app", result: { kind: "checked" } });
    const later = await shown(core, mindId);
    expect(later.map(([text, check]) => [text, (check as { state: string }).state])).toEqual([
      [NORTH, "supported"],
      [OFFICE, "supported"],
    ]);
  });

  // protects=one press sorts a batch again when its reply couldn't be read, as finding and checking pressed apart did before #4170, so a reply the model garbles once loses no claim; fails_when=the press leaves the batch's lines not checked after one unreadable sort
  it("one press sorts a batch again when its first sort can't be read, and checks every line", async () => {
    const warnings: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...said: unknown[]) => {
      warnings.push(said.map(String).join(" "));
    });
    const calls: ModelCall[] = [];
    const { core, files } = await started(calls, {
      model: model((call) => {
        // Unreadable until one sort has given up on the batch.
        const unread = !warnings.some((each) => each.includes("couldn't be read, twice"));
        if (unread && call.prompt.includes(OFFICE)) return "I'm sorry, I can't sort these.";
        return sortedAsPlanned(call);
      }, calls),
    });
    const path = join(files, "Harbour review.pptx");
    await writeFile(
      path,
      plainDeck([{ title: "Harbour review", lines: [NORTH, ...FILLERS] }, { lines: [OFFICE] }]),
    );
    const [deck] = await addAndProcess(core, [path]);
    const { start, client } = await checkFile(core, deck?.id ?? "");

    expect(start).toMatchObject({
      kind: "app",
      result: { kind: "checked", claims: 2, checked: 2 },
    });
    expect(warnings.filter((each) => each.includes("couldn't be read, twice"))).toHaveLength(1);
    expect(new Set(calls.filter(isCheckRun).map(sentenceOf))).toEqual(new Set([NORTH, OFFICE]));
    await client?.settled();
    const versions = new Map(
      (await core.listDocuments()).map((each) => [each.id, each.contentHash]),
    );
    const states = client
      ? claimSpans(readMind(client), null).map((span) => [
          span.sentence.text,
          claimCheckShown(span.check, {
            footing: "not-yet-known",
            text: span.sentence.text,
            versions,
            folderId: null,
            scope: null,
          }).state,
        ])
      : [];
    expect(states).toEqual([
      [NORTH, "supported"],
      [OFFICE, "supported"],
    ]);
  });
});
