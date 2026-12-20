import type { ChatProvider, Currency, Money, MonthlyCap, ProviderCost } from "./providers";

/** Settings' month-to-date cost: recorded on this computer, never sent. */
export interface CostSummary {
  /** When the counted month began (ISO 8601), in the computer's time zone. */
  monthStart: string;
  /** What per-token requests cost this month once settled, per currency. */
  spent: Money[];
  /** Reserved for open requests, per currency. */
  setAside: Money[];
  /** `spent` in the cap's currency (the other at a fixed rate), when a cap is set. */
  spentTowardCap: Money | null;
  /** `setAside` in the cap's currency; it counts against the cap too. */
  setAsideTowardCap: Money | null;
  cap: MonthlyCap | null;
  /** The providers used this month. */
  providers: ProviderCost[];
}

/**
 * Why a Run stopped before its work was done, so that a Task can resume from
 * it later: the monthly cap, or a plan's limit (with when it resets, when the
 * provider says). Its unfinished items say "not checked" with the reason.
 */
export type RunStop = { reason: "cost-cap" } | { reason: "plan-limit"; resetsAt: string | null };

/**
 * Why a full watch of a Mind ended before it finished: a stop a Run gives way
 * to, or the User stopping it. A cancelled watch is never a complete one: the
 * next Check sweeps every cited sentence again (#1941). "consent-widened": it
 * waits, unsent, for the User to allow what the checks flow sends now, which
 * they allowed before it sent more (#2525).
 */
export type WatchStop = RunStop | { reason: "cancelled" } | { reason: "consent-widened" };

/** A comparison table, by its Mind and its Block's id. */
export interface ComparisonTableRef {
  mindId: string;
  tableId: string;
}

/** A comparison table saved as CSV, with the rows the User sees when a filter hides some. */
export interface ComparisonCsvRequest extends ComparisonTableRef {
  /** The Documents whose rows the file keeps, in the table's order; absent: every row. */
  documentIds?: readonly string[];
}

export interface ComparisonCellRef {
  documentId: string;
  questionId: string;
}

/**
 * The one estimate shown before a large run on a model billed per token,
 * never asked: its calls, tokens and price, with the month so far. A plan or
 * a model on this computer gets none: a plan's price is fixed, and none of
 * the plans IncarnaMind uses says how much of its window is left.
 */
export type RunEstimate =
  | {
      billing: "per-token";
      /** The saved provider whose price the cost is worked out from (`ChatProvider.id`). */
      providerId: string;
      calls: number;
      tokens: number;
      /** Null for a model with no known price. */
      cost: Money | null;
      /**
       * The most it may come to, with the requests it sends only when what it reads asks for
       * them: in a whole read (#1554), every other call each check's Run may make, what a check
       * may ask after its Run, the looks at a quote a window's judgement gives, and a judgement
       * its sentence's last check said it wouldn't need.
       */
      upTo?: { calls: number; tokens: number; cost: Money | null };
      spentTowardCap: Money | null;
      setAsideTowardCap: Money | null;
      cap: MonthlyCap | null;
    }
  | { billing: "plan" | "free" };

/** A model on a saved chat provider. */
export interface ChatModelChoice {
  providerId: string;
  modelId: string;
}

/** A large run to estimate: so many items (a comparison table's cells, verify's sentences…). */
export interface RunEstimateInput {
  items: number;
  /**
   * What each item is: about an Answer (the default), a sentence checked against Documents
   * (#973), or a part of an Edit with AI too long for one request (#2348).
   */
  each?: "answer" | "check" | "edit";
  /** The web searches it makes (#128), each billed by the model's provider, on top of its items. */
  searches?: number;
  /** The model it would use; the default model when left out. */
  model?: ChatModelChoice;
}

/**
 * Whether Questions can be asked, and if not, what the User has to do.
 *
 * When `consent` is "needed", the first Question asks the User to accept the
 * chat data flow before anything is sent.
 */
