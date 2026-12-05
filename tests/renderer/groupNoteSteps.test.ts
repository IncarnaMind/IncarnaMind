/**
 * Grouping conversation steps and the live working line (#3940): one row per Document, runs of
 * Document reads collapsed into one count row, no percentages, failed steps kept visible, and
 * flicker-free live counts across sequential, parallel, and separated read runs.
 */
import { describe, expect, test } from "vitest";
import { AGENT_TOOLS, type NoteStep } from "../../src/core/api";
import {
  failedStepsOf,
  groupNoteSteps,
  isFailedStep,
  liveReadRun,
  trailingReadRun,
} from "../../src/renderer/src/components/noteAsk/groupNoteSteps";
import { doingOf, failedCallText } from "../../src/renderer/src/components/noteAsk/ownAskWords";
import { translate } from "../../src/shared/i18n";
import { countUniqueReads } from "../../src/shared/noteRead";

const readDoc = (documentId: string, summary: string, part?: number): NoteStep => ({
  kind: "call",
  tool: "read_passages",
  summary,
  documentId,
  ...(part !== undefined && { part }),
});

const failedRead = (summary: string): NoteStep => ({
  kind: "call",
  tool: "read_passages",
  summary,
  done: false,
});

describe("groupNoteSteps (#3940)", () => {
  // protects=a single Document read in multiple parts then whole collapses into one read row with no duplicates and no percentage; fails_when=the same Document appears multiple times
  test("deduplicates one Document read in three parts and then whole", () => {
    const steps: NoteStep[] = [
      readDoc("d1", "Annual report 2026", 33),
      readDoc("d1", "Annual report 2026", 66),
      readDoc("d1", "Annual report 2026"),
    ];
    expect(groupNoteSteps(steps)).toEqual([
      {
        kind: "reads",
        documents: [{ key: "id:d1", documentId: "d1", summary: "Annual report 2026" }],
      },
    ]);
  });

  // protects=two Documents read in alternating parts collapse into one reads row with each Document once in first-seen order; fails_when=alternating parts create four rows or lose order
  test("collapses alternating multi-part reads of two Documents in first-seen order", () => {
    const steps: NoteStep[] = [
      readDoc("d1", "Ferry interview 1", 50),
      readDoc("d2", "Ferry interview 2", 40),
      readDoc("d1", "Ferry interview 1"),
      readDoc("d2", "Ferry interview 2"),
    ];
    expect(groupNoteSteps(steps)).toEqual([
      {
        kind: "reads",
        documents: [
          { key: "id:d1", documentId: "d1", summary: "Ferry interview 1" },
          { key: "id:d2", documentId: "d2", summary: "Ferry interview 2" },
        ],
      },
    ]);
  });

  // protects=in-between AI remarks (said) never split a consecutive run of Document reads; fails_when=a remark between reads splits one count into two rows
  test("keeps consecutive Document reads grouped across in-between AI remarks", () => {
    const steps: NoteStep[] = [
      readDoc("d1", "Interview 1"),
      { kind: "said", text: "Checking the next interview." },
      readDoc("d2", "Interview 2"),
      { kind: "said", text: "Reading one more." },
      readDoc("d3", "Interview 3"),
    ];
    expect(groupNoteSteps(steps)).toEqual([
      {
        kind: "reads",
        documents: [
          { key: "id:d1", documentId: "d1", summary: "Interview 1" },
          { key: "id:d2", documentId: "d2", summary: "Interview 2" },
          { key: "id:d3", documentId: "d3", summary: "Interview 3" },
        ],
      },
    ]);
  });

  // protects=a non-read step between reads separates the two read runs while keeping changes, commands, files and pages as one row each; fails_when=non-read steps merge or disappear
  test("separates read runs across non-read steps such as Note changes and commands", () => {
    const change: NoteStep = { kind: "call", tool: "propose_changes", summary: "Harbour notes" };
    const command: NoteStep = {
      kind: "own",
      action: { kind: "command", value: "python3 calc.py" },
    };
    const steps: NoteStep[] = [
      readDoc("d1", "Doc 1"),
      readDoc("d2", "Doc 2"),
      change,
      command,
      readDoc("d3", "Doc 3"),
    ];
    expect(groupNoteSteps(steps)).toEqual([
      {
        kind: "reads",
        documents: [
          { key: "id:d1", documentId: "d1", summary: "Doc 1" },
          { key: "id:d2", documentId: "d2", summary: "Doc 2" },
        ],
      },
      { kind: "step", step: change },
      { kind: "step", step: command },
      {
        kind: "reads",
        documents: [{ key: "id:d3", documentId: "d3", summary: "Doc 3" }],
      },
    ]);
  });

  // protects=0, 1, 2, 10, and 40 Documents group cleanly without dropping any Document; fails_when=large runs drop entries or miscount
  test.each([0, 1, 2, 10, 40])("groups %i distinct Documents accurately", (count) => {
    const steps: NoteStep[] = Array.from({ length: count }, (_, index) =>
      readDoc(`d${index + 1}`, `Document ${index + 1}`),
    );
    const grouped = groupNoteSteps(steps);
    if (count === 0) {
      expect(grouped).toEqual([]);
      return;
    }
    expect(grouped).toHaveLength(1);
    const [row] = grouped;
    expect(row?.kind).toBe("reads");
    if (row?.kind === "reads") {
      expect(row.documents).toHaveLength(count);
      expect(row.documents[0]?.summary).toBe("Document 1");
      expect(row.documents.at(-1)?.summary).toBe(`Document ${count}`);
    }
  });

  // protects=failed Document reads and failed own steps are never swallowed into a read count and are returned by failedStepsOf; fails_when=a failed read merges into successful reads or vanishes
  test("keeps failed reads and failed own steps visible outside grouped read runs", () => {
    const unreadable = failedRead("Corrupt scan.pdf");
    const retriedUnreadable = failedRead("Corrupt scan.pdf");
    const failedOwn: NoteStep = {
      kind: "own",
      action: { kind: "command", value: "python3 broken.py" },
      failed: true,
    };
    const deniedOwn: NoteStep = {
      kind: "own",
      action: { kind: "command", value: "python3 declined.py" },
      by: "deny",
      failed: true,
    };
    const steps: NoteStep[] = [
      readDoc("d1", "Good doc 1"),
      unreadable,
      retriedUnreadable,
      readDoc("d2", "Good doc 2"),
      failedOwn,
      deniedOwn,
    ];
    expect(isFailedStep(unreadable)).toBe(true);
    expect(isFailedStep(failedOwn)).toBe(true);
    expect(isFailedStep(deniedOwn)).toBe(false);
    expect(isFailedStep(readDoc("d1", "Good doc 1"))).toBe(false);
    expect(groupNoteSteps(steps)).toEqual([
      { kind: "reads", documents: [{ key: "id:d1", documentId: "d1", summary: "Good doc 1" }] },
      { kind: "step", step: unreadable },
      { kind: "step", step: retriedUnreadable },
      { kind: "reads", documents: [{ key: "id:d2", documentId: "d2", summary: "Good doc 2" }] },
      { kind: "step", step: failedOwn },
      { kind: "step", step: deniedOwn },
    ]);
    expect(failedStepsOf(steps)).toEqual([unreadable, failedOwn]);
  });

  // protects=entry keys use Document/Folder ids never localized text, so two different batches sharing the first two names stay distinct while two parts of one Folder merge and sum unique ids (#3977); fails_when=distinct batches collapse on localized text or Folder parts fail to merge
  test("keys batches by ids and merges multi-part Folder reads by folderId", () => {
    const batchA: NoteStep = {
      kind: "call",
      tool: "read_passages",
      summary: "Meeting, Meeting and 1 more",
      done: true,
      documentIds: ["d1", "d2", "d3"],
      readBatch: { names: ["Meeting", "Meeting"], total: 3 },
    };
    const batchB: NoteStep = {
      kind: "call",
      tool: "read_passages",
      summary: "Meeting, Meeting and 1 more",
      done: true,
      documentIds: ["d4", "d5", "d6"],
      readBatch: { names: ["Meeting", "Meeting"], total: 3 },
    };
    const groupedBatches = groupNoteSteps([batchA, batchB]);
    expect(groupedBatches).toHaveLength(1);
    const [batchRow] = groupedBatches;
    expect(batchRow?.kind).toBe("reads");
    if (batchRow?.kind === "reads") {
      expect(batchRow.documents).toHaveLength(2);
      expect(batchRow.documents[0]?.key).not.toBe(batchRow.documents[1]?.key);
      expect(countUniqueReads(batchRow.documents)).toBe(6);
    }

    const folderPart1: NoteStep = {
      kind: "call",
      tool: "read_passages",
      summary: "Harbour · 6 Documents",
      done: true,
      documentIds: ["h1", "h2", "h3", "h4", "h5", "h6"],
      readBatch: { names: ["Doc 1", "Doc 2"], total: 6, folderId: "f-harbour", folder: "Harbour" },
    };
    const folderPart2: NoteStep = {
      kind: "call",
      tool: "read_passages",
      summary: "Harbour · 6 Documents",
      done: true,
      documentIds: ["h6", "h7", "h8", "h9", "h10", "h11"],
      readBatch: { names: ["Doc 6", "Doc 7"], total: 6, folderId: "f-harbour", folder: "Harbour" },
    };
    const groupedFolder = groupNoteSteps([folderPart1, folderPart2]);
    expect(groupedFolder).toHaveLength(1);
    const [folderRow] = groupedFolder;
    expect(folderRow?.kind).toBe("reads");
    if (folderRow?.kind === "reads") {
      expect(folderRow.documents).toHaveLength(1);
      expect(folderRow.documents[0]?.key).toBe("folder:f-harbour");
      expect(folderRow.documents[0]?.readBatch?.total).toBe(11);
      expect(countUniqueReads(folderRow.documents)).toBe(11);
    }
  });
});

