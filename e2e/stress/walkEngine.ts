import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page } from "@playwright/test";
import { getSchema } from "@tiptap/core";
import type { Editor } from "@tiptap/react";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { type CoreBridge, MIND_CONTENT_FIELD } from "../../src/core/api";
import type { SystemCalendarFixture } from "../../src/core/calendars/fakeSystem";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { en } from "../../src/shared/i18n/en";
import { zhCN } from "../../src/shared/i18n/zh-CN";
import type { TestHooks } from "../../src/shared/testHooks";
import { buildPdf } from "../../tests/helpers/pdf";
import { random } from "../../tests/helpers/random";
import { auditAccessibilityTree, inspectFocus } from "../a11yAudit";
import { openFromAllByKey } from "../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkNote,
  describeEarlyExit,
  firstTranscriptLine,
  forceQuit,
  launchApp,
  mindNode,
  recordMeeting,
  setLanguage,
  stopMeeting,
  transcriptSaved,
} from "../app";
import { scanInterfaceLanguages } from "../interfaceLanguageDetector";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  seedCitedNoteFromOutside,
  writeOwnAiScenario,
} from "../ownAiStandIn";
import { ExpectedFailHalfwayTracker } from "./expectedFailures";
import {
  changedNoteIds,
  offscreenChangesNeedingSettle,
  onlyAdds,
  settleOffscreenBeforeQuit,
} from "./walkNotes";

/** Reply kinds the seeded random walk's scripted AI can return (#5311). */
export const WALK_AI_REPLY_KINDS = [
  "words-only",
  "change-open",
  "suggestion-open",
  "change-here-suggest-other",
  "changes-two-notes",
  "table-cell",
  "table-whole",
  "fail-halfway",
] as const;

/** All scripted AI behaviours the seeded random walk exercises, including mid-run races and Stop. */
export const WALK_AI_KINDS = [...WALK_AI_REPLY_KINDS, "second-while-running", "stop"] as const;

export type WalkAiReplyKind = (typeof WALK_AI_REPLY_KINDS)[number];
export type WalkAiKind = (typeof WALK_AI_KINDS)[number];

export async function writeWalkAiScenario(
  scenarioDir: string,
  config: { kind: WalkAiKind; seed: number; lang: "en" | "zh"; delayMs?: number },
): Promise<void> {
  await writeOwnAiScenario(scenarioDir, { mode: "walk", ...config });
}

export async function clearOwnAiScenario(scenarioDir: string): Promise<void> {
  await rm(join(scenarioDir, "scenario.json"), { force: true });
}

export type Language = "en" | "zh-CN";
type Rng = ReturnType<typeof random>;

export const languageOf = (seed: number): Language => (seed % 4 < 2 ? "en" : "zh-CN");

/** The window answers within this, whatever was pressed. */
const ANSWERS_WITHIN_MS = 2_000;
/** An interactive step taking longer than this, or a window stall longer than FREEZE_LIMIT_MS, is a timing finding. */
export const STEP_LIMIT_MS = 2_000;
export const PER_KEY_LIMIT_MS = 250;
export const FREEZE_LIMIT_MS = 1_000;

export function stepLimitMs(step: Pick<Step, "kind" | "words" | "size">): number {
  if (step.kind === "type")
    return STEP_LIMIT_MS + ((step.words?.length ?? 0) + 1) * PER_KEY_LIMIT_MS;
  if (step.kind === "kb-type") return STEP_LIMIT_MS + (step.words?.length ?? 0) * PER_KEY_LIMIT_MS;
  if (step.kind === "erase") return STEP_LIMIT_MS + (step.size?.[0] ?? 0) * PER_KEY_LIMIT_MS;
  return STEP_LIMIT_MS;
}
/** Step kinds that intentionally wait for external/multi-step work rather than a single UI response. */
const NON_INTERACTIVE_KINDS: ReadonlySet<Kind> = new Set(["wait", "quit", "undo-all", "ask"]);
/** Nothing the scripted AI, the check or an export does takes this long: what still turns is stuck. */
const WORK_ENDS_WITHIN_MS = 45_000;
/** What a check says of a sentence it has not judged as it reads now. */
const UNSETTLED = /^(?:checking|needs-recheck|kept|not-checked|opinion|none|)$/;
/** For how many steps a control that came up is a new one. */
const NEW_FOR = 6;
/** What the search for a fault's shortest walk may take, for each seed. */
export const SHORTEN_FOR_MS = 6 * 60_000;

/** Leaves the test: a sign-in, a download, an update, another program (and what would ask for them). */
const LEAVES_THE_TEST =
  /sign.?in|sign.?up|log.?in|install|download|update-(?:now|restart)|relaunch|restart|open-?in-?(?:app|word|browser|finder)|show-?in-?(?:folder|finder)|connect-(?:agent|ai|provider)|登录|安装|下载|重新启动|重启|在.*(?:中|里)打开|访达|资源管理器/i;

export const WORDS: Record<Language, readonly string[]> = {
  en: [
    "The dredger returns on Monday",
    "costs stayed below the budget",
    "revenue rose by 12% in the third quarter",
    "ask the harbour master about the night shift",
    "The review is due in March",
    "tides",
    "a short line",
    "The north quay needs new lights before winter and the board has agreed to pay for them",
  ],
  "zh-CN": [
    "挖泥船周一返回",
    "费用低于预算",
    "第三季度收入增长了12%",
    "向港务长确认夜班安排",
    "评审将在三月完成",
    "潮汐",
    "一行短句",
    "北码头入冬前需要更换照明，董事会已同意支付这笔费用",
  ],
};

const KEYS = [
  "ControlOrMeta+z",
  "ControlOrMeta+Shift+z",
  "ControlOrMeta+t",
  "ControlOrMeta+Shift+t",
  "ControlOrMeta+k",
  "ControlOrMeta+j",
  "ControlOrMeta+f",
  "ControlOrMeta+a",
  "ControlOrMeta+b",
  "ControlOrMeta+i",
  "ControlOrMeta+,",
  "ControlOrMeta+\\",
  "ControlOrMeta+Shift+e",
  "ControlOrMeta+Shift+k",
  "ControlOrMeta+Shift+n",
  "ControlOrMeta+Alt+l",
  "Control+Tab",
  "ControlOrMeta+1",
  "ControlOrMeta+2",
  "Tab",
  "Shift+Tab",
  "Enter",
  "ArrowDown",
  "ArrowUp",
  "F2",
] as const;

const SIZES: readonly [number, number][] = [
  [900, 640],
  [1024, 700],
  [1280, 760],
  [1440, 860],
  [1720, 940],
];

type Kind =
  | "press"
  | "menu"
  | "ask"
  | "type"
  | "erase"
  | "field"
  | "keys"
  | "escape"
  | "close"
  | "close-tab"
  | "split"
  | "resize"
  | "window"
  | "shut-window"
  | "language"
  | "theme"
  | "undo-all"
  | "wait"
  | "quit"
  | "kb-move"
  | "kb-activate"
  | "kb-menu"
  | "kb-escape"
  | "kb-tab-trap"
  | "kb-type";

/** One step, whole: performed again as it stands when a walk is shortened. */
export interface Step {
  n: number;
  kind: Kind;
  /** Which of the app's windows it is in. */
  window: number;
  /** Goes on at once, while what this step began still runs. */
  hurries: boolean;
  /** The scripted AI answer kind for this step, written to scenario.json before it runs. */
  ai?: WalkAiKind;
  /** The control pressed, by what it is and what it says. */
  key?: string;
  name?: string;
  /** Which of those that are and say the same: rows of a list often do. */
  nth?: number;
  /** What is typed, the keys pressed, or how much is erased. */
  words?: string;
  enter?: boolean;
  /** Which of the places to type in, from 0 to 1. */
  place?: number;
  size?: [number, number];
}

interface Control {
  key: string;
  name: string;
  x: number;
  y: number;
  /** Which of the controls scrolled out of view it is; none for one on the screen. */
  away?: number;
  field: boolean;
  tab: boolean;
  /** In the dialog or menu on top. */
  onTop: boolean;
}

interface Mark {
  /** The result, by its check and the words it judged. */
  id: string;
  state: string;
  /** The sentence the mark stands at, as it reads now. */
  sentence: string;
}

/** What is wrong on the screen, wherever the walk is. */
interface Wrong {
  kind: string;
  where: string;
  text: string;
}

interface Look {
  controls: Control[];
  wrong: Wrong[];
  /** The dialogs and menus open, from the bottom up. */
  layers: string[];
  /** What the one on top says: one may follow another, or a press take a line out of it. */
  onTop: string;
  /** What says it is working: a turning or pulsing mark, "Checking…". */
  working: string[];
  marks: Mark[];
  notes: Record<string, string>;
  /** Passing news with a button that shows out of reach, behind the dialog on top. */
  behind: string[];
  aiWorks: boolean;
}

export interface Fault extends Wrong {
  step: number;
  said: string[];
  picture: string;
  shortest?: string[];
}

export interface WalkSkipped {
  step: number;
  key: string;
  name: string;
  reason: string;
}

export interface StepTiming {
  step: number;
  kind: Kind;
  detail: string;
  /** Net wall-clock duration of the step excluding intentional harness sleeps (ms). */
  answerMs: number;
  /** IPC + DOM inspection latency right after the step (ms). */
  ipcMs: number;
  /** Longest time the renderer main thread did not respond during the step (ms). */
  freezeMs: number;
  /** True when answerMs > 2 s (interactive steps) or freezeMs / ipcMs > 1 s. */
  slow: boolean;
}

export interface KindTimingSummary {
  kind: Kind;
  count: number;
  medianMs: number;
  slowestAnswerMs: number;
  longestUnresponsiveMs: number;
  slowCount: number;
}

export interface WalkOptions {
  /** Controls (by testid prefix before the role) to skip rather than press, with the reason. */
  skipControls?: ReadonlyMap<string, string>;
  /** Ensures a second window is opened at least once during the walk. */
  ensureSecondWindow?: boolean;
  /** Weights steps towards the large Note, long lists, search, Folder tree, and tab switching. */
  largeWeights?: boolean;
  /** Runs the walk using keyboard input only (Tab, Shift+Tab, arrows, Enter, Space, Esc, menu keys, typing). */
  keyboardOnly?: boolean;
  /** True when an earlier session on this same data folder switched languages, leaving stored default names in the other language. */
  languageSwitchedBefore?: boolean;
}

interface WalkInWindow {
  look(): Look;
  /** Scrolls a control the last look found out of view to the middle of its box. */
  bring(away: number): void;
  /** Resets the main-thread freeze tracker before a step. */
  resetFreeze(): void;
  /** Longest main-thread stall (longtask or 50 ms timer gap) since `resetFreeze`. */
  readFreeze(): number;
}

