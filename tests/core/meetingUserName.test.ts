import { expect, test } from "vitest";
import {
  createUserNameStream,
  htmlWithUserName,
  shownWithUserName,
  withUserName,
} from "../../src/core/meetings/userName";
import type { NodeJSON } from "../../src/shared/blockJson";

const text = (value: string, ...marks: string[]): NodeJSON => ({
  type: "text",
  text: value,
  ...(marks.length > 0 && { marks: marks.map((type) => ({ type })) }),
});
const paragraph = (...content: NodeJSON[]): NodeJSON => ({ type: "paragraph", content });

// protects=the pass that names the User touches only what means them: other double-braced text ("{{first_name}}", "{{ }}") stays exactly as written, and inline code and code blocks are never changed, while {{user}}, ｛｛用户｝｝ and a token split by formatting become the name and are counted (#2306); fails_when=other braced text loses its braces or vanishes, code is rewritten, or a User token is left; no_claim=what a model writes, which tests/core/meetingFillName.test.ts covers through the fill.
test.each([
  {
    name: "Avery Lin",
    other: "Mail merge fills {{first_name}} and {{ }} for each guest.",
    code: ["Type ", " into the template."],
    sends: " sends the invoice.",
  },
  {
    name: "林安",
    other: "邮件合并会给每位客人填 {{first_name}} 和 {{ }}。",
    code: ["在模板里输入 ", " 即可。"],
    sends: "发送发票。",
  },
])("only what means the User is named: $name", ({ name, other, code, sends }) => {
  const untouched = [
    paragraph(text(other)),
    paragraph(text(code[0] ?? ""), text("{{me}}", "code"), text(code[1] ?? "")),
    { type: "codeBlock", attrs: { language: "text" }, content: [text("{{me}} {{user}} {{用户}}")] },
  ];
  expect(withUserName(untouched, name)).toEqual({ nodes: untouched, leftovers: 0 });

  const meant = [
    paragraph(text("{{"), text("user", "bold"), text(`}}${sends}`)),
    paragraph(text(`｛｛用户｝｝${sends}`)),
    paragraph(text("{{"), text("me", "italic"), text(`}}${sends}`)),
  ];
  const { nodes, leftovers } = withUserName(meant, name);
  const spaced = /\p{Script=Han}/u.test(name) || sends.startsWith(" ") ? name : `${name} `;
  expect(nodes.map((node) => (node.content ?? []).map((each) => each.text).join(""))).toEqual([
    `${spaced}${sends}`,
    `${spaced}${sends}`,
    `${spaced}${sends}`,
  ]);
  expect(leftovers).toBe(2);
});

// protects=#4864: shownWithUserName replaces only double-brace forms (leaving single-brace formulas untouched), trims unfinished trailing double-brace tokens while growing, spaces Latin names next to Chinese, and falls back to me/我 when the name was cleared
test("shownWithUserName and cleared-name fallback", () => {
  expect(shownWithUserName("The rate is $x_{me}$ and {{me}} sends it.", "Dana", false)).toBe(
    "The rate is $x_{me}$ and Dana sends it.",
  );
  expect(shownWithUserName("$$\nm_{me} = 9.1\n$$", "Dana", false)).toBe("$$\nm_{me} = 9.1\n$$");
  expect(shownWithUserName("**{{me}}**会发", "Dana", false)).toBe("**Dana** 会发");
  expect(shownWithUserName("- Robin asks {{m", "Dana", true)).toBe("- Robin asks ");
  expect(shownWithUserName("- Robin asks {{me}", "Dana", true)).toBe("- Robin asks ");
  expect(shownWithUserName("- Robin asks {", "Dana", true)).toBe("- Robin asks ");
  expect(shownWithUserName("The rate is $x_{m", "Dana", true)).toBe("The rate is $x_{m");
  expect(shownWithUserName("{{me}} will send it. 由{{me}}负责。", "", false)).toBe(
    "me will send it. 由我负责。",
  );
  expect(shownWithUserName("{{me}} stays", null, false)).toBe("{{me}} stays");

  const cleared = withUserName(
    [paragraph(text("{{me}} will send it.")), paragraph(text("由{{me}}负责，{{me}}会发。"))],
    "",
  );
  expect(
    cleared.nodes.map((node) => (node.content ?? []).map((each) => each.text).join("")),
  ).toEqual(["me will send it.", "由我负责，我会发。"]);
});

