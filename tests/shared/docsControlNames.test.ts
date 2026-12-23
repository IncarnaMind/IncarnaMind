import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { en } from "../../src/shared/i18n/en";
import { zhCN } from "../../src/shared/i18n/zh-CN";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

const GUIDES = [
  "docs/agents.md",
  "docs/agents.zh-CN.md",
  "docs/claude-code.md",
  "docs/codex.md",
  "docs/cursor.md",
];
const PUBLIC_PAGES = [
  "README.md",
  "README.zh-CN.md",
  ...readdirSync(join(ROOT, "docs"))
    .filter((name) => name.endsWith(".md"))
    .map((name) => `docs/${name}`),
];

const NOT_OURS = new Set([
  ...["+ Add", "Add Local Server", "Add MCP", "Add Manually", "Add Server", "Allow（允许）"],
  ...["CodeBuddy Settings", "Customize", "Local (stdio)", "MCP", "MCP Servers", "MCPs"],
  ...["My Servers", "Qoder IDE Settings", "This computer", "手动添加", "Cursor"],
  // What a page's reader sees or types outside the interface.
  ...["IncarnaMind isn't open", "IncarnaMind 没有打开", "Coast / Engineering"],
  ...["Credit memo: Northwind Retail", "This agent is no longer connected"],
  ...["这个智能体已与 IncarnaMind 断开连接", "在智能体中提问", "the", "in"],
  // Part of a label that goes on with a name or a number.
  ...["交给", "可添加引用", "⋯"],
]);

const plain = (text: string): string => text.replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
const strings = [...Object.values(en), ...Object.values(zhCN)].filter(
  (value): value is string => typeof value === "string",
);
const known = new Set(
  strings.flatMap((value) => {
    const text = plain(value);
    return [text, text.replace(/[…。.]$/, ""), text.split(/[.:。：]/)[0] as string];
  }),
);
const patterns = strings
  .filter(
    (value) =>
      value.includes("{") && (value.replace(/\{[^}]*\}/g, "").match(/\p{L}/gu)?.length ?? 0) > 1,
  )
  .map(
    (value) =>
      new RegExp(
        `^${plain(value)
          .split(/\{[^}]*\}/)
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
          .join(".+")}$`,
      ),
  );
const inInterface = (name: string): boolean =>
  known.has(name) || patterns.some((pattern) => pattern.test(name));

const withoutCode = (text: string): string => text.replace(/```[\s\S]*?```|`[^`\n]+`/g, "");

describe("the public pages use the interface's own names", () => {
  test.each(GUIDES)("%s names controls that exist", (path) => {
    const text = withoutCode(read(path));
    const quoted = [...text.matchAll(/\*\*([^*\n]+)\*\*|“([^”\n]+)”/g)]
      .map((match) => (match[1] ?? match[2] ?? "").replace(/^["“]|["”]$/g, ""))
      // Bold sentences open a paragraph; quoted ones are examples of what to type.
      .filter((phrase) => !/[.。？?]$/.test(phrase))
      .flatMap((phrase) => phrase.split(/\s*[→›]\s*/))
      .map(plain);
    expect(quoted.length).toBeGreaterThan(0);
    expect(quoted.filter((name) => !NOT_OURS.has(name) && !inInterface(name))).toEqual([]);
  });

  test("“Keep everything on this computer” is found in Settings → AI, wherever it is named", () => {
    const label = "(Keep everything on this computer|所有内容都留在这台电脑上)";
    const otherPage = "(Settings|设置)\\W{1,4}(General|Privacy|Meetings|通用|隐私|会议)";
    const near = new RegExp(
      `${label}[^\\n]{0,40}${otherPage}|${otherPage}[^\\n]{0,20}${label}`,
      "g",
    );
    const elsewhere = [...PUBLIC_PAGES.map(read), ...strings].flatMap(
      (text) => text.match(near) ?? [],
    );
    expect(elsewhere).toEqual([]);
  });
});
