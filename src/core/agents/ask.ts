/**
 * Ask your AI (#3373): a request, in the interface language, for the User to send in their own
 * AI. Its line is what a person would type, in the User's words, naming IncarnaMind and the Note
 * by its title: the agent's app opens with it typed where the app documents a link for that
 * (./clients); otherwise it comes back for the User to copy. IncarnaMind sends nothing, and the
 * request goes nowhere until the User presses send there.
 *
 * The rest of it waits in IncarnaMind for that agent alone (#3419), which reads it with
 * `read_request` while it may still read the Note: the Note's id, the sentences that need a look
 * with a few words of what the check said of each, and what to change and leave alone. Nothing
 * else of the Note or the Documents. A question the User typed stays in the line: the words are
 * theirs.
 *
 * A question typed in the chat box also carries what the User is looking at (#3533): the Documents
 * open and the Search scope, as the in-app assistant is given them. The line names the Document in
 * front; the rest waits in the request. Only what the asked agent can read now is named or kept.
 */
import type * as Y from "yjs";
import type { MessageKey } from "../../shared/i18n/types";
import { parseLocation } from "../../shared/locations";
import { mindName, quotedName, quoteOf as shortQuote } from "../../shared/naming";
import { MAX_NOTE_ASK_CHARS } from "../../shared/noteAsk";
import { agentCitedLocation } from "../../shared/sectionLabels";
import { fileCheckIdOf } from "../answers/checks/fileChecks";
import {
  type AgentAsk,
  type AgentPairing,
  type AgentRequest,
  ASK_VERDICTS,
  type AskAgentResult,
  type AskedSelection,
  type AskedSentence,
  MAX_ASKED_SENTENCES,
  type Mind,
  SELECTION_ACTIONS,
  type SearchScope,
} from "../api";
import { InvalidInputError, isRecord, NotFoundError } from "../errors";
import { parseSearchScope } from "../scope";
import { buildDeckEditRequest } from "./askDeckEdit";
import { type AskLinkOptions, openedInApp, refuseNotInstalled } from "./askLink";
import { type Say, verdictOf, type WhereOf, whereWords, withNotFound } from "./askWhere";
import { frontLinkFor, promptLinkFor } from "./clients";
import { parseComposedRequest } from "./noteAskComposed";
import { renderFixWithQuotes } from "./requestFixText";
import type { RequestNamed } from "./requests";
import { parseSelectionBlockIds, waitingSelectionForAsk } from "./waitingSelectionNote";

export interface AgentAskOptions extends AskLinkOptions {
  /** The agents the User can ask about this Note now (`createAgents().askable`). */
  askable(mindId: string | null, documentId?: string): AgentPairing[];
  /** Of these Folders and Documents, those the pairing can read asked in `mindId` now (`createAgents().reads`). */
  reads(pairingId: string, ids: Ids, mindId?: string | null): Ids;
  /** A Folder's or a Document's name now; null when it is gone. */
  nameOf(kind: "folder" | "document", id: string): string | null;
  /** A Note, or a file's check (`file:<id>`, #4170) named as one; undefined for none. */
  mind(mindId: string): Mind | undefined;
  meetingTranscript(meetingId: string, mindId: string): string | null;
  meetingWriteup?(
    meetingId: string,
    mindId: string,
    templateId?: string | null,
  ): Promise<{ text: string } | { fallback: true } | null>;
  /** Keeps what the line doesn't say, for the pairing to read (`createAgents().keepRequest`). */
  keepRequest(
    request: Pick<AgentRequest, "pairingId" | "mindId" | "sentences"> & {
      title: string;
      text: string;
      named: RequestNamed | null;
    },
  ): AgentRequest;
  /** The User asked this agent to check the Note (`createAgents().askedToCheck`, #3622). */
  askedToCheck(pairingId: string, mindId: string): void;
  /** Where in the file a check's results are, by id: "slide 4". */
  whereIn(mindId: string): WhereOf;
  /** The file an outside agent handed over that the Note checks (#3412); null for a Note that checks none. */
  handedFile(mindId: string): HandedFileAsked | null;
  /** Whether a fix request's quote may be sent to `pairingId` for `mindId` under walls and reach (#4059). */
  allowFixQuote?(pairingId: string, mindId: string, sentence: AskedSentence): boolean;
  allowDocumentQuote?(pairingId: string, mindId: string, documentId: string | undefined): boolean;
  sentenceGateFor?(
    pairingId: string,
    mindId: string,
    sentences: readonly AskedSentence[],
  ): AskedSentence[];
  mindBlocks?<T>(mindId: string, look: (blocks: Y.XmlFragment) => T): T;
  say: Say;
}

