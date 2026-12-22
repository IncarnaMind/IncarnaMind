import { afterEach, expect, it, vi } from "vitest";
import { ruleFolder } from "../../src/main/claudeCodeRuleFolder";

afterEach(() => vi.unstubAllGlobals());

const on = (platform: NodeJS.Platform) =>
  vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));

it("reads the folder a rule covers, with the drive where Claude Code runs on Windows (#1741)", () => {
  // protects=the card names the folder a lasting answer covers; fails_when=a Windows rule's /c/Users is read as a folder named c
  on("win32");
  expect(ruleFolder("//c/Users/Ada/Documents/**", "")).toBe("c:/Users/Ada/Documents");
  expect(ruleFolder("//d/**", "")).toBe("d:/");
  expect(ruleFolder("//server/share/**", "")).toBe("/server/share");
  on("darwin");
  expect(ruleFolder("//c/Users/Ada/**", "")).toBe("/c/Users/Ada");
  expect(ruleFolder("//Users/ada/Documents/**", "")).toBe("/Users/ada/Documents");
});

it("reads no folder from a rule that covers something else", () => {
  // protects=only a whole folder's rule is said as a folder; fails_when=a file's or a pattern's rule reads as one
  for (const content of ["", "//Users/ada/notes.md", "//Users/*/notes/**", "src/**"])
    expect(ruleFolder(content, "/conversation")).toBeNull();
});
