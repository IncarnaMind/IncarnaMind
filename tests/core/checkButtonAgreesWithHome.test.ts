import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  type CheckButtonView,
  checkButtonOf,
  verifyButtonOf,
} from "../../src/renderer/src/editor/checkButtonState";
import { wholeCheckStands } from "../../src/renderer/src/editor/checkCardStage";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { framingKnown } from "../../src/renderer/src/homeNoteStates";
import {
  decodeHomeSnapshot,
  type NoteState,
  noteStateParts,
  readNoteState,
} from "../../src/renderer/src/noteState";
import { type MessageKey, translate } from "../../src/shared/i18n";
import { mindCheckOf } from "../../src/shared/mindCheck";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { type Handed, handOver, started, structured } from "../helpers/handedFiles";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";

/**
 * A Note's Check button and its row on Home read the same Note the same way (#3986): the same ✓,
 * the same count of what isn't checked, the same count of what needs a look, on an ordinary Note
 * and on one made from a workbook, in English and Chinese. The button reads the open Note as the
 * editor does; Home's row reads the Note as stored.
 */

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

type Language = "en" | "zh-CN";
type Verdict = "supported" | "contradicted";

const RENT = "Rent for 2026 is 14000.";
const MOORINGS = "Moorings for 2026 cost 2200.";

const NOT_CHECKED: MessageKey[] = [
  "health.toCheck",
  "health.toCheck.one",
  "checks.row.notChecked",
  "checks.row.notChecked.one",
  "health.state.needsCheck",
  "health.state.needsCheck.one",
  "verify.notChecked",
];
const LOOK: MessageKey[] = [
  "health.state.look",
  "health.state.look.one",
  "verify.needLook",
  "verify.needLook.one",
];

/** The number a line says in the words of one of `keys`, or 0 when no line is one of theirs. */
function countIn(language: Language, keys: readonly MessageKey[], lines: readonly string[]) {
  for (const line of lines)
    for (const key of keys) {
      const [before, after] = translate(language, key, { count: "\u0001" }).split("\u0001");
      if (
        after === undefined
          ? line === before
          : line.startsWith(before ?? "") && line.endsWith(after)
      )
        return Number(line.replace(/\D/g, "")) || 1;
    }
  return 0;
}

/**
 * What a place says of the Note: what it says first, its ✓, what isn't checked, what needs a
 * look. `first` is what needs a look, what isn't checked, or else Checked, with its count.
 */
interface Says {
  first: string;
  tick: boolean;
  notChecked: number;
  look: number;
}

function firstIn(language: Language, line: string): string {
  const look = countIn(language, LOOK, [line]);
  if (look > 0) return `look ${look}`;
  const notChecked = countIn(language, NOT_CHECKED, [line]);
  return notChecked > 0 ? `not checked ${notChecked}` : "checked";
}

function homeSays(state: NoteState, language: Language): Says & { words: string } {
  const parts = noteStateParts(state, (key, params) => translate(language, key, params), language);
  return {
    words: parts.join(" · "),
    first: firstIn(language, parts[0] ?? ""),
    tick: state.tone === "success",
    notChecked: countIn(language, NOT_CHECKED, parts),
    look: countIn(language, LOOK, parts),
  };
}

/**
 * What must agree: the ✓ and both counts, and what each says first, except where the strip keeps a
 * whole check's verdict over sentences waiting since, which Home's row leads with (#3840).
 */
function agreed({ words: _, first, ...counts }: Says & { words: string }, keepsVerdict: boolean) {
  return keepsVerdict ? counts : { first, ...counts };
}

function buttonSays(view: CheckButtonView, language: Language): Says & { words: string } {
  const lines = [view.words, ...view.title.split(" · ")];
  return {
    words: view.words,
    first:
      view.kind === "check" ? `not checked ${Number(view.count)}` : firstIn(language, view.words),
    tick: view.tone === "success" && view.mark === "checked",
    notChecked: view.kind === "check" ? Number(view.count) : countIn(language, NOT_CHECKED, lines),
    look: view.kind === "look" ? Number(view.short) : countIn(language, LOOK, lines),
  };
}

function* elementsOf(parent: Y.XmlFragment | Y.XmlElement): Generator<Y.XmlElement> {
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    yield child;
    yield* elementsOf(child);
  }
}

