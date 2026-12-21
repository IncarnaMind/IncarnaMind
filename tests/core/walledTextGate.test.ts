import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  type ClaimCheckAttributes,
  MIND_CHECK_READ_FIELD,
  MIND_CONTENT_FIELD,
} from "../../src/core";
import { markedSentences, markSentence } from "../../src/core/answers/checks/sentences";
import { collectDocumentRefs } from "../../src/core/checkRecord/recordRefs";
import { createWalledTextChecker } from "../../src/core/checkRecord/walledTextGate";
import {
  checkReachOf,
  checkReadOf,
  recordCheckReach,
  recordCheckRead,
} from "../../src/shared/checkRead";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { replyingModel } from "../helpers/models";
import { fakePrinter } from "../helpers/printer";

function structured<T>(result: unknown): T {
  const res = result as {
    isError?: boolean;
    structuredContent?: T;
    content?: { type: string; text?: string }[];
  };
  if (res.isError) {
    throw new Error(res.content?.map((c) => c.text ?? "").join("\n") || "MCP tool error");
  }
  if (res.structuredContent !== undefined) return res.structuredContent;
  const text = res.content?.find((c) => c.type === "text")?.text ?? "{}";
  return JSON.parse(text) as T;
}

function extractHandles(text: string): string[] {
  return [...text.matchAll(/\[:[^\]]+\]/g)].map((m) => m[0]);
}

function sampleStandingMark(request: string, sentence: string): ClaimCheckAttributes {
  return {
    id: randomUUID(),
    request,
    action: "check-against-documents",
    state: "contradicted",
    reason: null,
    detail: null,
    text: sentence,
    evidence: {
      id: randomUUID(),
      passageId: null,
      documentId: "doc-open-0",
      documentName: "Open-0.md",
      contentHash: "hash-0",
      quote: "Open report confirms port capacity is 412.",
      pageFrom: null,
      pageTo: null,
      location: null,
      check: "found",
      checkReason: null,
    },
    says: "Open report states 412 rather than 900.",
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: false },
    versions: [{ documentId: "doc-open-0", contentHash: "hash-0" }],
    excluded: [],
    checkedAt: "2026-12-21T00:00:00.000Z",
    providerId: null,
    modelId: "claude-test",
    outside: true,
  };
}

