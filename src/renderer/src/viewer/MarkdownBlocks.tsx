import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import type { TextRange } from "../../../shared/quoteMatch";
import { useCodeHighlighter } from "../editor/codeLanguages";
import { useT } from "../i18n";
import type { AnnotationRange } from "./annotationMarks";
import { DATA_IMAGE, loadDocumentPicture, pictureBeside } from "./documentPicture";
import { type Block, type Inline, type ListItem, sectionHeadings } from "./markdown";
import { NoteMark } from "./NoteMark";
import { VaultCommentBlock, VaultFrontMatter, VaultInlineView } from "./ObsidianBlocks";
import { type QuoteRange, QuoteStepContext, quoteClass, quoteIndexProps } from "./quoteSteps";

/** The Markdown Document shown, whose pictures beside it its images load. */
export const MarkdownDocumentContext = createContext<string | null>(null);

/** What every part of a rendered Markdown file needs: its source, the quote's ranges, its headings. */
interface Rendering {
  source: string;
  highlight: readonly TextRange[];
  /** The Document's highlights, where their quotes are in the source (#327). */
  annotations: readonly AnnotationRange[];
  /** Section headings' indexes among the file's headings, which the outline and Citations go to. */
  headings: ReadonlyMap<Block, number>;
}

/** A span of the source, with the parts inside `highlight` (ranges in order) marked. */
export function Slice({
  source,
  start,
  end,
  highlight,
  annotations = NO_ANNOTATIONS,
}: {
  source: string;
  start: number;
  end: number;
  highlight: readonly QuoteRange[];
  annotations?: readonly AnnotationRange[];
}) {
  const step = useContext(QuoteStepContext);
  const quotes = highlight.filter((range) => range.end > start && range.start < end);
  const marks = annotations.filter((range) => range.end > start && range.start < end);
  // Where it starts in the file, so a selection reads the file's own characters (`sourceSelection`).
  if (quotes.length === 0 && marks.length === 0)
    return <span data-at={start}>{source.slice(start, end)}</span>;
  const points = new Set<number>([start, end]);
  for (const range of [...quotes, ...marks]) {
    if (range.start > start && range.start < end) points.add(range.start);
    if (range.end > start && range.end < end) points.add(range.end);
  }
  const sorted = [...points].sort((a, b) => a - b);
  const parts: ReactNode[] = [];
  for (let index = 0; index < sorted.length - 1; index++) {
    const from = sorted[index] as number;
    const to = sorted[index + 1] as number;
    const covering = quotes.filter((range) => range.start <= from && range.end >= to);
    // Two quotes of one chip may share words: they show as the one the viewer is on.
    const quote = covering.find((range) => range.quote === step) ?? covering[0];
    const annotation = marks.find((range) => range.start <= from && range.end >= to);
    if (!quote && !annotation) {
      parts.push(source.slice(from, to));
      continue;
    }
    // A part split across inlines (e.g. at a line break) joins up square at the seam.
    const joins = quote
      ? `${from > quote.start ? " quote-highlight--joins-before" : ""}${
          to < quote.end ? " quote-highlight--joins-after" : ""
        }`
      : "";
    const classes = [
      quote ? `quote-highlight${joins}${quoteClass(quote.quote, step)}` : null,
      annotation ? `annotation-highlight annotation-highlight--${annotation.colour}` : null,
    ]
      .filter(Boolean)
      .join(" ");
    parts.push(
      <mark
        key={from}
        {...(quote ? { "data-quote-highlight": "", ...quoteIndexProps(quote.quote) } : {})}
        {...(annotation ? { "data-annotation-id": annotation.id } : {})}
        className={classes}
      >
        {source.slice(from, to)}
      </mark>,
    );
    // Its note's mark goes where the highlight ends; one split across a block gets one, at its end.
    if (annotation && annotation.end === to && to <= end) {
      parts.push(
        <NoteMark
          key={`note${annotation.id}`}
          annotationId={annotation.id}
          hasNote={annotation.hasNote}
        />,
      );
    }
  }
  parts.push(source.slice(sorted.at(-1) ?? end, end));
  return <span data-at={start}>{parts}</span>;
}

const NO_ANNOTATIONS: readonly AnnotationRange[] = [];

function renderInlines(inlines: readonly Inline[], rendering: Rendering): ReactNode[] {
  return inlines.map((inline, index) => renderInline(inline, index, rendering));
}

