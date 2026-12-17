/**
 * A Citation handle the AI copied with a slip (#4131): nothing is put in its place, and the answer
 * names the closest handles a result showed this conversation, for Documents still in its reach,
 * so the AI fixes every one in its next call with no search. A slip is never read as a handle,
 * even beside the words of that handle's quote.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { CITATION_NODE, type Core } from "../../src/core";
import { createGivenHandles, slipDistance } from "../../src/core/agents/handleRepair";
import type { PassageCiteEntry } from "../../src/core/agents/passageCites";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";
import { type Agent, called, mindIdOf, type RunRequest, runner } from "../helpers/ownRunShared";

const FEES = "Harbour fees rose twelve percent in spring.";
const FREIGHT = "Freight volume stayed steady at 40,000 tonnes.";
const CRANES = "Three new cranes arrived in May.";
const DREDGING = "Dredging of the north channel finished in June.";
const HARBOUR = ["# Harbour", "", `${FEES} ${FREIGHT}`, "", `${CRANES} ${DREDGING}`].join("\n");
const RECEIPTS = "Ledger receipts reached 9,100 pounds in April.";
const LEDGER = ["# Ledger", "", `${RECEIPTS} The auditor signed the ledger in May.`].join("\n");
const BERTHS = Array.from({ length: 60 }, (_, at) => `Berth ${at + 1} logged its reading.`);
const LOG = ["# Log", "", ...BERTHS.map((each, at) => (at % 10 === 9 ? `${each}\n` : each))].join(
  " ",
);

interface Written {
  mindId: string;
  citations: { cite: string; check: string; text?: string }[];
  uncited?: string[];
}

interface Library {
  core: Core;
  harbour: string;
  elsewhere: string;
  docs: Record<"harbour" | "ledger" | "log", string>;
}

async function quotesOf(core: Core, mindId: string) {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const quotes: string[] = [];
  readMind(client).descendants((node) => {
    if (node.type.name === CITATION_NODE) quotes.push(String(node.attrs.quote ?? ""));
  });
  client.doc.destroy();
  return quotes;
}

async function library(core: Core): Promise<Library> {
  const sources = await createSourceFolder();
  const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const elsewhere = await core.createLibraryGroup({ name: "Elsewhere", description: "" });
  const added = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbour.md", HARBOUR),
    await writeSourceFile(sources, "Ledger.md", LEDGER),
    await writeSourceFile(sources, "Log.md", LOG),
  ]);
  for (const doc of added) await core.assignDocumentGroup(doc.id, harbour.id);
  const [h, l, g] = added.map((doc) => doc.id);
  if (!h || !l || !g) throw new Error("The Documents weren't added.");
  await core.setAgentsEnabled(true);
  return {
    core,
    harbour: harbour.id,
    elsewhere: elsewhere.id,
    docs: { harbour: h, ledger: l, log: g },
  };
}

/** Reads a Document with handles: every handle given, and a sentence's own. */
async function readHandles(agent: Agent, documentId: string) {
  const read = await called(agent, "read_passages", { documentId, cited: true });
  expect(read.refused, read.text).toBe(false);
  const passages = (read.given as unknown as { passages?: { text: string }[] }).passages ?? [];
  const text = passages.map((each) => each.text).join("\n");
  const all = [...text.matchAll(/\[:\d+\.\d+[a-z]{2}\]/g)].map(([tag]) => tag);
  const of = (sentence: string) => {
    const at = text.indexOf(sentence.replace(/\.$/, ""));
    const tag = [...text.slice(0, at).matchAll(/\[:\d+\.\d+[a-z]{2}\]/g)].at(-1)?.[0];
    if (at < 0 || !tag) throw new Error(`No handle before “${sentence}”.`);
    return tag;
  };
  return { all, of };
}

/**
 * A slip of each kind a model makes in a `[:P.Sxx]` handle, each the first variant one edit from
 * `tag` alone among the handles given: check letters are random, so a variant can fall one edit
 * from another given handle too, which is the case of two.
 */
