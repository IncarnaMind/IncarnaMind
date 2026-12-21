/**
 * Obsidian vault note rendering helpers for `MarkdownBlocks` and `TextView` (#576).
 */
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ResolvedVaultLink, VaultLinkRequest } from "../../../core/api";
import type { Block, Inline } from "../../../shared/markdownParse";
import type { VaultInline } from "../../../shared/obsidianSyntax";
import { core } from "../core";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import type { AnnotationRange } from "./annotationMarks";
import { MarkdownImage, Slice } from "./MarkdownBlocks";
import type { QuoteRange } from "./quoteSteps";
import { scrollToElement } from "./viewScroll";

interface RenderSlice {
  source: string;
  highlight: readonly QuoteRange[];
  annotations: readonly AnnotationRange[];
}

export interface VaultViewState {
  vault: boolean;
  links: ReadonlyMap<string, ResolvedVaultLink>;
  open: (documentId: string, place?: { heading?: string; pageFrom?: number }) => void;
}

export const VaultViewContext = createContext<VaultViewState>({
  vault: false,
  links: new Map(),
  open: () => {},
});

const linkKey = (embed: boolean, target: string, subpath?: string) =>
  `${embed ? "E" : "L"}\0${target}\0${subpath ?? ""}`;

function collectVaultRequests(blocks: readonly Block[]) {
  const seen = new Set<string>();
  const out: { key: string; req: VaultLinkRequest }[] = [];
  const add = (embed: boolean, target: string, subpath?: string) => {
    const key = linkKey(embed, target, subpath);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ key, req: { target, ...(subpath && { subpath }), ...(embed && { embed: true }) } });
  };
  const walkInlines = (list: readonly Inline[]) => {
    for (const n of list) {
      if (n.kind === "vaultLink") add(false, n.target, n.subpath);
      else if (n.kind === "vaultEmbed") add(true, n.target, n.subpath);
      else if ("children" in n) walkInlines(n.children);
    }
  };
  const walkBlocks = (list: readonly Block[]) => {
    for (const b of list) {
      if (b.kind === "heading" || b.kind === "paragraph") walkInlines(b.inlines);
      else if (b.kind === "quote") {
        if (b.callout?.title) walkInlines(b.callout.title);
        walkBlocks(b.blocks);
      } else if (b.kind === "list") {
        for (const item of b.items) {
          walkInlines(item.inlines);
          walkBlocks(item.children);
        }
      } else if (b.kind === "table") {
        for (const row of [b.head, ...b.rows]) for (const cell of row) walkInlines(cell);
      }
    }
  };
  walkBlocks(blocks);
  return out;
}

export function useVaultLinks(
  documentId: string,
  vault: boolean,
  blocks: readonly Block[] | null,
): VaultViewState {
  const documents = useAppStore((state) => state.documents);
  const requests = useMemo(
    () => (vault && blocks ? collectVaultRequests(blocks) : []),
    [vault, blocks],
  );
  const [links, setLinks] = useState<ReadonlyMap<string, ResolvedVaultLink>>(() => new Map());

  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh when vault Documents change
  useEffect(() => {
    if (!vault || requests.length === 0) {
      setLinks(new Map());
      return;
    }
    let active = true;
    core
      .resolveVaultLinks(
        documentId,
        requests.map((item) => item.req),
      )
      .then(
        (resolved) => {
          if (!active) return;
          const map = new Map<string, ResolvedVaultLink>();
          requests.forEach((item, i) => {
            const hit = resolved[i];
            if (hit) map.set(item.key, hit);
          });
          setLinks(map);
        },
        () => {
          if (active) setLinks(new Map());
        },
      );
    return () => {
      active = false;
    };
  }, [documentId, vault, requests, documents]);

  return useMemo(
    () => ({
      vault,
      links,
      open: (id, place) => {
        void useAppStore
          .getState()
          .openDocument({ documentId: id, ...place }, { as: "here", focus: true });
      },
    }),
    [vault, links],
  );
}

