import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { SpokenLine } from "../hostTypes";

/** The four hand-written calls (#3602): who talks, line by line, in `calls/<id>.txt`. */
export const CALLS = {
  "en-weekly": { lang: "en", title: "Weekly project meeting, five people on a call" },
  "en-customer": { lang: "en", title: "Customer call, two people on the other side" },
  "zh-weekly": { lang: "zh-CN", title: "Weekly project meeting, five people in one room" },
  "zh-customer": { lang: "zh-CN", title: "Customer call, one person on the other side" },
} as const;
export type CallId = keyof typeof CALLS;
export const CALL_IDS = Object.keys(CALLS) as CallId[];

export interface CallLine extends SpokenLine {
  /** Who says it, as the call's file names them. */
  who: string;
  /** What the truth file knows this line by. */
  mark: string | null;
}

export interface Call {
  id: CallId;
  lang: "en" | "zh-CN";
  title: string;
  /** Recorded in one room by one microphone: nobody is known to be the User. */
  room: boolean;
  lines: CallLine[];
  minutes: number;
}

const ME = new Set(["Me", "我"]);
const LINE = /^([^:：]{1,12})[:：]\s*(.+?)(?:\s*\{(\w+)\})?$/u;
const MS_A_WORD = 400;
const MS_A_CHARACTER = 295;
const BETWEEN_LINES_MS = 900;

function speechMs(text: string): number {
  const characters = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const words = text.replace(/\p{Script=Han}/gu, " ").match(/[\p{L}\p{N}'’]+/gu)?.length ?? 0;
  return Math.max(1200, Math.ceil((characters * MS_A_CHARACTER + words * MS_A_WORD) / 100) * 100);
}

export function readCall(id: CallId): Call {
  const path = fileURLToPath(new URL(`./calls/${id}.txt`, import.meta.url));
  const voices = new Map<string, number>();
  const lines: CallLine[] = [];
  let at = 1000;
  for (const [index, raw] of readFileSync(path, "utf8").split("\n").entries()) {
    const row = raw.trim();
    if (row === "" || row.startsWith("#")) continue;
    if (row.startsWith("~")) {
      at += Number(row.slice(1)) * 1000;
      continue;
    }
    const [, who, text, mark] = LINE.exec(row) ?? [];
    if (!who || !text) throw new Error(`${path}:${index + 1} is not "Name: words".`);
    if (!ME.has(who) && !voices.has(who)) voices.set(who, voices.size);
    const endMs = at + speechMs(text);
    lines.push({
      who,
      text,
      mark: mark ?? null,
      voice: voices.get(who) ?? "me",
      startMs: at,
      endMs,
    });
    at = endMs + BETWEEN_LINES_MS;
  }
  return {
    id,
    ...CALLS[id],
    room: lines.every((line) => line.voice !== "me"),
    lines,
    minutes: Math.round(at / 6000) / 10,
  };
}

/** The label the Transcript gives each person: "Speaker 2" by the order heard, "Them" alone. */
export function labelsOf(call: Call): Map<string, string> {
  const others = [...new Set(call.lines.filter((l) => l.voice !== "me").map((l) => l.who))];
  return new Map(
    others.map((who, n) => [who, !call.room && others.length === 1 ? "Them" : `Speaker ${n + 1}`]),
  );
}
