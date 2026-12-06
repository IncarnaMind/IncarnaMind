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
import { citedLocation } from "../../shared/citations";
import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import { parseLocation } from "../../shared/locations";
import { mindName, quotedName, quoteOf as shortQuote } from "../../shared/naming";
import type { Logger } from "../adapters";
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
  NOT_IN_A_FOLDER_ID,
  type OrganizeTarget,
  SELECTION_ACTIONS,
  type SearchScope,
} from "../api";
import { InvalidInputError, isRecord, NotFoundError } from "../errors";
import { parseSearchScope } from "../scope";
import { frontLinkFor, promptLinkFor } from "./clients";
import type { RequestFixQuote, RequestNamed } from "./requests";

type Say = (key: MessageKey, params?: MessageParams) => string;

export interface AgentAskOptions {
  /** The agents the User can ask about this Note now (`createAgents().askable`). */
  askable(mindId: string | null, documentId?: string): AgentPairing[];
  /** Of these Folders and Documents, those the pairing can read asked in `mindId` now (`createAgents().reads`). */
  reads(pairingId: string, ids: Ids, mindId?: string | null): Ids;
  /** A Folder's or a Document's name now; null when it is gone. */
  nameOf(kind: "folder" | "document", id: string): string | null;
  /** A Note, or a file's check (`file:<id>`, #4170) named as one; undefined for none. */
  mind(mindId: string): Mind | undefined;
  meetingTranscript(meetingId: string, mindId: string): string | null;
  meetingWriteup?(meetingId: string, mindId: string): Promise<string | null>;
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
  /**
   * The file an outside agent handed over that the Note checks (#3412), with where in it the check
   * a fix names is; null for a Note that checks none.
   */
  handedFile(mindId: string): HandedFileAsked | null;
  /** Whether a fix request's quote may be sent to `pairingId` for `mindId` under walls and reach (#4059). */
  allowFixQuote?(pairingId: string, mindId: string, sentence: AskedSentence): boolean;
  /** Opens a link in the agent's app; null where this copy of IncarnaMind can't. */
  openLink: ((url: string) => Promise<void>) | null;
  say: Say;
  log: Logger;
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
  /** Where in the file the claim a check result is on stands ("slide 4"); null when unknown. */
  whereOf(checkId: string | null): string | null;
}

/** A request to the User's AI: the line they send, and what waits for the agent (null: nothing). */
export interface AgentRequestText {
  line: string;
  request: string | null;
  /** What the request names by id, whose names are put in its text when the agent reads it (#3533). */
  named?: RequestNamed;
  sentences: AgentRequest["sentences"];
}

const verdictOf = (asked: AskedSentence, say: Say) => say(`agents.ask.verdict.${asked.verdict}`);

/** What the Documents say instead, for a sentence its check found a quote against (#3383). */
const quoteOf = (asked: AskedSentence, say: Say) =>
  asked.quote ? say("agents.ask.request.quote", { quote: quotedName(asked.quote) }) : "";

/** Renders a fix request while recording each embedded quote's exact span in `request` (#4059). */
function renderFixWithQuotes(
  askedSentences: readonly AskedSentence[],
  say: Say,
  build: (quoteSlot: (each: AskedSentence, index: number) => string) => string,
): { request: string; named?: RequestNamed } {
  let tag = "\uE000FQ";
  while (
    askedSentences.some(
      (each) => each.sentence.includes(tag) || (each.quote?.includes(tag) ?? false),
    )
  ) {
    tag += "X";
  }
  const slot = (index: number) => `${tag}:${index}\uE001`;
  let request = build((each, index) => (each.quote ? slot(index) : ""));
  const fixQuotes: RequestFixQuote[] = [];
  for (let index = 0; index < askedSentences.length; index += 1) {
    const each = askedSentences[index];
    if (!each?.quote) continue;
    const token = slot(index);
    const at = request.indexOf(token);
    if (at === -1) continue;
    const rendered = quoteOf(each, say);
    request = `${request.slice(0, at)}${rendered}${request.slice(at + token.length)}`;
    if (rendered !== "") {
      fixQuotes.push({ start: at, end: at + rendered.length, sentence: each });
    }
  }
  return {
    request,
    ...(fixQuotes.length > 0 && {
      named: { open: [], folders: [], documents: [], fixQuotes },
    }),
  };
}

