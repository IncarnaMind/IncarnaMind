import { describe, expect, it } from "vitest";
import {
  buildCustomRequestSchedule,
  type CustomRequestCase,
  type CustomRequestRunResult,
  type CustomRequestsReport,
  DEFAULT_CUSTOM_NOTE_EN,
  DEFAULT_CUSTOM_NOTE_ZH,
  parseCustomRequests,
  renderCustomRequestsMarkdown,
  replyPreview,
  resolveCustomNoteSeed,
  toCustomStandaloneCase,
} from "../../eval/ownAiLive/customRequests";
import { buildSeedNoteUpdate, buildSelectionFromSnapshot } from "../../eval/ownAiLive/noteInspect";
import { detectWireProgramError, formatProgramError } from "../../eval/ownAiLive/programError";
import { buildRequestProfile } from "../../eval/ownAiLive/stretches";

function makeProfile(input: {
  repeat: number;
  mode: "note" | "standalone";
  lang: "en" | "zh";
  shape: string;
  label: string;
  firstWordsMs: number | null;
  totalMs: number;
  errors?: string[];
}) {
  const t0 = 1_700_000_000_000;
  return buildRequestProfile({
    repeat: input.repeat,
    mode: input.mode,
    lang: input.lang,
    shape: input.shape,
    label: input.label,
    startedAtMs: t0,
    finishedAtMs: t0 + input.totalMs,
    firstWordsMs: input.firstWordsMs,
    wireEvents: [],
    traceEvents: [],
    noteSummary: "—",
    checkCounts: null,
    errors: input.errors ?? [],
  });
}