// protects=#4864: Chinese names take no space next to Western punctuation or emphasis marks (* _ ~), Latin names place spaces outside matching emphasis marks, and raw Markdown skips closed code spans, fences, formulas and link addresses
test("Chinese and Latin spacing, exactOnly, preserve, and raw Markdown skips", () => {
  expect(shownWithUserName("{{me}}'s draft", "林安", false)).toBe("林安's draft");
  expect(shownWithUserName("Owner: {{me}}.", "林安", false)).toBe("Owner: 林安.");
  expect(shownWithUserName("({{me}})", "林安", false)).toBe("(林安)");
  expect(shownWithUserName("**{{me}}**：负责报价", "林安", false)).toBe("**林安**：负责报价");
  expect(shownWithUserName("由**{{me}}**负责", "林安", false)).toBe("由**林安**负责");
  expect(shownWithUserName("{{me}}**负责**", "Dana", false)).toBe("Dana **负责**");
  expect(shownWithUserName("{{me}} **负责**", "Dana", false)).toBe("Dana **负责**");
  expect(shownWithUserName("由**{{me}}**负责", "Dana", false)).toBe("由 **Dana** 负责");

  const zhNodes = withUserName(
    [
      paragraph(text("{{me}}'s draft")),
      paragraph(text("Owner: {{me}}.")),
      paragraph(text("({{me}})")),
      paragraph(text("{{me}}", "bold"), text("：负责报价")),
      paragraph(text("由"), text("{{me}}", "bold"), text("负责")),
    ],
    "林安",
  );
  expect(
    zhNodes.nodes.map((node) => (node.content ?? []).map((each) => each.text).join("")),
  ).toEqual(["林安's draft", "Owner: 林安.", "(林安)", "林安：负责报价", "由林安负责"]);

  const rawMd = [
    "Code `{{me}}`, inline $x + {{me}} + 1$, link [{{me}}'s doc](https://example.com/{{me}}), auto <https://example.com/{{me}}>.",
    "```ts",
    "const x = '{{me}}';",
    "```",
    "$$",
    "{{me}} = 1",
    "$$",
  ].join("\n");
  expect(shownWithUserName(rawMd, "Dana", false)).toBe(
    [
      "Code `{{me}}`, inline $x + {{me}} + 1$, link [Dana's doc](https://example.com/{{me}}), auto <https://example.com/{{me}}>.",
      "```ts",
      "const x = '{{me}}';",
      "```",
      "$$",
      "{{me}} = 1",
      "$$",
    ].join("\n"),
  );

  expect(
    shownWithUserName("{{me}}, {{ me }}, {me}, {user}, {{user}}, {{用户}}", "Dana", false, {
      exactOnly: true,
    }),
  ).toBe("Dana, Dana, {me}, {user}, {{user}}, {{用户}}");

  expect(
    shownWithUserName("Dear {{user}}, welcome to {{me}}.", "Dana", false, {
      preserve: new Set(["{{user}}", "{{me}}"]),
    }),
  ).toBe("Dear {{user}}, welcome to {{me}}.");
});

// protects=#4893: cleared possessive becomes my/我的, Markdown names escape in replies/drafts, single-brace {me} replaces outside math/code, HTML replaces text nodes only, and createUserNameStream matches shownWithUserName incrementally and across mid-stream name changes
test("possessive fallback, Markdown/HTML formats, and incremental stream equivalence (#4893)", () => {
  expect(shownWithUserName("{{me}}'s draft and {{me}}’s notes; {{me}}的草稿", "", false)).toBe(
    "my draft and my notes; 我的草稿",
  );
  expect(shownWithUserName("{me}, {{me}}, ｛｛me｝｝, $x_{me}$, `{me}`", "Dana", false)).toBe(
    "Dana, Dana, Dana, $x_{me}$, `{me}`",
  );
  expect(shownWithUserName("{{me}} owns {{me}}'s draft.", "A_B*", false)).toBe(
    "A\\_B\\* owns A\\_B\\*'s draft.",
  );
  expect(shownWithUserName("{{me}} leads.\n- {{me}} follows.", "1. Dana", false)).toBe(
    "1\\. Dana leads.\n- 1\\. Dana follows.",
  );
  expect(shownWithUserName("{{me}}'s Summary", "1. A_B*", false, { format: "plain" })).toBe(
    "1. A_B*'s Summary",
  );

  expect(
    htmlWithUserName(
      '<p data-x="{{me}}">{{me}}\'s plan &amp; {{me}}</p><code>{{me}}</code><pre>{{me}}</pre><!-- {{me}} --><script>const a="{{me}}";</script>',
      "A <B> & C",
    ),
  ).toBe(
    '<p data-x="{{me}}">A &lt;B&gt; &amp; C\'s plan &amp; A &lt;B&gt; &amp; C</p><code>{{me}}</code><pre>{{me}}</pre><!-- {{me}} --><script>const a="{{me}}";</script>',
  );
  expect(htmlWithUserName("<p>{{me}}'s draft and {{me}}’s notes</p>", "")).toBe(
    "<p>my draft and my notes</p>",
  );

  const sample = [
    "Intro for {{me}} and **{{me}}**.",
    "",
    "```ts",
    "const x = '{{me}}';",
    "",
    "const y = '{{me}}';",
    "```",
    "",
    "由**{{me}}**负责，and $x_{me}$ stays.",
    "",
    "Last paragraph for {{me}}.",
  ].join("\n");

  const stream = createUserNameStream();
  let acc = "";
  for (let i = 0; i < sample.length; i += 7) {
    acc += sample.slice(i, i + 7);
    const name = i < sample.length / 2 ? "Dana" : "Morgan";
    expect(stream.update(acc, name, true)).toBe(shownWithUserName(acc, name, true));
  }
  expect(stream.update(acc, "Morgan", false)).toBe(shownWithUserName(acc, "Morgan", false));
});