function slipsOf(tag: string, given: readonly string[]) {
  const head = tag.slice(0, -3);
  const [first, second] = [tag.at(-3) ?? "", tag.at(-2) ?? ""];
  const variants = {
    last: [..."qwzxjv"].map((each) => `${head}${first}${each}]`),
    middle: [tag.replace(".", ","), tag.replace(".", ";")],
    missing: [`${head}${first}]`, `${head}${second}]`],
    added: [..."xqz"].map((each) => `${head}${first}${second}${each}]`),
    swapped: [`${head}${second}${first}]`, tag.replace(/(\d)([a-z])/, "$2$1")],
    upper: [tag.toUpperCase()],
  } satisfies Record<string, string[]>;
  const alone = (variant: string) =>
    variant !== tag &&
    given.filter((each) => slipDistance(each, variant.toLowerCase(), 1) <= 1).length === 1;
  const chosen = Object.entries(variants).map(([kind, list]) => {
    const variant = list.find(alone);
    if (!variant) throw new Error(`No ${kind} slip of ${tag} is near it alone.`);
    return [kind, variant] as const;
  });
  return Object.fromEntries(chosen) as Record<keyof typeof variants, string>;
}

const named = (given: string, answer: string) => answer.includes(`Closest given: ${given}`);

/** An outside program connected to Harbour, writing Notes there. */
async function outsideProgram() {
  const { core } = await startAgentsCore(replyingModel());
  const lib = await library(core);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [lib.harbour],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const write = async (markdown: string) => {
    const wrote = await called(agent, "create_mind", {
      title: "Harbour",
      folderId: lib.harbour,
      markdown,
    });
    expect(wrote.refused, wrote.text).toBe(false);
    const out = wrote.given as unknown as Written;
    return { out, quotes: await quotesOf(core, out.mindId), answer: JSON.stringify(out.citations) };
  };
  const close = async () => {
    await agent.close();
    await core.close();
  };
  return { ...lib, agent, write, close };
}

/**
 * Asks in each Note of `acts`, one after another, on the User's own Codex with its files off:
 * each request runs its act, given the library.
 */
async function noteConversations(
  acts: ((agent: Agent, request: RunRequest, lib: Library) => Promise<void>)[],
) {
  let lib: Library | undefined;
  let failed: unknown;
  let at = 0;
  const run = runner(async (agent, request) => {
    try {
      const act = acts[at++];
      if (!lib || !act) throw new Error("Nothing to do.");
      await act(agent, request, lib);
    } catch (error) {
      failed = error;
    }
    return { kind: "finished", reply: "Done." };
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: run.adapter, conversationFiles: false },
    { modelSetUp: false },
  );
  lib = await library(core);
  await core.connectAgent({
    name: "Codex",
    client: "codex",
    folderIds: [lib.harbour],
    propose: true,
  });
  core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
  let ended = 0;
  core.on("agents.noteTurn", (turn) => {
    if (turn.state !== "working") ended++;
  });
  const minds: string[] = [];
  for (let each = 0; each < acts.length; each++) {
    const mind = await core.createMind({
      title: `Harbour notes ${each + 1}`,
      folderId: lib.harbour,
    });
    minds.push(mind.id);
    const asked = await core.askInNote({
      mindId: mind.id,
      words: "Note what the harbour log says",
    });
    if (asked.kind !== "started") throw new Error("The request didn't start.");
    await expect.poll(() => ended > each, { timeout: 20_000 }).toBe(true);
    if (failed) throw failed;
  }
  return { core, minds };
}

const versions = new Map<string, string>();

/** Writes `text` into the Note asked from, at its top first, and gives the answer's Citations. */
async function propose(agent: Agent, request: RunRequest, text: string) {
  const mindId = mindIdOf(request);
  const version = versions.get(mindId);
  const wrote = await called(agent, "propose_changes", {
    mindId,
    ...(version !== undefined && { version }),
    changes: [{ paragraph: version === undefined ? "¶0+" : "¶end+", text }],
  });
  expect(wrote.refused, wrote.text).toBe(false);
  const out = wrote.given as unknown as Written & { version: string };
  versions.set(mindId, out.version);
  return JSON.stringify(out.citations);
}

