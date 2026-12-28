import type { OwnAiScopeProblem } from "../agents/ownAiProblems";
import type { ChatModelChoice, ChatReadiness, RunStop } from "./accounts";
import type { AgentPairing } from "./agents";
import type { SearchScope } from "./comparison";
import type { ProviderError } from "./consent";
import type { ExcludedEvidence } from "./documents";
import type { ContradictionCheckOutcome, WaitingSentences } from "./mindChecks";
import type { NoteTurnLimit } from "./noteAsk";

/** A Document a check left out as "shared-text", as `ExcludedEvidence` names it. */
export type SharedTextDocument = Pick<ExcludedEvidence, "documentId" | "documentName">;

/**
 * Why a check IncarnaMind started on the User's own command-line AI (ADR-0032) didn't land: not
 * signed in, older than IncarnaMind needs, no answer to whether it is signed in, the plan's or
 * key's limit or the account's billing as the agent says, out of time, finished with no marks, a
 * hook or plugin an organization set, the Note out of its reach since, Local mode turned on or the
 * consent taken back since, or anything else.
 */
export type OwnAiCheckProblem =
  | "signed-out"
  | "git-bash"
  | "too-old"
  | "no-answer"
  | "plan-limit"
  | "billing"
  /** The User's organization has switched off its plans in the program (#4995). */
  | "org-plan-off"
  /** A request of a Note's conversation, or a check asked by its link, ran out of its time. */
  | "timeout"
  /** None of a background check's runs judged anything new for 15 minutes (#4232). */
  | "no-new-results"
  /** It got nowhere for three minutes, sending nothing or only that it was alive, and was stopped. */
  | "stalled"
  /** Condensing its conversation so far didn't finish in ten minutes. */
  | "compaction"
  | "no-marks"
  | "isolation"
  | "access"
  /** The Note is checked against Documents outside the Folders shared with this agent (#3819). */
  | "beyond-reach"
  | OwnAiScopeProblem
  | "local-mode"
  | "taken-back"
  /** It showed something other than its words, its reasoning and the check's Tools, and was stopped. */
  | "outside"
  /** A line of what it printed couldn't be read, and it was stopped. */
  | "unreadable"
  /** Its service ended the request with an error it didn't name: a sign-in or a plan's limit, say. */
  | "service"
  /** It couldn't connect: its program said so, or named no cause while the computer was offline. */
  | "offline"
  /** The network answers with a certificate the program doesn't trust: trying again never helps. */
  | "certificate"
  /** The model's safety rules stopped it from judging some of the text: another program may. */
  | "safety"
  /** A check report was refused twice for the same reason and stopped (#3961). */
  | "refused"
  /** Evidence for one or more sentences couldn't be kept while the other marks stood (#3961). */
  | "evidence-unkept"
  /** The disk is full, so nothing more it found could be kept, and it was stopped. */
  | "disk-full"
  /** Some marks landed, and a repeated refusal left other sentences not checked (#3961). */
  | "partly-checked"
  /** The note or task changed before results landed (#3961). */
  | "changed"
  /** It printed more of one request than IncarnaMind keeps, and was stopped (#3955). */
  | "too-much"
  /** The agent never finished connecting to IncarnaMind's Tools before the check started (#4049). */
  | "tools-unavailable"
  /** This version of the agent doesn't run sealed background checks here (Note conversations still work; #4049). */
  | "check-unsupported"
  /** Managed system settings on this computer limit this program to Note conversations only (#4049). */
  | "managed-settings"
  | "settings-unreadable"
  | "settings-invalid"
  | "bad-config"
  | "missing"
  /** The program is on disk, but its version or status probe failed (#4260). */
  | "unreachable"
  /** The Note was written by a newer IncarnaMind and cannot be marked (#4392). */
  | "newer-version"
  | "failed";

/** What the program itself said of a problem (#4995): for the screen, never kept or logged. */
export interface OwnAiCheckSaid {
  /** For "plan-limit": whose limit it is and when it resets, as far as the program said. */
  limit?: NoteTurnLimit;
  /** Its own sentence, cleaned by the host, for a problem with no words of ours. */
  said?: string;
}

/** A check on the User's own AI ended: its marks landed, the User stopped it, or it failed. */
export interface OwnAiCheckEnd extends OwnAiCheckSaid {
  mindId: string;
  pairingId: string;
  outcome: "landed" | "stopped" | "failed";
  problem: OwnAiCheckProblem | null;
  /** Sentences whose evidence couldn't be kept while the other marks landed (#3961). */
  unkept?: number;
  /** It failed after some of its marks landed, which stay, with sentences still to check (#3955). */
  marked?: true;
}

/**
 * How long a check asked of the User's own AI in its own chat stands before timing out (#3622, #3961).
 */
export const ASKED_CHECK_MS = 30 * 60_000;

