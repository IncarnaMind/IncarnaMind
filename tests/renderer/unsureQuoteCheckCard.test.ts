/**
 * Check card rendering for `unsure-word`, `no-text`, `document-removed`, and `outside-scope`
 * reasons in English and Simplified Chinese (#4346).
 */
import { Editor, type JSONContent } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type {
  CitationAttributes,
  ClaimCheckAttributes,
  ClaimCheckFailure,
  ScannedQuote,
  ScannedText,
} from "../../src/core/api";
import { CLAIM_CHECK_MARK, MIND_WORD_FIELD } from "../../src/core/api";
import type { Language } from "../../src/core/language";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { type ClaimCheckShown, readClaimCheck, storedCheck } from "../../src/shared/claimChecks";
import { reasonText } from "../../src/shared/claimReason";
import { translate } from "../../src/shared/i18n";
import { withPageConfirmed } from "../../src/shared/scanConfirmed";
import { unsureStretches, unsureWordsDetail, unsureWordsOf } from "../../src/shared/unsureWords";

const PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const BASE_CHECK: ClaimCheckAttributes = {
  id: "check",
  request: "request",
  action: "check-against-documents",
  state: "not-checked",
  text: "Water charges for Q3 totalled £2.4 million across all depots.",
  evidence: null,
  says: null,
  unsupported: null,
  calculation: null,
  reason: "unsure-word",
  detail: null,
  providerId: null,
  modelId: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [],
  excluded: [],
  checkedAt: "2026-12-13T00:00:00.000Z",
};

let root: Root | null = null;
let container: HTMLElement;
let editor: Editor | null = null;
let bridgeAnswers: Record<string, (...args: unknown[]) => Promise<unknown>> = {};

beforeEach(() => {
  bridgeAnswers = {};
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(document, "styleSheets", { value: [] });
  const window = document.defaultView;
  const lists = new Set([
    "listConversations",
    "listUserQuestions",
    "listApprovalRequests",
    "listConsentRequests",
    "listRegisteredDataFlows",
    "listFileWriteRequests",
  ]);
  const bridge = new Proxy(
    { on: () => () => undefined },
    {
      get: (each, name) => {
        if (name in each) return each[name as keyof typeof each];
        const key = String(name);
        if (key in bridgeAnswers) return bridgeAnswers[key];
        return lists.has(key) ? () => Promise.resolve([]) : () => Promise.resolve(undefined);
      },
    },
  );
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  const globals: Record<string, unknown> = {
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  container = document.createElement("div", {});
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  editor?.destroy();
  editor = null;
  container.remove();
  vi.unstubAllGlobals();
});

async function renderCard(options: {
  language: Language;
  reason: ClaimCheckFailure;
  detail: string | null;
  sentence: string;
  evidence?: CitationAttributes | null;
  documents?: { id: string; name: string; contentHash: string; path?: string }[];
  check?: Partial<ClaimCheckAttributes>;
  shown?: ClaimCheckShown;
  importedFrom?: { name: string; documentId?: string | null };
}) {
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({
    settings: { language: options.language, user: { personId: "person" } },
    documents: options.documents ?? [],
  } as never);
  const check: ClaimCheckAttributes = {
    ...BASE_CHECK,
    text: options.sentence,
    reason: options.reason,
    detail: options.detail,
    evidence: options.evidence ?? null,
    ...options.check,
  };
  const content: JSONContent[] = [
    {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: options.sentence,
          marks: [{ type: CLAIM_CHECK_MARK, attrs: storedCheck(check) }],
        },
      ],
    },
  ];
  const marks = await import("../../src/renderer/src/editor/claimChecks");
  const { confirmScanQuote } = await import("../../src/renderer/src/editor/ClaimScanQuotes");
  const live = new Editor({
    element: globalThis.document.createElement("div"),
    extensions: [...noteExtensions(), marks.ClaimChecks],
    content: { type: "doc", content },
  });
  editor = live;
  // The key the card's container holds from when it opened, as `OpenClaimPopover` does.
  const opened = marks.shownClaims(live.state)[0];
  const markKey = opened ? marks.markKeyOf(live.state, opened) : check.id;
  const claim = {
    check,
    reads: withPageConfirmed(check),
    from: 1,
    to: options.sentence.length + 1,
    sentence: { from: 1, to: options.sentence.length + 1, text: options.sentence },
    shown: options.shown ?? { state: "not-checked" as const, reason: options.reason },
  };
  const noop = () => undefined;
  const onCheckAgain = vi.fn();
  const cardPath = "../../src/renderer/src/editor/ClaimCheckCard.tsx";
  const { ClaimCard }: { ClaimCard: ComponentType<Record<string, unknown>> } = await import(
    cardPath
  );
  const doc = new Y.Doc();
  if (options.importedFrom) {
    doc.getMap(MIND_WORD_FIELD).set("file", {
      name: options.importedFrom.name,
      sha256: "abc",
      size: 100,
      part: "word/document.xml",
      documentId: options.importedFrom.documentId ?? null,
    });
  }
  await act(async () => {
    root?.render(
      createElement(ClaimCard, {
        rootRef: { current: null },
        claim,
        doc,
        heading: options.language === "zh-CN" ? "未核对" : "Not checked",
        onSourcePickerChange: noop,
        checking: false,
        verified: null,
        cited: [],
        fixes: false,
        notFound: false,
        keep: false,
        corrections: [],
        editor,
        decision: { kind: "none" },
        added: 0,
        onAdd: noop,
        onWiden: noop,
        onReplace: noop,
        partCitations: { claim, onAdd: noop, onWiden: noop, onReplace: noop },
        onCheckAgain,
        onCheckPart: noop,
        onUseWording: noop,
        onOpen: noop,
        fixable: false,
        onFix: noop,
        onFindSources: noop,
        onSearchWeb: noop,
        onRemove: noop,
        onMatchesPage: (quote: CitationAttributes) =>
          confirmScanQuote(live, marks.claimByKey(live.state, markKey), quote),
        onCut: noop,
        onCutSentence: noop,
        onKeep: noop,
        onCorrect: noop,
        use: false,
        onUse: noop,
        hint: null,
      }),
    );
    await Promise.resolve();
    await Promise.resolve();
  });
  return { onCheckAgain, editor };
}

