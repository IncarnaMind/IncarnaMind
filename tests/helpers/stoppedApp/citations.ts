import * as Y from "yjs";
import { type CitationAttributes, MIND_CONTENT_FIELD } from "../../../src/core";
import { citationState } from "../../../src/shared/citations";
import { readMind } from "../minds";
import type { World } from "./world";

export interface CitationView {
  id: string;
  mindId: string;
  documentId: string | null;
  liveDocumentId: string | null;
  quote: string | null;
  check: string;
  reason: string | null;
}

export async function citationsOf(world: World): Promise<CitationView[]> {
  const { core } = world;
  const [minds, documents, kept] = await Promise.all([
    core.listMinds(),
    core.listDocuments(),
    core.listKeptCitationTexts(),
  ]);
  const out: CitationView[] = [];
  for (const mind of minds) {
    const { state } = await core.openMind(mind.id);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    const parsed = readMind({ blocks: doc.getXmlFragment(MIND_CONTENT_FIELD) });
    parsed.descendants((node) => {
      if (node.type.name !== "citation") return;
      const attrs = node.attrs as Partial<CitationAttributes> & { id?: string };
      const result = citationState(attrs, documents, kept);
      out.push({
        id: attrs.id ?? "",
        mindId: mind.id,
        documentId: attrs.documentId ?? null,
        liveDocumentId: result.documentId,
        quote: attrs.quote ?? null,
        check: result.check,
        reason: result.reason,
      });
    });
    doc.destroy();
  }
  return out;
}
