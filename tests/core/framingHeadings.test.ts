/**
 * In someone else's file a heading may state a claim (#3412), and the lines said of it frame it as
 * they frame the sentences under it (#3986): its enclosing section's opening lines, or the file's
 * lines before its first heading, and never a sibling section's lines. Read as the User's own AI is
 * handed a file an agent handed over with no model set up, and as the User sees each mark.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { type Handed, handOver, NORTH, OFFICE, started, structured } from "../helpers/handedFiles";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { paragraph, wordFile } from "../helpers/word";

const COUNTED = "All counts below are of boats moored overnight.";
const RECOUNTED = "All counts below are of boats moored at noon.";
const LARKMOOR = "Larkmoor keeps a harbour log.";
const PELLIN = "Pellin keeps a harbour log.";

/** The claims of these files, each Supported by the Harbour survey's own words. */
const QUOTES: Record<string, string> = {
  [NORTH]: "The north quay holds 42 boats",
  [OFFICE]: "The harbour office is open every day of the year.",
};

const heading = (level: number, words: string) => paragraph(words, { style: `Heading${level}` });

/** An H1's opening line, then an H2 that states a figure, and a sentence under it. */
const UNDER_H1 = [heading(1, "Harbours"), paragraph(COUNTED), heading(2, NORTH), paragraph(OFFICE)];

/** The file's opening line, then its first heading, which states a figure, and a sentence under it. */
const FIRST_HEADING = [paragraph(COUNTED), heading(1, NORTH), paragraph(OFFICE)];

/** An H1's opening line, two H2 sections with lines of their own, then a third H2 that states a figure. */
const THIRD_H2 = [
  heading(1, "Harbours"),
  paragraph(COUNTED),
  heading(2, "Larkmoor"),
  paragraph(LARKMOOR),
  heading(2, "Pellin"),
  paragraph(PELLIN),
  heading(2, NORTH),
  paragraph(OFFICE),
];

interface Frame {
  id: number;
  heading?: string;
  opening?: string;
  above?: string;
}

interface Given {
  task?: string;
  frames?: Frame[];
  sentences?: { n: number; text: string; frame?: number }[];
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

/**
 * A Word file of `body` the agent handed over with no model set up, its check kept as a Note, and
 * the agent's check of that Note once the User asks it.
 */
async function handedFile(body: readonly string[]) {
  const { core, coast, writer, files } = await started();
  for (const provider of await core.listChatProviders()) await core.deleteChatProvider(provider.id);
  const agent = await connectLegacyAgent(writer.launch);
  const path = join(files, "Harbour review.docx");
  await writeFile(path, wordFile({ body: body.join("") }));
  const handed = structured<Handed>(await handOver(agent, { path, folderId: coast.id }));
  if (!handed.mindId) throw new Error("The handed file wasn't checked.");
  // A check Note made before a file's check was kept with the file (#4170), as the User still has.
  const made = await connectToMind(core, handed.mindId);
  await made.settled();
  const note = await core.createMind({ title: "Harbour review", folderId: coast.id });
  await core.applyMindUpdate(note.id, Y.encodeStateAsUpdate(made.doc));
  const mindId = note.id;
  const client = await connectToMind(core, mindId);
  await client.settled();
  const { passages } = structured<{ passages: { passageId: string; document: string }[] }>(
    await agent.callTool({
      name: "search",
      arguments: { query: "north quay boats harbour office" },
    }),
  );
  const survey = passages.filter((each) => each.document === "Harbour survey");
  const cite = async (quote: string) => {
    const { citations } = structured<{ citations: { cite: string | null }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: { citations: survey.map(({ passageId }) => ({ passageId, quote })) },
      }),
    );
    return citations.find((each) => each.cite !== null)?.cite;
  };

  /** The agent's check of what the file asks of it: the claims it checks, and each line's frame. */
  const check = async () => {
    const checked: string[] = [];
    const frames = new Map<string, Frame | undefined>();
    for (;;) {
      await core.askAgent({ pairingId: writer.pairing.id, mindId, ask: { kind: "check" } });
      const given = structured<Given>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const sentences = given.sentences ?? [];
      if (!given.task || sentences.length === 0) break;
      const results = [];
      for (const { n, text, frame } of sentences) {
        frames.set(
          text,
          given.frames?.find((each) => each.id === frame),
        );
        const quote = QUOTES[text];
        if (quote === undefined) results.push({ n, verdict: "nothing to check" });
        else {
          checked.push(text);
          results.push({ n, verdict: "supported", cites: [await cite(quote)] });
        }
      }
      const reported = structured<{ unreported: number[] }>(
        await agent.callTool({
          name: "report_check",
          arguments: { mindId, task: given.task, results },
        }),
      );
      expect(reported.unreported).toEqual([]);
    }
    await client.settled();
    return { checked: checked.sort(), frames };
  };

  /** Each claim's mark as the editor shows it now. */
  const marks = async () => {
    await client.settled();
    const documents = await core.listDocuments();
    const { lines } = await core.judgedWithNow(mindId);
    const { claims } = claimsOf(readMind(client), {
      footing: "not-yet-known",
      versions: new Map(documents.map((each) => [each.id, each.contentHash])),
      folderId: coast.id,
      scope: null,
      judgedNow: new Map(Object.entries(lines)),
    });
    return Object.fromEntries(
      claims.map(({ sentence, shown }) => [
        sentence.text.trim(),
        shown.state === "needs-recheck" ? `needs-recheck (${shown.why})` : shown.state,
      ]),
    );
  };

  return { client, check, marks };
}

