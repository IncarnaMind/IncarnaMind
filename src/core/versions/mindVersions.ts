import type { AgentFiles } from "../agentFiles/index";
import {
  type Checkpoint,
  type CheckpointList,
  type CheckpointReason,
  MIND_CONTENT_FIELD,
  type MindComparison,
  type RenamedCheckpoint,
  type RestoredCheckpoint,
} from "../api";
import { compareVersions } from "../checkpoints/compare";
import { InvalidInputError, NotFoundError } from "../errors";
import type { MindContent } from "../mindContent";
import { docOf } from "../proposals/merge";
import type { Database } from "../storage";
import { assignFoldedNumbers } from "./folding";
import {
  actorFromCheckpoint,
  actorFromNoteOutput,
  type LegacyNoteOutputRow,
  materializeAiSnapshot,
  queryCheckpointMeta,
  queryLegacyNoteOutputs,
  readCheckpointBytes,
  readOutputMeta,
  readOutputSnapshotBytes,
  writtenFingerprint,
} from "./mindQueries";
import { stampCheckpoint } from "./provenance";
import type {
  ItemVersion,
  ItemVersionList,
  PutBackVersionResult,
  RenamedItemVersion,
  VersionCheckState,
  VersionContent,
} from "./types";

export interface MindVersionsDeps {
  db: Database;
  now(): string;
  newId(): string;
  requireMind(mindId: unknown): string;
  mindUpdatedAt(mindId: string): string;
  content: Pick<MindContent, "storedState" | "peek">;
  checkpoints: {
    list(mindId: string): CheckpointList;
    save(mindId: string, reason: CheckpointReason): Checkpoint;
    rename(mindId: string, checkpointId: string, name: string | null): RenamedCheckpoint;
    compare(input: { mindId: string; from: string; to: string | null }): MindComparison;
    restore(mindId: string, checkpointId: string): RestoredCheckpoint;
  };
  handedFiles: AgentFiles;
  handed: {
    listForMind(
      mindId: string,
      file: NonNullable<ReturnType<AgentFiles["ofMind"]>>["file"],
      currentVersion: number,
    ): ItemVersionList;
  };
  checkStateForMind?(mindId: string): VersionCheckState | null;
  changed(mindId: string): void;
}

