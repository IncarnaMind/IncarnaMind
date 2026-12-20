import { describe, expect, test } from "vitest";
import type { SizedDocument } from "../../src/core/answers/coverage";
import {
  COVERED_AT_ONCE,
  coverageInstructions,
  coverageNudge,
  coverageOf,
  documentsAsked,
  namedCoverage,
} from "../../src/core/answers/coverage";


describe("What a Question asks of the Documents in scope", () => {
  // protects=a summary of the set, in English and Chinese, asks about each Document; fails_when=one reads as an ordinary Question; no_claim=every wording.
  test.each([
    "Write a summary page of these documents",
    "Summarise these papers",
    "summarise all the files",
    "Give me an overview of the 14 reports",
    "总结这些文档",
    "把这几篇论文概括一下",
    "写一份所有文件的摘要",
    "I mean write a summary about these 2 papers",
    "Write a summary page on these documents",
    "写一份关于这些文档的总结",
  ])("%s asks about each", (question) => {
    expect(documentsAsked(question)).toEqual({ each: true, main: null });
  });

  // protects=Questions about a topic, or one Document, don't; fails_when=one is read as a summary of each, or caps the scope; no_claim=none beyond protects.
  test.each([
    "What do the documents say about leverage?",
    "Overview of what the documents say about leverage",
    "总结这些文档中关于杠杆的内容",
    "Summarise the 10-K",
    "这份文件讲了什么？",
    "Give me an overview of the sources",
    "总结一下这两个",
    "每个都总结一下",
  ])("%s doesn't", (question) => {
    expect(documentsAsked(question).each).toBe(false);
  });

  // protects=a request for the main few names how many; fails_when=the count is lost; no_claim=none beyond protects.
  test.each([
    ["Write a summary about the two main documents", 2],
    ["compare the 3 key papers", 3],
    ["summarise the main document", 1],
    ["总结两份主要文档", 2],
    ["比较最重要的三篇", 3],
  ])("%s asks for the main %i", (question, main) => {
    expect(documentsAsked(question).main).toBe(main);
  });

  // protects=a summary about Documents named by their names is of each of them, not a topic; fails_when=it reads as a topic; no_claim=none beyond protects.
  test("a summary about the Documents by name is of each", () => {
    expect(
      documentsAsked("Write a summary about GraphST and the tutorial, the 2 papers here", () => [
        "GraphST",
      ]).each,
    ).toBe(true);
  });

  // protects=only Document words ask for the main few; fails_when=a Question about something else cuts the search to a few Documents; no_claim=none beyond protects.
  test.each([
    "What are the two main sources of revenue?",
    "Summarise the 2 main ones",
    "List the three key articles of the treaty",
  ])("%s asks for no main few", (question) => {
    expect(documentsAsked(question).main).toBeNull();
  });

  const sized = (count: number) =>
    Array.from({ length: count }, (_, at) => ({
      id: `d${at}`,
      name: `Doc ${at}`,
      size: 100 - at,
    }));

  // protects=a summary of more than a few covers the largest and keeps the rest's ids; the main few are the largest; fewer covers all; fails_when=it covers all of 14, picks other than the largest, or caps 8; no_claim=none beyond protects.
  test("covers the largest of many, the main few, or all", () => {
    const many = coverageOf({ each: true, main: null }, sized(14));
    expect(many?.kind).toBe("largest");
    expect(many?.used.map((each) => each.id)).toEqual(
      sized(COVERED_AT_ONCE).map((each) => each.id),
    );
    expect(many?.rest).toEqual(["d8", "d9", "d10", "d11", "d12", "d13"]);
    expect(coverageOf({ each: false, main: 2 }, sized(8))).toEqual({
      kind: "main",
      used: [
        { id: "d0", name: "Doc 0" },
        { id: "d1", name: "Doc 1" },
      ],
      rest: ["d2", "d3", "d4", "d5", "d6", "d7"],
    });
    expect(coverageOf({ each: true, main: null }, sized(COVERED_AT_ONCE))).toBeNull();
    expect(coverageOf({ each: false, main: 2 }, sized(2))).toBeNull();
  });
});

