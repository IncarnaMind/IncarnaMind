import type { Page } from "@playwright/test";
import { en } from "../src/shared/i18n/en";
import { zhCN } from "../src/shared/i18n/zh-CN";

export type InterfaceLanguage = "en" | "zh-CN";

export interface LanguageFault {
  kind: "in the other language" | "technical error in interface";
  where: string;
  attr: "text" | "title" | "aria-label" | "placeholder" | "alt";
  text: string;
  matched: string;
}

export interface SerializedLanguageData {
  pairs: [string, string, string][];
}

/** Built once from src/shared/i18n/en and zh-CN; shared by walkEngine.ts and standalone specs. */
export const INTERFACE_STRINGS: [string, string, string][] = Object.keys(en).map((key) => [
  key,
  en[key as keyof typeof en],
  zhCN[key as keyof typeof zhCN],
]);

/**
 * Technical messages from the core, file readers, Node/SQLite/IPC, network stack, or Python
 * that must never leak verbatim into visible UI text or hover tooltips.
 */
export const TECHNICAL_ERROR_SOURCE = [
  "Too large to open \\(limit [^)]+\\)",
  "Not a ZIP package",
  "ZIP64 packages",
  "package(?:'s| is) (?:corrupt|cut short)",
  "The file is encrypted with a password",
  "The PDF needs a password",
  "The PDF file is empty",
  "Invalid PDF structure",
  "older binary Office file",
  "couldn't be inflated",
  "Unsupported compression in",
  "\\b(?:InvalidPDFException|PasswordException|UnknownErrorException)\\b",
  "Error invoking remote method",
  "\\b(?:TypeError|ReferenceError|RangeError|SyntaxError|AggregateError|AbortError|ExtractionError|InvalidInputError|NotFoundError|ProviderError):",
  "\\b(?:ENOENT|EACCES|EPERM|EBUSY|ENOSPC|EIO|EROFS|EEXIST|EISDIR|EMFILE|ENOTDIR|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN)\\b",
  "\\bSQLITE_[A-Z_]+\\b",
  "Cannot read properties of",
  "\\bis not a function\\b",
  "attempt to write a readonly database",
  "\\bAPI Error:",
  "<!DOCTYPE html",
  "\\bToo many requests\\b",
  "Service temporarily overloaded",
  "\\bRequest timed out\\b",
  "\\bFailed to fetch\\b",
  "\\bNetworkError\\b",
  "socket hang up",
  "self-signed certificate",
  "The connection was lost\\.",
  "Traceback \\(most recent call last\\)",
  "\\b(?:ValueError|KeyError|IndexError|AttributeError|ImportError|ModuleNotFoundError|RuntimeError|ZeroDivisionError|MemoryError|FileNotFoundError|PermissionError|OSError):",
].join("|");

export const TECHNICAL_ERROR_RE = new RegExp(TECHNICAL_ERROR_SOURCE);

/**
 * Places where raw system or provider details may stay in English ONLY when the User explicitly
 * opened the disclosure (`<details open>`). Their `<summary>` labels are still checked.
 */
export const OPENED_DETAILS_ALLOWED_SELECTOR = [
  'details[open][data-testid="error-notice-details"] > :not(summary)',
  'details[open][data-testid="unsaved-notice-details"] > :not(summary)',
  '[data-testid="skill-import-error"] details[open] > :not(summary)',
  '[data-testid="claude-plan-error-details"]',
  '[data-testid="chatgpt-error-details"]',
].join(", ");

/** User-owned content containers whose words belong to the User, never the interface. */
export const USER_CONTENT_CONTAINERS = [
  '[contenteditable="true"]',
  '[data-testid="mind-editor"]',
  "iframe",
  "canvas",
  "svg",
  ".katex",
  ".docx-view",
  ".textLayer",
  '[data-testid="viewer-sheet"]',
  '[data-testid="viewer-slides"]',
  '[data-testid="viewer-text"]',
  '[data-testid="viewer-web"]',
  '[data-testid="transcript-line"]',
  '[data-testid="version-note-readonly"]',
  '[data-testid="all-preview"]',
  '[data-testid="skill-item"][data-built-in="false"]',
  ".figure-name",
  '[data-testid="palette-item"][data-kind="mind"]',
  '[data-testid="palette-item"][data-kind="document"]',
  '[data-testid="palette-item"][data-kind="folder"]',
].join(", ");

