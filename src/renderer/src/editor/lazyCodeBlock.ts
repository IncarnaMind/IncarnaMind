import { type Editor, findChildren, InputRule, isNodeActive } from "@tiptap/core";
import { CodeBlock } from "@tiptap/extension-code-block";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Transform } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { InvalidInputError } from "../../../core/errors";
import { useNotices } from "../notices";
import { rangeLossesAs, selectionLossesAs } from "./blockKindLoss";
import { type CodeHighlighter, getCodeHighlighter, loadCodeHighlighter } from "./codeLanguages";

interface HighlightLeaf {
  text: string;
  classes: string[];
}

interface HastNode {
  type?: string;
  value?: string;
  properties?: { className?: string[] };
  children?: HastNode[];
}

function flattenNodes(nodes: readonly HastNode[], className: string[] = []): HighlightLeaf[] {
  const out: HighlightLeaf[] = [];
  for (const node of nodes) {
    const classes = [...className, ...(node.properties?.className ?? [])];
    if (node.children) out.push(...flattenNodes(node.children, classes));
    else if (node.value !== undefined) out.push({ text: node.value, classes });
  }
  return out;
}

function buildDecorations(
  doc: ProseMirrorNode,
  name: string,
  lowlight: CodeHighlighter | null,
  defaultLanguage: string | null,
): DecorationSet {
  const blocks = findChildren(doc, (node) => node.type.name === name);
  if (blocks.length === 0 || !lowlight) return DecorationSet.empty;

  const decorations: Decoration[] = [];
  for (const block of blocks) {
    let from = block.pos + 1;
    const language = (block.node.attrs.language as string | null) || defaultLanguage;
    const tree =
      language && lowlight.registered(language)
        ? lowlight.highlight(language, block.node.textContent)
        : lowlight.highlightAuto(block.node.textContent);
    for (const leaf of flattenNodes(tree.children as HastNode[])) {
      const to = from + leaf.text.length;
      if (leaf.classes.length > 0) {
        decorations.push(Decoration.inline(from, to, { class: leaf.classes.join(" ") }));
      }
      from = to;
    }
  }
  return DecorationSet.create(doc, decorations);
}

function hasCodeBlock(doc: ProseMirrorNode, name: string): boolean {
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    if (node.type.name === name) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

function createLazyHighlightPlugin(name: string, defaultLanguage: string | null): Plugin {
  const key = new PluginKey<DecorationSet>("lowlight");
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: (_, { doc }) => buildDecorations(doc, name, getCodeHighlighter(), defaultLanguage),
      apply: (transaction, decorationSet, oldState, newState) => {
        if (transaction.getMeta(key) === true) {
          return buildDecorations(newState.doc, name, getCodeHighlighter(), defaultLanguage);
        }
        const lowlight = getCodeHighlighter();
        if (!lowlight) return DecorationSet.empty;
        const oldNodeName = oldState.selection.$head.parent.type.name;
        const newNodeName = newState.selection.$head.parent.type.name;
        const oldNodes = findChildren(oldState.doc, (node) => node.type.name === name);
        const newNodes = findChildren(newState.doc, (node) => node.type.name === name);
        const touched =
          transaction.docChanged &&
          (oldNodeName === name ||
            newNodeName === name ||
            newNodes.length !== oldNodes.length ||
            transaction.steps.some((step) => {
              const range = step as { from?: number; to?: number };
              return (
                range.from !== undefined &&
                range.to !== undefined &&
                oldNodes.some(
                  (node) =>
                    node.pos >= (range.from as number) &&
                    node.pos + node.node.nodeSize <= (range.to as number),
                )
              );
            }));
        if (touched) {
          return buildDecorations(transaction.doc, name, lowlight, defaultLanguage);
        }
        return decorationSet.map(transaction.mapping, transaction.doc);
      },
    },
    view(editorView) {
      let destroyed = false;
      let highlighted = getCodeHighlighter() !== null;
      const triggerIfNeeded = (doc: ProseMirrorNode) => {
        if (highlighted || !hasCodeBlock(doc, name)) return;
        const refresh = () => {
          highlighted = true;
          if (!destroyed) editorView.dispatch(editorView.state.tr.setMeta(key, true));
        };
        if (getCodeHighlighter()) refresh();
        else void loadCodeHighlighter().then(refresh);
      };
      triggerIfNeeded(editorView.state.doc);
      return {
        update(view) {
          triggerIfNeeded(view.state.doc);
        },
        destroy() {
          destroyed = true;
        },
      };
    },
    props: {
      decorations(state) {
        return key.getState(state);
      },
    },
  });
}

export function notifyCodeBlockTextOnly(): void {
  useNotices.getState().showError(new InvalidInputError({ key: "editor.codeBlock.textOnly" }));
}

export function toggleCodeBlockOrNotify(editor: Editor): boolean {
  const codeBlock = editor.schema.nodes.codeBlock;
  if (
    codeBlock &&
    !isNodeActive(editor.state, codeBlock) &&
    selectionLossesAs(editor.state, codeBlock).length > 0
  ) {
    notifyCodeBlockTextOnly();
    return true;
  }
  return editor.commands.toggleCodeBlock();
}

export const LazyCodeBlock = CodeBlock.extend({
  addOptions() {
    return {
      ...this.parent?.(),
      languageClassPrefix: "language-",
      exitOnTripleEnter: true,
      exitOnArrowDown: true,
      exitOnArrowUp: true,
      defaultLanguage: null,
      enableTabIndentation: false,
      tabSize: 4,
      HTMLAttributes: {},
    };
  },

  addCommands() {
    return {
      setCodeBlock:
        (attributes) =>
        ({ state, commands }) => {
          if (selectionLossesAs(state, this.type).length > 0) return false;
          return commands.setNode(this.name, attributes);
        },
      toggleCodeBlock:
        (attributes) =>
        ({ state, commands }) => {
          if (
            !isNodeActive(state, this.type, attributes) &&
            selectionLossesAs(state, this.type).length > 0
          ) {
            return false;
          }
          return commands.toggleNode(this.name, "paragraph", attributes);
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      "Mod-Alt-c": () => toggleCodeBlockOrNotify(this.editor),
    };
  },

  addInputRules() {
    const rules = this.parent?.() ?? [];
    return rules.map(
      (rule) =>
        new InputRule({
          find: rule.find,
          undoable: rule.undoable,
          handler: (props) => {
            const delTo = Math.min(props.range.to, props.state.doc.content.size);
            const afterDelete = new Transform(props.state.doc).delete(props.range.from, delTo).doc;
            if (
              rangeLossesAs(afterDelete, props.range.from, props.range.from, this.type).length > 0
            ) {
              return null;
            }
            return rule.handler(props);
          },
        }),
    );
  },

  addProseMirrorPlugins() {
    return [
      ...(this.parent?.() ?? []),
      createLazyHighlightPlugin(this.name, this.options.defaultLanguage ?? null),
    ];
  },
});
