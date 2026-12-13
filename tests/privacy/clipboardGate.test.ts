import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, test } from "vitest";

const RENDERER_ROOT = join(process.cwd(), "src/renderer/src");
const ALLOWED_CLIPBOARD_MODULE = "clipboard.ts";

const DIRECT_CLIPBOARD_PATTERNS: readonly { label: string; pattern: RegExp }[] = [
  { label: "navigator.clipboard", pattern: /\bnavigator\.clipboard\b/ },
  { label: ".writeText(", pattern: /\.writeText\s*\(/ },
  { label: "clipboard.write(", pattern: /\bclipboard\.write\s*\(/ },
  {
    label: "document.execCommand(copy/cut)",
    pattern: /\bdocument\.execCommand\s*\(\s*(?:["'](?:copy|cut)["']|edit\b)/,
  },
];

function listSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) files.push(...listSourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry)) files.push(full);
  }
  return files;
}

describe("Renderer clipboard write guardrail (#4059, D3)", () => {
  // protects=every direct clipboard write in the renderer goes through the single gated clipboard module so no future UI action can bypass Folder walls (#4059); fails_when=any renderer file outside src/renderer/src/clipboard.ts calls navigator.clipboard, writeText, clipboard.write, or execCommand("copy"|"cut") directly.
  test("forbids direct clipboard writes outside src/renderer/src/clipboard.ts", () => {
    const violations: string[] = [];
    for (const file of listSourceFiles(RENDERER_ROOT)) {
      const rel = relative(RENDERER_ROOT, file).replace(/\\/g, "/");
      if (rel === ALLOWED_CLIPBOARD_MODULE) continue;
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        for (const { label, pattern } of DIRECT_CLIPBOARD_PATTERNS) {
          if (pattern.test(line)) {
            violations.push(`${rel}:${index + 1} (${label}): ${line.trim()}`);
          }
        }
      });
    }
    expect(violations).toEqual([]);
  });
});