/** Installed in each window: reads the whole screen in one go. */
function installLook(strings: [string, string, string][]): void {
  const LAYERS =
    'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [popover]:popover-open';
  const CONTROLS =
    'button, a[href], input, textarea, select, summary, [role="button"], [role^="menuitem"], [role="option"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="treeitem"], [role="link"]';
  /** The User's own content, whose words and lay-out are theirs. */
  const OWN =
    '[contenteditable="true"], [data-testid="mind-editor"], iframe, canvas, svg, .katex, .docx-view, .textLayer, [data-testid="viewer-sheet"], [data-testid="viewer-slides"], [data-testid="viewer-text"], [data-testid="viewer-web"], [data-testid="transcript-line"], [data-testid="version-note-readonly"], [data-testid="version-compare-body"], [data-testid="claim-change-text"], [data-testid="all-preview"]';
  /** What floats over the page for a while and goes by itself or by its own button. */
  const FLOATS =
    '[role="status"], [role="alert"], [role="tooltip"], .sidebar-panel[data-hidden], [data-testid="find-bar"], [data-testid="export-result"], [data-testid="meeting-sheet"], .change-card-narrow, .note-ask[data-upward-open]';
  /** What moves for as long as a meeting records. */
  const RECORDS =
    '[data-testid^="meeting-foot"], [data-testid^="meeting-sheet"], [data-testid^="mind-tab"]';
  const NEWS =
    '[data-testid^="undo-"], [data-testid="error-notice"], [data-testid="export-result"]';
  const han = /\p{Script=Han}/u;
  const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  /** The other language's words, whole or with values in them, by how they begin. */
  const foreign = [0, 1].map((shown) => {
    const mine = new Set(strings.map((each) => each[shown] ?? ""));
    const exact = new Set<string>();
    const filled = new Map<string, RegExp[]>();
    for (const pair of strings) {
      const text = pair[1 - shown] ?? "";
      if (mine.has(text)) continue;
      const literal = text.replace(/\{\w+\}/g, "");
      if (shown === 1 ? !/[a-z]{3}/.test(literal) : !han.test(literal)) continue;
      if (literal === text) {
        exact.add(text);
        continue;
      }
      const start = text.slice(0, 3);
      if (start.includes("{") || literal.length < (shown === 1 ? 12 : 5)) continue;
      const pattern = new RegExp(
        `^${text
          .split(/\{\w+\}/)
          .map(literally)
          .join(".+?")}$`,
        "s",
      );
      filled.set(start, [...(filled.get(start) ?? []), pattern]);
    }
    return { exact, filled };
  });

  /** Whether what lies over it floats over a page that scrolls under it, as a panel does. */
  const scrollsUnder = (element: Element, over: Element) => {
    for (let up = element.parentElement; up && !up.contains(over); up = up.parentElement)
      if (/auto|scroll/.test(getComputedStyle(up).overflowY)) return true;
    let fixedOver = false;
    for (let up: Element | null = over; up && !up.contains(element); up = up.parentElement) {
      const pos = getComputedStyle(up).position;
      if (pos === "sticky") return true;
      if (pos === "fixed") fixedOver = true;
    }
    if (fixedOver) {
      for (let up = element.parentElement; up; up = up.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(up).overflowY) && up.scrollHeight > up.clientHeight)
          return true;
      }
    }
    return false;
  };
  const seen = (element: Element) =>
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const named = (element: Element | null): string => {
    const from = element?.closest("[data-testid]");
    if (!from)
      return element?.getAttribute("aria-label") ?? (element?.className || element?.tagName) ?? "";
    return `${from.getAttribute("data-testid")}`;
  };
  const words = (element: Element) =>
    (
      element.getAttribute("aria-label") ||
      (element as HTMLElement).innerText ||
      element.getAttribute("title") ||
      element.getAttribute("placeholder") ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60);
  /** The part of an element's box that nothing around it cuts or scrolls away. */
  const shownBox = (element: Element) => {
    const box = element.getBoundingClientRect();
    let [left, top, right, bottom] = [box.left, box.top, box.right, box.bottom];
    for (let up = element.parentElement; up; up = up.parentElement) {
      if (up.matches(LAYERS)) break;
      const style = getComputedStyle(up);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const clip = up.getBoundingClientRect();
      left = Math.max(left, clip.left);
      top = Math.max(top, clip.top);
      right = Math.min(right, clip.right);
      bottom = Math.min(bottom, clip.bottom);
    }
    left = Math.max(left, 0);
    top = Math.max(top, 0);
    right = Math.min(right, innerWidth);
    bottom = Math.min(bottom, innerHeight);
    return { left, top, right, bottom, whole: box };
  };
  /** Where a press on it lands on it, or what lies over all of it. */
  const reach = (element: Element) => {
    const { left, top, right, bottom, whole } = shownBox(element);
    if (right - left < 4 || bottom - top < 4) return null;
    let over: Element | null = null;
    for (const [across, down] of [
      [0.5, 0.5],
      [0.2, 0.5],
      [0.8, 0.5],
      [0.5, 0.2],
      [0.5, 0.8],
    ] as const) {
      const x = left + (right - left) * across;
      const y = top + (bottom - top) * down;
      const hit = document.elementFromPoint(x, y);
      if (!hit) continue;
      const label = hit.closest("label");
      if (element.contains(hit) || (label && label.control === element))
        return { x, y, over: null };
      if (hit.contains(element)) return null;
      over = hit;
    }
    const most = (right - left) * (bottom - top) > whole.width * whole.height * 0.6;
    return over && most ? { x: 0, y: 0, over } : null;
  };

  /** The box a User would scroll to have it on the screen, when it lies out of what that shows. */
  const scrollerOf = (element: Element): Element | null => {
    const box = element.getBoundingClientRect();
    if (box.width < 4 || box.height < 4) return null;
    for (let up = element.parentElement; up; up = up.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(up);
      const clip = up.getBoundingClientRect();
      const [middle, centre] = [box.top + box.height / 2, box.left + box.width / 2];
      if (/auto|scroll/.test(overflowY) && (middle < clip.top || middle > clip.bottom)) return up;
      if (/auto|scroll/.test(overflowX) && (centre < clip.left || centre > clip.right)) return up;
      if (up.matches(LAYERS)) return null;
    }
    return null;
  };
  let away: Element[] = [];
  const bring = (index: number) => {
    const element = away[index];
    const scroller = element && scrollerOf(element);
    if (!scroller) return;
    const [box, clip] = [element.getBoundingClientRect(), scroller.getBoundingClientRect()];
    scroller.scrollBy({
      top: box.top + box.height / 2 - (clip.top + clip.height / 2),
      left: box.left + box.width / 2 - (clip.left + clip.width / 2),
      behavior: "instant",
    });
  };

  const look = (): Look => {
    const wrong: Wrong[] = [];
    const say = (kind: string, element: Element, text = words(element)) =>
      wrong.push({ kind, where: named(element), text });
    // What is leaving is drawn on in an inert layer of its own.
    const layers = [...document.querySelectorAll<HTMLElement>(LAYERS)].filter(
      (each) => seen(each) && !each.inert,
    );
    const modal = layers.findLast((each) => each.matches("dialog:modal"));

    const controls: Control[] = [];
    away = [];
    for (const element of document.querySelectorAll<HTMLElement>(CONTROLS)) {
      if (!seen(element) || element.closest("[inert]")) continue;
      if (modal && !modal.contains(element)) continue;
      const off =
        (element as HTMLButtonElement).disabled || element.closest('[aria-disabled="true"]');
      const at = reach(element);
      if (!at && (off || !scrollerOf(element))) continue;
      if (at?.over) {
        const own = element.closest(LAYERS);
        const cover = at.over.closest(`${LAYERS}, ${FLOATS}`);
        if (
          named(element) !== "viewer-slide-canvas" &&
          // On a page drawn small, marks with no margin left go over the block's own, and a slide's
          // Ask button over the end of its title.
          !["viewer-docx", "viewer-slide-ask"].includes(named(at.over)) &&
          getComputedStyle(element).pointerEvents !== "none" &&
          (!cover || cover === own) &&
          named(at.over) !== named(element) &&
          !scrollsUnder(element, at.over)
        )
          say(`covered by ${named(at.over)}`, element);
        continue;
      }
      if (off) continue;
      const role = element.getAttribute("role") ?? element.tagName.toLowerCase();
      controls.push({
        key: `${named(element)} ${role}`
          .replace(/^skill-description-.+-details/, "skill-description-details")
          .replace(/[0-9a-f-]{12,}|\d+/g, "#"),
        name: words(element),
        x: at?.x ?? 0,
        y: at?.y ?? 0,
        ...(at ? {} : { away: away.push(element) - 1 }),
        field: element.matches(
          'textarea, input:not([type]), input[type="text"], input[type="search"]',
        ),
        tab: role === "tab",
        onTop: layers.at(-1)?.contains(element) ?? false,
      });
    }

    const shown = document.documentElement.lang === "zh-CN" ? 1 : 0;
    const other = foreign[shown];
    const spoken = (element: Element, text: string) => {
      const said = text.replace(/\s+/g, " ").trim();
      if (!/[\p{L}\p{N}]/u.test(said)) return;
      if (/\bundefined\b|\bNaN\b|\[object \w+\]|\{\w+\}/.test(said))
        say("not words for a person", element, said.slice(0, 80));
      else if (/^[a-z]\w+(?:\.[\w-]+)+$/.test(said) && keys.has(said))
        say("not words for a person", element, said);
      else if (
        /^(?:note-column-turn(?:-note)?|conversation-name|deleted-name|note-ask-scope-chip|note-history-row-pick|calendar-choice|sidebar-conversation-open|file-check-heading)$/.test(
          named(element),
        ) ||
        // A Note made from the scripted reply ("Done: …") and cut to its first word; the transcript
        // of an untitled Note, which keeps the name it was made with.
        (/^(?:Done|Transcript|转写稿)$/.test(said) &&
          /^(?:mind-tab|document-tab|tab-title|tab-rename|note-ask-note-chip|palette-item|home-recent-open|row-text|show-all-tabs-row|all-open|all-card)$/.test(
            named(element),
          )) ||
        // A font keeps its own name, such as Symbol.
        named(element) === "mind-style-font-option-label" ||
        // A copied template is the User's own file, in the words it was written in.
        element.closest('[data-testid="skill-item"][data-built-in="false"]') !== null
      )
        return;
      else if (
        other?.exact.has(said) ||
        other?.filled.get(said.slice(0, 3))?.some((pattern) => pattern.test(said))
      )
        say("in the other language", element, said.slice(0, 80));
    };
    const read = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT, (node) => {
      const element = node as Element;
      if (element.matches(OWN) || !seen(element)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    });
    for (let node = read.nextNode(); node; node = read.nextNode()) {
      const element = node as HTMLElement;
      for (const name of ["aria-label", "title", "placeholder", "alt"]) {
        const value = element.getAttribute(name);
        if (value) spoken(element, value);
      }
      const texts = [...element.childNodes].filter(
        // A separator between two words goes with the line's end when they wrap.
        (each) => each.nodeType === Node.TEXT_NODE && /[\p{L}\p{N}]/u.test(each.textContent ?? ""),
      );
      if (texts.length === 0) continue;
      const own = element.getBoundingClientRect();
      // Said to a screen reader once, and left as it was said.
      if ((own.width <= 2 || own.height <= 2) && element.closest('[role="status"]')) continue;
      for (const each of texts) spoken(element, each.textContent ?? "");
      if (own.width <= 2 || own.height <= 2) continue;
      if (modal && !modal.contains(element)) continue;
      const range = document.createRange();
      range.setStartBefore(texts[0] as Node);
      range.setEndAfter(texts.at(-1) as Node);
      const text = range.getBoundingClientRect();
      if (text.width === 0 || text.bottom < 0 || text.top > innerHeight) continue;
      const control = element.closest(
        'button, a, [role^="menuitem"], [role="option"], [role="tab"]',
      );
      let ends = false;
      for (let up: HTMLElement | null = element; up; up = up.parentElement) {
        const style = getComputedStyle(up);
        const box = up.getBoundingClientRect();
        if (style.textOverflow === "ellipsis" || style.webkitLineClamp !== "none") ends = true;
        if (box.width <= 2 || box.height <= 2 || style.clipPath !== "none") ends = true;
        if (ends) break;
        const hidesX = style.overflowX === "hidden" || style.overflowX === "clip";
        const hidesY = style.overflowY === "hidden" || style.overflowY === "clip";
        // A full-width mark that ends a line is drawn in its left half: the empty half may stand out.
        const empty = /[”’」』）》】。，、；：！？]/.test(element.textContent ?? "")
          ? Number.parseFloat(getComputedStyle(element).fontSize) / 2
          : 0;
        const apart =
          text.left >= box.right ||
          text.right <= box.left ||
          text.top >= box.bottom ||
          text.bottom <= box.top;
        if ((hidesX || hidesY) && apart) break;
        if (hidesX && (text.right > box.right + 2 + empty || text.left < box.left - 2)) {
          say("text cut off at the side", element);
          break;
        }
        if (hidesY && (text.bottom > box.bottom + 4 || text.top < box.top - 4)) {
          say("text cut off above or below", element);
          break;
        }
        if (/auto|scroll/.test(`${style.overflowX} ${style.overflowY}`)) break;
        if (up === control) {
          if (
            text.right > box.right + 2 ||
            text.left < box.left - 2 ||
            text.bottom > box.bottom + 3 ||
            text.top < box.top - 3
          ) {
            say("text runs out of its control", element);
            break;
          }
        }
        // What is fixed to the window is not cut by the dialog it stands in.
        if (up.matches(LAYERS) || style.position === "fixed" || up === document.body) {
          if (text.right > innerWidth + 1) say("text past the window's edge", element);
          break;
        }
      }
    }
    const page = document.scrollingElement;
    if (page && page.scrollWidth > innerWidth + 1) say("the page scrolls sideways", page, "");

    const menus = layers.filter((each) => each.getAttribute("role") === "menu");
    const [first, second] = menus;
    if (first && second && !first.querySelector('[aria-expanded="true"]')) {
      const a = first.getBoundingClientRect();
      const b = second.getBoundingClientRect();
      if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
        say(`a menu over ${named(first)}`, second);
    }

    const working = new Set<string>();
    for (const each of document.getAnimations()) {
      const effect = each.effect as KeyframeEffect | null;
      const target = effect?.target;
      if (each.playState !== "running" || effect?.getTiming().iterations !== Infinity) continue;
      if (target && seen(target) && !target.closest(RECORDS)) working.add(named(target));
    }
    for (const each of document.querySelectorAll('[aria-busy="true"], [data-check="checking"]'))
      if (seen(each)) working.add(named(each));

    const notes: Record<string, string> = {};
    const marks: Mark[] = [];
    const flat = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}%.]+/gu, "");
    for (const dom of document.querySelectorAll<HTMLElement>('[data-testid="mind-editor"]')) {
      const editor = (dom as unknown as { editor?: Editor }).editor;
      const id = dom.closest<HTMLElement>("[data-mind-id]")?.dataset.mindId;
      if (!editor || !id || !seen(dom)) continue;
      const { doc } = editor.state;
      const raw = doc.textBetween(0, doc.content.size, "\n", "￼");
      // No Note here starts with one, and no step types or pastes one.
      const odd = raw.match(/.{0,20}\u00a0.{0,20}/g);
      if (odd)
        wrong.push({
          kind: "a no-break space nobody typed",
          where: "note",
          text: odd.join(" … ").replaceAll("\u00a0", "~"),
        });
      notes[id] = raw.replace(/\u00a0/g, " ");
      (dom as unknown as { firstWords?: string }).firstWords ??= notes[id];
      const pane = dom.closest('[data-testid="mind-pane"]') ?? document;
      const states = new Map(
        [...pane.querySelectorAll<HTMLElement>('[data-testid="claim-mark"][data-claim]')].map(
          (mark) => [mark.dataset.claim ?? "", mark.dataset.check ?? ""],
        ),
      );
      doc.descendants((block) => {
        if (!block.isTextblock) return true;
        // Read accepted text only: unaccepted proposal insertions haven't changed the checked sentence yet.
        let said = "";
        const judged = new Map<string, { from: number; to: number; state: string }>();
        block.forEach((node) => {
          if (node.marks.some((each) => each.type.name === "proposalInsert")) return;
          const from = said.length;
          said += node.isText ? (node.text ?? "") : " ";
          const to = said.length;
          const check = node.marks.find((each) => each.type.name === "claimCheck");
          const state = check && states.get(String(check.attrs.id));
          if (!check || !state) return;
          const id = `${check.attrs.id} ${check.attrs.text ?? ""}`;
          judged.set(id, { from: judged.get(id)?.from ?? from, to, state });
        });
        // As the app reads it, words in lower case after a full stop belong to the sentence before.
        const ends = [...said.matchAll(/[。！？]|[.!?](?=\s+[^\p{Ll}\s]|\s*$)/gu)].map(
          (each) => each.index + 1,
        );
        for (const [id, { from, to, state }] of judged) {
          const start = ends.findLast((end) => end <= from) ?? 0;
          const end = ends.find((each) => each >= to) ?? said.length;
          marks.push({ id, state, sentence: flat(said.slice(start, end)) });
        }
        return false;
      });
    }

    const behind = modal
      ? [...document.querySelectorAll(`:is(${NEWS}) button`)]
          .filter((each) => seen(each) && !modal.contains(each) && shownBox(each).whole.width > 0)
          .map((each) => `${named(each)}: ${words(each)}`)
      : [];
    return {
      controls,
      wrong,
      layers: layers.map((each) => `${named(each)} ${each.getAttribute("role") ?? "dialog"}`),
      onTop: layers.at(-1)?.innerText ?? "",
      working: [...working],
      marks,
      notes,
      behind,
      aiWorks: document.querySelector('[data-testid="note-ask-stop"]') !== null,
    };
  };
  const keys = new Set(strings.map((each) => each[2]));
  let maxLongTaskMs = 0;
  let maxTickGapMs = 0;
  let lastTick = performance.now();
  try {
    const perfObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration > maxLongTaskMs) maxLongTaskMs = entry.duration;
      }
    });
    perfObserver.observe({ type: "longtask", buffered: false });
  } catch {
    // longtask observer unavailable in this environment; tick-gap detector still runs.
  }
  setInterval(() => {
    const now = performance.now();
    const gap = Math.max(0, now - lastTick - 50);
    if (gap > maxTickGapMs) maxTickGapMs = gap;
    lastTick = now;
  }, 50);
  const resetFreeze = () => {
    maxLongTaskMs = 0;
    maxTickGapMs = 0;
    lastTick = performance.now();
  };
  const readFreeze = () => Math.round(Math.max(maxLongTaskMs, maxTickGapMs));
  (globalThis as unknown as { walk: WalkInWindow }).walk = {
    look,
    bring,
    resetFreeze,
    readFreeze,
  };
}

