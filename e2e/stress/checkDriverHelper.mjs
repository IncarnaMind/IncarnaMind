// Sealed Check handler (--restricted) for e2e/stress/noteOwnAiDriver.mjs (#4256).
// Drives IncarnaMind's real MCP server (check_mind_yourself, search, report_check) with
// deterministic judgment matching the repo's scripted check rules, plus optional scenario
// overrides via "<scenarioDir>/check.json" (wait, limit, signed-out, holdFile, batchDelayMs, truth, wrongTotals, figuresMeant).

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { judgeWorkbookCell } from "../../eval/ownAiLive/workbookDryRunJudge.mjs";
import { plainHeading } from "../fixtures/plainHeading.mjs";

const HANDLE_RE = /\[:\d+\.\d+[a-z]{2}\]/g;
const SAYS_A_VIEW = /\b(?:we|I) (?:think|believe|recommend)\b|我们认为|我认为|建议/i;
const ABOUT_THE_NOTE = /^This note\b|^这份笔记/;
const SAYS_MORE_THAN_ITS_LINE = /\bscaling constraint\b/;

/** Every figure of a line that others in its table work out, said to be meant as what it comes to. */
const figuresMeant = ({ sums = [], workings = [] }) => ({
  doesntAddUp: [...sums, ...workings.filter((each) => !each.agrees)].map(({ id }) => id),
  worksOut: workings.filter((each) => each.agrees).map(({ id }) => id),
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const readJsonOr = (path, fallback) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
};

const isChinese = (text) => {
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  return han > 0 && han >= (text.match(/\p{Script=Latin}+/gu)?.length ?? 0);
};

const checkWords = (text) => [...(text.toLowerCase().match(/[a-z]{4,}|\d+(?:[.,]\d+)?/g) ?? [])];

const numbersOf = (text) => text.match(/\d+(?:[.,]\d+)?/g) ?? [];

const hanBigrams = (text) => {
  const runs = text.match(/\p{Script=Han}+/gu) ?? [];
  const out = new Set();
  for (const run of runs) {
    for (let i = 0; i + 1 < run.length; i += 1) out.add(run.slice(i, i + 2));
  }
  return out;
};

const statesNothing = (text) => {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (/\p{L}{2}/u.test(trimmed) && /\p{N}/u.test(trimmed)) return false;
  const words = trimmed.match(/[\p{L}\p{N}]+/gu) ?? [];
  const han = trimmed.match(/\p{Script=Han}/gu)?.length ?? 0;
  if (han >= 6) return false;
  return words.length < 4 && !/[.!?。！？]$/.test(trimmed);
};

/** Splits passage texts into `{ handle, line, document, documentId, passageText }` pairs using the real `[:P.Sxx]` handles. */
function linesWithHandles(passages, preferredRefs) {
  const map = new Map();
  for (const passage of Array.isArray(passages) ? passages : []) {
    if (passage?.ref && typeof passage.text === "string") map.set(passage.ref, passage);
  }
  const ordered =
    Array.isArray(preferredRefs) && preferredRefs.length > 0
      ? preferredRefs.map((ref) => map.get(ref)).filter(Boolean)
      : [...map.values()];
  // Fall back to all passages in the batch if preferredRefs yielded none.
  const selected = ordered.length > 0 ? ordered : [...map.values()];
  const entries = [];
  for (const passage of selected) {
    const text = passage.text;
    const matches = [...text.matchAll(HANDLE_RE)];
    for (let i = 0; i < matches.length; i += 1) {
      const m = matches[i];
      const handle = m[0];
      const start = (m.index ?? 0) + handle.length;
      const end = i + 1 < matches.length ? (matches[i + 1].index ?? text.length) : text.length;
      const line = text.slice(start, end).replace(/\s+/g, " ").trim();
      if (line) {
        entries.push({
          handle,
          line,
          document: String(passage.document ?? ""),
          documentId: String(passage.documentId ?? ""),
          passageText: text,
        });
      }
    }
  }
  return entries;
}

const subjectWords = (text) => [...(text.toLowerCase().match(/[a-z]{4,}/g) ?? [])];
const yearsOf = (text) => {
  const out = new Set();
  for (const m of text.matchAll(/(?:FY)?((?:19|20)\d{2})/gi)) {
    if (m[1]) out.add(m[1]);
  }
  return out;
};
const isAmendmentText = (text) => /\bamendment\b|\bupdates\b|补充协议|更新/i.test(text);

function conflictingEntryFor(matchText, best, entries, sentNumbers, zh) {
  if (sentNumbers.length === 0 || !best.documentId) return null;
  const normNum = (s) => s.replace(/,/g, "");
  const sentSubject = new Set(subjectWords(matchText));
  const bestSubjectHits = subjectWords(best.line).filter((w) => sentSubject.has(w)).length;
  const sentHan = hanBigrams(matchText);
  const bestYears = yearsOf(best.line);
  const sentYears = yearsOf(matchText);
  if (isAmendmentText(`${best.document} ${best.passageText}`)) return null;

  for (const entry of entries) {
    if (!entry.documentId || entry.documentId === best.documentId) continue;
    if (isAmendmentText(`${entry.document} ${entry.passageText}`)) continue;
    const otherNums = numbersOf(entry.line).map(normNum);
    if (otherNums.length === 0) continue;
    const differs = sentNumbers.some((num) => !otherNums.includes(num));
    if (!differs) continue;
    const otherYears = yearsOf(entry.line);
    if (
      sentYears.size > 0 &&
      bestYears.size > 0 &&
      otherYears.size > 0 &&
      [...sentYears].some((y) => bestYears.has(y) && !otherYears.has(y))
    ) {
      continue;
    }
    if (zh) {
      const otherHan = hanBigrams(entry.line);
      let shared = 0;
      for (const bg of sentHan) {
        if (otherHan.has(bg)) shared += 1;
      }
      if (shared >= Math.max(4, Math.ceil(best.sharedHan * 0.45))) return entry;
    } else {
      const otherSubject = subjectWords(entry.line).filter((w) => sentSubject.has(w)).length;
      if (otherSubject >= Math.max(4, Math.ceil(bestSubjectHits * 0.45))) return entry;
    }
  }
  return null;
}

function replacedEntryFor(matchText, best, entries, sentNumbers, zh) {
  if (sentNumbers.length === 0 || !best.documentId) return null;
  if (!isAmendmentText(`${best.document} ${best.passageText}`)) return null;
  const normNum = (s) => s.replace(/,/g, "");
  const sentSubject = new Set(subjectWords(matchText));
  const bestSubjectHits = subjectWords(best.line).filter((w) => sentSubject.has(w)).length;
  const sentHan = hanBigrams(matchText);
  for (const entry of entries) {
    if (!entry.documentId || entry.documentId === best.documentId) continue;
    if (isAmendmentText(`${entry.document} ${entry.passageText}`)) continue;
    const otherNums = numbersOf(entry.line).map(normNum);
    if (otherNums.length === 0 || !sentNumbers.some((num) => !otherNums.includes(num))) continue;
    if (zh) {
      const otherHan = hanBigrams(entry.line);
      let shared = 0;
      for (const bg of sentHan) {
        if (otherHan.has(bg)) shared += 1;
      }
      if (shared >= Math.max(4, Math.ceil(best.sharedHan * 0.45))) return entry;
    } else {
      const otherSubject = subjectWords(entry.line).filter((w) => sentSubject.has(w)).length;
      if (otherSubject >= Math.max(4, Math.ceil(bestSubjectHits * 0.45))) return entry;
    }
  }
  return null;
}

const detectConflicts = () => process.env.INCARNAMIND_DRY_RUN_DETECT_CONFLICTS === "1";

function bestMatchFor(sentenceText, entries) {
  const words = checkWords(sentenceText);
  const sentNums = numbersOf(sentenceText);
  const sentHan = hanBigrams(sentenceText);
  const preferExactNumbers = detectConflicts();
  let best = null;

  for (const entry of entries) {
    const lineWords = checkWords(entry.line);
    const sharedWords = lineWords.filter((word) => words.includes(word)).length;
    const lineHan = hanBigrams(entry.line);
    let sharedHan = 0;
    for (const bg of sentHan) {
      if (lineHan.has(bg)) sharedHan += 1;
    }
    const score = Math.max(sharedWords, sharedHan);
    const entryNums = numbersOf(entry.line);
    const numTie = preferExactNumbers
      ? sentNums.length > 0 && sentNums.every((num) => entryNums.includes(num))
        ? 2
        : sentNums.some((num) => entryNums.includes(num))
          ? 1
          : 0
      : sentNums.some((num) => entryNums.includes(num))
        ? 1
        : 0;
    const rank = preferExactNumbers ? score + numTie * 2 : score;
    if (score > 0 && (!best || rank > best.rank || (rank === best.rank && numTie > best.numTie))) {
      best = { ...entry, score, rank, sharedWords, sharedHan, numTie };
    }
  }
  return best;
}

/** The rule for a sentence: its own words first, for a cell whose word is also in another's sentence. */
const ruleFor = (truth, text) =>
  truth.find((r) => r.match === text) ??
  truth.find((r) => text.includes(r.match) || r.match.includes(text));

function judgeWithEntries(
  sentence,
  entries,
  rule,
  forceJudge = false,
  frameText = "",
  includeReplacedInCites = false,
) {
  const text = String(sentence.text ?? "");
  const matchText = frameText ? `${frameText} ${text}` : text;
  const zh = isChinese(matchText);
  const existingCites = Array.isArray(sentence.cited) ? sentence.cited.filter(Boolean) : [];

  if (rule) {
    const verdict = rule.verdict;
    let cite = existingCites[0] ?? null;
    if (!cite && rule.sourceQuote) {
      const hit =
        entries.find((e) => e.line.includes(rule.sourceQuote)) ??
        entries.find((e) => rule.sourceQuote.includes(e.line));
      cite = hit?.handle ?? null;
    }
    if (!cite && (verdict === "supported" || verdict === "contradicted")) {
      cite = bestMatchFor(text, entries)?.handle ?? entries[0]?.handle ?? null;
    }
    let working;
    const workingCites = [];
    if (rule.working && Array.isArray(rule.working.inputs)) {
      const inputs = [];
      for (const input of rule.working.inputs) {
        const hit = input.sourceQuote
          ? entries.find(
              (e) => e.line.includes(input.sourceQuote) || input.sourceQuote.includes(e.line),
            )
          : null;
        const handle = hit?.handle ?? cite;
        if (handle) {
          inputs.push({ name: input.name, value: input.value, cite: handle });
          if (!workingCites.includes(handle)) workingCites.push(handle);
        }
      }
      if (inputs.length === rule.working.inputs.length) {
        working = {
          inputs,
          expression: rule.working.expression,
          figure: rule.working.figure,
        };
      }
    }
    const cites = workingCites.length > 0 ? workingCites : cite ? [cite] : [];
    const out = {
      n: sentence.n,
      verdict,
      ...(cites.length > 0 ? { cites } : {}),
      ...(verdict === "contradicted" && cite ? { otherwise: [cite] } : {}),
      ...(working ? { working } : {}),
      ...(rule.explanation ? { explanation: rule.explanation } : {}),
      ...(rule.change ? { change: rule.change } : {}),
    };
    return out;
  }

  if (
    !forceJudge &&
    !sentence.cell &&
    (/[?？]$|thank|谢/i.test(text) ||
      ABOUT_THE_NOTE.test(text) ||
      statesNothing(text) ||
      plainHeading(text))
  ) {
    return { n: sentence.n, verdict: "nothing to check" };
  }

  if (/\bno reason\b/i.test(text) || SAYS_MORE_THAN_ITS_LINE.test(text)) {
    return {
      n: sentence.n,
      verdict: "not found",
      explanation: zh ? "文档没有支撑这一说法。" : "No Document backs this claim.",
    };
  }

  const best = bestMatchFor(matchText, entries);
  const enough =
    best !== null &&
    (best.sharedWords >= 3 ||
      (Boolean(sentence.cell) && best.sharedWords >= 2) ||
      (zh && best.sharedHan >= 2) ||
      best.score >= 3);
  if (!enough) {
    if (!forceJudge && SAYS_A_VIEW.test(text)) {
      return {
        n: sentence.n,
        verdict: "own view",
      };
    }
    return {
      n: sentence.n,
      verdict: "not found",
      explanation: zh ? "文档没有提到这一点。" : "No Document states this.",
    };
  }

  const cite = best.handle || existingCites[0];
  const normNum = (s) => s.replace(/,/g, "");
  const lineNumbers = numbersOf(best.line).map(normNum);
  const sentNumbers = numbersOf(text).map(normNum);
  const from = sentNumbers.find((num) => !lineNumbers.includes(num));
  const to = lineNumbers[0];
  if (from && to) {
    return {
      n: sentence.n,
      verdict: "contradicted",
      cites: [cite],
      otherwise: [cite],
      explanation: zh ? `文档写的是：${best.line}` : `The Document says: ${best.line}`,
      change: { replace: from, with: to },
    };
  }
  const replaced = detectConflicts()
    ? replacedEntryFor(matchText, best, entries, sentNumbers, zh)
    : null;
  if (replaced) {
    return {
      n: sentence.n,
      verdict: "supported",
      cites: includeReplacedInCites ? [cite, replaced.handle] : [cite],
      replaced: [replaced.handle],
      explanation: zh
        ? `${best.document}替代了${replaced.document}中的旧条款。`
        : `${best.document} replaces the earlier terms in ${replaced.document}.`,
    };
  }
  const conflict = detectConflicts()
    ? conflictingEntryFor(matchText, best, entries, sentNumbers, zh)
    : null;
  if (conflict) {
    const override = process.env.INCARNAMIND_DRY_RUN_CONFLICT_OVERRIDE ?? "";
    if (override === "supported-plain") {
      return {
        n: sentence.n,
        verdict: "supported",
        cites: [cite],
        explanation: zh ? "文档是这样写的。" : "The Document says so.",
      };
    }
    const explanation = zh
      ? `${best.document}与${conflict.document}说法不同：${best.document}称“${best.line}”，而${conflict.document}称“${conflict.line}”。`
      : `${best.document} and ${conflict.document} disagree: ${best.document} states "${best.line}", while ${conflict.document} states "${conflict.line}".`;
    if (override === "supported-with-otherwise") {
      return {
        n: sentence.n,
        verdict: "supported",
        cites: [cite, conflict.handle],
        otherwise: [conflict.handle],
        explanation,
      };
    }
    return {
      n: sentence.n,
      verdict: "contradicted",
      cites: [cite, conflict.handle],
      otherwise: [conflict.handle],
      explanation,
    };
  }
  const extraCites = [];
  if (detectConflicts()) {
    const entryNumbers = new Set(entries.flatMap((e) => numbersOf(e.line).map(normNum)));
    const rawMissingNumber = numbersOf(text).find((raw) => !entryNumbers.has(normNum(raw)));
    if (rawMissingNumber) {
      return {
        n: sentence.n,
        verdict: "not found",
        explanation: zh ? "给定段落未包含全部数值。" : "Given Passages omit a stated figure.",
        missingQuery: rawMissingNumber,
      };
    }
    const clauses = text
      .split(/\s+and\s+|，并/i)
      .map((part) => part.trim())
      .filter(Boolean);
    if (clauses.length >= 2) {
      for (const clause of clauses) {
        const clauseMatch = bestMatchFor(clause, entries);
        const clauseWords = checkWords(clause);
        const clauseHan = hanBigrams(clause);
        const supportedClause =
          clauseMatch !== null &&
          (zh
            ? clauseHan.size < 2 || clauseMatch.sharedHan >= 2
            : clauseWords.length < 2 || clauseMatch.sharedWords >= 2);
        if (!supportedClause) {
          return {
            n: sentence.n,
            verdict: "not found",
            explanation: zh
              ? "给定段落未覆盖句子全部内容。"
              : "Given Passages omit part of the claim.",
            missingQuery: clause,
          };
        }
        if (
          clauseMatch.handle &&
          clauseMatch.handle !== cite &&
          !extraCites.includes(clauseMatch.handle)
        ) {
          extraCites.push(clauseMatch.handle);
        }
      }
    }
  }
  return {
    n: sentence.n,
    verdict: "supported",
    cites: [cite, ...extraCites],
    explanation: zh ? "文档是这样写的。" : "The Document says so.",
  };
}

/** Ends a run whose AI service can't be reached as Claude Code 2.1.348 does, once `retrying` is over. */
async function endUnreached({ status, says }, say, retrying) {
  for (let attempt = 1; attempt === 1 || retrying(); attempt += 1) {
    say({
      type: "system",
      subtype: "api_retry",
      attempt,
      max_retries: 10,
      retry_delay_ms: 200,
      error_status: status,
      error: status === null ? "unknown" : "server_error",
    });
    await sleep(200);
  }
  say({
    type: "assistant",
    error: status === null ? "server_error" : "unknown",
    message: { content: [{ type: "text", text: says }] },
  });
  say({
    type: "result",
    subtype: "success",
    is_error: true,
    terminal_reason: "api_error",
    api_error_status: status,
    result: says,
  });
}

/** Ends a run its model's safety rules refused, as Claude Code 2.1.348 does. */
function endRefused(say) {
  const says =
    "API Error: Haiku 5.5 can't help with this. Start a new session to continue.\n\nLearn more: https://www.anthropic.com/legal/aup\n\nMessage ID: msg_1";
  say({ type: "system", subtype: "model_refusal_no_fallback" });
  say({
    type: "assistant",
    error: "invalid_request",
    is_api_error_message: true,
    message: {
      model: "<synthetic>",
      stop_reason: "refusal",
      content: [{ type: "text", text: says }],
    },
  });
  say({
    type: "result",
    subtype: "success",
    is_error: true,
    terminal_reason: "api_error",
    api_error_status: null,
    stop_reason: "refusal",
    safety_stops: 2,
    result: says,
  });
}

const readsRows = () => process.env.INCARNAMIND_DRY_RUN_READS_ROWS === "1";

/** What a table's cell is about: its table's heading, its row and its column. */
const rowText = ({ frame, row, column }, frames) =>
  row || column
    ? [frames?.find(({ id }) => id === frame)?.heading, row, column].filter(Boolean).join(" ")
    : "";

/** Handles sealed `--restricted` Check turns (Note, File, Canvas, Reply) via real MCP tools. */
export async function runSealedCheck({ prompt, scenario, scenarioDir, callTool, say, finish }) {
  const mindId =
    prompt.match(/mindId:\s*([^\s)]+)/i)?.[1] ??
    prompt.match(/mindId["':\s]+([^\s"`.,;)]+)/i)?.[1] ??
    "";
  const readCfg = () => {
    if (!scenarioDir) return scenario ?? {};
    const own = join(scenarioDir, `check.${mindId.replace(/[^\w-]/g, "_")}.json`);
    return readJsonOr(own, null) ?? readJsonOr(join(scenarioDir, "check.json"), scenario ?? {});
  };

  const cfg0 = readCfg();
  // As Claude Code 2.1.348 told plans an organization switched off (#4995).
  if (cfg0.mode === "org-plan-off") {
    const text =
      "Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access";
    say({
      type: "assistant",
      error: "oauth_org_not_allowed",
      message: { content: [{ type: "text", text }] },
    });
    finish(text, true);
    return;
  }
  if (cfg0.mode === "signed-out") {
    say({
      type: "assistant",
      error: "authentication_failed",
      message: { content: [{ type: "text", text: "Not logged in · Please run /login" }] },
    });
    finish("Not logged in · Please run /login", true);
    return;
  }
  if (cfg0.mode === "limit") {
    say({ type: "system", subtype: "api_retry", error: "rate_limit", attempt: 1 });
    finish("You've hit your limit · resets 2am", true);
    return;
  }
  if (cfg0.mode === "error") {
    finish("API Error: 503 Service temporarily overloaded", true);
    return;
  }
  if (cfg0.mode === "wait") {
    while (readCfg().mode === "wait") await sleep(80);
  }

  if (!mindId) {
    finish("No Note found to check.");
    return;
  }

  let batch = await callTool("check_mind_yourself", { mindId });
  if (readCfg().mode === "stray-tool") {
    say({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: "stray-1", name: "Bash", input: { command: "ls" } }],
      },
    });
    return;
  }
  let nextSheet = batch?.sheetsNext;
  while (typeof nextSheet === "number") {
    const page = await callTool("check_mind_yourself", { mindId, sheetsFrom: nextSheet });
    nextSheet = page?.sheetsNext;
  }

  const drawIfWaiting = async (current) => {
    let cur = current;
    for (let hops = 0; hops < 4; hops += 1) {
      if (!cur?.task || (Array.isArray(cur.sentences) && cur.sentences.length > 0) || !cur.waits) {
        break;
      }
      cur = await callTool("check_mind_yourself", { mindId, task: cur.task });
    }
    return cur;
  };

  const readTextOr = (path, fallback) => {
    try {
      return readFileSync(path, "utf8").trim() || fallback;
    } catch {
      return fallback;
    }
  };

  batch = await drawIfWaiting(batch);
  let totalMarked = 0;
  let steppedCount = 0;
  const workbookRowCache = new Map();
  const isWorkbookDryRun = process.env.INCARNAMIND_DRY_RUN_WORKBOOK_CHECK === "1";

  for (let round = 0; round < 200; round += 1) {
    const sentences = Array.isArray(batch?.sentences) ? batch.sentences : [];
    const task = typeof batch?.task === "string" ? batch.task : "";
    if (sentences.length === 0 || !task) break;

    const cfg = readCfg();
    if (cfg.logFile) {
      appendFileSync(
        cfg.logFile,
        `${JSON.stringify({ mindId, round, count: sentences.length, texts: sentences.map((s) => s.text) })}\n`,
      );
    }
    if (cfg.readyFile) {
      writeFileSync(cfg.readyFile, `${round + 1}\n`);
    }
    if (cfg.mode === "wait") {
      while (readCfg().mode === "wait") await sleep(80);
    }
    if (cfg.holdFile && round >= (cfg.holdAfter ?? 0)) {
      while (existsSync(cfg.holdFile)) await sleep(60);
    }
    if (typeof cfg.limitAfter === "number" && round >= cfg.limitAfter) {
      say({
        type: "rate_limit_event",
        rate_limit_info: {
          status: "rejected",
          rate_limit_type: "five_hour",
          ...(cfg.resetsAt && { resetsAt: Date.parse(cfg.resetsAt) / 1000 }),
        },
      });
      say({ type: "system", subtype: "api_retry", error: "rate_limit", attempt: 1 });
      finish("You've hit your limit · resets 2am", true);
      return;
    }
    if (cfg.failAfter && round >= cfg.failAfter.parts) {
      say({
        type: "assistant",
        error: "unknown",
        message: { content: [{ type: "text", text: cfg.failAfter.says }] },
      });
      finish(cfg.failAfter.says, true);
      return;
    }
    if (cfg.refuses && sentences.some(({ text }) => text.includes(cfg.refuses))) {
      endRefused(say);
      return;
    }
    if (cfg.unreachableAfter && round >= cfg.unreachableAfter.parts) {
      await endUnreached(cfg.unreachableAfter, say, () => readCfg().unreachableAfter?.retrying);
      return;
    }
    if (typeof cfg.batchDelayMs === "number" && cfg.batchDelayMs > 0) {
      await sleep(cfg.batchDelayMs);
    }

    const forceJudge = typeof batch?.how === "string" && batch.how.includes("pressed Check anyway");
    const truth = Array.isArray(cfg.truth) ? cfg.truth : [];
    const framesById = new Map(
      (Array.isArray(batch?.frames) ? batch.frames : []).map((f) => [f.id, f.text ?? ""]),
    );
    const results = [];
    for (const sentence of sentences) {
      if (isWorkbookDryRun) {
        results.push(
          await judgeWorkbookCell(sentence, batch.passages, workbookRowCache, (code) =>
            callTool("search", { query: code, cited: true }),
          ),
        );
        continue;
      }
      const text = String(sentence.text ?? "");
      const frameText = readsRows()
        ? rowText(sentence, batch.frames)
        : typeof sentence.frame === "number"
          ? String(framesById.get(sentence.frame) ?? "")
          : "";
      const rule = ruleFor(truth, text);
      const includeReplacedInCites = sentences.length > 1;
      let entries = linesWithHandles(batch.passages, sentence.passages);
      if (rule) {
        const neededQuotes = [
          ...(rule.sourceQuote ? [rule.sourceQuote] : []),
          ...(Array.isArray(rule.working?.inputs)
            ? rule.working.inputs.map((input) => input.sourceQuote).filter(Boolean)
            : []),
        ];
        for (const quote of neededQuotes) {
          if (entries.some((e) => e.line.includes(quote))) continue;
          const searched = await callTool("search", {
            query: String(quote).slice(0, 120),
            cited: true,
          });
          const found = (searched?.passages ?? []).map((each) => ({
            ...each,
            ref: each.passageId,
          }));
          entries = [...entries, ...linesWithHandles(found, [])];
        }
      }
      const result = judgeWithEntries(
        frameText && readsRows() ? { ...sentence, cell: text } : sentence,
        entries,
        rule,
        forceJudge,
        frameText,
        includeReplacedInCites,
      );

      // Searches before saying "not found", as a model does, and keeps that answer: judging the
      // results by shared words would find a source for claims the specs need unfound.
      if (
        !rule &&
        result.verdict === "not found" &&
        !/\bno reason\b/i.test(text) &&
        !SAYS_MORE_THAN_ITS_LINE.test(text)
      ) {
        const query = result.missingQuery
          ? String(result.missingQuery).slice(0, 120)
          : frameText
            ? `${frameText} ${text}`.slice(0, 120)
            : text.slice(0, 120);
        await callTool("search", { query, cited: true });
        // In each language of the Documents, as the rules say when there are more than one (#5036).
        if (String(batch?.how).includes("The Documents are in"))
          for (const words of ["quarter results", "季度 业绩"])
            await callTool("search", { query: words });
      }
      const { missingQuery: _missingQuery, ...reportResult } = result;
      const gaps = (sentence.sums ?? []).filter((gap) => cfg.wrongTotals?.includes(gap.total));
      results.push({
        ...reportResult,
        ...(gaps.length > 0 && { doesntAddUp: gaps.map((gap) => gap.id) }),
        ...(cfg.figuresMeant && figuresMeant(sentence)),
      });
    }

    // "all" names every Block it is asked about; "entries" only those that read as a cited work,
    // as a careful model does (#4382).
    const asked = Array.isArray(batch?.references) ? batch.references : null;
    const cited = (each) => /^\[\d+\]|\(\d{4}\)\.|\[[JM]\]/.test(each.text);
    const named =
      asked && cfg.references === "all"
        ? { references: asked.map((each) => each.b) }
        : asked && cfg.references === "entries"
          ? { references: asked.filter(cited).map((each) => each.b) }
          : {};
    let reported;
    let nextBatch = null;
    const stepFile = readCfg().stepFile;
    if (stepFile) {
      let idx = 0;
      while (idx < results.length) {
        const raw = readTextOr(stepFile, "0");
        if (raw === "all") {
          reported = await callTool("report_check", {
            mindId,
            task,
            results: results.slice(idx),
            ...(idx === 0 && named),
          });
          if (reported?.task) nextBatch = reported;
          totalMarked += Number(reported?.marked ?? results.length - idx);
          idx = results.length;
          break;
        }
        const allowed = Number(raw);
        if (Number.isFinite(allowed) && allowed > steppedCount) {
          reported = await callTool("report_check", {
            mindId,
            task,
            results: [results[idx]],
            ...(idx === 0 && named),
          });
          if (reported?.task) nextBatch = reported;
          totalMarked += Number(reported?.marked ?? 1);
          steppedCount += 1;
          idx += 1;
          continue;
        }
        await sleep(50);
      }
      if (nextBatch) reported = nextBatch;
    } else {
      reported = await callTool("report_check", { mindId, task, results, ...named });
      totalMarked += Number(reported?.marked ?? results.length);
      if (
        typeof reported?.next === "string" &&
        reported.next.includes("pressed Check anyway") &&
        Array.isArray(reported?.unconfirmed) &&
        reported.unconfirmed.length > 0
      ) {
        const retries = [];
        for (const n of reported.unconfirmed) {
          const sent = sentences.find((s) => s.n === n);
          const text = String(sent?.text ?? "");
          const rule = ruleFor(truth, text);
          const verdict = rule?.retryVerdict ?? "not found";
          retries.push({
            n,
            verdict,
            ...(rule?.retryExplanation ? { explanation: rule.retryExplanation } : {}),
          });
        }
        if (retries.length > 0) {
          reported = await callTool("report_check", {
            mindId,
            task: typeof reported.task === "string" ? reported.task : task,
            results: retries,
          });
          totalMarked += Number(reported?.marked ?? retries.length);
        }
      }
    }
    if (!reported?.task) break;
    batch = await drawIfWaiting(reported);
  }

  finish(`Checked ${totalMarked} sentence(s).`);
}
