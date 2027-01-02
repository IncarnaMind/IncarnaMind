import type { Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { frontMind } from "../app";

export interface KeyPlace {
  at: number;
  mode: "text" | "object" | "before-object" | "after-object" | "start" | "end" | "cell";
  cellRange?: { anchor: number; head: number };
  names: string[];
  inListOrTable: boolean;
}

export interface KeyObject {
  key: string;
  from: number;
  to: number;
  value: string;
  hidden?: boolean;
}

export interface KeyReading {
  document: unknown;
  visible: string;
  visibleBeforeCaret: string;
  visibleLineBeforeCaret: string;
  visibleLineAfterCaret: string;
  visibleSelected: string;
  visibleOutsideSelection: string;
  visibleBlocks: number;
  visibleBreaks: number;
  hidden: Record<string, string>;
  objects: KeyObject[];
  marks: KeyObject[];
  screenProblems: string[];
  selection: {
    from: number;
    to: number;
    empty: boolean;
    visible: boolean;
    type: string;
    kind: string;
    ranges: { from: number; to: number }[];
  };
}

export function placesOf(window: Page): Promise<KeyPlace[]> {
  return frontMind(window)
    .getByTestId("mind-editor")
    .evaluate((dom) => {
      const editor = (dom as unknown as { editor: Editor }).editor;
      const places = new Map<string, KeyPlace>();
      const visible = (target: Node | null) => {
        let element = target instanceof HTMLElement ? target : target?.parentElement;
        while (element && element !== dom) {
          const style = getComputedStyle(element);
          if (style.display === "none" || style.visibility === "hidden") return false;
          element = element.parentElement;
        }
        return target !== null;
      };
      const add = (
        at: number,
        mode: KeyPlace["mode"],
        name: string,
        inListOrTable: boolean,
        cellRange?: { anchor: number; head: number },
      ) => {
        const key = cellRange ? `${mode}:${cellRange.anchor}:${cellRange.head}` : `${mode}:${at}`;
        const prior = places.get(key);
        if (prior) {
          prior.names.push(name);
          prior.inListOrTable ||= inListOrTable;
        } else {
          places.set(key, {
            at,
            mode,
            ...(cellRange ? { cellRange } : {}),
            names: [name],
            inListOrTable,
          });
        }
      };
      const insideListOrTable = (at: number) => {
        const resolved = editor.state.doc.resolve(
          Math.max(0, Math.min(at, editor.state.doc.content.size)),
        );
        for (let depth = resolved.depth; depth >= 0; depth -= 1)
          if (
            ["bulletList", "orderedList", "taskList", "table"].includes(
              resolved.node(depth).type.name,
            )
          )
            return true;
        return false;
      };
      editor.state.doc.descendants((node, at) => {
        const target = editor.view.nodeDOM(at);
        const resolved = editor.state.doc.resolve(at);
        let owner = "";
        for (let depth = resolved.depth; depth > 0; depth -= 1) {
          const id = resolved.node(depth).attrs.id;
          if (typeof id === "string" && id !== "") {
            owner = `@${id}`;
            break;
          }
        }
        const name = `${node.type.name}:${String(node.attrs.id ?? at)}${node.isText ? owner : ""}`;
        const context = insideListOrTable(at);
        if (!visible(target)) return false;
        if (node.isTextblock) {
          const spans: { from: number; to: number }[] = [];
          node.descendants((child, offset) => {
            const pos = at + 1 + offset;
            if ((child.isText || child.isAtom) && visible(editor.view.nodeDOM(pos)))
              spans.push({ from: pos, to: pos + child.nodeSize });
            return !child.isAtom;
          });
          add(spans[0]?.from ?? at + 1, "text", `${name}:start`, context);
          add(spans.at(-1)?.to ?? at + 1 + node.content.size, "text", `${name}:end`, context);
        }
        if (node.isText && node.marks.length) {
          const marks = node.marks.map((mark) => mark.type.name).join("+");
          add(at, "text", `${name}:${marks}:before`, context);
          add(at + node.nodeSize, "text", `${name}:${marks}:after`, context);
        }
        if (node.isAtom && !node.isText) {
          if (node.isInline) {
            add(at, "text", `${name}:before`, context);
            add(at + node.nodeSize, "text", `${name}:after`, context);
          } else {
            add(at, "before-object", `${name}:before`, context);
            add(at, "after-object", `${name}:after`, context);
          }
          if (node.type.spec.selectable !== false) add(at, "object", `${name}:selected`, context);
          return false;
        }
        if (
          ["table", "tableRow", "tableCell", "tableHeader"].includes(node.type.name) &&
          node.type.spec.selectable !== false
        ) {
          add(at, "before-object", `${name}:before`, context);
          add(at, "after-object", `${name}:after`, context);
          if (node.type.name === "tableCell" || node.type.name === "tableHeader") {
            add(at, "cell", `${name}:selected`, true, { anchor: at, head: at });
          } else {
            let firstCell = -1;
            let lastCell = -1;
            node.descendants((child, offset) => {
              if (child.type.name === "tableCell" || child.type.name === "tableHeader") {
                const pos = at + 1 + offset;
                if (firstCell < 0) firstCell = pos;
                lastCell = pos;
                return false;
              }
              return true;
            });
            if (firstCell >= 0 && lastCell >= 0) {
              add(at, "cell", `${name}:selected`, true, { anchor: firstCell, head: lastCell });
            }
          }
        } else if (
          ["bulletList", "orderedList", "taskList", "listItem", "taskItem", "blockquote"].includes(
            node.type.name,
          ) &&
          node.type.spec.selectable !== false
        ) {
          add(at, "before-object", `${name}:before`, context);
          add(at, "after-object", `${name}:after`, context);
          add(at, "object", `${name}:selected`, context);
        }
        return true;
      });
      add(0, "start", "Note:start", false);
      add(editor.state.doc.content.size, "end", "Note:end", false);
      return [...places.values()];
    });
}

export function readingOf(window: Page): Promise<KeyReading> {
  return frontMind(window)
    .getByTestId("mind-editor")
    .evaluate((dom) => {
      const editor = (dom as unknown as { editor: Editor }).editor;
      const { doc, selection } = editor.state;
      const hidden: Record<string, string> = {};
      const objects: KeyObject[] = [];
      const marks: KeyObject[] = [];
      const screenProblems: string[] = [];
      const counts = new Map<string, number>();
      let visible = "";
      let visibleBeforeCaret = "";
      let visibleLineBeforeCaret = "";
      let visibleLineAfterCaret = "";
      let visibleSelected = "";
      let visibleOutsideSelection = "";
      let visibleBlocks = 0;
      let visibleBreaks = 0;
      let lineAfterEnded = false;
      const selRanges = selection.ranges
        .map((r) => ({ from: r.$from.pos, to: r.$to.pos }))
        .sort((a, b) => a.from - b.from);
      const selKind = String((selection.toJSON() as { type?: unknown }).type ?? "");
      const isVisible = (target: Node | null) => {
        let element = target instanceof HTMLElement ? target : target?.parentElement;
        while (element && element !== dom) {
          const style = getComputedStyle(element);
          if (style.display === "none" || style.visibility === "hidden") return false;
          element = element.parentElement;
        }
        return target !== null;
      };
      doc.descendants((node, at) => {
        if (node.isTextblock && isVisible(editor.view.nodeDOM(at))) visibleBlocks += 1;
        const proposal = node.attrs.proposal as { id?: string; kind?: string } | null | undefined;
        if (proposal?.id)
          marks.push({
            key: `proposalBlock:${proposal.id}:${proposal.kind ?? ""}`,
            from: at,
            to: at + node.nodeSize,
            value: JSON.stringify({ proposal, text: node.textContent }),
          });
        if (node.isAtom && !node.isText) {
          const type = node.type.name;
          if (type === "hardBreak") {
            if (isVisible(editor.view.nodeDOM(at))) visibleBreaks += 1;
            if (at >= selection.$from.start() && at < selection.from) visibleLineBeforeCaret = "";
            if (at >= selection.to && at < selection.$to.end()) lineAfterEnded = true;
          }
          const element = editor.view.nodeDOM(at);
          if (type === "wordBlock" && isVisible(element) && element instanceof HTMLElement) {
            const drawn = [...element.querySelectorAll(".word-atom-line")]
              .map((line) => line.textContent ?? "")
              .join("\n");
            if (typeof node.attrs.text === "string" && node.attrs.text && drawn !== node.attrs.text)
              screenProblems.push(`Word text at ${at} differs from its stored words`);
          }
          if (
            type === "picture" &&
            isVisible(element) &&
            element instanceof HTMLElement &&
            typeof node.attrs.alt === "string" &&
            node.attrs.alt
          ) {
            const caption = element.querySelector<HTMLInputElement>('[data-testid="picture-alt"]');
            if (!caption || !isVisible(caption) || caption.value !== node.attrs.alt)
              screenProblems.push(`Picture caption at ${at} differs from its stored words`);
          }
          if (
            type === "chart" &&
            isVisible(element) &&
            element instanceof HTMLElement &&
            typeof node.attrs.title === "string" &&
            node.attrs.title
          ) {
            const title = element.querySelector('[data-testid="chart-title"]');
            if (!title || !isVisible(title) || !title.textContent?.includes(node.attrs.title))
              screenProblems.push(`Chart title at ${at} differs from its stored words`);
          }
          const number = counts.get(type) ?? 0;
          counts.set(type, number + 1);
          const key = `${type}:${String(node.attrs.id ?? node.attrs.documentId ?? number)}`;
          objects.push({
            key,
            from: at,
            to: at + node.nodeSize,
            value: JSON.stringify(node.toJSON()),
            hidden: !isVisible(element),
          });
          return false;
        }
        if (!node.isText) return true;
        const text = node.text ?? "";
        const target = editor.view.nodeDOM(at);
        if (!target) {
          screenProblems.push(`text at ${at} has no screen mapping`);
          return false;
        }
        const shown = isVisible(target);
        const change = node.marks.find((mark) => mark.type.name === "proposalDelete");
        const resolved = doc.resolve(at);
        if (shown) {
          visible += text;
          visibleBeforeCaret += text.slice(
            0,
            Math.max(0, Math.min(text.length, selection.from - at)),
          );
          if (at >= selection.$from.start())
            visibleLineBeforeCaret += text.slice(
              0,
              Math.max(0, Math.min(text.length, selection.from - at)),
            );
          if (!lineAfterEnded && at >= selection.$to.start() && at < selection.$to.end())
            visibleLineAfterCaret += text.slice(
              Math.max(0, Math.min(text.length, selection.to - at)),
            );
          if (selRanges.length <= 1) {
            const start = Math.max(0, Math.min(text.length, selection.from - at));
            const end = Math.max(0, Math.min(text.length, selection.to - at));
            visibleSelected += text.slice(start, end);
            visibleOutsideSelection += text.slice(0, start) + text.slice(end);
          } else {
            let cursor = 0;
            for (const r of selRanges) {
              const start = Math.max(cursor, Math.min(text.length, r.from - at));
              const end = Math.max(start, Math.min(text.length, r.to - at));
              if (start > cursor) visibleOutsideSelection += text.slice(cursor, start);
              if (end > start) visibleSelected += text.slice(start, end);
              cursor = end;
            }
            if (cursor < text.length) visibleOutsideSelection += text.slice(cursor);
          }
          if (!target?.textContent?.includes(text)) {
            const start = editor.view.domAtPos(at);
            const end = editor.view.domAtPos(at + node.nodeSize);
            const range = document.createRange();
            range.setStart(start.node, start.offset);
            range.setEnd(end.node, end.offset);
            if (!range.toString().includes(text)) screenProblems.push(`text at ${at} is not drawn`);
          }
        } else {
          let key = change?.attrs.id as string | null | undefined;
          for (let depth = resolved.depth; !key && depth > 0; depth -= 1) {
            const attrs = resolved.node(depth).attrs as { id?: string; proposal?: { id?: string } };
            key = attrs.proposal?.id ?? attrs.id;
          }
          const name = key ?? `hidden:${at}`;
          hidden[name] = (hidden[name] ?? "") + text;
        }
        for (const mark of node.marks) {
          if (
            ![
              "claimCheck",
              "proposalInsert",
              "proposalDelete",
              "generated",
              "bold",
              "link",
            ].includes(mark.type.name)
          )
            continue;
          const id =
            typeof mark.attrs.id === "string" && mark.attrs.id !== ""
              ? mark.attrs.id
              : `${JSON.stringify(mark.attrs)}:${text}`;
          marks.push({
            key: `${mark.type.name}:${id}`,
            from: at,
            to: at + node.nodeSize,
            value: JSON.stringify({ text, attrs: mark.attrs }),
          });
        }
        return false;
      });
      const anchor = document.getSelection()?.anchorNode ?? null;
      const selectionVisible =
        selKind === "cell"
          ? dom.contains(document.activeElement) && isVisible(editor.view.nodeDOM(selection.from))
          : dom.contains(anchor) && isVisible(anchor);
      return {
        document: doc.toJSON(),
        visible,
        visibleBeforeCaret,
        visibleLineBeforeCaret,
        visibleLineAfterCaret,
        visibleSelected,
        visibleOutsideSelection,
        visibleBlocks,
        visibleBreaks,
        hidden,
        objects,
        marks,
        screenProblems,
        selection: {
          from: selection.from,
          to: selection.to,
          empty: selection.empty,
          visible: selectionVisible,
          type: selection.constructor.name,
          kind: selKind,
          ranges: selRanges,
        },
      };
    });
}