describe("trailingReadRun and liveReadRun (#3940, #4046)", () => {
  // protects=once read_passages has returned and the AI is thinking or silent, liveReadRun returns null so the working line shows Thinking rather than hanging on Reading, while trailingReadRun still counts the finished reads for the step list (#4046); fails_when=a finished read keeps liveReadRun non-null during thinking or silence
  test("clears liveReadRun as soon as doing leaves read_passages, including thinking and silence (#4046)", () => {
    const oneRead = [readDoc("d1", "Ferry interview 1")];
    const twoReads = [readDoc("d1", "Ferry interview 1"), readDoc("d2", "Ferry interview 2")];
    expect(trailingReadRun(oneRead)).toHaveLength(1);
    expect(trailingReadRun(twoReads)).toHaveLength(2);
    expect(liveReadRun(oneRead, { kind: "thinking" })).toBeNull();
    expect(liveReadRun(twoReads, { kind: "thinking" })).toBeNull();
    expect(liveReadRun(twoReads, null)).toBeNull();
    expect(
      liveReadRun([...twoReads, { kind: "said", text: "Here is the summary." }], {
        kind: "thinking",
      }),
    ).toBeNull();
    expect(
      liveReadRun(twoReads, {
        kind: "call",
        tool: "propose_changes",
        summary: "Harbour notes",
        count: 1,
      }),
    ).toBeNull();
    expect(
      liveReadRun(twoReads, { kind: "background", reply: "Running", command: true }),
    ).toBeNull();
  });

  // protects=multi-Document read_passages steps collapse immediately into Read N Documents done while liveReadRun clears on thinking (#4046); fails_when=a multi-Document read stays at 1 Document or lingers as live reading once thinking begins
  test("groups multi-Document read_passages steps into Read N Documents done and clears liveReadRun on thinking (#4046)", () => {
    const partOne: NoteStep[] = [
      readDoc("d1", "Harbour A"),
      readDoc("d2", "Harbour B"),
      readDoc("d3", "Harbour C"),
    ];
    expect(groupNoteSteps(partOne)).toEqual([
      {
        kind: "reads",
        documents: [
          { key: "id:d1", documentId: "d1", summary: "Harbour A" },
          { key: "id:d2", documentId: "d2", summary: "Harbour B" },
          { key: "id:d3", documentId: "d3", summary: "Harbour C" },
        ],
      },
    ]);
    expect(liveReadRun(partOne, { kind: "thinking" })).toBeNull();
    expect(
      liveReadRun(partOne, {
        kind: "call",
        tool: "read_passages",
        summary: "Harbour D",
        count: 4,
      }),
    ).toEqual({ count: 4, summary: "Harbour D" });
  });

  // protects=parallel in-flight Document reads show their live count immediately, while a second read run after a Note change counts only its own run; fails_when=parallel reads stay at 1 or a second read run inflates with earlier reads
  test("counts parallel in-flight reads and isolates read runs separated by other tools", () => {
    expect(
      liveReadRun([], {
        kind: "call",
        tool: "read_passages",
        summary: "Doc 5",
        count: 5,
      }),
    ).toEqual({ count: 5, summary: "Doc 5" });

    const afterEdit: NoteStep[] = [
      readDoc("d1", "Doc 1"),
      readDoc("d2", "Doc 2"),
      { kind: "call", tool: "propose_changes", summary: "Harbour notes" },
    ];
    expect(
      liveReadRun(afterEdit, {
        kind: "call",
        tool: "read_passages",
        summary: "",
        count: 2,
      }),
    ).toEqual({ count: 0, summary: "" });
    expect(
      liveReadRun(afterEdit, {
        kind: "call",
        tool: "read_passages",
        summary: "Doc 3",
        count: 3,
      }),
    ).toEqual({ count: 1, summary: "Doc 3" });
    expect(
      liveReadRun(afterEdit, {
        kind: "call",
        tool: "read_passages",
        summary: "Doc 4",
        count: 4,
      }),
    ).toEqual({ count: 2, summary: "Doc 4" });
  });
});

