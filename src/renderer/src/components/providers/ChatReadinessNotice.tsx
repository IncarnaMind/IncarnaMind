import type { ChatReadiness } from "../../../../core/api";
import {
  isSignInRoute,
  SIGN_IN_ROUTES,
  wayBackLabel,
} from "../../../../core/providers/signInRoutes";
import { signInAgain } from "../../chatGptSignIn";
import { useLanguage, useT } from "../../i18n";
import { wayBackRun } from "../../routeSignIn";
import type { SettingsPage, SettingsTarget } from "../../settingsPages";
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
