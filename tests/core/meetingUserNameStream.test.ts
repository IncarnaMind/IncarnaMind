import { describe, expect, test } from "vitest";
import {
  createMeetingUserNameStream,
  replaceMeetingUserNameInMarkdown,
} from "../../src/core/agents/meetingUserName";
import { createMeetingNameRouter } from "../../src/core/agents/meetingUserNameRouter";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import type { NodeJSON } from "../../src/shared/blockJson";

const plainTextOf = (nodes: readonly NodeJSON[]): string =>
  nodes
    .map((node) => (typeof node.text === "string" ? node.text : plainTextOf(node.content ?? [])))
    .join("");

const hasMark = (nodes: readonly NodeJSON[], markType: string): boolean =>
  nodes.some(
    (node) =>
      (node.marks ?? []).some((mark) => mark.type === markType) ||
      hasMark(node.content ?? [], markType),
  );

describe("meetingUserName streaming and Markdown replacement (#4864)", () => {
  test("every single split position across a placeholder emits no brace and equals whole-string output", () => {
    const tokens = [
      "{{me}}",
      "{{Me}}",
      "{me}",
      "{{ me }}",
      "{我}",
      "｛｛me｝｝",
      "{{user}}",
      "{{用户}}",
    ];
    for (const token of tokens) {
      const sample = `Action: ${token} will send ${token}'s draft.`;
      const expected = replaceMeetingUserNameInMarkdown(sample, "Dana");
      expect(expected).toBe("Action: Dana will send Dana's draft.");
      for (let cut = 1; cut < token.length; cut += 1) {
        const first = `Action: ${token.slice(0, cut)}`;
        const second = `${token.slice(cut)} will send the draft.`;
        const stream = createMeetingUserNameStream("Dana");
        const out1 = stream.push(first);
        expect(out1).toBe("Action: ");
        expect(out1).not.toContain("{");
        expect(out1).not.toContain("｛");
        const out2 = stream.push(second);
        const tail = stream.flush();
        expect(out1 + out2 + tail).toBe("Action: Dana will send the draft.");
      }
    }
  });

  test("character-by-character streaming matches whole-string replacement across Chinese, code, and false alarms", () => {
    const sample = [
      "## Summary",
      "",
      "- {{me}} will send {{me}}'s draft, and we agreed on Friday.",
      "- 由{{me}}负责，{{me}}会发草稿，{{me}}的方案已确认。",
      "- Inline code `{{me}}` and double `` `{{me}}` `` stay as written, while {{me}} outside is replaced.",
      "- Non-placeholder braces {{foo}}, {not me}, and { {me}} work cleanly.",
      "",
      "```ts",
      "const template = '{{me}}';",
      "const other = '{{user}}';",
      "```",
      "",
      "~~~",
      "{{me}} stays inside tilde fences too",
      "~~~",
      "",
      "After fences: {{me}} owns the follow-up. Trailing partial {{m",
    ].join("\n");

    const whole = replaceMeetingUserNameInMarkdown(sample, "Dana");
    const stream = createMeetingUserNameStream("Dana");
    let streamed = "";
    for (const ch of sample) streamed += stream.push(ch);
    streamed += stream.flush();

    expect(streamed).toBe(whole);
    expect(whole).toContain("- Dana will send Dana's draft, and we agreed on Friday.");
    expect(whole).toContain("- 由 Dana 负责，Dana 会发草稿，Dana 的方案已确认。");
    expect(whole).toContain(
      "- Inline code `{{me}}` and double `` `{{me}}` `` stay as written, while Dana outside is replaced.",
    );
    expect(whole).toContain("- Non-placeholder braces {{foo}}, {not me}, and { Dana work cleanly.");
    expect(whole).toContain("const template = '{{me}}';");
    expect(whole).toContain("const other = '{{user}}';");
    expect(whole).toContain("{{me}} stays inside tilde fences too");
    expect(whole).toContain("After fences: Dana owns the follow-up. Trailing partial {{m");
  });

  test("Markdown-special author names (such as A_B*) parse literally as typed without formatting artifacts", () => {
    const markdown = replaceMeetingUserNameInMarkdown(
      "{{me}} will send {{me}}'s draft; **{{me}}** leads `{{me}}`.",
      "A_B*",
    );
    const blocks = markdownToBlocks(markdown);
    expect(plainTextOf(blocks)).toBe("A_B* will send A_B*'s draft; A_B* leads {{me}}.");
    expect(hasMark(blocks, "italic")).toBe(false);
    expect(hasMark(blocks, "bold")).toBe(true);
    expect(hasMark(blocks, "code")).toBe(true);
  });

  test("router holds partial braces across cumulative onSaid updates and streamed draft deltas", () => {
    const router = createMeetingNameRouter<{ id: string }>();
    const turn = { id: "t1" };
    router.set(turn, "Dana");

    expect(router.onSaid(turn, "Owner: {{", "Owner: {{")).toEqual([
      { text: "Owner: ", delta: "Owner: ", partId: undefined },
    ]);
    expect(router.onSaid(turn, "Owner: {{m", "m")).toEqual([]);
    expect(router.onSaid(turn, "Owner: {{me}}", "e}}")).toEqual([]);
    expect(router.onSaid(turn, "Owner: {{me}}.", ".")).toEqual([
      { text: "Owner: Dana.", delta: "Dana.", partId: undefined },
    ]);

    const d1 = router.onDraft(turn, "call-1", [{ index: 0, paragraph: "¶0+", textDelta: "- {{" }]);
    expect(d1).toEqual([{ index: 0, paragraph: "¶0+", textDelta: "- " }]);
    const d2 = router.onDraft(turn, "call-1", [{ index: 0, textDelta: "me" }]);
    expect(d2).toEqual([]);
    const d3 = router.onDraft(turn, "call-1", [{ index: 0, textDelta: "}}会发草稿" }]);
    expect(d3).toEqual([{ index: 0, textDelta: "Dana 会发草稿" }]);
  });
});
