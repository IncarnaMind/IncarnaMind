import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import type { ClaimCheckAttributes } from "../../src/core";
import { markedSentences, markSentence } from "../../src/core/answers/checks/sentences";
import { createWalledTextChecker } from "../../src/core/checkRecord/walledTextGate";
import { checkReadOf, recordCheckRead } from "../../src/shared/checkRead";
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

describe("standing-connection reach and walled-text explanation gate (#4837)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=#4837 box 2 unit behavior: walled text checker catches repeated walled phrases, figures, Document names, and Chinese text while allowing words shared with the sentence, visible quotes, or known open Documents and generic boilerplate; fails_when=walled text leaks or innocent explanations are falsely withheld
  test("walledTextChecker catches walled words/figures/names/Chinese without false positives on open overlap or boilerplate", () => {
    let walledLoads = 0;
    const checker = createWalledTextChecker({
      walledDocuments: () => {
        walledLoads += 1;
        return [
          {
            id: "doc-w1",
            name: "Ledger B.md",
            text: "Private harbour logged 991 sailings in spring. Berth 4 upgrade funding uses steel pilings.",
          },
          {
            id: "doc-w2",
            name: "绝密附录.md",
            text: "绝密附录规定北码头预算上限为 940 万元。According to the report, nothing changed.",
          },
        ];
      },
      readDocumentText: (id) =>
        id === "doc-open"
          ? {
              id: "doc-open",
              name: "Open A.md",
              text: "Port A logged 412 sailings in spring. Berth 4 upgrade funding is confirmed at £2.8 million.",
            }
          : null,
    });

    // Walled figure + unit, walled Document name, walled 3-word phrase, and walled Chinese are caught.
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

    // Words shared with visible quote ("sailings in spring") or known open Document ("Berth 4 upgrade funding") pass.
    expect(
      checker.repeatsWalledText(
        "Open A confirms 412 sailings in spring.",
        ["Port A logged 412 sailings in spring.", "Open A"],
        ["doc-open"],
      ),
    ).toBe(false);
    expect(
      checker.repeatsWalledText(
        "According to the report, Berth 4 upgrade funding matches Open A.",
        ["Port A logged 412 sailings.", "Open A"],
        ["doc-open"],
      ),
    ).toBe(false);
    // Index was built lazily once.
    expect(walledLoads).toBe(1);
  });

  // protects=#4837 box 1: standing-connection marks store reachableDocuments on the mark (leaving checkReadOf null), so an empty walled Folder or a walled Folder whose Documents were never in reach withholds nothing, while legacy marks without reachableDocuments keep the safe side; fails_when=unrelated walls hide explanations, checkReadOf stops being null, or legacy marks leak
  test("standing connection records reachableDocuments (keeping checkReadOf null), unrelated or empty walls withhold nothing, and legacy marks without it keep the safe side (#4837)", async () => {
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
    const outsideWallFile = await writeSourceFile(
      sources,
      "Secret-Vault.md",
      "# Secret Vault\n\nVault dossier lists 884 offshore containers.\n",
    );
    const [openDoc, oldDoc, secretDoc] = await addAndProcess(core, [
      openFile,
      oldFile,
      outsideWallFile,
    ]);
    if (!openDoc || !oldDoc || !secretDoc) throw new Error("Missing Documents");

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
    const expSupp = "Amendment 2 raised funding from £2.4 million to £2.8 million.";
    const expContra = "Amendment 2 states £2.8 million rather than £1.1 million.";
    let mindId = "";
    try {
      const created = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Standing Reach Note",
            folderId: openFolder.id,
            markdown: `${sSupp}\n\n${sContra}`,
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
            ],
          },
        }),
      );
      expect(report.marked).toBe(2);
    } finally {
      await agent.close();
    }

    // Stored on the marks themselves, while checkReadOf stays null (#4050 / #4837).
    const client = await connectToMind(core, mindId);
    const marks = markedSentences(client.blocks);
    expect(marks).toHaveLength(2);
    for (const m of marks) {
      expect(checkReadOf(client.doc, m.check.request)).toBeNull();
      expect(m.check.reachableDocuments).toBeDefined();
      expect(new Set(m.check.reachableDocuments)).toEqual(new Set([openDoc.id, oldDoc.id]));
    }

    // Both emptyWalled and unreachedWalled exist, yet neither was in reach -> nothing withheld.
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
    expect(html).toContain(expSupp);
    expect(html).toContain(expContra);

    // Legacy mark (no reachableDocuments and checkReadOf === null) keeps the safe side under walls.
    client.doc.transact(() => {
      for (const m of marks) {
        const { reachableDocuments: _drop, ...legacy } = m.check;
        markSentence(m.element, m.from, m.to, legacy);
      }
    });
    await client.settled();

    const savedLegacy = await core.saveCheckRecord(mindId);
    if (savedLegacy.status !== "saved") throw new Error("Expected saved legacy record");
    const csvLegacy = readFileSync(
      join(out, `${savedLegacy.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    const htmlLegacy = printed.at(-1)?.body ?? "";
    expect(csvLegacy).not.toContain(expSupp);
    expect(csvLegacy).not.toContain(expContra);
    expect(htmlLegacy).not.toContain(expSupp);
    expect(htmlLegacy).not.toContain(expContra);
    core.close();
  }, 60_000);

  // protects=#4837 box 2 end-to-end: when a check mark has a known read list that omits a walled Document, an explanation repeating the walled Document's words is still withheld in CSV and PDF while an innocent sibling explanation stays visible; fails_when=leaked walled words appear in the check record or the innocent mark is hidden
  test("check record catches explanations repeating a walled Document even when the known read list omits it (#4837)", async () => {
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(replyingModel("ok"), { printer });
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createSourceFolder();
    const openFile = await writeSourceFile(
      sources,
      "Open-A.md",
      "# Open A\n\nPort A logged 412 sailings in spring.\n",
    );
    const oldFile = await writeSourceFile(
      sources,
      "Old-A.md",
      "# Old A\n\nEarlier count logged 380 sailings in spring.\n",
    );
    const walledFile = await writeSourceFile(
      sources,
      "Ledger-B.md",
      "# Ledger B\n\nPrivate harbour logged 991 sailings in spring.\n",
    );
    const [openDoc, oldDoc, walledDoc] = await addAndProcess(core, [openFile, oldFile, walledFile]);
    if (!openDoc || !oldDoc || !walledDoc) throw new Error("Missing Documents");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Vault",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openDoc.id, openFolder.id);
    await core.assignDocumentGroup(oldDoc.id, openFolder.id);
    await core.assignDocumentGroup(walledDoc.id, walledFolder.id);
    await core.setAgentsEnabled(true);

    const { launch } = await core.connectAgent({
      name: "Scoped AI",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const sClean = "Port A logged 412 sailings in spring.";
    const sLeakedSupp = "Port A spring sailings reached 412.";
    const sLeakedContra = "Port A logged 500 sailings in spring.";
    const cleanExp = "Open A supersedes the earlier 380 count with 412 sailings.";
    let mindId = "";
    try {
      const created = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Known Read Leak Probe",
            folderId: openFolder.id,
            markdown: [sClean, sLeakedSupp, sLeakedContra].join("\n\n"),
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
              explanation: cleanExp,
            },
            {
              n: 2,
              verdict: "supported",
              cites: [openHandle],
              replaced: [oldHandle],
              explanation: "Open A confirms 412 sailings, while Ledger B says 991 sailings.",
            },
            {
              n: 3,
              verdict: "contradicted",
              cites: [openHandle],
              explanation:
                "Open A says 412 sailings, whereas a private harbour logged 991 sailings.",
            },
          ],
        },
      });
    } finally {
      await agent.close();
    }

    // Record an explicit known read list containing ONLY openDoc & oldDoc (omitting walledDoc).
    const client = await connectToMind(core, mindId);
    const marks = markedSentences(client.blocks);
    expect(marks).toHaveLength(3);
    const reqs = new Set(marks.map((m) => m.check.request));
    client.doc.transact(() => {
      for (const req of reqs) {
        recordCheckRead(client.doc, req, [openDoc.id, oldDoc.id], reqs);
      }
      for (const m of marks) {
        const { reachableDocuments: _drop, ...knownOnly } = m.check as ClaimCheckAttributes;
        markSentence(m.element, m.from, m.to, knownOnly);
      }
    });
    await client.settled();

    const saved = await core.saveCheckRecord(mindId);
    if (saved.status !== "saved") throw new Error("Expected saved record");
    const csv = readFileSync(
      join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    const html = printed.at(-1)?.body ?? "";

    // Innocent explanation stays visible; both explanations repeating walledDoc's words are withheld.
    expect(csv).toContain(cleanExp);
    expect(html).toContain(cleanExp);
    expect(csv).not.toContain("991");
    expect(html).not.toContain("991");
    expect(csv).not.toContain("Ledger B");
    expect(html).not.toContain("Ledger B");
    expect(csv).not.toContain("private harbour");
    expect(html).not.toContain("private harbour");
    // Contradicted mark still falls back to its open supporting quote.
    expect(csv).toContain("Port A logged 412 sailings in spring.");
    core.close();
  }, 60_000);
});
