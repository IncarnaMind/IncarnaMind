import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { OwnAiRunner } from "../../src/core/adapters";
import { createOwnAiConversations } from "../../src/core/agents/ownAiConversations";
import { HeldParagraph, namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { type OwnProposals, withReviseTarget } from "../../src/core/agents/reviseProposal";
import { createElement } from "../../src/core/answers/blocks";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import {
  type AgentPairing,
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
} from "../../src/core/api";
import { InvalidInputError } from "../../src/core/errors";
import { migrate, openDatabase } from "../../src/core/storage";
import { createYjsUpdateStore } from "../../src/core/storage/yjsUpdates";
import { pendingProposals, readProposalAttribute } from "../../src/shared/proposals";
import { createFakeCalendarBrowser, createFakeCalendars } from "../helpers/fakeCalendars";

const WORDS = {
  waiting: "[waiting]",
  busy: "[busy]",
  leftOut: "left out",
  leftOutMany: "left out",
  leftOutChosen: "left out",
  yours: " (yours)",
  yoursRemoved: " (removed)",
  table: (rows: number) => `[table ${rows}]`,
  citation: () => null,
};

let seq = 0;
const newId = () => `id-${++seq}`;

function makeDoc(markdown: string): { doc: Y.Doc; blocks: Y.XmlFragment } {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  doc.transact(() => {
    blocks.insert(
      0,
      markdownToBlocks(markdown).map((node) => createElement(node)),
    );
    const assignIds = (parent: Y.XmlFragment | Y.XmlElement) => {
      for (const child of parent.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        if (!child.getAttribute(BLOCK_ID_ATTRIBUTE))
          child.setAttribute(BLOCK_ID_ATTRIBUTE, newId());
        assignIds(child);
      }
    };
    assignIds(blocks);
  });
  return { doc, blocks };
}

function restartAndCompact(doc: Y.Doc): { doc: Y.Doc; blocks: Y.XmlFragment } {
  const db = openDatabase(":memory:");
  migrate(db);
  db.run("INSERT INTO minds (id, title, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", [
    "m1",
    "Test",
    "note",
    "2026-12-28T00:00:00.000Z",
    "2026-12-28T00:00:00.000Z",
  ]);
  const store = createYjsUpdateStore({
    db,
    table: { table: "mind_updates", ownerColumn: "mind_id" },
    newId,
  });
  store.append("m1", Y.encodeStateAsUpdate(doc), "2026-12-28T00:00:00.000Z");
  store.fold("m1", doc, "2026-12-28T00:00:01.000Z");
  const { doc: loaded } = store.load("m1");
  db.close();
  return { doc: loaded, blocks: loaded.getXmlFragment(MIND_CONTENT_FIELD) };
}

function findFirstInsert(parent: Y.XmlFragment | Y.XmlElement): Y.XmlElement | null {
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "insert") {
      return child;
    }
    const nested = findFirstInsert(child);
    if (nested) return nested;
  }
  return null;
}

function findFirstText(el: Y.XmlElement): Y.XmlText | null {
  for (const child of el.toArray()) {
    if (child instanceof Y.XmlText) return child;
    if (child instanceof Y.XmlElement) {
      const found = findFirstText(child);
      if (found) return found;
    }
  }
  return null;
}

function typeFromRenderer(doc: Y.Doc, words: string): void {
  const renderer = new Y.Doc();
  Y.applyUpdate(renderer, Y.encodeStateAsUpdate(doc));
  renderer.transact(() => {
    const ins = findFirstInsert(renderer.getXmlFragment(MIND_CONTENT_FIELD));
    if (!ins) throw new Error("No inserted proposal element to type into");
    const text = findFirstText(ins);
    if (!text) throw new Error("No XmlText inside inserted proposal element");
    text.insert(text.length, words, { [GENERATED_MARK]: null });
  });
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(renderer));
  renderer.destroy();
}