/** Elements whose own text is User-owned (titles, file/folder names, replies, commands, quotes, model/font names). */
export const USER_OWNED_TESTID_RE =
  /^(?:all-open|tab-title|tab-rename|mind-tab|document-tab|note-ask-note-chip|home-recent-open|home-recent-folder|home-recent-snippet|home-folder-open|home-folder-item|home-next-step-name|home-ask-scope-chip|sidebar-folder-open|row-text|show-all-tabs-row|folder-name|all-folder|all-folder-name|agent-folder-row|all-filter-folder|viewer-title|note-column-turn(?:-note)?|note-column-made-main|note-column-reading-doc|conversation-name|deleted-name|note-ask-scope-chip|note-ask-pill-open|note-ask-other-note-reply|note-history-row-pick|calendar-choice|sidebar-conversation-open|file-check-heading|mind-style-font-option-label|citation-quote|claim-text|claim-change-text|claim-quote|claim-explanation|claim-source-quote|note-ask-reply|note-ask-quote|own-ask-command|own-ask-code|palette-snippet|search-snippet|provider-model-id|model-option-name)$/;

export interface CompiledMatchers {
  /** Indexed by `shown`: 0 = English UI (look for Chinese), 1 = Chinese UI (look for English). */
  foreign: [
    {
      exact: Set<string>;
      filled: Map<string, RegExp[]>;
      phrases: Map<string, { raw: string; pattern: RegExp }[]>;
    },
    {
      exact: Set<string>;
      filled: Map<string, RegExp[]>;
      phrases: Map<string, { raw: string; pattern: RegExp }[]>;
    },
  ];
  technical: RegExp;
}

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Compiles fast prefix-indexed matchers for both directions (`en` <-> `zh-CN`). */
export function buildLanguageMatchers(
  strings: readonly [string, string, string][] = INTERFACE_STRINGS,
): CompiledMatchers {
  const enWordRe = /[A-Za-z][A-Za-z'’-]*/g;

  const buildOne = (shown: 0 | 1) => {
    const mine = new Set(strings.map((each) => each[shown + 1] ?? ""));
    const exact = new Set<string>();
    const filled = new Map<string, RegExp[]>();
    const phrases = new Map<string, { raw: string; pattern: RegExp }[]>();

    for (const triple of strings) {
      const text = triple[2 - shown] ?? "";
      if (!text || mine.has(text)) continue;
      const literal = text.replace(/\{\w+\}/g, "");
      if (shown === 1) {
        const words = literal.match(enWordRe) ?? [];
        if (words.length < 3) continue;
        if (literal === text) {
          exact.add(text);
        } else {
          const start = text.slice(0, 3);
          if (!start.includes("{") && literal.length >= 12) {
            const pattern = new RegExp(
              `^${text
                .split(/\{\w+\}/)
                .map(escapeRe)
                .join(".+?")}$`,
              "s",
            );
            filled.set(start, [...(filled.get(start) ?? []), pattern]);
          }
        }
        const firstSegment = text.split(/\{\w+\}/)[0] ?? "";
        const firstWords = firstSegment.match(enWordRe) ?? [];
        if (firstWords.length >= 2) {
          const key = `${firstWords[0]?.toLowerCase()} ${firstWords[1]?.toLowerCase()}`;
          const pattern = new RegExp(
            `(?<![A-Za-z])${text
              .split(/\{\w+\}/)
              .map(escapeRe)
              .join(".+?")}(?![A-Za-z])`,
          );
          phrases.set(key, [...(phrases.get(key) ?? []), { raw: text, pattern }]);
        }
      } else {
        const hanChars = literal.match(/\p{Script=Han}/gu) ?? [];
        if (hanChars.length === 0) continue;
        if (literal === text) {
          exact.add(text);
          if (hanChars.length >= 6) {
            const key = text.slice(0, 2);
            phrases.set(key, [
              ...(phrases.get(key) ?? []),
              { raw: text, pattern: new RegExp(escapeRe(text)) },
            ]);
          }
        } else {
          const start = text.slice(0, 3);
          if (!start.includes("{") && literal.length >= 5) {
            const pattern = new RegExp(
              `^${text
                .split(/\{\w+\}/)
                .map(escapeRe)
                .join(".+?")}$`,
              "s",
            );
            filled.set(start, [...(filled.get(start) ?? []), pattern]);
          }
        }
      }
    }
    return { exact, filled, phrases };
  };

  return {
    foreign: [buildOne(0), buildOne(1)],
    technical: new RegExp(TECHNICAL_ERROR_SOURCE),
  };
}

const THREE_EN_WORDS = /[A-Za-z]{2,}\s+[A-Za-z][A-Za-z'’-]*\s+[A-Za-z][A-Za-z'’-]*/;
const EN_WORD_PAIR = /([A-Za-z][A-Za-z'’-]*)\s+(?=([A-Za-z][A-Za-z'’-]*))/g;
const HAN_RE = /\p{Script=Han}/u;
const QUOTED_SNIPPET = /“[^”]*”/g;
const LANGUAGE_SELF_NAME = /^(?:简体中文|中文|English)$/;

