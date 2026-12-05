import { DOMParser } from "linkedom";
import type { ComponentType } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Settings, TranscriptionServiceStatus } from "../../src/core/api";
import type { StepPlace } from "../../src/renderer/src/components/firstRun/SetupPanel";

/*
 * First run's Meetings step (#3893): Cloud leads, where audio goes and hourly cost fold behind the
 * shared Details fold, an empty key box shows one primary "Set up when I record" button with no
 * duplicate skip button, and typing/having a key or choosing this computer shows "Finish" beside
 * the quiet "Set up when I record". Also verifies quiet focus on initial/pointer step entry.
 *
 * React attaches input/change listeners only when `document` with `oninput` exists as React loads.
 */

const initialDocument = new DOMParser().parseFromString(
  "<html><head></head><body></body></html>",
  "text/html",
);
Object.assign(initialDocument, { oninput: null });
vi.stubGlobal("document", initialDocument);
vi.stubGlobal("window", initialDocument.defaultView);
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");

const COPY = {
  en: {
    later: "Set up when I record",
    finish: "Finish",
    details: "Details",
    keysStay: "Keys stay on this computer.",
    sonioxSummary: "Audio goes to Soniox while you record. Details",
    sonioxFull:
      "Audio goes to Soniox while you record, with your name, your Words to know, the meeting’s folder name, and the names and other capitalised words in its note, calendar event and folder’s documents.",
    sonioxPrice: "About $0.12 an hour",
    deepgramSummary: "Audio goes to Deepgram while you record. Details",
    deepgramUse: "IncarnaMind asks Deepgram to leave meeting audio out of its model improvement",
    agreement: "Agreement ↗",
    deepgramPrice: "About $0.75 an hour",
    openaiSummary: "Audio goes to OpenAI while you record. Details",
  },
  "zh-CN": {
    later: "录制时再设置",
    finish: "完成",
    details: "详情",
    keysStay: "密钥只保存在这台电脑上。",
    sonioxSummary: "录音期间，音频会发送给 Soniox。详情",
    sonioxFull:
      "录音期间，音频会发送给 Soniox，同时发送你的名字、要识别的词、会议所在文件夹的名称，以及会议笔记、日历事件和该文件夹文档里的名字和首字母大写的词。",
    sonioxPrice: "约每小时 $0.12",
    deepgramSummary: "录音期间，音频会发送给 Deepgram。详情",
    deepgramUse: "IncarnaMind 要求 Deepgram 不把会议音频用于改进模型",
    agreement: "协议 ↗",
    deepgramPrice: "约每小时 $0.75",
    openaiSummary: "录音期间，音频会发送给 OpenAI。详情",
  },
} as const;

const service = (own: Partial<TranscriptionServiceStatus> = {}): TranscriptionServiceStatus => ({
  route: "soniox",
  name: "Soniox",
  recipient: { en: "Soniox", zh: "Soniox" },
  model: "stt-rt-v6",
  perHour: { currency: "USD", amount: 0.12 },
  perHourWithWords: null,
  region: null,
  dataUse: null,
  key: "own",
  providerId: null,
  hasKey: false,
  refused: false,
  liveSpeakers: true,
  keyUrl: "https://console.soniox.com",
  billingUrl: "https://console.soniox.com",
  server: null,
  keyOptional: false,
  keyChecked: true,
  languages: ["en", "zh"],
  missingLanguages: [],
  chooseAgain: false,
  wordsWaiting: false,
  ...own,
});

const DEEPGRAM = service({
  route: "deepgram",
  name: "Deepgram",
  recipient: { en: "Deepgram", zh: "Deepgram" },
  perHour: { currency: "USD", amount: 0.672 },
  perHourWithWords: { currency: "USD", amount: 0.75 },
  dataUse: {
    summary: {
      en: "IncarnaMind asks Deepgram to leave meeting audio out of its model improvement, so Deepgram keeps it only as long as transcribing it takes.",
      zh: "IncarnaMind 要求 Deepgram 不把会议音频用于改进模型，Deepgram 只在转写所需的时间内保留音频。",
    },
    url: {
      en: "https://developers.deepgram.com/docs/the-deepgram-model-improvement-partnership-program",
      zh: "https://developers.deepgram.com/docs/the-deepgram-model-improvement-partnership-program",
    },
  },
  keyUrl: "https://console.deepgram.com",
  billingUrl: "https://console.deepgram.com",
});