/** Names and requests the app wrote for the User: they stay in the language of the day. */
const KEPT_AS_WRITTEN =
  /^(?:meetings\.transcript\.name|folder\.untitled|mind\.untitled|memos\.title|mindSource\.fileLine|share\.page\.shared|checkRecord\.|meetings\.foot\.writeNotesR|aiStatement\.)/;
const NAMES: readonly string[] = ["Zoom", "Google Calendar"];
const STRINGS = (Object.keys(en) as (keyof typeof en)[])
  .filter((key) => !KEPT_AS_WRITTEN.test(key) && !NAMES.includes(en[key]))
  .filter((key) => en[key] !== en["mind.untitled"])
  .map((key) => [en[key], zhCN[key], key]);

const schema = getSchema(noteExtensions());

const spaced = (text: string) => text.replace(/\u00a0/g, " ");

/** What the app refuses and says where it was asked: no fault of its own. */
const REFUSED = new RegExp(
  [
    // Something asked about a new tab's empty Note just as it closed.
    en["error.mind.notFound"],
    "InvalidInputError|ConflictError|ConsentNeededError|LocalModeError|deleted permanently",
    ...[en, zhCN].flatMap((said) => [
      said["noteAsk.noAi"],
      ...[said["noteAsk.paused.localMode"], said["noteAsk.paused.off"]].map(
        (each) => each.split(/[“「]/)[0],
      ),
      said["noteAsk.paused.consent.one"].replace("{agent}", "").trim(),
      // A service's calendar isn't connected while everything stays on this computer.
      `${said["error.calendar.localMode"].split("{service}")[0]}[^:：]+[:：].*(?:is on|已开启)`,
    ]),
  ].join("|"),
);

/** The export dialog's own row shows the style chosen in it, and changes it back. */
const SAID_IN_DIALOG = new RegExp(
  [en, zhCN].map((said) => said["citationStyle.changed"].split("{")[0]).join("|"),
);

function wordsOfState(state: Uint8Array): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const root = yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(MIND_CONTENT_FIELD), schema);
  return spaced(root.textBetween(0, root.content.size, "\n", "￼"));
}

/** Notes' words as the core has them, read the way the screen's are; `onlyIds` reads just those. */
export async function savedNotes(
  window: Page,
  onlyIds?: readonly string[],
): Promise<Record<string, string>> {
  if (onlyIds !== undefined && onlyIds.length === 0) return {};
  const states = await window.evaluate(async (subset) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const ids = subset ?? (await core.listMinds()).map((each) => each.id);
    if (ids.length === 0) return [];
    const contents = await core.readMindContents(ids);
    return contents.map((each) => [each.mindId, Array.from(each.state)] as const);
  }, onlyIds ?? null);
  return Object.fromEntries(
    states.map(([id, state]) => [id, wordsOfState(Uint8Array.from(state))]),
  );
}

/** SHA-256 digests of stored Yjs state bytes for live Notes not in `skipIds`, hashed in the page. */
async function noteStateDigests(
  window: Page,
  skipIds: readonly string[] = [],
): Promise<{ liveIds: string[]; digests: [string, string][] }> {
  return window.evaluate(async (skip) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const skipSet = new Set(skip);
    const liveIds = (await core.listMinds()).map((each) => each.id);
    const ids = liveIds.filter((id) => !skipSet.has(id));
    if (ids.length === 0) return { liveIds, digests: [] as [string, string][] };
    const contents = await core.readMindContents(ids);
    const digests: [string, string][] = [];
    for (const { mindId, state } of contents) {
      const raw = await crypto.subtle.digest("SHA-256", state.slice());
      const digest = Array.from(new Uint8Array(raw), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      digests.push([mindId, digest]);
    }
    return { liveIds, digests };
  }, skipIds);
}

/** Whether `after` is `before` with `typed` put in at one place. */
function putIn(before: string, after: string, typed: string): boolean {
  if (after.length !== before.length + typed.length) return false;
  let same = 0;
  while (same < before.length && before[same] === after[same]) same += 1;
  for (let at = Math.max(0, same - typed.length); at <= same; at += 1)
    if (before.slice(0, at) + typed + before.slice(at) === after) return true;
  return false;
}

/** Whether `after` is `before` with one run of at most `most` characters taken out. */
function takenOut(before: string, after: string, most: number): boolean {
  if (after.length > before.length || before.length - after.length > most) return false;
  let same = 0;
  while (same < after.length && before[same] === after[same]) same += 1;
  return before.endsWith(after.slice(same));
}

/** The folders a walk runs on: the app's data, the User's files and home, and the scripted AI's. */
export interface Places {
  data: string;
  sources: string;
  home: string;
  bin: string;
  script: string;
  out: string;
  /** Where the stand-in for Google's and Microsoft's calendars answers. */
  calendars: string;
}

const tomorrow = new Date(Date.now() + 86_400_000);
const CALENDAR: SystemCalendarFixture = {
  access: "allowed",
  calendars: [{ id: "home", title: "Family", source: "iCloud", kind: "caldav" }],
  events: [
    {
      calendarId: "home",
      id: "review",
      externalId: "review@icloud",
      occurrence: null,
      title: "Harbour review",
      start: tomorrow.toISOString(),
      end: new Date(tomorrow.getTime() + 3_600_000).toISOString(),
      allDay: false,
      status: "confirmed",
      attendees: [],
      organizer: null,
      url: null,
      location: null,
      notes: null,
    },
  ],
};

/** The User's own Google calendar: a call soon, and one tomorrow with other people. */
export const calendarsOf = () => {
  const priya = { email: "priya@example.com", name: "Priya Raman" };
  const from = (start: number) => ({
    start: new Date(start).toISOString(),
    end: new Date(start + 1_800_000).toISOString(),
  });
  return {
    google: {
      ...priya,
      calendars: [
        {
          id: "northwind",
          name: "Northwind",
          primary: true,
          events: [
            { id: "standup", title: "Harbour call", ...from(Date.now() + 5_400_000) },
            {
              id: "renewal",
              title: "Aldermoor renewal",
              ...from(tomorrow.getTime()),
              attendees: [
                { ...priya, response: "accepted" as const },
                { email: "ana@aldermoor.example", name: "Ana Costa" },
              ],
            },
          ],
        },
      ],
    },
  };
};

export async function launch(places: Places) {
  const { app, window } = await launchApp(places.data, {
    home: places.home,
    ownAi: await installOwnAiDriverShim(places.bin),
    systemCalendar: CALENDAR,
    calendars: places.calendars,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: places.script },
  });
  await app.evaluate(
    ({ dialog, shell, app: electronApp }, { sources, out, calendars }) => {
      // The browser: a calendar's sign-in page sends it straight back, and nothing else opens.
      shell.openExternal = async (url: string) => {
        if (url.startsWith(calendars)) void fetch(url).catch(() => undefined);
      };
      let asked = 0;
      dialog.showOpenDialog = (async (...args: unknown[]) => {
        const options = args.at(-1) as { properties?: string[] };
        const folder = options.properties?.includes("openDirectory");
        return { canceled: ++asked % 4 === 0, filePaths: [folder ? out : `${sources}/Costs.md`] };
      }) as never;
      dialog.showSaveDialog = (async (...args: unknown[]) => {
        const name = (args.at(-1) as { defaultPath?: string }).defaultPath ?? "file";
        return { canceled: false, filePath: `${out}/${name.split(/[\\/]/).at(-1)}` };
      }) as never;
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const { cancelId } = args.at(-1) as { cancelId?: number };
        return { response: cancelId ?? 0, checkboxChecked: false };
      }) as never;
      electronApp.on("web-contents-created", (_event, contents) => {
        contents.print = ((_options: unknown, done?: (ok: boolean, why: string) => void) =>
          done?.(true, "")) as never;
      });
    },
    { sources: places.sources, out: places.out, calendars: places.calendars },
  );
  return { app, window };
}

export const CONTENT = {
  en: {
    brief: "Harbour brief",
    long: "Survey of the north quay",
    sure: "The harbour opens at six. The harbour closes at noon. Ships wait outside at night.",
    cited: "A contingency of 4% is held for weather delays",
    table: [
      ["Quarter", "Revenue"],
      ["Q1", "341.5"],
      ["Q2", "362.0"],
    ],
    picture: "The quay at dawn",
    parts: ["Lights", "Dredging", "Staff", "Handover"],
    line: (part: string, at: number) =>
      `${part}, finding ${at}: the inspection took ${at + 3} days and named ${at} repairs. The work can wait until spring.`,
    ask: "When does the harbour open?",
  },
  "zh-CN": {
    brief: "港口简报",
    long: "北码头勘查",
    sure: "港口六点开放。港口中午关闭。船只夜间在港外等候。",
    cited: "为天气延误预留了4%的应急费用",
    table: [
      ["季度", "收入"],
      ["一季度", "341.5"],
      ["二季度", "362.0"],
    ],
    picture: "清晨的码头",
    parts: ["照明", "疏浚", "人员", "移交"],
    line: (part: string, at: number) =>
      `${part}，发现${at}：检查用了${at + 3}天，列出${at}处维修。这项工作可以等到春天。`,
    ask: "港口几点开放？",
  },
} as const;

export const PICTURE = `data:image/png;base64,${readFileSync(
  join(__dirname, "../../tests/fixtures/obsidian-vault/diagram.png"),
).toString("base64")}`;

export async function makeNote(
  window: Page,
  title: string,
  blocks: Y.XmlElement[],
): Promise<string> {
  const doc = new Y.Doc();
  doc.getXmlFragment(MIND_CONTENT_FIELD).push(blocks);
  return window.evaluate(
    async ([name, update]) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const mind = await core.createMind({ title: name });
      await core.applyMindUpdate(mind.id, new Uint8Array(update));
      await core.closeMind(mind.id);
      return mind.id;
    },
    [title, Array.from(Y.encodeStateAsUpdate(doc))] as const,
  );
}