export function scrollToTextTarget(
  container: HTMLElement,
  quoted: HTMLElement | null,
  unit: Element | null,
  target: { quote?: string; pageFrom?: number; heading?: string },
  forceTop: boolean,
): void {
  if (quoted) {
    scrollToElement(container, quoted, container.clientHeight / 3);
    return;
  }
  if (unit) {
    scrollToElement(container, unit, 24);
    return;
  }
  const wanted = target.heading?.trim().replace(/\s+/g, " ").toLocaleLowerCase() ?? "";
  if (wanted) {
    for (const el of container.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")) {
      if ((el.textContent ?? "").trim().replace(/\s+/g, " ").toLocaleLowerCase() === wanted) {
        scrollToElement(container, el, 24);
        return;
      }
    }
  }
  if (target.quote || target.pageFrom !== undefined || target.heading || forceTop) {
    container.scrollTop = 0;
  }
}

export function VaultInlineView<R extends RenderSlice>({
  inline,
  rendering,
  render,
}: {
  inline: VaultInline;
  rendering: R;
  render: (children: readonly Inline[], rendering: R) => ReactNode;
}) {
  const { links, open } = useContext(VaultViewContext);
  const { source, highlight, annotations } = rendering;
  if (inline.kind === "highlight") {
    return (
      <mark className="obsidian-highlight" data-testid="obsidian-highlight">
        {render(inline.children, rendering)}
      </mark>
    );
  }
  if (inline.kind === "vaultComment") {
    return (
      <span className="obsidian-comment" data-testid="obsidian-comment">
        <Slice
          source={source}
          start={inline.start}
          end={inline.end}
          highlight={highlight}
          annotations={annotations}
        />
      </span>
    );
  }
  const res = links.get(linkKey(inline.kind === "vaultEmbed", inline.target, inline.subpath));
  if (inline.kind === "vaultEmbed" && res?.kind === "image") {
    return (
      <MarkdownImage
        src={`vault:${res.vaultPath}`}
        alt={source.slice(inline.labelStart, inline.labelEnd)}
        width={inline.width}
        height={inline.height}
      />
    );
  }
  const body =
    inline.kind === "vaultLink" ? (
      render(inline.children, rendering)
    ) : (
      <Slice
        source={source}
        start={inline.labelStart}
        end={inline.labelEnd}
        highlight={highlight}
        annotations={annotations}
      />
    );
  if (res?.kind === "document") {
    const place = {
      ...(res.heading && { heading: res.heading }),
      ...(res.page !== undefined && { pageFrom: res.page }),
    };
    return (
      <button
        type="button"
        className="obsidian-wikilink"
        data-testid="obsidian-wikilink"
        onClick={() => open(res.documentId, place)}
      >
        {body}
      </button>
    );
  }
  return <span>{body}</span>;
}

export function VaultFrontMatter({
  block,
  rendering,
}: {
  block: { start: number; end: number };
  rendering: RenderSlice;
}) {
  const t = useT();
  const { vault } = useContext(VaultViewContext);
  const { source, highlight, annotations } = rendering;
  const overlaps =
    highlight.some((r) => r.end > block.start && r.start < block.end) ||
    annotations.some((r) => r.end > block.start && r.start < block.end);
  const prev = useRef(overlaps);
  const [manual, setManual] = useState<boolean | null>(null);
  if (overlaps && !prev.current && manual === false) setManual(null);
  prev.current = overlaps;

  const content = (
    <pre className="document-front-matter">
      <Slice
        source={source}
        start={block.start}
        end={block.end}
        highlight={highlight}
        annotations={annotations}
      />
    </pre>
  );
  if (!vault) return content;
  return (
    <details
      className="obsidian-properties"
      data-testid="obsidian-properties"
      open={manual ?? overlaps}
      onToggle={(event) => setManual((event.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="obsidian-properties-toggle" data-testid="obsidian-properties-toggle">
        {t("viewer.obsidian.properties")}
      </summary>
      {content}
    </details>
  );
}

export function VaultCommentBlock({
  block,
  rendering,
}: {
  block: { start: number; end: number };
  rendering: RenderSlice;
}) {
  return (
    <pre className="obsidian-comment obsidian-comment--block" data-testid="obsidian-comment">
      <Slice
        source={rendering.source}
        start={block.start}
        end={block.end}
        highlight={rendering.highlight}
        annotations={rendering.annotations}
      />
    </pre>
  );
}