describe("a Citation handle with a slip (#4131)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=each one-edit slip of a given handle (its check character, a middle character, one missing, one added, two neighbours swapped) and the handle in other letter case lands uncited and the answer names the handle it was a slip of; fails_when=a slip lands a Citation or the answer doesn't name the given handle
  it("names the given handle for each one-character slip, and attaches nothing", async () => {
    const program = await outsideProgram();
    try {
      const { all, of } = await readHandles(program.agent, program.docs.harbour);
      const given = of(FEES);
      for (const [kind, typed] of Object.entries(slipsOf(given, all))) {
        expect(typed, kind).not.toBe(given);
        const { quotes, answer } = await program.write(
          `Harbour fees rose twelve percent in spring ${typed}.`,
        );
        expect(quotes, `${kind} ${given} ${typed} ${answer}`).toEqual([]);
        expect(named(given, answer), `${kind}: ${answer}`).toBe(true);
      }
    } finally {
      await program.close();
    }
  });

  // protects=a Note's conversation with its files off keeps a Note's Citations when an edit holds a slipped handle, lands that sentence uncited and names the handle; fails_when=an existing Citation is lost, the slip lands a Citation, or the answer doesn't name the handle
  it("names a slip in a Note's conversation, keeping the Note's Citations", async () => {
    const answers: string[] = [];
    let freight = "";
    const { core, minds } = await noteConversations([
      async (agent, request, lib) => {
        const { all, of } = await readHandles(agent, lib.docs.harbour);
        freight = of(FREIGHT);
        answers.push(
          await propose(agent, request, `Harbour fees rose twelve percent ${of(FEES)}.`),
        );
        answers.push(
          await propose(
            agent,
            request,
            `Freight volume stayed steady at 40,000 tonnes ${slipsOf(freight, all).last}.`,
          ),
        );
      },
    ]);
    try {
      const [mind] = minds;
      expect(await quotesOf(core, mind ?? "")).toEqual([FEES]);
      expect(named(freight, answers[1] ?? "")).toBe(true);
    } finally {
      await core.close();
    }
  });

  // protects=three slipped handles in one write are each named in one answer, so one call fixes them all; a right handle beside a slipped one lands; fails_when=a slip lands a Citation, one goes unnamed, or the right handle is lost
  it("names several slips in one write, and lands a right handle beside a slip", async () => {
    const program = await outsideProgram();
    try {
      const { all, of } = await readHandles(program.agent, program.docs.harbour);
      const three = await program.write(
        [
          `Harbour fees rose twelve percent in spring ${slipsOf(of(FEES), all).last}.`,
          `Freight volume stayed steady at 40,000 tonnes ${slipsOf(of(FREIGHT), all).missing}.`,
          `Three new cranes arrived in May ${slipsOf(of(CRANES), all).swapped}.`,
        ].join("\n\n"),
      );
      expect(three.quotes, three.answer).toEqual([]);
      for (const sentence of [FEES, FREIGHT, CRANES]) {
        expect(named(of(sentence), three.answer), three.answer).toBe(true);
      }
      const both = await program.write(
        `Harbour fees rose twelve percent ${of(FEES)} while freight stayed at 40,000 tonnes ${slipsOf(of(FREIGHT), all).last}.`,
      );
      expect(both.quotes).toEqual([FEES]);
      expect(named(of(FREIGHT), both.answer)).toBe(true);
    } finally {
      await program.close();
    }
  });

  // protects=a slipped handle in backticks is named as one outside them is (#4380); fails_when=it stays code unnamed or lands a Citation
  it("names a slipped handle written in backticks", async () => {
    const program = await outsideProgram();
    try {
      const { all, of } = await readHandles(program.agent, program.docs.harbour);
      const typed = slipsOf(of(FEES), all).last;
      const { quotes, answer } = await program.write(
        `Harbour fees rose twelve percent in spring \`${typed}\`.`,
      );
      expect(quotes, `${typed} ${answer}`).toEqual([]);
      expect(named(of(FEES), answer)).toBe(true);
    } finally {
      await program.close();
    }
  });

  // protects=a slip is never read as a handle, whatever its sentence says: its quote's own words, a sentence cut off inside a figure or word of it, a paraphrase, a figure that only shares digits; each is named instead; fails_when=any of them lands a Citation
  it("attaches no slip, even beside the words of its quote", async () => {
    const program = await outsideProgram();
    try {
      const { all, of } = await readHandles(program.agent, program.docs.harbour);
      const freight = slipsOf(of(FREIGHT), all).last;
      for (const markdown of [
        `Freight volume stayed steady at 40,000 tonnes ${freight}.`,
        `Freight volume stayed steady at 4 ${freight}.`,
        `Freight volume stayed steady at 40,000 t ${freight}.`,
        `Freight volume stayed steady ${freight}.`,
        `Freight held at about forty thousand tonnes ${freight}.`,
        `The amount was 400.00 ${freight}.`,
      ]) {
        const { quotes, answer } = await program.write(markdown);
        expect(quotes, markdown).toEqual([]);
        expect(named(of(FREIGHT), answer), `${markdown} ${answer}`).toBe(true);
      }
    } finally {
      await program.close();
    }
  });

  // protects=a slip within one edit of two given handles lands uncited and the answer names both with their Document and first words, so the model fixes it with no search; fails_when=it lands a Citation, or the answer doesn't name both
  it("names both handles a slip is one edit from", async () => {
    const program = await outsideProgram();
    try {
      const { all } = await readHandles(program.agent, program.docs.log);
      const given = new Set(all);
      let typed = "";
      let near: string[] = [];
      for (const tag of all) {
        for (let at = 2; at < tag.length - 1 && !typed; at++) {
          for (const ch of "0123456789abcdefghijklmnopqrstuvwxyz") {
            const candidate = `${tag.slice(0, at)}${ch}${tag.slice(at + 1)}`;
            const close = all.filter((each) => slipDistance(each, candidate, 1) <= 1);
            if (!given.has(candidate) && close.length === 2) {
              typed = candidate;
              near = close;
              break;
            }
          }
        }
        if (typed) break;
      }
      if (!typed) throw new Error("No slip falls between two given handles.");
      const { quotes, answer } = await program.write(`Berth readings were logged ${typed}.`);
      expect(quotes).toEqual([]);
      for (const each of near) expect(answer).toContain(each);
      expect(answer).toContain("“Log”");
    } finally {
      await program.close();
    }
  });

  // protects=a handle never given and near nothing given is not attached and gets the plain unknown-handle answer; fails_when=it is attached or named as near something
  it("attaches nothing for a made-up handle", async () => {
    const program = await outsideProgram();
    try {
      await readHandles(program.agent, program.docs.harbour);
      const { quotes, out } = await program.write("Harbour fees rose twelve percent [:987.6zz].");
      expect(quotes).toEqual([]);
      expect(out.citations).toEqual([
        expect.objectContaining({
          cite: "[:987.6zz]",
          check: "unknown",
          text: translate("en", "agents.propose.citationUnknownHandle"),
        }),
      ]);
    } finally {
      await program.close();
    }
  });

  // protects=a slip of a handle whose Document has since moved out of the program's reach is not named; fails_when=a Citation lands or the answer names the handle or its words
  it("names no handle whose Document left the program's reach", async () => {
    const program = await outsideProgram();
    try {
      const { all, of } = await readHandles(program.agent, program.docs.ledger);
      const given = of(RECEIPTS);
      await program.core.assignDocumentGroup(program.docs.ledger, program.elsewhere);
      const { quotes, answer } = await program.write(
        `Receipts reached 9,100 pounds in April ${slipsOf(given, all).last}.`,
      );
      expect(quotes).toEqual([]);
      expect(answer).not.toContain(given);
      expect(answer).not.toContain("Ledger receipts");
    } finally {
      await program.close();
    }
  });

  // protects=a handle given in another Note's conversation of the same program is never named in this conversation's answer, though the app keeps handles per program; fails_when=a Citation lands or the answer suggests the other conversation's handle
  it("never names a handle given in another conversation", async () => {
    let fromFirst = "";
    let answer = "";
    const { core, minds } = await noteConversations([
      async (agent, _request, lib) => {
        fromFirst = (await readHandles(agent, lib.docs.ledger)).of(RECEIPTS);
      },
      async (agent, request, lib) => {
        await readHandles(agent, lib.docs.harbour);
        answer = await propose(
          agent,
          request,
          `Ledger receipts reached 9,100 pounds in April ${slipsOf(fromFirst, [fromFirst]).last}.`,
        );
      },
    ]);
    try {
      expect(await quotesOf(core, minds[1] ?? "")).toEqual([]);
      expect(answer).not.toContain(fromFirst);
      expect(answer).not.toContain("Ledger receipts");
    } finally {
      await core.close();
    }
  });

  // protects=a handle of a sentence no result showed, though its Passage's other sentence was shown, is never named; fails_when=the answer names the unshown sentence's handle or quote
  it("names no handle of a sentence no result showed", async () => {
    const program = await outsideProgram();
    try {
      const found = await called(program.agent, "search", {
        phrases: ["new cranes arrived"],
        cited: true,
      });
      expect(found.refused, found.text).toBe(false);
      const shown = [...found.text.matchAll(/\[:(\d+)\.(\d+)[a-z]{2}\]/g)];
      expect(shown, found.text).toHaveLength(1);
      expect(found.text).not.toContain("Dredging");
      const [, number, index] = shown[0] ?? [];
      const next = `[:${number}.${Number(index) + 1}]`;
      const { quotes, out } = await program.write(`The north channel was finished ${next}.`);
      expect(quotes).toEqual([]);
      expect(JSON.stringify(out.citations)).not.toContain("Dredging");
      expect(JSON.stringify(out.citations)).not.toContain("Closest given");
    } finally {
      await program.close();
    }
  });

  // protects=the record keeps the newest Passages up to its bound and counts only the handles a result showed, of sentences its Passage has; fails_when=it grows without bound, drops the newest, or counts a handle never shown
  it("keeps a bounded record of the handles shown", () => {
    const given = createGivenHandles(2);
    const entry = (handle: string) =>
      ({
        handle,
        number: null,
        spans: [{ index: 1 }],
        checkOf: () => "",
        shortTag: (index: number) => `[cite:${handle}.${index}]`,
      }) as unknown as PassageCiteEntry;
    for (const handle of ["a", "b", "c", "b", "d"]) given.add(entry(handle));
    given.show("[cite:a.1] [cite:b.1] [cite:c.1] [cite:d.2]");
    given.add(entry("d"));
    given.show("[cite:d.1]");
    expect([...given.shown()].map(({ entry, index }) => entry.shortTag(index))).toEqual([
      "[cite:b.1]",
      "[cite:d.1]",
    ]);
  });

  // protects=a short handle shown with check letters other than its sentence's doesn't count that sentence as shown; fails_when=a mistyped check marks the sentence shown
  it("counts a short handle shown only with its sentence's own check letters", () => {
    const given = createGivenHandles();
    given.add({
      handle: "harbour-1",
      number: 7,
      spans: [{ index: 1 }, { index: 2 }],
      checkOf: (index: number) => (index === 1 ? "ab" : "cd"),
      shortTag: (index: number) => `[:7.${index}]`,
    } as unknown as PassageCiteEntry);
    given.show("[:7.1cd] [:7.2ab]");
    expect([...given.shown()]).toEqual([]);
    given.show("[:7.2cd]");
    expect([...given.shown()].map(({ index }) => index)).toEqual([2]);
  });
});