/** The Library the walk starts from: a few of everything, a finished meeting, a conversation. */
export async function makeLibrary(places: Places, language: Language): Promise<void> {
  const { sources } = places;
  await mkdir(join(places.home, "Downloads"), { recursive: true });
  const say = CONTENT[language];
  const formats = join(__dirname, "../../tests/fixtures/formats");
  const costs = {
    en: "# Harbour costs\n\nA contingency of 4% is held for weather delays.\n\nThe harbour opens at six. The harbour closes at ten.\n",
    "zh-CN": "# 港口费用\n\n为天气延误预留了4%的应急费用。\n\n港口六点开放。港口十点关闭。\n",
  }[language];
  await writeFile(join(sources, "Costs.md"), costs);
  await writeFile(
    join(sources, "Harbour guide.pdf"),
    buildPdf([
      { lines: ["The harbour opens at six.", "Pilots board at the outer buoy."] },
      { lines: ["The harbour closes at ten."] },
      { lines: ["The harbour master keeps the log."] },
    ]),
  );
  const files = [
    "Quarterly Research Update.pptx",
    "Regional Revenue.xlsx",
    "Coastal Flood Risk Review.docx",
  ];
  for (const name of files) await copyFile(join(formats, name), join(sources, name));

  const { app, window } = await launch(places);
  await setLanguage(window, language);
  await acceptPlainTextKeys(window);
  await connectOwnAiStandIn(window);
  await addDocuments(
    window,
    ["Costs.md", "Harbour guide.pdf", ...files].map((name) => join(sources, name)),
  );
  await window.evaluate(async (folder) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await core.setOutputLocation(folder);
    await core.connectCalendar("mac");
    await core.connectCalendar("google");
  }, places.out);

  const id = () => ({ id: crypto.randomUUID() });
  const paragraph = (text: string) => mindNode("paragraph", id(), [text]);
  const heading = (text: string) => mindNode("heading", { ...id(), level: 2 }, [text]);
  await makeNote(
    window,
    say.long,
    say.parts.flatMap((part) => [
      heading(part),
      ...Array.from({ length: 12 }, (_, at) => paragraph(say.line(part, at + 1))),
    ]),
  );
  const brief = await makeNote(window, say.brief, [
    heading(say.brief),
    paragraph(say.sure),
    mindNode(
      "table",
      id(),
      say.table.map((cells, row) =>
        mindNode(
          "tableRow",
          {},
          cells.map((cell) =>
            mindNode(row === 0 ? "tableHeader" : "tableCell", { colspan: 1, rowspan: 1 }, [
              paragraph(cell),
            ]),
          ),
        ),
      ),
    ),
    mindNode("picture", { ...id(), src: PICTURE, alt: say.picture, width: "240", height: "120" }),
    paragraph(say.parts.join(", ")),
  ]);
  const costsId = await window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await core.listDocuments()).find((each) => each.path.endsWith("Costs.md"))?.id ?? "";
  });
  await openFromAllByKey(window, `mind:${brief}`);
  await seedCitedNoteFromOutside(window, brief, {
    mode: "cite-script",
    entries: [{ docId: costsId, citeQuote: say.cited, before: say.cited, after: "." }],
  });
  await checkNote(window);
  await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 60_000 });
  await expect(window.getByTestId("claim-mark").first()).toBeAttached();
  await window.keyboard.press("Escape");
  await askNoteOwnAi(window, say.ask, { forceConversation: true });

  await recordMeeting(window);
  await firstTranscriptLine(window);
  await stopMeeting(window);
  await transcriptSaved(window);
  await app.close();
}

const plain = (text: string) => text.replace(/[0-9a-f-]{16,}|\d+/g, "#").slice(0, 90);
/** A fault's own name; one about the Note's words is the same fault whichever words it met. */
const signature = ({ kind, where, text }: Wrong) =>
  `${kind} | ${where}${where === "note" ? "" : ` | ${plain(text)}`}`;

export class Walk {
  readonly faults = new Map<string, Fault>();
  readonly steps: Step[] = [];
  readonly said: string[] = [];
  readonly skipped: WalkSkipped[] = [];
  readonly timings: StepTiming[] = [];
  private app!: ElectronApplication;
  readonly pressed = new Map<string, number>();
  private readonly skippedCount = new Map<string, number>();
  private openedSecondWindow = false;
  private stepOwnWaitMs = 0;
  private lastLookMs = 0;
  private mindStateDigest = new Map<string, string>();
  /** Every Note's words, as the walk's own record has them. */
  private words = new Map<string, string>();
  /** What each check result stood at when it was first seen. */
  private judged = new Map<string, string>();
  private last: Look | null = null;
  /** The Notes each window shows. */
  private readonly shown = new Map<Page, Set<string>>();
  /** The step number each window was last inspected at, for window-switch word sync. */
  private readonly lookedAt = new Map<Page, number>();
  /** The step each kind of control now on the screen came up at. */
  private since = new Map<string, number>();
  private logRead = 0;
  private slowest = 0;
  private readonly expectedFailHalfway = new ExpectedFailHalfwayTracker();

  constructor(
    private readonly places: Places,
    private readonly language: Language,
    private readonly name: string,
    /** Where a fault's picture goes; none for a walk that only looks for a shorter way to one. */
    private readonly pictures: string | null,
    private readonly options: WalkOptions = {},
  ) {}

  mainWindow(): Page | undefined {
    return this.windows()[0];
  }

  electronApp(): ElectronApplication {
    return this.app;
  }

  async settle(): Promise<void> {
    const page = this.windows()[0];
    if (page) await this.settled(page);
  }

  async kill(): Promise<void> {
    await Promise.all(this.pending.splice(0));
    await forceQuit(this.app);
  }

