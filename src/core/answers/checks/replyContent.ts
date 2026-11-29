/**
 * A Note conversation reply's Yjs document adapter for the outside-agent claim checker (#3889).
 * Reuses `createJudgedOutside` directly by storing the reply's Blocks, ClaimCheck marks, and
 * MindCheckRun settings in `own_ai_turns.check_doc`.
 */
import * as Y from "yjs";
import { asGenerated } from "../../../shared/aiText";
import type { NodeJSON } from "../../../shared/blockJson";
import { replyBlocks } from "../../../shared/replyBlocks";
import {
  BLOCK_ID_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  type NoteCitation,
} from "../../api";
import { NotFoundError } from "../../errors";
import type { MindContent } from "../../mindContent";
import { createElement } from "../blocks";

/** Gives every initial element a deterministic id so read() and edit() share identical blockIds before the first check saves `check_doc`. */
function withStableIds(nodes: readonly NodeJSON[], prefix: string): NodeJSON[] {
  return nodes.map((node, index) => {
    if (node.type === "text") return node;
    const id = `${prefix}-${index}`;
    return {
      ...node,
      attrs: {
        ...node.attrs,
        [BLOCK_ID_ATTRIBUTE]: node.attrs?.[BLOCK_ID_ATTRIBUTE] ?? id,
      },
      ...(node.content && { content: withStableIds(node.content, id) }),
    };
  });
}

export interface ReplyContentDeps {
  turn(turnId: string): {
    reply: string;
    citations: NoteCitation[];
    checkDoc: Uint8Array | null;
  } | null;
  saveCheckDoc(turnId: string, bytes: Uint8Array): void;
  turnIdOf(targetId: string): string | null;
}

export function createReplyContent(
  deps: ReplyContentDeps,
): Pick<MindContent, "read" | "edit" | "readSettings" | "editSettings"> {
  const load = (targetId: string): { turnId: string; doc: Y.Doc } => {
    const turnId = deps.turnIdOf(targetId);
    const turn = turnId ? deps.turn(turnId) : null;
    if (!turnId || !turn) throw new NotFoundError({ key: "error.mind.notFound" });
    const doc = new Y.Doc();
    if (turn.checkDoc && turn.checkDoc.byteLength > 0) {
      Y.applyUpdate(doc, turn.checkDoc);
    } else {
      const blocks = withStableIds(
        asGenerated(replyBlocks(turn.reply, turn.citations)),
        `reply-${turnId}`,
      );
      const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
      doc.transact(() => {
        fragment.insert(0, blocks.map(createElement));
      });
    }
    return { turnId, doc };
  };

  return {
    read<T>(targetId: string, look: (blocks: Y.XmlFragment) => T): T {
      const { doc } = load(targetId);
      try {
        return look(doc.getXmlFragment(MIND_CONTENT_FIELD));
      } finally {
        doc.destroy();
      }
    },

    edit<T>(targetId: string, change: (blocks: Y.XmlFragment) => T): T {
      const { turnId, doc } = load(targetId);
      try {
        const result = doc.transact(() => change(doc.getXmlFragment(MIND_CONTENT_FIELD)));
        deps.saveCheckDoc(turnId, Y.encodeStateAsUpdate(doc));
        return result;
      } finally {
        doc.destroy();
      }
    },

    readSettings<T>(targetId: string, look: (settings: Y.Map<unknown>) => T): T {
      const { doc } = load(targetId);
      try {
        return look(doc.getMap(MIND_SETTINGS_FIELD));
      } finally {
        doc.destroy();
      }
    },

    editSettings<T>(targetId: string, change: (settings: Y.Map<unknown>) => T): T {
      const { turnId, doc } = load(targetId);
      try {
        const result = doc.transact(() => change(doc.getMap(MIND_SETTINGS_FIELD)));
        deps.saveCheckDoc(turnId, Y.encodeStateAsUpdate(doc));
        return result;
      } finally {
        doc.destroy();
      }
    },
  };
}
