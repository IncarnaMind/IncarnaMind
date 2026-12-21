import type { ErrorWording } from "../errors";
import type { CopilotSignInErrorKind, CopilotStatus, SignInRouteProblem } from "./accounts";
import type {
  EmbeddingProvider,
  EmbeddingRebuild,
  Money,
  ProviderErrorKind,
  TooLongPart,
} from "./providers";

export type CopilotSignInResult =
  | { ok: true; status: CopilotStatus }
  | { ok: false; error: { kind: CopilotSignInErrorKind; message: string } };

/**
 * How API keys are protected on this device.
 * - "os": encrypted with a key held by the OS secret store.
 * - "plain-text": Linux with no keyring running (safeStorage's "basic_text"
 *   backend). Keys would be stored effectively in plain text.
 * - "unavailable": keys can't be encrypted at all.
 */
export type SecretProtection = "os" | "plain-text" | "unavailable";

export interface SecretStorageStatus {
  protection: SecretProtection;
  /** The User accepted storing keys without keyring protection on this device. */
  plainTextAccepted: boolean;
  /** Whether keys can be saved now. */
  canSave: boolean;
}

export type OllamaStatus =
  | {
      running: false;
      /**
       * Nothing can be said: the probe didn't answer within its time. It may well run, slowly;
       * only a refused address means it doesn't.
       */
      unknown?: true;
      baseUrl: string;
      /** Whether `openOllama` can open its app: false too where this computer can't tell. */
      installed: boolean;
      recommendedModel: string;
    }
  | {
      running: true;
      baseUrl: string;
      /** Models already pulled that run on this computer, e.g. "qwen3:4b". */
      models: string[];
      /** Cloud models Ollama lists (e.g. "gpt-oss:120b-cloud"): they run on ollama.com, so they are never offered as local. */
      cloudModels: string[];
      /** The model one click pulls and selects. */
      recommendedModel: string;
    };

/** What runs at a local preset's address: `address` is its host and port, `models` the language models it lists. */
export type LocalServerStatus =
  | { running: false; address: string }
  | { running: true; address: string; models: string[] };

export interface DetectLocalServerInput {
  catalogId: string;
  apiKey?: string;
  /** A host and port; the preset's default when left out. */
  address?: string;
}

export interface SelectOllamaInput {
  /** Defaults to Ollama's local port. */
  baseUrl?: string;
  /** Defaults to the recommended model. */
  model?: string;
  /**
   * "Also keep everything on this computer": Local mode is turned on or off
   * to match. Left out, Local mode stays as it was.
   */
  localOnly?: boolean;
  /** As `SaveChatProviderInput.keepDefault`. */
  keepDefault?: boolean;
}

export interface OllamaPullProgress {
  model: string;
  /** Ollama's status line, e.g. "pulling manifest" or "success". */
  status: string;
  /** Bytes of the current layer, when Ollama reports them. */
  completed: number | null;
  total: number | null;
}

export interface ProviderError {
  kind: ProviderErrorKind;
  /** The provider's own message, for details. */
  message: string;
  /** The provider's HTTP status, when it gave one, for the log. */
  status?: number;
  /** The message as a key of the dictionary, when the core worded it, to say in the interface language. */
  wording?: ErrorWording;
  /**
   * "plan-limit": when the plan's limit resets (ISO 8601), when the provider says.
   * "rate-limit" on a Document waiting to be tagged: when Tagging resumes.
   */
  resetsAt?: string;
  /** A sign-in route's request (a Claude account, Copilot): which of its problems it is, for its own line. */
  signInRoute?: SignInRouteProblem;
  /** "too-long": the part too long for the window, when it isn't the Question (#3045). */
  tooLong?: TooLongPart;
  /**
   * "cost-cap" from a Run's own budget rather than the monthly cap (#1554): that budget, and what
   * the Run had spent when it stopped.
   */
  budget?: { most: Money; spent: Money };
}

export type EmbeddingConnectionTestResult =
  /** The model made a vector of this many numbers. */
  { ok: true; dimensions: number } | { ok: false; error: ProviderError };

/** Document search's embedding model on this device, and local mode. */
export interface EmbeddingSettings {
  provider: EmbeddingProvider;
  /**
   * "Keep everything on this computer": only embedding providers on this
   * computer can be chosen, and search results aren't reranked by a cloud
   * service. Turned on in Settings, or by choosing local models with one
   * click (`selectOllama`, when the User asks for it).
   */
  localOnly: boolean;
  /** Set while Documents are embedded again after a switch. */
  rebuild: EmbeddingRebuild | null;
  /**
   * Why the provider can't embed right now, e.g. its key was refused or the
   * User declined sending it data; null when it can. Documents wait
   * ("waiting-for-model") until `retryEmbedding`, and search finds Passages by
   * their words meanwhile. The built-in model reports its download in
   * `getEmbeddingModel` instead.
   */
  error: ProviderError | null;
}

export type ConnectionTestResult = { ok: true } | { ok: false; error: ProviderError };

/** `step` says which request failed: the model list, or the one word from `modelId`. */
export type ProviderTestResult =
  | { ok: true; modelId: string; ms: number }
  | { ok: false; step: "list" | "answer"; modelId: string | null; error: ProviderError };

