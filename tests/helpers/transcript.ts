/**
 * A check's steps as a transcript to keep byte for byte (#3948): each Tool's answer as the agent
 * reads it, and the Note's marks and check record after a step, with what differs from one run
 * to the next named by the order it first appears in.
 */

import { createHash } from "node:crypto";
import { MIND_SETTINGS_FIELD } from "../../src/core";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import { readMindCheck } from "../../src/shared/mindCheck";
import type { MindClient } from "./mindClient";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;

/**
 * The transcript as JSON, with ids, the tasks named after them, the Passages and Citations given
 * and the times named by the order they first appear in, and a long text kept as its hash.
 */
export function stable(steps: unknown[]): string {
  const named = new Map<string, string>();
  const name = (kind: string, value: string) => {
    const key = `${kind}\u0000${value}`;
    const known = named.get(key);
    if (known) return known;
    const made = `<${kind}${[...named.keys()].filter((each) => each.startsWith(`${kind}\u0000`)).length + 1}>`;
    named.set(key, made);
    return made;
  };
  const tasks: string[] = [];
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) for (const each of value) collect(each);
    else if (typeof value === "object" && value !== null)
      for (const [key, each] of Object.entries(value)) {
        if (key === "task" && typeof each === "string" && !tasks.includes(each)) tasks.push(each);
        collect(each);
      }
  };
  collect(steps);
  const text = (value: string): string => {
    let out = value;
    for (const task of tasks) out = out.split(task).join(name("task", task));
    return out
      .replace(/\[:\d+\.\d+[a-z]{2}\]|\[cite:[^\]\s]+\]/g, (cite) => name("cite", cite))
      .replace(UUID, (id) => name("id", id))
      .replace(TIME, "<time>");
  };
  const kept = (value: string) =>
    value.length <= 400
      ? value
      : `#${createHash("sha256").update(value).digest("hex").slice(0, 16)} (${value.length})`;
  const walk = (value: unknown, key?: string): unknown => {
    if (typeof value === "string") {
      if (key === "passageId" || key === "ref" || key === "cite") return name(key, value);
      return kept(text(value));
    }
    if (Array.isArray(value)) {
      return key === "reachableDocuments" ? value : value.map((each) => walk(each));
    }
    if (typeof value === "object" && value !== null)
      return Object.fromEntries(Object.entries(value).map(([k, each]) => [k, walk(each, k)]));
    return value;
  };
  const fillReachable = (value: unknown, key?: string): unknown => {
    if (Array.isArray(value)) {
      if (key === "reachableDocuments") {
        return value
          .map((each) => (typeof each === "string" ? kept(text(each)) : fillReachable(each)))
          .sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));
      }
      return value.map((each) => fillReachable(each));
    }
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(
        Object.entries(value).map(([k, each]) => [k, fillReachable(each, k)]),
      );
    }
    return value;
  };
  return `${JSON.stringify(fillReachable(walk(steps)), null, 2)}\n`;
}

/** A Tool's answer as the agent reads it: what it was given, or the refusal's words. */
export function shapeOf(result: unknown): { refused: boolean; given: unknown } {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  return {
    refused: isError === true,
    given: isError === true ? (content?.[0]?.text ?? "") : (structuredContent ?? null),
  };
}

/** What the User's Note shows now: each mark and the Note's check record. */
export async function noteNow(client: MindClient) {
  await client.settled();
  const marks = markedSentences(client.blocks).map(({ element, from, to, check }) => {
    const { id: _id, request: _request, ...kept } = check;
    return { block: element.getAttribute("id"), from, to, check: kept };
  });
  return { marks, record: readMindCheck(client.doc.getMap<unknown>(MIND_SETTINGS_FIELD)) };
}
