import { tmpdir } from "node:os";
import { expect, test, vi } from "vitest";
import { aboutTheComputer } from "../../src/main/aboutComputer";

const { getPath } = vi.hoisted(() => ({ getPath: vi.fn((_name: string) => "") }));
vi.mock("electron", () => ({
  app: { getPath, getPreferredSystemLanguages: () => ["zh-CN"] },
}));

// protects=the app starts on a Windows computer whose Desktop folder isn't there; fails_when=the line about the computer, written before the first window, throws what Electron throws for it
test("says what is true of the computer, never a path, also where Windows has no Desktop folder", () => {
  getPath.mockImplementation((name) =>
    name === "desktop" ? "C:\\Users\\张伟\\OneDrive - 星河科技\\桌面" : "C:\\Users\\张伟",
  );
  const about = aboutTheComputer(tmpdir());
  expect(about).toMatchObject({ desktopInOneDrive: true, homeInAscii: false, language: "zh-CN" });
  expect(JSON.stringify(about)).not.toMatch(/张伟|Users|桌面/);

  getPath.mockImplementation((name) => {
    if (name === "desktop") throw new Error("Failed to get 'desktop' path");
    return "C:\\Users\\zhang";
  });
  expect(aboutTheComputer(tmpdir())).toMatchObject({ desktopInOneDrive: null, homeInAscii: true });
});