/** What `checkSentences` did. */
export type CheckSentencesResult =
  /**
   * Each sentence has its mark: `checked` of them with a verdict, the rest not
   * checked. `smallModel`: a model on this computer too small to judge
   * reliably made the verdicts (#680), so they carry a notice.
   */
  | {
      kind: "checked";
      sentences: number;
      checked: number;
      smallModel: boolean;
      /** Sentences left out because they hold changes still waiting; absent when none. */
      waiting?: WaitingSentences;
    }
  /** Nothing was sent: the model can't be used now, and `readiness` says why. */
  | { kind: "not-ready"; readiness: Extract<ChatReadiness, { ready: false }> }
  /** Nothing was sent: local mode is on, and the model isn't on this computer. */
  | { kind: "local-mode" }
  /** Nothing was sent: the User's own AI can't run this check now, and `problem` says why (#4265). */
  | {
      kind: "own-ai-problem";
      pairing: AgentPairing;
      problem: OwnAiCheckProblem;
      versions?: { found: string; lowest: string };
    }
  /**
   * Nothing was sent: the scope holds no Document with text to check against. `chosen`: that
   * scope is the Search scope the User set for the Mind, while other Documents are there; its
   * items may be deleted, or, `onlyLeftOut`, hold only what the check leaves out (the file the
   * Mind was made from). `unsearchable`: the scope holds Documents, but none with text yet (#3906):
   * "reading", some are still being read for the first time; "unreadable", none could be read.
   * `sharedText`: the first Document left out as "shared-text", which the User can count (#5011).
   */
  | {
      kind: "no-documents";
      folderId: string | null;
      chosen?: { scope: SearchScope; onlyLeftOut: boolean };
      unsearchable?: "reading" | "unreadable";
      sharedText?: SharedTextDocument;
    }
  /** The selection holds no sentence to check, or isn't in the Mind any more. */
  | { kind: "nothing" }
  /** Nothing was sent: every sentence of the selection holds changes still waiting. */
  | { kind: "waiting"; waiting: WaitingSentences }
  /** The User stopped it (`cancelCheck`): the sentences not checked yet say "stopped". */
  | { kind: "cancelled" }
  /** Contradiction watch, nothing sent: the Mind is in no Folder, so there is none to check against. */
  | { kind: "no-folder" }
  /** Contradiction watch, nothing sent: the Folder holds no Documents but those its claims cite. */
  | { kind: "only-cited"; folderId: string };

/** What a check for contradictions would check, before anything is sent. */
export type ContradictionCheckPlan =
  /**
   * `claims` cited sentences, each checked against the other Documents in the
   * Folder, with `model`: the Mind's own, or null for the default.
   */
  | { kind: "ready"; claims: number; model: ChatModelChoice | null }
  | Extract<
      CheckSentencesResult,
      { kind: "no-folder" | "only-cited" | "no-documents" | "nothing" }
    >;

/** What `checkContradictions` did. */
export type CheckContradictionsResult =
  | ({ kind: "checked" } & ContradictionCheckOutcome)
  | Exclude<CheckSentencesResult, { kind: "checked" | "waiting" | "own-ai-problem" }>;

/** What `checkMind` would send, before it sends anything, so a cloud model's estimate can show first. */
export type MindCheckPlan =
  | {
      kind: "ready";
      /** The sentences it sends: to find the claims among, and the checks to make again. */
      sentences: number;
      /** Whether the model first names the claims among them; only checks made again don't need it. */
      findsClaims: boolean;
      /** Every sentence searches only the Mind's Folder; false also for mixed scopes. */
      inFolder: boolean;
      /** The Mind's own model; null for the default. */
      model: ChatModelChoice | null;
      /**
       * How many of the Documents it is checked against are still being read for the first time,
       * absent when none: a Check waits for them before it starts (`waitForCheckDocuments`, #3906).
       */
      reading?: number;
    }
  /**
   * "Changed" mode with nothing to send: every claim has a check that still holds, made no
   * earlier than `since` (ISO 8601 UTC; the oldest of them, else the last whole-Mind check;
   * null when neither says).
   */
  | { kind: "unchanged"; since: string | null }
  | Extract<CheckSentencesResult, { kind: "no-documents" | "nothing" }>;

export type CheckMindResult =
  /**
   * Each claim has its mark: `checked` of the `sentences` with a verdict, the
   * rest not checked. The monthly cap or a plan's limit stopped it (`stop`):
   * the claims after it say "not checked: cost cap".
   */
  | {
      kind: "checked";
      sentences: number;
      checked: number;
      smallModel: boolean;
      stop: RunStop | null;
    }
  /** The model couldn't name the claims: nothing was checked. */
  | { kind: "failed"; error: ProviderError }
  /** A Check of this Note is running already, asked from this window or another: none started. */
  | { kind: "running" }
  | Exclude<
      CheckSentencesResult,
      { kind: "checked" | "no-folder" | "only-cited" | "waiting" | "own-ai-problem" }
    >;

/** The claims a Check this Mind run would check, once the model has named them (`findMindClaims`). */
export type FindMindClaimsResult =
  /** The fresh sentences it named as claims, and the checks to make again. */
  { kind: "found"; claims: number } | Exclude<CheckMindResult, { kind: "checked" }>;

/** Why finding or checking a document's claims sent nothing. */
type VerifyRefusal =
  | Exclude<
      CheckSentencesResult,
      { kind: "checked" } | { kind: "waiting" } | { kind: "own-ai-problem" }
    >
  /** Another document's claims are being found or checked, in that Mind: one run at a time. */
  | { kind: "busy"; mindId: string };

/** What `findClaims` did. */
export type FindClaimsResult =
  /** The Mind records which of its sentences make claims: `claims` of them. */
  | { kind: "found"; claims: number }
  /** The model failed, or its reply named no sentences that could be read. */
  | { kind: "failed"; error: ProviderError }
  | VerifyRefusal;

/** What `verifyClaims` did. */
export type VerifyClaimsResult =
  /**
   * Each claim has its mark: `checked` of them with a verdict, the rest not
   * checked. `stop`: the monthly cap or a plan's limit stopped the run, and the
   * claims after it say so.
   */
  | { kind: "checked"; claims: number; checked: number; stop: RunStop | null }
  | { kind: "failed"; error: ProviderError }
  | VerifyRefusal;
