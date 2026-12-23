/** What goes along when a checked file is sent back to whoever wrote it (#110, #4992). */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, test } from "vitest";
import type { ExportMindOptions } from "../../src/core/api";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore } from "../helpers/checkedFiles";
import { writeSourceFile } from "../helpers/documents";
import { textOf, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { editMind, note, writeMind } from "../helpers/minds";
import { paragraph, wordFile } from "../helpers/word";

beforeAll(buildAgentShim, 60_000);

const OPTIONS: ExportMindOptions = {
  format: "docx",
  commentFailedChecks: true,
  checkComments: true,
};

const WORDS = {
  en: {
    facts: "The ferry carried 412,000 passengers in 2025.\n\nThe harbour has 42 moorings.",
    wrong: "The ferry carried 421,000 passengers in 2025.",
    change: { replace: "421,000", with: "412,000" },
    missing: "Every freight van used the north ramp.",
    write: "Write: The ferry carried 412,000 passengers in 2025.",
    notFound: "Not found in the Documents checked",
  },
  "zh-CN": {
    facts: "2025年渡轮共运送旅客41.2万人次。\n\n港口共有42个泊位。",
    wrong: "2025年渡轮共运送旅客42.1万人次。",
    change: { replace: "42.1万", with: "41.2万" },
    missing: "所有货车都使用北侧坡道。",
    write: "改为：2025年渡轮共运送旅客41.2万人次。",
    notFound: "未在核对的文档中找到",
  },
} as const;

const SOURCE = "Harbour facts";
const commentsIn = (file: Uint8Array): string =>
  textOf(unzip(file).get("word/comments.xml")?.toString("utf8") ?? "");

describe.each(["en", "zh-CN"] as const)("a colleague's file sent back, %s", (language) => {
  const words = WORDS[language];
  const setup = async () => {
    const files = await checkedFilesCore(words.facts, (text) =>
      text === words.wrong ? { verdict: "contradicted", change: words.change } : "not found",
    );
    const { core } = files;
    await core.updateSettings({ user: { language } });
    const body = [words.wrong, words.missing].map((line) => paragraph(line)).join("");
    const path = await writeSourceFile(files.files, "Report.docx", wordFile({ body }));
    const { document, check } = await files.checked(path);
    return { ...files, document, targetId: check.targetId };
  };

  // protects=whoever wrote the file reads what is wrong and what to write, and the User learns which of their Documents that names; fails_when=a comment lacks the corrected sentence, says the User's Folder, or the Saved line isn't told a Document's name
  test("its comments say what to write and where that stands, and which Documents they name is told", async () => {
    const { core, targetId } = await setup();
    const exported = await core.exportMind(targetId, OPTIONS);
    const comments = commentsIn(exported.data);
    expect(comments).toContain(words.write);
    expect(comments).toContain(SOURCE);
    expect(comments).toContain(words.notFound);
    expect(comments).not.toContain("Coast");
    expect(exported.sentenceChecks.comments).toBe(2);
    expect(exported.commentsTell).toEqual({ names: [SOURCE] });
    expect(exported.markAiText).toBeNull();
    const list = await core.fileCorrections(targetId);
    expect(list.text).toContain(words.notFound);
    expect(list.tells).toEqual({ names: [SOURCE] });
  });

  // protects=#110: written again without quotes and names, the same file and the copied list hold nothing of the User's Documents, and Undo gives the first one back; fails_when=a name, a quote or the AI's reason is still in either, a comment or its correction is lost, or a second file is written
  test("without quotes and names, the result and what to write are all that stays", async () => {
    const { core, targetId } = await setup();
    const saved = await core.saveMindExport(targetId, OPTIONS);
    if (saved.status !== "saved") throw new Error(saved.status);
    const { path } = saved.file;
    const first = readFileSync(path);
    const again = await core.rewriteMindExport(
      targetId,
      { ...OPTIONS, withoutSources: true },
      path,
    );
    if (again.status !== "saved") throw new Error(again.status);
    expect(again.file.path).toBe(path);
    expect(again.sentenceChecks).toMatchObject({ comments: 2, commented: true });
    expect(again.commentsTell).toBeUndefined();
    const comments = commentsIn(readFileSync(path));
    const list = await core.fileCorrections(targetId, true);
    expect(list.tells).toBeUndefined();
    for (const text of [comments, list.text]) {
      expect(text).toContain(words.write);
      expect(text).toContain(words.notFound);
      expect(text).not.toContain(SOURCE);
      expect(text).not.toMatch(/[“（(]/u);
    }
    await core.restoreMindExport(path, again.step);
    expect(readFileSync(path).equals(first)).toBe(true);
  });

  // protects=#4050: a source kept inside its Folder isn't counted among the names that go out, as nothing of it does; fails_when=it is named to the User as sent
  test("a source kept inside its Folder isn't named, nor counted as named", async () => {
    const { core, targetId } = await setup();
    const source = (await core.listDocuments()).find(({ name }) => name.startsWith(SOURCE));
    if (!source) throw new Error("The source is gone.");
    const folder = await core.createLibraryGroup({ name: "Private", description: "" });
    await core.updateLibraryGroup(folder.id, {
      name: folder.name,
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(source.id, folder.id);
    const { data, commentsTell } = await core.exportMind(targetId, OPTIONS);
    expect(commentsIn(data)).not.toContain(SOURCE);
    expect(commentsTell).toBeUndefined();
    expect((await core.fileCorrections(targetId)).tells).toBeUndefined();
  });
});

// protects=the User's own Note goes out without quotes and names as a checked file does, and is never thought to while its Citations still give them (#5062); fails_when=a comment still names a Document, or a Note with a Citation takes the option
test("a Note is written without quotes and names, unless it has Citations", async () => {
  const words = WORDS.en;
  const { core, coast, press } = await checkedFilesCore(words.facts, () => ({
    verdict: "contradicted",
    change: words.change,
  }));
  const { id } = await core.createMind({ title: "Memo" });
  const client = await connectToMind(core, id);
  writeMind(client, [note(words.wrong)]);
  await core.moveToFolder({ mindIds: [id], documentIds: [], folderId: coast.id });
  await client.settled();
  await press({ kind: "note", mindId: id });
  const exported = async (withoutSources: boolean) =>
    core.exportMind(id, { ...OPTIONS, withoutSources });
  const named = await exported(false);
  expect(commentsIn(named.data)).toContain(SOURCE);
  expect(named.commentsTell).toEqual({ names: [SOURCE] });
  const bare = await exported(true);
  expect(commentsIn(bare.data)).toContain(words.write);
  expect(commentsIn(bare.data)).not.toContain(SOURCE);
  expect(bare.commentsTell).toBeUndefined();

  const [source] = await core.listDocuments();
  if (!source) throw new Error("The source is gone.");
  editMind(client, (blocks) => [
    ...blocks,
    {
      type: "paragraph",
      content: [
        { type: "text", text: "The harbour has 42 moorings." },
        {
          type: "citation",
          attrs: {
            passageId: "p",
            documentId: source.id,
            documentName: source.name,
            contentHash: source.contentHash,
            pageFrom: 1,
            pageTo: 1,
            quote: "The harbour has 42 moorings.",
            check: "found",
            checkReason: null,
          },
        },
      ],
    },
  ]);
  await client.settled();
  await expect(exported(true)).rejects.toThrow("Citations");
  core.close();
});
