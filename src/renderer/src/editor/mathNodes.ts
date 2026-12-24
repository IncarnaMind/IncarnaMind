/// <reference path="./katexStyle.d.ts" />
import {
  type Attributes,
  type Editor,
  InputRule,
  mergeAttributes,
  Node,
  type NodeViewRenderer,
} from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { KatexOptions } from "katex";

type KatexModule = typeof import("katex")["default"];

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    inlineMath: {
      deleteInlineMath: (options: { pos: number }) => ReturnType;
    };
  }
}

export interface MathNodeOptions {
  katexOptions?: KatexOptions;
  onClick?: (node: unknown, pos: number) => void;
}

let cachedKatex: KatexModule | null = null;
let loadingKatex: Promise<KatexModule> | null = null;

/** Loads KaTeX and its stylesheet on first formula render so startup pays zero cost for math (#2006). */
export function loadKatex(): Promise<KatexModule> {
  if (cachedKatex) return Promise.resolve(cachedKatex);
  loadingKatex ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")])
    .then(([katexModule]) => {
      cachedKatex = katexModule.default;
      return cachedKatex;
    })
    .finally(() => {
      loadingKatex = null;
    });
  return loadingKatex;
}

const findInlineMath = (text: string) => {
  const pattern = /\$\$([^$\n]+?)\$\$(?!\$)/g;
  let match = pattern.exec(text);
  while (match !== null) {
    if (match.index === 0 || text[match.index - 1] !== "$") {
      return {
        index: match.index,
        text: match[0],
        data: { latex: match[1] },
      };
    }
    pattern.lastIndex = match.index + 1;
    match = pattern.exec(text);
  }
  return null;
};

function renderFormula(
  katex: KatexModule,
  latex: string,
  target: HTMLElement,
  wrapper: HTMLElement,
  errorClass: string,
  katexOptions?: KatexOptions,
): void {
  try {
    katex.render(latex, target, katexOptions);
    wrapper.classList.remove(errorClass);
  } catch {
    wrapper.textContent = latex;
    wrapper.classList.add(errorClass);
  }
}

const noOptions = (): MathNodeOptions => ({ onClick: undefined, katexOptions: undefined });

const latexAttribute = (): Attributes => ({
  latex: {
    default: "",
    parseHTML: (element) => element.getAttribute("data-latex"),
    renderHTML: (attributes) => ({ "data-latex": attributes.latex }),
  },
});

const latexText = ({ node }: { node: ProseMirrorNode }) => `$${node.attrs.latex}$`;

/** Draws a formula: a block's in a box of its own inside the node, an inline one's in the node. */
function formulaView(
  { options, editor }: { options: MathNodeOptions; editor: Editor },
  tag: "div" | "span",
): NodeViewRenderer {
  const { katexOptions, onClick } = options;
  const kind = tag === "div" ? "block-math" : "inline-math";
  return ({ node, getPos }) => {
    const wrapper: HTMLElement = document.createElement(tag);
    const latex = String(node.attrs.latex ?? "");
    wrapper.className = "tiptap-mathematics-render";
    if (editor.isEditable) wrapper.classList.add("tiptap-mathematics-render--editable");
    wrapper.dataset.type = kind;
    wrapper.setAttribute("data-latex", latex);
    let target: HTMLElement = wrapper;
    if (tag === "div") {
      target = document.createElement("div");
      target.className = "block-math-inner";
      wrapper.appendChild(target);
    }

    let destroyed = false;
    const draw = (katex: KatexModule) =>
      renderFormula(katex, latex, target, wrapper, `${kind}-error`, katexOptions);
    if (cachedKatex) {
      draw(cachedKatex);
    } else {
      target.textContent = latex;
      void loadKatex().then((katex) => {
        if (!destroyed) draw(katex);
      });
    }

    const handleClick = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const pos = getPos();
      if (pos == null) return;
      onClick?.(node, pos);
    };
    if (onClick) wrapper.addEventListener("click", handleClick);
    return {
      dom: wrapper,
      destroy() {
        destroyed = true;
        wrapper.removeEventListener("click", handleClick);
      },
    };
  };
}

export const BlockMath = Node.create<MathNodeOptions>({
  name: "blockMath",
  group: "block",
  atom: true,

  addOptions: noOptions,
  addAttributes: latexAttribute,

  parseHTML() {
    return [{ tag: 'div[data-type="block-math"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-type": "block-math" })];
  },

  renderText: latexText,

  addInputRules() {
    return [
      new InputRule({
        find: /^\$\$\$([^$]+)\$\$\$$/,
        handler: ({ state, range, match }) => {
          const [, latex = ""] = match;
          const { tr } = state;
          const $from = state.doc.resolve(range.from);
          const node = this.type.create({ latex });
          const replacement =
            $from.depth > 0 &&
            $from.parent.isTextblock &&
            range.from === $from.start() &&
            range.to === $from.end() &&
            $from.node(-1).canReplaceWith($from.index(-1), $from.indexAfter(-1), this.type)
              ? { from: $from.before(), to: $from.after() }
              : range;
          tr.replaceWith(replacement.from, replacement.to, node);
        },
      }),
    ];
  },

  addNodeView() {
    return formulaView(this, "div");
  },
});

export const InlineMath = Node.create<MathNodeOptions>({
  name: "inlineMath",
  group: "inline",
  inline: true,
  atom: true,

  addOptions: noOptions,
  addAttributes: latexAttribute,

  addCommands() {
    return {
      deleteInlineMath:
        ({ pos }) =>
        ({ editor, tr }) => {
          const node = editor.state.doc.nodeAt(pos);
          if (!node || node.type.name !== this.name) return false;
          tr.delete(pos, pos + node.nodeSize);
          return true;
        },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-type="inline-math"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, { "data-type": "inline-math" })];
  },

  renderText: latexText,

  addInputRules() {
    return [
      new InputRule({
        find: findInlineMath,
        handler: ({ state, range, match }) => {
          const latex = (match.data as { latex?: unknown } | undefined)?.latex;
          if (typeof latex !== "string") return null;
          state.tr.replaceWith(range.from, range.to, this.type.create({ latex }));
        },
      }),
    ];
  },

  addNodeView() {
    return formulaView(this, "span");
  },
});
