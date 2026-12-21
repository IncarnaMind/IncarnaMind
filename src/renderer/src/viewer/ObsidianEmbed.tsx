import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import type { ResolvedVaultLink } from "../../../core/api";
import type { ObsidianSpan } from "../../../shared/obsidian";
import { useT } from "../i18n";
import { loadDocumentPicture } from "./documentPicture";

export interface ObsidianLinkContextValue {
  documentId: string;
  spans: readonly ObsidianSpan[];
  resolved: readonly ResolvedVaultLink[];
  onOpenDocument: (target: { documentId: string; heading?: string; page?: number }) => void;
}

export const ObsidianLinkContext = createContext<ObsidianLinkContextValue | null>(null);

export function ObsidianWikilink({
  spanIndex,
  children,
}: {
  spanIndex: number;
  children: ReactNode;
}) {
  const ctx = useContext(ObsidianLinkContext);
  const resolved = ctx?.resolved[spanIndex];
  if (!ctx || resolved?.kind !== "document") {
    return <span>{children}</span>;
  }
  return (
    <button
      type="button"
      className="obsidian-wikilink"
      data-testid="obsidian-wikilink"
      onClick={() => ctx.onOpenDocument(resolved)}
    >
      {children}
    </button>
  );
}

type EmbedImageState = { kind: "loading" } | { kind: "ready"; url: string } | { kind: "error" };

function ObsidianImage({
  documentId,
  vaultPath,
  alt,
  width,
  height,
}: {
  documentId: string;
  vaultPath: string;
  alt: string;
  width?: number;
  height?: number;
}) {
  const t = useT();
  const [state, setState] = useState<EmbedImageState>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: "loading" });
    loadDocumentPicture(documentId, `vault:${vaultPath}`, controller.signal).then(
      (url) => {
        if (!controller.signal.aborted) setState({ kind: "ready", url });
      },
      () => {
        if (!controller.signal.aborted) setState({ kind: "error" });
      },
    );
    return () => controller.abort();
  }, [documentId, vaultPath]);

  if (state.kind === "ready") {
    const style =
      width !== undefined
        ? {
            width: `${width}px`,
            ...(height !== undefined ? { maxHeight: `min(${height}px, calc(100vh - 96px))` } : {}),
          }
        : undefined;
    return (
      <button
        type="button"
        data-picture-button=""
        aria-label={alt || undefined}
        className="obsidian-embed-image-button"
      >
        <img
          src={state.url}
          alt={alt}
          style={style}
          className="obsidian-embed-image"
          data-testid="obsidian-embed-image"
          data-picture-viewer=""
          draggable={false}
          onError={() => setState({ kind: "error" })}
        />
      </button>
    );
  }
  if (state.kind === "loading") return <span className="document-image-loading" />;
  return (
    <span
      className="obsidian-image-unreadable"
      data-testid="obsidian-image-unreadable"
      data-quote-skip=""
      title={alt}
    >
      {t("viewer.obsidian.imageUnreadable")}
    </span>
  );
}

export function ObsidianEmbed({
  spanIndex,
  label,
  fallback,
}: {
  spanIndex: number;
  label: string;
  fallback: ReactNode;
}) {
  const t = useT();
  const ctx = useContext(ObsidianLinkContext);
  const resolved = ctx?.resolved[spanIndex];
  const span = ctx?.spans[spanIndex];
  if (!ctx || !resolved || resolved.kind === "unresolved") {
    return <span>{fallback}</span>;
  }
  if (resolved.kind === "image") {
    return (
      <ObsidianImage
        documentId={ctx.documentId}
        vaultPath={resolved.vaultPath}
        alt={label}
        width={span?.width}
        height={span?.height}
      />
    );
  }
  if (resolved.kind === "image-missing") {
    return (
      <span
        className="obsidian-image-unreadable"
        data-testid="obsidian-image-unreadable"
        data-quote-skip=""
        title={label}
      >
        {t("viewer.obsidian.imageUnreadable")}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="obsidian-wikilink"
      data-testid="obsidian-embed-link"
      onClick={() => ctx.onOpenDocument(resolved)}
    >
      {fallback}
    </button>
  );
}