describe("The ask when a reply leaves out Documents (#894)", () => {
  const reports = (count: number, patch: Record<number, Partial<SizedDocument>> = {}) =>
    Array.from({ length: count }, (_, at) => ({
      id: `d${at}`,
      name: `Report ${at + 1}`,
      title: null,
      size: 1000 - at,
      ...patch[at],
    }));
  const largest = (documents: SizedDocument[]) => coverageOf({ each: true, main: null }, documents);

  // protects=the ask names every Document the next summary takes, not only those the reply left out; fails_when=a reply naming 3 of 4 is told only the fourth is left; no_claim=what the model writes.
  test("a reply naming 3 of the 4 gets an ask naming all 4", () => {
    const documents = reports(12);
    const ask = coverageNudge(
      largest(documents),
      documents,
      "“Report 9”, “Report 10” and “Report 11” are left for the next summary. I can go on with them.",
    );

    expect(ask).toContain(
      "“Report 9”, “Report 10”, “Report 11” and “Report 12” are left for the next summary",
    );
  });

  // protects=of 20 the ask names all 8 the next summary takes, then counts the 4 after; fails_when=a reply naming 5 of 8 is told only 3 are left, or the count is 7; no_claim=what the model writes.
  test("a reply naming 5 of the 8 gets an ask naming all 8 and the 4 after", () => {
    const documents = reports(20);
    const ask = coverageNudge(
      largest(documents),
      documents,
      "“Report 9”, “Report 10”, “Report 11”, “Report 12” and “Report 13” are left for the next summary. I can go on with them.",
    );

    expect(ask).toContain("“Report 9”, “Report 10”, “Report 11”, “Report 12”, “Report 13”");
    expect(ask).toContain("“Report 16” are left for the next summary, and 4 more come after those");
    expect(ask).not.toContain("“Report 17”");
  });

  // protects=a reply that names every Document the next summary takes, by title where its name is machine-made, is not asked again; fails_when=the title doesn't count; no_claim=what the model writes.
  test("a title counts as the Document's name", () => {
    const documents = reports(9, { 8: { name: "IMG_0042", title: "Annual Report 2023" } });

    expect(
      coverageNudge(
        largest(documents),
        documents,
        "“Annual Report 2023” is left for the next summary. I can go on with it.",
      ),
    ).toBeNull();
  });

  // protects=the ask names a machine-made Document as the User sees it, by its title; fails_when=it asks for “IMG_0042”; no_claim=what the model writes.
  test("the ask of a machine-made name gives its title", () => {
    const documents = reports(9, { 8: { name: "IMG_0042", title: "Annual Report 2023" } });
    const ask = coverageNudge(largest(documents), documents, "Done.");

    expect(ask).toContain("“Annual Report 2023” is left for the next summary");
    expect(ask).not.toContain("IMG_0042");
  });

  // protects=a Latin-script name counts only as a whole word; fails_when=“Q1” is read as named by “Q12”; no_claim=what the model writes.
  test("a Latin name inside a longer word is not named", () => {
    const documents = reports(9, { 8: { name: "Q1" } });

    expect(
      coverageNudge(largest(documents), documents, "“Q12” is left for the next summary."),
    ).toContain("“Q1” is left for the next summary");
    expect(
      coverageNudge(largest(documents), documents, "“Q1” is left for the next summary."),
    ).toBeNull();
  });

  // protects=a Latin-script name directly before Han text is named; fails_when=the Han letter counts as part of the word; no_claim=what the model writes.
  test("a Latin name before Han text is named", () => {
    const documents = reports(9, { 8: { name: "Tuning the Tuner" } });

    expect(
      coverageNudge(largest(documents), documents, "Tuning the Tuner留待下次总结。"),
    ).toBeNull();
  });

  // protects=a title is the Document's name only where the User sees it; fails_when=an ordinary-word title the sidebar doesn't show turns the ask off; no_claim=what the model writes.
  test("an ordinary-word title the User doesn't see is not the Document's name", () => {
    const documents = reports(9, { 8: { name: "Report 9", title: "Contents" } });

    expect(
      coverageNudge(largest(documents), documents, "The contents are set out below."),
    ).toContain("“Report 9” is left for the next summary");
  });

  // protects=the line above an Answer names a covered Document as the User sees it; fails_when=it shows a machine-made name; no_claim=what the model writes.
  test("a covered Document is named as the User sees it", () => {
    const documents = reports(9, { 0: { name: "IMG_0001", title: "Alpha Report" } });

    expect(largest(documents)?.used[0]).toEqual({ id: "d0", name: "Alpha Report" });
  });

  // protects=the system prompt names the covered and left Documents as the User sees them; fails_when=a machine-made name reaches the model; no_claim=what the model writes.
  test("the system prompt gives the display names", () => {
    const documents = reports(9, {
      0: { name: "IMG_0001", title: "Alpha Report" },
      8: { name: "IMG_0042", title: "Annual Report 2023" },
    });
    const instruction = coverageInstructions(largest(documents), false, documents);

    expect(instruction).toContain("“Alpha Report”");
    expect(instruction).not.toContain("IMG_0001");
    expect(instruction).toContain("“Annual Report 2023” is left for the next summary");
    expect(instruction).not.toContain("IMG_0042");
  });
});