export type ChatReadiness =
  | {
      ready: true;
      provider: ChatProvider;
      modelId: string;
      consent: "accepted" | "needed" | "not-required";
    }
  | { ready: false; reason: "no-provider" }
  | {
      ready: false;
      /**
       * "missing-api-key": the provider needs a key and none is stored.
       * "api-key-unreadable": the provider's saved key can't be opened on this
       * device (e.g. the keyring changed), so it is asked for again.
       * "consent-declined": the User declined sending data to its service.
       * "sign-in-required": the provider uses a sign-in (the ChatGPT plan) and
       * this device has none, e.g. the User signed out or it expired.
       * "local-mode": "Keep everything on this computer" is on and the model isn't
       * on this computer, so no Question is sent to it (each other flow checks
       * local mode itself).
       */
      reason:
        | "missing-api-key"
        | "api-key-unreadable"
        | "consent-declined"
        | "sign-in-required"
        | "local-mode";
      provider: ChatProvider;
      modelId: string;
    };

/** Which API, other than chat, a model needs. */
export type CannotAnswerReason = "completion" | "audio" | "deep-research" | "computer-use";

/**
 * Why a listed model isn't in the menu by default: "unknown" (the catalog
 * doesn't know it), "older" (deprecated, or on its way out), or
 * "cannot-answer" (it needs another API than chat, for `reason`; it can't be
 * added).
 */
export interface OtherModel {
  id: string;
  why: "unknown" | "older" | "cannot-answer";
  reason?: CannotAnswerReason;
}

/** What a typical Answer (`TYPICAL_ANSWER`) costs with a model, in the provider's own currency. */
export type ModelCost =
  | { kind: "estimate"; currency: Currency; amount: number }
  | { kind: "free" }
  | { kind: "plan" };

export interface ModelAbout {
  /** Null where nothing says. */
  tools: boolean | null;
  readsImages: boolean;
  /** Null where nothing says. */
  reasoning: boolean | null;
  /** In tokens; null when unknown. */
  context: number | null;
  /** Null when its price isn't known. */
  cost: ModelCost | null;
}

/** The quick-tasks and image models as `UserSettings` leaves them to be worked out, worked out now. */
export interface ModelRoles {
  /** Null with no Answers model. */
  quickTasks: ChatModelChoice | null;
  /** Null when no model reads images. */
  images: ChatModelChoice | null;
  /**
   * The quick model call help may be set to answer on (`UserSettings.callHelpModel`), for the
   * model a new Note answers on: its provider's own, where that provider's is offered. Null where
   * none is: no Answers model, a model on this computer, or a provider not offered yet.
   */
  callHelp: ChatModelChoice | null;
}

export interface SetChatModelInMenuInput {
  providerId: string;
  modelId: string;
  inMenu: boolean;
}

/** A saved chat provider and the models a Question's model picker offers on it. */
export interface ChatModelGroup {
  provider: ChatProvider;
  /**
   * Model ids in the menu: the default model if it is on this provider, first;
   * then the provider's role models, then the rest of the catalog's current chat
   * models it lists (every model a server lists, for Ollama and other servers),
   * then those the User added.
   */
  models: string[];
  /** The names the provider's own list gives, by model id, where it gives them. */
  names: Record<string, string>;
  /**
   * What the provider lists that the menu leaves out (see `OtherModel`), for
   * Settings → Models → Other models, including ids the User has added.
   */
  other: OtherModel[];
  /** The ids in `models` that the User added from `other`; "In the menu" is on for them. */
  added: string[];
  /** The ids in the menu unless taken out, in the menu's order, those taken out (`hidden`) in place. */
  offered: string[];
  /** Never the default model. */
  hidden: string[];
  /** For each id in `offered`, `added` and `other`. */
  about: Record<string, ModelAbout>;
  /** `checked` is when the prices were checked (YYYY-MM-DD); null where nothing is priced. */
  prices: { url: string; checked: string } | null;
  /**
   * The ids in `models` whose capabilities are unknown: neither the catalog
   * nor the provider says what they can do. They still work; an Answer finds
   * out as it goes.
   */
  unknown: string[];
  /**
   * The ids in `models` that run in the cloud although the provider is on this
   * computer: an Ollama cloud model, which Ollama forwards to ollama.com. Asking
   * with one needs consent to send to that service, and local mode refuses it.
   */
  cloud: string[];
}

