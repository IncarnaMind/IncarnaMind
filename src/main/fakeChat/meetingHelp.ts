/**
 * Help during a call: a button's Question gets the shape it asks for. Options cite the
 * first Passage found ahead in the User's Documents, its line in the recommended option, and
 * without one, they cite nothing; readings and lines cite the transcript's newest line. In the
 * call's language: Chinese when its newest line is, or before anyone has spoken, when the button's
 * name is. A question typed in the panel gets a sentence (`questionReply`).
 */
import { passagesIn, recordFor, UNIT_MARK, withSurroundingWords } from "./passages";
import {
  lastUserText,
  type Prompt,
  type Reply,
  type StreamPart,
  systemOf,
  toolResults,
  USAGE,
} from "./prompt";

const HELP = /pressed a button for help/;

const block = (text: string, tag: string) =>
  new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(text)?.[1] ?? "";

const OPTIONS = {
  en: {
    cited: (line: string) => `★ Yes: ${line} [^1]\n→ answers at once; keeps the call moving`,
    first:
      "★ That's fair; let me check with the team and confirm by Friday.\n→ keeps the deal moving; buys time",
    second:
      "Could you tell me what matters most to you here?\n→ learns their priority; slows the pace",
  },
  zh: {
    cited: (line: string) => `★ 是的：${line}[^1]\n→ 直接回答，推进通话`,
    first: "★ 这个问题很好，我跟团队确认后周五前回复你。\n→ 推进成交，争取时间",
    second: "能多说说你最看重哪一点吗？\n→ 了解对方重点，放慢节奏",
  },
};

const READINGS = {
  en: {
    first: (moment: string) =>
      `★ They want a firm date for the launch\n${moment}\n→ give the date you can commit to, then ask what depends on it`,
    second:
      "They may be worried about the payment provider's review\n→ ask what would make them confident",
  },
  zh: {
    first: (moment: string) =>
      `★ 对方想要一个确定的上线日期\n${moment}\n→ 先给能承诺的日期，再问哪些事取决于它`,
    second: "对方可能担心支付服务商的审核\n→ 问问怎样才能让对方放心",
  },
};

const LINES = {
  en: (cite: string) =>
    `- The launch moves to the eighteenth of November${cite}\n- The partner preview stays on the twenty-eighth of October\n- Marketing waits for the new date`,
  zh: (cite: string) =>
    `- 上线推迟到 11 月 18 日${cite}\n- 合作伙伴预览仍在 10 月 28 日\n- 市场部等新日期确定后再公布`,
};

const shapeOf = (help: string) =>
  /One or two readings/.test(help)
    ? "readings"
    : /At most three short lines/.test(help)
      ? "lines"
      : "options";

function callOf(asked: string) {
  // The button's instructions follow its Question, in its message.
  const question = asked.slice(0, asked.indexOf("\n\n<help>")).split("\n\n").at(-1) ?? "";
  const heard = passagesIn(block(asked, "live-transcript"));
  const newest = heard.at(-1)?.text ?? question;
  const language: "en" | "zh" = /\p{Script=Han}/u.test(newest) ? "zh" : "en";
  return { question, heard, language };
}

const TYPED = /typed a question about it/;

/**
 * The question a spec types to see a reply asked anew (#2925): answered in English the first time,
 * as Claude Haiku 5.5 sometimes answered a Chinese question on a Chinese call, then in Chinese.
 */
export const ASKED_ANEW = "企业版每个席位多少钱？";
const answeredInEnglish = new Set<string>();

const ANSWERS = {
  en: {
    found: (fact: string) => `${fact} [^1]`,
    said: (line: string) => `They said: ${line} [^1]`,
    none: "I don't know that: it isn't in the call or your Documents.",
  },
  zh: {
    found: (fact: string) => `${fact}[^1]`,
    said: (line: string) => `对方说：${line}[^1]`,
    none: "这个我不知道：通话和你的文档里都没有。",
  },
};

