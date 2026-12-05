// Adapted from Orca, copyright 2026 Lovecast Inc., MIT. See NOTICE.
import type { OwnAiProgress } from "../core/adapters";
import { object } from "./agentCommand";

const MAX_OUTPUT_CHARS = 8_000;

export function withShortenedToolPaths(
  publish: (step: OwnAiProgress) => void,
  shorten: (text: string) => string,
) {
  return (step: OwnAiProgress) => {
    if (step.kind !== "own") {
      publish(step);
      return;
    }
    const action = { ...step.action, value: shorten(step.action.value) };
    for (const key of ["folder", "change", "content", "description", "reason"] as const) {
      const value = action[key];
      if (value !== undefined) action[key] = shorten(value);
    }
    if (action.input) {
      action.input = action.input.map(({ name, value }) => ({
        name: shorten(name),
        value: shorten(value),
      }));
    }
    publish({
      ...step,
      action,
      ...(step.output !== undefined && { output: shorten(step.output) }),
    });
  };
}

export function toolOutput(value: unknown): string {
  if (typeof value === "string") return value.slice(0, MAX_OUTPUT_CHARS);
  if (!Array.isArray(value)) return "";
  let output = "";
  for (const part of value) {
    const entry = object(part);
    const content = object(entry.content);
    const text =
      typeof entry.text === "string"
        ? entry.text
        : typeof content.text === "string"
          ? content.text
          : "";
    if (text === "") continue;
    if (output !== "") output += "\n";
    output += text.slice(0, MAX_OUTPUT_CHARS - output.length);
    if (output.length >= MAX_OUTPUT_CHARS) break;
  }
  return output;
}
