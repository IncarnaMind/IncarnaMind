import type { ChatReadiness } from "../../../../core/api";
import {
  isSignInRoute,
  SIGN_IN_ROUTES,
  wayBackLabel,
} from "../../../../core/providers/signInRoutes";
import { useConnectedAgentsRead, useReadAgentsToAsk } from "../../askYourAi";
import { signInAgain } from "../../chatGptSignIn";
import { useClaudeCodeInstallAvailability } from "../../claudeCodeInstall";
import { useLanguage, useT } from "../../i18n";
import { turnOffLocalMode } from "../../localMode";
import { wayBackRun } from "../../routeSignIn";
import { useLocalModelSaved } from "../../savedProviders";
import type { SettingsPage, SettingsTarget } from "../../settingsPages";
import { useAppStore } from "../../store";
import { ProblemLine } from "../ProblemLine";
import { readinessKey, serviceName } from "./shared";

/** Where to fix it: a declined data flow is allowed again on the Privacy page, the rest under Models. */
export const settingsPageFor = (
  readiness: Extract<ChatReadiness, { ready: false }>,
): SettingsPage => (readiness.reason === "consent-declined" ? "privacy" : "ai");

/** A sign-in route's way back from being signed out: the `index`th, first the main one. */
function routeWayBack(
  readiness: Extract<ChatReadiness, { ready: false }>,
  index: number,
  t: ReturnType<typeof useT>,
  openSettings: (page: SettingsPage, at?: SettingsTarget) => void,
  before?: () => void,
): { label: string; onClick(): void } | undefined {
  if (readiness.reason !== "sign-in-required") return undefined;
  const { kind } = readiness.provider;
  if (!isSignInRoute(kind)) return undefined;
  const wayBack = SIGN_IN_ROUTES[kind].problems["signed-out"].waysBack[index];
  const run = wayBack && wayBackRun(kind, wayBack, { onOpenSettings: openSettings });
  if (!wayBack || !run) return undefined;
  return {
    label: t(wayBackLabel(kind, wayBack)),
    onClick: () => {
      before?.();
      run();
    },
  };
}

/**
 * The one action that fixes `readiness`, labelled `label` (its Settings page
 * by default): for an ended sign-in, signing in again with its own provider;
 * else opening the Settings page that fixes it. `before` runs first, e.g. to
 * dismiss the problem.
 */
export function readinessAction(
  readiness: Extract<ChatReadiness, { ready: false }>,
  t: ReturnType<typeof useT>,
  openSettings: (page: SettingsPage, at?: SettingsTarget) => void,
  label: string,
  before?: () => void,
): { label: string; onClick(): void } {
  const route = routeWayBack(readiness, 0, t, openSettings, before);
  if (route) return route;
  // No model is set up in IncarnaMind: the User's own AI is the way (#3767).
  if (readiness.reason === "no-provider") {
    return {
      label: t("agents.install.connectYourAi"),
      onClick: () => {
        before?.();
        openSettings("ai");
      },
    };
  }
  if (readiness.reason === "sign-in-required") {
    return {
      label: t("chatgpt.signInAgain"),
      onClick: () => {
        before?.();
        void signInAgain(openSettings);
      },
    };
  }
  return {
    label,
    onClick: () => {
      before?.();
      const page = settingsPageFor(readiness);
      openSettings(page, page === "ai" ? "model" : undefined);
    },
  };
}

/** A sign-in route's second way back from being signed out, beside `readinessAction`. */
export const readinessAlso = (
  readiness: Extract<ChatReadiness, { ready: false }>,
  t: ReturnType<typeof useT>,
  openSettings: (page: SettingsPage, at?: SettingsTarget) => void,
  before?: () => void,
) => routeWayBack(readiness, 1, t, openSettings, before);

/**
 * What to configure before Questions can be asked. `inLine`: ahead of an
 * action on the same line, so without the full stop that ends it otherwise.
 */