/** The checks the Note's marks store now, paragraph by paragraph, as the app reads them back. */
function markedChecks(): (ClaimCheckAttributes | null)[] {
  const out: (ClaimCheckAttributes | null)[] = [];
  editor?.state.doc.forEach((block) => {
    let found: ClaimCheckAttributes | null = null;
    block.descendants((node) => {
      const mark = node.marks.find((each) => each.type.name === CLAIM_CHECK_MARK);
      if (mark && !found) found = readClaimCheck(mark.attrs);
    });
    out.push(found);
  });
  return out;
}

/** The check the sentence's mark stores now, as the app reads it back. */
const markedCheck = (): ClaimCheckAttributes | null =>
  markedChecks().find((each) => each !== null) ?? null;

describe("Check card scan and lookup reasons (#4346)", () => {
  // protects=reasonText returns the exact EN and ZH wording for unsure-word (named and unnamed), no-text (matching citation.reason.no-text), and document-removed (matching citation.reason.document-removed) (#4346); fails_when=a reason falls back to generic failure wording or drifts from Citation wording
  test.each([
    {
      language: "en" as const,
      word: "£2.4",
      unsureNamed:
        "Can’t check this quote: “£2.4” was read from a scan or picture. Compare it with the original.",
      unsureUnnamed:
        "Can’t check this quote: it was read from a scan or picture. Compare it with the original.",
    },
    {
      language: "zh-CN" as const,
      word: "61,200",
      unsureNamed: "无法核对这段引文：“61,200”识别自扫描件或图片，请对照原件核对。",
      unsureUnnamed: "无法核对这段引文：识别自扫描件或图片，请对照原件核对。",
    },
  ])(
    "formats reasonText accurately ($language)",
    ({ language, word, unsureNamed, unsureUnnamed }) => {
      const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
        translate(language, key, params);
      expect(reasonText(t, language, "unsure-word", word)).toBe(unsureNamed);
      expect(reasonText(t, language, "unsure-word", null)).toBe(unsureUnnamed);
      expect(reasonText(t, language, "no-text", null)).toBe(
        translate(language, "citation.reason.no-text"),
      );
      expect(reasonText(t, language, "document-removed", null)).toBe(
        translate(language, "citation.reason.document-removed"),
      );
    },
  );

  // protects=an unsure-word Check card shows the true reason naming the word, ScanLine, quote with unsure word highlight, ScanPagePicture, Open the page, and Check again in EN and ZH, with no Matches the page button and never the untrue no-evidence wording (#4346); fails_when=the card hides the scan evidence, shows no-evidence, omits Open the page, or adds Matches the page
  test.each([
    {
      language: "en" as const,
      word: "£2.4",
      docName: "Utility bill",
      quote: "Water charges for Q3 totalled £2.4 million across all depots.",
      expectedReason:
        "Can’t check this quote: “£2.4” was read from a scan or picture. Compare it with the original.",
      openLabel: "Open the page",
      checkAgainLabel: "Check again",
    },
    {
      language: "zh-CN" as const,
      word: "61,200",
      docName: "水电账单",
      quote: "第三季度水费合计 61,200 元，覆盖全部库区。",
      expectedReason: "无法核对这段引文：“61,200”识别自扫描件或图片，请对照原件核对。",
      openLabel: translate("zh-CN", "citation.open.page"),
      checkAgainLabel: translate("zh-CN", "claim.checkAgain"),
    },
  ])(
    "renders unsure-word Check card with scan line, unsure quote, page picture, and Open the page ($language)",
    async ({ language, word, docName, quote, expectedReason, openLabel, checkAgainLabel }) => {
      const start = quote.indexOf(word);
      const end = start + word.length;
      const scannedQuote: ScannedQuote = { from: "scan", unsure: [word] };
      const scannedText: ScannedText = {
        documentId: "doc-scan",
        contentHash: "hash-scan-1",
        pages: [
          {
            page: 1,
            text: quote,
            label: null,
            unsure: [[start, end]],
            anchors: [
              {
                start: 0,
                end: quote.length,
                target: "line-1",
                quad: [0.1, 0.2, 0.9, 0.2, 0.9, 0.28, 0.1, 0.28],
              },
            ],
          },
        ],
      };
      bridgeAnswers.readScannedQuote = async () => scannedQuote;
      bridgeAnswers.readScannedText = async () => scannedText;
      bridgeAnswers.readCitedPage = async () => ({
        data: PNG_1X1,
        type: "image/png",
        width: 100,
        height: 100,
      });

      const evidence: CitationAttributes = {
        passageId: "p-scan",
        documentId: "doc-scan",
        documentName: docName,
        contentHash: "hash-scan-1",
        pageFrom: 1,
        pageTo: 1,
        location: { kind: "page", from: 1, to: 1 },
        quote,
        check: "cant-check",
        checkReason: "unsure-word",
        unsure: [word],
      };

      await renderCard({
        language,
        reason: "unsure-word",
        detail: word,
        sentence: quote,
        evidence,
        documents: [{ id: "doc-scan", name: docName, contentHash: "hash-scan-1" }],
      });

      expect(container.querySelector('[data-testid="claim-reason"]')?.textContent).toBe(
        expectedReason,
      );
      expect(container.textContent).not.toContain(translate(language, "claim.reason.no-evidence"));
      expect(container.querySelector('[data-testid="citation-scan"]')?.textContent).toBe(
        translate(language, "citation.scan.unsure.one"),
      );
      expect(container.querySelector('[data-testid="claim-quote"]')?.textContent).toBe(quote);
      expect(container.querySelector('[data-testid="citation-unsure-word"]')?.textContent).toBe(
        word,
      );
      expect(container.querySelector('[data-testid="citation-scan-picture"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="claim-source"]')?.textContent).toBe(docName);
      expect(container.querySelector('[data-testid="claim-open"]')?.textContent).toBe(openLabel);
      expect(container.querySelector('[data-testid="claim-check-again"]')?.textContent).toBe(
        checkAgainLabel,
      );
      // A mark that kept no verdict has nothing to show on the User's word: a new Check instead.
      expect(container.querySelector('[data-testid="claim-matches-page"]')).toBeNull();
      expect(container.querySelector('[data-testid="citation-page-checked"]')).toBeNull();
      expect(container.textContent).not.toContain(translate(language, "citation.pageChecked"));
    },
  );

  // protects=a no-text Check card shows the Citation no-text wording, Document source, and Open the page without rendering a bogus quote, and document-removed shows the deleted-Document wording (#4346); fails_when=no-text shows a quote or hides Open the page, or document-removed shows no-evidence
  test.each(["en", "zh-CN"] as const)(
    "renders no-text and document-removed Check cards accurately (%s)",
    async (language) => {
      await renderCard({
        language,
        reason: "no-text",
        detail: null,
        sentence: "Archive page claim.",
        evidence: {
          passageId: "p-blank",
          documentId: "doc-blank",
          documentName: "Archive scan",
          contentHash: "hash-blank",
          pageFrom: 1,
          pageTo: 1,
          location: { kind: "page", from: 1, to: 1 },
          quote: "",
          check: "cant-check",
          checkReason: "no-text",
        },
        documents: [{ id: "doc-blank", name: "Archive scan", contentHash: "hash-blank" }],
      });
      expect(container.querySelector('[data-testid="claim-reason"]')?.textContent).toBe(
        translate(language, "citation.reason.no-text"),
      );
      expect(container.querySelector('[data-testid="claim-quote"]')).toBeNull();
      expect(container.querySelector('[data-testid="claim-open"]')?.textContent).toBe(
        translate(language, "citation.open.page"),
      );
      expect(container.querySelector('[data-testid="claim-source"]')?.textContent).toBe(
        "Archive scan",
      );

      await renderCard({
        language,
        reason: "document-removed",
        detail: null,
        sentence: "Deleted invoice claim.",
      });
      expect(container.querySelector('[data-testid="claim-reason"]')?.textContent).toBe(
        translate(language, "citation.reason.document-removed"),
      );
    },
  );

  // protects=adjacent unsure words in a quote are named as one stretch in both Chinese and English, separate stretches join with 、 in Chinese and ", " in English, and the Chinese closing quotation mark is U+201D ” (#4346); fails_when=adjacent CJK characters or English words are split by commas, Chinese uses an English comma, or the closing quote is wrong
  test("groups adjacent unsure words into one stretch and joins separate stretches per language on the Check card", async () => {
    // Adjacent Chinese characters ("八", "点", "六") read as one stretch "八点六" with U+201C/U+201D quotes.
    const zhQuote = "本月门店总客流量为十二万三千人次，环比增长百分之八点六。";
    const zhAdjacentUnsure = ["八", "点", "六"];
    const zhAdjacentDetail = unsureWordsDetail(unsureStretches(zhQuote, zhAdjacentUnsure));
    expect(zhAdjacentDetail).toBe("八点六");

    bridgeAnswers.readScannedQuote = async () => ({ from: "scan", unsure: zhAdjacentUnsure });
    bridgeAnswers.readScannedText = async () => ({
      documentId: "doc-zh",
      contentHash: "hash-zh",
      pages: [
        {
          page: 1,
          text: zhQuote,
          label: null,
          unsure: [
            [zhQuote.indexOf("八"), zhQuote.indexOf("八") + 1],
            [zhQuote.indexOf("点"), zhQuote.indexOf("点") + 1],
            [zhQuote.indexOf("六"), zhQuote.indexOf("六") + 1],
          ],
          anchors: [
            {
              start: 0,
              end: zhQuote.length,
              target: "line-1",
              quad: [0.1, 0.2, 0.9, 0.2, 0.9, 0.28, 0.1, 0.28],
            },
          ],
        },
      ],
    });
    bridgeAnswers.readCitedPage = async () => ({
      data: PNG_1X1,
      type: "image/png",
      width: 100,
      height: 100,
    });

    await renderCard({
      language: "zh-CN",
      reason: "unsure-word",
      detail: zhAdjacentDetail,
      sentence: "本月门店总客流量环比增长百分之八点六。",
      evidence: {
        passageId: "p-zh",
        documentId: "doc-zh",
        documentName: "三月运营报告",
        contentHash: "hash-zh",
        pageFrom: 1,
        pageTo: 1,
        location: { kind: "page", from: 1, to: 1 },
        quote: zhQuote,
        check: "cant-check",
        checkReason: "unsure-word",
        unsure: zhAdjacentUnsure,
      },
      documents: [{ id: "doc-zh", name: "三月运营报告", contentHash: "hash-zh" }],
    });
    const zhReason = container.querySelector('[data-testid="claim-reason"]')?.textContent ?? "";
    expect(zhReason).toBe(
      "无法核对这段引文：\u201c八点六\u201d识别自扫描件或图片，请对照原件核对。",
    );
    expect(container.querySelector('[data-testid="citation-scan"]')?.textContent).toBe(
      translate("zh-CN", "citation.scan.unsure.other", { count: 3 }),
    );
    expect(
      [...container.querySelectorAll('[data-testid="citation-unsure-word"]')].map(
        (el) => el.textContent,
      ),
    ).toEqual(["八", "点", "六"]);

    // Two separate Chinese stretches ("十二" and "八点六") join with Chinese enumeration comma "、".
    const zhTwoUnsure = ["十", "二", "八", "点", "六"];
    const zhTwoDetail = unsureWordsDetail(unsureStretches(zhQuote, zhTwoUnsure));
    bridgeAnswers.readScannedQuote = async () => ({ from: "scan", unsure: zhTwoUnsure });
    await renderCard({
      language: "zh-CN",
      reason: "unsure-word",
      detail: zhTwoDetail,
      sentence: "本月门店总客流量环比增长百分之八点六。",
      evidence: {
        passageId: "p-zh",
        documentId: "doc-zh",
        documentName: "三月运营报告",
        contentHash: "hash-zh",
        pageFrom: 1,
        pageTo: 1,
        location: { kind: "page", from: 1, to: 1 },
        quote: zhQuote,
        check: "cant-check",
        checkReason: "unsure-word",
        unsure: zhTwoUnsure,
      },
      documents: [{ id: "doc-zh", name: "三月运营报告", contentHash: "hash-zh" }],
    });
    expect(container.querySelector('[data-testid="claim-reason"]')?.textContent).toBe(
      "无法核对这段引文：\u201c十二、八点六\u201d识别自扫描件或图片，请对照原件核对。",
    );

    // Adjacent English words read as one stretch ("£2.4 million"); separate ones join with ", " in EN and "、" in ZH.
    const enQuote = "Water charges for Q3 totalled £2.4 million across 55 depots.";
    const enAdjacentDetail = unsureWordsDetail(unsureStretches(enQuote, ["£2.4", "million"]));
    expect(enAdjacentDetail).toBe("£2.4 million");
    const enSeparateDetail = unsureWordsDetail(unsureStretches(enQuote, ["£2.4", "55"]));
    const tEn = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("en", key, params);
    const tZh = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("zh-CN", key, params);
    expect(reasonText(tEn, "en", "unsure-word", enAdjacentDetail)).toBe(
      "Can’t check this quote: “£2.4 million” was read from a scan or picture. Compare it with the original.",
    );
    expect(reasonText(tEn, "en", "unsure-word", enSeparateDetail)).toBe(
      "Can’t check this quote: “£2.4, 55” was read from a scan or picture. Compare it with the original.",
    );
    expect(reasonText(tZh, "zh-CN", "unsure-word", enSeparateDetail)).toBe(
      "无法核对这段引文：\u201c£2.4、55\u201d识别自扫描件或图片，请对照原件核对。",
    );

    // Edge cases: repeated earlier character, line-break inside a stretch, and literal bracketed token.
    expect(unsureStretches("十八万三千人次，环比增长百分之八点六。", ["八", "点", "六"])).toEqual([
      "八点六",
    ]);
    expect(unsureStretches("同比增长百分之八点\n六。", ["八", "点", "六"])).toEqual(["八点六"]);
    expect(unsureStretches("The upgrade cost £2.4\nmillion.", ["£2.4", "million."])).toEqual([
      "£2.4 million.",
    ]);
    expect(unsureWordsOf(unsureWordsDetail(["[30]"]))).toEqual(["[30]"]);
  });
});

