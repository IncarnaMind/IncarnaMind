/**
 * Render-only ProseMirror decoration layer for streamed `propose_changes` drafts (#4046).
 * Text lives only in non-editable, non-selectable `Decoration.widget`s and never enters Yjs,
 * ProseMirror's document, Undo, sync, selection/copy, or Word export. Landing removes the draft
 * in the exact same ProseMirror transaction as the incoming Yjs `mind.update` so there is zero
 * empty frame and zero duplicate text.
 */

import { type Editor, Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import type * as Y from "yjs";
import type { NoteDraftAnchor, NoteDraftMode } from "../../../core/api";
import { NOTE_TAB_NODE } from "../../../core/api";
import { proposalRequestOf } from "../../../shared/proposals";
import { mindLookOf } from "../../../shared/wordLook";
import {
  draftsForMind,
  type LiveDraft,
  type MindDraftListenerEvent,
  removeLiveDraft,
  reportDraftGrowth,
  subscribeNoteDrafts,
} from "../noteDrafts";
import { IncrementalDraftDom } from "./streamedDraftDom";
import { blockAt } from "./writingPlace";

export interface StreamedDraftOptions {
  mindId: string;
  doc: Y.Doc | null;
}

interface WidgetEntry {
  draftId: string;
  partIndex: number;
  anchor: NoteDraftAnchor;
  mode: NoteDraftMode;
  remove: boolean;
  dom: IncrementalDraftDom | null;
}

interface PendingLanding {
  draftId: string;
  requestId: string;
  timer: ReturnType<typeof setTimeout> | null;
}

interface DraftPluginState {
  entries: ReadonlyMap<string, WidgetEntry>;
  pendingLandings: ReadonlyMap<string, PendingLanding>;
  decorations: DecorationSet;
}

type DraftMeta =
  | {
      kind: "sync";
      entries: Map<string, WidgetEntry>;
      pendingLandings: Map<string, PendingLanding>;
    }
  | { kind: "dropDraft"; draftId: string };

export const streamedDraftKey = new PluginKey<DraftPluginState>("streamedDraft");

const LANDING_FALLBACK_MS = 350;

function topBlockEnd(doc: ProseMirrorNode, pos: number, size: number): number {
  const $pos = doc.resolve(pos);
  return $pos.depth === 0 ? pos + size : $pos.after(1);
}

function wordLookKeyFor(
  pmDoc: ProseMirrorNode,
  yDoc: Y.Doc | null,
  anchor: NoteDraftAnchor,
): string | null {
  if (!yDoc || mindLookOf(yDoc) !== "word") return null;
  const readKey = (node: ProseMirrorNode | null | undefined): string | null => {
    const key = node?.attrs?.wordLook;
    return typeof key === "string" && key !== "" ? key : null;
  };
  if (anchor.kind === "replace" || anchor.kind === "after") {
    const found = blockAt(pmDoc, anchor.blockId);
    const direct = readKey(found?.node);
    if (direct) return direct;
  }
  let fallback: string | null = null;
  pmDoc.forEach((child) => {
    if (child.type.name !== "paragraph") return;
    const key = readKey(child);
    if (key === null) return;
    if (anchor.kind === "end" || fallback === null) {
      fallback = key;
    }
  });
  return fallback;
}

function buildDecorations(
  doc: ProseMirrorNode,
  entries: ReadonlyMap<string, WidgetEntry>,
): DecorationSet {
  if (entries.size === 0) return DecorationSet.empty;
  const decos: Decoration[] = [];
  const sorted = [...entries.values()].sort((a, b) =>
    a.draftId === b.draftId ? a.partIndex - b.partIndex : a.draftId.localeCompare(b.draftId),
  );
  const firstNode = doc.firstChild;
  const topPos = firstNode?.type.name === NOTE_TAB_NODE ? firstNode.nodeSize : 0;

  for (const entry of sorted) {
    const { anchor, mode, remove, dom } = entry;
    const key = `streamed-draft:${entry.draftId}:${entry.partIndex}:${dom ? dom.instanceId : "rm"}`;

    if (anchor.kind === "replace") {
      const found = blockAt(doc, anchor.blockId);
      if (!found) continue;
      decos.push(
        Decoration.node(found.pos, found.pos + found.node.nodeSize, {
          class: mode === "waiting" ? "proposal-node--delete" : "mind-rewriting",
          "data-testid": mode === "waiting" ? "streamed-draft-delete" : "streamed-draft-rewriting",
        }),
      );
      if (!remove && dom) {
        const at = topBlockEnd(doc, found.pos, found.node.nodeSize);
        decos.push(
          Decoration.widget(at, () => dom.root, {
            side: 1,
            key,
            ignoreSelection: true,
          }),
        );
      }
      continue;
    }

    if (remove || !dom) continue;

    if (anchor.kind === "top") {
      decos.push(
        Decoration.widget(topPos, () => dom.root, {
          side: -1,
          key,
          ignoreSelection: true,
        }),
      );
      continue;
    }

    if (anchor.kind === "after") {
      const found = blockAt(doc, anchor.blockId);
      const at = found ? topBlockEnd(doc, found.pos, found.node.nodeSize) : doc.content.size;
      decos.push(
        Decoration.widget(at, () => dom.root, {
          side: 1,
          key,
          ignoreSelection: true,
        }),
      );
      continue;
    }

    // end
    decos.push(
      Decoration.widget(doc.content.size, () => dom.root, {
        side: 1,
        key,
        ignoreSelection: true,
      }),
    );
  }
  return DecorationSet.create(doc, decos);
}

const entryKey = (draftId: string, partIndex: number) => `${draftId}:${partIndex}`;

export const StreamedDraft = Extension.create<StreamedDraftOptions>({
  name: "streamedDraft",

  addOptions() {
    return { mindId: "", doc: null };
  },

  addProseMirrorPlugins() {
    const { mindId, doc: yDoc } = this.options;
    const editor: Editor = this.editor;

    return [
      new Plugin<DraftPluginState>({
        key: streamedDraftKey,
        state: {
          init: () => ({
            entries: new Map(),
            pendingLandings: new Map(),
            decorations: DecorationSet.empty,
          }),
          apply: (tr, prev, _oldState, newState) => {
            const meta = tr.getMeta(streamedDraftKey) as DraftMeta | undefined;
            if (meta?.kind === "sync") {
              return {
                entries: meta.entries,
                pendingLandings: meta.pendingLandings,
                decorations: buildDecorations(newState.doc, meta.entries),
              };
            }
            if (meta?.kind === "dropDraft") {
              const entries = new Map(prev.entries);
              for (const [k, v] of entries) {
                if (v.draftId === meta.draftId) entries.delete(k);
              }
              const pendingLandings = new Map(prev.pendingLandings);
              const landed = pendingLandings.get(meta.draftId);
              if (landed?.timer) clearTimeout(landed.timer);
              pendingLandings.delete(meta.draftId);
              return {
                entries,
                pendingLandings,
                decorations: buildDecorations(newState.doc, entries),
              };
            }

            // Atomic zero-flash landing swap: when the Yjs update carrying a pending landing
            // commits into ProseMirror, clear the draft in this exact same transaction.
            const ySyncMeta = tr.getMeta(ySyncPluginKey);
            if (prev.pendingLandings.size > 0 && (ySyncMeta?.isChangeOrigin || tr.docChanged)) {
              const toDrop: string[] = [];
              for (const pending of prev.pendingLandings.values()) {
                const requestPresent =
                  yDoc !== null && proposalRequestOf(yDoc, pending.requestId) !== null;
                if (requestPresent || ySyncMeta?.isChangeOrigin) {
                  toDrop.push(pending.draftId);
                }
              }
              if (toDrop.length > 0) {
                const entries = new Map(prev.entries);
                const pendingLandings = new Map(prev.pendingLandings);
                for (const draftId of toDrop) {
                  for (const [k, v] of entries) {
                    if (v.draftId === draftId) entries.delete(k);
                  }
                  const landed = pendingLandings.get(draftId);
                  if (landed?.timer) clearTimeout(landed.timer);
                  pendingLandings.delete(draftId);
                  removeLiveDraft(mindId, draftId, false);
                }
                return {
                  entries,
                  pendingLandings,
                  decorations: buildDecorations(newState.doc, entries),
                };
              }
            }

            if (prev.entries.size === 0) return prev;
            if (ySyncMeta?.isChangeOrigin) {
              return {
                ...prev,
                decorations: buildDecorations(newState.doc, prev.entries),
              };
            }
            if (tr.docChanged) {
              return {
                ...prev,
                decorations: prev.decorations.map(tr.mapping, tr.doc),
              };
            }
            return prev;
          },
        },
        props: {
          decorations: (state) => streamedDraftKey.getState(state)?.decorations ?? null,
        },
        view: (editorView) => {
          if (!mindId) return {};
          const ownerDoc = editorView.dom.ownerDocument;
          const entries = new Map<string, WidgetEntry>();
          const pendingLandings = new Map<string, PendingLanding>();

          const syncPlugin = () => {
            if (editor.isDestroyed) return;
            editorView.dispatch(
              editorView.state.tr.setMeta(streamedDraftKey, {
                kind: "sync",
                entries: new Map(entries),
                pendingLandings: new Map(pendingLandings),
              } satisfies DraftMeta),
            );
          };

          const dropDraftLocal = (draftId: string) => {
            let changed = false;
            for (const [k, v] of [...entries]) {
              if (v.draftId === draftId) {
                entries.delete(k);
                changed = true;
              }
            }
            const pending = pendingLandings.get(draftId);
            if (pending?.timer) clearTimeout(pending.timer);
            if (pendingLandings.delete(draftId)) changed = true;
            if (changed && !editor.isDestroyed) {
              editorView.dispatch(
                editorView.state.tr.setMeta(streamedDraftKey, {
                  kind: "dropDraft",
                  draftId,
                } satisfies DraftMeta),
              );
            }
          };

          const ensureWidget = (
            draft: LiveDraft,
            partIndex: number,
            anchor: NoteDraftAnchor,
            remove: boolean,
          ): { entry: WidgetEntry; structuralChange: boolean } => {
            const key = entryKey(draft.draftId, partIndex);
            const existing = entries.get(key);
            if (existing) {
              const anchorChanged =
                JSON.stringify(existing.anchor) !== JSON.stringify(anchor) ||
                existing.remove !== remove;
              if (anchorChanged) {
                existing.anchor = anchor;
                existing.remove = remove;
                if (remove) existing.dom = null;
              }
              return { entry: existing, structuralChange: anchorChanged };
            }
            const wordLookKey = wordLookKeyFor(editorView.state.doc, yDoc, anchor);
            const dom = remove
              ? null
              : new IncrementalDraftDom({
                  doc: ownerDoc,
                  mode: draft.mode,
                  wordLookKey,
                  draftId: draft.draftId,
                  partIndex,
                });
            const entry: WidgetEntry = {
              draftId: draft.draftId,
              partIndex,
              anchor,
              mode: draft.mode,
              remove,
              dom,
            };
            entries.set(key, entry);
            return { entry, structuralChange: true };
          };

          // Hydrate any drafts already streaming before this editor mounted (Case 4 & Case 15).
          let hydrated = false;
          let lastElement: HTMLElement | null = null;
          for (const draft of draftsForMind(mindId)) {
            for (const part of [...draft.parts.values()].sort((a, b) => a.index - b.index)) {
              const { entry } = ensureWidget(draft, part.index, part.anchor, part.remove);
              if (entry.dom && part.text !== "") {
                entry.dom.append(part.text);
                lastElement = entry.dom.root;
              }
              hydrated = true;
            }
            if (draft.pendingLandingRequestId) {
              const draftId = draft.draftId;
              const requestId = draft.pendingLandingRequestId;
              const timer = setTimeout(() => {
                removeLiveDraft(mindId, draftId, false);
                dropDraftLocal(draftId);
              }, LANDING_FALLBACK_MS);
              pendingLandings.set(draftId, { draftId, requestId, timer });
            }
          }
          if (hydrated) {
            syncPlugin();
            if (lastElement) reportDraftGrowth(mindId, lastElement);
          }

          const handleEvent = (event: MindDraftListenerEvent) => {
            if (editor.isDestroyed) return;
            if (event.kind === "delta") {
              let structuralChange = false;
              let grownElement: HTMLElement | null = null;
              for (const delta of event.deltas) {
                const { entry, structuralChange: changed } = ensureWidget(
                  event.draft,
                  delta.index,
                  delta.anchor,
                  delta.remove,
                );
                if (changed) structuralChange = true;
                if (entry.dom && delta.textDelta !== "") {
                  entry.dom.append(delta.textDelta);
                  grownElement = entry.dom.root;
                }
              }
              if (structuralChange) syncPlugin();
              if (grownElement) reportDraftGrowth(mindId, grownElement);
              return;
            }
            if (event.kind === "landing") {
              // If the Yjs update already beat the event, clear immediately; otherwise arm swap.
              if (yDoc !== null && proposalRequestOf(yDoc, event.requestId) !== null) {
                removeLiveDraft(mindId, event.draftId, false);
                dropDraftLocal(event.draftId);
                return;
              }
              const existing = pendingLandings.get(event.draftId);
              if (existing?.timer) clearTimeout(existing.timer);
              const timer = setTimeout(() => {
                removeLiveDraft(mindId, event.draftId, false);
                dropDraftLocal(event.draftId);
              }, LANDING_FALLBACK_MS);
              pendingLandings.set(event.draftId, {
                draftId: event.draftId,
                requestId: event.requestId,
                timer,
              });
              syncPlugin();
              return;
            }
            dropDraftLocal(event.draftId);
          };

          const unsubscribe = subscribeNoteDrafts(mindId, handleEvent);

          return {
            update: (view) => {
              // Keep our closure maps synced if `state.apply` atomically dropped a landed draft.
              const pluginState = streamedDraftKey.getState(view.state);
              if (!pluginState) return;
              for (const key of [...entries.keys()]) {
                if (!pluginState.entries.has(key)) entries.delete(key);
              }
              for (const [draftId, pending] of [...pendingLandings]) {
                if (!pluginState.pendingLandings.has(draftId)) {
                  if (pending.timer) clearTimeout(pending.timer);
                  pendingLandings.delete(draftId);
                }
              }
            },
            destroy: () => {
              unsubscribe();
              for (const pending of pendingLandings.values()) {
                if (pending.timer) clearTimeout(pending.timer);
              }
              pendingLandings.clear();
              entries.clear();
            },
          };
        },
      }),
    ];
  },
});
