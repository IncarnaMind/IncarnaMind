import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import { claimSpans, claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { noteHealth } from "../../src/renderer/src/editor/healthCounts";
import { mindCheckOf } from "../../src/shared/mindCheck";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, isCheckRun, type Plan, sentenceOf } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, note, readMind, writeMind } from "../helpers/minds";
import type { ModelCall } from "../helpers/models";
import { fakePrinter } from "../helpers/printer";

const WORDS = [
  {
    language: "en",
    on: "The ferry carried 218,600 people in 2025.",
    off: "A single ticket cost €4.20 in 2025.",
    item: "The harbour had 14 berths in 2025.",
    says: "No Document says so.",
    row: ["Sentences", "Supported 1", "Not checked 1"],
    whole: ["Sentences", "Supported 1"],
  },
  {
    language: "zh-CN",
    on: "2025年渡轮共运送乘客218,600人次。",
    off: "2025年单程票价为4.20欧元。",
    item: "2025年港口共有14个泊位。",
    says: "没有文档提到这一点。",
    row: ["句子", "有依据 1", "未核对 1"],
    whole: ["句子", "有依据 1"],
  },
] as const;

/** The Note with its last two Blocks switched out, or on again. */
const switched = (included: false | null) => (blocks: JSONContent[]) =>
  blocks.map((block, at) =>
    at < blocks.length - 2
      ? block
      : { ...block, attrs: { ...block.attrs, includeInContext: included } },
  );

async function ferry({ on, off, item }: (typeof WORDS)[number]) {
  const calls: ModelCall[] = [];
  const plans: Record<string, Plan> = Object.fromEntries(
    [on, off, item].map((quote) => [quote, { verdict: "supported", quote }]),
  );
  const { printed, printer } = fakePrinter();
  const { core } = await startAgentsCore(checkingModel(plans, calls), { printer });
  const [source] = await addAndProcess(core, [
    await writeSourceFile(await createSourceFolder(), "Ferry.md", [on, off, item].join("\n\n")),
  ]);
  const folder = await core.createLibraryGroup({ name: "Ferry", description: "" });
  await core.assignDocumentGroup(source?.id ?? "", folder.id);
  /** What the page shows of the Note. */
  const page = async (client: MindClient) => {
    await client.settled();
    const doc = readMind(client);
    const { claims, kept } = claimsOf(doc, {
      footing: "not-yet-known",
      versions: null,
      folderId: folder.id,
      scope: null,
    });
    const run = mindCheckOf(client.doc);
    const health = noteHealth(doc, {
      claims,
      kept,
      skipped: new Set(run?.skipped ?? []),
      checkReads: run?.reads,
      citationCheck: () => "found",
    });
    return {
      marked: claimSpans(doc, null).map(({ sentence }) => sentence.text),
      supported: health.supported,
      checkable: health.checkable,
      toCheck: health.toCheck.map((at) => doc.resolve(at).parent.textContent),
    };
  };
  const checked = () => [...new Set(calls.filter(isCheckRun).map(sentenceOf))];
  return { core, folderId: folder.id, calls, checked, page, printed };
}

