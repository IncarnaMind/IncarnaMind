import { expect, test } from "vitest";
import { type CanvasRequest, createCanvasRequests } from "../../src/main/canvasRequests";
import { canvasFrameUrl } from "../../src/shared/canvases";

const OWN = "a".repeat(32);
const OTHER = "b".repeat(32);
const CLOSED = "c".repeat(32);

function opened() {
  const requests = createCanvasRequests((host) => host === OWN || host === OTHER, {
    info: () => undefined,
  });
  const open = (webContentsId: number, host: string) =>
    requests.allows({ resourceType: "mainFrame", url: canvasFrameUrl(host), webContentsId });
  expect(open(1, OWN)).toBe(true);
  expect(open(2, OTHER)).toBe(true);
  const asks = (host: string, from: Partial<CanvasRequest>) =>
    requests.allows({ resourceType: "script", url: `${canvasFrameUrl(host)}app.js`, ...from });
  return { requests, open, asks };
}

// protects=a Canvas's first script, style or picture loads though its frame's address isn't known yet; fails_when=only the frame's address says whose request it is
test.each([null, undefined, { url: "" }, { url: "about:blank" }])(
  "a Canvas gets its own files while its frame is %j",
  (frame) => {
    const { asks } = opened();
    expect(asks(OWN, { webContentsId: 1, frame })).toBe(true);
    expect(asks(OTHER, { webContentsId: 1, frame })).toBe(false);
    expect(asks(OWN, { frame })).toBe(false);
    expect(asks(OWN, { webContentsId: 3, frame })).toBe(false);
  },
);

// protects=a page never reads another Canvas's files or the network; fails_when=the guest's Canvas outweighs the address the frame has
test("a page with an address gets only that address's files", () => {
  const { asks, requests } = opened();
  const frame = { url: canvasFrameUrl(OWN) };
  expect(asks(OWN, { webContentsId: 1, frame })).toBe(true);
  expect(asks(OTHER, { webContentsId: 1, frame })).toBe(false);
  expect(asks(OTHER, { webContentsId: 2, frame })).toBe(false);
  expect(asks(OWN, { webContentsId: 1, frame: { url: "https://example.com/" } })).toBe(false);
  expect(asks(OWN, { webContentsId: 1, frame: { url: "about:srcdoc" } })).toBe(false);
  expect(
    requests.allows({
      resourceType: "script",
      url: "https://example.com/app.js",
      webContentsId: 1,
      frame,
    }),
  ).toBe(false);
});

// protects=a Canvas that is closed is served to nobody; fails_when=a guest is remembered after its end
test("a Canvas no longer shown, and a guest that ended, get nothing", () => {
  const { asks, open, requests } = opened();
  expect(open(4, CLOSED)).toBe(false);
  expect(asks(CLOSED, { webContentsId: 4, frame: null })).toBe(false);
  requests.forget(1);
  expect(asks(OWN, { webContentsId: 1, frame: null })).toBe(false);
});
