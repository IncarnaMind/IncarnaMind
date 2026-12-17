// Meeting-specific handlers for e2e/stress/noteOwnAiDriver.mjs (#4256):
// 1. Tool-free sealed turns (--safe-mode) for summarizeWithMeetingAgent:
//    meeting-brief, call-help, meeting-summary, candidate-review.
// 2. Sealed Check turns (--restricted) via check_mind_yourself + report_check.
// 3. Meeting Note filling (mode === "meeting-fill" or Write notes requests).

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const sentenceSegmenter = new Intl.Segmenter("en", { granularity: "sentence" });
const HANDLE_RE = /\[:\d+\.\d+[a-z]{2}\]/g;
const SPEAKER_RE = /^\s*(?:\[\d+:\d+(?::\d+)?\]\s*)?(?:Me|Them|Speaker \d+|我|对方)\s*[:：]\s*/iu;

/** A note line's Citation: its handle on the old path, none on the files path (#4392). */
const cite = (item) => (item.handle ? ` ${item.handle}` : "");

const LIBRARY_DIR = "library|incarnamind-library(?:-\\d+)?";
const LIBRARY_DIR_RE = new RegExp(`^(?:${LIBRARY_DIR})$`);
const NAMED_INDEX_RE = new RegExp(`\\b(${LIBRARY_DIR})/INDEX\\.txt`);

/**
 * The conversation's files folder: the one the request names, else `library/` or the fallback the
 * app takes when the folder already holds a `library/` of the User's (#4392). Null when none is laid
 * out, as where the conversation's files are off.
 */
function libraryDirOf(prompt) {
  const named = String(prompt ?? "").match(NAMED_INDEX_RE)?.[1];
  const dirs = named
    ? [named]
    : readdirSync(process.cwd())
        .filter((name) => LIBRARY_DIR_RE.test(name))
        .sort((a, b) => Number(a !== "library") - Number(b !== "library") || a.localeCompare(b));
  return dirs.find((dir) => existsSync(join(process.cwd(), dir, "INDEX.txt"))) ?? null;
}

/** The preloaded Transcript's text, or null when the request carries none or it isn't JSON. */
function preloadedTranscript(prompt) {
  const preloaded = String(prompt ?? "").match(
    /<preloaded-transcript-data>\n([\s\S]*?)\n<\/preloaded-transcript-data>/,
  )?.[1];
  if (!preloaded) return null;
  try {
    const passages = JSON.parse(preloaded)?.passages ?? [];
    return passages.map((p) => String(p.text ?? "")).join("\n");
  } catch (error) {
    process.stderr.write(`Preloaded Transcript is not JSON; reading its file instead: ${error}\n`);
    return null;
  }
}

/**
 * The Transcript's lines as the files path gives them (#4392), with no handles: from the request
 * when it carries the Transcript, else from its file in the conversation's files folder. Null when
 * the conversation's files are off.
 */
function transcriptLinesFromFiles(prompt, targetCount) {
  const dir = libraryDirOf(prompt);
  if (!dir) return null;
  const index = join(process.cwd(), dir, "INDEX.txt");
  let text = preloadedTranscript(prompt) ?? "";
  if (!text) {
    const name = String(prompt ?? "").match(/Its Transcript is “([^”]+)”/)?.[1];
    const listed = name
      ? readFileSync(index, "utf8")
          .split("\n")
          .find((line) => line.includes(` | ${name} | `))
      : undefined;
    const rel = listed?.match(/^- ([^|]+?) \| /)?.[1];
    const path = rel && join(process.cwd(), rel.startsWith(`${dir}/`) ? rel : join(dir, rel));
    if (path && existsSync(path)) text = readFileSync(path, "utf8");
  }
  return text
    .split("\n")
    .map((line) => line.replace(SPEAKER_RE, "").replace(/\s+/g, " ").trim())
    .filter((quote) => quote.length >= 4 && !quote.startsWith("#") && !quote.startsWith("["))
    .slice(0, targetCount)
    .map((quote) => ({ handle: "", quote }));
}

