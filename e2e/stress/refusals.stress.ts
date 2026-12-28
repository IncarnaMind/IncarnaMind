import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { copyFile, mkdir, realpath, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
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
import { createFakeCalendars } from "../../tests/helpers/fakeCalendars";
import { buildPdf } from "../../tests/helpers/pdf";
import { random } from "../../tests/helpers/random";
import { openFromAllByKey } from "../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkNote,
  createDataFolder,
  describeEarlyExit,
  firstTranscriptLine,
  launchApp,
  mindNode,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  stopMeeting,
  transcriptSaved,
} from "../app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  seedCitedNoteFromOutside,
} from "../ownAiStandIn";
import {
  armRefusals,
  checkScreenMatchesCore,
  disarmRefusals,
  dismissErrorNotices,
  installRefusalInterceptor,
  RAW_TECHNICAL_TEXT,
  REFUSAL_ERROR_RE,
  type RefusedCall,
  readVisibleProblems,
  refusalStats,
  typedStillPresent,
  type VisibleProblem,
} from "./refusalHarness";

/*
 * A seeded random User whose saves and IPC calls are refused with real SQLite and OS errors:
 * full disk, locked database, readonly database, EACCES, EBUSY, ENOSPC — both before the call
 * runs and after it ran (save landed, answer lost). Kept separate from `walk.stress.ts`.
 *
 *   gh workflow run stress.yml --ref <branch> -f suite=refusals -f seed=1 -f seeds=16 -f steps=120
 */

type Language = "en" | "zh-CN";
type Rng = ReturnType<typeof random>;

const SEEDS = (process.env.REFUSAL_SEEDS || "1").split(",").map(Number);
const STEPS = Number(process.env.REFUSAL_STEPS || 120);
const REFUSAL_RATE = Number(process.env.REFUSAL_RATE || 0.45);
const BG_REFUSAL_RATE = Number(process.env.REFUSAL_BG_RATE || 0.15);
const CLEAN_CHECK_EVERY = Number(process.env.REFUSAL_CLEAN_EVERY || 18);
const languageOf = (seed: number): Language => (seed % 4 < 2 ? "en" : "zh-CN");

const ANSWERS_WITHIN_MS = process.platform === "win32" ? 4_000 : 2_000;
const WORK_ENDS_WITHIN_MS = 45_000;
const NEW_FOR = 6;

const LEAVES_THE_TEST =
  /sign.?in|sign.?up|log.?in|install|download|update-(?:now|restart)|relaunch|restart|open-?in-?(?:app|word|browser|finder)|show-?in-?(?:folder|finder)|connect-(?:agent|ai|provider)|登录|安装|下载|重新启动|重启|在.*(?:中|里)打开|访达|资源管理器/i;

const WORDS: Record<Language, readonly string[]> = {
  en: [
    "Harbour note alpha",
    "budget stays under cap",
    "north quay check",
    "Tuesday review draft",
    "dredger schedule",
    "pier lighting plan",
  ],
  "zh-CN": [
    "港口备忘甲",
    "预算控制在上限内",
    "北码头核查",
    "周二评审草稿",
    "疏浚排期",
    "码头照明方案",
  ],
};

const KEYS = [
  "ControlOrMeta+z",
  "ControlOrMeta+Shift+z",
  "ControlOrMeta+t",
  "ControlOrMeta+k",
  "ControlOrMeta+f",
  "ControlOrMeta+,",
  "ControlOrMeta+\\",
  "ControlOrMeta+Shift+n",
  "Control+Tab",
  "ControlOrMeta+1",
  "ControlOrMeta+2",
  "Tab",
  "Enter",
  "F2",
] as const;

type Kind =
  | "press"
  | "menu"
  | "type"
  | "erase"
  | "field"
  | "keys"
  | "escape"
  | "close"
  | "close-tab"
  | "settings"
  | "wait";

interface Step {
  n: number;
  kind: Kind;
  window: number;
  hurries: boolean;
  key?: string;
  name?: string;
  nth?: number;
  words?: string;
  enter?: boolean;
  place?: number;
  size?: [number, number];
}

interface Control {
  key: string;
  name: string;
  x: number;
  y: number;
  away?: number;
  field: boolean;
  tab: boolean;
  onTop: boolean;
}

interface Wrong {
  kind: string;
  where: string;
  text: string;
}

interface Look {
  controls: Control[];
  wrong: Wrong[];
  layers: string[];
  onTop: string;
  working: string[];
  notes: Record<string, string>;
  aiWorks: boolean;
}

interface Fault extends Wrong {
  step: number;
  said: string[];
  refused: RefusedCall[];
  picture: string;
}

interface RefusalLookInWindow {
  look(): Look;
  bring(away: number): void;
}

/** Installed in each window: reads controls, layers, Notes, and language/raw-text issues. */
function installRefusalLook(strings: [string, string, string][]): void {
  const LAYERS =
    'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [popover]:popover-open';
  const CONTROLS =
    'button, a[href], input, textarea, select, summary, [role="button"], [role^="menuitem"], [role="option"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="treeitem"], [role="link"]';
  const OWN =
    '[contenteditable="true"], [data-testid="mind-editor"], iframe, canvas, svg, .katex, .docx-view, .textLayer, [data-testid="viewer-sheet"], [data-testid="viewer-slides"], [data-testid="viewer-text"], [data-testid="viewer-web"], [data-testid="transcript-line"], [data-testid="version-note-readonly"]';
  const RECORDS =
    '[data-testid^="meeting-foot"], [data-testid^="meeting-sheet"], [data-testid^="mind-tab"]';

  const han = /\p{Script=Han}/u;
  const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
    return { left, top, right, bottom };
  };
  const reach = (element: Element) => {
    const { left, top, right, bottom } = shownBox(element);
    if (right - left < 4 || bottom - top < 4) return null;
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
      if (element.contains(hit) || (label && label.control === element)) return { x, y };
    }
    return null;
  };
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

  const keys = new Set(strings.map((each) => each[2]));

  const look = (): Look => {
    const wrong: Wrong[] = [];
    const say = (kind: string, element: Element, text = words(element)) =>
      wrong.push({ kind, where: named(element), text });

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
      if (off) continue;
      const at = reach(element);
      if (!at && !scrollerOf(element)) continue;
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
        (/^(?:Done|Transcript|转写稿)$/.test(said) &&
          /^(?:mind-tab|document-tab|tab-title|tab-rename|note-ask-note-chip|palette-item|home-recent-open|row-text|show-all-tabs-row|all-open|all-card)$/.test(
            named(element),
          )) ||
        named(element) === "mind-style-font-option-label" ||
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
      const own = element.getBoundingClientRect();
      // Screen-reader-only live announcements keep the words spoken when they were announced.
      if ((own.width <= 2 || own.height <= 2) && element.closest('[role="status"]')) continue;
      for (const each of element.childNodes) {
        if (each.nodeType === Node.TEXT_NODE && /[\p{L}\p{N}]/u.test(each.textContent ?? "")) {
          spoken(element, each.textContent ?? "");
        }
      }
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
    for (const dom of document.querySelectorAll<HTMLElement>('[data-testid="mind-editor"]')) {
      const editor = (dom as unknown as { editor?: Editor }).editor;
      const id = dom.closest<HTMLElement>("[data-mind-id]")?.dataset.mindId;
      if (!editor || !id || !seen(dom)) continue;
      const { doc } = editor.state;
      notes[id] = doc.textBetween(0, doc.content.size, "\n", "￼").replace(/\u00a0/g, " ");
    }

    return {
      controls,
      wrong,
      layers: layers.map((each) => `${named(each)} ${each.getAttribute("role") ?? "dialog"}`),
      onTop: layers.at(-1)?.innerText ?? "",
      working: [...working],
      notes,
      aiWorks: document.querySelector('[data-testid="note-ask-stop"]') !== null,
    };
  };

  (globalThis as unknown as { refusalWalk: RefusalLookInWindow }).refusalWalk = { look, bring };
}