describe("Matches the page on a Check card (#4346)", () => {
  const word = "£2.4";
  const docName = "Utility bill";
  const documents = [{ id: "doc-scan", name: docName, contentHash: "hash-scan-1" }];
  const sentence = "Water charges for Q3 totalled £2.4 million across 14 depots.";
  const unsureQuote: CitationAttributes = {
    passageId: "p-scan",
    documentId: "doc-scan",
    documentName: docName,
    contentHash: "hash-scan-1",
    pageFrom: 1,
    pageTo: 1,
    location: { kind: "page", from: 1, to: 1 },
    quote: "Water charges for Q3 totalled £2.4 million.",
    check: "cant-check",
    checkReason: "unsure-word",
    unsure: [word],
  };
  const foundQuote: CitationAttributes = {
    passageId: "p-depots",
    documentId: "doc-scan",
    documentName: docName,
    contentHash: "hash-scan-1",
    pageFrom: 2,
    pageTo: 2,
    location: { kind: "page", from: 2, to: 2 },
    quote: "Charges cover 14 depots.",
    check: "found",
    checkReason: null,
  };
  const given = {
    verdict: "supported" as const,
    says: "The bill puts Q3 water charges at £2.4 million across 14 depots.",
    unsupported: null,
    calculation: null,
    found: [foundQuote],
  };

  beforeEach(() => {
    bridgeAnswers.readScannedQuote = async () => ({ from: "scan", unsure: [word] });
  });

  // protects=a Not checked card whose Check kept a verdict offers Matches the page with the Citation card's words, shows the quote it found beside, and pressing it keeps the User's word on that quote so the mark reads as the verdict, the card then saying it was checked on the page, in EN and ZH (#4346); fails_when=the control is missing, writes nothing, asks for a new Check, or the card still shows Not checked
  test.each(["en", "zh-CN"] as const)(
    "keeps the User's word and shows the verdict held back (%s)",
    async (language) => {
      await renderCard({
        language,
        reason: "unsure-word",
        detail: word,
        sentence,
        evidence: unsureQuote,
        documents,
        check: { given },
      });
      const press = container.querySelector<HTMLButtonElement>(
        '[data-testid="claim-matches-page"]',
      );
      expect(press?.textContent).toBe(translate(language, "citation.pageChecked"));
      expect(
        container.querySelector('[data-testid="claim-found-beside"] [data-testid="claim-quote"]')
          ?.textContent,
      ).toBe(foundQuote.quote);

      await act(async () => press?.click());
      const stored = markedCheck();
      expect(stored?.state).toBe("not-checked");
      expect(stored?.evidence?.pageChecked).toBe(true);
      if (!stored) throw new Error("the mark is gone");
      expect(withPageConfirmed(stored).state).toBe("supported");

      await renderCard({
        language,
        reason: "unsure-word",
        detail: word,
        sentence,
        documents,
        check: stored,
        shown: { state: "supported" },
      });
      expect(container.querySelector('[data-testid="claim-matches-page"]')).toBeNull();
      expect(container.querySelector('[data-testid="claim-page-checked"]')?.textContent).toBe(
        translate(language, "citation.pageChecked.done"),
      );
      expect(container.textContent).not.toContain(translate(language, "claim.checkAgain"));
    },
  );

  // protects=with two quotes the scan was unsure of, the first press leaves the mark Not checked and the card goes on to the second; the verdict shows only once both are confirmed (#4346); fails_when=one press shows the verdict while the other quote waits, or the card offers nothing for the second
  test("goes on to the next quote that waits", async () => {
    const second: CitationAttributes = {
      ...unsureQuote,
      passageId: "p-scan-2",
      pageFrom: 3,
      pageTo: 3,
      location: { kind: "page", from: 3, to: 3 },
      quote: "Charges cover 14 depots.",
      unsure: ["14"],
    };
    const press = () =>
      act(async () =>
        container.querySelector<HTMLButtonElement>('[data-testid="claim-matches-page"]')?.click(),
      );
    const card = (check: Partial<ClaimCheckAttributes>) =>
      renderCard({
        language: "en",
        reason: "unsure-word",
        detail: word,
        sentence,
        documents,
        check,
      });
    await card({ evidence: unsureQuote, given, scanQuotes: [second] });
    await press();
    const once = markedCheck();
    if (!once) throw new Error("the mark is gone");
    expect(withPageConfirmed(once).state).toBe("not-checked");
    await card(once);
    expect(container.querySelector('[data-testid="claim-matches-page"]')).not.toBeNull();
    await press();
    const twice = markedCheck();
    expect(twice?.scanQuotes?.[0]?.pageChecked).toBe(true);
    if (!twice) throw new Error("the mark is gone");
    expect(withPageConfirmed(twice).state).toBe("supported");
  });

  // protects=a press on Matches the page writes on the mark as it is when pressed, never the one the card was drawn with: a newer Check's mark is left as it is, and a paragraph put in above leaves the press on the sentence it was meant for (#4346); fails_when=the press writes the old check over a newer one, or marks the paragraph put in above
  test("writes on the mark as it is now, or nothing when a newer Check replaced it", async () => {
    await renderCard({
      language: "en",
      reason: "unsure-word",
      detail: word,
      sentence,
      evidence: unsureQuote,
      documents,
      check: { given },
    });
    const press = () =>
      act(async () =>
        container.querySelector<HTMLButtonElement>('[data-testid="claim-matches-page"]')?.click(),
      );
    const live = editor;
    if (!live) throw new Error("no editor");
    const drawn = markedCheck();
    if (!drawn) throw new Error("no mark");

    live.commands.insertContentAt(0, {
      type: "paragraph",
      content: [{ type: "text", text: sentence }],
    });
    await press();
    const [above, meant] = markedChecks();
    expect(above).toBeNull();
    expect(meant?.evidence?.pageChecked).toBe(true);

    const newer = {
      ...drawn,
      id: "newer",
      state: "supported" as const,
      reason: null,
      given: undefined,
    };
    const at = live.state.doc.child(0).nodeSize + 1;
    const markType = live.schema.marks[CLAIM_CHECK_MARK];
    if (!markType) throw new Error("no check mark in the schema");
    live.commands.command(({ tr }) => {
      tr.removeMark(at, at + sentence.length, markType);
      tr.addMark(at, at + sentence.length, markType.create(storedCheck(newer)));
      return true;
    });
    await press();
    expect(markedChecks()[1]).toMatchObject({ id: "newer", state: "supported" });
    expect(markedChecks()[1]?.evidence?.pageChecked).toBeUndefined();
  });

  // protects=a verdict that stands on its found quote keeps the scan's unsure quote on the card beside it, naming its word, in EN and ZH (#4346); fails_when=the unsure quote is dropped or its word isn't named
  test.each(["en", "zh-CN"] as const)(
    "keeps an unsure quote beside a verdict its found quote holds (%s)",
    async (language) => {
      await renderCard({
        language,
        reason: "unsure-word",
        detail: null,
        sentence,
        documents,
        check: {
          state: "supported",
          reason: null,
          says: given.says,
          evidence: foundQuote,
          scanQuotes: [unsureQuote],
        },
        shown: { state: "supported" },
      });
      const beside = container.querySelector('[data-testid="claim-scan-beside"]');
      expect(beside?.querySelector('[data-testid="citation-unsure-word"]')?.textContent).toBe(word);
      expect(beside?.querySelector('[data-testid="citation-scan"]')?.textContent).toBe(
        translate(language, "citation.scan.unsure.one"),
      );
      expect(container.querySelector('[data-testid="claim-matches-page"]')).toBeNull();
    },
  );
});