function extractTrailingJson(prompt) {
  const trimmed = String(prompt ?? "").trim();
  if (trimmed.startsWith("{")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // fall through to line scan
    }
  }
  for (
    let idx = trimmed.lastIndexOf("\n{");
    idx !== -1;
    idx = trimmed.lastIndexOf("\n{", idx - 1)
  ) {
    try {
      return JSON.parse(trimmed.slice(idx + 1));
    } catch {
      // keep scanning backwards
    }
  }
  return null;
}

function splitCleanSentences(text) {
  const out = [];
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    for (const seg of sentenceSegmenter.segment(line)) {
      const s = seg.segment.trim();
      if (s.length < 4) continue;
      // Skip speaker-only prefixes or bare timestamps without a real word.
      if (!/\p{L}/u.test(s)) continue;
      if (/^(?:Me|Them|Speaker \d+|我|对方):?$/iu.test(s)) continue;
      out.push(s);
    }
  }
  return out;
}

function answerMeetingBrief(payload) {
  const zh = String(payload.language ?? "").startsWith("zh");
  const sources = Array.isArray(payload.sources) ? payload.sources : [];
  const perSource = sources.map((src) => ({
    source: Number(src.source),
    sentences: splitCleanSentences(src.text),
  }));
  const picked = [];
  const seen = new Set();
  for (let round = 0; picked.length < 3 && round < 10; round++) {
    let added = false;
    for (const entry of perSource) {
      if (picked.length >= 3) break;
      const quote = entry.sentences[round];
      if (!quote || seen.has(quote)) continue;
      seen.add(quote);
      picked.push({ source: entry.source, quote });
      added = true;
    }
    if (!added) break;
  }
  while (picked.length < 3) {
    picked.push({ source: null, quote: null });
  }
  return JSON.stringify(
    picked.map((item, index) => ({
      question: zh
        ? item.quote
          ? `关于第 ${index + 1} 项事实（${item.quote.slice(0, 12)}）需要确认什么？`
          : `会议中还有第 ${index + 1} 项未决事项需要确认吗？`
        : item.quote
          ? `What should be confirmed regarding point ${index + 1} (${item.quote.slice(0, 24)})?`
          : `Is there any open item ${index + 1} not covered in the documents?`,
      source: item.source,
      quote: item.quote,
    })),
  );
}

const SUMMARY_FIXTURES = [
  {
    opening: "The release has a new schedule and owners for the remaining work.",
    updated: "The partner briefing stays on schedule. The launch and payment review have moved.",
    rows: [
      { kind: "decision", text: "Keep the partner briefing on 26 November." },
      {
        kind: "decision",
        text: "The launch moves to 18 November.",
        revision: { status: "active", text: "The launch moves to 20 November instead." },
      },
      {
        kind: "action",
        text: "Dana will confirm the payment provider’s review on Friday.",
        revision: {
          status: "active",
          text: "Alex will confirm the payment provider’s review on Monday.",
        },
      },
      {
        kind: "action",
        text: "Dana will send the preview invitations.",
        revision: { status: "cancelled", text: "Dana’s preview invitations are canceled." },
      },
      {
        kind: "action",
        text: "Riley will publish the release checklist.",
        revision: { status: "done", text: "Riley has published the release checklist." },
      },
    ],
  },
  {
    opening: "会上调整了上线安排，明确了余下工作的负责人。",
    updated: "合作伙伴说明会如期举行。上线和审核日期已调整。",
    rows: [
      { kind: "decision", text: "合作伙伴说明会仍在11月26日举行。" },
      {
        kind: "decision",
        text: "上线改到11月18日。",
        revision: { status: "active", text: "上线改到11月20日。" },
      },
      {
        kind: "action",
        text: "Dana 周五确认支付服务方的审核进度。",
        revision: { status: "active", text: "由 Alex 周一确认支付服务方的审核进度。" },
      },
      {
        kind: "action",
        text: "Dana 负责发送预览邀请。",
        revision: { status: "cancelled", text: "取消 Dana 发送预览邀请的安排。" },
      },
      {
        kind: "action",
        text: "Riley 负责发布上线清单。",
        revision: { status: "done", text: "Riley 已发布上线清单。" },
      },
    ],
  },
];