/** A model the User's ChatGPT plan can be used with. */
export interface ChatGptPlanModel {
  id: string;
  /** What the User sees, e.g. "GPT-6.1 Sol". */
  name: string;
}

/** The ChatGPT sign-in on this device. */
export type ChatGptAccount =
  | { state: "signed-out" }
  /** Refreshing the sign-in failed (or the User disconnected IncarnaMind in ChatGPT): sign in again. */
  | { state: "expired" }
  /** A sign-in is kept here, but it can't be read: signing in again replaces it once it completes. */
  | { state: "unreadable" }
  | {
      state: "signed-in";
      /** From the sign-in's ID token, when it carries one. */
      email: string | null;
    };

/**
 * What this session knows of the plan's usage limits, kept in memory
 * only: the models whose limit is used up, and the model Questions go to
 * meanwhile, which only the User's click on "Answer with …" sets.
 */
export interface ChatGptPlanLimits {
  /** `resetsAt` (ISO 8601) when the plan said; null: it lasts until the model answers again. */
  usedUp: { modelId: string; resetsAt: string | null }[];
  /**
   * Questions for `insteadOf` are answered by `modelId` until `insteadOf`'s
   * limit resets (`until`, ISO 8601). With no reset time (`until` null),
   * `insteadOf` is tried again once an hour, and answers again once it can.
   */
  standIn: { insteadOf: string; modelId: string; until: string | null } | null;
}

/**
 * The ChatGPT plan provider, "Continue with ChatGPT": Sign in with ChatGPT,
 * OpenAI's way for an open-source app on the User's computer to use their
 * Plus or Pro plan instead of an API key. What it sends goes to OpenAI under
 * the User's ChatGPT account and counts against the plan's limits.
 */
export interface ChatGptPlanStatus {
  account: ChatGptAccount;
  signingIn: boolean;
  /**
   * The models Questions can use with the plan, the default first: the
   * account's own list once signed in, else the ones OpenAI usually offers.
   */
  models: ChatGptPlanModel[];
  limits: ChatGptPlanLimits;
}

/** "Answer with {model}" on an Answer stopped by the plan's limit: `insteadOf` is the model that stopped it. */
export interface AnswerWithPlanModelInput {
  insteadOf: string;
  modelId: string;
}

export type ChatGptSignInErrorKind =
  /** The User didn't finish in the browser within a few minutes. */
  | "timed-out"
  /** The User cancelled in IncarnaMind. */
  | "cancelled"
  /** OpenAI refused the sign-in, e.g. the User declined in the browser. */
  | "denied"
  /** This device can't store the sign-in securely (see `getSecretStorage`). */
  | "secret-storage"
  /** The User signed in but didn't allow IncarnaMind to use their plan; signing in again asks again. */
  | "plan-not-allowed"
  /** The User signed in to another ChatGPT account than the one this device uses; `anotherAccount` switches. */
  | "other-account"
  /** A sign-in is kept here but can't be read; signing in again replaces it once it completes. */
  | "record-unreadable"
  /** The file that keeps sign-ins can't be read at all; signing in again can't fix it. */
  | "store-unreadable"
  | "failed";

export type ChatGptSignInResult =
  | {
      ok: true;
      /** The first sign-in on this device: the UI says once that Questions now use the plan. */
      firstTime: boolean;
      status: ChatGptPlanStatus;
    }
  | { ok: false; error: { kind: ChatGptSignInErrorKind; message: string } };

export interface ChatGptSignOutResult {
  /**
   * Whether OpenAI confirmed the session ended. When it couldn't be reached,
   * the tokens are gone from this device anyway, and the User can disconnect
   * IncarnaMind in ChatGPT's settings.
   */
  revoked: boolean;
  status: ChatGptPlanStatus;
}

/** Why an address pasted into a waiting sign-in (ChatGPT, Claude) wasn't taken. */
export type PastedAddressProblem =
  /** It isn't the address the sign-in sends the browser back to, with a code and a state. */
  | "not-sign-in-address"
  /** It is, but for another sign-in, e.g. from an older tab. */
  | "other-sign-in"
  /** The sign-in already finished, or none is waiting. */
  | "finished";

export type PastedAddressResult = { ok: true } | { ok: false; problem: PastedAddressProblem };

