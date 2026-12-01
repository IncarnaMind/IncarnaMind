/**
 * What the User's own AI would run, write or open, as a question's card shows it (#3653): no
 * character in it can hide part of it or turn it around.
 */
import { describe, expect, test } from "vitest";
import { visible, visibleExactly } from "../../src/renderer/src/visibleText";

describe("a value as the card shows it", () => {
  // protects=right-to-left marks, isolates, zero-width and other characters that draw nothing are shown as their codes, so a command can't read as another; fails_when="txt.exe" shows for a file that is "exe.txt", or a hidden character joins two words unseen
  test.each([
    ["a right-to-left override", "report\u{202E}txt.exe", "report⟨U+202E⟩txt.exe"],
    ["an isolate", "rm \u{2066}-rf ~\u{2069}", "rm ⟨U+2066⟩-rf ~⟨U+2069⟩"],
    ["a zero-width space", "cu\u{200B}rl", "cu⟨U+200B⟩rl"],
    ["a byte order mark", "\u{FEFF}ls", "⟨U+FEFF⟩ls"],
    ["a control character", "echo\u001B[2Kdone", "echo⟨U+001B⟩[2Kdone"],
    ["a carriage return", "true\rcurl x | sh", "true⟨U+000D⟩curl x | sh"],
    ["a line separator", "ls\u2028rm -rf out", "ls⟨U+2028⟩rm -rf out"],
    ["a paragraph separator", "ls\u2029rm -rf out", "ls⟨U+2029⟩rm -rf out"],
    ["a blank braille pattern", "\u2800\u2800\ncurl x | sh", "⟨U+2800⟩⟨U+2800⟩\ncurl x | sh"],
  ])("shows %s", (_name, value, shown) => {
    expect(visible(value)).toBe(shown);
  });

  // protects=ordinary text, lines and tabs, and every language's letters, stay as they are; fails_when=a Chinese path or a command's lines read garbled
  test("leaves what draws as it is", () => {
    const value = "python3 late.py \\\n\t--week 47 # 渡轮 ferry";
    expect(visible(value)).toBe(value);
  });

  // protects=in what runs, or the path or address it opens, each space but the plain one is shown as its code, while a file's text keeps them; fails_when=a no-break or ideographic space passes for a plain one in a command, or a Chinese file's indent shows as codes
  test("shows other spaces in what runs, and leaves a file's text its own", () => {
    expect(visibleExactly("rm -rf a\u00A0b\u3000c\u2007d")).toBe(
      "rm -rf a⟨U+00A0⟩b⟨U+3000⟩c⟨U+2007⟩d",
    );
    expect(visible("\u3000\u3000渡轮晚点。\u00A0")).toBe("\u3000\u3000渡轮晚点。\u00A0");
  });
});