/**
 * Kinds of data a flow can send. The UI describes each one
 * (`consent.data.<kind>`). Later tickets add theirs.
 */
export const dataKinds = [
  "blocks",
  "passages",
  "tool-arguments",
  "document-text",
  "queries",
  "writing",
  "writing-passages",
  "identifiers",
  "search-terms",
  "work-ids",
  "provider-key",
  "selection",
  "scoped-passages",
  "scoped-minds",
  "answers",
  "web-searches",
  "verified-document",
  "references",
  "meeting-audio",
  "meeting-words",
  "document-names",
  "other-minds",
  "live-transcript",
  "pictures",
  "analysis-results",
  "source-quotes",
  "note-catalogue",
  "watched-sentences",
  "calendar-request",
  "checked-sentences",
  "worked-figures",
  "library-counts",
  "note-requests",
  "installer-request",
  "own-ai-context",
] as const;

export type DataKind = (typeof dataKinds)[number];

/**
 * External data flows. The UI names each one (`consent.flow.<id>`). Later tickets add theirs.
 * - "chat": Questions, to the chat provider they are asked with.
 * - "connectors": the arguments of the Tool calls an Answer makes, to the
 *   Connector it calls: one service per local Connector (it runs on this
 *   computer but can reach the internet itself), and one per server origin
 *   for remote ones, e.g. "https://mcp.example.com".
 * - "embeddings": every Document's text and every search query, to a cloud
 *   embedding provider, when the User chose one instead of the built-in model.
 * - "rerank": each search query and its candidate Passages, to Cohere or
 *   Voyage, when a rerank key is set up. The built-in reranking model sends
 *   nothing: with it, the flow has no service.
 * - "suggestions": while the User has suggestions on, the paragraph they are
 *   writing and up to 8 Passages that match it, to the default chat model's
 *   provider, at a pause at the paragraph's end (#282).
 * - "reference-lookup": a Document's DOI to Crossref, or its arXiv id to
 *   arXiv, when the User asks Look up to fill its reference record (#286).
 *   Nothing else: no file, text or name. None in local mode.
 * - "reference-check": each entry of a Mind's reference list, as written,
 *   to Crossref, then to OpenAlex when Crossref has no record of it or one
 *   that differs, and an arXiv number to arXiv, when the User checks the
 *   list's references. Nothing else of the Mind. None in local mode.
 * - "find-sources": what the User (or an Answer, for them) searches for, with
 *   its filters, to each Source provider searched, and the identifier of a
 *   work they add, to the provider that gives its full text or record (#296).
 *   Nothing from their Documents or Minds. Asked once per provider; none in
 *   local mode.
 * - "edits": when the User asks Edit with AI (#93), the text they selected
 *   and the paragraphs it is in, to the chat model's provider. None in local mode.
 * - "checks": when the User asks Check against Documents (#96), each sentence
 *   they selected, with its paragraph and what it cites, and the Passages the
 *   check's searches find, to the chat model's provider;
 *   when they verify a document (#97), its sentences, to find its claims, then
 *   each claim with its paragraph and the Passages found, and once more the
 *   claims alone, numbered with their pages, for its brief (#3277). None in local mode.
 * - "agents": what an outside agent reads (#351), to that agent, which sends
 *   it on to the AI model it uses, out of IncarnaMind's sight: one service
 *   per pairing ("agent:<id>"), named as the User named the agent. Passages
 *   of the Documents in its Folders, those Folders' Minds, and the Answers it
 *   asks for. None in local mode.
 * - "web-search": what an Answer searches the web for, written by the model
 *   from the Question, to the provider of the model it is asked with, whose
 *   own web search runs it (#128). None in local mode.
 * - "transcription": a Meeting's audio while it records, other people's
 *   voices included, to the cloud transcription service the User chose in
 *   Settings › Meetings or on the first-meeting sheet (#141), with the
 *   meeting's words to know in that service's own field (#1031): the User's
 *   name, the names and other capitalised words in the meeting's Note,
 *   calendar event and Folder, and Words to know. Choosing it allows both; a
 *   route chosen before the words went sends them only once the User allows
 *   them. None in local mode.
 * - "calendars": the User's sign-in and which of their calendars and days to read, to Google
 *   Calendar or Microsoft 365, every few minutes while the app runs (#190). The events come back
 *   and stay on this computer. Connecting the account allows it; background work, which never
 *   asks; none in local mode. The Mac's own calendar is read on this computer and isn't a flow.
 * - "decision-checks": while Check this Note runs (#3118), every sentence of the Note alone, to
 *   sort it (#3334), then each sentence it checks, with its paragraph, and each Passage the
 *   check's search finds for it, with its Document's name and page, to the host of the decision
 *   model that reads first. Choosing the model, where its line
 *   says so, allows it; where one reads by default, the User's choice of that same service for
 *   their checks does (ADR-0022). None in local mode.
 */
