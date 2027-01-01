import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { flushDomObserver } from "./domObserver";

export const CompositionStartSelection = Extension.create({
  name: "compositionStartSelection",
  priority: 1101,

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("compositionStartSelection"),
        props: {
          handleDOMEvents: {
            compositionstart(view) {
              if (view.editable && !view.composing) flushDomObserver(view);
              return false;
            },
          },
        },
      }),
    ];
  },
});
