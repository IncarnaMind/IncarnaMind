import type { EmbeddingProvider, EmbeddingRebuild, ProviderError } from "../../../../core/api";
import { useT } from "../../i18n";
import { ProblemMark } from "../ProblemLine";
import { embeddingProviderLabel, testErrorKey } from "../providers/shared";
import { buttonStyle, errorTextClass } from "../ui";

/** Detail lines under Settings › AI › Document search: active status, rebuild progress, and revert. */
export function DocumentSearchDetail({
  off,
  provider,
  rebuild,
  error,
  onRevert,
}: {
  off: boolean;
  provider: EmbeddingProvider;
  rebuild: EmbeddingRebuild | null;
  error: ProviderError | null;
  onRevert(previous: EmbeddingProvider): void;
}) {
  const t = useT();
  const previous = rebuild?.previous ?? null;
  const previousLabel = previous ? embeddingProviderLabel(previous, t) : null;
  const canRevert = Boolean(rebuild?.canRevert && previous && previousLabel);

  return (
    <>
      <span data-testid="embedding-state" className="block">
        {off
          ? t("ai.jobs.search.offLine")
          : provider.service
            ? t("embeddingProviders.settings.stateSent", { service: provider.service.name })
            : t("ai.jobs.search.line")}
      </span>
      {rebuild && (
        <span data-testid="embedding-rebuild" className="block">
          {t("embeddingProviders.rebuild.title", { done: rebuild.done, total: rebuild.total })}
        </span>
      )}
      {previousLabel && (
        <span data-testid="embedding-rebuild-using" className="block">
          {t("embeddingProviders.rebuild.using", { provider: previousLabel })}
        </span>
      )}
      {rebuild?.reason === "key-removed" && (
        <span data-testid="embedding-rebuild-reason" className="block">
          {t("embeddingProviders.rebuild.keyRemoved")}
        </span>
      )}
      {canRevert && previous && previousLabel && (
        <span className="mt-1.5 block">
          <button
            type="button"
            data-testid="embedding-rebuild-revert"
            onClick={() => onRevert(previous)}
            className={buttonStyle("secondary", "sm")}
          >
            {t("embeddingProviders.rebuild.revert", { provider: previousLabel })}
          </button>
        </span>
      )}
      {error && (
        <span role="alert" className={`block ${errorTextClass}`} title={error.message}>
          <ProblemMark />
          {t("embeddingProviders.settings.error", { reason: t(testErrorKey(error.kind)) })}
        </span>
      )}
    </>
  );
}
