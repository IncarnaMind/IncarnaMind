import { join } from "node:path";
import type { CheckItem, CheckItemState, DeckRestored, Document } from "../api";
import type { KeptDeck, KeptDecks } from "../decks/kept";
import { hashBytes } from "../documents/files";
import { InvalidInputError, NotFoundError } from "../errors";
import type { Database } from "../storage";
import { checkStateFromItem, displayAgent } from "./actorHelpers";
import { recordDeckActor } from "./provenance";
import type {
  ItemVersion,
  ItemVersionList,
  PutBackVersionResult,
  VersionActor,
  VersionContent,
} from "./types";

interface DeckActorRow {
  id: string;
  content_hash: string;
  actor_kind: string;
  agent: string | null;
  pairing_id: string | null;
  request: string | null;
  restored_from_id: string | null;
  created_at: string;
  pairing_name: string | null;
  pairing_client: string | null;
}

export interface DeckVersionsDeps {
  db: Database;
  dataDir: string;
  now(): string;
  newId(): string;
  keptDecks: KeptDecks;
  readDeck(documentId: string): Promise<Uint8Array>;
  readFile(path: string): Promise<Uint8Array>;
  restoreKeptDeck(input: {
    documentId: string;
    keptId: string;
    shown: string;
  }): Promise<DeckRestored>;
  checkStates?(items: CheckItem[]): CheckItemState[];
  changed(documentId: string): void;
}