  async start(): Promise<void> {
    await clearOwnAiScenario(this.places.script);
    const { app, window } = await launch(this.places);
    this.app = app;
    this.last = null;
    this.expectedFailHalfway.reset();
    app.on("window", (page) => this.listen(page));
    this.listen(window);
    this.logRead = this.log().length;
    const verifyStarted = Date.now();
    const { liveIds, digests } = await noteStateDigests(window);
    const saved = await savedNotes(window, liveIds);
    this.mindStateDigest = new Map(digests);
    for (const [id, said] of Object.entries(saved)) {
      const kept = this.words.get(id);
      if (kept !== undefined && kept !== said)
        this.found({
          kind: "a Note's words after a restart",
          where: "note",
          text: difference(kept, said),
        });
    }
    const deleted = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listDeleted()).map((each) => each.id);
    });
    const emptied = [...this.pressed.keys()].some((each) => /permanent|empty/.test(each));
    for (const [id, kept] of this.words)
      if (saved[id] === undefined && !deleted.includes(id) && !emptied && kept.trim() !== "")
        this.found({ kind: "a Note is gone after a restart", where: "note", text: kept });
    this.words = new Map(Object.entries(saved));
    this.judged.clear();
    this.stepOwnWaitMs += Date.now() - verifyStarted;
  }

  private listen(page: Page): void {
    page.on("pageerror", (error) =>
      this.found({
        kind: "an error nobody caught",
        where: "window",
        text: error.stack ?? error.message,
      }),
    );
    page.on("console", (message) => {
      if (message.type() === "error" && !REFUSED.test(message.text()))
        this.found({ kind: "an error in the console", where: "window", text: message.text() });
    });
    page.on("crash", () => this.found({ kind: "the window crashed", where: "window", text: "" }));
    page.on("dialog", (dialog) => void dialog.dismiss().catch(() => undefined));
    page.on(
      "filechooser",
      (chooser) =>
        void chooser.setFiles(join(this.places.sources, "Costs.md")).catch(() => undefined),
    );
  }

  private log(): string {
    const path = join(this.places.data, "logs", "incarnamind.log");
    return existsSync(path) ? readFileSync(path, "utf8") : "";
  }

  private windows(): Page[] {
    return this.app
      .windows()
      .filter((each) => !each.isClosed() && /index\.html|localhost/.test(each.url()));
  }

  private windowOf(step: Step): Page {
    const all = this.windows();
    const page = all[step.window % Math.max(1, all.length)];
    if (!page) throw new Error("The app has no window.");
    return page;
  }

  private pending: Promise<unknown>[] = [];
  private lastPage: Page | null = null;
  /** The menus and ⌘K each window had open as the language changed, while one of them still is. */
  private oldWords = new Map<Page, string[]>();
  /** Focus opener tag active before the top layer opened by keyboard. */
  private kbLayerOpener = new WeakMap<Page, string>();
  private languageEverChanged = false;

  private found(wrong: Wrong): void {
    const key = signature(wrong);
    if (this.faults.has(key)) return;
    const step = this.steps.at(-1)?.n ?? 0;
    const picture = this.pictures
      ? join(this.pictures, `${this.name}-${this.faults.size}.png`)
      : "";
    const fault: Fault = {
      ...wrong,
      text: wrong.text.slice(0, 2000),
      step,
      said: this.said.slice(-30),
      picture,
    };
    this.faults.set(key, fault);
    if (!this.pictures) return;
    console.log(`✗ ${this.name}, step ${step}: ${key}`);
    const page =
      this.windows()[(this.steps.at(-1)?.window ?? 0) % Math.max(1, this.windows().length)];
    if (page)
      this.pending.push(page.screenshot({ path: picture, timeout: 5_000 }).catch(() => undefined));
  }

  /** What the screen shows, asked with a limit: a window that doesn't answer is a fault itself. */
  private async look(page: Page): Promise<Look> {
    const from = Date.now();
    const answered = page.evaluate(async () => {
      await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.getSettings();
      return (globalThis as unknown as { walk?: unknown }).walk !== undefined;
    });
    const has = await inTime(answered, 60_000, "The window did not answer for a minute.");
    const took = Date.now() - from;
    this.lastLookMs = took;
    this.slowest = Math.max(this.slowest, took);
    if (took > ANSWERS_WITHIN_MS)
      this.found({ kind: "the window did not answer", where: "window", text: `for ${took} ms` });
    if (!has) await page.evaluate(installLook, STRINGS as [string, string, string][]);
    return page.evaluate(() => (globalThis as unknown as { walk: WalkInWindow }).walk.look());
  }

  /** What is wrong now and still wrong a moment later, so nothing is caught half drawn. */
  private async judge(page: Page, step: Step | null): Promise<Look> {
    const before = this.lastPage === page && step?.kind !== "language" ? this.last : null;
    if (step?.kind === "language")
      for (const each of this.windows()) this.oldWords.set(each, (await this.look(each)).layers);
    let now = await this.look(page);
    const shouldScanLanguage =
      step === null ||
      step.n % 5 === 0 ||
      now.layers.length > 0 ||
      (await page
        .evaluate(
          () =>
            document.querySelector(
              '[role="alert"], [data-state="failed"], [data-testid*="problem"], [data-testid*="error"]',
            ) !== null,
        )
        .catch(() => false));
    const languageWrong = async (look: Look): Promise<Wrong[]> => {
      if (!shouldScanLanguage) return [];
      const currentLang = await page
        .evaluate(() => (document.documentElement.lang === "zh-CN" ? "zh-CN" : "en"))
        .catch(() => this.language);
      if (currentLang !== this.language) this.languageEverChanged = true;
      const languageSwitched =
        this.options.languageSwitchedBefore === true ||
        this.languageEverChanged ||
        this.steps.some((each) => each.kind === "language");
      const [scanned, a11y] = await Promise.all([
        scanInterfaceLanguages(page).catch(() => []),
        auditAccessibilityTree(page, {
          checkLanguage: !keepsOld(look) && !languageSwitched,
        }).catch(() => []),
      ]);
      const langFaults = scanned
        .filter(
          ({ kind }) => kind !== "in the other language" || (!keepsOld(look) && !languageSwitched),
        )
        .map(({ kind, where, attr, text }) => ({
          kind,
          where: attr === "text" ? where : `${where}[${attr}]`,
          text,
        }));
      const a11yFaults: Wrong[] = a11y
        .filter(({ kind }) => kind !== "accessible name in the other language" || !keepsOld(look))
        .map(({ kind, where, text }) => ({ kind, where, text }));
      return [...langFaults, ...a11yFaults];
    };
    const keyboardFocusWrong = async (): Promise<Wrong[]> => {
      if (!step) return [];
      const kbStep =
        this.options.keyboardOnly ||
        step.kind === "kb-move" ||
        step.kind === "kb-activate" ||
        step.kind === "kb-menu" ||
        step.kind === "kb-escape" ||
        step.kind === "kb-tab-trap" ||
        step.kind === "kb-type";
      if (!kbStep || step.kind === "wait" || step.kind === "quit") return [];
      const focus = await inspectFocus(page).catch(() => null);
      if (!focus) return [];
      const issues: Wrong[] = [];
      if (focus.onBody) {
        issues.push({
          kind: "keyboard focus dropped to page body",
          where: focus.topLayer ?? "window",
          text: `after ${step.kind}${step.words ? ` (${step.words})` : ""}${step.key ? ` on ${step.key}` : ""}`,
        });
      } else {
        if (focus.behindLayer) {
          issues.push({
            kind: "keyboard focus behind modal layer",
            where: focus.testId || focus.role,
            text: `focused ${focus.key} while ${focus.topLayer ?? "modal"} is open`,
          });
        }
        if (!focus.visible || !focus.inViewport) {
          issues.push({
            kind: "keyboard focus not visible on screen",
            where: focus.testId || focus.role,
            text: `${focus.key} (visible=${focus.visible}, inViewport=${focus.inViewport})`,
          });
        }
        if (
          (step.kind === "kb-move" || step.kind === "kb-escape" || step.kind === "kb-tab-trap") &&
          !focus.hasRing
        ) {
          issues.push({
            kind: "keyboard focus has no visible ring",
            where: focus.testId || focus.role,
            text: focus.key,
          });
        }
      }
      return issues;
    };
    const keepsOld = (look: Look) =>
      look.layers.some((each) => this.oldWords.get(page)?.includes(each));
    const reading = (look: Look, extra: Wrong[] = []): Wrong[] => [
      // A menu or ⌘K left open as another window changes the language keeps its words until it
      // closes, and what had failed by then stays as it was said until the next try.
      ...look.wrong.filter(
        ({ kind, where }) =>
          kind !== "in the other language" ||
          (!keepsOld(look) &&
            !(
              /^(?:calendar-connect-problem|meeting-(?:line|sheet)-problem)$/.test(where) &&
              this.steps.some((each) => each.kind === "language")
            )),
      ),
      ...extra,
      ...look.marks.flatMap((mark) => {
        const first = this.judged.get(mark.id);
        return !UNSETTLED.test(mark.state) && first !== undefined && first !== mark.sentence
          ? [
              {
                kind: "a check result on a changed sentence",
                where: mark.state,
                text: `judged “${first}”, stands at “${mark.sentence}”`,
              },
            ]
          : [];
      }),
      ...(!this.steps.at(-2)?.hurries &&
      before?.layers.at(-1) !== undefined &&
      before.layers.at(-1) === look.layers.at(-1)
        ? look.behind
            .filter(
              (each) =>
                !before.behind.includes(each) &&
                !SAID_IN_DIALOG.test(each) &&
                !(
                  this.lately(/^export-as-/) &&
                  /^export-(?:open|change|dismiss|unmarked-word|reveal):/.test(each)
                ),
            )
            .map((each) => ({ kind: "news behind the dialog", where: each, text: "" }))
        : []),
    ];
    const extra = async (look: Look): Promise<Wrong[]> => [
      ...(await languageWrong(look)),
      ...(await keyboardFocusWrong()),
    ];
    const first = reading(now, await extra(now)).filter(
      (each) => !this.faults.has(signature(each)),
    );
    if (first.length > 0) {
      await page.waitForTimeout(900);
      now = await this.look(page);
      const still = new Set(reading(now, await extra(now)).map(signature));
      for (const each of first) if (still.has(signature(each))) this.found(each);
    }
    if (!keepsOld(now)) this.oldWords.delete(page);
    if (now.controls.some((each) => each.key.startsWith("note-check-stop"))) this.judged.clear();
    for (const mark of now.marks)
      if (mark.state === "checking") this.judged.delete(mark.id);
      else if (!UNSETTLED.test(mark.state) && !this.judged.has(mark.id))
        this.judged.set(mark.id, mark.sentence);
    this.compareWords(now, step);
    this.shown.set(page, new Set(Object.keys(now.notes)));
    this.lookedAt.set(page, this.steps.at(-1)?.n ?? 0);
    await this.compareClosed(page, now, step);
    const at = this.steps.at(-1)?.n ?? 0;
    this.since = new Map(
      now.controls.map((each) => [
        each.key,
        this.since.get(each.key) ?? (this.last ? at : -NEW_FOR),
      ]),
    );
    this.last = now;
    this.lastPage = page;
    const log = this.log();
    if (log.length < this.logRead) this.logRead = 0;
    for (const line of log.slice(this.logRead).split("\n"))
      if (
        /^\S+ (?:ERROR|WARN) /.test(line) &&
        !REFUSED.test(line) &&
        // A check the User stops ends as one that failed, in the log alone.
        !(line.includes("agents.ownCheckEnded") && this.stoppedCheck()) &&
        // The sentence's card says that this AI may not read what it was checked against.
        !line.includes("agents.ownCheckEnded problem=beyond-reach") &&
        // The Note was undone or deleted, or the AI disconnected, while its check or a reply ran.
        !(
          /agents\.(?:ownCheck(?:Progress|Ended)|ownAiConversation\.ended) .*(?:NotFoundError|problem=access)/.test(
            line,
          ) && this.lately(/undo-action|delete|agent-disconnect|data-service-revoke/)
        ) &&
        // The User took away this AI's leave to write, and the conversation says so.
        !(
          line.includes("agents.ownAiConversation.ended problem=read-only") &&
          this.pressed.has("agent-propose input")
        ) &&
        // The AI tried to overwrite words the User typed in the Note, so the app kept the User's words.
        !line.includes("agents.ownAiConversation.ended problem=kept-yours") &&
        // The walk's scripted fail-halfway answer intentionally ends with is_error: true (529 Overloaded).
        !this.expectedFailHalfway.consumeLogLine(line) &&
        // The call's floating panel asks for something just as it goes with the call.
        !(line.includes("Refused a call from an unknown page") && this.lately(/-stop\b/)) &&
        !(
          line.includes("agent's connection failed") &&
          (this.pressed.has("note-ask-stop button") || this.stoppedCheck())
        )
      )
        this.found({
          kind: "an error in the app's log",
          where: line.split(/ +/)[2] ?? "",
          text: line.split(/ +/).slice(3).join(" "),
        });
    this.logRead = log.length;
    return now;
  }

  private stoppedCheck(): boolean {
    return this.pressed.has("note-check-stop button") || this.lately(/^figure-when/);
  }

  /** Whether one of the last six steps pressed a control like this. */
  private lately(control: RegExp): boolean {
    return this.steps.slice(-6).some(({ key }) => control.test(key ?? ""));
  }

  /** Keeps the record of each Note's words; a step that touches no words must leave them. */
  private compareWords(now: Look, step: Step | null): void {
    const still: Kind[] = [
      "resize",
      "window",
      "shut-window",
      "language",
      "theme",
      "escape",
      "wait",
      "kb-escape",
      "kb-tab-trap",
      "kb-menu",
    ];
    for (const [id, said] of Object.entries(now.notes)) {
      const kept = this.words.get(id);
      if (
        kept !== undefined &&
        kept !== said &&
        step &&
        still.includes(step.kind) &&
        !now.aiWorks &&
        !this.last?.aiWorks &&
        !this.last?.working.length &&
        // A recording's name and first line, or meeting notes written from its transcript, go into its Note asynchronously.
        !(this.lately(/^meeting-(?:stop|write-notes)/) && onlyAdds(kept, said)) &&
        !this.lately(/^(?:note-ask-input|home-ask-input|note-ask-send) /) &&
        !this.steps.at(-2)?.hurries
      )
        this.found({
          kind: `a Note's words changed by: ${step.kind}`,
          where: "note",
          text: difference(kept, said),
        });
      this.words.set(id, said);
    }
  }

  /** What a Note that just left the screen showed is kept; one off it changes only by what is asked for there. */
  private async compareClosed(page: Page, now: Look, step: Step | null): Promise<void> {
    const before = this.lastPage === page && step ? this.last : null;
    // What the User's AI or an Undo/Redo changes comes a while after the press.
    const asked = this.lately(/undo|redo|put-back|proposal|change-|write-notes|agent-notes/);
    const shownIds = new Set<string>();
    for (const each of this.windows()) {
      for (const id of this.shown.get(each) ?? []) {
        shownIds.add(id);
        this.mindStateDigest.delete(id);
      }
    }
    const forceIds = new Set(Object.keys(before?.notes ?? {}).filter((id) => !shownIds.has(id)));
    const { liveIds, digests } = await noteStateDigests(page, [...shownIds]);
    const liveSet = new Set(liveIds);
    for (const id of this.mindStateDigest.keys()) {
      if (!liveSet.has(id)) this.mindStateDigest.delete(id);
    }
    const digestMap = new Map(digests);
    const toCheck = changedNoteIds(digests, this.mindStateDigest, forceIds);
    if (toCheck.length === 0) return;
    let saved = await savedNotes(page, toCheck);
    for (const id of toCheck) {
      const digest = digestMap.get(id);
      if (digest !== undefined) this.mindStateDigest.set(id, digest);
      const kept = this.words.get(id);
      if (saved[id] === undefined) continue;
      if (
        kept !== undefined &&
        before?.notes[id] !== undefined &&
        !asked &&
        !now.aiWorks &&
        !before.aiWorks
      ) {
        for (let at = 0; at < 4 && saved[id] !== kept; at += 1) {
          await page.waitForTimeout(500);
          saved = { ...saved, ...(await savedNotes(page, [id])) };
          this.mindStateDigest.delete(id);
        }
        // A meeting's notes may be written into it once it is off the screen: more words, none lost.
        if (saved[id] !== undefined && !saved[id].includes(kept))
          this.found({
            kind: "a Note left the screen without its last words",
            where: "note",
            text: difference(kept, saved[id]),
          });
      }
      this.words.set(id, saved[id] ?? kept ?? "");
    }
  }

  private decide(rng: Rng, n: number, look: Look): Step {
    const { next, pick } = rng;
    const step: Step = {
      n,
      kind: "press",
      window: this.options.keyboardOnly ? 0 : next() < 0.8 ? 0 : 1,
      hurries: this.options.keyboardOnly ? false : next() < 0.25,
      place: next(),
    };
    const die = next();
    const at = (kind: Kind, more: Partial<Step> = {}): Step => ({ ...step, kind, ...more });
    const kbMoveKeys = [
      "Tab",
      "Tab",
      "Tab",
      "Shift+Tab",
      "ArrowDown",
      "ArrowUp",
      "ArrowRight",
      "ArrowLeft",
    ] as const;
    const kbMenuKeys = ["ControlOrMeta+k", "ControlOrMeta+,", "Shift+F10"] as const;
    if (this.options.keyboardOnly) {
      if (look.layers.length > 0) {
        if (die < 0.35) return at("kb-escape");
        if (die < 0.72) return at("kb-move", { words: pick(kbMoveKeys) });
        if (die < 0.86) return at("kb-type", { words: pick(WORDS[this.language]) });
        return at("kb-activate", {
          words: next() < 0.7 ? "Enter" : "Space",
          ai: pick(WALK_AI_REPLY_KINDS),
        });
      }
      if (die < 0.42) return at("kb-move", { words: pick(kbMoveKeys) });
      if (die < 0.56)
        return at("kb-activate", {
          words: next() < 0.75 ? "Enter" : "Space",
          ai: pick(WALK_AI_REPLY_KINDS),
        });
      if (die < 0.68) return at("kb-menu", { words: pick(kbMenuKeys) });
      if (die < 0.78) return at("kb-type", { words: pick(WORDS[this.language]) });
      if (die < 0.86) return at("kb-tab-trap");
      if (die < 0.92)
        return at("keys", {
          words: pick(["ControlOrMeta+n", "ControlOrMeta+\\", "Control+Tab", "ControlOrMeta+z"]),
        });
      if (die < 0.96) return at("resize", { size: pick(SIZES) });
      if (die < 0.98) return at("wait");
      return at("language");
    }
    const able = look.controls.filter((each) => !LEAVES_THE_TEST.test(`${each.key} ${each.name}`));
    const withAi = (chosen: Partial<Step> & { kind: Kind }): Step => {
      const triggersAi =
        chosen.kind === "press" &&
        /(?:^|-)(?:ask|column)-send\b|(?:^|-)ask-(?:again|try-again|starter|resend|edit-send|rerun)\b|send-again|claim-fix|claim-ask-agent|badge-ask-agent-all/.test(
          chosen.key ?? "",
        );
      return {
        ...step,
        ...chosen,
        ...(triggersAi ? { ai: pick(WALK_AI_REPLY_KINDS) } : {}),
      };
    };
    if (look.layers.length > 0) {
      // A dialog is walked through while it has something new; then it is left more often.
      const fresh = able.some((each) => each.onTop && !this.pressed.has(each.key));
      const leaves = fresh ? 0.02 : 0.3;
      if (die < leaves) return at(die < leaves * 0.6 ? "escape" : "close");
      if (die < 0.9)
        return withAi(
          this.oneOf(
            able.filter((each) => each.onTop),
            rng,
          ),
        );
    }
    if (die < 0.1) return at("type", { words: pick(WORDS[this.language]) });
    if (die < 0.13) return at("erase", { size: [1 + Math.floor(next() * 12), 0] });
    if (die < 0.2 && look.controls.some((each) => each.field && each.away === undefined))
      return at("field", {
        ai: pick(WALK_AI_REPLY_KINDS),
        words: pick(WORDS[this.language]),
        enter: next() < 0.6,
      });
    if (die < 0.25) {
      const largeKeys = [
        "ControlOrMeta+k",
        "ControlOrMeta+f",
        "Control+Tab",
        "ControlOrMeta+1",
        "ControlOrMeta+2",
        "ControlOrMeta+Shift+t",
      ] as const;
      const key = this.options.largeWeights && next() < 0.45 ? pick(largeKeys) : pick(KEYS);
      return at("keys", {
        words: key,
        ...(key === "Enter" ? { ai: pick(WALK_AI_REPLY_KINDS) } : {}),
      });
    }
    if (die < 0.3) {
      if (look.layers.length > 0 && next() < 0.4) return at("kb-escape");
      if (next() < 0.5) return at("kb-move", { words: pick(kbMoveKeys) });
      if (next() < 0.72)
        return at("kb-activate", {
          words: next() < 0.75 ? "Enter" : "Space",
          ai: pick(WALK_AI_REPLY_KINDS),
        });
      if (next() < 0.88) return at("kb-menu", { words: pick(kbMenuKeys) });
      return at("kb-tab-trap");
    }
    if (die < 0.31) return at("escape");
    if (die < 0.32) return at("close-tab");
    if (die < 0.33) return at("split");
    if (die < 0.36) return at("resize", { size: pick(SIZES) });
    if (die < 0.37) return at("language");
    if (die < 0.38) return at("theme");
    if (die < 0.39) return at(this.windows().length > 1 ? "shut-window" : "window");
    if (die < 0.41) return at("undo-all");
    if (die < 0.43) return at("wait");
    if (die < 0.44) return at("quit");
    if (
      die < 0.56 &&
      able.some((each) => each.away === undefined && /^(?:note|home)-ask-input /.test(each.key))
    )
      return at("ask", {
        ai: pick(WALK_AI_KINDS),
        words: pick(WORDS[this.language]),
      });
    return withAi(this.oneOf(able, rng));
  }

  /** A control by its kind: one pressed often gives way to one the walk has hardly met. */
  private oneOf(able: readonly Control[], { next, pick }: Rng): Partial<Step> & { kind: Kind } {
    const kinds = [...new Set(able.map((each) => each.key))].toSorted();
    if (kinds.length === 0) return { kind: "escape" };
    // What just came up comes first, as it does for someone who opened it.
    const at = this.steps.at(-1)?.n ?? 0;
    const largeFocus =
      /^(?:sidebar-all|sidebar-search|sidebar-folder(?:-open)?|all-(?:open|card|filter|sort|search|view|folder)|palette-(?:search|item|group-more)|find-sources|mind-tab|document-tab|canvas-tab|home-tab|show-all-tabs|note-outline|deleted-heading)\b/;
    const weight = (key: string) => {
      const base =
        (at - (this.since.get(key) ?? at) < NEW_FOR ? 10 : 1) /
        (1 + (this.pressed.get(key) ?? 0) + (this.skippedCount.get(key) ?? 0) * 10) ** 2;
      return this.options.largeWeights && largeFocus.test(key) ? base * 3.5 : base;
    };
    let left = next() * kinds.reduce((sum, key) => sum + weight(key), 0);
    const key =
      kinds.find((each) => {
        left -= weight(each);
        return left <= 0;
      }) ?? "";
    const matching = able.filter((each) => each.key === key);
    const preferLargeItem =
      this.options.largeWeights &&
      matching.some((each) =>
        /Survey of the north quay|北码头勘查|Quarterly harbour ledger|季度港口台账|Confidential|保密|transcript|转写稿/i.test(
          each.name,
        ),
      );
    const pool =
      preferLargeItem && next() < 0.5
        ? matching.filter((each) =>
            /Survey of the north quay|北码头勘查|Quarterly harbour ledger|季度港口台账|Confidential|保密|transcript|转写稿/i.test(
              each.name,
            ),
          )
        : matching;
    const target = pick(pool);
    const nth = able
      .filter((each) => each.key === key && each.name === target.name)
      .indexOf(target);
    return { kind: next() < 0.05 ? "menu" : "press", key, name: target.name, nth };
  }

  private async pause(page: Page, ms: number): Promise<void> {
    this.stepOwnWaitMs += ms;
    await page.waitForTimeout(ms);
  }

  private describe(step: Step): string {
    const on = step.name ? `“${step.name}” (${step.key})` : (step.key ?? "");
    const line = {
      press: `press ${on}`,
      menu: `right-click ${on}`,
      ask: `ask AI (${step.ai ?? "words-only"}): “${step.words}”`,
      type: `type “${step.words}” in the Note`,
      erase: `erase ${step.size?.[0]} characters in the Note`,
      field: `type “${step.words}” in a field${step.enter ? ", then Enter" : ""}`,
      keys: `press ${step.words}`,
      escape: "press Escape",
      close: "press the open dialog's own way out",
      "close-tab": "close a tab",
      split: "split the window",
      resize: `make the window ${step.size?.join(" × ")}`,
      window: "open a second window",
      "shut-window": "close the second window",
      language: "change the language",
      theme: "change between light and dark",
      "undo-all": "undo to the start, then redo",
      wait: "wait until everything is done",
      quit: "quit and start again",
      "kb-move": `keyboard move (${step.words ?? "Tab"})`,
      "kb-activate": `keyboard activate (${step.words ?? "Enter"})`,
      "kb-menu": `keyboard open layer (${step.words ?? "ControlOrMeta+k"})`,
      "kb-escape": "keyboard Escape top layer",
      "kb-tab-trap": "keyboard check Tab is not trapped",
      "kb-type": `keyboard type “${step.words}”`,
    }[step.kind];
    return `${step.n}. ${line}${step.window ? " [window 2]" : ""}${step.hurries ? " (and go on at once)" : ""}`;
  }

  private async pressAt(page: Page, x: number, y: number, button: "left" | "right" = "left") {
    await page.mouse.move(x, y, { steps: 3 });
    await page.mouse.click(x, y, { button });
  }

  /** The control a step presses, scrolled to when it lies out of view. */
  private async onScreen(page: Page, step: Step): Promise<Control | undefined> {
    const find = (controls: readonly Control[]) => {
      const alike = controls.filter((each) => each.key === step.key && each.name === step.name);
      return alike[step.nth ?? 0] ?? alike[0] ?? controls.find((each) => each.key === step.key);
    };
    const target = find((await this.look(page)).controls);
    if (target?.away === undefined) return target;
    await page.evaluate(
      (away) => (globalThis as unknown as { walk: WalkInWindow }).walk.bring(away),
      target.away,
    );
    await this.pause(page, 200);
    const brought = find((await this.look(page)).controls);
    return brought?.away === undefined ? brought : undefined;
  }

  /** Puts the caret at the end of a line of a Note on the screen; its Note, or null with none there. */
  private async intoNote(page: Page, place: number): Promise<string | null> {
    const spot = await page.evaluate((at) => {
      const lines = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="mind-editor"][contenteditable="true"] > :is(p, h1, h2, h3)',
        ),
      ].flatMap((line) => {
        const box = line.getBoundingClientRect();
        const y = box.top + 10;
        const x = box.left + 4;
        const hit = document.elementFromPoint(x, y);
        return hit && line.contains(hit) ? [{ line, x, y }] : [];
      });
      const chosen = lines[Math.floor(at * lines.length)];
      if (!chosen) return null;
      const id = chosen.line.closest<HTMLElement>("[data-mind-id]")?.dataset.mindId ?? null;
      return { x: chosen.x, y: chosen.y, id };
    }, place);
    if (!spot?.id) return null;
    await this.pressAt(page, spot.x, spot.y);
    await page.keyboard.press("End");
    // The editor hears of a click a moment after it: nobody types within that moment.
    await this.pause(page, 150);
    const inside = await page.evaluate(
      (id) =>
        document.activeElement?.matches('[data-testid="mind-editor"]') === true &&
        document.activeElement.closest<HTMLElement>("[data-mind-id]")?.dataset.mindId === id &&
        document.querySelector('[data-testid="slash-menu"], [data-testid="cite-search"]') === null,
      spot.id,
    );
    return inside ? spot.id : null;
  }

  /** A Note's words; with `tablesAsOne`, a table is one character, as Backspace takes it. */
  private noteWords(page: Page, id: string, tablesAsOne = false): Promise<string | null> {
    return page.evaluate(
      ([mindId, asOne]) => {
        const dom = document.querySelector(
          `[data-mind-id="${mindId}"] [data-testid="mind-editor"]`,
        );
        const doc = (dom as unknown as { editor?: Editor } | null)?.editor?.state.doc;
        if (!doc) return null;
        const said = asOne
          ? doc.content.content
              .map((block) =>
                block.isLeaf || block.type.name === "table"
                  ? ""
                  : block.textBetween(0, block.content.size, "\n", "￼"),
              )
              .join("\n")
          : doc.textBetween(0, doc.content.size, "\n", "￼");
        return said.replace(/\u00a0/g, " ");
      },
      [id, tablesAsOne] as const,
    );
  }

  private caret(page: Page, id: string): Promise<string> {
    return page.evaluate((mindId) => {
      const dom = document.querySelector(`[data-mind-id="${mindId}"] [data-testid="mind-editor"]`);
      const now = (dom as unknown as { editor?: Editor } | null)?.editor?.state.selection;
      return now
        ? `at ${now.$from.parentOffset} of ${now.$from.parent.content.size} in a ${now.$from.parent.type.name}${now.empty ? "" : `, ${now.to - now.from} selected`}`
        : "nowhere";
    }, id);
  }

  /** Every change to a Note's words from here on, for a report; a non-breaking space shows as ~. */
  private hearChanges(page: Page, id: string): Promise<void> {
    return page.evaluate((mindId) => {
      const dom = document.querySelector(`[data-mind-id="${mindId}"] [data-testid="mind-editor"]`);
      const editor = (dom as unknown as { editor?: Editor } | null)?.editor;
      if (!editor) return;
      const heard: string[] = [];
      (globalThis as unknown as { heard: string[] }).heard = heard;
      const copies = document.querySelectorAll(`[data-mind-id="${mindId}"] .ProseMirror`).length;
      heard.push(`${copies} open, “${editor.state.doc.textContent.slice(0, 200)}”`);
      const hear: Parameters<typeof editor.on<"transaction">>[1] = ({ transaction }) => {
        if ((globalThis as unknown as { heard: string[] }).heard !== heard)
          editor.off("transaction", hear);
        else if (transaction.docChanged && heard.length < 80)
          heard.push(
            transaction.steps
              .map((each) => {
                const { from, to, slice } = each.toJSON() as Record<string, unknown>;
                return `${from}-${to} ${JSON.stringify(slice ?? "")}`;
              })
              .join(" + ")
              .slice(0, 200),
          );
      };
      editor.on("transaction", hear);
    }, id);
  }

  private async write(page: Page, step: Step): Promise<void> {
    const id = await this.intoNote(page, step.place ?? 0);
    if (!id) return;
    const typed = step.kind === "type" ? ` ${step.words}` : "";
    const before = await this.noteWords(page, id, !typed);
    if (before === null) return;
    const caret = await this.caret(page, id);
    const erased = step.size?.[0] ?? 0;
    await this.hearChanges(page, id);
    if (typed) await page.keyboard.type(typed);
    for (let at = 0; at < erased; at += 1) await page.keyboard.press("Backspace");
    // A meeting's notes are written under what the User types meanwhile.
    const grows = this.lately(/write-notes/);
    const right = (after: string) =>
      typed
        ? putIn(before, grows ? after.slice(0, before.length + typed.length) : after, typed)
        : takenOut(before, after, erased);
    let after = await this.noteWords(page, id, !typed);
    if (after === null || right(after)) return;
    this.stepOwnWaitMs += 500;
    await page.waitForTimeout(500);
    after = await this.noteWords(page, id, !typed);
    if (
      after === null ||
      right(after) ||
      this.last?.aiWorks ||
      this.last?.working.length ||
      this.steps.at(-2)?.hurries
    )
      return;
    const heard = await page.evaluate(() =>
      (globalThis as unknown as { heard?: string[] }).heard?.join("\n").replaceAll("\u00a0", "~"),
    );
    this.found({
      kind: typed ? "typed words are not in the Note as typed" : "erasing took other words",
      where: "note",
      text: `${typed || erased} ${caret}: ${difference(before, after)}\n${heard}`,
    });
  }

  /** Undo until nothing more goes back, then Redo to the end. */
  private async undoAll(page: Page, step: Step): Promise<void> {
    const id = await this.intoNote(page, step.place ?? 0);
    if (!id) return;
    // Words typed within half a second are undone together.
    await page.waitForTimeout(800);
    const before = (await this.noteWords(page, id)) ?? "";
    await page.keyboard.type(` ${WORDS[this.language][0]}`);
    const after = (await this.noteWords(page, id)) ?? "";
    if (!putIn(before, after, ` ${WORDS[this.language][0]}`)) return;
    // `least`: Redo takes as many presses as Undo did, as some change no words, a picture's size say.
    const all = async (keys: string, wanted: string, least = 0) => {
      let now = (await this.noteWords(page, id)) ?? "";
      let passed = now === wanted;
      let same = 0;
      let presses = 0;
      for (; presses < 80 && (same < 3 || presses < least); presses += 1) {
        await page.keyboard.press(keys);
        await page.waitForTimeout(30);
        const then = (await this.noteWords(page, id)) ?? "";
        same = then === now ? same + 1 : 0;
        now = then;
        passed ||= now === wanted;
      }
      return { passed, end: now, presses };
    };
    const back = await all("ControlOrMeta+z", before);
    const again = await all("ControlOrMeta+Shift+z", after, back.presses);
    if (this.last?.aiWorks || this.last?.working.length) return;
    if (!back.passed)
      this.found({
        kind: "Undo does not give the words back",
        where: "note",
        text: difference(before, back.end),
      });
    else if (!again.passed)
      this.found({
        kind: "Redo does not give the words back",
        where: "note",
        text: `${difference(after, again.end)} [${back.presses}/${again.presses}]`,
      });
  }

  /** Closes the dialog or menu on top, by Escape or its own button: it goes, or the walk says so. */
  private async leave(page: Page, step: Step): Promise<void> {
    const before = await this.look(page);
    const top = before.layers.at(-1);
    if (step.kind === "escape" || !top) {
      for (let at = 0; at < 3; at += 1) {
        await page.keyboard.press("Escape");
        if (!top) return;
        await this.pause(page, 350);
        const now = await this.look(page);
        if (now.layers.join() !== before.layers.join() || now.onTop !== before.onTop) return;
      }
      // What is remembered must be answered: a Linked folder that takes new files, a service asking.
      if (!top || /^(?:file-write|consent)-dialog/.test(top)) return;
      this.found({ kind: "Escape does not close it", where: top, text: "" });
      return;
    }
    const out = before.controls.find(
      (each) =>
        each.onTop &&
        each.away === undefined &&
        (/^(?:Close|Cancel|Done|Not now|关闭|取消|完成|以后再说|暂不)(?![a-z])/.test(each.name) ||
          /(?:-close|-cancel|-done) button$/.test(each.key)),
    );
    if (!out) return;
    this.said.push(`   (${out.name || out.key})`);
    await this.pressAt(page, out.x, out.y);
    await this.pause(page, 700);
    const now = await this.look(page);
    if (now.layers.join() === before.layers.join() && now.onTop === before.onTop)
      this.found({ kind: "its own button does not close it", where: top, text: out.name });
  }

  private async settled(page: Page): Promise<void> {
    const until = Date.now() + WORK_ENDS_WITHIN_MS;
    const recording = await page.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings()).some((each) => each.recordingSince !== null);
    });
    const working = async () => {
      const look = await this.look(page);
      // An export waits for the User's answer about its folder.
      const asks = look.layers.some((each) => each.startsWith("file-write-dialog"));
      const active = look.working.filter(
        (each) =>
          !(asks && each === "export-mind") &&
          // Documents wait to be read while a meeting records (#135).
          !(recording && each === "embedding-rebuild-notice"),
      );
      if (look.aiWorks) active.push("note-ask-stop");
      return active;
    };
    let left = await working();
    while (left.length > 0 && Date.now() < until) {
      await page.waitForTimeout(500);
      left = await working();
    }
    for (const each of left)
      this.found({ kind: "still says it is working", where: each, text: "" });
    const verifyStarted = Date.now();
    const shown = (await this.look(page)).notes;
    const saved = await savedNotes(page, Object.keys(shown));
    this.stepOwnWaitMs += Date.now() - verifyStarted;
    for (const [id, said] of Object.entries(shown))
      if (saved[id] !== undefined && saved[id] !== said)
        this.found({
          kind: "the Note on the screen is not the Note kept",
          where: "note",
          text: difference(said, saved[id] ?? ""),
        });
  }

  private async perform(step: Step): Promise<void> {
    const page = this.windowOf(step);
    // A window behind another draws nothing, so what stands at a place there stays where it was.
    if (page !== this.lastPage && this.windows().length > 1) {
      const own = await this.app.browserWindow(page);
      await own.evaluate((win) => {
        win.moveTop();
        win.focus();
      });
      // Sync words of the window we just switched back to only if an edit/AI step ran since it was
      // last inspected; if only read-only/window steps ran, leave the old snapshot so compareWords
      // still catches any unexplained text loss.
      const lastSeen = this.lookedAt.get(page) ?? 0;
      const still: readonly Kind[] = [
        "resize",
        "window",
        "shut-window",
        "language",
        "theme",
        "escape",
        "wait",
      ];
      const mayHaveChanged = this.steps.some(
        (each) => each.n > lastSeen && (!still.includes(each.kind) || each.ai !== undefined),
      );
      if (mayHaveChanged) {
        for (const [id, said] of Object.entries((await this.look(page)).notes))
          this.words.set(id, said);
      }
    }
    if (step.ai && (step.kind !== "field" || step.enter === true)) {
      const lang = await page.evaluate(() =>
        document.documentElement.lang === "zh-CN" ? "zh" : "en",
      );
      await writeWalkAiScenario(this.places.script, {
        kind: step.ai,
        seed: step.n,
        lang,
        ...(step.ai === "second-while-running" ? { delayMs: 900 } : {}),
        ...(step.ai === "stop" ? { delayMs: 2500 } : {}),
      });
    } else if (!this.last?.aiWorks) {
      await clearOwnAiScenario(this.places.script);
    }
    switch (step.kind) {
      case "ask": {
        const controls = (await this.look(page)).controls;
        const input =
          controls.find(
            (each) => each.away === undefined && each.key.startsWith("note-ask-input "),
          ) ??
          controls.find(
            (each) => each.away === undefined && each.key.startsWith("home-ask-input "),
          );
        if (!input) return;
        await this.pressAt(page, input.x, input.y);
        await page.keyboard.type(
          step.words ?? WORDS[this.language][0] ?? "Update the harbour note",
        );
        await page.keyboard.press("Enter");
        if (step.ai === "fail-halfway") this.expectedFailHalfway.start();
        const stop = page.getByTestId("note-ask-stop").first();
        if (step.ai === "second-while-running") {
          await stop.waitFor({ state: "visible", timeout: 4_000 }).catch(() => undefined);
          const again = (await this.look(page)).controls.find(
            (each) => each.away === undefined && each.key.startsWith("note-ask-input "),
          );
          if (again) {
            const lang = await page.evaluate(() =>
              document.documentElement.lang === "zh-CN" ? "zh-CN" : "en",
            );
            await this.pressAt(page, again.x, again.y);
            await page.keyboard.type(WORDS[lang][1] ?? "Follow up on the harbour");
            await page.keyboard.press("Enter");
          }
          if (!step.hurries) {
            await expect(page.getByTestId("note-ask-stop"))
              .toHaveCount(0, { timeout: 25_000 })
              .catch(() => undefined);
          }
          return;
        }
        if (step.ai === "stop") {
          await stop.waitFor({ state: "visible", timeout: 4_000 }).catch(() => undefined);
          await page.waitForTimeout(250);
          if (await stop.isVisible().catch(() => false)) {
            this.pressed.set(
              "note-ask-stop button",
              (this.pressed.get("note-ask-stop button") ?? 0) + 1,
            );
            await stop.click().catch(() => undefined);
          }
          if (!step.hurries) {
            await expect(page.getByTestId("note-ask-stop"))
              .toHaveCount(0, { timeout: 10_000 })
              .catch(() => undefined);
          }
          return;
        }
        if (!step.hurries) {
          await stop.waitFor({ state: "visible", timeout: 1_500 }).catch(() => undefined);
          await expect(page.getByTestId("note-ask-stop"))
            .toHaveCount(0, { timeout: 25_000 })
            .catch(() => undefined);
        }
        return;
      }
      case "press":
      case "menu": {
        const target = await this.onScreen(page, step);
        if (!target || LEAVES_THE_TEST.test(`${target.key} ${target.name}`)) return;
        const testId = target.key.split(" ")[0] ?? "";
        const skipReason = this.options.skipControls?.get(testId);
        if (skipReason) {
          this.skipped.push({
            step: step.n,
            key: target.key,
            name: target.name,
            reason: skipReason,
          });
          this.skippedCount.set(target.key, (this.skippedCount.get(target.key) ?? 0) + 1);
          this.said.push(`   (skipped moved control: ${target.key} — ${skipReason})`);
          return;
        }
        this.pressed.set(target.key, (this.pressed.get(target.key) ?? 0) + 1);
        // A new check judges a sentence as it reads by then.
        if (/^(?:note-check|claim-check-again) /.test(target.key)) this.judged.clear();
        await this.pressAt(page, target.x, target.y, step.kind === "menu" ? "right" : "left");
        if (step.ai === "fail-halfway") this.expectedFailHalfway.start();
        if (step.ai && !step.hurries) {
          const stop = page.getByTestId("note-ask-stop").first();
          await stop.waitFor({ state: "visible", timeout: 1_500 }).catch(() => undefined);
          await expect(page.getByTestId("note-ask-stop"))
            .toHaveCount(0, { timeout: 25_000 })
            .catch(() => undefined);
        }
        return;
      }
      case "type":
      case "erase":
        return this.write(page, step);
      case "field": {
        const fields = (await this.look(page)).controls.filter(
          (each) => each.field && each.away === undefined,
        );
        const target = fields[Math.floor((step.place ?? 0) * fields.length)];
        if (!target) return;
        if (step.enter) step.key = target.key;
        await this.pressAt(page, target.x, target.y);
        await page.keyboard.type(step.words ?? "");
        if (step.enter) {
          await page.keyboard.press("Enter");
          if (
            step.ai === "fail-halfway" &&
            /(?:^|-)(?:ask|column|followup)-input\b/.test(target.key)
          ) {
            this.expectedFailHalfway.start();
          }
        }
        return;
      }
      case "keys":
        return page.keyboard.press(step.words ?? "Tab");
      case "escape":
      case "close":
        return this.leave(page, step);
      case "close-tab":
        return page.keyboard.press("ControlOrMeta+w");
      case "split":
        return page.keyboard.press("ControlOrMeta+Alt+\\");
      case "resize": {
        const [width, height] = step.size ?? [1280, 760];
        const own = await this.app.browserWindow(page);
        return own.evaluate((win, to) => win.setContentSize(to.width, to.height), {
          width,
          height,
        });
      }
      case "window": {
        const opened = this.app.waitForEvent("window", { timeout: 15_000 }).catch(() => null);
        await this.app.evaluate(({ Menu }) =>
          Menu.getApplicationMenu()?.getMenuItemById("window.new")?.click(),
        );
        await (await opened)?.getByTestId("plus-menu").waitFor({ timeout: 15_000 });
        this.openedSecondWindow = true;
        return;
      }
      case "shut-window": {
        const second = this.windows()[1];
        if (!second) return;
        const own = await this.app.browserWindow(second);
        await own.evaluate((win) => win.close());
        await expect.poll(() => second.isClosed(), { timeout: 5_000 }).toBe(true);
        return;
      }
      case "language":
      case "theme":
        return page.evaluate(async (what) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const { lang, dataset } = document.documentElement;
          if (what === "theme")
            await core.updateSettings({
              device: { appearance: dataset.theme === "dark" ? "light" : "dark" },
            });
          else await core.updateSettings({ user: { language: lang === "zh-CN" ? "en" : "zh-CN" } });
        }, step.kind);
      case "undo-all":
        return this.undoAll(page, step);
      case "wait":
        return this.settled(page);
      case "quit":
        return this.restart();
      case "kb-move": {
        const focused = await inspectFocus(page);
        const key = step.words ?? "Tab";
        // Arrow keys do not move focus off document.body when nothing is focused yet; press Tab to enter.
        const actualKey = focused.onBody && key.startsWith("Arrow") ? "Tab" : key;
        step.key = focused.key;
        await page.keyboard.press(actualKey);
        // Electron passes through document.body once when Tab wraps from the last stop to the first.
        if (actualKey === "Tab" || actualKey === "Shift+Tab") {
          const after = await inspectFocus(page);
          if (after.onBody) await page.keyboard.press(actualKey);
        }
        return;
      }
      case "kb-activate": {
        const focused = await inspectFocus(page);
        if (focused.onBody) {
          await page.keyboard.press("Tab");
          return;
        }
        if (LEAVES_THE_TEST.test(`${focused.testId} ${focused.name}`)) {
          await page.keyboard.press("Tab");
          return;
        }
        step.key = focused.key;
        if (/^(?:note-check|claim-check-again)$/.test(focused.testId)) this.judged.clear();
        const key = step.words ?? "Enter";
        // On text inputs/editors, Space only inserts a character; use Enter to submit or Tab onward.
        const isTextField =
          focused.tag === "input" || focused.tag === "textarea" || focused.role === "textbox";
        const pressedKey = isTextField && key === "Space" ? "Tab" : key;
        await page.keyboard.press(pressedKey);
        if (
          step.ai === "fail-halfway" &&
          pressedKey !== "Tab" &&
          /(?:^|-)(?:ask|column)-(?:input|send)\b|(?:^|-)ask-(?:again|try-again|starter|resend|edit-send|rerun)\b|send-again|claim-fix|claim-ask-agent|badge-ask-agent-all/.test(
            focused.testId,
          )
        ) {
          this.expectedFailHalfway.start();
        }
        if (pressedKey === "Tab") {
          const after = await inspectFocus(page);
          if (after.onBody) await page.keyboard.press("Tab");
        }
        return;
      }
      case "kb-menu": {
        const menuKey = step.words ?? "ControlOrMeta+k";
        if (menuKey === "Shift+F10") {
          const beforeMenu = await inspectFocus(page);
          if (beforeMenu.onBody) await page.keyboard.press("Tab");
        }
        const openerKey = await page.evaluate(() => {
          for (const old of document.querySelectorAll("[data-walk-opener]")) {
            old.removeAttribute("data-walk-opener");
          }
          const active = document.activeElement as HTMLElement | null;
          if (!active || active === document.body || active === document.documentElement) {
            return "";
          }
          active.setAttribute("data-walk-opener", "1");
          return active.closest("[data-testid]")?.getAttribute("data-testid") ?? active.tagName;
        });
        if (openerKey) this.kbLayerOpener.set(page, openerKey);
        await page.keyboard.press(menuKey);
        return;
      }
      case "kb-escape": {
        const before = await this.look(page);
        if (before.layers.length === 0) {
          await page.keyboard.press("Escape");
          return;
        }
        await page.keyboard.press("Escape");
        await this.pause(page, 350);
        const after = await this.look(page);
        if (before.layers.length >= 2 && after.layers.length < before.layers.length - 1) {
          this.found({
            kind: "Escape closed more than the top layer",
            where: before.layers.at(-1) ?? "layer",
            text: `layers dropped from ${before.layers.length} to ${after.layers.length}`,
          });
        }
        if (after.layers.length < before.layers.length && after.layers.length === 0) {
          const openerCheck = await page.evaluate(() => {
            const opener = document.querySelector<HTMLElement>("[data-walk-opener]");
            if (!opener) return null;
            opener.removeAttribute("data-walk-opener");
            const visible =
              opener.isConnected &&
              opener.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
              !opener.closest("[inert]");
            if (!visible) return null;
            const active = document.activeElement as HTMLElement | null;
            const returned =
              active === opener ||
              (active !== null && (opener.contains(active) || active.contains(opener)));
            const activeName =
              active?.closest("[data-testid]")?.getAttribute("data-testid") ??
              active?.tagName.toLowerCase() ??
              "none";
            const openerName =
              opener.closest("[data-testid]")?.getAttribute("data-testid") ??
              opener.tagName.toLowerCase();
            return { returned, openerName, activeName };
          });
          if (openerCheck && !openerCheck.returned) {
            this.found({
              kind: "Escape did not return focus to opener",
              where: openerCheck.openerName,
              text: `focus landed on ${openerCheck.activeName} instead of ${openerCheck.openerName}`,
            });
          }
        }
        return;
      }
      case "kb-tab-trap": {
        const before = await this.look(page);
        if (before.layers.some((each) => /dialog/i.test(each))) return;
        const inEditor = await page.evaluate(
          () => (document.activeElement as HTMLElement | null)?.isContentEditable === true,
        );
        if (inEditor) return;
        const visited = new Set<string>();
        for (let i = 0; i < 6; i += 1) {
          await page.keyboard.press("Tab");
          const now = await inspectFocus(page);
          if (now.inModal || now.testId === "mind-editor") return;
          visited.add(now.key);
        }
        if (visited.size <= 2) {
          this.found({
            kind: "Tab trapped outside a dialog",
            where: [...visited].join(" <-> "),
            text: `6 Tab presses stayed within ${visited.size} control(s)`,
          });
        }
        return;
      }
      case "kb-type": {
        const isEditable = await page.evaluate(() => {
          const active = document.activeElement as HTMLElement | null;
          if (!active) return false;
          return (
            active.isContentEditable ||
            active.tagName === "TEXTAREA" ||
            (active.tagName === "INPUT" &&
              !/^(?:checkbox|radio|button|submit|range|color|file)$/i.test(
                (active as HTMLInputElement).type,
              ))
          );
        });
        if (!isEditable) {
          await page.keyboard.press("Tab");
          return;
        }
        await page.keyboard.type(step.words ?? WORDS[this.language][0] ?? "harbour");
        return;
      }
    }
  }

  async restart(): Promise<void> {
    const shownIds = new Set<string>();
    for (const page of this.windows()) {
      await this.settled(page);
      const look = await this.look(page);
      this.compareWords(look, null);
      for (const id of Object.keys(look.notes)) shownIds.add(id);
    }
    const page = this.windows()[0];
    if (page) {
      let all = await savedNotes(page);
      const settling =
        Boolean(this.last?.aiWorks || this.last?.working.length) ||
        (Boolean(this.steps.at(-2)?.hurries) &&
          this.lately(/undo|redo|put-back|proposal|change-|write-notes|agent-notes/));
      let stoodStill = false;
      if (settling && offscreenChangesNeedingSettle(all, shownIds, this.words).length > 0) {
        for (let at = 0; at < 6; at += 1) {
          await page.waitForTimeout(500);
          const next = await savedNotes(page);
          const keys = new Set([...Object.keys(all), ...Object.keys(next)]);
          const same = [...keys].every(
            (id) => shownIds.has(id) || (all[id] ?? "") === (next[id] ?? ""),
          );
          all = next;
          if (same) {
            stoodStill = true;
            break;
          }
        }
      }
      for (const { kept, said } of settleOffscreenBeforeQuit({
        stored: all,
        shownIds,
        words: this.words,
        settling,
        stoodStill,
      })) {
        this.found({
          kind: "a Note's words changed off the screen before quit",
          where: "note",
          text: difference(kept, said),
        });
      }
    }
    await this.quit();
    await this.start();
  }

  async quit(): Promise<void> {
    await Promise.all(this.pending.splice(0));
    // A native <select> popup menu left open on macOS can block app.close(); dismiss it first.
    for (const page of this.windows()) {
      const selectOpen =
        this.steps.at(-1)?.key?.endsWith(" select") === true ||
        (await Promise.race([
          page.evaluate(() => document.activeElement?.tagName === "SELECT").catch(() => false),
          new Promise<false>((done) => setTimeout(() => done(false), 500)),
        ]));
      if (selectOpen) {
        await Promise.race([
          page.keyboard.press("Escape").catch(() => undefined),
          new Promise<void>((done) => setTimeout(done, 500)),
        ]);
        await Promise.race([
          page
            .evaluate(() => {
              if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
            })
            .catch(() => undefined),
          new Promise<void>((done) => setTimeout(done, 500)),
        ]);
      }
    }
    const closed = await Promise.race([
      this.app.close().then(() => true),
      new Promise<false>((late) => setTimeout(() => late(false), 20_000)),
    ]);
    if (!closed) {
      const tail = this.log().split("\n").slice(-20).join("\n");
      this.found({ kind: "the app does not quit", where: "app", text: tail });
      this.app.process().kill("SIGKILL");
    }
  }

  private async take(step: Step): Promise<void> {
    this.steps.push(step);
    const described = this.describe(step);
    this.said.push(described);
    this.stepOwnWaitMs = 0;
    const beforePage = this.windows()[step.window % Math.max(1, this.windows().length)];
    if (beforePage) {
      await beforePage
        .evaluate(() => (globalThis as unknown as { walk?: WalkInWindow }).walk?.resetFreeze())
        .catch(() => undefined);
    }
    const started = Date.now();
    try {
      await inTime(this.perform(step), 90_000, "The step did not end in 90 seconds.");
      const rawMs = Date.now() - started;
      const page = this.windowOf(step);
      const freezeMs = await page
        .evaluate(() => (globalThis as unknown as { walk?: WalkInWindow }).walk?.readFreeze() ?? 0)
        .catch(() => 0);
      if (!step.hurries) {
        await page
          .waitForFunction(
            () =>
              ((
                globalThis as { incarnamindTestHooks?: TestHooks }
              ).incarnamindTestHooks?.motionRunning() ?? 0) === 0,
            undefined,
            { timeout: 1_500 },
          )
          .catch(() => undefined);
        await page.waitForTimeout(120);
      }
      await this.judge(page, step);
      const answerMs = Math.max(0, rawMs - this.stepOwnWaitMs);
      const ipcMs = this.lastLookMs;
      const interactive = !NON_INTERACTIVE_KINDS.has(step.kind) && !step.ai;
      const slow =
        (interactive && answerMs > stepLimitMs(step)) ||
        freezeMs > FREEZE_LIMIT_MS ||
        ipcMs > FREEZE_LIMIT_MS;
      this.timings.push({
        step: step.n,
        kind: step.kind,
        detail: described,
        answerMs,
        ipcMs,
        freezeMs,
        slow,
      });
    } catch (error) {
      await this.recover(error);
    }
  }

  /** The app is gone or stuck: says so, and walks on from a fresh start. */
  private async recover(error: unknown): Promise<void> {
    const ended = describeEarlyExit(this.places.data);
    const words = error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error);
    // A press may close the window it was in, or reload the page under a question.
    const passing = /has been closed|context was destroyed|no window|Object has been destroyed/;
    if (ended) this.found({ kind: "the app ended", where: "app", text: ended });
    else if (!passing.test(words))
      this.found({ kind: "a step failed", where: "walk", text: words });
    if (!ended && this.windows().length > 0 && !/did not (?:end|answer)/.test(words)) return;
    if (ended) await this.start();
    else await this.restart().catch(() => this.start());
  }

  /** Runs `steps` random steps and leaves the app running for inspection or clean/killed exit. */
  async walkOnly(seed: number, steps: number): Promise<void> {
    await this.start();
    const ensureWindowStep = this.options.ensureSecondWindow
      ? Math.max(1, Math.floor(steps * 0.75))
      : -1;
    for (let n = 1; n <= steps; n += 1) {
      const rng = random(seed * 100_003 + n);
      this.last ??= await this.look(this.windows()[0] as Page);
      const nextStep =
        n === ensureWindowStep && !this.openedSecondWindow && this.windows().length === 1
          ? { n, kind: "window" as const, window: 0, hurries: false, place: 0.5 }
          : this.decide(rng, n, this.last);
      await this.take(nextStep);
    }
  }

  async random(seed: number, steps: number): Promise<void> {
    await this.walkOnly(seed, steps);
    this.steps.push({ n: steps + 1, kind: "quit", window: 0, hurries: false });
    this.said.push(`${steps + 1}. wait until everything is done, quit and start again`);
    const page = this.windows()[0];
    if (page) await this.settled(page);
    await this.restart();
    await this.quit();
    console.log(`  ${this.name}: ${steps} steps, slowest answer ${this.slowest} ms`);
  }

  /** The same steps again, until the fault is there: how many it took, or null. */
  async again(steps: readonly Step[], wanted: string): Promise<number | null> {
    try {
      await this.start();
      for (const [at, step] of steps.entries()) {
        await this.take(step);
        if (this.faults.has(wanted)) return at + 1;
      }
      if (/restart|still says|not the Note kept|before quit/.test(wanted)) {
        const page = this.windows()[0];
        if (page) await this.settled(page);
        await this.restart();
      }
      return this.faults.has(wanted) ? steps.length : null;
    } finally {
      await this.quit().catch(() => undefined);
    }
  }
}