describe("localized step counts and failure wording (#3940)", () => {
  // protects=multi-Document counts and every failed Tool label are plain localized English and Chinese with counter 个 and no bare 失败 or raw tool names; fails_when=a tool leaks its raw name or Chinese says 失败
  test.each(["en", "zh-CN"] as const)(
    "formats counts and failed Tool steps cleanly in %s",
    (language) => {
      const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
        translate(language, key, params);
      expect(
        doingOf(
          {
            doing: { kind: "call", tool: "read_passages", summary: "Doc 10", count: 10 },
            quiet: false,
            agent: "Claude Code",
            documentsFound: 12,
          },
          t,
        ),
      ).toBe(language === "en" ? "Reading 10 Documents" : "正在读 10 个文档");
      // Single 40-Document batch keeps its bounded label even though count is 40; adding another Document switches to the total count.
      const batch40 = { names: ["Doc 01", "Doc 02"], total: 40 } as const;
      expect(
        doingOf(
          {
            doing: {
              kind: "call",
              tool: "read_passages",
              summary: "Doc 01, Doc 02 and 38 more",
              count: 40,
              readBatch: batch40,
            },
            quiet: false,
            agent: "Claude Code",
            documentsFound: 40,
          },
          t,
        ),
      ).toBe(
        language === "en"
          ? "Reading “Doc 01”, “Doc 02” and 38 more"
          : "正在读“Doc 01”、“Doc 02”等 40 个文档",
      );
      expect(
        doingOf(
          {
            doing: {
              kind: "call",
              tool: "read_passages",
              summary: "Doc 01, Doc 02 and 38 more",
              count: 41,
              readBatch: batch40,
            },
            quiet: false,
            agent: "Claude Code",
            documentsFound: 41,
          },
          t,
        ),
      ).toBe(language === "en" ? "Reading 41 Documents" : "正在读 41 个文档");
      expect(t("noteColumn.readDocs", { count: 10 })).toBe(
        language === "en" ? "Read 10 Documents" : "读了 10 个文档",
      );
      expect(failedCallText("read_passages", "Broken.pdf", t)).toBe(
        language === "en" ? "Couldn’t read “Broken.pdf”" : "无法读取“Broken.pdf”",
      );
      expect(failedCallText("read_passages", "", t)).toBe(
        language === "en" ? "Couldn’t read a Document" : "无法读取文档",
      );
      for (const tool of AGENT_TOOLS) {
        for (const summary of ["Report", ""]) {
          const text = failedCallText(tool, summary, t);
          expect(text, `${language} ${tool}`).not.toBe("");
          if (tool.includes("_")) expect(text, `${language} ${tool}`).not.toContain(tool);
          expect(text, `${language} ${tool}`).not.toMatch(/\{[a-z]+\}|mcp__|失败/);
        }
      }
    },
  );
});