function renderInline(inline: Inline, key: number, rendering: Rendering): ReactNode {
  const { source, highlight } = rendering;
  switch (inline.kind) {
    case "text":
      return (
        <Slice
          key={key}
          source={source}
          start={inline.start}
          end={inline.end}
          highlight={highlight}
          annotations={rendering.annotations}
        />
      );
    case "code":
      return (
        <code key={key}>
          <Slice
            source={source}
            start={inline.start}
            end={inline.end}
            highlight={highlight}
            annotations={rendering.annotations}
          />
        </code>
      );
    case "strong":
      return <strong key={key}>{renderInlines(inline.children, rendering)}</strong>;
    case "em":
      return <em key={key}>{renderInlines(inline.children, rendering)}</em>;
    case "strike":
      return <del key={key}>{renderInlines(inline.children, rendering)}</del>;
    case "break":
      return <br key={key} />;
    case "image":
      return <MarkdownImage key={key} src={inline.src} alt={inline.alt} />;
    case "link":
      return inline.href ? (
        // Opens in the User's browser: the main process sends every new window there.
        <a key={key} href={inline.href} target="_blank" rel="noreferrer">
          {renderInlines(inline.children, rendering)}
        </a>
      ) : (
        <span key={key}>{renderInlines(inline.children, rendering)}</span>
      );
    default:
      return (
        <VaultInlineView key={key} inline={inline} rendering={rendering} render={renderInlines} />
      );
  }
}

/** Code, highlighted by its language (lowlight, as the Mind's code blocks are), with the quote marked. */
function Code({
  start,
  end,
  language,
  rendering,
}: {
  start: number;
  end: number;
  language: string | undefined;
  rendering: Rendering;
}) {
  const lowlight = useCodeHighlighter(language);
  const { source, highlight } = rendering;
  const code = source.slice(start, end);
  if (!language || !lowlight?.registered(language)) {
    return (
      <Slice
        source={source}
        start={start}
        end={end}
        highlight={highlight}
        annotations={rendering.annotations}
      />
    );
  }
  // The highlighted tree's text is the code itself, in order: each piece keeps its place in the source.
  let at = start;
  type Node = ReturnType<typeof lowlight.highlight>["children"][number];
  const render = (nodes: readonly Node[]): ReactNode[] =>
    nodes.map((node, index) => {
      if (node.type === "text") {
        const from = at;
        at += node.value.length;
        return (
          <Slice
            key={from}
            source={source}
            start={from}
            end={at}
            highlight={highlight}
            annotations={rendering.annotations}
          />
        );
      }
      if (node.type !== "element") return null;
      const className = node.properties?.className;
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: the pieces never reorder
        <span key={index} className={Array.isArray(className) ? className.join(" ") : undefined}>
          {render(node.children as Node[])}
        </span>
      );
    });
  try {
    return <>{render(lowlight.highlight(language, code).children)}</>;
  } catch {
    return (
      <Slice
        source={source}
        start={start}
        end={end}
        highlight={highlight}
        annotations={rendering.annotations}
      />
    );
  }
}

function Item({ item, rendering }: { item: ListItem; rendering: Rendering }) {
  return (
    <li className={item.checked === null ? undefined : "document-task"}>
      {item.checked !== null && (
        <input type="checkbox" checked={item.checked} disabled readOnly tabIndex={-1} />
      )}
      {renderInlines(item.inlines, rendering)}
      {item.children.map((child, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the blocks never reorder
        <MarkdownBlock key={index} block={child} rendering={rendering} />
      ))}
    </li>
  );
}