/** Writes `to` over the block that reads `from`, as the User types it. */
function retype(client: MindClient, from: string, to: string) {
  client.doc.transact(() => {
    const element = [...elementsOf(client.blocks)].find(
      (each) =>
        (each.nodeName === "paragraph" || each.nodeName === "heading") &&
        each.toString().includes(`>${from}<`),
    );
    const text = element?.get(0);
    if (!(text instanceof Y.XmlText)) throw new Error(`No block reads "${from}".`);
    text.delete(0, text.length);
    text.insert(0, to);
  });
}

/** Two Notes in a Folder an outside agent checks: an ordinary one and one made from a workbook. */
async function notes() {
  const { core, coast, writer, files } = await started();
  for (const provider of await core.listChatProviders()) await core.deleteChatProvider(provider.id);
  const agent = await connectLegacyAgent(writer.launch);
  const { passages } = structured<{ passages: { passageId: string; document: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "rent moorings 2026" } }),
  );
  const budget = passages.filter((each) => each.document === "Harbour budget notes");
  const cite = async (quote: string) => {
    const { citations } = structured<{ citations: { cite: string | null }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: { citations: budget.map(({ passageId }) => ({ passageId, quote })) },
      }),
    );
    const made = citations.find((each) => each.cite !== null)?.cite;
    if (!made) throw new Error(`No Citation for "${quote}".`);
    return made;
  };

  const ordinary = async () => {
    const { mindId } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Harbour",
          folderId: coast.id,
          markdown: `# Harbour\n\n${RENT}\n\n## Moorings\n\n${MOORINGS}\n`,
        },
      }),
    );
    return { mindId, workbook: false };
  };

  let made = 0;
  const workbook = async () => {
    const book = new WorkbookBuilder();
    book
      .sheet("Budget")
      .text("A1", "Item")
      .text("B1", "2026")
      .text("A2", "Rent")
      .number("B2", 14000)
      .text("A3", "Moorings")
      .number("B3", 2200)
      .text("A5", "Units")
      .text("B5", "£ thousands")
      .text("A6", "Figures are budgets.");
    made += 1;
    // The Library keeps one copy of a file, so each Note's workbook is its own.
    book.sheet("Copy").text("A1", `Copy ${made}`);
    const path = join(files, `Harbour budget ${made}.xlsx`);
    await writeFile(path, book.xlsx());
    const { mindId } = structured<Handed>(await handOver(agent, { path, folderId: coast.id }));
    if (!mindId) throw new Error("The workbook made no Note.");
    return { mindId, workbook: true };
  };

  /**
   * Checks the Note as the agent does: each claim by `verdicts`, read by `rows` on a workbook;
   * `draw` only hands the task out and reports nothing, a check under way.
   */
  const check = async (
    mindId: string,
    verdicts: { rent: Verdict; moorings: Verdict },
    { draw = false, rows = { rent: ["Budget!5"], moorings: ["Budget!5"] } } = {},
  ) => {
    for (;;) {
      const given = structured<{ task?: string; sentences?: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const sentences = given.sentences ?? [];
      if (!given.task || sentences.length === 0 || draw) return;
      const results = [];
      for (const { n, text } of sentences) {
        const which =
          text === "14000" || text === RENT
            ? "rent"
            : text === "2200" || text === MOORINGS
              ? "moorings"
              : null;
        if (which === null) {
          results.push({ n, verdict: "nothing to check" });
          continue;
        }
        const cites = [await cite(which === "rent" ? RENT : MOORINGS)];
        results.push({
          n,
          verdict: verdicts[which],
          cites,
          ...(/^\d+$/.test(text) && { rows: rows[which] }),
        });
      }
      await agent.callTool({
        name: "report_check",
        arguments: { mindId, task: given.task, results },
      });
    }
  };

  /**
   * The Note's button as the open Note shows it, and its row as Home shows it; `running`, the
   * button while a check runs, which Home's row doesn't show.
   */
  const read = async (
    mindId: string,
    workbook: boolean,
    language: Language,
    running: { words: string; done: number; total: number } | null = null,
  ) => {
    const client = await connectToMind(core, mindId);
    await client.settled();
    const documents = await core.listDocuments();
    const t = (key: MessageKey, params?: Record<string, string | number>) =>
      translate(language, key, params);
    const { lines } = await core.judgedWithNow(mindId);
    const open = readNoteState({
      doc: client.doc,
      cellFigures: [],
      footing: [],
      judged: lines,
      documents,
      keptCitationTexts: [],
      folderId: coast.id,
    });
    if (!open.state) throw new Error("The open Note has no state.");
    const at = { running, asked: null, waiting: false, justChecked: false };
    const marked = claimSpans(readMind(client)).length;
    const view = workbook
      ? verifyButtonOf(
          {
            ...at,
            state: open.state,
            toCheck: marked === 0 ? open.health.toCheck.length : 0,
            marked,
          },
          t,
          language,
        )
      : checkButtonOf(
          {
            ...at,
            state: open.state,
            wholeCheck: wholeCheckStands(mindCheckOf(client.doc), open.health),
          },
          t,
          language,
        );
    if (!view) throw new Error("The Note has no Check button.");

    const [stored] = await core.readMindContents([mindId]);
    if (!stored || !framingKnown(stored)) throw new Error("Home can't read the Note yet.");
    const decoded = await decodeHomeSnapshot(stored, async () => {});
    try {
      const home = await decoded.read({
        documents,
        keptCitationTexts: [],
        library: null,
        folderId: coast.id,
      });
      if (!home.state) throw new Error("Home's row has no state.");
      return { client, button: buttonSays(view, language), home: homeSays(home.state, language) };
    } finally {
      decoded.dispose();
    }
  };

  return { ordinary, workbook, check, read };
}

