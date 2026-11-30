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
  for (const [key, value] of Object.entries({ document, window, IS_REACT_ACT_ENVIRONMENT: true })) {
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
  useAppStore.setState({ openDocument, openMind, documents: [] });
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

  // protects=a handed-over file with a check Note renders its real kind icon and label, offers Open (Library Document) and Check (check Note), and never leaks AI-instruction why text (#3653); fails_when=kind is hardcoded to docx, Check button is missing, or AI instructions show on the card
  test("handed-over file with mindId renders real kind, Open and Check actions, and hides AI why", async () => {
    const card = await mounted(
      () => Promise.resolve(),
      () => Promise.resolve(),
    );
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
            why: "Not checked yet: call check_mind_yourself with its mindId.",
          },
        }),
      ),
    );
    expect(card.container.querySelector('[data-kind="pptx"]')).not.toBeNull();
    expect(
      card.container.querySelector('[data-testid="note-column-saved-kind"]')?.textContent,
    ).toBe("PowerPoint");
    expect(
      card.container.querySelector('[data-testid="note-column-saved-open"]')?.textContent,
    ).toBe("Open");
    expect(
      card.container.querySelector('[data-testid="note-column-saved-check"]')?.textContent,
    ).toBe("Check");
    expect(card.container.querySelector('[data-testid="note-column-saved-show"]')).toBeNull();
    expect(card.why()).toBeNull();

    await card.open();
    expect(card.openDocument).toHaveBeenCalledWith({ documentId: "doc-deck" });
    await card.check();
    expect(card.openMind).toHaveBeenCalledWith("mind-check");

    await act(async () => card.setLanguage("zh-CN"));
    expect(
      card.container.querySelector('[data-testid="note-column-saved-open"]')?.textContent,
    ).toBe("打开");
    expect(
      card.container.querySelector('[data-testid="note-column-saved-check"]')?.textContent,
    ).toBe("核对");
    await card.unmount();
  });

  // protects=a save_as_word card strips its .docx extension so Word, PowerPoint and Excel cards share one title form (#3653); fails_when=.docx still shows on the card title
  test("strips .docx extension on save_as_word card title", async () => {
    const card = await mounted(
      () => Promise.resolve(),
      () => Promise.resolve(),
    );
    expect(card.container.querySelector(".note-column-made-title")?.textContent).toBe(
      "Harbour brief",
    );
    await card.unmount();
  });

  // protects=a handed-over file with mindId null (e.g. workbook over 1,000 typed numbers) offers only Open and shows plain-words why in one line (#3653, #3963); fails_when=Check button shows for null mindId or why line is missing
  test("handed-over file without mindId renders Open only and shows why in plain words", async () => {
    const card = await mounted(
      () => Promise.resolve(),
      () => Promise.resolve(),
    );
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
});
