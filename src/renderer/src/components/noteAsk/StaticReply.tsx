import { Fragment, type ReactNode, useMemo } from "react";
import { CITATION_NODE, type NoteCitation } from "../../../../core/api";
import type { MarkJSON, NodeJSON } from "../../../../shared/blockJson";
import { replyBlocks } from "../../../../shared/replyBlocks";

const SAFE_HREF_RE = /^(?:https?:|mailto:)/i;

function applyMarks(content: ReactNode, marks: readonly MarkJSON[] | undefined): ReactNode {
  if (!marks || marks.length === 0) return content;
  let node = content;
  for (const mark of marks) {
    switch (mark.type) {
      case "bold":
        node = <strong>{node}</strong>;
        break;
      case "italic":
        node = <em>{node}</em>;
        break;
      case "strike":
        node = <s>{node}</s>;
        break;
      case "code":
        node = <code>{node}</code>;
        break;
      case "link": {
        const href = typeof mark.attrs?.href === "string" ? mark.attrs.href : "";
        node = SAFE_HREF_RE.test(href) ? (
          <a href={href} rel="noreferrer" target="_blank">
            {node}
          </a>
        ) : (
          <span>{node}</span>
        );
        break;
      }
      default:
        break;
    }
  }
  return node;
}

function renderNodes(
  nodes: readonly NodeJSON[] | undefined,
  citationCounter: { next: number },
): ReactNode {
  if (!nodes || nodes.length === 0) return null;
  return nodes.map((node, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: static parsed reply blocks never reorder
    <Fragment key={index}>{renderNode(node, citationCounter)}</Fragment>
  ));
}

function renderNode(node: NodeJSON, citationCounter: { next: number }): ReactNode {
  switch (node.type) {
    case "text":
      return applyMarks(node.text ?? "", node.marks);
    case "hardBreak":
      return <br />;
    case CITATION_NODE: {
      citationCounter.next += 1;
      return (
        <span className="node-citation">
          <span className="citation-marker" aria-hidden="true">
            {citationCounter.next}
          </span>
        </span>
      );
    }
    case "inlineMath": {
      const latex = typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
      return <span className="math-inline">{latex}</span>;
    }
    case "blockMath": {
      const latex = typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
      return <div className="math-block">{latex}</div>;
    }
    case "paragraph": {
      const children = renderNodes(node.content, citationCounter);
      return <p>{children ?? <br />}</p>;
    }
    case "heading": {
      const level = typeof node.attrs?.level === "number" ? node.attrs.level : 2;
      const children = renderNodes(node.content, citationCounter);
      if (level <= 1) return <h1>{children}</h1>;
      if (level === 2) return <h2>{children}</h2>;
      if (level === 3) return <h3>{children}</h3>;
      if (level === 4) return <h4>{children}</h4>;
      if (level === 5) return <h5>{children}</h5>;
      return <h6>{children}</h6>;
    }
    case "bulletList":
      return <ul>{renderNodes(node.content, citationCounter)}</ul>;
    case "orderedList": {
      const start = typeof node.attrs?.start === "number" ? node.attrs.start : undefined;
      return <ol start={start}>{renderNodes(node.content, citationCounter)}</ol>;
    }
    case "listItem":
      return <li>{renderNodes(node.content, citationCounter)}</li>;
    case "blockquote":
      return <blockquote>{renderNodes(node.content, citationCounter)}</blockquote>;
    case "codeBlock": {
      const code = (node.content ?? []).map((each) => each.text ?? "").join("");
      return (
        <pre>
          <code>{code}</code>
        </pre>
      );
    }
    case "horizontalRule":
      return <hr />;
    case "table":
      return (
        <div className="tableWrapper">
          <table>
            <tbody>{renderNodes(node.content, citationCounter)}</tbody>
          </table>
        </div>
      );
    case "tableRow":
      return <tr>{renderNodes(node.content, citationCounter)}</tr>;
    case "tableHeader":
      return <th>{renderNodes(node.content, citationCounter)}</th>;
    case "tableCell":
      return <td>{renderNodes(node.content, citationCounter)}</td>;
    default:
      return renderNodes(node.content, citationCounter);
  }
}

const NO_CITATIONS: readonly NoteCitation[] = [];

/**
 * Lightweight static rendering of an older reply using the reply's exact Markdown + Citation
 * parser (`replyBlocks`), without mounting a TipTap editor until idle promotion or interaction.
 */
export function StaticReply({
  text,
  citations = NO_CITATIONS,
  onPromote,
}: {
  text: string;
  citations?: readonly NoteCitation[];
  onPromote?: () => void;
}) {
  const blocks = useMemo(() => replyBlocks(text, citations), [text, citations]);
  const rendered = useMemo(() => renderNodes(blocks, { next: 0 }), [blocks]);
  return (
    <div className="note-ask-reply-frame" onPointerEnter={onPromote} onFocusCapture={onPromote}>
      <div
        data-testid="note-ask-reply"
        data-static-reply="true"
        className="tiptap ProseMirror mind-editor assistant-answer-text note-ask-reply-text"
      >
        {rendered}
      </div>
    </div>
  );
}
