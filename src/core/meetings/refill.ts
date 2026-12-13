import * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import { targetHash } from "../../shared/proposals";
import { createElement, nodeOf } from "../answers/blocks";
import {
  BLOCK_ID_ATTRIBUTE,
  type Meeting,
  type MeetingFill,
  type MeetingFillProblem,
} from "../api";
import { InvalidInputError } from "../errors";
import type { OwnAiTemplateEntry } from "./ownAiTemplate";

export interface FillVersion extends MeetingFill {
  blocks: string[];
  fingerprints?: Record<string, string>;
}

interface ReplacedBlock {
  node: NodeJSON;
  position: number[];
  afterId?: string;
}

export interface Refill {
  previous: FillVersion;
  previousTemplateId: string | null;
  templateId: string | null;
  removed: ReplacedBlock[];
  undone?: true;
}

/**
 * The fill whose notes the Note holds now, and the template they were written with: a refill's
 * earlier one until the refill is written, and again once it is undone.
 */
export function shownFill(
  stored: FillVersion & {
    refill?: Refill;
    unwritten?: true;
    ownAiTemplates?: OwnAiTemplateEntry[];
  },
  templateId: string | null,
): { fill: FillVersion; templateId: string | null } {
  const { refill, unwritten: _unwritten, ownAiTemplates: _ownAi, ...latest } = stored;
  return refill && (refill.undone || (latest.state !== "filled" && latest.state !== "own-ai"))
    ? { fill: refill.previous, templateId: refill.previousTemplateId }
    : { fill: latest, templateId };
}

/** Builds the stored fill record for a template refill when no built-in model runs (#4270). */
export function nonModelRefillRecord(
  previous: FillVersion,
  previousTemplateId: string | null,
  templateId: string | null,
  target: { agentId: string } | { problem: MeetingFillProblem },
  ownAiTemplates?: OwnAiTemplateEntry[],
): FillVersion & { refill?: Refill; ownAiTemplates?: OwnAiTemplateEntry[] } {
  const refill: Refill = { previous, previousTemplateId, templateId, removed: [] };
  const keptHistory = ownAiTemplates && ownAiTemplates.length > 0 ? { ownAiTemplates } : {};
  if ("agentId" in target) {
    return {
      state: "own-ai",
      agentId: target.agentId,
      mode: null,
      local: false,
      problem: null,
      blocks: [],
      ...(previous.blocks.length > 0 && { refill }),
      ...keptHistory,
    };
  }
  return {
    state: "off",
    mode: null,
    local: false,
    problem: target.problem,
    blocks: [],
    ...(previous.blocks.length > 0 && { refill }),
    ...keptHistory,
  };
}

/** Resolves and stores a meeting template refill for either the User's own AI or a built-in model (#4270). */
export async function startMeetingRefill(options: {
  meetingId: string;
  templateId: string | null;
  currentMeeting(): Meeting;
  storedFill():
    | (FillVersion & {
        refill?: Refill;
        unwritten?: true;
        ownAiTemplates?: OwnAiTemplateEntry[];
      })
    | null;
  isRunning(): boolean;
  notesAgentId(): string | null;
  route(
    mindId: string,
  ): Promise<{ problem: MeetingFillProblem; agentId?: string } | { model: unknown }>;
  noModelMessage(): string;
  setFill(
    fill: FillVersion & { refill?: Refill; ownAiTemplates?: OwnAiTemplateEntry[] },
    templateId?: string | null,
  ): Meeting;
  startModelFill(): void;
}): Promise<Meeting> {
  const checkBusy = () => {
    const current = options.currentMeeting();
    const stored = options.storedFill();
    if (
      current.status !== "stopped" ||
      stored?.state === "waiting" ||
      stored?.state === "filling" ||
      options.isRunning()
    ) {
      throw new InvalidInputError({ key: "error.meeting.templateBusy" });
    }
    return { current, stored };
  };
  const { current: initial, stored: original } = checkBusy();
  const { fill: previous, templateId: previousTemplateId } = shownFill(
    original ?? { state: "off", mode: null, local: false, problem: null, blocks: [] },
    initial.writeupTemplateId ?? null,
  );
  const configuredAgentId = options.notesAgentId();
  if (configuredAgentId) {
    return options.setFill(
      nonModelRefillRecord(
        previous,
        previousTemplateId,
        options.templateId,
        { agentId: configuredAgentId },
        original?.ownAiTemplates,
      ),
    );
  }
  const route: { problem: MeetingFillProblem; agentId?: string } | { model: unknown } =
    await options.route(initial.mindId).catch(() => ({
      problem: { kind: "no-model" as const, message: options.noModelMessage() },
    }));
  checkBusy();
  if ("problem" in route) {
    const target = route.agentId ? { agentId: route.agentId } : { problem: route.problem };
    const hasNotes =
      previous.blocks.length > 0 ||
      (original?.ownAiTemplates?.some(
        (each) => each.state === "applied" || each.state === "pending-apply",
      ) ??
        false);
    const keepChoice = !route.agentId && !hasNotes;
    const nextFill = nonModelRefillRecord(
      previous,
      previousTemplateId,
      options.templateId,
      target,
      original?.ownAiTemplates,
    );
    return keepChoice ? options.setFill(nextFill, options.templateId) : options.setFill(nextFill);
  }
  const chosen = options.setFill(
    {
      state: "waiting",
      mode: null,
      local: false,
      problem: null,
      blocks: [],
      refill: { previous, previousTemplateId, templateId: options.templateId, removed: [] },
    },
    options.templateId,
  );
  options.startModelFill();
  return chosen;
}

