/**
 * The card of a Word file the User's AI saved (#3751): Open and Show in Finder, each press saying
 * why it didn't work under the card, as Export's saved line does. Only the newest press's problem
 * shows: an older one that fails late never puts its line under a newer one's.
 */
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";

/** A press's answer, held until the test settles it. */
function held() {
  let fail: (error: Error) => void = () => {};
  let done: () => void = () => {};
  const promise = new Promise<void>((resolve, reject) => {
    done = resolve;
    fail = reject;
  });
  return { promise, fail, done };
}

/** The card in a DOM with no layout, the system's Open and Show answered as each test says. */
async function mounted(open: () => Promise<void>, show: () => Promise<void>) {
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const bridge = new Proxy(
    { on: () => () => undefined },
    { get: (target, name) => (name === "on" ? target.on : vi.fn(async () => [])) },
  );
  const window = Object.assign(document.defaultView, {
    incarnamind: bridge,
    incarnamindFiles: { openSavedFile: open, showSavedFile: show },
  });
  for (const [key, value] of Object.entries({
    document,
    window,
    navigator: { platform: "MacIntel" },
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    vi.stubGlobal(key, value);
  }
  const path = "../../src/renderer/src/components/noteAsk/SavedFileCard.tsx";
  const { SavedFileCard } = (await import(path)) as {
    SavedFileCard: ComponentType<{
      file?: { path: string; name: string };
      handed?: {
        fileId: string;
        documentId: string | null;
        mindId: string | null;
        kind: "pptx" | "xlsx" | "docx" | "pdf";
        title: string;
        version: number;
        status: "checked" | "running" | "not-checked";
        why: string | null;
      };
    }>;
  };
  const { useAppStore } = await import("../../src/renderer/src/store");
  const openDocument = vi.fn(async () => null);
  const openMind = vi.fn();
  const setLanguage = (language: "en" | "zh-CN") => {
    useAppStore.setState({
      settings: { language, user: {}, device: { gettingStarted: {} }, meetingAudio: "mic" },
    } as never);
  };
  useAppStore.setState({ openDocument, openMind, documents: [], minds: [] });
  setLanguage("en");
  const container = document.createElement("div", {});
  document.body.append(container);
  const root = createRoot(container);
  const file = {
    path: "/Users/ada/Documents/IncarnaMind/Harbour brief.docx",
    name: "Harbour brief.docx",
  };
  await act(async () => root.render(createElement(SavedFileCard, { file })));
  const press = (testId: string) =>
    act(async () => {
      (container.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement | null)?.click();
    });
  return {
    container,
    SavedFileCard,
    root,
    setLanguage,
    useAppStore,
    openDocument,
    openMind,
    open: () => press("note-column-saved-open"),
    show: () => press("note-column-saved-show"),
    check: () => press("note-column-saved-check"),
    problem: () =>
      container.querySelector('[data-testid="note-column-saved-problem"]')?.textContent ?? null,
    why: () =>
      container.querySelector('[data-testid="note-column-saved-why"]')?.textContent ?? null,
    unmount: () => act(async () => root.unmount()),
  };
}

describe("the card of a Word file the User's AI saved", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  // protects=an Open that fails after a newer Show has said why it failed leaves the Show's line, the newest press's, under the card (#3751); fails_when=the older Open's late failure replaces the newer Show's line
  test("an older press that fails late keeps the newer press's problem", async () => {
    const opening = held();
    const card = await mounted(
      () => opening.promise,
      () => Promise.reject(new Error("The folder can't be shown.")),
    );
    await card.open();
    await card.show();
    expect(card.problem()).toContain("The folder can't be shown.");

    await act(async () => opening.fail(new Error("The file is open elsewhere.")));
    expect(card.problem()).toContain("The folder can't be shown.");
    expect(card.problem()).not.toContain("open elsewhere");
    await card.unmount();
  });

  // protects=an Open that fails after a newer Show worked shows no problem line at all: the newest press went well (#3751); fails_when=the older Open's late failure puts a line under the card
  test("an older press that fails after a newer one worked shows no problem", async () => {
    const opening = held();
    const card = await mounted(
      () => opening.promise,
      () => Promise.resolve(),
    );
    await card.open();
    await card.show();
    await act(async () => opening.fail(new Error("The file is open elsewhere.")));
    expect(card.problem()).toBeNull();
    await card.unmount();
  });

  // protects=a handed-over file with a check Note renders its real kind icon and label, primary Check button with tick, outlined Open button, and accessible names carrying the file's title in EN and zh-CN (#3653); fails_when=kind is hardcoded to docx, Check lacks primary styling/tick, or buttons omit the file name from their accessible names
  test("handed-over file with mindId renders real kind, primary Check and Open with accessible names, and shows User why when present", async () => {
    const card = await mounted(
      () => Promise.resolve(),
      () => Promise.resolve(),
    );
    card.useAppStore.setState({
      documents: [{ id: "doc-deck", name: "Board review" }] as never,
      minds: [{ id: "mind-check", title: "Board review" }] as never,
    });
    await act(async () =>
      card.root.render(
        createElement(card.SavedFileCard, {
          handed: {
            fileId: "file-deck",
            documentId: "doc-deck",
            mindId: "mind-check",
            kind: "pptx",
            title: "Board review",
            version: 1,
            status: "not-checked",
            why: null,
          },
        }),
      ),
    );
    expect(card.container.querySelector('[data-kind="pptx"]')).not.toBeNull();
    expect(
      card.container.querySelector('[data-testid="note-column-saved-kind"]')?.textContent,
    ).toBe("PowerPoint");
    const openBtn = card.container.querySelector('[data-testid="note-column-saved-open"]');
    const checkBtn = card.container.querySelector('[data-testid="note-column-saved-check"]');
    expect(openBtn?.textContent).toBe("Open");
    expect(openBtn?.getAttribute("aria-label")).toBe("Open “Board review”");
    expect(checkBtn?.textContent).toBe("Check");
    expect(checkBtn?.getAttribute("aria-label")).toBe("Check “Board review”");
    expect(checkBtn?.className).toContain("note-column-saved-check");
    expect(checkBtn?.querySelector("svg")).not.toBeNull();
    expect(card.container.querySelector('[data-testid="note-column-saved-show"]')).toBeNull();
    expect(card.why()).toBeNull();

    // User-facing why shows even when mindId is non-null (e.g. local-mode, no-documents, failed).
    const localWhy = "Not checked: “Keep everything on this computer” is on.";
    await act(async () =>
      card.root.render(
        createElement(card.SavedFileCard, {
          handed: {
            fileId: "file-deck",
            documentId: "doc-deck",
            mindId: "mind-check",
            kind: "pptx",
            title: "Board review",
            version: 1,
            status: "not-checked",
            why: localWhy,
          },
        }),
      ),
    );
    expect(card.why()).toBe(localWhy);

    await card.open();
    expect(card.openDocument).toHaveBeenCalledWith({ documentId: "doc-deck" });
    await card.check();
    expect(card.openMind).toHaveBeenCalledWith("mind-check");

    await act(async () => card.setLanguage("zh-CN"));
    expect(
      card.container.querySelector('[data-testid="note-column-saved-open"]')?.textContent,
    ).toBe("打开");
    expect(
      card.container
        .querySelector('[data-testid="note-column-saved-open"]')
        ?.getAttribute("aria-label"),
    ).toBe("打开“Board review”");
    expect(
      card.container.querySelector('[data-testid="note-column-saved-check"]')?.textContent,
    ).toBe("核对");
    expect(
      card.container
        .querySelector('[data-testid="note-column-saved-check"]')
        ?.getAttribute("aria-label"),
    ).toBe("核对“Board review”");
    await card.unmount();
  });

  // protects=a save_as_word card strips its .docx extension and renders Show in Finder as an icon button with tooltip and accessible name in EN and zh-CN (#3653); fails_when=.docx still shows on the card title or Show in Finder renders visible text or lacks tooltip/aria-label
  test("strips .docx extension and renders Show in Finder as an icon button with tooltip and accessible name", async () => {
    const card = await mounted(
      () => Promise.resolve(),
      () => Promise.resolve(),
    );
    expect(card.container.querySelector(".note-column-made-title")?.textContent).toBe(
      "Harbour brief",
    );
    const openBtn = card.container.querySelector('[data-testid="note-column-saved-open"]');
    const showBtn = card.container.querySelector('[data-testid="note-column-saved-show"]');
    expect(openBtn?.getAttribute("aria-label")).toBe("Open “Harbour brief”");
    expect(showBtn?.textContent).toBe("");
    expect(showBtn?.querySelector("svg")).not.toBeNull();
    expect(showBtn?.getAttribute("title")).toBe("Show in Finder");
    expect(showBtn?.getAttribute("aria-label")).toBe("Show “Harbour brief” in Finder");

    await act(async () => card.setLanguage("zh-CN"));
    expect(showBtn?.getAttribute("title")).toBe("在访达中显示");
    expect(showBtn?.getAttribute("aria-label")).toBe("在访达中显示“Harbour brief”");
    await card.unmount();
  });

  // protects=a handed-over file with mindId null (e.g. workbook over 1,000 typed numbers) offers only Open and shows plain-words why in one line (#3653, #3963); fails_when=Check button shows for null mindId or why line is missing
  test("handed-over file without mindId renders Open only and shows why in plain words", async () => {
    const card = await mounted(
      () => Promise.resolve(),
      () => Promise.resolve(),
    );
    card.useAppStore.setState({
      documents: [{ id: "doc-wb", name: "Large model" }] as never,
    });
    const why = "Not checked: more than 1,000 typed numbers.";
    await act(async () =>
      card.root.render(
        createElement(card.SavedFileCard, {
          handed: {
            fileId: "file-wb",
            documentId: "doc-wb",
            mindId: null,
            kind: "xlsx",
            title: "Large model",
            version: 1,
            status: "not-checked",
            why,
          },
        }),
      ),
    );
    expect(card.container.querySelector('[data-kind="xlsx"]')).not.toBeNull();
    expect(
      card.container.querySelector('[data-testid="note-column-saved-kind"]')?.textContent,
    ).toBe("Excel");
    expect(card.container.querySelector('[data-testid="note-column-saved-open"]')).not.toBeNull();
    expect(card.container.querySelector('[data-testid="note-column-saved-check"]')).toBeNull();
    expect(card.why()).toBe(why);
    await card.open();
    expect(card.openDocument).toHaveBeenCalledWith({ documentId: "doc-wb" });
    await card.unmount();
  });

  // protects=a handed-over Document moved to Recently deleted or deleted permanently hides Open and shows one deleted line in EN and zh-CN (#3653); fails_when=Open stays active for a deleted Document or the deleted line is missing
  test("hides Open and shows deleted line when a handed-over Document is removed from Library", async () => {
    const card = await mounted(
      () => Promise.resolve(),
      () => Promise.resolve(),
    );
    card.useAppStore.setState({
      documents: [{ id: "doc-deck", name: "Board review" }] as never,
      minds: [{ id: "mind-check", title: "Board review" }] as never,
    });
    await act(async () =>
      card.root.render(
        createElement(card.SavedFileCard, {
          handed: {
            fileId: "file-deck",
            documentId: "doc-deck",
            mindId: "mind-check",
            kind: "pptx",
            title: "Board review",
            version: 1,
            status: "checked",
            why: null,
          },
        }),
      ),
    );
    expect(card.container.querySelector('[data-testid="note-column-saved-open"]')).not.toBeNull();
    expect(card.why()).toBeNull();

    // Document deleted (Recently deleted or permanent delete): Open disappears, deleted line shows.
    await act(async () => {
      card.useAppStore.setState({ documents: [] });
    });
    expect(card.container.querySelector('[data-testid="note-column-saved-open"]')).toBeNull();
    expect(card.why()).toBe("Deleted from your Library.");

    // Check Note deleted too: Check button disappears as well.
    await act(async () => {
      card.useAppStore.setState({ minds: [] });
    });
    expect(card.container.querySelector('[data-testid="note-column-saved-check"]')).toBeNull();

    await act(async () => card.setLanguage("zh-CN"));
    expect(card.why()).toBe("已从资料库删除。");
    await card.unmount();
  });
});