const OPENAI_WITH_KEY = service({
  route: "openai",
  name: "OpenAI",
  recipient: { en: "OpenAI", zh: "OpenAI" },
  perHour: { currency: "USD", amount: 1.02 },
  key: "provider",
  providerId: "openai-1",
  hasKey: true,
  keyUrl: null,
  billingUrl: null,
});

let root: Root | null = null;
let container: HTMLElement;
let TranscriptionStep: ComponentType<{ place: StepPlace }>;
let useAppStore: typeof import("../../src/renderer/src/store").useAppStore;
let useServices: typeof import("../../src/renderer/src/transcriptionServices").useTranscriptionServices;

let served: TranscriptionServiceStatus[] = [];
let pendingList: Promise<{ revision: number; services: TranscriptionServiceStatus[] }> | null =
  null;
const setKeyCalls: unknown[] = [];
const updateSettingsCalls: unknown[] = [];

const bridge = new Proxy(
  {
    on: () => () => undefined,
    listTranscriptionServices: () =>
      pendingList ?? Promise.resolve({ revision: 1, services: served }),
    getSecretStorage: () => Promise.resolve({ canSave: true, protection: "keychain" }),
    setTranscriptionKey: (input: unknown) => {
      setKeyCalls.push(input);
      return Promise.resolve({ revision: 2, services: served });
    },
  },
  {
    get: (each, name) =>
      name in each ? (each as Record<string, unknown>)[name as string] : () => Promise.resolve([]),
  },
);

