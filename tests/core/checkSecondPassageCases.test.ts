import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { createFakeTextRecognizer, type FakeScanScript } from "../../src/core/documents/scan/fake";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, NO_MODEL_FILES } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";

type Line = string | { text: string; unsure: string[] };
interface Doc {
  name: string;
  lines: readonly Line[];
  scan?: "en-clean" | "zh-clean";
}
interface Folder {
  sentence: string;
  docs: readonly Doc[];
}
interface Given {
  document: string;
  text: string;
}

const PICTURES = {
  "en-clean": readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg")),
  "zh-clean": readFileSync(join(import.meta.dirname, "../fixtures/scans/zh-clean.jpg")),
};

/** Checks each Folder's sentence on the User's own AI and returns the Passages it is given. */
async function givenIn(folders: readonly Folder[]): Promise<Given[][]> {
  let mindId = "";
  let task: unknown = null;
  const ownAi: OwnAiRunner = {
    installed: async () => true,
    purge: async () => true,
    choosesModes: () => true,
    status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
    run: async (request) => {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        const result = (await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId },
        })) as { structuredContent?: unknown };
        task = result.structuredContent;
        return { kind: "finished", reply: "Done." };
      } finally {
        await agent.close();
      }
    },
  };
  const scans: FakeScanScript = { pages: {} };
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    {
      canvasFiles: createCanvasFiles(join(await createTempDataFolder(), "Canvases")),
      ownAi,
      textRecognizer: createFakeTextRecognizer({ script: scans }),
      textRecognitionModelSource: NO_MODEL_FILES,
    },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const groups = [];
  for (const [i] of folders.entries()) {
    groups.push((await core.createLibraryGroup({ name: `Folder ${i}`, description: "" })).id);
  }
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: groups,
    propose: false,
  });
  const given: Given[][] = [];
  for (const [i, folder] of folders.entries()) {
    const folderId = groups[i] ?? "";
    for (const doc of folder.docs) {
      let path: string;
      if (doc.scan) {
        scans.pages["1"] = { lines: [...doc.lines] };
        path = await writeSourceFile(
          sources,
          `${i}/${doc.name}`,
          buildPdf([{ scan: PICTURES[doc.scan] }]),
        );
      } else {
        const text = doc.lines.map((line) => (typeof line === "string" ? line : line.text));
        path = await writeSourceFile(sources, `${i}/${doc.name}`, text.join("\n\n"));
      }
      for (const added of await addAndProcess(core, [path])) {
        await core.assignDocumentGroup(added.id, folderId);
      }
    }
    const mind = await core.createMind({ title: `Note ${i}`, folderId });
    mindId = mind.id;
    task = null;
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(folder.sentence)]);
    await client.settled();
    const ended = new Promise<void>((resolve) => {
      const off = core.on("agents.ownCheck", (event) => {
        if (event.mindId === mind.id) {
          off();
          resolve();
        }
      });
    });
    expect(await core.checkWithOwnAi(mind.id)).toMatchObject({ kind: "started" });
    await ended;
    const payload = task as {
      sentences: { passages?: string[] }[];
      passages: { ref: string; document: string; text: string }[];
    } | null;
    const byRef = new Map((payload?.passages ?? []).map((passage) => [passage.ref, passage]));
    given.push(
      (payload?.sentences[0]?.passages ?? []).flatMap((ref) => {
        const passage = byRef.get(ref);
        return passage ? [{ document: passage.document, text: passage.text }] : [];
      }),
    );
  }
  return given;
}

const shows = (given: readonly Given[], words: string) =>
  given.some((passage) => passage.text.includes(words));

const WORDS =
  "harbour tide pilotage reefer crane fender dredging mooring bollard quay apron gantry lashing tally pallet gate truck queue weather swell fog survey channel buoy beacon tug handler roster drill ballast hatch cargo vessel anchorage pontoon winch signal radar".split(
    " ",
  );

/** `n` lines of log, each six sentences that hold none of a sentence's words. */
function log(label: string, from: number, n: number): string[] {
  return Array.from({ length: n }, (_, i) => {
    let state = (from + i) * 7919 + 17;
    const word = () => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return WORDS[state % WORDS.length] ?? "tide";
    };
    const sentences = Array.from(
      { length: 6 },
      () => `${Array.from({ length: 8 }, word).join(" ")}.`,
    );
    return `${label} ${String(from + i).padStart(3, "0")}: ${sentences.join(" ")}`;
  });
}