function toggleCheckedFromRenderer(doc: Y.Doc): void {
  const renderer = new Y.Doc();
  Y.applyUpdate(renderer, Y.encodeStateAsUpdate(doc));
  renderer.transact(() => {
    const ins = findFirstInsert(renderer.getXmlFragment(MIND_CONTENT_FIELD));
    if (!ins) throw new Error("No inserted proposal element");
    (ins as unknown as Y.XmlElement<Record<string, boolean>>).setAttribute(
      "checked",
      !ins.getAttribute("checked"),
    );
  });
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(renderer));
  renderer.destroy();
}

function propose(
  doc: Y.Doc,
  blocks: Y.XmlFragment,
  request: string,
  changes: { kind: "rewrite"; name: string; text: string }[],
  own?: OwnProposals,
  preReadNote?: ReturnType<typeof namedNote>,
) {
  const note = preReadNote ?? namedNote(blocks, WORDS, { ownPending: own });
  const placed = changes.map((c) => {
    const at = note.paragraphs.findIndex((p) => p.name === c.name);
    if (at < 0) throw new Error(`Paragraph ${c.name} not found in:\n${note.text}`);
    return { kind: "rewrite" as const, at, text: c.text };
  });
  return doc.transact(() =>
    proposeNamed(blocks, note, placed, {
      request,
      made: {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "p1",
        createdAt: "2026-12-28T00:00:00.000Z",
      },
      cited: () => null,
      notFound: "[not found]",
      newId,
      ...(own && { own }),
    }),
  );
}