function MarkdownBlock({ block, rendering }: { block: Block; rendering: Rendering }) {
  switch (block.kind) {
    case "heading": {
      const Heading = `h${block.level}` as const;
      return (
        <Heading data-heading={rendering.headings.get(block)}>
          {renderInlines(block.inlines, rendering)}
        </Heading>
      );
    }
    case "paragraph":
      return <p>{renderInlines(block.inlines, rendering)}</p>;
    case "quote":
      return (
        <blockquote className={block.callout ? "obsidian-callout" : undefined}>
          {block.callout?.title && (
            <p className="obsidian-callout-title">
              {renderInlines(block.callout.title, rendering)}
            </p>
          )}
          {block.blocks.map((child, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the blocks never reorder
            <MarkdownBlock key={index} block={child} rendering={rendering} />
          ))}
        </blockquote>
      );
    case "list": {
      const items = block.items.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the items never reorder
        <Item key={index} item={item} rendering={rendering} />
      ));
      const tasks = block.items.some((item) => item.checked !== null);
      return block.ordered ? (
        <ol start={block.start === 1 ? undefined : block.start}>{items}</ol>
      ) : (
        <ul className={tasks ? "document-tasks" : undefined}>{items}</ul>
      );
    }
    case "verbatim":
      return (
        <pre data-language={block.language}>
          <code>
            <Code
              start={block.start}
              end={block.end}
              language={block.language}
              rendering={rendering}
            />
          </code>
        </pre>
      );
    case "vaultCommentBlock":
      return <VaultCommentBlock block={block} rendering={rendering} />;
    case "frontMatter":
      return <VaultFrontMatter block={block} rendering={rendering} />;
    case "table":
      return (
        <div className="document-table">
          <table>
            <thead>
              <tr>
                {block.head.map((cell, column) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: columns are positions
                  <th key={column} style={{ textAlign: block.align[column] ?? undefined }}>
                    {renderInlines(cell, rendering)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows never reorder
                <tr key={index}>
                  {row.map((cell, column) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: columns are positions
                    <td key={column} style={{ textAlign: block.align[column] ?? undefined }}>
                      {renderInlines(cell, rendering)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "rule":
      return <hr />;
  }
}

/** A Markdown file rendered: its blocks, with the quote marked and its section headings numbered. */
export function MarkdownBlocks({
  blocks,
  source,
  highlight,
  annotations = NO_ANNOTATIONS,
}: {
  blocks: readonly Block[];
  source: string;
  highlight: readonly TextRange[];
  annotations?: readonly AnnotationRange[];
}) {
  const rendering: Rendering = {
    source,
    highlight,
    annotations,
    headings: sectionHeadings(blocks),
  };
  return (
    <div className="document-markdown">
      {blocks.map((block, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the blocks never reorder
        <MarkdownBlock key={index} block={block} rendering={rendering} />
      ))}
    </div>
  );
}

type ImageState =
  | { kind: "loading" }
  | { kind: "ready"; url: string }
  | { kind: "web" }
  | { kind: "missing" };

/**
 * An image in a Markdown file: a picture beside the file is shown; one from
 * the web isn't loaded (the app loads nothing from the network to show a
 * Document), so a labelled placeholder stands for it, as for a missing one.
 */
export function MarkdownImage(props: {
  src: string;
  /** The picture the core found for an embed, in place of one beside the file. */
  embedded?: string;
  alt: string;
  width?: number;
  height?: number;
}) {
  const { src, embedded, alt, width, height } = props;
  const t = useT();
  const documentId = useContext(MarkdownDocumentContext);
  const [state, setState] = useState<ImageState>(() =>
    DATA_IMAGE.test(src)
      ? { kind: "ready", url: src }
      : (embedded ?? pictureBeside(src)) === null || !documentId
        ? { kind: "web" }
        : { kind: "loading" },
  );
  useEffect(() => {
    const path = embedded ?? pictureBeside(src);
    if (DATA_IMAGE.test(src) || path === null || !documentId) return;
    const controller = new AbortController();
    loadDocumentPicture(documentId, path, controller.signal).then(
      (url) => {
        if (!controller.signal.aborted) setState({ kind: "ready", url });
      },
      () => {
        if (!controller.signal.aborted) setState({ kind: "missing" });
      },
    );
    return () => controller.abort();
  }, [src, embedded, documentId]);

  if (state.kind === "ready") {
    return (
      <button
        type="button"
        data-picture-button=""
        aria-label={alt || undefined}
        className="my-1 inline-block max-w-full cursor-zoom-in border-0 bg-transparent p-0 align-middle"
      >
        <img
          src={state.url}
          alt={alt}
          style={width !== undefined || height !== undefined ? { width, height } : undefined}
          className="document-image"
          data-testid="viewer-markdown-image"
          data-picture-viewer=""
          draggable={false}
          onError={() => setState({ kind: "missing" })}
        />
      </button>
    );
  }
  if (state.kind === "loading") return <span className="document-image-loading" />;
  return (
    <span
      className="document-image-placeholder"
      data-testid="viewer-markdown-image-placeholder"
      data-reason={state.kind}
      title={src}
    >
      <span className="document-image-placeholder-label">{alt || t("viewer.markdown.image")}</span>
      <span className="document-image-placeholder-note">
        {state.kind === "web" ? t("viewer.markdown.imageWeb") : t("viewer.markdown.imageMissing")}
      </span>
    </span>
  );
}