function answerCallHelp(payload, control) {
  if (control?.callHelpEmpty) return JSON.stringify({ lines: [] });
  const speech = Array.isArray(payload.speech) ? payload.speech : [];
  const question = String(payload.question ?? "").toLowerCase();
  const latin = question.match(/[\p{Script=Latin}\p{N}]{2,}/gu) ?? [];
  const han = Array.from(
    question.matchAll(/(?=([\p{Script=Han}]{2}))/gu),
    (m) => m[1] ?? "",
  ).filter(Boolean);
  const terms = [...new Set([...latin, ...han])];
  const scored = speech
    .filter((row) => typeof row?.text === "string" && row.text.trim().length > 0)
    .map((row, idx) => {
      const lower = row.text.toLowerCase();
      const score = terms.reduce((sum, term) => sum + (lower.includes(term) ? 1 : 0), 0);
      return { row, idx, score };
    });
  if (scored.length === 0) return JSON.stringify({ lines: [] });
  const matched = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || b.idx - a.idx);
  const chosen = (matched.length > 0 ? matched : scored.slice(-2).reverse()).slice(0, 2);
  return JSON.stringify({
    lines: chosen.map(({ row }) => ({
      text: row.text.trim().slice(0, 240),
      source: Number(row.source),
    })),
  });
}

function answerCandidateReview(payload) {
  const utterances = Array.isArray(payload.utterances) ? payload.utterances : [];
  const candidate = [
    [
      "Could each department report how many packing crates it needs?",
      "We would have to count them first.",
    ],
    ["各部门能报一下需要多少个周转箱吗？", "这个要先回去统计一下。"],
  ].find((exchange) => exchange.every((text) => utterances.some((cue) => cue?.text === text)));
  return JSON.stringify(candidate ? [candidate] : []);
}

function answerMeetingSummary(payload) {
  const utterances = Array.isArray(payload.utterances)
    ? payload.utterances.filter((u) => typeof u?.text === "string" && u.text.trim().length > 0)
    : [];
  const items = Array.isArray(payload.items) ? payload.items : [];
  const sourceOf = (text) => utterances.find((entry) => entry.text.includes(text))?.line;
  const said = (text) => sourceOf(text) !== undefined;
  const known = (text) => said(text) || items.some((item) => item.text === text);
  const fixture = SUMMARY_FIXTURES.find((sample) =>
    sample.rows.some(({ text, revision }) => known(text) || (revision && known(revision.text))),
  );
  if (fixture) {
    const accountForActive = items.some((item) => item.status === "active");
    const changes = fixture.rows.flatMap(({ kind, text, revision }) => {
      const prior = items.find((item) => item.text === text || item.text === revision?.text);
      const revisedSource = revision ? sourceOf(revision.text) : undefined;
      if (revision && revisedSource !== undefined && prior?.text !== revision.text) {
        return [
          {
            id: prior?.id ?? null,
            kind,
            ...revision,
            quotes: [{ source: revisedSource, quote: revision.text }],
          },
        ];
      }
      const source = sourceOf(text);
      if (prior || source === undefined) return [];
      return [{ id: null, kind, status: "active", text, quotes: [{ source, quote: text }] }];
    });
    return JSON.stringify({
      summary: fixture.rows.some(({ revision }) => revision && known(revision.text))
        ? fixture.updated
        : (payload.previous ?? fixture.opening),
      changes,
      ...(accountForActive && {
        unchanged: items
          .filter(
            (item) => item.status === "active" && !changes.some((change) => change.id === item.id),
          )
          .map((item) => item.id),
      }),
    });
  }

  const activeIds = items.filter((i) => i.status === "active").map((i) => Number(i.id));
  const zh =
    String(payload.language ?? "").startsWith("zh") ||
    utterances.some((u) => /[\u4e00-\u9fff]/.test(u.text));

  if (utterances.length === 0) {
    const emptySummary = zh
      ? "会议刚开始，尚无确认发言。"
      : "The meeting just started with no confirmed speech yet.";
    return JSON.stringify(
      activeIds.length > 0
        ? { summary: emptySummary, changes: [], unchanged: activeIds }
        : { summary: emptySummary, changes: [] },
    );
  }

  const first = utterances[0];
  const second = utterances.length > 1 ? utterances[utterances.length - 1] : null;
  const summary = second
    ? `${first.text.trim()} ${second.text.trim()}`.slice(0, 280)
    : first.text.trim().slice(0, 280);

  if (activeIds.length > 0) {
    return JSON.stringify({ summary, changes: [], unchanged: activeIds });
  }

  const changes = [
    {
      id: null,
      kind: "decision",
      status: "active",
      text: first.text.trim().slice(0, 180),
      quotes: [{ quote: first.text.trim(), source: Number(first.line) }],
    },
  ];
  if (second && second.line !== first.line) {
    changes.push({
      id: null,
      kind: "action",
      status: "active",
      text: second.text.trim().slice(0, 180),
      quotes: [{ quote: second.text.trim(), source: Number(second.line) }],
    });
  }
  return JSON.stringify({ summary, changes });
}