/** Where two texts part: a few words before, and what each goes on with. */
export function difference(was: string, is: string): string {
  let at = 0;
  while (at < was.length && was[at] === is[at]) at += 1;
  const from = Math.max(0, at - 30);
  return `at ${at} of ${was.length}: was “${was.slice(from, at + 60)}”, is “${is.slice(from, at + 60)}” (${is.length})`;
}

export async function inTime<T>(work: Promise<T>, ms: number, words: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(words)), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The fewest of the last steps, from a fresh start, that still show the fault. */
export async function shorten(
  walk: Walk,
  key: string,
  fault: Fault,
  replay: (steps: readonly Step[], key: string) => Promise<boolean>,
  until: number,
): Promise<string[]> {
  const upTo = walk.steps.filter((each) => each.n <= fault.step);
  let steps: Step[] = [];
  for (const length of [1, 3, 8, 20, 60]) {
    if (Date.now() > until || steps.length > 0) break;
    const tail = upTo.slice(-length);
    if (await replay(tail, key)) steps = tail;
  }
  for (let at = steps.length - 2; at >= 0 && Date.now() < until; at -= 1) {
    const fewer: Step[] = steps.toSpliced(at, 1);
    if (await replay(fewer, key)) steps = fewer;
  }
  const kept = new Set(steps.map((each) => each.n));
  return walk.said.filter((line) => kept.has(Number(/^\d+/.exec(line)?.[0])));
}