describe("a quote of a scanner's own hidden text (#5038)", () => {
  const evidence: CitationAttributes = {
    passageId: "p-survey",
    documentId: "doc-survey",
    documentName: "Energy survey",
    contentHash: "hash-survey-1",
    pageFrom: 1,
    pageTo: 1,
    location: { kind: "page", from: 1, to: 1 },
    quote: "The energy survey counted 472 units.",
    check: "found",
    checkReason: null,
  };
  const show = (language: Language) =>
    renderCard({
      language,
      reason: "unsure-word",
      detail: null,
      sentence: "The survey counted 472 units.",
      evidence,
      documents: [{ id: "doc-survey", name: "Energy survey", contentHash: "hash-survey-1" }],
      check: { state: "supported", reason: null },
      shown: { state: "supported" },
    });

  // protects=a quote whose words are the scanner's own is said to be that, with the page to compare it with, and its verdict stays (#5038); fails_when=a figure the scanner misread is quoted without a hint; no_claim=how the page is told to be a scanner's.
  test.each([
    ["en", "The scanner’s own text. Compare it with the page.", "Open the page"],
    ["zh-CN", "这是扫描仪自带的文字，请对照原页核对。", "打开该页"],
  ] as const)(
    "says so under the quote in %s, with its page to open",
    async (language, line, open) => {
      bridgeAnswers.isScannersText = () => Promise.resolve(true);
      await show(language);
      const shown = container.querySelector('[data-testid="scanners-text"]');
      expect(shown?.textContent).toContain(line);
      expect(shown?.querySelector('[data-testid="scanners-text-open"]')?.textContent).toBe(open);
      expect(container.querySelector('[data-testid="claim-quote"]')?.textContent).toContain("472");
    },
  );

  // protects=the line stays off every other quote (#5038); fails_when=a PDF a program made is called a scanner's; no_claim=which pages are one.
  test("says nothing of any other quote", async () => {
    bridgeAnswers.isScannersText = () => Promise.resolve(false);
    await show("en");
    expect(container.querySelector('[data-testid="claim-quote"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="scanners-text"]')).toBeNull();
  });
});