export function createMindVersions(deps: MindVersionsDeps) {
  const { db, content, checkpoints, handedFiles } = deps;

  const listMind = (mindId: string): ItemVersionList => {
    deps.requireMind(mindId);
    const handed = handedFiles.ofMind(mindId);
    if (handed) return deps.handed.listForMind(mindId, handed.file, handed.version.number);

    const cpList = checkpoints.list(mindId);
    const metaRows = queryCheckpointMeta(db, mindId);
    const outputs = queryLegacyNoteOutputs(db, mindId);
    const linkedTurns = new Set(metaRows.map((r) => r.turn_id).filter(Boolean));
    const unlinked = outputs.filter((o) => !o.turn_id || !linkedTurns.has(o.turn_id));

    const matchedByCp = new Map<string, LegacyNoteOutputRow>();
    let currentOutput: LegacyNoteOutputRow | undefined;
    const standaloneOutputs: LegacyNoteOutputRow[] = [];

    if (unlinked.length > 0) {
      const liveFp =
        cpList.current === null ? writtenFingerprint(content.storedState(mindId)) : null;
      const cpFingerprints = new Map<string, string>();
      for (const row of metaRows) {
        if (row.actor_kind !== null && row.actor_kind !== "ai") continue;
        const data = db.get<{ data: Uint8Array }>(
          "SELECT data FROM mind_checkpoints WHERE id = ? AND deleted_at IS NULL",
          [row.id],
        )?.data;
        if (data && data.byteLength > 0) cpFingerprints.set(row.id, writtenFingerprint(data));
      }
      for (const out of unlinked) {
        if (!out.snapshot || out.snapshot.byteLength === 0) continue;
        const fp = writtenFingerprint(out.snapshot);
        if (liveFp !== null && !currentOutput && fp === liveFp) {
          currentOutput = out;
          continue;
        }
        const match = metaRows.find(
          (r) => !matchedByCp.has(r.id) && cpFingerprints.get(r.id) === fp,
        );
        if (match) {
          matchedByCp.set(match.id, out);
          continue;
        }
        standaloneOutputs.push(out);
      }
    }

    const currentCheck = deps.checkStateForMind ? deps.checkStateForMind(mindId) : null;
    const raw: ItemVersion[] = [];

    if (cpList.current === null) {
      raw.push({
        id: "current",
        number: null,
        name: null,
        actor: currentOutput ? actorFromNoteOutput(currentOutput) : { kind: "user" },
        createdAt: currentOutput?.updated_at ?? deps.mindUpdatedAt(mindId),
        current: true,
        canPutBack: false,
        canRename: true,
        canCompare: false,
        autosave: false,
        check: currentCheck,
      });
    }

    const cpItems: ItemVersion[] = metaRows.map((row) => {
      const current = cpList.current === row.id;
      const actor = actorFromCheckpoint(row, matchedByCp.get(row.id));
      const autosave = row.reason === "idle" && row.name === null && actor.kind === "user";
      return {
        id: row.id,
        number: null,
        name: row.name,
        actor,
        createdAt: row.created_at,
        current,
        canPutBack: !current,
        canRename: true,
        canCompare: !current,
        autosave,
        check: current ? currentCheck : null,
      };
    });

    const outItems: ItemVersion[] = standaloneOutputs.map((out) => ({
      id: `ai:${out.id}`,
      number: null,
      name: null,
      actor: actorFromNoteOutput(out),
      createdAt: out.updated_at,
      current: false,
      canPutBack: true,
      canRename: false,
      canCompare: true,
      autosave: false,
      check: null,
    }));

    raw.push(...[...cpItems, ...outItems].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));

    return {
      target: { kind: "mind", id: mindId },
      storeKind: "mind",
      numbered: true,
      readOnlyHistory: false,
      versions: assignFoldedNumbers(raw),
    };
  };

  return {
    list: listMind,

    read(mindId: string, versionId: string): VersionContent {
      deps.requireMind(mindId);
      const handed = handedFiles.ofMind(mindId);
      if (handed) {
        const match = /^v(\d+)$/.exec(versionId);
        const ver = match
          ? handedFiles.versions(handed.file.id).find((v) => v.number === Number(match[1]))
          : undefined;
        if (!ver?.mindId) throw new NotFoundError({ key: "error.history.gone" });
        return { kind: "mind", mindId: ver.mindId, snapshot: content.storedState(ver.mindId) };
      }
      if (versionId === "current") {
        return { kind: "mind", mindId, snapshot: content.storedState(mindId) };
      }
      if (versionId.startsWith("ai:")) {
        return {
          kind: "mind",
          mindId,
          snapshot: readOutputSnapshotBytes(db, mindId, versionId.slice("ai:".length)),
        };
      }
      return { kind: "mind", mindId, snapshot: readCheckpointBytes(db, mindId, versionId) };
    },

    compare(mindId: string, versionId: string): MindComparison {
      deps.requireMind(mindId);
      const handed = handedFiles.ofMind(mindId);
      if (handed) {
        const match = /^v(\d+)$/.exec(versionId);
        const ver = match
          ? handedFiles.versions(handed.file.id).find((v) => v.number === Number(match[1]))
          : undefined;
        if (!ver?.mindId) throw new NotFoundError({ key: "error.history.gone" });
        const earlier = docOf(content.storedState(ver.mindId));
        try {
          return content.peek(mindId, (blocks) =>
            compareVersions(earlier.getXmlFragment(MIND_CONTENT_FIELD), blocks),
          );
        } finally {
          earlier.destroy();
        }
      }
      if (versionId.startsWith("ai:")) {
        const earlier = docOf(readOutputSnapshotBytes(db, mindId, versionId.slice("ai:".length)));
        try {
          return content.peek(mindId, (blocks) =>
            compareVersions(earlier.getXmlFragment(MIND_CONTENT_FIELD), blocks),
          );
        } finally {
          earlier.destroy();
        }
      }
      return checkpoints.compare({ mindId, from: versionId, to: null });
    },

    async putBack(mindId: string, versionId: string): Promise<PutBackVersionResult> {
      deps.requireMind(mindId);
      const handed = handedFiles.ofMind(mindId);
      const listed = listMind(mindId);
      const targetEntry = listed.versions.find((v) => v.id === versionId);
      let checkpointId = versionId;
      if (handed && /^v(\d+)$/.test(versionId)) {
        const ver = handedFiles
          .versions(handed.file.id)
          .find((v) => v.number === Number(versionId.slice(1)));
        if (!ver?.mindId) throw new NotFoundError({ key: "error.history.gone" });
        checkpointId = deps.newId();
        materializeAiSnapshot(db, {
          id: checkpointId,
          mindId,
          bytes: content.storedState(ver.mindId),
          at: ver.createdAt,
          agent: ver.agent || handed.file.agent,
          pairingId: handed.file.pairingId,
          conversationId: null,
          turnId: null,
          request: null,
        });
      } else if (versionId.startsWith("ai:")) {
        const { snapshot: bytes, turnId } = readOutputMeta(db, mindId, versionId.slice(3));
        const actor = targetEntry?.actor.kind === "ai" ? targetEntry.actor : null;
        checkpointId = deps.newId();
        materializeAiSnapshot(db, {
          id: checkpointId,
          mindId,
          bytes,
          at: targetEntry?.createdAt ?? deps.now(),
          agent: actor?.agent ?? null,
          pairingId: actor?.pairingId ?? null,
          conversationId: actor?.conversationId ?? null,
          turnId,
          request: actor?.request ?? null,
        });
      }
      const { before, checkedLeftOut } = checkpoints.restore(mindId, checkpointId);
      const beforeRow = db.get<{ reason: string; actor_kind: string | null }>(
        "SELECT reason, actor_kind FROM mind_checkpoints WHERE id = ?",
        [before.id],
      );
      if (beforeRow && beforeRow.reason === "restore" && beforeRow.actor_kind === null) {
        stampCheckpoint(db, before.id, { actorKind: "user" }, deps.now());
      }
      const after = checkpoints.save(mindId, "restore");
      const fromRef =
        targetEntry?.number !== null && targetEntry?.number !== undefined
          ? String(targetEntry.number)
          : (targetEntry?.name ?? null);
      if (after.id !== before.id && after.id !== checkpointId) {
        stampCheckpoint(db, after.id, { actorKind: "restore", restoredFrom: fromRef }, deps.now());
      }
      deps.changed(mindId);
      return {
        target: { kind: "mind", id: mindId },
        beforeVersionId: before.id,
        restoredVersionId: checkpointId,
        newNumber: listMind(mindId).versions[0]?.number ?? null,
        checkedLeftOut,
      };
    },

    rename(mindId: string, versionId: string, name: string | null): RenamedItemVersion {
      deps.requireMind(mindId);
      if (handedFiles.ofMind(mindId)) {
        throw new InvalidInputError({ key: "error.versions.cannotRename" });
      }
      if (versionId.startsWith("ai:")) {
        throw new InvalidInputError({ key: "error.versions.cannotRename" });
      }
      const targetId = versionId === "current" ? checkpoints.save(mindId, "idle").id : versionId;
      const renamed = checkpoints.rename(mindId, targetId, name);
      deps.changed(mindId);
      return {
        versionId: renamed.checkpoint.id,
        name: renamed.checkpoint.name,
        was: renamed.was,
      };
    },
  };
}