const medianOf = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
};

/** Aggregates per-kind median, slowest answer, and longest unresponsive gap from a walk's timings. */
export function summarizeTimings(timings: readonly StepTiming[]): KindTimingSummary[] {
  const byKind = new Map<Kind, StepTiming[]>();
  for (const item of timings) {
    const list = byKind.get(item.kind) ?? [];
    list.push(item);
    byKind.set(item.kind, list);
  }
  return [...byKind.entries()]
    .map(([kind, items]) => ({
      kind,
      count: items.length,
      medianMs: medianOf(items.map((each) => each.answerMs)),
      slowestAnswerMs: Math.max(...items.map((each) => each.answerMs)),
      longestUnresponsiveMs: Math.max(...items.map((each) => Math.max(each.freezeMs, each.ipcMs))),
      slowCount: items.filter((each) => each.slow).length,
    }))
    .sort(
      (a, b) =>
        b.longestUnresponsiveMs - a.longestUnresponsiveMs || b.slowestAnswerMs - a.slowestAnswerMs,
    );
}

/** Formats per-kind timing stats for a large walk side-by-side with the same seed on small. */
export function formatTimingComparison(
  large: readonly KindTimingSummary[],
  small: readonly KindTimingSummary[] | null,
): string {
  const smallByKind = new Map((small ?? []).map((row) => [row.kind, row]));
  const kinds = [...new Set([...large.map((r) => r.kind), ...(small ?? []).map((r) => r.kind)])];
  const largeByKind = new Map(large.map((row) => [row.kind, row]));
  const cell = (row: KindTimingSummary | undefined) =>
    row
      ? `n=${row.count} med=${row.medianMs}ms max=${row.slowestAnswerMs}ms freeze=${row.longestUnresponsiveMs}ms`
      : "-";
  const lines = [
    "Kind            | Large (med / slowest / max-unresponsive)               | Small (med / slowest / max-unresponsive)",
    "----------------+--------------------------------------------------------+-----------------------------------------",
  ];
  for (const kind of kinds) {
    lines.push(
      `${kind.padEnd(15)} | ${cell(largeByKind.get(kind)).padEnd(54)} | ${cell(smallByKind.get(kind))}`,
    );
  }
  return lines.join("\n");
}