const KEPT_AS_WRITTEN =
  /^(?:meetings\.transcript\.name|folder\.untitled|mind\.untitled|memos\.title|mindSource\.fileLine|share\.page\.shared|checkRecord\.|meetings\.foot\.writeNotesR|aiStatement\.)/;
const NAMES: readonly string[] = ["Zoom", "Google Calendar"];
const STRINGS = (Object.keys(en) as (keyof typeof en)[])
  .filter((key) => !KEPT_AS_WRITTEN.test(key) && !NAMES.includes(en[key]))
  .filter((key) => en[key] !== en["mind.untitled"])
  .map((key) => [en[key], zhCN[key], key]);

const schema = getSchema(noteExtensions());
const spaced = (text: string) => text.replace(/\u00a0/g, " ");

const REFUSED = new RegExp(
  [
    en["error.mind.notFound"],
    "NotFoundError|InvalidInputError|ConflictError|ConsentNeededError|LocalModeError|deleted permanently|Failed to load resource: the server responded with a status of 404 \\(Not Found\\)",
    REFUSAL_ERROR_RE.source,
    ...[en, zhCN].flatMap((said) => [
      said["noteAsk.noAi"],
      said["transcript.addToNote.failed"],
      said["meetings.mark.noNote"],
      ...[said["noteAsk.paused.localMode"], said["noteAsk.paused.off"]].map(
        (each) => each.split(/[“「]/)[0],
      ),
      said["noteAsk.paused.consent.one"].replace("{agent}", "").trim(),
      `${said["error.calendar.localMode"].split("{service}")[0]}[^:：]+[:：].*(?:is on|已开启)`,
    ]),
  ].join("|"),
);

async function savedNotes(window: Page): Promise<Record<string, string>> {
  const states = await window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const ids = (await core.listMinds()).map((each) => each.id);
    const contents = await core.readMindContents(ids);
    return contents.map((each) => [each.mindId, Array.from(each.state)] as const);
  });
  return Object.fromEntries(
    states.map(([id, state]) => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Uint8Array.from(state));
      const root = yXmlFragmentToProseMirrorRootNode(
        doc.getXmlFragment(MIND_CONTENT_FIELD),
        schema,
      );
      return [id, spaced(root.textBetween(0, root.content.size, "\n", "￼"))];
    }),
  );
}

function putIn(before: string, after: string, typed: string): boolean {
  if (after.length !== before.length + typed.length) return false;
  let same = 0;
  while (same < before.length && before[same] === after[same]) same += 1;
  for (let at = Math.max(0, same - typed.length); at <= same; at += 1)
    if (before.slice(0, at) + typed + before.slice(at) === after) return true;
  return false;
}

interface Places {
  data: string;
  sources: string;
  home: string;
  bin: string;
  script: string;
  out: string;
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

const calendarsOf = () => {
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

async function launch(places: Places) {
  const { app, window } = await launchApp(places.data, {
    home: places.home,
    ownAi: await installOwnAiDriverShim(places.bin),
    systemCalendar: CALENDAR,
    calendars: places.calendars,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: places.script },
  });
  await app.evaluate(
    ({ dialog, shell, app: electronApp }, { sources, out, calendars }) => {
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

const CONTENT = {
  en: {
    brief: "Harbour brief",
    second: "Quay maintenance",
    folderA: "Harbour Ops",
    folderB: "Quay Logs",
    sure: "The harbour opens at six. The harbour closes at noon. Ships wait outside at night.",
    cited: "A contingency of 4% is held for weather delays",
    ask: "When does the harbour open?",
  },
  "zh-CN": {
    brief: "港口简报",
    second: "码头维护",
    folderA: "港务运营",
    folderB: "码头记录",
    sure: "港口六点开放。港口中午关闭。船只夜间在港外等候。",
    cited: "为天气延误预留了4%的应急费用",
    ask: "港口几点开放？",
  },
} as const;

async function makeNote(
  window: Page,
  title: string,
  blocks: Y.XmlElement[],
  folderId?: string,
): Promise<string> {
  const doc = new Y.Doc();
  doc.getXmlFragment(MIND_CONTENT_FIELD).push(blocks);
  return window.evaluate(
    async ([name, update, folder]) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const mind = await core.createMind({ title: name, ...(folder ? { folderId: folder } : {}) });
      await core.applyMindUpdate(mind.id, new Uint8Array(update));
      await core.closeMind(mind.id);
      return mind.id;
    },
    [title, Array.from(Y.encodeStateAsUpdate(doc)), folderId ?? null] as const,
  );
}

/** Seeds a small realistic Library with Folders, Notes, Documents, Citations and a Meeting. */
async function makeLibrary(places: Places, language: Language): Promise<void> {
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
    ]),
  );
  for (const name of ["Regional Revenue.xlsx", "Coastal Flood Risk Review.docx"]) {
    await copyFile(join(formats, name), join(sources, name));
  }

