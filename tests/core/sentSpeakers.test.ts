import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { expect, test } from "vitest";
import { MIND_SETTINGS_FIELD } from "../../src/core";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { part, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { fakePrinter } from "../helpers/printer";

const LINES = [
  ["Me", "I send the offer on Monday."],
  ["Them", "We start with twelve depots."],
  ["Speaker 2", "The setup fee is fine."],
  ["Speaker ?", "Nobody told the drivers."],
  ["Speaker 3", "I send the list on Wednesday."],
] as const;

const clock = (seconds: number) => `00:00:${String(seconds).padStart(2, "0")}.000`;

async function setUp(authorName: string | null) {
  const { printer, printed } = fakePrinter();
  const core = startCore(await createTempDataFolder(), { now: manualClock().now, printer });
  const out = await createTempDataFolder();
  await core.setOutputLocation(out);
  await core.updateSettings({ user: { authorName } });
  const vtt = LINES.map(
    ([who, said], at) => `${clock(at * 10 + 1)} --> ${clock(at * 10 + 5)}\n<v ${who}>${said}`,
  );
  const [call] = await addAndProcess(core, [
    await writeSourceFile(
      await createTempDataFolder(),
      "Call.vtt",
      `WEBVTT\n\n${vtt.join("\n\n")}\n`,
    ),
  ]);
  if (!call) throw new Error("No Transcript.");
  await core.setTranscriptSpeakers({
    documentId: call.id,
    speakers: { labels: { "Speaker 3": "Marta Olsen" }, lines: {} },
  });
  const mind = await core.createMind({ title: "Call" });
  const client = await connectToMind(core, mind.id);
  writeMind(
    client,
    LINES.map(
      ([speaker, quote], at): JSONContent => ({
        type: "paragraph",
        content: [
          { type: "text", text: `Point ${at + 1}` },
          {
            type: "citation",
            attrs: {
              passageId: `passage-${at}`,
              documentId: call.id,
              documentName: call.name,
              contentHash: call.contentHash,
              pageFrom: 1,
              pageTo: 1,
              location: {
                kind: "time",
                from: (at * 10 + 1) * 1000,
                to: (at * 10 + 5) * 1000,
                speaker,
              },
              quote,
              check: "found",
            },
          },
        ],
      }),
    ),
  );
  client.doc.getMap(MIND_SETTINGS_FIELD).set("bibliography", "shown");
  await client.settled();
  return { core, mind, out, printed };
}

const LABELS = /\b(?:Me|Them|Speaker [\d?]+)\s*·|(?:我|对方|发言人 ?[\d?]+)\s*·/u;

test.each([
  ["en", "Dana Whitfield", "Dana Whitfield · 0:01"],
  ["zh-CN", "Dana Whitfield", "Dana Whitfield · 0:01"],
  ["en", null, "0:01"],
] as const)(
  "a file names the User and the Speakers they named, and gives only the time for the others (%s, %s)",
  async (language, authorName, mine) => {
    const { core, mind, out, printed } = await setUp(authorName);
    await core.updateSettings({ user: { language } });
    const made = async (format: "markdown" | "docx" | "pdf" | "share-page") =>
      (await core.exportMind(mind.id, { format })).data;
    const decode = (data: Uint8Array) => new TextDecoder().decode(data);
    const word = unzip(await made("docx"));
    await made("pdf");
    await core.saveCheckRecord(mind.id);
    const csv = readdirSync(out).find((name) => name.endsWith(".csv")) ?? "";
    const files = {
      markdown: decode(await made("markdown")),
      word: part(word, "word/footnotes.xml") + part(word, "word/document.xml"),
      pdf: JSON.stringify(printed[0]),
      page: decode(await made("share-page")),
      recordPdf: JSON.stringify(printed[1]),
      recordCsv: readFileSync(join(out, csv), "utf8"),
    };
    for (const [name, text] of Object.entries(files)) {
      expect(text, name).toContain(mine);
      expect(text, name).toContain("0:11");
      expect(text, name).toContain("Marta Olsen · 0:41");
      expect(text, name).not.toMatch(LABELS);
    }
    core.close();
  },
);