interface Ids {
  folderIds: readonly string[];
  documentIds: readonly string[];
}

/** A Folder or a Document, as a request names it. */
interface Named {
  id: string;
  name: string;
}

/**
 * What the User is looking at when they ask in the chat box, as far as the asked agent can read it:
 * the Documents open, the one in front first, and the Folders and Documents of the Search scope.
 */
export interface Looking {
  open: Named[];
  folders: Named[];
  documents: Named[];
}

const NOTHING_IN_SIGHT: Looking = { open: [], folders: [], documents: [] };

/** A handed-over file a request is about: the agent fixes it in the file and hands it over again. */
export interface HandedFileAsked {
  title: string;
  version: number;
  /**
   * Where it came from: the path the agent handed it over from, or the Note or text IncarnaMind
   * wrote it from with `save_as_word` (#3751), fixed there and saved again into the same item:
   * `folderId` to save with, null where a save names none to reach it; `own`, the agent wrote the
   * Note, so its fix lands at once rather than waiting for the User. A Note deleted since takes no
   * fix: its file's text is read from the check's Note, as a text's is, and saved as a new file
   * under `title`, which no other Word file of the agent's own text in that Folder has.
   */
  from:
    | { kind: "path"; path: string }
    | { kind: "note"; mindId: string; own: boolean; folderId: string | null }
    | { kind: "deletedNote"; folderId: string; title: string }
    | { kind: "text"; folderId: string };
}

/** A request to the User's AI: the line they send, and what waits for the agent (null: nothing). */
export interface AgentRequestText {
  line: string;
  request: string | null;
  /** What the request names by id, whose names are put in its text when the agent reads it (#3533). */
  named?: RequestNamed;
  sentences: AgentRequest["sentences"];
}