  const { app, window } = await launch(places);
  await setLanguage(window, language);
  await acceptPlainTextKeys(window);
  await connectOwnAiStandIn(window);
  await addDocuments(
    window,
    [
      "Costs.md",
      "Harbour guide.pdf",
      "Regional Revenue.xlsx",
      "Coastal Flood Risk Review.docx",
    ].map((name) => join(sources, name)),
  );
  const folderAId = await window.evaluate(
    async ([folder, nameA, nameB]) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.setOutputLocation(folder);
      await core.connectCalendar("mac");
      await core.connectCalendar("google");
      const a = await core.createLibraryGroup({ name: nameA, description: "" });
      await core.createLibraryGroup({ name: nameB, description: "" });
      return a.id;
    },
    [places.out, say.folderA, say.folderB] as const,
  );

  const id = () => ({ id: crypto.randomUUID() });
  const paragraph = (text: string) => mindNode("paragraph", id(), [text]);
  const heading = (text: string) => mindNode("heading", { ...id(), level: 2 }, [text]);

  await makeNote(window, say.second, [heading(say.second), paragraph(say.sure)], folderAId);
  const brief = await makeNote(
    window,
    say.brief,
    [heading(say.brief), paragraph(say.sure)],
    folderAId,
  );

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
  await window.keyboard.press("Escape");
  await askNoteOwnAi(window, say.ask, { forceConversation: true });

  await recordMeeting(window);
  await firstTranscriptLine(window);
  await stopMeeting(window);
  await transcriptSaved(window);
  await app.close();
}

const plain = (text: string) => text.replace(/[0-9a-f-]{16,}|\d+/g, "#").slice(0, 90);
const signature = ({ kind, where, text }: Wrong) =>
  `${kind} | ${where}${where === "note" ? "" : ` | ${plain(text)}`}`;

class RefusalWalk {
  readonly faults = new Map<string, Fault>();
  readonly steps: Step[] = [];
  readonly said: string[] = [];
  readonly pressed = new Map<string, number>();
  private app!: ElectronApplication;
  private last: Look | null = null;
  private since = new Map<string, number>();
  private logRead = 0;
  private slowest = 0;
  private pending: Promise<unknown>[] = [];
  private currentRefused: RefusedCall[] = [];
  private lastSavedNotes: Record<string, string> | null = null;
  private restartCount = 0;
  private hadSaveRefusal = false;

  constructor(
    private readonly places: Places,
    private readonly language: Language,
    private readonly seed: number,
    private readonly name: string,
    private readonly pictures: string,
  ) {}

  async start(): Promise<void> {
    const { app, window } = await launch(this.places);
    this.app = app;
    this.last = null;
    const wrapped = await installRefusalInterceptor(app, this.seed * 7919 + this.restartCount);
    expect(wrapped).toBeGreaterThan(50);
    this.restartCount += 1;
    app.on("window", (page) => this.listen(page));
    this.listen(window);
    this.logRead = this.log().length;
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

  private found(wrong: Wrong, refused: RefusedCall[] = this.currentRefused): void {
    const key = signature(wrong);
    if (this.faults.has(key)) return;
    const step = this.steps.at(-1)?.n ?? 0;
    const picture = join(this.pictures, `${this.name}-${this.faults.size}.png`);
    this.faults.set(key, {
      ...wrong,
      text: wrong.text.slice(0, 2000),
      step,
      said: this.said.slice(-30),
      refused: [...refused],
      picture,
    });
    console.log(`✗ ${this.name}, step ${step}: ${key}`);
    const page = this.windows()[0];
    if (page)
      this.pending.push(page.screenshot({ path: picture, timeout: 5_000 }).catch(() => undefined));
  }

  private async look(page: Page): Promise<Look> {
    const from = Date.now();
    const answered = page.evaluate(async () => {
      await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.getSettings();
      return (globalThis as unknown as { refusalWalk?: unknown }).refusalWalk !== undefined;
    });
    const has = await inTime(answered, 60_000, "The window did not answer for a minute.");
    const took = Date.now() - from;
    this.slowest = Math.max(this.slowest, took);
    if (took > ANSWERS_WITHIN_MS)
      this.found({ kind: "the window did not answer", where: "window", text: `for ${took} ms` });
    if (!has) await page.evaluate(installRefusalLook, STRINGS as [string, string, string][]);
    return page.evaluate(() =>
      (globalThis as unknown as { refusalWalk: RefusalLookInWindow }).refusalWalk.look(),
    );
  }

  private async pressAt(page: Page, x: number, y: number, button: "left" | "right" = "left") {
    await page.mouse.move(x, y, { steps: 2 });
    await page.mouse.click(x, y, { button });
  }

  private async onScreen(page: Page, step: Step): Promise<Control | undefined> {
    const find = (controls: readonly Control[]) => {
      const alike = controls.filter((each) => each.key === step.key && each.name === step.name);
      return alike[step.nth ?? 0] ?? alike[0] ?? controls.find((each) => each.key === step.key);
    };
    const target = find((await this.look(page)).controls);
    if (target?.away === undefined) return target;
    await page.evaluate(
      (away) =>
        (globalThis as unknown as { refusalWalk: RefusalLookInWindow }).refusalWalk.bring(away),
      target.away,
    );
    await page.waitForTimeout(200);
    const brought = find((await this.look(page)).controls);
    return brought?.away === undefined ? brought : undefined;
  }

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
    await page.waitForTimeout(150);
    const inside = await page.evaluate(
      (id) =>
        document.activeElement?.matches('[data-testid="mind-editor"]') === true &&
        document.activeElement.closest<HTMLElement>("[data-mind-id]")?.dataset.mindId === id &&
        document.querySelector('[data-testid="slash-menu"], [data-testid="cite-search"]') === null,
      spot.id,
    );
    return inside ? spot.id : null;
  }

  private noteWords(page: Page, id: string): Promise<string | null> {
    return page.evaluate((mindId) => {
      const dom = document.querySelector(`[data-mind-id="${mindId}"] [data-testid="mind-editor"]`);
      const doc = (dom as unknown as { editor?: Editor } | null)?.editor?.state.doc;
      if (!doc) return null;
      return doc.textBetween(0, doc.content.size, "\n", "￼").replace(/\u00a0/g, " ");
    }, id);
  }

