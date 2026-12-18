/**
 * The first Record's sheet (#1252) downloads the speech model only where it shows it: this copy
 * transcribes Meetings itself and the first run left the route open. A route chosen at the first
 * run, or a copy with no transcriber here, gets the sheet without the model, and neither showing
 * nor closing it starts a download the User never chose.
 */
import { DOMParser } from "linkedom";
import type { ComponentType } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Settings, TranscriptionModelStatus } from "../../src/core/api";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
Object.defineProperty(page, "styleSheets", { value: [] });
const view = page.defaultView;
Object.assign(view.HTMLElement.prototype, {
  showModal() {
    (this as unknown as { open: boolean }).open = true;
  },
  close() {
    (this as unknown as { open: boolean }).open = false;
  },
});

const NOT_DOWNLOADED: TranscriptionModelStatus = {
  name: "speech",
  host: "huggingface.co",
  state: "not-downloaded",
  downloadedBytes: 0,
  totalBytes: 2_500_000,
  error: null,
};
const bridge = {
  on: () => () => undefined,
  getTranscriptionModel: vi.fn(async () => NOT_DOWNLOADED),
  downloadTranscriptionModel: vi.fn(async () => undefined),
};
const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});
Object.assign(view, { incarnamind: methods, incarnamindFiles: methods });
const globals: Record<string, unknown> = {
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  Element: view.Element,
  Event: view.Event,
  Node: view.Node,
  MutationObserver: view.MutationObserver,
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => undefined,
  IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
vi.stubGlobal("navigator", { userAgent: "node" });

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useAppStore } = await import("../../src/renderer/src/store");
const { useRequests } = await import("../../src/renderer/src/requests");
// Loaded by path, as the other component tests are: the node typecheck reads no JSX.
const sheetPath = "../../src/renderer/src/components/meetings/FirstRecordingSheet.tsx";
const { FirstRecordingSheet }: { FirstRecordingSheet: ComponentType } = await import(sheetPath);

let unmount: (() => Promise<void>) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
  useRequests.getState().clear("firstRecording");
  bridge.getTranscriptionModel.mockClear();
  bridge.downloadTranscriptionModel.mockClear();
});

/** The sheet as the first Record opens it, on a copy that can or can't transcribe here. */
async function firstRecord(
  route: Settings["device"]["transcriptionRoute"],
  localTranscription = true,
): Promise<HTMLElement> {
  useAppStore.setState({
    embedding: { localOnly: false },
    settings: {
      language: "en",
      user: {},
      device: { transcriptionRoute: route },
      localTranscription,
    },
  } as never);
  const container = page.createElement("div", {});
  page.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(FirstRecordingSheet)));
  await act(async () => useRequests.getState().ask({ firstRecording: () => undefined }));
  await act(async () => undefined);
  unmount = async () => {
    await act(() => root.unmount());
    container.remove();
  };
  return container as unknown as HTMLElement;
}

const find = (container: HTMLElement, testId: string) =>
  container.querySelector(`[data-testid="${testId}"]`);

async function cancel(container: HTMLElement): Promise<void> {
  const button = [...container.querySelectorAll("button")].find(
    (each) => each.textContent === "Cancel",
  );
  expect(button).toBeDefined();
  await act(async () => button?.click());
  await act(async () => undefined);
}

describe("the first Record's sheet and the speech model", () => {
  test("where the first run left the route open, the sheet shows the model and starts its download", async () => {
    const container = await firstRecord(null);
    expect(find(container, "first-recording-model")?.textContent).toBe(
      "Speech model downloads once · 2.5 MB",
    );
    expect(bridge.downloadTranscriptionModel).toHaveBeenCalledTimes(1);
  });

  // protects=when every source failed the speech model's download, the sheet's card offers Details with each source's error, as the meeting bar does (#4158); fails_when=the card has only its failure and Try again; no_claim=picking a source, which e2e/modelSources.spec.ts covers.
  test("when every source failed, the sheet's card offers Details with each source's error", async () => {
    bridge.getTranscriptionModel.mockImplementationOnce(async () => ({
      ...NOT_DOWNLOADED,
      state: "failed" as const,
      error: {
        kind: "network" as const,
        message: "Every source failed.",
        sources: [
          { source: "huggingface" as const, message: "HTTP 403" },
          { source: "modelscope" as const, message: "HTTP 404" },
        ],
      },
    }));
    const container = await firstRecord(null);
    const details = find(container, "speech-model-details") as HTMLButtonElement | null;
    expect(details?.textContent).toBe("Details");
    expect(find(container, "speech-model-sources")).toBeNull();
    await act(async () => details?.click());
    expect(find(container, "speech-model-sources")?.textContent).toContain("HTTP 403");
    expect(find(container, "speech-model-sources")?.textContent).toContain("HTTP 404");
    expect(bridge.downloadTranscriptionModel).not.toHaveBeenCalled();
  });

  // protects=a press on the dimmed area around the sheet closes it as Cancel does, as the other dialogs do (#4158), making no Meeting; fails_when=the sheet stays open, or the press starts the recording; no_claim=Esc, which the e2e covers.
  test("a press on the dimmed area closes the sheet without recording", async () => {
    const recorded = vi.fn();
    const container = await firstRecord("local");
    await act(async () => useRequests.getState().ask({ firstRecording: recorded }));
    const dialog = find(container, "first-recording");
    expect(dialog).not.toBeNull();
    await act(async () => {
      dialog?.dispatchEvent(new view.Event("mousedown", { bubbles: true, cancelable: true }));
    });
    expect(useRequests.getState().firstRecording).toBeNull();
    expect(recorded).not.toHaveBeenCalled();
  });

  test.each([
    ["the first run chose this computer", "local" as const, true],
    ["the first run chose a cloud service", "deepgram" as const, true],
    ["this copy has no transcriber", null, false],
  ])(
    "where %s, the sheet only says to tell everyone and downloads nothing, shown or cancelled",
    async (_case, route, localTranscription) => {
      const container = await firstRecord(route, localTranscription);
      expect(find(container, "first-recording")?.textContent).toContain(
        "Tell everyone you’re recording.",
      );
      expect(find(container, "first-recording-model")).toBeNull();
      await cancel(container);
      expect(bridge.getTranscriptionModel).not.toHaveBeenCalled();
      expect(bridge.downloadTranscriptionModel).not.toHaveBeenCalled();
    },
  );
});