describe("standing-connection reach and walled-text explanation gate (#4837)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=#4837 box 2 & 3 unit behavior: walled text checker catches repeated walled phrases across Latin, accented, Cyrillic, Korean, Japanese kana, Arabic, and Chinese while checking evidence Docs first and remaining open Docs via FTS5 without loading the Library; fails_when=multi-script walled text leaks, innocent explanations are withheld, or Tier-2 loads full Documents
  test("walledTextChecker handles multi-script phrases and uses Tier-1 evidence then Tier-2 phrase lookup without loading Library text", () => {
    let walledLoads = 0;
    const loadedDocs: string[] = [];
    const ftsLookups: string[] = [];
    const checker = createWalledTextChecker({
      walledDocuments: () => {
        walledLoads += 1;
        return [
          {
            id: "doc-w1",
            name: "Ledger B.md",
            text: "Private harbour logged 991 sailings in spring. Berth 4 upgrade funding uses steel pilings. Shared harbour crane schedule matches open bulletin.",
          },
          {
            id: "doc-w2",
            name: "绝密附录.md",
            text: "绝密附录规定北码头预算上限为 940 万元。According to the report, nothing changed.",
          },
          {
            id: "doc-w3",
            name: "Секретный-реестр.md",
            text: "Секретный резерв причала составляет 450 тысяч рублей.",
          },
          {
            id: "doc-w4",
            name: "비밀-예산안.md",
            text: "비밀 예산 부두 보강 비용은 940억 원입니다.",
          },
          {
            id: "doc-w5",
            name: "Résumé-café.md",
            text: "Le café résumé prévoit un budget réservé de 720 euros.",
          },
          {
            id: "doc-w6",
            name: "機密計画.md",
            text: "機密ターミナル計画の予算は940万円です。ميزانية الميناء السرية تبلغ 450 ألف.",
          },
        ];
      },
      readDocumentText: (id) => {
        loadedDocs.push(id);
        return id === "doc-open"
          ? {
              id: "doc-open",
              name: "Open A.md",
              text: "Port A logged 412 sailings in spring. Berth 4 upgrade funding is confirmed at £2.8 million.",
            }
          : null;
      },
      anyDocumentHoldsPhrase: (phrase, candidateIds) => {
        ftsLookups.push(phrase);
        return (
          candidateIds.has("doc-other-open") &&
          "shared harbour crane schedule matches open bulletin".includes(phrase)
        );
      },
    });

    // Walled English, Chinese, Cyrillic, Korean, accented Latin, Japanese kana, and Arabic caught.
    expect(
      checker.repeatsWalledText(
        "Open A says 412 sailings while Ledger B says 991 sailings.",
        ["Port A logged 412 sailings in spring.", "Open A"],
        ["doc-open"],
      ),
    ).toBe(true);
    expect(
      checker.repeatsWalledText(
        "A private harbour logged different totals.",
        ["Port A logged 412 sailings in spring."],
        ["doc-open"],
      ),
    ).toBe(true);
    expect(
      checker.repeatsWalledText(
        "公开文档支持该说法，且绝密附录规定预算上限为 940 万元。",
        ["公开文档确认了该说法。"],
        ["doc-open"],
      ),
    ).toBe(true);
    expect(
      checker.repeatsWalledText(
        "Открытый отчёт подтверждён, но секретный резерв причала другой.",
        ["Открытый отчёт подтверждает бюджет."],
        ["doc-open"],
      ),
    ).toBe(true);
    expect(
      checker.repeatsWalledText(
        "공개 보고서는 맞지만 비밀 예산 부두 기준이 다릅니다.",
        ["공개 보고서에서 확인됩니다."],
        ["doc-open"],
      ),
    ).toBe(true);
    expect(
      checker.repeatsWalledText(
        "Le rapport ouvert diffère car le café résumé prévoit un autre montant.",
        ["Le rapport ouvert confirme le tarif."],
        ["doc-open"],
      ),
    ).toBe(true);
    expect(
      checker.repeatsWalledText(
        "公開資料と異なり機密ターミナル計画の予算がある。",
        ["公開資料の数値です。"],
        ["doc-open"],
      ),
    ).toBe(true);
    expect(
      checker.repeatsWalledText(
        "يختلف الرقم بسبب ميزانية الميناء السرية.",
        ["التقرير المفتوح يؤكد الرقم."],
        ["doc-open"],
      ),
    ).toBe(true);

    // Clean explanations in Cyrillic, Korean, and accented Latin stay visible.
    expect(
      checker.repeatsWalledText(
        "Открытый отчёт подтверждает плановый объём грузов.",
        ["Открытый отчёт подтверждает план."],
        ["doc-open"],
      ),
    ).toBe(false);
    expect(
      checker.repeatsWalledText(
        "공개 보고서가 항만 물동량 증가를 확인합니다.",
        ["공개 보고서에서 확인됩니다."],
        ["doc-open"],
      ),
    ).toBe(false);
    expect(
      checker.repeatsWalledText(
        "Le rapport publié confirme la hausse des départs printaniers.",
        ["Le rapport publié confirme la hausse."],
        ["doc-open"],
      ),
    ).toBe(false);

    // Tier-1 own evidence doc excuses overlap; Tier-2 uses FTS5 without loading other open docs.
    expect(
      checker.repeatsWalledText(
        "According to the report, Berth 4 upgrade funding matches Open A.",
        ["Port A logged 412 sailings.", "Open A"],
        ["doc-open"],
      ),
    ).toBe(false);
    const otherOpen = new Set(["doc-other-open", "doc-other-2"]);
    expect(
      checker.repeatsWalledText(
        "Note confirms shared harbour crane schedule.",
        ["Port A logged 412 sailings."],
        ["doc-open"],
        otherOpen,
      ),
    ).toBe(false);
    expect(ftsLookups.length).toBeGreaterThan(0);
    expect(loadedDocs).toEqual(["doc-open"]);
    expect(walledLoads).toBe(1);
  });

  // protects=#4837 box 1 storage invariants: interned sets are shared between req: and reach:, pruning one kind never drops a set used by the other, missing set returns null, collectDocumentRefs collects reach ids without pointer noise, and 1,000 reachable Documents x 400 marks grows the Note by one list (~40 KB), not 400x (~15 MB); fails_when=sets collide or vanish on prune, refs miss reach ids, or Note size scales with marks x reachable docs
  test("checkRead interning shares sets between req: and reach:, isolates pruning, collects refs, and keeps 1,000 reachable docs x 400 marks to one list", () => {
    const doc = new Y.Doc();
    const sharedIds = ["doc-a", "doc-b"];
    recordCheckRead(doc, "r1", sharedIds, new Set(["r1"]));
    recordCheckReach(doc, "r2", sharedIds, new Set(["r2"]));
    expect(checkReadOf(doc, "r1")).toEqual(["doc-a", "doc-b"]);
    expect(checkReachOf(doc, "r2")).toEqual(["doc-a", "doc-b"]);
    expect(checkReadOf(doc, "r2")).toBeNull();
    expect(checkReachOf(doc, "r1")).toBeNull();

    // Only one interned `set:` entry exists for both `req:r1` and `reach:r2`.
    const map = doc.getMap<unknown>(MIND_CHECK_READ_FIELD);
    const setKeys = [...map.keys()].filter((k) => k.startsWith("set:"));
    expect(setKeys).toHaveLength(1);

    // Pruning stale `req:r1` keeps the shared `set:` because `reach:r2` still points to it.
    recordCheckRead(doc, "r3", ["doc-c"], new Set(["r3"]));
    expect(checkReadOf(doc, "r1")).toBeNull();
    expect(checkReachOf(doc, "r2")).toEqual(["doc-a", "doc-b"]);

    // Pruning stale `reach:r2` keeps `req:r3`'s set intact.
    recordCheckReach(doc, "r4", ["doc-d"], new Set(["r4"]));
    expect(checkReachOf(doc, "r2")).toBeNull();
    expect(checkReadOf(doc, "r3")).toEqual(["doc-c"]);
    expect(checkReachOf(doc, "r4")).toEqual(["doc-d"]);

    // collectDocumentRefs collects both `req:` and `reach:` sets without `set:` pointer strings.
    const refs = collectDocumentRefs(doc.getXmlFragment(MIND_CONTENT_FIELD));
    expect(refs).not.toBeNull();
    expect(refs?.ids).toContain("doc-c");
    expect(refs?.ids).toContain("doc-d");
    expect(refs?.ids.some((id) => id.startsWith("set:"))).toBe(false);

    // Older-build / stripped-set case: deleting the set target makes checkReachOf return null.
    const targetKey = map.get("reach:r4");
    expect(typeof targetKey).toBe("string");
    if (typeof targetKey === "string") map.delete(targetKey);
    expect(checkReachOf(doc, "r4")).toBeNull();

    // Size test: 400 standing-connection marks + 1,000 reachable Document UUIDs stored ONCE.
    const reach1000 = Array.from({ length: 1000 }, () => randomUUID());
    const buildNote = (withReach: boolean) => {
      const ydoc = new Y.Doc();
      const blocks = ydoc.getXmlFragment(MIND_CONTENT_FIELD);
      const req = "standing-req-1";
      ydoc.transact(() => {
        for (let i = 0; i < 400; i += 1) {
          const text = `Sentence ${i + 1} states port capacity is 900.`;
          const p = new Y.XmlElement("paragraph");
          p.setAttribute("id", randomUUID());
          p.insert(0, [new Y.XmlText(text)]);
          blocks.insert(blocks.length, [p]);
          markSentence(p, 0, text.length, sampleStandingMark(req, text));
        }
        if (withReach) recordCheckReach(ydoc, req, reach1000, new Set([req]));
      });
      return Y.encodeStateAsUpdate(ydoc).byteLength;
    };
    const withoutReachBytes = buildNote(false);
    const withReachBytes = buildNote(true);
    const deltaBytes = withReachBytes - withoutReachBytes;
    // One 1,000-UUID list is ~38 KB; storing it on each of 400 marks would be ~15 MB.
    expect(deltaBytes).toBeGreaterThan(30_000);
    expect(deltaBytes).toBeLessThan(80_000);
  });

  // protects=#4837 box 1 end-to-end: standing-connection reach lives in MIND_CHECK_READ_FIELD (checkReadOf stays null, marks carry no reachableDocuments), unrelated/empty walls withhold nothing, while a missing interned set, a mark pasted into another Note, or a duplicate without the reach map all stay on the safe side; fails_when=unrelated walls hide explanations, checkReadOf stops being null, or missing reach leaks
  test("standing connection keeps reach in checkRead map (checkReadOf null), unrelated walls withhold nothing, and missing set / pasted mark / stripped duplicate stay on the safe side (#4837)", async () => {
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(replyingModel("ok"), { printer });
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createSourceFolder();
    const openFile = await writeSourceFile(
      sources,
      "Amendment-2.md",
      "# Amendment 2\n\nAmendment 2 sets Berth 4 funding at £2.8 million, replacing the 2024 estimate.\n",
    );
    const oldFile = await writeSourceFile(
      sources,
      "2024-Estimate.md",
      "# 2024 Estimate\n\nThe 2024 estimate put Berth 4 funding at £2.4 million.\n",
    );
    const otherOpenFile = await writeSourceFile(
      sources,
      "Harbour-Bulletin.md",
      "# Harbour Bulletin\n\nShared harbour crane schedule matches open bulletin.\n",
    );
    const outsideWallFile = await writeSourceFile(
      sources,
      "Secret-Vault.md",
      "# Secret Vault\n\nVault dossier lists 884 offshore containers. Shared harbour crane schedule matches open bulletin.\n",
    );
    const [openDoc, oldDoc, otherOpenDoc, secretDoc] = await addAndProcess(core, [
      openFile,
      oldFile,
      otherOpenFile,
      outsideWallFile,
    ]);
    if (!openDoc || !oldDoc || !otherOpenDoc || !secretDoc) throw new Error("Missing Documents");

    const openFolder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    const emptyWalled = await core.createLibraryGroup({
      name: "Empty Vault",
      description: "",
      keepInside: true,
    });
    const unreachedWalled = await core.createLibraryGroup({
      name: "Unreached Vault",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openDoc.id, openFolder.id);
    await core.assignDocumentGroup(oldDoc.id, openFolder.id);
    await core.assignDocumentGroup(otherOpenDoc.id, openFolder.id);
    await core.assignDocumentGroup(secretDoc.id, unreachedWalled.id);
    await core.setAgentsEnabled(true);

    // Standing connection reaches ONLY openFolder (never emptyWalled or unreachedWalled).
    const { launch } = await core.connectAgent({
      name: "Standing AI",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const sSupp = "Berth 4 funding is £2.8 million.";
    const sContra = "Berth 4 funding is £1.1 million.";
    const sShared = "Berth 4 crane schedule is current.";
    const sLeak = "Berth 4 container count is 884.";
    const expSupp = "Amendment 2 raised funding from £2.4 million to £2.8 million.";
    const expContra = "Amendment 2 states £2.8 million rather than £1.1 million.";
    const expShared = "Open bulletin notes shared harbour crane schedule.";
    const expLeak = "Vault dossier lists 884 offshore containers instead.";
    let mindId = "";
    try {
      const created = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Standing Reach Note",
            folderId: openFolder.id,
            markdown: [sSupp, sContra, sShared, sLeak].join("\n\n"),
          },
        }),
      );
      mindId = created.mindId;
      const readOpen = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: openDoc.id, cited: true },
        }),
      );
      const readOld = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: oldDoc.id, cited: true },
        }),
      );
      const openHandle = extractHandles(readOpen.passages.map((p) => p.text).join("\n")).at(-1);
      const oldHandle = extractHandles(readOld.passages.map((p) => p.text).join("\n")).at(-1);
      if (!openHandle || !oldHandle) throw new Error("Missing handles");

      const task = structured<{ task: string }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const report = structured<{ marked: number }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: task.task,
            results: [
              {
                n: 1,
                verdict: "supported",
                cites: [openHandle],
                replaced: [oldHandle],
                explanation: expSupp,
              },
              {
                n: 2,
                verdict: "contradicted",
                cites: [openHandle],
                explanation: expContra,
              },
              {
                n: 3,
                verdict: "contradicted",
                cites: [openHandle],
                explanation: expShared,
              },
              {
                n: 4,
                verdict: "contradicted",
                cites: [openHandle],
                explanation: expLeak,
              },
            ],
          },
        }),
      );
      expect(report.marked).toBe(4);
    } finally {
      await agent.close();
    }

    // Stored once in MIND_CHECK_READ_FIELD under `reach:`, NOT on each mark; checkReadOf stays null.
    const client = await connectToMind(core, mindId);
    const marks = markedSentences(client.blocks);
    expect(marks).toHaveLength(4);
    const req = marks[0]?.check.request ?? "";
    for (const m of marks) {
      expect(checkReadOf(client.doc, m.check.request)).toBeNull();
      expect("reachableDocuments" in m.check).toBe(false);
      expect(new Set(checkReachOf(client.doc, m.check.request))).toEqual(
        new Set([openDoc.id, oldDoc.id, otherOpenDoc.id]),
      );
    }

    // Unrelated/empty walls withhold nothing; Tier-2 FTS5 keeps expShared (in otherOpenDoc) while
    // withholding expLeak (only in secretDoc).
    expect(emptyWalled.keepInside).toBe(true);
    const saved = await core.saveCheckRecord(mindId);
    if (saved.status !== "saved") throw new Error("Expected saved record");
    const csv = readFileSync(
      join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    const html = printed.at(-1)?.body ?? "";
    expect(csv).toContain(expSupp);
    expect(csv).toContain(expContra);
    expect(csv).toContain(expShared);
    expect(html).toContain(expShared);
    expect(csv).not.toContain("884 offshore containers");
    expect(html).not.toContain("884 offshore containers");

    // Case A: Mark pasted into another Note (without the reach list) stays on the safe side.
    const pastedMind = await core.createMind({ title: "Pasted Target" });
    const pastedClient = await connectToMind(core, pastedMind.id);
    const firstMark = marks[0];
    if (!firstMark) throw new Error("Missing first mark");
    pastedClient.doc.transact(() => {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("id", randomUUID());
      p.insert(0, [new Y.XmlText(sSupp)]);
      pastedClient.blocks.insert(0, [p]);
      markSentence(p, 0, sSupp.length, firstMark.check);
    });
    await pastedClient.settled();
    const savedPasted = await core.saveCheckRecord(pastedMind.id);
    if (savedPasted.status !== "saved") throw new Error("Expected saved pasted record");
    const csvPasted = readFileSync(
      join(out, `${savedPasted.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    expect(csvPasted).not.toContain(expSupp);
    expect(printed.at(-1)?.body ?? "").not.toContain(expSupp);

    // Case B: Duplicated Note where the reach map didn't travel stays on the safe side.
    const dupMind = await core.duplicateMind(mindId);
    const dupClient = await connectToMind(core, dupMind.id);
    dupClient.doc.transact(() => {
      const map = dupClient.doc.getMap<unknown>(MIND_CHECK_READ_FIELD);
      for (const key of [...map.keys()]) map.delete(key);
    });
    await dupClient.settled();
    const savedDup = await core.saveCheckRecord(dupMind.id);
    if (savedDup.status !== "saved") throw new Error("Expected saved dup record");
    const csvDup = readFileSync(
      join(out, `${savedDup.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    expect(csvDup).not.toContain(expSupp);
    expect(csvDup).not.toContain(expContra);

    // Case C: Older-build / stripped interned `set:` entry makes checkReachOf return null -> safe side.
    client.doc.transact(() => {
      const map = client.doc.getMap<unknown>(MIND_CHECK_READ_FIELD);
      const target = map.get(`reach:${req}`);
      if (typeof target === "string") map.delete(target);
    });
    await client.settled();
    expect(checkReachOf(client.doc, req)).toBeNull();
    const savedStripped = await core.saveCheckRecord(mindId);
    if (savedStripped.status !== "saved") throw new Error("Expected saved stripped record");
    const csvStripped = readFileSync(
      join(out, `${savedStripped.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    expect(csvStripped).not.toContain(expSupp);
    expect(csvStripped).not.toContain(expContra);
    expect(printed.at(-1)?.body ?? "").not.toContain(expSupp);
    core.close();
  }, 60_000);

  // protects=#4837 box 2 & 3 end-to-end: check record withholds repeated walled phrases in English, Cyrillic, Korean, and accented Latin even when the known read list omits the walled Documents, while keeping clean explanations in each script; fails_when=any script leaks or loses its clean explanation
  test("check record catches walled phrases in English, Cyrillic, Korean, and accented Latin while keeping clean explanations (#4837)", async () => {
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(replyingModel("ok"), { printer });
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createSourceFolder();
    const openFile = await writeSourceFile(
      sources,
      "Open-Multi.md",
      [
        "# Open Multi",
        "Port A logged 412 sailings in spring.",
        "Открытый отчёт подтверждает плановый объём грузов.",
        "공개 보고서가 항만 물동량 증가를 확인합니다.",
        "Le rapport publié confirme la hausse des départs printaniers.",
      ].join("\n\n"),
    );
    const oldFile = await writeSourceFile(
      sources,
      "Old-Multi.md",
      "# Old Multi\n\nEarlier count logged 380 sailings in spring.\n",
    );
    const walledEn = await writeSourceFile(
      sources,
      "Ledger-B.md",
      "# Ledger B\n\nPrivate harbour logged 991 sailings in spring.\n",
    );
    const walledRu = await writeSourceFile(
      sources,
      "Секретный-реестр.md",
      "# Секретный реестр\n\nСекретный резерв причала составляет 450 тысяч рублей.\n",
    );
    const walledKo = await writeSourceFile(
      sources,
      "비밀-예산안.md",
      "# 비밀 예산안\n\n비밀 예산 부두 보강 비용은 940억 원입니다.\n",
    );
    const walledFr = await writeSourceFile(
      sources,
      "Résumé-café.md",
      "# Résumé café\n\nLe café résumé prévoit un budget réservé de 720 euros.\n",
    );
    const [openDoc, oldDoc, docEn, docRu, docKo, docFr] = await addAndProcess(core, [
      openFile,
      oldFile,
      walledEn,
      walledRu,
      walledKo,
      walledFr,
    ]);
    if (!openDoc || !oldDoc || !docEn || !docRu || !docKo || !docFr) {
      throw new Error("Missing Documents");
    }

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Vault",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openDoc.id, openFolder.id);
    await core.assignDocumentGroup(oldDoc.id, openFolder.id);
    for (const d of [docEn, docRu, docKo, docFr])
      await core.assignDocumentGroup(d.id, walledFolder.id);
    await core.setAgentsEnabled(true);

    const { launch } = await core.connectAgent({
      name: "Scoped AI",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const cleanRu = "Открытый отчёт подтверждает плановый объём грузов.";
    const cleanKo = "공개 보고서가 항만 물동량 증가를 확인합니다.";
    const cleanFr = "Le rapport publié confirme la hausse des départs printaniers.";
    const sentences = [
      "Port A logged 500 sailings in spring.",
      "Открытый отчёт даёт другой план.",
      "Открытый отчёт указывает неверный резерв.",
      "공개 보고서 물동량이 감소했습니다.",
      "공개 보고서 예산이 다르게 적혀 있습니다.",
      "Le rapport publié indique une baisse.",
      "Le rapport publié fixe un autre budget.",
    ];
    let mindId = "";
    try {
      const created = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Multi-script Leak Probe",
            folderId: openFolder.id,
            markdown: sentences.join("\n\n"),
          },
        }),
      );
      mindId = created.mindId;
      const readOpen = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: openDoc.id, cited: true },
        }),
      );
      const openHandle = extractHandles(readOpen.passages.map((p) => p.text).join("\n")).at(-1);
      if (!openHandle) throw new Error("Missing handle");
      const task = structured<{ task: string }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task: task.task,
          results: [
            {
              n: 1,
              verdict: "contradicted",
              cites: [openHandle],
              explanation: "Open Multi says 412, whereas a private harbour logged 991 sailings.",
            },
            { n: 2, verdict: "contradicted", cites: [openHandle], explanation: cleanRu },
            {
              n: 3,
              verdict: "contradicted",
              cites: [openHandle],
              explanation: "По закрытым данным секретный резерв причала составляет 450 тысяч.",
            },
            { n: 4, verdict: "contradicted", cites: [openHandle], explanation: cleanKo },
            {
              n: 5,
              verdict: "contradicted",
              cites: [openHandle],
              explanation: "문서에 따르면 비밀 예산 부두 보강 비용이 따로 있습니다.",
            },
            { n: 6, verdict: "contradicted", cites: [openHandle], explanation: cleanFr },
            {
              n: 7,
              verdict: "contradicted",
              cites: [openHandle],
              explanation: "En réalité le café résumé prévoit un budget réservé de 720 euros.",
            },
          ],
        },
      });
    } finally {
      await agent.close();
    }

    // Known read list omits all walled Documents.
    const client = await connectToMind(core, mindId);
    const marks = markedSentences(client.blocks);
    expect(marks).toHaveLength(7);
    const reqs = new Set(marks.map((m) => m.check.request));
    for (const req of reqs) {
      recordCheckRead(client.doc, req, [openDoc.id, oldDoc.id], reqs);
    }
    await client.settled();

    const saved = await core.saveCheckRecord(mindId);
    if (saved.status !== "saved") throw new Error("Expected saved record");
    const csv = readFileSync(
      join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    const html = printed.at(-1)?.body ?? "";

    // Clean explanations in Cyrillic, Korean, and accented Latin stay visible.
    expect(csv).toContain(cleanRu);
    expect(csv).toContain(cleanKo);
    expect(csv).toContain(cleanFr);
    expect(html).toContain(cleanRu);
    expect(html).toContain(cleanKo);
    expect(html).toContain(cleanFr);

    // Repeated walled phrases in English, Cyrillic, Korean, and accented Latin are withheld.
    for (const secret of [
      "991 sailings",
      "секретный резерв причала",
      "비밀 예산 부두",
      "café résumé prévoit",
    ]) {
      expect(csv).not.toContain(secret);
      expect(html).not.toContain(secret);
    }
    core.close();
  }, 60_000);
});