  private async leave(page: Page, step: Step): Promise<void> {
    const before = await this.look(page);
    const top = before.layers.at(-1);
    if (step.kind === "escape" || !top) {
      for (let at = 0; at < 3; at += 1) {
        await page.keyboard.press("Escape");
        if (!top) return;
        await page.waitForTimeout(350);
        const now = await this.look(page);
        if (now.layers.join() !== before.layers.join() || now.onTop !== before.onTop) return;
      }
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
    await this.pressAt(page, out.x, out.y);
    await page.waitForTimeout(700);
    const now = await this.look(page);
    if (now.layers.join() === before.layers.join() && now.onTop === before.onTop)
      this.found({ kind: "its own button does not close it", where: top, text: out.name });
  }

  private async perform(
    page: Page,
    step: Step,
    arm: () => Promise<void>,
  ): Promise<{
    typedInNote?: { id: string; before: string; typed: string };
    typedInField?: { words: string; fieldKey: string };
  }> {
    switch (step.kind) {
      case "press":
      case "menu": {
        const target = await this.onScreen(page, step);
        if (!target || LEAVES_THE_TEST.test(`${target.key} ${target.name}`)) return {};
        this.pressed.set(target.key, (this.pressed.get(target.key) ?? 0) + 1);
        await arm();
        await this.pressAt(page, target.x, target.y, step.kind === "menu" ? "right" : "left");
        return {};
      }
      case "type": {
        const id = await this.intoNote(page, step.place ?? 0);
        if (!id) return {};
        const typed = ` ${step.words ?? ""}`;
        const before = await this.noteWords(page, id);
        if (before === null) return {};
        await arm();
        await page.keyboard.type(typed);
        return { typedInNote: { id, before, typed } };
      }
      case "erase": {
        const id = await this.intoNote(page, step.place ?? 0);
        if (!id) return {};
        const count = step.size?.[0] ?? 3;
        await arm();
        for (let i = 0; i < count; i += 1) await page.keyboard.press("Backspace");
        return {};
      }
      case "field": {
        const fields = (await this.look(page)).controls.filter(
          (each) => each.field && each.away === undefined,
        );
        const target = fields[Math.floor((step.place ?? 0) * fields.length)];
        if (!target || !step.words) return {};
        await arm();
        await this.pressAt(page, target.x, target.y);
        await page.keyboard.type(step.words);
        if (step.enter) await page.keyboard.press("Enter");
        return { typedInField: { words: step.words, fieldKey: target.key } };
      }
      case "keys":
        await arm();
        await page.keyboard.press(step.words ?? "Tab");
        return {};
      case "settings":
        await arm();
        await page.keyboard.press("ControlOrMeta+,");
        return {};
      case "escape":
      case "close":
        await this.leave(page, step);
        return {};
      case "close-tab":
        await arm();
        await page.keyboard.press("ControlOrMeta+w");
        return {};
      case "wait":
        await page.waitForTimeout(500);
        return {};
    }
  }

  private decide(rng: Rng, n: number, look: Look): Step {
    const { next, pick } = rng;
    const step: Step = { n, kind: "press", window: 0, hurries: next() < 0.15, place: next() };
    const at = (kind: Kind, more: Partial<Step> = {}): Step => ({ ...step, kind, ...more });
    const able = look.controls.filter((each) => !LEAVES_THE_TEST.test(`${each.key} ${each.name}`));
    const die = next();

    if (look.layers.length > 0) {
      const fresh = able.some((each) => each.onTop && !this.pressed.has(each.key));
      const leaves = fresh ? 0.04 : 0.28;
      if (die < leaves) return at(die < leaves * 0.6 ? "escape" : "close");
      if (die < 0.88) {
        const onTop = able.filter((each) => each.onTop);
        if (onTop.length > 0) return { ...step, ...this.oneOf(onTop, rng) };
      }
    }

    if (die < 0.14) return at("type", { words: pick(WORDS[this.language]) });
    if (die < 0.18) return at("erase", { size: [1 + Math.floor(next() * 8), 0] });
    if (die < 0.28 && look.controls.some((each) => each.field && each.away === undefined))
      return at("field", { words: pick(WORDS[this.language]), enter: next() < 0.75 });
    if (die < 0.34) return at("settings");
    if (die < 0.4) return at("keys", { words: pick(KEYS) });
    if (die < 0.43) return at("escape");
    if (die < 0.45) return at("close-tab");
    if (die < 0.47) return at("wait");
    return { ...step, ...this.oneOf(able, rng) };
  }

  private oneOf(able: readonly Control[], { next, pick }: Rng): Partial<Step> & { kind: Kind } {
    const kinds = [...new Set(able.map((each) => each.key))].toSorted();
    if (kinds.length === 0) return { kind: "escape" };
    const at = this.steps.at(-1)?.n ?? 0;
    const weight = (key: string) =>
      (at - (this.since.get(key) ?? at) < NEW_FOR ? 10 : 1) /
      (1 + (this.pressed.get(key) ?? 0)) ** 2;
    let left = next() * kinds.reduce((sum, key) => sum + weight(key), 0);
    const key =
      kinds.find((each) => {
        left -= weight(each);
        return left <= 0;
      }) ?? "";
    const target = pick(able.filter((each) => each.key === key));
    const nth = able
      .filter((each) => each.key === key && each.name === target.name)
      .indexOf(target);
    return { kind: next() < 0.08 ? "menu" : "press", key, name: target.name, nth };
  }

  private describe(step: Step): string {
    const on = step.name ? `“${step.name}” (${step.key})` : (step.key ?? "");
    const line = {
      press: `press ${on}`,
      menu: `right-click ${on}`,
      type: `type “${step.words}” in the Note`,
      erase: `erase ${step.size?.[0]} characters in the Note`,
      field: `type “${step.words}” in a field${step.enter ? ", then Enter" : ""}`,
      keys: `press ${step.words}`,
      settings: "open Settings",
      escape: "press Escape",
      close: "press the open dialog's own way out",
      "close-tab": "close a tab",
      wait: "wait briefly",
    }[step.kind];
    return `${step.n}. ${line}${step.hurries ? " (hurry)" : ""}`;
  }

  private async take(step: Step): Promise<void> {
    this.steps.push(step);
    this.said.push(this.describe(step));
    const page = this.windowOf(step);
    this.currentRefused = [];

    // Dismiss stale dismissible error notices before the step so each refusal is judged cleanly.
    await dismissErrorNotices(page);
    await page.waitForTimeout(50);
    const beforeProblems = await readVisibleProblems(page);
    const beforeLayers = this.last?.layers ?? [];
    const logBefore = this.log().length;

    const arm = () => armRefusals(this.app, { rate: REFUSAL_RATE, bgRate: BG_REFUSAL_RATE });
    try {
      const outcome = await inTime(
        this.perform(page, step, arm),
        60_000,
        "The step did not end in 60 seconds.",
      );
      await page.waitForTimeout(step.hurries ? 180 : 350);
      const refused = await disarmRefusals(this.app);
      this.currentRefused = refused;

      if (refused.length > 0) {
        const tag = refused.map((r) => `${r.method}[${r.timing}:${r.errorId}]`).join(", ");
        this.said[this.said.length - 1] += ` -> refused: ${tag}`;
      }

      // Let React flush error notices / inline problem lines after IPC rejection.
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
      await page.waitForTimeout(200);

      await this.judgeRefusalStep(
        page,
        step,
        outcome,
        refused,
        beforeProblems,
        beforeLayers,
        logBefore,
      );
    } catch (error) {
      await disarmRefusals(this.app).catch(() => undefined);
      await this.recover(error);
    }
  }

  private async judgeRefusalStep(
    page: Page,
    step: Step,
    outcome: {
      typedInNote?: { id: string; before: string; typed: string };
      typedInField?: { words: string; fieldKey: string };
    },
    refused: RefusedCall[],
    beforeProblems: VisibleProblem[],
    beforeLayers: string[],
    logBefore: number,
  ): Promise<void> {
    let now = await this.look(page);
    let afterProblems = await readVisibleProblems(page);

    // Give async error notices one more tick if a non-background call was refused and nothing showed yet.
    // Treat listVersions as user-asked when opening the version list, cancelCheck when pressing a
    // Stop/Cancel control (otherwise it is releaseHold cleanup), and planMindCheck /
    // planContradictionCheck when pressing an action that actually starts a check (clicking a
    // findings badge like "3 need a look" only opens the popover and triggers background planning).
    const openedVersions = /(?:version-chip|tab-menu-versions|document-versions)/.test(
      step.key ?? "",
    );
    const pressedStop = /(?:stop|cancel)/i.test(`${step.key ?? ""} ${step.name ?? ""}`);
    const triggeredCheck =
      /(?:check-menu|contradiction|claim-check|checks-added-check|palette-item)/.test(
        step.key ?? "",
      ) ||
      ((step.key?.includes("note-check") ?? false) &&
        /^(?:Check|核对)$/.test((step.name ?? "").trim()));
    const isBgCall = (r: RefusedCall) =>
      r.background ||
      (r.method === "listVersions" && !openedVersions) ||
      (r.method === "cancelCheck" && !pressedStop) ||
      (r.method === "changeLayout" && (step.key?.includes("file-health-look") ?? false)) ||
      ((r.method === "planMindCheck" || r.method === "planContradictionCheck") && !triggeredCheck);
    const userRefused = refused.filter((r) => !isBgCall(r));
    const bgRefused = refused.filter(isBgCall);
    const newProblem = (list: VisibleProblem[]) => {
      // Compare multiset counts so a second identical problem (e.g. split pane viewer-problem) counts.
      const beforeCounts = new Map<string, number>();
      for (const p of beforeProblems) {
        const k = `${p.where}|${p.text}`;
        beforeCounts.set(k, (beforeCounts.get(k) ?? 0) + 1);
      }
      const added: VisibleProblem[] = [];
      for (const p of list) {
        const k = `${p.where}|${p.text}`;
        const left = beforeCounts.get(k) ?? 0;
        if (left > 0) beforeCounts.set(k, left - 1);
        else added.push(p);
      }
      return added;
    };
    const questionCameBack = (look: Look) =>
      look.layers.some(
        (layer) =>
          /^(?:consent|file-write)-dialog/.test(layer) &&
          (beforeLayers.includes(layer) || !beforeLayers.includes(layer)),
      );

    if (userRefused.length > 0 && newProblem(afterProblems).length === 0) {
      for (let wait = 0; wait < 6 && newProblem(afterProblems).length === 0; wait += 1) {
        await page.waitForTimeout(200);
        afterProblems = await readVisibleProblems(page);
      }
      now = await this.look(page);
    }

    // Check Requirement 2a: every visible problem/notice has no raw technical text.
    for (const p of afterProblems) {
      const bad = RAW_TECHNICAL_TEXT.exec(p.text) ?? RAW_TECHNICAL_TEXT.exec(p.fullText);
      if (bad) {
        this.found(
          {
            kind: "raw technical text in problem message",
            where: p.where,
            text: `matched “${bad[0]}” in “${p.fullText.slice(0, 300)}”`,
          },
          refused,
        );
      }
    }

    // Check Requirement 2a: language & not-words-for-a-person faults from `look()`.
    const firstWrong = now.wrong.filter((w) => !this.faults.has(signature(w)));
    if (firstWrong.length > 0) {
      await page.waitForTimeout(600);
      const again = await this.look(page);
      const still = new Set(again.wrong.map(signature));
      for (const w of firstWrong) if (still.has(signature(w))) this.found(w, refused);
      now = again;
    }

    // Check Requirement 2a: when a non-background call was refused, something on screen says so.
    if (userRefused.length > 0) {
      const added = newProblem(afterProblems);
      const hasUnsaved = afterProblems.some((p) => p.where === "unsaved-notice");
      // Retrying an action or toggling a switch that already shows its own problem line keeps that line visible.
      const inPlacePress =
        /(?:note-column-edit-save|note-column-edit|note-column-discard|note-column-send-now|claim-matches-page|claim-search-web|meeting-line-keep-recording|make-new-version|copilot-copy-code|connect-many-copy|model-default-chatModel|mind-style-font|mind-style-size|mind-style-line|own-ask-answers)\b/i.test(
          step.key ?? "",
        );
      const retriedVisibleProblem =
        afterProblems.length > 0 &&
        (/(?:retry|problem|switch|refresh|change-location|output-location-change|export-save-to-change|version-bar-compare|version-row|checks-added-check|choice-menu|notes-export-start|meeting-sheet-screen|meeting-start-record|agent-disconnect)\b/i.test(
          step.key ?? "",
        ) ||
          inPlacePress ||
          /^(?:Try again|重试)$/i.test(step.name ?? "") ||
          step.key?.includes("settings-nav-") ||
          step.key?.includes("meetings-route-change"));
      const inPlaceMethods = new Set([
        "answerInNote",
        "editHeldInNote",
        "discardInNote",
        "sendNowInNote",
        "confirmCheckQuote",
        "askInNote",
        "keepRecordingAfterCall",
        "makeNewVersion",
        "updateSettings",
        "getMindStyle",
        "setMindStyle",
      ]);
      if (
        inPlacePress &&
        userRefused.every((r) => inPlaceMethods.has(r.method)) &&
        afterProblems.length > 0 &&
        afterProblems.every((p) => p.where === "error-notice")
      ) {
        this.found(
          {
            kind: "in-place press fell back to global error-notice",
            where: step.key ?? "",
            text: `step: ${this.said.at(-1) ?? ""}; refused: ${userRefused.map((r) => r.method).join(",")}`,
          },
          refused,
        );
      }
      // If only applyMindUpdate was refused and every open Note already caught up in core,
      // `onRecovered` rightly cleared the save notice once the edit landed.
      let mindAlreadySynced = false;
      if (added.length === 0 && userRefused.every((r) => r.method === "applyMindUpdate")) {
        const savedNow = await savedNotes(page);
        mindAlreadySynced = Object.entries(now.notes).every(
          ([id, shown]) => savedNow[id] === undefined || savedNow[id] === shown,
        );
      }
      // A background backoff retry of `applyMindUpdate` from an earlier edit deliberately does not
      // re-pop a notice the User (or harness) already dismissed until a new edit fails.
      const backgroundSaveRetry =
        added.length === 0 &&
        userRefused.every((r) => r.method === "applyMindUpdate") &&
        this.hadSaveRefusal &&
        outcome.typedInNote === undefined &&
        step.kind !== "erase" &&
        step.kind !== "keys" &&
        step.kind !== "type" &&
        !/(?:undo|redo|put-in-note|apply|accept|reject|claim|toolbar|editor|format|insert)/i.test(
          step.key ?? "",
        );
      if (userRefused.some((r) => r.method === "applyMindUpdate")) this.hadSaveRefusal = true;
      // An "after" refusal on connectCalendar or resumeMeeting ran the real action and switched the UI to connected/live.
      const afterTransitioned =
        userRefused.every(
          (r) =>
            r.timing === "after" &&
            (r.method === "connectCalendar" || r.method === "resumeMeeting"),
        ) &&
        ((step.key?.includes("calendar-connect") ?? false) ||
          (step.key?.includes("meeting-sheet-resume") ?? false));
      const hasAnyNewOrQuestion =
        added.length > 0 ||
        retriedVisibleProblem ||
        mindAlreadySynced ||
        backgroundSaveRetry ||
        afterTransitioned ||
        (hasUnsaved && userRefused.some((r) => r.method === "applyMindUpdate")) ||
        (questionCameBack(now) && afterProblems.length > 0);
      if (!hasAnyNewOrQuestion) {
        this.found(
          {
            kind: "refused call said nothing on screen",
            where: userRefused.map((r) => `${r.method}(${r.timing})`).join(","),
            text: `step: ${this.said.at(-1) ?? ""}; visible problems: ${JSON.stringify(afterProblems.map((p) => `${p.where}: ${p.text.slice(0, 80)}`))}`,
          },
          refused,
        );
      }
    }

    // Check Requirement 4: background-only refusal may stay quiet ONLY if the app log has a line.
    const log = this.log();
    if (log.length < this.logRead) this.logRead = 0;
    const newLog = log.slice(Math.min(logBefore, log.length));
    if (
      userRefused.length === 0 &&
      bgRefused.length > 0 &&
      newProblem(afterProblems).length === 0
    ) {
      const hasLine = newLog
        .split("\n")
        .some(
          (line) =>
            /^\S+ (?:ERROR|WARN) /.test(line) ||
            REFUSAL_ERROR_RE.test(line) ||
            bgRefused.some((r) => line.includes(r.method)),
        );
      if (!hasLine) {
        this.found(
          {
            kind: "background read failed silently without logging",
            where: bgRefused.map((r) => `${r.method}(${r.timing})`).join(","),
            text: `step: ${this.said.at(-1) ?? ""}`,
          },
          refused,
        );
      }
    }

    // Check Requirement 2b: when a call was refused while typing in a Note or field, typed text stays or is offered again.
    if (userRefused.length > 0 && outcome.typedInNote) {
      const { id, before, typed } = outcome.typedInNote;
      const after = await this.noteWords(page, id);
      if (after !== null && !putIn(before, after, typed)) {
        const offered = await typedStillPresent(page, typed);
        if (!offered) {
          this.found(
            {
              kind: "typed words lost on refused Note save",
              where: "note",
              text: `typed “${typed.trim()}”, refused ${userRefused.map((r) => r.method).join(",")}`,
            },
            refused,
          );
        }
      }
    }
    if (userRefused.length > 0 && outcome.typedInField) {
      // Only require the field's text to remain when the field's own submit/save mutation was
      // refused (not passive reads or post-navigation work after an ask prompt already succeeded).
      const isAskInput = /(?:home-ask-input|note-ask-input)/.test(outcome.typedInField.fieldKey);
      const submitRefused = userRefused.filter((r) =>
        isAskInput
          ? /^(?:askInNote|createMind|sendMessage|addNoteConversation)$/.test(r.method)
          : !/^(?:get|list|read|count|search|preview|checkWord|openMind|selectNoteConversation|typedInNote)/.test(
              r.method,
            ),
      );
      if (submitRefused.length > 0) {
        let still = await typedStillPresent(page, outcome.typedInField.words);
        // InlineName closes on Enter and keeps the refused draft so reopening rename (F2) restores it.
        const isInlineRename =
          step.enter &&
          /(?:sidebar-conversation|sidebar-folder|home-folder-card|tab-rename|version-rename|rename)/.test(
            outcome.typedInField.fieldKey,
          );
        if (!still && isInlineRename) {
          if (outcome.typedInField.fieldKey.includes("version-bar-rename")) {
            await page
              .getByTestId("version-bar-rename")
              .first()
              .click({ timeout: 1_500 })
              .catch(() => undefined);
          } else {
            await page.keyboard.press("F2");
          }
          await page.waitForTimeout(150);
          still = await typedStillPresent(page, outcome.typedInField.words);
          await page.keyboard.press("Escape");
          await page.waitForTimeout(100);
        }
        if (!still) {
          this.found(
            {
              kind: "typed field text lost on refused save",
              where: `${outcome.typedInField.fieldKey}:${submitRefused.map((r) => r.method).join(",")}`,
              text: `typed “${outcome.typedInField.words}” (${step.enter ? "with Enter" : "no Enter"})`,
            },
            refused,
          );
        }
      }
    }

    // Check app log for unexpected errors when nothing was refused.
    if (refused.length === 0) {
      const sliceLines = log.slice(this.logRead).split("\n");
      // A refused IPC call from an earlier step can flush its `Error: core:<method>` notice log
      // a step or two later after other log lines. Real uncaught errors never have that exact form.
      const sawRefusalEarlier = REFUSAL_ERROR_RE.test(log.slice(0, this.logRead));
      let sawRefusalError = sawRefusalEarlier;
      for (const line of sliceLines) {
        if (REFUSAL_ERROR_RE.test(line)) {
          sawRefusalError = true;
          continue;
        }
        if (
          /^\S+ (?:ERROR|WARN) /.test(line) &&
          !REFUSED.test(line) &&
          !(sawRefusalError && /window\.uncaught kind=error error="Error: core:\w+"/.test(line)) &&
          !line.includes("agents.ownCheckEnded") &&
          !line.includes("agents.ownAiConversation.ended") &&
          !line.includes("Refused a call from an unknown page")
        ) {
          this.found({
            kind: "an error in the app's log",
            where: line.split(/ +/)[2] ?? "",
            text: line.split(/ +/).slice(3).join(" "),
          });
        }
      }
    }
    this.logRead = log.length;

    const at = this.steps.at(-1)?.n ?? 0;
    this.since = new Map(
      now.controls.map((each) => [
        each.key,
        this.since.get(each.key) ?? (this.last ? at : -NEW_FOR),
      ]),
    );
    this.last = now;
  }

  /**
   * Requirement 3: with refusals OFF, settle in-flight work, verify screen === core (names,
   * Folders, ticks, settings, Note text), verify Undo/Redo of a landed change works, and optionally
   * close & reopen the app and verify equality again.
   */
  private async verifyCleanState(withRestart: boolean): Promise<void> {
    await disarmRefusals(this.app);
    this.currentRefused = [];
    const page = this.windows()[0];
    if (!page) return;

    // Close any open modal/dialog first? No: first check any visible settings switches on screen!
    // If unsaved-notice is shown from earlier refused Note saves, press Try again with refusals OFF.
    const tryAgain = page.getByTestId("unsaved-try-again");
    if ((await tryAgain.count().catch(() => 0)) > 0) {
      await tryAgain
        .first()
        .click({ timeout: 2_000 })
        .catch(() => undefined);
      await page.waitForTimeout(800);
      if (
        (await page
          .getByTestId("unsaved-notice")
          .count()
          .catch(() => 0)) > 0
      ) {
        this.found({
          kind: "unsaved notice did not clear when Try again ran with refusals off",
          where: "unsaved-notice",
          text: (await page.getByTestId("unsaved-notice").first().textContent()) ?? "",
        });
      }
    }

    // Wait for running work to settle (capped so a refused background task never stalls the walk).
    const until = Date.now() + Math.min(WORK_ENDS_WITHIN_MS, 15_000);
    let working = (await this.look(page)).working;
    while (working.length > 0 && Date.now() < until) {
      const look = await this.look(page);
      const asks = look.layers.some((each) => each.startsWith("file-write-dialog"));
      working = look.working.filter((each) => !(asks && each === "export-mind"));
      if (working.length === 0) break;
      await page.waitForTimeout(500);
    }

    // Allow automatic save/library retries (up to 15 s max backoff) to land with refusals OFF.
    let saved = await savedNotes(page);
    let mismatches = await checkScreenMatchesCore(page, saved);
    const settleUntil = Date.now() + 16_500;
    while (mismatches.length > 0 && Date.now() < settleUntil) {
      await page.waitForTimeout(350);
      saved = await savedNotes(page);
      mismatches = await checkScreenMatchesCore(page, saved);
    }
    for (const m of mismatches) {
      this.found({
        kind: `screen differs from core (${m.area})`,
        where: m.area,
        text: m.detail,
      });
    }

    // Verify no open dialog is stuck and unclosable by Escape (native <select> popups take an extra Escape).
    for (let i = 0; i < 4; i += 1) {
      const look = await this.look(page);
      const top = look.layers.at(-1);
      if (!top) break;
      if (/^(?:file-write|consent)-dialog/.test(top)) {
        const deny = look.controls.find(
          (c) =>
            c.onTop &&
            c.away === undefined &&
            /cancel|deny|no|取消|拒绝|否/i.test(`${c.key} ${c.name}`),
        );
        if (deny) await this.pressAt(page, deny.x, deny.y);
        else break;
        await page.waitForTimeout(350);
      } else {
        let closed = false;
        for (let tries = 0; tries < 3; tries += 1) {
          await page.keyboard.press("Escape");
          await page.waitForTimeout(300);
          const check = await this.look(page);
          if (check.layers.join() !== look.layers.join() || check.onTop !== look.onTop) {
            closed = true;
            break;
          }
        }
        if (closed) continue;
      }
      const after = await this.look(page);
      if (after.layers.join() === look.layers.join() && after.onTop === look.onTop) {
        this.found({ kind: "dialog stayed stuck and could not be closed", where: top, text: "" });
        break;
      }
    }

    // Verify Undo + Redo of a landed Note change works with refusals OFF.
    await this.verifyUndoWorks(page);

    const savedBeforeRestart = await savedNotes(page);
    this.lastSavedNotes = savedBeforeRestart;

    if (!withRestart) return;

    await this.quit();
    await this.start();
    const reopened = this.windows()[0];
    if (!reopened) return;
    await reopened.waitForTimeout(800);
    const savedAfterRestart = await savedNotes(reopened);

    for (const [id, before] of Object.entries(savedBeforeRestart)) {
      const after = savedAfterRestart[id];
      if (after === undefined) {
        // An empty untitled Note from a new tab is discarded on close/restart by design.
        if (before.trim() !== "") {
          this.found({
            kind: "a Note disappeared after restart",
            where: "note",
            text: `Note ${id} (${before.length} chars) missing after restart`,
          });
        }
      } else if (after !== before) {
        this.found({
          kind: "a Note changed after restart",
          where: "note",
          text: `Note ${id}: before (${before.length} chars) != after (${after.length} chars)`,
        });
      }
    }

    const postMismatches = await checkScreenMatchesCore(reopened, savedAfterRestart);
    for (const m of postMismatches) {
      this.found({
        kind: `screen differs from core after restart (${m.area})`,
        where: m.area,
        text: m.detail,
      });
    }
    this.last = await this.look(reopened);
  }

  private async verifyUndoWorks(page: Page): Promise<void> {
    const id = await this.intoNote(page, 0);
    if (!id) return;
    await page.waitForTimeout(850);
    const before = await this.noteWords(page, id);
    if (before === null) return;
    const probe = this.language === "zh-CN" ? " 撤销验证" : " undo-probe";
    // Insert as one atomic edit so slow runners never split it across Y.UndoManager's 500 ms captureTimeout.
    await page.keyboard.insertText(probe);
    await page.waitForTimeout(450);
    const afterType = await this.noteWords(page, id);
    if (afterType === null || !putIn(before, afterType, probe)) return;

    // Confirm the landed change reached core before undoing it.
    const savedAfterType = (await savedNotes(page))[id];
    if (savedAfterType !== afterType) {
      this.found({
        kind: "change with refusals off did not land in core",
        where: "note",
        text: `Note ${id}: screen (${afterType.length} chars) != core (${savedAfterType?.length ?? 0} chars)`,
      });
      return;
    }

    await page.keyboard.press("ControlOrMeta+z");
    await page.waitForTimeout(450);
    const afterUndo = await this.noteWords(page, id);
    const savedAfterUndo = (await savedNotes(page))[id];
    if (afterUndo !== before || savedAfterUndo !== before) {
      this.found({
        kind: "Undo of landed change did not restore Note",
        where: "note",
        text: `expected ${before.length} chars, screen=${afterUndo?.length ?? -1}, core=${savedAfterUndo?.length ?? -1}`,
      });
      return;
    }

    await page.keyboard.press("ControlOrMeta+Shift+z");
    await page.waitForTimeout(450);
    const afterRedo = await this.noteWords(page, id);
    const savedAfterRedo = (await savedNotes(page))[id];
    if (afterRedo !== afterType || savedAfterRedo !== afterType) {
      this.found({
        kind: "Redo of landed change did not restore Note",
        where: "note",
        text: `expected ${afterType.length} chars, screen=${afterRedo?.length ?? -1}, core=${savedAfterRedo?.length ?? -1}`,
      });
    }
  }

  private async recover(error: unknown): Promise<void> {
    const ended = describeEarlyExit(this.places.data);
    const words = error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error);
    const passing = /has been closed|context was destroyed|no window|Object has been destroyed/;
    if (ended) this.found({ kind: "the app ended", where: "app", text: ended });
    else if (!passing.test(words))
      this.found({ kind: "a step failed", where: "walk", text: words });
    if (!ended && this.windows().length > 0 && !/did not (?:end|answer)/.test(words)) return;
    if (ended) await this.start();
    else {
      await this.quit().catch(() => undefined);
      await this.start();
    }
  }