describe("refuses rewriting unkept replacement blocks after User typing", () => {
  const cases = [
    {
      label: "checklist tick (copies = true)",
      initial: "- [ ] Item one\n- [ ] Item two\n\nOther paragraph.",
      turn1: { name: "¶1", text: "- [x] Item one" },
      turn2Inline: { name: "¶1", text: "Rewritten item one" },
      turn2Whole: { name: "¶1", text: "- [ ] Unticked rewrite" },
      otherPara: "¶3",
    },
    {
      label: "combined table row+column replacement (together)",
      initial: "| ColA | ColB |\n|---|---|\n| Old1 | Old2 |\n| Keep1 | Keep2 |\n\nOther paragraph.",
      turn1: {
        name: "¶1",
        text: "| ColA | ColB | ColC |\n|---|---|---|\n| Keep1 | Keep2 | NewC |\n| Added1 | Added2 | AddedC |",
      },
      turn2Inline: null,
      turn2Whole: {
        name: "¶1",
        text: "| ColA | ColB | ColD |\n|---|---|---|\n| Keep1 | Keep2 | FinalD |",
      },
      otherPara: "¶10",
    },
  ] as const;

  for (const each of cases) {
    for (const afterRestart of [false, true]) {
      for (const mode of ["revise", "same-turn"] as const) {
        if (afterRestart && mode === "same-turn") continue;

        test(`${each.label}: refuses ${mode} after User types (afterRestart=${afterRestart})`, () => {
          seq = 0;
          let { doc, blocks } = makeDoc(each.initial);
          propose(doc, blocks, "req1", [{ kind: "rewrite", ...each.turn1 }]);
          const ids = [...new Set(pendingProposals(blocks).map((p) => p.id))];
          const own =
            mode === "revise"
              ? withReviseTarget(new Set(), { request: "req1", ids })
              : new Set(["req1"]);

          // Snapshot a note read BEFORE typing to also prove stale-note refusal in writeNamed.
          const staleNote = namedNote(blocks, WORDS, { ownPending: own });

          typeFromRenderer(doc, " MY_TYPED_WORDS");
          if (afterRestart) ({ doc, blocks } = restartAndCompact(doc));

          const beforeXml = blocks.toString();
          const freshNote = namedNote(blocks, WORDS, { ownPending: own });
          expect(freshNote.paragraphs[0]?.held).toBe("waiting");

          expect(() =>
            propose(doc, blocks, "req2", [{ kind: "rewrite", ...each.turn2Whole }], own, freshNote),
          ).toThrow(HeldParagraph);
          expect(blocks.toString()).toBe(beforeXml);
          expect(blocks.toString()).toContain("MY_TYPED_WORDS");

          if (each.turn2Inline) {
            expect(() =>
              propose(
                doc,
                blocks,
                "req2",
                [{ kind: "rewrite", ...each.turn2Inline }],
                own,
                freshNote,
              ),
            ).toThrow(HeldParagraph);
            expect(blocks.toString()).toBe(beforeXml);
          }

          if (!afterRestart) {
            expect(() =>
              propose(
                doc,
                blocks,
                "req2",
                [{ kind: "rewrite", ...each.turn2Whole }],
                own,
                staleNote,
              ),
            ).toThrow(HeldParagraph);
            expect(blocks.toString()).toBe(beforeXml);
          }
          doc.destroy();
        });

        test(`${each.label}: allows ${mode} when User did NOT type (afterRestart=${afterRestart})`, () => {
          seq = 0;
          let { doc, blocks } = makeDoc(each.initial);
          propose(doc, blocks, "req1", [{ kind: "rewrite", ...each.turn1 }]);
          const ids = [...new Set(pendingProposals(blocks).map((p) => p.id))];
          const own =
            mode === "revise"
              ? withReviseTarget(new Set(), { request: "req1", ids })
              : new Set(["req1"]);

          // An unrelated edit in the same turn that opens & closes `own` must not falsely block it.
          if (mode === "same-turn") {
            const noteOther = namedNote(blocks, WORDS, { ownPending: own });
            const other = noteOther.paragraphs.find((p) => p.text.includes("Other paragraph."));
            if (other) {
              propose(
                doc,
                blocks,
                "req-other",
                [{ kind: "rewrite", name: other.name, text: "Updated other paragraph." }],
                own,
              );
            }
          }

          if (afterRestart) ({ doc, blocks } = restartAndCompact(doc));

          const freshNote = namedNote(blocks, WORDS, { ownPending: own });
          expect(freshNote.paragraphs[0]?.held).toBeNull();
          const result = propose(
            doc,
            blocks,
            "req2",
            [{ kind: "rewrite", ...each.turn2Whole }],
            own,
            freshNote,
          );
          expect(result.waiting).toBeGreaterThan(0);
          doc.destroy();
        });
      }
    }

    test(`${each.label}: keeps detecting window typing after openOwn/closeOwn and compaction`, () => {
      seq = 0;
      let { doc, blocks } = makeDoc(each.initial);
      propose(doc, blocks, "req1", [{ kind: "rewrite", ...each.turn1 }]);
      const ids = [...new Set(pendingProposals(blocks).map((p) => p.id))];
      typeFromRenderer(doc, " WINDOW_TYPED");

      // Edit another paragraph in the same turn (which opens & re-sets proposal on the untouched root).
      const own = new Set(["req1"]);
      const noteOther = namedNote(blocks, WORDS, { ownPending: own });
      const other = noteOther.paragraphs.find((p) => p.text.includes("Other paragraph."));
      if (other) {
        propose(
          doc,
          blocks,
          "req-other",
          [{ kind: "rewrite", name: other.name, text: "Other edited." }],
          own,
        );
      }

      ({ doc, blocks } = restartAndCompact(doc));
      const reviseOwn = withReviseTarget(new Set(), { request: "req1", ids });
      const beforeXml = blocks.toString();
      expect(() =>
        propose(doc, blocks, "req2", [{ kind: "rewrite", ...each.turn2Whole }], reviseOwn),
      ).toThrow(HeldParagraph);
      expect(blocks.toString()).toBe(beforeXml);
      expect(blocks.toString()).toContain("WINDOW_TYPED");
      doc.destroy();
    });

    test(`${each.label}: ask() with reviseProposal refuses with error.noteAsk.typedInProposal after User types`, async () => {
      seq = 0;
      const { doc, blocks } = makeDoc(each.initial);
      propose(doc, blocks, "req1", [{ kind: "rewrite", ...each.turn1 }]);
      const ids = [...new Set(pendingProposals(blocks).map((p) => p.id))];
      typeFromRenderer(doc, " CARD_TYPED");

      const db = openDatabase(":memory:");
      migrate(db);
      const lifetime = new AbortController();
      const pairing: AgentPairing = {
        id: "p1",
        name: "Claude Code",
        folderIds: [],
        client: "claude-code",
        propose: true,
        lastUsedAt: null,
        createdAt: "2026-12-28T00:00:00.000Z",
      };
      const runner: OwnAiRunner = {
        installed: async () => true,
        choosesModes: () => false,
        status: async () => ({ kind: "ready" }),
        run: vi.fn(async () => ({ kind: "finished" as const, reply: "" })),
        purge: async () => true,
      };
      const convs = createOwnAiConversations({
        db,
        runner,
        askable: () => [pairing],
        conversationGrant: () => ({
          launch: { command: "incarnamind", args: [], env: {} },
          end: async () => undefined,
        }),
        consented: async () => true,
        heldBack: () => null,
        titleOf: () => "Test Note",
        noteStatus: () => () => ({ title: "Test Note", deleted: false }),
        agentName: () => "Claude Code",
        onReachChange: () => () => undefined,
        turned: () => undefined,
        moded: () => undefined,
        mindBlocks: (_id, look) => look(blocks),
        now: () => "2026-12-28T00:00:00.000Z",
        newId,
        lifetime: lifetime.signal,
        log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      });

      await expect(
        convs.ask({
          mindId: "mind-1",
          words: "Do it differently",
          quote: "Tick item",
          pairingId: "p1",
          reviseProposal: { request: "req1", ids },
        }),
      ).rejects.toMatchObject({
        name: InvalidInputError.name,
        wording: { key: "error.noteAsk.typedInProposal" },
      });
      expect(runner.run).not.toHaveBeenCalled();
      lifetime.abort();
      db.close();
      doc.destroy();
    });

    test(`${each.label}: ask() with reviseProposal proceeds when User did NOT type`, async () => {
      seq = 0;
      const { doc, blocks } = makeDoc(each.initial);
      propose(doc, blocks, "req1", [{ kind: "rewrite", ...each.turn1 }]);
      const ids = [...new Set(pendingProposals(blocks).map((p) => p.id))];

      const db = openDatabase(":memory:");
      migrate(db);
      const lifetime = new AbortController();
      const pairing: AgentPairing = {
        id: "p1",
        name: "Claude Code",
        folderIds: [],
        client: "claude-code",
        propose: true,
        lastUsedAt: null,
        createdAt: "2026-12-28T00:00:00.000Z",
      };
      const runner: OwnAiRunner = {
        installed: async () => true,
        choosesModes: () => false,
        status: async () => ({ kind: "ready" }),
        run: vi.fn(async () => ({ kind: "finished" as const, reply: "Revised." })),
        purge: async () => true,
      };
      const convs = createOwnAiConversations({
        db,
        runner,
        askable: () => [pairing],
        conversationGrant: () => ({
          launch: { command: "incarnamind", args: [], env: {} },
          end: async () => undefined,
        }),
        consented: async () => true,
        heldBack: () => null,
        titleOf: () => "Test Note",
        noteStatus: () => () => ({ title: "Test Note", deleted: false }),
        agentName: () => "Claude Code",
        onReachChange: () => () => undefined,
        turned: () => undefined,
        moded: () => undefined,
        mindBlocks: (_id, look) => look(blocks),
        now: () => "2026-12-28T00:00:00.000Z",
        newId,
        lifetime: lifetime.signal,
        log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      });

      const started = await convs.ask({
        mindId: "mind-1",
        words: "Do it differently",
        quote: "Tick item",
        pairingId: "p1",
        reviseProposal: { request: "req1", ids },
      });
      expect(started.kind).toBe("started");
      lifetime.abort();
      db.close();
      doc.destroy();
    });
  }

  test("checklist tick: refuses revise after User toggles checked from a window", () => {
    seq = 0;
    let { doc, blocks } = makeDoc("- [ ] Item one\n- [ ] Item two");
    propose(doc, blocks, "req1", [{ kind: "rewrite", name: "¶1", text: "- [x] Item one" }]);
    const ids = [...new Set(pendingProposals(blocks).map((p) => p.id))];
    toggleCheckedFromRenderer(doc);
    ({ doc, blocks } = restartAndCompact(doc));
    const own = withReviseTarget(new Set(), { request: "req1", ids });
    expect(() =>
      propose(
        doc,
        blocks,
        "req2",
        [{ kind: "rewrite", name: "¶1", text: "Changed item one" }],
        own,
      ),
    ).toThrow(HeldParagraph);
    doc.destroy();
  });

  test("checklist tick: after restart, a second in-place revision across clients refuses with the neutral rule", () => {
    seq = 0;
    let { doc, blocks } = makeDoc("- [ ] Item one\n- [ ] Item two");
    propose(doc, blocks, "req1", [{ kind: "rewrite", name: "¶1", text: "- [x] Item one" }]);
    const ids = [...new Set(pendingProposals(blocks).map((p) => p.id))];
    // Restart gives the core a new Yjs client; an in-place inline revision goes through once,
    // writing new text under the new client inside the original taskItem container.
    ({ doc, blocks } = restartAndCompact(doc));
    const own = withReviseTarget(new Set(), { request: "req1", ids });
    propose(doc, blocks, "req2", [{ kind: "rewrite", name: "¶1", text: "Revised once" }], own);
    // Now the taskItem holds live items from two clients, so a further revision refuses cleanly.
    expect(() =>
      propose(doc, blocks, "req3", [{ kind: "rewrite", name: "¶1", text: "Revised twice" }], own),
    ).toThrow(HeldParagraph);
    doc.destroy();
  });
});

