import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ChatProvider, ChatReadiness } from "../../src/core/api";
import type { CheckProblem } from "../../src/renderer/src/checks";
import { mountViewerDom } from "../helpers/viewerDom";

vi.hoisted(() => {
  if (!("window" in globalThis)) {
    const stubDoc = {
      oninput: null,
      documentElement: { style: {} },
      createElement: () => ({ oninput: null, style: {} }),
    };
    Object.assign(globalThis, { window: { document: stubDoc }, document: stubDoc });
  }
});

const PROVIDER: ChatProvider = {
  id: "anthropic",
  kind: "anthropic",
  name: "Anthropic",
  baseUrl: null,
  apiKeyHint: "sk-ant-...",
  modelId: "claude-haiku-5-5",
  active: true,
  local: false,
} as unknown as ChatProvider;

describe("CheckBadge staleNotReady guard (#4241)", () => {
  test("clears a stored no-provider problem as soon as any provider is set up, even while consent is needed", async () => {
    const { isStaleNotReadyProblem } = await import(
      "../../src/renderer/src/editor/checkButtonState"
    );
    const storedNoProvider: CheckProblem = {
      kind: "not-ready",
      readiness: { ready: false, reason: "no-provider" },
    };

    expect(isStaleNotReadyProblem(storedNoProvider, null)).toBe(false);
    expect(isStaleNotReadyProblem(storedNoProvider, { ready: false, reason: "no-provider" })).toBe(
      false,
    );
    // Provider set up, consent still needed -> clears stored no-provider problem!
    expect(
      isStaleNotReadyProblem(storedNoProvider, {
        ready: true,
        provider: PROVIDER,
        modelId: "claude-haiku-5-5",
        consent: "needed",
      }),
    ).toBe(true);
    expect(
      isStaleNotReadyProblem(storedNoProvider, {
        ready: true,
        provider: PROVIDER,
        modelId: "claude-haiku-5-5",
        consent: "accepted",
      }),
    ).toBe(true);
    expect(
      isStaleNotReadyProblem(storedNoProvider, {
        ready: false,
        reason: "missing-api-key",
        provider: PROVIDER,
        modelId: "claude-haiku-5-5",
      }),
    ).toBe(true);
  });

  test("keeps the consent guard for other stored not-ready reasons and never clears non-not-ready problems", async () => {
    const { isStaleNotReadyProblem } = await import(
      "../../src/renderer/src/editor/checkButtonState"
    );
    const consentNeeded: ChatReadiness = {
      ready: true,
      provider: PROVIDER,
      modelId: "claude-haiku-5-5",
      consent: "needed",
    };
    const consentAccepted: ChatReadiness = {
      ready: true,
      provider: PROVIDER,
      modelId: "claude-haiku-5-5",
      consent: "accepted",
    };

    for (const reason of [
      "missing-api-key",
      "api-key-unreadable",
      "consent-declined",
      "sign-in-required",
      "local-mode",
    ] as const) {
      const stored: CheckProblem = {
        kind: "not-ready",
        readiness: { ready: false, reason, provider: PROVIDER, modelId: "claude-haiku-5-5" },
      };
      expect(isStaleNotReadyProblem(stored, consentNeeded), `reason=${reason} consent=needed`).toBe(
        false,
      );
      expect(
        isStaleNotReadyProblem(stored, consentAccepted),
        `reason=${reason} consent=accepted`,
      ).toBe(true);
    }

    expect(
      isStaleNotReadyProblem({ kind: "failed", error: new Error("boom") }, consentAccepted),
    ).toBe(false);
    expect(isStaleNotReadyProblem({ kind: "no-documents", folderId: null }, consentAccepted)).toBe(
      false,
    );
  });
});

