// Run as postinstall, with Node's built-ins only: changes @tiptap/react's two builds (dist/index.js
// and dist/index.cjs) so an editor's content mounting no longer draws the whole document again
// (#3188). The library draws a React node view made before its content mounts as an empty span,
// then gives the view new node views when the content mounts so that each is made again for real;
// ProseMirror takes new node views as a reason to draw every block again, a very long Note's whole
// drawing each time its tab shows. A React node view is made for real at once instead, each React
// renderer is kept with its editor, and the content mounting shows the ones alive. When the view's
// node views were taken away (the content unmounting does that), they are made again as before.
// Code already ours is left as it is. Code that isn't the library's own, found once, stops the
// install: an upgrade of the library waits until someone has looked.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const VERSION = "3.31.4";
const BUILDS = ["dist/index.js", "dist/index.cjs"];

export const LIBRARY_INIT = "\t\t\teditor.createNodeViews();\n";
export const PATCHED_INIT = [
  "\t\t\tif (Object.keys(editor.view.props.nodeViews ?? {}).length === 0) editor.createNodeViews();",
  "\t\t\telse for (const renderer of editor.reactRenderers ?? []) if (renderer.reactElement) editor.contentComponent.setRenderer(renderer.id, renderer);",
  "",
].join("\n");

export const LIBRARY_REGISTER =
  "\t\teditor === null || editor === void 0 || (_editor$contentCompon = editor.contentComponent) === null || _editor$contentCompon === void 0 || _editor$contentCompon.setRenderer(this.id, this);\n";
export const PATCHED_REGISTER = `\t\tif (editor) (editor.reactRenderers ??= new Set()).add(this);\n${LIBRARY_REGISTER}`;

export const LIBRARY_DESTROY = "\t\tthis.destroyed = true;\n\t\tconst editor = this.editor;\n";
export const PATCHED_DESTROY = `${LIBRARY_DESTROY}\t\teditor?.reactRenderers?.delete(this);\n`;

export const LIBRARY_PLACEHOLDER = "\t\tif (!props.editor.contentComponent) return {\n";
export const PATCHED_PLACEHOLDER = "\t\tif (false) return {\n";

export const LIBRARY_MOUNT_ELEMENT = "\t\t\teditor.setOptions({ element });\n";
export const PATCHED_MOUNT_ELEMENT = "\t\t\teditor.options.element = element;\n";

export const LIBRARY_MOBILE_ENTER = "\t\t\teditor.registerPlugin(new ";
export const PATCHED_MOBILE_ENTER =
  "\t\t\tif (!mobileEnterPluginKey.get(editor.state)) editor.registerPlugin(new ";

export const LIBRARY_UNMOUNT_CLEANUP =
  "\t\tif (!editor.isDestroyed) {\n\t\t\teditor.unregisterPlugin(mobileEnterPluginKey);\n\t\t\teditor.view.setProps({ nodeViews: {} });\n\t\t}\n";
export const PATCHED_UNMOUNT_CLEANUP =
  "\t\tif (!editor.isDestroyed && !editor.keepAlive) {\n\t\t\teditor.unregisterPlugin(mobileEnterPluginKey);\n\t\t\teditor.view.setProps({ nodeViews: {} });\n\t\t}\n";

export const LIBRARY_UNMOUNT_ELEMENT = "\t\t\teditor.setOptions({ element: newElement });\n";
export const PATCHED_UNMOUNT_ELEMENT = "\t\t\teditor.options.element = newElement;\n";

const REPLACEMENTS = [
  [LIBRARY_PLACEHOLDER, PATCHED_PLACEHOLDER],
  [LIBRARY_MOUNT_ELEMENT, PATCHED_MOUNT_ELEMENT],
  [LIBRARY_INIT, PATCHED_INIT],
  [LIBRARY_MOBILE_ENTER, PATCHED_MOBILE_ENTER],
  [LIBRARY_UNMOUNT_CLEANUP, PATCHED_UNMOUNT_CLEANUP],
  [LIBRARY_UNMOUNT_ELEMENT, PATCHED_UNMOUNT_ELEMENT],
  [LIBRARY_REGISTER, PATCHED_REGISTER],
  [LIBRARY_DESTROY, PATCHED_DESTROY],
];

const count = (text, part) => text.split(part).length - 1;

/** Sets our code in one build's text; "already" when every part is ours. */
export function patchBuild(text) {
  let lf = text.replace(/\r\n/g, "\n");
  let replaced = false;
  for (const [library, ours] of REPLACEMENTS) {
    if (count(lf, ours) === 1) continue;
    if (count(lf, library) !== 1) {
      throw new Error(
        `@tiptap/react's code for #3188 isn't the library's own ${VERSION} code: look at it, then update patches/tiptap-react.mjs.`,
      );
    }
    lf = lf.replace(library, () => ours);
    replaced = true;
  }
  if (!replaced) return { status: "already", text };
  return { status: "patched", text: text.includes("\r\n") ? lf.replace(/\n/g, "\r\n") : lf };
}

function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const library = join(here, "..", "node_modules", "@tiptap", "react");
  const { version } = JSON.parse(readFileSync(join(library, "package.json"), "utf8"));
  if (version !== VERSION) {
    throw new Error(
      `@tiptap/react is ${version}, and #3188's fix is for ${VERSION}: ` +
        `check that it still belongs there, then update patches/tiptap-react.mjs.`,
    );
  }
  for (const build of BUILDS) {
    const file = join(library, build);
    const { status, text } = patchBuild(readFileSync(file, "utf8"));
    if (status === "patched") writeFileSync(file, text);
    console.log(`@tiptap/react ${build}: ${status === "patched" ? "patched" : "already patched"} (#3188)`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`patches/tiptap-react.mjs: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