/** What a reply in Chinese says of a Document's English line it cites; the specs' own lines only. */
const IN_CHINESE: Readonly<Record<string, string>> = {
  "Enterprise plan: $45 per seat a month, single sign-on included":
    "企业版每个席位每月 45 美元，含单点登录",
};

/**
 * A question typed during the call (#2925): one sentence in the language its instructions name,
 * citing the first Passage found ahead for it, else the transcript's newest line; with neither,
 * that it doesn't know.
 */
function questionReply(prompt: Prompt, tools: readonly string[]): Reply | null {
  const asked = lastUserText(prompt);
  const help = block(asked, "help");
  if (!TYPED.test(help)) return null;
  const { question, heard } = callOf(asked);
  const language: "en" | "zh" = /- Write in Simplified Chinese,/.test(help) ? "zh" : "en";
  const [found] = passagesIn(block(asked, "found-in-documents"));
  const source = found ?? heard.at(-1);
  const taken = source && recordFor(source, question, 1);
  if (source && taken && tools.includes("cite") && toolResults(prompt, "cite").length === 0) {
    return { tool: "cite", input: { citations: [taken.record] } };
  }
  if (!taken) return { text: ANSWERS[language].none };
  if (question === ASKED_ANEW) {
    if (answeredInEnglish.has(question))
      return { text: "企业版每个席位每月 45 美元，含单点登录[^1]" };
    answeredInEnglish.add(question);
    return { text: "The Enterprise plan is $45 a seat, single sign-on included [^1]" };
  }
  const quote = String(taken.record.quote)
    .replace(/^\[[^\]]*\]\s*/, "")
    .replace(/[.?!。？！]+$/u, "");
  const fact =
    language === "zh" && !/\p{Script=Han}/u.test(quote)
      ? (IN_CHINESE[quote] ?? "文档里写明了这一点")
      : quote;
  return { text: found ? ANSWERS[language].found(fact) : ANSWERS[language].said(quote) };
}

export function helpReply(prompt: Prompt, tools: readonly string[]): Reply | null {
  const asked = lastUserText(prompt);
  const help = block(asked, "help");
  if (TYPED.test(help)) return questionReply(prompt, tools);
  if (!HELP.test(help)) return null;
  const { question, heard, language } = callOf(asked);
  const found = passagesIn(block(asked, "found-in-documents"));
  const shape = shapeOf(help);
  const source = shape === "options" ? found[0] : heard.at(-1);
  const taken = source && recordFor(source, heard.at(-1)?.text ?? question, 1);
  if (source && taken && tools.includes("cite")) {
    const cited = toolResults(prompt, "cite");
    const record = cited.length === 0 ? taken.record : withSurroundingWords(cited, source, 1);
    if (record) return { tool: "cite", input: { citations: [record] } };
  }
  // A transcript line's time and speaker lead its text: "[0:04 Them] …".
  const quote = taken
    ? String(taken.record.quote)
        .replace(/^\[[^\]]*\]\s*/, "")
        .replace(/[.?!。？！]+$/u, "")
    : null;
  if (shape === "readings") {
    const moment = quote
      ? `${source?.location ?? ""} “${quote}” [^1]`.trim()
      : language === "zh"
        ? "（转写稿中还没有）"
        : "(nothing in the transcript yet)";
    return { text: `${READINGS[language].first(moment)}\n\n${READINGS[language].second}` };
  }
  if (shape === "lines") return { text: LINES[language](quote ? " [^1]" : "") };
  const first = quote ? OPTIONS[language].cited(quote) : OPTIONS[language].first;
  return { text: `${first}\n\n${OPTIONS[language].second}` };
}

const NOTES = {
  en: "The newest lines ask about the Enterprise price, and the price sheet has it, so the record comes first.",
  zh: "最新的几句在问企业版的价格，价目表里有这一条，先记下引用。",
};