describe("custom --requests parsing and seed resolution (#4392)", () => {
  it("keeps existing request files working with Note arm only and default three-line Note", () => {
    const plain = parseCustomRequests(
      "# comment\nWhat is the headline revenue?\n总结关键数字。\n",
      "legacy.txt",
    );
    expect(plain).toHaveLength(2);
    const [first, second] = plain;
    if (!first || !second) throw new Error("Expected two parsed requests.");
    expect(first).toMatchObject({
      id: "req-1",
      lang: "en",
      arms: ["note"],
      note: "default",
    });
    expect(resolveCustomNoteSeed(first)).toBe(DEFAULT_CUSTOM_NOTE_EN);
    expect(second).toMatchObject({
      id: "req-2",
      lang: "zh",
      arms: ["note"],
      note: "default",
    });
    expect(resolveCustomNoteSeed(second)).toBe(DEFAULT_CUSTOM_NOTE_ZH);

    const legacyJson = parseCustomRequests(
      JSON.stringify([
        "Check Q3 margin.",
        { id: "custom-note", prompt: "Tighten paragraph one.", noteText: "Line A.\nLine B." },
      ]),
    );
    const [legacyFirst, legacySecond] = legacyJson;
    if (!legacyFirst || !legacySecond) throw new Error("Expected two legacy JSON requests.");
    expect(legacyFirst.arms).toEqual(["note"]);
    expect(legacyFirst.note).toBe("default");
    expect(resolveCustomNoteSeed(legacyFirst)).toBe(DEFAULT_CUSTOM_NOTE_EN);
    expect(legacySecond.arms).toEqual(["note"]);
    expect(legacySecond.note).toBe("default");
    expect(resolveCustomNoteSeed(legacySecond)).toBe("Line A.\nLine B.");
  });

  it("parses arms, empty Note mode, and standalonePrompt overrides", () => {
    const parsed = parseCustomRequests(
      JSON.stringify({
        requests: [
          {
            id: "pair-summary",
            label: "Folder summary",
            lang: "en",
            prompt: "Write a short summary of this folder into the Note.",
            standalonePrompt: "Write a short summary of the files in this folder.",
            arms: ["note", "standalone"],
            note: "empty",
          },
          {
            id: "alone-only",
            prompt: "List all three files.",
            arms: ["standalone", "standalone"],
          },
        ],
      }),
    );
    expect(parsed).toHaveLength(2);
    const [pairSummary, aloneOnly] = parsed;
    if (!pairSummary || !aloneOnly) throw new Error("Expected two parsed entries.");
    expect(pairSummary).toMatchObject({
      id: "pair-summary",
      label: "Folder summary",
      lang: "en",
      arms: ["note", "standalone"],
      note: "empty",
      standalonePrompt: "Write a short summary of the files in this folder.",
    });
    expect(resolveCustomNoteSeed(pairSummary)).toBe("");
    expect(toCustomStandaloneCase(pairSummary).standalonePrompt).toBe(
      "Write a short summary of the files in this folder.",
    );

    expect(aloneOnly.arms).toEqual(["standalone"]);
    expect(toCustomStandaloneCase(aloneOnly).standalonePrompt).toBe("List all three files.");
  });

  it("rejects invalid arms, invalid note mode, or conflicting empty note with noteText", () => {
    expect(() => parseCustomRequests(JSON.stringify([{ prompt: "Hi", arms: [] }]))).toThrow(
      /invalid "arms"/,
    );
    expect(() =>
      parseCustomRequests(JSON.stringify([{ prompt: "Hi", arms: ["browser"] }])),
    ).toThrow(/unknown arm/);
    expect(() => parseCustomRequests(JSON.stringify([{ prompt: "Hi", note: "blank" }]))).toThrow(
      /invalid "note"/,
    );
    expect(() =>
      parseCustomRequests(JSON.stringify([{ prompt: "Hi", note: "empty", noteText: "Not empty" }])),
    ).toThrow(/cannot combine "note": "empty"/);
  });

  it("validates optional selection against noteText and carries it through for Note arm only", () => {
    const parsed = parseCustomRequests(
      JSON.stringify([
        {
          id: "sel-edit",
          prompt: "Make this tighter.",
          noteText:
            "First paragraph stays.\nSecond paragraph has the target words here.\nThird stays.",
          selection: "the target words",
          arms: ["note", "standalone"],
        },
      ]),
    );
    expect(parsed).toHaveLength(1);
    const [entry] = parsed;
    if (!entry) throw new Error("Expected parsed selection entry.");
    expect(entry.selection).toBe("the target words");
    expect(entry.noteText).toContain("the target words");
    // Standalone arm ignores selection and uses the prompt as before.
    expect(toCustomStandaloneCase(entry)).toEqual({
      lang: "en",
      shape: "sel-edit",
      label: "sel-edit: Make this tighter.",
      notePrompt: "Make this tighter.",
      standalonePrompt: "Make this tighter.",
    });

    // Build exact renderer-equivalent NoteSelectionBlock payload from seeded snapshot.
    const update = buildSeedNoteUpdate(entry.noteText ?? "");
    const built = buildSelectionFromSnapshot({ state: update }, entry.selection ?? "");
    expect(built.quote).toBe("the target words");
    expect(built.selection).toHaveLength(1);
    expect(built.selection[0]?.blockId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(built.selection[0]?.before).toBe("Second paragraph has ");
    expect(built.selection[0]?.after).toBe(" here.");

    // Missing from noteText, repeated in noteText, missing noteText, or empty/non-string selection are refused.
    expect(() =>
      parseCustomRequests(
        JSON.stringify([
          {
            prompt: "Tighten.",
            noteText: "Only other words.",
            selection: "missing phrase",
          },
        ]),
      ),
    ).toThrow(/not found in "noteText"/);
    expect(() =>
      parseCustomRequests(
        JSON.stringify([
          {
            prompt: "Tighten.",
            noteText: "repeat here and repeat here.",
            selection: "repeat",
          },
        ]),
      ),
    ).toThrow(/exactly once in "noteText"/);
    expect(() =>
      parseCustomRequests(JSON.stringify([{ prompt: "Tighten.", selection: "Northwind" }])),
    ).toThrow(/without "noteText"/);
    expect(() =>
      parseCustomRequests(
        JSON.stringify([{ prompt: "Tighten.", noteText: "Some text.", selection: "" }]),
      ),
    ).toThrow(/invalid "selection"/);
  });
});

describe("custom --requests alternation schedule (#4392)", () => {
  const requests: CustomRequestCase[] = parseCustomRequests(
    JSON.stringify([
      { id: "q1", prompt: "First question", arms: ["note", "standalone"] },
      { id: "q2", prompt: "Second question", arms: ["note", "standalone"] },
      { id: "q3", prompt: "Note-only question", arms: ["note"] },
    ]),
  );

  it("alternates Note and standalone within each repeat across multiple repeats", () => {
    const schedule = buildCustomRequestSchedule(requests, 2);
    expect(schedule.map((s) => `R${s.repeat}:${s.request.id}:${s.arm}`)).toEqual([
      "R1:q1:note",
      "R1:q1:standalone",
      "R1:q2:note",
      "R1:q2:standalone",
      "R1:q3:note",
      "R2:q1:note",
      "R2:q1:standalone",
      "R2:q2:note",
      "R2:q2:standalone",
      "R2:q3:note",
    ]);

    // Specifically assert arms alternate immediately for two-arm requests rather than batching by arm.
    for (const repeat of [1, 2]) {
      const twoArmSteps = schedule.filter(
        (s) => s.repeat === repeat && (s.request.id === "q1" || s.request.id === "q2"),
      );
      expect(twoArmSteps.map((s) => s.arm)).toEqual(["note", "standalone", "note", "standalone"]);
    }
  });

  it("omits standalone steps when the program does not support standalone ACP", () => {
    const schedule = buildCustomRequestSchedule(requests, 2, { standaloneSupported: false });
    expect(schedule.map((s) => `R${s.repeat}:${s.request.id}:${s.arm}`)).toEqual([
      "R1:q1:note",
      "R1:q2:note",
      "R1:q3:note",
      "R2:q1:note",
      "R2:q2:note",
      "R2:q3:note",
    ]);
  });
});

describe("custom --requests side-by-side report rendering (#4392)", () => {
  it("renders both arms side by side with Note change/chars, 300-char reply previews, and failed replies", () => {
    const requests = parseCustomRequests(
      JSON.stringify([
        {
          id: "sum",
          label: "Summary into empty Note",
          prompt: "Summarise this folder into the Note.",
          arms: ["note", "standalone"],
          note: "empty",
        },
        {
          id: "err",
          label: "Quota failure check",
          prompt: "Compare the three files.",
          arms: ["note", "standalone"],
        },
      ]),
    );

    const longReply = `${"A".repeat(310)} tail-beyond-300`;
    expect(replyPreview(longReply)).toBe(`${"A".repeat(300)}…`);

    const quotaReply = "⚠ Quota exceeded for model. Reset in 45m.";
    const detected = detectWireProgramError({
      wireEvents: [],
      reply: quotaReply,
      programId: "antigravity",
    });
    if (!detected) throw new Error("Expected quota warning to be detected as a program error.");
    const formattedQuotaErr = formatProgramError(detected);

    const results: CustomRequestRunResult[] = [
      {
        repeat: 1,
        requestId: "sum",
        label: "Summary into empty Note",
        lang: "en",
        arm: "note",
        prompt: "Summarise this folder into the Note.",
        failed: false,
        firstOnScreenMs: 1200,
        doneMs: 3400,
        modelTurns: 2,
        ourToolsCount: 3,
        ourToolsByName: { search: 1, read_passages: 1, propose_changes: 1 },
        ourHandlingMs: 85,
        errors: [],
        reply: longReply,
        noteChanged: true,
        noteChars: 245,
        noteText: "x".repeat(245),
        profile: makeProfile({
          repeat: 1,
          mode: "note",
          lang: "en",
          shape: "sum",
          label: "Summary into empty Note",
          firstWordsMs: 1200,
          totalMs: 3400,
        }),
      },
      {
        repeat: 1,
        requestId: "sum",
        label: "Summary into empty Note",
        lang: "en",
        arm: "standalone",
        prompt: "Summarise this folder into the Note.",
        failed: false,
        firstOnScreenMs: 900,
        doneMs: 2800,
        modelTurns: 1,
        ourToolsCount: 0,
        ourToolsByName: {},
        ourHandlingMs: 0,
        errors: [],
        reply: "Standalone summary of the three Markdown files.",
        noteChanged: null,
        noteChars: null,
        noteText: null,
        profile: makeProfile({
          repeat: 1,
          mode: "standalone",
          lang: "en",
          shape: "sum",
          label: "Summary into empty Note",
          firstWordsMs: 900,
          totalMs: 2800,
        }),
      },
      {
        repeat: 1,
        requestId: "err",
        label: "Quota failure check",
        lang: "en",
        arm: "note",
        prompt: "Compare the three files.",
        failed: true,
        firstOnScreenMs: null,
        doneMs: null,
        modelTurns: 1,
        ourToolsCount: 0,
        ourToolsByName: {},
        ourHandlingMs: 0,
        errors: [formattedQuotaErr],
        reply: quotaReply,
        noteChanged: false,
        noteChars: 180,
        noteText: "x".repeat(180),
        profile: makeProfile({
          repeat: 1,
          mode: "note",
          lang: "en",
          shape: "err",
          label: "Quota failure check",
          firstWordsMs: 400,
          totalMs: 450,
          errors: [formattedQuotaErr],
        }),
      },
      {
        repeat: 1,
        requestId: "err",
        label: "Quota failure check",
        lang: "en",
        arm: "standalone",
        prompt: "Compare the three files.",
        failed: false,
        firstOnScreenMs: 750,
        doneMs: 1900,
        modelTurns: 1,
        ourToolsCount: 0,
        ourToolsByName: {},
        ourHandlingMs: 0,
        errors: [],
        reply: "Comparison ok.",
        noteChanged: null,
        noteChars: null,
        noteText: null,
        profile: makeProfile({
          repeat: 1,
          mode: "standalone",
          lang: "en",
          shape: "err",
          label: "Quota failure check",
          firstWordsMs: 750,
          totalMs: 1900,
        }),
      },
    ];

    const report: CustomRequestsReport = {
      program: "antigravity",
      title: "Antigravity",
      host: "source",
      dryRun: true,
      conversationFiles: false,
      standaloneSupported: true,
      docsFolderName: "Harbour Notes",
      docCount: 3,
      mode: null,
      model: null,
      standaloneModel: null,
      modelScope: null,
      repeats: 1,
      startedAt: "2026-12-20T06:00:00.000Z",
      finishedAt: "2026-12-20T06:00:10.000Z",
      requests,
      results,
    };

    const md = renderCustomRequestsMarkdown(report);
    expect(md).toContain("- Folder: `Harbour Notes` (3 files)");
    expect(md).toContain(
      "| R1 | Summary into empty Note | EN | 1.20 | 0.90 | 3.40 | 2.80 | 2 | 1 | 3 (85ms: search, read_passages, propose_changes) | yes (245 chars) | none | none |",
    );
    expect(md).toContain(
      `| R1 | Quota failure check | EN | — | 0.75 | — | 1.90 | 1 | 1 | 0 | failed | failed: ${formattedQuotaErr} | none |`,
    );
    expect(md).toContain(`${"A".repeat(300)}…`);
    expect(md).not.toContain("tail-beyond-300");
    expect(md).toContain("Standalone summary of the three Markdown files.");
    expect(md).toContain(`failed (${formattedQuotaErr})`);
  });

  it("renders medians excluding failed runs when repeats > 1", () => {
    const requests = parseCustomRequests(
      JSON.stringify([
        {
          id: "q1",
          label: "Two-repeat pair",
          prompt: "Check totals.",
          arms: ["note", "standalone"],
        },
      ]),
    );
    const results: CustomRequestRunResult[] = [
      {
        repeat: 1,
        requestId: "q1",
        label: "Two-repeat pair",
        lang: "en",
        arm: "note",
        prompt: "Check totals.",
        failed: false,
        firstOnScreenMs: 1000,
        doneMs: 2000,
        modelTurns: 2,
        ourToolsCount: 2,
        ourToolsByName: { search: 1, read_passages: 1 },
        ourHandlingMs: 40,
        errors: [],
        reply: "Note R1 reply.",
        noteChanged: false,
        noteChars: 0,
        noteText: "",
        profile: makeProfile({
          repeat: 1,
          mode: "note",
          lang: "en",
          shape: "q1",
          label: "Two-repeat pair",
          firstWordsMs: 1000,
          totalMs: 2000,
        }),
      },
      {
        repeat: 1,
        requestId: "q1",
        label: "Two-repeat pair",
        lang: "en",
        arm: "standalone",
        prompt: "Check totals.",
        failed: true,
        firstOnScreenMs: null,
        doneMs: null,
        modelTurns: 1,
        ourToolsCount: 0,
        ourToolsByName: {},
        ourHandlingMs: 0,
        errors: ["program error: service unavailable"],
        reply: "Error: service unavailable",
        noteChanged: null,
        noteChars: null,
        noteText: null,
        profile: makeProfile({
          repeat: 1,
          mode: "standalone",
          lang: "en",
          shape: "q1",
          label: "Two-repeat pair",
          firstWordsMs: 500,
          totalMs: 500,
          errors: ["program error: service unavailable"],
        }),
      },
      {
        repeat: 2,
        requestId: "q1",
        label: "Two-repeat pair",
        lang: "en",
        arm: "note",
        prompt: "Check totals.",
        failed: false,
        firstOnScreenMs: 1400,
        doneMs: 3000,
        modelTurns: 2,
        ourToolsCount: 2,
        ourToolsByName: { search: 1, read_passages: 1 },
        ourHandlingMs: 60,
        errors: [],
        reply: "Note R2 reply.",
        noteChanged: false,
        noteChars: 0,
        noteText: "",
        profile: makeProfile({
          repeat: 2,
          mode: "note",
          lang: "en",
          shape: "q1",
          label: "Two-repeat pair",
          firstWordsMs: 1400,
          totalMs: 3000,
        }),
      },
      {
        repeat: 2,
        requestId: "q1",
        label: "Two-repeat pair",
        lang: "en",
        arm: "standalone",
        prompt: "Check totals.",
        failed: false,
        firstOnScreenMs: 800,
        doneMs: 2200,
        modelTurns: 1,
        ourToolsCount: 0,
        ourToolsByName: {},
        ourHandlingMs: 0,
        errors: [],
        reply: "Alone R2 reply.",
        noteChanged: null,
        noteChars: null,
        noteText: null,
        profile: makeProfile({
          repeat: 2,
          mode: "standalone",
          lang: "en",
          shape: "q1",
          label: "Two-repeat pair",
          firstWordsMs: 800,
          totalMs: 2200,
        }),
      },
    ];

    const md = renderCustomRequestsMarkdown({
      program: "antigravity",
      title: "Antigravity",
      host: "source",
      dryRun: true,
      conversationFiles: false,
      standaloneSupported: true,
      docsFolderName: "Sample",
      docCount: 3,
      mode: null,
      model: null,
      standaloneModel: null,
      modelScope: null,
      repeats: 2,
      startedAt: "2026-12-20T06:00:00.000Z",
      finishedAt: "2026-12-20T06:00:20.000Z",
      requests,
      results,
    });

    expect(md).toContain("## Summary (medians across successful repeats, side by side)");
    expect(md).toContain(
      "| Two-repeat pair | EN | 1.20 | 0.80 | 2.50 | 2.20 | 2 | 1 | 2 (50ms) | no (0 chars) | none | 1/2 failed: program error: service unavailable |",
    );
    expect(md).toContain("## Per-repeat runs (side by side)");
  });

  it("reports whether a Note change landed or waited as a Proposal", () => {
    const requests = parseCustomRequests(
      JSON.stringify([
        {
          id: "sel-wait",
          label: "Selection edit waiting",
          prompt: "Rewrite the whole note.",
          noteText: "Line one.\nLine two.",
          selection: "Line one.",
          arms: ["note"],
        },
        {
          id: "sel-land",
          label: "Selection edit landed",
          prompt: "Shorten this.",
          noteText: "Line one.\nLine two.",
          selection: "Line one.",
          arms: ["note"],
        },
      ]),
    );
    const md = renderCustomRequestsMarkdown({
      program: "antigravity",
      title: "Antigravity",
      host: "source",
      dryRun: true,
      conversationFiles: true,
      standaloneSupported: true,
      docsFolderName: "Sample",
      docCount: 1,
      mode: null,
      model: null,
      standaloneModel: null,
      modelScope: null,
      repeats: 1,
      startedAt: "2026-12-20T06:00:00.000Z",
      finishedAt: "2026-12-20T06:00:10.000Z",
      requests,
      results: [
        {
          repeat: 1,
          requestId: "sel-wait",
          label: "Selection edit waiting",
          lang: "en",
          arm: "note",
          prompt: "Rewrite the whole note.",
          failed: false,
          firstOnScreenMs: 500,
          doneMs: 1200,
          modelTurns: 1,
          ourToolsCount: 1,
          ourToolsByName: { propose_changes: 1 },
          ourHandlingMs: 20,
          errors: [],
          reply: "Proposed.",
          noteChanged: true,
          noteChangeKind: "waiting",
          waitingProposals: 2,
          noteChars: 32,
          noteText: "Line one.\nLine two.",
          profile: makeProfile({
            repeat: 1,
            mode: "note",
            lang: "en",
            shape: "sel-wait",
            label: "Selection edit waiting",
            firstWordsMs: 500,
            totalMs: 1200,
          }),
        },
        {
          repeat: 1,
          requestId: "sel-land",
          label: "Selection edit landed",
          lang: "en",
          arm: "note",
          prompt: "Shorten this.",
          failed: false,
          firstOnScreenMs: 400,
          doneMs: 900,
          modelTurns: 1,
          ourToolsCount: 1,
          ourToolsByName: { propose_changes: 1 },
          ourHandlingMs: 15,
          errors: [],
          reply: "Done.",
          noteChanged: true,
          noteChangeKind: "landed",
          waitingProposals: 0,
          noteChars: 18,
          noteText: "Short.\nLine two.",
          profile: makeProfile({
            repeat: 1,
            mode: "note",
            lang: "en",
            shape: "sel-land",
            label: "Selection edit landed",
            firstWordsMs: 400,
            totalMs: 900,
          }),
        },
      ],
    });
    expect(md).toContain("| waiting (2 Proposals, 32 chars) |");
    expect(md).toContain("| landed (18 chars) |");
  });
});
