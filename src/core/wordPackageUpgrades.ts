import { readFile } from "node:fs/promises";
import { wordFileOf, wordImportProgressOf } from "../shared/wordFiles";
import { setWordLook, wordLookOf } from "../shared/wordLook";
import { setWordTableChangesVersion } from "../shared/wordTableVersion";
import type { Logger } from "./adapters";
import type { WordDocument } from "./documents/formats/docxImport";
import { WORD_LOOK_VERSION } from "./documents/formats/docxLook";
import { MindReadOnlyError } from "./errors";
import type { MindContent } from "./mindContent";
import { onceFree } from "./refusedWrites";
import type { Database } from "./storage";
import { inTurn } from "./turns";
import { wordErrorFields } from "./wordErrors";
import { applyLook, clearLook, type LookPlan, planLook } from "./wordLookBackfill";
import type { createWordPackageOpenings } from "./wordPackageOpenings";
import { convertWordParts, needsPartsConverted } from "./wordParts";
import {
  hasImportedTables,
  needsTableChangesUpgraded,
  upgradeWordTableChanges,
} from "./wordTableChangesUpgrade";

type ImportedPackage = { id: string; mind_id: string; sha256: string };

/** What a newer version of the app takes from the kept package of a Note imported before it. */
export function createWordPackageUpgrades({
  db,
  content,
  log,
  now,
  openings,
  packagePath,
  readFor,
  isClosed,
}: {
  db: Database;
  content: MindContent;
  log: Logger;
  now(): string;
  openings: ReturnType<typeof createWordPackageOpenings>;
  packagePath(sha256: string): string;
  readFor(mindId: string, bytes: Uint8Array): Promise<WordDocument>;
  isClosed(): boolean;
}) {
  /** One reading of a Note's package at a time: two at once would count as two stops (#5198). */
  const readings = new Map<string, Promise<void>>();

  const recorded = (rowId: string) =>
    db.run("UPDATE word_packages SET look_version = ?, updated_at = ? WHERE id = ?", [
      WORD_LOOK_VERSION,
      now(),
      rowId,
    ]);

  const addLook = async ({ id: rowId, mind_id: mindId, sha256 }: ImportedPackage) => {
    try {
      let bytes: Uint8Array;
      try {
        if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("No package.");
        bytes = await readFile(packagePath(sha256));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        log.info("word.look.packageMissing", { mindId });
        return;
      }
      if (!db.background(() => openings.opened(mindId))) return;
      const { structure } = await readFor(mindId, bytes);
      if (isClosed()) return;
      openings.countFromStart(mindId);
      const wasLoaded = content.isLoaded(mindId);
      let plan: LookPlan | null;
      try {
        // Planned inside the edit so it applies to the content it was planned on.
        plan = db.background(() =>
          content.upgrade(mindId, (blocks) => {
            const doc = blocks.doc;
            if (!doc) return null;
            const look = wordLookOf(doc);
            if (look && look.version >= WORD_LOOK_VERSION) return null;
            // The look is planned on what an import reads now, its notes and breaks the Note's own.
            convertWordParts(doc, blocks, structure);
            upgradeWordTableChanges(doc, blocks, structure);
            if (look) clearLook(doc, blocks, structure.look);
            const planned = planLook(doc, blocks, structure, look?.version ?? null);
            applyLook(doc, planned);
            setWordLook(doc, structure.look);
            return planned;
          }),
        );
      } finally {
        if (!wasLoaded) content.close(mindId);
      }
      db.background(() => recorded(rowId));
      if (plan) {
        log.info("word.look.added", {
          mindId,
          given: plan.given,
          editedSinceImport: plan.editedSinceImport,
        });
      }
    } catch (error) {
      if (error instanceof MindReadOnlyError) return;
      if (isClosed()) return;
      openings.countFromStart(mindId);
      log.error("word.look.failed", { mindId, ...wordErrorFields(error) });
    }
  };

  const partsPending = (mindId: string): boolean =>
    content.read(mindId, (blocks) => {
      const doc = blocks.doc;
      return (
        doc !== null &&
        wordFileOf(doc) !== null &&
        wordImportProgressOf(doc) === null &&
        (needsPartsConverted(doc) || needsTableChangesUpgraded(doc))
      );
    });

  const convertNow = async (mindId: string): Promise<void> => {
    if (isClosed() || !partsPending(mindId)) return;
    try {
      const onlyEmptyTables = content.read(mindId, (blocks) => {
        const doc = blocks.doc;
        return (
          doc !== null &&
          !needsPartsConverted(doc) &&
          needsTableChangesUpgraded(doc) &&
          !hasImportedTables(blocks)
        );
      });
      if (onlyEmptyTables) {
        db.background(() =>
          content.upgrade(mindId, (blocks) => {
            if (blocks.doc && needsTableChangesUpgraded(blocks.doc)) {
              setWordTableChangesVersion(blocks.doc);
            }
          }),
        );
        return;
      }
      const row = db.get<{ sha256: string }>(
        "SELECT sha256 FROM word_packages WHERE mind_id = ? AND completed_at IS NOT NULL AND deleted_at IS NULL",
        [mindId],
      );
      if (!row || !/^[0-9a-f]{64}$/.test(row.sha256)) return;
      let bytes: Uint8Array;
      try {
        bytes = await readFile(packagePath(row.sha256));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        log.info("word.parts.packageMissing", { mindId });
        return;
      }
      if (!db.background(() => openings.opened(mindId))) return;
      const { structure } = await readFor(mindId, bytes);
      if (isClosed()) return;
      openings.countFromStart(mindId);
      const converted = db.background(() =>
        content.upgrade(mindId, (blocks) => {
          if (!blocks.doc) return null;
          const parts = convertWordParts(blocks.doc, blocks, structure);
          upgradeWordTableChanges(blocks.doc, blocks, structure);
          return parts;
        }),
      );
      if (converted) log.info("word.parts.converted", { mindId, ...converted });
    } catch (error) {
      if (error instanceof MindReadOnlyError) return;
      if (isClosed()) return;
      openings.countFromStart(mindId);
      log.error("word.parts.failed", { mindId, ...wordErrorFields(error) });
    }
  };

  return {
    /** Not an Undo step: it is the core's change, and the editor undoes only its own. */
    async addLooks(): Promise<void> {
      const imported = db.all<ImportedPackage>(
        `SELECT p.id, p.mind_id, p.sha256 FROM word_packages p JOIN minds m ON m.id = p.mind_id
         WHERE p.completed_at IS NOT NULL AND p.deleted_at IS NULL AND m.deleted_at IS NULL
           AND (p.look_version IS NULL OR p.look_version < ?)
         ORDER BY p.created_at, p.rowid`,
        [WORD_LOOK_VERSION],
      );
      for (const each of imported) {
        if (isClosed()) return;
        // Yields between Minds so start-up work isn't held up.
        await new Promise<void>((resolve) => setImmediate(resolve));
        await onceFree(db, isClosed);
        if (isClosed()) return;
        await inTurn(readings, each.mind_id, () => addLook(each));
      }
      if (isClosed()) return;
      log.info("word.look.done", { minds: imported.length });
    },

    /**
     * Converts a Note imported before its footnotes, endnotes and page breaks
     * were its own (#746), as it is opened: not an Undo step, as for the look.
     * Nothing for one imported since, one still importing, or one whose
     * package is missing, which keeps them read-only.
     */
    async convertParts(mindId: string): Promise<void> {
      if (partsPending(mindId)) await inTurn(readings, mindId, () => convertNow(mindId));
    },
  };
}