export const dataFlowIds = [
  "chat",
  "embeddings",
  "rerank",
  "suggestions",
  "reference-lookup",
  "reference-check",
  "find-sources",
  "edits",
  "checks",
  "agents",
  "web-search",
  "transcription",
  "calendars",
  "decision-checks",
  "hosted-agents",
  "agent-install",
] as const;

export type DataFlowId = (typeof dataFlowIds)[number];

/**
 * The flows choosing the chat model's provider allows (ADR-0022): what runs
 * by itself, as the line above "Use this provider" says. That line is made from
 * this list, so a flow added here needs its words (`chosenFlowLines`).
 */
export const CHOSEN_PROVIDER_FLOWS = [
  "chat",
  "checks",
  "suggestions",
  "edits",
] as const satisfies readonly DataFlowId[];

export type ChosenProviderFlow = (typeof CHOSEN_PROVIDER_FLOWS)[number];

/** How a page number is written: Word's `decimal`, `lowerRoman`, `upperRoman`, `lowerLetter` and `upperLetter`. */
export type PageNumberFormat =
  | "decimal"
  | "lowerRoman"
  | "upperRoman"
  | "lowerLetter"
  | "upperLetter";

/** One run in a header or footer: text, a tab to a position the page sets, or a field that the page it is drawn on fills in. */
export type PageFurnitureRun =
  | { kind: "text"; text: string; bold?: true; italic?: true }
  | {
      kind: "field";
      /** The page's number, the pages in the document, or the pages in the section. */
      field: "PAGE" | "NUMPAGES" | "SECTIONPAGES";
      /** The field's own `\* roman`-style switch; null: the section's number format. */
      format: PageNumberFormat | null;
      bold?: true;
      italic?: true;
    }
  /** Word's absolute position tab (`w:ptab`): the text after it starts at the margin's left, centre or right. */
  | {
      kind: "alignedTab";
      align: "left" | "center" | "right";
      relativeTo: "margin" | "indent";
    };

/** A tab stop of a paragraph, from its style and itself as Word resolves them: `position` is from the text area's left edge, in twips. */
export interface PageTabStop {
  position: number;
  align: "left" | "center" | "right" | "decimal" | "bar";
  leader?: "dot" | "hyphen" | "underscore" | "heavy" | "middleDot";
}

export interface PageFurnitureParagraph {
  /** From the paragraph or its style, as Word resolves it. */
  align: "left" | "center" | "right" | "justify";
  runs: PageFurnitureRun[];
  /** Where the tabs ("\t") in the runs stop. Absent: none are set, so Word's default stops. */
  tabStops?: PageTabStop[];
  /** It is in a text box anchored in the paragraph before it, as a page number often is. */
  inTextBox?: true;
  /** It is a frame (`w:framePr`), which Word places beside the text, such as a page number at the margin: where is not read yet. */
  framed?: true;
}

/** A header or a footer: its paragraphs, tables flattened to their paragraphs, a text box's after the one it is anchored in. */
export interface PageFurniture {
  paragraphs: PageFurnitureParagraph[];
  /** How many pictures and shapes it holds that are not read yet (a logo): none is drawn. Absent: none. */
  pictures?: number;
}

/** A header or footer for each kind of page: most pages, the first, and the even ones. */
export interface PageFurnitureSet {
  default: PageFurniture | null;
  /** Used where the section has a different first page. */
  first: PageFurniture | null;
  /** Used where the document has different odd and even pages. */
  even: PageFurniture | null;
}

/** One section of a document's pages. Lengths are in twips (twentieths of a point, 1,440 to the inch). */
export interface PageSection {
  /**
   * The place ("w:sectPr#3") of the section break atom that ends it in the Mind,
   * as `WordAtomAttributes.source` has it; null for the last section, which ends with the document.
   */
  breakPlace: string | null;
  /** Where its first page starts: on a new page, on the same page, or on the next odd or even one. */
  start: "nextPage" | "continuous" | "evenPage" | "oddPage";
  width: number;
  height: number;
  /** From the box: landscape where it is wider than tall, as Word draws it, whatever `w:orient` says. */
  orientation: "portrait" | "landscape";
  margins: {
    top: number;
    right: number;
    bottom: number;
    left: number;
    gutter: number;
    /** From the page's top edge to its header, and from its bottom edge to its footer. */
    header: number;
    footer: number;
  };
  /** The first page has its own header and footer. */
  differentFirstPage: boolean;
  pageNumbers: {
    /** The number the section's first page takes; null: it carries on from the section before. */
    start: number | null;
    format: PageNumberFormat;
  };
  /** As this section has them: a header or footer the file doesn't give it is the section before's. */
  headers: PageFurnitureSet;
  footers: PageFurnitureSet;
}

/**
 * How a Mind's pages are set up, for Page view: what the Word file it was imported
 * from says, or, for a Mind that wasn't, the size and margins of the native export. Pages are
 * layout only: none of this is in the Mind's content, its sync or its Questions.
 */
export interface PageSetup {
  source: "word" | "native";
  /** Odd and even pages have different headers and footers. */
  oddAndEven: boolean;
  sections: PageSection[];
  /** The measurement unit the User's region uses ("in" or "cm"), for sizing tables and pictures. */
  unit?: "cm" | "in";
}