describe("a sentence Not checked for resting on what the check leaves out (#5070)", () => {
  const draft = { id: "doc-draft", name: "Lease draft", contentHash: "hash-draft-1" };
  const show = (language: Language, left: "shared-text" | "same-text", failed: ClaimCheckFailure) =>
    renderCard({
      language,
      reason: failed,
      detail: null,
      sentence: "The lease runs for ten years.",
      documents: [draft],
      check: {
        excluded: [{ documentId: draft.id, documentName: draft.name, reason: left }],
      },
    });
  const line = () => container.querySelector('[data-testid="claim-left-out"]');
  const countIt = () => container.querySelector('[data-testid="count-it"]');

  // protects=the card of a sentence refused for citing an earlier draft names the draft and offers Count it, its one way on; fails_when=the line shows on Not found alone
  test.each(["en", "zh-CN"] as const)("names the draft, with Count it (%s)", async (language) => {
    await show(language, "shared-text", "cites-itself");
    expect(line()?.textContent).toContain(
      translate(language, "evidence.excluded.sharedText", { name: draft.name }),
    );
    expect(countIt()).not.toBeNull();

    await show(language, "same-text", "cites-itself");
    expect(line()?.textContent).toBe(
      translate(language, "evidence.excluded.sameText", { name: draft.name }),
    );
    expect(countIt()).toBeNull();
  });

  test.each(["en", "zh-CN"] as const)(
    "on a Note imported from a file, names that file instead of the checked document (%s)",
    async (language) => {
      await renderCard({
        language,
        reason: "cites-itself",
        detail: null,
        sentence: "The lease runs for ten years.",
        documents: [draft],
        importedFrom: { name: "Lease.docx", documentId: "doc-imported" },
        check: {
          excluded: [{ documentId: draft.id, documentName: draft.name, reason: "same-text" }],
        },
      });
      expect(line()?.textContent).toContain("Lease.docx");
      expect(line()?.textContent).not.toContain("checked document");
      expect(line()?.textContent).not.toContain("正在核对的文档");

      await renderCard({
        language,
        reason: "cites-itself",
        detail: null,
        sentence: "The lease runs for ten years.",
        documents: [draft],
        importedFrom: { name: "Lease.docx", documentId: "doc-imported" },
        check: {
          excluded: [
            { documentId: draft.id, documentName: draft.name, reason: "checked-document" },
          ],
        },
      });
      expect(line()?.textContent).toContain("Lease.docx");
      expect(line()?.textContent).not.toContain("checked document");
      expect(line()?.textContent).not.toContain("正在核对的文档");

      await renderCard({
        language,
        reason: "cites-itself",
        detail: null,
        sentence: "The lease runs for ten years.",
        documents: [draft],
        importedFrom: { name: "Lease.docx", documentId: draft.id },
        check: {
          excluded: [
            { documentId: draft.id, documentName: draft.name, reason: "checked-document" },
          ],
        },
      });
      expect(line()?.textContent).toBe(
        translate(language, "evidence.excluded.importedFile", { name: draft.name }),
      );
    },
  );

  // protects=a check that failed for another reason names no draft; fails_when=the line shows on every Not checked card
  test("says nothing of it when the check failed for another reason", async () => {
    await show("en", "shared-text", "consent-widened");
    expect(line()).toBeNull();
  });

  test.each([
    { language: "en", name: "Sales", folder: "2026-11", other: "2026-10" },
    { language: "zh-CN", name: "销售表", folder: "11月", other: "10月" },
  ] as const)(
    "names the folder of a source another file has the name of ($language)",
    async (each) => {
      const source = { id: "now", name: each.name, contentHash: "hash-now" };
      const options = {
        language: each.language,
        reason: "unsure-word",
        detail: null,
        sentence: "North 454.",
        evidence: {
          passageId: "p",
          documentId: source.id,
          documentName: each.name,
          contentHash: source.contentHash,
          pageFrom: 1,
          pageTo: 1,
          location: { kind: "page", from: 1, to: 1 },
          quote: "North 454",
          check: "found",
          checkReason: null,
          unsure: [],
        },
      } as const;
      const folder = () => container.querySelector('[data-testid="claim-source-folder"]');
      const now = { ...source, path: `/r/${each.folder}/s.xlsx` };
      const before = { ...source, id: "before", path: `/r/${each.other}/s.xlsx` };
      await renderCard({ ...options, documents: [now, before] } as never);
      expect(container.querySelector('[data-testid="claim-source"]')?.textContent).toBe(each.name);
      expect(folder()?.textContent).toBe(each.folder);
      expect(
        container.querySelector('[data-testid="claim-open-quote"]')?.getAttribute("title"),
      ).toContain(`${each.name} · ${each.folder}`);

      await renderCard({ ...options, documents: [now] } as never);
      expect(folder()).toBeNull();
    },
  );
});