/** The line the User sends, and the request that waits: the Note named by its title, and its id in the request. */
export function agentRequest(
  note: { title: string; mindId: string } | null,
  ask: Exclude<AgentAsk, { kind: "selection" | "deck-edit" }>,
  say: Say,
  meeting?: { transcriptId: string; propose: boolean; writeup?: string | null },
  file?: HandedFileAsked | null,
  looking: Looking = NOTHING_IN_SIGHT,
  whereOf: WhereOf = () => null,
): AgentRequestText {
  if (ask.kind === "question" && note === null) {
    return questionRequest(null, ask.text, looking, say);
  }
  if (note === null) throw new InvalidInputError({ key: "error.agent.askRequest" });
  const title = quotedName(note.title);
  const named = { title, mindId: note.mindId };
  if (file && (ask.kind === "fix" || ask.kind === "note" || ask.kind === "question")) {
    return withNotFound(fileRequest(file, note.mindId, ask, whereOf, say), ask, say);
  }
  const ofFile = fileCheckIdOf(note.mindId) !== null;
  switch (ask.kind) {
    case "meeting":
      if (!meeting) throw new NotFoundError({ key: "error.agent.meetingUnavailable" });
      return {
        line: say("agents.ask.line.meeting", { title }),
        request: [
          say("agents.ask.request.meeting", {
            ...named,
            transcriptId: meeting.transcriptId,
            action: say(
              meeting.propose ? "agents.ask.meeting.propose" : "agents.ask.meeting.reply",
            ),
          }),
          meeting.writeup,
        ]
          .filter(Boolean)
          .join("\n\n"),
        sentences: [],
      };
    case "question":
      return questionRequest(note, ask.text, looking, say);
    case "check":
      return {
        line: say(ofFile ? "agents.ask.line.checkFile" : "agents.ask.line.check", { title }),
        request: say(ofFile ? "agents.ask.request.checkFile" : "agents.ask.request.check", named),
        sentences: [],
      };
    case "note":
      return {
        line: say("agents.ask.line.note", { title }),
        request: say("agents.ask.request.note", named),
        sentences: [],
      };
    case "fix": {
      const sentences = ask.sentences.map((each) => ({
        sentence: each.sentence,
        checkId: each.checkId ?? null,
      }));
      // A file is the User's own: the agent gives its sentences back and leaves it alone (#4956).
      const words = ofFile ? "fixMyFile" : "fix";
      const [only] = ask.sentences;
      if (only && ask.sentences.length === 1) {
        const rendered = renderFixWithQuotes(ask.sentences, say, (quoteSlot, sentenceSlot) =>
          say(`agents.ask.request.${words}`, {
            ...named,
            where: ofFile ? whereWords(whereOf, only, say) : "",
            sentence: sentenceSlot(0),
            verdict: verdictOf(only, say),
            quote: quoteSlot(only, 0),
          }),
        );
        return {
          line: say(`agents.ask.line.${words}`, { title }),
          ...rendered,
          sentences,
        };
      }
      const rendered = renderFixWithQuotes(ask.sentences, say, (quoteSlot, sentenceSlot) =>
        say(`agents.ask.request.${words}All`, {
          ...named,
          count: ask.sentences.length,
          sentences: ask.sentences
            .map((each, at) =>
              say(`agents.ask.request.${ofFile ? "fixMyFile" : "fixAll"}.item`, {
                n: at + 1,
                where: ofFile ? whereWords(whereOf, each, say) : "",
                sentence: sentenceSlot(at),
                verdict: verdictOf(each, say),
                quote: quoteSlot(each, at),
              }),
            )
            .join("\n"),
        }),
      );
      return {
        line: say(`agents.ask.line.${words}All`, { title, count: ask.sentences.length }),
        ...rendered,
        sentences,
      };
    }
  }
}

const itemOf = (item: Named, idName: "folderId" | "documentId", say: Say) =>
  say("agents.ask.request.item", { name: quotedName(item.name), idName, id: item.id });

/** Formatted open-Document and Search-scope entries for `read_request` (#3941). */
export function lookingParts(
  { open, folders, documents }: Looking,
  say: Say,
): { openItems: string[]; scopeItems: string[] } {
  return {
    openItems: open.map((each) => itemOf(each, "documentId", say)),
    scopeItems: [
      ...folders.map((each) => itemOf(each, "folderId", say)),
      ...documents.map((each) => itemOf(each, "documentId", say)),
    ],
  };
}

/** What a question names of what the User looks at, as sentences: the Documents open, then the scope. */
export function lookingText(looking: Looking, say: Say): string {
  const { openItems, scopeItems } = lookingParts(looking, say);
  const parts = [
    ...(openItems.length > 0
      ? [
          say(
            openItems.length === 1 ? "agents.ask.request.document" : "agents.ask.request.documents",
            { documents: openItems.join("; ") },
          ),
        ]
      : []),
    ...(scopeItems.length > 0
      ? [say("agents.ask.request.scope", { items: scopeItems.join("; ") })]
      : []),
  ];
  return parts.join("\n\n");
}

/**
 * The words the User typed in the chat box, named by the Note they are in, else by the Document in
 * front, else by the scope they set, whichever there is. What waits is the Note's sentence; the
 * Documents and Folders are kept by id, to be named when the agent reads it.
 */