  async quit(): Promise<void> {
    await disarmRefusals(this.app).catch(() => undefined);
    await Promise.all(this.pending.splice(0));
    const closed = await Promise.race([
      this.app.close().then(() => true),
      new Promise<false>((late) => setTimeout(() => late(false), 20_000)),
    ]);
    if (!closed) {
      this.found({ kind: "the app does not quit", where: "app", text: "" });
      this.app.process().kill("SIGKILL");
    }
  }

  async run(steps: number) {
    await this.start();
    let cleanIndex = 0;
    for (let n = 1; n <= steps; n += 1) {
      const rng = random(this.seed * 100_003 + n);
      const page = this.windows()[0];
      if (!page) {
        await this.start();
        continue;
      }
      this.last ??= await this.look(page);
      await this.take(this.decide(rng, n, this.last));

      if (n % CLEAN_CHECK_EVERY === 0 && n < steps) {
        cleanIndex += 1;
        await this.verifyCleanState(cleanIndex % 2 === 0);
      }
    }

    const statsBeforeEnd = await refusalStats(this.app);
    await this.verifyCleanState(true);
    await this.quit();
    console.log(
      `  ${this.name}: ${steps} steps, refused ${statsBeforeEnd.totalRefused}/${statsBeforeEnd.totalCalls} (before=${statsBeforeEnd.beforeCount}, after=${statsBeforeEnd.afterCount}), slowest ${this.slowest} ms, savedNotes=${Object.keys(this.lastSavedNotes ?? {}).length}`,
    );
    return statsBeforeEnd;
  }
}

