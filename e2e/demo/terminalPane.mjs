/**
 * Renders the Claude Code terminal pane for the side-by-side stretch of the README film.
 * Every line shown comes strictly from the take's own `turn-1.stream.jsonl` and `turn-1.times.json`
 * (plus the prompt in `take.json`): never invents a line that was not in the run's stream.
 */
import { createCanvas } from "@napi-rs/canvas";

export const TERMINAL_WIDTH = 960;
export const TERMINAL_HEIGHT = 1080;

const COLORS = {
  bg: "#141518",
  rule: "#262930",
  header: "#e5e7eb",
  muted: "#8b929e",
  prompt: "#eceff4",
  promptSign: "#8b929e",
  cursor: "#d8dee9",
  toolDot: "#5ec29f",
  toolText: "#c7cfd9",
  replyText: "#d8dee9",
};

const HEADER_FONT =
  '500 22px "SF Pro Text", "Hiragino Sans GB", "Noto Sans CJK SC", "Helvetica Neue", Arial, sans-serif';
const BODY_FONT =
  '400 23px Menlo, "Hiragino Sans GB", "Noto Sans Mono CJK SC", "Noto Sans CJK SC", "Arial Unicode MS", monospace';

/**
 * Parses `turn-1.stream.jsonl` and `turn-1.times.json` into ordered stream events.
 * Only lines present in the stream JSONL become visible events.
 */
export function parseStreamEvents(streamJsonl, times = []) {
  const events = [];
  const rawLines = String(streamJsonl ?? "").split(/\r?\n/);
  let index = 0;
  for (const raw of rawLines) {
    const line = raw.trim();
    if (!line) continue;
    const at = typeof times[index] === "number" && Number.isFinite(times[index]) ? times[index] : 0;
    index += 1;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (parsed?.type !== "assistant") continue;
    const parts = Array.isArray(parsed?.message?.content) ? parsed.message.content : [];
    for (const part of parts) {
      if (part?.type === "tool_use" && typeof part.name === "string" && part.name.trim()) {
        const name = part.name.replace(/^mcp__incarnamind__/, "").trim();
        if (name) events.push({ at, kind: "tool", text: name });
      } else if (part?.type === "text" && typeof part.text === "string" && part.text.trim()) {
        events.push({ at, kind: "text", text: part.text.trim() });
      }
    }
  }
  return events;
}

/**
 * Computes what the terminal pane shows at `elapsedSeconds` into the turn.
 * `promptDuration` controls how long the prompt takes to type before settling.
 */
export function terminalStateAt(prompt, events, elapsedSeconds, options = {}) {
  const cleanPrompt = String(prompt ?? "").trim();
  const clamped = Math.max(0, Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0);
  const promptDuration =
    options.promptDuration ?? Math.min(2.2, Math.max(0.8, cleanPrompt.length * 0.015));
  const chars = [...cleanPrompt];
  const progress = promptDuration > 0 ? Math.min(1, clamped / promptDuration) : 1;
  const shownCount = Math.min(chars.length, Math.floor(chars.length * progress));
  const typing = progress < 1;
  const promptShown = typing ? chars.slice(0, shownCount).join("") : cleanPrompt;
  const shownSeconds = Math.floor(clamped);
  const elapsedLabel = shownSeconds >= 1 ? `${shownSeconds} s` : "";
  const visible = [];
  for (const event of events) {
    if (event.at <= clamped) {
      visible.push({ kind: event.kind, text: event.text });
    }
  }
  return { promptShown, typing, elapsedLabel, lines: visible };
}

function wrapText(ctx, text, maxWidth) {
  const result = [];
  for (const paragraph of String(text).split(/\r?\n/)) {
    if (!paragraph) {
      result.push("");
      continue;
    }
    let current = "";
    const tokens = paragraph.match(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{P}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{P}]+|\s+/gu,
    ) ?? [paragraph];
    for (const token of tokens) {
      const candidate = current + token;
      if (current && ctx.measureText(candidate).width > maxWidth) {
        result.push(current.trimEnd());
        current = token.trimStart();
      } else {
        current = candidate;
      }
    }
    if (current) result.push(current.trimEnd());
  }
  return result;
}

/** Draws a 960 × 1080 terminal pane frame onto a Canvas and returns it. */
export function renderTerminalCanvas(
  state,
  { width = TERMINAL_WIDTH, height = TERMINAL_HEIGHT } = {},
) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);

  // Header bar matching the settled film style.
  const padX = 44;
  const headerH = 68;
  ctx.font = HEADER_FONT;
  ctx.textBaseline = "middle";
  ctx.fillStyle = COLORS.header;
  ctx.fillText("Claude Code", padX, headerH / 2);

  if (state.elapsedLabel) {
    ctx.fillStyle = COLORS.muted;
    const metric = ctx.measureText(state.elapsedLabel);
    ctx.fillText(state.elapsedLabel, width - padX - metric.width, headerH / 2);
  }

  ctx.fillStyle = COLORS.rule;
  ctx.fillRect(0, headerH, width, 1);

  // Prompt block.
  ctx.font = BODY_FONT;
  ctx.textBaseline = "top";
  const lineH = 38;
  const contentX = padX + 28;
  const maxWidth = width - contentX - padX;
  let y = headerH + 44;

  ctx.fillStyle = COLORS.promptSign;
  ctx.fillText(">", padX, y);

  ctx.fillStyle = COLORS.prompt;
  const promptLines = wrapText(ctx, state.promptShown, maxWidth);
  const safePromptLines = promptLines.length > 0 ? promptLines : [""];
  for (let i = 0; i < safePromptLines.length; i++) {
    const line = safePromptLines[i];
    ctx.fillText(line, contentX, y);
    if (state.typing && i === safePromptLines.length - 1) {
      const cursorX = contentX + ctx.measureText(line).width + 3;
      ctx.fillStyle = COLORS.cursor;
      ctx.fillRect(cursorX, y + 2, 13, 25);
      ctx.fillStyle = COLORS.prompt;
    }
    y += lineH;
  }

  // Streamed tool calls and reply text.
  y += 28;
  for (const item of state.lines) {
    if (y > height - 56) break;
    if (item.kind === "tool") {
      ctx.fillStyle = COLORS.toolDot;
      ctx.beginPath();
      ctx.arc(padX + 6, y + 13, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = COLORS.toolText;
      ctx.fillText(`incarnamind · ${item.text}`, contentX, y);
      y += lineH + 4;
    } else {
      y += 10;
      ctx.fillStyle = COLORS.replyText;
      const wrapped = wrapText(ctx, item.text, width - padX * 2);
      for (const line of wrapped) {
        if (y > height - 48) break;
        ctx.fillText(line, padX, y);
        y += lineH;
      }
      y += 10;
    }
  }

  return canvas;
}

/** Renders a terminal pane state directly to a PNG buffer (used by tests and spot-checks). */
export function renderTerminalPng(state, options) {
  return renderTerminalCanvas(state, options).toBuffer("image/png");
}
