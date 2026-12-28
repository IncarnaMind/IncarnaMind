import { describe, expect, test } from "vitest";
import { cjkPunctuationSpans, markCjkPunctuationInHtml } from "../../src/shared/cjkPunctuation";

const markedChars = (text: string): string[] =>
  cjkPunctuationSpans(text).map(({ start, end }) => text.slice(start, end));

describe("cjkPunctuationSpans", () => {
  test("marks nothing in pure English text", () => {
    expect(markedChars("The author’s “quote” — wait… isn’t it ‘clear’?")).toEqual([]);
    expect(markedChars("“Checked by a person” is that person’s own check.")).toEqual([]);
  });

  test("marks all Chinese punctuation in Chinese text with embedded Latin words", () => {
    const text = "“人工核对”是本人在 IncarnaMind 中标记的核对——见‘附注’……";
    expect(markedChars(text)).toEqual(["“", "”", "——", "‘", "’……"]);
  });

  test("splits English and Chinese punctuation cleanly in a mixed paragraph", () => {
    const text = "The author’s “quote” — 与“中文引文”……以及 don’t count it.";
    expect(markedChars(text)).toEqual(["“", "”……"]);
  });

  test("keeps Latin quotes around English quotes in a Chinese record row", () => {
    expect(markedChars("引文 “The author’s “quote” — wait… isn’t it ‘clear’?”")).toEqual([]);
    expect(markedChars("引文 “人工核对确认了这份报告。”")).toEqual(["“", "”"]);
  });

  test("marks Chinese quotes around mixed phrases and titles attached to Chinese text", () => {
    expect(markedChars("“AI 助手”在 2026 年的核对。")).toEqual(["“", "”"]);
    expect(markedChars("打开“note-en”")).toEqual(["“", "”"]);
    expect(markedChars("导出时“所有内容都留在这台电脑上”")).toEqual(["“", "”"]);
  });

  test("keeps possessives and contractions Latin even inside Chinese prose", () => {
    expect(markedChars("他说 students’ 和 author’s 都是“正确的”。")).toEqual(["“", "”"]);
  });
});

describe("markCjkPunctuationInHtml", () => {
  test("sees across inline tags while skipping code blocks", () => {
    const html =
      "<p>The author’s “quote” — 与“<strong>中文引文</strong>”……以及 <code>“不处理”</code>。</p>";
    expect(markCjkPunctuationInHtml(html)).toBe(
      '<p>The author’s “quote” — 与<span class="cjk-punct" lang="zh-CN">“</span><strong>中文引文</strong><span class="cjk-punct" lang="zh-CN">”……</span>以及 <code>“不处理”</code>。</p>',
    );
  });

  test("marks supplementary-plane Han characters, decodes entities once, and sees across inline code", () => {
    expect(markedChars("“𠮷”")).toEqual(["“", "”"]);
    expect(markCjkPunctuationInHtml("<p>&amp;quot;“中文”</p>")).toBe(
      '<p>&amp;quot;<span class="cjk-punct" lang="zh-CN">“</span>中文<span class="cjk-punct" lang="zh-CN">”</span></p>',
    );
    expect(markCjkPunctuationInHtml("<p>“<code>AI</code>助手”</p>")).toBe(
      '<p><span class="cjk-punct" lang="zh-CN">“</span><code>AI</code>助手<span class="cjk-punct" lang="zh-CN">”</span></p>',
    );
  });

  test("leaves pure English HTML byte-for-byte unchanged", () => {
    const html = "<p>The author’s “quote” — wait… isn’t it ‘clear’?</p>";
    expect(markCjkPunctuationInHtml(html)).toBe(html);
  });
});