/**
 * Checks a single interface string against the active language (`"en"` or `"zh-CN"`).
 * Returns `{ kind, matched }` when a foreign UI string or technical message leaked, else `null`.
 */
export function findLanguageFault(
  raw: string,
  language: InterfaceLanguage,
  matchers: CompiledMatchers,
): { kind: LanguageFault["kind"]; matched: string } | null {
  const said = raw.replace(/\s+/g, " ").trim();
  if (!/[\p{L}\p{N}]/u.test(said) || LANGUAGE_SELF_NAME.test(said)) return null;

  const tech = matchers.technical.exec(said);
  if (tech) return { kind: "technical error in interface", matched: tech[0] };

  const shown = language === "zh-CN" ? 1 : 0;
  const other = matchers.foreign[shown];

  if (other.exact.has(said)) return { kind: "in the other language", matched: said };
  const byStart = other.filled.get(said.slice(0, 3));
  if (byStart?.some((pattern) => pattern.test(said))) {
    return { kind: "in the other language", matched: said.slice(0, 80) };
  }

  // Strip quoted User snippets (“...”) before substring scanning; exact & filled already checked the whole string.
  const frame = said.includes("“") ? said.replace(QUOTED_SNIPPET, " ") : said;

  if (shown === 1) {
    // Fast pre-filter: skip English phrase scan unless at least 3 consecutive English words appear.
    if (!THREE_EN_WORDS.test(frame)) return null;
    EN_WORD_PAIR.lastIndex = 0;
    for (let m = EN_WORD_PAIR.exec(frame); m; m = EN_WORD_PAIR.exec(frame)) {
      const key = `${m[1]?.toLowerCase()} ${m[2]?.toLowerCase()}`;
      const list = other.phrases.get(key);
      if (!list) continue;
      for (const entry of list) {
        if (entry.pattern.test(frame)) {
          return { kind: "in the other language", matched: entry.raw };
        }
      }
    }
    return null;
  }

  // English UI: check for leaked Chinese i18n phrases (6+ Han chars) outside quoted User snippets.
  if (!HAN_RE.test(frame)) return null;
  for (let i = 0; i + 1 < frame.length; i += 1) {
    const list = other.phrases.get(frame.slice(i, i + 2));
    if (!list) continue;
    for (const entry of list) {
      if (entry.pattern.test(frame)) {
        return { kind: "in the other language", matched: entry.raw };
      }
    }
  }
  return null;
}

/**
 * Browser-side DOM scan using the same rules as `findLanguageFault`, for standalone specs.
 * Installs the compiled matchers once per page load so repeated scans take only a few ms.
 */
