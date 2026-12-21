import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Editor, Node } from "@tiptap/core";
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import { act, createElement } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  LIBRARY_DESTROY,
  LIBRARY_INIT,
  LIBRARY_MOBILE_ENTER,
  LIBRARY_MOUNT_ELEMENT,
  LIBRARY_PLACEHOLDER,
  LIBRARY_REGISTER,
  LIBRARY_UNMOUNT_CLEANUP,
  LIBRARY_UNMOUNT_ELEMENT,
  PATCHED_DESTROY,
  PATCHED_INIT,
  PATCHED_MOBILE_ENTER,
  PATCHED_MOUNT_ELEMENT,
  PATCHED_PLACEHOLDER,
  PATCHED_REGISTER,
  PATCHED_UNMOUNT_CLEANUP,
  PATCHED_UNMOUNT_ELEMENT,
  patchBuild,
  VERSION,
} from "../../patches/tiptap-react.mjs";
import { mountViewerDom } from "../helpers/viewerDom";

/*
 * patches/tiptap-react.mjs, run at install, stops an editor's content mounting from drawing the
 * whole document a second time (#3188): React node views are made for real before the content is
 * there and shown when it mounts, rather than drawn empty and every node view made again.
 */

const library = join(__dirname, "..", "..", "node_modules", "@tiptap", "react");

const Document = Node.create({ name: "doc", topNode: true, content: "block+" });
const Text = Node.create({ name: "text", group: "inline" });
const Paragraph = Node.create({
  name: "paragraph",
  group: "block",
  content: "inline*",
  parseHTML: () => [{ tag: "p" }],
  renderHTML: () => ["p", 0],
});

const Box = Node.create({
  name: "box",
  group: "block",
  atom: true,
  parseHTML: () => [{ tag: "div[data-box]" }],
  renderHTML: () => ["div", { "data-box": "" }],
  addNodeView: () =>
    ReactNodeViewRenderer(() => createElement(NodeViewWrapper, { className: "box" }, "box view")),
});

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const CONTENT = {
  type: "doc",
  content: [paragraph("One"), paragraph("Two"), { type: "box" }, paragraph("Three")],
};

let mounted: ReturnType<typeof mountViewerDom> | null = null;
let editor: Editor | null = null;

afterEach(async () => {
  editor?.destroy();
  editor = null;
  await mounted?.unmount();
  mounted = null;
});

async function mountEditor() {
  mounted = mountViewerDom(() => ({ status: 200, bytes: new Uint8Array() }));
  // ProseMirror's DOM observer and animation frames loop forever in linkedom; nothing here needs them.
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("MutationObserver", undefined);
  const { window } = globalThis;
  vi.stubGlobal(
    "window",
    new Proxy(window, {
      get: (target, prop, receiver) =>
        prop === "MutationObserver" ? undefined : Reflect.get(target, prop, receiver),
    }),
  );
  editor = new Editor({
    element: document.createElement("div"),
    extensions: [Document, Paragraph, Text, Box],
    content: CONTENT,
  });
  const before = [...editor.view.dom.querySelectorAll("p")];
  await act(async () => mounted?.root.render(createElement(EditorContent, { editor })));
  return { editor, before, container: mounted.container };
}

