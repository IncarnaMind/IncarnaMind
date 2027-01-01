import { expect, test } from "vitest";
import type { Language } from "../../src/core/language";
import { documentFix, fixReason } from "../../src/renderer/src/documentFix";
import { documentStatusText } from "../../src/renderer/src/documentStatus";
import { type MessageKey, translate } from "../../src/shared/i18n";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { wordFile } from "../helpers/word";

const DEEP = 50_000;

test("a Word file of tables in tables without end says it can't be read, and offers no Retry", async () => {
  const core = startCore(await createTempDataFolder());
  const body = `${"<w:tbl><w:tr><w:tc>".repeat(DEEP)}<w:p/>${"</w:tc></w:tr></w:tbl>".repeat(DEEP)}`;
  const path = await writeSourceFile(await createSourceFolder(), "很深.docx", wordFile({ body }));
  const [document] = await addAndProcess(core, [path]);
  if (!document) throw new Error("The file wasn't added.");

  const said = (language: Language) => {
    const t = (key: MessageKey) => translate(language, key);
    const fix = documentFix(document);
    return fix && [fixReason(fix, t), documentStatusText(document, t, language, null)];
  };
  expect(documentFix(document)).toMatchObject({ open: true, retry: null });
  expect(said("en")?.[0]).toBe("This file can’t be read");
  expect(said("zh-CN")?.[0]).toBe("无法读取此文件");
});