/** Each said where it happened, with a way back (./providers/signInRoutes.ts). */
export type SignInRouteProblem =
  /** The User cancelled the sign-in, or didn't finish it in time: nothing was kept. */
  | "sign-in-cancelled"
  | "signed-out"
  /** The sign-in can't be renewed any more: sign in again. */
  | "sign-in-expired"
  /** The provider refused the sign-in, or a request made with it. */
  | "refused"
  /** The plan's usage limit is reached, until `ProviderError.resetsAt` when the provider says. */
  | "plan-limit"
  /** The provider answered in a way this route doesn't know. */
  | "unexpected-response"
  /** The account has no plan this route can use. */
  | "no-plan"
  /** The account's organization doesn't allow it. */
  | "policy-blocked"
  /** The plan doesn't offer the model to IncarnaMind. */
  | "model-unavailable"
  /** The provider asked to slow down for a while, short of the plan's limit. */
  | "rate-limited";

export type ClaudeAccount =
  | { state: "signed-out" }
  /** Refreshing the sign-in failed: sign in again. */
  | { state: "expired" }
  /** The account and organization as Anthropic named them at sign-in, when it did. */
  | { state: "signed-in"; email: string | null; organization: string | null };

/** The User's Claude plan for Answers instead of an API key; not offered where this build has no profile for it. */
export interface ClaudeAccountStatus {
  available: boolean;
  /** An experimental sign-in route, which the User is told about before signing in. */
  experimental: boolean;
  account: ClaudeAccount;
  /** A browser sign-in is waiting for the User. */
  signingIn: boolean;
}

export type ClaudeSignInErrorKind =
  | Extract<SignInRouteProblem, "sign-in-cancelled" | "refused" | "unexpected-response">
  /** This build has no client profile for the route. */
  | "unavailable"
  /** This device can't store the sign-in securely (see `getSecretStorage`). */
  | "secret-storage"
  /** The sign-in didn't work, e.g. a code pasted incompletely: sign in again. */
  | "failed";

export type ClaudeSignInResult =
  | { ok: true; status: ClaudeAccountStatus }
  | { ok: false; error: { kind: ClaudeSignInErrorKind; message: string } };

export const copilotProfileIds = ["own", "editor"] as const;

export type CopilotProfileId = (typeof copilotProfileIds)[number];

export interface CopilotModel {
  id: string;
  /** What the User sees, e.g. "GPT-5.5". */
  name: string;
}

export type CopilotPlan = "free" | "pro" | "pro-plus" | "business" | "enterprise";

/** The User's Copilot plan for Answers instead of an API key; it counts toward the plan's limits. */
export interface CopilotStatus {
  account:
    | { state: "signed-out" }
    /** Renewing the sign-in failed, or GitHub refused its token: sign in again. */
    | { state: "expired" }
    /** The GitHub login and the plan, as GitHub named them at sign-in, when it did. */
    | {
        state: "signed-in";
        profile: CopilotProfileId;
        login: string | null;
        plan: CopilotPlan | null;
      };
  /** A sign-in is waiting for the User on GitHub's page. */
  signingIn: boolean;
  /** While a sign-in waits, once GitHub has given it: the code the User types, and where. */
  deviceCode: { userCode: string; verificationUri: string; expiresIn: number } | null;
  /** The ways to sign in, the default first; an experimental one is said so before sign-in. */
  profiles: { id: CopilotProfileId; experimental: boolean }[];
  /** The models the plan offers for the token, once signed in. */
  models: CopilotModel[];
}

export type CopilotSignInErrorKind =
  | Extract<
      SignInRouteProblem,
      "sign-in-cancelled" | "refused" | "no-plan" | "policy-blocked" | "unexpected-response"
    >
  /** The code on GitHub's page expired before the User approved it. */
  | "code-expired"
  /** The User declined on GitHub's page. */
  | "declined"
  | "unreachable"
  /** GitHub answered with a server error. */
  | "service-error"
  /** This build doesn't offer that way to sign in. */
  | "unavailable"
  /** This device can't store the sign-in securely (see `getSecretStorage`). */
  | "secret-storage"
  | "failed";
