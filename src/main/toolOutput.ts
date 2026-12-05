// Adapted from Orca, copyright 2026 Lovecast Inc., MIT. See NOTICE.
import { object } from "./agentCommand";

const MAX_OUTPUT_CHARS = 8_000;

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