beforeEach(async () => {
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  Object.assign(document, { oninput: null });
  const window = document.defaultView;
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  Object.assign(window.HTMLElement.prototype, { scrollIntoView: () => undefined });
  const inputProto = window.HTMLInputElement.prototype as unknown as Record<string, unknown>;
  inputProto.select = () => undefined;
  const globals: Record<string, unknown> = {
    document,
    window,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    HTMLSelectElement: window.HTMLSelectElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (run: () => void) => {
      run();
      return 0;
    },
    cancelAnimationFrame: () => undefined,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  container = document.createElement("div", {});
  document.body.append(container);
  root = createRoot(container);
  // Loaded by path, as the other component tests are: the node typecheck reads no JSX.
  const stepPath = "../../src/renderer/src/components/firstRun/TranscriptionStep.tsx";
  ({ TranscriptionStep } = await import(stepPath));
  ({ useAppStore } = await import("../../src/renderer/src/store"));
  ({ useTranscriptionServices: useServices } = await import(
    "../../src/renderer/src/transcriptionServices"
  ));
  useServices.setState({ services: null, revision: 0 });
  served = [service(), DEEPGRAM];
  pendingList = null;
  setKeyCalls.length = 0;
  updateSettingsCalls.length = 0;
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  container.remove();
  vi.unstubAllGlobals();
});

function setUp(language: "en" | "zh-CN", localOnly = false) {
  useAppStore.setState({
    settings: { language, device: { transcriptionRoute: null } } as unknown as Settings,
    embedding: { localOnly } as never,
    updateSettings: async (patch: { device?: { transcriptionRoute?: string | null } }) => {
      updateSettingsCalls.push(patch);
      useAppStore.setState((state) => ({
        settings: {
          ...state.settings,
          device: { ...state.settings?.device, ...patch.device },
        } as unknown as Settings,
      }));
    },
  } as never);
}

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (element: Element | null) =>
  act(async () => {
    element?.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
const typeInto = (input: HTMLInputElement | null, value: string) =>
  act(async () => {
    if (!input) return;
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(
      input,
      value,
    );
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
const pickSelect = (select: HTMLSelectElement | null, value: string) =>
  act(async () => {
    if (!select) return;
    for (const option of [...select.querySelectorAll("option")]) {
      option.selected = option.getAttribute("value") === value;
    }
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });

function makePlace() {
  const next = vi.fn();
  const back = vi.fn();
  const place: StepPlace = { steps: ["work", "ai", "meetings"], at: 2, next, back };
  return { place, next, back };
}

async function mountStep(place: StepPlace, waitReady = true) {
  await act(async () => {
    root?.render(createElement(TranscriptionStep, { place }));
  });
  if (waitReady) {
    await vi.waitFor(() => expect(useServices.getState().services).not.toBeNull());
    await act(async () => undefined);
  }
}

describe.each(["en", "zh-CN"] as const)("First run Meetings step (%s)", (language) => {
  const copy = COPY[language];

  // protects=with Cloud default and empty key box, foot has one main "Set up when I record" button, no duplicate skip button, and clicking passes cleanly with transcriptionRoute null (#3893, #3536); fails_when=Finish or a second skip button appears while key is empty, or clicking tries to save a route; no_claim=the first recording's sheet.
  test("Cloud leads with empty key box: single primary Set up when I record button passes cleanly", async () => {
    setUp(language);
    const { place, next } = makePlace();
    await mountStep(place);

    const radios = [...container.querySelectorAll<HTMLInputElement>('input[name="transcription"]')];
    expect(radios.map((each) => each.value)).toEqual(["cloud", "local"]);
    expect(radios[0]?.checked).toBe(true);
    expect(byTestId("setup-transcription-service")).not.toBeNull();
    expect(byTestId("setup-keys-stay")?.textContent).toContain(copy.keysStay);
    expect(byTestId("setup-skip")).toBeNull();

    const primary = byTestId("setup-next") as HTMLButtonElement | null;
    expect(primary?.textContent).toBe(copy.later);
    expect(primary?.disabled).toBe(false);
    expect(container.textContent).not.toContain(copy.finish);

    await click(primary);
    expect(next).toHaveBeenCalledTimes(1);
    expect(setKeyCalls).toEqual([]);
    expect(updateSettingsCalls).toEqual([]);
  });

  test("Details fold stays hidden until a key is entered, then opens to show CloudLine + hourly cost for Soniox and Deepgram, and closes again", async () => {
    setUp(language);
    const { place } = makePlace();
    await mountStep(place);

    expect(byTestId("setup-transcription-summary")).toBeNull();
    expect(byTestId("setup-transcription-details")).toBeNull();

    const keyInput = byTestId("setup-transcription-key") as HTMLInputElement;
    await typeInto(keyInput, "sk-fake-12345");

    expect(byTestId("setup-transcription-summary")?.textContent).toBe(copy.sonioxSummary);
    const toggle = byTestId("setup-transcription-details");
    expect(toggle?.textContent).toBe(copy.details);
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(byTestId("setup-transcription-sends")).toBeNull();
    expect(container.textContent).not.toContain(copy.sonioxPrice);

    await click(toggle);
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    const sends = byTestId("setup-transcription-sends");
    expect(sends?.textContent).toContain(copy.sonioxFull);
    expect(sends?.textContent).toContain(copy.sonioxPrice);

    // Switching service resets the key box (so the audio line hides until a key is typed for it).
    await pickSelect(byTestId("setup-transcription-service") as HTMLSelectElement, "deepgram");
    expect(byTestId("setup-transcription-summary")).toBeNull();
    await typeInto(byTestId("setup-transcription-key") as HTMLInputElement, "sk-fake-deepgram");
    expect(byTestId("setup-transcription-summary")?.textContent).toBe(copy.deepgramSummary);
    await click(byTestId("setup-transcription-details"));
    expect(byTestId("setup-transcription-sends")?.textContent).toContain(copy.deepgramUse);
    expect(byTestId("setup-transcription-sends")?.textContent).toContain(copy.agreement);
    expect(byTestId("setup-transcription-sends")?.textContent).toContain(copy.deepgramPrice);

    await click(byTestId("setup-transcription-details"));
    expect(byTestId("setup-transcription-details")?.getAttribute("aria-expanded")).toBe("false");
    expect(byTestId("setup-transcription-sends")).toBeNull();
  });

  // protects=typing a key turns the primary button into Finish beside quiet Set up when I record, a stray character disables Finish without hiding Set up when I record, and clearing restores the single button (#3893); fails_when=Finish stays disabled on a valid key, stays enabled on a stray char, or clearing leaves two identical buttons; no_claim=remote key verification.
  test("typing a key switches to Finish + quiet skip; stray char disables Finish; clearing restores single button", async () => {
    setUp(language);
    const { place, next } = makePlace();
    await mountStep(place);

    const keyInput = byTestId("setup-transcription-key") as HTMLInputElement;
    await typeInto(keyInput, "sk-bad🔑");
    const finish = byTestId("setup-next") as HTMLButtonElement;
    const skip = byTestId("setup-skip") as HTMLButtonElement | null;
    expect(finish.textContent).toBe(copy.finish);
    expect(finish.disabled).toBe(true);
    expect(skip?.textContent).toBe(copy.later);
    expect(skip?.disabled).toBe(false);

    await typeInto(keyInput, "");
    expect(byTestId("setup-skip")).toBeNull();
    expect(finish.textContent).toBe(copy.later);
    expect(finish.disabled).toBe(false);

    await typeInto(keyInput, "sk-fake-12345");
    expect(finish.textContent).toBe(copy.finish);
    expect(finish.disabled).toBe(false);
    expect(byTestId("setup-skip")?.textContent).toBe(copy.later);

    await click(finish);
    expect(setKeyCalls).toEqual([{ route: "soniox", apiKey: "sk-fake-12345" }]);
    expect(updateSettingsCalls).toEqual([{ device: { transcriptionRoute: "soniox" } }]);
    expect(next).toHaveBeenCalledTimes(1);
  });

  // protects=when a provider key or own key is already added, Finish keeps the choice beside quiet Set up when I record, and Details fold still shows one-line audio notice (#3893); fails_when=saved key falls back to single skip button or drops Details; no_claim=keychain reading.
  test("provider key already added shows Finish beside quiet skip and keeps Details fold", async () => {
    served = [OPENAI_WITH_KEY, service()];
    setUp(language);
    const { place, next } = makePlace();
    await mountStep(place);

    expect(byTestId("setup-transcription-works")).not.toBeNull();
    expect(byTestId("setup-transcription-key")).toBeNull();
    expect(byTestId("setup-transcription-summary")?.textContent).toBe(copy.openaiSummary);
    expect(byTestId("setup-transcription-sends")).toBeNull();
    expect(byTestId("setup-skip")?.textContent).toBe(copy.later);
    const finish = byTestId("setup-next") as HTMLButtonElement;
    expect(finish.textContent).toBe(copy.finish);
    expect(finish.disabled).toBe(false);

    await click(finish);
    expect(updateSettingsCalls).toEqual([{ device: { transcriptionRoute: "openai" } }]);
    expect(next).toHaveBeenCalledTimes(1);
  });

  // protects=when an own-keyed transcription service already has a saved key, Finish keeps that service beside quiet skip and keeps Details fold (#3893); fails_when=own-keyed saved service omits Finish or Details; no_claim=provider key reuse.
  test("own-keyed saved service shows Finish beside quiet skip and keeps Details fold", async () => {
    served = [service({ hasKey: true }), DEEPGRAM];
    setUp(language);
    const { place, next } = makePlace();
    await mountStep(place);

    expect(byTestId("setup-transcription-works")).not.toBeNull();
    expect(byTestId("setup-transcription-key")).toBeNull();
    expect(byTestId("setup-transcription-summary")?.textContent).toBe(copy.sonioxSummary);
    expect(byTestId("setup-skip")?.textContent).toBe(copy.later);
    const finish = byTestId("setup-next") as HTMLButtonElement;
    expect(finish.textContent).toBe(copy.finish);
    expect(finish.disabled).toBe(false);

    await click(finish);
    expect(updateSettingsCalls).toEqual([{ device: { transcriptionRoute: "soniox" } }]);
    expect(next).toHaveBeenCalledTimes(1);
  });

  // protects=choosing On this computer hides key box and Details, shows Finish beside quiet skip, and saves local (#3893); fails_when=cloud controls remain visible or Finish doesn't save local; no_claim=local speech engine download.
  test("On this computer hides key box and Details, shows Finish beside quiet skip, and saves local", async () => {
    setUp(language);
    const { place, next } = makePlace();
    await mountStep(place);

    const local = container.querySelector<HTMLInputElement>(
      'input[name="transcription"][value="local"]',
    );
    await click(local);

    expect(byTestId("setup-cloud")).toBeNull();
    expect(byTestId("setup-transcription-key")).toBeNull();
    expect(byTestId("setup-transcription-details")).toBeNull();
    expect(byTestId("setup-skip")?.textContent).toBe(copy.later);
    const finish = byTestId("setup-next") as HTMLButtonElement;
    expect(finish.textContent).toBe(copy.finish);
    expect(finish.disabled).toBe(false);

    await click(finish);
    expect(updateSettingsCalls).toEqual([{ device: { transcriptionRoute: "local" } }]);
    expect(next).toHaveBeenCalledTimes(1);
  });

  // protects=while services are loading, the foot shows the single disabled Set up when I record button so a saved key isn't skipped and no button flicker occurs (#3893); fails_when=button is enabled before read resolves or shows duplicate skip; no_claim=read error retry.
  test("loading state keeps single disabled Set up when I record button until services resolve", async () => {
    const deferred = Promise.withResolvers<{
      revision: number;
      services: TranscriptionServiceStatus[];
    }>();
    pendingList = deferred.promise;
    setUp(language);
    const { place } = makePlace();
    await mountStep(place, false);

    expect(byTestId("setup-skip")).toBeNull();
    const primary = byTestId("setup-next") as HTMLButtonElement;
    expect(primary.textContent).toBe(copy.later);
    expect(primary.disabled).toBe(true);

    await act(async () => {
      deferred.resolve({ revision: 1, services: served });
    });
    expect(primary.disabled).toBe(false);
  });
});

describe("SetupPanel quiet focus ring (#3893)", () => {
  // protects=a step mounted at launch or after a pointer click marks data-quiet-focus while keeping DOM focus, clears on keydown or pointerdown, and omits data-quiet-focus when entered after a keydown; fails_when=stray ring stays unquiet on launch/pointer entry, stays suppressed after a key press, or suppresses keyboard entry; no_claim=CSS outline rendering (covered by E2E).
  test("sets data-quiet-focus at launch and pointer entry, clears on keydown/pointerdown, omits on keyboard entry", async () => {
    setUp("en");
    const { place } = makePlace();
    await mountStep(place);

    const panel = byTestId("setup-panel");
    expect(panel?.hasAttribute("data-quiet-focus")).toBe(true);

    // Key press clears quiet focus immediately.
    await act(async () => {
      window.dispatchEvent(new window.Event("keydown", { bubbles: true }));
    });
    expect(panel?.hasAttribute("data-quiet-focus")).toBe(false);

    // Re-mounting a step right after keyboard input starts with focus ring visible (not quiet).
    await act(async () => root?.unmount());
    root = createRoot(container);
    await mountStep(place);
    expect(byTestId("setup-panel")?.hasAttribute("data-quiet-focus")).toBe(false);

    // Pointer click before mounting next step makes the new step quiet again.
    await act(async () => {
      window.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
    });
    await act(async () => root?.unmount());
    root = createRoot(container);
    await mountStep(place);
    const afterPointer = byTestId("setup-panel");
    expect(afterPointer?.hasAttribute("data-quiet-focus")).toBe(true);

    // Pointer interaction inside the step (e.g. clicking key field) clears quiet focus.
    await act(async () => {
      byTestId("setup-transcription-key")?.dispatchEvent(
        new window.Event("pointerdown", { bubbles: true }),
      );
    });
    expect(afterPointer?.hasAttribute("data-quiet-focus")).toBe(false);
  });
});
