import { describe, expect, test } from "vitest";
import type { AskedQuote, CitationLocation } from "../../src/core/api";
import type { Language } from "../../src/core/language";
import { areaLabel } from "../../src/renderer/src/editor/areaWords";
import { translate } from "../../src/shared/i18n";

const t =
  (language: Language) =>
  (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(language, key, params);

const quote = (
  location: CitationLocation | null,
  check?: AskedQuote["check"],
  checkReason?: AskedQuote["checkReason"],
): AskedQuote => ({
  documentId: "doc-1",
  documentName: "Report.pdf",
  quote: "",
  pageFrom: null,
  pageTo: null,
  location,
  pick: "area",
  ...(check !== undefined && { check }),
  ...(checkReason !== undefined && { checkReason }),
});

const page: CitationLocation = {
  kind: "page",
  from: 7,
  to: 7,
  area: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
};
const headingless: CitationLocation = {
  kind: "section",
  heading: null,
  area: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
};

describe("an area's chip words", () => {
  test("names its place in English and Chinese", () => {
    expect(areaLabel(quote(page), t("en"))).toEqual({ where: "p. 7", label: "Figure · p. 7" });
    expect(areaLabel(quote(page), t("zh-CN"))).toEqual({
      where: "第 7 页",
      label: "图 · 第 7 页",
    });
  });

  test("names no place where its section has no heading, rather than a trailing separator", () => {
    expect(areaLabel(quote(headingless), t("en"))).toEqual({ where: "", label: "Figure" });
    expect(areaLabel(quote(headingless), t("zh-CN"))).toEqual({ where: "", label: "图" });
  });
});
