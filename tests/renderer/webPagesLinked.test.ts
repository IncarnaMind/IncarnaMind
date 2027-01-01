import { beforeAll, expect, test, vi } from "vitest";

/* "Add web pages" opened with the pages a file links to, and opened again after some failed (#5152). */

const asked = vi.hoisted(() => [] as { address: string; folderId: string | null }[]);
const answers = vi.hoisted(() => ({ signIn: true }));

vi.mock("../../src/renderer/src/core", () => ({
  core: new Proxy(
    {
      saveWebPage: async (input: { address: string; folderId: string | null }) => {
        asked.push(input);
        return input.address.endsWith("/members") && answers.signIn
          ? {
              outcome: "failed",
              address: input.address,
              failure: { reason: "needs-sign-in", message: "401" },
            }
          : { outcome: "saved", document: { id: input.address, name: "Page" }, existing: false };
      },
    },
    { get: (target, name) => Reflect.get(target, name) ?? (async () => undefined) },
  ),
}));

type WebPages = typeof import("../../src/renderer/src/webPages");
let webPages: WebPages;

beforeAll(async () => {
  const bridge = new Proxy({}, { get: () => () => () => undefined });
  (globalThis as unknown as { window: unknown }).window = {
    incarnamind: bridge,
    incarnamindFiles: bridge,
  };
  webPages = await import("../../src/renderer/src/webPages");
});

const FARES = "https://kestrelbay.example/fares";
const MEMBERS = "https://kestrelbay.example/members";

// protects=opening the box asks nothing of any site, its pages go in the file's Folder, and a second opening still says why a page failed until it is added; fails_when=the box fetches as it opens, a page lands outside the Folder, or the reason is gone once the box closes
test("the box fetches on Add alone, into the file's Folder, and remembers why a page failed", async () => {
  const state = () => webPages.useWebPages.getState();
  state().openDialog({ addresses: [FARES, MEMBERS], folderId: "f" });
  expect(state().dialogLinked).toEqual({ addresses: [FARES, MEMBERS], folderId: "f" });
  expect(asked).toEqual([]);

  await state().submitDialog([FARES, MEMBERS], false);
  expect(asked.map(({ address, folderId }) => [address, folderId])).toEqual([
    [FARES, "f"],
    [MEMBERS, "f"],
  ]);
  const [problem] = state().problems;
  expect(problem && webPages.canSaveByHand(problem)).toBe(true);

  state().closeDialog();
  expect(state().problems).toEqual([]);
  state().openDialog({ addresses: [MEMBERS], folderId: "f" });
  expect(Object.values(state().tried).map(({ address, reason }) => [address, reason])).toEqual([
    [MEMBERS, "needs-sign-in"],
  ]);

  answers.signIn = false;
  await state().submitDialog([MEMBERS], false);
  state().closeDialog();
  expect(state().tried).toEqual({});
});

test("a page that fails after the box was closed says why at the next opening", async () => {
  const state = () => webPages.useWebPages.getState();
  answers.signIn = true;
  state().openDialog({ addresses: [MEMBERS], folderId: "f" });
  const added = state().submitDialog([MEMBERS], false);
  state().closeDialog();
  await added;
  state().openDialog({ addresses: [MEMBERS], folderId: "f" });
  expect(state().tried[MEMBERS]?.reason).toBe("needs-sign-in");
});