export async function scanInterfaceLanguages(page: Page): Promise<LanguageFault[]> {
  const ready = await page.evaluate(
    () => typeof (globalThis as { __langScan?: unknown }).__langScan === "function",
  );
  if (!ready) {
    await page.evaluate(
      ({ strings, techSource, ownSelector, detailsAllowedSelector }) => {
        const escapeText = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const han = /\p{Script=Han}/u;
        const hanGlobal = /\p{Script=Han}/gu;
        const enWordRe = /[A-Za-z][A-Za-z'’-]*/g;
        const threeEn = /[A-Za-z]{2,}\s+[A-Za-z][A-Za-z'’-]*\s+[A-Za-z][A-Za-z'’-]*/;
        const pairRe = /([A-Za-z][A-Za-z'’-]*)\s+(?=([A-Za-z][A-Za-z'’-]*))/g;
        const quotedSnippet = /“[^”]*”/g;
        const selfName = /^(?:简体中文|中文|English)$/;
        const userTestId =
          /^(?:all-open|tab-title|tab-rename|mind-tab|document-tab|note-ask-note-chip|home-recent-open|home-recent-folder|home-recent-snippet|home-folder-open|home-folder-item|home-next-step-name|home-ask-scope-chip|sidebar-folder-open|row-text|show-all-tabs-row|folder-name|all-folder|all-folder-name|agent-folder-row|all-filter-folder|viewer-title|note-column-turn(?:-note)?|note-column-made-main|note-column-reading-doc|conversation-name|deleted-name|note-ask-scope-chip|note-ask-pill-open|note-ask-other-note-reply|note-history-row-pick|calendar-choice|sidebar-conversation-open|file-check-heading|mind-style-font-option-label|citation-quote|claim-text|claim-change-text|claim-quote|claim-explanation|claim-source-quote|note-ask-reply|note-ask-quote|own-ask-command|own-ask-code|palette-snippet|search-snippet|provider-model-id|model-option-name)$/;
        const techRe = new RegExp(techSource);

        const buildOne = (shown: 0 | 1) => {
          const mine = new Set(strings.map((each) => each[shown + 1] ?? ""));
          const exact = new Set<string>();
          const filled = new Map<string, RegExp[]>();
          const phrases = new Map<string, { raw: string; pattern: RegExp }[]>();
          for (const triple of strings) {
            const text = triple[2 - shown] ?? "";
            if (!text || mine.has(text)) continue;
            const literal = text.replace(/\{\w+\}/g, "");
            if (shown === 1) {
              const words = literal.match(enWordRe) ?? [];
              if (words.length < 3) continue;
              if (literal === text) {
                exact.add(text);
              } else {
                const start = text.slice(0, 3);
                if (!start.includes("{") && literal.length >= 12) {
                  const pattern = new RegExp(
                    `^${text
                      .split(/\{\w+\}/)
                      .map(escapeText)
                      .join(".+?")}$`,
                    "s",
                  );
                  filled.set(start, [...(filled.get(start) ?? []), pattern]);
                }
              }
              const firstSegment = text.split(/\{\w+\}/)[0] ?? "";
              const firstWords = firstSegment.match(enWordRe) ?? [];
              if (firstWords.length >= 2) {
                const key = `${firstWords[0]?.toLowerCase()} ${firstWords[1]?.toLowerCase()}`;
                const pattern = new RegExp(
                  `(?<![A-Za-z])${text
                    .split(/\{\w+\}/)
                    .map(escapeText)
                    .join(".+?")}(?![A-Za-z])`,
                );
                phrases.set(key, [...(phrases.get(key) ?? []), { raw: text, pattern }]);
              }
            } else {
              const hanChars = literal.match(hanGlobal) ?? [];
              if (hanChars.length === 0) continue;
              if (literal === text) {
                exact.add(text);
                if (hanChars.length >= 6) {
                  const key = text.slice(0, 2);
                  phrases.set(key, [
                    ...(phrases.get(key) ?? []),
                    { raw: text, pattern: new RegExp(escapeText(text)) },
                  ]);
                }
              } else {
                const start = text.slice(0, 3);
                if (!start.includes("{") && literal.length >= 5) {
                  const pattern = new RegExp(
                    `^${text
                      .split(/\{\w+\}/)
                      .map(escapeText)
                      .join(".+?")}$`,
                    "s",
                  );
                  filled.set(start, [...(filled.get(start) ?? []), pattern]);
                }
              }
            }
          }
          return { exact, filled, phrases };
        };

        const foreign = [buildOne(0), buildOne(1)] as const;
        const seen = (el: Element) =>
          el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
        const named = (el: Element) => {
          const from = el.closest("[data-testid]");
          return from
            ? (from.getAttribute("data-testid") ?? "")
            : (el.getAttribute("aria-label") ?? el.tagName.toLowerCase());
        };

        (globalThis as unknown as { __langScan: () => LanguageFault[] }).__langScan = () => {
          const faults: LanguageFault[] = [];
          const shown = document.documentElement.lang === "zh-CN" ? 1 : 0;
          const other = foreign[shown];

          const check = (el: Element, attr: LanguageFault["attr"], raw: string) => {
            const said = raw.replace(/\s+/g, " ").trim();
            if (!/[\p{L}\p{N}]/u.test(said) || selfName.test(said)) return;
            const where = named(el);
            if (userTestId.test(where)) return;
            if (el.closest(detailsAllowedSelector)) return;
            if (
              el.getAttribute("data-service-said") === "true" &&
              (attr === "title" || (attr === "text" && el.tagName === "P"))
            )
              return;
            if (
              el.closest(
                'option[value="zh-CN"], option[value="en"], [data-testid="language-option"]',
              )
            )
              return;

            const tech = techRe.exec(said);
            if (tech) {
              faults.push({
                kind: "technical error in interface",
                where,
                attr,
                text: said.slice(0, 140),
                matched: tech[0],
              });
              return;
            }
            if (other.exact.has(said)) {
              faults.push({
                kind: "in the other language",
                where,
                attr,
                text: said.slice(0, 140),
                matched: said,
              });
              return;
            }
            const byStart = other.filled.get(said.slice(0, 3));
            if (byStart?.some((pattern) => pattern.test(said))) {
              faults.push({
                kind: "in the other language",
                where,
                attr,
                text: said.slice(0, 140),
                matched: said.slice(0, 80),
              });
              return;
            }
            const frame = said.includes("“") ? said.replace(quotedSnippet, " ") : said;
            if (shown === 1) {
              if (!threeEn.test(frame)) return;
              pairRe.lastIndex = 0;
              for (let m = pairRe.exec(frame); m; m = pairRe.exec(frame)) {
                const key = `${m[1]?.toLowerCase()} ${m[2]?.toLowerCase()}`;
                const list = other.phrases.get(key);
                if (!list) continue;
                for (const entry of list) {
                  if (entry.pattern.test(frame)) {
                    faults.push({
                      kind: "in the other language",
                      where,
                      attr,
                      text: said.slice(0, 140),
                      matched: entry.raw,
                    });
                    return;
                  }
                }
              }
            } else if (han.test(frame)) {
              for (let i = 0; i + 1 < frame.length; i += 1) {
                const list = other.phrases.get(frame.slice(i, i + 2));
                if (!list) continue;
                for (const entry of list) {
                  if (entry.pattern.test(frame)) {
                    faults.push({
                      kind: "in the other language",
                      where,
                      attr,
                      text: said.slice(0, 140),
                      matched: entry.raw,
                    });
                    return;
                  }
                }
              }
            }
          };

          const walker = document.createTreeWalker(
            document.body,
            NodeFilter.SHOW_ELEMENT,
            (node) => {
              const el = node as Element;
              if (el.matches(ownSelector)) return NodeFilter.FILTER_REJECT;
              if (!seen(el)) {
                return getComputedStyle(el).display === "contents"
                  ? NodeFilter.FILTER_SKIP
                  : NodeFilter.FILTER_REJECT;
              }
              return NodeFilter.FILTER_ACCEPT;
            },
          );
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const el = node as HTMLElement;
            for (const attr of ["aria-label", "title", "placeholder", "alt"] as const) {
              const value = el.getAttribute(attr);
              if (value) check(el, attr, value);
            }
            for (const child of el.childNodes) {
              if (child.nodeType === Node.TEXT_NODE && child.textContent) {
                check(el, "text", child.textContent);
              }
            }
          }
          return faults;
        };
      },
      {
        strings: INTERFACE_STRINGS,
        techSource: TECHNICAL_ERROR_SOURCE,
        ownSelector: USER_CONTENT_CONTAINERS,
        detailsAllowedSelector: OPENED_DETAILS_ALLOWED_SELECTOR,
      },
    );
  }
  return page.evaluate(() =>
    (globalThis as unknown as { __langScan: () => LanguageFault[] }).__langScan(),
  );
}
