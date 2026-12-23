/// <reference path="./katexStyle.d.ts" />
import { InputRule, mergeAttributes, Node } from "@tiptap/core";
import type { KatexOptions } from "katex";

type KatexModule = typeof import("katex")["default"];

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    blockMath: {
      insertBlockMath: (options: { latex: string; pos?: number }) => ReturnType;
      deleteBlockMath: (options?: { pos?: number }) => ReturnType;
      updateBlockMath: (options?: { latex?: string; pos?: number }) => ReturnType;
    };
    inlineMath: {
      insertInlineMath: (options: { latex: string; pos?: number }) => ReturnType;
      deleteInlineMath: (options?: { pos?: number }) => ReturnType;
      updateInlineMath: (options?: { latex: string; pos?: number }) => ReturnType;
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

export const BlockMath = Node.create<MathNodeOptions>({
  name: "blockMath",
  group: "block",
  atom: true,

  addOptions() {
    return { onClick: undefined, katexOptions: undefined };
  },

  addAttributes() {
    return {
      latex: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-latex"),
        renderHTML: (attributes) => ({ "data-latex": attributes.latex }),
      },
    };
  },

  addCommands() {
    return {
      insertBlockMath:
        ({ latex, pos }) =>
        ({ commands, editor }) => {
          if (!latex) return false;
          return commands.insertContentAt(pos ?? editor.state.selection.from, {
            type: this.name,
            attrs: { latex },
          });
        },
      deleteBlockMath:
        (options) =>
        ({ editor, tr }) => {
          const pos = options?.pos ?? editor.state.selection.$from.pos;
          const node = editor.state.doc.nodeAt(pos);
          if (!node || node.type.name !== this.name) return false;
          tr.delete(pos, pos + node.nodeSize);
          return true;
        },
      updateBlockMath:
        (options) =>
        ({ editor, tr }) => {
          const pos = options?.pos ?? editor.state.selection.$from.pos;
          const node = editor.state.doc.nodeAt(pos);
          if (!node || node.type.name !== this.name) return false;
          tr.setNodeMarkup(pos, this.type, {
            ...node.attrs,
            latex: options?.latex ?? node.attrs.latex,
          });
          return true;
        },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="block-math"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-type": "block-math" })];
  },

  renderText({ node }) {
    return `$${node.attrs.latex}$`;
  },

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
    const { katexOptions, onClick } = this.options;
    return ({ node, getPos }) => {
      const wrapper = document.createElement("div");
      const inner = document.createElement("div");
      const latex = String(node.attrs.latex ?? "");
      wrapper.className = "tiptap-mathematics-render";
      if (this.editor.isEditable) wrapper.classList.add("tiptap-mathematics-render--editable");
      inner.className = "block-math-inner";
      wrapper.dataset.type = "block-math";
      wrapper.setAttribute("data-latex", latex);
      wrapper.appendChild(inner);

      let destroyed = false;
      if (cachedKatex) {
        renderFormula(cachedKatex, latex, inner, wrapper, "block-math-error", katexOptions);
      } else {
        inner.textContent = latex;
        void loadKatex().then((katex) => {
          if (!destroyed)
            renderFormula(katex, latex, inner, wrapper, "block-math-error", katexOptions);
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
  },
});

export const InlineMath = Node.create<MathNodeOptions>({
  name: "inlineMath",
  group: "inline",
  inline: true,
  atom: true,

  addOptions() {
    return { onClick: undefined, katexOptions: undefined };
  },

  addAttributes() {
    return {
      latex: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-latex"),
        renderHTML: (attributes) => ({ "data-latex": attributes.latex }),
      },
    };
  },

  addCommands() {
    return {
      insertInlineMath:
        ({ latex, pos }) =>
        ({ editor, tr }) => {
          if (!latex) return false;
          const from = pos ?? editor.state.selection.from;
          tr.replaceWith(from, from, this.type.create({ latex }));
          return true;
        },
      deleteInlineMath:
        (options) =>
        ({ editor, tr }) => {
          const pos = options?.pos ?? editor.state.selection.$from.pos;
          const node = editor.state.doc.nodeAt(pos);
          if (!node || node.type.name !== this.name) return false;
          tr.delete(pos, pos + node.nodeSize);
          return true;
        },
      updateInlineMath:
        (options) =>
        ({ editor, tr }) => {
          const pos = options?.pos ?? editor.state.selection.$from.pos;
          const node = editor.state.doc.nodeAt(pos);
          if (!node || node.type.name !== this.name) return false;
          tr.setNodeMarkup(pos, this.type, {
            ...node.attrs,
            latex: options?.latex ?? node.attrs.latex,
          });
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

  renderText({ node }) {
    return `$${node.attrs.latex}$`;
  },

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
    const { katexOptions, onClick } = this.options;
    return ({ node, getPos }) => {
      const wrapper = document.createElement("span");
      const latex = String(node.attrs.latex ?? "");
      wrapper.className = "tiptap-mathematics-render";
      if (this.editor.isEditable) wrapper.classList.add("tiptap-mathematics-render--editable");
      wrapper.dataset.type = "inline-math";
      wrapper.setAttribute("data-latex", latex);

      let destroyed = false;
      if (cachedKatex) {
        renderFormula(cachedKatex, latex, wrapper, wrapper, "inline-math-error", katexOptions);
      } else {
        wrapper.textContent = latex;
        void loadKatex().then((katex) => {
          if (!destroyed)
            renderFormula(katex, latex, wrapper, wrapper, "inline-math-error", katexOptions);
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
  },
});