/** The line the User sends, and the request that waits: the Note named by its title, and its id in the request. */
export function agentRequest(
  note: { title: string; mindId: string } | null,
  ask: Exclude<AgentAsk, { kind: "organize" | "selection" | "deck-edit" }>,
  say: Say,
  meeting?: { transcriptId: string; propose: boolean; writeup?: string | null },
  file?: HandedFileAsked | null,
  looking: Looking = NOTHING_IN_SIGHT,
): AgentRequestText {
  if (ask.kind === "question" && note === null) {
    return questionRequest(null, ask.text, looking, say);
  }
  if (note === null) throw new InvalidInputError({ key: "error.agent.askRequest" });
  const title = quotedName(note.title);
  const named = { title, mindId: note.mindId };
  if (file && (ask.kind === "fix" || ask.kind === "note" || ask.kind === "question")) {
    return fileRequest(file, note.mindId, ask, say);
  }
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
        line: say("agents.ask.line.check", { title }),
        request: say("agents.ask.request.check", named),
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
      const [only] = ask.sentences;
      if (only && ask.sentences.length === 1) {
        const rendered = renderFixWithQuotes(ask.sentences, say, (quoteSlot) =>
          say("agents.ask.request.fix", {
            ...named,
            sentence: quotedName(only.sentence),
            verdict: verdictOf(only, say),
            quote: quoteSlot(only, 0),
          }),
        );
        return {
          line: say("agents.ask.line.fix", { title }),
          ...rendered,
          sentences,
        };
      }
      const rendered = renderFixWithQuotes(ask.sentences, say, (quoteSlot) =>
        say("agents.ask.request.fixAll", {
          ...named,
          count: ask.sentences.length,
          sentences: ask.sentences
            .map((each, at) =>
              say("agents.ask.request.fixAll.item", {
                n: at + 1,
                sentence: quotedName(each.sentence),
                verdict: verdictOf(each, say),
                quote: quoteSlot(each, at),
              }),
            )
            .join("\n"),
        }),
      );
      return {
        line: say("agents.ask.line.fixAll", { title, count: ask.sentences.length }),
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
  const whereOf = (asked: AskedSentence) => {
    const where = file.whereOf(asked.checkId ?? null);
    return where ? say("agents.ask.request.fixFile.where", { where }) : "";
  };
  const [only] = ask.sentences;
  if (only && ask.sentences.length === 1) {
    const rendered = renderFixWithQuotes(ask.sentences, say, (quoteSlot) =>
      say(words.fix, {
        ...named,
        where: whereOf(only),
        sentence: quotedName(only.sentence),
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
  const rendered = renderFixWithQuotes(ask.sentences, say, (quoteSlot) =>
    say(words.fixAll, {
      ...named,
      count: ask.sentences.length,
      sentences: ask.sentences
        .map((each, at) =>
          say("agents.ask.request.fixFile.item", {
            n: at + 1,
            where: whereOf(each),
            sentence: quotedName(each.sentence),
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

function organizeTarget(value: unknown): OrganizeTarget {
  if (isRecord(value)) {
    if ("folderId" in value && !("ids" in value)) return { folderId: words(value.folderId) };
    if (!("folderId" in value)) {
      if (value.ids === null) return { ids: null };
      if (Array.isArray(value.ids) && value.ids.length > 0) {
        return { ids: [...new Set(value.ids.map(words))] };
      }
    }
  }
  throw new InvalidInputError({ key: "error.agent.askRequest" });
}

function parseAsk(value: unknown): AgentAsk {
  if (!isRecord(value)) throw new InvalidInputError({ key: "error.agent.askRequest" });
  switch (value.kind) {
    case "organize":
      return { kind: "organize", target: organizeTarget(value.target) };
    case "meeting":
      return { kind: "meeting", meetingId: words(value.meetingId) };
    case "question":
      if (typeof value.text !== "string") {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      return { kind: "question", text: value.text.trim() };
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

/** The most of a selection one request carries, in characters: a long section, not a whole report. */
const MAX_ASKED_SELECTION = 20_000;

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
  return {
    kind: "selection",
    action,
    text,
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

  function canOrganize(pairing: AgentPairing, target: OrganizeTarget): boolean {
    if ("ids" in target && target.ids !== null) {
      const readable = options.reads(pairing.id, { folderIds: [], documentIds: target.ids });
      return readable.documentIds.length === target.ids.length;
    }
    const folder = "folderId" in target ? target.folderId : NOT_IN_A_FOLDER_ID;
    return options
      .reads(pairing.id, { folderIds: [folder], documentIds: [] })
      .folderIds.includes(folder);
  }

  function sortingRequest(pairing: AgentPairing, target: OrganizeTarget): AgentRequestText {
    if (!canOrganize(pairing, target)) throw new NotFoundError({ key: "error.agent.cantOrganize" });
    return {
      line: options.say("agents.ask.line.organize"),
      request: null,
      named: {
        organize: "folderId" in target ? "folder" : target.ids === null ? "loose" : "selected",
        open: [],
        folders: "folderId" in target ? [target.folderId] : [],
        documents: "ids" in target && target.ids !== null ? [...target.ids] : [],
      },
      sentences: [],
    };
  }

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
      const where = citedLocation(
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
    const prefix = say("agents.ask.request.selection", {
      title,
      mindId: note.mindId,
      selection: "",
      task,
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
    forOrganize(input: unknown) {
      const target = organizeTarget(input);
      const agents = options.askable(null);
      return {
        eligible: agents.filter((agent) => canOrganize(agent, target)),
        connected: agents.length > 0,
      };
    },
    async ask(input: unknown): Promise<AskAgentResult> {
      const { pairingId, mindId, ask, onScreen, scope, openChat } = parseInput(input);
      const documentId =
        ask.kind === "selection" || ask.kind === "deck-edit" ? ask.documentId : undefined;
      const pairing = options.askable(mindId, documentId).find((each) => each.id === pairingId);
      if (!pairing)
        throw new NotFoundError({
          key:
            ask.kind === "organize"
              ? "error.agent.cantOrganize"
              : documentId !== undefined
                ? "error.agent.cantAskDocument"
                : "error.agent.cantAsk",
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
      const writeup =
        ask.kind === "meeting" && note && transcriptId
          ? await options.meetingWriteup?.(ask.meetingId, note.mindId)
          : null;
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
      if ((ask.kind === "organize" || documentId !== undefined) && mindId !== null)
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      const deckEditRequest = (edit: Extract<AgentAsk, { kind: "deck-edit" }>) => {
        const name = options.nameOf("document", edit.documentId);
        if (!name) throw new NotFoundError({ key: "error.document.notFound" });
        const target = edit.shapeId
          ? edit.shapeName
            ? options.say("agents.ask.deckEdit.targetNamed", {
                slide: edit.slide,
                shapeId: edit.shapeId,
                shape: edit.shapeName,
              })
            : options.say("agents.ask.deckEdit.targetShape", {
                slide: edit.slide,
                shapeId: edit.shapeId,
              })
          : options.say("agents.ask.deckEdit.targetSlide", { slide: edit.slide });
        const line = options.say("agents.ask.line.deckEdit", {
          title: quotedName(name),
          slide: edit.slide,
          instruction: edit.instruction,
        });
        const rules = [
          options.say("agents.ask.deckEdit.deck", { name, id: edit.documentId }),
          options.say("agents.ask.deckEdit.target", { target }),
          options.say("agents.ask.deckEdit.rule"),
        ].join("\n\n");
        const instruction = options.say("agents.ask.deckEdit.request", {
          instruction: edit.instruction,
        });
        const current = edit.text
          ? options.say("agents.ask.deckEdit.currentText", { text: edit.text })
          : "";
        const withInstruction = `${rules}\n\n${instruction}`;
        const fullText = current ? `${withInstruction}\n\n${current}` : withInstruction;
        return {
          line,
          request: fullText,
          named: {
            open: [edit.documentId],
            documents: [edit.documentId],
            folders: [],
            instructionStart: rules.length + 2,
            ...(current !== "" && { selectionStart: withInstruction.length + 2 }),
          } as RequestNamed,
          sentences: [] as { sentence: string; checkId: string | null }[],
        };
      };
      const gatedAsk =
        ask.kind === "fix" && note !== null && options.allowFixQuote
          ? {
              ...ask,
              sentences: ask.sentences.map((each) =>
                each.quote && !options.allowFixQuote?.(pairing.id, note.mindId, each)
                  ? {
                      sentence: each.sentence,
                      verdict: each.verdict,
                      ...(each.checkId && { checkId: each.checkId }),
                    }
                  : each,
              ),
            }
          : ask;
      const { line, request, named, sentences } =
        gatedAsk.kind === "organize"
          ? sortingRequest(pairing, gatedAsk.target)
          : gatedAsk.kind === "selection"
            ? selectionRequest(pairing, note, gatedAsk, looking)
            : gatedAsk.kind === "deck-edit"
              ? deckEditRequest(gatedAsk)
              : agentRequest(
                  note,
                  gatedAsk,
                  options.say,
                  transcriptId && meetingPairing
                    ? { transcriptId, propose: meetingPairing.propose, writeup }
                    : undefined,
                  note ? options.handedFile(note.mindId) : null,
                  looking,
                );
      // Kept before the link opens: the User can send the line the moment the agent's app shows it.
      if (request !== null || named !== undefined) {
        options.keepRequest({
          pairingId,
          mindId: note?.mindId ?? null,
          title:
            ask.kind === "organize"
              ? options.say("library.classify")
              : (note?.title ??
                looking?.open[0]?.name ??
                (documentId === undefined ? null : options.nameOf("document", documentId)) ??
                ""),
          sentences,
          text: request ?? "",
          named: named ?? null,
        });
      }
      if (ask.kind === "check" && note) options.askedToCheck(pairingId, note.mindId);
      // For the chat the User has open: copied, never typed into a new chat (#3588).
      if (openChat) return { kind: "copy", text: line };
      const link = promptLinkFor(pairing.client, line);
      if (link && options.openLink) {
        try {
          await options.openLink(link);
          return { kind: "opened" };
        } catch (error) {
          // No app on this computer took the link, as before the agent's first session: copied.
          options.log.warn("agents.askLinkUnopened", {
            client: pairing.client ?? "other",
            error: error instanceof Error ? error.name : "unknown",
          });
        }
      }
      return { kind: "copy", text: line };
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