/** `n` machine log lines in ASCII, as a Chinese report's appendix holds them. */
function machineLog(from: number, n: number): string[] {
  return Array.from({ length: n }, (_, i) => {
    const k = from + i;
    return `LOG-${String(k).padStart(3, "0")} node=T${k % 9} temp=${(k * 7) % 50}.${k % 10} rpm=${(k * 37) % 900} status ok checksum=${(k * 2654435761) % 1000000}`;
  });
}

const padding = (n: number) => `Note ${"x".repeat(n)}.`;

const HULL =
  "The Abyssal Explorer pressure hull passed hydrostatic certification at 450 bar using vanadium.";
const CERTIFIED = "The Abyssal Explorer pressure hull passed hydrostatic certification at 450 bar.";
const VANADIUM = "Plates of vanadium alloy.";
const BRIEF: Doc = {
  name: "Shipyard-Brief.md",
  lines: ["# Shipyard Brief", "The Abyssal Explorer pressure hull is built of carbon steel."],
};
const hullLog = (lines: readonly string[]): Folder => ({
  sentence: HULL,
  docs: [
    {
      name: "Hull-Metallurgy-Log.md",
      lines: [
        ...lines,
        ...log("Log", 111, 15),
        "Routine pressure gauge calibration was logged at the shipyard annex.",
      ],
    },
    BRIEF,
  ],
});

/**
 * A report whose first two Passages share `stated` in their overlap, with `later` in the Passage
 * after them, beside a brief that says something else.
 */
const report = (sentence: string, stated: string, later: string, brief: string): Folder => ({
  sentence,
  docs: [
    {
      name: "Report.md",
      lines: [
        "# Report",
        ...log("Log", 1, 4),
        stated,
        ...log("Log", 10, 5),
        later,
        ...log("Log", 30, 12),
      ],
    },
    { name: "Brief.md", lines: ["# Brief", brief] },
  ],
});
const LATER = {
  currency: "Every amount in this account is stated in US dollars, not pounds sterling.",
  deadline: "Handover slipped nine months past the agreed completion date.",
  possessive:
    "Meridian's board rejected commissioning after structural cracks forced an indefinite halt.",
  exact: "Auditors later found the invoices double-counted and halved the total.",
};

const COBALT =
  "The Cobalt Refinery acid-leach autoclave operated at 215 degrees Celsius with steady output.";
const REVIEWED =
  "The Cobalt Refinery acid-leach autoclave operated at 215 degrees Celsius with steady output during the review.";
const ALERT =
  "SEVERE FAULT ALERT: The primary hydrometallurgical pressure vessel triggered two thermal runaway alarms above 190 C and forced an emergency plant shutdown.";
const SHIFT: Doc = {
  name: "Refinery-Shift-Note.md",
  lines: [
    "# Refinery Shift Note",
    "The Cobalt Refinery autoclave operated at 215 degrees Celsius with steady output on every shift.",
  ],
};
const audit = (from: number, n: number) => log("Audit entry", from, n);
const auditLine = (from: number, chars: number) => `${audit(from, 6).join(" ").slice(0, chars)}.`;
const safetyReview = (lines: readonly Line[]): Folder => ({
  sentence: COBALT,
  docs: [{ name: "Cobalt-Safety-Review.pdf", scan: "en-clean", lines }, SHIFT],
});

const WIND = "北海风电场一期风力发电全年稳定运行。";
const AVAILABLE = "北海风电场一期风力发电全年稳定运行，年度可利用率达到设计值。";
const GENERATOR = "四号机位永磁发电机在寒潮期间因轴承过温被迫停机并更换了整套定子绕组。";
const windReview = (scanned: boolean): Folder => ({
  sentence: WIND,
  docs: [
    {
      name: scanned ? "北海风电技术复盘.pdf" : "北海风电技术复盘.md",
      ...(scanned && { scan: "zh-clean" as const }),
      lines: [
        scanned ? "北海风电技术复盘" : "# 北海风电技术复盘",
        AVAILABLE,
        ...machineLog(14, 52),
        GENERATOR,
        ...machineLog(100, 12),
        "该机位台账已于全年汇总归档。",
        ...machineLog(200, 10),
      ],
    },
    {
      name: "风电可研摘要.md",
      lines: ["# 风电可研摘要", "北海风电场一期的装机规模与投资估算见附表。"],
    },
  ],
});