describe("fakeCalendars token transfer across stand-in restarts", () => {
  test("a second stand-in imported with the first stand-in's tokens accepts both access and refresh tokens", async () => {
    const fake1 = await createFakeCalendars();
    const browser = createFakeCalendarBrowser(fake1);
    try {
      const authUrl = `${fake1.origin}/google/authorize?client_id=test-google-client&redirect_uri=http%3A%2F%2F127.0.0.1%2Fcb&code_challenge=abc&code_challenge_method=S256`;
      const redirect = fake1.redirectFor(authUrl);
      const code = redirect.searchParams.get("code") ?? "";
      expect(code).not.toBe("");
      // Exchange without PKCE mismatch by using the matching verifier ("")? Compute S256 of "verifier".
      const { createHash } = await import("node:crypto");
      const challenge = createHash("sha256").update("verifier").digest("base64url");
      const redirect2 = fake1.redirectFor(
        `${fake1.origin}/google/authorize?client_id=test-google-client&redirect_uri=http%3A%2F%2F127.0.0.1%2Fcb&code_challenge=${challenge}&code_challenge_method=S256`,
      );
      const tokenRes = await fetch(`${fake1.origin}/google/token`, {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: redirect2.searchParams.get("code") ?? "",
          redirect_uri: "http://127.0.0.1/cb",
          client_id: "test-google-client",
          client_secret: "test-google-secret",
          code_verifier: "verifier",
        }),
      });
      const tokens = (await tokenRes.json()) as { access_token: string; refresh_token: string };
      const saved = fake1.exportTokens();

      const fake2 = await createFakeCalendars();
      try {
        fake2.importTokens(saved);
        const listRes = await fetch(`${fake2.origin}/google/calendar/v3/users/me/calendarList`, {
          headers: { authorization: `Bearer ${tokens.access_token}` },
        });
        expect(listRes.status).toBe(200);

        const refreshRes = await fetch(`${fake2.origin}/google/token`, {
          method: "POST",
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: tokens.refresh_token,
            client_id: "test-google-client",
            client_secret: "test-google-secret",
          }),
        });
        expect(refreshRes.status).toBe(200);
      } finally {
        await fake2.close();
      }
    } finally {
      void browser;
      await fake1.close();
    }
  });
});