async function inTime<T>(work: Promise<T>, ms: number, words: string): Promise<T> {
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

for (const seed of SEEDS) {
  const language = languageOf(seed);
  test(`refusals ${seed} (${language}, ${STEPS} steps)`, async () => {
    test.setTimeout(15 * 60_000 + STEPS * 5_000);
    const [data, sources, home, bin, script, out, kept] = await Promise.all(
      Array.from({ length: 7 }, async () => realpath(await createDataFolder())),
    );
    if (!data || !sources || !home || !bin || !script || !out || !kept)
      throw new Error("No folder.");
    const fake = await createFakeCalendars(calendarsOf());
    const places: Places = { data, sources, home, bin, script, out, calendars: fake.origin };
    const results = join(__dirname, "../../test-results/refusals");
    mkdirSync(results, { recursive: true });
    try {
      await makeLibrary(places, language);
      const pristine = ["data", "sources", "home", "out"] as const;
      for (const each of pristine) cpSync(places[each], join(kept, each), { recursive: true });

      const walk = new RefusalWalk(places, language, seed, `seed-${seed}`, results);
      const stats = await walk.run(STEPS);

      const faults = [...walk.faults].map(([key, fault]) => ({ key, ...fault }));
      writeFileSync(
        join(results, `seed-${seed}.json`),
        JSON.stringify(
          {
            seed,
            platform: process.platform,
            language,
            steps: STEPS,
            stats,
            faults,
            pressed: Object.fromEntries(walk.pressed),
            walked: walk.said,
          },
          null,
          2,
        ),
      );
      // Save the app log tail alongside the JSON report for diagnosis.
      const logPath = join(places.data, "logs", "incarnamind.log");
      if (existsSync(logPath)) {
        writeFileSync(join(results, `seed-${seed}.log`), readFileSync(logPath, "utf8"));
      }

      const told = faults.map((each) =>
        [
          `Seed ${seed}, step ${each.step}: ${each.key}`,
          `  ${each.text}`,
          `  Refused: ${each.refused.map((r) => `${r.method}[${r.timing}:${r.errorId}]`).join(", ") || "none"}`,
          `  Picture: ${basename(each.picture)}`,
          `  Last steps:\n    ${each.said.slice(-10).join("\n    ")}`,
        ].join("\n"),
      );
      expect(faults.length, `\n${told.join("\n\n")}\n`).toBe(0);
    } finally {
      await fake.close();
      const atTheEnd: string[] = [];
      for (const each of [data, sources, home, bin, script, out, kept])
        await removeDataFolder(each).catch((error) => atTheEnd.push(String(error)));
      expect.soft(atTheEnd, "errors nobody caught, or a folder that stayed").toEqual([]);
    }
  });
}
