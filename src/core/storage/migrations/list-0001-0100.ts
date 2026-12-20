import { migration as m0001 } from "./0001-minds-per-user-settings-and-per";
import { migration as m0002 } from "./0002-mind-content-stored-as-yjs-updates";
import { migration as m0003 } from "./0003-documents-their-passages-and-a";
import { migration as m0004 } from "./0004-chat-providers-and-data-flow-consent";
import { migration as m0006 } from "./0006-folders-and-the-folder-each-document";
import { migration as m0010 } from "./0010-segmented-keyword-index-passage";
import { migration as m0011 } from "./0011-each-documents-page-text-for-the";
import { migration as m0012 } from "./0012-tags-the-tags-on-each-document-and";
import { migration as m0014 } from "./0014-connectors";
import { migration as m0015 } from "./0015-skills";
import { migration as m0017 } from "./0017-the-size-of-each-documents-vectors";
import { migration as m0019 } from "./0019-built-in-skills";
import { migration as m0020 } from "./0020-approval-policies";
import { migration as m0021 } from "./0021-documents-indexed-in-place-linked";
import { migration as m0022 } from "./0022-each-documents-text-as-units-pages";
import { migration as m0024 } from "./0024-each-documents-creation-date-read";
import { migration as m0025 } from "./0025-user-defined-library-groups-and";
import { migration as m0026 } from "./0026-record-the-model-and-routing-reason";
import { migration as m0027 } from "./0027-tag-colours-presets-their-own-the";
import { migration as m0028 } from "./0028-tag-colours-the-bright-finder-like";
import { migration as m0029 } from "./0029-a-documents-own-title-for-names-that";
import { migration as m0030 } from "./0030-minds-have-a-kind";
import { migration as m0031 } from "./0031-chat-providers-name-their-provider";
import { migration as m0033 } from "./0033-a-provider-is-one-per-catalog";
import { migration as m0034 } from "./0034-a-mind-belongs-to-one-folder-or-to";
import { migration as m0035 } from "./0035-whether-incarnamind-may-add-new";
import { migration as m0036 } from "./0036-suggested-folders-wait-for-the-user";
import { migration as m0038 } from "./0038-meetings-a-recordings-state-its";
import { migration as m0039 } from "./0039-recently-deleted-what-was-deleted";
import { migration as m0040 } from "./0040-a-mind-without-a-title-is-named-by";
import { migration as m0042 } from "./0042-reference-records-what-a-citation";
import { migration as m0045 } from "./0045-conversations-the-assistants-own";
import { migration as m0046 } from "./0046-the-record-of-ai-use-what-the-ai";
import { migration as m0047 } from "./0047-web-pages-saved-as-documents-each";
import { migration as m0048 } from "./0048-versions-of-documents-that-check";
import { migration as m0049 } from "./0049-found-sources-where-a-document-or";
import { migration as m0050 } from "./0050-files-incarnamind-wrote-their";
import { migration as m0051 } from "./0051-outside-agents-pairings-the";
import { migration as m0052 } from "./0052-the-citation-style-new-minds-in-a";
import { migration as m0053 } from "./0053-sign-in-with-chatgpt-replaces-the";
import { migration as m0054 } from "./0054-answers-in-conversations-keep-where";
import { migration as m0056 } from "./0056-each-cloud-model-requests-tokens-and";
import { migration as m0058 } from "./0058-documents-known-by-where-they-belong";
import { migration as m0059 } from "./0059-outside-agents-remember-the-settings";
import { migration as m0062 } from "./0062-answers-in-conversations-keep-how";
import { migration as m0067 } from "./0067-answers-in-conversations-keep-their";
import { migration as m0068 } from "./0068-a-documents-file-is-known-on-this";
import { migration as m0072 } from "./0072-a-question-in-the-assistant-reads";
import { migration as m0073 } from "./0073-the-cited-page-saved-when-a-citation";
import { migration as m0075 } from "./0075-word-files-imported-as-minds-keep";
import { migration as m0080 } from "./0080-models-the-user-added-to-a-providers";
import { migration as m0081 } from "./0081-tasks-keep-a-journal-that-survives-a";
import { migration as m0083 } from "./0083-the-words-inside-minds-block-by";
import { migration as m0084 } from "./0084-checkpoints-a-mind-as-it-was-before";
import { migration as m0086 } from "./0086-a-word-file-imported-as-a-mind-is";
import { migration as m0087 } from "./0087-a-data-flow-allowed-when-the-user";
import { migration as m0088 } from "./0088-organize-a-waiting-or-failed";
import { migration as m0089 } from "./0089-web-pages-keep-their-pictures-each";
import { migration as m0090 } from "./0090-a-mind-imported-from-word-keeps-the";
import { migration as m0091 } from "./0091-web-pages-kept-as-they-look-a-pdf-of";
import { migration as m0094 } from "./0094-a-document-the-user-keeps-as-their";
import { migration as m0095 } from "./0095-a-web-page-keeps-who-saved-it-the";
import { migration as m0096 } from "./0096-reference-lookups-kept-so-checking-a";
import { migration as m0097 } from "./0097-a-failed-answer-keeps-which-of-its";
import { migration as m0098 } from "./0098-a-documents-folder-keeps-when-it-was";
import { migration as m0099 } from "./0099-a-document-waiting-out-a-rate-limit";
import type { Migration } from "./types";

export const migrations0001To0100: readonly Migration[] = [
  m0001,
  m0002,
  m0003,
  m0004,
  m0006,
  m0010,
  m0011,
  m0012,
  m0014,
  m0015,
  m0017,
  m0019,
  m0020,
  m0021,
  m0022,
  m0024,
  m0025,
  m0026,
  m0027,
  m0028,
  m0029,
  m0030,
  m0031,
  m0033,
  m0034,
  m0035,
  m0036,
  m0038,
  m0039,
  m0040,
  m0042,
  m0045,
  m0046,
  m0047,
  m0048,
  m0049,
  m0050,
  m0051,
  m0052,
  m0053,
  m0054,
  m0056,
  m0058,
  m0059,
  m0062,
  m0067,
  m0068,
  m0072,
  m0073,
  m0075,
  m0080,
  m0081,
  m0083,
  m0084,
  m0086,
  m0087,
  m0088,
  m0089,
  m0090,
  m0091,
  m0094,
  m0095,
  m0096,
  m0097,
  m0098,
  m0099,
];