export function ReadinessExplanation({
  readiness,
  inLine = false,
}: {
  readiness: Extract<ChatReadiness, { ready: false }>;
  inLine?: boolean;
}) {
  const t = useT();
  const language = useLanguage();
  const service = "provider" in readiness ? serviceName(readiness.provider, t, language) : "";
  const words = t(readinessKey(readiness), { service });
  if (inLine) return <>{words.replace(/[.。]$/, "")}</>;
  return <>{/[.。]$/.test(words) ? words : `${words}${language === "zh-CN" ? "。" : "."}`}</>;
}

/**
 * Why Questions can't be asked, as one line with the one thing that fixes it.
 * Local mode refusing a cloud model is fixed by turning it off (which can be
 * undone), or by a model on this computer already saved, as none is set up here (#3767).
 */
export function ReadinessLine({
  readiness,
  testId,
  className,
  setUpLabel,
}: {
  readiness: Extract<ChatReadiness, { ready: false }>;
  testId: string;
  className?: string;
  setUpLabel: string;
}) {
  const t = useT();
  const openSettings = useAppStore((state) => state.openSettings);
  const installAvailability = useClaudeCodeInstallAvailability();
  const localModel = useLocalModelSaved();
  if (readiness.reason === "no-provider") {
    const offerInstall =
      installAvailability?.supported === true && !installAvailability.cliAgentPresent;
    const connectAi = {
      label: t("agents.install.connectYourAi"),
      testId: `${testId}-connect-ai`,
      onClick: () => openSettings("ai"),
    };
    const installAi = offerInstall
      ? {
          label: t("agents.install.action"),
          title: t("agents.install.disclosure"),
          testId: "readiness-install-claude-code",
          onClick: () => openSettings("ai"),
        }
      : undefined;
    return (
      <ProblemLine
        role="status"
        testId={testId}
        {...(className && { className })}
        action={connectAi}
        also={installAi}
      >
        <ReadinessExplanation readiness={readiness} inLine />
      </ProblemLine>
    );
  }
  if (readiness.reason === "local-mode") {
    return (
      <ProblemLine
        role="status"
        testId={testId}
        {...(className && { className })}
        action={{
          label: t("localMode.turnOff"),
          testId: "local-mode-turn-off",
          onClick: () =>
            turnOffLocalMode().catch((error: unknown) => useAppStore.getState().reportError(error)),
        }}
        {...(localModel && {
          also: {
            label: t("answer.error.chooseModel"),
            testId: "local-mode-choose-model",
            onClick: () => openSettings("ai", "chat-model"),
          },
        })}
      >
        <ReadinessExplanation readiness={readiness} inLine />
      </ProblemLine>
    );
  }
  return (
    <ProblemLine
      role="status"
      testId={testId}
      {...(className && { className })}
      action={readinessAction(readiness, t, openSettings, setUpLabel)}
      also={readinessAlso(readiness, t, openSettings)}
    >
      <ReadinessExplanation readiness={readiness} inLine />
    </ProblemLine>
  );
}

/**
 * Shown in a Mind while Questions can't be asked, with a way to fix it.
 * Answers (#29) disable asking with the same explanation. With no model and the User's own AI
 * connected, the page stays bare: that AI is asked from the Note's foot and a check's card (#3373,
 * #3764).
 */
export function ChatReadinessNotice({ mindId }: { mindId: string }) {
  const t = useT();
  const readiness = useAppStore((state) => state.chatReadiness);
  useReadAgentsToAsk(mindId);
  const agents = useConnectedAgentsRead(mindId);
  const installAvailability = useClaudeCodeInstallAvailability();
  if (!readiness || readiness.ready) return null;
  // Local mode's refusal is said once, in the composer where the Question was asked (#1511): a
  // second line above the page would move the page.
  if (readiness.reason === "local-mode") return null;
  // Until agents and installer availability are read, hold the line back rather than showing one
  // that could disappear or wrap taller a moment later.
  if (
    readiness.reason === "no-provider" &&
    (agents?.length !== 0 || installAvailability === null)
  ) {
    return null;
  }
  return (
    <ReadinessLine
      readiness={readiness}
      testId="chat-readiness"
      className="mb-3"
      setUpLabel={t("providers.readiness.setUp")}
    />
  );
}
