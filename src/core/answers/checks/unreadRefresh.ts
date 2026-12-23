/** What a check made before #5099 left unread, looked for when it is run again. */
import { verificationOf, writeVerification } from "../../../shared/verification";
import { type Document, MIND_SETTINGS_FIELD } from "../../api";
import type { MindContent } from "../../mindContent";
import type { FileShapes } from "./fileShapes";
import { leftUnreadOf } from "./leftUnread";
import { readUnitsInParts, type VerifyUnitsOptions } from "./verifyUnits";

export interface UnreadRefreshOptions
  extends VerifyUnitsOptions,
    Pick<FileShapes, "readDrawnPages" | "readSheetsLeftOut"> {
  content: Pick<MindContent, "read" | "edit">;
  document(documentId: string): Document;
}

/** Decks are read again whole since then, and nothing new is looked for in the other kinds. */
const LOOKED_FOR: ReadonlySet<Document["kind"]> = new Set(["pdf", "xlsx", "csv"]);

export const createUnreadRefresh =
  (options: UnreadRefreshOptions) =>
  async (targetId: string, contentHash: string): Promise<void> => {
    const { content } = options;
    const verification = content.read(
      targetId,
      (blocks) => blocks.doc && verificationOf(blocks.doc),
    );
    if (
      !verification ||
      (verification.unread?.places && !verification.unread.lookAgain) ||
      verification.workbook?.sheet
    )
      return;
    const document = options.document(verification.documentId);
    if (!LOOKED_FOR.has(document.kind) || document.contentHash !== contentHash) return;
    const read = await readUnitsInParts(options, document.id, contentHash);
    if (!read) return;
    const unread = await leftUnreadOf(options, document, { units: read.units });
    content.edit(targetId, ({ doc }) => {
      const now = doc && verificationOf(doc);
      if (now) writeVerification(doc.getMap(MIND_SETTINGS_FIELD), { ...now, unread });
    });
  };
