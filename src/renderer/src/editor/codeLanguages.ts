import { useEffect, useSyncExternalStore } from "react";
import type { CodeHighlighter } from "./codeLanguageGrammars";

export type { CodeHighlighter };

/**
 * The languages code blocks highlight, by highlight.js name, with the name the
 * language picker shows. A few common ones rather than all of highlight.js;
 * each also answers to its usual aliases (e.g. `js`, `py`, `html`).
 */
export const CODE_LANGUAGES = {
  bash: "Bash",
  cpp: "C/C++",
  css: "CSS",
  go: "Go",
  java: "Java",
  javascript: "JavaScript",
  json: "JSON",
  markdown: "Markdown",
  python: "Python",
  r: "R",
  rust: "Rust",
  sql: "SQL",
  typescript: "TypeScript",
  xml: "HTML/XML",
  yaml: "YAML",
} as const;

let loaded: CodeHighlighter | null = null;
let inflight: Promise<CodeHighlighter> | null = null;
const listeners = new Set<() => void>();

export function getCodeHighlighter(): CodeHighlighter | null {
  return loaded;
}

export function subscribeCodeHighlighter(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Loads lowlight and the 15 highlight.js grammars on first code block (#2006). */
export function loadCodeHighlighter(): Promise<CodeHighlighter> {
  if (loaded) return Promise.resolve(loaded);
  inflight ??= import("./codeLanguageGrammars")
    .then((module) => {
      loaded = module.lowlight;
      for (const listener of listeners) listener();
      return loaded;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function useCodeHighlighter(language: string | undefined): CodeHighlighter | null {
  const lowlight = useSyncExternalStore(subscribeCodeHighlighter, getCodeHighlighter);
  useEffect(() => {
    if (language && !lowlight) void loadCodeHighlighter();
  }, [language, lowlight]);
  return lowlight;
}
