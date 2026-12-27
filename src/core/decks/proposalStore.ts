import type { Database } from "../storage";
import type { DeckProposal } from "./proposalTypes";

interface Row {
  proposal: string;
}

type StoredProposal = DeckProposal & { _confirming?: boolean };

export function createDeckProposalStore(db: Database) {
  const live = `FROM deck_proposals p JOIN documents d ON d.id = p.document_id
    WHERE p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.purged_at IS NULL`;
  const read = ({ proposal }: Row): DeckProposal => {
    const stored = JSON.parse(proposal) as StoredProposal;
    delete stored._confirming;
    return stored;
  };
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
    confirming(id: string): boolean {
      return (
        db.get<{ confirming: number | null }>(
          `SELECT json_extract(p.proposal, '$._confirming') AS confirming ${live} AND p.id = ?`,
          [id],
        )?.confirming === 1
      );
    },
    setConfirming(id: string, confirming: boolean, at: string): void {
      const change = confirming
        ? "json_set(proposal, '$._confirming', json('true'))"
        : "json_remove(proposal, '$._confirming')";
      db.run(`UPDATE deck_proposals SET proposal = ${change}, updated_at = ? WHERE id = ?`, [
        at,
        id,
      ]);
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
