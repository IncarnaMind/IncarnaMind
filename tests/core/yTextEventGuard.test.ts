import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { CITATION_NODE, GENERATED_MARK, MIND_CONTENT_FIELD, WORD_RUN_MARK } from "../../src/core";
import { createMindContent } from "../../src/core/mindContent";
import { trackPersistedTouch } from "../../src/core/mindContentAccess";
import { migrate, openDatabase } from "../../src/core/storage";
import { checkKeyOf } from "../../src/shared/markKeys";
import { readYTextEvent, textEventChangedContent } from "../../src/shared/yTextEvent";
import { createTempDataFolder, startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const SRC_ROOT = resolve(REPO_ROOT, "src");

function walkSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkSourceFiles(full));
    else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) out.push(full);
  }
  return out;
}

/** Strips comments and string/template contents while preserving line numbers. */
function stripCommentsAndStrings(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") {
        out += " ";
        i++;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < source.length) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      out += quote;
      i++;
      while (i < source.length && source[i] !== quote) {
        if (source[i] === "\\" && i + 1 < source.length) {
          out += "  ";
          i += 2;
          continue;
        }
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < source.length) {
        out += quote;
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Finds the matching closing brace/paren index starting from `openIndex`. */
function matchBracket(code: string, openIndex: number, open: string, close: string): number {
  let depth = 0;
  for (let i = openIndex; i < code.length; i++) {
    if (code[i] === open) depth++;
    else if (code[i] === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return code.length;
}

function lineNumberAt(code: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (code[i] === "\n") line++;
  return line;
}

/**
 * Flags reads of `.delta` or `.changes` on any Yjs `YTextEvent` or unnarrowed `YEvent` inside
 * files that import `"yjs"`. Reading `.delta` or `.changes` on a `YTextEvent` runs Yjs's internal
 * `cleanupFormattingGap` inside a nested `origin = null` transaction, mutating the Note while
 * merely observing it.
 */
function findYTextEventMutationReads(source: string, relPath: string): string[] {
  if (!/from\s+["']yjs["']/.test(source)) return [];
  const code = stripCommentsAndStrings(source);
  const hits: string[] = [];

  // Collect (bodyStart, bodyEnd, eventVarNames, narrowedToNonText) for every function that receives
  // YTextEvent / YEvent (directly or as an array) or is passed to observeDeep(...).
  const scopes: { start: number; end: number; arrayVars: Set<string>; itemVars: Set<string> }[] =
    [];

  // 1. Typed parameters: (event: Y.YTextEvent), (events: readonly Y.YEvent<...>[])
  const typedParam =
    /\b([A-Za-z_$][\w$]*)\s*:\s*(?:readonly\s+)?(?:Y\.)?(YTextEvent|YEvent)\b([^,)=]*)/g;
  for (const match of code.matchAll(typedParam)) {
    const varName = match[1];
    const kind = match[2];
    const rest = match[3] ?? "";
    if (!varName || !kind) continue;
    const isArray = rest.includes("[]");
    // Walk back to the enclosing `(` of the parameter list so `{ ... }` inside later param types isn't mistaken for the body.
    let openParen = match.index ?? 0;
    let depth = 0;
    while (openParen > 0) {
      openParen--;
      if (code[openParen] === ")") depth++;
      else if (code[openParen] === "(") {
        if (depth === 0) break;
        depth--;
      }
    }
    const closeParen =
      code[openParen] === "(" ? matchBracket(code, openParen, "(", ")") : (match.index ?? 0);
    const braceStart = code.indexOf("{", closeParen);
    if (braceStart === -1) continue;
    const braceEnd = matchBracket(code, braceStart, "{", "}");
    const existing = scopes.find((s) => s.start === braceStart && s.end === braceEnd);
    const scope = existing ?? {
      start: braceStart,
      end: braceEnd,
      arrayVars: new Set<string>(),
      itemVars: new Set<string>(),
    };
    if (isArray) scope.arrayVars.add(varName);
    else scope.itemVars.add(varName);
    if (!existing) scopes.push(scope);
  }

  // 2. Inline observeDeep((events, ...) => { ... }) callbacks (even untyped).
  const observeDeepRe = /\.observeDeep\s*\(\s*\(\s*([A-Za-z_$][\w$]*)/g;
  for (const match of code.matchAll(observeDeepRe)) {
    const varName = match[1];
    if (!varName) continue;
    const arrow = code.indexOf("=>", match.index ?? 0);
    if (arrow === -1) continue;
    const braceStart = code.indexOf("{", arrow);
    if (braceStart === -1) continue;
    const braceEnd = matchBracket(code, braceStart, "{", "}");
    const existing = scopes.find((s) => s.start === braceStart && s.end === braceEnd);
    const scope = existing ?? {
      start: braceStart,
      end: braceEnd,
      arrayVars: new Set<string>(),
      itemVars: new Set<string>(),
    };
    scope.arrayVars.add(varName);
    if (!existing) scopes.push(scope);
  }

  for (const scope of scopes) {
    const body = code.slice(scope.start, scope.end);
    const vars = new Set(scope.itemVars);
    // Find loop/callback variables iterating over arrayVars: `for (const ev of events)`, `events.forEach((ev) =>`
    for (const arr of scope.arrayVars) {
      for (const m of body.matchAll(
        new RegExp(
          `\\bfor\\s*\\(\\s*(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s+of\\s+${arr}\\b`,
          "g",
        ),
      )) {
        if (m[1]) vars.add(m[1]);
      }
      for (const m of body.matchAll(
        new RegExp(
          `\\b${arr}\\.(?:forEach|some|every|filter|map|find)\\s*\\(\\s*\\(?\\s*([A-Za-z_$][\\w$]*)`,
          "g",
        ),
      )) {
        if (m[1]) vars.add(m[1]);
      }
    }

    for (const v of vars) {
      // Any .delta, ?.delta, ["delta"], or { delta } = v is ALWAYS forbidden.
      const deltaRe = new RegExp(
        `(?:\\b${v}\\s*(?:\\?\\.)?\\.\\s*delta\\b|\\b${v}\\s*\\[\\s*["'\`]\\s*delta\\s*["'\`]\\s*\\]|\\{[^}]*\\bdelta\\b[^}]*\\}\\s*=\\s*${v}\\b)`,
        "g",
      );
      for (const m of body.matchAll(deltaRe)) {
        const line = lineNumberAt(code, scope.start + (m.index ?? 0));
        hits.push(`${relPath}:${line} reads .delta on Yjs text/deep event '${v}'`);
      }

      // .changes / ["changes"] / { changes } = v is forbidden unless narrowed to YXmlEvent/YMapEvent/YArrayEvent.
      const changesRe = new RegExp(
        `(?:\\b${v}\\s*(?:\\?\\.)?\\.\\s*changes\\b|\\b${v}\\s*\\[\\s*["'\`]\\s*changes\\s*["'\`]\\s*\\]|\\{[^}]*\\bchanges\\b[^}]*\\}\\s*=\\s*${v}\\b)`,
        "g",
      );
      for (const m of body.matchAll(changesRe)) {
        const idx = m.index ?? 0;
        const before = body.slice(Math.max(0, idx - 320), idx);
        const narrowedToNonText = new RegExp(
          `\\b${v}\\s+instanceof\\s+(?:Y\\.)?(?:YXmlEvent|YMapEvent|YArrayEvent)\\b`,
        ).test(before);
        if (!narrowedToNonText) {
          const line = lineNumberAt(code, scope.start + idx);
          hits.push(
            `${relPath}:${line} reads .changes on YTextEvent or unnarrowed YEvent '${v}' (narrow to YXmlEvent/YMapEvent/YArrayEvent first)`,
          );
        }
      }
    }
  }
  return hits;
}

describe("YTextEvent read-only guard", () => {
  test("guard catches .delta and unnarrowed .changes reads on synthetic snippets and allows narrowed YXmlEvent", () => {
    const badDelta = `import * as Y from "yjs";
      frag.observeDeep((events) => { for (const ev of events) { void ev.delta; } });`;
    expect(findYTextEventMutationReads(badDelta, "badDelta.ts")).toHaveLength(1);

    const badChanges = `import * as Y from "yjs";
      function f(events: readonly Y.YEvent<Y.AbstractType<unknown>>[]) {
        for (const ev of events) { for (const item of ev.changes.added) void item; }
      }`;
    expect(findYTextEventMutationReads(badChanges, "badChanges.ts")).toHaveLength(1);

    const badDestructure = `import * as Y from "yjs";
      function f(ev: Y.YTextEvent) { const { delta } = ev; void delta; }`;
    expect(findYTextEventMutationReads(badDestructure, "badDestructure.ts")).toHaveLength(1);

    const goodXml = `import * as Y from "yjs";
      function f(events: readonly Y.YEvent<Y.AbstractType<unknown>>[]) {
        for (const ev of events) {
          if (ev instanceof Y.YXmlEvent) { for (const item of ev.changes.added) void item; }
        }
      }`;
    expect(findYTextEventMutationReads(goodXml, "goodXml.ts")).toEqual([]);
  });

  test("no code in src reads .delta or unnarrowed .changes on YTextEvent or YEvent", () => {
    const violations: string[] = [];
    for (const file of walkSourceFiles(SRC_ROOT)) {
      const rel = file.slice(REPO_ROOT.length + 1);
      violations.push(...findYTextEventMutationReads(readFileSync(file, "utf8"), rel));
    }
    expect(violations).toEqual([]);
  });

  test("readYTextEvent and textEventChangedContent report every content and mark change without mutating the doc", () => {
    const inspect = (setup: (txt: Y.XmlText) => void, act: (txt: Y.XmlText) => void) => {
      const doc = new Y.Doc();
      const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const p = new Y.XmlElement("paragraph");
      const txt = new Y.XmlText();
      p.insert(0, [txt]);
      frag.insert(0, [p]);
      doc.transact(() => setup(txt), "setup");
      let updates = 0;
      const summaries: ReturnType<typeof readYTextEvent>[] = [];
      let contentChanged = false;
      doc.on("update", () => {
        updates++;
      });
      frag.observeDeep((events) => {
        for (const ev of events) {
          if (ev instanceof Y.YTextEvent) {
            summaries.push(readYTextEvent(ev));
            contentChanged = textEventChangedContent(ev);
          }
        }
      });
      doc.transact(() => act(txt), "act");
      expect(updates).toBe(1);
      const summary = summaries.at(-1);
      if (!summary) throw new Error("expected YTextEvent summary");
      return { summary, contentChanged };
    };

    const applied = inspect(
      (t) => t.insert(0, "hello"),
      (t) => t.format(0, 5, { c: { v: 1 } }),
    );
    expect(applied.contentChanged).toBe(false);
    expect(applied.summary.setMarks).toEqual([{ key: "c", value: { v: 1 } }]);
    expect([...applied.summary.clearedMarks]).toEqual([]);

    for (const [from, len] of [
      [0, 5],
      [1, 3],
      [0, 2],
      [3, 2],
    ] as const) {
      const cleared = inspect(
        (t) => t.insert(0, "hello", { c: { v: 1 } }),
        (t) => t.format(from, len, { c: null }),
      );
      expect(cleared.contentChanged).toBe(false);
      expect([...cleared.summary.clearedMarks]).toEqual(["c"]);
    }

    const replaced = inspect(
      (t) => t.insert(0, "hello", { c: { v: 1 } }),
      (t) => t.format(1, 3, { c: { v: 2 } }),
    );
    expect(replaced.contentChanged).toBe(false);
    expect(replaced.summary.setMarks).toEqual([{ key: "c", value: { v: 2 } }]);

    const typedInside = inspect(
      (t) => t.insert(0, "hello", { c: { v: 1 } }),
      (t) => t.insert(2, "X", { c: { v: 1 } }),
    );
    expect(typedInside.contentChanged).toBe(true);
    expect(typedInside.summary.textAdded).toBe(true);
    expect(typedInside.summary.setMarks).toEqual([]);
    expect([...typedInside.summary.clearedMarks]).toEqual([]);

    const deletedBetween = inspect(
      (t) => {
        t.insert(0, "Alpha ", { bold: {} });
        t.insert(6, "middle ", {});
        t.insert(13, "Beta", { bold: {} });
      },
      (t) => t.delete(6, 7),
    );
    expect(deletedBetween.contentChanged).toBe(true);
    expect(deletedBetween.summary.textRemoved).toBe(true);
    expect(deletedBetween.summary.setMarks).toEqual([]);
    expect([...deletedBetween.summary.clearedMarks]).toEqual([]);

    const addedEmbed = inspect(
      (t) => t.insert(0, "hello"),
      (t) => t.insertEmbed(2, new Y.XmlElement(CITATION_NODE)),
    );
    expect(addedEmbed.contentChanged).toBe(true);
    expect(addedEmbed.summary.embedAdded).toBe(true);
  });

  test("trackPersistedTouch emits zero extra updates when reading any text edit", () => {
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const p = new Y.XmlElement("paragraph");
    const txt = new Y.XmlText();
    p.insert(0, [txt]);
    frag.insert(0, [p]);
    txt.insert(0, "Alpha ", { bold: {} });
    txt.insert(6, "middle ", {});
    txt.insert(13, "Beta", { bold: {} });

    trackPersistedTouch(doc, false);

    let updates = 0;
    const origins: unknown[] = [];
    doc.on("update", (_update, origin) => {
      updates++;
      origins.push(origin);
    });

    doc.transact(() => {
      txt.delete(6, 7);
    }, "user-delete");
    expect(updates).toBe(1);
    expect(origins).toEqual(["user-delete"]);
  });

  test.each([
    { label: "bold", attrs: { bold: {} } },
    { label: "italic", attrs: { italic: {} } },
    { label: "link", attrs: { link: { href: "https://example.com" } } },
    { label: "AI-marked text", attrs: { [GENERATED_MARK]: { id: "g1" } } },
    { label: "Word run format", attrs: { bold: {}, [WORD_RUN_MARK]: { k: "r1" } } },
  ])(
    "core round-trip keeps $label whole after removing middle, Undo, and Redo",
    async ({ attrs }) => {
      const core = startCore(await createTempDataFolder());
      try {
        const mind = await core.createMind({ title: "Marks" });
        const client = await connectToMind(core, mind.id);
        const undoManager = new Y.UndoManager(client.blocks, {
          trackedOrigins: new Set(["user"]),
        });

        client.doc.transact(() => {
          const p = new Y.XmlElement("paragraph");
          const txt = new Y.XmlText();
          p.insert(0, [txt]);
          client.blocks.push([p]);
          txt.insert(0, "Alpha ", attrs);
          txt.insert(6, "middle ", {});
          txt.insert(13, "Beta", attrs);
          txt.insert(17, ".", {});
        }, "seed");
        await client.settled();

        const before = client.blocks.toJSON();
        const beforeDelta = ((client.blocks.get(0) as Y.XmlElement).get(0) as Y.XmlText).toDelta();

        // Send after the local transaction finishes, matching async Electron IPC.
        client.goOffline();
        client.doc.transact(() => {
          const txt = (client.blocks.get(0) as Y.XmlElement).get(0) as Y.XmlText;
          txt.delete(6, 7);
        }, "user");
        let coreUpdates = 0;
        const stopCount = core.on("mind.update", (ev) => {
          if (ev.mindId === mind.id) coreUpdates++;
        });
        await client.goOnline();
        stopCount();
        expect(coreUpdates).toBe(1);

        const afterDelete = client.blocks.toJSON();
        expect(afterDelete).toContain("Alpha Beta");

        undoManager.undo();
        await client.settled();
        expect(client.blocks.toJSON()).toBe(before);
        expect(((client.blocks.get(0) as Y.XmlElement).get(0) as Y.XmlText).toDelta()).toEqual(
          beforeDelta,
        );

        undoManager.redo();
        await client.settled();
        expect(client.blocks.toJSON()).toBe(afterDelete);

        undoManager.undo();
        await client.settled();
        expect(client.blocks.toJSON()).toBe(before);
        undoManager.destroy();
      } finally {
        core.close();
      }
    },
  );

  test("core round-trip keeps bold and a Citation beside it whole on Undo and Redo", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const mind = await core.createMind({ title: "Citation" });
      const client = await connectToMind(core, mind.id);
      const undoManager = new Y.UndoManager(client.blocks, {
        trackedOrigins: new Set(["user"]),
      });

      client.doc.transact(() => {
        const p = new Y.XmlElement("paragraph");
        const txt = new Y.XmlText();
        p.insert(0, [txt]);
        client.blocks.push([p]);
        txt.insert(0, "Alpha ", { bold: {} });
        txt.insert(6, "middle ", {});
        txt.insert(13, "Beta", { bold: {} });
        const cite = new Y.XmlElement(CITATION_NODE);
        cite.setAttribute("citationId", "cit-1");
        txt.insertEmbed(17, cite);
      }, "seed");
      await client.settled();

      const before = client.blocks.toJSON();

      client.goOffline();
      client.doc.transact(() => {
        const txt = (client.blocks.get(0) as Y.XmlElement).get(0) as Y.XmlText;
        txt.delete(6, 7);
      }, "user");
      let coreUpdates = 0;
      const stopCount = core.on("mind.update", (ev) => {
        if (ev.mindId === mind.id) coreUpdates++;
      });
      await client.goOnline();
      stopCount();
      expect(coreUpdates).toBe(1);
      const afterDelete = client.blocks.toJSON();

      undoManager.undo();
      await client.settled();
      expect(client.blocks.toJSON()).toBe(before);

      undoManager.redo();
      await client.settled();
      expect(client.blocks.toJSON()).toBe(afterDelete);
      undoManager.destroy();
    } finally {
      core.close();
    }
  });

  test("plain typing in a 500-paragraph Note skips whole-Note check retention and stays fast (#5394)", () => {
    const db = openDatabase(":memory:");
    migrate(db);
    const at = "2026-01-01T00:00:00.000Z";
    const touches: { checkMarks: boolean; figures: boolean }[] = [];
    const content = createMindContent(
      db,
      () => at,
      () => {},
      {
        persisted: (_mindId, touched) => touches.push({ ...touched }),
      },
    );
    try {
      db.run("INSERT INTO minds (id, created_at, updated_at) VALUES (?, ?, ?)", ["big", at, at]);
      content.edit("big", (blocks) => {
        const paragraphs: Y.XmlElement[] = [];
        for (let i = 0; i < 500; i++) {
          const p = new Y.XmlElement("paragraph");
          const txt = new Y.XmlText(`Paragraph ${i} holds 120 units in quarter four.`);
          txt.format(0, 20, {
            [checkKeyOf(`chk-${i}`)]: {
              id: `chk-${i}`,
              state: "supported",
              text: `Paragraph ${i}`,
            },
          });
          p.insert(0, [txt]);
          paragraphs.push(p);
        }
        blocks.push(paragraphs);
      });
      touches.length = 0;

      const t0 = performance.now();
      for (let i = 0; i < 100; i++) {
        content.edit("big", (blocks) => {
          const p = blocks.get(250) as Y.XmlElement;
          const txt = p.get(0) as Y.XmlText;
          txt.insert(10 + i, "a");
        });
      }
      const elapsed = performance.now() - t0;

      expect(touches).toHaveLength(100);
      expect(touches.every((t) => !t.checkMarks && !t.figures)).toBe(true);
      expect(elapsed).toBeLessThan(1500);
    } finally {
      content.closeAll();
      db.close();
    }
  });
});
