import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  DATABASE_FILE,
  type Executor,
  type ExportPreferences,
  type GettingStarted,
  InvalidInputError,
  type WorkKind,
} from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";

/**
 * Export uses Word until the User saves other options, and the deliverables leave Questions
 * out. A Word file tracks the User's edits and comments on failed checks (#107); whether it
 * marks AI text is the User's to say (#1380).
 */
const DEFAULT_WORD = {
  includeQuestions: false,
  trackChanges: true,
  markAiText: null,
  commentFailedChecks: true,
} as const;

const DEFAULT_EXPORT = {
  format: "docx",
  docx: DEFAULT_WORD,
  pdf: { includeQuestions: false },
  html: { includeQuestions: false },
  "share-page": { includeQuestions: false, citationCards: true, checkedLine: false },
} as const;

const PDF_EXPORT = {
  format: "pdf",
  docx: { ...DEFAULT_WORD, markAiText: "leave" },
  pdf: { includeQuestions: true },
  html: { includeQuestions: false },
  "share-page": { includeQuestions: true, citationCards: false, checkedLine: true },
  theirChanges: "accepted",
} as const;

describe("Settings", () => {
  test("the old switch for recording meetings, on or off, is ignored", async () => {
    for (const old of [true, false]) {
      const dataDir = await createTempDataFolder();
      startCore(dataDir).close();
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      const at = new Date().toISOString();
      db.run(
        "INSERT INTO device_settings (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        [crypto.randomUUID(), "meetingsEnabled", JSON.stringify(old), at, at],
      );
      db.close();
      const core = startCore(dataDir);
      expect(Object.keys((await core.getSettings()).device)).not.toContain("meetingsEnabled");
      core.close();
    }
  });

  test("a new data folder starts with the defaults", async () => {
    const core = startCore(await createTempDataFolder());

    expect(await core.getSettings()).toEqual({
      user: {
        language: "system",
        chatModel: null,
        callHelpModel: "answers",
        suggestWhileWriting: false,
        leaveOutOwnFiles: true,
        checkAssistantWrites: false,
        exportOptions: DEFAULT_EXPORT,
        authorName: null,
        personId: null,
        monthlyCap: null,
        keepWebPageLook: false,
        citationNumbers: false,
        recentCitationStyles: [],
        newMindStyle: { font: "default", size: "default" },
        meetingWords: [],
        transcriptScript: null,
      },
      device: {
        sidebarWidth: 248,
        noteColumnWidth: 360,
        sidebarHidden: false,
        sandboxNoticeDismissed: false,
        updateDismissed: null,
        openedBefore: false,
        gettingStarted: {
          started: false,
          citationChecked: false,
          mistakeSeen: false,
          indexed: false,
          askedOwn: false,
          askedReady: false,
          exported: false,
          hidden: false,
          seen: false,
          recorded: false,
          notesWritten: false,
          agentNoteSeen: false,
        },
        work: [],
        setupFinished: false,
        skillScriptsEnabled: true,
        skillScriptTimeoutSeconds: 60,
        suggestionOffers: 0,
        tips: {},
        meetingSystemAudio: true,
        meetingNotesAgentId: null,
        meetingCallHelpAgentId: null,
        meetingSummaryRoute: null,
        keepMeetingAudio: false,
        transcriptionRoute: null,
        checkDecisionModel: null,
        modelSource: "auto",
        meetingNoticeAccepted: false,
        meetingScreenAsk: true,
        meetingScreenPictureLimit: 30,
        meetingPanel: true,
        meetingPanelHidden: true,
        meetingHelpKeys: {},
        // On from the first start (#3758); a copy with no call watcher leaves the calls off.
        keepRunning: true,
        calendarOffers: true,
        callOffers: false,
        callOffersOff: [],
        motion: "system",
        appearance: "system",
      },
      language: "en",
      scriptSandbox: "none",
      sandboxProblem: null,
      // No capture or transcriber in these tests: Meetings can't record or be transcribed here.
      meetingAudio: "none",
      localTranscription: false,
      author: "Priya Raman",
      chineseScript: "simplified",
    });
  });

  test("say how Skill scripts run here: at the level of the Executor the app gave the core", async () => {
    const executor: Executor = {
      level: "os",
      run: async () => {
        throw new Error("Nothing runs in this test.");
      },
    };
    const core = startCore(await createTempDataFolder(), { executor });

    expect((await core.getSettings()).scriptSandbox).toBe("os");
    expect((await core.getSettings()).sandboxProblem).toBe(null);
    // Not a setting: it can't be changed.
    await expect(
      core.updateSettings({ device: { scriptSandbox: "none" } } as never),
    ).rejects.toThrow(InvalidInputError);
  });

  test("say why the OS sandbox can't start here, as the app found it", async () => {
    const core = startCore(await createTempDataFolder(), {
      sandboxProblem: { kind: "missing", packages: ["bubblewrap", "socat"] },
    });
    const settings = await core.getSettings();
    expect(settings.scriptSandbox).toBe("none");
    expect(settings.sandboxProblem).toEqual({ kind: "missing", packages: ["bubblewrap", "socat"] });
  });

  test.each([
    { system: ["zh-Hans-CN", "en-US"], expected: "zh-CN" },
    { system: ["zh-TW"], expected: "zh-CN" },
    { system: ["en-GB", "zh-CN"], expected: "en" },
    { system: ["fr-FR", "zh-CN"], expected: "zh-CN" },
    { system: ["fr-FR", "de-DE"], expected: "en" },
    { system: [], expected: "en" },
  ])(
    "by default the language follows the OS: $system → $expected",
    async ({ system, expected }) => {
      const core = startCore(await createTempDataFolder(), { systemLanguages: () => system });

      expect((await core.getSettings()).language).toBe(expected);
    },
  );

  test("a chosen language overrides the OS language", async () => {
    const core = startCore(await createTempDataFolder(), { systemLanguages: () => ["en-US"] });

    const settings = await core.updateSettings({ user: { language: "zh-CN" } });

    expect(settings.user.language).toBe("zh-CN");
    expect(settings.language).toBe("zh-CN");
    expect(await core.getSettings()).toEqual(settings);
  });

  test("choosing 'system' again goes back to the OS language", async () => {
    const core = startCore(await createTempDataFolder(), { systemLanguages: () => ["zh-CN"] });
    await core.updateSettings({ user: { language: "en" } });

    const settings = await core.updateSettings({ user: { language: "system" } });

    expect(settings.language).toBe("zh-CN");
  });

  test("per-User and per-device settings change independently", async () => {
    const core = startCore(await createTempDataFolder());

    await core.updateSettings({ device: { sidebarWidth: 320 } });
    const settings = await core.updateSettings({ user: { language: "zh-CN" } });

    expect(settings.user).toEqual({
      language: "zh-CN",
      chatModel: null,
      callHelpModel: "answers",
      suggestWhileWriting: false,
      leaveOutOwnFiles: true,
      checkAssistantWrites: false,
      exportOptions: DEFAULT_EXPORT,
      authorName: null,
      personId: null,
      monthlyCap: null,
      keepWebPageLook: false,
      citationNumbers: false,
      recentCitationStyles: [],
      newMindStyle: { font: "default", size: "default" },
      meetingWords: [],
      transcriptScript: null,
    });
    expect(settings.device).toEqual({
      sidebarWidth: 320,
      noteColumnWidth: 360,
      sidebarHidden: false,
      sandboxNoticeDismissed: false,
      updateDismissed: null,
      openedBefore: false,
      gettingStarted: {
        started: false,
        citationChecked: false,
        mistakeSeen: false,
        indexed: false,
        askedOwn: false,
        askedReady: false,
        exported: false,
        hidden: false,
        seen: false,
        recorded: false,
        notesWritten: false,
        agentNoteSeen: false,
      },
      work: [],
      setupFinished: false,
      skillScriptsEnabled: true,
      skillScriptTimeoutSeconds: 60,
      suggestionOffers: 0,
      tips: {},
      meetingSystemAudio: true,
      meetingNotesAgentId: null,
      meetingCallHelpAgentId: null,
      meetingSummaryRoute: null,
      keepMeetingAudio: false,
      transcriptionRoute: null,
      checkDecisionModel: null,
      modelSource: "auto",
      meetingNoticeAccepted: false,
      meetingScreenAsk: true,
      meetingScreenPictureLimit: 30,
      meetingPanel: true,
      meetingPanelHidden: true,
      meetingHelpKeys: {},
      keepRunning: true,
      calendarOffers: true,
      callOffers: false,
      callOffersOff: [],
      motion: "system",
      appearance: "system",
    });
  });

  test("Citation numbers stay hidden until the User shows them, for every Note and after a restart (#4155)", async () => {
    const dataDir = await createTempDataFolder();
    const before = startCore(dataDir);
    expect((await before.getSettings()).user.citationNumbers).toBe(false);
    expect(
      (await before.updateSettings({ user: { citationNumbers: true } })).user.citationNumbers,
    ).toBe(true);
    await expect(
      before.updateSettings({ user: { citationNumbers: "yes" as unknown as boolean } }),
    ).rejects.toThrow(InvalidInputError);
    before.close();

    const after = startCore(dataDir);
    expect((await after.getSettings()).user.citationNumbers).toBe(true);
    after.close();
  });

  test("a Note's own comments choice is kept, and only a boolean is accepted (#328)", async () => {
    const core = startCore(await createTempDataFolder());
    const docx = { ...DEFAULT_WORD, includeMyComments: true, myCommentsFile: "note-a" };
    const saved = await core.updateSettings({
      user: { exportOptions: { ...DEFAULT_EXPORT, docx } },
    });
    expect(saved.user.exportOptions.docx).toMatchObject({
      includeMyComments: true,
      myCommentsFile: "note-a",
    });
    await expect(
      core.updateSettings({
        user: {
          exportOptions: {
            ...DEFAULT_EXPORT,
            docx: { ...docx, includeMyComments: "yes" },
          } as unknown as ExportPreferences,
        },
      }),
    ).rejects.toThrow();
  });

  test("export options saved before the web page to share (#72) read its defaults", async () => {
    const core = startCore(await createTempDataFolder());
    const { "share-page": _, ...before } = { ...DEFAULT_EXPORT, format: "pdf" as const };

    await core.updateSettings({
      user: { exportOptions: before as unknown as ExportPreferences },
    });

    expect((await core.getSettings()).user.exportOptions).toEqual({
      ...DEFAULT_EXPORT,
      format: "pdf",
    });
  });

  test("whether a Word file marks AI text is not answered until the User answers, and each answer is kept", async () => {
    const dataDir = await createTempDataFolder();
    const before = startCore(dataDir);
    expect((await before.getSettings()).user.exportOptions.docx.markAiText).toBeNull();

    for (const answer of ["mark", "leave"] as const) {
      const saved = await before.updateSettings({
        user: {
          exportOptions: {
            ...DEFAULT_EXPORT,
            docx: { ...DEFAULT_WORD, markAiText: answer },
          },
        },
      });
      expect(saved.user.exportOptions.docx.markAiText).toBe(answer);
    }
    before.close();

    const after = startCore(dataDir);
    expect((await after.getSettings()).user.exportOptions.docx.markAiText).toBe("leave");
    after.close();
  });

  test("where Word and PDF put the Citations is not answered until the User answers, and each answer is kept (#1600)", async () => {
    const dataDir = await createTempDataFolder();
    const before = startCore(dataDir);
    expect((await before.getSettings()).user.exportOptions.citationPlace).toBeUndefined();

    for (const answer of ["list", "footnotes"] as const) {
      const saved = await before.updateSettings({
        user: { exportOptions: { ...DEFAULT_EXPORT, citationPlace: answer } },
      });
      expect(saved.user.exportOptions.citationPlace).toBe(answer);
    }
    before.close();

    const after = startCore(dataDir);
    expect((await after.getSettings()).user.exportOptions.citationPlace).toBe("footnotes");
    after.close();
  });

  test.each([
    { saved: true, read: null, name: "on is not an answer, so the question is asked once" },
    { saved: false, read: "leave", name: "off was a choice not to mark" },
  ])(
    "the switch for marking AI text, saved before it became a question: $name (#1380)",
    async ({ saved, read }) => {
      const dataDir = await createTempDataFolder();
      startCore(dataDir).close();
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      const at = new Date().toISOString();
      db.run(
        "INSERT INTO user_settings (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        [
          crypto.randomUUID(),
          "exportOptions",
          JSON.stringify({
            ...DEFAULT_EXPORT,
            format: "pdf",
            docx: { ...DEFAULT_WORD, markAiText: saved },
          }),
          at,
          at,
        ],
      );
      db.close();

      const core = startCore(dataDir);
      expect((await core.getSettings()).user.exportOptions).toEqual({
        ...DEFAULT_EXPORT,
        format: "pdf",
        docx: { ...DEFAULT_WORD, markAiText: read },
      });
      core.close();
    },
  );

  test("Word options saved before its choices (#107) read marking AI text as not answered", async () => {
    const dataDir = await createTempDataFolder();
    startCore(dataDir).close();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    const at = new Date().toISOString();
    db.run(
      "INSERT INTO user_settings (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      [
        crypto.randomUUID(),
        "exportOptions",
        JSON.stringify({ ...DEFAULT_EXPORT, docx: { includeQuestions: true } }),
        at,
        at,
      ],
    );
    db.close();

    const core = startCore(dataDir);
    expect((await core.getSettings()).user.exportOptions.docx).toEqual({
      ...DEFAULT_WORD,
      includeQuestions: true,
    });
    core.close();
  });

  test("Get started's progress kept before the ready Question reads it as not asked (#123)", async () => {
    const dataDir = await createTempDataFolder();
    const before = startCore(dataDir);
    const kept = {
      started: true,
      citationChecked: false,
      mistakeSeen: false,
      indexed: false,
      askedOwn: true,
      hidden: false,
    };
    await before.updateSettings({
      device: { gettingStarted: kept as unknown as GettingStarted },
    });
    before.close();

    const after = startCore(dataDir);
    expect((await after.getSettings()).device.gettingStarted).toEqual({
      ...kept,
      askedReady: false,
      exported: false,
      seen: false,
      recorded: false,
      notesWritten: false,
      agentNoteSeen: false,
    });
  });

  test("Get started's progress kept before the mistake had its own step takes it from the Citation step, and an absent flag is not a false one", async () => {
    const older = {
      started: true,
      indexed: true,
      askedOwn: true,
      askedReady: false,
      hidden: false,
    };
    for (const { citationChecked, mistakeSeen } of [
      { citationChecked: true, mistakeSeen: true },
      { citationChecked: false, mistakeSeen: false },
    ]) {
      const dataDir = await createTempDataFolder();
      const before = startCore(dataDir);
      await before.updateSettings({
        device: { gettingStarted: { ...older, citationChecked } as unknown as GettingStarted },
      });
      before.close();

      const after = startCore(dataDir);
      expect((await after.getSettings()).device.gettingStarted).toEqual({
        ...older,
        exported: false,
        citationChecked,
        mistakeSeen,
        seen: false,
        recorded: false,
        notesWritten: false,
        agentNoteSeen: false,
      });
      after.close();
    }
  });

  test("a mistake not seen stays unseen when a Citation was checked, once the flag is saved", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const { gettingStarted } = (await core.getSettings()).device;
    await core.updateSettings({
      device: { gettingStarted: { ...gettingStarted, started: true, citationChecked: true } },
    });
    expect((await core.getSettings()).device.gettingStarted).toMatchObject({
      citationChecked: true,
      mistakeSeen: false,
    });
    core.close();
  });

  test("old device progress defaults to not exported; a successful export milestone survives restart", async () => {
    const dataDir = await createTempDataFolder();
    const before = startCore(dataDir);
    const { exported: _exported, ...oldProgress } = (await before.getSettings()).device
      .gettingStarted;
    await before.updateSettings({ device: { gettingStarted: oldProgress as GettingStarted } });
    before.close();
    const after = startCore(dataDir);
    const progress = (await after.getSettings()).device.gettingStarted;
    expect(progress.exported).toBe(false);
    await expect(
      after.updateSettings({
        device: { gettingStarted: { ...progress, exported: "yes" } },
      } as unknown as Parameters<typeof after.updateSettings>[0]),
    ).rejects.toThrow(InvalidInputError);
    await after.updateSettings({ device: { gettingStarted: { ...progress, exported: true } } });
    after.close();
    const reopened = startCore(dataDir);
    expect((await reopened.getSettings()).device.gettingStarted.exported).toBe(true);
    reopened.close();
  });

  test("a width must be a number", async () => {
    const core = startCore(await createTempDataFolder());

    await expect(
      core.updateSettings({ device: { sidebarWidth: null as unknown as number } }),
    ).rejects.toThrow(InvalidInputError);
  });

  test("settings survive a restart", async () => {
    const dataDir = await createTempDataFolder();
    const before = startCore(dataDir);
    const device = {
      sidebarWidth: 300,
      noteColumnWidth: 480,
      sidebarHidden: true,
      sandboxNoticeDismissed: true,
      updateDismissed: "1.2.0",
      openedBefore: true,
      gettingStarted: {
        started: true,
        citationChecked: true,
        mistakeSeen: true,
        indexed: false,
        askedOwn: false,
        askedReady: true,
        exported: true,
        hidden: true,
        seen: false,
        recorded: true,
        notesWritten: false,
        agentNoteSeen: true,
      },
      work: ["legal", "finance"] as WorkKind[],
      setupFinished: true,
      skillScriptsEnabled: false,
      skillScriptTimeoutSeconds: 15,
      suggestionOffers: 1,
      tips: { "add-answer": 2 },
      meetingSystemAudio: false,
      meetingNotesAgentId: null,
      meetingCallHelpAgentId: null,
      meetingSummaryRoute: "previously-authorized-pairing",
      keepMeetingAudio: false,
      transcriptionRoute: "local" as const,
      checkDecisionModel: null,
      modelSource: "modelscope" as const,
      meetingNoticeAccepted: true,
      meetingScreenAsk: false,
      meetingScreenPictureLimit: 5,
      meetingPanel: false,
      meetingPanelHidden: false,
      meetingHelpKeys: { say: "Ctrl+Alt+Q" },
      // Off: a new data folder starts with it on (#3758), so only a change shows it is kept.
      keepRunning: false,
      calendarOffers: false,
      callOffers: false,
      callOffersOff: ["zoom"],
      motion: "reduced" as const,
      appearance: "dark" as const,
    };
    await before.updateSettings({
      user: {
        language: "zh-CN",
        callHelpModel: "fastest",
        suggestWhileWriting: true,
        leaveOutOwnFiles: false,
        checkAssistantWrites: true,
        exportOptions: PDF_EXPORT,
        authorName: "P. Raman",
        personId: "person-1",
        monthlyCap: { amount: 20, currency: "USD" },
        keepWebPageLook: true,
        citationNumbers: true,
        newMindStyle: { font: { family: "Georgia" }, size: "large" },
        meetingWords: ["Priya Raman", "星河科技"],
        transcriptScript: "traditional",
      },
      device,
    });
    before.close();

    const after = startCore(dataDir);

    expect(await after.getSettings()).toEqual({
      user: {
        language: "zh-CN",
        chatModel: null,
        callHelpModel: "fastest",
        suggestWhileWriting: true,
        leaveOutOwnFiles: false,
        checkAssistantWrites: true,
        exportOptions: PDF_EXPORT,
        authorName: "P. Raman",
        personId: "person-1",
        monthlyCap: { amount: 20, currency: "USD" },
        keepWebPageLook: true,
        citationNumbers: true,
        recentCitationStyles: [],
        newMindStyle: { font: { family: "Georgia" }, size: "large" },
        meetingWords: ["Priya Raman", "星河科技"],
        transcriptScript: "traditional",
      },
      device,
      language: "zh-CN",
      scriptSandbox: "none",
      sandboxProblem: null,
      meetingAudio: "none",
      localTranscription: false,
      author: "P. Raman",
      chineseScript: "traditional",
    });
  });

  test.each([
    { name: "an unknown language", patch: { user: { language: "fr" } } },
    { name: "an unknown setting", patch: { user: { theme: "dark" } } },
    { name: "a setting in the wrong group", patch: { device: { language: "en" } } },
    { name: "an unknown group", patch: { secrets: { apiKey: "sk-…" } } },
    { name: "a negative width", patch: { device: { sidebarWidth: -1 } } },
    { name: "a width that isn't a number", patch: { device: { sidebarWidth: "wide" } } },
    { name: "a negative conversation width", patch: { device: { noteColumnWidth: -1 } } },
    {
      name: "a conversation width that isn't a number",
      patch: { device: { noteColumnWidth: "wide" } },
    },
    {
      name: "a new Mind style with a font that isn't a preset or a family",
      patch: { user: { newMindStyle: { font: "comic", size: "default" } } },
    },
    {
      name: "a new Mind style with a size it hasn't got",
      patch: { user: { newMindStyle: { font: "serif", size: "huge" } } },
    },
    { name: "the tabs the app kept before groups", patch: { device: { openMinds: ["mind-a"] } } },
    {
      name: "a checklist with a step missing",
      patch: { device: { gettingStarted: { started: true, hidden: false } } },
    },
    {
      name: "a script switch that isn't true or false",
      patch: { device: { skillScriptsEnabled: 1 } },
    },
    { name: "a script timeout of 0", patch: { device: { skillScriptTimeoutSeconds: 0 } } },
    {
      name: "a script timeout over an hour",
      patch: { device: { skillScriptTimeoutSeconds: 3601 } },
    },
    {
      name: "a script timeout in part seconds",
      patch: { device: { skillScriptTimeoutSeconds: 1.5 } },
    },
    { name: "an unknown motion choice", patch: { device: { motion: "slow" } } },
    { name: "an unknown appearance", patch: { device: { appearance: "sepia" } } },
    { name: "Words to know that aren't a list", patch: { user: { meetingWords: "Priya" } } },
    { name: "a blank word to know", patch: { user: { meetingWords: ["Priya", " "] } } },
    { name: "a word to know twice", patch: { user: { meetingWords: ["Lumen", "lumen"] } } },
    {
      name: "a word to know longer than a name",
      patch: { user: { meetingWords: ["x".repeat(61)] } },
    },
    { name: "a script that isn't one", patch: { user: { transcriptScript: "pinyin" } } },
    { name: "a tip shown a negative number of times", patch: { device: { tips: { a: -1 } } } },
    { name: "a tip count that isn't a number", patch: { device: { tips: { a: "twice" } } } },
    {
      name: "an export format the app can't write",
      patch: { user: { exportOptions: { ...DEFAULT_EXPORT, format: "odt" } } },
    },
    {
      name: "export options with a format's options missing",
      patch: { user: { exportOptions: { format: "pdf", docx: { includeQuestions: false } } } },
    },
    {
      name: "an answer about marking AI text that isn't one",
      patch: {
        user: {
          exportOptions: { ...DEFAULT_EXPORT, docx: { ...DEFAULT_WORD, markAiText: "maybe" } },
        },
      },
    },
    {
      name: "export options whose Questions switch isn't true or false",
      patch: { user: { exportOptions: { ...DEFAULT_EXPORT, pdf: { includeQuestions: "yes" } } } },
    },
    {
      name: "a shared page's choice that isn't true or false",
      patch: {
        user: {
          exportOptions: {
            ...DEFAULT_EXPORT,
            "share-page": { includeQuestions: false, citationCards: "yes", checkedLine: false },
          },
        },
      },
    },
    {
      name: "a place for Citations that isn't one",
      patch: { user: { exportOptions: { ...DEFAULT_EXPORT, citationPlace: "margin" } } },
    },
    {
      name: "a way to show someone's changes that isn't one",
      patch: { user: { exportOptions: { ...DEFAULT_EXPORT, theirChanges: "hidden" } } },
    },
    {
      name: "a place to transcribe meetings that isn't one",
      patch: { device: { transcriptionRoute: "carrier-pigeon" } },
    },
    {
      name: "a model for call help that isn't one",
      patch: { user: { callHelpModel: "slowest" } },
    },
    {
      name: "a default model without a model",
      patch: { user: { chatModel: { providerId: "x" } } },
    },
    {
      name: "the last chosen model a composer once kept",
      patch: { device: { lastChatModel: { providerId: "x", modelId: "gpt-5.4-mini" } } },
    },
    {
      name: "a default model on a provider that doesn't exist",
      patch: { user: { chatModel: { providerId: "no-such-provider", modelId: "gpt-5.4-mini" } } },
    },
  ])("rejects $name and changes nothing", async ({ patch }) => {
    const core = startCore(await createTempDataFolder());
    const before = await core.getSettings();

    await expect(
      core.updateSettings({ device: { sidebarWidth: 999 }, ...(patch as object) }),
    ).rejects.toThrow(InvalidInputError);
    expect(await core.getSettings()).toEqual(before);
  });

  // protects=a data folder from an earlier alpha with quickTasksModel, imageModel, webSearch on and a stored web-search consent opens cleanly with nothing lost, ignores the removed settings, and still lets the web-search permission be taken back (#4891); fails_when=opening throws, the rows are deleted, or the earlier web-search consent disappears before it can be revoked
  test("earlier alpha settings (quickTasksModel, imageModel, webSearch) and web-search consent open cleanly and stay revocable (#4891)", async () => {
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    const provider = await first.saveChatProvider({
      kind: "openai",
      apiKey: "sk-test",
      modelId: "gpt-6-luna",
    });
    if (!provider.service) throw new Error("OpenAI has a service.");
    const serviceId = provider.service.id;
    await first.close();

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    const at = new Date().toISOString();
    const legacyChoice = JSON.stringify({ providerId: provider.id, modelId: "gpt-6-luna" });
    db.run(
      "INSERT INTO user_settings (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      [crypto.randomUUID(), "quickTasksModel", legacyChoice, at, at],
    );
    db.run(
      "INSERT INTO user_settings (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      [crypto.randomUUID(), "imageModel", legacyChoice, at, at],
    );
    db.run(
      "INSERT INTO user_settings (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      [crypto.randomUUID(), "webSearch", "true", at, at],
    );
    db.run(
      `INSERT INTO data_flow_consents
         (id, flow, service_id, service_name, decision, data_kinds, chosen, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        "web-search",
        serviceId,
        provider.service.name,
        "accepted",
        JSON.stringify(["web-searches"]),
        0,
        at,
        at,
      ],
    );
    db.close();

    const reopened = startCore(dataDir);
    try {
      const settings = await reopened.getSettings();
      expect(settings.user.chatModel).toEqual({ providerId: provider.id, modelId: "gpt-6-luna" });
      expect(Object.keys(settings.user)).not.toContain("quickTasksModel");
      expect(Object.keys(settings.user)).not.toContain("imageModel");
      expect(Object.keys(settings.user)).not.toContain("webSearch");

      const flows = await reopened.listRegisteredDataFlows();
      const webFlow = flows.find((each) => each.id === "web-search");
      expect(webFlow?.services).toEqual([
        expect.objectContaining({
          consent: "accepted",
          flow: expect.objectContaining({
            id: "web-search",
            service: expect.objectContaining({ id: serviceId }),
          }),
        }),
      ]);

      const revokedAt = await reopened.revokeConsent("web-search", serviceId);
      expect(revokedAt).not.toBeNull();
      const after = (await reopened.listRegisteredDataFlows()).find(
        (each) => each.id === "web-search",
      );
      expect(after?.services).toEqual([]);
    } finally {
      await reopened.close();
    }

    // Stored legacy rows remain untouched in SQLite.
    const checkDb = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const keys = checkDb
        .all<{ key: string }>(
          "SELECT key FROM user_settings WHERE key IN ('quickTasksModel', 'imageModel', 'webSearch') AND deleted_at IS NULL",
        )
        .map((row) => row.key)
        .sort();
      expect(keys).toEqual(["imageModel", "quickTasksModel", "webSearch"]);
    } finally {
      checkDb.close();
    }
  });
});
