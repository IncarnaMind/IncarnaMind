import { Extension, isMacOS } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

const PLAIN_DELETE = {
  key: "Delete",
  code: "Delete",
  keyCode: 46,
  which: 46,
  bubbles: true,
  cancelable: true,
} as const;

function plainDeleteEvent(view: EditorView): KeyboardEvent {
  const Ctor = view.dom.ownerDocument.defaultView?.KeyboardEvent;
  if (Ctor) return new Ctor("keydown", PLAIN_DELETE);
  const event = {
    ...PLAIN_DELETE,
    type: "keydown",
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
    defaultPrevented: false,
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  return event as unknown as KeyboardEvent;
}

/**
 * On macOS, Shift+Delete is forward Delete rather than Cut: forward it through the editor's
 * plain Delete handlers so one-piece Blocks, waiting changes, and hidden words behave identically
 * to Delete. On Linux and Windows Shift+Delete stays Cut.
 */
export const MacShiftDelete = Extension.create({
  name: "macShiftDelete",
  priority: 2100,
  addProseMirrorPlugins() {
    const { editor } = this;
    let forwarding = false;
    return [
      new Plugin({
        key: new PluginKey("macShiftDelete"),
        props: {
          handleKeyDown(view, event) {
            if (
              forwarding ||
              !isMacOS() ||
              !editor.isEditable ||
              view.composing ||
              event.isComposing ||
              event.keyCode === 229 ||
              event.key !== "Delete" ||
              !event.shiftKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.altKey
            )
              return false;
            forwarding = true;
            try {
              const plain = plainDeleteEvent(view);
              if (
                view.someProp("handleKeyDown", (fn) => fn(view, plain)) ||
                plain.defaultPrevented
              ) {
                event.preventDefault();
                return true;
              }
            } finally {
              forwarding = false;
            }
            return false;
          },
        },
      }),
    ];
  },
});
