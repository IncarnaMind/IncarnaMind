// Adapted from Orca, copyright 2026 Lovecast Inc., MIT. See NOTICE.
import { homedir } from "node:os";
import { isAbsolute, parse, resolve } from "node:path";
import type { OwnAiProgress } from "../core/adapters";
import { object } from "./agentCommand";
import { elsewhereOnWindows, type Places, pathKey, realOf } from "./ownPlaces";

const MAX_OUTPUT_CHARS = 8_000;

export function withShortenedToolPaths(
  publish: (step: OwnAiProgress) => void,
  shorten: (text: string) => string,
  maxBytes: number,
) {
  const sizes = new Map<string, number>();
  let bytes = 0;
  // Dropping a preview leaves the program's output budget and turn lifecycle untouched.
  const fits = (key: string, text: string) => {
    const size = Buffer.byteLength(text);
    const previous = sizes.get(key) ?? 0;
    if (bytes + size - previous > maxBytes) return false;
    if (size > 0) sizes.set(key, size);
    else sizes.delete(key);
    bytes += size - previous;
    return true;
  };
  return (step: OwnAiProgress) => {
    if (step.kind === "thinking" && step.id !== undefined && step.text !== undefined) {
      if (fits(`thought ${step.id}`, step.text)) publish(step);
      else {
        const { text: _text, ...timing } = step;
        publish(timing);
      }
      return;
    }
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
    const { output, ...rest } = step;
    const shortened = output === undefined ? undefined : shorten(output);
    publish({
      ...rest,
      action,
      ...(shortened !== undefined && fits(`output ${step.id}`, shortened) && { output: shortened }),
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

export function shortenPlaces(places: Places): (text: string) => string {
  let shorten: ((text: string) => string) | undefined;
  return (text) => {
    if (text === "") return text;
    shorten ??= pathShortener(places);
    return shorten(text);
  };
}

function pathShortener({ folders, home }: Places): (text: string) => string {
  const roots = new Map<string, string>();
  const add = (root: string, label: string) => {
    if (!isAbsolute(root) || root === parse(root).root) return;
    const spellings = [root];
    if (process.platform === "win32") {
      spellings.push(root.replaceAll("\\", "/"), root.replaceAll("\\", "\\\\"));
    }
    for (const spelling of spellings) roots.set(pathKey(spelling), label);
  };
  for (const path of new Set([home, homedir()])) {
    if (path === "") continue;
    add(resolve(path), "~");
    if (elsewhereOnWindows(path)) continue;
    const real = realOf(path);
    if (real !== null) add(real, "~");
  }
  for (const folder of folders) add(folder, ".");

  const alternatives = [...roots.keys()]
    .sort((a, b) => b.length - a.length)
    .map((root) => root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (alternatives.length === 0) return (text) => text;
  const separator = process.platform === "win32" ? String.raw`\\\\|[\\/]` : "/";
  const paths = new RegExp(
    String.raw`(${alternatives.join("|")})(?:(${separator})|(?![\p{L}\p{N}_.~-]))`,
    process.platform === "linux" ? "gu" : "giu",
  );
  return (text) =>
    text.replace(paths, (match: string, root: string, slash?: string) => {
      const label = roots.get(pathKey(root));
      if (label === ".") return slash ? "" : ".";
      return label === "~" ? `~${slash ?? ""}` : match;
    });
}
