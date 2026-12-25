/**
 * Every quote kept of a Document, wherever it is: in Notes, their Checkpoints and conversations,
 * checks of files, the assistant's Answers, highlights and an outside agent's Citations. Found by
 * its shape, a Document's id beside its words, so a new kind of record that quotes is found too
 * (#5198). Unlike `addCitedUnits`, whose Citations keep a version's text, this one also gives
 * the quotes of a check's marks.
 */
import * as Y from "yjs";
import { parseLocation } from "../../shared/locations";
import type { RestatedPlace } from "../../shared/restated";
import { isRecord } from "../errors";
import type { Database } from "../storage";
import { docFromUpdates } from "../storage/yjsUpdates";

type Visit = (documentId: string, place: RestatedPlace) => void;

const unitNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;

function quotesIn(value: unknown, visit: Visit): void {
  if (typeof value === "string") {
    if (!value.includes('"documentId"')) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      return; // Words that only look like a record: they quote nothing.
    }
    if (typeof parsed !== "string") quotesIn(parsed, visit);
    return;
  }
  if (Array.isArray(value)) {
    for (const each of value) quotesIn(each, visit);
    return;
  }
  if (!isRecord(value)) return;
  const { documentId, quote } = value;
  if (typeof documentId === "string" && typeof quote === "string" && quote !== "") {
    const pageFrom = unitNumber(value.pageFrom);
    visit(documentId, {
      quote,
      pageFrom,
      pageTo: pageFrom === null ? null : (unitNumber(value.pageTo) ?? pageFrom),
      location: parseLocation(value.location),
    });
  }
  for (const each of Object.values(value)) quotesIn(each, visit);
}

function quotesInDoc(doc: Y.Doc, visit: Visit): void {
  for (const structs of doc.store.clients.values()) {
    for (const struct of structs) {
      if (!(struct instanceof Y.Item) || struct.deleted) continue;
      const { content } = struct;
      if (content instanceof Y.ContentType) {
        const attributes: Record<string, unknown> = {};
        for (const [key, item] of content.type._map) {
          if (!item.deleted && !(item.content instanceof Y.ContentType))
            attributes[key] = item.content.getContent().at(-1);
        }
        quotesIn(attributes, visit);
      } else if (content instanceof Y.ContentFormat) quotesIn(content.value, visit);
      else if (content instanceof Y.ContentEmbed) quotesIn(content.embed, visit);
      else if (content instanceof Y.ContentAny || content instanceof Y.ContentJSON)
        quotesIn(content.getContent(), visit);
    }
  }
}

const DOCS = {
  // A Note waiting in Recently deleted comes back with its Citations.
  mind: "SELECT data FROM mind_updates WHERE mind_id = ? ORDER BY rowid",
  check: `SELECT doc AS data FROM file_checks WHERE id = ?1 AND length(doc) > 0
          UNION ALL SELECT data FROM file_check_updates WHERE check_id = ?1 AND deleted_at IS NULL`,
  checkpoint: "SELECT data FROM mind_checkpoints WHERE id = ?",
  reply: "SELECT check_doc AS data FROM own_ai_turns WHERE id = ?",
};

const HOLDING = `
  SELECT DISTINCT 'mind' AS kind, mind_id AS id FROM mind_updates
    WHERE instr(data, CAST(?1 AS BLOB)) > 0
  UNION SELECT 'check', check_id FROM file_check_updates
    WHERE deleted_at IS NULL AND instr(data, CAST(?1 AS BLOB)) > 0
  UNION SELECT 'check', id FROM file_checks
    WHERE deleted_at IS NULL AND instr(doc, CAST(?1 AS BLOB)) > 0
  UNION SELECT 'checkpoint', id FROM mind_checkpoints
    WHERE deleted_at IS NULL AND instr(data, CAST(?1 AS BLOB)) > 0
  UNION SELECT 'reply', id FROM own_ai_turns
    WHERE deleted_at IS NULL AND instr(check_doc, CAST(?1 AS BLOB)) > 0`;

const RECORDS = `
  SELECT reply_citations AS json FROM own_ai_turns
    WHERE deleted_at IS NULL AND instr(reply_citations, ?1) > 0
  UNION ALL SELECT json_array(json(citations), json(figures), json(analyses))
    FROM conversation_messages
    WHERE deleted_at IS NULL AND instr(citations || figures || analyses, ?1) > 0`;

const ROWS = `
  SELECT quote, page_from, page_to, location FROM agent_citations
    WHERE document_id = ?1 AND deleted_at IS NULL
  UNION ALL SELECT quote, page_from, page_to, location FROM document_annotations
    WHERE document_id = ?1 AND deleted_at IS NULL AND quote <> ''`;

export function citedQuotes(db: Database, documentId: string): RestatedPlace[] {
  const found: RestatedPlace[] = [];
  const visit: Visit = (of, place) => {
    if (of === documentId) found.push(place);
  };
  for (const { kind, id } of db.all<{ kind: keyof typeof DOCS; id: string }>(HOLDING, [
    documentId,
  ])) {
    const doc = docFromUpdates(db.all<{ data: Uint8Array }>(DOCS[kind], [id]));
    try {
      quotesInDoc(doc, visit);
    } finally {
      doc.destroy();
    }
  }
  for (const { json } of db.all<{ json: string }>(RECORDS, [documentId]))
    quotesIn(JSON.parse(json), visit);
  for (const row of db.all<{
    quote: string;
    page_from: number | null;
    page_to: number | null;
    location: string | null;
  }>(ROWS, [documentId])) {
    found.push({
      quote: row.quote,
      pageFrom: row.page_from,
      pageTo: row.page_to,
      location: row.location === null ? null : parseLocation(JSON.parse(row.location)),
    });
  }
  return found;
}