describe("ReferencesLine and ReferenceCheckList aligned wording (EN & zh-CN, #4241)", () => {
  let dom: ReturnType<typeof mountViewerDom>;

  beforeEach(() => {
    dom = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
  });

  afterEach(async () => {
    const { useReferenceChecks } = await import("../../src/renderer/src/referenceChecks");
    useReferenceChecks.setState({ byMind: {} });
    vi.unstubAllGlobals();
    await dom.unmount();
  });

  for (const lang of ["en", "zh-CN"] as const) {
    test(`summary, group headings, and rows agree for not-listed and not-found entries (${lang})`, async () => {
      const { useReferenceChecks } = await import("../../src/renderer/src/referenceChecks");
      const { ReferencesLine } = await import("../../src/renderer/src/editor/ReferencesLine");

      vi.stubGlobal("navigator", { languages: [lang] });
      const mindId = "file:ref-wording-1";
      useReferenceChecks.setState({
        byMind: {
          [mindId]: {
            kind: "checked",
            references: [
              {
                blockId: "b-nl-1",
                reference: "Marlowe, T. (2019). Unlisted work one.",
                mark: "not-listed",
                service: null,
                record: null,
                differences: [],
                reason: null,
              },
              {
                blockId: "b-nl-2",
                reference: "Marlowe, T. (2020). Unlisted work two.",
                mark: "not-listed",
                service: null,
                record: null,
                differences: [],
                reason: null,
              },
              {
                blockId: "b-f-1",
                reference: "Hochreiter, S. (1997). Long short-term memory.",
                mark: "found",
                service: "crossref",
                record: {
                  title: "Long Short-Term Memory",
                  authors: [{ family: "Hochreiter", given: "Sepp" }],
                  year: 1997,
                  doi: "10.1162/neco.1997.9.8.1735",
                },
                differences: [],
                reason: null,
              },
            ],
          },
        },
      });

      await act(async () => {
        dom.root.render(
          createElement(ReferencesLine, {
            mindId,
            count: 3,
            withheld: 0,
            waiting: false,
            onShow: vi.fn(),
          }),
        );
      });

      const summary = dom.container.querySelector('[data-testid="references-done"]')?.textContent;
      const notListedGroup = dom.container.querySelector(
        '[data-testid="references-group-not-listed"]',
      );
      const notFoundGroup = dom.container.querySelector(
        '[data-testid="references-group-not-found"]',
      );
      expect(notFoundGroup).toBeNull();
      expect(notListedGroup).not.toBeNull();

      if (lang === "en") {
        expect(summary).toContain("2 not in Crossref or OpenAlex");
        expect(summary).not.toContain("not found");
        expect(notListedGroup?.textContent).toContain("2 not in Crossref or OpenAlex");
        expect(notListedGroup?.textContent).toContain("Not in Crossref or OpenAlex");
        expect(notListedGroup?.textContent).toContain("the work may still exist");
      } else {
        expect(summary).toContain("2 条在 Crossref 和 OpenAlex 中都没有");
        expect(summary).not.toContain("未找到");
        expect(notListedGroup?.textContent).toContain("2 条在 Crossref 和 OpenAlex 中都没有");
        expect(notListedGroup?.textContent).toContain("Crossref 和 OpenAlex 中都没有");
        expect(notListedGroup?.textContent).toContain("但文献仍可能存在");
      }

      // Now add a confirmed not-found (invalid DOI) entry alongside not-listed: both counts and groups appear separately.
      await act(async () => {
        useReferenceChecks.setState({
          byMind: {
            [mindId]: {
              kind: "checked",
              references: [
                {
                  blockId: "b-nf-1",
                  reference: "Fake, A. (2024). Bad DOI. doi:10.9999/does-not-exist",
                  mark: "not-found",
                  service: "crossref",
                  record: null,
                  differences: [],
                  reason: null,
                },
                {
                  blockId: "b-nl-1",
                  reference: "Marlowe, T. (2019). Unlisted work one.",
                  mark: "not-listed",
                  service: null,
                  record: null,
                  differences: [],
                  reason: null,
                },
              ],
            },
          },
        });
      });

      const mixedSummary =
        dom.container.querySelector('[data-testid="references-done"]')?.textContent ?? "";
      const mixedNotFound = dom.container.querySelector(
        '[data-testid="references-group-not-found"]',
      );
      const mixedNotListed = dom.container.querySelector(
        '[data-testid="references-group-not-listed"]',
      );
      expect(mixedNotFound).not.toBeNull();
      expect(mixedNotListed).not.toBeNull();
      if (lang === "en") {
        expect(mixedSummary).toContain("1 not found");
        expect(mixedSummary).toContain("1 not in Crossref or OpenAlex");
        expect(mixedNotFound?.textContent).toContain("No work has this DOI or arXiv number");
        expect(mixedNotListed?.textContent).toContain("Not in Crossref or OpenAlex");
      } else {
        expect(mixedSummary).toContain("1 条未找到");
        expect(mixedSummary).toContain("1 条在 Crossref 和 OpenAlex 中都没有");
        expect(mixedNotFound?.textContent).toContain("这个 DOI 或 arXiv 编号不对应任何作品");
        expect(mixedNotListed?.textContent).toContain("Crossref 和 OpenAlex 中都没有");
      }
    });
  }
});