describe.each(WORDS)("a Block switched out of what an AI reads ($language)", (words) => {
  beforeAll(buildAgentShim, 60_000);
  const { on, off, item, says } = words;

  // protects=ADR-0022: a paragraph or list the User switched out goes to no check of the Note, gets no new mark and isn't counted as to check, while words of it the User selects are checked and keep their mark; fails_when=Check sends its sentences to a model, or the page says they still wait
  it("is left out of the Note's check, and checked when the User selects it", async () => {
    const { core, folderId, calls, checked, page } = await ferry(words);
    const { id: mindId } = await core.createMind({ title: "Ferry", folderId });
    const client = await connectToMind(core, mindId);
    const single = note(off);
    const list = {
      type: "bulletList",
      attrs: { id: "list" },
      content: [{ type: "listItem", content: [note(item)] }],
    };
    writeMind(client, switched(false)([note(on), single, list]));
    expect((await page(client)).toCheck).toEqual([on]);

    await core.checkMind({ requestId: "all", mindId, mode: "all" });
    expect(checked()).toEqual([on]);
    expect(await page(client)).toEqual({ marked: [on], supported: 1, checkable: 1, toCheck: [] });
    expect(await core.planMindCheck(mindId, "changed")).toMatchObject({ kind: "unchanged" });
    expect(
      await core.planMindCheck(mindId, "changed", false, undefined, [single.attrs?.id, "list"]),
    ).toEqual({ kind: "nothing" });

    await core.checkSentences({
      requestId: "selected",
      mindId,
      action: "check-against-documents",
      from: { blockId: single.attrs?.id, offset: 0 },
      to: { blockId: single.attrs?.id, offset: off.length },
    });
    expect(checked()).toEqual([on, off]);
    const asked = calls.length;
    await core.checkMind({ requestId: "again", mindId, mode: "all" });
    expect(new Set(calls.slice(asked).filter(isCheckRun).map(sentenceOf))).toEqual(new Set([on]));
    expect(await page(client)).toEqual({
      marked: [on, off],
      supported: 2,
      checkable: 2,
      toCheck: [],
    });

    editMind(client, switched(null));
    expect(await page(client)).toMatchObject({ supported: 2, toCheck: [item] });
  }, 60_000);

  // protects=what leaves the computer says a Block the User switched out wasn't checked; fails_when=the list of corrections or the record's row of sentences reads as if every sentence had been, or the row says so of a Note that was checked whole
  it("still counts as not checked in the record and its list of corrections", async () => {
    const { core, folderId, page, printed } = await ferry(words);
    await core.updateSettings({ user: { language: words.language } });
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    /** The row of sentences in the PDF, and in the CSV beside it. */
    const rows = async () => {
      const saved = await core.saveCheckRecord(mindId);
      if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
      const pdf = printed.at(-1)?.body ?? "";
      const csv = readFileSync(join(out, saved.file.name.replace(/\.pdf$/, ".csv")), "utf8");
      const [label] = words.row;
      return [
        pdf.match(`>${label}</th><td><div>([^<]*)`)?.[1],
        csv.split(/\r?\n/).find((line) => line.startsWith(`${label},`)),
      ];
    };
    const rowsOf = ([label, ...counts]: readonly string[]) => [
      counts.join(" · "),
      `${label},${counts.join("; ")}`,
    ];
    const { id: mindId } = await core.createMind({ title: "Ferry", folderId });
    const client = await connectToMind(core, mindId);
    const left = note(off);
    writeMind(client, [note(on), { ...left, attrs: { ...left.attrs, includeInContext: false } }]);
    await core.checkMind({ requestId: "all", mindId, mode: "all" });
    expect((await page(client)).toCheck).toEqual([]);
    if (words.language === "en")
      expect((await core.fileCorrections(mindId)).text).toContain("1 not checked yet");
    expect(await rows()).toEqual(rowsOf(words.row));
    writeMind(client, [note(on)]);
    await client.settled();
    await core.checkMind({ requestId: "whole", mindId, mode: "all" });
    expect(await rows()).toEqual(rowsOf(words.whole));
  }, 60_000);

  // protects=ADR-0022: a connected AI's check of the Note isn't given a Block the User switched out, and is once it is switched on; fails_when=check_mind_yourself gives its sentences
  it("is left out of a connected AI's check", async () => {
    const { core, folderId, page } = await ferry(words);
    await core.setAgentsEnabled(true);
    const pairing = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folderId],
      propose: true,
    });
    const agent = await connectLegacyAgent(pairing.launch);
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await agent.callTool({ name, arguments: args });
      expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
      return result.structuredContent as {
        mindId: string;
        task: string;
        sentences: { n: number; text: string }[];
        counts: Record<string, number>;
      };
    };
    const given = async () =>
      (await call("check_mind_yourself", { mindId })).sentences.map(({ text }) => text);
    const { mindId } = await call("create_mind", {
      title: "Ferry",
      markdown: [on, off, `- ${item}`].join("\n\n"),
    });
    const client = await connectToMind(core, mindId);
    await client.settled();
    editMind(client, switched(false));
    await client.settled();

    const { task, sentences } = await call("check_mind_yourself", { mindId });
    expect(sentences.map(({ text }) => text)).toEqual(["Ferry", on]);
    const results = [
      { n: 1, verdict: "nothing to check" },
      { n: 2, verdict: "not found", explanation: says },
    ];
    const { counts } = await call("report_check", { mindId, task, results });
    expect(counts).toEqual({ needLook: 1, notChecked: 2 });
    expect(await page(client)).toMatchObject({ marked: [on], checkable: 1, toCheck: [] });

    editMind(client, switched(null));
    await client.settled();
    expect(await given()).toEqual([off, item]);
  }, 60_000);
});