/** Updates a stored fill and its template id when editor Undo/Redo steps across a model fill or refill. */
export function followFillUndoUpdate(
  fill:
    | (FillVersion & {
        refill?: Refill;
        unwritten?: true;
        ownAiTemplates?: OwnAiTemplateEntry[];
      })
    | null,
  undone: boolean,
): {
  fill: FillVersion & {
    refill?: Refill;
    unwritten?: true;
    ownAiTemplates?: OwnAiTemplateEntry[];
  };
  templateId?: string | null;
} | null {
  if (fill?.refill && fill.state === "filled") {
    const { undone: wasUndone, ...refill } = fill.refill;
    if (undone === (wasUndone === true)) return null;
    return {
      fill: { ...fill, refill: { ...refill, ...(undone && { undone: true }) } },
      templateId: undone ? refill.previousTemplateId : refill.templateId,
    };
  }
  if (undone && fill?.state === "filled") return { fill: { ...fill, state: "undone" } };
  if (!undone && fill?.state === "undone" && fill.blocks.length > 0) {
    return { fill: { ...fill, state: "filled" } };
  }
  return null;
}

export function fillFingerprint(element: Y.XmlElement): string {
  return targetHash(
    JSON.stringify(nodeOf(element), (_key, value: unknown) =>
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : value,
    ),
  );
}

export function fillFingerprints(
  ids: readonly string[],
  find: (id: string) => Y.XmlElement | null,
): Record<string, string> {
  return Object.fromEntries(
    ids.flatMap((id) => {
      const block = find(id);
      return block ? [[id, fillFingerprint(block)]] : [];
    }),
  );
}

export function replaceableFillBlocks(
  previous: FillVersion,
  find: (id: string) => Y.XmlElement | null,
): Set<string> {
  return new Set(
    previous.blocks.filter((id) => {
      const block = find(id);
      return block !== null && previous.fingerprints?.[id] === fillFingerprint(block);
    }),
  );
}

export function removePreviousFill(
  previous: FillVersion,
  find: (id: string) => Y.XmlElement | null,
): ReplacedBlock[] {
  const removals = previous.blocks.flatMap((id) => {
    const block = find(id);
    const parent = block?.parent;
    if (!block || !(parent instanceof Y.XmlElement || parent instanceof Y.XmlFragment)) return [];
    // Earlier versions did not record whether an AI-only block was shortened by the User.
    if (previous.fingerprints?.[id] !== fillFingerprint(block)) return [];
    const at = parent.toArray().indexOf(block);
    const position = Y.encodeRelativePosition(
      Y.createRelativePositionFromTypeIndex(parent, at, -1),
    );
    return [{ block, parent, snapshot: { node: nodeOf(block), position: [...position] } }];
  });
  for (const { block, parent } of removals) {
    parent.delete(parent.toArray().indexOf(block), 1);
  }
  return removals.map(({ snapshot }) => snapshot);
}

export function restorePreviousFill(
  removed: readonly ReplacedBlock[],
  doc: Y.Doc,
  find: (id: string) => Y.XmlElement | null,
): void {
  for (const { node, position, afterId } of removed) {
    const id = node.attrs?.[BLOCK_ID_ATTRIBUTE];
    if (typeof id === "string" && find(id)) continue;
    const where = Y.createAbsolutePositionFromRelativePosition(
      Y.decodeRelativePosition(Uint8Array.from(position)),
      doc,
    );
    if (where?.type instanceof Y.XmlElement || where?.type instanceof Y.XmlFragment) {
      const previous = afterId ? find(afterId) : null;
      const index =
        previous?.parent === where.type ? where.type.toArray().indexOf(previous) + 1 : where.index;
      where.type.insert(index, [createElement(node)]);
    }
  }
}
