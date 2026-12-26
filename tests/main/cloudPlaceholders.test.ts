import { expect, test, vi } from "vitest";
import {
  createCloudPlaceholderCheck,
  WINDOWS_ATTRIBUTES_SCRIPT,
} from "../../src/main/cloudPlaceholders";

const ONLINE_ONLY = 0x401620;
const PLAIN = 0x20;

// protects=a folder of thousands of files starts one process, not one each, and each file gets its own answer; fails_when=the attributes are asked file by file, or answers are swapped; no_claim=the attributes real OneDrive sets.
test("files asked about together are told apart in one look, and the stored ones only once", async () => {
  const attributes = vi.fn(async (paths: readonly string[]) =>
    paths.map((path) => (path.includes("online") ? ONLINE_ONLY : PLAIN)),
  );
  const isPlaceholder = createCloudPlaceholderCheck(attributes);
  const names = Array.from({ length: 3_000 }, (_, at) =>
    at % 3 === 0 ? `C:\\资料\\online ${at}.docx` : `C:\\资料\\small ${at}.txt`,
  );

  const online = names.map((name) => name.includes("online"));
  expect(await Promise.all(names.map((name) => isPlaceholder(name, 40)))).toEqual(online);
  expect(attributes).toHaveBeenCalledTimes(1);

  // Looked at again: only those that weren't stored here, or whose size is another, are asked about.
  expect(await Promise.all(names.map((name) => isPlaceholder(name, 40)))).toEqual(online);
  expect(attributes.mock.lastCall?.[0]).toHaveLength(1_000);
  expect(await isPlaceholder("C:\\资料\\small 1.txt", 40_000)).toBe(false);
  expect(attributes.mock.lastCall?.[0]).toEqual(["C:\\资料\\small 1.txt"]);
});

// protects=a file whose attributes can't be told is read as any other, and the next look asks again; fails_when=one failure rejects or sticks; no_claim=why Windows wouldn't tell.
test("a file whose attributes can't be told isn't taken for an online-only one", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const attributes = vi
    .fn<(paths: readonly string[]) => Promise<number[]>>()
    .mockRejectedValueOnce(new Error("no PowerShell"))
    .mockResolvedValueOnce([-1, ONLINE_ONLY]);
  const isPlaceholder = createCloudPlaceholderCheck(attributes);

  expect(await isPlaceholder("C:\\a.docx", 40_000)).toBe(false);
  expect(warn).toHaveBeenCalledOnce();
  expect(
    await Promise.all([isPlaceholder("C:\\gone.docx"), isPlaceholder("C:\\a.docx", 40_000)]),
  ).toEqual([false, true]);
  warn.mockRestore();
});

// protects=the PowerShell long-path fallback turns UNC shares into \\?\UNC\... instead of invalid \\?\\\...; fails_when=long UNC paths prepend \\?\ directly
test("long-path fallback uses the Win32 UNC prefix for network shares", () => {
  expect(WINDOWS_ATTRIBUTES_SCRIPT).toContain("StartsWith('\\\\')");
  expect(WINDOWS_ATTRIBUTES_SCRIPT).toContain("'\\\\?\\UNC\\' + $p.Substring(2)");
  expect(WINDOWS_ATTRIBUTES_SCRIPT).toContain("StartsWith('\\\\?\\')");
});