export function createDeckVersions(deps: DeckVersionsDeps) {
  const { db, dataDir, keptDecks } = deps;

  const deckActorsFor = (documentId: string): DeckActorRow[] =>
    db.all<DeckActorRow>(
      `SELECT a.id, a.content_hash, a.actor_kind, a.agent, a.pairing_id, a.request,
              a.restored_from_id, a.created_at, p.name AS pairing_name, p.client AS pairing_client
       FROM deck_version_actors a
       LEFT JOIN agent_pairings p ON p.id = a.pairing_id
       WHERE a.document_id = ? AND a.deleted_at IS NULL
       ORDER BY a.created_at DESC, a.rowid DESC`,
      [documentId],
    );

  const actorFromDeckRow = (
    row: DeckActorRow | undefined,
    fallback: VersionActor,
    numberByKeptId: ReadonlyMap<string, number>,
  ): VersionActor => {
    if (!row) return fallback;
    if (row.actor_kind === "ai") {
      return {
        kind: "ai",
        agent: displayAgent(row.pairing_name, row.pairing_client, row.agent),
        pairingId: row.pairing_id,
        conversationId: null,
        request: row.request,
      };
    }
    if (row.actor_kind === "restore") {
      return {
        kind: "restore",
        fromNumber: row.restored_from_id
          ? (numberByKeptId.get(row.restored_from_id) ?? null)
          : null,
        fromName: null,
      };
    }
    return { kind: "user" };
  };

  const keptByVersionId = (documentId: string, versionId: string): KeptDeck => {
    if (!versionId.startsWith("kept:")) {
      throw new InvalidInputError({ key: "error.versions.unknownVersion" });
    }
    const keptId = versionId.slice("kept:".length);
    const kept = keptDecks.byId(keptId);
    if (!kept || kept.documentId !== documentId) {
      throw new NotFoundError({ key: "error.deck.keptGone" });
    }
    return kept;
  };

  return {
    list(doc: Document): ItemVersionList {
      const kept = keptDecks.of(doc.id);
      const actors = deckActorsFor(doc.id);
      const actorByHash = new Map<string, DeckActorRow>();
      for (const row of actors) {
        if (!actorByHash.has(row.content_hash)) actorByHash.set(row.content_hash, row);
      }
      const numberByKeptId = new Map<string, number>();
      kept.forEach((each, index) => {
        numberByKeptId.set(each.id, index + 1);
      });
      const latestActor = actors[0];
      const latestKeptAt = kept.at(-1)?.keptAt ?? "";
      const currentIsLatestActor =
        latestActor !== undefined &&
        (latestActor.content_hash === doc.contentHash || latestActor.created_at >= latestKeptAt);
      const currentFallback: VersionActor =
        kept.length === 0 ? { kind: "original" } : { kind: "user" };
      const currentActorRow = currentIsLatestActor ? latestActor : actorByHash.get(doc.contentHash);
      const hashes = [doc.contentHash, ...[...kept].reverse().map((state) => state.contentHash)];
      const states = deps.checkStates
        ? deps.checkStates(
            hashes.map((contentHash) => ({
              kind: "file" as const,
              documentId: doc.id,
              contentHash,
            })),
          )
        : [];
      const versions: ItemVersion[] = [
        {
          id: "current",
          number: kept.length + 1,
          name: null,
          actor: actorFromDeckRow(currentActorRow, currentFallback, numberByKeptId),
          createdAt: currentActorRow?.created_at ?? doc.modifiedAt ?? doc.updatedAt,
          current: true,
          canPutBack: false,
          canRename: false,
          canCompare: false,
          autosave: false,
          check: deps.checkStates ? checkStateFromItem(states[0], true) : null,
        },
      ];
      for (let index = kept.length - 1; index >= 0; index--) {
        const state = kept[index];
        if (!state) continue;
        const stateIndex = kept.length - index;
        const fallback: VersionActor = state.first ? { kind: "original" } : { kind: "user" };
        const actorRow = actors.find(
          (row) => row.content_hash === state.contentHash && row.created_at <= state.keptAt,
        );
        versions.push({
          id: `kept:${state.id}`,
          number: index + 1,
          name: null,
          actor: actorFromDeckRow(actorRow, fallback, numberByKeptId),
          createdAt: actorRow?.created_at ?? state.keptAt,
          current: false,
          canPutBack: state.contentHash !== doc.contentHash,
          canRename: false,
          canCompare: false,
          autosave: false,
          check: deps.checkStates ? checkStateFromItem(states[stateIndex], true) : null,
        });
      }
      return {
        target: { kind: "document", id: doc.id },
        storeKind: "deck",
        numbered: true,
        readOnlyHistory: false,
        versions,
      };
    },

    async read(doc: Document, versionId: string): Promise<VersionContent> {
      if (versionId === "current") {
        const bytes = await deps.readDeck(doc.id);
        return {
          kind: "file",
          documentId: doc.id,
          fileKind: "pptx",
          contentHash: doc.contentHash,
          bytes,
        };
      }
      const kept = keptByVersionId(doc.id, versionId);
      const bytes = await deps.readFile(join(dataDir, kept.file));
      return {
        kind: "file",
        documentId: doc.id,
        fileKind: "pptx",
        contentHash: kept.contentHash,
        bytes,
      };
    },

    async putBack(
      doc: Document,
      versionId: string,
      expectedHash?: string,
    ): Promise<PutBackVersionResult> {
      const kept = keptByVersionId(doc.id, versionId);
      const shown = expectedHash ?? hashBytes(await deps.readDeck(doc.id));
      const restored = await deps.restoreKeptDeck({
        documentId: doc.id,
        keptId: kept.id,
        shown,
      });
      try {
        recordDeckActor(db, deps.newId, deps.now, {
          documentId: doc.id,
          contentHash: restored.contentHash,
          actorKind: "restore",
          restoredFromId: kept.id,
        });
      } catch (error) {
        console.error("Failed to record deck version provenance:", error);
      }
      deps.changed(doc.id);
      return {
        target: { kind: "document", id: doc.id },
        beforeVersionId: restored.before ? `kept:${restored.before}` : "current",
        restoredVersionId: `kept:${kept.id}`,
        newNumber: keptDecks.of(doc.id).length + 1,
        letGo: restored.letGo,
        contentHash: restored.contentHash,
      };
    },
  };
}