function questionRequest(
  note: { title: string; mindId: string } | null,
  question: string,
  looking: Looking,
  say: Say,
): AgentRequestText {
  const [front] = looking.open;
  const title = note && quotedName(note.title);
  const document = front && quotedName(front.name);
  const scoped = looking.folders.length + looking.documents.length > 0;
  // With no words yet, the line ends where the User types their question in their AI (#3612).
  const line = (
    title !== null && document
      ? say("agents.ask.line.questionNoteDocument", { title, document, question })
      : title !== null
        ? say("agents.ask.line.question", { title, question })
        : document
          ? say("agents.ask.line.questionDocument", { document, question })
          : scoped
            ? say("agents.ask.line.questionScope", { question })
            : say("agents.ask.line.questionAlone", { question })
  ).trimEnd();
  const ids = (each: Named[]) => each.map((one) => one.id);
  return {
    line,
    request: note
      ? say("agents.ask.request.note", { title: title ?? "", mindId: note.mindId })
      : null,
    ...(lookingText(looking, say) !== "" && {
      named: {
        open: ids(looking.open),
        folders: ids(looking.folders),
        documents: ids(looking.documents),
      },
    }),
    sentences: [],
  };
}

/**
 * The words of a request about a handed-over file, by where it came from: a file the agent fixes and
 * hands over again (#3412), or a Note or text IncarnaMind wrote, fixed there and saved again (#3751).
 */
const FILE_REQUESTS = {
  path: {
    about: "agents.ask.request.noteFile",
    fix: "agents.ask.request.fixFile",
    fixAll: "agents.ask.request.fixFileAll",
  },
  note: {
    about: "agents.ask.request.wordNote",
    fix: "agents.ask.request.fixWordNote",
    fixAll: "agents.ask.request.fixWordNoteAll",
  },
  deletedNote: {
    about: "agents.ask.request.wordDeletedNote",
    fix: "agents.ask.request.fixWordDeletedNote",
    fixAll: "agents.ask.request.fixWordDeletedNoteAll",
  },
  text: {
    about: "agents.ask.request.wordText",
    fix: "agents.ask.request.fixWordText",
    fixAll: "agents.ask.request.fixWordTextAll",
  },
} as const satisfies Record<string, Record<string, MessageKey>>;

const wordsOf = (from: HandedFileAsked["from"]) => FILE_REQUESTS[from.kind];

/** A request about a file the agent handed over, or IncarnaMind wrote for it; `checkedIn`: its check's Note. */
function fileRequest(
  file: HandedFileAsked,
  checkedIn: string,
  ask: Extract<AgentAsk, { kind: "fix" | "note" | "question" }>,
  whereOf: WhereOf,
  say: Say,
): AgentRequestText {
  const title = quotedName(file.title);
  const { from } = file;
  const words = wordsOf(from);
  const folderId = from.kind === "path" ? null : from.folderId;
  const named = {
    title,
    saveAs: from.kind === "deletedNote" ? quotedName(from.title) : title,
    version: file.version,
    path: from.kind === "path" ? from.path : "",
    // A Note's file is fixed in the Note; a text's, read from the Note its check is in.
    mindId: from.kind === "note" ? from.mindId : checkedIn,
    folderId: folderId ?? "",
    folder: folderId === null ? "" : say("agents.ask.request.wordFolder", { folderId }),
  };
  if (ask.kind !== "fix") {
    return {
      line:
        ask.kind === "question"
          ? say("agents.ask.line.question", { title, question: ask.text })
          : say("agents.ask.line.note", { title }),
      request: say(words.about, named),
      sentences: [],
    };
  }
  const sentences = ask.sentences.map((each) => ({
    sentence: each.sentence,
    checkId: each.checkId ?? null,
  }));
  const [only] = ask.sentences;
  if (only && ask.sentences.length === 1) {
    const rendered = renderFixWithQuotes(ask.sentences, say, (quoteSlot, sentenceSlot) =>
      say(words.fix, {
        ...named,
        where: whereWords(whereOf, only, say),
        sentence: sentenceSlot(0),
        verdict: verdictOf(only, say),
        quote: quoteSlot(only, 0),
      }),
    );
    return {
      line: say("agents.ask.line.fixFile", { title }),
      ...rendered,
      sentences,
    };
  }
  const rendered = renderFixWithQuotes(ask.sentences, say, (quoteSlot, sentenceSlot) =>
    say(words.fixAll, {
      ...named,
      count: ask.sentences.length,
      sentences: ask.sentences
        .map((each, at) =>
          say("agents.ask.request.fixFile.item", {
            n: at + 1,
            where: whereWords(whereOf, each, say),
            sentence: sentenceSlot(at),
            verdict: verdictOf(each, say),
            quote: quoteSlot(each, at),
          }),
        )
        .join("\n"),
    }),
  );
  return {
    line: say("agents.ask.line.fixFileAll", { title, count: ask.sentences.length }),
    ...rendered,
    sentences,
  };
}

