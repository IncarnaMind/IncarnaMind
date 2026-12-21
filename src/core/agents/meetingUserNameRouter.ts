import type { OwnAiEnd } from "../adapters";
import {
  createMeetingUserNameStream,
  type MeetingUserNameStream,
  replaceMeetingUserNameInMarkdown,
} from "./meetingUserName";
import type { OwnAiProgress } from "./ownAiProgress";

type DraftChanges = Extract<OwnAiProgress, { kind: "draft" }>["changes"];

interface TurnStreamState {
  readonly name: string;
  stream: MeetingUserNameStream;
  rawPartText: string;
  rawPartLength: number;
  partId: string | undefined;
  outPartText: string;
}

export interface RoutedSaidChunk {
  readonly text: string;
  readonly delta?: string;
  readonly partId?: string;
}

/**
 * Per-run router that applies `createMeetingUserNameStream` to reply text and streamed
 * `propose_changes` drafts only for turns with a meeting-notes User name (#4864).
 */
export function createMeetingNameRouter<TTurn extends object>() {
  const byTurn = new WeakMap<TTurn, TurnStreamState>();
  const draftStreams = new Map<string, Map<number, MeetingUserNameStream>>();

  return {
    set(turn: TTurn, name: string | null): void {
      if (name === null) return;
      byTurn.set(turn, {
        name,
        stream: createMeetingUserNameStream(name),
        rawPartText: "",
        rawPartLength: 0,
        partId: undefined,
        outPartText: "",
      });
    },

    onSaid(
      turn: TTurn,
      text: string,
      explicitDelta?: string,
      partId?: string,
    ): readonly RoutedSaidChunk[] {
      const state = byTurn.get(turn);
      if (!state) return [{ text, delta: explicitDelta, partId }];
      const prevLen = state.rawPartLength;
      let rawDelta: string;
      let isNewPart = false;
      if (prevLen === 0) {
        state.rawPartLength = text.length;
        state.rawPartText = text;
        state.partId = partId;
        rawDelta = text;
      } else {
        const samePart =
          partId === undefined || state.partId === undefined || partId === state.partId;
        if (samePart && explicitDelta !== undefined) {
          if (explicitDelta === "" && text.length === prevLen) return [];
          if (text.length === prevLen + explicitDelta.length) {
            state.rawPartLength = text.length;
            state.rawPartText = text;
            if (partId !== undefined) state.partId = partId;
            rawDelta = explicitDelta;
          } else {
            isNewPart = true;
            rawDelta = text;
          }
        } else if (samePart) {
          if (text === state.rawPartText) return [];
          if (text.length > prevLen && text.startsWith(state.rawPartText)) {
            rawDelta = text.slice(prevLen);
            state.rawPartLength = text.length;
            state.rawPartText = text;
            if (partId !== undefined) state.partId = partId;
          } else {
            isNewPart = true;
            rawDelta = text;
          }
        } else {
          isNewPart = true;
          rawDelta = text;
        }
      }
      const chunks: RoutedSaidChunk[] = [];
      if (isNewPart) {
        const prevTail = state.stream.flush();
        if (prevTail !== "") {
          state.outPartText += prevTail;
          chunks.push({ text: state.outPartText, delta: prevTail, partId: state.partId });
        }
        state.stream = createMeetingUserNameStream(state.name);
        state.rawPartLength = text.length;
        state.rawPartText = text;
        state.partId = partId;
        state.outPartText = "";
      }
      const outDelta = state.stream.push(rawDelta);
      if (outDelta !== "") {
        state.outPartText += outDelta;
        chunks.push({ text: state.outPartText, delta: outDelta, partId });
      }
      return chunks;
    },

    flush(turn: TTurn): RoutedSaidChunk | null {
      const state = byTurn.get(turn);
      if (!state) return null;
      const tail = state.stream.flush();
      if (tail === "") return null;
      state.outPartText += tail;
      return { text: state.outPartText, delta: tail, partId: state.partId };
    },

    replaceText(turn: TTurn, text: string): string {
      const state = byTurn.get(turn);
      return state ? replaceMeetingUserNameInMarkdown(text, state.name) : text;
    },

    replaceEnd(turn: TTurn, end: OwnAiEnd): OwnAiEnd {
      const state = byTurn.get(turn);
      if (!state || end.kind !== "finished") return end;
      return {
        ...end,
        reply: replaceMeetingUserNameInMarkdown(end.reply, state.name),
        ...(end.newest !== undefined && {
          newest: replaceMeetingUserNameInMarkdown(end.newest, state.name),
        }),
      };
    },

    onDraft(turn: TTurn, callId: string, changes: DraftChanges): DraftChanges {
      const state = byTurn.get(turn);
      if (!state) return changes;
      let byIndex = draftStreams.get(callId);
      if (!byIndex) {
        byIndex = new Map();
        draftStreams.set(callId, byIndex);
      }
      const mapped: DraftChanges[number][] = [];
      for (const change of changes) {
        if (change.textDelta === undefined) {
          mapped.push(change);
          continue;
        }
        let stream = byIndex.get(change.index);
        if (!stream) {
          stream = createMeetingUserNameStream(state.name);
          byIndex.set(change.index, stream);
        }
        const out = stream.push(change.textDelta);
        if (out !== "") {
          mapped.push({ ...change, textDelta: out });
        } else if (change.paragraph !== undefined || change.remove === true) {
          const { textDelta: _drop, ...rest } = change;
          mapped.push(rest);
        }
      }
      return mapped;
    },

    clearDraft(callId: string): void {
      draftStreams.delete(callId);
    },

    clearAllDrafts(): void {
      draftStreams.clear();
    },
  };
}
