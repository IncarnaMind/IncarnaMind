/*
 * Part of @tiptap/y-tiptap, changed. The MIT License (MIT)
 *
 * Copyright (c) 2019 Kevin Jahns <kevin.jahns@protonmail.com>.
 * Copyright (c) 2025 Tiptap GmbH.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

// y-tiptap's selection recovery treats any text change in the cursor's block as a structural
// misresolution and overwrites Yjs's CRDT-mapped position with the stale pre-edit parentOffset,
// shifting the caret backwards/forwards across arrived edits and splitting a User's typed word
// (#3839). Likewise, isMisresolvedTextPosition rejects live positions at absPos <= 1 (such as a
// prefix delete or full rewrite of the first block) even when no ancestor Yjs item was deleted.
// patches/y-tiptap.mjs sets these functions in place of the library's in both builds at install.
// They use the library's own `attrsEqual`, `hasDistinctiveAttrs`, and
// `findAbsolutePositionAfterStructuralChange`, so this file is read as text, not run.

export const recoverSelectionEndpoint = (newDoc, oldDoc, oldAbs, resolved) => {
  if (oldAbs == null || oldAbs < 0 || oldAbs > oldDoc.content.size) {
    return resolved
  }
  if (isSameEditedTextblock(oldDoc, newDoc, oldAbs, resolved)) {
    return resolved
  }
  const misresolved = resolved === null ||
    (oldAbs > 1 && resolved <= 1) ||
    isMisresolvedAfterStructuralChange(oldDoc, newDoc, oldAbs, resolved);
  if (!misresolved) {
    return resolved
  }
  const recovered = findAbsolutePositionAfterStructuralChange(oldDoc, newDoc, oldAbs);
  return recovered !== null ? recovered : resolved
};

export const isMisresolvedAfterStructuralChange = (oldDoc, newDoc, oldAbs, resolvedAbs) => {
  if (
    resolvedAbs === null ||
    oldAbs < 0 ||
    oldAbs > oldDoc.content.size ||
    resolvedAbs < 0 ||
    resolvedAbs > newDoc.content.size
  ) {
    return false
  }
  if (isSameEditedTextblock(oldDoc, newDoc, oldAbs, resolvedAbs)) {
    return false
  }
  const $old = oldDoc.resolve(oldAbs);
  const $new = newDoc.resolve(resolvedAbs);
  if (!$old.parent.isTextblock) {
    return false
  }
  // A textblock cursor cannot legitimately resolve into a non-textblock;
  // a structural reorder replaced the block via delete + insert.
  if (!$new.parent.isTextblock) {
    return true
  }
  if ($old.parent.textContent !== $new.parent.textContent) {
    return true
  }
  if ($old.parentOffset !== 0 && $new.parentOffset === 0) {
    return true
  }
  const bothAtStart = $old.parentOffset === 0 && $new.parentOffset === 0;
  // A changed offset, type or attrs hints at a same-text sibling. When all
  // of them agree there is no signal left and the Yjs resolution must win.
  const suspicious = $old.parentOffset !== $new.parentOffset ||
    $old.parent.type !== $new.parent.type ||
    !attrsEqual($old.parent.attrs, $new.parent.attrs);
  if (bothAtStart || suspicious) {
    const expected = findAbsolutePositionAfterStructuralChange(oldDoc, newDoc, oldAbs);
    return expected !== null && expected !== resolvedAbs
  }
  return false
};

const countMatchingTextblocks = (doc, node) => {
  let count = 0;
  doc.descendants((child) => {
    if (child.isTextblock && child.type === node.type && attrsEqual(child.attrs, node.attrs)) {
      count++;
    }
    return !child.isTextblock;
  });
  return count;
};

const isSameEditedTextblock = (oldDoc, newDoc, oldAbs, resolvedAbs) => {
  if (
    resolvedAbs === null ||
    oldAbs < 0 ||
    oldAbs > oldDoc.content.size ||
    resolvedAbs < 0 ||
    resolvedAbs > newDoc.content.size
  ) {
    return false
  }
  const $old = oldDoc.resolve(oldAbs);
  const $new = newDoc.resolve(resolvedAbs);
  if (!$old.parent.isTextblock || !$new.parent.isTextblock) {
    return false
  }
  if ($old.parent.content.eq($new.parent.content)) {
    return false
  }
  if (
    $old.parent.type === $new.parent.type &&
    hasDistinctiveAttrs($old.parent) &&
    attrsEqual($old.parent.attrs, $new.parent.attrs) &&
    countMatchingTextblocks(oldDoc, $old.parent) === 1 &&
    countMatchingTextblocks(newDoc, $new.parent) === 1
  ) {
    return true
  }
  const recovered = findAbsolutePositionAfterStructuralChange(oldDoc, newDoc, oldAbs);
  return recovered !== null && newDoc.resolve(recovered).start() === $new.start()
};

export const hasDeletedYjsAncestor = (type) => {
  let cur = type;
  while (cur != null && typeof cur === 'object' && cur._item != null) {
    if (cur._item.deleted) {
      return true
    }
    cur = cur._item.parent;
  }
  return false
};