/**
 * For a model id ending "-notes-first": a help reply's records come after a paragraph of the
 * model's own notes in the same step, as Claude Sonnet 5.5 writes them (#2526); the core takes
 * the notes back once the records come. Other steps are as they were.
 */
function withNotesFirst(prompt: Prompt, parts: StreamPart[]): StreamPart[] {
  const asked = lastUserText(prompt);
  if (!HELP.test(block(asked, "help"))) return parts;
  const at = parts.findIndex((part) => part.type === "tool-call" && part.toolName === "cite");
  if (at === -1) return parts;
  const notes = NOTES[callOf(asked).language];
  return [
    ...parts.slice(0, at),
    { type: "text-start", id: "notes" },
    ...notes
      .split(/(?<=\s)|(?<=\p{Script=Han})/u)
      .map((delta): StreamPart => ({ type: "text-delta", id: "notes", delta })),
    { type: "text-end", id: "notes" },
    ...parts.slice(at),
  ];
}

const textDeltas = (id: string, text: string) =>
  text.split(/(?<=\s)/).map((delta): StreamPart => ({ type: "text-delta", id, delta }));

/**
 * For a model id ending "-moves-taken-back": a help reply whose one option or reading came without
 * its "→" line (#2767): its first alone. Other steps are as they were.
 */
function withMovesTakenBack(prompt: Prompt, parts: StreamPart[]): StreamPart[] {
  if (!HELP.test(block(lastUserText(prompt), "help"))) return parts;
  const start = parts.findIndex((part) => part.type === "text-start");
  const end = parts.findIndex((part) => part.type === "text-end");
  const opened = parts[start];
  if (opened?.type !== "text-start" || end === -1) return parts;
  const text = parts.flatMap((part) => (part.type === "text-delta" ? [part.delta] : [])).join("");
  const first = (text.split("\n\n")[0] ?? "")
    .split("\n")
    .filter((line) => !line.startsWith("→"))
    .join("\n");
  return [...parts.slice(0, start + 1), ...textDeltas(opened.id, first), ...parts.slice(end)];
}

/**
 * For a model id ending "-options-quoted": each option of a help reply wrapped in quotation marks of
 * the model's own, its Citation after them (#2925). Other steps are as they were.
 */
function withOptionsQuoted(prompt: Prompt, parts: StreamPart[]): StreamPart[] {
  const help = block(lastUserText(prompt), "help");
  if (!HELP.test(help) || shapeOf(help) !== "options") return parts;
  const start = parts.findIndex((part) => part.type === "text-start");
  const end = parts.findIndex((part) => part.type === "text-end");
  const opened = parts[start];
  if (opened?.type !== "text-start" || end === -1) return parts;
  const text = parts
    .flatMap((part) => (part.type === "text-delta" ? [part.delta] : []))
    .join("")
    .split("\n")
    .map((line) =>
      line === "" || line.startsWith("→")
        ? line
        : line.replace(/^(★ )?(.+?)((?: ?\[\^\d+\])*)$/u, '$1"$2"$3'),
    )
    .join("\n");
  return [...parts.slice(0, start + 1), ...textDeltas(opened.id, text), ...parts.slice(end)];
}

/** For a model id ending "-heading-only": a help reply of one Markdown heading, with no records. */
function headingOnly(prompt: Prompt, parts: StreamPart[]): StreamPart[] {
  const asked = lastUserText(prompt);
  if (!HELP.test(block(asked, "help"))) return parts;
  return [
    { type: "stream-start", warnings: [] },
    { type: "text-start", id: "answer" },
    ...textDeltas("answer", `## ${callOf(asked).question}`),
    { type: "text-end", id: "answer" },
    { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage: USAGE },
  ];
}

/**
 * For a model id ending "-cites-the-note": a help reply's option cites the Note's first Citation by
 * its id, saying the Note's words before it again (#3005). Other steps are as they were.
 */