/** Handles tool-free --safe-mode turns from summarizeWithMeetingAgent. */
export function answerToolFreeMeetingPrompt(prompt, control = {}) {
  const payload = extractTrailingJson(prompt);
  if (!payload || typeof payload !== "object") {
    return JSON.stringify({ lines: [] });
  }
  if (Array.isArray(payload.sources) && typeof payload.invitation === "string") {
    return answerMeetingBrief(payload);
  }
  if (Array.isArray(payload.speech) && typeof payload.question === "string") {
    if (control?.callHelpFail) return null;
    return answerCallHelp(payload, control);
  }
  if (Array.isArray(payload.finalItems) && Array.isArray(payload.utterances)) {
    return answerCandidateReview(payload);
  }
  if (Array.isArray(payload.utterances) && "previous" in payload) {
    if (control?.summaryFail) return null;
    return answerMeetingSummary(payload);
  }
  return JSON.stringify({ lines: [] });
}

/** Handles sealed --restricted Note Check turns via check_mind_yourself + report_check. */
export async function runSealedNoteCheck({ prompt, callTool, finish }) {
  let mindId =
    prompt.match(/mindId["':\s]+([0-9a-f-]{36})/i)?.[1] ??
    prompt.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)?.[1] ??
    "";
  if (!mindId) {
    const listed = await callTool("list_minds", {});
    mindId = listed?.minds?.[0]?.id ?? "";
  }
  if (!mindId) {
    finish("No Note found to check.");
    return;
  }

  let batch = await callTool("check_mind_yourself", { mindId });
  let totalMarked = 0;
  for (let round = 0; round < 40; round++) {
    const sentences = Array.isArray(batch?.sentences) ? batch.sentences : [];
    const task = typeof batch?.task === "string" ? batch.task : "";
    if (sentences.length === 0 || !task) break;

    const passageTextByRef = new Map();
    for (const p of Array.isArray(batch?.passages) ? batch.passages : []) {
      if (p?.ref && typeof p.text === "string") passageTextByRef.set(p.ref, p.text);
    }

    const results = sentences.map((s) => {
      if (Array.isArray(s.cited) && s.cited.length > 0) {
        return { n: s.n, verdict: "supported", cites: [s.cited[0]] };
      }
      for (const ref of Array.isArray(s.passages) ? s.passages : []) {
        const text = passageTextByRef.get(ref);
        const hit = text?.match(HANDLE_RE)?.[0];
        if (hit) return { n: s.n, verdict: "supported", cites: [hit] };
      }
      return { n: s.n, verdict: "nothing to check" };
    });

    const reported = await callTool("report_check", { mindId, task, results });
    totalMarked += Number(reported?.marked ?? results.length);
    if (!reported?.sentences?.length || !reported?.task) break;
    batch = reported;
  }
  finish(`Checked ${totalMarked} sentence(s) in the Note.`);
}

async function collectTranscriptHandles(callTool, documentId, targetCount, prompt) {
  const fromFiles = transcriptLinesFromFiles(prompt, targetCount);
  if (fromFiles) return fromFiles;
  const handles = [];
  const seen = new Set();
  let from;
  for (let page = 0; page < 40 && handles.length < targetCount; page++) {
    const read = await callTool("read_passages", {
      documentId,
      cited: true,
      ...(from !== undefined ? { from } : {}),
    });
    const passages = Array.isArray(read?.passages) ? read.passages : [];
    for (const p of passages) {
      const text = String(p.text ?? "");
      for (const rawLine of text.split("\n")) {
        const matches = [...rawLine.matchAll(HANDLE_RE)];
        for (let i = 0; i < matches.length; i++) {
          const m = matches[i];
          const handle = m[0];
          if (seen.has(handle)) continue;
          const start = (m.index ?? 0) + handle.length;
          const end =
            i + 1 < matches.length ? (matches[i + 1].index ?? rawLine.length) : rawLine.length;
          const quote = rawLine
            .slice(start, end)
            .replace(SPEAKER_RE, "")
            .replace(/\s+/g, " ")
            .trim();
          if (quote.length < 4) continue;
          seen.add(handle);
          handles.push({ handle, quote });
          if (handles.length >= targetCount) break;
        }
        if (handles.length >= targetCount) break;
      }
      if (handles.length >= targetCount) break;
    }
    if (!read?.next) break;
    from = read.next;
  }
  return handles;
}

/** Extracts template section headings from an own-AI Write notes prompt, if a template was chosen (#4270). */
function extractTemplateSections(prompt) {
  const match = String(prompt ?? "").match(
    /Organize the meeting notes under these exact level-2 Markdown headings \(## Heading\), in this order, omitting any section not supported by the Transcript:\s*(\[[^\n]+\])\./,
  );
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1]);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.filter((each) => typeof each === "string" && each.trim().length > 0);
    }
  } catch {
    // fall through
  }
  return null;
}

