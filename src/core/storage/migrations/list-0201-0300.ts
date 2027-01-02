import { migration as m0201 } from "./0201-keep-own-ai-question-our-tool";
import { migration as m0202 } from "./0202-word-package-copy-lineage";
import { migration as m0203 } from "./0203-word-export-citations";
import { migration as m0204 } from "./0204-second-embedding-slot";
import { migration as m0205 } from "./0205-look-again-at-edited-files";
import { migration as m0206 } from "./0206-obsidian-vault-notes";
import { migration as m0207 } from "./0207-word-citation-sentences";
import { migration as m0208 } from "./0208-handed-file-changed-on-disk";
import { migration as m0209 } from "./0209-when-a-document-took-its-version";
import { migration as m0210 } from "./0210-which-versions-read-the-same";
import { migration as m0211 } from "./0211-when-a-note-was-last-written";
import { migration as m0212 } from "./0212-pictures-read-in-documents";
import { migration as m0213 } from "./0213-the-words-in-notes-conversations";
import { migration as m0214 } from "./0214-the-address-a-saved-page-names";
import { migration as m0215 } from "./0215-a-folder-half-linked-gets-its-folder";
import { migration as m0216 } from "./0216-quotes-of-a-file-read-again";
import { migration as m0217 } from "./0217-search-index-version";
import { migration as m0218 } from "./0218-waiting-deck-suggestions";
import { migration as m0219 } from "./0219-canvas-storage";
import type { Migration } from "./types";

export const migrations0201To0300: readonly Migration[] = [
  m0201,
  m0202,
  m0203,
  m0204,
  m0205,
  m0206,
  m0207,
  m0208,
  m0209,
  m0210,
  m0211,
  m0212,
  m0213,
  m0214,
  m0215,
  m0216,
  m0217,
  m0218,
  m0219,
];