function withNoteCited(prompt: Prompt, parts: StreamPart[]): StreamPart[] {
  const asked = lastUserText(prompt);
  const help = block(asked, "help");
  if (!HELP.test(help) || shapeOf(help) !== "options") return parts;
  const line = asked.split("\n").find((each) => /·\s*C1\]/.test(each)) ?? "";
  const quote = line
    .slice(0, line.lastIndexOf("["))
    .replace(/^[-*>\s]+/, "")
    .trim();
  if (!quote) return parts;
  if (toolResults(prompt, "cite").length === 0) {
    const input = JSON.stringify({ citations: [{ marker: 1, passage: "C1", quote }] });
    return [
      { type: "stream-start", warnings: [] },
      { type: "tool-call", toolCallId: "fake-cite", toolName: "cite", input },
      { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage: USAGE },
    ];
  }
  const { language } = callOf(asked);
  const said = quote.replace(/[.?!。？！]+$/u, "");
  return [
    { type: "stream-start", warnings: [] },
    { type: "text-start", id: "answer" },
    ...textDeltas("answer", `${OPTIONS[language].cited(said)}\n\n${OPTIONS[language].second}`),
    { type: "text-end", id: "answer" },
    { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage: USAGE },
  ];
}

/** The end of a quote after its last clause mark, or its last three words: words wholly inside it. */
function partOf(quote: string): string {
  const said = quote.replace(/[.?!。？！]+$/u, "");
  const clause = Math.max(said.lastIndexOf(", "), said.lastIndexOf("，"));
  if (clause > 0) return said.slice(clause + (said[clause] === "，" ? 1 : 2)).trim();
  return said.split(" ").slice(-3).join(" ");
}

/**
 * For a model id ending "-writes-before-it-cites": a help reply's first option is written, with
 * two numbers, before its cite call, as Claude Haiku 5.5 often writes (#2847); its second number
 * cites words inside the first's quote, of the same Passage. The rest of the reply comes after
 * the cite. Other steps are as they were.
 */
function withTextBeforeCite(prompt: Prompt, parts: StreamPart[]): StreamPart[] {
  const asked = lastUserText(prompt);
  const help = block(asked, "help");
  if (!HELP.test(help) || shapeOf(help) !== "options") return parts;
  const text = parts.flatMap((part) => (part.type === "text-delta" ? [part.delta] : [])).join("");
  if (toolResults(prompt, "cite").length > 0) {
    // A record the cite's result asked to fix comes again as it is, before the rest of the reply.
    if (parts.some((part) => part.type === "tool-call" && part.toolName === "cite")) return parts;
    const rest = text.slice(text.indexOf("\n"));
    return [
      { type: "stream-start", warnings: [] },
      { type: "text-start", id: "answer" },
      ...textDeltas("answer", rest),
      { type: "text-end", id: "answer" },
      { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage: USAGE },
    ];
  }
  const call = parts.find((part) => part.type === "tool-call" && part.toolName === "cite");
  if (call?.type !== "tool-call") return parts;
  const { citations }: { citations: { marker: number; quote: string }[] } = JSON.parse(call.input);
  const [whole] = citations;
  if (!whole) return parts;
  const quote = whole.quote.replace(/^\[[^\]]*\]\s*/, "");
  // The same Passage and place, so it lies wholly inside the first's quote.
  const inner = { ...whole, marker: 2, quote: partOf(quote) };
  const { language } = callOf(asked);
  const first = OPTIONS[language].cited(quote.replace(/[.?!。？！]+$/u, "")).split("\n")[0] ?? "";
  return [
    { type: "stream-start", warnings: [] },
    { type: "text-start", id: "answer" },
    ...textDeltas("answer", first.replace("[^1]", "[^1] [^2]")),
    { type: "text-end", id: "answer" },
    {
      type: "tool-call",
      toolCallId: "fake-cite",
      toolName: "cite",
      input: JSON.stringify({ citations: [whole, inner] }),
    },
    { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage: USAGE },
  ];
}

