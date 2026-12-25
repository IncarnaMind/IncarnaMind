// Run as postinstall, with Node's built-ins only: changes Yjs's two builds (dist/yjs.mjs and
// dist/yjs.cjs) so an Undo takes back all the words it stands for (#5189). Text an Undo brought
// back is a copy of the text it was. Once a later edit cuts that copy into pieces, the library knows
// the first piece alone: the rest of a sentence no longer written stays in the Note, and words
// brought back beside it land in the middle of others.
// Code already ours is left as it is. Code that isn't the library's own, found once, stops the
// install: an upgrade of the library waits until someone has looked.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const VERSION = "13.6.33";
const BUILDS = ["dist/yjs.mjs", "dist/yjs.cjs"];

const START = "const popStackItem = (undoManager, stack, eventType) => {\n";

const REDONE_PIECES = `const redonePieces = (transaction, struct) => {
  const pieces = [];
  for (let at = 0; at < struct.length;) {
    let id = createID(struct.id.client, struct.id.clock + at);
    let length = struct.length - at;
    let item = struct;
    for (let next = id; next !== null;) {
      id = next;
      item = getItem(transaction.doc.store, id);
      const diff = id.clock - item.id.clock;
      length = Math.min(length, item.length - diff);
      next = item instanceof Item && item.redone !== null
        ? createID(item.redone.client, item.redone.clock + diff)
        : null;
    }
    if (item instanceof Item) {
      const piece = getItemCleanStart(transaction, id);
      if (piece.length > length) getItemCleanStart(transaction, createID(id.client, id.clock + length));
      pieces.push(piece);
    }
    at += length;
  }
  return pieces
};

`;

export const LIBRARY_TAKEN_BACK = `          if (struct.redone !== null) {
            let { item, diff } = followRedone(store, struct.id);
            if (diff > 0) {
              item = getItemCleanStart(transaction, createID(item.id.client, item.id.clock + diff));
            }
            struct = item;
          }
          if (!struct.deleted && scope.some(type => type === transaction.doc || isParentOf(/** @type {AbstractType<any>} */ (type), /** @type {Item} */ (struct)))) {
            itemsToDelete.push(struct);
          }
`;

const PATCHED_TAKEN_BACK = `          for (const item of struct.redone === null ? [struct] : redonePieces(transaction, struct)) {
            if (!item.deleted && scope.some(type => type === transaction.doc || isParentOf(/** @type {AbstractType<any>} */ (type), item))) {
              itemsToDelete.push(item);
            }
          }
`;

export const LIBRARY_LEFT = `      while (leftTrace !== null && /** @type {AbstractType<any>} */ (leftTrace.parent)._item !== parentItem) {
        leftTrace = leftTrace.redone === null ? null : getItemCleanStart(transaction, leftTrace.redone);
      }
`;

/** After the copy the last letter before them has now, not after the first piece of its first copy. */
const PATCHED_LEFT = `      while (leftTrace !== null && ((leftTrace !== left && leftTrace.redone !== null) || /** @type {AbstractType<any>} */ (leftTrace.parent)._item !== parentItem)) {
        leftTrace = leftTrace.redone === null
          ? null
          : getItemCleanEnd(transaction, store, createID(leftTrace.redone.client, leftTrace.redone.clock + leftTrace.length - 1));
      }
`;

const rightLoop = (goesOn) => `    while (right !== null) {
      /**
       * @type {Item|null}
       */
      let rightTrace = right;
      // trace redone until parent matches
      while (rightTrace !== null && ${goesOn}) {
        rightTrace = rightTrace.redone === null ? null : getItemCleanStart(transaction, rightTrace.redone);
      }
      if (rightTrace !== null && /** @type {AbstractType<any>} */ (rightTrace.parent)._item === parentItem) {
        right = rightTrace;
        break
      }
      right = right.right;
    }
`;

export const LIBRARY_RIGHT = rightLoop(
  "/** @type {AbstractType<any>} */ (rightTrace.parent)._item !== parentItem",
);
/** Our code before #5192, which an install that keeps the package still has. */
const EARLIER_RIGHT = rightLoop(
  "((rightTrace !== right && rightTrace.redone !== null) || /** @type {AbstractType<any>} */ (rightTrace.parent)._item !== parentItem)",
);

/** Following copies to what stands right could cut `left` in two, and the words landed before its last letters (#5192). */
const PATCHED_RIGHT = `    right = left === null ? parentType._start : left.right;
`;

export const LIBRARY_BROUGHT_BACK = `      itemsToRedo.forEach(struct => {
        performedChange = redoItem(transaction, struct, itemsToRedo, stackItem.insertions, undoManager.ignoreRemoteMapChanges, undoManager) !== null || performedChange;
      });
`;

/** Each letter is brought back, though bringing back one text can cut the next one in two. */
const PATCHED_BROUGHT_BACK = `      for (const { id, length } of Array.from(itemsToRedo, ({ id, length }) => ({ id, length }))) {
        for (let at = 0; at < length;) {
          const struct = getItemCleanStart(transaction, createID(id.client, id.clock + at));
          performedChange = redoItem(transaction, struct, itemsToRedo, stackItem.insertions, undoManager.ignoreRemoteMapChanges, undoManager) !== null || performedChange;
          at += struct.length;
        }
      }
`;

const REPLACEMENTS = [
  [REDONE_PIECES + START, START],
  [PATCHED_TAKEN_BACK, LIBRARY_TAKEN_BACK],
  [PATCHED_LEFT, LIBRARY_LEFT],
  [PATCHED_RIGHT, LIBRARY_RIGHT, EARLIER_RIGHT],
  [PATCHED_BROUGHT_BACK, LIBRARY_BROUGHT_BACK],
];

const count = (text, part) => text.split(part).length - 1;

/** Sets our code in one build's text; "already" when it is ours. */
export function patchBuild(text) {
  const lf = text.replace(/\r\n/g, "\n");
  let patched = lf;
  for (const [ours, ...theirs] of REPLACEMENTS) {
    if (count(patched, ours) === 1) continue;
    const found = theirs.filter((each) => count(patched, each) > 0);
    if (found.length !== 1 || count(patched, found[0]) !== 1 || count(patched, ours) !== 0) {
      throw new Error(
        `yjs's code for #5189 isn't the library's own ${VERSION} code: look at it, then update patches/yjs.mjs.`,
      );
    }
    patched = patched.replace(found[0], () => ours);
  }
  if (patched === lf) return { status: "already", text };
  return { status: "patched", text: lf === text ? patched : patched.replace(/\n/g, "\r\n") };
}

function main() {
  const library = join(dirname(fileURLToPath(import.meta.url)), "..", "node_modules", "yjs");
  const { version } = JSON.parse(readFileSync(join(library, "package.json"), "utf8"));
  if (version !== VERSION) {
    throw new Error(
      `yjs is ${version}, and #5189's fix is for ${VERSION}: ` +
        `check that it still belongs there, then update patches/yjs.mjs.`,
    );
  }
  for (const build of BUILDS) {
    const file = join(library, build);
    const { status, text } = patchBuild(readFileSync(file, "utf8"));
    if (status === "patched") writeFileSync(file, text);
    console.log(`yjs ${build}: ${status === "patched" ? "patched" : "already patched"} (#5189)`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`patches/yjs.mjs: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
