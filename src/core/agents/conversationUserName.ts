/**
 * Per-conversation User name replacement state (#4864): keeps the Settings name out of prompts
 * while substituting it locally into replies, steps, live drafts, and Note changes, preserving
 * braced words a Note already held before the change.
 */
import * as Y from "yjs";
import { CHART_NODE, type NoteStep, PICTURE_NODE } from "../api";
import {
  bracedUserTokensIn,
  createUserNameStream,
  shownWithUserName,
  type UserNameOptions,
} from "../meetings/userName";
import * as noteAskPurpose from "./noteAskPurpose";

/** Collects normalized braced User-placeholder words already present in non-code text of `blocks`. */
export function existingUserTokens(blocks: Y.XmlFragment): Set<string> {
  const found = new Set<string>();
  const walk = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlText) {
        let prose = "";
        const flush = () => {
          if (prose !== "") bracedUserTokensIn(prose, found);
          prose = "";
        };
        for (const run of child.toDelta() as {
          insert: unknown;
          attributes?: Record<string, unknown>;
        }[]) {
          if (typeof run.insert !== "string") {
            flush();
            continue;
          }
          if (run.attributes?.code) {
            flush();
            continue;
          }
          prose += run.insert;
        }
        flush();
      } else if (child instanceof Y.XmlElement) {
        if (child.nodeName === "codeBlock") continue;
        if (child.nodeName === PICTURE_NODE) {
          const alt = child.getAttribute("alt");
          if (typeof alt === "string") bracedUserTokensIn(alt, found);
          continue;
        }
        if (child.nodeName === CHART_NODE) {
          const title = child.getAttribute("title");
          if (typeof title === "string") bracedUserTokensIn(title, found);
          continue;
        }
        walk(child);
      }
    }
  };
  walk(blocks);
  return found;
}

/** Merges braced User tokens already in `blocks` into `options.userNameOptions.preserve`. */
export function withNoteUserName<
  T extends { userName?: string | null; userNameOptions?: UserNameOptions },
>(blocks: Y.XmlFragment, options: T): T {
  if (options.userName == null) return options;
  const noteTokens = existingUserTokens(blocks);
  if (noteTokens.size === 0) return options;
  const prev = options.userNameOptions?.preserve;
  return {
    ...options,
    userNameOptions: {
      ...options.userNameOptions,
      preserve: prev ? new Set([...prev, ...noteTokens]) : noteTokens,
    },
  };
}

/** Replacer for picture alt text, refused-picture lines, and chart titles when `userName` is active. */
export function visualUserNameReplacer(options: {
  userName?: string | null;
  userNameOptions?: UserNameOptions;
}): ((text: string) => string) | undefined {
  const { userName, userNameOptions } = options;
  if (userName == null) return undefined;
  return (text: string) =>
    shownWithUserName(text, userName, false, { ...userNameOptions, format: "plain" });
}

export interface ConversationUserNameDeps {
  db: {
    all<T>(sql: string, params?: readonly unknown[]): T[];
    run(sql: string, params?: readonly unknown[]): unknown;
  };
  conversationId: string;
  authorName?: () => string | null;
  mindBlocks?: <T>(mindId: string, look: (blocks: Y.XmlFragment) => T) => T;
  isMeetingNotes: () => boolean;
}

export function createConversationUserName(deps: ConversationUserNameDeps) {
  let namesUser = noteAskPurpose.conversationNamesUser(deps.db, deps.conversationId);
  let turnPreserve: ReadonlySet<string> | undefined;
  let initialPending = false;

  const active = (): string | null => (namesUser ? (deps.authorName?.()?.trim() ?? "") : null);

  const tokensIn = (mindId: string): ReadonlySet<string> | undefined => {
    if (!deps.mindBlocks) return undefined;
    const tokens = deps.mindBlocks(mindId, existingUserTokens);
    return tokens.size > 0 ? tokens : undefined;
  };

  const optionsFor = (preserve?: ReadonlySet<string>): UserNameOptions => ({
    exactOnly: !deps.isMeetingNotes(),
    ...(preserve && preserve.size > 0 && { preserve }),
  });

  const replyStream = createUserNameStream();
  const stepStreams = new Map<number, ReturnType<typeof createUserNameStream>>();

  const shown = (text: string, growing: boolean): string =>
    replyStream.update(text, active(), growing, optionsFor(turnPreserve));

  const shownPlain = (text: string, growing: boolean): string =>
    shownWithUserName(text, active(), growing, { ...optionsFor(turnPreserve), format: "plain" });

  const shownSteps = (steps: readonly NoteStep[], growing: boolean): NoteStep[] =>
    steps.map((step, index) => {
      if (step.kind !== "said") return { ...step };
      let stream = stepStreams.get(index);
      if (!stream) {
        stream = createUserNameStream();
        stepStreams.set(index, stream);
      }
      return {
        ...step,
        text: stream.update(step.text, active(), growing, optionsFor(turnPreserve)),
      };
    });

  const draftShowText = (
    targetMindId: string,
  ): ((raw: string, partIndex?: number) => string) | undefined => {
    if (!namesUser) return undefined;
    const exactOnly = !deps.isMeetingNotes();
    const streams = new Map<number, ReturnType<typeof createUserNameStream>>();
    let preserve: ReadonlySet<string> | undefined;
    let loaded = false;
    return (raw: string, partIndex = 0) => {
      const name = active();
      if (name === null) return raw;
      if (!loaded) {
        loaded = true;
        preserve = tokensIn(targetMindId);
      }
      let stream = streams.get(partIndex);
      if (!stream) {
        stream = createUserNameStream();
        streams.set(partIndex, stream);
      }
      return stream.update(raw, name, true, { exactOnly, preserve });
    };
  };

  const tells = (
    purpose: noteAskPurpose.NoteRequestPurpose | undefined,
    meeting: Parameters<typeof noteAskPurpose.meetingTellsUserName>[1],
  ): boolean => noteAskPurpose.meetingTellsUserName(purpose, meeting, deps.authorName?.());

  return {
    active,
    shown,
    shownPlain,
    shownSteps,
    draftShowText,
    snapshotNote(mindId: string) {
      turnPreserve = namesUser ? tokensIn(mindId) : undefined;
    },
    tellsInitial(
      purpose: noteAskPurpose.NoteRequestPurpose | undefined,
      meeting: Parameters<typeof noteAskPurpose.meetingTellsUserName>[1],
    ): boolean {
      const yes = tells(purpose, meeting);
      if (yes) initialPending = true;
      return yes;
    },
    markIfInitial(
      hasRunner: boolean,
      turnId: string,
      purpose: noteAskPurpose.NoteRequestPurpose | undefined,
      mindId: string,
    ) {
      if (!hasRunner || !initialPending) return;
      namesUser = true;
      noteAskPurpose.markTurnNamesUser(deps.db, turnId, purpose);
      turnPreserve = tokensIn(mindId);
    },
    markEntryIfTells(
      turnId: string,
      purpose: noteAskPurpose.NoteRequestPurpose | undefined,
      meeting: Parameters<typeof noteAskPurpose.meetingTellsUserName>[1],
      mindId: string,
    ): boolean {
      const yes = tells(purpose, meeting);
      if (yes) {
        namesUser = true;
        noteAskPurpose.markTurnNamesUser(deps.db, turnId, purpose);
        turnPreserve = tokensIn(mindId);
      }
      return yes;
    },
  };
}