/** The one request for the Citations a reply left out, sent once its text has ended. */
export const asksForCitations = (prompt: Prompt): boolean =>
  /^You add the Citations an Answer left out\./.test(systemOf(prompt));

/** An option that says the price sheet's Enterprise line in its own words, sharing too few of them for the app to cite it. */
const OWN_WORDS = {
  en: "★ Yes, Enterprise runs $45 per seat each month, and single sign-on comes built in for every team, however large, without any extra setup fee or separate contract\n→ answers at once; keeps the call moving",
  zh: "★ 是的，企业版每个席位每月 45 美元，单点登录也一并包含，不论团队多大都不用另付设置费，也不必另签合同\n→ 直接回答，推进通话",
};

/** A text's words to compare: Latin words of three letters or more, and each two neighbouring Chinese characters. */
function wordsIn(text: string): Set<string> {
  const words = new Set<string>();
  for (const [run] of text.toLowerCase().matchAll(/\p{Script=Han}+|[\p{L}\p{N}]{3,}/gu)) {
    const chars = [...run];
    if (!/\p{Script=Han}/u.test(run)) words.add(run);
    else for (let at = 0; at + 1 < chars.length; at++) words.add(`${chars[at]}${chars[at + 1]}`);
  }
  return words;
}

const textParts = (text: string): StreamPart[] => [
  { type: "stream-start", warnings: [] },
  { type: "text-start", id: "answer" },
  ...textDeltas("answer", text),
  { type: "text-end", id: "answer" },
  { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage: USAGE },
];

/**
 * For a model id ending "-cites-when-asked": a help reply's options come with no cite call and no
 * number, the first in its own words, as Claude Haiku 5.5 sometimes writes them (#2847); asked once
 * more for the reply's Citations, it gives the first option the line of the Passage it says.
 */
/** The one request's Citation for `sentence`: the line of a Passage it was given, other than a question, that shares most words with it. */
function citationFor(asked: string, sentence: string) {
  const said = wordsIn(sentence);
  const lines = [...asked.matchAll(/<passage id="([^"]+)">\n([\s\S]*?)\n<\/passage>/g)].flatMap(
    ([, passage = "", text = ""]) =>
      text
        .split("\n")
        .map((line) => line.replace(UNIT_MARK, "").trim())
        .filter((quote) => !/[?？]$/u.test(quote))
        .map((quote) => {
          const shared = [...wordsIn(quote)].filter((word) => said.has(word)).length;
          return { passage, quote, shared };
        }),
  );
  const best = lines.reduce<(typeof lines)[number] | null>(
    (top, each) => (each.shared > (top?.shared ?? 0) ? each : top),
    null,
  );
  return best ? [{ sentence, passage: best.passage, quote: best.quote }] : [];
}

function withCitationsWhenAsked(prompt: Prompt, parts: StreamPart[]): StreamPart[] {
  const asked = lastUserText(prompt);
  if (asksForCitations(prompt)) {
    const sentence = (block(asked, "answer").split("\n")[0] ?? "").replace(/^★\s*/u, "");
    return textParts(JSON.stringify({ citations: citationFor(asked, sentence) }));
  }
  const help = block(asked, "help");
  if (!HELP.test(help) || shapeOf(help) !== "options") return parts;
  if (!parts.some((part) => part.type === "tool-call" && part.toolName === "cite")) return parts;
  const { language } = callOf(asked);
  return textParts(`${OWN_WORDS[language]}\n\n${OPTIONS[language].second}`);
}

/**
 * For a model id ending "-number-not-given": a help reply's first option comes in its own words
 * with a number and no cite call, and asked once more for the reply's Citations, the model gives
 * none (#3098); ending "-number-given-late", it gives the option its line of the price sheet.
 */