/** What read_mind marks as the User's or another request's (#4319): kept when the notes are written again. */
const userMarker =
  /\((?:the User (?:wrote|changed) this|another request wrote this|用户(?:写的|改过)|其他请求写的)\)/u;

/** Finds the earlier notes' paragraph names (`¶1`, `¶2`…) from a named `read_mind` output, skipping marked lines. */
function earlierAiParagraphs(markdown) {
  const ai = [];
  for (const rawLine of String(markdown ?? "").split(/\r?\n/)) {
    const match = /^¶(\d+)(?:[✓✗])?\s+(.*)$/u.exec(rawLine.trim());
    if (!match) continue;
    const [, num, rest] = match;
    if (num === "0" && !/^##\s/.test(rest)) continue;
    if (userMarker.test(rest)) continue;
    ai.push(`¶${num}`);
  }
  return ai;
}

function isSubstantiveQuote(quote) {
  const text = String(quote ?? "").trim();
  if (!text) return false;
  const latinWords = text.toLowerCase().match(/[a-z]{4,}|\d+(?:[.,]\d+)?/g) ?? [];
  if (latinWords.length >= 3) return true;
  const hanRuns = text.match(/\p{Script=Han}+/gu) ?? [];
  let bigrams = 0;
  for (const run of hanRuns) {
    if (run.length >= 2) bigrams += run.length - 1;
  }
  return bigrams >= 2;
}

/** Fills a meeting Note from its saved Transcript Document using real [:P.Sxx] handles. */
export async function runMeetingFill({
  prompt,
  scenario,
  targetMindId,
  callTool,
  streamAndPropose,
  finish,
  key,
  markStage,
  waitGate,
}) {
  let mindId = targetMindId || prompt.match(/mindId[:\s"']+([0-9a-f-]{36})/i)?.[1] || "";
  let documentId = scenario.docId || prompt.match(/documentId[:\s"']+([0-9a-f-]{36})/i)?.[1] || "";

  if (!mindId || !documentId) {
    const listed = await callTool("list_minds", {});
    const allMinds = Array.isArray(listed?.folders)
      ? listed.folders.flatMap((f) => (Array.isArray(f.minds) ? f.minds : []))
      : [];
    const target = (mindId ? allMinds.find((m) => m.id === mindId) : allMinds[0]) ?? allMinds[0];
    if (!mindId) mindId = target?.id ?? "";
    if (!documentId) {
      documentId = target?.meeting?.transcript ?? target?.voiceMemo?.transcript ?? "";
    }
  }

  const explicitTarget =
    scenario.targetCitations !== undefined
      ? Number(scenario.targetCitations)
      : process.env.STRESS_TARGET_CITATIONS !== undefined
        ? Number(process.env.STRESS_TARGET_CITATIONS)
        : null;
  const targetCitations = explicitTarget ?? 12;
  const handles =
    documentId || prompt.includes("<preloaded-transcript-data>")
      ? await collectTranscriptHandles(
          callTool,
          documentId,
          Math.max(targetCitations * 2, 16),
          prompt,
        )
      : [];
  const seenQuotes = new Set();
  const uniqueHandles = [];
  for (const h of handles) {
    const key = String(h.quote ?? "")
      .replace(/\s+/g, " ")
      .replace(/[.!?。！？]+$/u, "")
      .trim()
      .toLowerCase();
    if (!key || seenQuotes.has(key)) continue;
    seenQuotes.add(key);
    uniqueHandles.push(h);
  }
  const substantive = uniqueHandles.filter((h) => isSubstantiveQuote(h.quote));
  const pool = substantive.length > 0 ? substantive : uniqueHandles;

  const userRequest =
    prompt.match(/the User's request:\s*([^\n]*)/)?.[1] ?? prompt.trim().split("\n").at(-1) ?? "";
  const isMemo = prompt.includes("This note is for a voice memo.");
  const zh =
    scenario.lang === "zh" ||
    scenario.lang === "zh-CN" ||
    /[\u4e00-\u9fff]/.test(userRequest) ||
    pool.some((h) => /[\u4e00-\u9fff]/.test(h.quote));

  const templateSections = extractTemplateSections(prompt);
  const ungrounded =
    Boolean(scenario.ungrounded) || process.env.STRESS_MEETING_FILL_UNGROUNDED === "1";

  const lines = [];
  let totalItems = 0;
  if (isMemo && handles.length > 0) {
    totalItems = explicitTarget !== null ? explicitTarget : handles.length;
    const firstQuote = handles[0].quote;
    const title = zh
      ? firstQuote.replace(/[。！？.!?]+$/u, "").slice(0, 24)
      : firstQuote
          .replace(/[.!?]+$/u, "")
          .split(/\s+/)
          .slice(0, 4)
          .join(" ");
    lines.push(`# ${title}`, "");
    for (let i = 0; i < totalItems; i++) {
      const item = handles[i % handles.length];
      lines.push(`${item.quote}${cite(item)}`, "");
    }
  } else if (templateSections && templateSections.length > 0) {
    const activeSections =
      pool.length > 0
        ? templateSections.slice(0, Math.min(templateSections.length, pool.length))
        : templateSections.slice(0, 1);
    if (pool.length > 0) {
      const buckets = activeSections.map(() => []);
      for (let i = 0; i < pool.length; i++) {
        buckets[i % activeSections.length].push(pool[i]);
      }
      for (let s = 0; s < activeSections.length; s++) {
        if (s > 0) lines.push("");
        lines.push(`## ${activeSections[s]}`, "");
        for (const item of buckets[s]) {
          const clean = item.quote.replace(/[.!?。！？]+$/u, "").trim();
          lines.push(`- ${clean}${cite(item)}${zh ? "。" : "."}`);
          totalItems += 1;
        }
      }
    } else {
      lines.push(`## ${activeSections[0]}`);
    }
  } else if (ungrounded) {
    lines.push(
      zh ? "## 会议摘要" : "## Meeting Summary",
      "",
      zh
        ? `本次会议记录整理自完整转写稿，共核验 ${Math.max(handles.length, 1)} 处原文引用，涵盖讨论要点、关键数据与后续待办事项。`
        : `Structured notes prepared from the saved meeting Transcript with ${Math.max(handles.length, 1)} verified inline citations covering key figures, decisions, and action items.`,
      "",
      zh ? "## 讨论要点与原文引用" : "## Key Discussion Points & Cited Evidence",
      "",
    );
    totalItems = handles.length > 0 ? targetCitations : 0;
    for (let i = 0; i < totalItems; i++) {
      const item = handles[i % handles.length];
      lines.push(
        zh
          ? `- 要点 ${i + 1}：会议记录确认了“${item.quote.slice(0, 90)}”这一关键内容，并纳入本次季度复盘与执行跟踪清单${cite(item)}。`
          : `- Point ${i + 1}: The call confirmed "${item.quote.slice(0, 90)}" as a tracked operational record for the quarterly review and follow-up schedule${cite(item)}.`,
      );
    }
    if (handles.length > 0) {
      const last = handles[handles.length - 1];
      lines.push(
        "",
        zh ? "## 决定与待办事项" : "## Decisions & Action Items",
        "",
        zh
          ? `- 跟进落实：按会议共识推进执行，并在截止时间前完成核验与同步${cite(last)}。`
          : `- Follow-up action: Execute the agreed steps and verify delivery before the deadline${cite(last)}.`,
      );
    }
  } else {
    lines.push(zh ? "## 会议笔记" : "## Meeting notes", "");
    totalItems =
      pool.length > 0
        ? explicitTarget !== null
          ? explicitTarget
          : Math.min(targetCitations, pool.length)
        : 0;
    for (let i = 0; i < totalItems; i++) {
      const item = pool[i % pool.length];
      const clean = item.quote.replace(/[.!?。！？]+$/u, "").trim();
      lines.push(`- ${clean}${cite(item)}${zh ? "。" : "."}`);
    }
  }

  if (scenario?.includeAiCodeBlock) {
    lines.push("", "```ts", "const aiSnippet = 1;", "```");
  }

  const read = await callTool("read_mind", { mindId, named: true });
  const markdown = String(read?.markdown ?? "");
  const hasExisting = /¶1\b/.test(markdown);
  const fault = scenario?.fault ?? process.env.EVAL_MEETING_TEMPLATES_FAULT ?? "";
  const allParas = [];
  const userParas = [];
  let tablePara = null;
  let picturePara = null;
  let codePara = null;
  if (hasExisting) {
    for (const rawLine of markdown.split(/\r?\n/)) {
      const match = /^¶([1-9]\d*)(?:[✓✗])?\s+(.*)$/u.exec(rawLine.trim());
      if (!match) continue;
      const para = `¶${match[1]}`;
      const rest = match[2];
      allParas.push(para);
      if (userMarker.test(rest)) {
        userParas.push(para);
        if (!tablePara && /\(table,\s*\d+\s*rows?\)/i.test(rest)) tablePara = para;
        if (!picturePara && /!\[[^\]]*\]\(/.test(rest)) picturePara = para;
        if (!codePara && /```/.test(rest)) codePara = para;
      }
    }
  }
  const aiParas = hasExisting ? earlierAiParagraphs(markdown) : [];
  const body = lines.join("\n");
  const buildChanges = (replaceParas) =>
    replaceParas.length > 0
      ? [
          { paragraph: replaceParas[0], text: body },
          ...replaceParas.slice(1).map((paragraph) => ({ paragraph, remove: true })),
        ]
      : [{ paragraph: hasExisting ? "¶end+" : "¶0+", text: body }];

  if (fault === "drop-then-correct" && userParas.length > 0) {
    const dropTargets = [picturePara, codePara].filter(Boolean);
    const firstChanges =
      dropTargets.length > 0
        ? [
            ...dropTargets.map((paragraph) => ({ paragraph, remove: true })),
            ...buildChanges(aiParas),
          ]
        : buildChanges([tablePara ?? userParas[0], ...aiParas]);
    const firstTry = await streamAndPropose({
      mindId,
      ...(read?.version ? { version: read.version } : {}),
      changes: firstChanges,
      chunkSize: 450,
      sleepMs: 2,
    });
    if (!firstTry) {
      await streamAndPropose({
        mindId,
        ...(read?.version ? { version: read.version } : {}),
        changes: buildChanges(aiParas),
        chunkSize: 450,
        sleepMs: 2,
      });
    }
  } else {
    let replaceParas = aiParas;
    if (fault === "append-only") replaceParas = [];
    else if (fault === "drop-user") replaceParas = allParas;
    else if (fault === "drop-table" && tablePara) replaceParas = [tablePara, ...aiParas];
    else if (fault === "drop-picture" && picturePara) replaceParas = [picturePara, ...aiParas];
    else if (fault === "drop-code" && codePara) replaceParas = [codePara, ...aiParas];
    await streamAndPropose({
      mindId,
      ...(read?.version ? { version: read.version } : {}),
      changes: buildChanges(replaceParas),
      chunkSize: 450,
      sleepMs: 2,
    });
  }

  if (scenario?.gateAfterPropose && markStage && waitGate && key) {
    markStage(key, "after-propose");
    await waitGate(key, 1);
  }

  finish(
    zh
      ? `已根据转写稿整理会议笔记（含 ${totalItems} 处引用）。`
      : `Wrote meeting notes from the Transcript with ${totalItems} citations.`,
  );
}