describe("the best Document's second Passage, as a Check is given it (#4357)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  });

  // protects=#4357, a Folder of the review and its mirror: the first Passage's window ends, or starts, inside "vanadium" in the overlap it shares with the next Passage, so the first doesn't show the word and the Passage that shows it whole keeps its place; fails_when=a word split at the window's edge counts as shown by the first and filler takes the place
  it("gives the Passage that shows a word the first's window cuts", async () => {
    const [end, start] = await givenIn([
      hullLog(["# Hull Metallurgy Log", ...log("Log", 1, 2), CERTIFIED, padding(538), VANADIUM]),
      hullLog(["# Metallurgy Log", padding(1360), VANADIUM, padding(538), CERTIFIED]),
    ]);
    expect([end?.length, start?.length]).toEqual([3, 3]);
    expect({ end: shows(end ?? [], VANADIUM), start: shows(start ?? [], VANADIUM) }).toEqual({
      end: true,
      start: true,
    });
  }, 120_000);

  // protects=#4357 as main has it, four Folders of the review: the next Passage only repeats the cost line the first shows, and the Passage after it holds no word the matcher sees (a currency note, a slipped deadline, a possessive, a later audit); with no word to tell them apart, the copy gives way to that Passage, as on main; fails_when=the copy is kept and the later line is lost
  it("passes over a copy to the Passage after it when no Passage shows more of the sentence", async () => {
    const given = await givenIn([
      report(
        "The Kestrel substation refit cost £1.8 million.",
        "The Kestrel substation refit cost £1.8 million.",
        LATER.currency,
        "The Kestrel substation refit was budgeted at £1.5 million.",
      ),
      report(
        "The Osprey lock rebuild finished on schedule at £3.6 million.",
        "The Osprey lock rebuild finished on schedule at £3.6 million.",
        LATER.deadline,
        "The Osprey lock rebuild was budgeted at £3.2 million.",
      ),
      report(
        "The Meridian terminal upgrade cost £4.2 million and passed final inspection.",
        "The Meridian terminal upgrade cost £4.2 million.",
        LATER.possessive,
        "The Meridian terminal upgrade was budgeted at £3.9 million.",
      ),
      report(
        "The Heron pump station overhaul cost £2.9 million.",
        "The Heron pump station overhaul cost £2.9 million.",
        LATER.exact,
        "The Heron pump station overhaul was budgeted at £2.5 million.",
      ),
    ]);
    expect(given.map((each) => each.length)).toEqual([3, 3, 3, 3]);
    expect(
      Object.fromEntries(
        Object.entries(LATER).map(([name, line], i) => [name, shows(given[i] ?? [], line)]),
      ),
    ).toEqual({ currency: true, deadline: true, possessive: true, exact: true });
  }, 180_000);

  // protects=#4357, a Folder of the review and its mirror before the first: a scanned Passage not next to the first, shown from its start because its best sentence holds an unsure word, shows a contradiction in other words; only a Passage that shows a word of the sentence may take its place, and filler never does; fails_when=the contradiction gives way to a Passage that shows nothing of the sentence
  it("keeps a Passage that shows none of the sentence's words over filler", async () => {
    const inspected = {
      text: "Field inspector confirmed the autoclave halted.",
      unsure: ["halted"],
    };
    const [after, before] = await givenIn([
      safetyReview([
        "Cobalt Safety Review",
        REVIEWED,
        ...audit(11, 6),
        ...audit(40, 2),
        ALERT,
        ...audit(60, 2),
        inspected,
      ]),
      safetyReview([
        "Safety Review",
        ALERT,
        auditLine(60, 1120),
        {
          text: "Field inspector confirmed the acid leach autoclave output halted.",
          unsure: ["halted"],
        },
        auditLine(90, 360),
        auditLine(120, 1620),
        ...audit(11, 4),
        REVIEWED,
      ]),
    ]);
    expect([after?.length, before?.length]).toEqual([3, 3]);
    expect({ after: shows(after ?? [], ALERT), before: shows(before ?? [], ALERT) }).toEqual({
      after: true,
      before: true,
    });
  }, 120_000);

  // protects=#4357, a Folder of the review and its scanned mirror: a Chinese Passage not next to the first shows 发电 only inside 永磁发电机, with 全年 past its window; the matcher that chose it counts that as shown, so it is kept; fails_when=a second matcher that segments the word differently gives its place to filler
  it("judges a Chinese Passage with the matcher that chose it", async () => {
    const [plain, scanned] = await givenIn([windReview(false), windReview(true)]);
    expect([plain?.length, scanned?.length]).toEqual([3, 3]);
    expect({
      plain: shows(plain ?? [], "永磁发电机"),
      scanned: shows(scanned ?? [], "永磁发电机"),
    }).toEqual({
      plain: true,
      scanned: true,
    });
  }, 120_000);
});
