import type { CheckItem, CheckItemState } from "../api";
import type { Canvases } from "../canvases";
import { InvalidInputError, NotFoundError } from "../errors";
import type { Database } from "../storage";
import { checkStateFromItem, cleanRequest, displayAgent } from "./actorHelpers";
import type {
  ItemVersion,
  ItemVersionList,
  PutBackVersionResult,
  VersionActor,
  VersionContent,
} from "./types";

interface CanvasProvRow {
  version_number: number | bigint | null;
  pairing_id: string;
  agent: string;
  pairing_name: string | null;
  pairing_client: string | null;
  conv_id: string | null;
  conv_title: string | null;
  turn_request: string | null;
  conv_first_request: string | null;
}

const parseCanvasVersionId = (versionId: string): number => {
  const match = /^v(\d+)$/.exec(versionId);
  if (!match) throw new InvalidInputError(`Unknown Canvas version id "${versionId}".`);
  const parsed = Number(match[1]);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new InvalidInputError(`Unknown Canvas version id "${versionId}".`);
  }
  return parsed;
};

export interface CanvasVersionsDeps {
  db: Database;
  canvases: Canvases;
  checkStates?(items: CheckItem[]): CheckItemState[];
  changed(canvasId: string): void;
}

export function createCanvasVersions(deps: CanvasVersionsDeps) {
  const { db, canvases } = deps;

  const provenanceFor = (canvasId: string) => {
    const rows = db.all<CanvasProvRow>(
      `SELECT o.version_number, o.pairing_id, o.agent,
              p.name AS pairing_name, p.client AS pairing_client,
              c.id AS conv_id, c.title AS conv_title,
              t.request AS turn_request,
              (SELECT t0.request FROM own_ai_turns t0
               WHERE t0.conversation_id = c.id AND t0.deleted_at IS NULL
               ORDER BY t0.created_at ASC, t0.rowid ASC LIMIT 1) AS conv_first_request
       FROM ai_outputs o
       LEFT JOIN agent_pairings p ON p.id = o.pairing_id
       LEFT JOIN own_ai_conversations c ON c.id = o.conversation_id AND c.deleted_at IS NULL
       LEFT JOIN own_ai_turns t ON t.id = o.turn_id AND t.deleted_at IS NULL
       WHERE o.kind = 'canvas' AND o.target_id = ? AND o.deleted_at IS NULL
       ORDER BY o.updated_at DESC, o.rowid DESC`,
      [canvasId],
    );
    const byNumber = new Map<number, CanvasProvRow>();
    let fallback: CanvasProvRow | null = null;
    for (const row of rows) {
      if (row.version_number !== null) {
        const num = Number(row.version_number);
        if (!byNumber.has(num)) byNumber.set(num, row);
      } else if (fallback === null) {
        fallback = row;
      }
    }
    return { byNumber, fallback };
  };

  return {
    list(canvasId: string): ItemVersionList {
      const canvas = canvases.require(canvasId);
      const raw = canvases.versions(canvasId);
      const { byNumber, fallback } = provenanceFor(canvasId);
      const latestNumber = raw[0]?.number ?? canvas.version;
      const states = deps.checkStates
        ? deps.checkStates(raw.map((row) => ({ kind: "canvas", canvasId, version: row.number })))
        : [];
      const versions: ItemVersion[] = raw.map((row, index): ItemVersion => {
        const current = row.number === latestNumber;
        const prov = byNumber.get(row.number) ?? (current ? fallback : null);
        let actor: VersionActor;
        if (row.restoredFrom !== null) {
          actor = { kind: "restore", fromNumber: row.restoredFrom, fromName: null };
        } else {
          actor = {
            kind: "ai",
            agent: displayAgent(
              prov?.pairing_name ?? null,
              prov?.pairing_client ?? null,
              prov?.agent || row.agent || canvas.agent,
            ),
            pairingId: prov?.pairing_id ?? null,
            conversationId: prov?.conv_id ?? null,
            request: prov
              ? cleanRequest(prov.turn_request, prov.conv_title, prov.conv_first_request)
              : null,
          };
        }
        return {
          id: `v${row.number}`,
          number: row.number,
          name: null,
          actor,
          createdAt: row.createdAt,
          current,
          canPutBack: !current,
          canRename: false,
          canCompare: false,
          autosave: false,
          check: deps.checkStates ? checkStateFromItem(states[index], true) : null,
        };
      });
      return {
        target: { kind: "canvas", id: canvasId },
        storeKind: "canvas",
        numbered: true,
        readOnlyHistory: false,
        versions,
      };
    },

    read(canvasId: string, versionId: string): VersionContent {
      const number = parseCanvasVersionId(versionId);
      const list = canvases.versions(canvasId);
      if (!list.some((each) => each.number === number)) {
        throw new NotFoundError({ key: "error.canvas.versionNotFound" });
      }
      return { kind: "canvas", canvasId, version: number };
    },

    putBack(canvasId: string, versionId: string): PutBackVersionResult {
      const targetNumber = parseCanvasVersionId(versionId);
      const before = canvases.require(canvasId).version;
      const restored = canvases.restoreVersion(canvasId, targetNumber);
      deps.changed(canvasId);
      return {
        target: { kind: "canvas", id: canvasId },
        beforeVersionId: `v${before}`,
        restoredVersionId: `v${targetNumber}`,
        newNumber: restored.version,
      };
    },
  };
}