/** The most of a quote a request carries, in characters: a Passage's sentence or two. */
const MAX_ASKED_QUOTE = 600;

const words = (value: unknown): string => {
  if (typeof value !== "string" || value.trim() === "") {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  return value.trim();
};

function parseAsk(value: unknown): AgentAsk {
  if (!isRecord(value)) throw new InvalidInputError({ key: "error.agent.askRequest" });
  switch (value.kind) {
    case "meeting": {
      const hasTemplate = "templateId" in value && value.templateId !== undefined;
      const templateId = hasTemplate
        ? value.templateId === null
          ? null
          : words(value.templateId)
        : undefined;
      return {
        kind: "meeting",
        meetingId: words(value.meetingId),
        ...(templateId !== undefined && { templateId }),
      };
    }
    case "question": {
      if (typeof value.text !== "string") {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      const composed = parseComposedRequest(value.composed, Number.POSITIVE_INFINITY)?.composed;
      if (composed && composed.kind !== "web-search" && composed.kind !== "update-citation")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      return { kind: "question", text: value.text.trim(), ...(composed && { composed }) };
    }
    case "selection":
      return parseSelection(value);
    case "note":
      return { kind: "note" };
    case "check":
      return { kind: "check" };
    case "deck-edit": {
      const slide = value.slide;
      if (typeof slide !== "number" || !Number.isInteger(slide) || slide < 1) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      const shapeId = said(value.shapeId);
      const shapeName = said(value.shapeName);
      const text = said(value.text);
      return {
        kind: "deck-edit",
        documentId: words(value.documentId),
        slide,
        ...(shapeId && { shapeId }),
        ...(shapeName && { shapeName }),
        ...(text && { text }),
        instruction: words(value.instruction),
      };
    }
    case "fix": {
      const given: unknown[] = Array.isArray(value.sentences) ? value.sentences : [];
      if (given.length === 0 || given.length > MAX_ASKED_SENTENCES) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      return { kind: "fix", sentences: given.map(parseSentence) };
    }
    default:
      throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
}

/** The line a Note's selection is handed over with, and the task that waits for the agent. */
function selectionTask(
  ask: AskedSelection,
  title: string,
  quote: string,
  how: string,
  say: Say,
): [line: string, task: string] {
  switch (ask.action) {
    case "explain":
      return [
        say("agents.ask.line.selection.explain", { title, quote }),
        say("agents.ask.selection.explain"),
      ];
    case "improve":
      return [
        say("agents.ask.line.selection.improve", { title, quote }),
        say("agents.ask.selection.improve", { how }),
      ];
    case "shorten":
      return [
        say("agents.ask.line.selection.shorten", { title, quote }),
        say("agents.ask.selection.shorten", { how }),
      ];
    case "translate":
      return ask.language
        ? [
            say("agents.ask.line.selection.translate", { title, quote, language: ask.language }),
            say("agents.ask.selection.translate", { language: ask.language, how }),
          ]
        : [
            say("agents.ask.line.selection.translateAny", { title, quote }),
            say("agents.ask.selection.translateAny", { how }),
          ];
    case "edit":
      return [
        say("agents.ask.line.selection.edit", {
          title,
          quote,
          instruction: ask.instruction ?? "",
        }).trimEnd(),
        say("agents.ask.selection.edit", { how }),
      ];
    case "ask":
      throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
}

/** The most of a selection one request carries, shared with the Note input limit (#822). */
const MAX_ASKED_SELECTION = MAX_NOTE_ASK_CHARS;

const said = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== ""
    ? value.trim().slice(0, MAX_ASKED_SELECTION)
    : undefined;

const page = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;

function parseSelection(value: Record<string, unknown>): AskedSelection {
  const action = SELECTION_ACTIONS.find((each) => each === value.action);
  const text = words(value.text);
  const documentId = value.documentId === undefined ? undefined : words(value.documentId);
  // A Document's words are asked about; a Note's are explained or changed in place.
  if (!action || (documentId === undefined) === (action === "ask")) {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  if ([...text].length > MAX_ASKED_SELECTION) {
    throw new InvalidInputError({ key: "error.agent.selectionTooLong" });
  }
  const language = action === "translate" ? said(value.language) : undefined;
  const instruction = action === "edit" ? said(value.instruction) : undefined;
  const blockIds = documentId === undefined ? parseSelectionBlockIds(value.blockIds) : undefined;
  return {
    kind: "selection",
    action,
    text,
    ...(blockIds && { blockIds }),
    ...(language && { language }),
    ...(instruction && { instruction }),
    ...(documentId !== undefined && {
      documentId,
      pageFrom: page(value.pageFrom),
      pageTo: page(value.pageTo),
      location: parseLocation(value.location),
    }),
  };
}

function parseSentence(value: unknown): AskedSentence {
  const verdict = isRecord(value) ? ASK_VERDICTS.find((each) => each === value.verdict) : undefined;
  if (!isRecord(value) || !verdict) throw new InvalidInputError({ key: "error.agent.askRequest" });
  const checkId = typeof value.checkId === "string" && value.checkId !== "" ? value.checkId : null;
  const quote =
    typeof value.quote === "string" && value.quote.trim() !== ""
      ? value.quote.trim().slice(0, MAX_ASKED_QUOTE)
      : null;
  return {
    sentence: words(value.sentence),
    verdict,
    ...(checkId && { checkId }),
    ...(quote && { quote }),
  };
}

/** The ask as the core reads it: what the User looks at is none, never absent. */
interface ParsedInput {
  pairingId: string;
  mindId: string | null;
  ask: AgentAsk;
  onScreen: string[];
  scope: SearchScope | null;
  openChat: boolean;
}

function parseInput(input: unknown): ParsedInput {
  if (!isRecord(input)) throw new InvalidInputError({ key: "error.agent.askRequest" });
  const mindId = input.mindId === null ? null : words(input.mindId);
  return {
    pairingId: words(input.pairingId),
    mindId,
    ask: parseAsk(input.ask),
    onScreen: Array.isArray(input.onScreen)
      ? input.onScreen.filter((id): id is string => typeof id === "string" && id !== "")
      : [],
    scope: parseSearchScope(input.scope),
    openChat: input.openChat === true,
  };
}

export function createAgentAsk(options: AgentAskOptions) {
  /** What the User looks at, asking in `mindId`, that this agent can read now, named as it is now. */
  const lookingAt = (
    pairingId: string,
    mindId: string | null,
    onScreen: readonly string[],
    scope: SearchScope | null,
  ): Looking => {
    const readable = options.reads(
      pairingId,
      {
        folderIds: scope?.folderIds ?? [],
        documentIds: [...onScreen, ...(scope?.documentIds ?? [])],
      },
      mindId,
    );
    const named = (
      kind: "folder" | "document",
      ids: readonly string[],
      within: readonly string[],
    ) =>
      ids.flatMap((id) => {
        const name = within.includes(id) ? options.nameOf(kind, id) : null;
        return name === null ? [] : [{ id, name }];
      });
    // The scope is told whole, as far as the agent reads it: a Document open and in the scope is
    // named in both, which is true of both.
    return {
      open: named("document", [...new Set(onScreen)], readable.documentIds),
      folders: named("folder", scope?.folderIds ?? [], readable.folderIds),
      documents: named("document", scope?.documentIds ?? [], readable.documentIds),
    };
  };

  /**
   * Words the User selected, and what to do with them (#3612): the line names the Note or the
   * Document and quotes the words' start; the words whole, and the task, wait for the agent. A
   * change waits for the User as any of the agent's does; an agent that may not change the Note
   * is asked for the new words in its reply instead.
   */
  function selectionRequest(
    pairing: AgentPairing,
    note: { title: string; mindId: string } | null,
    ask: AskedSelection,
    looking?: Looking,
  ): AgentRequestText {
    const { say } = options;
    // The line's quote ends inside the line's own sentence, not on a full stop of its own.
    const quote = quotedName(shortQuote(ask.text).replace(/[.。]$/u, ""));
    const scopeFolders = looking?.folders.map((each) => each.id) ?? [];
    const scopeDocuments = looking?.documents.map((each) => each.id) ?? [];
    if (ask.documentId !== undefined) {
      const name = options.nameOf("document", ask.documentId);
      if (name === null) throw new NotFoundError({ key: "error.agent.cantAskDocument" });
      const where = agentCitedLocation(
        {
          location: ask.location ?? null,
          pageFrom: ask.pageFrom ?? null,
          pageTo: ask.pageTo ?? null,
        },
        say,
      );
      const prefix = say("agents.ask.request.selectionDocument", {
        where: where ? say("agents.ask.request.selection.where", { where }) : "",
        selection: "",
      });
      return {
        line: say("agents.ask.line.selection.ask", { document: quotedName(name), quote }),
        request: `${prefix}${ask.text}`,
        named: {
          open: [ask.documentId],
          folders: scopeFolders,
          documents: scopeDocuments,
          selectionStart: prefix.length,
        },
        sentences: [],
      };
    }
    if (note === null) throw new InvalidInputError({ key: "error.agent.askRequest" });
    const title = quotedName(note.title);
    const how = say(
      pairing.propose ? "agents.ask.selection.propose" : "agents.ask.selection.reply",
    );
    const [line, task] = selectionTask(ask, title, quote, how, say);
    const waitingNote = waitingSelectionForAsk(options.mindBlocks, note.mindId, ask.blockIds, say);
    const prefix = say("agents.ask.request.selection", {
      title,
      mindId: note.mindId,
      selection: "",
      task: waitingNote ? `${task}\n\n${waitingNote}` : task,
    });
    return {
      line,
      request: `${prefix}${ask.text}`,
      named: {
        open: looking?.open.map((each) => each.id) ?? [],
        folders: scopeFolders,
        documents: scopeDocuments,
        selectionStart: prefix.length,
      },
      sentences: [],
    };
  }

  return {
    async ask(input: unknown): Promise<AskAgentResult> {
      const { pairingId, mindId, ask, onScreen, scope, openChat } = parseInput(input);
      const documentId =
        ask.kind === "selection" || ask.kind === "deck-edit" ? ask.documentId : undefined;
      const pairing = options.askable(mindId, documentId).find((each) => each.id === pairingId);
      if (!pairing)
        throw new NotFoundError({
          key: documentId !== undefined ? "error.agent.cantAskDocument" : "error.agent.cantAsk",
        });
      const mind = mindId === null ? undefined : options.mind(mindId);
      const note = mind
        ? { title: mindName(mind) || options.say("mind.untitled"), mindId: mind.id }
        : null;
      const transcriptId =
        ask.kind === "meeting" && note
          ? options.meetingTranscript(ask.meetingId, note.mindId)
          : null;
      const canReadMeeting = () =>
        transcriptId !== null &&
        options.askable(mindId, transcriptId).find((each) => each.id === pairingId);
      let meetingPairing = transcriptId ? canReadMeeting() : null;
      if (transcriptId && !meetingPairing) {
        throw new NotFoundError({ key: "error.agent.meetingUnavailable" });
      }
      const writeupResult =
        ask.kind === "meeting" && note && transcriptId
          ? await options.meetingWriteup?.(ask.meetingId, note.mindId, ask.templateId)
          : null;
      const writeup = writeupResult && "text" in writeupResult ? writeupResult.text : null;
      const templateFallback = writeupResult != null && "fallback" in writeupResult;
      if (ask.kind === "meeting" && note && transcriptId) {
        meetingPairing = canReadMeeting();
        if (
          !meetingPairing ||
          options.meetingTranscript(ask.meetingId, note.mindId) !== transcriptId
        ) {
          throw new NotFoundError({ key: "error.agent.meetingUnavailable" });
        }
      }
      const looking =
        ask.kind === "question" || ask.kind === "selection"
          ? lookingAt(pairingId, mindId, onScreen, scope)
          : undefined;
      if (documentId !== undefined && mindId !== null)
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      const gatedAsk = ask;
      const render = (current: AgentAsk): AgentRequestText =>
        current.kind === "selection"
          ? selectionRequest(pairing, note, current, looking)
          : current.kind === "deck-edit"
            ? buildDeckEditRequest(current, options.nameOf, options.say)
            : agentRequest(
                note,
                current,
                options.say,
                transcriptId && meetingPairing
                  ? { transcriptId, propose: meetingPairing.propose, writeup }
                  : undefined,
                note ? options.handedFile(note.mindId) : null,
                looking,
                note && current.kind === "fix" ? options.whereIn(note.mindId) : undefined,
              );
      let rendered = render(gatedAsk);
      let link = openChat
        ? null
        : promptLinkFor(
            pairing.client,
            gatedAsk.kind === "question" && gatedAsk.composed ? "" : rendered.line,
          );
      await refuseNotInstalled(options, pairing, link);
      if (gatedAsk.kind === "question" && gatedAsk.composed) {
        if (note && !options.sentenceGateFor)
          throw new InvalidInputError({ key: "error.agent.askRequest" });
        const safe = note
          ? options.sentenceGateFor?.(pairing.id, note.mindId, [
              { sentence: gatedAsk.composed.sentence, verdict: "not-found" },
            ])[0]
          : { sentence: gatedAsk.composed.sentence };
        if (!safe) throw new InvalidInputError({ key: "error.agent.askRequest" });
        const composed = parseComposedRequest(
          { ...gatedAsk.composed, sentence: safe.sentence },
          Number.POSITIVE_INFINITY,
          (documentId) =>
            !documentId
              ? false
              : note
                ? options.allowDocumentQuote?.(pairing.id, note.mindId, documentId) === true
                : options
                    .reads(pairing.id, { folderIds: [], documentIds: [documentId] }, null)
                    .documentIds.includes(documentId),
        );
        if (!composed || composed.quoteBlocked)
          throw new InvalidInputError({
            key: "error.noteAsk.documentNotShared",
            values: { agent: pairing.name },
          });
        rendered = render({ ...gatedAsk, text: composed.words });
        link = openChat ? null : promptLinkFor(pairing.client, rendered.line);
      }
      const { line, request, named, sentences } = rendered;
      // Kept before the link opens: the User can send the line the moment the agent's app shows it.
      if (request !== null || named !== undefined) {
        options.keepRequest({
          pairingId,
          mindId: note?.mindId ?? null,
          title:
            note?.title ??
            looking?.open[0]?.name ??
            (documentId === undefined ? null : options.nameOf("document", documentId)) ??
            "",
          sentences,
          text: request ?? "",
          named: named ?? null,
        });
      }
      if (ask.kind === "check" && note) options.askedToCheck(pairingId, note.mindId);
      const fallback = templateFallback ? { templateFallback: true as const } : {};
      // For the chat the User has open: copied, never typed into a new chat (#3588).
      if (openChat) return { kind: "copy", text: line, ...fallback };
      if (await openedInApp(options, pairing, link)) return { kind: "opened", ...fallback };
      return { kind: "copy", text: line, ...fallback };
    },
    /** See `CoreApi.frontAgent`. */
    async front(pairingId: unknown): Promise<boolean> {
      const pairing = options.askable(null).find((each) => each.id === pairingId);
      const link = pairing ? frontLinkFor(pairing.client) : null;
      if (!pairing || !link || !options.openLink) return false;
      try {
        await options.openLink(link);
        return true;
      } catch (error) {
        options.log.warn("agents.askFrontUnopened", {
          client: pairing.client ?? "other",
          error: error instanceof Error ? error.name : "unknown",
        });
        return false;
      }
    },
  };
}
