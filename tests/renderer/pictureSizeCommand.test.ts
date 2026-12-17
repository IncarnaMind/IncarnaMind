import type { Editor } from "@tiptap/core";
import { Schema } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { BRIDGE_KEY, FILES_BRIDGE_KEY } from "../../src/shared/bridge";
import { stubEditorDom } from "../helpers/editorDom";

const state = vi.hoisted(() => ({ editor: null as Editor | null }));
vi.mock("../../src/renderer/src/editor/noteKeymap", () => ({ noteHolding: () => state.editor }));
vi.mock("../../src/renderer/src/i18n", () => ({ useT: () => (key: string) => key }));
vi.mock("../../src/renderer/src/editor/Popover", () => ({
  Popover: ({ children }: { children: ReactNode }) =>
    createElement("div", { "data-testid": "picture-size-popover" }, children),
}));

import type { CommandContext } from "../../src/renderer/src/commands/registry";
import type { PictureResizeFrameProps } from "../../src/renderer/src/editor/PictureResizeFrame";

afterEach(() => {
  state.editor = null;
  vi.unstubAllGlobals();
});

test("Picture size opens for the selected picture without waiting for an animation frame", async () => {
  stubEditorDom();
  const bridge = new Proxy({}, { get: () => () => () => undefined });
  Object.assign(window, { [BRIDGE_KEY]: bridge, [FILES_BRIDGE_KEY]: bridge });
  const { pictureCommands } = await import("../../src/renderer/src/commands/pictures");
  const { PictureResizeFrame } = await import("../../src/renderer/src/editor/PictureResizeFrame");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("CustomEvent", window.CustomEvent);
  const frames: (() => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
    frames.push(callback);
    return frames.length;
  });
  const schema = new Schema({
    nodes: {
      doc: { content: "block+" },
      picture: {
        group: "block",
        attrs: { id: {}, width: { default: 300 }, height: { default: 150 } },
      },
      paragraph: { group: "block", content: "text*" },
      text: { group: "inline" },
    },
  });
  const doc = schema.node("doc", null, [
    schema.node("picture", { id: "picture-1" }),
    schema.node("paragraph"),
  ]);
  const node = doc.child(0);
  const host = document.createElement("div");
  document.body.append(host);
  const editor = {
    isDestroyed: false,
    isEditable: true,
    state: { doc, selection: TextSelection.create(doc, 2) },
    view: { dom: host },
    commands: {
      setNodeSelection: (pos: number) => {
        editor.state.selection = NodeSelection.create(doc, pos);
      },
    },
  } as unknown as Editor;
  state.editor = editor;
  const root = createRoot(host);
  const renderFrame = (selected: boolean) => {
    const props: PictureResizeFrameProps = {
      editor,
      node,
      getPos: () => 0,
      imageRef: { current: null },
      selected,
      editable: true,
      updateAttributes: () => undefined,
      onReturnFocus: () => undefined,
      children: createElement("img"),
    };
    return createElement(PictureResizeFrame, props);
  };
  await act(async () => root.render(renderFrame(false)));
  const command = pictureCommands.find((item) => item.id === "picture.size");
  if (!command) throw new Error("Missing Picture size command");
  const context: CommandContext = {
    focus: { kind: "block", id: "picture-1" },
    selection: [],
    surface: "mind",
  };
  expect(command.when?.(context)).toBe(true);
  await act(async () => {
    command.run(context);
    root.render(renderFrame(true));
  });
  expect(document.querySelector('[data-testid="picture-size-popover"]')).not.toBeNull();
  expect(document.querySelector('[data-testid="picture-size-width"]')).not.toBeNull();
  expect(frames).toHaveLength(0);
  await act(async () => root.unmount());
  host.remove();
});
