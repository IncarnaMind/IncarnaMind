import { expect, test, vi } from "vitest";
import { createCloudPlaceholderCheck } from "../../src/main/cloudPlaceholders";

const ONLINE_ONLY = 0x401620;
const PLAIN = 0x20;

// protects=a folder of thousands of files starts one process, not one each, and each file gets its own answer; fails_when=the attributes are asked file by file, or answers are swapped; no_claim=the attributes real OneDrive sets.
test("files asked about together are told apart in one look", async () => {
  const attributes = vi.fn(async (paths: readonly string[]) =>
    paths.map((path) => (path.includes("online") ? ONLINE_ONLY : PLAIN)),
  );
  const isPlaceholder = createCloudPlaceholderCheck(attributes);
  const names = Array.from({ length: 3_000 }, (_, at) =>
    at % 3 === 0 ? `C:\\资料\\online ${at}.docx` : `C:\\资料\\small ${at}.txt`,
  );

  const told = await Promise.all(names.map(isPlaceholder));

  expect(told).toEqual(names.map((name) => name.includes("online")));
  expect(attributes).toHaveBeenCalledTimes(1);
});

// protects=a file whose attributes can't be told is read as any other, and the next look asks again; fails_when=one failure rejects or sticks; no_claim=why Windows wouldn't tell.
test("a file whose attributes can't be told isn't taken for an online-only one", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const attributes = vi
    .fn<(paths: readonly string[]) => Promise<number[]>>()
    .mockRejectedValueOnce(new Error("no PowerShell"))
    .mockResolvedValueOnce([-1, ONLINE_ONLY]);
  const isPlaceholder = createCloudPlaceholderCheck(attributes);

  expect(await isPlaceholder("C:\\a.docx")).toBe(false);
  expect(warn).toHaveBeenCalledOnce();
  expect(await Promise.all([isPlaceholder("C:\\gone.docx"), isPlaceholder("C:\\b.docx")])).toEqual([
    false,
    true,
  ]);
  warn.mockRestore();
});