function withNumberNotGiven(prompt: Prompt, parts: StreamPart[], given = false): StreamPart[] {
  const asked = lastUserText(prompt);
  if (asksForCitations(prompt)) {
    const sentence = (block(asked, "answer").split("\n")[0] ?? "")
      .replace(/^★\s*/u, "")
      .replace(/\s*\[\^\d+\]/gu, "");
    return textParts(JSON.stringify({ citations: given ? citationFor(asked, sentence) : [] }));
  }
  const help = block(asked, "help");
  if (!HELP.test(help) || shapeOf(help) !== "options") return parts;
  if (!parts.some((part) => part.type === "tool-call" && part.toolName === "cite")) return parts;
  const { language } = callOf(asked);
  const first = OWN_WORDS[language].replace("\n→", " [^1]\n→");
  return textParts(`${first}\n\n${OPTIONS[language].second}`);
}

/** Two options in their own words, the first ending in a link and the second in one long word. */
const LONG_LAST = {
  en: [
    "★ Yes, Enterprise is $45 per seat each month with single sign-on, as the price sheet says at https://pricing.example.com/enterprise/plans/single-sign-on-included-per-seat-each-month-2026",
    "Single sign-on comes with each Enterprise seat, in the plan they call Enterprisesinglesignonincludedforeveryseatofeveryteameverymonth",
  ],
  zh: [
    "★ 是的，企业版每个席位每月 45 美元，含单点登录，价目表见 https://pricing.example.com/enterprise/plans/single-sign-on-included-per-seat-each-month-2026",
    "企业版每个席位都含单点登录，套餐叫 Enterprisesinglesignonincludedforeveryseatofeveryteameverymonth",
  ],
};

/**
 * For a model id ending "-long-last-word": a help reply's two options come in their own words with
 * no number, one ending in a link and one in a long word; asked once more for the reply's
 * Citations, the model gives each its line of the price sheet (#3098).
 */
function withLongLastWords(prompt: Prompt, parts: StreamPart[]): StreamPart[] {
  const asked = lastUserText(prompt);
  if (asksForCitations(prompt)) {
    const sentences = block(asked, "answer")
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.startsWith("→"))
      .map((line) => line.replace(/^★\s*/u, ""));
    const citations = sentences.flatMap((sentence) => citationFor(asked, sentence));
    return textParts(JSON.stringify({ citations }));
  }
  const help = block(asked, "help");
  if (!HELP.test(help) || shapeOf(help) !== "options") return parts;
  if (!parts.some((part) => part.type === "tool-call" && part.toolName === "cite")) return parts;
  const [first, second] = LONG_LAST[callOf(asked).language];
  return textParts(`${first}\n→ answers at once\n\n${second}\n→ names the plan`);
}

/** For a model id ending "-help-held": a help reply writes nothing until it is stopped. */
export const holdsHelp = (modelId: string, prompt: Prompt): boolean =>
  modelId.endsWith("-help-held") && HELP.test(block(lastUserText(prompt), "help"));

/** A help reply as the fake model named by its id's ending writes it; any other reply as it is. */
export function helpModelParts(modelId: string, prompt: Prompt, parts: StreamPart[]): StreamPart[] {
  if (modelId.endsWith("-notes-first")) return withNotesFirst(prompt, parts);
  if (modelId.endsWith("-moves-taken-back")) return withMovesTakenBack(prompt, parts);
  if (modelId.endsWith("-heading-only")) return headingOnly(prompt, parts);
  if (modelId.endsWith("-options-quoted")) return withOptionsQuoted(prompt, parts);
  if (modelId.endsWith("-cites-the-note")) return withNoteCited(prompt, parts);
  if (modelId.endsWith("-writes-before-it-cites")) return withTextBeforeCite(prompt, parts);
  if (modelId.endsWith("-cites-when-asked")) return withCitationsWhenAsked(prompt, parts);
  if (modelId.endsWith("-number-not-given")) return withNumberNotGiven(prompt, parts);
  if (modelId.endsWith("-number-given-late")) return withNumberNotGiven(prompt, parts, true);
  if (modelId.endsWith("-long-last-word")) return withLongLastWords(prompt, parts);
  return parts;
}