describe("an editor's content mounting", () => {
  test("keeps every paragraph it drew and shows its React node views", async () => {
    const { editor, before, container } = await mountEditor();
    const after = [...editor.view.dom.querySelectorAll("p")];
    expect(after.map((p) => p.textContent)).toEqual(["One", "Two", "Three"]);
    expect(after.every((p, i) => p === before[i])).toBe(true);
    expect(container.querySelector(".box")?.textContent).toBe("box view");
  });

  test("shows the React node views again when the content mounts a second time", async () => {
    const { editor, container } = await mountEditor();
    await act(async () => mounted?.root.render(createElement("div")));
    await act(async () => mounted?.root.render(createElement(EditorContent, { editor })));
    expect(container.querySelector(".box")?.textContent).toBe("box view");
  });

  test("shows them again when the node views were kept across the remount", async () => {
    const { editor, container } = await mountEditor();
    const { view } = editor;
    const setProps = view.setProps.bind(view);
    view.setProps = (props) => {
      if (props.nodeViews && Object.keys(props.nodeViews).length === 0) return;
      setProps(props);
    };
    await act(async () => mounted?.root.render(createElement("div")));
    const kept = [...editor.view.dom.querySelectorAll("p")];
    await act(async () => mounted?.root.render(createElement(EditorContent, { editor })));
    expect(container.querySelector(".box")?.textContent).toBe("box view");
    expect([...editor.view.dom.querySelectorAll("p")].every((p, i) => p === kept[i])).toBe(true);
  });
  test("keeps node views and plugins intact across remount when keepAlive is set", async () => {
    const { editor, container } = await mountEditor();
    (editor as unknown as { keepAlive: boolean }).keepAlive = true;
    const pluginsBefore = editor.state.plugins;
    const kept = [...editor.view.dom.querySelectorAll("p")];
    await act(async () => mounted?.root.render(createElement("div")));
    await act(async () => mounted?.root.render(createElement(EditorContent, { editor })));
    expect(container.querySelector(".box")?.textContent).toBe("box view");
    expect([...editor.view.dom.querySelectorAll("p")].every((p, i) => p === kept[i])).toBe(true);
    expect(editor.state.plugins).toBe(pluginsBefore);
  });
});

describe("patchBuild", () => {
  const build = (init = LIBRARY_INIT) =>
    [
      "class A {",
      LIBRARY_MOUNT_ELEMENT,
      init,
      `${LIBRARY_MOBILE_ENTER}Plugin({}));`,
      LIBRARY_UNMOUNT_CLEANUP,
      LIBRARY_UNMOUNT_ELEMENT,
      "}",
      "class R {",
      LIBRARY_REGISTER,
      LIBRARY_DESTROY,
      "}",
      "function N(props) {",
      LIBRARY_PLACEHOLDER,
      "}",
    ].join("\n");

  test("sets our code in a build as the package ships it, and leaves it as it is after", () => {
    const patched = patchBuild(build());
    expect(patched.status).toBe("patched");
    for (const ours of [
      PATCHED_MOUNT_ELEMENT,
      PATCHED_INIT,
      PATCHED_MOBILE_ENTER,
      PATCHED_UNMOUNT_CLEANUP,
      PATCHED_UNMOUNT_ELEMENT,
      PATCHED_REGISTER,
      PATCHED_DESTROY,
      PATCHED_PLACEHOLDER,
    ]) {
      expect(patched.text).toContain(ours);
    }
    expect(patchBuild(patched.text)).toEqual({ status: "already", text: patched.text });
  });

  test("keeps Windows line ends", () => {
    const patched = patchBuild(build().replace(/\n/g, "\r\n"));
    expect(patched.text).toContain(PATCHED_INIT.replace(/\n/g, "\r\n"));
    expect(patched.text).not.toMatch(/[^\r]\n/);
  });

  test("stops at a build it doesn't know", () => {
    expect(() => patchBuild(build("editor.somethingElse();"))).toThrow(/#3188/);
  });
});

describe("the installed package", () => {
  test("is the version the patch is for", () => {
    const { version } = JSON.parse(readFileSync(join(library, "package.json"), "utf8"));
    expect(version).toBe(VERSION);
  });
  test.each(["dist/index.js", "dist/index.cjs"])("%s already has our code", (file) => {
    const text = readFileSync(join(library, file), "utf8");
    expect(
      patchBuild(text).status,
      "@tiptap/react isn't patched for #3188: run npm ci, which runs patches/tiptap-react.mjs.",
    ).toBe("already");
  });
});
