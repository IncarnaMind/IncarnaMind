import { describe, expect, it, vi } from "vitest";
import { liveCheckScope, scopeNarrowed } from "../../src/core/answers/checks/liveCheckScope";
import * as workWall from "../../src/core/workWall";
import { checkGenerate, checkReply } from "../helpers/checks";
import { setUpWithDocuments } from "../helpers/citations";
import { writeMind } from "../helpers/minds";
import { scriptedModel } from "../helpers/models";

describe("a check's current Document scope", () => {
  it("reads the wall once rather than once for each Document", () => {
    const ids = Array.from({ length: 1000 }, (_, index) => `document-${index}`);
    const blocked = new Set([ids[999]]);
    const blockedDocuments = vi.fn(() => blocked);
    const mayRecheckIn = vi.fn((_mind: string, id: string) => !blocked.has(id));
    const deps = {
      documents: {},
      hasWallOutside: () => true,
      mayRecheckIn,
      blockedDocuments,
    } as unknown as Parameters<typeof liveCheckScope>[0];
    const request = { mindId: "note", scope: { documentIds: ids, excluded: new Map() } };

    expect(liveCheckScope(deps, request).documentIds).toHaveLength(999);
    expect(scopeNarrowed(deps, request)).toBe(true);
    expect(blockedDocuments).toHaveBeenCalledTimes(2);
    expect(mayRecheckIn).not.toHaveBeenCalled();
  });

  it("does not read the wall once per Document during a check", async () => {
    const original = workWall.createWorkWall;
    let individualReads = 0;
    let bulkReads = 0;
    let treeReads = 0;
    const spy = vi.spyOn(workWall, "createWorkWall").mockImplementation((options) => {
      const wall = original({
        ...options,
        library: () => {
          const library = options.library();
          return {
            ...library,
            allTreeDocumentIds: (id) => {
              treeReads++;
              return library.allTreeDocumentIds(id);
            },
          };
        },
      });
      return {
        ...wall,
        blockedDocuments: (mindId) => {
          bulkReads++;
          return wall.blockedDocuments(mindId);
        },
        mayRecheckIn: (mindId, documentId) => {
          individualReads++;
          return wall.mayRecheckIn(mindId, documentId);
        },
      };
    });
    const claim = "Storage contains 15 parts.";
    const plans = { [claim]: { verdict: "supported" as const, quote: claim } };
    const count = async (extra: number) => {
      const model = scriptedModel((call) => checkReply(call, plans), {
        generate: checkGenerate(plans),
      });
      const files = [
        { name: "Main.md", contents: claim },
        ...Array.from({ length: extra }, (_, i) => ({
          name: `Other ${i}.md`,
          contents: `Other ${i}.`,
        })),
        { name: "Private.md", contents: "Private words." },
      ];
      const { core, mind, client, documents } = await setUpWithDocuments(model, files);
      try {
        const vault = await core.createLibraryGroup({
          name: "Vault",
          description: "",
          keepInside: true,
        });
        const privateDocument = documents.at(-1);
        if (!privateDocument) throw new Error("Document missing");
        await core.assignDocumentGroup(privateDocument.id, vault.id);
        writeMind(client, [
          { type: "paragraph", attrs: { id: "claim" }, content: [{ type: "text", text: claim }] },
        ]);
        await client.settled();
        individualReads = 0;
        bulkReads = 0;
        treeReads = 0;
        await core.checkMind({
          requestId: `count-${extra}`,
          mindId: mind.id,
          mode: "all",
          allDocuments: true,
        });
        expect(model.doStreamCalls.length + model.doGenerateCalls.length).toBeGreaterThan(0);
        expect(bulkReads).toBeGreaterThan(0);
        return { individualReads, bulkReads, treeReads };
      } finally {
        await core.close();
      }
    };
    try {
      const small = await count(0);
      const large = await count(30);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(large.individualReads).toBeLessThanOrEqual(small.individualReads + 2);
      expect(large.treeReads).toBeLessThanOrEqual(small.treeReads + 2);
    } finally {
      spy.mockRestore();
    }
  }, 60_000);
});