type Notes = Awaited<ReturnType<typeof notes>>;

/** Each state a Note's check can rest in, reached on a new Note. */
const STATES: {
  name: string;
  keepsVerdict?: true;
  reach: (on: Notes, note: { mindId: string; workbook: boolean }) => Promise<void>;
}[] = [
  { name: "never checked", reach: async () => {} },
  {
    name: "all checked and fine",
    reach: (on, { mindId }) => on.check(mindId, { rent: "supported", moorings: "supported" }),
  },
  {
    name: "some need a look",
    reach: (on, { mindId }) => on.check(mindId, { rent: "contradicted", moorings: "supported" }),
  },
  {
    name: "some ask for a new check",
    keepsVerdict: true,
    async reach(on, { mindId, workbook }) {
      await on.check(mindId, { rent: "supported", moorings: "supported" });
      const { client } = await on.read(mindId, workbook, "en");
      if (workbook) retype(client, "£ thousands", "£ millions");
      else retype(client, "Moorings", "Berths");
      await client.settled();
    },
  },
  {
    name: "both",
    async reach(on, { mindId, workbook }) {
      await on.check(
        mindId,
        { rent: "contradicted", moorings: "supported" },
        { rows: { rent: ["Budget!5"], moorings: ["Budget!6"] } },
      );
      const { client } = await on.read(mindId, workbook, "en");
      if (workbook) retype(client, "Figures are budgets.", "Figures are forecasts.");
      else retype(client, "Moorings", "Berths");
      await client.settled();
    },
  },
  {
    name: "checking now",
    reach: (on, { mindId }) =>
      on.check(mindId, { rent: "supported", moorings: "supported" }, { draw: true }),
  },
];

describe("the Check button says what Home's row says of the same Note (#3986)", () => {
  // protects=#3986: the Check button and Home's row take the ✓, the count not checked and the count needing a look from one reading, on an ordinary Note and a workbook's, in English and Chinese; fails_when=the button shows the ✓ while Home's row counts sentences or figures not checked, or the two count differently
  test.each([
    ["an ordinary Note", false],
    ["a Note made from a workbook", true],
  ] as const)(
    "%s, in every state, in English and Chinese",
    async (_, workbook) => {
      const on = await notes();
      for (const { name, keepsVerdict = false, reach } of STATES) {
        const note = workbook ? await on.workbook() : await on.ordinary();
        await reach(on, note);
        for (const language of ["en", "zh-CN"] as const) {
          const said = async () => {
            const { button, home } = await on.read(note.mindId, workbook, language);
            return { button: agreed(button, keepsVerdict), home: agreed(home, keepsVerdict) };
          };
          // Home's row follows the stored Note, which an edit reaches once it is saved.
          await expect
            .poll(said)
            .toSatisfy(({ button, home }) => JSON.stringify(button) === JSON.stringify(home))
            .catch(() => {});
          const { button, home } = await said();
          expect(button, `${name} (${language})`).toEqual(home);
        }
        if (name === "checking now") {
          // A run going: the button shows it, with no ✓ and no count of its own to differ from Home's.
          const run = { words: "Checking", done: 0, total: 2 };
          const { button } = await on.read(note.mindId, workbook, "en", run);
          expect(button).toMatchObject({ words: "Checking… 0 of 2", tick: false, notChecked: 0 });
        }
      }
    },
    120_000,
  );
});
