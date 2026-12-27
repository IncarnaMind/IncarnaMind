import type { Database } from "../storage";
import type { DeckProposal } from "./proposalTypes";

interface Row {
  proposal: string;
}

export function createDeckProposalStore(db: Database) {
  const live = `FROM deck_proposals p JOIN documents d ON d.id = p.document_id
    WHERE p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.purged_at IS NULL`;
  const read = ({ proposal }: Row): DeckProposal => JSON.parse(proposal) as DeckProposal;
  return {
    list(documentId: string): DeckProposal[] {
      return db
        .all<Row>(`SELECT p.proposal ${live} AND p.document_id = ? ORDER BY p.rowid`, [documentId])
        .map(read);
    },
    get(id: string): DeckProposal | null {
      const row = db.get<Row>(`SELECT p.proposal ${live} AND p.id = ?`, [id]);
      return row ? read(row) : null;
    },
    put(proposal: DeckProposal): void {
      db.run(
        `INSERT INTO deck_proposals (id, document_id, base_version, proposal, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          proposal.id,
          proposal.documentId,
          proposal.baseVersion,
          JSON.stringify(proposal),
          proposal.createdAt,
          proposal.createdAt,
        ],
      );
    },
    remove(id: string, at: string): void {
      db.run(
        "UPDATE deck_proposals SET proposal = NULL, deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
        [at, at, id],
      );
    },
  };
}

export type DeckProposalStore = ReturnType<typeof createDeckProposalStore>;
