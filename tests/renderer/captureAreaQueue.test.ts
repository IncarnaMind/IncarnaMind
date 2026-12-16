/**
 * Renderer capture helpers (src/renderer/src/viewer/captureRect.ts; #1741):
 * - Serializes queued viewer asks so a second ask waits its turn and a failure never stalls the next.
 * - Preserves localized main-process capture errors (EN and zh-CN) across IPC instead of overwriting
 *   them with a generic message, while wrapping raw failures in plain localized words.
 * - Sends CSS viewport dimensions and `devicePixelRatio` to main's `captureArea` bridge.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { TranslatableError } from "../../src/core/errors";
import { describeError, errorMessage } from "../../src/renderer/src/errors";
import { errorForWindow } from "../../src/shared/errorWording";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

const captureAreaMock = vi.hoisted(() => vi.fn());
const preparePictureMock = vi.hoisted(() => vi.fn());

vi.mock("../../src/renderer/src/core", () => ({
  files: { captureArea: captureAreaMock },
}));

vi.mock("../../src/renderer/src/pictureFile", () => ({
  preparePicture: preparePictureMock,
}));

import {
  asCaptureError,
  captureVisiblePicture,
  createSerialQueue,
} from "../../src/renderer/src/viewer/captureRect";

const words = (language: "en" | "zh-CN") => (key: MessageKey, params?: MessageParams) =>
  translate(language, key, params);

function ipcWrapped(error: TranslatableError): Error {
  const sent = errorForWindow(error) as Error;
  return new Error(
    `Error invoking remote method 'files:captureArea': ${sent.name}: ${sent.message}`,
  );
}

describe("viewer capture queue and error wording (#1741)", () => {
  afterEach(() => {
    captureAreaMock.mockReset();
    preparePictureMock.mockReset();
    vi.unstubAllGlobals();
  });

  it("runs queued asks in order and keeps running after an earlier failure", async () => {
    const enqueue = createSerialQueue();
    const order: string[] = [];
    let releaseFirst: (() => void) | undefined;

    const first = enqueue(async () => {
      order.push("first:start");
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      order.push("first:fail");
      throw new Error("first failed");
    });
    const second = enqueue(async () => {
      order.push("second:run");
      return "second:ok";
    });

    await Promise.resolve();
    expect(order).toEqual(["first:start"]);

    releaseFirst?.();
    await expect(first).rejects.toThrow("first failed");
    await expect(second).resolves.toBe("second:ok");
    expect(order).toEqual(["first:start", "first:fail", "second:run"]);
  });

  it("preserves localized capture errors from main in English and Simplified Chinese", () => {
    for (const key of [
      "viewer.area.windowHidden",
      "viewer.area.timedOut",
      "viewer.area.outOfView",
    ] as const) {
      const wrapped = ipcWrapped(new TranslatableError({ key }));
      const kept = asCaptureError(wrapped);
      expect(describeError(kept).wording).toEqual({ key });
      expect(errorMessage(kept, words("en"))).toBe(translate("en", key));
      expect(errorMessage(kept, words("zh-CN"))).toBe(translate("zh-CN", key));
    }
  });

  it("turns an unlocalized error into plain localized viewer.area.failed words", () => {
    const raw = new Error(
      "Error invoking remote method 'files:captureArea': Error: Debugger is already attached",
    );
    const kept = asCaptureError(raw);
    expect(kept).toBeInstanceOf(TranslatableError);
    expect(describeError(kept).wording).toEqual({ key: "viewer.area.failed" });
    expect(errorMessage(kept, words("en"))).toBe(translate("en", "viewer.area.failed"));
    expect(errorMessage(kept, words("zh-CN"))).toBe(translate("zh-CN", "viewer.area.failed"));
  });

  it("sends viewport dimensions and devicePixelRatio to files.captureArea", async () => {
    vi.stubGlobal("window", { innerWidth: 927, innerHeight: 818, devicePixelRatio: 1.375 });
    captureAreaMock.mockResolvedValueOnce(new Uint8Array([137, 80, 78, 71]));
    preparePictureMock.mockResolvedValueOnce({
      picture: { src: "data:image/png;base64,iVBORw==", width: 138, height: 165 },
    });
    const onCaptured = vi.fn();

    const picture = await captureVisiblePicture(
      { left: 120, top: 80, width: 100, height: 120 } as DOMRect,
      onCaptured,
    );

    expect(captureAreaMock).toHaveBeenCalledWith({
      x: 120,
      y: 80,
      width: 100,
      height: 120,
      viewportWidth: 927,
      viewportHeight: 818,
      devicePixelRatio: 1.375,
    });
    expect(onCaptured).toHaveBeenCalledTimes(1);
    expect(picture).toEqual({ src: "data:image/png;base64,iVBORw==", width: 138, height: 165 });
  });
});
