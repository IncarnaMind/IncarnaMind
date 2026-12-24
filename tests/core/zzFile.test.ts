import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { beforeAll, test } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore } from "../helpers/checkedFiles";
import { writeSourceFile } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { editMind } from "../helpers/minds";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { readMind } from "../helpers/minds";
const D = resolve("walk/named-sources/files/drafts");
const OUT = resolve("../out/named");
beforeAll(buildAgentShim, 60_000);
const parts = (bytes: Uint8Array) => {
  const zip = unzip(bytes);
  const doc = zip.get("word/document.xml")?.toString("utf8") ?? "";
  const bare = doc.replace(/<w:commentRange(?:Start|End)[^>]*\/>/g, "").replace(/<w:r>(?:<w:rPr>(?:(?!<\/w:rPr>).)*<\/w:rPr>)?<w:commentReference[^>]*\/><\/w:r>/g, "");
  return { zip, doc, bare, fields: [...doc.matchAll(/<w:instrText[^>]*>([^<]*)</g)].map((m) => m[1]?.trim()), text: bare.replace(/<\/w:p>/g, "\n").replace(/<w:instrText[^>]*>[^<]*<\/w:instrText>/g, "").replace(/<[^>]+>/g, "") };
};
test.each(["Literature review draft", "Background report", "第二章 文献综述"].filter((_, i) => (process.env.RUN ?? "ABC").includes("ABC"[i] as string)))("%s", async (name) => {
  const zhDraft = name.startsWith("第");
  const wrong = zhDraft ? "实时电价显示使用电量下降13.5%" : "a kitchen display cut electricity use by 14%";
  const files = await checkedFilesCore("Okafor and Lind found that electricity use fell by 9%.\n\n张伟等的试验中用电量下降8.6%。", (text) =>
    text.includes(wrong) && /Okafor|张伟/.test(text) ? { verdict: "contradicted", change: zhDraft ? { replace: "13.5%", with: "8.6%" } : { replace: "14%", with: "9%" } } : "not found");
  const bytes = readFileSync(join(D, `${name}.docx`));
  const { document, check } = await files.checked(await writeSourceFile(files.files, `${name}.docx`, bytes));
  const before = parts(bytes);
  const log: unknown[] = [name];
  const report = (label: string, data: Uint8Array) => {
    const after = parts(data);
    writeFileSync(join(OUT, `${label}-${zhDraft ? "C" : name[0]}.docx`), data);
    const a = before.text.split("\n"), b = after.text.split("\n");
    log.push({ label, sameXml: after.bare === before.bare, fieldsBefore: before.fields.length, fieldsAfter: after.fields.length, lost: before.fields.filter((f) => !after.fields.includes(f)).map((f) => f?.slice(0, 60)), changed: a.map((l, i) => (l === b[i] ? null : [l.slice(0, 200), b[i]?.slice(0, 200)])).filter(Boolean).slice(0, 6), lines: [a.length, b.length],
      parts: [...before.zip.keys()].filter((k) => !after.zip.get(k)?.equals(before.zip.get(k) as Buffer)), added: [...after.zip.keys()].filter((k) => !before.zip.has(k)) });
  };
  const comments = await files.core.exportMind(check.targetId, { format: "docx", commentFailedChecks: true, checkComments: true } as never);
  report("commented", comments.data);
  const opened = await files.core.editFileAsNote({ kind: "file", documentId: document.id });
  if (opened.kind !== "opened") throw new Error(opened.kind);
  const client = await connectToMind(files.core, opened.mind.id);
  const untouched = await files.core.exportMind(opened.mind.id, { format: "docx" });
  report("untouched", untouched.data);
  const marks = claimSpans(readMind(client), null).filter((s) => s.check.state === "contradicted").map((s) => [s.sentence.text, s.check.change]);
  log.push({ marks });
  let done = 0;
  const swap = (node: { text?: string; content?: unknown[] }): never => {
    if (typeof node.text === "string" && node.text.includes(wrong) && done === 0) { done++; return { ...node, text: node.text.replace(zhDraft ? "13.5%" : "14%", zhDraft ? "8.6%" : "9%") } as never; }
    return (node.content ? { ...node, content: (node.content as never[]).map(swap) } : node) as never;
  };
  editMind(client, (blocks) => blocks.map((b) => swap(b as never)));
  await client.settled();
  report("edited", (await files.core.exportMind(opened.mind.id, { format: "docx" })).data);
  log.push({ done });
  writeFileSync(join(OUT, `file-${zhDraft ? "C" : name[0]}.json`), JSON.stringify(log, null, 1));
}, 100_000);