/** Types over a line's words from where they differ, as the User does in the editor. */
function retype(client: MindClient, from: string, to: string) {
  client.doc.transact(() => {
    const line = [...linesOf(client.blocks)].find((each) => wordsOf(each) === from);
    const text = line?.get(0);
    if (!(text instanceof Y.XmlText)) throw new Error(`No line reads "${from}".`);
    let at = 0;
    while (at < from.length && from[at] === to[at]) at++;
    text.delete(at, from.length - at);
    text.insert(at, to.slice(at));
  });
}

function* linesOf(parent: Y.XmlFragment | Y.XmlElement): Generator<Y.XmlElement> {
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName === "paragraph") yield child;
    yield* linesOf(child);
  }
}

const wordsOf = (line: Y.XmlElement) =>
  line
    .toArray()
    .map((child) => (child instanceof Y.XmlText ? child.toString() : ""))
    .join("");

const BOTH = { [NORTH]: "supported", [OFFICE]: "supported" };

describe("a heading that states a claim in someone else's file", () => {
  // protects=the lines said of a heading, its enclosing section's opening lines or the file's lines before its first heading, are handed with it to the User's own AI, as with the sentences under it; an edit to them asks a new check of the heading and of those sentences, and that check settles both (#3986); fails_when=the heading is handed without the line that says what its figure counts, or its mark stays Supported while the sentences under it ask for a new check
  it.each([
    ["an H1's opening line", UNDER_H1],
    ["the file's opening line", FIRST_HEADING],
  ])("%s frames the heading below it and the sentences under that", async (_, body) => {
    const file = await handedFile(body);
    const first = await file.check();
    expect(first.checked).toEqual([NORTH, OFFICE].sort());
    expect(first.frames.get(NORTH)?.opening).toBe(COUNTED);
    expect(first.frames.get(OFFICE)?.opening).toBe(COUNTED);
    expect(await file.marks()).toEqual(BOTH);

    retype(file.client, COUNTED, RECOUNTED);
    expect(await file.marks()).toEqual({
      [NORTH]: "needs-recheck (context)",
      [OFFICE]: "needs-recheck (context)",
    });
    const again = await file.check();
    expect(again.checked).toEqual([NORTH, OFFICE].sort());
    expect(again.frames.get(NORTH)?.opening).toBe(RECOUNTED);
    expect(await file.marks()).toEqual(BOTH);
  });

  // protects=a heading is framed by the opening lines of the section it is in, not by an earlier sibling section's lines, and an edit to those keeps its mark (#3986); fails_when=the third H2 is handed with a line of the Larkmoor or Pellin section, without the H1's opening line, or an edit to a sibling's line asks a new check of it
  it("a third H2 is framed by its H1's opening line, not by its sibling sections' lines", async () => {
    const file = await handedFile(THIRD_H2);
    const first = await file.check();
    expect(first.frames.get(NORTH)?.opening).toBe(COUNTED);
    expect(await file.marks()).toEqual(BOTH);

    retype(file.client, PELLIN, "Pellin keeps a harbour diary.");
    expect(await file.marks()).toEqual(BOTH);
  });
});