describe("A name in the Question that fits several Documents (#1512)", () => {
  const contract = { id: "contract", name: "劳动合同-王芳" };
  const minutes = { id: "minutes", name: "会议纪要（2026年第三季度）" };
  const sync = {
    id: "sync",
    name: "people-policy-sync-2026-10-14",
    title: "人事政策同步会 会议纪要",
  };
  const zh = [contract, minutes, sync];
  const en = [
    { id: "contract", name: "Employment contract - Wang Fang" },
    { id: "minutes", name: "Meeting minutes (Q3 2026)" },
    {
      id: "sync",
      name: "people-policy-sync-2026-10-14",
      title: "People policy sync: meeting minutes",
    },
  ];

  // protects=the Document read by a name that another Document's title has too is named, with that other; fails_when=the other is missed, the contract counts, or a title isn't read; no_claim=which Document the model should have read.
  test("names the one it read and the other it fits, in Chinese and English", () => {
    expect(
      namedCoverage(
        "劳动合同-王芳的年假是几天？会议纪要里说的对吗？",
        ["contract", "minutes"],
        ["contract", "minutes"],
        zh,
      ),
    ).toEqual({
      kind: "named",
      used: [{ id: "minutes", name: "会议纪要（2026年第三季度）" }],
      rest: ["sync"],
    });
    expect(
      namedCoverage(
        "How many days of annual leave does Wang Fang's contract give? Is what the meeting minutes say right?",
        ["contract", "minutes"],
        ["contract", "minutes"],
        en,
      ),
    ).toEqual({
      kind: "named",
      used: [{ id: "minutes", name: "Meeting minutes (Q3 2026)" }],
      rest: ["sync"],
    });
  });

  // protects=a Document read by a machine-made file name is named by its title, as the User sees it; fails_when=the line shows "people-policy-sync-2026-10-14"; no_claim=none beyond protects.
  test("names one with a machine-made name by its title", () => {
    expect(namedCoverage("会议纪要里说的对吗？", ["sync"], ["sync"], zh)).toEqual({
      kind: "named",
      used: [{ id: "sync", name: "人事政策同步会 会议纪要" }],
      rest: ["minutes"],
    });
  });

  // protects=the Document the Answer cited is the one named, and one it only searched by name is not offered; fails_when=a Document it never used is named or offered; no_claim=which Document the model should have read.
  test("names the Document it used, not one it only searched by name", () => {
    const question = "劳动合同-王芳的年假是几天？会议纪要里说的对吗？";
    expect(namedCoverage(question, ["contract", "sync"], ["contract", "sync"], zh)).toEqual({
      kind: "named",
      used: [{ id: "sync", name: "人事政策同步会 会议纪要" }],
      rest: ["minutes"],
    });
    expect(namedCoverage(question, ["sync"], ["sync", "minutes"], zh)).toBeNull();
  });

  // protects=a name that fits only the Document read, or Documents all read, says nothing; fails_when=a line shows for a plain name; no_claim=none beyond protects.
  test("says nothing when the name fits only what it read", () => {
    const question = "劳动合同-王芳的年假是几天？会议纪要里说的对吗？";
    expect(namedCoverage(question, ["contract"], ["contract"], zh)).toBeNull();
    expect(namedCoverage(question, ["minutes", "sync"], ["minutes", "sync"], zh)).toBeNull();
    expect(namedCoverage(question, [], [], zh)).toBeNull();
    expect(
      namedCoverage("What do the Q3 meeting minutes say?", ["minutes"], ["minutes"], en),
    ).toBeNull();
    const contracts = [
      { id: "alder", name: "Alder supply contract" },
      { id: "birch", name: "Birch supply contract" },
    ];
    expect(
      namedCoverage("What notice does the Alder contract give?", ["alder"], ["alder"], contracts),
    ).toBeNull();
  });

  // protects=words that name no one Document (a number, "the document", "这个文件") make no line; fails_when=every Document with 2026 or "document" in its name is offered; no_claim=none beyond protects.
  test("a number, or a word for any Document, names none", () => {
    const plans = [
      { id: "plan", name: "Plan 2026" },
      { id: "budget", name: "Budget 2026" },
    ];
    expect(namedCoverage("What does the 2026 one say?", ["plan"], ["plan"], plans)).toBeNull();
    const documents = [
      { id: "design", name: "Design document" },
      { id: "spec", name: "Requirements document" },
    ];
    expect(namedCoverage("Summarise this document", ["design"], ["design"], documents)).toBeNull();
    const files = [
      { id: "design", name: "设计文件" },
      { id: "spec", name: "需求文件" },
    ];
    expect(namedCoverage("总结这个文件", ["design"], ["design"], files)).toBeNull();
  });

  // protects=a Document fitted by one word of a fuller name the Question gives another ("report" of "the Field Report") isn't named as read, even when the Answer used only its Passages; fails_when="I read “Harlow Basin Annual Report 2022”; 1 other Document matches" comes back; no_claim=a name that fits two Documents alike, which the tests above hold.
  test("a word of a fuller name the Question gives another Document names no third (#2768)", () => {
    const en = [
      { id: "field", name: "Field Report - Northern Estuary" },
      { id: "update", name: "Quarterly Research Update" },
      { id: "annual", name: "Harlow Basin Annual Report 2022" },
      { id: "ferry", name: "Ferry Timetable Report" },
    ];
    expect(
      namedCoverage(
        "Write a detailed summary of the Field Report and the Quarterly Research Update into this note, with a section for each.",
        ["annual", "field"],
        ["annual", "field"],
        en,
      ),
    ).toBeNull();
    const zh = [
      { id: "field", name: "现场报告（北部河口）" },
      { id: "update", name: "季度研究更新" },
      { id: "annual", name: "哈洛盆地2022年度报告" },
      { id: "ferry", name: "渡轮时刻报告" },
    ];
    expect(
      namedCoverage(
        "在这个笔记里为现场报告和季度研究更新各写一节详细摘要。",
        ["annual", "field"],
        ["annual", "field"],
        zh,
      ),
    ).toBeNull();
    // The Question that names only "the report" still names what it read, and offers the others.
    expect(namedCoverage("Summarise the report", ["annual"], ["annual"], en)).toEqual({
      kind: "named",
      used: [{ id: "annual", name: "Harlow Basin Annual Report 2022" }],
      rest: ["field", "ferry"],
    });
  });

  // protects=a Document the Answer never used, whether its search found it or not, whose name also has another word of the Question ("summary") takes nothing from the line about the name it read; fails_when="Lease summary 2023" hides "I read “Lease - Office A”"; no_claim=none beyond protects.
  test("a fuller name only an unused Document has hides no line (#2768)", () => {
    const en = [
      { id: "a", name: "Lease - Office A" },
      { id: "b", name: "Lease - Office B" },
      { id: "c", name: "Lease summary 2023" },
    ];
    expect(namedCoverage("Write a summary of the lease into this note", ["a"], ["a"], en)).toEqual({
      kind: "named",
      used: [{ id: "a", name: "Lease - Office A" }],
      rest: ["b", "c"],
    });
    // Found by the search and not used, it hides nothing either.
    expect(
      namedCoverage("Write a summary of the lease into this note", ["a"], ["a", "c"], en),
    ).toEqual({ kind: "named", used: [{ id: "a", name: "Lease - Office A" }], rest: ["b"] });
    const zh = [
      { id: "a", name: "租赁合同A" },
      { id: "b", name: "租赁合同B" },
      { id: "c", name: "租赁合同摘要2023" },
    ];
    expect(namedCoverage("写一段租赁合同的摘要", ["a"], ["a"], zh)).toEqual({
      kind: "named",
      used: [{ id: "a", name: "租赁合同A" }],
      rest: ["b", "c"],
    });
    expect(namedCoverage("写一段租赁合同的摘要", ["a"], ["a", "c"], zh)).toEqual({
      kind: "named",
      used: [{ id: "a", name: "租赁合同A" }],
      rest: ["b"],
    });
  });

  // protects=a name that several Documents share offers all those it didn't read; fails_when=only one is counted, or one the name doesn't fit is; no_claim=none beyond protects.
  test("offers every other Document the name fits", () => {
    const contracts = [
      { id: "wang", name: "劳动合同-王芳" },
      { id: "li", name: "劳动合同-李雷" },
      { id: "zhao", name: "劳动合同-赵敏" },
      { id: "lease", name: "租赁合同" },
    ];
    expect(namedCoverage("劳动合同里年假是几天？", ["wang"], ["wang"], contracts)?.rest).toEqual([
      "li",
      "zhao",
    ]);
  });
});


